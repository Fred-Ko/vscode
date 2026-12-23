/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { ensureReady, Git, objectId, workingTreeVersion } from './git';

export type ResetMode = 'soft' | 'mixed' | 'hard';

export interface ResetPlan {
	readonly mode: ResetMode;
	readonly branch: string;
	readonly head: string;
	readonly target: string;
	readonly subject: string;
	readonly removed: number;
	readonly incoming: number;
	readonly staged: number;
	readonly unstaged: number;
}

type Status = Awaited<ReturnType<typeof ensureReady>>;

function validateBranch(status: Status): void {
	if (!status.branch || !status.head) {
		throw new Error('커밋이 있는 로컬 브랜치를 선택하세요.');
	}
	if (status.operation || status.files.some(file => file.conflict)) {
		throw new Error('병합, 리베이스 또는 충돌 해결을 마친 뒤 다시 시도하세요.');
	}
}

/** Git reset --hard can remove untracked paths that obstruct a target, including ignored files. */
async function checkUntracked(git: Git, target: string): Promise<void> {
	const paths = await git.text(['ls-files', '--others', '--directory', '-z', '--']);
	if (!paths) {
		return;
	}
	const [tree, ignoreCase] = await Promise.all([
		git.text(['ls-tree', '-r', '--name-only', '-z', target, '--']),
		git.text(['config', '--bool', '--get', 'core.ignorecase'], { codes: [1] })
	]);
	const key = (name: string) => (ignoreCase.trim() === 'true' ? name.toLowerCase() : name).normalize('NFC');
	const files = new Set<string>();
	const directories = new Set<string>();
	for (const file of tree.split('\0')) {
		const name = key(file);
		files.add(name);
		for (let i = name.indexOf('/'); i >= 0; i = name.indexOf('/', i + 1)) {
			directories.add(name.slice(0, i));
		}
	}
	const check = (path: string, collapsed: boolean) => {
		const name = key(path.replace(/\/$/, ''));
		const conflict = () => new Error(`추적하지 않는 파일이 덮어써질 수 있습니다. 먼저 다른 곳에 옮기세요.\n${path}`);
		for (let parent = name; parent; parent = parent.slice(0, Math.max(0, parent.lastIndexOf('/')))) {
			if (files.has(parent)) {
				throw conflict();
			}
		}
		if (directories.has(name)) {
			if (collapsed && path.endsWith('/')) {
				return true;
			}
			throw conflict();
		}
		return false;
	};
	// Expand only directories that intersect the selected tree, never unrelated caches.
	for (const path of paths.split('\0')) {
		if (path && check(path, true)) {
			const children = await git.text(['ls-files', '--others', '-z', '--', path]);
			for (const child of children.split('\0')) {
				if (child) {
					check(child, false);
				}
			}
		}
	}
}

/** The extension host owns the prompt. No command argument can pre-approve a reset. */
export async function resetToCommit(
	git: Git, status: Status, commit: string, mode: ResetMode,
	confirm: (plan: ResetPlan) => Promise<boolean>, checkSaved: () => void
): Promise<boolean> {
	validateBranch(status);
	if (mode !== 'soft' && mode !== 'mixed' && mode !== 'hard') {
		throw new Error('올바른 리셋 방식을 선택하세요.');
	}
	const target = objectId(commit);
	const [description, distance] = await Promise.all([
		git.text(['show', '--no-patch', '--no-show-signature', '--format=%H%x00%s', target, '--']),
		git.text(['rev-list', '--left-right', '--count', objectId(status.head) + '...' + target, '--'])
	]);
	const [resolved, subject] = description.split('\0');
	if (resolved !== target) {
		throw new Error('선택한 커밋을 확인할 수 없습니다.');
	}
	const [removed, incoming] = distance.trim().split(/\s+/).map(Number);
	const modified = status.files.filter(file => file.worktree !== '.' && file.worktree !== '?' && !file.submodule);
	const inspect = async () => {
		const current = await ensureReady(git, status.revision);
		validateBranch(current);
		if (mode !== 'hard') {
			return undefined;
		}
		checkSaved();
		await checkUntracked(git, target);
		return workingTreeVersion(git, modified);
	};
	const before = await inspect();
	const accepted = await confirm({
		mode, branch: status.branch, head: status.head, target,
		subject: subject.trim().slice(0, 200), removed, incoming,
		staged: status.files.filter(file => file.index !== '.').length, unstaged: modified.length
	});
	if (accepted !== true) {
		return false;
	}
	if (before !== await inspect()) {
		throw new Error('확인 중 작업 파일이 변경되어 리셋하지 않았습니다.');
	}
	await git.run(['reset', '--' + mode, '--no-recurse-submodules', target, '--']);
	return true;
}
