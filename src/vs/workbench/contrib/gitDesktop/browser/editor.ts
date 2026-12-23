/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as dom from '../../../../base/browser/dom.js';
import { Separator } from '../../../../base/common/actions.js';
import { RunOnceScheduler } from '../../../../base/common/async.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { DisposableStore, MutableDisposable } from '../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { DiffEditorWidget } from '../../../../editor/browser/widget/diffEditor/diffEditorWidget.js';
import { ILanguageService } from '../../../../editor/common/languages/language.js';
import { IModelService } from '../../../../editor/common/services/model.js';
import { localize } from '../../../../nls.js';
import { IClipboardService } from '../../../../platform/clipboard/common/clipboardService.js';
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
import { hunkAt, included, staged } from '../common/model.js';
import { action, button, checkbox, fileActions } from './controls.js';
import { GitDesktopInput } from './gitDesktopInput.js';
import { repositoryBar } from './repositoryBar.js';
import { GitDesktopService, IGitDesktopService } from './service.js';

export class GitDesktopEditor extends EditorPane {
	private readonly watcher = this._register(new MutableDisposable());
	private readonly toolbar = this._register(new DisposableStore());
	private readonly controls = this._register(new DisposableStore());
	private readonly models = this._register(new DisposableStore());
	private readonly read = this._register(new RunOnceScheduler(() => this.updateDiff(), 45));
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

	constructor(
		group: IEditorGroup,
		@ITelemetryService telemetry: ITelemetryService,
		@IThemeService theme: IThemeService,
		@IStorageService private readonly storage: IStorageService,
		@IInstantiationService private readonly instantiation: IInstantiationService,
		@IModelService private readonly modelService: IModelService,
		@ILanguageService private readonly languages: ILanguageService,
		@IContextMenuService private readonly menus: IContextMenuService,
		@IHoverService private readonly hover: IHoverService,
		@IClipboardService private readonly clipboard: IClipboardService,
		@IGitDesktopService private readonly desktop: GitDesktopService
	) {
		super(GitDesktopInput.ID, group, telemetry, theme, storage);
		this.split = storage.getBoolean('gitDesktop.split', StorageScope.PROFILE, true);
	}

	protected override createEditor(parent: HTMLElement): void {
		this.main = dom.append(parent, dom.$('.git-desktop.gd-editor'));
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
		dom.size(this.main, dimension.width, dimension.height);
	}

	override focus(): void {
		if (this.editor.getModel()) {
			this.editor.focus();
		} else {
			this.branch?.focus();
		}
	}

	private render(toolbar: boolean): void {
		if (toolbar) {
			this.branch = repositoryBar(this.bar, this.desktop, this.toolbar, this.hover, this.menus);
		}
		const state = this.desktop.snapshot;
		const file = this.desktop.file;
		const key = file ? JSON.stringify([this.desktop.root, this.desktop.commit?.id, file.path, this.desktop.staged]) : undefined;
		this.serial++;
		this.read.cancel();
		if (key !== this.key || !file || this.desktop.problem) {
			this.clearDiff();
			this.key = key;
		}
		if (!file || this.desktop.problem) {
			this.showMessage(this.desktop.problem || (!state ? localize('loading', "Loading...") : !state.current ?
				localize('noRepo', "Open or clone a repository to get started.") : this.desktop.history ?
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
			this.content = result;
			this.message.hidden = true;
			this.diffArea.hidden = false;
			if (changed) {
				this.editor.setModel(null);
				this.models.clear();
				const model = (path: string, text: string) => this.models.add(this.modelService.createModel(text,
					this.languages.createByFilepathOrFirstLine(this.desktop.uri(path), text.slice(0, 200).split('\n')[0])));
				this.editor.setModel({ original: model(file.original || file.path, result.before), modified: model(file.path, result.after) });
				this.editor.revealFirstDiff();
			}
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
		const changes = this.content.before && this.content.after && !this.content.fingerprint && diff && !diff.quitEarly ? diff.changes2 : undefined;
		const added = changes?.reduce((n, change) => n + change.modified.length, 0) ?? this.content.insertions;
		const removed = changes?.reduce((n, change) => n + change.original.length, 0) ?? this.content.deletions;
		this.plus.textContent = '+' + added;
		this.minus.textContent = '−' + removed;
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
			this.storage.store('gitDesktop.split', this.split, StorageScope.PROFILE, StorageTarget.USER);
			this.editor.updateOptions({ renderSideBySide: this.split });
			this.renderPath(file);
			this.updateStats();
		});
		const open = (type: 'openFile' | 'openDiff') => desktop.execute({ type, path, commit: commit?.id, staged: desktop.staged });
		btn(localize('openFile', "Open File"), Codicon.goToFile, () => open('openFile'));
		const more = btn(localize('actions', "File Actions..."), Codicon.ellipsis, () => {
			this.menus.showContextMenu({ getAnchor: () => more, getActions: () => [
				action('openDiff', localize('diff', "Open Changes in Diff Editor"), () => open('openDiff')),
				new Separator(), ...fileActions(desktop, [file], this.clipboard)
			] });
		});
		const left = dom.append(this.versions, dom.$('.gd-side'));
		dom.append(left, dom.$('span.codicon.codicon-git-commit'));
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
