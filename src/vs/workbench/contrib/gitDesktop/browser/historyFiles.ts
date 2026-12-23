/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as dom from '../../../../base/browser/dom.js';
import { InputBox } from '../../../../base/browser/ui/inputbox/inputBox.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { Emitter } from '../../../../base/common/event.js';
import { Disposable, DisposableStore } from '../../../../base/common/lifecycle.js';
import { localize } from '../../../../nls.js';
import { IClipboardService } from '../../../../platform/clipboard/common/clipboardService.js';
import { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import { IHoverService } from '../../../../platform/hover/browser/hover.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { WorkbenchList } from '../../../../platform/list/browser/listService.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { defaultInputBoxStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { DEFAULT_LABELS_CONTAINER, ResourceLabels } from '../../../browser/labels.js';
import type { GitDesktopFile } from '../common/gitDesktopProtocol.js';
import { changeRows, contextFiles, filterFiles, historyFileTotals } from '../common/model.js';
import { button, fileActions, folderActions, selector } from './controls.js';
import { FilesRenderer, Row, rowId, rowLabel } from './files.js';
import { repositoryActions } from './repositoryBar.js';
import { GitDesktopService, IGitDesktopService } from './service.js';

/** The middle column of History. Its selection and scroll position are independent of the commit list. */
export class HistoryFiles extends Disposable {
	readonly element = dom.$('.git-desktop.gd-history-files');
	private readonly header = dom.append(this.element, dom.$('.gd-history-branch'));
	private readonly headerControls = this._register(new DisposableStore());
	private readonly controls = this._register(new DisposableStore());
	private readonly actions = this._register(new DisposableStore());
	private readonly collapsed = new Set<string>();
	private readonly resultsChanged = this._register(new Emitter<void>());
	readonly onDidChangeResults = this.resultsChanged.event;
	private readonly badge: HTMLElement;
	private readonly filterArea: HTMLElement;
	private readonly filter: InputBox;
	private readonly tools: HTMLElement;
	private readonly list: WorkbenchList<Row>;
	private readonly empty: HTMLElement;
	private readonly footer: HTMLElement;
	private tree: boolean;
	private files?: readonly GitDesktopFile[];
	private rows: Row[] = [];
	private commit?: string;
	private branch?: string;
	private loading = false;
	private problem = '';
	private updating = false;
	private matches = 0;

	get noMatches(): boolean { return !!this.files?.length && !this.matches; }

	constructor(
		private readonly openDiff: (focus: boolean) => void,
		@IGitDesktopService private readonly desktop: GitDesktopService,
		@IInstantiationService instantiation: IInstantiationService,
		@IStorageService private readonly storage: IStorageService,
		@IContextMenuService private readonly menus: IContextMenuService,
		@IHoverService private readonly hover: IHoverService,
		@IClipboardService clipboard: IClipboardService
	) {
		super();
		this.tree = storage.getBoolean('gitDesktop.historyTree', StorageScope.PROFILE, false);
		const title = dom.append(this.element, dom.$('.gd-files-title'));
		const name = localize('changedFiles', "Changed Files");
		dom.append(title, dom.$('strong')).textContent = name;
		this.badge = dom.append(title, dom.$('span.gd-badge'));
		dom.append(title, dom.$('.gd-spacer'));
		const toggle = button(title, this.controls, hover, 'gd-action', localize('filterToggle', "Filter Changed Files"), Codicon.search, () => {
			this.filterArea.hidden = !this.filterArea.hidden;
			if (this.filterArea.hidden) {
				this.filter.value = '';
				this.focus();
			} else {
				this.filter.focus();
			}
		});
		this.tools = dom.append(title, dom.$('.gd-file-tools'));
		this.renderTreeButton();
		this.filterArea = dom.append(this.element, dom.$('.gd-filter'));
		this.filterArea.hidden = true;
		const placeholder = localize('filter', "Filter files");
		this.filter = this._register(new InputBox(this.filterArea, undefined, { placeholder, ariaLabel: placeholder, inputBoxStyles: defaultInputBoxStyles }));
		const middle = dom.append(this.element, dom.$('.gd-files.show-file-icons'));
		this.empty = dom.append(middle, dom.$('.gd-empty'));
		this.empty.setAttribute('role', 'status');
		const labels = this._register(instantiation.createInstance(ResourceLabels, DEFAULT_LABELS_CONTAINER));
		const renderer = new FilesRenderer(desktop, labels, this.collapsed);
		this.list = this._register(instantiation.createInstance(WorkbenchList<Row>, 'GitDesktopHistoryFiles', dom.append(middle, dom.$('.gd-list')),
			{ getHeight: () => 27, getTemplateId: () => renderer.templateId }, [renderer], {
				horizontalScrolling: false, multipleSelectionSupport: true, selectionNavigation: true, setRowLineHeight: false,
				identityProvider: { getId: rowId }, keyboardNavigationLabelProvider: { getKeyboardNavigationLabel: rowLabel },
				accessibilityProvider: { getWidgetAriaLabel: () => name, getAriaLabel: rowLabel }
			}));
		const observer = this._register(new dom.DisposableResizeObserver('GitDesktopHistoryFiles',
			() => this.list.layout(middle.clientHeight, middle.clientWidth), dom.getWindow(middle)));
		this._register(observer.observe(middle));
		this.footer = dom.append(this.element, dom.$('.gd-file-totals'));

		this._register(this.filter.onDidChange(() => {
			if (!this.updating) {
				this.collapsed.clear();
				this.renderRows(true);
			}
		}));
		this._register(dom.addDisposableListener(this.filter.inputElement, dom.EventType.KEY_DOWN, e => {
			if (e.key === 'Escape') {
				dom.EventHelper.stop(e, true);
				this.filterArea.hidden = true;
				this.filter.value = '';
				toggle.focus();
			} else if (e.key === 'Enter' || e.key === 'ArrowDown') {
				dom.EventHelper.stop(e, true);
				this.focus();
				if (e.key === 'Enter' && this.matches) {
					this.openDiff(true);
				}
			}
		}));
		this._register(this.list.onDidOpen(e => {
			const row = e.element;
			const preview = e.browserEvent && dom.isKeyboardEvent(e.browserEvent) && e.editorOptions.preserveFocus;
			if (row?.kind === 'folder' && !preview) {
				this.toggleFolder(row.path);
			} else if (row?.kind === 'file') {
				this.desktop.selectFile(row.file);
				if (!preview) {
					this.openDiff(e.editorOptions.preserveFocus === false);
				}
			}
		}));
		this._register(this.list.onKeyDown(e => {
			const row = this.list.getFocusedElements()[0];
			if (row?.kind === 'folder' && ((e.key === 'ArrowLeft' && !this.collapsed.has(row.path)) || (e.key === 'ArrowRight' && this.collapsed.has(row.path)))) {
				dom.EventHelper.stop(e, true);
				this.toggleFolder(row.path);
			} else if (e.key === 'ArrowLeft') {
				dom.EventHelper.stop(e, true);
				this.desktop.focusCommits();
			} else if (e.key === 'ArrowRight' && row?.kind === 'file') {
				dom.EventHelper.stop(e, true);
				this.desktop.selectFile(row.file);
				this.openDiff(true);
			}
		}));
		this._register(this.list.onContextMenu(e => {
			const row = e.element;
			if (!row || (row.kind !== 'file' && row.kind !== 'folder') || !desktop.history || !desktop.commit) {
				return;
			}
			const selection = this.list.getSelectedElements().flatMap(item => item.kind === 'file' ? [item.file] : []);
			const actions = row.kind === 'folder' ? folderActions(desktop, row, clipboard) : fileActions(desktop, contextFiles(row.file, selection), clipboard);
			this.menus.showContextMenu({ getAnchor: () => e.anchor, getActions: () => actions });
		}));
	}

	focus(): void {
		this.list.domFocus();
		this.selectCurrent(true);
	}

	update(): void {
		const state = this.desktop.snapshot;
		const branch = state?.branch || state?.head.slice(0, 8) || 'HEAD';
		if (branch !== this.branch) {
			this.branch = branch;
			this.headerControls.clear();
			dom.clearNode(this.header);
			selector(this.header, this.headerControls, this.hover, localize('branch', "Current branch"), branch,
				Codicon.gitBranch, () => this.desktop.execute({ type: 'checkout' }));
			const more = button(this.header, this.headerControls, this.hover, 'gd-action', localize('actions', "Repository Actions..."), Codicon.ellipsis,
				() => this.menus.showContextMenu({ getAnchor: () => more, getActions: () => repositoryActions(this.desktop) }));
		}
		const commit = this.desktop.commit?.id;
		const problem = this.desktop.problem || this.desktop.fileProblem;
		const changed = this.commit !== commit;
		if (changed) {
			this.commit = commit;
			this.updating = true;
			this.filter.value = '';
			this.filterArea.hidden = true;
			this.updating = false;
			this.collapsed.clear();
			this.list.setSelection([]);
			this.list.scrollTop = 0;
		}
		if (changed || this.files !== this.desktop.commitFiles || this.loading !== this.desktop.loadingFiles || problem !== this.problem) {
			this.files = this.desktop.commitFiles;
			this.loading = this.desktop.loadingFiles;
			this.problem = problem;
			this.renderRows(false);
		} else {
			this.selectCurrent(false);
		}
	}

	private renderTreeButton(): void {
		this.actions.clear();
		dom.clearNode(this.tools);
		button(this.tools, this.actions, this.hover, 'gd-action', this.tree ? localize('list', "View as List") : localize('tree', "View as Tree"),
			this.tree ? Codicon.listFlat : Codicon.listTree, () => {
				this.tree = !this.tree;
				this.storage.store('gitDesktop.historyTree', this.tree, StorageScope.PROFILE, StorageTarget.USER);
				this.collapsed.clear();
				this.renderTreeButton();
				this.renderRows(false);
			});
	}

	private toggleFolder(path: string): void {
		if (!this.collapsed.delete(path)) {
			this.collapsed.add(path);
		}
		this.renderRows(false);
		const folder = this.rows.findIndex(row => row.kind === 'folder' && row.path === path);
		if (folder >= 0) {
			this.list.setFocus([folder]);
		}
	}

	private renderRows(filterChanged: boolean): void {
		const wasEmpty = this.noMatches;
		const files = filterFiles(this.files ?? [], this.filter.value);
		this.matches = files.length;
		this.badge.textContent = this.loading ? '…' : String(files.length);
		this.rows = this.problem ? [] : changeRows(files, this.tree, this.collapsed);
		this.empty.hidden = this.rows.length > 0;
		this.empty.textContent = this.problem || (this.loading ? localize('loading', "Loading changed files...") :
			this.noMatches ? localize('noMatches', "No matching files") : localize('none', "No files changed"));
		this.list.splice(0, this.list.length, this.rows);
		this.renderTotals(files);
		if (filterChanged && files.length && (!this.desktop.file || !files.includes(this.desktop.file))) {
			this.desktop.selectFile(files[0]);
		} else {
			this.selectCurrent(true);
			if (filterChanged && this.noMatches !== wasEmpty) {
				this.resultsChanged.fire();
			}
		}
	}

	private selectCurrent(reveal: boolean): void {
		const current = this.rows.findIndex(row => row.kind === 'file' && row.file === this.desktop.file);
		if (current < 0) {
			return;
		}
		const selected = this.list.getSelection();
		if (selected.length < 2 && (reveal || selected[0] !== current)) {
			this.list.setFocus([current]);
			this.list.setSelection([current]);
			this.list.reveal(current);
		}
	}

	private renderTotals(files: readonly GitDesktopFile[]): void {
		dom.clearNode(this.footer);
		this.footer.hidden = !files.length || !!this.problem;
		if (this.footer.hidden) {
			return;
		}
		const { insertions, deletions } = historyFileTotals(files);
		dom.append(this.footer, dom.$('span.gd-grow')).textContent = files.length === 1 ? localize('oneFile', "1 file") : localize('files', "{0} files", files.length);
		if (!files.some(file => file.stats)) {
			return;
		}
		dom.append(this.footer, dom.$('span.gd-insertions')).textContent = '+' + insertions;
		dom.append(this.footer, dom.$('span.gd-deletions')).textContent = '−' + deletions;
		if (insertions + deletions > 0) {
			const meter = dom.append(this.footer, dom.$('.gd-meter'));
			meter.setAttribute('aria-hidden', 'true');
			dom.append(meter, dom.$('span.gd-added')).style.flexGrow = String(insertions);
			dom.append(meter, dom.$('span.gd-removed')).style.flexGrow = String(deletions);
		}
	}
}
