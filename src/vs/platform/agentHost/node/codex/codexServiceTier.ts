/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { localize } from '../../../../nls.js';
import type { ConfigSchema } from '../../common/state/protocol/state.js';

export const CODEX_SERVICE_TIER_KEY = 'serviceTier';
const DEFAULT_SERVICE_TIER = 'default';

/** Uses provider-advertised tier IDs; display names such as Fast are not API values. */
export function createCodexServiceTierProperty(tiers: readonly { readonly id: string; readonly name: string; readonly description: string }[] | undefined, defaultTier?: string | null): ConfigSchema['properties'][string] | undefined {
	const offered = tiers?.filter(tier => tier.id.length > 0 && tier.id !== DEFAULT_SERVICE_TIER);
	if (!offered?.length) {
		return undefined;
	}
	return {
		type: 'string',
		title: localize('codex.serviceTier.title', "응답 속도"),
		description: localize('codex.serviceTier.description', "이 모델이 지원하는 응답 속도를 선택합니다. 빠른 모드는 구독 사용량을 더 소모할 수 있습니다."),
		default: offered.some(tier => tier.id === defaultTier) ? defaultTier! : DEFAULT_SERVICE_TIER,
		enum: [DEFAULT_SERVICE_TIER, ...offered.map(tier => tier.id)],
		enumLabels: [localize('codex.serviceTier.default', "기본 속도"), ...offered.map(tier => tier.name)],
		enumDescriptions: [localize('codex.serviceTier.defaultDescription', "추가 속도 옵션을 사용하지 않습니다."), ...offered.map(tier => tier.description)],
	};
}

/** Clears an unsupported or stale selection rather than sending it to a different model. */
export function resolveCodexServiceTier(config: Readonly<Record<string, unknown>> | undefined, property: ConfigSchema['properties'][string] | undefined): string | null {
	const requested = config?.[CODEX_SERVICE_TIER_KEY];
	const tier = typeof requested === 'string' && property?.enum?.includes(requested) ? requested : property?.default;
	return typeof tier === 'string' && tier !== DEFAULT_SERVICE_TIER ? tier : null;
}
