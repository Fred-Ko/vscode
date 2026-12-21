/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as os from 'node:os';
import * as path from 'node:path';
import { githubApi, idPattern, parseSource, sourceKey, validId, type Channel, type Source } from './model';

export interface ImportRow {
	source: Source;
	groups: string[];
	id?: string;
	channel?: Channel;
	series?: string;
	version?: string;
	disabled?: boolean;
}

type LegacyConfig = {
	extensions?: unknown[];
	groups?: Record<string, unknown[]>;
	sources?: Record<string, { type?: string; owner?: string; url?: string; serviceUrl?: string; path?: string }>;
};

/** Read declarations only. Never evaluate environment references, credentials or scheduled commands. */
export function legacySources(config: LegacyConfig): { rows: ImportRow[]; skipped: number } {
	const results = new Map<string, ImportRow>();
	let skipped = 0;
	let count = 0;
	function visit(input: unknown, groups: string[] = [], disabled = false): void {
		if (++count > 2000 || groups.length > 20) {
			throw new Error('Too many nested VSIX Manager entries.');
		}
		if (typeof input === 'object' && input && 'id' in input) {
			return visit(input.id, groups, disabled || ('enabled' in input && input.enabled === false));
		}
		if (Array.isArray(input)) {
			if (input.length > 1) {
				skipped += input.length - 1;
			}
			return visit(input[0], groups, disabled);
		}
		if (typeof input !== 'string') {
			skipped++;
			return;
		}
		const alternatives = input.split('||');
		skipped += alternatives.length - 1;
		const name = alternatives[0].trim();
		disabled ||= name.startsWith('-');
		const expression = name.replace(/^-/, '').trim();
		const group = config.groups?.[expression];
		if (Array.isArray(group)) {
			if (groups.includes(expression)) {
				skipped++;
				return;
			}
			for (const child of group) {
				visit(child, [...groups, expression], disabled);
			}
			return;
		}
		const match = /^(?:([^:]+):)?([^!@]+)(?:!([^@]+))?(?:@(\d+\.\d+\.\d+))?$/.exec(expression);
		if (!match) {
			skipped++;
			return;
		}
		const [, alias, target, extension, version] = match;
		const def = config.sources?.[alias];
		let source: Source;
		let id: string | undefined;
		let series: string | undefined;
		try {
			if (alias === 'github' || def?.type === 'github' || def?.type === 'forgejo') {
				const repository = def?.owner && !target.includes('/') ? `${def.owner}/${target}` : target;
				source = parseSource({ kind: def?.type ?? 'github', repository, api: def?.serviceUrl ?? def?.url ?? githubApi });
				series = extension?.toLowerCase();
				id = series && idPattern.test(series) ? series : undefined;
			} else if (def?.type === 'file' && def.path) {
				const directory = def.path.startsWith('~/') ? path.join(os.homedir(), def.path.slice(2)) : def.path;
				id = validId(target);
				source = parseSource({ kind: 'directory', path: directory });
				series = id;
			} else if (!alias || def?.type === 'marketplace') {
				id = validId(target);
				source = def?.serviceUrl && !/^https:\/\/open-vsx.org\/vscode\/gallery\/?$/.test(def.serviceUrl)
					? parseSource({ kind: 'marketplace', api: def.serviceUrl, id }) : { kind: 'openvsx', id };
			} else {
				skipped++;
				return;
			}
		} catch {
			skipped++;
			return;
		}
		const key = `${sourceKey(source)}!${series ?? ''}@${version ?? ''}`;
		const existing = results.get(key);
		if (existing) {
			existing.groups = [...new Set([...existing.groups, ...groups])];
			existing.disabled &&= disabled;
		} else {
			results.set(key, { id, series, source, groups: [...groups], version, disabled });
		}
	}
	if (Array.isArray(config.extensions)) {
		for (const item of config.extensions) {
			visit(item);
		}
	}
	return { rows: [...results.values()], skipped };
}
