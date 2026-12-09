/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IAction, toAction } from '../../../../../base/common/actions.js';
import { URI } from '../../../../../base/common/uri.js';
import { localize } from '../../../../../nls.js';
import { getFlatContextMenuActions } from '../../../../../platform/actions/browser/menuEntryActionViewItem.js';
import { MenuItemAction, SubmenuItemAction } from '../../../../../platform/actions/common/actions.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';

interface IgnoreCandidate {
	readonly scope: 'exact' | 'under' | 'anywhere';
	readonly pattern: string;
	readonly isDirectory: boolean;
}

export async function getExplorerContextActions(
	menu: ReadonlyArray<[string, ReadonlyArray<MenuItemAction | SubmenuItemAction>]>,
	commands: ICommandService,
	resource: URI | undefined,
	selection: URI[],
): Promise<IAction[]> {
	const targets = new Map([
		['git.ignorePatterns', 'git.addToGitIgnore'],
		['git.localIgnorePatterns', 'git.addToGitExclude'],
	]);
	const hasIgnoreMenu = menu.some(([, actions]) => actions.some(action => action instanceof SubmenuItemAction && targets.has(action.item.submenu.id)));
	if (!resource || !hasIgnoreMenu) {
		return getFlatContextMenuActions(menu);
	}

	const candidates = await commands.executeCommand<IgnoreCandidate[]>('git.getExplorerIgnoreCandidates', resource).catch(() => []);
	return getFlatContextMenuActions(menu.map(([group, actions]) => [group, actions.flatMap(action => {
		const command = action instanceof SubmenuItemAction ? targets.get(action.item.submenu.id) : undefined;
		if (!command || !(action instanceof SubmenuItemAction)) {
			return [action];
		}
		if (!candidates?.length) {
			return [];
		}
		const items = selection.length > 1 ? [
			toAction({
				id: command,
				label: localize('gitIgnoreSelection', "Selected Items Only"),
				run: () => commands.executeCommand(command, resource, selection),
			})
		] : candidates.map(candidate => toAction({
			id: `${command}.${candidate.scope}`,
			label: candidate.scope === 'exact'
				? candidate.isDirectory
					? localize('gitIgnoreExactFolder', "This Folder Only  {0}", candidate.pattern)
					: localize('gitIgnoreExactFile', "This File Only  {0}", candidate.pattern)
				: candidate.scope === 'under'
					? localize('gitIgnoreUnder', "Under {0}  {1}", candidate.pattern.split('/**/')[0].slice(1), candidate.pattern)
					: localize('gitIgnoreAnywhere', "Anywhere in Repository  {0}", candidate.pattern),
			run: () => commands.executeCommand(command, resource, selection, candidate.scope),
		}));
		return [new SubmenuItemAction(action.item, action.hideActions, items, action.checked, action.groupTitle)];
	})]));
}
