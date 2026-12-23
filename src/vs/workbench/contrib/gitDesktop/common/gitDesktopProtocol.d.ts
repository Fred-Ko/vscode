/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/** Host-relative paths and object IDs only. Never send a Git process, credentials or remote URLs to the renderer. */
export interface GitDesktopRepository {
	readonly root: string;
	readonly name: string;
	readonly recent?: boolean;
}

export interface GitDesktopFile {
	readonly path: string;
	readonly original?: string;
	readonly index: string;
	readonly worktree: string;
	readonly conflict?: boolean;
	readonly submodule?: boolean;
	/** First-parent line counts for text files in a commit. Binary files have no line counts. */
	readonly stats?: { readonly insertions: number; readonly deletions: number };
}

export interface GitDesktopStash {
	readonly id: string;
	readonly subject: string;
}

export interface GitDesktopCommit {
	readonly id: string;
	readonly parents: readonly string[];
	readonly message: string;
	readonly author: string;
	readonly timestamp: number;
	readonly refs: readonly string[];
}

export interface GitDesktopSnapshot {
	readonly current?: GitDesktopRepository;
	readonly branch: string;
	readonly head: string;
	readonly upstream: string;
	readonly remote: string;
	readonly ahead: number;
	readonly behind: number;
	readonly author: string;
	readonly files: readonly GitDesktopFile[];
	readonly stashes: readonly GitDesktopStash[];
	readonly operation?: string;
	readonly revision: string;
	readonly lastFetch?: number;
	readonly totals?: { insertions: number; deletions: number };
}

export interface GitDesktopHunk {
	readonly from: number;
	readonly removed: number;
	readonly to: number;
	readonly added: number;
}

export interface GitDesktopDiff {
	readonly before: string;
	readonly after: string;
	readonly hunks: readonly GitDesktopHunk[];
	readonly insertions: number;
	readonly deletions: number;
	readonly fingerprint?: string;
	readonly unavailable?: string;
}

export type GitDesktopIgnoreKind = 'local' | 'shared';
export type GitDesktopAction =
	| { type: 'stage' | 'unstage' | 'discard'; paths: string[] }
	| { type: 'stageHunk' | 'unstageHunk'; path: string; index: number; fingerprint: string }
	| { type: 'ignore'; kind: GitDesktopIgnoreKind; paths: string[]; folder?: string; extension?: string }
	| { type: 'rules' | 'checkout' | 'branch' | 'compare' | 'stash' | 'undoCommit' | 'addRemote' | 'fetch' | 'pull' | 'push' | 'publish' | 'pullRequest' | 'refresh' | 'openRemote' | 'recentMessage' }
	| { type: 'undoIgnore'; edit: string }
	| { type: 'applyStash' | 'popStash' | 'dropStash' | 'showStash' | 'revert' | 'branchFrom' | 'reset'; id: string }
	| { type: 'commit'; summary: string; description: string; amend: boolean; push: boolean }
	| { type: 'useMessage'; id: string }
	| { type: 'openFile' | 'openDiff'; path: string; commit?: string; staged?: boolean };

export type GitDesktopRequest =
	| { type: 'status'; root?: string }
	| { type: 'selectRepository'; root?: string; recent: readonly string[] }
	| { type: 'history'; root: string; count: number; filter: 'all' | 'branch' | 'mine' }
	| { type: 'commitFiles'; root: string; commit: string }
	| { type: 'diff'; root: string; path: string; staged: boolean; commit?: string }
	| { type: 'action'; root: string; revision: string; action: GitDesktopAction };

export interface GitDesktopActionResult {
	readonly message?: string;
	readonly description?: string;
	readonly changed?: boolean;
	readonly undoIgnore?: string;
}
