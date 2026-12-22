/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import { randomBytes } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { Manager, type ProfileExtension, type RuntimeState } from './manager';
import { hasUpdate, inactive, sourceLabel, sourceUrl, type Entry, type Source } from './model';
import { fileSource } from './remoteFiles';

/** Only inline small raster icons from the installed extension. No remote webview resources. */
async function extensionIcon(id: string): Promise<string | undefined> {
	const extension = vscode.extensions.getExtension(id);
	const icon = extension?.packageJSON.icon;
	if (!extension || extension.extensionUri.scheme !== 'file' || typeof icon !== 'string' || !/\.png$/i.test(icon)) {
		return undefined;
	}
	try {
		const root = await fs.realpath(extension.extensionUri.fsPath);
		const location = await fs.realpath(path.resolve(root, icon));
		if (!location.startsWith(root + path.sep)) {
			return undefined;
		}
		const stat = await fs.stat(location);
		if (!stat.isFile() || stat.size > 256 * 1024) {
			return undefined;
		}
		const data = await fs.readFile(location);
		if (data.subarray(0, 8).toString('hex') === '89504e470d0a1a0a') {
			return `data:image/png;base64,${data.toString('base64')}`;
		}
	} catch {
		// Missing or inaccessible icons use the source glyph.
	}
	return undefined;
}

export class HubItem extends vscode.TreeItem {
	constructor(public readonly extensionId: string, item: Entry | ProfileExtension, installed: string | undefined, section: string, runtime: RuntimeState) {
		super('info' in item ? item.info.title : item.title);
		this.command = { command: 'extensionHub.open', title: 'Show Details', arguments: [this] };
		if (!('info' in item)) {
			this.id = `${section}/${extensionId}`;
			this.contextValue = 'unmanaged';
			this.description = [item.version, runtime.disabled ? 'Disabled' : runtime.action].filter(Boolean).join(' · ');
			this.tooltip = [extensionId, 'Installed on this host · Not managed', item.description].filter(Boolean).join('\n');
			this.iconPath = new vscode.ThemeIcon('extensions');
			return;
		}
		const update = hasUpdate(item, installed);
		this.contextValue = item.paused ? 'paused' : inactive(item, installed) ? 'inactive' : !installed ? 'available' : update ? 'update' : 'installed';
		this.id = `${section}/${extensionId}`;
		this.description = item.error ? 'Check failed' : item.paused ? 'Paused' : update ?
			`${installed} → ${item.latest?.version === installed ? 'new build' : item.latest?.version}` :
			[installed ?? item.latest?.version, item.pinned ? 'Pinned' : undefined].filter(Boolean).join(' · ');
		const status = runtime.action ?? (runtime.disabled ? 'Disabled' : undefined);
		if (status || (item.removed && !installed)) {
			this.description = [installed ? this.description : 'Not installed', status].filter(Boolean).join(' · ');
		}
		this.tooltip = [extensionId, sourceLabel(item.source), status, item.info.description, item.error].filter(Boolean).join('\n');
		this.iconPath = new vscode.ThemeIcon(item.error ? 'warning' : update ? 'cloud-download' : item.paused ? 'debug-pause' :
			item.source.kind === 'github' ? 'github' : item.source.kind === 'directory' ? 'folder' : item.source.kind === 'file' ? 'file-zip' : 'extensions');
	}
}

class Section extends vscode.TreeItem {
	constructor(title: string, readonly items: HubItem[], expanded = true) {
		super(title, expanded ? vscode.TreeItemCollapsibleState.Expanded : vscode.TreeItemCollapsibleState.Collapsed);
		this.id = title;
		this.description = String(items.length);
		this.contextValue = 'section';
	}
}

export class HubViews implements vscode.TreeDataProvider<HubItem | Section>, vscode.Disposable {
	private readonly changes = new vscode.EventEmitter<void>();
	readonly onDidChangeTreeData = this.changes.event;
	private readonly tree: vscode.TreeView<HubItem | Section>;
	private panel?: vscode.WebviewPanel;
	private destination?: { tab: string; id?: string };
	private busy = '';
	private ready = false;
	private revision = 0;
	private readonly icons = new Map<string, Promise<string | undefined>>();

	constructor(private readonly manager: Manager, private readonly uri: vscode.Uri, private readonly action: (command: string, ids: string[]) => void,
		dropFiles: (files: Source[]) => Promise<void>) {
		this.tree = vscode.window.createTreeView('extensionHub.library', {
			treeDataProvider: this, canSelectMany: true, dragAndDropController: {
				dragMimeTypes: [],
				dropMimeTypes: ['text/uri-list'],
				handleDrop: async (_target, transfer, token) => {
					const raw = await transfer.get('text/uri-list')?.asString();
					if (!raw || token.isCancellationRequested) {
						return;
					}
					const files = new Map<string, Source>();
					for (const line of raw.split(/\r?\n/)) {
						if (!line.startsWith('file:') && !line.startsWith('vscode-remote:')) {
							continue;
						}
						const uri = vscode.Uri.parse(line);
						if (/\.vsix$/i.test(uri.path) && (!uri.authority || uri.authority === this.manager.editor.target?.authority)) {
							files.set(line, fileSource('file', uri, this.manager.editor.target?.authority));
						}
					}
					if (files.size) {
						await dropFiles([...files.values()]);
					}
				}
			}
		});
	}

	getTreeItem(element: HubItem | Section): vscode.TreeItem {
		return element;
	}

	getChildren(parent?: HubItem | Section): (HubItem | Section)[] {
		if (parent) {
			return parent instanceof Section ? parent.items : [];
		}
		const sections = new Map<string, HubItem[]>();
		for (const entry of this.manager.storage.state.entries) {
			const id = entry.info.id;
			const installed = this.manager.editor.installed(id);
			const runtime = this.manager.editor.runtime(id);
			const add = (name: string) => {
				const children = sections.get(name) ?? [];
				children.push(new HubItem(id, entry, installed, name, runtime));
				sections.set(name, children);
			};
			add(entry.paused ? 'Paused' : inactive(entry, installed) ? 'Inactive' : hasUpdate(entry, installed) ? 'Updates' : installed ? 'Installed' : 'Available');
			for (const group of entry.groups) {
				add(`Group · ${group}`);
			}
		}
		const others = this.manager.unmanaged();
		if (others.length) {
			sections.set('Not Managed', others.map(item => new HubItem(item.id, item, item.version, 'Not Managed', this.manager.editor.runtime(item.id))));
		}
		const order = ['Updates', 'Installed', 'Available', 'Inactive', 'Paused', 'Not Managed'];
		return [...order, ...[...sections.keys()].filter(name => !order.includes(name)).sort()]
			.filter(key => sections.has(key))
			.map(key => new Section(key, sections.get(key)!, order.includes(key)));
	}

	async search(): Promise<void> {
		const managed = this.manager.storage.state.entries.map(item => ({
			label: item.info.title, description: item.info.id, detail: `${sourceLabel(item.source)} · ${item.groups.join(', ')}`
		}));
		const others = this.manager.unmanaged().map(item => ({ label: item.title, description: item.id, detail: 'Not managed' }));
		const choice = await vscode.window.showQuickPick([...managed, ...others], { title: 'Search Extension Hub', matchOnDescription: true, matchOnDetail: true });
		if (choice) {
			this.open('library', choice.description);
		}
	}

	refresh(busy = this.busy): void {
		this.busy = busy;
		const count = this.manager.storage.state.entries.filter(item => hasUpdate(item, this.manager.editor.installed(item.info.id))).length;
		this.tree.badge = count ? { value: count, tooltip: 'Available updates' } : undefined;
		this.tree.description = busy || undefined;
		const { target, inventory } = this.manager.editor;
		// A tree message hides the welcome actions when there are no rows.
		this.tree.message = target && (inventory?.length || this.manager.storage.state.entries.length)
			? `${target.label} · ${target.platform}` : undefined;
		this.changes.fire();
		this.send();
	}

	private async send(): Promise<void> {
		if (!this.panel?.visible || !this.ready) {
			return;
		}
		const state = this.manager.storage.state;
		const revision = ++this.revision;
		const entries = await Promise.all(state.entries.map(async item => {
			const installed = this.manager.editor.installed(item.info.id);
			const runtime = this.manager.editor.runtime(item.info.id);
			const key = `${item.info.id}:${installed}:${item.current?.hash}`;
			if (installed && !this.manager.editor.target && !this.icons.has(key)) {
				if (this.icons.size >= 64) {
					this.icons.clear();
				}
				this.icons.set(key, extensionIcon(item.info.id));
			}
			return {
				...item, source: sourceLabel(item.source), fallback: item.fallback && sourceLabel(item.fallback.source), kind: item.source.kind, link: sourceUrl(item.source),
				installed, runtime, inactive: inactive(item, installed), update: hasUpdate(item, installed), icon: await this.icons.get(key)
			};
		}));
		if (revision !== this.revision || !this.panel?.visible || !this.ready) {
			return;
		}
		const config = vscode.workspace.getConfiguration('extensionHub');
		const others = this.manager.unmanaged().map(item => ({
			info: { id: item.id, title: item.title, description: item.description ?? '' },
			installed: item.version, unmanaged: true, source: 'Not managed', groups: [],
			runtime: this.manager.editor.runtime(item.id)
		}));
		const target = this.manager.editor.target;
		void this.panel.webview.postMessage({
			entries: [...entries, ...others], activity: state.activity, lastCheck: state.lastCheck, busy: this.busy, destination: this.destination,
			autoCheck: config.get('autoCheck'), autoUpdate: config.get('autoUpdate'), interval: config.get('checkIntervalMinutes'),
			remote: target && { label: target.label, platform: target.platform }
		});
		this.destination = undefined;
	}

	open(tab = 'library', id?: string): void {
		this.destination = { tab, id };
		if (this.panel) {
			this.panel.reveal();
			this.send();
			return;
		}
		this.restore(vscode.window.createWebviewPanel('extensionHub.dashboard', 'Extension Hub', vscode.ViewColumn.Active));
	}

	get visible(): boolean {
		return !!this.panel?.visible;
	}

	closeForRestart(): boolean {
		const visible = this.visible;
		this.panel?.dispose();
		return visible;
	}

	restore(panel: vscode.WebviewPanel): void {
		if (this.panel && this.panel !== panel) {
			panel.dispose();
			return;
		}
		this.panel = panel;
		const root = vscode.Uri.joinPath(this.uri, 'media');
		panel.webview.options = { enableScripts: true, localResourceRoots: [root] };
		panel.iconPath = vscode.Uri.joinPath(root, 'hub.svg');
		const subscriptions = [
			panel.onDidChangeViewState(() => {
				if (!panel.visible) {
					this.ready = false;
				}
				this.send();
			}),
			panel.webview.onDidReceiveMessage(message => {
				if (message?.command === 'ready') {
					this.ready = true;
					this.send();
				} else if (typeof message?.command === 'string') {
					const ids = this.manager.storage.state.entries.filter(e => message.id === e.info.id || (message.command === 'update' && Array.isArray(message.ids) && message.ids.includes(e.info.id))).map(e => e.info.id);
					if (['manage', 'adopt', 'uninstall', 'applyChanges'].includes(message.command) && this.manager.unmanaged().some(item => item.id === message.id)) {
						ids.push(message.id);
					}
					this.action(message.command, ids);
				}
			})
		];
		panel.onDidDispose(() => {
			this.panel = undefined;
			this.ready = false;
			for (const subscription of subscriptions) {
				subscription.dispose();
			}
		});
		const nonce = randomBytes(16).toString('hex');
		const media = (file: string) => panel.webview.asWebviewUri(vscode.Uri.joinPath(root, file));
		panel.webview.html = `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${panel.webview.cspSource}; script-src 'nonce-${nonce}'; img-src ${panel.webview.cspSource} data:;">
<meta name="viewport" content="width=device-width,initial-scale=1">
<link rel="stylesheet" href="${media('hub.css')}">
<title>Extension Hub</title></head>
<body><main>
<header><div><h1>Extension Hub</h1><p id="summary"></p></div>
<div class="actions"><button data-action="check">Check for Updates</button><button class="primary" data-action="add">+ Add Source</button></div></header>
<nav aria-label="Extension Hub"><button data-tab="library">Library</button><button data-tab="sources">Sources</button><button data-tab="activity">Activity</button><button data-action="settings">Settings</button></nav>
<div id="status" role="status"></div>
<section id="toolbar"><input id="search" type="search" placeholder="Search extensions, publishers or sources" aria-label="Search extensions"><select id="filter" aria-label="Filter extensions"></select><button id="updateAll" data-action="updateAll">Update All</button></section>
<section id="content" aria-label="Extension library"></section>
</main><script nonce="${nonce}" src="${media('hub.js')}"></script></body></html>`;
	}

	dispose(): void {
		this.tree.dispose();
		this.changes.dispose();
		this.panel?.dispose();
	}
}
