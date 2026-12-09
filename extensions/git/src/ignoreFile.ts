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
