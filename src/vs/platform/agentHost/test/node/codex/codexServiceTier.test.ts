/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { CODEX_COPILOT_MODEL_PROVIDER } from '../../../common/codexModelSelection.js';
import { codexServiceTierOverride } from '../../../node/codex/codexLaunchConfig.js';
import { createCodexServiceTierProperty, resolveCodexServiceTier } from '../../../node/codex/codexServiceTier.js';

suite('CodexServiceTier', () => {
	ensureNoDisposablesAreLeakedInTestSuite();
	const fast = { id: 'priority', name: 'Fast', description: 'Faster responses' };
	const ultrafast = { id: 'ultrafast', name: 'Ultrafast', description: 'Fastest responses' };

	test('only advertises the tiers offered by each model', () => {
		const sol = createCodexServiceTierProperty([fast, ultrafast]);
		const astra = createCodexServiceTierProperty([fast]);
		assert.deepStrictEqual({
			sol: { ids: sol?.enum, labels: sol?.enumLabels, default: sol?.default },
			astra: { ids: astra?.enum, default: astra?.default },
			unsupported: createCodexServiceTierProperty([]),
			missing: createCodexServiceTierProperty(undefined),
		}, {
			sol: { ids: ['default', 'priority', 'ultrafast'], labels: ['기본 속도', 'Fast', 'Ultrafast'], default: 'default' },
			astra: { ids: ['default', 'priority'], default: 'default' },
			unsupported: undefined,
			missing: undefined,
		});
	});

	test('clears a speed that is not supported after switching models', () => {
		const sol = createCodexServiceTierProperty([fast, ultrafast]);
		const astra = createCodexServiceTierProperty([fast]);
		assert.deepStrictEqual({
			fast: resolveCodexServiceTier({ serviceTier: 'priority' }, sol),
			ultrafast: resolveCodexServiceTier({ serviceTier: 'ultrafast' }, sol),
			switched: resolveCodexServiceTier({ serviceTier: 'ultrafast' }, astra),
			standard: resolveCodexServiceTier({ serviceTier: 'default' }, sol),
			unsupported: resolveCodexServiceTier({ serviceTier: 'priority' }, undefined),
			declaredDefault: resolveCodexServiceTier(undefined, createCodexServiceTierProperty([fast], 'priority')),
		}, { fast: 'priority', ultrafast: 'ultrafast', switched: null, standard: null, unsupported: null, declaredDefault: 'priority' });
	});

	test('uses the provider tier ID on the wire and never sends it to Copilot', () => {
		const selected = resolveCodexServiceTier({ serviceTier: 'priority' }, createCodexServiceTierProperty([fast]));
		assert.deepStrictEqual({
			openai: codexServiceTierOverride('openai', selected),
			copilot: codexServiceTierOverride(CODEX_COPILOT_MODEL_PROVIDER, selected),
			standard: codexServiceTierOverride('openai', null),
			inherited: codexServiceTierOverride('openai'),
		}, { openai: { serviceTier: 'priority' }, copilot: { serviceTier: null }, standard: { serviceTier: null }, inherited: {} });
	});
});
