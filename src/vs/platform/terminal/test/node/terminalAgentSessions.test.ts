/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { existsSync } from 'fs';
import { isWindows } from '../../../../base/common/platform.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { foregroundAgent, TerminalAgentSessions } from '../../node/terminalAgentSessions.js';

suite('Terminal Agent Session PTY', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	const shell = { pid: 101, parent: 1, group: 101, foreground: 202, tty: 'pts/0', started: 'start', name: 'zsh' };
	const agent = { ...shell, pid: 202, parent: 101, group: 202, name: 'codex' };
	const hook = { ...shell, pid: 303, parent: 202, tty: '?', group: 303, name: 'node' };

	test('checks process ancestry even for detached hook runners and command aliases', () => {
		const wrapper = { ...agent, pid: 150, name: 'node' };
		const cli = { ...agent, parent: wrapper.pid };
		const table = new Map([shell, wrapper, cli, hook].map(p => [p.pid, p]));
		assert.strictEqual(foregroundAgent(table, shell.pid, hook.pid), cli);
		assert.strictEqual(foregroundAgent(table, shell.pid, cli.pid), cli);
	});

	test('ignores exited, nested, background, shared-server and wrong-terminal processes', () => {
		for (const other of [{ ...agent, group: 203 }, { ...agent, parent: 1 }, { ...agent, tty: 'pts/1' }, { ...agent, name: 'cat' }]) {
			const table = new Map([shell, other, hook].map(p => [p.pid, p]));
			assert.strictEqual(foregroundAgent(table, shell.pid, hook.pid), undefined);
		}
		const child = { ...agent, pid: 311, name: 'claude', parent: agent.pid };
		const table = new Map([shell, agent, child, { ...hook, parent: child.pid }].map(p => [p.pid, p]));
		assert.strictEqual(foregroundAgent(table, shell.pid, hook.pid), undefined);
		table.delete(agent.pid);
		assert.strictEqual(foregroundAgent(table, shell.pid, hook.pid), undefined);
	});

	test('one private socket per host, unique terminal IDs and independent lifetimes', async function () {
		if (isWindows) {
			this.skip();
		}
		const a = store.add(new TerminalAgentSessions(() => undefined));
		const b = store.add(new TerminalAgentSessions(() => undefined));
		const first: Record<string, string> = {};
		const second: Record<string, string> = {};
		a.attach(first);
		b.attach(second);
		assert.notStrictEqual(first.VSKODE_TERMINAL_ID, second.VSKODE_TERMINAL_ID);
		assert.strictEqual(first.VSKODE_AGENT_SOCKET, second.VSKODE_AGENT_SOCKET);
		a.dispose();
		assert.ok(existsSync(second.VSKODE_AGENT_SOCKET));
		assert.strictEqual(await b.current(), undefined);
		b.dispose();
		assert.ok(!existsSync(second.VSKODE_AGENT_SOCKET));
	});
});
