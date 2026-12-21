/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type * as vscode from 'vscode';
import type { Editor, RuntimeState } from './manager';

interface ProfileExtension {
	id: string;
	version: string;
	enabled: boolean;
	installedTimestamp?: number;
}

export class DesktopEditor implements Editor {
	private readonly profile = new Map<string, ProfileExtension>();
	private readonly replaced = new Set<string>();
	private pending = Promise.resolve();

	constructor(private readonly api: typeof vscode, private readonly output: vscode.OutputChannel) { }

	get version(): string {
		return this.api.version;
	}

	// Serialize snapshots so a focus or extension event cannot overwrite a newer installation.
	async refresh(ids: string[]): Promise<void> {
		if (!ids.length) {
			return;
		}
		const read = this.pending.then(async () => {
			const rows = await this.api.commands.executeCommand<ProfileExtension[]>('_extensionHub.getInstalled', ids);
			const snapshot = new Map(rows.map(row => [row.id, row]));
			for (const id of ids) {
				const next = snapshot.get(id);
				const previous = this.profile.get(id);
				if (!next) {
					this.profile.delete(id);
					this.replaced.delete(id);
					continue;
				}
				if (previous?.version !== next.version) {
					this.replaced.delete(id);
				} else if (previous.installedTimestamp !== next.installedTimestamp && this.api.extensions.getExtension(id)?.isActive) {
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
		const extension = this.api.extensions.getExtension(id);
		const loaded = extension?.packageJSON.version as string | undefined;
		const disabled = installed?.enabled === false;
		if (!this.api.env.remoteName && loaded) {
			if (!installed || loaded !== installed.version || disabled) {
				return { loaded, disabled, action: 'Restart Extensions' };
			}
			// A rebuild can change contributions without changing the manifest version.
			if (this.replaced.has(id) && extension?.isActive) {
				return { loaded, disabled, action: 'Reload Window' };
			}
		}
		return { loaded, disabled };
	}

	async install(file: string, id: string): Promise<void> {
		const before = this.api.extensions.getExtension(id);
		const active = before?.isActive && before.packageJSON.version;
		const previous = this.profile.get(id);
		try {
			await this.api.commands.executeCommand('workbench.extensions.installExtension', this.api.Uri.file(file));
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
			await this.api.commands.executeCommand('workbench.extensions.uninstallExtension', id);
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
