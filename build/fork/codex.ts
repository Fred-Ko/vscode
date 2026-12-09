/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as fs from 'fs';
import * as path from 'path';
import { materializeNpmPackageVersion, type EnsureNpmPackageOptions } from '../lib/npmPackage.ts';
import { readPnpmLockfile } from '../lib/pnpmLock.ts';

const platforms = ['darwin-arm64', 'darwin-x64', 'linux-arm64', 'linux-x64', 'win32-arm64', 'win32-x64'];

function targetPlatform(platform: string, arch: string): string | undefined {
	const target = `${platform}-${arch}`;
	return platforms.includes(target) ? target : undefined;
}

export function getCodexPlatformFiles(platform: string, arch: string, nodeModulesRoot = 'node_modules'): string[] {
	const target = targetPlatform(platform, arch);
	return target ? [path.posix.join(nodeModulesRoot, '@openai', `codex-${target}`, '**')] : [];
}

export function getCodexExcludeFilter(platform: string, arch: string): string[] {
	const target = targetPlatform(platform, arch);
	return ['**', ...platforms.filter(candidate => candidate !== target).map(candidate => `!**/node_modules/@openai/codex-${candidate}/**`)];
}

/** Codex publishes platform packages as npm aliases of @openai/codex, including their platform in the version. */
export function ensureCodexPlatformPackage(platform: string, arch: string, nodeModulesRoot = 'node_modules', options: EnsureNpmPackageOptions = {}): void {
	const target = targetPlatform(platform, arch);
	if (!target) {
		return;
	}
	const alias = `@openai/codex-${target}`;
	const lock = readPnpmLockfile(path.join(path.dirname(nodeModulesRoot), 'pnpm-lock.yaml'));
	const codexVersion = lock.importers?.['.']?.dependencies?.['@openai/codex']?.version;
	const reference = lock.snapshots?.[`@openai/codex@${codexVersion}`]?.optionalDependencies?.[alias];
	const integrity = reference ? lock.packages?.[reference]?.resolution.integrity : undefined;
	if (!reference?.startsWith('@openai/codex@') || !integrity?.startsWith('sha512-')) {
		throw new Error(`Missing locked Codex platform package or integrity: ${alias}`);
	}
	const version = reference.slice('@openai/codex@'.length);
	const directory = path.join(nodeModulesRoot, '@openai', `codex-${target}`);
	const manifest = path.join(directory, 'package.json');
	if (fs.existsSync(manifest) && JSON.parse(fs.readFileSync(manifest, 'utf8')).version === version) {
		return;
	}
	materializeNpmPackageVersion('@openai/codex', version, directory, integrity, options);
}
