/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { DesktopEditor, libraryPath, remoteTarget } = require('../out/desktopEditor');
const { Manager } = require('../out/manager');
const { maxPackageSize, parseSource, sourceKey } = require('../out/model');
const { fileSource, remoteFiles } = require('../out/remoteFiles');
const { Sources } = require('../out/sources');
const { Storage } = require('../out/storage');
const { inspectVsix } = require('../out/vsix');
const { fixture, id, token, install, makeVsix } = require('./fixtures.cjs');

const target = { authority: 'ssh-remote+build', label: 'SSH: build', platform: 'linux-arm64', home: '/home/user' };

test('local and remote windows never substitute a different target when discovery fails', async () => {
	assert.equal(await remoteTarget({ env: {} }), undefined);
	const env = { remoteName: 'ssh-remote' };
	const resolve = value => remoteTarget({ env, commands: { executeCommand: async command => {
		assert.equal(command, '_extensionHub.remoteTarget');
		return value;
	} } });
	assert.deepEqual(await resolve(target), target);
	for (const invalid of [undefined, { ...target, authority: '' }, { ...target, home: '' }, { ...target, platform: 'unknown' }]) {
		await assert.rejects(resolve(invalid), /remote host/);
	}
	assert.throws(() => new DesktopEditor({ env }, {}), /does not match/);
	assert.throws(() => new DesktopEditor({ env: {} }, {}, target), /does not match/);
});

test('source registrations and auto-update consent are scoped to the profile, authority, user and platform', async t => {
	const { root } = await fixture(t);
	const library = new Storage(libraryPath(root, target));
	await library.write(async () => { library.state.lastCheck = 123; });
	assert.equal(libraryPath(root), root);
	for (const other of [undefined, { ...target, authority: 'ssh-remote+test' }, { ...target, home: '/home/two' }, { ...target, platform: 'darwin-arm64' }]) {
		const storage = new Storage(libraryPath(root, other));
		await storage.reload();
		assert.equal(storage.state.lastCheck, undefined);
	}
	const restored = new Storage(libraryPath(root, { ...target, label: 'Different display name' }));
	await restored.reload();
	assert.equal(restored.state.lastCheck, 123);
	assert.notEqual(libraryPath(root, target), libraryPath(path.join(root, 'second'), target));
});

function remoteDesktop() {
	let stamp = 0;
	const installed = new Map([[id, { id, title: 'Existing', version: '1.0.0', enabled: true }]]);
	const loaded = [{ id, version: '1.0.0', active: true }];
	const calls = [];
	let connected = true;
	const api = {
		env: { remoteName: 'ssh-remote' }, version: '1.152.0',
		Uri: { file: file => ({ fsPath: file }) },
		workspace: { getConfiguration: () => ({ get: (_key, fallback) => fallback }) },
		extensions: { getExtension: () => assert.fail('local host must never supply remote runtime state') },
		commands: {
			async executeCommand(command, authority, arg, expected) {
				assert.equal(authority, target.authority);
				calls.push(command);
				if (!connected) {
					throw new Error('Disconnected');
				}
				switch (command) {
					case '_extensionHub.remoteProfile':
						return { installed: [...installed.values()], loaded };
					case '_extensionHub.installRemote': {
						const pkg = await inspectVsix(arg.fsPath, api.version, target.platform, token);
						assert.equal(expected, pkg.id);
						installed.set(expected, { ...pkg, enabled: true, installedTimestamp: ++stamp });
						return;
					}
					case '_extensionHub.uninstallRemote':
						assert.ok(installed.delete(arg));
						return;
					default:
						assert.fail(command);
				}
			}
		}
	};
	const editor = new DesktopEditor(api, { appendLine() {} }, target);
	return { editor, installed, calls, connect: value => { connected = value; } };
}

test('remote inventory includes disabled installations and recovers after a disconnection without local commands', async t => {
	const { editor, installed, connect, calls } = remoteDesktop();
	const f = await fixture(t);
	const manager = new Manager(f.storage, f.manager.sources, editor);
	installed.set('example.extra', { id: 'example.extra', title: 'Disabled', version: '2.0.0', enabled: false });
	await editor.refresh([]);
	assert.deepEqual(manager.unmanaged().map(e => e.id), ['example.extra', id]);
	assert.equal(editor.runtime('example.extra').disabled, true);
	await assert.rejects(manager.remove(['example.absent'], true), /no longer available/);
	await assert.rejects(manager.remove([id], false), /no longer available/);
	connect(false);
	await assert.rejects(editor.refresh([]), /Disconnected/);
	await assert.rejects(editor.install('ignored.vsix', id), /Disconnected/);
	await assert.rejects(editor.uninstall(id), /Disconnected/);
	assert.ok(calls.every(c => c.startsWith('_extensionHub.') && c.toLowerCase().includes('remote')));
	connect(true);
	await editor.refresh([]);
	assert.equal(editor.installed(id), '1.0.0');
	await manager.remove([id], true);
	assert.equal(editor.installed(id), undefined);
	assert.equal(editor.runtime(id).action, 'Reload Window');
	assert.deepEqual(manager.unmanaged().map(e => e.id), ['example.extra']);
});

test('a remote profile controls updates, rollback, reinstall, removal and stop managing while old code is loaded', async t => {
	const { editor, calls } = remoteDesktop();
	const f = await fixture(t);
	const manager = new Manager(f.storage, new Sources({}, async () => undefined, editor.version, target.platform), editor);
	const run = action => manager.run(action, token, () => {});
	await makeVsix(f.source.path, '2.0.0', {}, undefined, target.platform);
	const [build] = await manager.builds(f.source, 'stable', token);
	await manager.register(f.source, build, 'stable', token, install, id);
	assert.deepEqual(manager.unmanaged(), []);
	assert.equal(editor.installed(id), '2.0.0');
	assert.equal(editor.runtime(id).loaded, '1.0.0');
	assert.equal(editor.runtime(id).action, 'Reload Window');
	await makeVsix(f.source.path, '3.0.0', {}, 'next build', target.platform);
	assert.equal((await run('auto')).changed, 1);
	assert.equal((await run('auto')).changed, 0);
	assert.equal(editor.installed(id), '3.0.0');
	await manager.rollback(id, manager.entry(id).previous[0].hash, token);
	assert.equal(editor.installed(id), '2.0.0');
	assert.equal(manager.entry(id).pinned, true);
	await manager.remove([id], true);
	assert.equal(manager.entry(id).autoUpdate, false);
	assert.equal(editor.installed(id), undefined);
	assert.equal((await run('auto')).changed, 0);
	await manager.reinstall(id, manager.entry(id).current.hash, token);
	await manager.remove([id], false);
	assert.equal(manager.unmanaged()[0].version, '2.0.0');
	assert.equal(calls.filter(c => c === '_extensionHub.installRemote').length, 4);
	assert.equal(calls.filter(c => c === '_extensionHub.uninstallRemote').length, 1);
});

test('remote paths cannot resolve to a local file or a different authority', async t => {
	const f = await fixture(t);
	const uri = { scheme: 'vscode-remote', authority: target.authority, path: '/home/user/build.vsix' };
	const source = fileSource('file', uri, target.authority);
	assert.deepEqual(parseSource(source), source);
	assert.notEqual(sourceKey(source), sourceKey({ kind: 'file', path: source.path }));
	assert.throws(() => fileSource('file', uri), /connected host/);
	assert.throws(() => fileSource('file', uri, 'ssh-remote+second'), /connected host/);
	assert.throws(() => parseSource({ ...source, path: 'relative.vsix' }), /Unsupported/);
	const local = fileSource('file', { scheme: 'file', fsPath: f.source.path }, target.authority);
	assert.deepEqual(local, f.source);
	await f.make('1.0.0');
	const samePath = { ...local, remote: true };
	await assert.rejects(f.manager.sources.list(samePath, token), /Connect to the remote/);
	await assert.rejects(f.manager.sources.download(samePath, { asset: local.path }, path.join(f.root, 'copy.vsix'), token), /Connect to the remote/);
});

test('remote directory scans stage compatible builds and recheck size and digest before installation', async t => {
	const f = await fixture(t);
	const file = '/dist/linux/build.vsix';
	const check = (uri, expected) => assert.deepEqual(uri, { scheme: 'vscode-remote', authority: target.authority, path: expected });
	let size = 100;
	const api = {
		Uri: { from: uri => uri, file: fsPath => ({ fsPath }) },
		FileType: { File: 1, Directory: 2 },
		workspace: { fs: {
			async stat(uri) {
				check(uri, file);
				return { size, mtime: 100, ctime: 100, type: 1 };
			},
			async readDirectory(uri) {
				if (uri.path === '/dist') {
					check(uri, '/dist');
					return [['linux', 2], ['skip.txt', 1]];
				}
				check(uri, '/dist/linux');
				return [['build.vsix', 1], ['deeper', 2], ['symlink.vsix', 65]];
			},
			async copy(uri, destination, options) {
				check(uri, file);
				assert.equal(options.overwrite, false);
				await fs.copyFile(f.source.path, destination.fsPath, fs.constants.COPYFILE_EXCL);
			}
		} }
	};
	const editor = remoteDesktop().editor;
	const sources = new Sources({}, async () => undefined, editor.version, target.platform, remoteFiles(api, target.authority, f.storage));
	const manager = new Manager(f.storage, sources, editor);
	const source = { kind: 'directory', remote: true, path: '/dist' };
	await makeVsix(f.source.path, '2.0.0', {}, undefined, 'darwin-arm64');
	await assert.rejects(manager.builds(source, 'stable', token), /targets darwin-arm64/);
	await makeVsix(f.source.path, '2.0.0', {}, undefined, target.platform);
	const [build] = await manager.builds(source, 'stable', token);
	assert.equal(build.asset, file);
	assert.equal(build.platform, target.platform);
	const register = () => manager.register(source, build, 'stable', token, install);
	size = maxPackageSize + 1;
	await assert.rejects(register(), /256 MB/);
	size = 100;
	await f.make('2.1.0');
	await assert.rejects(register(), /checksum mismatch/);
	assert.equal(f.storage.state.entries.length, 0);
});
