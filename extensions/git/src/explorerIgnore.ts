/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as path from 'path';
import { commands, Disposable, EndOfLine, FileSystemError, FileType, l10n, Uri, window, workspace, WorkspaceEdit } from 'vscode';
import type { Model } from './model';
import type { Repository } from './repository';
import { getIgnoreCandidates, getIgnoreFileAddition, getIgnorePattern, IgnoreScope } from './ignoreFile';

export class ExplorerIgnoreCommands implements Disposable {
	private readonly disposables: Disposable[] = [];
	private pending: Promise<void> = Promise.resolve();

	constructor(private readonly model: Pick<Model, 'getRepository'>) {
		this.disposables.push(commands.registerCommand('git.getExplorerIgnoreCandidates', async (resource: Uri) => {
			const repository = resource.scheme === 'file' ? this.model.getRepository(resource) : undefined;
			if (!repository) {
				return [];
			}
			const { pattern, isDirectory } = await this.getPattern(repository, resource);
			return pattern ? getIgnoreCandidates(pattern).map(candidate => ({ ...candidate, isDirectory })) : [];
		}));
		for (const target of ['gitignore', 'exclude'] as const) {
			const command = target === 'gitignore' ? 'git.addToGitIgnore' : 'git.addToGitExclude';
			this.disposables.push(commands.registerCommand(command, (resource?: Uri, selection?: Uri[], scope: IgnoreScope = 'exact') => {
				this.pending = this.pending.then(() => this.add(target, resource, selection, scope)).catch(error => {
					void window.showErrorMessage(l10n.t('Git 무시 규칙을 추가하지 못했습니다: {0}', error.message));
				});
				return this.pending;
			}));
		}
	}

	private async getPattern(repository: Repository, uri: Uri) {
		const stat = await workspace.fs.stat(uri);
		const isDirectory = (stat.type & FileType.Directory) !== 0 && (stat.type & FileType.SymbolicLink) === 0;
		return { pattern: getIgnorePattern(repository.root, uri.fsPath, isDirectory), isDirectory };
	}

	private async add(target: 'gitignore' | 'exclude', resource: Uri | undefined, selection: Uri[] | undefined, scope: IgnoreScope): Promise<void> {
		if (!(resource instanceof Uri)) {
			return;
		}

		const resources = selection?.some(uri => uri.toString() === resource.toString()) ? selection : [resource];
		const groups = new Map<Repository, string[]>();
		for (const uri of resources) {
			const repository = uri.scheme === 'file' ? this.model.getRepository(uri) : undefined;
			if (!repository) {
				throw new Error(l10n.t('선택한 항목의 Git 저장소를 찾을 수 없습니다: {0}', uri.fsPath));
			}

			const { pattern: exact } = await this.getPattern(repository, uri);
			const pattern = exact && getIgnoreCandidates(exact).find(candidate => candidate.scope === scope)?.pattern;
			if (!pattern) {
				throw new Error(l10n.t('이 경로는 Git 무시 규칙에 추가할 수 없습니다: {0}', uri.fsPath));
			}

			const patterns = groups.get(repository) ?? [];
			patterns.push(pattern);
			groups.set(repository, patterns);
		}

		for (const [repository, patterns] of groups) {
			const filePath = target === 'gitignore' ? path.join(repository.root, '.gitignore')
				: path.join(repository.dotGit.commonPath ?? repository.dotGit.path, 'info', 'exclude');
			const uri = Uri.file(filePath);
			let exists = true;
			try {
				await workspace.fs.stat(uri);
			} catch (error) {
				if (!(error instanceof FileSystemError) || error.code !== 'FileNotFound') {
					throw error;
				}
				exists = false;
			}

			const document = await workspace.openTextDocument(exists ? uri : uri.with({ scheme: 'untitled' }));
			if (document.isDirty && (exists || document.getText().length > 0)) {
				throw new Error(l10n.t('먼저 {0}의 저장하지 않은 변경 사항을 저장하세요.', filePath));
			}

			const addition = getIgnoreFileAddition(document.getText(), patterns, document.eol === EndOfLine.CRLF ? '\r\n' : '\n');
			if (!addition) {
				await window.showTextDocument(document, { preview: true });
				continue;
			}

			await workspace.fs.createDirectory(Uri.file(path.dirname(filePath)));
			const edit = new WorkspaceEdit();
			edit.insert(document.uri, document.lineAt(document.lineCount - 1).range.end, addition);
			if (!await workspace.applyEdit(edit) || !await document.save()) {
				throw new Error(l10n.t('{0}을 저장하지 못했습니다.', filePath));
			}
			await repository.status();
			await window.showTextDocument(document, { preview: true });
		}
	}

	dispose(): void {
		Disposable.from(...this.disposables).dispose();
	}
}
