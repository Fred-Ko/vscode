/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import type { API, GitExtension, Repository } from '../../git/src/api/git';
import type { GitDesktopFile, GitDesktopRequest, GitDesktopSnapshot } from '../../../src/vs/workbench/contrib/gitDesktop/common/gitDesktopProtocol';
import { Git } from './git';
import { loadDiff } from './diff';
import { Operations } from './operations';
import { findRepository, pickRepository, snapshot } from './repositories';

/** Git runs on the workspace host. The desktop workbench owns the native UI. */
export async function activate(context: vscode.ExtensionContext): Promise<void> {
	const provider = vscode.extensions.getExtension<GitExtension>('vscode.git');
	if (!provider || !vscode.workspace.isTrusted) {
		return;
	}
	const extension = await provider.activate();
	const operations = new Operations();
	const running = new Set<string>();
	const reads = new Map<string, vscode.CancellationTokenSource>();
	const repos = new Map<string, vscode.Disposable>();
	const listeners: vscode.Disposable[] = [];
	let api: API | undefined;
	let observed = false;
	let latest: GitDesktopSnapshot | undefined;
	let history: { root: string; commit: string; files: readonly GitDesktopFile[] } | undefined;

	function changed(): void {
		if (observed) {
			void vscode.commands.executeCommand('_gitDesktop.changed').then(undefined, () => undefined);
		}
	}

	function track(repository: Repository): void {
		const root = repository.rootUri.fsPath;
		repos.get(root)?.dispose();
		repos.set(root, repository.state.onDidChange(changed));
	}

	function clear(): void {
		latest = undefined;
		history = undefined;
		for (const item of listeners.splice(0)) {
			item.dispose();
		}
		for (const item of repos.values()) {
			item.dispose();
		}
		repos.clear();
		for (const cancel of reads.values()) {
			cancel.cancel();
		}
		reads.clear();
	}

	async function connect(): Promise<void> {
		clear();
		api = extension.enabled ? extension.getAPI(1) : undefined;
		if (api) {
			for (const repository of api.repositories) {
				track(repository);
			}
			listeners.push(api.onDidOpenRepository(repo => { track(repo); changed(); }),
				api.onDidCloseRepository(repo => {
					const root = repo.rootUri.fsPath;
					repos.get(root)?.dispose();
					repos.delete(root);
					changed();
				}),
				api.onDidChangeState(changed));
		}
		await vscode.commands.executeCommand('setContext', 'gitDesktop.available', !!api);
		changed();
	}

	async function request(input: GitDesktopRequest) {
		if (!api || !vscode.workspace.isTrusted) {
			throw new Error('신뢰할 수 있는 작업 영역에서 내장 Git 확장을 활성화하세요.');
		}
		observed = true;
		if (input.type === 'status') {
			latest = await snapshot(api, input.root);
			return latest;
		}
		if (input.type === 'selectRepository') {
			return pickRepository(api, input.recent, input.root);
		}

		const repository = findRepository(api, input.root);
		const git = new Git(api.git.path, repository.rootUri.fsPath);
		if (input.type === 'action') {
			if (running.has(git.root)) {
				throw new Error('이 저장소에서 Git 작업이 진행 중입니다.');
			}
			running.add(git.root);
			try {
				const result = await operations.run(api, repository, git, input.revision, input.action);
				if (result.changed) {
					await repository.status().catch(() => undefined);
				}
				return result;
			} finally {
				running.delete(git.root);
			}
		}

		const key = input.type;
		reads.get(key)?.cancel();
		const source = new vscode.CancellationTokenSource();
		reads.set(key, source);
		// Reuse the list that the user is browsing for previews only. Mutations always recheck Git.
		const state = latest?.current?.root === git.root ? latest : undefined;
		try {
			switch (input.type) {
				case 'history':
					return await git.history(input.count, input.filter, state?.head ?? (await git.status(source.token)).head, source.token);
				case 'commitFiles': {
					const files = await git.commitFiles(input.commit, source.token);
					if (!source.token.isCancellationRequested) {
						history = { root: git.root, commit: input.commit, files };
					}
					return files;
				}
				case 'diff':
					return await loadDiff(git, input.path, input.staged, input.commit, source.token,
						input.commit ? (history?.root === git.root && history.commit === input.commit ? history.files : undefined) : state?.files);
			}
		} finally {
			if (reads.get(key) === source) {
				reads.delete(key);
			}
			source.dispose();
		}
	}

	context.subscriptions.push(vscode.commands.registerCommand('_gitDesktop.request', request),
		extension.onDidChangeEnablement(() => void connect()),
		{ dispose: () => {
			clear();
			void vscode.commands.executeCommand('setContext', 'gitDesktop.available', false);
		} });
	await connect();
}
