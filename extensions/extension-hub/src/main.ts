/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import { Accounts } from './accounts';
import { DesktopEditor, libraryPath, remoteTarget } from './desktopEditor';
import { Manager, type RemoteTarget, type RuntimeState } from './manager';
import { errorMessage, hasUpdate, platformName, sourceLabel, sourceUrl, type Source } from './model';
import { HttpClient } from './network';
import { chooseVersion, groups, RegistrationUI } from './registration';
import { remoteFiles } from './remoteFiles';
import { parseSchedule } from './schedule';
import { Sources } from './sources';
import { Storage } from './storage';
import { HubItem, HubViews } from './views';

function setting<T>(name: string, fallback: T): T {
	return vscode.workspace.getConfiguration('extensionHub').get<T>(name, fallback);
}

export async function activate(context: vscode.ExtensionContext): Promise<void> {
	let target: RemoteTarget | undefined;
	try {
		target = await remoteTarget(vscode);
	} catch (error) {
		// Resolving an SSH window can fail before commands and the tree are registered.
		void vscode.window.showErrorMessage(`Extension Hub · Cannot connect to the remote host. ${errorMessage(error)}`, 'Reload Window').then(choice => {
			if (choice) {
				void vscode.commands.executeCommand('workbench.action.reloadWindow');
			}
		});
		return;
	}
	const output = vscode.window.createOutputChannel('Extension Hub');
	const accounts = new Accounts(context.secrets);
	const editor = new DesktopEditor(vscode, output, target);
	const storage = new Storage(libraryPath(context.globalStorageUri.fsPath, target));
	let onProgress: ((message: string) => void) | undefined;
	const client = new HttpClient(message => onProgress?.(message), () => setting('requestIntervalMs', 0));
	const sources = new Sources(client, source => accounts.credential(source), editor.version, target?.platform ?? platformName(), target && remoteFiles(vscode, target.authority, storage));
	const manager = new Manager(storage, sources, editor);
	const registration = new RegistrationUI(manager, accounts);
	const lifetime = new vscode.CancellationTokenSource();
	const views = new HubViews(manager, context.extensionUri, (command, ids) => void execute(command, ids), files => execute('drop', [], false, files));
	let timer: NodeJS.Timeout | undefined;
	let running = false;

	function confirm(message: string, detail: string, action: string): Thenable<string | undefined> {
		return vscode.window.showWarningMessage(message, { modal: true, detail: target ? `${target.label} · ${target.platform}\n${detail}` : detail }, action);
	}

	async function reload(): Promise<void> {
		await storage.reload();
		await editor.refresh(storage.state.entries.map(entry => entry.info.id));
	}

	async function applyChanges(action: RuntimeState['action'], id: string): Promise<void> {
		if (running) {
			return;
		}
		if (action === 'Reload Window') {
			await vscode.commands.executeCommand('workbench.action.reloadWindow');
		} else if (action === 'Restart Extensions') {
			const reopen = views.closeForRestart();
			await vscode.commands.executeCommand('_extensionHub.restartExtensions', reopen ? id : undefined);
		}
	}

	function notifyChanges(background: boolean): void {
		const ids = [...manager.changed].filter(id => editor.runtime(id).action);
		manager.changed.clear();
		// Removing an unmanaged extension also removes its inline reload button.
		const inline = !background && views.visible && ids.every(id => storage.state.entries.some(item => item.info.id === id));
		if (!ids.length || inline || (background && !setting('notifications', true))) {
			return;
		}
		const action = ids.some(id => editor.runtime(id).action === 'Reload Window') ? 'Reload Window' : 'Restart Extensions';
		const subject = ids.length === 1 ? ids[0] : `${ids.length} extensions`;
		const message = `Extension Hub · Changes to ${subject} are saved. ${action === 'Reload Window' ? 'Reload the window' : 'Restart extensions'} to apply them in this window.`;
		void vscode.window.showInformationMessage(message, action).then(choice => {
			if (choice && ids.some(id => editor.runtime(id).action === action)) {
				void applyChanges(action, ids.length === 1 ? ids[0] : '').catch(error => failure(error, false));
			}
		});
	}

	function failure(error: unknown, background: boolean): void {
		const message = errorMessage(error);
		editor.log(message);
		if (!background && !lifetime.token.isCancellationRequested) {
			void vscode.window.showErrorMessage(`Extension Hub · ${message}`, 'Show Log').then(choice => {
				if (choice) {
					output.show();
				}
			});
		}
	}

	async function run(command: string, ids: string[], token: vscode.CancellationToken, report: (message: string) => void, background: boolean, dropped?: Source[]): Promise<void> {
		const id = ids[0];
		const item = id ? storage.state.entries.find(entry => entry.info.id === id) : undefined;
		const installed = id ? editor.installed(id) : undefined;
		switch (command) {
			case 'drop':
				for (const file of dropped ?? []) {
					if (token.isCancellationRequested) {
						return;
					}
					await registration.add(token, undefined, { source: file, groups: [] });
				}
				return;
			case 'add': return registration.add(token);
			case 'adopt': return registration.adopt(token, id);
			case 'addGitHub': return registration.add(token, undefined, undefined, 'github');
			case 'addMarketplace': return registration.add(token, undefined, undefined, 'openvsx');
			case 'addFile': return registration.add(token, undefined, undefined, 'file');
			case 'addDirectory': return registration.add(token, undefined, undefined, 'directory');
			case 'edit':
				if (item) {
					await registration.add(token, item);
				}
				return;
			case 'github':
				await accounts.choose(undefined, true);
				return;
			case 'export': return registration.exportSources();
			case 'migrate': return registration.importVSIXManager(token);
			case 'import': return registration.importSources(token);
			case 'clearCache':
				if (await confirm('Clear rollback packages?', 'Current builds and installed extensions will be preserved.', 'Clear Cache')) {
					await storage.write(async () => {
						for (const entry of storage.state.entries) {
							entry.previous = [];
						}
					});
				}
				return;
			case 'synchronize': {
				const available = storage.state.entries.filter(e => !e.paused && !editor.installed(e.info.id));
				if (!available.length) {
					void vscode.window.showInformationMessage('No missing extensions.');
					return;
				}
				const picked = await vscode.window.showQuickPick(available.map(e => ({
					label: e.info.id, description: sourceLabel(e.source)
				})), { canPickMany: true, title: 'Install Missing Extensions', placeHolder: 'Select extensions to reinstall.' });
				if (!picked?.length) {
					return;
				}
				ids = picked.map(row => row.label);
				command = 'install';
				break;
			}
			case 'install':
			case 'update':
				if (!item) {
					return;
				}
				break;
			case 'updateAll':
				command = 'update';
				break;
			case 'check':
			case 'auto':
				break;
			case 'uninstall':
			case 'remove':
				if (ids.length) {
					await manager.remove(ids, command === 'uninstall');
				}
				return;
			default:
				if (!item) {
					return;
				}
				switch (command) {
					case 'fallback': return registration.fallback(item, token);
					case 'reinstall':
						if (item.paused) {
							return;
						}
						if (item.current) {
							if (await confirm(`Reinstall ${id}?`, `${item.current.name} · ${item.current.tag}\nSHA-256: ${item.current.hash}`, 'Reinstall')) {
								await manager.reinstall(id, item.current.hash, token);
							}
						} else {
							await registration.add(token, item, { source: item.source, groups: item.groups, id, series: item.series, channel: item.channel });
						}
						return;
					case 'autoUpdate':
						if (!item.current || !installed) {
							void vscode.window.showInformationMessage('Install a verified build from this source before enabling automatic updates.');
							return;
						}
						if (item.autoUpdate || await confirm('Allow automatic updates?', `${id}\n${sourceLabel(item.source)}\nOnly enable this for a source you trust.`, 'Allow')) {
							await manager.edit(id, entry => entry.autoUpdate = !entry.autoUpdate);
						}
						return;
					case 'toggleSource': return manager.edit(id, entry => entry.paused = !entry.paused);
					case 'pin':
						if (installed || item.pinned) {
							await manager.edit(id, entry => entry.pinned = !entry.pinned);
						}
						return;
					case 'ignore': return manager.edit(id, entry => entry.ignored = entry.ignored === entry.latest?.key ? undefined : entry.latest?.key);
					case 'group': {
						const value = await vscode.window.showInputBox({ title: 'Edit Groups', prompt: 'Separate groups with commas', value: item.groups.join(', ') });
						if (value !== undefined) {
							await manager.edit(id, entry => entry.groups = groups(value));
						}
						return;
					}
					case 'versions': {
						const versions = await manager.builds(item.source, item.channel, token, item.series, { history: true });
						const selected = await chooseVersion(versions, 'Install and Pin a Build');
						if (selected && await confirm(`Install and pin ${id}?`, `${selected.name}\n${selected.tag}\n${selected.notes ?? ''}`, 'Install & Pin')) {
							await manager.installVersion(id, selected, token, item.source);
						}
						return;
					}
					case 'notes': {
						const versions = await manager.builds(item.source, item.channel, token, item.series, { history: true });
						const document = await vscode.workspace.openTextDocument({ language: 'plaintext', content: versions.map(v =>
							`${v.name} · ${v.tag}\n${v.notes ?? 'No release notes.'}`).join('\n\n') });
						await vscode.window.showTextDocument(document, { preview: true });
						return;
					}
					case 'rollback': {
						if (!item.previous.length) {
							void vscode.window.showInformationMessage('No cached versions yet. Extension Hub keeps previous builds after updates.');
							return;
						}
						const selected = await vscode.window.showQuickPick(item.previous.map(build => ({
							label: build.version, description: build.tag, detail: build.hash, build
						})), { title: 'Roll Back and Pin' });
						if (selected && await confirm(`Roll back ${id}?`, `${selected.label} · ${selected.description}\nThis build will be pinned.`, 'Roll Back')) {
							await manager.rollback(id, selected.build.hash, token);
						}
						return;
					}
					default: return;
				}
		}
		if (command === 'install' || command === 'update') {
			const names = ids.length ? ids : storage.state.entries.filter(e => editor.installed(e.info.id) && !e.pinned && !e.paused).map(e => e.info.id);
			if (!names.length || !await confirm(command === 'install' ? 'Install from these registered sources?' : 'Check and apply updates?',
				names.map(name => `${name} · ${sourceLabel(manager.entry(name).source)}`).join('\n'), command === 'install' ? 'Install' : 'Update')) {
				return;
			}
			ids = names;
		}
		if (command !== 'install' && command !== 'update' && command !== 'check' && command !== 'auto') {
			return;
		}
		const cutoff = background ? checkCutoff(Date.now()) : undefined;
		const result = await manager.run(command, token, report, ids.length ? ids : undefined, cutoff);
		const pending = storage.state.entries.filter(e => hasUpdate(e, editor.installed(e.info.id))).length;
		if (!result.failed && [...manager.changed].some(id => editor.runtime(id).action)) {
			return;
		}
		if (!background || (setting('notifications', true) && (result.available || result.changed || result.failed))) {
			const message = `Extension Hub · Installed: ${result.changed} · Updates: ${pending} · Failed: ${result.failed}`;
			void vscode.window.showInformationMessage(message, 'Open Extension Hub').then(choice => {
				if (choice) {
					views.open();
				}
			});
		}
	}

	async function execute(command: string, ids: string[], background = false, dropped?: Source[]): Promise<void> {
		if (lifetime.token.isCancellationRequested) {
			return;
		}
		try {
			switch (command) {
				case 'open':
					if (!running) {
						await reload();
						views.refresh();
					}
					return views.open('library', ids[0]);
				case 'applyChanges':
					if (ids[0] && !running) {
						await editor.refresh(ids);
						return await applyChanges(editor.runtime(ids[0]).action, ids[0]);
					}
					return;
				case 'history': return views.open('activity');
				case 'search': return await views.search();
				case 'log': return output.show();
				case 'settings':
					await vscode.commands.executeCommand('workbench.action.openSettings', '@ext:vscode.extension-hub');
					return;
				case 'manage':
					if (ids[0]) {
						if (target) {
							await vscode.commands.executeCommand('_extensionHub.manageRemote', target.authority, ids[0]);
							return;
						}
						// The normal extension.open command queries the gallery before trying a private VSIX.
						try {
							await vscode.commands.executeCommand('_extensions.manage', ids[0]);
						} catch {
							await vscode.commands.executeCommand('workbench.extensions.search', `@id:${ids[0]}`);
						}
					}
					return;
				case 'link': {
					const link = ids[0] && sourceUrl(manager.entry(ids[0]).source);
					if (link) {
						await vscode.env.openExternal(vscode.Uri.parse(link));
					}
					return;
				}
			}
			if (running) {
				if (!background) {
					void vscode.window.showInformationMessage('Another Extension Hub operation is running. Try again when it finishes.');
				}
				return;
			}
			running = true;
			const cancellation = new vscode.CancellationTokenSource();
			const cancel = lifetime.token.onCancellationRequested(() => cancellation.cancel());
			try {
				await reload();
				if (background && (!storage.state.entries.some(e => !e.paused) || !due())) {
					return;
				}
				views.refresh('Working…');
				await vscode.window.withProgress({
					location: background ? vscode.ProgressLocation.Window : vscode.ProgressLocation.Notification,
					title: target ? `Extension Hub · ${target.label}` : 'Extension Hub', cancellable: !background
				}, async (progress, token) => {
					const subscription = token.onCancellationRequested(() => cancellation.cancel());
					try {
						onProgress = message => progress.report({ message });
						await run(command, ids, cancellation.token, onProgress, background, dropped);
					} finally {
						onProgress = undefined;
						subscription.dispose();
					}
				});
			} catch (error) {
				if (!cancellation.token.isCancellationRequested) {
					failure(error, background);
				}
			} finally {
				cancel.dispose();
				cancellation.dispose();
				running = false;
				if (!lifetime.token.isCancellationRequested) {
					await storage.reload();
					views.refresh('');
					notifyChanges(background);
				}
			}
		} catch (error) {
			failure(error, background);
		}
	}

	let matches: ((date: Date) => boolean) | undefined;

	function checkCutoff(now: number): number {
		return matches ? now - now % 60000 : now - Math.max(15, setting('checkIntervalMinutes', 360)) * 60000;
	}

	function due(): boolean {
		const now = Date.now();
		const last = storage.state.lastCheck ?? 0;
		if (matches) {
			return Math.floor(last / 60000) !== Math.floor(now / 60000) && matches(new Date(now));
		}
		return now < last || last < checkCutoff(now);
	}

	function schedule(): void {
		clearInterval(timer);
		if (!setting('autoCheck', true)) {
			return;
		}
		const pattern = setting<string>('schedule', '').trim();
		try {
			matches = pattern ? parseSchedule(pattern) : undefined;
		} catch (error) {
			failure(error, false);
			return;
		}
		const tick = () => {
			if (storage.state.entries.some(item => !item.paused) && due()) {
				void execute(setting('autoUpdate', true) ? 'auto' : 'check', [], true);
			}
		};
		timer = setInterval(tick, 30000);
		tick();
	}

	context.subscriptions.push(output, views, vscode.window.registerWebviewPanelSerializer('extensionHub.dashboard', {
		async deserializeWebviewPanel(panel) {
			views.restore(panel);
		}
	}), { dispose() {
		clearInterval(timer);
		lifetime.cancel();
		lifetime.dispose();
	} });
	for (const { command } of context.extension.packageJSON.contributes.commands as { command: string }[]) {
		const key = command.slice('extensionHub.'.length);
		context.subscriptions.push(vscode.commands.registerCommand(command, (item?: HubItem | string, selection?: HubItem[]) => {
			if (key === 'open' && typeof item === 'string') {
				return execute(key, item ? [item] : []);
			}
			const values = item instanceof HubItem ? [item] : [];
			if (Array.isArray(selection) && item instanceof HubItem) {
				for (const row of selection) {
					if (!(row instanceof HubItem)) {
						continue;
					}
					if ((key === 'install' && row.contextValue === 'available')
						|| (key === 'update' && row.contextValue === 'update')
						|| (key === 'uninstall' && !!editor.installed(row.extensionId))
						|| (key === 'remove' && row.contextValue !== 'unmanaged')) {
						values.push(row);
					}
				}
			}
			return execute(key, [...new Set(values.map(row => row.extensionId))]);
		}));
	}
	function refresh(): void {
		if (!running) {
			void reload().then(() => views.refresh(), error => failure(error, true));
		}
	}

	context.subscriptions.push(vscode.extensions.onDidChange(refresh),
		vscode.window.onDidChangeWindowState(state => {
			if (state.focused) {
				refresh();
			}
		}),
		vscode.workspace.onDidChangeConfiguration(event => {
			if (event.affectsConfiguration('extensionHub')) {
				views.refresh();
				schedule();
			}
		}));
	try {
		await reload();
		views.refresh();
		schedule();
	} catch (error) {
		failure(error, false);
	}
}
