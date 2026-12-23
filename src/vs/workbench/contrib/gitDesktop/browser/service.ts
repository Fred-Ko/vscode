/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { RunOnceScheduler, Throttler } from '../../../../base/common/async.js';
import { Emitter } from '../../../../base/common/event.js';
import { Disposable, IDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { LRUCache } from '../../../../base/common/map.js';
import { Schemas } from '../../../../base/common/network.js';
import { URI } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { ConfigurationTarget, IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { INotificationService, Severity } from '../../../../platform/notification/common/notification.js';
import { IQuickInputService } from '../../../../platform/quickinput/common/quickInput.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { IWorkbenchEnvironmentService } from '../../../services/environment/common/environmentService.js';
import { IHostService } from '../../../services/host/browser/host.js';
import { IViewsService } from '../../../services/views/common/viewsService.js';
import type { GitDesktopAction, GitDesktopActionResult, GitDesktopCommit, GitDesktopDiff, GitDesktopFile, GitDesktopRepository, GitDesktopRequest, GitDesktopSnapshot } from '../common/gitDesktopProtocol.js';
import { included, repositoryWindowSetting, staged, windowChoice, windowOptions, type WindowChoice } from '../common/model.js';
import { GitDesktopInput } from './gitDesktopInput.js';

export const IGitDesktopService = createDecorator<GitDesktopService>('gitDesktopService');
export const sidebarId = 'workbench.gitDesktop.changes';
export const graphId = 'workbench.gitDesktop.graph';
export const sidebarContainer = 'workbench.view.gitDesktop';
export const graphContainer = 'workbench.panel.gitDesktop';

type Change = 'state' | 'selection' | 'history' | 'busy' | 'draft';
type HistoryFilter = Extract<GitDesktopRequest, { type: 'history' }>['filter'];
const ask = localize('askWindow', "Ask Every Time");
const openNew = localize('openNewWindow', "Open in New Window");
const openCurrent = localize('openCurrentWindow', "Open in Current Window");

export class GitDesktopService extends Disposable {
	declare readonly _serviceBrand: undefined;
	private readonly change = this._register(new Emitter<Change>());
	readonly onDidChange = this.change.event;
	private readonly focusFiles = this._register(new Emitter<void>());
	readonly onDidRequestFileFocus = this.focusFiles.event;
	private readonly schedule = this._register(new RunOnceScheduler(() => this.refresh(), 180));
	private readonly queue = this._register(new Throttler());
	private consumers = 0;
	private requested = false;
	private editor?: GitDesktopInput;
	private graphOpened = false;
	private historyId = 0;
	private fileId = 0;
	private historyKey = '';
	private readonly drafts = new Map<string, string>();
	private readonly pendingInclusions = new Map<string, boolean>();
	private applyingInclusions = false;
	private historyCount = 100;
	private _busy = false;
	private _snapshot?: GitDesktopSnapshot;
	private _commits: GitDesktopCommit[] = [];
	private _commit?: GitDesktopCommit;
	private lastCommitId?: string;
	private readonly fileSelections = new LRUCache<string, string>(150);
	private _loadingFiles = false;
	private _fileProblem = '';
	private _commitFiles: GitDesktopFile[] = [];
	private _file?: GitDesktopFile;
	private _staged = false;
	private _history = false;
	private _filter: HistoryFilter = 'all';
	private _problem = '';
	private _loadingHistory = false;

	get snapshot() { return this._snapshot; }
	get root() { return this.snapshot?.current?.root; }
	get commits(): readonly GitDesktopCommit[] { return this._commits; }
	get commit() { return this._commit; }
	get commitFiles(): readonly GitDesktopFile[] { return this._commitFiles; }
	get loadingFiles() { return this._loadingFiles; }
	get fileProblem() { return this._fileProblem; }
	get file() { return this._file; }
	get staged() { return this._staged; }
	get history() { return this._history; }
	get filter() { return this._filter; }
	get busy() { return this._busy; }
	get problem() { return this._problem; }
	get loadingHistory() { return this._loadingHistory; }
	get canLoadMore() { return this._commits.length >= this.historyCount && this.historyCount < 5000; }
	get draft() { return this.root ? this.drafts.get(this.root) ?? '' : ''; }

	constructor(
		@ICommandService private readonly commands: ICommandService,
		@IConfigurationService private readonly config: IConfigurationService,
		@IDialogService private readonly dialogs: IDialogService,
		@IEditorService private readonly editors: IEditorService,
		@IViewsService private readonly views: IViewsService,
		@INotificationService private readonly notifications: INotificationService,
		@IWorkbenchEnvironmentService private readonly environment: IWorkbenchEnvironmentService,
		@IHostService private readonly host: IHostService,
		@IQuickInputService private readonly quick: IQuickInputService,
		@IStorageService private readonly storage: IStorageService,
	) {
		super();
		const saved = storage.getObject<[string, string][]>('gitDesktop.drafts', StorageScope.WORKSPACE, []);
		for (const [root, message] of saved) {
			this.drafts.set(root, message);
		}
		this._register(storage.onWillSaveState(() => {
			storage.store('gitDesktop.drafts', [...this.drafts].filter(([, value]) => !!value), StorageScope.WORKSPACE, StorageTarget.MACHINE);
		}));
	}

	/** Subscribe to workspace changes only while a native view or editor is visible. */
	watch(): IDisposable {
		if (!this.consumers++) {
			void this.refresh();
		}
		return toDisposable(() => {
			if (!--this.consumers) {
				this.schedule.cancel();
			}
		});
	}

	changed(): void {
		if (this.consumers && !this._busy) {
			this.schedule.schedule();
		}
	}

	private async request<T>(input: GitDesktopRequest): Promise<T> {
		const response = await this.commands.executeCommand<T>('_gitDesktop.request', input);
		if (response === undefined && input.type !== 'selectRepository') {
			throw new Error(localize('missingExtension', "Git Desktop 확장에 연결할 수 없습니다."));
		}
		return response as T;
	}

	uri(relative = ''): URI {
		const file = URI.file(this.root || '/');
		const uri = relative ? URI.joinPath(file, relative) : file;
		return this.environment.remoteAuthority ? uri.with({ scheme: Schemas.vscodeRemote, authority: this.environment.remoteAuthority }) : uri;
	}

	setDraft(message: string): void {
		if (this.root) {
			this.drafts.set(this.root, message);
		}
	}

	private get recentKey(): string {
		return 'gitDesktop.recent.' + (this.environment.remoteAuthority || 'local');
	}

	private get recent(): string[] {
		return this.storage.getObject<string[]>(this.recentKey, StorageScope.PROFILE, []);
	}

	private rememberRepository(root: string): void {
		const recent = this.recent;
		if (recent[0] !== root) {
			this.storage.store(this.recentKey, [root, ...recent.filter(path => path !== root)].slice(0, 30), StorageScope.PROFILE, StorageTarget.MACHINE);
		}
	}

	async showEditor(): Promise<void> {
		if (!this.editor || this.editor.isDisposed()) {
			this.editor = new GitDesktopInput();
		}
		if (this.editors.activeEditor !== this.editor) {
			await this.editors.openEditor(this.editor, { pinned: true, preserveFocus: true, revealIfOpened: true }).catch(error => this.notifications.error(error));
		}
	}

	async focusCommitFiles(): Promise<void> {
		await this.showEditor();
		this.focusFiles.fire();
	}

	focusCommits(): void {
		void this.views.openView(sidebarId, true);
	}

	open(): void {
		void this.showEditor();
		if (!this.graphOpened && this.config.getValue<boolean>('gitDesktop.showGraphOnOpen')) {
			this.graphOpened = true;
			void this.views.openView(graphId, false);
		}
	}

	async refresh(forceHistory = false): Promise<void> {
		await this.queue.queue(async () => {
			try {
				const state = await this.request<GitDesktopSnapshot>({ type: 'status', root: this.root });
				if (this._store.isDisposed) {
					return;
				}
				if (this.root !== state.current?.root) {
					if (state.current) {
						this.rememberRepository(state.current.root);
					}
					this._commit = undefined;
					this.lastCommitId = undefined;
					this.fileSelections.clear();
					this._loadingFiles = false;
					this._fileProblem = '';
					this._file = undefined;
					this._commitFiles = [];
					this._commits = [];
					this.historyKey = '';
					this._loadingHistory = false;
					this.historyCount = 100;
					this.historyId++;
					this.fileId++;
				}
				this._snapshot = state;
				this._problem = '';
				if (!this._history) {
					this.updateCurrentFile(state.files);
				}
				this.change.fire('state');
				const key = JSON.stringify([this.root, state.head, state.branch, state.upstream, state.behind, state.ahead, this._filter]);
				if (this.root && (forceHistory || key !== this.historyKey)) {
					this.historyKey = key;
					void this.loadHistory();
				}
			} catch (error) {
				this._problem = error instanceof Error ? error.message : String(error);
				this.change.fire('state');
			}
		});
	}

	private updateCurrentFile(files: readonly GitDesktopFile[]): void {
		const current = files.find(f => f.path === this._file?.path);
		this._file = current ?? files[0];
		this._staged = !!this._file && (this._file.worktree === '.' || (!!current && this._staged && staged(current)));
	}

	private async loadHistory(): Promise<void> {
		const root = this.root;
		if (!root) {
			return;
		}
		const id = ++this.historyId;
		this._loadingHistory = true;
		this.change.fire('history');
		try {
			const rows = await this.request<GitDesktopCommit[]>({ type: 'history', root, count: this.historyCount, filter: this.filter });
			if (id !== this.historyId) {
				return;
			}
			this._commits = rows;
			if (this._history && !rows.some(c => c.id === this._commit?.id)) {
				await this.selectCommit(rows[0], false);
			}
		} catch (error) {
			if (id === this.historyId) {
				this.historyKey = '';
				this.notifications.error(error);
			}
		} finally {
			if (id === this.historyId) {
				this._loadingHistory = false;
				this.change.fire('history');
			}
		}
	}

	filterHistory(filter: HistoryFilter): void {
		this.historyCount = 100;
		this._filter = filter;
		this.historyKey = '';
		void this.loadHistory();
	}

	more(): void {
		this.historyCount += 100;
		void this.loadHistory();
	}

	showChanges(): void {
		this._history = false;
		this.fileId++;
		this._loadingFiles = false;
		this._fileProblem = '';
		this._commit = undefined;
		this._commitFiles = [];
		this.updateCurrentFile(this._snapshot?.files ?? []);
		this.change.fire('selection');
		void this.showEditor();
	}

	async selectCommit(commit = this._commits.find(c => c.id === this.lastCommitId) ?? this._commits[0], reveal = true): Promise<void> {
		if (commit && this._history && this._commit?.id === commit.id && !this._fileProblem) {
			if (reveal) {
				void this.views.openView(sidebarId, false);
				void this.showEditor();
			}
			return;
		}
		const id = ++this.fileId;
		const previous = this._history ? this._file?.path : undefined;
		this._history = true;
		this._commit = commit;
		this.lastCommitId = commit?.id;
		this._loadingFiles = !!this.root && !!commit;
		this._fileProblem = '';
		this._commitFiles = [];
		this._file = undefined;
		this._staged = false;
		this.change.fire('selection');
		if (reveal) {
			void this.views.openView(sidebarId, false);
			void this.showEditor();
		}
		if (this.root && commit) {
			try {
				const files = await this.request<GitDesktopFile[]>({ type: 'commitFiles', root: this.root, commit: commit.id });
				if (id === this.fileId) {
					this._commitFiles = files;
					const remembered = this.fileSelections.get(commit.id) ?? previous;
					this._file = files.find(file => file.path === remembered) ?? files[0];
				}
			} catch (error) {
				if (id === this.fileId) {
					this._fileProblem = error instanceof Error ? error.message : String(error);
				}
			} finally {
				if (id === this.fileId) {
					this._loadingFiles = false;
					this.change.fire('selection');
				}
			}
		}
	}

	selectFile(file: GitDesktopFile, index = file.worktree === '.'): void {
		if (this._history) {
			if (!this._commit || !this._commitFiles.includes(file)) {
				return;
			}
			this.fileSelections.set(this._commit.id, file.path);
		}
		this._file = file;
		this._staged = !this._history && index;
		this.change.fire('selection');
		void this.showEditor();
	}

	async diff(): Promise<GitDesktopDiff | undefined> {
		if (this.root && this.file) {
			return this.request<GitDesktopDiff>({ type: 'diff', root: this.root, path: this.file.path, staged: this.staged, commit: this.commit?.id });
		}
		return undefined;
	}

	toggle(files: readonly GitDesktopFile[], checked = included(files) !== true): void {
		if (!this.root || !files.length || files.some(file => file.conflict)) {
			return;
		}
		if (this.busy && !this.applyingInclusions) {
			this.notifications.info(localize('gitBusy', "진행 중인 Git 작업이 끝난 뒤 다시 시도하세요."));
			return;
		}
		for (const file of files) {
			this.pendingInclusions.set(file.path, checked);
		}
		if (!this.applyingInclusions) {
			void this.applyInclusions();
		}
	}

	private async applyInclusions(): Promise<void> {
		this.applyingInclusions = true;
		const initial = this.snapshot;
		try {
			// A second click can arrive while the index is locked. Coalesce it into the next write.
			while (this.pendingInclusions.size && !this._store.isDisposed && !this.problem &&
				initial?.current?.root === this.root && initial?.branch === this.snapshot?.branch && initial?.head === this.snapshot?.head) {
				const checked = this.pendingInclusions.values().next().value;
				const paths: string[] = [];
				for (const [path, value] of this.pendingInclusions) {
					if (checked === value) {
						this.pendingInclusions.delete(path);
						paths.push(path);
					}
				}
				await this.execute({ type: checked ? 'stage' : 'unstage', paths });
			}
		} finally {
			this.applyingInclusions = false;
			this.pendingInclusions.clear();
		}
	}

	async execute(action: GitDesktopAction): Promise<void> {
		const snapshot = this._snapshot;
		if (!snapshot?.current || this.problem) {
			return;
		}
		if (this._busy) {
			this.notifications.info(localize('gitBusy', "진행 중인 Git 작업이 끝난 뒤 다시 시도하세요."));
			return;
		}
		const root = snapshot.current.root;
		this._busy = true;
		this.change.fire('busy');
		let response: GitDesktopActionResult | undefined;
		try {
			response = await this.request<GitDesktopActionResult>({ type: 'action', root, action, revision: snapshot.revision });
			if (response.description !== undefined) {
				this.drafts.set(root, response.description);
				if (action.type === 'useMessage') {
					void this.views.openView(sidebarId, false);
					this.showChanges();
				}
				this.change.fire('draft');
			}
		} catch (error) {
			this.notifications.error(error);
		} finally {
			if (!response || response.changed) {
				await this.refresh(!['stage', 'unstage', 'stageHunk', 'unstageHunk', 'ignore', 'undoIgnore', 'discard'].includes(action.type));
			}
			this._busy = false;
			this.change.fire('busy');
		}
		if (response?.changed && action.type === 'reset' && this.history && this.root === root && this.snapshot?.head === action.id) {
			const target = this.commits.find(commit => commit.id === action.id);
			if (target) {
				await this.selectCommit(target, false);
			}
		}
		// An Undo action must be usable as soon as its notification becomes visible.
		if (response?.message) {
			const edit = response.undoIgnore;
			if (edit) {
				this.notifications.prompt(Severity.Info, response.message, [
					{ label: localize('undoIgnore', "Undo"), run: () => { if (this.root === root) { void this.execute({ type: 'undoIgnore', edit }); } } },
					{ label: localize('openIgnore', "View Rules"), run: () => { if (this.root === root) { void this.execute({ type: 'rules' }); } } }
				]);
			} else {
				this.notifications.info(response.message);
			}
		}
	}

	async chooseRepository(): Promise<void> {
		if (this.requested || this.busy) {
			return;
		}
		this.requested = true;
		try {
			if (!this.snapshot) {
				await this.refresh();
			}
			const target = await this.request<GitDesktopRepository | undefined>({ type: 'selectRepository', root: this.root, recent: this.recent });
			if (!target || target.root === this.root) {
				return;
			}
			let choice = windowChoice(this.config.getValue<string>(repositoryWindowSetting));
			if (choice === 'ask') {
				const { result, checkboxChecked } = await this.dialogs.prompt<Exclude<WindowChoice, 'ask'>>({
					type: Severity.Info,
					message: localize('openRepo', "Open Repository “{0}”?", target.name),
					detail: target.root,
					checkbox: { label: localize('remember', "Remember my choice") },
					buttons: [
						{ label: openNew, run: () => 'newWindow' },
						{ label: openCurrent, run: () => 'currentWindow' }
					],
					cancelButton: true
				});
				if (!result) {
					return;
				}
				choice = result;
				if (checkboxChecked) {
					await this.setWindowChoice(choice);
				}
			}
			const uri = URI.file(target.root);
			const authority = this.environment.remoteAuthority;
			const folderUri = authority ? uri.with({ scheme: Schemas.vscodeRemote, authority }) : uri;
			this.rememberRepository(target.root);
			await this.host.openWindow([{ folderUri }], { ...windowOptions(choice), remoteAuthority: authority });
		} catch (error) {
			this.notifications.error(error);
		} finally {
			this.requested = false;
		}
	}

	private setWindowChoice(value: WindowChoice): Promise<void> {
		return this.config.updateValue(repositoryWindowSetting, value, ConfigurationTarget.USER_LOCAL);
	}

	async configureWindow(): Promise<void> {
		const value = windowChoice(this.config.getValue<string>(repositoryWindowSetting));
		const options: { value: WindowChoice; label: string }[] = [{ value: 'ask', label: ask }, { value: 'newWindow', label: openNew }, { value: 'currentWindow', label: openCurrent }];
		const result = await this.quick.pick(options, { title: localize('windowTitle', "Git Desktop: Default Repository Window"), activeItem: options.find(o => o.value === value) });
		if (result) {
			await this.setWindowChoice(result.value);
		}
	}
}
