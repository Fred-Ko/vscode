/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { URI } from '../../../../../base/common/uri.js';
import { upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { CommandsRegistry } from '../../../../../platform/commands/common/commands.js';
import { TestInstantiationService } from '../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { IListService } from '../../../../../platform/list/browser/listService.js';
import { IWorkspaceContextService } from '../../../../../platform/workspace/common/workspace.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { IViewsService } from '../../../../services/views/common/viewsService.js';
import { OPEN_FOLDER_IN_NEW_WINDOW_COMMAND_ID, REVEAL_IN_EXPLORER_COMMAND_ID } from '../../browser/fileConstants.js';
import { IExplorerService } from '../../browser/files.js';
import { ExplorerView } from '../../browser/views/explorerView.js';
import { ExplorerFolderContext, SESSIONS_FILES_VIEW_ID, VIEW_ID } from '../../common/files.js';
import { IFileService, IFileStatWithMetadata } from '../../../../../platform/files/common/files.js';
import { IHostService } from '../../../../services/host/browser/host.js';
import { IOpenEmptyWindowOptions, IOpenWindowOptions, IWindowOpenable } from '../../../../../platform/window/common/window.js';
import { isIMenuItem, MenuId, MenuRegistry } from '../../../../../platform/actions/common/actions.js';
import { ResourceContextKey } from '../../../../common/contextkeys.js';
import { MockContextKeyService } from '../../../../../platform/keybinding/test/common/mockKeybindingService.js';
import '../../browser/fileCommands.js';
import '../../browser/fileActions.contribution.js';

suite('Reveal in Explorer command', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	const resource = URI.file('/workspace/folder');

	function createServices(viewId: string, selectError?: Error) {
		const instantiation = store.add(new TestInstantiationService());
		const calls: object[] = [];
		const view = upcastPartial<ExplorerView>({
			autoReveal: true,
			setExpanded: expanded => { calls.push({ expanded }); return true; },
			focus: () => { calls.push({ focus: true }); },
		});
		instantiation.stub(IWorkspaceContextService, upcastPartial<IWorkspaceContextService>({ isInsideWorkspace: () => true }));
		instantiation.stub(IEditorService, upcastPartial<IEditorService>({}));
		instantiation.stub(IListService, upcastPartial<IListService>({}));
		instantiation.stub(IViewsService, upcastPartial<IViewsService>({
			openView: async <T>(id: string, focus?: boolean) => { calls.push({ view: id, focus }); return view as T; },
		}));
		instantiation.stub(IExplorerService, upcastPartial<IExplorerService>({
			getViewId: () => viewId,
			select: async (uri, reveal) => {
				calls.push({ select: uri.toString(), reveal, autoReveal: view.autoReveal });
				if (selectError) {
					throw selectError;
				}
			},
		}));
		return { instantiation, calls, view };
	}

	for (const viewId of [VIEW_ID, SESSIONS_FILES_VIEW_ID]) {
		test(`reveals in the application's Explorer: ${viewId}`, async () => {
			const { instantiation, calls, view } = createServices(viewId);
			await instantiation.invokeFunction(CommandsRegistry.getCommand(REVEAL_IN_EXPLORER_COMMAND_ID)!.handler, resource);
			assert.deepStrictEqual({ calls, autoReveal: view.autoReveal }, {
				calls: [
					{ view: viewId, focus: false },
					{ expanded: true },
					{ select: resource.toString(), reveal: 'force', autoReveal: false },
					{ focus: true },
				],
				autoReveal: true,
			});
		});
	}

	test('restores auto-reveal when selection fails', async () => {
		const error = new Error('Selection failed');
		const { instantiation, view } = createServices(SESSIONS_FILES_VIEW_ID, error);
		await assert.rejects(async () => instantiation.invokeFunction(CommandsRegistry.getCommand(REVEAL_IN_EXPLORER_COMMAND_ID)!.handler, resource), error);
		assert.strictEqual(view.autoReveal, true);
	});
});

suite('폴더를 새 창에서 열기', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	for (const resource of [URI.file('/workspace/한글 폴더'), URI.parse('vscode-remote://ssh-remote+server/workspace/folder')]) {
		test(`선택한 ${resource.scheme} 폴더를 강제로 새 창에서 연다`, async () => {
			const instantiation = store.add(new TestInstantiationService());
			const calls: { resources: IWindowOpenable[]; options?: IOpenWindowOptions }[] = [];
			instantiation.stub(IEditorService, upcastPartial<IEditorService>({}));
			instantiation.stub(IListService, upcastPartial<IListService>({}));
			instantiation.stub(IFileService, upcastPartial<IFileService>({
				stat: async uri => {
					assert.strictEqual(uri, resource);
					return upcastPartial<IFileStatWithMetadata>({ isDirectory: true });
				}
			}));
			instantiation.stub(IHostService, upcastPartial<IHostService>({
				openWindow: async (resources?: IOpenEmptyWindowOptions | IWindowOpenable[], options?: IOpenWindowOptions) => {
					assert.ok(Array.isArray(resources));
					calls.push({ resources, options });
				}
			}));
			await instantiation.invokeFunction(CommandsRegistry.getCommand(OPEN_FOLDER_IN_NEW_WINDOW_COMMAND_ID)!.handler, resource);
			assert.deepStrictEqual(calls, [{ resources: [{ folderUri: resource }], options: { forceNewWindow: true } }]);
		});
	}

	test('파일을 폴더로 열지 않는다', async () => {
		const instantiation = store.add(new TestInstantiationService());
		instantiation.stub(IEditorService, upcastPartial<IEditorService>({}));
		instantiation.stub(IListService, upcastPartial<IListService>({}));
		instantiation.stub(IFileService, upcastPartial<IFileService>({ stat: async () => upcastPartial<IFileStatWithMetadata>({ isDirectory: false }) }));
		instantiation.stub(IHostService, upcastPartial<IHostService>({ openWindow: async () => assert.fail('파일에 새 창을 열면 안 됩니다') }));
		await instantiation.invokeFunction(CommandsRegistry.getCommand(OPEN_FOLDER_IN_NEW_WINDOW_COMMAND_ID)!.handler, URI.file('/workspace/file.txt'));
	});

	test('폴더의 우클릭 메뉴에만 표시한다', () => {
		const context = store.add(new MockContextKeyService());
		const isFolder = ExplorerFolderContext.bindTo(context);
		const hasResource = ResourceContextKey.HasResource.bindTo(context);
		const items = MenuRegistry.getMenuItems(MenuId.ExplorerContext).filter(isIMenuItem).filter(item => item.command.id === OPEN_FOLDER_IN_NEW_WINDOW_COMMAND_ID);
		const visible = [[true, true], [false, true], [true, false]].map(([folder, resource]) => {
			isFolder.set(folder);
			hasResource.set(resource);
			return items.some(item => item.when?.evaluate({ getValue: key => context.getContextKeyValue(key) }));
		});
		assert.deepStrictEqual({ count: items.length, group: items[0]?.group, visible }, { count: 1, group: 'navigation', visible: [true, false, false] });
	});
});
