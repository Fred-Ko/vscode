/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as path from 'node:path';
import { promises as fs } from 'node:fs';
import * as vscode from 'vscode';
import type { API, Repository } from '../../git/src/api/git';
import type { GitDesktopRepository, GitDesktopSnapshot, GitDesktopStash } from '../../../src/vs/workbench/contrib/gitDesktop/common/gitDesktopProtocol';
import { changeTotals } from './diff';
import { Git } from './git';

const label = (root: string, recent = false): GitDesktopRepository => ({ name: path.basename(root) || root, root, recent });

function catalog(api: API, visited: readonly string[]): GitDesktopRepository[] {
	const roots = new Map<string, GitDesktopRepository>();
	for (const repository of api.repositories) {
		if (!repository.isUsingVirtualFileSystem) {
			roots.set(repository.rootUri.fsPath, label(repository.rootUri.fsPath));
		}
	}
	// Repositories without a remote do not appear in the Git extension's remote URL cache.
	const recent = vscode.env.remoteName ? [] : Array.from(api.recentRepositories)
		.filter(item => item.rootUri.scheme === 'file')
		.sort((a, b) => b.lastAccessTime - a.lastAccessTime).map(item => item.rootUri.fsPath);
	for (const dir of [...visited, ...recent]) {
		if (!roots.has(dir) && path.isAbsolute(dir)) {
			roots.set(dir, label(dir, true));
		}
	}
	return Array.from(roots.values());
}

export function findRepository(api: API, root: string): Repository {
	const repository = api.repositories.find(r => !r.isUsingVirtualFileSystem && r.rootUri.fsPath === root);
	if (!repository) {
		throw new Error('해당 저장소가 이 창에서 닫혔습니다. 저장소 목록을 새로 고치세요.');
	}
	return repository;
}

export async function pickRepository(api: API, recent: readonly string[], root?: string): Promise<GitDesktopRepository | undefined> {
	const entries = catalog(api, recent);
	const options: (vscode.QuickPickItem & { root?: string; action?: 'add' | 'init' | 'clone' })[] = [];
	for (const recent of [false, true]) {
		const items = entries.filter(item => !!item.recent === recent);
		if (!items.length) {
			continue;
		}
		options.push({ label: recent ? 'Recent Repositories' : 'Workspace Repositories', kind: vscode.QuickPickItemKind.Separator });
		for (const item of items) {
			options.push({ root: item.root, label: (item.root === root ? '$(check) ' : '$(repo) ') + item.name, description: item.root });
		}
	}
	options.push({ label: '', kind: vscode.QuickPickItemKind.Separator },
		{ label: '$(folder-opened) Open Local Repository…', action: 'add' },
		{ label: '$(repo-create) Create Repository…', action: 'init' },
		{ label: '$(cloud-download) Clone Repository…', action: 'clone' });
	const selection = await vscode.window.showQuickPick(options, { title: 'Git Desktop · Switch Repository', placeHolder: 'Find a repository by name or path', matchOnDescription: true });
	if (!selection) {
		return undefined;
	}

	let folder: vscode.Uri | undefined;
	if (selection.action === 'clone') {
		const url = (await vscode.window.showInputBox({ title: 'Clone Repository', prompt: 'HTTPS or SSH URL', ignoreFocusOut: true }))?.trim();
		if (!url) {
			return undefined;
		}
		if (!/^(?:https:\/\/[^@\s/]+\/|ssh:\/\/(?:[\w.-]+@)?[\w.-]+(?::\d+)?\/|git@[\w.-]+:)[^\s?#]+$/.test(url)) {
			throw new Error('인증 정보가 없는 HTTPS 또는 SSH 저장소 주소를 입력하세요.');
		}
		const parent = await vscode.window.showOpenDialog({ title: 'Select Parent Directory', canSelectMany: false, canSelectFiles: false, canSelectFolders: true });
		if (!parent?.length) {
			return undefined;
		}
		folder = await api.clone(vscode.Uri.parse(url.replace(/^git@([\w.-]+):/, 'ssh://git@$1/')), { parentPath: parent[0], postCloneAction: 'none' }) ?? undefined;
	} else if (selection.root) {
		folder = vscode.Uri.file(selection.root);
	} else {
		const selected = await vscode.window.showOpenDialog({ title: selection.action === 'init' ? 'Initialize Repository in Folder' : 'Open Repository', canSelectFolders: true, canSelectFiles: false, canSelectMany: false });
		folder = selected?.[0];
	}
	if (!folder) {
		return undefined;
	}
	if (folder.scheme !== 'file' || !(await fs.stat(folder.fsPath)).isDirectory()) {
		throw new Error('현재 연결에서 접근할 수 있는 폴더를 선택하세요.');
	}
	if (selection.action === 'init') {
		if (await vscode.window.showWarningMessage('선택한 폴더에 Git 저장소를 초기화할까요?', { modal: true, detail: folder.fsPath }, 'Initialize') !== 'Initialize') {
			return undefined;
		}
		const initialized = await api.init(folder);
		return initialized ? label(initialized.rootUri.fsPath) : undefined;
	}
	const selectedRoot = await new Git(api.git.path, folder.fsPath).text(['rev-parse', '--show-toplevel']);
	return label(selectedRoot.replace(/\r?\n$/, ''));
}

export async function stashes(git: Git): Promise<GitDesktopStash[]> {
	const raw = (await git.text(['stash', 'list', '-z', '--format=%H%x00%gs'])).split('\0');
	const result: GitDesktopStash[] = [];
	for (let i = 0; i + 1 < raw.length; i += 2) {
		result.push({ id: raw[i], subject: raw[i + 1] });
	}
	return result;
}

async function operations(git: Git): Promise<string | undefined> {
	const dir = (await git.text(['rev-parse', '--absolute-git-dir'])).replace(/\r?\n$/, '');
	const entries = new Set(await fs.readdir(dir));
	return ['rebase-apply', 'rebase-merge', 'MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'BISECT_LOG'].find(name => entries.has(name));
}

export async function snapshot(api: API, requested?: string): Promise<GitDesktopSnapshot> {
	const open = api.repositories.filter(r => !r.isUsingVirtualFileSystem);
	const active = vscode.window.activeTextEditor?.document.uri;
	const repository = open.find(r => r.rootUri.fsPath === requested) ??
		(active && open.find(r => r.rootUri.fsPath === api.getRepository(active)?.rootUri.fsPath)) ??
		open.find(r => r.ui.selected) ?? open[0];
	if (!repository) {
		return { head: '', branch: '', revision: '', ahead: 0, behind: 0, upstream: '', remote: '', author: '', files: [], stashes: [] };
	}
	const root = repository.rootUri.fsPath;
	const git = new Git(api.git.path, root);
	const [status, stashList, operation, author, fetchTime] = await Promise.all([
		git.status(), stashes(git), operations(git), git.text(['config', '--get', 'user.name'], { codes: [1] }),
		git.gitPath('FETCH_HEAD').then(p => fs.stat(p)).then(stat => stat.mtimeMs).catch(() => undefined)
	]);
	const remotes = repository.state.remotes;
	const remote = repository.state.HEAD?.upstream?.remote ?? remotes.find(r => r.name === 'origin')?.name ?? remotes[0]?.name ?? '';
	const totals = await changeTotals(git, status.head, status.files);
	return { ...status, current: label(root), remote, operation, author: author.trim(), stashes: stashList, lastFetch: fetchTime, totals };
}

export async function ensureReady(git: Git, revision: string) {
	const [status, operation] = await Promise.all([git.status(), operations(git)]);
	if (status.revision !== revision) {
		throw new Error('저장소가 변경됐습니다. 새로 고친 목록을 확인한 뒤 다시 시도하세요.');
	}
	return { ...status, operation };
}
