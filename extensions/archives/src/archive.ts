import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { Worker } from 'node:worker_threads';
import type { CancellationToken } from 'vscode';

export type Request =
	| { action: 'compress'; paths: string[]; format: 'zip' | '7z' | 'tar' | 'tar.gz'; password?: string }
	| { action: 'preview' | 'extract'; archive: string; selected?: string[]; password?: string };

export interface Entry {
	name: string;
	size: number;
	directory: boolean;
	data?: Uint8Array;
}

export function validateName(name: string): void {
	const parts = name.split('/');
	if (parts.length > 64 || parts.some(part => !part || part === '.' || /[. ]$/.test(part)
		|| /[\\:*?"<>|\x00-\x1f]/.test(part) || /^(con|nul|prn|aux|com\d|lpt\d)(\.|$)/i.test(part))) {
		throw new Error('안전하지 않거나 지원되지 않는 파일 경로가 있습니다.');
	}
}

export function runWorker(request: Request, token?: CancellationToken): Promise<Entry[]> {
	return new Promise((resolve, reject) => {
		if (token?.isCancellationRequested) {
			reject(new Error('압축 작업이 취소되었습니다.'));
			return;
		}
		const worker = new Worker(path.join(__dirname, 'worker.js'), { workerData: request });
		const cancel = token?.onCancellationRequested(() => worker.terminate());
		worker.once('message', (entries: Entry[]) => {
			resolve(entries);
			void worker.terminate();
		});
		worker.once('error', reject);
		worker.once('exit', () => {
			cancel?.dispose();
			reject(new Error('압축 작업이 중단되었습니다.'));
		});
	});
}

// Only materialize validated regular files. Never merge with an existing directory.
export async function saveEntries(destination: string, entries: Entry[]): Promise<void> {
	for (const entry of entries) {
		validateName(entry.name);
	}
	await fs.mkdir(destination, { mode: 0o700 });
	try {
		const created = new Set<string>();
		for (const entry of entries) {
			const parts = entry.name.split('/');
			const leaf = entry.directory ? undefined : parts.pop();
			let parent = destination;
			for (const part of parts) {
				parent = path.join(parent, part);
				if (!created.has(parent)) {
					await fs.mkdir(parent);
					created.add(parent);
				}
			}
			if (leaf && entry.data) {
				await fs.writeFile(path.join(parent, leaf), entry.data, { flag: 'wx', mode: 0o600 });
			}
		}
	} catch (error) {
		await fs.rm(destination, { recursive: true, force: true });
		throw error;
	}
}
