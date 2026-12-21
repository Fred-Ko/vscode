/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { checksumPattern, type Library, type InstalledBuild, validId, parseSource } from './model';

function empty(): Library {
	return { version: 1, entries: [], activity: [] };
}

/** Profile-local data. A second window must re-read after acquiring the writer lock. */
export class Storage {
	private readonly index: string;
	private readonly lock: string;
	private readonly cache: string;
	private writing = false;
	state: Library = empty();

	constructor(root: string) {
		this.index = path.join(root, 'library.json');
		this.lock = path.join(root, 'library.lock');
		this.cache = path.join(root, 'packages');
	}

	async reload(): Promise<void> {
		if (!this.writing) {
			this.state = await this.read();
		}
	}

	private async read(): Promise<Library> {
		try {
			const data: Library = JSON.parse(await fs.readFile(this.index, 'utf8'));
			if (data.version !== 1 || !Array.isArray(data.entries) || !Array.isArray(data.activity)) {
				throw new Error('Invalid Extension Hub library. No changes were made.');
			}
			for (const item of data.entries) {
				validId(item.info.id);
				parseSource(item.source);
				if (item.fallback) {
					parseSource(item.fallback.source);
				}
			}
			return data;
		} catch (error) {
			if (error.code === 'ENOENT') {
				return empty();
			}
			throw error;
		}
	}

	private async save(): Promise<void> {
		const temp = `${this.index}.${randomUUID()}.tmp`;
		try {
			await fs.writeFile(temp, JSON.stringify(this.state), { flag: 'wx', mode: 0o600 });
			await fs.rename(temp, this.index);
		} finally {
			await fs.rm(temp, { force: true });
		}
	}

	private async acquire(): Promise<void> {
		await fs.mkdir(this.cache, { recursive: true, mode: 0o700 });
		const create = () => fs.writeFile(this.lock, String(process.pid), { flag: 'wx', mode: 0o600 });
		try {
			await create();
		} catch (error) {
			if (error.code !== 'EEXIST') {
				throw error;
			}
			const pid = Number(await fs.readFile(this.lock, 'utf8'));
			if (Number.isInteger(pid) && pid > 0) {
				try {
					process.kill(pid, 0);
				} catch (e) {
					if (e.code === 'ESRCH') {
						await fs.unlink(this.lock);
						return create();
					}
				}
			}
			throw new Error('Extension Hub is busy in another window. Try again shortly.');
		}
	}

	async write<T>(work: () => Promise<T>): Promise<T> {
		if (this.writing) {
			throw new Error('Another Extension Hub operation is running.');
		}
		this.writing = true;
		try {
			await this.acquire();
			try {
				this.state = await this.read();
				const result = await work();
				await this.save();
				await this.cleanup().catch(() => undefined);
				return result;
			} finally {
				await fs.rm(this.lock, { force: true });
			}
		} finally {
			this.writing = false;
		}
	}

	/** Checkpoint after an editor-side change, even if a later item is canceled. */
	async checkpoint(): Promise<void> {
		if (!this.writing) {
			throw new Error('Library lock required.');
		}
		await this.save();
	}

	file(build: Pick<InstalledBuild, 'hash'>): string {
		if (!checksumPattern.test(build.hash)) {
			throw new Error('Invalid package checksum.');
		}
		return path.join(this.cache, `${build.hash}.vsix`);
	}

	async stage<T>(work: (file: string) => Promise<T>): Promise<T> {
		await fs.mkdir(this.cache, { recursive: true, mode: 0o700 });
		const file = path.join(this.cache, `${randomUUID()}.tmp.vsix`);
		try {
			return await work(file);
		} finally {
			await fs.rm(file, { force: true });
		}
	}

	async archive(file: string, build: InstalledBuild): Promise<void> {
		await fs.rename(file, this.file(build));
	}

	private async cleanup(): Promise<void> {
		const keep = new Set<string>();
		for (const item of this.state.entries) {
			for (const build of item.previous) {
				keep.add(build.hash);
			}
			if (item.current) {
				keep.add(item.current.hash);
			}
		}
		for (const name of await fs.readdir(this.cache)) {
			const hash = /^([a-f0-9]{64})\.vsix$/.exec(name)?.[1];
			if (hash && !keep.has(hash)) {
				await fs.rm(path.join(this.cache, name), { force: true });
			}
		}
	}
}
