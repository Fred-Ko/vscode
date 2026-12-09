/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import 'mocha';
import * as assert from 'assert';
import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { commands, extensions, Uri, workspace } from 'vscode';
import { getIgnoreFileAddition, getIgnorePattern } from '../ignoreFile';

const exec = promisify(execFile);

suite('Explorer Git ignore patterns', () => {
	test('anchors literal paths, escapes glob characters and distinguishes folders', () => {
		const root = path.join(os.tmpdir(), 'repository');
		assert.deepStrictEqual([
			getIgnorePattern(root, path.join(root, '.agents'), true),
			getIgnorePattern(root, path.join(root, 'nested', 'file[1]*?.txt '), false),
			getIgnorePattern(root, root, true),
			getIgnorePattern(root, path.join(root, '..', 'outside'), false),
			getIgnorePattern(root, path.join(root, '.git', 'config'), false),
			getIgnorePattern(root, path.join(root, 'bad\nname'), false)
		], ['/.agents/', '/nested/file\\[1\\]\\*\\?.txt\\ ', undefined, undefined, undefined, undefined]);
	});

	test('preserves existing content, line endings and effective rules', () => {
		assert.deepStrictEqual([
			getIgnoreFileAddition('# keep\r\n/old/', ['/new/', '/new/'], '\r\n'),
			getIgnoreFileAddition('/new/\n', ['/new/'], '\n'),
			getIgnoreFileAddition('/new/\n!/new/\n', ['/new/'], '\n'),
			getIgnoreFileAddition('', ['/new/'], '\n')
		], ['\r\n/new/\r\n', '', '/new/\n', '/new/\n']);
	});
});

suite('Explorer Git ignore commands', () => {
	let directory: string;

	async function git(root: string, ...args: string[]): Promise<string> {
		const { stdout } = await exec('git', args, {
			cwd: root,
			env: { ...process.env, GIT_CONFIG_COUNT: '0' }
		});
		return stdout;
	}

	async function openRepository(root: string): Promise<void> {
		await git(root, 'init', '--initial-branch=main');
		await commands.executeCommand('git.openRepository', root);
	}

	suiteSetup(async () => {
		await extensions.getExtension('vscode.git')!.activate();
	});

	setup(async () => {
		directory = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'vscode-explorer-ignore-')));
		await openRepository(directory);
	});

	teardown(async () => {
		await commands.executeCommand('workbench.action.closeAllEditors');
		await fs.rm(directory, { recursive: true, force: true });
	});

	test('creates .gitignore for multiple selected folders without hiding them', async () => {
		const names = ['.agents', '.claude'];
		for (const name of names) {
			await fs.mkdir(path.join(directory, name));
			await fs.writeFile(path.join(directory, name, 'file.txt'), 'keep');
		}
		const uris = names.map(name => Uri.file(path.join(directory, name)));
		const excludeBefore = workspace.getConfiguration('files').get('exclude');
		await commands.executeCommand('git.addToGitIgnore', uris[0], uris);
		assert.deepStrictEqual({
			rules: await fs.readFile(path.join(directory, '.gitignore'), 'utf8'),
			ignored: (await git(directory, 'check-ignore', '.agents/file.txt', '.claude/file.txt')).trim().split('\n'),
			file: await fs.readFile(path.join(directory, '.agents', 'file.txt'), 'utf8'),
			excludes: workspace.getConfiguration('files').get('exclude')
		}, {
			rules: '/.agents/\n/.claude/\n',
			ignored: ['.agents/file.txt', '.claude/file.txt'],
			file: 'keep',
			excludes: excludeBefore
		});
	});

	test('appends to local exclude without changing .gitignore or adding duplicates', async () => {
		await fs.mkdir(path.join(directory, 'local'));
		const exclude = path.join(directory, '.git', 'info', 'exclude');
		await fs.writeFile(exclude, '# existing\r\n/old/');
		await fs.writeFile(path.join(directory, '.gitignore'), '# shared\n');
		const uri = Uri.file(path.join(directory, 'local'));
		await commands.executeCommand('git.addToGitExclude', uri);
		await commands.executeCommand('git.addToGitExclude', uri);
		assert.deepStrictEqual({
			local: await fs.readFile(exclude, 'utf8'),
			shared: await fs.readFile(path.join(directory, '.gitignore'), 'utf8'),
			ignored: (await git(directory, 'check-ignore', 'local/')).trim()
		}, { local: '# existing\r\n/old/\r\n/local/\r\n', shared: '# shared\n', ignored: 'local/' });
	});

	test('escapes literal special characters without ignoring other files', async () => {
		const name = '한글 [1].txt';
		await fs.writeFile(path.join(directory, name), 'literal');
		await fs.writeFile(path.join(directory, '한글 1.txt'), 'other');
		await commands.executeCommand('git.addToGitIgnore', Uri.file(path.join(directory, name)));
		assert.strictEqual((await git(directory, '-c', 'core.quotePath=false', 'ls-files', '--others', '--exclude-standard')).includes('한글 1.txt'), true);
		assert.strictEqual((await git(directory, '-c', 'core.quotePath=false', 'check-ignore', name)).trim(), name);
	});

	test('applies the previewed file and folder patterns to their selected destinations', async () => {
		await fs.mkdir(path.join(directory, 'packages', 'api', 'dist'), { recursive: true });
		await fs.mkdir(path.join(directory, 'packages', 'web', 'dist'), { recursive: true });
		const file = Uri.file(path.join(directory, 'packages', 'api', 'debug.log'));
		const folder = Uri.file(path.join(directory, 'packages', 'api', 'dist'));
		await fs.writeFile(file.fsPath, 'test');

		const candidates = await commands.executeCommand<{ scope: string; pattern: string }[]>('git.getExplorerIgnoreCandidates', folder);
		await commands.executeCommand('git.addToGitIgnore', folder, [folder], 'under');
		await commands.executeCommand('git.addToGitExclude', file, [file], 'anywhere');

		assert.deepStrictEqual({
			preview: candidates.map(candidate => candidate.pattern),
			shared: (await fs.readFile(path.join(directory, '.gitignore'), 'utf8')).trim(),
			local: (await fs.readFile(path.join(directory, '.git', 'info', 'exclude'), 'utf8')).trim().split('\n').at(-1),
			ignored: (await git(directory, 'check-ignore', 'packages/web/dist/artifact', 'debug.log')).trim().split('\n')
		}, {
			preview: ['/packages/api/dist/', '/packages/**/dist/', '**/dist/'],
			shared: '/packages/**/dist/',
			local: '**/debug.log',
			ignored: ['packages/web/dist/artifact', 'debug.log']
		});
	});

	test('uses the common Git directory for a linked worktree', async () => {
		await git(directory, '-c', 'user.name=Ignore Tester', '-c', 'user.email=ignore@example.com', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', 'commit', '--allow-empty', '-m', 'initial');
		const worktree = path.join(directory, 'linked');
		await git(directory, 'worktree', 'add', '-b', 'linked', worktree);
		await commands.executeCommand('git.openRepository', worktree);
		await fs.mkdir(path.join(worktree, '.agents'));
		await commands.executeCommand('git.addToGitExclude', Uri.file(path.join(worktree, '.agents')));
		assert.deepStrictEqual({
			commonExclude: (await fs.readFile(path.join(directory, '.git', 'info', 'exclude'), 'utf8')).includes('/.agents/'),
			ignored: (await git(worktree, 'check-ignore', '.agents/')).trim(),
			gitFile: (await fs.stat(path.join(worktree, '.git'))).isFile()
		}, { commonExclude: true, ignored: '.agents/', gitFile: true });
	});

	test('groups selections by repository and keeps tracked files tracked', async () => {
		const nested = path.join(directory, 'nested');
		await fs.mkdir(nested);
		await openRepository(nested);
		const first = path.join(directory, 'tracked.txt');
		const second = path.join(nested, 'local.txt');
		await fs.writeFile(first, 'tracked');
		await fs.writeFile(second, 'local');
		await git(directory, 'add', 'tracked.txt');
		const uris = [Uri.file(first), Uri.file(second)];
		await commands.executeCommand('git.addToGitExclude', uris[0], uris);
		assert.deepStrictEqual({
			parent: (await fs.readFile(path.join(directory, '.git', 'info', 'exclude'), 'utf8')).split('\n').filter(line => line.startsWith('/')),
			nested: (await fs.readFile(path.join(nested, '.git', 'info', 'exclude'), 'utf8')).split('\n').filter(line => line.startsWith('/')),
			tracked: (await git(directory, 'ls-files', '--', 'tracked.txt')).trim()
		}, { parent: ['/tracked.txt'], nested: ['/local.txt'], tracked: 'tracked.txt' });
	});
});
