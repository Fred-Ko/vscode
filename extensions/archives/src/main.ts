import * as path from 'node:path';
import * as fs from 'node:fs/promises';
import * as vscode from 'vscode';
import { runWorker, saveEntries, validateName, type Request } from './archive';

async function run(request: Request) {
	for (;;) {
		try {
			return await vscode.window.withProgress({
				location: vscode.ProgressLocation.Notification,
				title: 'VSKode Archives',
				cancellable: true
			}, async (_, token) => {
				try {
					return await runWorker(request, token);
				} finally {
					if (token.isCancellationRequested) {
						throw new vscode.CancellationError();
					}
				}
			});
		} catch (error) {
			if (error.message !== 'PASSWORD' || request.action === 'compress') {
				throw error;
			}
			const password = await vscode.window.showInputBox({
				password: true, title: request.password ? 'Incorrect Password — Try Again' : 'Archive Password'
			});
			if (!password) {
				throw new vscode.CancellationError();
			}
			request.password = password;
		}
	}
}

async function destination(source: string, stem: string, suffix = ''): Promise<vscode.Uri | undefined> {
	const directory = path.dirname(source);
	let suggestion = stem + suffix;
	for (let i = 2; ; i++) {
		try {
			await fs.lstat(path.join(directory, suggestion));
		} catch (error) {
			if (error.code === 'ENOENT') {
				break;
			}
			throw error;
		}
		suggestion = stem + ' (' + i + ')' + suffix;
	}
	const name = await vscode.window.showInputBox({
		title: 'Save Next to Source', value: suggestion,
		validateInput(value) {
			try {
				validateName(value);
				if (!value.includes('/')) {
					return undefined;
				}
			} catch {
				// Show a single validation message for all unsupported names.
			}
			return '파일이나 폴더 이름을 입력하세요.';
		}
	});
	return name ? vscode.Uri.file(path.join(directory, name)) : undefined;
}

async function compress(items: readonly vscode.Uri[]) {
	const choice = await vscode.window.showQuickPick([
		{ label: 'ZIP', format: 'zip', encrypt: false },
		{ label: '7z', format: '7z', encrypt: false },
		{ label: 'TAR.GZ', format: 'tar.gz', encrypt: false },
		{ label: 'TAR', format: 'tar', encrypt: false },
		{ label: 'ZIP (AES-256)', format: 'zip', encrypt: true },
		{ label: '7z (AES-256)', format: '7z', encrypt: true },
	] as const, { title: 'Compress', placeHolder: 'Select archive format' });
	if (!choice) {
		return;
	}
	const password = choice.encrypt ? await vscode.window.showInputBox({ title: 'New Archive Password', password: true }) : undefined;
	if (choice.encrypt && !password) {
		return;
	}
	const first = items[0].fsPath;
	const target = await destination(first, items.length > 1 ? 'Archive' : path.basename(first), '.' + choice.format);
	if (!target) {
		return;
	}
	const [archive] = await run({ action: 'compress', paths: items.map(item => item.fsPath), format: choice.format, password });
	await fs.writeFile(target.fsPath, archive.data!, { flag: 'wx', mode: 0o600 });
	return target;
}

async function extract(archive: string, preview: boolean) {
	const request: Request = { action: preview ? 'preview' : 'extract', archive };
	if (preview) {
		const entries = await run(request);
		if (!entries.length) {
			throw new Error('압축 파일이 비어 있습니다.');
		}
		const selected = await vscode.window.showQuickPick(entries.map(entry => ({
			label: entry.name, description: entry.directory ? 'Folder' : entry.size.toLocaleString() + ' B',
			iconPath: new vscode.ThemeIcon(entry.directory ? 'folder' : 'file'), entry
		})), { title: path.basename(archive), placeHolder: 'Select files or folders to extract', canPickMany: true });
		if (!selected?.length) {
			return;
		}
		const folders = new Set(selected.filter(item => item.entry.directory).map(item => item.entry.name));
		request.selected = selected.map(item => item.entry.name);
		for (const entry of entries) {
			let parent = path.posix.dirname(entry.name);
			while (parent !== '.') {
				if (folders.has(parent)) {
					request.selected.push(entry.name);
					break;
				}
				parent = path.posix.dirname(parent);
			}
		}
	}
	const stem = path.parse(archive).name.replace(/\.tar$/i, '');
	const target = await destination(archive, stem || 'Extracted');
	if (!target) {
		return;
	}
	const entries = await run({ ...request, action: 'extract' });
	if (!entries.length) {
		throw new Error('추출할 파일이 없습니다.');
	}
	await saveEntries(target.fsPath, entries);
	return target;
}

export function activate(context: vscode.ExtensionContext) {
	for (const command of ['compress', 'preview', 'extract']) {
		context.subscriptions.push(vscode.commands.registerCommand('archives.' + command, async (uri?: vscode.Uri, selection?: vscode.Uri[]) => {
			const pack = command === 'compress';
			const items = uri ? (pack && selection?.length ? selection : [uri]) : await vscode.window.showOpenDialog({
				canSelectFiles: true, canSelectFolders: pack, canSelectMany: pack
			});
			if (!items?.length) {
				return;
			}
			try {
				const target = pack ? await compress(items) : await extract(items[0].fsPath, command === 'preview');
				if (target) {
					await vscode.commands.executeCommand('revealInExplorer', target);
				}
			} catch (error) {
				if (!(error instanceof vscode.CancellationError)) {
					void vscode.window.showErrorMessage(error.code === 'EEXIST' ? '같은 이름이 이미 있습니다. 다른 이름을 선택하세요.' : error.message || '압축 파일을 처리할 수 없습니다.');
				}
			}
		}));
	}
}
