/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { KeyCode, KeyMod } from '../../../../base/common/keyCodes.js';
import { EditorContextKeys } from '../../../../editor/common/editorContextKeys.js';
import { localize2 } from '../../../../nls.js';
import { Action2, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { KeybindingWeight } from '../../../../platform/keybinding/common/keybindingsRegistry.js';
import { ActiveEditorContext } from '../../../common/contextkeys.js';
import { TEXT_DIFF_EDITOR_ID } from '../../../common/editor.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { AbstractTextEditor } from './textEditor.js';
import { TextResourceEditor } from './textResourceEditor.js';

const textEditorActive = ContextKeyExpr.or(
	ActiveEditorContext.isEqualTo('workbench.editors.files.textFileEditor'),
	ActiveEditorContext.isEqualTo(TEXT_DIFF_EDITOR_ID),
	ActiveEditorContext.isEqualTo(TextResourceEditor.ID)
);

for (const { id, title, primary, secondary, delta } of [
	{
		id: 'workbench.action.editorGroupFontZoomIn',
		title: localize2('editorGroupFontZoomIn', "Increase Active Editor Group Font Size"),
		primary: KeyCode.Equal,
		secondary: [KeyMod.Shift | KeyCode.Equal, KeyCode.NumpadAdd],
		delta: 1,
	},
	{
		id: 'workbench.action.editorGroupFontZoomOut',
		title: localize2('editorGroupFontZoomOut', "Decrease Active Editor Group Font Size"),
		primary: KeyCode.Minus,
		secondary: [KeyCode.NumpadSubtract],
		delta: -1,
	},
	{
		id: 'workbench.action.editorGroupFontZoomReset',
		title: localize2('editorGroupFontZoomReset', "Reset Active Editor Group Font Size"),
		primary: KeyCode.Digit0,
		secondary: [KeyCode.Numpad0],
		delta: undefined,
	},
]) {
	registerAction2(class extends Action2 {
		constructor() {
			super({
				id,
				title,
				f1: true,
				precondition: textEditorActive,
				keybinding: {
					weight: KeybindingWeight.WorkbenchContrib + 1,
					when: ContextKeyExpr.and(EditorContextKeys.editorTextFocus, EditorContextKeys.isInEmbeddedEditor.negate()),
					primary: KeyMod.CtrlCmd | primary,
					secondary: secondary.map(key => KeyMod.CtrlCmd | key),
				},
			});
		}

		override run(accessor: ServicesAccessor): void {
			const pane = accessor.get(IEditorService).activeEditorPane;
			if (pane instanceof AbstractTextEditor) {
				pane.adjustGroupFontSize(delta);
			}
		}
	});
}
