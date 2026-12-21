/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFile, writeFile, mkdir } = require('node:fs/promises');
const { join } = require('node:path');
const { Sources, releaseAssets } = require('../out/sources');
const { HttpClient } = require('../out/network');
const { selectBuilds, assetName, repositoryName, repositoryInput, parseSource, githubApi, sha256, errorMessage, secureUrl } = require('../out/model');
const { fixture, token, makeVsix, install, id } = require('./fixtures.cjs');

const source = { kind: 'github', api: githubApi, repository: 'owner/repo', auth: 'token' };

function release(name, version, releaseId = 1, preview = false) {
	return {
		id: releaseId, tag_name: 'build-' + releaseId, prerelease: preview, draft: false,
		assets: [{ id: releaseId + 100, name: `${name}-${version}.vsix`, state: 'uploaded', size: 2340, updated_at: new Date(releaseId * 1000).toISOString() }]
	};
}

test('GitHub release selection handles multiple packages, channels, platforms, drafts and same-version rebuilds', () => {
	const builds = releaseAssets(source, [
		release(id, '1.1.0', 2), release(id, '1.1.0', 3),
		release('another', '5.0.0'), release(id, '2.0.0', 4, true),
		release(id, '1.4.0-linux-x64'), release(id, '1.2.0-darwin-arm64'),
		{ ...release(id, '3.0.0'), draft: true }
	]);
	assert.equal(selectBuilds(builds, 'stable', 'darwin-arm64', id)[0].version, '1.2.0');
	assert.equal(selectBuilds(builds, 'preview', 'darwin-arm64', id)[0].version, '2.0.0');
	assert.equal(selectBuilds(builds, 'stable', 'linux-x64', id)[0].version, '1.4.0');
	const ranked = selectBuilds(builds, 'stable', 'win32-x64', id);
	assert.equal(ranked.length, 2);
	assert.equal(ranked[0].tag, 'build-3');
	assert.notEqual(ranked[0].key, ranked[1].key);
	assert.equal(ranked[0].asset, 'https://api.github.com/repos/owner/repo/releases/assets/103');
	assert.equal(assetName('extension-darwin-arm64-1.2.3.vsix').series, 'extension');
	assert.equal(assetName('extension.vsix').version, '');
	assert.equal(assetName('../bad.vsix'), undefined);
});

test('source input and export remove credentials and reject unsafe URLs', () => {
	assert.equal(repositoryName('https://github.com/Fred-Ko/codex-history-viewer.git'), 'Fred-Ko/codex-history-viewer');
	for (const input of ['../repo', 'owner/..', 'https://othersite.com/owner/repo', 'owner/repo?access_token=x', 'https://user:secret@github.com/owner/repo']) {
		assert.throws(() => repositoryName(input));
	}
	for (const input of ['file:///etc/passwd', 'http://github.com', 'data:text/plain,invalid']) {
		assert.throws(() => secureUrl(input));
	}
	const exported = parseSource({ ...source, account: 'secret', token: 'not-exported' });
	assert.deepEqual(exported, { ...source, auth: 'public' });
	assert.doesNotMatch(errorMessage(new Error('https://x.dev?secret=123 Bearer secret ghp_hidden')), /secret|hidden/);
});

test('authenticated release download follows redirect without sending credentials to object storage', async t => {
	const f = await fixture(t);
	await f.make('1.0.0');
	const data = await readFile(f.source.path);
	const releases = [release(id, '1.0.0')];
	releases[0].assets[0].digest = 'sha256:' + sha256(data);
	const calls = [];
	t.mock.method(globalThis, 'fetch', async (url, init) => {
		calls.push([url.host, init.headers.Authorization, init.headers.Accept]);
		if (url.pathname.endsWith('/releases')) {
			return Response.json(releases);
		}
		if (url.host === 'api.github.com') {
			return new Response(null, { status: 302, headers: { location: 'https://assets.example.org/build?signature=private' } });
		}
		return new Response(data);
	});
	f.manager.sources = new Sources(new HttpClient(), async () => 'test-token', f.editor.version, 'darwin-arm64');
	const [candidate] = await f.manager.builds(source, 'stable', token);
	await f.manager.register(source, candidate, 'stable', token, install);
	assert.deepEqual(calls, [
		['api.github.com', 'Bearer test-token', 'application/json'],
		['api.github.com', 'Bearer test-token', 'application/octet-stream'],
		['assets.example.org', undefined, 'application/octet-stream']
	]);
	assert.doesNotMatch(JSON.stringify(f.storage.state), /test-token|signature=private|https:.*releases\/assets/);
	assert.equal(f.storage.state.entries[0].current.hash, sha256(data));
});

test('foreign hosts cannot request the GitHub session token', async () => {
	const sources = new Sources(new HttpClient(), async () => assert.fail('Must not retrieve session credentials'), '1.152.0', 'linux-x64');
	await assert.rejects(sources.list({ ...source, auth: 'session', api: 'https://untrusted.example.org' }, token), /github.com/);
});

test('gallery filters incompatible versions and honors prerelease metadata', async () => {
	const gallery = { json: async (url, _, options) => {
		assert.equal(url, 'https://open-vsx.org/vscode/gallery/extensionquery');
		assert.equal(options.body.filters[0].criteria[0].value, id);
		const version = (v, engine, preview) => ({
			version: v,
			files: [{ assetType: 'Microsoft.VisualStudio.Services.VSIXPackage', source: 'https://open-vsx.org/file.vsix' }],
			properties: [{ key: 'Microsoft.VisualStudio.Code.Engine', value: engine }, { key: 'Microsoft.VisualStudio.Code.PreRelease', value: String(preview) }]
		});
		return { results: [{ extensions: [{ publisher: { publisherName: 'Example' }, extensionName: 'hub-test', versions: [
			version('1.0.0', '^1.90.0', false), version('1.1.0', '^1.91.0', true), version('1.2.0', '^2.0.0', false)
		] }] }] };
	} };
	const provider = new Sources(gallery, async () => undefined, '1.152.0', 'linux-x64');
	const builds = await provider.list({ kind: 'openvsx', id }, token);
	assert.equal(selectBuilds(builds, 'stable', 'linux-x64')[0].version, '1.0.0');
	assert.equal(selectBuilds(builds, 'preview', 'linux-x64')[0].version, '1.1.0');
});

test('local directory scans package metadata, including one-level subdirectories', async t => {
	const f = await fixture(t);
	await f.make('1.0.0');
	await mkdir(join(f.root, id));
	await makeVsix(join(f.root, id, 'new.vsix'), '1.10.0');
	await makeVsix(join(f.root, 'other.vsix'), '1.2.0');
	await writeFile(join(f.root, 'broken.vsix'), 'bad zip');
	const versions = await f.manager.builds({ kind: 'directory', path: f.root }, 'stable', token, id);
	assert.deepEqual(versions.map(item => item.version), ['1.10.0', '1.2.0', '1.0.0']);
});

test('rate limited hosts are backed off and HTTP redirects to non-HTTPS fail closed', async t => {
	const client = new HttpClient();
	let calls = 0;
	t.mock.method(globalThis, 'fetch', async url => {
		calls++;
		return url.host === 'limit.example.com' ? new Response(null, { status: 429, headers: { 'retry-after': '60' } }) :
			new Response(null, { status: 302, headers: { location: 'http://insecure.example.com' } });
	});
	await assert.rejects(client.json('https://limit.example.com', token), /Rate limit/);
	await assert.rejects(client.json('https://limit.example.com', token), /Rate limit/);
	assert.equal(calls, 1);
	await assert.rejects(client.json('https://redirect.example.com', token), /HTTPS/);
});

test('a release URL selects the requested tag once and continues tracking stable rebuilds', async t => {
	const f = await fixture(t);
	const { repository, tag } = repositoryInput('https://github.com/owner/repo/releases/tag/v0.1.2-build.1');
	assert.equal(repository, source.repository);
	assert.equal(tag, 'v0.1.2-build.1');
	const first = { ...release('hub-test', '0.1.2-build.1', 1), tag_name: tag };
	const second = { ...release('hub-test', '0.1.2-build.2', 2), tag_name: 'v0.1.2-build.2' };
	const calls = [];
	await f.make('0.1.2');
	const original = await readFile(f.source.path);
	await f.make('0.1.2', {}, 'second build');
	const rebuilt = await readFile(f.source.path);
	first.assets[0].digest = 'sha256:' + sha256(original);
	second.assets[0].digest = 'sha256:' + sha256(rebuilt);
	t.mock.method(globalThis, 'fetch', async (url, init) => {
		assert.equal(init.headers.Authorization, 'Bearer test-token');
		calls.push(url.pathname);
		switch (url.pathname) {
			case '/repos/owner/repo/releases/tags/v0.1.2-build.1': return Response.json(first);
			case '/repos/owner/repo/releases': return Response.json([second, first]);
			case '/repos/owner/repo/releases/assets/101': return new Response(original);
			case '/repos/owner/repo/releases/assets/102': return new Response(rebuilt);
			default: throw new Error('Unexpected request.');
		}
	});
	f.manager.sources = new Sources(new HttpClient(), async () => 'test-token', f.editor.version, 'darwin-arm64');
	const [candidate] = await f.manager.builds(source, 'stable', token, undefined, { tag });
	assert.equal(candidate.version, '0.1.2');
	await f.manager.register(source, candidate, 'stable', token, install);
	assert.equal(f.manager.entry(id).current.tag, tag);
	assert.deepEqual(f.manager.entry(id).source, source);
	await f.run('auto');
	await f.run('auto');
	assert.deepEqual(f.history, ['0.1.2', '0.1.2']);
	assert.equal(f.manager.entry(id).current.hash, sha256(rebuilt));
	assert.equal(f.manager.entry(id).current.tag, second.tag_name);
	assert.equal(calls.filter(call => call.includes('/tags/')).length, 1);
});

test('release build labels keep version, prerelease and URL checks intact', async t => {
	const f = await fixture(t);
	const stable = release('hub-test', '0.1.2-build.1', 1);
	const [candidate] = releaseAssets(source, [stable]);
	assert.equal(selectBuilds(releaseAssets(source, [{ ...stable, prerelease: true }]), 'stable', 'linux-x64').length, 0);
	assert.equal(selectBuilds(releaseAssets(source, [release('hub-test', '0.1.2-beta.1')]), 'stable', 'linux-x64').length, 0);
	t.mock.method(f.manager.sources, 'download', async (_source, _build, destination) => writeFile(destination, await readFile(f.source.path)));
	await f.make('0.1.3');
	await assert.rejects(f.manager.register(source, candidate, 'stable', token, install), /version mismatch/);
	await f.make('0.1.2-build.1');
	await assert.rejects(f.manager.register(source, candidate, 'stable', token, install), /pre-release/);
	assert.deepEqual(f.history, []);
	await f.manager.register(source, candidate, 'preview', token, install);
	assert.equal(f.manager.entry(id).current.version, '0.1.2-build.1');
	assert.equal(repositoryInput('https://github.com/owner/repo/releases/tag/rel%2Fv1').tag, 'rel/v1');
	for (const url of ['https://different.example.org/owner/repo/releases/tag/v1', 'https://github.com/owner/repo/releases/tag/', 'https://github.com/owner/repo/releases/tag/v1?token=secret', 'https://github.com/owner/repo/releases/tag/v1%2F..%2Fsecret']) {
		assert.throws(() => repositoryInput(url));
	}
});

test('tag lookup rejects unrelated releases and explains a preview-only result', async t => {
	const f = await fixture(t);
	const tag = 'rel/v1';
	const item = release('hub-test', '1.0.0', 1, true);
	t.mock.method(globalThis, 'fetch', async url => {
		assert.equal(url.pathname, '/repos/owner/repo/releases/tags/rel%2Fv1');
		return Response.json(item);
	});
	f.manager.sources = new Sources(new HttpClient(), async () => 'test-token', f.editor.version, 'darwin-arm64');
	const lookup = channel => f.manager.builds(source, channel, token, undefined, { tag });
	await assert.rejects(lookup('stable'), /does not match/);
	item.tag_name = tag;
	await assert.rejects(lookup('stable'), /Include Pre-Releases/);
	assert.equal((await lookup('preview'))[0].tag, tag);
});
