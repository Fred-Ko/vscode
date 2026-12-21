/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { isUUID } from '../../../../../base/common/uuid.js';
import type { ITerminalAgentProcess, ITerminalAgentSession } from '../../../../../platform/terminal/common/terminal.js';
import type { ITerminalInstance } from '../../../terminal/browser/terminal.js';

/** Only insert a checked, literal UUID into a new terminal. Older remote servers can return a shell type. */
export function getSessionForkCommand(session: ITerminalAgentSession | ITerminalAgentProcess | undefined): string | undefined {
	if (!session || typeof session !== 'object' || !('sessionId' in session) || typeof session.sessionId !== 'string' || !isUUID(session.sessionId) ||
		!Number.isSafeInteger(session.pid) || session.pid <= 1 || typeof session.cwd !== 'string' || !session.cwd.startsWith('/') || /[\0\r\n]/.test(session.cwd)) {
		return undefined;
	}
	switch (session.provider) {
		case 'codex': return `codex --no-daemon fork ${session.sessionId}`;
		case 'claude': return `claude --resume ${session.sessionId} --fork-session`;
		default: return undefined;
	}
}

export function sameSession(a: ITerminalAgentSession, b: ITerminalAgentSession | undefined): boolean {
	return !!b && a.pid === b.pid && a.provider === b.provider && a.sessionId === b.sessionId && a.cwd === b.cwd;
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
