/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as dom from '../../../../base/browser/dom.js';
import { IAction, Separator } from '../../../../base/common/actions.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { fromNow } from '../../../../base/common/date.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { localize } from '../../../../nls.js';
import { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import { IHoverService } from '../../../../platform/hover/browser/hover.js';
import { remoteAction } from '../common/model.js';
import { action, button, selector } from './controls.js';
import { GitDesktopService } from './service.js';

export function repositoryActions(desktop: GitDesktopService): IAction[] {
	const state = desktop.snapshot;
	const actions = [
		action('switchRepository', localize('switch', "Switch Repository..."), () => desktop.chooseRepository()),
		action('defaultWindow', localize('defaultWindow', "Default Repository Window..."), () => desktop.configureWindow()),
		action('refresh', localize('refresh', "Refresh"), () => desktop.refresh(true))
	];
	if (!state?.current) {
		return actions;
	}
	const clean = !state.operation && !state.files.some(file => file.conflict);
	const pushable = !!state.remote && !!state.branch && !!state.head && clean;
	const discard = state.files.filter(file => file.worktree !== '.' && !file.conflict && !file.submodule);
	return [
		...actions, new Separator(),
		action('checkout', localize('switchBranch', "Switch Branch..."), () => desktop.execute({ type: 'checkout' }), clean),
		action('branch', localize('newBranch', "New Branch..."), () => desktop.execute({ type: 'branch' }), !!state.head && clean),
		action('compare', localize('compare', "Compare with Branch..."), () => desktop.execute({ type: 'compare' }), !!state.head),
		new Separator(),
		action('addRemote', localize('addRemote', "Add Remote..."), () => desktop.execute({ type: 'addRemote' })),
		action('fetch', localize('fetch', "Fetch All Remotes"), () => desktop.execute({ type: 'fetch' }), !!state.remote),
		action('pull', localize('pull', "Pull"), () => desktop.execute({ type: 'pull' }), !!state.upstream && clean),
		action('push', state.upstream ? localize('push', "Push") : localize('publish', "Publish Branch..."), () => desktop.execute({ type: 'push' }), pushable),
		action('openRemote', localize('github', "Open on GitHub"), () => desktop.execute({ type: 'openRemote' }), !!state.remote),
		action('pullRequest', localize('pullRequest', "Create Pull Request..."), () => desktop.execute({ type: 'pullRequest' }), pushable),
		new Separator(),
		action('stash', localize('stashChanges', "Stash Changes..."), () => desktop.execute({ type: 'stash' }), !!state.files.length && clean && !!state.head),
		action('manageRules', localize('manageRules', "Manage Ignore Rules..."), () => desktop.execute({ type: 'rules' })),
		action('discardAll', localize('discardAll', "Discard All Unstaged Changes..."),
			() => desktop.execute({ type: 'discard', paths: discard.map(file => file.path) }), !!discard.length && clean)
	];
}

export function repositoryBar(parent: HTMLElement, desktop: GitDesktopService, store: DisposableStore, hover: IHoverService, menus: IContextMenuService): HTMLButtonElement {
	store.clear();
	dom.clearNode(parent);
	const state = desktop.snapshot;
	let first: HTMLButtonElement;
	if (state?.current) {
		const branch = selector(parent, store, hover, localize('branch', "Current branch"),
			state.branch || state.head.slice(0, 8) || 'HEAD', Codicon.gitBranch, () => desktop.execute({ type: 'checkout' }));
		branch.classList.add('gd-branch');
		first = branch;
		const remote = state.remote ? remoteAction(state) : 'addRemote';
		const names = {
			addRemote: localize('addRemote', "Add Remote..."),
			publish: localize('publishBranch', "Publish Branch"),
			fetch: localize('fetchRemote', "Fetch {0}", state.remote),
			pull: localize('pullRemote', "Pull {0}", state.remote),
			push: localize('pushRemote', "Push {0}", state.remote)
		};
		const caption = !state.remote ? localize('local', "Local repository") :
			remote === 'publish' ? localize('publishTo', "Publish to {0}", state.remote) :
				state.behind || state.ahead ? '↓ ' + state.behind + '  ↑ ' + state.ahead :
					state.lastFetch ? localize('lastFetch', "Last fetched {0}", fromNow(state.lastFetch, true)) : localize('notFetched', "Not fetched yet");
		const sync = selector(parent, store, hover, names[remote], caption,
			remote === 'fetch' ? Codicon.sync : remote === 'pull' ? Codicon.cloudDownload : Codicon.cloudUpload, () => desktop.execute({ type: remote }), false);
		sync.classList.add('gd-sync');
		dom.append(parent, dom.$('.gd-spacer'));
		const stashTitle = localize('stash', "Stash");
		const stash = button(parent, store, hover, 'gd-stash', stashTitle, Codicon.gitStash, () => desktop.execute({ type: 'stash' }));
		dom.append(stash, dom.$('span')).textContent = stashTitle;
		stash.disabled = !state.files.length || !state.head || !!state.operation;
		const prTitle = localize('createPr', "Create Pull Request");
		const pr = button(parent, store, hover, 'gd-pr', prTitle, Codicon.gitPullRequestCreate, () => desktop.execute({ type: 'pullRequest' }));
		dom.append(pr, dom.$('span')).textContent = prTitle;
		pr.disabled = !state.remote || !state.branch || !state.head || !!state.operation;
	} else {
		first = selector(parent, store, hover, localize('repository', "Current repository"), localize('chooseRepository', "Choose Repository..."), Codicon.repo, () => desktop.chooseRepository());
	}
	const more = button(parent, store, hover, 'gd-action', localize('actions', "Repository Actions..."), Codicon.ellipsis, () => {
		menus.showContextMenu({ getAnchor: () => more, getActions: () => repositoryActions(desktop) });
	});
	return first;
}
