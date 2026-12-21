/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { isUUID } from '../../../base/common/uuid.js';
import type { ITerminalAgentProcess } from './terminal.js';

/** Accept only a literal resume command and UUID. Never forward executable names, options or prompts. */
export function requestedSession(agent: ITerminalAgentProcess, command: string | undefined): string | undefined {
	const pattern = agent.provider === 'codex'
		? /^(?:(?:\/[^\s]+\/)?codex|cdx)(?:[ \t]+(?:--no-daemon|--yolo|--no-alt-screen))*[ \t]+resume[ \t]+(\S+)$/
		: /^claude[ \t]+(?:--resume|-r)[ \t]+(\S+)$/;
	const requested = pattern.exec(command?.trim() ?? '')?.[1];
	return requested && isUUID(requested) ? requested : undefined;
}
