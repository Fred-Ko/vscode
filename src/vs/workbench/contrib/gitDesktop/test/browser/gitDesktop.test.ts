/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import * as sinon from 'sinon';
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
import { commitActions } from '../../browser/controls.js';
import { GitDesktopService } from '../../browser/service.js';
import type { GitDesktopFile, GitDesktopRequest, GitDesktopSnapshot } from '../../common/gitDesktopProtocol.js';
import { changeRows, contextFiles, hunkAt, ignoreExtensions, included, parentFolders, remoteAction, repositoryWindowSetting, WindowChoice } from '../../common/model.js';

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
});
