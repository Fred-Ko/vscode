/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { VSBuffer } from '../../../../../../base/common/buffer.js';
import { parse } from '../../../../../../base/common/json.js';
import { URI } from '../../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { FileOperationError, FileOperationResult, type IFileService } from '../../../../../../platform/files/common/files.js';
import { requestedSession } from '../../../../../../platform/terminal/common/agentResume.js';
import { editSessionHook, manageSessionHook, sessionStartCommand } from '../../browser/agentSessionHooks.js';
import { getSessionForkCommand, isNewSession, launchSessionFork, sameSession } from '../../browser/terminalSessionFork.js';

suite('Terminal Agent Session', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const id = '62ed3981-8c0b-4076-979a-4a65d14fbc7d';
	const session = { provider: 'codex' as const, sessionId: id, cwd: '/work/directory with spaces', pid: 431 };
	const custom = { type: 'command', command: 'echo existing-user-hook' };

	for (const provider of ['claude', 'codex'] as const) {
		test(provider + ' only registers SessionStart, preserves existing hooks and is idempotent', () => {
			const initial = { theme: 'dark', hooks: { Stop: [{ hooks: [custom] }], SessionStart: [{ matcher: 'resume', hooks: [custom] }] } };
			const original = JSON.stringify(initial, undefined, 2);
			const added = editSessionHook(original, provider, 'install').text;
			assert.strictEqual(editSessionHook(added, provider, 'install').text, added);
			assert.strictEqual(editSessionHook(added, provider, 'status').installed, true);
			const data = JSON.parse(added);
			assert.deepStrictEqual(Object.keys(data.hooks), ['Stop', 'SessionStart']);
			assert.strictEqual(data.hooks.SessionStart.length, 2);
			assert.strictEqual(data.hooks.SessionStart[1].hooks[0].command, sessionStartCommand(provider));
			const removed = editSessionHook(added, provider, 'uninstall').text;
			assert.deepStrictEqual(JSON.parse(removed), initial);
			assert.strictEqual(editSessionHook(removed, provider, 'uninstall').text, removed);
		});

		test(provider + ' does not remove other commands in the same group or other events', () => {
			const owned = { type: 'command', command: sessionStartCommand(provider) };
			const group = { hooks: [custom, owned, custom] };
			const before = JSON.stringify({ hooks: { SessionStart: [group, { hooks: [owned] }], Stop: [group] } });
			const result = JSON.parse(editSessionHook(before, provider, 'uninstall').text);
			assert.deepStrictEqual(result.hooks, { SessionStart: [{ hooks: [custom, custom] }], Stop: [group] });
		});

		test(provider + ' handles empty configuration and retains unrelated comments and strings', () => {
			const before = '{\r\n  // keep this\r\n  "theme": "a b"\r\n}';
			const after = editSessionHook(before, provider, 'install');
			assert.ok(after.text.includes('// keep this'));
			assert.strictEqual(parse(after.text).theme, 'a b');
			const first = JSON.parse(editSessionHook('{}', provider, 'install').text);
			assert.deepStrictEqual(Object.keys(first.hooks), ['SessionStart']);
			assert.strictEqual(first.hooks.SessionStart[0].hooks.length, 1);
		});
	}

	test('malformed settings are never silently replaced', () => {
		for (const content of ['null', '[]', '{', '', '{"hooks":false}', '{"hooks":{},"hooks":{}}', '{"hooks":{"SessionStart":{}}}', '{"hooks":{"SessionStart":[{}]}}']) {
			assert.throws(() => editSessionHook(content, 'codex', 'install'));
		}
	});

	test('keeps the global disable switch and reports it', () => {
		const { text, disabled } = editSessionHook('{"disableAllHooks":true}', 'claude', 'install');
		assert.ok(disabled && JSON.parse(text).disableAllHooks);
	});

	test('uses the selected SSH resource, never creates on status, and checks for concurrent edits', async () => {
		const resource = URI.parse('vscode-remote://ssh-remote+example/home/me/.codex/hooks.json');
		let content: VSBuffer | undefined;
		const files = {
			async readFile(uri: URI) {
				assert.strictEqual(uri, resource);
				if (!content) {
					throw new FileOperationError('missing', FileOperationResult.FILE_NOT_FOUND);
				}
				return { value: content, etag: 'abc', mtime: 42 };
			},
			async createFile(uri: URI, data: VSBuffer, options: { overwrite: boolean }) {
				assert.strictEqual(uri, resource);
				assert.strictEqual(options.overwrite, false);
				content = data;
			},
			async writeFile(uri: URI, _data: VSBuffer, options: unknown) {
				assert.strictEqual(uri, resource);
				assert.deepStrictEqual(options, { etag: 'abc', mtime: 42 });
				throw new Error('concurrent edit');
			}
		} as unknown as IFileService;
		for (const action of ['status', 'uninstall'] as const) {
			assert.strictEqual((await manageSessionHook(files, resource, 'codex', action)).changed, false);
			assert.strictEqual(content, undefined);
		}
		assert.strictEqual((await manageSessionHook(files, resource, 'codex', 'install')).changed, true);
		assert.strictEqual((await manageSessionHook(files, resource, 'codex', 'install')).changed, false);
		await assert.rejects(manageSessionHook(files, resource, 'codex', 'uninstall'), /concurrent edit/);
	});

	test('uses native fork commands with validated session IDs only', () => {
		assert.strictEqual(getSessionForkCommand(session), `codex --no-daemon fork ${id}`);
		assert.strictEqual(getSessionForkCommand({ ...session, provider: 'claude' }), `claude --resume ${id} --fork-session`);
		assert.strictEqual(getSessionForkCommand(undefined), undefined);
		for (const sessionId of ['--last', id + ';whoami', id + '\n', '$USER', '']) {
			assert.strictEqual(getSessionForkCommand({ ...session, sessionId }), undefined);
		}
		assert.strictEqual(getSessionForkCommand({ ...session, cwd: 'relative' }), undefined);
	});

	test('two terminals may share an ID but a confirmed fork must have a new process and ID', () => {
		const second = { ...session, pid: 432 };
		assert.ok(!sameSession(session, second));
		assert.ok(!isNewSession(session, second));
		const fork = { ...second, sessionId: '887f8f67-d4ee-497f-8223-3df42aaef9f2' };
		assert.ok(isNewSession(session, fork));
		assert.ok(!isNewSession(session, { ...fork, provider: 'claude' }));
		assert.ok(!isNewSession(session, { ...fork, pid: session.pid }));
		assert.ok(!sameSession(session, { ...session, cwd: '/other' }));
	});

	test('waits for a new PTY before staging the command and submits without Ctrl+C', async () => {
		const calls: [string, boolean | undefined][] = [];
		let ready: () => void;
		const processReady = new Promise<void>(resolve => ready = resolve);
		const launch = launchSessionFork({
			processReady, isDisposed: false,
			async runCommand(command, execute) { calls.push([command, execute]); },
			async sendText(text, execute) { calls.push([text, execute]); }
		}, 'codex fork ' + id);
		await Promise.resolve();
		assert.strictEqual(calls.length, 0);
		ready!();
		await launch;
		assert.deepStrictEqual(calls, [['codex fork ' + id, false], ['', true]]);
	});

	test('does not submit a command if the split closes during shell initialization', async () => {
		const split = {
			processReady: Promise.resolve(), isDisposed: false,
			async runCommand() { split.isDisposed = true; },
			async sendText() { assert.fail('Unexpected terminal input'); }
		};
		await launchSessionFork(split, 'claude --resume ' + id + ' --fork-session');
		assert.ok(split.isDisposed);
	});

	test('only offers explicit resume UUIDs from the matching CLI for manual confirmation', () => {
		for (const command of ['codex resume ', 'cdx resume ', 'codex --yolo resume ', '/opt/bin/codex --no-daemon --yolo resume ']) {
			assert.strictEqual(requestedSession(session, command + id), id);
		}
		const pending = { provider: session.provider, pid: 712, resumeTarget: { sessionId: id, cwd: session.cwd } };
		assert.strictEqual(getSessionForkCommand(pending), undefined);
		assert.ok(!isNewSession(session, pending));
		assert.strictEqual(requestedSession({ ...session, provider: 'claude' }, 'claude -r ' + id), id);
		for (const line of ['codex resume --last', 'codex --remote x resume ' + id, 'codex --yolo resume ' + id + ' prompt', 'codex --yolo\nresume ' + id, 'claude -r ' + id, 'codex resume ' + id + ' | cat', 'echo ' + id, 'codex fork ' + id, undefined]) {
			assert.strictEqual(requestedSession(session, line), undefined);
		}
	});
});
