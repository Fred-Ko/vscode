/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { constants, promises as fs } from 'node:fs';
import { TextDecoder } from 'node:util';
import type { CancellationToken } from 'vscode';
import type { GitDesktopDiff, GitDesktopFile, GitDesktopHunk } from '../../../src/vs/workbench/contrib/gitDesktop/common/gitDesktopProtocol';
import { digest, Git, localFile, objectId, requireFiles, SizeLimitError } from './git';

const limit = 3 * 1024 * 1024;

function decode(bytes: Buffer): string {
	if (bytes.includes(0)) {
		throw new Error('바이너리 파일입니다. 파일을 열어 확인하세요.');
	}
	try {
		return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
	} catch {
		throw new Error('UTF-8 텍스트가 아닙니다. 편집기에서 파일을 여세요.');
	}
}

/** Only offer a patch for ordinary modifications. Renames, file modes, links and binary changes stay atomic. */
export function parsePatch(data: string) {
	const starts = Array.from(data.matchAll(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/gm));
	const header = data.slice(0, starts[0]?.index ?? data.length);
	const editable = starts.length > 0 && !/^(?:old mode|new mode|deleted file mode|new file mode|rename |copy |GIT binary patch|index \S+ (?:120000|160000))/m.test(header);
	const hunks: GitDesktopHunk[] = [];
	let insertions = 0, deletions = 0;
	const changes = starts.map((start, i) => {
		const part = data.slice(start.index, starts[i + 1]?.index ?? data.length);
		insertions += part.match(/^\+/gm)?.length ?? 0;
		deletions += part.match(/^-/gm)?.length ?? 0;
		hunks.push({ from: Number(start[1]), removed: Number(start[2] ?? 1), to: Number(start[3]), added: Number(start[4] ?? 1) });
		return part;
	});
	return { hunks, insertions, deletions, fingerprint: editable ? digest(data) : undefined,
		patch: (index: number) => {
			if (!editable || !Number.isInteger(index) || !changes[index]) {
				throw new Error('변경 구간을 다시 선택하세요.');
			}
			return header + changes[index];
		}
	};
}

function patchFor(git: Git, file: string, staged: boolean, token?: CancellationToken) {
	return git.run(['diff', '--no-color', '--no-ext-diff', '--no-textconv', '--no-renames', '--src-prefix=a/', '--dst-prefix=b/', '-U3',
		...(staged ? ['--cached'] : []), '--', file], { max: limit * 2, token }).then(buffer => parsePatch(decode(buffer)));
}

export async function applyHunk(git: Git, name: string, reverse: boolean, index: number, fingerprint: string): Promise<void> {
	localFile(git.root, name);
	const diff = await patchFor(git, name, reverse);
	if (!diff.fingerprint || diff.fingerprint !== fingerprint) {
		throw new Error('비교한 뒤 파일이 변경됐습니다. 새로 고친 내용을 확인하세요.');
	}
	const input = diff.patch(index);
	await git.run(['apply', '--cached', '--whitespace=nowarn', ...(reverse ? ['--reverse'] : []), '-'], { input });
}

async function workingFile(git: Git, name: string, reserve?: (bytes: number) => boolean): Promise<string> {
	const filename = localFile(git.root, name);
	const stat = await fs.lstat(filename);
	if (stat.isSymbolicLink()) {
		return fs.readlink(filename);
	}
	if (!stat.isFile() || stat.size > limit || (reserve && !reserve(stat.size))) {
		throw new SizeLimitError();
	}
	const handle = await fs.open(filename, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
	try {
		const bytes = Buffer.allocUnsafe(stat.size + 1);
		const read = await handle.read(bytes, 0, bytes.length, 0);
		if (read.bytesRead !== stat.size) {
			throw new Error('파일이 변경됐습니다. 새로 고침하세요.');
		}
		return decode(bytes.subarray(0, read.bytesRead));
	} finally {
		await handle.close();
	}
}

function lineCount(text: string): number {
	return text ? text.split('\n').length - (text.endsWith('\n') ? 1 : 0) : 0;
}

/** Optional summary only. Never open a large set of untracked files to paint a badge. */
export async function changeTotals(git: Git, head: string, files: readonly GitDesktopFile[]) {
	if (!files.length || files.length > 200 || files.some(file => file.conflict || file.submodule)) {
		return undefined;
	}
	const untracked = files.filter(file => file.worktree === '?');
	if (untracked.length > 32 || (!head && files.some(file => file.index !== '.' && file.worktree !== '.'))) {
		return undefined;
	}
	try {
		let available = limit;
		const reserve = (bytes: number) => (available -= bytes) >= 0;
		const [output, additions] = await Promise.all([
			files.length === untracked.length ? '' : git.text(['diff', '--no-ext-diff', '--no-textconv', '--numstat', '-z', '-M', head ? objectId(head) : '--cached', '--']),
			Promise.all(untracked.map(async file => lineCount(await workingFile(git, file.path, reserve))))
		]);
		let insertions = additions.reduce((total, n) => total + n, 0);
		let deletions = 0;
		const records = output.split('\0');
		for (let i = 0; i < records.length && records[i]; i++) {
			const match = /^(\d+|-)\t(\d+|-)\t/.exec(records[i]);
			if (!match) {
				return undefined;
			}
			insertions += Number(match[1]) || 0;
			deletions += Number(match[2]) || 0;
			// In -z output a rename has an empty path followed by two NUL-separated paths.
			if (match[0].length === records[i].length) {
				i += 2;
			}
		}
		return { insertions, deletions };
	} catch {
		// A binary, large or concurrently removed file must not hide the list of changes.
		return undefined;
	}
}

export async function loadDiff(git: Git, name: string, staged: boolean, commit?: string, token?: CancellationToken, knownFiles?: readonly GitDesktopFile[]): Promise<GitDesktopDiff> {
	localFile(git.root, name);
	const empty = { before: '', after: '', hunks: [], insertions: 0, deletions: 0 };
	try {
		const files = knownFiles ?? (commit ? await git.commitFiles(objectId(commit), token) : (await git.status(token)).files);
		const [file] = requireFiles(files, [name]);
		if (file.conflict || file.submodule) {
			return { ...empty, unavailable: file.conflict ? '충돌을 해결하려면 파일을 열어 주세요.' : '하위 모듈의 변경은 해당 저장소에서 확인하세요.' };
		}
		const status = commit || staged ? file.index : file.worktree;
		if (status === '.') {
			throw new Error('변경 상태가 달라졌습니다. 새로 고침하세요.');
		}
		const from = commit ? await git.parent(commit, token) : staged ? 'HEAD' : '';
		const original = file.original && (status === 'R' || status === 'C') ? file.original : name;
		const read = async (rev: string, filename: string) => decode(await git.run(['cat-file', 'blob', rev + ':' + filename], { max: limit, token }));
		const [before, after, patch] = await Promise.all([
			from === undefined || status === 'A' || status === '?' ? '' : read(from, original),
			status === 'D' ? '' : commit || staged ? read(commit || '', name) : workingFile(git, name),
			!commit && status === 'M' ? patchFor(git, name, staged, token) : undefined
		]);
		if (lineCount(before) + lineCount(after) > 100000) {
			throw new SizeLimitError();
		}
		return {
			before, after, hunks: patch?.hunks ?? [], fingerprint: patch?.fingerprint,
			insertions: patch?.insertions ?? (before ? 0 : lineCount(after)), deletions: patch?.deletions ?? (after ? 0 : lineCount(before))
		};
	} catch (error) {
		return { ...empty, unavailable: error instanceof SizeLimitError ? '큰 파일은 일반 편집기에서 여세요.' : error.message };
	}
}
