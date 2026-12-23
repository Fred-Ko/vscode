/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IContextMenuDelegate } from '../../../../base/browser/contextmenu.js';
import * as dom from '../../../../base/browser/dom.js';
import { getDefaultHoverDelegate } from '../../../../base/browser/ui/hover/hoverDelegateFactory.js';
import { TriStateCheckbox } from '../../../../base/browser/ui/toggle/toggle.js';
import { IAction, Separator, SubmenuAction, toAction } from '../../../../base/common/actions.js';
import { DisposableStore, MutableDisposable } from '../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { localize } from '../../../../nls.js';
import { IClipboardService } from '../../../../platform/clipboard/common/clipboardService.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IContextKeyService } from '../../../../platform/contextkey/common/contextkey.js';
import { ContextMenuService as WorkbenchContextMenuService } from '../../../../platform/contextview/browser/contextMenuService.js';
import { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import { IHoverService } from '../../../../platform/hover/browser/hover.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IKeybindingService } from '../../../../platform/keybinding/common/keybinding.js';
import { IOpenerService } from '../../../../platform/opener/common/opener.js';
import { defaultButtonStyles, defaultCheckboxStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import { IViewPaneOptions, ViewPane } from '../../../browser/parts/views/viewPane.js';
import { IViewDescriptorService } from '../../../common/views.js';
import type { GitDesktopCommit, GitDesktopFile } from '../common/gitDesktopProtocol.js';
import { canIgnore, FolderRow, ignoreExtensions, included, parentFolders, staged } from '../common/model.js';
import { GitDesktopService, IGitDesktopService } from './service.js';

export function action(id: string, label: string, run: () => void | Promise<void>, enabled = true): IAction {
	return toAction({ id: 'gitDesktop.' + id, label, run, enabled });
}

export function button(parent: HTMLElement, store: DisposableStore, hover: IHoverService, name: string, label: string, icon: ThemeIcon | undefined, run: () => void): HTMLButtonElement {
	const element = dom.append(parent, dom.$('button.gd-button.' + name)) as HTMLButtonElement;
	element.type = 'button';
	element.setAttribute('aria-label', label);
	if (icon) {
		dom.append(element, dom.$('span.' + ThemeIcon.asClassNameArray(icon).join('.')));
	}
	store.add(hover.setupManagedHover(getDefaultHoverDelegate('element'), element, label));
	store.add(dom.addDisposableListener(element, dom.EventType.CLICK, e => {
		dom.EventHelper.stop(e, true);
		run();
	}));
	return element;
}

export function selector(parent: HTMLElement, store: DisposableStore, hover: IHoverService, title: string, name: string, icon: ThemeIcon, run: () => void, dropdown = true): HTMLButtonElement {
	const control = button(parent, store, hover, 'gd-selector', title + ' · ' + name, icon, run);
	const text = dom.append(control, dom.$('.gd-selector-text'));
	dom.append(text, dom.$('span.gd-caption')).textContent = title;
	dom.append(text, dom.$('strong')).textContent = name;
	if (dropdown) {
		dom.append(control, dom.$('span.codicon.codicon-chevron-down'));
	}
	return control;
}

export function checkbox(parent: HTMLElement, store: DisposableStore, checked: boolean | 'mixed', change: (value: boolean) => void): TriStateCheckbox {
	const box = store.add(new TriStateCheckbox(localize('include', "Include in Commit"), checked, {
		...defaultCheckboxStyles, size: 16,
		checkboxBackground: checked ? defaultButtonStyles.buttonBackground : defaultCheckboxStyles.checkboxBackground,
		checkboxForeground: checked ? defaultButtonStyles.buttonForeground : defaultCheckboxStyles.checkboxForeground
	}));
	dom.append(parent, box.domNode);
	box.domNode.setAttribute('aria-checked', String(checked));
	store.add(box.onChange(() => {
		const value = box.checked === true;
		// The authoritative state is the Git index, including when the operation fails or is cancelled.
		box.checked = checked;
		box.domNode.setAttribute('aria-checked', String(checked));
		change(value);
	}));
	for (const event of [dom.EventType.MOUSE_DOWN, dom.EventType.CLICK, dom.EventType.DBLCLICK]) {
		store.add(dom.addDisposableListener(box.domNode, event, e => e.stopPropagation()));
	}
	return box;
}

export function fileActions(service: GitDesktopService, files: readonly GitDesktopFile[], clipboard: IClipboardService): IAction[] {
	const one = files.length === 1;
	const file = files[0];
	const paths = files.map(item => item.path);
	const valid = files.some(canIgnore);
	const result: IAction[] = [];
	if (one) {
		result.push(action('openFile', localize('openFile', "Open File"), () => service.execute({ type: 'openFile', path: file.path, staged: file.worktree === '.', commit: service.commit?.id })));
	}
	result.push(action('copyAbsolute', one ? localize('copyPath', "Copy Path") : localize('copyPaths', "Copy Selected Paths"), () => clipboard.writeText(paths.map(p => service.uri(p).fsPath).join('\n'))),
		action('copyRelative', one ? localize('copyRelative', "Copy Relative Path") : localize('copyRelatives', "Copy Selected Relative Paths"), () => clipboard.writeText(paths.join('\n'))));
	if (service.history) {
		return result;
	}
	result.push(new Separator());
	for (const kind of ['shared', 'local'] as const) {
		const label = kind === 'local'
			? one ? localize('excludeLocal', "Ignore File Locally (Add to .git/info/exclude)") : localize('excludeLocals', "Ignore {0} Selected Files Locally (Add to .git/info/exclude)", files.length)
			: one ? localize('ignore', "Ignore File (Add to .gitignore)") : localize('ignores', "Ignore {0} Selected Files (Add to .gitignore)", files.length);
		result.push(action('ignore.' + kind, label, () => service.execute({ type: 'ignore', kind, paths }), valid));
		if (one) {
			const folders = parentFolders(file.path);
			if (folders.length) {
				const title = kind === 'local' ? localize('subLocal', "Ignore Folder Locally (Add to .git/info/exclude)") : localize('subShared', "Ignore Folder (Add to .gitignore)");
				result.push(new SubmenuAction('gitDesktop.ignoreFolder.' + kind, title, folders.map((folder, i) =>
					action('folder.' + kind + '.' + i, folder, () => service.execute({ type: 'ignore', kind, paths, folder }), valid))));
			}
		}
	}
	for (const extension of ignoreExtensions(files)) {
		result.push(action('extension.' + extension, localize('ext', "Ignore All {0} Files (Add to .gitignore)", extension),
			() => service.execute({ type: 'ignore', kind: 'shared', paths, extension }), valid));
	}
	result.push(new Separator());
	if (one && staged(file) && file.worktree !== '.') {
		result.push(action('viewStaged', localize('staged', "Show Included Changes"), () => service.selectFile(file, true)),
			action('viewWorking', localize('working', "Show Remaining Changes"), () => service.selectFile(file, false)));
	}
	if (included(files) !== true) {
		result.push(action('includeFiles', one ? localize('stage', "Include in Commit") : localize('stageAll', "Include Selected Files"), () => service.toggle(files, true), !files.some(f => f.conflict)));
	}
	if (files.some(staged)) {
		result.push(action('excludeFiles', one ? localize('unstage', "Exclude from Commit") : localize('unstageAll', "Exclude Selected Files"), () => service.toggle(files, false), !files.some(f => f.conflict)));
	}
	result.push(new Separator(), action('discard', one ? localize('discard', "Discard Changes...") : localize('discardMany', "Discard Changes to {0} Files...", files.length),
		() => service.execute({ type: 'discard', paths }), files.every(f => !f.conflict && !f.submodule && f.worktree !== '.')));
	return result;
}

export function folderActions(service: GitDesktopService, folder: FolderRow, clipboard: IClipboardService): IAction[] {
	const copy = [
		action('copyFolder', localize('copyFolder', "Copy Folder Path"), () => clipboard.writeText(service.uri(folder.path).fsPath)),
		action('copyRelativeFolder', localize('copyRelativeFolder', "Copy Relative Path"), () => clipboard.writeText(folder.path))
	];
	if (service.history) {
		return copy;
	}
	const file = folder.files.find(canIgnore);
	const ignore = (kind: 'shared' | 'local') => file && service.execute({ type: 'ignore', kind, paths: [file.path], folder: '/' + folder.path });
	const selected = included(folder.files);
	return [
		...copy,
		new Separator(),
		action('ignoreFolder', localize('subShared', "Ignore Folder (Add to .gitignore)"), () => ignore('shared'), !!file),
		action('excludeFolder', localize('subLocal', "Ignore Folder Locally (Add to .git/info/exclude)"), () => ignore('local'), !!file),
		new Separator(),
		action('toggleFolder', selected === true ? localize('unstageFolder', "Exclude Folder from Commit") : localize('stageFolder', "Include Folder in Commit"),
			() => service.toggle(folder.files), !folder.files.some(f => f.conflict))
	];
}

export const commitActions = (service: GitDesktopService, commit: GitDesktopCommit, clipboard: IClipboardService): IAction[] => [
	action('viewCommit', localize('viewCommit', "View Commit"), () => service.selectCommit(commit)),
	action('copyCommit', localize('copySha', "Copy Commit ID"), () => clipboard.writeText(commit.id)),
	action('useMessage', localize('useMessage', "Use Commit Message"), () => service.execute({ type: 'useMessage', id: commit.id })),
	new Separator(),
	action('branchFrom', localize('fromCommit', "Create Branch from Commit..."), () => service.execute({ type: 'branchFrom', id: commit.id })),
	action('revert', localize('revert', "Revert Commit..."), () => service.execute({ type: 'revert', id: commit.id }), commit.parents.length < 2),
	new Separator(),
	// Keep the destructive action in its own final group, styled by git-desktop-commit-menu.
	action('reset', localize('reset', "Reset to This Commit..."), () => service.execute({ type: 'reset', id: commit.id }),
		!!service.snapshot?.branch && !!service.snapshot.head && !service.snapshot.operation && !service.snapshot.files.some(file => file.conflict))
];

export function commitMenuDelegate(getAnchor: IContextMenuDelegate['getAnchor'], desktop: GitDesktopService, commit: GitDesktopCommit, clipboard: IClipboardService): IContextMenuDelegate {
	return { getAnchor, getMenuClassName: () => 'git-desktop-commit-menu', getActions: () => commitActions(desktop, commit, clipboard) };
}

export abstract class GitPane extends ViewPane {
	private readonly watcher = this._register(new MutableDisposable());
	private commitMenu?: WorkbenchContextMenuService;
	constructor(
		options: IViewPaneOptions,
		@IKeybindingService keys: IKeybindingService,
		@IContextMenuService menus: IContextMenuService,
		@IConfigurationService config: IConfigurationService,
		@IContextKeyService context: IContextKeyService,
		@IViewDescriptorService views: IViewDescriptorService,
		@IInstantiationService instantiation: IInstantiationService,
		@IOpenerService opener: IOpenerService,
		@IThemeService theme: IThemeService,
		@IHoverService hover: IHoverService,
		@IClipboardService protected readonly clipboard: IClipboardService,
		@IGitDesktopService protected readonly desktop: GitDesktopService
	) {
		super(options, keys, menus, config, context, views, instantiation, opener, theme, hover);
	}

	protected showCommitMenu(commit: GitDesktopCommit, getAnchor: IContextMenuDelegate['getAnchor']): void {
		// System menus cannot style an individual label. Use the workbench menu for this popup only.
		this.commitMenu ??= this._register(this.instantiationService.createInstance(WorkbenchContextMenuService));
		this.commitMenu.showContextMenu(commitMenuDelegate(getAnchor, this.desktop, commit, this.clipboard));
	}

	protected observe(visible: () => void): void {
		const update = () => {
			if (this.isBodyVisible()) {
				this.watcher.value ??= this.desktop.watch();
				visible();
			} else {
				this.watcher.clear();
			}
		};
		this._register(this.onDidChangeBodyVisibility(update));
		update();
	}
}
