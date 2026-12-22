/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { isUUID } from '../../../base/common/uuid.js';
import type { IShellLaunchConfig, ITerminalAgentProcess } from './terminal.js';

type AgentLaunch = Pick<IShellLaunchConfig, 'name' | 'env' | 'executable' | 'args'>;

/** Agent History 0.5 launched the CLI with an exact argv and a short label. 0.6 also supplies
 * per-terminal metadata. A label alone is never a source of an ID. Do not inherit parent IDs.
 */
export function agentHistoryResume({ name, env, executable, args }: AgentLaunch) {
	if (!executable?.startsWith('/') || /[\0\r\n]/.test(executable) || !Array.isArray(args) || args.length !== 2) {
		return undefined;
	}
	const provider = executable.slice(executable.lastIndexOf('/') + 1);
	const id = args[1];
	if ((provider !== 'codex' && provider !== 'claude') || typeof id !== 'string' || !isUUID(id) ||
		args[0] !== (provider === 'codex' ? 'resume' : '--resume')) {
		return undefined;
	}
	if (env?.VSKODE_AGENT_SOURCE !== undefined || env?.VSKODE_AGENT_PROVIDER !== undefined || env?.VSKODE_AGENT_SESSION_ID !== undefined) {
		if (env.VSKODE_AGENT_SOURCE !== 'agent-history' || env.VSKODE_AGENT_PROVIDER !== provider ||
			typeof env.VSKODE_AGENT_SESSION_ID !== 'string' || env.VSKODE_AGENT_SESSION_ID.toLowerCase() !== id.toLowerCase()) {
			return undefined;
		}
	} else if (name !== `${provider} · ${id.slice(-8)}`) {
		return undefined;
	}
	return { provider, sessionId: id.toLowerCase(), executable } as const;
}

/** Accept only a literal resume command and UUID. Never forward executable names, options or prompts. */
export function requestedSession(agent: ITerminalAgentProcess, command: string | undefined): string | undefined {
	const pattern = agent.provider === 'codex'
		? /^(?:(?:\/[^\s]+\/)?codex|cdx)(?:[ \t]+(?:--no-daemon|--yolo|--no-alt-screen))*[ \t]+resume[ \t]+(\S+)$/
		: /^(?:\/[^\s]+\/)?claude[ \t]+(?:--resume|-r)[ \t]+(\S+)$/;
	const requested = pattern.exec(command?.trim() ?? '')?.[1];
	return requested && isUUID(requested) ? requested : undefined;
}
