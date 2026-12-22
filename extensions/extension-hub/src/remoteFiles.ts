/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as path from 'node:path';
import type * as vscode from 'vscode';
import { maxPackageSize, type Source } from './model';
import type { RemoteFileAccess } from './sources';
import type { Storage } from './storage';

export function fileSource(kind: 'file' | 'directory', uri: vscode.Uri, authority?: string): Extract<Source, { path: string }> {
	if (uri.scheme === 'file' && !uri.authority) {
		return { kind, path: uri.fsPath };
	}
	if (authority && uri.scheme === 'vscode-remote' && uri.authority === authority && path.posix.isAbsolute(uri.path)) {
		return { kind, path: uri.path, remote: true };
	}
	throw new Error('Choose a path on this computer or the connected host.');
}

export function remoteFiles(api: typeof vscode, authority: string, storage: Storage): RemoteFileAccess {
	const uri = (file: string) => api.Uri.from({ scheme: 'vscode-remote', authority, path: file });
	const stat = async (file: string) => {
		const info = await api.workspace.fs.stat(uri(file));
		if (info.type !== api.FileType.File || info.size > maxPackageSize) {
			throw new Error('Select a regular VSIX file up to 256 MB.');
		}
		return { size: info.size, mtimeMs: info.mtime, ctimeMs: info.ctime, ino: 0 };
	};
	const copy = async (file: string, destination: string) => {
		await stat(file);
		await api.workspace.fs.copy(uri(file), api.Uri.file(destination), { overwrite: false });
	};
	return {
		stat, copy,
		async list(dir) {
			const children = await api.workspace.fs.readDirectory(uri(dir));
			return children.map(([name, type]) => ({ name, isFile: () => type === api.FileType.File, isDirectory: () => type === api.FileType.Directory }));
		},
		async stage(file, work) {
			return storage.stage(async temp => {
				await copy(file, temp);
				return work(temp);
			});
		}
	};
}
