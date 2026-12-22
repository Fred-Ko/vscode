/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as path from 'node:path';
import * as vscode from 'vscode';
import { legacySources, type ImportRow } from './legacy';
import { Accounts } from './accounts';
import { Manager } from './manager';
import { fileSource } from './remoteFiles';
import { githubApi, parseSource, repositoryInput, secureUrl, sourceKey, sourceLabel, validId, type Candidate, type Channel, type Entry, type GitSource, type Source } from './model';
import { checkCancelled } from './vsix';

function input(title: string, prompt: string, value?: string): Thenable<string | undefined> {
	return vscode.window.showInputBox({ title, prompt, ignoreFocusOut: true, value });
}

export function groups(value: string): string[] {
	return [...new Set(value.split(',').map(group => group.trim()).filter(Boolean))];
}

export async function chooseVersion(builds: Candidate[], title: string): Promise<Candidate | undefined> {
	const choice = await vscode.window.showQuickPick(builds.map(build => ({
		label: build.name,
		description: [build.tag, build.preview ? 'Pre-release' : undefined, build.date ? new Date(build.date).toLocaleDateString() : undefined].filter(Boolean).join(' · '),
		detail: build.notes?.slice(0, 120) || build.platform,
		build
	})), { title, matchOnDescription: true, matchOnDetail: true, ignoreFocusOut: true });
	return choice?.build;
}

// A pasted tag selects the first download. Later checks use the repository's release channel.
type SourceSelection = { source: Source; tag?: string };

export class RegistrationUI {
	constructor(private readonly manager: Manager, private readonly accounts: Accounts) { }

	private async browse(source: GitSource, token: vscode.CancellationToken): Promise<string | undefined> {
		const repositories: { label: string; description: string }[] = [];
		for (let page = 1; ; page++) {
			const items = await this.manager.sources.repositories(source, page, token);
			repositories.push(...items.map(item => ({ label: item.full_name, description: item.private ? 'Private' : 'Public' })));
			const more = { label: '$(ellipsis) Load More Repositories', description: '' };
			const picked = await vscode.window.showQuickPick(items.length === 100 ? [...repositories, more] : repositories, {
				title: 'Select Repository', placeHolder: 'Search by owner or repository', matchOnDescription: true, ignoreFocusOut: true
			});
			if (picked !== more) {
				return picked?.label;
			}
		}
	}

	private async pickSource(token: vscode.CancellationToken, previous?: Source, preset?: string): Promise<SourceSelection | undefined> {
		const options = [
			{ label: '$(github) GitHub Releases', description: 'Public or private repository', value: 'github' },
			{ label: '$(extensions) Open VSX', description: 'Extension ID', value: 'openvsx' },
			{ label: '$(file-zip) VSIX File', description: this.manager.editor.target ? 'Package for the remote host' : 'Local package', value: 'file' },
			{ label: this.manager.editor.target ? '$(folder-opened) Remote Directory' : '$(folder-opened) Local Directory', description: 'Scan for VSIX builds', value: 'directory' },
			{ label: '$(link) Direct VSIX URL', description: 'Permanent HTTPS link', value: 'url' },
			{ label: '$(server) GitHub Enterprise', value: 'enterprise' },
			{ label: '$(repo) Forgejo Releases', value: 'forgejo' },
			{ label: '$(globe) Custom Marketplace', description: 'VS Code gallery API', value: 'marketplace' }
		];
		const picked = preset ? options.find(o => o.value === preset) : await vscode.window.showQuickPick(options, { title: previous ? 'Change Extension Source' : 'Add Extension Source', ignoreFocusOut: true });
		if (!picked) {
			return undefined;
		}
		const kind = picked.value;
		if (kind === 'file' || kind === 'directory') {
			const file = kind === 'file';
			const selected = await vscode.window.showOpenDialog({
				title: picked.label.slice(picked.label.indexOf(' ') + 1), canSelectFiles: file, canSelectFolders: !file,
				canSelectMany: false, filters: file ? { VSIX: ['vsix'] } : undefined
			});
			return selected?.[0] && { source: fileSource(kind, selected[0], this.manager.editor.target?.authority) };
		}
		if (kind === 'url') {
			const url = await input('Direct VSIX URL', 'Permanent .vsix link with ETag or Last-Modified support', previous?.kind === 'url' ? previous.url : undefined);
			return url ? { source: parseSource({ kind, url: url.trim() }) } : undefined;
		}
		let api = githubApi;
		if (kind !== 'github' && kind !== 'openvsx') {
			const prompt = kind === 'enterprise' ? 'https://github.example.com/api/v3' :
				kind === 'forgejo' ? 'https://git.example.com/api/v1' : 'HTTPS gallery service URL';
			const apiUrl = await input('API Address', prompt, previous && 'api' in previous && previous.api !== githubApi ? previous.api : undefined);
			if (!apiUrl) {
				return undefined;
			}
			const url = secureUrl(apiUrl.trim());
			if (url.search) {
				throw new Error('Enter an API address without query parameters.');
			}
			api = url.href.replace(/\/$/, '');
		}
		if (kind === 'openvsx' || kind === 'marketplace') {
			const id = await input('Extension ID', 'publisher.name', previous && 'id' in previous ? previous.id : undefined);
			if (!id) {
				return undefined;
			}
			return { source: kind === 'openvsx' ? { kind, id: validId(id.trim()) } : { kind, api, id: validId(id.trim()) } };
		}
		const auth = await this.accounts.choose(api);
		if (!auth) {
			return undefined;
		}
		const source: GitSource = { kind: kind === 'forgejo' ? kind : 'github', api, repository: '', ...auth };
		let browse = false;
		if (auth.auth !== 'public') {
			const mode = await vscode.window.showQuickPick(['Browse Repositories', 'Enter Repository URL'], { title: 'Select Repository' });
			if (!mode) {
				return undefined;
			}
			browse = mode === 'Browse Repositories';
		}
		const repository = browse ? await this.browse(source, token) : await input('Repository', 'owner/repository, repository URL or release URL',
			previous && 'repository' in previous ? previous.repository : undefined);
		if (!repository) {
			return undefined;
		}
		const ref = repositoryInput(repository, api === githubApi ? 'github.com' : new URL(api).host);
		source.repository = ref.repository;
		return { source, tag: ref.tag };
	}

	async add(token: vscode.CancellationToken, previous?: Entry, imported?: ImportRow & SourceSelection, preset?: string): Promise<void> {
		const selection = imported ?? await this.pickSource(token, previous?.source, preset);
		if (!selection) {
			return;
		}
		const { source, tag } = selection;
		let channel: Channel = imported?.channel ?? 'stable';
		if (!imported && source.kind !== 'file') {
			const selected = await vscode.window.showQuickPick(['Stable', 'Include Pre-Releases'], { title: 'Release Channel' });
			if (!selected) {
				return;
			}
			channel = selected === 'Stable' ? 'stable' : 'preview';
		}
		if (source.kind === 'file') {
			channel = 'preview';
		}
		let builds = await this.manager.builds(source, channel, token, imported?.series, { tag, history: !!imported?.version });
		if (imported?.version) {
			builds = builds.filter(build => build.version === imported.version);
			if (!builds.length) {
				throw new Error(`Version ${imported.version} is not available from this source.`);
			}
		}
		const series = new Set<string>();
		const latest = builds.filter(build => {
			if (series.has(build.series)) {
				return false;
			}
			series.add(build.series);
			return true;
		});
		const candidate = latest.length === 1 ? latest[0] : await chooseVersion(latest, 'Choose Extension Package');
		if (!candidate) {
			return;
		}
		await this.manager.register(source, candidate, channel, token, async (info, existing, build) => {
			const installed = this.manager.editor.installed(info.id);
			const target = this.manager.editor.target;
			const details = [
				target && `Install target: ${target.label} · ${target.platform}`,
				[info.id, info.version, build.tag !== info.version ? build.tag : ''].filter(Boolean).join(' · '),
				'path' in source ? sourceLabel(source) : sourceKey(source),
				source.kind === 'github' || source.kind === 'forgejo' ? `Access: ${source.auth}` : undefined,
				installed ? `Installed: ${installed}` : undefined,
				imported?.version ? 'This version will be pinned.' : undefined,
				imported?.disabled ? 'Disabled in VSIX Manager. Only tracking is available.' : undefined,
				existing && sourceKey(existing.source) !== sourceKey(source) ? `Replaces ${sourceKey(existing.source)} and its rollback history.` : undefined,
				info.dependencies.length ? `Dependencies and pack: ${info.dependencies.join(', ')}` : undefined,
				`SHA-256: ${build.hash}`,
				'Extensions can execute code. Only install from sources you trust. Automatic updates trust future builds from this source.'
			];
			checkCancelled(token);
			const choice = await vscode.window.showWarningMessage(`Manage ${info.title}?`,
				{ modal: true, detail: details.filter(Boolean).join('\n') },
				...(imported?.disabled ? ['Track Only'] : imported?.version ? ['Install & Pin', 'Track Only'] : ['Install Only', 'Install & Auto Update', 'Track Only']));
			if (!choice) {
				return undefined;
			}
			return {
				action: choice === 'Track Only' ? 'track' : 'install',
				autoUpdate: choice === 'Install & Auto Update', groups: imported?.groups, pin: !!imported?.version
			};
		}, previous?.info.id ?? imported?.id);
	}

	async fallback(item: Entry, token: vscode.CancellationToken): Promise<void> {
		const id = item.info.id;
		if (item.fallback) {
			const choice = await vscode.window.showQuickPick(['Swap Priority', 'Replace Fallback…', 'Remove Fallback'], {
				title: `Primary: ${sourceLabel(item.source)} · Fallback: ${sourceLabel(item.fallback.source)}`
			});
			if (!choice) {
				return;
			}
			if (choice !== 'Replace Fallback…') {
				return this.manager.edit(id, entry => {
					if (choice === 'Swap Priority' && entry.fallback) {
						const primary = { source: entry.source, series: entry.series };
						entry.source = entry.fallback.source;
						entry.series = entry.fallback.series;
						entry.fallback = primary;
					} else {
						entry.fallback = undefined;
					}
					entry.usingFallback = false;
					entry.latest = undefined;
				});
			}
		}
		const selection = await this.pickSource(token);
		if (!selection) {
			return;
		}
		const { source, tag } = selection;
		const builds = await this.manager.builds(source, item.channel, token, undefined, { tag });
		const latest = builds.filter((build, i) => builds.findIndex(other => other.series === build.series) === i);
		const chosen = latest.length === 1 ? latest[0] : await chooseVersion(latest, 'Choose Fallback Package');
		if (chosen) {
			await this.manager.setFallback(id, source, chosen, token, async info => !!await vscode.window.showWarningMessage(
				`Trust a fallback for ${info.id}?`,
				{ modal: true, detail: `${sourceKey(source)}\nThis source can supply updates if the primary source has no compatible build. Connection and integrity errors still stop the update.` },
				'Trust Fallback'));
		}
	}

	async adopt(token: vscode.CancellationToken, selectedId?: string): Promise<void> {
		const registered = new Set(this.manager.storage.state.entries.map(item => item.info.id));
		const available = this.manager.editor.target
			? this.manager.unmanaged().map(item => ({ label: item.title, description: item.id, detail: item.version }))
			: vscode.extensions.all.filter(extension =>
				extension.extensionUri.scheme === 'file' && !extension.extensionPath.startsWith(vscode.env.appRoot + path.sep) &&
				!registered.has(extension.id.toLowerCase()) && extension.id !== 'vscode.extension-hub'
			).map(extension => ({
				label: extension.packageJSON.displayName ?? extension.id,
				description: extension.id, detail: extension.packageJSON.version
			}));
		if (!available.length) {
			void vscode.window.showInformationMessage('No unmanaged user extensions found.');
			return;
		}
		const selected = selectedId ? available.filter(item => item.description === selectedId) :
			await vscode.window.showQuickPick(available, { title: 'Manage Installed Extensions', canPickMany: true, matchOnDescription: true });
		for (const item of selected ?? []) {
			checkCancelled(token);
			const id = validId(item.description);
			const option = await vscode.window.showQuickPick(['Open VSX', 'Choose Another Source…'], { title: `Source for ${id}` });
			if (!option) {
				return;
			}
			const selection: SourceSelection | undefined = option === 'Open VSX' ? { source: { kind: 'openvsx', id } } : await this.pickSource(token);
			if (selection) {
				await this.add(token, undefined, { ...selection, id, groups: [] });
			}
		}
	}

	async importVSIXManager(token: vscode.CancellationToken): Promise<void> {
		// Never use a workspace's settings to choose a source for this user's editor.
		const config = vscode.workspace.getConfiguration('vsix');
		const { rows, skipped } = legacySources({
			extensions: config.inspect<unknown[]>('extensions')?.globalValue,
			groups: config.inspect<Record<string, unknown[]>>('groups')?.globalValue,
			sources: config.inspect<Parameters<typeof legacySources>[0]['sources']>('sources')?.globalValue
		});
		if (!rows.length) {
			void vscode.window.showInformationMessage('No supported VSIX Manager user settings found.');
			return;
		}
		const selected = await vscode.window.showQuickPick(rows.map(row => ({
			label: row.id ?? sourceLabel(row.source), detail: sourceKey(row.source),
			description: [row.version, ...row.groups].filter(Boolean).join(' · '), row
		})), {
			title: `Import VSIX Manager · ${skipped} unsupported or alternate entries skipped`,
			placeHolder: 'Select sources to review. Credentials and schedules will not be imported.', canPickMany: true
		});
		for (const { row } of selected ?? []) {
			checkCancelled(token);
			if (row.source.kind === 'github' || row.source.kind === 'forgejo') {
				const auth = await this.accounts.choose(row.source.api);
				if (!auth) {
					continue;
				}
				Object.assign(row.source, auth);
			}
			await this.add(token, undefined, row);
		}
	}

	async exportSources(): Promise<void> {
		const uri = await vscode.window.showSaveDialog({ title: 'Export Extension Hub Sources', filters: { JSON: ['json'] } });
		if (!uri) {
			return;
		}
		const sources = this.manager.storage.state.entries.map(item => ({
			id: item.info.id, source: parseSource(item.source), channel: item.channel, series: item.series, groups: item.groups
		}));
		await vscode.workspace.fs.writeFile(uri, Buffer.from(JSON.stringify({ version: 1, sources }, null, 2)));
	}

	async importSources(token: vscode.CancellationToken): Promise<void> {
		const selected = await vscode.window.showOpenDialog({ title: 'Import Extension Hub Sources', canSelectMany: false, filters: { JSON: ['json'] } });
		if (!selected?.length) {
			return;
		}
		if ((await vscode.workspace.fs.stat(selected[0])).size > 1024 * 1024) {
			throw new Error('Source list exceeds 1 MB.');
		}
		const data = JSON.parse(Buffer.from(await vscode.workspace.fs.readFile(selected[0])).toString());
		if (data?.version !== 1 || !Array.isArray(data.sources)) {
			throw new Error('Choose an Extension Hub export.');
		}
		for (const row of data.sources) {
			checkCancelled(token);
			const source = parseSource(row.source);
			const id = validId(row.id);
			const choice = await vscode.window.showWarningMessage(`Connect to ${sourceLabel(source)}?`,
				{ modal: true, detail: `${id}\n${sourceKey(source)}` }, 'Connect', 'Skip');
			if (!choice) {
				return;
			}
			if (choice === 'Skip') {
				continue;
			}
			if (source.kind === 'github' || source.kind === 'forgejo') {
				const auth = await this.accounts.choose(source.api);
				if (!auth) {
					continue;
				}
				Object.assign(source, auth);
			}
			await this.add(token, undefined, {
				source, id, groups: groups(Array.isArray(row.groups) ? row.groups.join(',') : ''),
				channel: row.channel === 'preview' ? 'preview' : 'stable',
				series: typeof row.series === 'string' ? row.series : undefined
			});
		}
	}
}
