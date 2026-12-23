/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { randomUUID } from 'node:crypto';
import { constants, promises as fs } from 'node:fs';
import * as path from 'node:path';
import { TextDecoder } from 'node:util';
import type { GitDesktopAction, GitDesktopIgnoreKind } from '../../../src/vs/workbench/contrib/gitDesktop/common/gitDesktopProtocol';
import { digest, Git, localFile } from './git';

type IgnoreAction = Extract<GitDesktopAction, { type: 'ignore' }>;

export function parentFolders(file: string): string[] {
	const parts = file.split('/').slice(0, -1);
	return parts.map((_, i) => '/' + parts.slice(0, parts.length - i).join('/'));
}

function escapeLiteral(name: string): string {
	if (/[\r\n\0]/.test(name)) {
		throw new Error('줄바꿈이 들어간 경로는 무시 규칙으로 추가할 수 없습니다.');
	}
	return name.replace(/[\\[\]!*#?]/g, '\\$&').replace(/ +$/, spaces => '\\ '.repeat(spaces.length));
}

/** Mirror the file, parent directory and extension entries in the Changes context menu. */
export function rulesFor(action: IgnoreAction): string[] {
	const paths = [...new Set(action.paths)].filter(p => path.posix.basename(p) !== '.gitignore');
	if (!paths.length || (action.kind !== 'local' && action.kind !== 'shared')) {
		throw new Error('무시할 파일을 선택하세요. .gitignore 자체는 제외됩니다.');
	}
	if (action.folder !== undefined) {
		if (paths.length !== 1 || !parentFolders(paths[0]).includes(action.folder)) {
			throw new Error('선택한 파일의 상위 폴더만 무시할 수 있습니다.');
		}
		return [escapeLiteral(action.folder)];
	}
	if (action.extension !== undefined) {
		const ext = action.extension;
		if (action.kind !== 'shared' || ext.length < 2 || !paths.some(file => path.posix.extname(file) === ext)) {
			throw new Error('선택한 파일의 확장자를 확인하세요.');
		}
		return ['*' + escapeLiteral(ext)];
	}
	return paths.map(escapeLiteral);
}

export function appendRules(original: string, rules: readonly string[]): string {
	const present = new Set(original.split(/\r?\n/));
	const additions = [...new Set(rules)].filter(rule => !present.has(rule));
	if (!additions.length) {
		return original;
	}
	const eol = original.includes('\r\n') ? '\r\n' : '\n';
	return original + (original && !original.endsWith('\n') ? eol : '') + additions.join(eol) + eol;
}

interface RuleFile {
	path: string;
	text: string;
	exists: boolean;
}

export async function rulePath(git: Git, kind: GitDesktopIgnoreKind): Promise<string> {
	if (kind === 'shared') {
		return localFile(git.root, '.gitignore');
	}
	const target = await git.gitPath('info/exclude');
	const parent = await fs.lstat(path.dirname(target)).catch((error: NodeJS.ErrnoException) => {
		if (error.code !== 'ENOENT') {
			throw error;
		}
		return undefined;
	});
	if (parent && !parent.isDirectory()) {
		throw new Error('Git info 폴더가 심볼릭 링크이므로 무시 규칙을 수정하지 않았습니다.');
	}
	return target;
}

export async function readRules(git: Git, kind: GitDesktopIgnoreKind): Promise<RuleFile> {
	const file = await rulePath(git, kind);
	try {
		const stat = await fs.lstat(file);
		if (!stat.isFile() || stat.size > 2 * 1024 * 1024) {
			throw new Error('일반 텍스트 형식의 2MB 이하 무시 파일만 지원합니다.');
		}
		const bytes = await fs.readFile(file);
		const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
		if (text.includes('\0')) {
			throw new Error('바이너리 파일을 수정하지 않습니다.');
		}
		return { path: file, text, exists: true };
	} catch (error) {
		if (error.code === 'ENOENT') {
			return { path: file, exists: false, text: '' };
		}
		throw error;
	}
}

function checkPath(file: RuleFile, current: RuleFile): void {
	if (file.path !== current.path || file.exists !== current.exists || file.text !== current.text) {
		throw new Error('무시 규칙이 다른 곳에서 변경됐습니다. 다시 열어 확인하세요.');
	}
}

/** Append without truncation. The only rollback can restore exactly the bytes written by this window. */
export class IgnoreEdits {
	private readonly edits = new Map<string, { root: string; kind: GitDesktopIgnoreKind; path: string; previousSize?: number; result: string }>();

	async append(git: Git, action: IgnoreAction): Promise<string | undefined> {
		const rules = rulesFor(action);
		const file = await readRules(git, action.kind);
		const next = appendRules(file.text, rules);
		if (next === file.text) {
			return undefined;
		}
		if (action.kind === 'local') {
			await fs.mkdir(path.dirname(file.path), { recursive: true });
		}
		checkPath(file, await readRules(git, action.kind));
		const flags = constants.O_WRONLY | (constants.O_NOFOLLOW ?? 0) | (file.exists ? constants.O_APPEND : constants.O_CREAT | constants.O_EXCL);
		const handle = await fs.open(file.path, flags, 0o644);
		try {
			if ((await handle.stat()).size !== Buffer.byteLength(file.text)) {
				throw new Error('무시 파일이 변경됐습니다. 다시 확인하세요.');
			}
			await handle.writeFile(next.slice(file.text.length));
		} finally {
			await handle.close();
		}
		const id = randomUUID();
		this.edits.set(id, { root: git.root, kind: action.kind, path: file.path,
			previousSize: file.exists ? Buffer.byteLength(file.text) : undefined, result: digest(next) });
		if (this.edits.size > 30) {
			this.edits.delete(this.edits.keys().next().value!);
		}
		return id;
	}

	async undo(git: Git, id: string, checkSaved: (file: string) => void): Promise<void> {
		const edit = this.edits.get(id);
		if (!edit || edit.root !== git.root) {
			throw new Error('취소할 규칙 변경이 없습니다.');
		}
		checkSaved(edit.path);
		const now = await readRules(git, edit.kind);
		if (now.path !== edit.path || digest(now.text) !== edit.result || !now.exists) {
			throw new Error('이후 변경이 있어 덮어쓰지 않았습니다. 무시 규칙 파일을 확인하세요.');
		}
		if (edit.previousSize !== undefined) {
			const handle = await fs.open(now.path, constants.O_RDWR | (constants.O_NOFOLLOW ?? 0));
			try {
				if (digest(await handle.readFile()) !== edit.result) {
					throw new Error('무시 규칙이 변경됐습니다.');
				}
				await handle.truncate(edit.previousSize);
			} finally {
				await handle.close();
			}
		} else {
			await fs.unlink(now.path);
		}
		this.edits.delete(id);
	}
}
