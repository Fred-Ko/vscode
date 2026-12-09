/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { createHash } from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { suite, test } from 'node:test';
import { create } from 'tar';
import minimatch from 'minimatch';
import { ensureCodexPlatformPackage, getCodexExcludeFilter, getCodexPlatformFiles } from '../../fork/codex.ts';
import { readPnpmLockfile } from '../pnpmLock.ts';

suite('Codex platform packaging', () => {
	test('ARM64 packaging excludes the Intel host package and preserves the CLI wrapper', () => {
		const patterns = getCodexExcludeFilter('darwin', 'arm64');
		const included = (file: string) => patterns.every(pattern => !pattern.startsWith('!') || !minimatch(file, pattern.slice(1)));
		assert.deepStrictEqual({
			files: getCodexPlatformFiles('darwin', 'arm64'),
			included: ['codex', 'codex-darwin-arm64', 'codex-darwin-x64', 'codex-linux-x64'].map(name => included(`node_modules/@openai/${name}/bin/codex`))
		}, { files: ['node_modules/@openai/codex-darwin-arm64/**'], included: [true, true, false, false] });
	});

	test('materializes the locked ARM64 npm alias when only the host package was installed', () => {
		const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vscode-codex-packaging-'));
		try {
			const modules = path.join(root, 'node_modules');
			const host = path.join(modules, '@openai/codex-darwin-x64');
			fs.mkdirSync(host, { recursive: true });
			fs.writeFileSync(path.join(host, 'package.json'), JSON.stringify({ version: '0.170.0-darwin-x64' }));
			const pkg = path.join(root, 'package');
			fs.mkdirSync(pkg);
			fs.writeFileSync(path.join(pkg, 'package.json'), JSON.stringify({ name: '@openai/codex', version: '0.170.0-darwin-arm64' }));
			const tarball = path.join(root, 'arm64.tgz');
			create({ file: tarball, cwd: root, gzip: true, sync: true }, ['package']);
			const integrity = `sha512-${createHash('sha512').update(fs.readFileSync(tarball)).digest('base64')}`;
			const lock = {
				lockfileVersion: '9.0',
				importers: { '.': { dependencies: { '@openai/codex': { specifier: '0.170.0', version: '0.170.0' } } } },
				snapshots: { '@openai/codex@0.170.0': { optionalDependencies: { '@openai/codex-darwin-arm64': '@openai/codex@0.170.0-darwin-arm64' } } },
				packages: { '@openai/codex@0.170.0-darwin-arm64': { resolution: { integrity } } }
			};
			fs.writeFileSync(path.join(root, 'pnpm-lock.yaml'), JSON.stringify(lock));
			const requests: string[] = [];
			const options = { packPackage: (name: string, version: string) => { requests.push(`${name}@${version}`); return tarball; } };
			ensureCodexPlatformPackage('darwin', 'arm64', modules, options);
			ensureCodexPlatformPackage('darwin', 'arm64', modules, options);
			assert.deepStrictEqual({
				requests,
				version: JSON.parse(fs.readFileSync(path.join(modules, '@openai/codex-darwin-arm64/package.json'), 'utf8')).version
			}, { requests: ['@openai/codex@0.170.0-darwin-arm64'], version: '0.170.0-darwin-arm64' });

			fs.rmSync(path.join(modules, '@openai/codex-darwin-arm64'), { recursive: true });
			lock.packages['@openai/codex@0.170.0-darwin-arm64'].resolution.integrity = 'sha512-invalid';
			fs.writeFileSync(path.join(root, 'pnpm-lock.yaml'), JSON.stringify(lock));
			assert.throws(() => ensureCodexPlatformPackage('darwin', 'arm64', modules, options), /integrity mismatch/);
		} finally {
			fs.rmSync(root, { recursive: true, force: true });
		}
	});

	test('resolves real target aliases from the project lockfile', () => {
		const lock = readPnpmLockfile(path.join(import.meta.dirname, '../../../pnpm-lock.yaml'));
		const version = lock.importers!['.'].dependencies!['@openai/codex'].version;
		const aliases = lock.snapshots![`@openai/codex@${version}`].optionalDependencies!;
		for (const target of ['darwin-arm64', 'linux-x64']) {
			assert.ok(lock.packages![aliases[`@openai/codex-${target}`]].resolution.integrity?.startsWith('sha512-'));
		}
	});
});
