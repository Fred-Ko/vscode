/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFile, unlink, mkdir } = require('node:fs/promises');
const { join } = require('node:path');
const { parseSchedule } = require('../out/schedule');
const { parseSource } = require('../out/model');
const { token, fixture, makeVsix, install, id } = require('./fixtures.cjs');

test('local cron handles lists, ranges, steps, weekdays, Sunday aliases and calendar day rules', () => {
	const date = new Date(2026, 11, 21, 9, 15);
	assert.ok(parseSchedule('*/15 8-18 * 1,12 1-5')(date));
	assert.equal(parseSchedule('0 9 * * 1-5')(date), false);
	assert.ok(parseSchedule('15 9 21 * 0')(date));
	assert.ok(parseSchedule('15 9 * * 7')(new Date(2026, 11, 20, 9, 15)));
	for (const value of ['* * *', '99 * * * *', '*/0 * * * *', '1 9-5 * * *', 'not a schedule', '1 2 3 4 8']) {
		assert.throws(() => parseSchedule(value));
	}
});

test('permanent direct links use validators and detect rebuilds without leaking query parameters', async t => {
	const f = await fixture(t);
	const source = parseSource({ kind: 'url', url: 'https://downloads.example.org/build.vsix' });
	assert.throws(() => parseSource({ kind: 'url', url: source.url + '?token=secret' }));
	let revision = 'a';
	let downloads = 0;
	t.mock.method(globalThis, 'fetch', async (_url, init) => {
		if (init.method === 'HEAD') {
			return new Response(null, { headers: { etag: revision } });
		}
		downloads++;
		return new Response(await readFile(f.source.path));
	});
	await f.make('1.0.0');
	const [candidate] = await f.manager.builds(source, 'stable', token);
	await f.manager.register(source, candidate, 'stable', token, install);
	await f.run('auto');
	assert.equal(downloads, 1);
	revision = 'b';
	await f.make('1.0.0', {}, 'new build');
	await f.run('auto');
	assert.equal(downloads, 2);
	assert.deepEqual(f.history, ['1.0.0', '1.0.0']);
});

test('fallback is explicit and can only replace a missing compatible build, never an integrity failure', async t => {
	const f = await fixture(t);
	const directory = join(f.root, 'primary');
	await mkdir(directory);
	const primary = { kind: 'directory', path: directory };
	const initial = join(directory, 'initial.vsix');
	await makeVsix(initial, '1.0.0');
	const [build] = await f.manager.builds(primary, 'stable', token);
	await f.manager.register(primary, build, 'stable', token, install);
	const file = join(f.root, 'backup.vsix');
	const fallback = { kind: 'file', path: file };
	await makeVsix(file, '2.0.0', { publisher: 'another' });
	const [other] = await f.manager.builds(fallback, 'stable', token);
	await assert.rejects(f.manager.setFallback(id, fallback, other, token, async () => true), /identity/);
	await makeVsix(file, '2.0.0');
	const [verified] = await f.manager.builds(fallback, 'stable', token);
	await f.manager.setFallback(id, fallback, verified, token, async () => false);
	assert.equal(f.manager.entry(id).fallback, undefined);
	await f.manager.setFallback(id, fallback, verified, token, async () => true);
	await f.run('auto');
	assert.deepEqual(f.history, ['1.0.0']);
	await makeVsix(initial, '1.1.0', { engines: { vscode: '^9.0.0' } });
	assert.equal((await f.run('auto')).failed, 1);
	assert.deepEqual(f.history, ['1.0.0']);
	await unlink(initial);
	await f.run('auto');
	assert.deepEqual(f.history, ['1.0.0', '2.0.0']);
	assert.equal(f.manager.entry(id).usingFallback, true);
});

test('a canceled operation cannot install a staged package', async t => {
	const f = await fixture(t);
	await f.make('1.0.0');
	const [build] = await f.manager.builds(f.source, 'stable', token);
	const cancel = { ...token };
	await assert.rejects(f.manager.register(f.source, build, 'stable', cancel, async () => {
		cancel.isCancellationRequested = true;
		return install();
	}), /Canceled/);
	assert.deepEqual(f.history, []);
});
