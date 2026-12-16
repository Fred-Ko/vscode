/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Codicon } from '../../../../base/common/codicons.js';
import { KeyCode, KeyMod } from '../../../../base/common/keyCodes.js';
import { DisposableStore, IDisposable } from '../../../../base/common/lifecycle.js';
import { localize, localize2 } from '../../../../nls.js';
import { MenuId, MenuRegistry } from '../../../../platform/actions/common/actions.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import { KeybindingWeight } from '../../../../platform/keybinding/common/keybindingsRegistry.js';
import { TERMINAL_VIEW_ID, TerminalCommandId } from '../common/terminal.js';
import { TerminalContextKeys } from '../common/terminalContextKey.js';
import { registerTerminalAction } from './terminalActions.js';

/** Registers the panel-only pane zoom command and its shared menu/button presentation. */
export function registerTerminalPaneZoomAction(): IDisposable {
	const store = new DisposableStore();
	store.add(registerTerminalAction({
		id: TerminalCommandId.TogglePaneZoom,
		title: localize2('terminalTogglePaneZoom', "Toggle Pane Zoom"),
		tooltip: localize('terminalZoomPaneTooltip', "Zoom Active Pane"),
		icon: Codicon.screenFull,
		toggled: {
			condition: TerminalContextKeys.paneZoomed,
			title: localize('terminalRestorePane', "Restore Split Layout"),
			tooltip: localize('terminalRestorePaneTooltip', "Restore Split Layout"),
			icon: Codicon.screenNormal
		},
		precondition: TerminalContextKeys.paneZoomAvailable,
		keybinding: {
			mac: { primary: KeyMod.CtrlCmd | KeyMod.Shift | KeyCode.Enter },
			when: ContextKeyExpr.and(TerminalContextKeys.focus, TerminalContextKeys.editorFocus.toNegated()),
			weight: KeybindingWeight.WorkbenchContrib + 1
		},
		menu: [
			{ id: MenuId.ViewTitle, group: 'navigation', order: 1.5, when: ContextKeyExpr.and(ContextKeyExpr.equals('view', TERMINAL_VIEW_ID), TerminalContextKeys.paneZoomAvailable, TerminalContextKeys.paneZoomed.toNegated()) },
			{ id: MenuId.TerminalInstanceContext, group: '1_create', order: 3 },
			{ id: MenuId.MenubarTerminalMenu, group: '5_manage', order: 1 }
		],
		run: async c => {
			const group = c.groupService.activeGroup;
			if (!group) {
				return;
			}
			await c.groupService.showPanel(false);
			if (c.groupService.activeGroup !== group) {
				return;
			}
			group.togglePaneZoom();
			await c.groupService.showPanel(true);
		}
	}));
	// Panel view headers are merged into the tab strip, so use a text action for a visible state.
	store.add(MenuRegistry.appendMenuItem(MenuId.ViewTitle, {
		command: {
			id: TerminalCommandId.TogglePaneZoom,
			title: localize('terminalPaneZoomStatus', "Zoomed · Restore"),
			tooltip: localize('terminalPaneZoomRestoreButton', "Restore Split Layout"),
			toggled: TerminalContextKeys.paneZoomed
		},
		group: 'navigation',
		order: 1.5,
		when: ContextKeyExpr.and(ContextKeyExpr.equals('view', TERMINAL_VIEW_ID), TerminalContextKeys.paneZoomed)
	}));
	return store;
}
