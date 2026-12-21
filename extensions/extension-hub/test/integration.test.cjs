/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFile, readdir, writeFile } = require('node:fs/promises');
const path = require('node:path');
const { legacySources } = require('../out/legacy');
const { inactive } = require('../out/model');
const { fixture, install, token, id, makeVsix } = require('./fixtures.cjs');

test('VSIX Manager migration handles nested groups, cycles, versions, aliases and tokens safely', () => {
	const config = {
		extensions: ['ai', 'gh:one!example.extension@1.2.3', '-market:owner.disabled', 'invalid:bad', 'file:owner.sample'],
		groups: { ai: ['gh:one!example.extension@1.2.3', 'dev'], dev: ['ai', { id: ['publisher.editor', 'fallback.package'] }] },
		sources: {
			gh: { type: 'github', owner: 'fred', token: 'not-to-be-copied' },
			market: { type: 'marketplace', serviceUrl: 'https://example.org/gallery' },
			file: { type: 'file', path: '~/builds' }
		}
	};
	const { rows, skipped } = legacySources(config);
	assert.equal(skipped, 3);
	assert.equal(rows.length, 4);
	assert.equal(rows[0].source.repository, 'fred/one');
	assert.equal(rows[0].id, 'example.extension');
	assert.equal(rows[0].version, '1.2.3');
	assert.equal(rows[0].source.auth, 'public');
	assert.doesNotMatch(JSON.stringify(rows), /not-to-be-copied/);
	assert.deepEqual(rows[1].groups, ['ai', 'dev']);
	assert.equal(rows[2].disabled, true);
	assert.equal(rows[3].series, 'owner.sample');
	assert.equal(path.basename(rows[3].source.path), 'builds');
});

test('two extensions in the same directory share one listing per check', async t => {
	const f = await fixture(t);
	await f.make('1.0.0');
	await makeVsix(path.join(f.root, 'second.vsix'), '1.0.0', { name: 'second' });
	const source = { kind: 'directory', path: f.root };
	for (const candidate of await f.manager.builds(source, 'stable', token)) {
		await f.manager.register(source, candidate, 'stable', token, install);
	}
	const list = t.mock.method(f.manager.sources, 'list');
	await f.run('check');
	assert.equal(list.mock.callCount(), 1);
	await f.manager.run('auto', token, () => {}, undefined, Date.now() - 60000);
	assert.equal(list.mock.callCount(), 1);
	await f.make('1.0.1');
	await f.manager.run('update', token, () => {}, [id]);
	assert.equal(f.editor.installed(id), '1.0.1');
	assert.equal(f.editor.installed('example.second'), '1.0.0');
});

test('disabled, explicitly removed and newly registered items are distinguished without reinstalling', async t => {
	const f = await fixture(t);
	await f.make('1.0.0');
	await f.register();
	assert.equal(inactive(f.manager.entry(id), '1.0.0'), false);
	assert.equal(inactive(f.manager.entry(id), undefined), true);
	await f.manager.remove([id], true);
	assert.equal(inactive(f.manager.entry(id), undefined), false);
	await f.run('auto');
	assert.equal(f.editor.installed(id), undefined);
});

test('cache limit and cleanup retain only the current version and requested rollback history', async t => {
	const f = await fixture(t, { keepVersions: () => 1 });
	await f.make('1.0.0');
	await f.register();
	await f.make('1.1.0');
	await f.run('auto');
	await f.make('1.2.0');
	await f.run('auto');
	const dir = path.join(f.root, 'profile', 'packages');
	assert.equal((await readdir(dir)).length, 2);
	assert.equal(f.manager.entry(id).previous[0].version, '1.1.0');
	await f.manager.remove([id], false);
	assert.deepEqual(await readdir(dir), []);
});

test('tampered cached package identity and corrupt library data are rejected', async t => {
	const f = await fixture(t);
	await f.make('1.0.0');
	await f.register();
	assert.throws(() => f.storage.file({ hash: '../arbitrary' }), /Invalid/);
	const index = path.join(f.root, 'profile', 'library.json');
	await writeFile(index, '{"version":42}');
	await assert.rejects(f.run('check'), /Invalid/);
	assert.equal(await readFile(index, 'utf8'), '{"version":42}');
});

test('build manifest exposes the native view, locks settings to application scope and has no predefined sources', () => {
	const manifest = require('../package.json');
	assert.deepEqual(manifest.activationEvents, ['onStartupFinished', 'onWebviewPanel:extensionHub.dashboard']);
	assert.deepEqual(manifest.extensionKind, ['ui']);
	assert.equal(manifest.contributes.views.extensionHub[0].id, 'extensionHub.library');
	const keys = manifest.contributes.commands.map(item => item.command);
	assert.equal(new Set(keys).size, keys.length);
	for (const menu of Object.values(manifest.contributes.menus)) {
		for (const item of menu) {
			assert.ok(keys.includes(item.command), item.command);
		}
	}
	for (const setting of Object.values(manifest.contributes.configuration.properties)) {
		assert.equal(setting.scope, 'application');
	}
	assert.equal(manifest.extensionDependencies, undefined);
});
