/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

const sessionId = '([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})';
const codexStatus = new RegExp(`^\\s*(?:GPT|o[1-9])[^·\\n]*?\\s+·\\s+${sessionId}(?=\\s+·|\\s*$)`, 'gi');
const claudeStatus = new RegExp(`(?:^|\\s)sid:${sessionId}(?=\\s|$)`, 'gi');

export function getSessionForkCommand(commandLine: string | undefined, statusLines: readonly string[]): string | undefined {
	const executable = commandLine?.trim().split(/\s/, 1)[0].split(/[\\/]/).at(-1);
	// Restored terminals and shell aliases may not expose the CLI executable.
	const codexFooter = statusLines.some((line, index) =>
		/^\s*GPT[^·]*·/.test(line) && /for agents.*for shortcuts/i.test(statusLines[index + 1] ?? ''));
	const claudeFooter = statusLines.some((line, index) =>
		/^\s*ctx:\s*\d.*\ssid:/i.test(line) &&
		(/\[(?:Opus|Sonnet|Haiku)\b[^\]]*\]\s*$/i.test(statusLines[index - 1] ?? '') ||
			/shift\+tab to cycle/i.test(statusLines[index + 1] ?? '')));
	const isCodex = executable === 'codex' || executable === 'cdx' || codexFooter;
	const isClaude = executable === 'claude' || claudeFooter;
	if (isCodex === isClaude) {
		return undefined;
	}

	const pattern = isCodex ? codexStatus : claudeStatus;
	const ids = new Set<string>();
	for (const line of statusLines) {
		for (const match of line.matchAll(pattern)) {
			ids.add(match[1].toLowerCase());
		}
	}
	if (ids.size !== 1) {
		return undefined;
	}

	const [id] = ids;
	return isCodex ? `codex fork ${id}` : `claude --resume ${id} --fork-session`;
}
