/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as dom from '../../../../base/browser/dom.js';
import { ButtonWithDropdown } from '../../../../base/browser/ui/button/button.js';
import { InputBox } from '../../../../base/browser/ui/inputbox/inputBox.js';
import { Separator } from '../../../../base/common/actions.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { Disposable, DisposableStore } from '../../../../base/common/lifecycle.js';
import { isMacintosh } from '../../../../base/common/platform.js';
import { localize } from '../../../../nls.js';
import { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import { IHoverService } from '../../../../platform/hover/browser/hover.js';
import { defaultButtonStyles, defaultInputBoxStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { staged } from '../common/model.js';
import { action, button } from './controls.js';
import { GitDesktopService } from './service.js';

export class CommitForm extends Disposable {
	private readonly summary: InputBox;
	private readonly description: InputBox;
	private readonly submit: ButtonWithDropdown;
	private readonly author: HTMLElement;
	private readonly selection: HTMLElement;
	private root?: string;
	private loadingDraft = false;
	private amendHead?: string;
	private previousDraft = '';

	constructor(parent: HTMLElement, private readonly desktop: GitDesktopService, menus: IContextMenuService, hover: IHoverService) {
		super();
		const store = this._register(new DisposableStore());
		const meta = dom.append(parent, dom.$('.gd-identity'));
		dom.append(meta, dom.$('span.codicon.codicon-account'));
		this.author = dom.append(meta, dom.$('span.gd-author'));
		this.selection = dom.append(meta, dom.$('span.gd-caption'));
		const inputs = dom.append(parent, dom.$('.gd-message'));
		const title = dom.append(inputs, dom.$('.gd-summary'));
		const placeholder = localize('summary', "Summary (required)");
		this.summary = this._register(new InputBox(title, undefined, { placeholder, ariaLabel: placeholder, inputBoxStyles: defaultInputBoxStyles }));
		const recent = localize('recentMessages', "Recent Commit Messages...");
		button(title, store, hover, 'gd-action', recent, Codicon.history, () => desktop.execute({ type: 'recentMessage' }));
		const description = localize('description', "Description (optional)");
		this.description = this._register(new InputBox(dom.append(inputs, dom.$('.gd-description')), undefined, {
			placeholder: description, ariaLabel: description, flexibleHeight: true, flexibleMaxHeight: 124, inputBoxStyles: defaultInputBoxStyles
		}));
		for (const field of [this.summary, this.description]) {
			this._register(field.onDidChange(() => {
				if (!this.loadingDraft) {
					desktop.setDraft(this.summary.value + (this.description.value ? '\n\n' + this.description.value : ''));
					this.updateSubmit();
				}
			}));
			this._register(dom.addDisposableListener(field.inputElement, dom.EventType.KEY_DOWN, e => {
				if (e.key === 'Enter' && !e.isComposing && (isMacintosh ? e.metaKey : e.ctrlKey)) {
					dom.EventHelper.stop(e, true);
					this.commit(false);
				}
			}));
		}

		this.submit = this._register(new ButtonWithDropdown(parent, {
			...defaultButtonStyles, contextMenuProvider: menus, addPrimaryActionToDropdown: false,
			actions: { getActions: () => [
				action('commit', localize('commit', "Commit"), () => this.commit(false), this.submit.primaryButton.enabled),
				action('commitPush', localize('commitPush', "Commit & Push"), () => this.commit(true), this.submit.primaryButton.enabled && !!desktop.snapshot?.remote && !!desktop.snapshot.branch),
				action('amend', this.amendHead ? localize('cancelAmend', "Cancel Amend") : localize('amend', "Amend Last Commit..."), () => this.toggleAmend(), !!desktop.snapshot?.head && !desktop.snapshot.operation),
				new Separator(),
				action('undoCommit', localize('undoCommit', "Undo Last Commit..."), () => desktop.execute({ type: 'undoCommit' }), !!desktop.snapshot?.head && !desktop.snapshot.operation),
				action('recent', recent, () => desktop.execute({ type: 'recentMessage' }), !!desktop.snapshot?.head)
			] }
		}));
		this.submit.icon = Codicon.check;
		this._register(this.submit.onDidClick(() => this.commit(false)));
		this._register(desktop.onDidChange(event => {
			if (event === 'draft' || event === 'state' || event === 'busy') {
				this.update(event === 'draft');
			}
		}));
		this.update(true);
	}

	private update(load: boolean): void {
		const state = this.desktop.snapshot;
		if (this.root !== this.desktop.root) {
			this.root = this.desktop.root;
			this.amendHead = undefined;
			load = true;
		}
		if (this.amendHead && this.amendHead !== state?.head) {
			this.amendHead = undefined;
		}
		if (load) {
			const [title, ...body] = this.desktop.draft.split(/\r?\n/);
			this.loadingDraft = true;
			this.summary.value = title;
			this.description.value = body.slice(body[0] === '' ? 1 : 0).join('\n').trimEnd();
			this.loadingDraft = false;
		}
		this.author.textContent = state?.author || localize('noAuthor', "Git User");
		const files = state?.files ?? [];
		this.selection.textContent = localize('selected', "{0} of {1} selected", files.filter(staged).length, files.length);
		this.summary.inputElement.readOnly = this.desktop.busy;
		this.description.inputElement.readOnly = this.desktop.busy;
		this.updateSubmit();
	}

	private updateSubmit(): void {
		const state = this.desktop.snapshot;
		const branch = state?.branch || state?.head.slice(0, 7) || 'HEAD';
		this.submit.label = this.amendHead ? localize('amendTo', "Amend {0}", this.amendHead.slice(0, 7)) : localize('commitTo', "Commit to {0}", branch);
		this.submit.dropdownButton.enabled = !this.desktop.busy && !!state?.current;
		this.submit.primaryButton.enabled = this.submit.dropdownButton.enabled && !!this.summary.value.trim() &&
			!!state && !state.operation && !state.files.some(f => f.conflict) && (!!this.amendHead || state.files.some(staged));
	}

	private async toggleAmend(): Promise<void> {
		if (this.amendHead) {
			this.desktop.setDraft(this.previousDraft);
			this.amendHead = undefined;
		} else if (this.desktop.snapshot?.head) {
			const head = this.desktop.snapshot.head;
			this.previousDraft = this.desktop.draft;
			await this.desktop.execute({ type: 'useMessage', id: head });
			if (this.desktop.snapshot?.head === head && this.desktop.draft.trim()) {
				this.amendHead = head;
			}
		}
		this.update(true);
		this.summary.focus();
	}

	private commit(push: boolean): void {
		if (this.submit.primaryButton.enabled) {
			void this.desktop.execute({ type: 'commit', summary: this.summary.value, description: this.description.value, push, amend: !!this.amendHead });
		}
	}
}
