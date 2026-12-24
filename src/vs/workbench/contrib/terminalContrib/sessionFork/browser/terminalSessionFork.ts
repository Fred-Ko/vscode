/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { isUUID } from '../../../../../base/common/uuid.js';
import { agentHistoryResume, requestedSession } from '../../../../../platform/terminal/common/agentResume.js';
import { TerminalCapability } from '../../../../../platform/terminal/common/capabilities/capabilities.js';
import type { IShellLaunchConfig, ITerminalAgentProcess, ITerminalAgentSession } from '../../../../../platform/terminal/common/terminal.js';
import type { ITerminalInstance } from '../../../terminal/browser/terminal.js';

type ForkSource = Pick<ITerminalInstance, 'getAgentSession' | 'getInitialCwd' | 'getSpeculativeCwd' | 'capabilities' | 'shellLaunchConfig' | 'processId' | 'isDisposed' | 'exitCode'>;

type ForkTarget = ITerminalAgentSession | { provider: 'codex'; pid: number; cwd: string; picker: true };

export async function resolveForkSession(source: ForkSource): Promise<ITerminalAgentSession | undefined> {
	const target = await resolveForkTarget(source);
	return target && 'sessionId' in target ? target : undefined;
}

/** A remote PTY may not have the launch metadata after a reconnect. Resolve the same
 * terminal in both places and prefer its live session over the original resume request.
 */
export async function resolveForkTarget(source: ForkSource): Promise<ForkTarget | undefined> {
	const result = await source.getAgentSession(true);
	if (source.isDisposed || source.exitCode !== undefined) {
		return undefined;
	}
	if (result && typeof result === 'object' && 'sessionId' in result) {
		return result;
	}
	const agent = result && typeof result === 'object' ? result : undefined;
	const direct = agentHistoryResume(source.shellLaunchConfig);
	const pid = agent?.pid ?? source.processId;
	if (direct && pid) {
		if (agent && agent.provider !== direct.provider) {
			return undefined;
		}
		// A wrapper's child must independently report the same resume UUID.
		if (agent?.resumeTarget ? agent.resumeTarget.sessionId.toLowerCase() !== direct.sessionId : pid !== source.processId) {
			return undefined;
		}
		const cwd = source.shellLaunchConfig.cwd;
		return {
			provider: direct.provider, sessionId: direct.sessionId, pid, fromAgentHistory: true,
			cwd: agent?.resumeTarget?.cwd || (typeof cwd === 'string' ? cwd : cwd?.path) || await source.getInitialCwd()
		};
	}
	if (!agent) {
		return undefined;
	}
	const sessionId = agent.resumeTarget?.sessionId ?? requestedSession(agent, source.capabilities.get(TerminalCapability.CommandDetection)?.executingCommand);
	if (!sessionId) {
		// A shared Codex daemon owns the hooks and writer locks. Never infer a UUID
		// from another process or use --last, even if there is only one recent thread.
		if (agent.provider !== 'codex' || agent.resumeTarget || !Number.isSafeInteger(agent.pid) || agent.pid <= 1) {
			return undefined;
		}
		const cwd = agent.forkPickerCwd || await source.getSpeculativeCwd() || await source.getInitialCwd();
		return cwd?.startsWith('/') && !/[\0\r\n]/.test(cwd) ? { provider: 'codex', pid: agent.pid, cwd, picker: true } : undefined;
	}
	const cwd = agent.resumeTarget?.cwd || await source.getSpeculativeCwd() || await source.getInitialCwd();
	return { provider: agent.provider, pid: agent.pid, sessionId, cwd };
}

/** Use the same CLI binary as Agent History. Never copy the parent's resume args or environment. */
export function directForkLaunch(launch: IShellLaunchConfig, session: ITerminalAgentSession): IShellLaunchConfig | undefined {
	const original = agentHistoryResume(launch);
	const args = forkArguments(session);
	if (!original || original.provider !== session.provider || !args) {
		return undefined;
	}
	return { executable: original.executable, args };
}

/** Only use a checked, literal UUID. Older remote servers can return a shell type. */
function forkArguments(session: ITerminalAgentSession | ITerminalAgentProcess | undefined): string[] | undefined {
	if (!session || typeof session !== 'object' || !('sessionId' in session) || typeof session.sessionId !== 'string' || !isUUID(session.sessionId) ||
		!Number.isSafeInteger(session.pid) || session.pid <= 1 || typeof session.cwd !== 'string' || !session.cwd.startsWith('/') || /[\0\r\n]/.test(session.cwd)) {
		return undefined;
	}
	switch (session.provider) {
		case 'codex': return ['fork', session.sessionId];
		case 'claude': return ['--resume', session.sessionId, '--fork-session'];
		default: return undefined;
	}
}

export function getSessionForkCommand(session: ITerminalAgentSession | ITerminalAgentProcess | undefined): string | undefined {
	const args = forkArguments(session);
	return session && args ? [session.provider, ...args].join(' ') : undefined;
}

export function sameSession(a: ForkTarget, b: ForkTarget | undefined): boolean {
	return !!b && a.pid === b.pid && a.provider === b.provider && a.cwd === b.cwd &&
		('picker' in a ? 'picker' in b : 'sessionId' in b && a.sessionId === b.sessionId);
}

export function isNewSession(source: ITerminalAgentSession, child: ITerminalAgentSession | ITerminalAgentProcess | undefined): boolean {
	return !!child && !!getSessionForkCommand(child) && 'sessionId' in child && child.provider === source.provider &&
		child.sessionId.toLowerCase() !== source.sessionId.toLowerCase() && child.pid !== source.pid;
}

/** runCommand(..., true) may send Ctrl+C when detection times out, terminating a shell that is still starting.
 * Wait for the PTY, let the shell integration stage a bracketed paste, then submit it without resetting input.
 */
export async function launchSessionFork(split: Pick<ITerminalInstance, 'processReady' | 'isDisposed' | 'runCommand' | 'sendText'>, command: string): Promise<void> {
	await split.processReady;
	if (!split.isDisposed) {
		await split.runCommand(command, false);
		if (!split.isDisposed) {
			await split.sendText('', true);
		}
	}
}
