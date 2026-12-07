/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Codicon } from '../../../../base/common/codicons.js';
import { Schemas } from '../../../../base/common/network.js';
import { ICodeEditorService } from '../../../../editor/browser/services/codeEditorService.js';
import { EditorContextKeys } from '../../../../editor/common/editorContextKeys.js';
import { localize, localize2 } from '../../../../nls.js';
import { Action2, MenuId } from '../../../../platform/actions/common/actions.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { IQuickInputService } from '../../../../platform/quickinput/common/quickInput.js';
import { IInlineCodexSetupService } from './inlineCodexSetup.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { ChatEntitlementContextKeys } from '../../../services/chat/common/chatEntitlementService.js';
import { NOTEBOOK_IS_ACTIVE_EDITOR } from '../../notebook/common/notebookContextKeys.js';
import { CTX_INLINE_CHAT_VISIBLE, InlineChatConfigKeys } from '../common/inlineChat.js';
import { InlineChatController } from './inlineChatController.js';

const canUseAI = ContextKeyExpr.and(ContextKeyExpr.notEquals('config.chat.disableAIFeatures', true), ChatEntitlementContextKeys.Setup.hidden.negate());
const canChooseAgent = ContextKeyExpr.and(canUseAI, CTX_INLINE_CHAT_VISIBLE.negate());
const canStartCodex = ContextKeyExpr.and(canChooseAgent, EditorContextKeys.writable, EditorContextKeys.editorSimpleInput.negate(), NOTEBOOK_IS_ACTIVE_EDITOR.negate(), ContextKeyExpr.or(ContextKeyExpr.equals('resourceScheme', Schemas.file), ContextKeyExpr.equals('resourceScheme', Schemas.untitled)));

export class SelectInlineChatAgentAction extends Action2 {
	constructor() {
		super({
			id: 'inlineChat.selectAgent',
			title: localize2('selectInlineChatAgent', "인라인 채팅 에이전트 선택"),
			f1: true,
			precondition: canChooseAgent,
			menu: { id: MenuId.EditorContext, group: '1_chat', order: 3.2, when: canStartCodex },
		});
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		const configurationService = accessor.get(IConfigurationService);
		const quickInputService = accessor.get(IQuickInputService);
		const setupService = accessor.get(IInlineCodexSetupService);
		const current = configurationService.getValue<string>(InlineChatConfigKeys.Agent);
		const picked = await quickInputService.pick([
			{ label: 'Codex', agent: 'codex' as const, description: localize('codexInlineDescription', "로컬 Codex · ChatGPT 계정"), picked: current === 'codex' },
			{ label: localize('defaultInlineAgent', "기본 에이전트"), agent: 'default' as const, description: localize('defaultInlineDescription', "기존 인라인 채팅 설정 사용"), picked: current !== 'codex' },
		], { placeHolder: localize('inlineAgentPlaceholder', "인라인 코드 수정에 사용할 에이전트를 선택하세요.") });
		if (picked) {
			if (picked.agent === 'codex') {
				await setupService.connect();
			} else {
				await configurationService.updateValue(InlineChatConfigKeys.Agent, 'default');
			}
		}
	}
}

export class StartCodexInlineChatAction extends Action2 {
	constructor() {
		super({
			id: 'inlineChat.startCodex',
			title: localize2('startCodexInlineChat', "Codex로 코드 수정"),
			icon: Codicon.sparkle,
			f1: true,
			precondition: canStartCodex,
			menu: { id: MenuId.EditorContext, group: '1_chat', order: 3.1, when: canStartCodex },
		});
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		const setupService = accessor.get(IInlineCodexSetupService);
		const configurationService = accessor.get(IConfigurationService);
		const editor = accessor.get(ICodeEditorService).getActiveCodeEditor();
		if (!editor || editor.isSimpleWidget) {
			return;
		}
		if (await setupService.connect()) {
			await configurationService.updateValue(InlineChatConfigKeys.Agent, 'codex');
			await InlineChatController.get(editor)?.run();
		}
	}
}

/** Reuses the account service's browser-based ChatGPT flow without requesting GitHub credentials. */
export class SignInToInlineCodexAction extends Action2 {
	constructor() {
		super({
			id: 'inlineChat.codexSignIn',
			title: localize2('inlineCodexSignIn', "Codex: ChatGPT 로그인"),
			f1: true,
			precondition: canUseAI,
		});
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		await accessor.get(IInlineCodexSetupService).connect();
	}
}

export class ConnectInlineCodexAction extends Action2 {
	constructor() {
		super({ id: 'inlineChat.connectCodex', title: localize2('connectCodex', "Codex 연결"), f1: true, precondition: canUseAI,
			menu: { id: MenuId.EditorContext, group: '1_chat', order: 3.3, when: canUseAI } });
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		const notifications = accessor.get(INotificationService);
		if (await accessor.get(IInlineCodexSetupService).connect()) {
			notifications.info(localize('codex.connected', "Codex가 연결되었습니다. 편집기에서 인라인 채팅을 열어 코드 수정을 시작하세요."));
		}
	}
}
