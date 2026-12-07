/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { raceCancellationError, disposableTimeout } from '../../../../base/common/async.js';
import { CancellationToken, CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { isCancellationError } from '../../../../base/common/errors.js';
import { Event } from '../../../../base/common/event.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { localize } from '../../../../nls.js';
import { AgentHostCodexAgentEnabledSettingId, CodexPreferAgentHostEditorSettingId } from '../../../../platform/agentHost/common/agentService.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { INotificationService, Severity } from '../../../../platform/notification/common/notification.js';
import { IProgressService, ProgressLocation } from '../../../../platform/progress/common/progress.js';
import { ICodexAccountService } from '../../../services/agentHost/browser/codexAccountService.js';
import { IChatSessionsService, SessionType } from '../../chat/common/chatSessionsService.js';
import { InlineChatConfigKeys } from '../common/inlineChat.js';

export const IInlineCodexSetupService = createDecorator<IInlineCodexSetupService>('inlineCodexSetupService');
export interface IInlineCodexSetupService {
	readonly _serviceBrand: undefined;
	connect(token?: CancellationToken): Promise<boolean>;
}

/** Waits for registration and account discovery, including already-published state. */
export async function waitForCodexSetupState(check: () => boolean, changed: Event<unknown>, token: CancellationToken, timeoutMs: number): Promise<void> {
	const store = new DisposableStore();
	try {
		await raceCancellationError(new Promise<void>((resolve, reject) => {
			store.add(changed(() => { if (check()) { resolve(); } }));
			store.add(disposableTimeout(() => reject(new Error('Codex connection timed out')), timeoutMs));
			if (check()) {
				resolve();
			}
		}), token);
	} finally {
		store.dispose();
	}
}

/** The same setup flow serves the palette, editor menu and the first inline request. */
export class InlineCodexSetupService implements IInlineCodexSetupService {
	declare readonly _serviceBrand: undefined;
	private _pending: Promise<boolean> | undefined;

	constructor(
		@IConfigurationService private readonly _configurationService: IConfigurationService,
		@ICodexAccountService private readonly _accountService: ICodexAccountService,
		@IChatSessionsService private readonly _sessionsService: IChatSessionsService,
		@IProgressService private readonly _progressService: IProgressService,
		@IDialogService private readonly _dialogService: IDialogService,
		@INotificationService private readonly _notificationService: INotificationService,
	) { }

	connect(token = CancellationToken.None): Promise<boolean> {
		if (!this._pending) {
			this._pending = this._connect(token).finally(() => { this._pending = undefined; });
		}
		return this._pending;
	}

	private async _connect(token: CancellationToken): Promise<boolean> {
		const cts = new CancellationTokenSource(token);
		try {
			await this._configurationService.updateValue(AgentHostCodexAgentEnabledSettingId, true);
			await this._configurationService.updateValue(CodexPreferAgentHostEditorSettingId, true);
			await this._configurationService.updateValue(InlineChatConfigKeys.Agent, 'codex');
			return await this._progressService.withProgress({
				location: ProgressLocation.Notification,
				title: localize('codex.connecting', "Codex 연결"),
				cancellable: true,
				delay: 500,
			}, async progress => {
				const changed = Event.any<unknown>(this._accountService.onDidChangeAccount, this._sessionsService.onDidChangeAvailability);
				progress.report({ message: localize('codex.discovering', "Codex와 기존 ChatGPT 로그인을 확인하고 있습니다…") });
				await waitForCodexSetupState(() => !!this._sessionsService.getChatSessionContribution(SessionType.AgentHostCodex)
					&& !['unknown', 'downloading'].includes(this._accountService.account.status), changed, cts.token, 45000);
				if (this._accountService.account.status === 'signedOut') {
					const { confirmed } = await this._dialogService.confirm({
						message: localize('codex.signIn', "ChatGPT 계정으로 Codex에 연결합니다."),
						detail: localize('codex.signInDetail', "브라우저에서 로그인하면 이 창에서 바로 사용할 수 있습니다."),
						primaryButton: localize('codex.signInButton', "ChatGPT 로그인"),
					});
					if (!confirmed || cts.token.isCancellationRequested) {
						return false;
					}
					this._accountService.signIn();
					progress.report({ message: localize('codex.waitingForLogin', "브라우저에서 ChatGPT 로그인을 완료하세요…") });
					await waitForCodexSetupState(() => ['signedIn', 'error', 'unavailable'].includes(this._accountService.account.status), changed, cts.token, 180000);
				}
				if (this._accountService.account.status !== 'signedIn') {
					throw new Error('Codex account is unavailable');
				}
				return !cts.token.isCancellationRequested;
			}, () => cts.cancel());
		} catch (error) {
			if (!isCancellationError(error)) {
				this._notificationService.prompt(Severity.Error,
					localize('codex.connectFailed', "Codex에 연결하지 못했습니다. 네트워크와 ChatGPT 로그인 상태를 확인한 뒤 다시 연결하세요."),
					[{ label: localize('codex.retry', "다시 연결"), run: () => this.connect() }]);
			}
			return false;
		} finally {
			cts.dispose();
		}
	}
}
