/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as dom from '../../../../base/browser/dom.js';
import { IListRenderer } from '../../../../base/browser/ui/list/list.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { fromNow } from '../../../../base/common/date.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { localize } from '../../../../nls.js';
import { WorkbenchList } from '../../../../platform/list/browser/listService.js';
import { historyItemRefColor, historyItemRemoteRefColor, renderSCMHistoryItemGraph, SWIMLANE_HEIGHT, SWIMLANE_WIDTH, toISCMHistoryItemViewModelArray } from '../../scm/browser/scmHistory.js';
import { ISCMHistoryItemViewModel } from '../../scm/common/history.js';
import type { GitDesktopCommit } from '../common/gitDesktopProtocol.js';
import { action, button, commitActions, GitPane } from './controls.js';

interface Row {
	readonly commit: GitDesktopCommit;
	readonly model: ISCMHistoryItemViewModel;
}

class GraphRenderer implements IListRenderer<Row, HTMLElement> {
	readonly templateId = 'gitDesktop.graph';
	laneWidth = 66;
	renderTemplate(container: HTMLElement): HTMLElement {
		return dom.append(container, dom.$('.gd-graph-row'));
	}

	renderElement({ commit, model }: Row, _index: number, element: HTMLElement): void {
		dom.clearNode(element);
		const lanes = dom.append(element, dom.$('.gd-lanes'));
		lanes.style.width = this.laneWidth + 'px';
		lanes.appendChild(renderSCMHistoryItemGraph(model));
		const message = dom.append(element, dom.$('.gd-graph-message'));
		for (const ref of commit.refs.slice(0, 3)) {
			const tag = ref.startsWith('tag: ');
			const remote = model.historyItem.references?.find(r => r.id === ref)?.color === historyItemRemoteRefColor;
			const badge = dom.append(message, dom.$('span.gd-ref'));
			badge.classList.toggle('gd-tag', tag);
			badge.classList.toggle('gd-remote', remote);
			dom.append(badge, dom.$(tag ? 'span.codicon.codicon-tag' : remote ? 'span.codicon.codicon-cloud' : 'span.codicon.codicon-git-branch'));
			dom.append(badge, dom.$('span')).textContent = ref.replace(/^tag: /, '');
		}
		dom.append(message, dom.$('span.gd-grow')).textContent = commit.message;
		dom.append(element, dom.$('span.gd-graph-author')).textContent = commit.author;
		dom.append(element, dom.$('span.gd-graph-date')).textContent = fromNow(commit.timestamp, true);
		dom.append(element, dom.$('span.gd-hash')).textContent = commit.id.slice(0, 7);
	}

	disposeTemplate(): void { }
}

const filters = {
	all: localize('allBranches', "All Branches"),
	branch: localize('thisBranch', "Current Branch"),
	mine: localize('myCommits', "My Commits")
};

export class GitGraphView extends GitPane {
	private readonly renderer = new GraphRenderer();
	private lanes!: HTMLElement;
	private list!: WorkbenchList<Row>;
	private filterName!: HTMLElement;
	private more!: HTMLButtonElement;
	private empty!: HTMLElement;
	private previous?: readonly GitDesktopCommit[];

	protected override renderBody(container: HTMLElement): void {
		super.renderBody(container);
		const graphBody = dom.append(container, dom.$('.git-desktop.gd-graph'));
		const header = dom.append(graphBody, dom.$('.gd-graph-row.gd-graph-head'));
		this.lanes = dom.append(header, dom.$('span'));
		this.lanes.textContent = localize('graph', "Graph");
		const title = dom.append(header, dom.$('.gd-graph-message'));
		dom.append(title, dom.$('span.gd-grow')).textContent = localize('message', "Message");
		const store = this._register(new DisposableStore());
		this.more = button(title, store, this.hoverService, 'gd-load', localize('loadMore', "Load More Commits"), Codicon.chevronDown, () => this.desktop.more());
		dom.append(this.more, dom.$('span')).textContent = localize('more', "Load More");
		const filter = button(title, store, this.hoverService, 'gd-graph-filter', localize('filter', "Filter Commits"), Codicon.filter, () => {
			this.contextMenuService.showContextMenu({ getAnchor: () => filter, getActions: () => (['all', 'branch', 'mine'] as const).map(key => {
				const item = action('filter.' + key, filters[key], () => this.desktop.filterHistory(key));
				item.checked = this.desktop.filter === key;
				return item;
			}) });
		});
		this.filterName = dom.append(filter, dom.$('span'));
		dom.append(filter, dom.$('span.codicon.codicon-chevron-down'));
		dom.append(header, dom.$('span.gd-graph-author')).textContent = localize('author', "Author");
		dom.append(header, dom.$('span.gd-graph-date')).textContent = localize('date', "Date");
		dom.append(header, dom.$('span.gd-hash')).textContent = localize('id', "Commit");
		const table = dom.append(graphBody, dom.$('.gd-table'));
		this.empty = dom.append(table, dom.$('.gd-empty'));
		const renderer = this.renderer;
		this.list = this._register(this.instantiationService.createInstance(WorkbenchList<Row>, 'GitDesktopGraph', dom.append(table, dom.$('.gd-list')),
			{ getHeight: () => SWIMLANE_HEIGHT, getTemplateId: () => renderer.templateId }, [renderer], {
				setRowLineHeight: false, horizontalScrolling: false, multipleSelectionSupport: false,
				identityProvider: { getId: row => row.commit.id }, keyboardNavigationLabelProvider: { getKeyboardNavigationLabel: row => row.commit.message },
				accessibilityProvider: {
					getWidgetAriaLabel: () => localize('graphLabel', "Git Graph"),
					getAriaLabel: row => [row.commit.message, row.commit.author, ...row.commit.refs, row.commit.id.slice(0, 7)].join(', ')
				}
			}));
		this._register(this.list.onDidOpen(e => {
			if (e.element) {
				void this.desktop.selectCommit(e.element.commit);
			}
		}));
		this._register(this.list.onContextMenu(e => {
			const commit = e.element?.commit;
			if (commit) {
				this.contextMenuService.showContextMenu({ getAnchor: () => e.anchor, getActions: () => commitActions(this.desktop, commit, this.clipboard) });
			}
		}));
		const resize = this._register(new dom.DisposableResizeObserver('GitDesktopGraph', () => this.list.layout(table.clientHeight, table.clientWidth), dom.getWindow(container)));
		this._register(resize.observe(table));
		this._register(this.desktop.onDidChange(event => {
			if (this.isBodyVisible() && (event === 'history' || event === 'state' || event === 'selection')) {
				this.refreshGraph();
			}
		}));
		this.observe(() => this.refreshGraph());
	}

	override focus(): void {
		super.focus();
		this.list?.domFocus();
	}

	private refreshGraph(): void {
		this.filterName.textContent = filters[this.desktop.filter];
		this.more.hidden = !this.desktop.canLoadMore || this.desktop.loadingHistory;
		const commits = this.desktop.commits;
		const state = this.desktop.snapshot;
		this.empty.textContent = this.desktop.problem || (this.desktop.loadingHistory || !state ? localize('loading', "Loading...") : localize('noMatches', "No commits to display"));
		this.empty.hidden = !!commits.length;
		if (this.previous !== commits) {
			this.previous = commits;
			const ids = new Set(commits.map(commit => commit.id));
			const colors = new Map<string, string>();
			if (state?.branch) {
				colors.set(state.branch, historyItemRefColor);
			}
			if (state?.upstream) {
				colors.set(state.upstream, historyItemRemoteRefColor);
			}
			if (state?.remote) {
				for (const commit of commits) {
					for (const ref of commit.refs) {
						if (ref.startsWith(state.remote + '/')) {
							colors.set(ref, historyItemRemoteRefColor);
						}
					}
				}
			}
			const models = toISCMHistoryItemViewModelArray(commits.map(commit => ({
				id: commit.id, subject: commit.message, message: commit.message, author: commit.author,
				parentIds: commit.parents.filter(id => ids.has(id)),
				references: commit.refs.map(name => ({ id: name, name, revision: commit.id, color: colors.get(name) }))
			})), colors, state?.head ? { id: state.branch, name: state.branch, revision: state.head } : undefined);
			const lanes = models.reduce((count, model) => Math.max(count, model.inputSwimlanes.length, model.outputSwimlanes.length), 1);
			this.renderer.laneWidth = Math.max(66, Math.min(240, (lanes + 1) * SWIMLANE_WIDTH + 18));
			this.lanes.style.width = this.renderer.laneWidth + 'px';
			this.list.splice(0, this.list.length, commits.map((commit, index) => ({ commit, model: models[index] })));
		}
		const selected = commits.findIndex(commit => commit.id === this.desktop.commit?.id);
		if (selected >= 0 && this.list.getSelection()[0] !== selected) {
			this.list.setFocus([selected]);
			this.list.setSelection([selected]);
			this.list.reveal(selected);
		} else if (selected < 0 && this.list.getSelection().length) {
			this.list.setSelection([]);
		}
	}
}
