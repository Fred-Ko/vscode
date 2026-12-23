/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as dom from '../../../../base/browser/dom.js';
import { getDefaultHoverDelegate } from '../../../../base/browser/ui/hover/hoverDelegateFactory.js';
import { LayoutPriority, Orientation, Sizing, SplitView } from '../../../../base/browser/ui/splitview/splitview.js';
import { Separator } from '../../../../base/common/actions.js';
import { RunOnceScheduler } from '../../../../base/common/async.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { fromNow } from '../../../../base/common/date.js';
import { Event } from '../../../../base/common/event.js';
import { DisposableStore, MutableDisposable } from '../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { DiffEditorWidget } from '../../../../editor/browser/widget/diffEditor/diffEditorWidget.js';
import { ILanguageService } from '../../../../editor/common/languages/language.js';
import { ITextModelService } from '../../../../editor/common/services/resolverService.js';
import { localize } from '../../../../nls.js';
import { IClipboardService } from '../../../../platform/clipboard/common/clipboardService.js';
import { ContextMenuService as WorkbenchContextMenuService } from '../../../../platform/contextview/browser/contextMenuService.js';
import { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import { IHoverService } from '../../../../platform/hover/browser/hover.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { ITelemetryService } from '../../../../platform/telemetry/common/telemetry.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import { DEFAULT_LABELS_CONTAINER, ResourceLabels } from '../../../browser/labels.js';
import { EditorPane } from '../../../browser/parts/editor/editorPane.js';
import { IEditorGroup } from '../../../services/editor/common/editorGroupsService.js';
import type { GitDesktopDiff, GitDesktopFile } from '../common/gitDesktopProtocol.js';
import { historyLayout, hunkAt, included, minDiffWidth, minFilesWidth, staged } from '../common/model.js';
import { action, button, checkbox, commitMenuDelegate, fileActions } from './controls.js';
import { GitDesktopInput } from './gitDesktopInput.js';
import { HistoryFiles } from './historyFiles.js';
import { repositoryBar } from './repositoryBar.js';
import { GitDesktopService, IGitDesktopService } from './service.js';

export class GitDesktopEditor extends EditorPane {
	private readonly watcher = this._register(new MutableDisposable());
	private readonly toolbar = this._register(new DisposableStore());
	private readonly controls = this._register(new DisposableStore());
	private readonly models = this._register(new MutableDisposable<DisposableStore>());
	private readonly read = this._register(new RunOnceScheduler(() => this.updateDiff(), 45));
	private container!: HTMLElement;
	private columns!: SplitView;
	private files!: HistoryFiles;
	private commitMenu?: WorkbenchContextMenuService;
	private width = 0;
	private fileWidth?: number;
	private compact = false;
	private compactDiff = false;
	private filesVisible = true;
	private currentCommit?: string;
	private historyMode = false;
	private main!: HTMLElement;
	private bar!: HTMLElement;
	private branch?: HTMLButtonElement;
	private path!: HTMLElement;
	private versions!: HTMLElement;
	private message!: HTMLElement;
	private diffArea!: HTMLElement;
	private editor!: DiffEditorWidget;
	private labels!: ResourceLabels;
	private plus?: HTMLElement;
	private minus?: HTMLElement;
	private hunkButton?: HTMLButtonElement;
	private content?: GitDesktopDiff;
	private key?: string;
	private serial = 0;
	private hunk = -1;
	private split: boolean;
	private wrapHistory: boolean;
	private foldHistory: boolean;

	constructor(
		group: IEditorGroup,
		@ITelemetryService telemetry: ITelemetryService,
		@IThemeService theme: IThemeService,
		@IStorageService private readonly storage: IStorageService,
		@IInstantiationService private readonly instantiation: IInstantiationService,
		@ITextModelService private readonly modelService: ITextModelService,
		@ILanguageService private readonly languages: ILanguageService,
		@IContextMenuService private readonly menus: IContextMenuService,
		@IHoverService private readonly hover: IHoverService,
		@IClipboardService private readonly clipboard: IClipboardService,
		@IGitDesktopService private readonly desktop: GitDesktopService
	) {
		super(GitDesktopInput.ID, group, telemetry, theme, storage);
		this.split = storage.getBoolean('gitDesktop.split', StorageScope.PROFILE, true);
		this.wrapHistory = storage.getBoolean('gitDesktop.historyWrap', StorageScope.PROFILE, true);
		this.foldHistory = storage.getBoolean('gitDesktop.historyFold', StorageScope.PROFILE, true);
		this.fileWidth = storage.getNumber('gitDesktop.historyFilesWidth', StorageScope.PROFILE);
	}

	protected override createEditor(parent: HTMLElement): void {
		this.container = dom.append(parent, dom.$('.gd-workspace'));
		this.main = dom.$('.git-desktop.gd-editor');
		this.files = this._register(this.instantiation.createInstance(HistoryFiles, focus => {
			if (this.compact) {
				this.compactDiff = true;
				this.arrange();
			}
			if (focus || this.compact) {
				this.focus();
			}
		}));
		this.columns = this._register(new SplitView(this.container, { orientation: Orientation.HORIZONTAL, proportionalLayout: false }));
		const minimum = (size: number) => Math.min(size, this.width);
		this.columns.addView({
			element: this.files.element, onDidChange: Event.None, priority: LayoutPriority.Low,
			get minimumSize() { return minimum(minFilesWidth); }, maximumSize: Number.POSITIVE_INFINITY,
			layout: () => { /* The list observes its available height below the filter. */ }
		}, Sizing.Invisible(this.fileWidth ?? 260), undefined, true);
		this.columns.addView({
			element: this.main, onDidChange: Event.None, priority: LayoutPriority.High,
			get minimumSize() { return minimum(minDiffWidth); }, maximumSize: Number.POSITIVE_INFINITY,
			layout: () => { /* Monaco uses automatic layout. */ }
		}, Sizing.Distribute, undefined, true);
		this._register(this.columns.onDidSashChange(() => {
			if (!this.compact && this.desktop.history && this.filesVisible) {
				this.fileWidth = this.columns.getViewSize(0);
				this.storage.store('gitDesktop.historyFilesWidth', this.fileWidth, StorageScope.PROFILE, StorageTarget.MACHINE);
			}
		}));
		this._register(this.columns.onDidSashReset(() => {
			this.fileWidth = undefined;
			this.storage.remove('gitDesktop.historyFilesWidth', StorageScope.PROFILE);
			this.arrange();
		}));
		this._register(this.desktop.onDidRequestFileFocus(() => {
			if (this.isVisible() && this.desktop.history) {
				this.showFiles();
			}
		}));
		this._register(this.files.onDidChangeResults(() => this.render(false)));
		this.bar = dom.append(this.main, dom.$('.gd-bar'));
		this.path = dom.append(this.main, dom.$('.gd-path.show-file-icons'));
		this.versions = dom.append(this.main, dom.$('.gd-versions'));
		this.message = dom.append(this.main, dom.$('.gd-empty'));
		this.message.setAttribute('role', 'status');
		this.diffArea = dom.append(this.main, dom.$('.gd-diff'));
		this.labels = this._register(this.instantiation.createInstance(ResourceLabels, DEFAULT_LABELS_CONTAINER));
		this.editor = this._register(this.instantiation.createInstance(DiffEditorWidget, this.diffArea, {
			readOnly: true, originalEditable: false, renderSideBySide: this.split,
			renderSideBySideInlineBreakpoint: 560, renderMarginRevertIcon: false, renderGutterMenu: false,
			minimap: { enabled: false }, automaticLayout: true, scrollBeyondLastLine: false,
			ignoreTrimWhitespace: false, contextmenu: true, fixedOverflowWidgets: true
		}, {}));
		this._register(this.editor.onDidUpdateDiff(() => this.updateStats()));
		for (const original of [true, false]) {
			const editor = original ? this.editor.getOriginalEditor() : this.editor.getModifiedEditor();
			this._register(editor.onDidChangeCursorPosition(event => this.updateHunk(event.position.lineNumber, original)));
		}
		this._register(this.desktop.onDidChange(event => {
			if (!this.isVisible()) {
				return;
			}
			if (event === 'state' || event === 'selection') {
				this.render(event === 'state');
			} else if (event === 'busy') {
				this.main.setAttribute('aria-busy', String(this.desktop.busy));
			}
		}));
	}

	protected override setEditorVisible(visible: boolean): void {
		super.setEditorVisible(visible);
		if (visible) {
			this.watcher.value ??= this.desktop.watch();
			this.render(true);
		} else {
			this.watcher.clear();
			this.read.cancel();
			this.serial++;
		}
	}

	override clearInput(): void {
		this.watcher.clear();
		this.read.cancel();
		this.serial++;
		this.key = undefined;
		this.clearDiff();
		super.clearInput();
	}

	override dispose(): void {
		this.serial++;
		this.editor?.setModel(null);
		super.dispose();
	}

	override layout(dimension: dom.Dimension): void {
		this.width = dimension.width;
		dom.size(this.container, dimension.width, dimension.height);
		this.arrange();
	}

	override focus(): void {
		if (this.desktop.history && this.compact && !this.compactDiff) {
			this.files.focus();
		} else if (this.editor.getModel()) {
			this.editor.focus();
		} else {
			this.branch?.focus();
		}
	}

	private showFiles(): void {
		this.filesVisible = true;
		this.compactDiff = false;
		this.arrange();
		this.files.focus();
	}

	private arrange(): void {
		if (!this.width) {
			return;
		}
		const layout = historyLayout(this.width, this.fileWidth, this.filesVisible, this.compactDiff);
		const files = this.historyMode && layout.files;
		const diff = !this.historyMode || layout.diff;
		const toolbarChanged = this.compact !== layout.compact || this.columns.isViewVisible(0) !== files;
		this.compact = layout.compact;
		this.columns.layout(this.width);
		if (this.columns.isViewVisible(0) !== files) {
			this.columns.setViewVisible(0, files);
		}
		if (this.columns.isViewVisible(1) !== diff) {
			this.columns.setViewVisible(1, diff);
			if (diff) {
				this.editor.layout();
			}
		}
		if (files && diff && this.columns.getViewSize(0) !== layout.fileWidth) {
			this.columns.resizeView(0, layout.fileWidth);
		}
		if (toolbarChanged && this.historyMode && this.desktop.commit) {
			this.renderBar();
		}
	}

	private renderBar(): void {
		const commit = this.desktop.commit;
		this.bar.classList.toggle('gd-commit-bar', !!commit);
		if (!commit) {
			this.branch = repositoryBar(this.bar, this.desktop, this.toolbar, this.hover, this.menus);
			return;
		}
		this.toolbar.clear();
		dom.clearNode(this.bar);
		const visible = this.columns.isViewVisible(0);
		const toggle = button(this.bar, this.toolbar, this.hover, 'gd-action',
			visible ? localize('hideFiles', "Hide Changed Files") : localize('showFiles', "Show Changed Files"),
			this.compact ? Codicon.arrowLeft : visible ? Codicon.layoutSidebarLeft : Codicon.layoutSidebarLeftOff, () => {
				if (visible) {
					this.filesVisible = false;
					this.arrange();
					this.focus();
				} else {
					this.showFiles();
				}
			});
		this.branch = toggle;
		const detail = dom.append(this.bar, dom.$('.gd-meta.gd-grow'));
		dom.append(detail, dom.$('strong')).textContent = commit.message.split('\n', 1)[0];
		dom.append(detail, dom.$('span')).textContent = localize('commitMeta', "{0} · {1} · {2}", commit.author, fromNow(commit.timestamp, true), commit.id.slice(0, 7));
		this.toolbar.add(this.hover.setupManagedHover(getDefaultHoverDelegate('element'), detail, commit.message));
		button(this.bar, this.toolbar, this.hover, 'gd-action', localize('copyId', "Copy Commit ID"), Codicon.copy, () => this.clipboard.writeText(commit.id));
		const more = button(this.bar, this.toolbar, this.hover, 'gd-action', localize('commitActions', "Commit Actions..."), Codicon.ellipsis, () => {
			this.commitMenu ??= this._register(this.instantiation.createInstance(WorkbenchContextMenuService));
			this.commitMenu.showContextMenu(commitMenuDelegate(() => more, this.desktop, commit, this.clipboard));
		});
	}

	private updateDiffOptions(): void {
		this.editor.updateOptions({
			renderSideBySide: this.split,
			diffWordWrap: this.historyMode ? this.wrapHistory ? 'on' : 'off' : 'inherit',
			hideUnchangedRegions: { enabled: this.historyMode && this.foldHistory, contextLineCount: 5 }
		});
	}

	private render(toolbar: boolean): void {
		const modeChanged = this.historyMode !== this.desktop.history;
		const commitChanged = this.currentCommit !== this.desktop.commit?.id;
		if (modeChanged) {
			this.historyMode = this.desktop.history;
			this.split = this.storage.getBoolean(this.historyMode ? 'gitDesktop.historySplit' : 'gitDesktop.split', StorageScope.PROFILE, !this.historyMode);
			this.updateDiffOptions();
			this.filesVisible = true;
		}
		if (modeChanged || commitChanged) {
			this.currentCommit = this.desktop.commit?.id;
			this.compactDiff = false;
			this.arrange();
		}
		if (toolbar || modeChanged || commitChanged) {
			this.renderBar();
		}
		if (this.historyMode) {
			this.files.update();
		}
		const state = this.desktop.snapshot;
		const file = this.historyMode && this.files.noMatches ? undefined : this.desktop.file;
		const key = file ? JSON.stringify([this.desktop.root, this.desktop.commit?.id, file.path, this.desktop.staged]) : undefined;
		if (this.historyMode && key && this.key === key && this.content && !this.desktop.problem) {
			return;
		}
		this.serial++;
		this.read.cancel();
		if (key !== this.key || !file || this.desktop.problem) {
			this.clearDiff();
			this.key = key;
		}
		if (!file || this.desktop.problem) {
			this.showMessage(this.desktop.problem || this.desktop.fileProblem || (!state || this.desktop.loadingFiles ? localize('loading', "Loading...") : !state.current ?
				localize('noRepo', "Open or clone a repository to get started.") : this.desktop.history ?
					this.files.noMatches ? localize('noFiles', "No matching files") : this.desktop.commit ? localize('emptyCommit', "No files changed in this commit.") :
						localize('selectCommit', "Select a commit or file to see its changes.") : localize('noChanges', "No local changes")));
			return;
		}
		this.renderPath(file);
		if (!this.content) {
			this.showMessage(localize('loadingChanges', "Loading changes..."));
		}
		this.read.schedule();
	}

	private clearDiff(): void {
		this.content = undefined;
		this.controls.clear();
		this.hunkButton = this.plus = this.minus = undefined;
		this.editor.setModel(null);
		this.models.clear();
		dom.clearNode(this.path);
		dom.clearNode(this.versions);
		this.path.hidden = this.versions.hidden = true;
	}

	private showMessage(text: string): void {
		this.message.textContent = text;
		this.message.hidden = false;
		this.diffArea.hidden = true;
	}

	private async updateDiff(): Promise<void> {
		const serial = ++this.serial;
		const file = this.desktop.file;
		if (!file) {
			return;
		}
		try {
			const result = await this.desktop.diff();
			if (serial !== this.serial || !result) {
				return;
			}
			if (result.unavailable) {
				this.clearDiff();
				this.renderPath(file);
				this.showMessage(result.unavailable);
				return;
			}
			const changed = this.content?.before !== result.before || this.content.after !== result.after;
			this.message.hidden = true;
			this.diffArea.hidden = false;
			if (changed) {
				// Hold both references while the widget is mounted. Language features may acquire
				// and release their own references to these same documents asynchronously.
				const refs = new DisposableStore();
				const model = (path: string, text: string) => this.modelService.createSyntheticDocument(text,
					this.languages.createByFilepathOrFirstLine(this.desktop.uri(path), text.slice(0, 200).split('\n')[0]));
				try {
					const original = refs.add(await model(file.original || file.path, result.before));
					const modified = refs.add(await model(file.path, result.after));
					if (serial !== this.serial) {
						return;
					}
					this.editor.setModel({ original: original.object.textEditorModel, modified: modified.object.textEditorModel });
					this.models.value = refs;
					this.editor.revealFirstDiff();
				} finally {
					if (this.models.value !== refs) {
						refs.dispose();
					}
				}
			}
			this.content = result;
			this.renderPath(file);
			this.updateStats();
			const line = this.editor.getModifiedEditor().getPosition()?.lineNumber ?? 1;
			this.updateHunk(line, false);
		} catch (error) {
			if (serial === this.serial) {
				this.clearDiff();
				this.renderPath(file);
				this.showMessage(error instanceof Error ? error.message : String(error));
			}
		}
	}

	private updateStats(): void {
		if (!this.plus || !this.minus || !this.content) {
			return;
		}
		const diff = this.editor.getDiffComputationResult();
		// Monaco's single empty line is a placeholder, not a deletion in a newly created file.
		const stats = this.desktop.history ? this.desktop.file?.stats : undefined;
		const changes = !stats && this.content.before && this.content.after && !this.content.fingerprint && diff && !diff.quitEarly ? diff.changes2 : undefined;
		const added = changes?.reduce((n, change) => n + change.modified.length, 0) ?? this.content.insertions;
		const removed = changes?.reduce((n, change) => n + change.original.length, 0) ?? this.content.deletions;
		this.plus.textContent = '+' + (stats?.insertions ?? added);
		this.minus.textContent = '−' + (stats?.deletions ?? removed);
	}

	private updateHunk(line: number, original: boolean): void {
		if (!this.content || !this.hunkButton) {
			return;
		}
		this.hunk = hunkAt(this.content.hunks, line, original);
		this.hunkButton.disabled = this.hunk < 0;
		const label = this.desktop.staged ? localize('unstageHunk', "Unstage Change") : localize('stageHunk', "Stage Change");
		this.hunkButton.textContent = this.hunk < 0 || this.content.hunks.length === 1 ? label : label + ' ' + (this.hunk + 1) + '/' + this.content.hunks.length;
	}

	private renderPath(file: GitDesktopFile): void {
		this.controls.clear();
		this.hunkButton = undefined;
		dom.clearNode(this.path);
		dom.clearNode(this.versions);
		this.path.hidden = this.versions.hidden = false;
		const desktop = this.desktop;
		const commit = desktop.commit;
		const path = file.path;
		const parts = path.split('/');
		const name = parts.pop()!;
		if (parts.length) {
			dom.append(this.path, dom.$('span.gd-crumbs')).textContent = parts.join('  ›  ') + '  ›';
		}
		this.controls.add(this.labels.create(this.path)).setResource({ name, resource: desktop.uri(path) }, { title: path });
		dom.append(this.path, dom.$('.gd-spacer'));
		this.plus = dom.append(this.path, dom.$('span.gd-insertions'));
		this.minus = dom.append(this.path, dom.$('span.gd-deletions'));
		const btn = (title: string, icon: ThemeIcon, run: () => void) => button(this.path, this.controls, this.hover, 'gd-action', title, icon, run);
		btn(localize('previous', "Previous Change"), Codicon.arrowUp, () => this.editor.goToDiff('previous')).disabled = !this.content;
		btn(localize('next', "Next Change"), Codicon.arrowDown, () => this.editor.goToDiff('next')).disabled = !this.content;
		btn(this.split ? localize('inline', "Inline View") : localize('split', "Side by Side"), this.split ? Codicon.diffSingle : Codicon.diffSidebyside, () => {
			this.split = !this.split;
			this.storage.store(desktop.history ? 'gitDesktop.historySplit' : 'gitDesktop.split', this.split, StorageScope.PROFILE, StorageTarget.USER);
			this.updateDiffOptions();
			this.renderPath(file);
			this.updateStats();
		});
		const open = (type: 'openFile' | 'openDiff') => desktop.execute({ type, path, commit: commit?.id, staged: desktop.staged });
		btn(localize('openFile', "Open File"), Codicon.goToFile, () => open('openFile'));
		const more = btn(localize('actions', "File Actions..."), Codicon.ellipsis, () => {
			const actions = [action('openDiff', localize('diff', "Open Changes in Diff Editor"), () => open('openDiff'))];
			if (commit) {
				const wrap = action('historyWrap', localize('wrap', "Word Wrap"), () => {
					this.wrapHistory = !this.wrapHistory;
					this.storage.store('gitDesktop.historyWrap', this.wrapHistory, StorageScope.PROFILE, StorageTarget.USER);
					this.updateDiffOptions();
				});
				wrap.checked = this.wrapHistory;
				const fold = action('historyFold', localize('fold', "Hide Unchanged Regions"), () => {
					this.foldHistory = !this.foldHistory;
					this.storage.store('gitDesktop.historyFold', this.foldHistory, StorageScope.PROFILE, StorageTarget.USER);
					this.updateDiffOptions();
				});
				fold.checked = this.foldHistory;
				actions.push(wrap, fold);
			}
			this.menus.showContextMenu({ getAnchor: () => more, getActions: () => [...actions, new Separator(), ...fileActions(desktop, [file], this.clipboard)] });
		});
		const left = dom.append(this.versions, dom.$('.gd-side'));
		dom.append(left, dom.$('span.codicon.codicon-git-commit'));
		if (commit && !this.split) {
			dom.append(left, dom.$('span')).textContent = commit.parents[0]?.slice(0, 7) || localize('empty', "Empty");
			dom.append(left, dom.$('span.codicon.codicon-arrow-right'));
			dom.append(left, dom.$('span.gd-grow')).textContent = commit.id.slice(0, 7);
			dom.append(left, dom.$('span')).textContent = localize('inlineDiff', "Inline Diff");
			this.updateStats();
			return;
		}
		dom.append(left, dom.$('span.gd-grow')).textContent = commit ? commit.parents[0]?.slice(0, 8) || localize('empty', "Empty") :
			!desktop.staged && staged(file) ? localize('index', "Index") : 'HEAD ' + (desktop.snapshot?.head.slice(0, 7) ?? '');
		if (!commit && staged(file) && file.worktree !== '.') {
			const title = desktop.staged ? localize('remaining', "Show Remaining Changes") : localize('included', "Show Included Changes");
			const other = button(left, this.controls, this.hover, 'gd-switch', title, Codicon.arrowSwap, () => desktop.selectFile(file, !desktop.staged));
			dom.append(other, dom.$('span')).textContent = desktop.staged ? localize('remainingShort', "Remaining") : localize('includedShort', "Included");
		}
		const right = dom.append(this.versions, dom.$('.gd-side'));
		dom.append(right, dom.$(commit ? 'span.codicon.codicon-git-commit' : 'span.codicon.codicon-edit'));
		dom.append(right, dom.$('span.gd-grow')).textContent = commit ? commit.id.slice(0, 8) : desktop.staged ? localize('index', "Index") : localize('working', "Working Tree");
		if (!commit && !file.conflict) {
			if (this.content?.fingerprint) {
				this.hunkButton = button(right, this.controls, this.hover, 'gd-hunk', localize('selectedChange', "Toggle the change at the cursor"), undefined, () => {
					if (this.content?.fingerprint && this.hunk >= 0) {
						void desktop.execute({ type: desktop.staged ? 'unstageHunk' : 'stageHunk', index: this.hunk, fingerprint: this.content.fingerprint, path });
					}
				});
				this.updateHunk(this.editor.getModifiedEditor().getPosition()?.lineNumber ?? 1, false);
			}
			checkbox(right, this.controls, included([file]), checked => desktop.toggle([file], checked));
			dom.append(right, dom.$('span.gd-include')).textContent = localize('include', "Include in Commit");
		}
		this.updateStats();
	}
}
