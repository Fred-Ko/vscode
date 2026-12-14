/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { KeyCode, KeyMod } from '../../../../../base/common/keyCodes.js';
import { localize, localize2 } from '../../../../../nls.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { KeybindingWeight } from '../../../../../platform/keybinding/common/keybindingsRegistry.js';
import { TerminalCapability } from '../../../../../platform/terminal/common/capabilities/capabilities.js';
import { TerminalLocation } from '../../../../../platform/terminal/common/terminal.js';
import { IViewDescriptorService, ViewContainerLocation } from '../../../../common/views.js';
import { IWorkbenchLayoutService, isHorizontal } from '../../../../services/layout/browser/layoutService.js';
import { registerActiveInstanceAction } from '../../../terminal/browser/terminalActions.js';
import { TERMINAL_VIEW_ID, TerminalCommandId } from '../../../terminal/common/terminal.js';
import { TerminalContextKeys } from '../../../terminal/common/terminalContextKey.js';
import { getSessionForkCommand } from './terminalSessionFork.js';

registerActiveInstanceAction({
	id: TerminalCommandId.ForkAgentSession,
	title: localize2('forkAgentSession', "Fork Agent Session to the Right"),
	keybinding: {
		primary: KeyMod.CtrlCmd | KeyMod.Alt | KeyMod.Shift | KeyCode.KeyF,
		weight: KeybindingWeight.WorkbenchContrib,
		when: TerminalContextKeys.focus,
	},
	run: async (source, services, accessor) => {
		const notifications = accessor.get(INotificationService);
		const layout = accessor.get(IWorkbenchLayoutService);
		const views = accessor.get(IViewDescriptorService);
		const detection = source.capabilities.get(TerminalCapability.CommandDetection);
		const buffer = source.xterm?.raw.buffer.active;
		const marker = detection?.currentCommand?.commandExecutedMarker;
		const commandStart = marker?.line;
		const commandLine = detection?.executingCommand;
		const readCommand = () => {
			if (!buffer || buffer.viewportY !== buffer.baseY || !source.xterm) {
				return undefined;
			}
			const end = buffer.viewportY + source.xterm.raw.rows;
			const start = Math.max(buffer.viewportY, end - 10, buffer.type === 'alternate' ? 0 : (commandStart ?? 0));
			const lines: string[] = [];
			for (let row = start; row < end; row++) {
				const line = buffer.getLine(row);
				const text = line?.translateToString(!buffer.getLine(row + 1)?.isWrapped) ?? '';
				if (line?.isWrapped && lines.length) {
					lines[lines.length - 1] += text;
				} else {
					lines.push(text);
				}
			}
			// Avoid reusing a footer left above a shell prompt after the CLI exits.
			if (!commandLine && !source.hasChildProcesses) {
				const lastLine = lines.findLast(line => line.trim().length > 0);
				if (!lastLine || !/shift\+tab to cycle|for agents.*for shortcuts/i.test(lastLine)) {
					return undefined;
				}
			}
			return getSessionForkCommand(commandLine, lines);
		};
		const command = readCommand();
		if (!command) {
			notifications.info(localize('agentSessionNotFound', "현재 터미널에서 Codex 또는 Claude Code 세션 ID를 찾지 못했습니다."));
			return;
		}

		if (source.target !== TerminalLocation.Panel || views.getViewLocationById(TERMINAL_VIEW_ID) !== ViewContainerLocation.Panel || !isHorizontal(layout.getPanelPosition())) {
			notifications.info(localize('agentSessionSplitUnavailable', "오른쪽으로 분할하려면 터미널을 위쪽 또는 아래쪽 패널에 배치하세요."));
			return;
		}

		const cwd = await source.getCwdResource();
		if (!cwd || services.service.activeInstance !== source || detection?.executingCommand !== commandLine || detection?.currentCommand?.commandExecutedMarker !== marker || source.xterm?.raw.buffer.active !== buffer || readCommand() !== command) {
			notifications.info(localize('agentSessionChanged', "터미널의 작업 폴더 또는 현재 세션을 확인하지 못했습니다."));
			return;
		}
		const split = await services.service.createTerminal({ location: { parentTerminal: source }, cwd });
		await services.service.focusInstance(split);
		await split.runCommand(command, true);
	}
});
