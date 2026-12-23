/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as dom from '../../../../base/browser/dom.js';
import { InputBox } from '../../../../base/browser/ui/inputbox/inputBox.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { localize } from '../../../../nls.js';
import { IContextKey } from '../../../../platform/contextkey/common/contextkey.js';
import { WorkbenchList, WorkbenchListSelectionNavigation } from '../../../../platform/list/browser/listService.js';
import { defaultInputBoxStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { ResourceLabels } from '../../../browser/labels.js';
import type { GitDesktopFile, GitDesktopStash } from '../common/gitDesktopProtocol.js';
import { changeRows, contextFiles, filterCommits, filterFiles, included } from '../common/model.js';
import { CommitForm } from './commitForm.js';
import { action, button, checkbox, fileActions, folderActions, GitPane, selector } from './controls.js';
import { FilesRenderer, Row, rowId, rowLabel } from './files.js';

export class GitDesktopView extends GitPane {
	private readonly controls = this._register(new DisposableStore());
	private readonly stashControls = this._register(new DisposableStore());
	private readonly counts = this._register(new DisposableStore());
	private readonly collapsed = new Set<string>();
	private readonly filters = ['', ''];
	private tree = false;
	private showStashes = false;
	private history = false;
	private repository!: HTMLElement;
	private changesTab!: HTMLButtonElement;
	private historyTab!: HTMLButtonElement;
	private badge!: HTMLElement;
	private filterArea!: HTMLElement;
	private filter!: InputBox;
	private stats!: HTMLElement;
	private list!: WorkbenchList<Row>;
	private selectionNavigation!: IContextKey<boolean>;
	private empty!: HTMLElement;
	private stashes!: HTMLElement;
	private form!: HTMLElement;
	private rows: Row[] = [];
	private root?: string;

	protected override renderBody(container: HTMLElement): void {
		super.renderBody(container);
		const body = dom.append(container, dom.$('.git-desktop.gd-sidebar'));
		this.repository = dom.append(body, dom.$('.gd-repository'));
		const tabs = dom.append(body, dom.$('.gd-tabs'));
		const labels = this._register(this.instantiationService.createInstance(ResourceLabels, { onDidChangeVisibility: this.onDidChangeBodyVisibility }));
		const store = this._register(new DisposableStore());
		const changes = localize('changes', "Changes");
		this.changesTab = button(tabs, store, this.hoverService, 'gd-tab', changes, undefined, () => this.desktop.showChanges());
		this.changesTab.textContent = changes;
		this.badge = dom.append(this.changesTab, dom.$('span.gd-badge'));
		const history = localize('history', "History");
		this.historyTab = button(tabs, store, this.hoverService, 'gd-tab', history, undefined, () => this.desktop.history ? this.desktop.showEditor() : this.desktop.selectCommit());
		this.historyTab.textContent = history;
		dom.append(tabs, dom.$('.gd-spacer'));
		const filterButton = button(tabs, store, this.hoverService, 'gd-action', localize('filterToggle', "Filter Files or Commits"), Codicon.search, () => {
			if (this.filterArea.hidden) {
				this.filterArea.hidden = false;
				this.filter.focus();
			} else {
				this.clearFilter();
			}
		});
		this.filterArea = dom.append(body, dom.$('.gd-filter'));
		this.filterArea.hidden = true;
		const filter = localize('filter', "Filter files or commits");
		this.filter = this._register(new InputBox(this.filterArea, undefined, { placeholder: filter, ariaLabel: filter, inputBoxStyles: defaultInputBoxStyles }));
		this._register(this.filter.onDidChange(value => {
			this.filters[Number(this.history)] = value;
			this.renderRows();
			if (this.history && value.trim() && this.rows[0]?.kind === 'commit' && !this.rows.some(row => row.kind === 'commit' && row.commit.id === this.desktop.commit?.id)) {
				void this.desktop.selectCommit(this.rows[0].commit, false);
			}
		}));
		this._register(dom.addDisposableListener(this.filter.inputElement, dom.EventType.KEY_DOWN, event => {
			if (event.key === 'Escape') {
				dom.EventHelper.stop(event, true);
				this.clearFilter();
				filterButton.focus();
			}
		}));
		this.stats = dom.append(body, dom.$('.gd-stats'));
		const middle = dom.append(body, dom.$('.gd-files.show-file-icons'));
		this.empty = dom.append(middle, dom.$('.gd-empty'));
		this.empty.setAttribute('role', 'status');
		const renderer = new FilesRenderer(this.desktop, labels, this.collapsed, (file, checked) => this.desktop.toggle(this.selected(file), checked));
		const listElement = dom.append(middle, dom.$('.gd-list'));
		this.list = this._register(this.instantiationService.createInstance(WorkbenchList<Row>, 'GitDesktopFiles', listElement,
			{ getHeight: row => row.kind === 'commit' ? 49 : 26, getTemplateId: () => renderer.templateId }, [renderer], {
				horizontalScrolling: false, multipleSelectionSupport: true, setRowLineHeight: false,
				identityProvider: { getId: rowId }, keyboardNavigationLabelProvider: { getKeyboardNavigationLabel: rowLabel },
				accessibilityProvider: { getWidgetAriaLabel: () => localize('gitFiles', "Git Desktop Changes and History"), getAriaLabel: rowLabel }
			}));
		this.selectionNavigation = WorkbenchListSelectionNavigation.bindTo(this.list.contextKeyService);
		this._register(this.list.onDidOpen(e => {
			if (e.element?.kind === 'more' && e.browserEvent && dom.isKeyboardEvent(e.browserEvent) && e.editorOptions.preserveFocus) {
				return;
			}
			if (e.element) {
				this.openRow(e.element);
			}
		}));
		this._register(this.list.onKeyDown(e => {
			const row = this.list.getFocusedElements()[0];
			if (e.key === 'ArrowRight' && row?.kind === 'commit') {
				dom.EventHelper.stop(e, true);
				void this.desktop.selectCommit(row.commit, false).then(() => this.desktop.focusCommitFiles());
			}
			if (e.key === ' ' && row && !this.desktop.history && (row.kind === 'folder' || row.kind === 'file')) {
				dom.EventHelper.stop(e, true);
				this.desktop.toggle(row.kind === 'folder' ? row.files : this.selected(row.file));
			}
			if (row?.kind === 'folder' && ((e.key === 'ArrowLeft' && !this.collapsed.has(row.path)) || (e.key === 'ArrowRight' && this.collapsed.has(row.path)))) {
				dom.EventHelper.stop(e, true);
				this.openRow(row);
			}
		}));
		this._register(this.list.onContextMenu(e => {
			const row = e.element;
			if (!row || row.kind === 'more') {
				return;
			}
			if (row.kind === 'commit') {
				this.showCommitMenu(row.commit, () => e.anchor);
				return;
			}
			const actions = row.kind === 'folder' ? folderActions(this.desktop, row, this.clipboard) :
				fileActions(this.desktop, this.selected(row.file), this.clipboard);
			this.contextMenuService.showContextMenu({ getAnchor: () => e.anchor, getActions: () => actions });
		}));
		const observer = this._register(new dom.DisposableResizeObserver('GitDesktopFiles', () => {
			this.list.layout(middle.clientHeight, middle.clientWidth);
		}, dom.getWindow(container)));
		this._register(observer.observe(middle));
		this.stashes = dom.append(body, dom.$('.gd-stashes'));
		this.form = dom.append(body, dom.$('.gd-form'));
		this._register(new CommitForm(this.form, this.desktop, this.contextMenuService, this.hoverService));

		this._register(this.desktop.onDidChange(event => {
			if (!this.isBodyVisible()) {
				return;
			}
			switch (event) {
				case 'state': this.renderState(); break;
				case 'history': if (this.history) { this.renderRows(); } break;
				case 'selection':
					if (this.history !== this.desktop.history) {
						this.renderState();
					} else {
						this.selectRow();
					}
					break;
				case 'busy': body.setAttribute('aria-busy', String(this.desktop.busy)); break;
			}
		}));
		this.observe(() => {
			this.renderState();
			this.desktop.open();
		});
	}

	override focus(): void {
		super.focus();
		this.list?.domFocus();
	}

	private clearFilter(): void {
		this.filterArea.hidden = true;
		this.filter.value = '';
	}

	private selected(file: GitDesktopFile): readonly GitDesktopFile[] {
		const selected = this.list.getSelectedElements().flatMap(row => row.kind === 'file' ? [row.file] : []);
		return contextFiles(file, selected);
	}

	private openRow(row: Row): void {
		switch (row.kind) {
			case 'file':
				this.desktop.selectFile(row.file);
				break;
			case 'commit':
				void this.desktop.selectCommit(row.commit);
				break;
			case 'more':
				this.desktop.more();
				break;
			case 'folder':
				if (!this.collapsed.delete(row.path)) {
					this.collapsed.add(row.path);
				}
				this.renderRows();
				break;
		}
	}

	private renderState(): void {
		const state = this.desktop.snapshot;
		if (this.root !== this.desktop.root) {
			this.root = this.desktop.root;
			this.collapsed.clear();
			this.filters.fill('');
			this.clearFilter();
		}
		this.controls.clear();
		dom.clearNode(this.repository);
		selector(this.repository, this.controls, this.hoverService, localize('currentRepo', "Current repository"),
			state?.current?.name ?? localize('selectRepo', "Choose Repository..."), Codicon.repo, () => this.desktop.chooseRepository());
		this.history = this.desktop.history;
		this.selectionNavigation.set(this.history);
		this.changesTab.setAttribute('aria-pressed', String(!this.history));
		this.historyTab.setAttribute('aria-pressed', String(this.history));
		this.badge.textContent = String(state?.files.length ?? 0);
		this.filter.value = this.filters[Number(this.history)];
		this.filterArea.hidden = this.filterArea.hidden && !this.filter.value;
		this.stashes.hidden = this.form.hidden = this.history || !state?.current;
		if (!this.stashes.hidden) {
			this.renderStashes(state?.stashes ?? []);
		}
		this.renderRows();
	}

	private renderRows(): void {
		const state = this.desktop.snapshot;
		const term = this.filter.value.trim().toLowerCase();
		this.counts.clear();
		dom.clearNode(this.stats);
		this.stats.hidden = this.history || !state?.current;
		this.stats.classList.remove('gd-warning');
		this.rows = [];
		if (this.history) {
			for (const commit of filterCommits(this.desktop.commits, term)) {
				this.rows.push({ kind: 'commit', commit });
			}
			if (this.desktop.canLoadMore && !this.desktop.loadingHistory) {
				this.rows.push({ kind: 'more' });
			}
		} else if (state?.current) {
			const files = filterFiles(state.files, term);
			const master = checkbox(this.stats, this.counts, included(files), checked => this.desktop.toggle(files, checked));
			if (!files.length || files.some(f => f.conflict)) {
				master.disable();
			}
			const status = dom.append(this.stats, dom.$('span.gd-grow'));
			status.textContent = state.operation || (files.length === 1 ? localize('oneFile', "1 changed file") : localize('manyFiles', "{0} changed files", files.length));
			this.stats.classList.toggle('gd-warning', !!state.operation);
			if (!term && state.totals && !state.operation) {
				dom.append(this.stats, dom.$('span.gd-insertions')).textContent = '+' + state.totals.insertions;
				dom.append(this.stats, dom.$('span.gd-deletions')).textContent = '−' + state.totals.deletions;
			}
			button(this.stats, this.counts, this.hoverService, 'gd-action',
				this.tree ? localize('list', "View as List") : localize('tree', "View as Tree"), this.tree ? Codicon.listFlat : Codicon.listTree, () => {
					this.tree = !this.tree;
					this.renderRows();
				});
			this.rows = changeRows(files, this.tree, this.collapsed);
		}
		if (this.desktop.problem) {
			this.rows = [];
		}
		this.empty.hidden = !!this.rows.length;
		this.empty.textContent = this.desktop.problem || (!state || (this.history && this.desktop.loadingHistory) ? localize('loading', "Loading...") :
			!state.current ? localize('noRepo', "Open or clone a repository to get started.") : term ? localize('noMatches', "No matches") :
				this.history ? localize('noCommits', "No commits yet") : localize('noChanges', "No local changes"));
		this.list.splice(0, this.list.length, this.rows);
		this.selectRow();
	}

	private selectRow(): void {
		const index = this.rows.findIndex(row => row.kind === 'file' ? row.file.path === this.desktop.file?.path :
			row.kind === 'commit' && row.commit.id === this.desktop.commit?.id);
		const selected = this.list.getSelection();
		if (index < 0 || (!this.history && selected.length > 1) || (selected.length === 1 && selected[0] === index)) {
			return;
		}
		this.list.setSelection([index]);
		this.list.setFocus([index]);
		this.list.reveal(index);
	}

	private renderStashes(items: readonly GitDesktopStash[]): void {
		this.stashControls.clear();
		dom.clearNode(this.stashes);
		const header = dom.append(this.stashes, dom.$('.gd-stash-header'));
		const title = localize('stashes', "Stashes");
		const toggle = button(header, this.stashControls, this.hoverService, 'gd-stash-toggle', title,
			this.showStashes ? Codicon.chevronDown : Codicon.chevronRight, () => {
				this.showStashes = !this.showStashes;
				this.renderStashes(items);
			});
		toggle.setAttribute('aria-expanded', String(this.showStashes));
		dom.append(toggle, dom.$('strong')).textContent = title;
		dom.append(toggle, dom.$('span.gd-badge')).textContent = String(items.length);
		button(header, this.stashControls, this.hoverService, 'gd-action', localize('createStash', "Stash Changes..."), Codicon.add, () => this.desktop.execute({ type: 'stash' })).disabled = !this.desktop.snapshot?.files.length;
		if (!this.showStashes) {
			return;
		}
		const list = dom.append(this.stashes, dom.$('.gd-stash-list'));
		if (!items.length) {
			dom.append(list, dom.$('.gd-caption')).textContent = localize('noStashes', "No stashes");
		}
		for (const item of items) {
			const row = dom.append(list, dom.$('.gd-stash-row'));
			const id = item.id;
			const show = () => this.desktop.execute({ type: 'showStash', id });
			const view = button(row, this.stashControls, this.hoverService, 'gd-grow', item.subject, Codicon.gitStash, show);
			dom.append(view, dom.$('span.gd-grow')).textContent = item.subject;
			const more = button(row, this.stashControls, this.hoverService, 'gd-action', localize('stashActions', "Stash Actions..."), Codicon.ellipsis, () => {
				this.contextMenuService.showContextMenu({ getAnchor: () => more, getActions: () => [
					action('show', localize('showStash', "View Stash"), show),
					action('apply', localize('apply', "Apply Stash"), () => this.desktop.execute({ type: 'applyStash', id })),
					action('pop', localize('pop', "Pop Stash"), () => this.desktop.execute({ type: 'popStash', id })),
					action('drop', localize('drop', "Delete Stash..."), () => this.desktop.execute({ type: 'dropStash', id }))
				] });
			});
		}
	}
}
