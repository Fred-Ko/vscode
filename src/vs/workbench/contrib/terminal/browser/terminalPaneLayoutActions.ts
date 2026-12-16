/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { KeyCode, KeyMod } from '../../../../base/common/keyCodes.js';
import { IDisposable } from '../../../../base/common/lifecycle.js';
import { localize2 } from '../../../../nls.js';
import { MenuId } from '../../../../platform/actions/common/actions.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import { KeybindingWeight } from '../../../../platform/keybinding/common/keybindingsRegistry.js';
import { TerminalCommandId } from '../common/terminal.js';
import { TerminalContextKeys } from '../common/terminalContextKey.js';
import { registerTerminalAction } from './terminalActions.js';

export function registerTerminalPaneLayoutActions(): IDisposable {
	return registerTerminalAction({
		id: TerminalCommandId.EqualizePanes,
		title: localize2('terminalEqualizePanes', "Equalize Pane Sizes"),
		precondition: TerminalContextKeys.paneZoomAvailable,
		keybinding: {
			mac: { primary: KeyMod.CtrlCmd | KeyMod.Shift | KeyCode.Equal },
			when: ContextKeyExpr.and(TerminalContextKeys.focus, TerminalContextKeys.editorFocus.toNegated()),
			weight: KeybindingWeight.WorkbenchContrib + 1
		},
		menu: [
			{ id: MenuId.TerminalInstanceContext, group: '3_split', order: 10 },
			{ id: MenuId.MenubarTerminalMenu, group: '5_manage', order: 2 }
		],
		run: async c => {
			const group = c.groupService.activeGroup;
			if (!group || group.terminalInstances.length < 2) {
				return;
			}
			group.resizePanes(group.terminalInstances.map(() => 1 / group.terminalInstances.length));
			await c.groupService.showPanel(true);
		}
	});
}
