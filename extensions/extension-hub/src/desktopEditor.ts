/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type * as vscode from 'vscode';
import * as path from 'node:path';
import type { Editor, ProfileExtension, RemoteTarget, RuntimeState } from './manager';
import { sha256 } from './model';

interface LoadedExtension {
	id: string;
	version: string;
	active: boolean;
}

type Installation = Pick<ProfileExtension, 'id' | 'version' | 'enabled' | 'installedTimestamp'>;

interface RemoteProfile {
	installed: ProfileExtension[];
	loaded: LoadedExtension[];
}

export async function remoteTarget(api: typeof vscode): Promise<RemoteTarget | undefined> {
	if (!api.env.remoteName) {
		return undefined;
	}
	const target = await api.commands.executeCommand<RemoteTarget>('_extensionHub.remoteTarget');
	if (!target?.authority || !target.home || !target.platform || target.platform === 'unknown' || target.platform === 'undefined') {
		throw new Error('Cannot identify the remote host. Reconnect before managing extensions.');
	}
	return target;
}

export function libraryPath(root: string, target: RemoteTarget | undefined): string {
	// Profile storage stays on the client. Never share auto-update permissions across SSH targets.
	return target ? path.join(root, 'remotes', sha256(JSON.stringify([target.authority, target.home, target.platform]))) : root;
}

export class DesktopEditor implements Editor {
	private readonly profile = new Map<string, Installation>();
	private remoteInventory?: readonly ProfileExtension[];
	private readonly replaced = new Set<string>();
	private loaded = new Map<string, LoadedExtension>();
	private pending = Promise.resolve();

	constructor(private readonly api: typeof vscode, private readonly output: vscode.OutputChannel, readonly target?: RemoteTarget) {
		if (!!api.env.remoteName !== !!target) {
			throw new Error('Extension host does not match the window.');
		}
	}

	get inventory(): readonly ProfileExtension[] | undefined {
		return this.remoteInventory;
	}

	private running(id: string): LoadedExtension | undefined {
		if (this.target) {
			return this.loaded.get(id);
		}
		const extension = this.api.extensions.getExtension(id);
		return extension && { id, version: extension.packageJSON.version, active: extension.isActive };
	}

	get version(): string {
		return this.api.version;
	}

	// Serialize snapshots so a focus or extension event cannot overwrite a newer installation.
	async refresh(ids: string[]): Promise<void> {
		if (!this.target && !ids.length) {
			return;
		}
		const read = this.pending.then(async () => {
			let rows: Installation[];
			let keys: Iterable<string> = ids;
			if (this.target) {
				const remote = await this.api.commands.executeCommand<RemoteProfile>('_extensionHub.remoteProfile', this.target.authority);
				this.loaded = new Map(remote.loaded.map(extension => [extension.id, extension]));
				this.remoteInventory = remote.installed.sort((a, b) => a.title.localeCompare(b.title));
				rows = remote.installed;
				keys = new Set([...this.profile.keys(), ...rows.map(row => row.id)]);
			} else {
				rows = await this.api.commands.executeCommand<Installation[]>('_extensionHub.getInstalled', ids);
			}
			const snapshot = new Map(rows.map(row => [row.id, row]));
			for (const id of keys) {
				const next = snapshot.get(id);
				const previous = this.profile.get(id);
				if (!next) {
					this.profile.delete(id);
					this.replaced.delete(id);
					continue;
				}
				if (previous?.version !== next.version) {
					this.replaced.delete(id);
				} else if (previous.installedTimestamp !== next.installedTimestamp && this.running(id)?.active) {
					this.replaced.add(id);
				}
				this.profile.set(id, next);
			}
		});
		this.pending = read.catch(() => undefined);
		return read;
	}

	installed(id: string): string | undefined {
		return this.profile.get(id)?.version;
	}

	runtime(id: string): RuntimeState {
		const installed = this.profile.get(id);
		const extension = this.running(id);
		const loaded = extension?.version;
		const disabled = installed?.enabled === false;
		if (loaded) {
			if (!installed || loaded !== installed.version || disabled) {
				return { loaded, disabled, action: this.target ? 'Reload Window' : 'Restart Extensions' };
			}
			// A rebuild can change contributions without changing the manifest version.
			if (this.replaced.has(id) && extension?.active) {
				return { loaded, disabled, action: 'Reload Window' };
			}
		}
		return { loaded, disabled };
	}

	async install(file: string, id: string): Promise<void> {
		const before = this.running(id);
		const active = before?.active && before.version;
		const previous = this.profile.get(id);
		try {
			if (this.target) {
				await this.api.commands.executeCommand('_extensionHub.installRemote', this.target.authority, this.api.Uri.file(file), id);
			} else {
				await this.api.commands.executeCommand('workbench.extensions.installExtension', this.api.Uri.file(file));
			}
		} finally {
			await this.refresh([id]);
		}
		const installed = this.profile.get(id);
		if (previous?.installedTimestamp && previous.version === installed?.version && previous.installedTimestamp === installed.installedTimestamp) {
			throw new Error(`VSKode did not replace ${id} in the current profile.`);
		}
		if (active && active === installed?.version) {
			this.replaced.add(id);
		}
	}

	async uninstall(id: string): Promise<void> {
		try {
			if (this.target) {
				await this.api.commands.executeCommand('_extensionHub.uninstallRemote', this.target.authority, id);
			} else {
				await this.api.commands.executeCommand('workbench.extensions.uninstallExtension', id);
			}
		} finally {
			await this.refresh([id]);
		}
	}

	log(message: string): void {
		this.output.appendLine(`${new Date().toISOString()}  ${message}`);
	}

	keepVersions(): number {
		return this.api.workspace.getConfiguration('extensionHub').get('cacheVersions', 3);
	}
}
