/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as path from 'node:path';
import * as vscode from 'vscode';
import type { API, Repository } from '../../git/src/api/git';
import type { GitDesktopAction, GitDesktopActionResult, GitDesktopFile, GitDesktopIgnoreKind } from '../../../src/vs/workbench/contrib/gitDesktop/common/gitDesktopProtocol';
import { applyHunk } from './diff';
import { ensureReady, Git, localFile, objectId, requireFiles, stageFiles, workingTreeVersion } from './git';
import { IgnoreEdits, readRules, rulePath } from './ignore';
import { stashes } from './repositories';
import { resetToCommit, type ResetMode } from './reset';

type Status = Awaited<ReturnType<typeof ensureReady>>;
const confirm = async (message: string, detail: string, accept: string) =>
	await vscode.window.showWarningMessage(message, { modal: true, detail }, accept) === accept;

function pathList(files: readonly GitDesktopFile[]): string {
	return files.slice(0, 10).map(f => f.path).join('\n') + (files.length > 10 ? `\n외 ${files.length - 10}개` : '');
}

function checkSaved(git: Git, files?: readonly GitDesktopFile[]): void {
	const changed = files && new Set(files.map(f => localFile(git.root, f.path)));
	if (vscode.workspace.textDocuments.some(doc => doc.isDirty && doc.uri.scheme === 'file' &&
		(changed ? changed.has(doc.uri.fsPath) : doc.uri.fsPath.startsWith(git.root + path.sep)))) {
		throw new Error('편집기에 저장하지 않은 변경이 있습니다. 먼저 파일을 저장하세요.');
	}
}

function checkRuleSaved(file: string): void {
	if (vscode.workspace.textDocuments.some(doc => doc.isDirty && doc.uri.fsPath === file)) {
		throw new Error('편집기의 무시 규칙을 먼저 저장하세요.');
	}
}

function requireNormal(status: Status): void {
	if (status.operation || status.files.some(file => file.conflict)) {
		throw new Error('진행 중인 Git 작업이나 충돌을 소스 제어에서 먼저 해결하세요.');
	}
}

function requireBranch(status: Status): void {
	requireNormal(status);
	if (!status.branch) {
		throw new Error('브랜치를 선택한 뒤 다시 시도하세요.');
	}
}

async function reset(repo: Repository, git: Git, status: Status, target: string): Promise<GitDesktopActionResult> {
	requireBranch(status);
	const choices: { label: string; detail: string; mode: ResetMode }[] = [
		{ label: 'Soft', detail: '현재 파일과 스테이징을 유지합니다. 되돌린 커밋의 변경도 스테이징에 남습니다.', mode: 'soft' },
		{ label: 'Mixed', detail: '작업 파일은 유지하고 스테이징을 해제합니다.', mode: 'mixed' },
		{ label: 'Hard', detail: '추적 중인 파일과 스테이징을 모두 선택한 커밋으로 되돌립니다. 미커밋 변경은 사라집니다.', mode: 'hard' }
	];
	const selected = await vscode.window.showQuickPick(choices, {
		title: `Reset ${status.branch} to ${objectId(target).slice(0, 12)}`,
		placeHolder: 'Select a reset mode'
	});
	if (!selected) {
		return {};
	}
	const changed = await resetToCommit(git, status, target, selected.mode, async plan => {
		const detail = [
			git.root, `${plan.branch}   ${plan.head.slice(0, 12)} → ${plan.target.slice(0, 12)}`, plan.subject,
			`현재 브랜치에서 빠질 커밋 ${plan.removed}개, 들어올 커밋 ${plan.incoming}개`,
			`스테이징된 파일 ${plan.staged}개, 스테이징되지 않은 추적 파일 변경 ${plan.unstaged}개`,
			'', selected.detail, '원격 브랜치는 변경하지 않습니다.'
		];
		if (repo.isBranchProtected()) {
			detail.push('현재 브랜치는 보호된 브랜치입니다.');
		}
		if (plan.mode === 'hard') {
			detail.push('버린 미커밋 변경은 Git으로 복구할 수 없습니다.');
		}
		return confirm(`${plan.branch} 브랜치를 선택한 커밋으로 리셋할까요? (${selected.label})`, detail.join('\n'), `Reset (${selected.label})`);
	}, () => checkSaved(git));
	return changed ? { changed, message: `${status.branch} 브랜치를 ${target.slice(0, 12)} 커밋으로 리셋했습니다. (${selected.label})` } : {};
}

async function discard(git: Git, revision: string, files: GitDesktopFile[]): Promise<boolean> {
	checkSaved(git, files);
	if (files.some(f => f.conflict || f.submodule || f.worktree === '.' || f.worktree === 'R')) {
		throw new Error('일반 작업 트리의 변경만 버릴 수 있습니다. 스테이징된 파일은 먼저 선택을 해제하세요.');
	}
	const before = await workingTreeVersion(git, files);
	if (!await confirm('선택한 작업 트리의 변경을 버릴까요?', pathList(files) + '\n\n추적된 파일은 인덱스와 같은 상태로 복원하고 새 파일은 휴지통으로 보냅니다. 스테이징한 내용은 유지합니다.', 'Discard Changes')) {
		return false;
	}
	await ensureReady(git, revision);
	if (before !== await workingTreeVersion(git, files)) {
		throw new Error('확인 중 파일이 변경되어 작업을 중단했습니다. 새로 고친 뒤 다시 시도하세요.');
	}
	checkSaved(git, files);
	const tracked = files.filter(f => f.worktree !== '?');
	if (tracked.length) {
		await git.run(['restore', '--worktree', '--pathspec-from-file=-', '--pathspec-file-nul'], { input: tracked.map(f => f.path).join('\0') + '\0' });
	}
	for (const f of files.filter(f => f.worktree === '?')) {
		await vscode.workspace.fs.delete(vscode.Uri.file(localFile(git.root, f.path)), { recursive: false, useTrash: true });
	}
	return true;
}

async function selectBranch(git: Git, current: string, title: string, actions = false) {
	const lines = (await git.text(['for-each-ref', '--sort=-committerdate', '--format=%(refname)%00%(objectname)%00%(symref)', 'refs/heads/', 'refs/remotes/'])).trimEnd();
	const choices = lines.split('\n').filter(Boolean).map(line => {
		const [ref, id, symref] = line.split('\0');
		const remote = ref.startsWith('refs/remotes/');
		const name = ref.replace(/^refs\/(?:heads|remotes)\//, '');
		return { label: (remote ? '$(cloud) ' : '$(git-branch) ') + name, description: id.slice(0, 8), action: 'checkout' as const, name, ref, id, remote, symref };
	}).filter(c => !c.symref && (c.remote || c.name !== current));
	if (!choices.length && !actions) {
		void vscode.window.showInformationMessage('선택할 다른 브랜치가 없습니다.');
		return undefined;
	}
	const items: (typeof choices[number] | { label: string; action: 'new' | 'compare' })[] = [...choices];
	if (actions) {
		items.push({ label: '$(add) New Branch...', action: 'new' });
		if (choices.length) {
			items.push({ label: '$(git-compare) Compare with Branch...', action: 'compare' });
		}
	}
	return vscode.window.showQuickPick(items, { title: `Git Desktop · ${title}`, placeHolder: 'Find a branch' });
}

async function branchName(git: Git, initial?: string) {
	return vscode.window.showInputBox({
		title: 'Create Branch', placeHolder: 'feature/my-branch', value: initial, ignoreFocusOut: true,
		validateInput: async text => {
			if (!text || text.startsWith('-') || text.startsWith('@{') || text === 'HEAD' || text.includes('\0')) {
				return '올바른 새 브랜치 이름을 입력하세요.';
			}
			try {
				await git.run(['check-ref-format', '--branch', text]);
			} catch {
				return 'Git에서 사용할 수 없는 브랜치 이름입니다.';
			}
			const exists = await git.text(['for-each-ref', '--format=%(refname)', 'refs/heads/' + text]);
			return exists ? '같은 이름의 브랜치가 있습니다.' : undefined;
		}
	});
}

async function createBranch(repo: Repository, git: Git, status: Status, start?: string): Promise<boolean> {
	requireNormal(status);
	const name = await branchName(git);
	if (!name) {
		return false;
	}
	await ensureReady(git, status.revision);
	checkSaved(git);
	await repo.createBranch(name, true, start);
	return true;
}

async function switchBranch(api: API, repo: Repository, git: Git, status: Status): Promise<boolean> {
	requireNormal(status);
	const target = await selectBranch(git, status.branch, 'Switch Branch', !!status.head);
	if (!target) {
		return false;
	}
	if (target.action !== 'checkout') {
		if (target.action === 'compare') {
			await compare(api, repo, git, status);
			return false;
		}
		return createBranch(repo, git, status);
	}
	let localName: string | undefined;
	if (target.remote) {
		localName = await branchName(git, target.name.slice(target.name.indexOf('/') + 1));
		if (!localName) {
			return false;
		}
	}
	let shouldStash = false;
	if (status.files.length) {
		const choice = await vscode.window.showWarningMessage('현재 변경을 어떻게 처리할까요?', {
			modal: true, detail: `${status.branch || 'HEAD'} → ${target.name}\n\nBring Changes는 변경을 유지합니다. Stash & Switch는 추적하지 않는 파일까지 임시 보관합니다.`
		}, 'Bring Changes', 'Stash & Switch');
		if (!choice) {
			return false;
		}
		shouldStash = choice === 'Stash & Switch';
	}
	await ensureReady(git, status.revision);
	checkSaved(git);
	if (shouldStash) {
		await repo.createStash({ includeUntracked: true, message: `Git Desktop · ${status.branch || 'HEAD'}` });
	}
	if (target.remote && localName) {
		await git.run(['switch', '--track', '-c', localName, target.ref]);
	} else {
		await repo.checkout(target.name);
	}
	return true;
}

async function compare(api: API, repo: Repository, git: Git, status: Status): Promise<void> {
	const next = await selectBranch(git, status.branch, 'Compare with Branch');
	if (next?.action !== 'checkout' || !status.head) {
		return;
	}
	const ref = objectId(next.id);
	const [changes, counts] = await Promise.all([
		repo.diffBetween(ref, status.head), git.text(['rev-list', '--left-right', '--count', ref + '...' + status.head])
	]);
	const [behind, ahead] = counts.trim().split(/\s+/);
	if (!changes.length) {
		void vscode.window.showInformationMessage('두 브랜치의 파일 내용이 동일합니다.');
		return;
	}
	const chosen = await vscode.window.showQuickPick(changes.map(item => ({
		label: path.relative(git.root, item.uri.fsPath), item
	})), { title: `${next.name} ↔ ${status.branch || 'HEAD'}  ·  ↓${behind} ↑${ahead}`, placeHolder: 'Choose a file to compare' });
	if (chosen) {
		await vscode.commands.executeCommand('vscode.diff', api.toGitUri(chosen.item.originalUri, ref), api.toGitUri(chosen.item.uri, status.head), chosen.label);
	}
}

async function push(repo: Repository, git: Git, status: Status): Promise<boolean> {
	requireBranch(status);
	const current = repo.state.HEAD;
	if (!current?.name || current.name !== status.branch || current.commit !== status.head) {
		throw new Error('현재 브랜치 정보가 변경됐습니다. 새로 고친 뒤 다시 시도하세요.');
	}
	if (status.behind > 0) {
		throw new Error('원격 브랜치에 새 커밋이 있습니다. Pull로 먼저 반영하세요.');
	}
	if (status.upstream) {
		await repo.push();
		return true;
	}
	const remotes = repo.state.remotes.filter(r => !r.isReadOnly);
	if (!remotes.length) {
		throw new Error('푸시할 원격 저장소가 없습니다. Git: Add Remote를 먼저 실행하세요.');
	}
	const target = remotes.length === 1 ? remotes[0] : await vscode.window.showQuickPick(remotes.map(r => ({ label: r.name, name: r.name })), { title: 'Publish Branch' });
	if (!target || !await confirm('원격 저장소에 브랜치를 게시할까요?', target.name + '/' + current.name, 'Publish Branch')) {
		return false;
	}
	await ensureReady(git, status.revision);
	await repo.push(target.name, current.name, true);
	return true;
}

async function openGitHub(repo: Repository, git: Git, status: Status, pr: boolean): Promise<boolean> {
	const source = repo.state.remotes.find(r => r.name === repo.state.HEAD?.upstream?.remote) ??
		repo.state.remotes.find(r => r.name === 'origin') ?? repo.state.remotes[0];
	const url = source?.fetchUrl ?? source?.pushUrl ?? '';
	const match = /^(?:https:\/\/github\.com\/|(?:ssh:\/\/)?git@github\.com(?:-[\w.-]+)?[:/])([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/i.exec(url);
	if (!match || !source || [match[1], match[2]].some(s => s === '.' || s === '..')) {
		throw new Error('GitHub 원격 저장소 주소를 확인하세요.');
	}
	let target = `https://github.com/${match[1]}/${match[2]}`;
	if (pr) {
		requireBranch(status);
		if (status.ahead || !status.upstream) {
			if (!await confirm('현재 브랜치를 푸시한 뒤 GitHub에서 Pull Request를 작성할까요?', source.name + '/' + status.branch, 'Push & Continue')) {
				return false;
			}
			await ensureReady(git, status.revision);
			await repo.push(source.name, status.branch, !status.upstream);
		}
		const head = repo.state.HEAD?.upstream?.name ?? status.branch;
		target += '/compare/' + head.split('/').map(encodeURIComponent).join('/') + '?expand=1';
	}
	await vscode.env.openExternal(vscode.Uri.parse(target));
	return true;
}

async function showRules(git: Git): Promise<void> {
	const selection = await vscode.window.showQuickPick([
		{ label: '$(repo) .gitignore', description: 'Shared', kindName: 'shared' as const },
		{ label: '$(person) .git/info/exclude', description: 'Local Only', kindName: 'local' as const }
	], { title: 'Manage Ignore Rules' });
	if (!selection) {
		return;
	}
	const kind: GitDesktopIgnoreKind = selection.kindName;
	const file = await readRules(git, kind);
	const doc = await vscode.workspace.openTextDocument(file.exists ? vscode.Uri.file(file.path) : vscode.Uri.file(file.path).with({ scheme: 'untitled' }));
	await vscode.window.showTextDocument(doc, { preview: false });
}

async function openFile(api: API, git: Git, action: Extract<GitDesktopAction, { type: 'openFile' | 'openDiff' }>) {
	const files = action.commit ? await git.commitFiles(objectId(action.commit)) : (await git.status()).files;
	const [f] = requireFiles(files, [action.path]);
	const uri = vscode.Uri.file(localFile(git.root, f.path));
	const status = action.staged || action.commit ? f.index : f.worktree;
	const left = vscode.Uri.file(localFile(git.root, f.original && (status === 'R' || status === 'C') ? f.original : f.path));
	const base = action.commit ? await git.parent(action.commit) : action.staged ? 'HEAD' : '';
	if (f.conflict) {
		await vscode.commands.executeCommand('git.openMergeEditor', uri);
	} else if (f.submodule) {
		await vscode.commands.executeCommand('revealInExplorer', uri);
	} else if (action.type === 'openFile') {
		const target = status === 'D' ? api.toGitUri(left, base ?? 'HEAD') : action.commit ? api.toGitUri(uri, action.commit) : uri;
		await vscode.commands.executeCommand('vscode.open', target, { preview: false });
	} else {
		const right = action.commit ? api.toGitUri(uri, action.commit) : action.staged ? api.toGitUri(uri, '') : uri;
		await vscode.commands.executeCommand('vscode.diff', api.toGitUri(left, base ?? '~'), right, path.basename(f.path), { preview: true });
	}
}

export class Operations {
	private readonly ignores = new IgnoreEdits();

	async run(api: API, repo: Repository, git: Git, revision: string, action: GitDesktopAction): Promise<GitDesktopActionResult> {
		const status = await ensureReady(git, revision);
		switch (action.type) {
			case 'refresh': return { changed: true };
			case 'stage':
			case 'unstage': {
				const files = requireFiles(status.files, action.paths);
				if (action.type === 'stage') {
					checkSaved(git, files);
				}
				await stageFiles(git, files, action.type === 'stage');
				return { changed: true };
			}
			case 'discard':
				return { changed: await discard(git, revision, requireFiles(status.files, action.paths)) };
			case 'stageHunk':
			case 'unstageHunk': {
				const files = requireFiles(status.files, [action.path]);
				if (action.type === 'stageHunk') {
					checkSaved(git, files);
				}
				await applyHunk(git, action.path, action.type === 'unstageHunk', action.index, action.fingerprint);
				return { changed: true };
			}
			case 'ignore': {
				const files = requireFiles(status.files, action.paths);
				checkRuleSaved(await rulePath(git, action.kind));
				const added = await this.ignores.append(git, action);
				const tracked = files.some(f => f.worktree !== '?');
				return { changed: !!added, undoIgnore: added, message: !added ? '이미 등록한 규칙입니다.' : tracked ? '무시 규칙을 추가했습니다. 이미 추적 중인 파일은 계속 표시됩니다.' : '무시 규칙을 추가했습니다.' };
			}
			case 'undoIgnore':
				await this.ignores.undo(git, action.edit, checkRuleSaved);
				return { changed: true };
			case 'rules':
				await showRules(git);
				return {};
			case 'openFile':
			case 'openDiff':
				await openFile(api, git, action);
				return {};
			case 'useMessage':
				return { description: (await repo.getCommit(objectId(action.id))).message };
			case 'recentMessage': {
				const recent = await repo.log({ maxEntries: 30 });
				const choice = await vscode.window.showQuickPick(recent.map(commit => ({ label: commit.message.split('\n')[0], description: commit.hash.slice(0, 8), commit })), { title: 'Recent Commit Messages' });
				return choice ? { description: choice.commit.message } : {};
			}
			case 'commit': {
				requireNormal(status);
				const summary = action.summary.trim();
				if (!summary || /[\0\r\n]/.test(summary) || action.description.includes('\0')) {
					throw new Error('커밋 제목을 한 줄로 입력하세요.');
				}
				if (!action.amend && !status.files.some(f => f.index !== '.')) {
					throw new Error('커밋할 변경을 선택하세요.');
				}
				if (action.amend && (!status.head || !await confirm('마지막 커밋을 수정할까요?', '기존 커밋의 ID가 변경됩니다.', 'Amend Commit'))) {
					return {};
				}
				if (repo.isBranchProtected() && !await confirm('보호된 브랜치에 커밋할까요?', status.branch, 'Commit')) {
					return {};
				}
				await ensureReady(git, revision);
				const message = action.description.trim() ? summary + '\n\n' + action.description.trim() : summary;
				const settings = vscode.workspace.getConfiguration('git', repo.rootUri);
				await repo.commit(message, { all: false, amend: action.amend, postCommitCommand: null, useEditor: false,
					signCommit: settings.get('enableCommitSigning') || undefined, signoff: settings.get('alwaysSignOff', false) });
				if (action.push) {
					try {
						await repo.status();
						await push(repo, git, await ensureReady(git, (await git.status()).revision));
					} catch (error) {
						void vscode.window.showErrorMessage(`커밋은 완료됐지만 푸시하지 못했습니다. ${error.message}`);
					}
				}
				return { changed: true, description: '' };
			}
			case 'undoCommit': {
				requireBranch(status);
				const commit = await repo.getCommit(objectId(status.head));
				if (commit.parents.length > 1 || (await git.text(['branch', '-r', '--contains', commit.hash])).trim()) {
					throw new Error('이미 원격에 반영된 커밋이나 병합 커밋은 Revert Commit을 사용하세요.');
				}
				if (!await confirm('마지막 커밋을 취소하고 변경을 스테이징 상태로 유지할까요?', commit.message, 'Undo Commit')) {
					return {};
				}
				await ensureReady(git, revision);
				if (commit.parents.length) {
					await git.run(['reset', '--soft', objectId(commit.parents[0])]);
				} else {
					await git.run(['update-ref', '-d', 'HEAD', commit.hash]);
				}
				return { changed: true, description: commit.message };
			}
			case 'reset':
				return reset(repo, git, status, action.id);
			case 'revert': {
				requireBranch(status);
				if (status.files.length) {
					throw new Error('현재 변경을 먼저 커밋하거나 임시 보관하세요.');
				}
				const commit = await repo.getCommit(objectId(action.id));
				if (!await confirm('이 커밋을 되돌리는 새 커밋을 만들까요?', commit.message, 'Revert Commit')) {
					return {};
				}
				await ensureReady(git, revision);
				await git.run(['revert', '--no-edit', commit.hash]);
				return { changed: true };
			}
			case 'checkout': return { changed: await switchBranch(api, repo, git, status) };
			case 'branch':
			case 'branchFrom': {
				return { changed: await createBranch(repo, git, status, action.type === 'branchFrom' ? objectId(action.id) : undefined) };
			}
			case 'compare':
				await compare(api, repo, git, status);
				return {};
			case 'stash': {
				requireNormal(status);
				const message = await vscode.window.showInputBox({ title: 'Stash Changes', value: 'WIP on ' + (status.branch || 'HEAD'), prompt: 'Stash name (includes untracked files)' });
				if (message === undefined) {
					return {};
				}
				await ensureReady(git, revision);
				checkSaved(git);
				await repo.createStash({ message: message.trim(), includeUntracked: true });
				return { changed: true };
			}
			case 'applyStash':
			case 'popStash':
			case 'dropStash':
			case 'showStash': {
				const list = await stashes(git);
				const index = list.findIndex(s => s.id === action.id);
				if (index < 0) {
					throw new Error('선택한 임시 보관 항목이 변경됐습니다.');
				}
				if (action.type === 'showStash') {
					const content = await git.text(['stash', 'show', '-p', '--no-ext-diff', '--no-textconv', '--include-untracked', 'stash@{' + index + '}']);
					await vscode.window.showTextDocument(await vscode.workspace.openTextDocument({ language: 'diff', content }));
					return {};
				}
				requireNormal(status);
				if (action.type === 'dropStash' && !await confirm('임시 보관 항목을 삭제할까요?', list[index].subject, 'Delete Stash')) {
					return {};
				}
				checkSaved(git);
				if ((await stashes(git))[index]?.id !== action.id) {
					throw new Error('임시 보관 목록이 바뀌었습니다. 다시 선택하세요.');
				}
				if (action.type === 'dropStash') {
					await repo.dropStash(index);
				} else if (action.type === 'popStash') {
					await repo.popStash(index);
				} else {
					await repo.applyStash(index);
				}
				return { changed: true };
			}
			case 'addRemote':
				await vscode.commands.executeCommand('git.addRemote', repo.rootUri);
				return { changed: true };
			case 'fetch':
				await repo.fetch({ all: true });
				return { changed: true };
			case 'pull':
				requireBranch(status);
				checkSaved(git);
				await repo.pull();
				return { changed: true };
			case 'publish':
			case 'push':
				return { changed: await push(repo, git, status) };
			case 'openRemote':
			case 'pullRequest':
				return { changed: await openGitHub(repo, git, status, action.type === 'pullRequest') };
		}
	}
}
