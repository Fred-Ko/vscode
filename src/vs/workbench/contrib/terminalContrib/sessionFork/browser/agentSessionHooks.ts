/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { VSBuffer } from '../../../../../base/common/buffer.js';
import { findNodeAtLocation, type Node, type ParseError, parseTree } from '../../../../../base/common/json.js';
import { applyEdits, setProperty } from '../../../../../base/common/jsonEdit.js';
import type { URI } from '../../../../../base/common/uri.js';
import { localize } from '../../../../../nls.js';
import { FileOperationResult, type IFileContent, type IFileService, toFileOperationResult } from '../../../../../platform/files/common/files.js';
import type { ITerminalAgentSession } from '../../../../../platform/terminal/common/terminal.js';

type AgentProvider = ITerminalAgentSession['provider'];
type HookAction = 'install' | 'uninstall' | 'status';

export const agentNames = { codex: 'Codex', claude: 'Claude Code' } as const;

// The hook definition is part of Codex's trust hash. Keep it independent of release paths and
// never interpolate event data into shell commands. Only these fields leave the hook process.
export function sessionStartCommand(provider: AgentProvider): string {
	const script = [
		'const e=process.env;',
		'try {',
		'const x=JSON.parse(require("fs").readFileSync(0,"utf8"));',
		'if(x.hook_event_name!=="SessionStart"||x.agent_id||x.agent_type||!x.session_id)process.exit(0);',
		'const s=require("net").connect(e.VSKODE_AGENT_SOCKET);',
		's.on("error",()=>s.destroy()).setTimeout(2500,()=>s.destroy());',
		`s.write(JSON.stringify({terminal:e.VSKODE_TERMINAL_ID,provider:"${provider}",pid:process.pid,sessionId:x.session_id,cwd:x.cwd})+"\\n");`,
		's.resume();',
		'} catch {}'
	].join(' ');
	return `if [ -n "\${VSKODE_TERMINAL_ID:-}" ] && [ -S "\${VSKODE_AGENT_SOCKET:-}" ] && [ -x "\${VSKODE_AGENT_NODE:-}" ]; then ELECTRON_RUN_AS_NODE=1 "$VSKODE_AGENT_NODE" -e '${script}' 2>/dev/null || :; fi # vskode-session-start-${provider}-v1`;
}

function member(node: Node | undefined, key: string): Node | undefined {
	if (!node) {
		return undefined;
	}
	if (node.type !== 'object' || (node.children ?? []).filter(item => item.children?.[0].value === key).length > 1) {
		throw new Error(localize('invalidAgentConfig', "설정 파일의 구조가 잘못되었거나 중복 키가 있습니다."));
	}
	return findNodeAtLocation(node, [key]);
}

/** Edit individual JSON nodes so comments, other events and user commands are not serialized again. */
export function editSessionHook(text: string, provider: AgentProvider, action: HookAction): { text: string; installed: boolean; disabled: boolean } {
	const command = sessionStartCommand(provider);
	const errors: ParseError[] = [];
	const root = parseTree(text, errors);
	if (!root || root.type !== 'object' || errors.length) {
		throw new Error(localize('malformedAgentConfig', "설정 파일을 해석할 수 없어 변경하지 않았습니다."));
	}
	const disabled = provider === 'claude' && member(root, 'disableAllHooks')?.value === true;
	const events = member(root, 'hooks');
	const start = member(events, 'SessionStart');
	if (start && start.type !== 'array') {
		throw new Error(localize('malformedSessionStart', "SessionStart 설정이 배열이 아닙니다."));
	}

	const path = ['hooks', 'SessionStart'];
	const indent = /\n( +|\t+)"/.exec(text)?.[1] ?? '  ';
	const format = { tabSize: indent.length, insertSpaces: !indent.includes('\t'), eol: text.includes('\r\n') ? '\r\n' : '\n' };
	const edit = (keys: (string | number)[], value: unknown) => {
		text = applyEdits(text, setProperty(text, keys, value, format));
	};
	let installed = false;
	const groups = start?.children ?? [];
	for (let i = groups.length - 1; i >= 0; i--) {
		const list = member(groups[i], 'hooks');
		if (list?.type !== 'array') {
			throw new Error(localize('invalidHookGroup', "기존 SessionStart 훅 목록을 확인하세요."));
		}
		const hooks = list.children ?? [];
		let remaining = hooks.length;
		for (let j = hooks.length - 1; j >= 0; j--) {
			if (member(hooks[j], 'type')?.value === 'command' && member(hooks[j], 'command')?.value === command) {
				installed = true;
				if (action === 'uninstall') {
					if (--remaining === 0) {
						edit([...path, i], undefined);
					} else {
						edit([...path, i, 'hooks', j], undefined);
					}
				}
			}
		}
	}
	if (action === 'install' && !installed) {
		const group = { matcher: '^(startup|resume|fork|clear)$', hooks: [{ type: 'command', command }] };
		if (start) {
			edit([...path, -1], group);
		} else {
			edit(path, [group]);
		}
	}
	return { text, installed, disabled };
}

export async function manageSessionHook(files: IFileService, resource: URI, provider: AgentProvider, action: HookAction) {
	let current: IFileContent | undefined;
	try {
		current = await files.readFile(resource);
	} catch (error) {
		if (toFileOperationResult(error) !== FileOperationResult.FILE_NOT_FOUND) {
			throw error;
		}
	}
	const original = current ? current.value.toString() : '{}\n';
	const result = editSessionHook(original, provider, action);
	if (result.text !== original) {
		const data = VSBuffer.fromString(result.text);
		if (current) {
			await files.writeFile(resource, data, { mtime: current.mtime, etag: current.etag });
		} else {
			await files.createFile(resource, data, { overwrite: false });
		}
	}
	return { installed: action === 'status' ? result.installed : action === 'install', disabled: result.disabled, changed: result.text !== original };
}
