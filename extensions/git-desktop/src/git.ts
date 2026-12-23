/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import type { CancellationToken } from 'vscode';
import type { GitDesktopFile, GitDesktopCommit } from '../../../src/vs/workbench/contrib/gitDesktop/common/gitDesktopProtocol';

const maxOutput = 16 * 1024 * 1024;

export class SizeLimitError extends Error {
	constructor() {
		super('Git 출력이 너무 큽니다. 파일 범위를 줄이고 다시 시도하세요.');
	}
}

export function digest(input: string | Buffer): string {
	return createHash('sha256').update(input).digest('hex');
}

export function objectId(ref: string): string {
	if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(ref)) {
		throw new Error('올바른 커밋 ID를 선택하세요.');
	}
	return ref;
}

/** Git paths are relative to this worktree. Never interpret a filename as a revision or pathspec. */
export function localFile(root: string, name: string): string {
	if (!name || name.includes('\0') || path.isAbsolute(name) || name.split('/').some(part => !part || part === '.' || part === '..' || /^\.git$/i.test(part))) {
		throw new Error('저장소 안의 파일만 선택할 수 있습니다.');
	}
	const absolute = path.resolve(root, name);
	const relative = path.relative(root, absolute);
	if (!relative || relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) {
		throw new Error('저장소 밖의 파일은 열 수 없습니다.');
	}
	return absolute;
}

interface Options {
	readonly input?: string;
	readonly max?: number;
	readonly token?: CancellationToken;
	readonly codes?: number[];
}

/** Local, non-interactive operations. The built-in Git API handles credentials and network operations. */
export class Git {
	constructor(readonly executable: string, readonly root: string) { }

	async run(args: readonly string[], options: Options = {}): Promise<Buffer> {
		if (options.token?.isCancellationRequested) {
			throw new Error('취소되었습니다.');
		}
		return new Promise<Buffer>((resolve, reject) => {
			const env: NodeJS.ProcessEnv = { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_LITERAL_PATHSPECS: '1', GIT_OPTIONAL_LOCKS: '0', LC_ALL: 'C' };
			for (const name of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR', 'GIT_PREFIX', 'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_GLOB_PATHSPECS', 'GIT_NOGLOB_PATHSPECS', 'GIT_ICASE_PATHSPECS']) {
				delete env[name];
			}
			const child = spawn(this.executable, ['-c', 'color.ui=false', '-c', 'core.quotePath=true', '--no-pager', ...args], {
				cwd: this.root, windowsHide: true, shell: false, env
			});
			let failed: Error | undefined;
			const stop = (error: Error) => {
				failed ??= error;
				child.kill();
			};
			const subscription = options.token?.onCancellationRequested(() => stop(new Error('취소되었습니다.')));
			const chunks: Buffer[] = [];
			let bytes = 0;
			let diagnostic = '';
			child.on('error', error => { failed = error; });
			child.stdin.on('error', () => { /* Git may exit before consuming a rejected patch. */ });
			child.stdout.on('data', (chunk: Buffer) => {
				bytes += chunk.byteLength;
				if (bytes > (options.max ?? maxOutput)) {
					stop(new SizeLimitError());
				} else {
					chunks.push(chunk);
				}
			});
			child.stderr.setEncoding('utf8');
			child.stderr.on('data', (text: string) => {
				if (diagnostic.length < 4096) {
					diagnostic += text.slice(0, 4096);
				}
			});
			child.on('close', code => {
				subscription?.dispose();
				if (failed) {
					reject(failed);
				} else if (code !== 0 && (code === null || !options.codes?.includes(code))) {
					const message = diagnostic.trim().replace(/(https?:\/\/)[^/\s@]+@/gi, '$1').replace(/[\x00-\x08\x0b-\x1f]/g, ' ');
					reject(new Error(message || `git ${args[0]} 작업을 완료하지 못했습니다.`));
				} else {
					resolve(Buffer.concat(chunks));
				}
			});
			child.stdin.end(options.input);
		});
	}

	async text(args: readonly string[], options?: Options): Promise<string> {
		const value = await this.run(args, options);
		return value.toString('utf8');
	}

	async gitPath(name: string): Promise<string> {
		const target = (await this.text(['rev-parse', '--git-path', name])).replace(/\r?\n$/, '');
		return path.resolve(this.root, target);
	}

	async status(token?: CancellationToken) {
		const output = await this.text(['status', '--porcelain=v2', '--branch', '-z', '--untracked-files=all', '--renames'], { token });
		return parseStatus(output);
	}

	async history(count: number, filter: 'all' | 'branch' | 'mine', head: string, token?: CancellationToken): Promise<GitDesktopCommit[]> {
		if (!head && filter !== 'all') {
			return [];
		}
		const args = ['log', '--topo-order', '--decorate=short', '-z', '--format=%H%x00%P%x00%an%x00%at%x00%s%x00%D', '-n', String(Math.min(5000, Math.max(1, Math.trunc(count) || 100)))];
		if (filter === 'mine') {
			const email = (await this.text(['config', '--get', 'user.email'], { codes: [1] })).trim();
			if (!email) {
				throw new Error('Git의 user.email을 설정하세요.');
			}
			args.push('--fixed-strings', '--author=<' + email + '>');
		}
		if (filter === 'all') {
			args.push('--branches', '--tags', '--remotes');
		}
		if (head) {
			args.push(objectId(head));
		}
		const raw = (await this.text([...args, '--'], { token })).split('\0');
		const result: GitDesktopCommit[] = [];
		for (let i = 0; i + 5 < raw.length; i += 6) {
			const [id, parents, author, time, message, references] = raw.slice(i, i + 6);
			result.push({
				id: objectId(id), parents: parents.split(' ').filter(Boolean), message, author,
				timestamp: Number(time) * 1000, refs: references.split(', ').filter(Boolean).map(ref => ref.replace(/^HEAD -> /, ''))
			});
		}
		return result;
	}

	async parent(commit: string, token?: CancellationToken): Promise<string | undefined> {
		const line = await this.text(['rev-list', '--parents', '-n', '1', objectId(commit), '--'], { token });
		return line.trim().split(' ')[1];
	}

	async commitFiles(commit: string, token?: CancellationToken): Promise<GitDesktopFile[]> {
		const parent = await this.parent(commit, token);
		const revisions = parent ? [parent, commit] : ['--root', commit];
		const output = await this.text(['diff-tree', '-r', '--raw', '--abbrev=8', '--numstat', '-z', '-M',
			'--no-ext-diff', '--no-textconv', '--no-commit-id', ...revisions, '--'], { token });
		return parseCommitFiles(output);
	}
}

/** --raw and --numstat share a single diff. Both use NUL paths, including both names of renames. */
export function parseCommitFiles(output: string): GitDesktopFile[] {
	const parts = output.split('\0');
	const files: GitDesktopFile[] = [];
	const positions = new Map<string, number>();
	let i = 0;
	while (parts[i]?.startsWith(':')) {
		const header = parts[i++];
		const index = header[header.lastIndexOf(' ') + 1];
		const rename = index === 'R' || index === 'C';
		const original = rename ? parts[i++] : undefined;
		const path = parts[i++];
		positions.set(path, files.length);
		files.push({ path, original, index, worktree: '.', submodule: /^(:160000 |:\d+ 160000 )/.test(header) || undefined });
	}
	while (parts[i]) {
		const record = parts[i++];
		const stats = /^(\d+|-)\t(\d+|-)\t/.exec(record);
		if (!stats) {
			break;
		}
		let path = record.slice(stats[0].length);
		if (!path) {
			i++; // original path
			path = parts[i++];
		}
		const pos = positions.get(path);
		if (pos !== undefined && stats[1] !== '-' && stats[2] !== '-') {
			files[pos] = { ...files[pos], stats: { insertions: Number(stats[1]), deletions: Number(stats[2]) } };
		}
	}
	return files;
}

/** Parse porcelain v2 with NUL records, including spaces, tabs and both sides of renames. */
export function parseStatus(raw: string) {
	let head = '', branch = '', upstream = '', ahead = 0, behind = 0;
	const records = raw.split('\0');
	const files: GitDesktopFile[] = [];
	const deletions = new Map<string, number>();
	for (let i = 0; i < records.length; i++) {
		const row = records[i];
		if (!row) {
			continue;
		}
		if (row.startsWith('# branch.oid ')) {
			head = row.slice(13) === '(initial)' ? '' : row.slice(13);
		} else if (row.startsWith('# branch.head ')) {
			branch = row.slice(14) === '(detached)' ? '' : row.slice(14);
		} else if (row.startsWith('# branch.upstream ')) {
			upstream = row.slice(18);
		} else if (row.startsWith('# branch.ab ')) {
			const match = /^# branch\.ab \+(\d+) -(\d+)/.exec(row);
			if (match) {
				ahead = Number(match[1]);
				behind = Number(match[2]);
			}
		} else if (row.startsWith('? ')) {
			const path = row.slice(2);
			const index = deletions.get(path);
			// git rm --cached leaves an indexed deletion and an untracked file at the same path.
			if (index !== undefined) {
				files[index] = { ...files[index], worktree: '?' };
			} else {
				files.push({ path, index: '.', worktree: '?' });
			}
		} else if (/^[12u] /.test(row)) {
			const fields = row.split(' ');
			const offset = row[0] === '1' ? 8 : row[0] === '2' ? 9 : 10;
			const name = fields.slice(offset).join(' ');
			const original = row[0] === '2' ? records[++i] : undefined;
			if (fields[1] === 'D.') {
				deletions.set(name, files.length);
			}
			files.push({ path: name, index: fields[1][0], worktree: fields[1][1], original, conflict: row[0] === 'u', submodule: fields[2].startsWith('S') });
		}
	}
	if (files.some(f => !f.path || f.path.includes('\uFFFD') || f.original?.includes('\uFFFD'))) {
		throw new Error('UTF-8로 표시할 수 없는 파일 경로가 있습니다. 터미널에서 git status를 확인하세요.');
	}
	return { files, head, branch, upstream, ahead, behind, revision: digest(raw) };
}

export function requireFiles(files: readonly GitDesktopFile[], paths: readonly string[]): GitDesktopFile[] {
	const wanted = new Set(paths);
	const found = files.filter(f => wanted.has(f.path));
	if (!wanted.size || wanted.size !== found.length) {
		throw new Error('선택한 파일이 변경됐습니다. 새로 고침한 뒤 다시 선택하세요.');
	}
	return found;
}

export function pathsToStage(files: readonly GitDesktopFile[], stage: boolean): string[] {
	const paths = new Set<string>();
	for (const f of files) {
		if (f.conflict) {
			throw new Error('충돌 파일은 병합 편집기에서 먼저 해결하세요.');
		}
		if (stage ? f.worktree !== '.' : f.index !== '.') {
			paths.add(f.path);
			if (f.original && (stage ? f.worktree : f.index) === 'R') {
				paths.add(f.original);
			}
		}
	}
	return Array.from(paths);
}

export async function stageFiles(git: Git, files: readonly GitDesktopFile[], stage: boolean): Promise<void> {
	const paths = pathsToStage(files, stage);
	for (const name of paths) {
		localFile(git.root, name);
	}
	if (paths.length === 0) {
		return;
	}
	const args = stage ? ['add', '-A'] : ['reset', '-q'];
	await git.run([...args, '--pathspec-from-file=-', '--pathspec-file-nul'], { input: paths.join('\0') + '\0' });
}

export async function operations(git: Git): Promise<string | undefined> {
	const dir = (await git.text(['rev-parse', '--absolute-git-dir'])).replace(/\r?\n$/, '');
	const entries = new Set(await fs.readdir(dir));
	return ['rebase-apply', 'rebase-merge', 'MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'BISECT_LOG'].find(name => entries.has(name));
}

export async function ensureReady(git: Git, revision: string) {
	const [status, operation] = await Promise.all([git.status(), operations(git)]);
	if (status.revision !== revision) {
		throw new Error('저장소가 변경됐습니다. 새로 고친 목록을 확인한 뒤 다시 시도하세요.');
	}
	return { ...status, operation };
}

// Porcelain v2 can stay identical when an already modified file changes during the prompt.
export async function workingTreeVersion(git: Git, files: readonly GitDesktopFile[]): Promise<string> {
	const entries: string[] = [];
	for (const file of files) {
		try {
			const stat = await fs.lstat(localFile(git.root, file.path), { bigint: true });
			entries.push([stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join('/'));
		} catch (error) {
			if (error.code !== 'ENOENT' || file.worktree !== 'D') {
				throw error;
			}
			entries.push('deleted');
		}
	}
	return entries.join(',');
}
