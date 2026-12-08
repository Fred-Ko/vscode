/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { CancellationToken, CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import { isCancellationError } from '../../../../../base/common/errors.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { IProgressService } from '../../../../../platform/progress/common/progress.js';
import { ICodexAccountService, ICodexAccountViewInfo } from '../../../../services/agentHost/browser/codexAccountService.js';
import { IChatSessionsService, ResolvedChatSessionsExtensionPoint } from '../../../chat/common/chatSessionsService.js';
import { InlineCodexSetupService, waitForCodexSetupState } from '../../browser/inlineCodexSetup.js';

suite('Inline Codex setup', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function fixture(initial: ICodexAccountViewInfo, confirmed = true) {
		const changed = store.add(new Emitter<ICodexAccountViewInfo>());
		let account = initial;
		let signIns = 0;
		let dialogs = 0;
		const configuration = new class extends TestConfigurationService {
			override updateValue(key: string, value: unknown): Promise<void> { return this.setUserConfiguration(key, value); }
		}();
		const service = new InlineCodexSetupService(configuration,
			upcastPartial<ICodexAccountService>({ get account() { return account; }, onDidChangeAccount: changed.event, signIn: () => { signIns++; account = { status: 'signedIn' }; changed.fire(account); } }),
			upcastPartial<IChatSessionsService>({ onDidChangeAvailability: Event.None, getChatSessionContribution: () => upcastPartial<ResolvedChatSessionsExtensionPoint>({}) }),
			upcastPartial<IProgressService>({ withProgress: async (_options, task) => task({ report() { } }) }),
			upcastPartial<IDialogService>({ confirm: async () => { dialogs++; return { confirmed }; } }),
			upcastPartial<INotificationService>({ prompt: () => { throw new Error('Unexpected failure notification'); } }));
		return { service, configuration, setAccount: (next: ICodexAccountViewInfo) => { account = next; changed.fire(account); }, get signIns() { return signIns; }, get dialogs() { return dialogs; } };
	}

	test('reuses an existing account and enables all required settings', async () => {
		const f = fixture({ status: 'signedIn' });
		assert.strictEqual(await f.service.connect(), true);
		assert.strictEqual(f.signIns, 0);
		assert.strictEqual(f.dialogs, 0);
		assert.strictEqual(f.configuration.getValue('chat.agentHost.codexAgent.enabled'), true);
		assert.strictEqual(f.configuration.getValue('chat.editor.codex.preferAgentHost'), true);
		assert.strictEqual(f.configuration.getValue('inlineChat.agent'), 'codex');
	});

	test('waits for existing authentication discovery instead of immediately opening login', async () => {
		const f = fixture({ status: 'unknown' });
		const connecting = f.service.connect();
		f.setAccount({ status: 'signedIn' });
		assert.strictEqual(await connecting, true);
		assert.strictEqual(f.signIns, 0);
	});

	test('offers ChatGPT login when signed out and handles synchronous completion', async () => {
		const f = fixture({ status: 'signedOut' });
		assert.strictEqual(await f.service.connect(), true);
		assert.strictEqual(f.signIns, 1);
		assert.strictEqual(f.dialogs, 1);
	});

	test('does not open a browser after declining login', async () => {
		const f = fixture({ status: 'signedOut' }, false);
		assert.strictEqual(await f.service.connect(), false);
		assert.strictEqual(f.signIns, 0);
	});

	test('disposes pending state listeners on cancellation and timeout', async () => {
		const changed = store.add(new Emitter<void>());
		const cts = store.add(new CancellationTokenSource());
		const waiting = waitForCodexSetupState(() => false, changed.event, cts.token, 10000);
		cts.cancel();
		await assert.rejects(waiting, isCancellationError);
		assert.strictEqual(changed.hasListeners(), false);
		await assert.rejects(waitForCodexSetupState(() => false, changed.event, CancellationToken.None, 1), /timed out/);
		assert.strictEqual(changed.hasListeners(), false);
	});
});
