/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { GitDesktopCommit, GitDesktopFile, GitDesktopHunk, GitDesktopSnapshot } from './gitDesktopProtocol.js';

export type WindowChoice = 'ask' | 'newWindow' | 'currentWindow';
export const repositoryWindowSetting = 'gitDesktop.repositoryWindow';

export function windowChoice(value: string | undefined): WindowChoice {
	return value === 'newWindow' || value === 'currentWindow' ? value : 'ask';
}

export function windowOptions(target: Exclude<WindowChoice, 'ask'>) {
	return { forceNewWindow: target === 'newWindow', forceReuseWindow: target === 'currentWindow' };
}

export function parentFolders(path: string): string[] {
	const folders = path.split('/').slice(0, -1);
	return folders.map((_, i) => '/' + folders.slice(0, folders.length - i).join('/'));
}

export function canIgnore(file: GitDesktopFile): boolean {
	return file.path.split('/').at(-1) !== '.gitignore';
}

export function ignoreExtensions(files: readonly GitDesktopFile[]): string[] {
	const extensions = new Set<string>();
	for (const file of files) {
		const name = file.path.split('/').at(-1) ?? '';
		const dot = name.lastIndexOf('.');
		if (dot > 0 && dot < name.length - 1) {
			extensions.add(name.slice(dot));
		}
		if (extensions.size === 5) {
			break;
		}
	}
	return [...extensions];
}

export function contextFiles(clicked: GitDesktopFile, selection: readonly GitDesktopFile[]): readonly GitDesktopFile[] {
	return selection.some(file => file.path === clicked.path) ? selection : [clicked];
}

export function staged(file: GitDesktopFile): boolean {
	return !file.conflict && file.index !== '.';
}

export function hunkAt(hunks: readonly GitDesktopHunk[], line: number, original: boolean): number {
	return hunks.findIndex(hunk => {
		const start = original ? hunk.from : hunk.to;
		const size = original ? hunk.removed : hunk.added;
		return line >= Math.max(1, start) && line < Math.max(1, start) + Math.max(size, 1);
	});
}

export function included(files: readonly GitDesktopFile[]): boolean | 'mixed' {
	if (!files.some(staged)) {
		return false;
	}
	return files.every(file => staged(file) && file.worktree === '.') ? true : 'mixed';
}

export function remoteAction(state: GitDesktopSnapshot): 'publish' | 'push' | 'pull' | 'fetch' {
	if (state.remote && state.branch && state.head && !state.upstream) {
		return 'publish';
	}
	return state.behind ? 'pull' : state.ahead ? 'push' : 'fetch';
}

export function displayStatus(file: GitDesktopFile): string {
	const value = file.worktree === '.' ? file.index : file.worktree;
	return file.conflict ? '!' : value === '?' ? 'U' : value;
}

/** File filtering is independent from the list of commits, including the old name of a rename. */
export function filterFiles(files: readonly GitDesktopFile[], query: string): readonly GitDesktopFile[] {
	const term = query.trim().toLowerCase();
	return term ? files.filter(file => file.path.toLowerCase().includes(term) || file.original?.toLowerCase().includes(term)) : files;
}

export function filterCommits(commits: readonly GitDesktopCommit[], query: string): readonly GitDesktopCommit[] {
	const term = query.trim().toLowerCase();
	return term ? commits.filter(commit => [commit.id, commit.message, commit.author, ...commit.refs].some(value => value.toLowerCase().includes(term))) : commits;
}

export function historyFileTotals(files: readonly GitDesktopFile[]) {
	let insertions = 0;
	let deletions = 0;
	for (const file of files) {
		insertions += file.stats?.insertions ?? 0;
		deletions += file.stats?.deletions ?? 0;
	}
	return { insertions, deletions };
}

export const minFilesWidth = 196;
export const minDiffWidth = 340;

/** Use the editor group's width. A narrow group alternates between the files and the diff. */
export function historyLayout(width: number, preferredWidth: number | undefined, showFiles: boolean, showDiff: boolean) {
	const compact = width < minFilesWidth + minDiffWidth;
	const files = compact ? !showDiff : showFiles;
	const diff = !compact || showDiff;
	const ideal = preferredWidth ?? Math.round(Math.max(220, Math.min(300, width / 4)));
	const fileWidth = !files ? 0 : !diff ? width : Math.max(minFilesWidth, Math.min(ideal, width - minDiffWidth));
	return { compact, files, diff, fileWidth };
}

export type FileRow = { kind: 'file'; file: GitDesktopFile; depth: number };
export type FolderRow = { kind: 'folder'; path: string; depth: number; files: GitDesktopFile[] };

/** Keep the list virtualized in both layouts. Folder checkboxes operate on visible filter matches. */
export function changeRows(files: readonly GitDesktopFile[], tree: boolean, collapsed: ReadonlySet<string>): (FileRow | FolderRow)[] {
	if (!tree) {
		return files.map(file => ({ kind: 'file', file, depth: 0 }));
	}
	const rows: (FileRow | FolderRow)[] = [];
	const folders = new Map<string, FolderRow>();
	for (const file of [...files].sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0)) {
		const parts = file.path.split('/');
		let parent = '';
		let visible = true;
		for (let depth = 0; depth < parts.length - 1; depth++) {
			parent = parent ? parent + '/' + parts[depth] : parts[depth];
			let folder = folders.get(parent);
			if (!folder) {
				folder = { kind: 'folder', path: parent, depth, files: [] };
				folders.set(parent, folder);
				rows.push(folder);
			}
			folder.files.push(file);
			if (collapsed.has(parent)) {
				visible = false;
				break;
			}
		}
		if (visible) {
			rows.push({ kind: 'file', file, depth: parts.length - 1 });
		}
	}
	return rows;
}
