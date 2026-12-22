/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as semver from 'semver';
import type { CancellationToken } from 'vscode';
import { buildOnly, canAutoUpdate, errorMessage, hasUpdate, selectBuilds, sourceKey, type Candidate, type Channel, type Entry, type InstalledBuild, type PackageInfo, type Source } from './model';
import { Sources, type ReleaseQuery } from './sources';
import { Storage } from './storage';
import { checkCancelled, fileHash, inspectVsix, verifyPackage } from './vsix';

export interface RuntimeState {
	loaded?: string;
	disabled?: boolean;
	action?: 'Restart Extensions' | 'Reload Window';
}

export interface RemoteTarget {
	authority: string;
	label: string;
	platform: string;
	home: string;
}

export interface ProfileExtension {
	id: string;
	title: string;
	description?: string;
	version: string;
	enabled: boolean;
	installedTimestamp?: number;
}

export interface Editor {
	version: string;
	readonly target?: RemoteTarget;
	readonly inventory?: readonly ProfileExtension[];
	refresh(ids: string[]): Promise<void>;
	installed(id: string): string | undefined;
	runtime(id: string): RuntimeState;
	install(file: string, id: string): Promise<void>;
	uninstall(id: string): Promise<void>;
	log(message: string): void;
	keepVersions(): number;
}

export interface Registration {
	action: 'install' | 'track';
	autoUpdate: boolean;
	groups?: string[];
	pin?: boolean;
}

interface Prepared {
	info: PackageInfo;
	build: InstalledBuild;
	file: string;
}

type Progress = (message: string) => void;
type Operation = 'check' | 'auto' | 'install' | 'update';
interface Summary {
	changed: number;
	available: number;
	failed: number;
}

export class Manager {
	readonly changed = new Set<string>();

	constructor(
		readonly storage: Storage,
		readonly sources: Sources,
		readonly editor: Editor,
	) { }

	unmanaged(): ProfileExtension[] {
		const registered = new Set(this.storage.state.entries.map(item => item.info.id));
		return (this.editor.inventory ?? []).filter(item => !registered.has(item.id));
	}

	entry(id: string): Entry {
		const item = this.storage.state.entries.find(entry => entry.info.id === id);
		if (!item) {
			throw new Error('Source no longer registered. Refresh the library.');
		}
		return item;
	}

	private record(id: string, message: string, failed = false): void {
		this.editor.log(`${id} — ${message}`);
		this.storage.state.activity.unshift({ id, date: Date.now(), message, failed });
		this.storage.state.activity.length = Math.min(this.storage.state.activity.length, 200);
	}

	async edit(id: string, change: (item: Entry) => void): Promise<void> {
		await this.storage.write(async () => change(this.entry(id)));
	}

	async builds(source: Source, channel: Channel, token: CancellationToken, series?: string, query?: ReleaseQuery): Promise<Candidate[]> {
		const listing = await this.sources.list(source, token, query);
		const builds = selectBuilds(listing, channel, this.sources.platform, series);
		if (!builds.length && channel === 'stable' && selectBuilds(listing, 'preview', this.sources.platform, series).length) {
			throw new Error('Only pre-release builds are available. Choose Include Pre-Releases to see them.');
		}
		if (!builds.length) {
			throw new Error(`No compatible ${channel === 'stable' ? 'stable ' : ''}VSIX found for ${this.sources.platform}.`);
		}
		return builds;
	}

	private async prepare<T>(source: Source, candidate: Candidate, expectedId: string | undefined, token: CancellationToken,
		channel: Channel, use: (pkg: Prepared) => Promise<T>): Promise<T> {
		return this.storage.stage(async file => {
			await this.sources.download(source, candidate, file, token);
			const hash = await fileHash(file, token);
			if (candidate.digest && hash !== candidate.digest) {
				throw new Error('VSIX checksum mismatch. Installation stopped.');
			}
			const info = await inspectVsix(file, this.editor.version, this.sources.platform, token);
			const version = candidate.fileVersion === info.version ? candidate.fileVersion : candidate.version;
			verifyPackage(info, expectedId ?? ('id' in source ? source.id : undefined), version);
			if (channel === 'stable' && (candidate.preview || semver.prerelease(info.version))) {
				throw new Error('The package contains a pre-release version. Choose Include Pre-Releases to install it.');
			}
			checkCancelled(token);
			return use({ file, info, build: { ...buildOnly(candidate), version: info.version, hash } });
		});
	}

	async setFallback(id: string, source: Source, candidate: Candidate, token: CancellationToken, confirm: (info: PackageInfo) => Promise<boolean>): Promise<void> {
		const primary = sourceKey(this.entry(id).source);
		if (primary === sourceKey(source)) {
			throw new Error('Choose a different fallback source.');
		}
		await this.prepare(source, candidate, id, token, this.entry(id).channel, async pkg => {
			if (await confirm(pkg.info)) {
				checkCancelled(token);
				await this.edit(id, entry => {
					if (primary !== sourceKey(entry.source)) {
						throw new Error('Source changed in another window.');
					}
					entry.fallback = { source, series: candidate.series };
				});
			}
		});
	}

	async register(source: Source, candidate: Candidate, channel: Channel, token: CancellationToken,
		confirm: (info: PackageInfo, existing: Entry | undefined, build: InstalledBuild) => Promise<Registration | undefined>,
		expectedId?: string): Promise<void> {
		await this.prepare(source, candidate, expectedId, token, channel, async pkg => {
			const id = pkg.info.id;
			await this.editor.refresh([id]);
			const previous = this.storage.state.entries.find(item => item.info.id === id);
			const decision = await confirm(pkg.info, previous, pkg.build);
			if (!decision) {
				return;
			}
			await this.storage.write(async () => {
				checkCancelled(token);
				const entries = this.storage.state.entries;
				const index = entries.findIndex(entry => entry.info.id === id);
				const existing = entries[index];
				if (JSON.stringify(previous) !== JSON.stringify(existing)) {
					throw new Error('Source changed in another window. Review it again.');
				}
				const same = existing && sourceKey(existing.source) === sourceKey(source) && existing.series === candidate.series;
				const entry: Entry = {
					info: pkg.info, source, channel, series: candidate.series,
					groups: decision.groups ?? existing?.groups ?? [], paused: false,
					autoUpdate: decision.autoUpdate && decision.action === 'install', pinned: !!decision.pin && decision.action === 'install',
					current: same ? existing.current : undefined, previous: same ? existing.previous : [],
					fallback: same ? existing.fallback : undefined,
					latest: buildOnly(pkg.build), checked: Date.now()
				};
				if (decision.action === 'install') {
					await this.apply(entry, pkg, token);
				} else {
					this.record(id, 'Source registered');
				}
				if (index === -1) {
					entries.push(entry);
				} else {
					entries[index] = entry;
				}
			});
		});
	}

	private async install(id: string, build: InstalledBuild): Promise<void> {
		await this.editor.install(this.storage.file(build), id);
		if (this.editor.installed(id) !== build.version) {
			throw new Error(`Could not verify ${id} ${build.version} in the current profile.`);
		}
		this.changed.add(id);
	}

	private async apply(item: Entry, pkg: Prepared, token: CancellationToken, cached?: 'rollback' | 'reinstall'): Promise<void> {
		const { build, file, info } = pkg;
		const current = item.current;
		const installed = this.editor.installed(info.id);
		checkCancelled(token);
		if (!cached) {
			await this.storage.archive(file, build);
		}
		try {
			await this.install(info.id, build);
		} catch (error) {
			// Reinstalling the same version can remove the old files before extraction completes.
			if (current && current.hash !== build.hash && (current.version === build.version || !this.editor.installed(info.id))) {
				try {
					const old = this.storage.file(current);
					if (await fileHash(old, token) !== current.hash) {
						throw new Error('Cached package checksum mismatch.');
					}
					await this.install(info.id, current);
					this.record(info.id, `Restored ${current.version} after a failed install`);
				} catch (restoreError) {
					throw new Error(`${errorMessage(error)} Recovery failed: ${errorMessage(restoreError)}`);
				}
			}
			throw error;
		}
		const history = current ? [current, ...item.previous] : item.previous;
		item.previous = history.filter(p => p.hash !== build.hash).slice(0, this.editor.keepVersions());
		item.current = build;
		item.removed = undefined;
		item.info = info;
		item.error = undefined;
		if (cached !== 'reinstall') {
			item.ignored = undefined;
		}
		const action = cached === 'rollback' ? 'Rolled back to' : cached === 'reinstall' ? 'Reinstalled' : installed ? 'Updated to' : 'Installed';
		this.record(info.id, `${action} ${info.version} · ${build.tag}`);
	}

	async rollback(id: string, hash: string, token: CancellationToken): Promise<void> {
		return this.installCached(id, hash, token, 'rollback');
	}

	async reinstall(id: string, hash: string, token: CancellationToken): Promise<void> {
		return this.installCached(id, hash, token, 'reinstall');
	}

	private async installCached(id: string, hash: string, token: CancellationToken, action: 'rollback' | 'reinstall'): Promise<void> {
		await this.storage.write(async () => {
			const item = this.entry(id);
			const build = action === 'rollback' ? item.previous.find(entry => entry.hash === hash) : item.current;
			if (!build || build.hash !== hash || (action === 'reinstall' && item.paused)) {
				throw new Error('Cached version no longer available.');
			}
			const file = this.storage.file(build);
			if (await fileHash(file, token) !== hash) {
				throw new Error('Cached package checksum mismatch.');
			}
			const info = await inspectVsix(file, this.editor.version, this.sources.platform, token);
			verifyPackage(info, id, build.version);
			await this.apply(item, { file, build, info }, token, action);
			if (action === 'rollback') {
				item.pinned = true;
			}
		});
	}

	async installVersion(id: string, candidate: Candidate, token: CancellationToken, expectedSource: Source): Promise<void> {
		await this.storage.write(async () => {
			const item = this.entry(id);
			if (item.paused || sourceKey(item.source) !== sourceKey(expectedSource) || candidate.series !== item.series) {
				throw new Error('This source changed or is paused.');
			}
			await this.prepare(item.source, candidate, id, token, item.channel, pkg => this.apply(item, pkg, token));
			item.pinned = true;
		});
	}

	async remove(ids: string[], uninstall: boolean): Promise<void> {
		await this.storage.write(async () => {
			for (const id of ids) {
				const item = this.storage.state.entries.find(entry => entry.info.id === id);
				if (!item && !(uninstall && this.editor.inventory?.some(extension => extension.id === id))) {
					throw new Error('Extension no longer available. Refresh the library.');
				}
				if (uninstall) {
					await this.editor.uninstall(id);
					if (this.editor.installed(id)) {
						throw new Error(`Could not verify removal of ${id} from the current profile.`);
					}
					this.changed.add(id);
					if (item) {
						item.autoUpdate = false;
						item.removed = true;
						item.pinned = false;
					}
					this.record(id, 'Uninstalled');
				} else {
					this.storage.state.entries = this.storage.state.entries.filter(e => e !== item);
					this.record(id, 'Stopped managing');
				}
				await this.storage.checkpoint();
			}
		});
	}

	private async checkEntry(item: Entry, source: Source, candidate: Candidate, action: Operation, installed: string | undefined,
		token: CancellationToken, result: Summary, prepared?: Prepared): Promise<void> {
		const id = item.info.id;
		const previous = item.latest;
		if ((!candidate.version || candidate.fileVersion) && previous?.key === candidate.key) {
			candidate.version = previous.version;
		}
		if (!candidate.version && !prepared) {
			// Some projects publish a fixed asset name instead of a versioned one.
			return this.prepare(source, candidate, id, token, item.channel, pkg => this.checkEntry(item, source, candidate, action, installed, token, result, pkg));
		}
		item.latest = buildOnly(prepared?.build ?? candidate);
		item.checked = Date.now();
		item.error = undefined;
		const update = hasUpdate(item, installed);
		if (action !== 'install' && !(action === 'update' && update) && !(action === 'auto' && !this.editor.runtime(id).disabled && canAutoUpdate(item, installed))) {
			if (update && previous?.key !== item.latest.key) {
				result.available++;
			}
			return;
		}
		const install = async (pkg: Prepared) => {
			await this.editor.refresh([id]);
			if (this.editor.installed(id) !== installed || (action === 'auto' && this.editor.runtime(id).disabled)) {
				throw new Error('Installed version changed during download. Retry after refreshing.');
			}
			if (action === 'auto' && pkg.info.dependencies.some(dep => !item.info.dependencies.includes(dep))) {
				throw new Error('New dependencies require a manual update.');
			}
			if (action !== 'install' && pkg.build.hash === item.current?.hash && installed === item.current.version) {
				item.current = pkg.build;
				return;
			}
			await this.apply(item, pkg, token);
			result.changed++;
		};
		return prepared ? install(prepared) : this.prepare(source, candidate, id, token, item.channel, install);
	}

	async run(action: Operation, token: CancellationToken, progress: Progress,
		selection?: readonly string[], cutoff?: number): Promise<Summary> {
		const result = { changed: 0, available: 0, failed: 0 };
		await this.storage.write(async () => {
			const library = this.storage.state;
			if (cutoff !== undefined && library.lastCheck && library.lastCheck >= cutoff && library.lastCheck <= Date.now()) {
				return;
			}
			const listings = new Map<string, Promise<Candidate[]>>();
			const latest = async (source: Source, series: string, channel: Channel): Promise<Candidate | undefined> => {
				const key = JSON.stringify(source);
				const listing = listings.get(key) ?? this.sources.list(source, token);
				listings.set(key, listing);
				const builds = await listing;
				if (source.kind === 'file' && builds.some(build => build.series !== series)) {
					throw new Error('The selected file now contains a different extension.');
				}
				return selectBuilds(builds, channel, this.sources.platform, series)[0];
			};
			const items = library.entries.filter(e => !e.paused && (!selection || selection.includes(e.info.id)));
			for (const [index, item] of items.entries()) {
				const id = item.info.id;
				const installed = this.editor.installed(id);
				checkCancelled(token);
				if ((action === 'update' && (!installed || item.pinned)) || (action === 'install' && installed)) {
					continue;
				}
				progress(`${index + 1}/${items.length} · ${id}`);
				try {
					// One repository or directory may contain many managed extensions.
					let source = item.source;
					let candidate = await latest(source, item.series, item.channel);
					if (!candidate && item.fallback) {
						source = item.fallback.source;
						candidate = await latest(source, item.fallback.series, item.channel);
					}
					if (!candidate) {
						throw new Error(`No compatible build for ${id} in this source.`);
					}
					item.usingFallback = source !== item.source;
					await this.checkEntry(item, source, { ...candidate }, action, installed, token, result);
				} catch (error) {
					checkCancelled(token);
					item.error = errorMessage(error);
					this.record(id, item.error, true);
					result.failed++;
				}
				// Persist external side effects even if the next download is canceled.
				if (action !== 'check') {
					await this.storage.checkpoint();
				}
			}
			if (!selection) {
				library.lastCheck = Date.now();
			}
		});
		return result;
	}
}
