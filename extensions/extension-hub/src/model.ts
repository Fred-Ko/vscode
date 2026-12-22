/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { createHash } from 'node:crypto';
import * as path from 'node:path';
import * as semver from 'semver';

export type GitSource = {
	kind: 'github' | 'forgejo';
	api: string;
	repository: string;
	auth: 'public' | 'session' | 'token';
	account?: string;
};

export type Source = GitSource
	| { kind: 'openvsx'; id: string }
	| { kind: 'url'; url: string }
	| { kind: 'marketplace'; api: string; id: string }
	| { kind: 'file' | 'directory'; path: string; remote?: true };

export type Channel = 'stable' | 'preview';

export interface Build {
	key: string;
	version: string;
	name: string;
	date: number;
	tag: string;
	preview: boolean;
	digest?: string;
}

/** URLs (including signed redirects) are never part of saved build metadata. */
export interface Candidate extends Build {
	fileVersion?: string;
	asset: string;
	series: string;
	platform: string;
	notes?: string;
}

export interface PackageInfo {
	id: string;
	version: string;
	title: string;
	description: string;
	dependencies: string[];
}

export interface InstalledBuild extends Build {
	hash: string;
}

export interface Entry {
	fallback?: { source: Source; series: string };
	usingFallback?: boolean;
	info: PackageInfo;
	source: Source;
	series: string;
	channel: Channel;
	groups: string[];
	paused: boolean;
	autoUpdate: boolean;
	pinned: boolean;
	current?: InstalledBuild;
	previous: InstalledBuild[];
	latest?: Build;
	checked?: number;
	error?: string;
	ignored?: string;
	removed?: boolean;
}

export interface Activity {
	date: number;
	id: string;
	message: string;
	failed: boolean;
}

export interface Library {
	version: 1;
	entries: Entry[];
	activity: Activity[];
	lastCheck?: number;
}

export const githubApi = 'https://api.github.com';
export const idPattern = /^[a-z0-9][a-z0-9-]*\.[a-z0-9][a-z0-9-]*$/i;
export const checksumPattern = /^[a-f0-9]{64}$/;
export const maxPackageSize = 256 * 1024 * 1024;

export function sha256(value: string | Uint8Array): string {
	return createHash('sha256').update(value).digest('hex');
}

export function secureUrl(value: string): URL {
	const url = new URL(value);
	if (url.protocol !== 'https:' || url.username || url.password || url.hash) {
		throw new Error('A secure HTTPS URL without embedded credentials is required.');
	}
	return url;
}

export function repositoryName(input: string, host = 'github.com'): string {
	return repositoryInput(input, host).repository;
}

export function repositoryInput(input: string, host = 'github.com'): { repository: string; tag?: string } {
	let value = input.trim();
	let tag: string | undefined;
	if (value.includes('://')) {
		const url = secureUrl(value);
		if (url.host !== host || url.search) {
			throw new Error(`Enter a repository on ${host}.`);
		}
		value = url.pathname.slice(1).replace(/\/$/, '');
		const release = /^([^/]+\/[^/]+)\/releases\/tag\/(.+)$/.exec(value);
		if (release) {
			value = release[1];
			tag = decodeURIComponent(release[2]);
			if (/[\s\x00-\x1f\\?#]/.test(tag) || tag.split('/').some(part => !part || part === '.' || part === '..')) {
				throw new Error('Invalid release tag.');
			}
		}
	}
	value = value.replace(/\/$/, '').replace(/\.git$/, '');
	if (!/^[\w-]+\/[\w.-]+$/.test(value) || /^\.+$/.test(value.split('/')[1])) {
		throw new Error('Enter owner/repository, a repository URL or a release URL.');
	}
	return { repository: value, tag };
}

export function sourceLabel(source: Source): string {
	switch (source.kind) {
		case 'github':
		case 'forgejo': return source.repository;
		case 'marketplace': return new URL(source.api).host;
		case 'openvsx': return 'Open VSX';
		case 'url': return new URL(source.url).host;
		default: return source.remote ? `Remote · ${source.path}` : source.path;
	}
}

export function sourceUrl(source: Source): string | undefined {
	switch (source.kind) {
		case 'github':
		case 'forgejo': return `${source.api === githubApi ? 'https://github.com' : secureUrl(source.api).origin}/${source.repository}`;
		case 'openvsx': return `https://open-vsx.org/extension/${source.id.replace('.', '/')}`;
		default: return undefined;
	}
}

export function sourceKey(source: Source): string {
	switch (source.kind) {
		case 'github':
		case 'forgejo': return `${source.kind}:${source.api}/${source.repository}`;
		case 'marketplace': return `${source.api}/${source.id}`;
		case 'openvsx': return `openvsx:${source.id}`;
		case 'url': return source.url;
		default: return `${source.remote ? 'remote:' : ''}${source.kind}:${source.path}`;
	}
}

export function buildOnly({ key, version, name, tag, date, digest, preview }: Build): Build {
	return { key, version, name, tag, date, digest, preview };
}

export function platformName(platform = process.platform, arch = process.arch): string {
	if (platform === 'linux' && process.report && !(process.report.getReport() as { header: { glibcVersionRuntime?: string } }).header.glibcVersionRuntime) {
		return `alpine-${arch}`;
	}
	return `${platform}-${arch === 'arm' ? 'armhf' : arch}`;
}

/** Match the VSIX file family independently of release tags (which may just contain a commit). */
export function assetName(name: string): { series: string; version: string; platform: string } | undefined {
	if (!/^[^/\\\x00-\x1f]+\.vsix$/i.test(name)) {
		return undefined;
	}
	const base = name.slice(0, -5);
	const target = /[-.](universal|web|(?:darwin|win32|linux|alpine)-(?:ia32|x64|arm64|armhf))$/i;
	const platform = target.exec(base)?.[1] ?? target.exec(base.replace(/-v?\d+\.\d+\.\d+.*$/, ''))?.[1] ?? 'universal';
	const plain = base.replace(target, '');
	const version = /-v?(\d+\.\d+\.\d+(?:-[\w.-]+)?(?:\+[\w.-]+)?)$/.exec(plain);
	const series = (version ? plain.slice(0, version.index) : plain).replace(target, '').toLowerCase();
	return { series, version: semver.valid(version?.[1]) ?? '', platform: platform.toLowerCase() };
}

export function selectBuilds(builds: Candidate[], channel: Channel, target: string, series?: string): Candidate[] {
	const matches = builds.filter(item =>
		(!series || item.series === series) &&
		(item.platform === 'universal' || item.platform === target) &&
		(channel === 'preview' || (!item.preview && !semver.prerelease(item.version)))
	);
	return matches.sort((a, b) => {
		const version = a.version && b.version ? semver.rcompare(a.version, b.version) : 0;
		return version || Number(b.platform === target) - Number(a.platform === target) || b.date - a.date;
	});
}

export function inactive(entry: Entry, installed: string | undefined): boolean {
	return !installed && !!entry.current && !entry.removed;
}

export function hasUpdate(entry: Entry, installed: string | undefined): boolean {
	const { current, latest } = entry;
	if (entry.paused || entry.pinned || entry.removed || !latest || !installed || !semver.valid(installed) || entry.ignored === latest.key) {
		return false;
	}
	if (semver.neq(latest.version, installed)) {
		return semver.gt(latest.version, installed);
	}
	// Adopted extensions have no verified build identity until the first managed install.
	return !!current && current.version === installed && current.key !== latest.key &&
		latest.date >= current.date && (!latest.digest || latest.digest !== current.hash);
}

export function canAutoUpdate(entry: Entry, installed: string | undefined): boolean {
	return !!entry.autoUpdate && !!entry.current && entry.current.version === installed && hasUpdate(entry, installed);
}

export function errorMessage(error: unknown): string {
	const message = error instanceof Error ? error.message : 'Unexpected error';
	return message.replace(/https?:\/\/\S+/gi, '[URL]').replace(/(?:Bearer |token |gh[pousr]_|github_pat_)\S+/gi, '[redacted]').slice(0, 400);
}

export function validId(value: unknown): string {
	if (typeof value !== 'string' || !idPattern.test(value)) {
		throw new Error('Enter an extension ID in publisher.name format.');
	}
	return value.toLowerCase();
}

/** Imported data identifies sources only. Never import credentials, installation history or automatic actions. */
export function parseSource(value: unknown): Source {
	const data = value as Partial<Record<'kind' | 'repository' | 'api' | 'path' | 'remote' | 'id' | 'url', unknown>>;
	if (data?.kind === 'github' || data?.kind === 'forgejo' || data?.kind === 'marketplace') {
		const url = secureUrl(String(data.api));
		if (url.search) {
			throw new Error('API addresses cannot contain query parameters.');
		}
		const api = url.href.replace(/\/$/, '');
		if (data.kind === 'marketplace') {
			return { kind: data.kind, api, id: validId(data.id) };
		}
		return { kind: data.kind, api, auth: 'public', repository: repositoryName(String(data.repository), url.host) };
	}
	if (data?.kind === 'url') {
		const url = secureUrl(String(data.url));
		if (url.search || !url.pathname.toLowerCase().endsWith('.vsix')) {
			throw new Error('Enter a permanent HTTPS link ending in .vsix without query parameters.');
		}
		return { kind: 'url', url: url.href };
	}
	if (data?.kind === 'openvsx') {
		return { kind: data.kind, id: validId(data.id) };
	}
	if ((data?.kind === 'file' || data?.kind === 'directory') && typeof data.path === 'string') {
		if (data.remote === true && path.posix.isAbsolute(data.path)) {
			return { kind: data.kind, path: data.path, remote: true };
		}
		if (data.remote === undefined && path.isAbsolute(data.path)) {
			return { kind: data.kind, path: data.path };
		}
	}
	throw new Error('Unsupported extension source.');
}
