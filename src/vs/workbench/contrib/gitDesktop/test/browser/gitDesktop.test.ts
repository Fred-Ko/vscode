/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import * as sinon from 'sinon';
import { DeferredPromise } from '../../../../../base/common/async.js';
import { Schemas } from '../../../../../base/common/network.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IClipboardService } from '../../../../../platform/clipboard/common/clipboardService.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { ConfigurationTarget, IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { IDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { TestInstantiationService } from '../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { IQuickInputService } from '../../../../../platform/quickinput/common/quickInput.js';
import { InMemoryStorageService, IStorageService } from '../../../../../platform/storage/common/storage.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { IWorkbenchEnvironmentService } from '../../../../services/environment/common/environmentService.js';
import { IHostService } from '../../../../services/host/browser/host.js';
import { IViewsService } from '../../../../services/views/common/viewsService.js';
import { commitActions, fileActions, folderActions } from '../../browser/controls.js';
import { GitDesktopService } from '../../browser/service.js';
import type { GitDesktopFile, GitDesktopRequest, GitDesktopSnapshot } from '../../common/gitDesktopProtocol.js';
import { changeRows, contextFiles, filterCommits, filterFiles, historyFileTotals, historyLayout, hunkAt, ignoreExtensions, included, parentFolders, remoteAction, repositoryWindowSetting, WindowChoice } from '../../common/model.js';

suite('Git Desktop', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();
	const a = { path: 'dir/a.ts', index: 'M', worktree: '.' };
	const b = { path: 'dir/b.css', index: '.', worktree: '?' };
	const mixed = { path: 'dir/nested/c.ts', index: 'M', worktree: 'M' };

	function setupWindow(preference: string, remoteAuthority?: string) {
		const instantiation = disposables.add(new TestInstantiationService());
		const storage = disposables.add(new InMemoryStorageService());
		const state: GitDesktopSnapshot = {
			current: { root: '/project', name: 'project' }, head: '', branch: 'main', upstream: '', remote: '',
			ahead: 0, behind: 0, files: [a, b, mixed], stashes: [], author: '', revision: 'test'
		};
		const target = { root: '/other folder', name: 'other folder' };
		const prompt = sinon.stub().resolves({ result: undefined, checkboxChecked: false });
		const pick = sinon.stub();
		const openWindow = sinon.stub().resolves();
		const updateValue = sinon.stub().callsFake(async (_key, value) => { preference = value; });
		const error = sinon.stub();
		const executeCommand = sinon.stub().callsFake(async (_id, request: GitDesktopRequest) => {
			switch (request.type) {
				case 'status': return state;
				case 'selectRepository': return target;
				case 'history': return [];
				default: throw new Error(request.type);
			}
		});
		instantiation.set(IStorageService, storage);
		instantiation.stub(ICommandService, { executeCommand });
		instantiation.stub(IDialogService, { prompt });
		instantiation.stub(IConfigurationService, { getValue: sinon.stub().callsFake(() => preference), updateValue });
		instantiation.stub(IWorkbenchEnvironmentService, { remoteAuthority });
		instantiation.stub(IHostService, { openWindow });
		instantiation.stub(IQuickInputService, { pick });
		instantiation.stub(INotificationService, { error });
		instantiation.stub(IViewsService, {});
		instantiation.stub(IEditorService, {});
		const service = disposables.add(instantiation.createInstance(GitDesktopService));
		const clipboard = instantiation.stub(IClipboardService, {});
		return { service, prompt, pick, openWindow, updateValue, error, target, executeCommand, state, clipboard };
	}

	for (const choice of ['newWindow', 'currentWindow'] as const) {
		test(choice + ' 선택을 저장하면 다음부터 질문 없이 해당 저장소의 루트를 연다', async () => {
			const { service, prompt, openWindow, updateValue, error, target, executeCommand } = setupWindow('ask');
			prompt.resolves({ result: choice, checkboxChecked: true });
			await service.chooseRepository();
			await service.chooseRepository();
			assert.strictEqual(error.callCount, 0);
			assert.strictEqual(prompt.callCount, 1);
			assert.strictEqual(prompt.firstCall.args[0].detail, target.root);
			assert.strictEqual(updateValue.callCount, 1);
			assert.deepStrictEqual(updateValue.firstCall.args, [repositoryWindowSetting, choice, ConfigurationTarget.USER_LOCAL]);
			assert.strictEqual(openWindow.callCount, 2);
			const [[{ folderUri }], options] = openWindow.lastCall.args;
			assert.strictEqual(folderUri.toString(), URI.file(target.root).toString());
			assert.strictEqual(options.forceNewWindow, choice === 'newWindow');
			assert.strictEqual(options.forceReuseWindow, choice === 'currentWindow');
			assert.deepStrictEqual(executeCommand.lastCall.args[1].recent, [target.root, '/project']);
		});
	}

	test('취소하거나 현재 저장소를 선택하면 설정과 창을 모두 유지한다', async () => {
		const { service, prompt, openWindow, updateValue, target } = setupWindow('invalid');
		prompt.resolves({ result: undefined, checkboxChecked: true });
		await service.chooseRepository();
		target.root = '/project';
		await service.chooseRepository();
		assert.strictEqual(prompt.callCount, 1);
		assert.ok(!updateValue.called);
		assert.ok(!openWindow.called);
	});

	test('저장하지 않은 선택은 한 번만 적용되고 중복 클릭은 한 번만 처리한다', async () => {
		const { service, prompt, openWindow, updateValue } = setupWindow('ask');
		prompt.resolves({ result: 'currentWindow', checkboxChecked: false });
		await Promise.all([service.chooseRepository(), service.chooseRepository()]);
		assert.strictEqual(openWindow.callCount, 1);
		await service.chooseRepository();
		assert.strictEqual(prompt.callCount, 2);
		assert.ok(!updateValue.called);
	});

	test('SSH 창의 연결 대상과 원격 경로를 유지하고 설정을 다시 묻기로 변경할 수 있다', async () => {
		const authority = 'ssh-remote+qa';
		const { service, pick, prompt, openWindow, updateValue, target } = setupWindow('newWindow', authority);
		await service.chooseRepository();
		assert.ok(!prompt.called);
		const [[{ folderUri }], options] = openWindow.firstCall.args;
		assert.strictEqual(folderUri.scheme, Schemas.vscodeRemote);
		assert.strictEqual(folderUri.authority, authority);
		assert.strictEqual(folderUri.path, target.root);
		assert.strictEqual(options.remoteAuthority, authority);
		const choice: WindowChoice = 'ask';
		pick.resolves({ value: choice });
		await service.configureWindow();
		assert.deepStrictEqual(updateValue.firstCall.args, [repositoryWindowSetting, choice, ConfigurationTarget.USER_LOCAL]);
		await service.chooseRepository();
		assert.strictEqual(prompt.callCount, 1);
	});

	test('선택 범위 밖의 우클릭은 해당 파일만 대상으로 하며 확장자는 중복 없이 최대 다섯 개만 노출한다', () => {
		const files: GitDesktopFile[] = [a, b];
		assert.strictEqual(contextFiles(a, files), files);
		assert.deepStrictEqual(contextFiles(mixed, files), [mixed]);
		assert.deepStrictEqual(parentFolders(mixed.path), ['/dir/nested', '/dir']);
		const other = ['.gitignore', 'a.ts', 'b.js', 'c.py', 'x.txt', 'y.md'].map(path => ({ ...a, path }));
		assert.deepStrictEqual(ignoreExtensions([...files, ...other]), ['.ts', '.css', '.js', '.py', '.txt']);
	});

	test('트리의 접힌 폴더도 파일을 빠뜨리지 않고 선택하며 부분 스테이징을 구분한다', () => {
		const rows = changeRows([a, b, mixed], true, new Set(['dir']));
		assert.deepStrictEqual(rows, [{ kind: 'folder', path: 'dir', depth: 0, files: [a, b, mixed] }]);
		assert.strictEqual(included([a]), true);
		assert.strictEqual(included([b]), false);
		assert.strictEqual(included([mixed]), 'mixed');
		assert.strictEqual(included([a, b]), 'mixed');
		assert.strictEqual(included([{ ...a, conflict: true }]), false);
		assert.strictEqual(changeRows([a, b, mixed], true, new Set()).length, 5);
	});

	test('비교 구간 밖의 커서로는 다른 구간을 적용하지 않는다', () => {
		const hunks = [{ from: 2, removed: 4, to: 2, added: 1 }, { from: 20, removed: 0, to: 17, added: 5 }];
		assert.strictEqual(hunkAt(hunks, 5, true), 0);
		assert.strictEqual(hunkAt(hunks, 5, false), -1);
		assert.strictEqual(hunkAt(hunks, 20, false), 1);
	});

	test('원격과의 차이에 따라 가져오기, 풀, 푸시, 브랜치 게시를 구분한다', () => {
		const { state } = setupWindow('ask');
		const branch = { ...state, remote: 'origin', upstream: 'origin/main', head: 'head' };
		assert.strictEqual(remoteAction(branch), 'fetch');
		assert.strictEqual(remoteAction({ ...branch, ahead: 1 }), 'push');
		assert.strictEqual(remoteAction({ ...branch, ahead: 1, behind: 1 }), 'pull');
		assert.strictEqual(remoteAction({ ...branch, upstream: '' }), 'publish');
	});

	test('기록 메뉴의 마지막 빨간 항목은 우클릭한 커밋 ID만 보내며 리셋 방식을 미리 승인하지 않는다', async () => {
		const { service, executeCommand, state, clipboard } = setupWindow('ask');
		const id = 'b'.repeat(40);
		const commit = { id, message: 'target', author: 'test', timestamp: 0, parents: [], refs: [] };
		const current = { ...state, head: 'a'.repeat(40) };
		const read = executeCommand.withArgs('_gitDesktop.request', sinon.match({ type: 'status' })).resolves(current);
		const perform = executeCommand.withArgs('_gitDesktop.request', sinon.match({ type: 'action' })).resolves({});
		await service.refresh();
		const reset = commitActions(service, commit, clipboard).at(-1)!;
		assert.strictEqual(reset.id, 'gitDesktop.reset');
		assert.strictEqual(reset.enabled, true);
		await reset.run();
		assert.deepStrictEqual(perform.firstCall.args[1].action, { type: 'reset', id });
		read.resolves({ ...current, branch: '' });
		await service.refresh();
		assert.strictEqual(commitActions(service, commit, clipboard).at(-1)?.enabled, false);
	});

	test('기록과 파일 검색은 서로의 행을 바꾸지 않고 이름이 바뀐 파일도 찾는다', () => {
		const first = { id: 'abcd', message: 'update', author: 'user', timestamp: 0, parents: [], refs: ['main'] };
		const second = { ...first, id: '1234', message: 'cleanup', refs: [] };
		const files = [
			{ ...a, original: 'lib/legacy.ts', stats: { insertions: 11, deletions: 3 } },
			{ ...b, stats: { insertions: 4, deletions: 0 } }, mixed
		];
		const matches = filterFiles(files, 'LEGACY');
		assert.deepStrictEqual({
			rows: filterCommits([first, second], 'Main'),
			paths: matches.map(file => file.path), totals: historyFileTotals(files), filtered: historyFileTotals(matches)
		}, {
			rows: [first], paths: ['dir/a.ts'], totals: { insertions: 15, deletions: 3 }, filtered: { insertions: 11, deletions: 3 }
		});
	});

	test('편집기 너비에 따라 파일 목록과 비교 화면을 전환하고 넓어지면 사용자가 지정한 너비로 복원한다', () => {
		assert.deepStrictEqual([
			historyLayout(1150, 310, true, false), historyLayout(600, 310, true, false),
			historyLayout(400, 310, true, false), historyLayout(400, 310, true, true),
			historyLayout(1150, 310, true, true), historyLayout(1150, 310, false, false)
		], [
			{ compact: false, files: true, diff: true, fileWidth: 310 },
			{ compact: false, files: true, diff: true, fileWidth: 260 },
			{ compact: true, files: true, diff: false, fileWidth: 400 },
			{ compact: true, files: false, diff: true, fileWidth: 0 },
			{ compact: false, files: true, diff: true, fileWidth: 310 },
			{ compact: false, files: false, diff: true, fileWidth: 0 }
		]);
	});

	test('이전 요청이 늦게 끝나도 현재 커밋과 선택 파일을 유지하고 기록에서는 파일 변경 명령을 숨긴다', async () => {
		const { service, executeCommand, clipboard } = setupWindow('ask');
		const first = { id: 'a'.repeat(40), message: 'first', author: 'user', timestamp: 0, parents: [], refs: [] };
		const next = { ...first, id: 'b'.repeat(40) };
		const pending = new DeferredPromise<GitDesktopFile[]>();
		executeCommand.withArgs('_gitDesktop.request', sinon.match({ type: 'history' })).resolves([first, next]);
		const older = executeCommand.withArgs('_gitDesktop.request', sinon.match({ type: 'commitFiles', commit: first.id })).returns(pending.p);
		const newer = executeCommand.withArgs('_gitDesktop.request', sinon.match({ type: 'commitFiles', commit: next.id })).resolves([a, b]);
		sinon.stub(service, 'showEditor').resolves();
		await service.refresh();
		const slow = service.selectCommit(first, false);
		assert.ok(service.loadingFiles);
		await service.selectCommit(next, false);
		service.selectFile(b);
		await pending.complete([mixed]);
		await slow;
		service.selectFile(mixed);
		assert.deepStrictEqual([service.commit?.id, service.file?.path, service.loadingFiles], [next.id, b.path, false]);
		await service.selectCommit(next, false);
		assert.strictEqual(newer.callCount, 1);
		older.resolves([mixed]);
		await service.selectCommit(first, false);
		await service.selectCommit(next, false);
		assert.strictEqual(service.file?.path, b.path);
		const folder = { kind: 'folder' as const, depth: 0, path: 'dir', files: [a, b] };
		assert.deepStrictEqual(folderActions(service, folder, clipboard).map(action => action.id), ['gitDesktop.copyFolder', 'gitDesktop.copyRelativeFolder']);
		assert.deepStrictEqual(fileActions(service, [a], clipboard).map(action => action.id), ['gitDesktop.openFile', 'gitDesktop.copyAbsolute', 'gitDesktop.copyRelative']);
	});

	test('빈 커밋과 읽기 오류를 구분하고 변경 탭 복귀 뒤에는 대기 중인 파일을 표시하지 않는다', async () => {
		const { service, executeCommand } = setupWindow('ask');
		const item = { id: 'a'.repeat(40), message: 'empty', author: 'user', timestamp: 0, parents: [], refs: [] };
		executeCommand.withArgs('_gitDesktop.request', sinon.match({ type: 'history' })).resolves([item]);
		const read = executeCommand.withArgs('_gitDesktop.request', sinon.match({ type: 'commitFiles' }));
		const wait = new DeferredPromise<GitDesktopFile[]>();
		read.onFirstCall().rejects(new Error('missing commit'));
		read.onSecondCall().resolves([]);
		read.onThirdCall().returns(wait.p);
		sinon.stub(service, 'showEditor').resolves();
		await service.refresh();
		await service.selectCommit(item, false);
		assert.strictEqual(service.fileProblem, 'missing commit');
		await service.selectCommit(item, false);
		assert.deepStrictEqual([service.fileProblem, service.commitFiles, service.loadingFiles], ['', [], false]);
		const slow = service.selectCommit({ ...item, id: 'b'.repeat(40) }, false);
		service.showChanges();
		await wait.complete([mixed]);
		await slow;
		assert.deepStrictEqual([service.history, service.commitFiles, service.loadingFiles, service.file], [false, [], false, a]);
	});
});
