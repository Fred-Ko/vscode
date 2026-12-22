/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { execFile } from 'child_process';
import { randomUUID } from 'crypto';
import { mkdtempSync, promises as fs, rmdirSync, unlinkSync } from 'fs';
import { createServer, type Socket } from 'net';
import { basename, isAbsolute, join } from 'path';
import { promisify } from 'util';
import type { IDisposable } from '../../../base/common/lifecycle.js';
import { isUUID } from '../../../base/common/uuid.js';
import { requestedSession } from '../common/agentResume.js';
import type { IShellLaunchConfig, ITerminalAgentProcess, ITerminalAgentSession } from '../common/terminal.js';

const execute = promisify(execFile);

interface ProcessInfo {
	pid: number;
	parent: number;
	group: number;
	foreground: number;
	tty: string;
	started: string;
	name: string;
}

type Registration = ITerminalAgentSession & { started: string };
type LaunchSession = Pick<ITerminalAgentSession, 'provider' | 'sessionId' | 'cwd'>;

/** Only accept explicit per-terminal metadata matching Agent History's direct resume invocation.
 * A shell, a new conversation or a fork must never inherit the parent's session.
 */
export function agentHistorySession(launch: Pick<IShellLaunchConfig, 'env' | 'executable' | 'args'>, cwd: string): LaunchSession | undefined {
	const { env, executable, args } = launch;
	if (env?.VSKODE_AGENT_SOURCE !== 'agent-history' || !executable || !Array.isArray(args) || args.length !== 2) {
		return undefined;
	}
	const provider = env.VSKODE_AGENT_PROVIDER;
	const id = env.VSKODE_AGENT_SESSION_ID;
	if ((provider !== 'codex' && provider !== 'claude') || basename(executable) !== provider ||
		typeof id !== 'string' || !isUUID(id) || !isAbsolute(cwd) || /[\0\r\n]/.test(cwd) ||
		args[0] !== (provider === 'codex' ? 'resume' : '--resume') || args[1]?.toLowerCase() !== id.toLowerCase()) {
		return undefined;
	}
	return { provider, sessionId: id.toLowerCase(), cwd };
}

/** The process tree must not include arguments or environment variables. */
async function processes(): Promise<Map<number, ProcessInfo>> {
	const result = new Map<number, ProcessInfo>();
	const { stdout } = await execute('/bin/ps', ['-xww', '-o', 'pid=,ppid=,pgid=,tpgid=,tty=,lstart=,comm='], {
		env: { LC_ALL: 'C' }, maxBuffer: 4 * 1024 * 1024, timeout: 2000
	});
	for (const line of stdout.split('\n')) {
		const match = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(-?\d+)\s+(\S+)\s+(\w+\s+\w+\s+\d+\s+[\d:]+\s+\d+)\s+(.+)$/.exec(line);
		if (match) {
			const [, pid, parent, group, foreground, tty, started, command] = match;
			result.set(+pid, { pid: +pid, parent: +parent, group: +group, foreground: +foreground, tty, started, name: basename(command) });
		}
	}
	return result;
}

/** Select the outer foreground CLI, never an agent launched inside another agent or a shared daemon. */
export function foregroundAgent(table: ReadonlyMap<number, ProcessInfo>, shellPid: number, childPid: number): ProcessInfo | undefined {
	const shell = table.get(shellPid);
	if (!shell || shell.foreground <= 0 || shell.tty.startsWith('?')) {
		return undefined;
	}
	let agent: ProcessInfo | undefined;
	let child = table.get(childPid);
	for (let depth = 0; depth < 64 && child; depth++) {
		if (child.name === 'claude' || child.name === 'codex') {
			if (agent || child.tty !== shell.tty || child.group !== shell.foreground) {
				return undefined;
			}
			agent = child;
		}
		if (child.pid === shellPid) {
			return agent;
		}
		child = table.get(child.parent);
	}
	return undefined;
}

/** Codex can defer SessionStart until the first prompt. Only accept files held by this exact CLI. */
async function codexFiles(pid: number): Promise<{ sessionId?: string; cwd: string } | undefined> {
	let files: string[];
	let cwd: string | undefined;
	if (process.platform === 'darwin') {
		const { stdout } = await execute('/usr/sbin/lsof', ['-nP', '-a', '-p', String(pid), '-Fn'], { timeout: 2000 });
		files = stdout.split('\n').filter(line => line.startsWith('n/')).map(line => line.slice(1));
		cwd = /(?:^|\n)fcwd\nn([^\n]+)/.exec(stdout)?.[1];
	} else {
		const dir = `/proc/${pid}/fd`;
		cwd = await fs.readlink(`/proc/${pid}/cwd`);
		files = await Promise.all((await fs.readdir(dir)).map(fd => fs.readlink(join(dir, fd)).catch(() => '')));
	}
	const ids = new Set<string>();
	for (const file of files) {
		const id = /\/thread-writer-locks\/([\da-f-]+)\.lock$/i.exec(file)?.[1];
		if (id && isUUID(id)) {
			ids.add(id);
		}
	}
	return cwd ? { sessionId: ids.size === 1 ? [...ids][0] : undefined, cwd } : undefined;
}

/** Only when a user requests a fork and the foreground Codex has no live binding.
 * Powerlevel10k can omit command detection, and a locked resume has no SessionStart.
 * Inspect just this process, never log its arguments or send them to the renderer.
 */
async function explicitResume(pid: number): Promise<string | undefined> {
	const { stdout } = await execute('/bin/ps', ['-ww', '-p', String(pid), '-o', 'command='], {
		env: { LC_ALL: 'C' }, maxBuffer: 2048, timeout: 1500
	});
	return requestedSession({ provider: 'codex', pid }, stdout);
}

interface HookMessage {
	terminal: string;
	provider: ITerminalAgentSession['provider'];
	sessionId: string;
	cwd: string;
	pid: number;
}

function validMessage(value: HookMessage): boolean {
	return !!value && typeof value.terminal === 'string' && isUUID(value.terminal) &&
		(value.provider === 'codex' || value.provider === 'claude') &&
		typeof value.sessionId === 'string' && isUUID(value.sessionId) && Number.isSafeInteger(value.pid) && value.pid > 1 &&
		typeof value.cwd === 'string' && isAbsolute(value.cwd) && !/[\0\r\n]/.test(value.cwd);
}

// A single private, host-local socket serves all terminals. A remote PTY runs this same code on the SSH host.
const terminals = new Map<string, TerminalAgentSessions>();
let listener: { path: string; close(): void } | undefined;

function accept(socket: Socket): void {
	let buffer = '';
	socket.setTimeout(3000, () => socket.destroy());
	socket.on('error', () => socket.destroy());
	socket.setEncoding('utf8');
	socket.on('data', chunk => {
		buffer += chunk;
		if (buffer.length > 8192) {
			socket.destroy();
			return;
		}
		if (!buffer.includes('\n')) {
			return;
		}
		socket.pause();
		try {
			const message: HookMessage = JSON.parse(buffer);
			const terminal = validMessage(message) && terminals.get(message.terminal);
			if (terminal) {
				// Keep the sender alive until the process tree has been checked.
				void terminal.acceptStart(message).catch(() => undefined).finally(() => socket.end());
				return;
			}
		} catch {
			// Ignore malformed or unrelated traffic.
		}
		socket.end();
	});
}

function listen() {
	const dir = mkdtempSync('/tmp/vskode-agent-');
	const path = join(dir, 'start.sock');
	const server = createServer(accept);
	const cleanup = () => {
		try { unlinkSync(path); } catch { /* The server normally removes its own socket. */ }
		try { rmdirSync(dir); } catch { /* Already removed */ }
	};
	process.once('exit', cleanup);
	const close = () => {
		server.close(() => {
			process.off('exit', cleanup);
			cleanup();
		});
	};
	server.on('error', () => {
		if (listener?.path === path) {
			listener = undefined;
			close();
		}
	});
	server.listen(path);
	server.unref();
	return { path, close };
}

export class TerminalAgentSessions implements IDisposable {
	private readonly id = randomUUID();
	private readonly sessions = new Map<number, Registration>();

	constructor(
		private readonly shellPid: () => number | undefined,
		private initialSession?: LaunchSession
	) { }

	attach(env: Record<string, string | undefined>): void {
		try {
			listener ??= listen();
			terminals.set(this.id, this);
			env.VSKODE_TERMINAL_ID = this.id;
			env.VSKODE_AGENT_SOCKET = listener.path;
			env.VSKODE_AGENT_NODE = process.execPath;
		} catch {
			// An unavailable IPC directory must not prevent starting a terminal.
		}
	}

	async acceptStart(message: HookMessage): Promise<void> {
		const table = await processes();
		const agent = foregroundAgent(table, this.shellPid() ?? 0, message.pid);
		if (agent?.name !== message.provider || terminals.get(this.id) !== this) {
			return;
		}
		this.prune(table);
		if (agent.pid === this.shellPid()) {
			this.initialSession = undefined;
		}
		this.sessions.set(agent.pid, { provider: message.provider, pid: agent.pid, started: agent.started, sessionId: message.sessionId, cwd: message.cwd });
	}

	private prune(table: ReadonlyMap<number, ProcessInfo>): void {
		for (const [key, record] of this.sessions) {
			if (table.get(key)?.started !== record.started) {
				this.sessions.delete(key);
			}
		}
	}

	async current(includeResumeTarget = false): Promise<ITerminalAgentSession | ITerminalAgentProcess | undefined> {
		const pid = this.shellPid();
		if (!pid) {
			return undefined;
		}
		const table = await processes();
		this.prune(table);
		const candidates = [...table.values()].filter(p => (p.name === 'codex' || p.name === 'claude') && foregroundAgent(table, pid, p.pid) === p);
		if (candidates.length !== 1) {
			return undefined;
		}
		const agent = candidates[0];
		// Bind only to the original PTY process, never to another CLI started below it.
		const initial = agent.pid === pid && this.initialSession?.provider === agent.name ? this.initialSession : undefined;
		const record = this.sessions.get(agent.pid);
		if (agent.name === 'codex') {
			const held = await codexFiles(agent.pid).catch(() => undefined);
			if (held?.sessionId) {
				this.initialSession = undefined;
				return { provider: 'codex', pid: agent.pid, sessionId: held.sessionId, cwd: held.sessionId === record?.sessionId ? record.cwd : held.cwd };
			}
			if (includeResumeTarget && held && !record && !initial) {
				const id = await explicitResume(agent.pid).catch(() => undefined);
				if (id) {
					return { provider: 'codex', pid: agent.pid, resumeTarget: { sessionId: id, cwd: held.cwd } };
				}
			}
		}
		if (record?.provider === agent.name) {
			return { provider: record.provider, pid: agent.pid, sessionId: record.sessionId, cwd: record.cwd };
		}
		if (initial && this.initialSession === initial) {
			return { ...initial, pid: agent.pid, fromAgentHistory: true };
		}
		return { provider: agent.name === 'codex' ? 'codex' : 'claude', pid: agent.pid };
	}

	dispose(): void {
		this.initialSession = undefined;
		this.sessions.clear();
		if (terminals.delete(this.id) && terminals.size === 0) {
			listener?.close();
			listener = undefined;
		}
	}
}
