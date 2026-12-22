/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { Stats } from 'node:fs';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as semver from 'semver';
import type { CancellationToken } from 'vscode';
import { assetName, githubApi, maxPackageSize, secureUrl, sha256, type Candidate, type GitSource, type Source } from './model';
import { HttpClient } from './network';
import { checkCancelled, fileHash, inspectVsix } from './vsix';

export interface RemoteFileAccess {
	list(dir: string): Promise<{ name: string; isFile(): boolean; isDirectory(): boolean }[]>;
	stat(file: string): Promise<Pick<Stats, 'ino' | 'size' | 'mtimeMs' | 'ctimeMs'>>;
	copy(file: string, destination: string): Promise<void>;
	stage<T>(file: string, work: (temp: string) => Promise<T>): Promise<T>;
}

export interface ReleaseQuery {
	history?: boolean;
	tag?: string;
}

interface Release {
	id: number;
	tag_name: string;
	body?: string;
	prerelease: boolean;
	draft: boolean;
	published_at: string;
	assets: {
		id: number;
		name: string;
		size: number;
		state?: string;
		browser_download_url: string;
		updated_at: string;
		digest?: string;
	}[];
}

interface GalleryResult {
	results: {
		extensions: {
			publisher: { publisherName: string };
			extensionName: string;
			versions: {
				version: string;
				targetPlatform?: string;
				lastUpdated?: string;
				properties?: { key: string; value: string }[];
				files: { assetType: string; source: string }[];
			}[];
		}[];
	}[];
}

export function releaseAssets(source: GitSource, releases: Release[]): Candidate[] {
	const builds: Candidate[] = [];
	for (const release of releases) {
		if (release.draft || !Array.isArray(release.assets)) {
			continue;
		}
		for (const asset of release.assets) {
			const parsed = assetName(asset.name);
			if (!parsed || asset.size > maxPackageSize || (asset.state && asset.state !== 'uploaded') || !Number.isSafeInteger(asset.id)) {
				continue;
			}
			const digest = asset.digest?.match(/^sha256:([a-f0-9]{64})$/i)?.[1].toLowerCase();
			if (asset.digest && !digest) {
				throw new Error('Unsupported release checksum.');
			}
			// A -build.N suffix can identify a published artifact without changing the VSIX version.
			const build = /^(\d+\.\d+\.\d+)-build\.\d+$/.exec(parsed.version);
			const key = sha256([source.api, source.repository, release.id, asset.id, asset.updated_at, digest].join('|'));
			const url = source.kind === 'github'
				? `${source.api}/repos/${source.repository}/releases/assets/${asset.id}`
				: secureUrl(asset.browser_download_url).href;
			builds.push({
				...parsed, key, digest, name: asset.name, asset: url,
				version: build?.[1] ?? parsed.version, fileVersion: build ? parsed.version : undefined,
				date: Date.parse(asset.updated_at || release.published_at) || 0,
				tag: release.tag_name, preview: !!release.prerelease, notes: release.body?.slice(0, 12000)
			});
		}
	}
	return builds;
}

function galleryAssets(data: GalleryResult, id: string, editor: string): Candidate[] {
	const result: Candidate[] = [];
	const item = data.results[0]?.extensions?.find(e => `${e.publisher.publisherName}.${e.extensionName}`.toLowerCase() === id);
	for (const version of item?.versions ?? []) {
		const prop = (key: string) => version.properties?.find(p => p.key === `Microsoft.VisualStudio.Code.${key}`)?.value;
		const engine = prop('Engine');
		const file = version.files?.find(f => f.assetType === 'Microsoft.VisualStudio.Services.VSIXPackage');
		if (!file?.source || !semver.valid(version.version) || (engine && !semver.satisfies(editor, engine, { includePrerelease: true }))) {
			continue;
		}
		const asset = secureUrl(file.source).href;
		const platform = version.targetPlatform || 'universal';
		const name = `${id}-${version.version}.vsix`;
		result.push({
			key: sha256(`${name}:${platform}:${version.lastUpdated ?? ''}`), name, version: version.version,
			tag: version.version, asset, date: Date.parse(version.lastUpdated ?? '') || 0, series: id,
			preview: prop('PreRelease') === 'true', platform
		});
	}
	return result;
}

export class Sources {
	private readonly localCache = new Map<string, { stamp: string; build: Candidate }>();
	constructor(
		private readonly client: HttpClient,
		private readonly credential: (source: GitSource) => Promise<string | undefined>,
		private readonly editor: string,
		readonly platform: string,
		private readonly remote?: RemoteFileAccess,
	) { }

	private async authorization(source: GitSource): Promise<string | undefined> {
		if (source.auth === 'public') {
			return undefined;
		}
		if (source.auth === 'session' && (source.api !== githubApi || source.kind !== 'github')) {
			throw new Error('GitHub sign-in is limited to github.com.');
		}
		const key = await this.credential(source);
		if (!key) {
			throw new Error('Credentials unavailable. Sign in or update the access token.');
		}
		return `${source.kind === 'github' ? 'Bearer' : 'token'} ${key}`;
	}

	async repositories(source: GitSource, page: number, token: CancellationToken) {
		const authorization = await this.authorization(source);
		return this.client.json<{ full_name: string; private: boolean }[]>(
			`${source.api}/user/repos?sort=updated&per_page=100&page=${page}`, token, { authorization }
		);
	}

	async list(source: Source, token: CancellationToken, { history, tag }: ReleaseQuery = {}): Promise<Candidate[]> {
		checkCancelled(token);
		switch (source.kind) {
			case 'github':
			case 'forgejo': {
				const authorization = await this.authorization(source);
				if (tag) {
					const url = `${source.api}/repos/${source.repository}/releases/tags/${encodeURIComponent(tag)}`;
					const release = await this.client.json<Release>(url, token, { authorization, accept: 'application/json' });
					if (release.tag_name !== tag) {
						throw new Error('The requested release tag does not match the response.');
					}
					return releaseAssets(source, [release]);
				}
				const items: Candidate[] = [];
				const count = source.kind === 'forgejo' ? 50 : 100;
				for (let page = 1; page <= (history ? 10 : 1); page++) {
					const url = `${source.api}/repos/${source.repository}/releases?${source.kind === 'github' ? 'per_page' : 'limit'}=${count}&page=${page}`;
					const releases = await this.client.json<Release[]>(url, token, { authorization, accept: 'application/json' });
					items.push(...releaseAssets(source, releases));
					if (releases.length < count) {
						break;
					}
				}
				return items;
			}
			case 'url': {
				const headers = await this.client.metadata(source.url, token);
				const name = path.basename(new URL(source.url).pathname);
				const parsed = assetName(name);
				const date = Date.parse(headers.get('last-modified') ?? '') || 0;
				const signature = headers.get('etag') || date;
				if (!parsed || !signature) {
					throw new Error('Direct VSIX links require a filename and an ETag or Last-Modified header.');
				}
				return [{ ...parsed, key: sha256(`${source.url}|${signature}`), date, tag: parsed.version || name, name, asset: source.url, preview: false }];
			}
			case 'marketplace':
			case 'openvsx': {
				const api = source.kind === 'openvsx' ? 'https://open-vsx.org/vscode/gallery' : source.api;
				const data = await this.client.json<GalleryResult>(`${api}/extensionquery`, token, {
					accept: 'application/json;api-version=3.0-preview.1',
					body: {
						filters: [{ criteria: [{ filterType: 7, value: source.id }], pageNumber: 1, pageSize: 1 }],
						assetTypes: ['Microsoft.VisualStudio.Services.VSIXPackage'],
						// Versions, files, properties, validated extensions and asset URIs.
						flags: 0x1 | 0x2 | 0x10 | 0x20 | 0x80
					}
				});
				return galleryAssets(data, source.id, this.editor);
			}
			case 'file':
			case 'directory': return this.local(source, token);
		}
	}

	private async local(source: Extract<Source, { path: string }>, token: CancellationToken): Promise<Candidate[]> {
		const remote = source.remote ? this.remote : undefined;
		if (source.remote && !remote) {
			throw new Error('Connect to the remote host to read this source.');
		}
		const paths = remote ? path.posix : path;
		const files: string[] = [];
		const scan = async (dir: string, descend: boolean) => {
			const children = remote ? await remote.list(dir) : await fs.readdir(dir, { withFileTypes: true });
			for (const entry of children) {
				checkCancelled(token);
				const file = paths.join(dir, entry.name);
				if (entry.isFile() && entry.name.toLowerCase().endsWith('.vsix')) {
					files.push(file);
				} else if (descend && entry.isDirectory() && !entry.name.startsWith('.')) {
					await scan(file, false);
				}
			}
		};
		if (source.kind === 'file') {
			files.push(source.path);
		} else {
			await scan(source.path, true);
		}
		const result: Candidate[] = [];
		let lastError: unknown;
		for (const file of files) {
			checkCancelled(token);
			try {
				const key = remote ? 'remote:' + file : file;
				const stat = remote ? await remote.stat(file) : await fs.stat(file);
				const stamp = `${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`;
				const cached = this.localCache.get(key);
				if (cached?.stamp === stamp) {
					result.push(cached.build);
					continue;
				}
				const inspect = async (temp: string) => ({
					info: await inspectVsix(temp, this.editor, this.platform, token, false),
					digest: await fileHash(temp, token)
				});
				const { info, digest } = remote ? await remote.stage(file, inspect) : await inspect(file);
				const build: Candidate = {
					series: info.id, version: info.version, platform: this.platform, key: digest, digest,
					name: paths.basename(file), asset: file, date: stat.mtimeMs, tag: info.version, preview: !!semver.prerelease(info.version)
				};
				// This only caches discovery. The staged file is hashed and checked again on every install.
				if (this.localCache.size >= 512) {
					this.localCache.delete(this.localCache.keys().next().value!);
				}
				this.localCache.set(key, { stamp, build });
				result.push(build);
			} catch (error) {
				checkCancelled(token);
				lastError = error;
			}
		}
		if (!result.length && lastError) {
			throw lastError;
		}
		return result;
	}

	async download(source: Source, candidate: Candidate, destination: string, token: CancellationToken): Promise<void> {
		checkCancelled(token);
		if (source.kind === 'directory' || source.kind === 'file') {
			if (source.remote) {
				if (!this.remote) {
					throw new Error('Connect to the remote host to read this source.');
				}
				return this.remote.copy(candidate.asset, destination);
			}
			await fs.copyFile(candidate.asset, destination, fs.constants.COPYFILE_EXCL);
			return;
		}
		let auth: string | undefined;
		if ((source.kind === 'github' || source.kind === 'forgejo') && secureUrl(candidate.asset).origin === secureUrl(source.api).origin) {
			auth = await this.authorization(source);
		}
		await this.client.download(candidate.asset, destination, token, auth);
	}
}
