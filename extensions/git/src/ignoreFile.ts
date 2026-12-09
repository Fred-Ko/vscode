/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as path from 'path';

/** Creates a literal, repository-rooted rule for a selected file or directory. */
export function getIgnorePattern(root: string, filePath: string, isDirectory: boolean): string | undefined {
	const relativePath = path.relative(root, filePath);
	if (!relativePath || path.isAbsolute(relativePath) || relativePath === '..' || relativePath.startsWith(`..${path.sep}`) || /[\r\n\0]/.test(relativePath)) {
		return undefined;
	}

	const segments = relativePath.split(path.sep);
	if (segments.some(segment => segment.toLowerCase() === '.git')) {
		return undefined;
	}

	const escapedPath = segments.map(segment => segment.replace(/[\\*?\[\] ]/g, '\\$&')).join('/');
	return `/${escapedPath}${isDirectory ? '/' : ''}`;
}

export type IgnoreScope = 'exact' | 'under' | 'anywhere';

export function getIgnoreCandidates(pattern: string): { scope: IgnoreScope; pattern: string }[] {
	const directory = pattern.endsWith('/');
	const segments = pattern.slice(1, directory ? -1 : undefined).split('/');
	const name = segments.at(-1)! + (directory ? '/' : '');
	const candidates: { scope: IgnoreScope; pattern: string }[] = [{ scope: 'exact', pattern }];
	if (segments.length > 1) {
		const ancestor = segments.slice(0, Math.max(1, segments.length - 2)).join('/');
		candidates.push({ scope: 'under', pattern: `/${ancestor}/**/${name}` });
	}
	candidates.push({ scope: 'anywhere', pattern: `**/${name}` });
	return candidates;
}

/** Appends rules without changing existing text or duplicating effective trailing rules. */
export function getIgnoreFileAddition(contents: string, patterns: string[], eol: string): string {
	const lines = contents.replace(/^\uFEFF/, '').split(/\r?\n/);
	// A later negation may have re-included a previously ignored path.
	const lastNegation = lines.findLastIndex(line => line.startsWith('!'));
	const existing = new Set(lines.slice(lastNegation + 1));
	const additions = [...new Set(patterns)].filter(pattern => !existing.has(pattern));
	if (!additions.length) {
		return '';
	}

	return `${contents && !contents.endsWith('\n') ? eol : ''}${additions.join(eol)}${eol}`;
}
