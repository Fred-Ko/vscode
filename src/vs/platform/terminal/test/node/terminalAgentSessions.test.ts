/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { existsSync } from 'fs';
import { isWindows } from '../../../../base/common/platform.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { agentHistorySession, foregroundAgent, TerminalAgentSessions } from '../../node/terminalAgentSessions.js';

suite('Terminal Agent Session PTY', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	const id = '62ed3981-8c0b-4076-979a-4a65d14fbc7d';
	const cwd = '/work/project with spaces';
	for (const provider of ['codex', 'claude'] as const) {
		const env = { VSKODE_AGENT_SOURCE: 'agent-history', VSKODE_AGENT_PROVIDER: provider, VSKODE_AGENT_SESSION_ID: id };
		const launch = { executable: '/bin/' + provider, args: [provider === 'codex' ? 'resume' : '--resume', id], env };

		test(provider + ' accepts the exact per-terminal Agent History resume target', () => {
			assert.deepStrictEqual(agentHistorySession(launch, cwd), { provider, sessionId: id, cwd });
			assert.deepStrictEqual(agentHistorySession({ ...launch, env: { ...env, VSKODE_AGENT_SESSION_ID: id.toUpperCase() } }, cwd), { provider, sessionId: id, cwd });
		});

		test(provider + ' accepts an older Agent History terminal only with the complete matching resume argv', () => {
			const legacy = { ...launch, env: undefined, name: `${provider} · ${id.slice(-8)}` };
			assert.deepStrictEqual(agentHistorySession(legacy, cwd), { provider, sessionId: id, cwd });
			assert.strictEqual(agentHistorySession({ ...legacy, args: undefined }, cwd), undefined);
			assert.strictEqual(agentHistorySession({ ...legacy, args: ['fork', id] }, cwd), undefined);
			assert.strictEqual(agentHistorySession({ ...legacy, name: provider + ' · 00000000' }, cwd), undefined);
			assert.strictEqual(agentHistorySession({ ...legacy, env: { ...env, VSKODE_AGENT_SESSION_ID: null } }, cwd), undefined);
		});

		test(provider + ' rejects mismatched, inherited or missing metadata', () => {
			for (const change of [
				{ VSKODE_AGENT_SOURCE: 'external' },
				{ VSKODE_AGENT_PROVIDER: 'unknown' },
				{ VSKODE_AGENT_SESSION_ID: null },
				{ VSKODE_AGENT_SESSION_ID: id + '; echo test' },
				{ VSKODE_AGENT_SESSION_ID: '06266daf-d45e-48fd-a7c2-a7c2ff18ab1c' }
			]) {
				assert.strictEqual(agentHistorySession({ ...launch, env: { ...env, ...change } }, cwd), undefined);
			}
			assert.strictEqual(agentHistorySession({ ...launch, env: undefined }, cwd), undefined);
			assert.strictEqual(agentHistorySession({ ...launch, executable: '/bin/zsh' }, cwd), undefined);
			assert.strictEqual(agentHistorySession(launch, 'relative'), undefined);
		});

		test(provider + ' never assigns the parent ID to a fork, new chat or handoff', () => {
			for (const args of [[], ['fork', id], ['--resume', id, '--fork-session'], ['handoff'], ['resume', '--last'], 'resume ' + id]) {
				assert.strictEqual(agentHistorySession({ ...launch, args }, cwd), undefined);
			}
		});
	}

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
