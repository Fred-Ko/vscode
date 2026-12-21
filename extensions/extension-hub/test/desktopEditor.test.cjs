/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const { DesktopEditor } = require('../out/desktopEditor');
const { Manager } = require('../out/manager');
const { fixture, id, token, install } = require('./fixtures.cjs');

function desktop() {
	let profile = { id, version: '1.0.0', enabled: true, installedTimestamp: 1 };
	let loaded = '1.0.0';
	let replacement = '1.0.1';
	const editor = new DesktopEditor({
		version: '1.152.0',
		env: {},
		workspace: { getConfiguration: () => ({ get: (_key, fallback) => fallback }) },
		Uri: { file: file => file },
		extensions: { getExtension: key => key === id && loaded ? { isActive: true, packageJSON: { version: loaded } } : undefined },
		commands: {
			async executeCommand(command, arg) {
				switch (command) {
					case '_extensionHub.getInstalled':
						assert.deepEqual(arg, [id]);
						return profile ? [profile] : [];
					case 'workbench.extensions.installExtension':
						if (replacement) {
							profile = { id, enabled: true, version: replacement, installedTimestamp: (profile?.installedTimestamp ?? 0) + 1 };
						}
						return;
					case 'workbench.extensions.uninstallExtension':
						assert.equal(arg, id);
						profile = undefined;
						return;
					default: assert.fail(command);
				}
			}
		}
	}, { appendLine() {} });
	return { editor, restart: () => { loaded = profile?.version; }, installNext: version => { replacement = version; } };
}

test('the profile wins while the extension host still has the previous version loaded', async () => {
	const { editor, restart } = desktop();
	await editor.refresh([id]);
	assert.equal(editor.installed(id), '1.0.0');
	await editor.install('update.vsix', id);
	assert.equal(editor.installed(id), '1.0.1');
	assert.equal(editor.runtime(id).loaded, '1.0.0');
	assert.equal(editor.runtime(id).action, 'Restart Extensions');
	restart();
	assert.equal(editor.runtime(id).action, undefined);
	await editor.uninstall(id);
	assert.equal(editor.installed(id), undefined);
	assert.equal(editor.runtime(id).loaded, '1.0.1');
	assert.equal(editor.runtime(id).action, 'Restart Extensions');
	restart();
	assert.equal(editor.runtime(id).action, undefined);
});

test('an update is applied only once even when the host keeps running the old code', async t => {
	const { editor, installNext } = desktop();
	const f = await fixture(t);
	const manager = new Manager(f.storage, f.manager.sources, editor);
	await f.make('1.0.0');
	installNext('1.0.0');
	const [initial] = await manager.builds(f.source, 'stable', token);
	await manager.register(f.source, initial, 'stable', token, install);
	await f.make('1.0.1');
	installNext('1.0.1');
	assert.equal((await manager.run('update', token, () => {})).changed, 1);
	assert.equal(editor.runtime(id).loaded, '1.0.0');
	assert.equal(editor.installed(id), '1.0.1');
	for (const action of ['check', 'auto', 'update']) {
		assert.deepEqual(await manager.run(action, token, () => {}), { changed: 0, available: 0, failed: 0 });
	}
	assert.equal(manager.entry(id).previous.length, 1);
	await manager.remove([id], true);
	assert.equal(editor.installed(id), undefined);
	assert.equal(editor.runtime(id).action, 'Restart Extensions');
	assert.equal((await manager.run('auto', token, () => {})).changed, 0);
	await manager.reinstall(id, manager.entry(id).current.hash, token);
	assert.equal(editor.installed(id), '1.0.1');
	assert.equal(manager.entry(id).autoUpdate, false);
});

test('same-version replacement requests a reload and detects a no-op reinstall', async () => {
	const { editor, installNext } = desktop();
	await editor.refresh([id]);
	installNext(undefined);
	await assert.rejects(editor.install('unchanged.vsix', id), /did not replace/);
	assert.equal(editor.runtime(id).action, undefined);
	installNext('1.0.0');
	await editor.install('rebuild.vsix', id);
	assert.equal(editor.installed(id), '1.0.0');
	assert.equal(editor.runtime(id).action, 'Reload Window');
});

test('a successful command without a matching profile change cannot record a successful operation', async t => {
	const f = await fixture(t);
	await f.make('1.0.0');
	await f.register();
	await f.make('1.0.1');
	f.manager.changed.clear();
	f.editor.install = async () => {};
	assert.equal((await f.run('update')).failed, 1);
	assert.equal(f.manager.entry(id).current.version, '1.0.0');
	assert.equal(f.storage.state.activity[0].failed, true);
	f.editor.uninstall = async () => {};
	await assert.rejects(f.manager.remove([id], true), /verify removal/);
	assert.equal(f.manager.changed.size, 0);
	assert.equal(f.manager.entry(id).removed, undefined);
	assert.equal(f.manager.entry(id).autoUpdate, true);
});

test('a disabled installation is neither missing nor eligible for automatic updates', async t => {
	const f = await fixture(t, { runtime: () => ({ disabled: true }) });
	await f.make('1.0.0');
	await f.register();
	await f.make('1.0.1');
	await f.run('install');
	await f.run('auto');
	assert.deepEqual(f.history, ['1.0.0']);
	assert.equal(f.manager.entry(id).latest.version, '1.0.1');
});

test('offline reinstall verifies the cached build and preserves history, pin and update choices', async t => {
	const f = await fixture(t);
	await f.make('1.0.0');
	await f.register();
	await f.make('1.0.1');
	await f.run('update');
	await f.manager.edit(id, entry => { entry.pinned = true; entry.ignored = 'pending'; });
	const hash = f.manager.entry(id).current.hash;
	await fs.unlink(f.source.path);
	await f.manager.reinstall(id, hash, token);
	const item = f.manager.entry(id);
	assert.deepEqual(f.history, ['1.0.0', '1.0.1', '1.0.1']);
	assert.deepEqual(item.previous.map(p => p.version), ['1.0.0']);
	assert.equal(item.pinned, true);
	assert.equal(item.autoUpdate, true);
	assert.equal(item.ignored, 'pending');
	assert.match(f.storage.state.activity[0].message, /^Reinstalled /);
	await assert.rejects(f.manager.reinstall(id, item.previous[0].hash, token), /no longer available/);
	await fs.appendFile(f.storage.file(item.current), 'corrupt');
	await assert.rejects(f.manager.reinstall(id, hash, token), /checksum mismatch/);
	assert.equal(f.history.length, 3);
});
