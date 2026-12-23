/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Codicon } from '../../../../base/common/codicons.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { URI } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';
import { EditorInputCapabilities, IUntypedEditorInput } from '../../../common/editor.js';
import { EditorInput } from '../../../common/editor/editorInput.js';

export class GitDesktopInput extends EditorInput {
	static readonly ID = 'workbench.editor.gitDesktop';
	override get typeId(): string { return GitDesktopInput.ID; }
	override get editorId(): string { return GitDesktopInput.ID; }
	override get capabilities(): EditorInputCapabilities { return EditorInputCapabilities.Singleton | EditorInputCapabilities.Readonly; }
	readonly resource = URI.from({ scheme: 'git-desktop', path: '/changes' });

	override getName(): string {
		return localize('gitDesktopTab', "Git Desktop");
	}

	override getIcon(): ThemeIcon {
		return Codicon.githubInverted;
	}

	override matches(other: EditorInput | IUntypedEditorInput): boolean {
		return other instanceof GitDesktopInput || super.matches(other);
	}
}
