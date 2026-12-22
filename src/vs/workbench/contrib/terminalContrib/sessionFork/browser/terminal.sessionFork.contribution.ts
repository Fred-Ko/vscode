/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { timeout } from '../../../../../base/common/async.js';
import { KeyCode, KeyMod } from '../../../../../base/common/keyCodes.js';
import { Schemas } from '../../../../../base/common/network.js';
import { OperatingSystem } from '../../../../../base/common/platform.js';
import { URI } from '../../../../../base/common/uri.js';
import { localize, localize2 } from '../../../../../nls.js';
import { IDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { KeybindingWeight } from '../../../../../platform/keybinding/common/keybindingsRegistry.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { IQuickInputService } from '../../../../../platform/quickinput/common/quickInput.js';
import { requestedSession } from '../../../../../platform/terminal/common/agentResume.js';
import { TerminalCapability } from '../../../../../platform/terminal/common/capabilities/capabilities.js';
import { type ITerminalAgentSession, TerminalLocation } from '../../../../../platform/terminal/common/terminal.js';
import { IViewDescriptorService, ViewContainerLocation } from '../../../../common/views.js';
import { IWorkbenchEnvironmentService } from '../../../../services/environment/common/environmentService.js';
import { IWorkbenchLayoutService, isHorizontal } from '../../../../services/layout/browser/layoutService.js';
import { IPathService } from '../../../../services/path/common/pathService.js';
import { IWorkingCopyService } from '../../../../services/workingCopy/common/workingCopyService.js';
import type { ITerminalInstance } from '../../../terminal/browser/terminal.js';
import { registerActiveInstanceAction, registerTerminalAction } from '../../../terminal/browser/terminalActions.js';
import { TERMINAL_VIEW_ID, TerminalCommandId } from '../../../terminal/common/terminal.js';
import { TerminalContextKeys } from '../../../terminal/common/terminalContextKey.js';
import { agentNames, manageSessionHook } from './agentSessionHooks.js';
import { getSessionForkCommand, isNewSession, launchSessionFork, sameSession } from './terminalSessionFork.js';

const category = localize2('agentSessionCategory', "Agent Session");
for (const [action, id, title] of [
	['install', 'workbench.action.terminal.installAgentSessionHooks', localize2('installAgentHooks', "Install Hooks")],
	['uninstall', 'workbench.action.terminal.uninstallAgentSessionHooks', localize2('uninstallAgentHooks', "Uninstall Hooks")],
	['status', 'workbench.action.terminal.checkAgentSessionHooks', localize2('checkAgentHooks', "Check Hooks Status")],
] as const) {
	registerTerminalAction({
		id, category, title,
		run: async (services, accessor) => {
			const files = accessor.get(IFileService);
			const quickInput = accessor.get(IQuickInputService);
			const notifications = accessor.get(INotificationService);
			const paths = accessor.get(IPathService);
			const workingCopies = accessor.get(IWorkingCopyService);
			const active = services.service.activeInstance;
			const authority = active ? active.remoteAuthority : accessor.get(IWorkbenchEnvironmentService).remoteAuthority;
			const home = authority ? await paths.userHome() : paths.userHome({ preferLocal: true });
			if ((authority && home.authority !== authority) || await paths.getOperatingSystem(home) === OperatingSystem.Windows) {
				notifications.warn(localize('agentHooksUnsupported', "macOS 또는 Linux 터미널에서 실행하세요. SSH 연결 상태도 확인하세요."));
				return;
			}
			const backend = await services.instanceService.getBackend(authority);
			const env = await (authority ? backend?.getEnvironment() : backend?.getShellEnvironment());
			const folder = (custom: string | undefined, fallback: string) => custom?.startsWith('/') ? home.with({ path: custom }) : URI.joinPath(home, fallback);
			const resources = {
				codex: URI.joinPath(folder(env?.CODEX_HOME, '.codex'), 'hooks.json'),
				claude: URI.joinPath(folder(env?.CLAUDE_CONFIG_DIR, '.claude'), 'settings.json')
			};
			const options = (['codex', 'claude'] as const).map(provider => ({
				provider, label: agentNames[provider], description: resources[provider].path,
				detail: provider === 'codex' && action === 'install' ? localize('codexDetail', "SessionStart · Review the hook in /hooks. Your Codex launch options are preserved.") : 'SessionStart'
			}));
			const selected = action === 'status' ? options : await quickInput.pick(options, {
				title: localize('hookPicker', "{0} · {1}", title.value, authority ?? localize('localHost', "Local")),
				placeHolder: localize('hookTargets', "Select one or more agents"), canPickMany: true, ignoreFocusLost: true
			});
			if (!selected?.length) {
				return;
			}
			const details: string[] = [];
			let failed = false;
			for (const { provider } of selected) {
				const resource = resources[provider];
				try {
					if (action !== 'status' && workingCopies.isDirty(resource)) {
						throw new Error(localize('dirtyAgentHooks', "설정 파일에 저장하지 않은 변경이 있습니다."));
					}
					const result = await manageSessionHook(files, resource, provider, action);
					const status = result.disabled ? localize('agentHooksDisabled', "모든 훅이 비활성화되어 있습니다.") :
						result.installed ? localize('agentHooksInstalled', "등록됨") : localize('agentHooksAbsent', "미등록");
					details.push(`${agentNames[provider]} · ${status}`);
				} catch (error) {
					failed = true;
					details.push(`${agentNames[provider]} · ${error.message}`);
				}
			}
			if (action === 'status' && active) {
				const session = await active.getAgentSession().catch(() => undefined);
				if (session && typeof session === 'object' && 'sessionId' in session && session.fromAgentHistory && getSessionForkCommand(session)) {
					details.push(localize('historyConnected', "Agent History에서 연 {0} 대화 · {1}", agentNames[session.provider], session.sessionId));
				} else if (session && getSessionForkCommand(session)) {
					details.push(localize('agentConnected', "현재 터미널에서 {0} 세션을 확인했습니다.", agentNames[session.provider]));
				} else if (session?.provider === 'codex') {
					details.push(localize('codexNotLinked', "Codex가 실행 중이지만 세션이 연결되지 않았습니다. Agent History 0.6.0 이상에서 대화를 다시 열거나 /hooks에서 승인을 확인하세요."));
				} else {
					details.push(localize('agentDisconnected', "현재 터미널에 연결된 세션이 없습니다."));
				}
			}
			if (action !== 'status') {
				details.push(localize('newAgentTerminal', "새 터미널에서 적용됩니다."));
			}
			if (action === 'install' && selected.some(item => item.provider === 'codex')) {
				details.push(localize('agentHookTrust', "Codex에서 /hooks를 열어 새 훅을 검토하고 승인하세요."));
			}
			if (failed) {
				notifications.warn(details.join('\n'));
			} else {
				notifications.info(details.join('\n'));
			}
		}
	});
}

async function lookup(source: ITerminalInstance): Promise<{ session: ITerminalAgentSession; needsConfirmation: boolean } | undefined> {
	const agent = await source.getAgentSession(true);
	if (!agent || typeof agent !== 'object') {
		return undefined;
	}
	if ('sessionId' in agent) {
		return { session: agent, needsConfirmation: false };
	}
	if (agent.resumeTarget) {
		return { session: { ...agent, ...agent.resumeTarget }, needsConfirmation: true };
	}
	const sessionId = requestedSession(agent, source.capabilities.get(TerminalCapability.CommandDetection)?.executingCommand);
	const cwd = sessionId && await source.getCwdResource();
	return sessionId && cwd ? { session: { ...agent, sessionId, cwd: cwd.path }, needsConfirmation: true } : undefined;
}

const pending = new Set<ITerminalInstance>();

/** Only check during a user-requested fork. The CLI may display a trust prompt before starting. */
async function verifyFork(split: ITerminalInstance, source: ITerminalAgentSession, notifications: INotificationService): Promise<void> {
	for (const delay of [350, 800, 1500, 3000, 5000]) {
		await timeout(delay);
		if (split.isDisposed) {
			return;
		}
		const current = await split.getAgentSession();
		if (isNewSession(source, current)) {
			notifications.info(localize('agentForkComplete', "{0} 대화를 새 세션으로 복제했습니다.", agentNames[source.provider]));
			return;
		}
	}
	notifications.warn(localize('forkUnverified', "분기 명령을 보냈지만 새 세션 ID를 확인하지 못했습니다. 오른쪽 터미널에서 결과를 확인하세요."));
}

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
		const dialogs = accessor.get(IDialogService);
		const layout = accessor.get(IWorkbenchLayoutService);
		const views = accessor.get(IViewDescriptorService);
		const files = accessor.get(IFileService);
		if (source.target !== TerminalLocation.Panel || views.getViewLocationById(TERMINAL_VIEW_ID) !== ViewContainerLocation.Panel || !isHorizontal(layout.getPanelPosition())) {
			notifications.info(localize('agentSessionSplitUnavailable', "오른쪽으로 분할하려면 터미널을 위쪽 또는 아래쪽 패널에 배치하세요."));
			return;
		}
		if (pending.has(source)) {
			return;
		}
		pending.add(source);
		try {
			const match = await lookup(source);
			const session = match?.session;
			const command = getSessionForkCommand(session);
			if (!session || !command) {
				notifications.info(localize('agentSessionNotFound', "실행 중인 세션을 확인할 수 없습니다. Agent Session: Check Hooks Status를 확인하고 새 터미널에서 CLI를 실행하세요."));
				return;
			}
			if (match.needsConfirmation && !(await dialogs.confirm({
				message: localize('confirmRequestedSession', "분기할 대화를 확인해 주세요."),
				detail: localize('requestedSessionDetail', "현재 세션을 확인할 수 없습니다. 처음 실행할 때 지정한 {0} 대화 {1}에서 분기할까요?", agentNames[session.provider], session.sessionId),
				primaryButton: localize('confirmFork', "Fork Session")
			})).confirmed) {
				return;
			}
			const cwd = source.remoteAuthority ? URI.from({ scheme: Schemas.vscodeRemote, authority: source.remoteAuthority, path: session.cwd }) : URI.file(session.cwd);
			if (!(await files.stat(cwd)).isDirectory || !sameSession(session, (await lookup(source))?.session) || source.isDisposed || services.service.activeInstance !== source) {
				notifications.info(localize('agentSessionChanged', "터미널의 작업 폴더 또는 현재 세션을 확인하지 못했습니다."));
				return;
			}
			const split = await services.service.createTerminal({ location: { parentTerminal: source }, cwd });
			if (source.remoteAuthority !== split.remoteAuthority || source.isDisposed || split.isDisposed) {
				notifications.warn(localize('targetChanged', "터미널 연결이 변경되어 복제를 중단했습니다."));
				return;
			}
			await services.service.focusInstance(split);
			await launchSessionFork(split, command);
			await verifyFork(split, session, notifications);
		} catch {
			notifications.warn(localize('forkFailed', "터미널 세션을 복제할 수 없습니다. 터미널 프로세스와 작업 폴더를 확인하세요."));
		} finally {
			pending.delete(source);
		}
	}
});
