/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as dom from '../../../../base/browser/dom.js';
import { IListRenderer } from '../../../../base/browser/ui/list/list.js';
import { fromNow } from '../../../../base/common/date.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { localize } from '../../../../nls.js';
import { FileKind } from '../../../../platform/files/common/files.js';
import { ResourceLabels } from '../../../browser/labels.js';
import type { GitDesktopCommit, GitDesktopFile } from '../common/gitDesktopProtocol.js';
import { displayStatus, FileRow, FolderRow, included } from '../common/model.js';
import { checkbox } from './controls.js';
import { GitDesktopService } from './service.js';

export type Row = FileRow | FolderRow | { kind: 'commit'; commit: GitDesktopCommit } | { kind: 'more' };

export function rowId(row: Row): string {
	switch (row.kind) {
		case 'commit': return 'commit:' + row.commit.id;
		case 'file': return 'file:' + row.file.path;
		case 'folder': return 'folder:' + row.path;
		case 'more': return 'more';
	}
}

export function rowLabel(row: Row): string {
	switch (row.kind) {
		case 'commit': return row.commit.message;
		case 'file': return row.file.path;
		case 'folder': return row.path;
		case 'more': return localize('more', "Load More Commits");
	}
}

interface Template {
	readonly body: HTMLElement;
	readonly store: DisposableStore;
}

export class FilesRenderer implements IListRenderer<Row, Template> {
	readonly templateId = 'gitDesktop.files';
	constructor(
		private readonly desktop: GitDesktopService,
		private readonly labels: ResourceLabels,
		private readonly collapsed: ReadonlySet<string>,
		private readonly toggle: (file: GitDesktopFile, checked: boolean) => void
	) { }

	renderTemplate(container: HTMLElement): Template {
		return { body: dom.append(container, dom.$('.gd-row')), store: new DisposableStore() };
	}

	renderElement(row: Row, _index: number, template: Template): void {
		const { body, store } = template;
		store.clear();
		dom.clearNode(body);
		body.className = 'gd-row gd-' + row.kind;
		body.style.paddingInlineStart = '';
		if (row.kind === 'commit') {
			const current = row.commit.id === this.desktop.commit?.id;
			body.classList.toggle('current', current);
			dom.append(body, dom.$('span.codicon.codicon-git-commit'));
			const detail = dom.append(body, dom.$('.gd-meta'));
			dom.append(detail, dom.$('strong')).textContent = row.commit.message.split('\n', 1)[0];
			dom.append(detail, dom.$('span')).textContent = row.commit.author + ' · ' + fromNow(row.commit.timestamp, true) + ' · ' + row.commit.id.slice(0, 7);
			return;
		}
		if (row.kind === 'more') {
			body.textContent = rowLabel(row);
			return;
		}
		const path = rowLabel(row);
		const last = path.lastIndexOf('/');
		if (row.depth) {
			body.style.paddingInlineStart = (14 + Math.min(row.depth, 12) * 12) + 'px';
		}
		if (row.kind === 'folder') {
			dom.append(body, dom.$(this.collapsed.has(path) ? 'span.codicon.codicon-chevron-right' : 'span.codicon.codicon-chevron-down'));
		}
		if (!this.desktop.history) {
			const files = row.kind === 'file' ? [row.file] : row.files;
			const box = checkbox(body, store, included(files), checked => {
				if (row.kind === 'file') {
					this.toggle(row.file, checked);
				} else {
					this.desktop.toggle(files, checked);
				}
			});
			if (files.some(f => f.conflict)) {
				box.disable();
			}
		}
		const label = store.add(this.labels.create(body));
		const description = row.kind === 'file' && row.file.original ? row.file.original : last === -1 || row.depth ? undefined : path.slice(0, last);
		label.setResource({ name: path.slice(last + 1), description, resource: this.desktop.uri(path) }, {
			fileKind: row.kind === 'folder' ? FileKind.FOLDER : FileKind.FILE, title: path
		});
		if (row.kind === 'file') {
			const status = displayStatus(row.file);
			body.dataset.status = status;
			dom.append(body, dom.$('span.gd-status')).textContent = status;
		} else {
			delete body.dataset.status;
			dom.append(body, dom.$('span.gd-caption')).textContent = String(row.files.length);
		}
	}

	disposeElement(_row: Row, _index: number, template: Template): void {
		template.store.clear();
	}

	disposeTemplate(template: Template): void {
		template.store.dispose();
	}
}
