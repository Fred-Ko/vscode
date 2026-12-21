/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { id, fixture, token, makeVsix } = require('./fixtures.cjs');
const { Storage } = require('../out/storage');
const { inspectVsix } = require('../out/vsix');
const { hasUpdate } = require('../out/model');

test('a new profile is empty and never seeds default extensions', async t => {
	const f = await fixture(t);
	await f.run('auto');
	assert.deepEqual(f.storage.state.entries, []);
	assert.deepEqual(f.history, []);
});

test('registration inspects a package before consent, respects cancellation and supports tracking only', async t => {
	const f = await fixture(t);
	await f.make('1.0.0');
	await f.register(async pkg => {
		assert.equal(pkg.id, id);
		assert.equal(pkg.title, 'Hub Test');
		return undefined;
	});
	assert.equal(f.storage.state.entries.length, 0);
	await f.register(async () => ({ action: 'track', autoUpdate: true }));
	assert.equal(f.manager.entry(id).autoUpdate, false);
	await f.run('auto');
	assert.deepEqual(f.history, []);
	await f.run('install');
	assert.deepEqual(f.history, ['1.0.0']);
	await f.manager.remove([id], false);
	assert.equal(f.versions.get(id), '1.0.0');
	assert.equal(f.storage.state.entries.length, 0);
});

test('automatic updates work across restarts, detect rebuilt VSIXs, and never restore removed extensions', async t => {
	const f = await fixture(t);
	await f.make('1.0.0');
	await f.register();
	await f.run('auto');
	await f.make('1.0.0', {}, 'a different build');
	const report = await f.run('check');
	assert.equal(report.available, 1);
	await f.run('auto');
	assert.equal(f.manager.entry(id).previous.length, 1);
	await f.make('1.1.0');
	await f.run('auto');
	assert.deepEqual(f.history, ['1.0.0', '1.0.0', '1.1.0']);
	const profile = new Storage(path.join(f.root, 'profile'));
	await profile.reload();
	assert.equal(profile.state.entries[0].current.version, '1.1.0');
	f.versions.delete(id);
	await f.make('1.2.0');
	await f.run('auto');
	await f.run('update');
	assert.equal(f.history.length, 3);
	await f.run('install');
	await f.manager.remove([id], true);
	assert.equal(f.manager.entry(id).autoUpdate, false);
	assert.equal(f.versions.size, 0);
});

test('pin, pause, skip and rollback protect the installed build', async t => {
	const f = await fixture(t);
	await f.make('1.0.0');
	await f.register();
	await f.make('2.0.0');
	await f.manager.edit(id, e => e.paused = true);
	await f.run('auto');
	assert.equal(f.manager.entry(id).latest.version, '1.0.0');
	await f.manager.edit(id, e => { e.paused = false; e.pinned = true; });
	await f.run('auto');
	assert.deepEqual(f.history, ['1.0.0']);
	await f.manager.edit(id, e => { e.pinned = false; e.ignored = e.latest.key; });
	await f.run('update');
	assert.deepEqual(f.history, ['1.0.0']);
	await f.make('2.1.0');
	await f.run('auto');
	await f.manager.rollback(id, f.manager.entry(id).previous[0].hash, token);
	await f.run('auto');
	assert.deepEqual(f.history, ['1.0.0', '2.1.0', '1.0.0']);
	assert.equal(f.manager.entry(id).pinned, true);
});

test('restores a cached package if same-version replacement removes old files and fails', async t => {
	const f = await fixture(t);
	await f.make('1.0.0');
	await f.register();
	const old = f.manager.entry(id).current;
	await f.make('1.0.0', {}, 'rebuilt');
	const original = f.editor.install;
	f.editor.install = async file => {
		if (file !== f.storage.file(old)) {
			f.versions.delete(id);
			throw new Error('Install failed');
		}
		return original(file);
	};
	assert.equal((await f.run('auto')).failed, 1);
	assert.equal(f.manager.entry(id).current.hash, old.hash);
	assert.equal(f.versions.get(id), old.version);
	assert.deepEqual(f.history, ['1.0.0', '1.0.0']);
});

test('corrupt rollback package, incompatible platform, new dependency and publisher change are not silently installed', async t => {
	const f = await fixture(t);
	await f.make('1.0.0');
	await f.register();
	await f.make('2.0.0', { extensionDependencies: ['example.child'] });
	assert.equal((await f.run('auto')).failed, 1);
	await f.run('update');
	const build = f.manager.entry(id).previous[0];
	await fs.writeFile(f.storage.file(build), 'broken');
	await assert.rejects(f.manager.rollback(id, build.hash, token), /checksum/);
	await f.make('3.0.0', { publisher: 'other' });
	assert.equal((await f.run('auto')).failed, 1);
	await f.make('3.0.0', { engines: { vscode: '^2.0.0' } });
	assert.equal((await f.run('auto')).failed, 1);
	await makeVsix(f.source.path, '3.0.0', {}, 'unused', 'web');
	assert.equal((await f.run('auto')).failed, 1);
	assert.deepEqual(f.history, ['1.0.0', '2.0.0']);
});

test('VSIX integrity and identity are checked before installing', async t => {
	const f = await fixture(t);
	await f.make('1.0.0', {}, 'original uncompressed body');
	const [candidate] = await f.manager.builds(f.source, 'stable', token);
	const file = await fs.readFile(f.source.path);
	const offset = file.indexOf('original uncompressed body');
	assert.ok(offset > 0);
	file[offset] ^= 1;
	await fs.writeFile(f.source.path, file);
	await assert.rejects(inspectVsix(f.source.path, f.editor.version, 'darwin-arm64', token), /corrupted/);
	await assert.rejects(f.manager.register(f.source, candidate, 'stable', token, async () => assert.fail()), /checksum/);
	await f.make('1.0.0', { name: 'extension-hub', publisher: 'vscode' });
	await assert.rejects(f.register(), /itself/);
	assert.deepEqual(f.history, []);
});

test('cross-window lock, stale selection, cancellation and downgrade prevention', async t => {
	const f = await fixture(t);
	const other = new Storage(path.join(f.root, 'profile'));
	await f.storage.write(async () => assert.rejects(other.write(async () => {}), /another window/));
	await f.make('2.0.0');
	await f.register();
	await f.make('1.0.0');
	await f.run('auto');
	assert.equal(hasUpdate(f.manager.entry(id), '2.0.0'), false);
	await assert.rejects(f.manager.run('update', { isCancellationRequested: true }, () => {}), /Canceled/);
	await assert.rejects(f.manager.installVersion(id, {}, token, { kind: 'directory', path: f.root }), /changed/);
	assert.deepEqual(f.history, ['2.0.0']);
});
