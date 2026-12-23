/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { createPublicKey, verify } from 'crypto';
import { promises as fs } from 'fs';
import { CancellationToken } from '../../../base/common/cancellation.js';
import { buffer, validateZip } from '../../../base/node/zip.js';
import { TargetPlatform } from '../../extensions/common/extensions.js';
import { readBoundedResponse } from '../../request/common/request.js';
import { nodeRequest } from '../../request/node/requestService.js';
import { ExtensionSignatureVerificationCode } from '../common/extensionManagement.js';

const registryOrigin = 'https://open-vsx.org';

export function isOpenVSXGallery(serviceUrl: string | undefined): boolean {
	return serviceUrl === `${registryOrigin}/vscode/gallery` || serviceUrl === `${registryOrigin}/vscode/gallery/`;
}

async function readRegistryResponse(request: typeof nodeRequest, url: string, maxBytes: number): Promise<string> {
	const response = await request({ url, followRedirects: 0, timeout: 15000, strictSSL: true, callSite: 'openVSXSignatureVerification.readRegistryResponse' }, CancellationToken.None);
	if (response.res.statusCode !== 200) {
		response.stream.destroy();
		throw new Error(`Open VSX returned HTTP ${response.res.statusCode}`);
	}
	return readBoundedResponse(response, maxBytes, () => new Error('Open VSX response exceeded the size limit'));
}

export async function verifyOpenVSXSignature(extensionId: string, version: string, targetPlatform: TargetPlatform | undefined, vsixPath: string, signatureArchivePath: string, request = nodeRequest): Promise<ExtensionSignatureVerificationCode> {
	const platform = targetPlatform && targetPlatform !== TargetPlatform.UNDEFINED && targetPlatform !== TargetPlatform.UNKNOWN && targetPlatform !== TargetPlatform.UNIVERSAL ? `/${encodeURIComponent(targetPlatform)}` : '';
	if (!/^[\w-]+\.[\w-]+$/.test(extensionId) || !/^[\w+-]+(?:\.[\w+-]+)*$/.test(version)) {
		return ExtensionSignatureVerificationCode.InvalidArgument;
	}
	const extensionPath = extensionId.split('.').map(encodeURIComponent).join('/');
	const metadata = JSON.parse(await readRegistryResponse(request, `${registryOrigin}/api/${extensionPath}${platform}/${encodeURIComponent(version)}`, 1024 * 1024));
	const keyLocation = metadata?.files?.publicKey;
	// Trust only the registry's public-key endpoint, never a key from the extension archive.
	const keyUrl = typeof keyLocation === 'string' ? URL.parse(keyLocation) : null;
	if (keyUrl?.origin !== registryOrigin || !/^\/api\/-\/public-key\/[\da-f-]+$/i.test(keyUrl.pathname) || keyUrl.username || keyUrl.password || keyUrl.search || keyUrl.hash) {
		return ExtensionSignatureVerificationCode.Untrusted;
	}

	await validateZip(signatureArchivePath, { maxEntries: 16, maxUncompressedSize: 16 * 1024 * 1024 });
	const signature = await buffer(signatureArchivePath, '.signature.sig');
	if (signature.byteLength !== 64) {
		return ExtensionSignatureVerificationCode.SignatureIsUnreadable;
	}
	const key = createPublicKey(await readRegistryResponse(request, keyUrl.href, 16 * 1024));
	if (key.asymmetricKeyType !== 'ed25519') {
		return ExtensionSignatureVerificationCode.Untrusted;
	}
	return verify(null, await fs.readFile(vsixPath), key, signature)
		? ExtensionSignatureVerificationCode.Success
		: ExtensionSignatureVerificationCode.SignatureIsInvalid;
}
