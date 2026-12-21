/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import { crc32 } from 'node:zlib';
import * as semver from 'semver';
import * as yauzl from 'yauzl';
import type { CancellationToken } from 'vscode';
import { maxPackageSize, validId, type PackageInfo } from './model';

export function checkCancelled(token: CancellationToken): void {
	if (token.isCancellationRequested) {
		throw new Error('Canceled');
	}
}

export async function fileHash(file: string, token: CancellationToken): Promise<string> {
	const hash = createHash('sha256');
	let size = 0;
	for await (const chunk of fs.createReadStream(file)) {
		checkCancelled(token);
		size += chunk.length;
		if (size > maxPackageSize) {
			throw new Error('VSIX exceeds the 256 MB limit.');
		}
		hash.update(chunk);
	}
	return hash.digest('hex');
}

const metadataNames = new Set(['extension/package.json', 'extension/package.nls.json', 'extension.vsixmanifest']);

/** Validate before asking the editor to replace an installed version, without extracting to disk. */
async function readMetadata(file: string, token: CancellationToken, verifyAll: boolean): Promise<Map<string, string>> {
	const metadata = new Map<string, string>();
	const paths = new Set<string>();
	let total = 0;
	const read = async (zip: yauzl.ZipFile, entry: yauzl.Entry) => {
		checkCancelled(token);
		const name = entry.fileName;
		const key = name.normalize('NFC').toLowerCase();
		total += entry.uncompressedSize;
		if (paths.has(key) || /[\x00-\x1f:\\]|(^|\/)\.{1,2}(\/|$)/.test(name) ||
			entry.isEncrypted() || ((entry.externalFileAttributes >>> 16) & 0o170000) === 0o120000) {
			throw new Error('Unsafe or duplicate path in VSIX.');
		}
		paths.add(key);
		if (total > 1024 ** 3 || paths.size > 50000 || (metadataNames.has(key) && entry.uncompressedSize > 8 * 1024 ** 2)) {
			throw new Error('VSIX exceeds safe extraction limits.');
		}
		if (name.endsWith('/') || (!verifyAll && !metadataNames.has(name))) {
			return;
		}
		const stream = await new Promise<NodeJS.ReadableStream>((resolve, reject) => {
			zip.openReadStream(entry, (error, input) => error ? reject(error) : resolve(input));
		});
		let crc = 0;
		const parts: Buffer[] = [];
		for await (const chunk of stream) {
			checkCancelled(token);
			crc = crc32(chunk, crc);
			if (metadataNames.has(name)) {
				parts.push(Buffer.from(chunk));
			}
		}
		if (crc !== entry.crc32) {
			throw new Error('VSIX contains corrupted data.');
		}
		if (metadataNames.has(name)) {
			metadata.set(name, Buffer.concat(parts).toString('utf8').replace(/^\uFEFF/, ''));
		}
	};

	await new Promise<void>((resolve, reject) => {
		yauzl.open(file, { lazyEntries: true, strictFileNames: true }, (error, zip) => {
			if (error) {
				reject(error);
				return;
			}
			zip.on('error', reject);
			zip.on('end', resolve);
			zip.on('entry', (entry: yauzl.Entry) => {
				read(zip, entry).then(() => zip.readEntry(), reason => {
					zip.close();
					reject(reason);
				});
			});
			zip.readEntry();
		});
	});
	return metadata;
}

export async function inspectVsix(file: string, editor: string, platform: string, token: CancellationToken, verifyAll = true): Promise<PackageInfo> {
	checkCancelled(token);
	const stat = await fs.promises.stat(file);
	if (!stat.isFile() || stat.size > maxPackageSize) {
		throw new Error('Expected a VSIX file of at most 256 MB.');
	}
	const files = await readMetadata(file, token, verifyAll);
	const pkg = JSON.parse(files.get('extension/package.json') ?? '{}');
	const xml = files.get('extension.vsixmanifest');
	if (!xml || typeof pkg?.publisher !== 'string' || typeof pkg.name !== 'string' || !semver.valid(pkg.version)) {
		throw new Error('Invalid VSIX manifest, publisher, name or version.');
	}
	const id = validId(`${pkg.publisher}.${pkg.name}`);
	const identity = /<Identity\b[^>]*>/i.exec(xml)?.[0] ?? '';
	const attribute = (name: string) => new RegExp(`\\s${name}\\s*=\\s*["']([^"']+)["']`, 'i').exec(identity)?.[1];
	if (attribute('Id')?.toLowerCase() !== pkg.name.toLowerCase() || attribute('Publisher')?.toLowerCase() !== pkg.publisher.toLowerCase() || attribute('Version') !== pkg.version) {
		throw new Error('VSIX identity does not match extension/package.json.');
	}
	if (id === 'vscode.extension-hub') {
		throw new Error('Extension Hub cannot manage itself.');
	}
	const target = attribute('TargetPlatform');
	if (target && target !== 'universal' && target !== platform) {
		throw new Error(`This VSIX targets ${target}, not ${platform}.`);
	}
	if (typeof pkg.engines?.vscode !== 'string' || !semver.satisfies(editor, pkg.engines.vscode, { includePrerelease: true })) {
		throw new Error(`${id} requires VS Code ${pkg.engines?.vscode ?? '(unspecified)'}.`);
	}
	const translations = JSON.parse(files.get('extension/package.nls.json') ?? '{}');
	const label = (value: unknown, fallback: string): string => {
		if (typeof value === 'string' && /^%.+%$/.test(value)) {
			value = translations?.[value.slice(1, -1)];
		}
		return typeof value === 'string' ? value.replace(/[\u0000-\u001f\u202a-\u202e\u2066-\u2069]/g, ' ').slice(0, 500) : fallback;
	};
	const dependencies = [...new Set<string>([...(pkg.extensionDependencies ?? []), ...(pkg.extensionPack ?? [])].map(validId))];
	return { id, version: pkg.version, title: label(pkg.displayName, pkg.name), description: label(pkg.description, ''), dependencies };
}

export function verifyPackage(info: PackageInfo, expectedId?: string, version?: string): void {
	if (expectedId && expectedId.toLowerCase() !== info.id) {
		throw new Error(`Package identity mismatch. Expected ${expectedId}, received ${info.id}.`);
	}
	if (version && info.version !== version) {
		throw new Error(`Package version mismatch. Expected ${version}, received ${info.version}.`);
	}
}
