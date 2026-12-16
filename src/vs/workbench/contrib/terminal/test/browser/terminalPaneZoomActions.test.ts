/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { deepStrictEqual, strictEqual } from 'assert';
import { mock } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { isIMenuItem, MenuId, MenuRegistry } from '../../../../../platform/actions/common/actions.js';
import { CommandsRegistry } from '../../../../../platform/commands/common/commands.js';
import { TestInstantiationService } from '../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { ITerminalConfigurationService, ITerminalEditingService, ITerminalEditorService, ITerminalGroup, ITerminalGroupService, ITerminalInstanceService, ITerminalService } from '../../browser/terminal.js';
import { registerTerminalPaneZoomAction } from '../../browser/terminalPaneZoomActions.js';
import { DEFAULT_COMMANDS_TO_SKIP_SHELL, ITerminalProfileResolverService, ITerminalProfileService, TerminalCommandId } from '../../common/terminal.js';

suite('Workbench - Terminal pane zoom action', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	let instantiationService: TestInstantiationService;
	let groupService: ITerminalGroupService;
	let calls: string[];

	setup(() => {
		calls = [];
		const group = new class extends mock<ITerminalGroup>() {
			override isPaneZoomed = false;
			override togglePaneZoom(): void {
				this.isPaneZoomed = !this.isPaneZoomed;
				calls.push(this.isPaneZoomed ? 'zoom' : 'restore');
			}
		};
		groupService = new class extends mock<ITerminalGroupService>() {
			override activeGroup: ITerminalGroup | undefined = group;
			override async showPanel(focus?: boolean): Promise<void> { calls.push(focus ? 'focus' : 'show'); }
		};
		instantiationService = store.add(new TestInstantiationService());
		instantiationService.stub(ITerminalGroupService, groupService);
		instantiationService.stub(ITerminalService, {});
		instantiationService.stub(ITerminalConfigurationService, {});
		instantiationService.stub(ITerminalInstanceService, {});
		instantiationService.stub(ITerminalEditorService, {});
		instantiationService.stub(ITerminalEditingService, {});
		instantiationService.stub(ITerminalProfileService, {});
		instantiationService.stub(ITerminalProfileResolverService, {});
		store.add(registerTerminalPaneZoomAction());
	});

	test('명령을 반복 실행하면 확대·복원 뒤 패널 입력 포커스를 돌려준다', async () => {
		const command = CommandsRegistry.getCommand(TerminalCommandId.TogglePaneZoom)!;
		await command.handler(instantiationService);
		await command.handler(instantiationService);
		deepStrictEqual(calls, ['show', 'zoom', 'focus', 'show', 'restore', 'focus']);
	});

	test('활성 패널 그룹이 없으면 터미널을 만들거나 패널을 열지 않는다', async () => {
		groupService.activeGroup = undefined;
		await CommandsRegistry.getCommand(TerminalCommandId.TogglePaneZoom)!.handler(instantiationService);
		deepStrictEqual(calls, []);
	});

	test('패널을 여는 동안 활성 그룹이 바뀌면 다른 그룹을 확대하지 않는다', async () => {
		groupService.showPanel = async () => { groupService.activeGroup = undefined; };
		await CommandsRegistry.getCommand(TerminalCommandId.TogglePaneZoom)!.handler(instantiationService);
		deepStrictEqual(calls, []);
	});

	test('팔레트·메뉴·확대 및 복원 버튼은 같은 명령을 사용하고 셸로 전달하지 않는다', () => {
		const id = TerminalCommandId.TogglePaneZoom;
		const items = (menu: MenuId) => MenuRegistry.getMenuItems(menu).filter(isIMenuItem).filter(item => item.command.id === id);
		deepStrictEqual({ palette: items(MenuId.CommandPalette).length, terminalMenu: items(MenuId.MenubarTerminalMenu).length, context: items(MenuId.TerminalInstanceContext).length, buttons: items(MenuId.ViewTitle).length, skipShell: DEFAULT_COMMANDS_TO_SKIP_SHELL.includes(id) }, { palette: 1, terminalMenu: 1, context: 1, buttons: 2, skipShell: true });
		strictEqual(items(MenuId.ViewTitle).some(item => !item.command.icon && item.command.title === 'Zoomed · Restore'), true);
	});
});
