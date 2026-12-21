/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { pipeline } = require('node:stream/promises');
const { ZipFile } = require('yazl');
const { Manager } = require('../out/manager');
const { Storage } = require('../out/storage');
const { Sources } = require('../out/sources');
const { HttpClient } = require('../out/network');
const { inspectVsix } = require('../out/vsix');
const { platformName } = require('../out/model');

const token = { isCancellationRequested: false, onCancellationRequested: () => ({ dispose() {} }) };
const id = 'example.hub-test';
const install = async () => ({ action: 'install', autoUpdate: true });

async function makeVsix(file, version, extra = {}, text = version, platform = 'universal') {
	const zip = new ZipFile();
	const pkg = {
		name: 'hub-test', publisher: 'example', displayName: '%title%', description: 'Test extension',
		version, engines: { vscode: '^1.90.0' }, ...extra
	};
	const xml = `<?xml version="1.0" encoding="utf-8"?>
<PackageManifest Version="2.0.0" xmlns="http://schemas.microsoft.com/developer/vsx-schema/2011">
	<Metadata>
		<Identity Language="en-US" Id="${pkg.name}" Version="${version}" Publisher="${pkg.publisher}" TargetPlatform="${platform}" />
		<DisplayName>Hub Test</DisplayName>
		<Description>Test fixture</Description>
	</Metadata>
	<Installation><InstallationTarget Id="Microsoft.VisualStudio.Code"/></Installation>
	<Dependencies/>
	<Assets><Asset Type="Microsoft.VisualStudio.Code.Manifest" Path="extension/package.json" Addressable="true"/></Assets>
</PackageManifest>`;
	zip.addBuffer(Buffer.from(xml), 'extension.vsixmanifest');
	zip.addBuffer(Buffer.from(JSON.stringify(pkg)), 'extension/package.json');
	zip.addBuffer(Buffer.from('{"title":"Hub Test"}'), 'extension/package.nls.json');
	zip.addBuffer(Buffer.from(text), 'extension/payload.txt', { compress: false });
	zip.end();
	await pipeline(zip.outputStream, fs.createWriteStream(file));
}

async function fixture(t, overrides = {}) {
	const root = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'hub-test-'));
	t.after(() => fs.promises.rm(root, { recursive: true, force: true }));
	const versions = new Map();
	const history = [];
	const editor = {
		version: '1.152.0',
		refresh: async () => {},
		runtime: () => ({}),
		installed: key => versions.get(key),
		install: async file => {
			const pkg = await inspectVsix(file, editor.version, platformName(), token);
			versions.set(pkg.id, pkg.version);
			history.push(pkg.version);
		},
		uninstall: async key => versions.delete(key),
		log: () => {}, keepVersions: () => 2, ...overrides
	};
	const storage = new Storage(path.join(root, 'profile'));
	const manager = new Manager(storage, new Sources(new HttpClient(), async () => undefined, editor.version, platformName()), editor);
	const source = { kind: 'file', path: path.join(root, 'example.hub-test.vsix') };
	const make = (version, extra, text) => makeVsix(source.path, version, extra, text);
	const register = async (choose = install) => {
		const [build] = await manager.builds(source, 'stable', token);
		await manager.register(source, build, 'stable', token, choose);
	};
	const run = action => manager.run(action, token, () => {});
	return { root, history, editor, versions, storage, manager, source, make, register, run };
}

module.exports = { token, id, install, makeVsix, fixture };
