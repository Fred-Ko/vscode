/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { createWriteStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { setTimeout as delay } from 'node:timers/promises';
import type { CancellationToken } from 'vscode';
import { maxPackageSize, secureUrl } from './model';
import { checkCancelled } from './vsix';

type Options = { authorization?: string; body?: object; accept?: string; head?: boolean };

export class HttpClient {
	private readonly limits = new Map<string, number>();

	private readonly nextRequest = new Map<string, number>();

	constructor(private readonly progress?: (message: string) => void, private readonly interval: () => number = () => 0) { }

	async metadata(endpoint: string, token: CancellationToken): Promise<Headers> {
		return this.request(endpoint, token, { head: true }, maxPackageSize, async (_body, headers) => headers);
	}

	async json<T>(endpoint: string, token: CancellationToken, options: Options = {}): Promise<T> {
		return this.request(endpoint, token, options, 16 * 1024 * 1024, async chunks => {
			const parts: Buffer[] = [];
			for await (const part of chunks) {
				parts.push(part);
			}
			try {
				return JSON.parse(Buffer.concat(parts).toString('utf8'));
			} catch {
				throw new Error('The service did not return valid JSON.');
			}
		});
	}

	async download(url: string, destination: string, token: CancellationToken, authorization?: string): Promise<void> {
		await this.request(url, token, { authorization, accept: 'application/octet-stream' }, maxPackageSize,
			body => pipeline(body, createWriteStream(destination, { flags: 'wx', mode: 0o600 })));
	}

	private async request<T>(value: string, token: CancellationToken, options: Options, limit: number,
		read: (chunks: AsyncIterable<Buffer>, headers: Headers) => Promise<T>): Promise<T> {
		checkCancelled(token);
		let url = secureUrl(value);
		const controller = new AbortController();
		const timeout = setTimeout(() => controller.abort(), limit === maxPackageSize ? 180000 : 30000);
		const subscription = token.onCancellationRequested(() => controller.abort());
		const headers: Record<string, string> = {
			Accept: options.accept ?? 'application/vnd.github+json',
			'User-Agent': 'VSKode-Extension-Hub',
		};
		if (options.authorization) {
			headers.Authorization = options.authorization;
		}
		if (options.body) {
			headers['Content-Type'] = 'application/json';
		}
		try {
			for (let attempt = 0; attempt < 6; attempt++) {
				const until = this.limits.get(url.origin);
				if (until && until > Date.now()) {
					throw new Error(`Rate limit at ${url.host}. Retry after ${new Date(until).toLocaleTimeString()}.`);
				}
				const wait = (this.nextRequest.get(url.origin) ?? 0) - Date.now();
				if (wait > 0) {
					await delay(wait, undefined, { signal: controller.signal });
				}
				this.nextRequest.set(url.origin, Date.now() + this.interval());
				let response: Response;
				try {
					response = await fetch(url, {
						headers, method: options.head ? 'HEAD' : options.body ? 'POST' : 'GET', body: options.body ? JSON.stringify(options.body) : undefined,
						signal: controller.signal, redirect: 'manual', credentials: 'omit'
					});
				} catch {
					if (!attempt && !controller.signal.aborted) {
						await delay(500, undefined, { signal: controller.signal });
						continue;
					}
					throw new Error(`Unable to connect to ${url.host}. Check the network and proxy settings.`);
				}
				if ([301, 302, 303, 307, 308].includes(response.status) && response.headers.has('location') && !options.body) {
					await response.body?.cancel();
					const next = secureUrl(new URL(response.headers.get('location')!, url).href);
					if (next.origin !== url.origin) {
						delete headers.Authorization;
					}
					url = next;
					continue;
				}
				if (!response.ok || (!options.head && !response.body)) {
					await response.body?.cancel();
					if (response.status === 429 || response.headers.get('x-ratelimit-remaining') === '0') {
						const reset = Number(response.headers.get('x-ratelimit-reset')) * 1000;
						const seconds = Number(response.headers.get('retry-after')) || 60;
						this.limits.set(url.origin, reset || Date.now() + seconds * 1000);
						continue;
					}
					if (response.status >= 500 && !attempt) {
						await delay(800, undefined, { signal: controller.signal });
						continue;
					}
					const hint = [401, 403, 404].includes(response.status) ? ' Check repository access and credentials.' : '';
					throw new Error(`${url.host} returned HTTP ${response.status}.${hint}`);
				}
				if (Number(response.headers.get('content-length')) > limit) {
					await response.body?.cancel();
					throw new Error('Download is too large.');
				}
				return await read(this.chunks(response, limit, token), response.headers);
			}
			throw new Error('Too many redirects or API requests.');
		} catch (error) {
			checkCancelled(token);
			if (controller.signal.aborted) {
				throw new Error(`Request to ${url.host} timed out.`);
			}
			throw error;
		} finally {
			clearTimeout(timeout);
			subscription.dispose();
			controller.abort();
		}
	}

	private async *chunks(response: Response, limit: number, token: CancellationToken): AsyncIterable<Buffer> {
		let received = 0;
		let lastReport = 0;
		const total = Number(response.headers.get('content-length'));
		const reader = response.body!.getReader();
		try {
			while (true) {
				checkCancelled(token);
				const { value, done } = await reader.read();
				if (done) {
					return;
				}
				received += value.byteLength;
				if (received > limit) {
					throw new Error('Download is too large.');
				}
				if (limit === maxPackageSize && this.progress && Date.now() - lastReport > 250) {
					lastReport = Date.now();
					const percent = total > 0 ? ` (${Math.min(100, Math.round(received / total * 100))}%)` : '';
					this.progress(`Downloading ${(received / 1048576).toFixed(1)} MB${percent}`);
				}
				yield Buffer.from(value);
			}
		} finally {
			reader.releaseLock();
		}
	}
}
