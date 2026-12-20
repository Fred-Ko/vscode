/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { generateKeyPairSync, sign } from 'crypto';
import { promises as fs } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { bufferToStream, VSBuffer } from '../../../../base/common/buffer.js';
import { zip } from '../../../../base/node/zip.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { TargetPlatform } from '../../../extensions/common/extensions.js';
import type { nodeRequest } from '../../../request/node/requestService.js';
import { ExtensionSignatureVerificationCode } from '../../common/extensionManagement.js';
import { isOpenVSXGallery, verifyOpenVSXSignature } from '../../node/openVSXSignatureVerification.js';

suite('Open VSX extension signature verification', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('selects the verifier only for the official Open VSX gallery', () => {
		assert.strictEqual(isOpenVSXGallery('https://open-vsx.org/vscode/gallery'), true);
		assert.strictEqual(isOpenVSXGallery('https://marketplace.visualstudio.com/_apis/public/gallery'), false);
		assert.strictEqual(isOpenVSXGallery('https://open-vsx.org.example.com/vscode/gallery'), false);
	});

	test('checks the exact VSIX bytes using the registry key for the extension target', async () => {
		const directory = await fs.mkdtemp(join(tmpdir(), 'open-vsx-signature-'));
		try {
			const vsix = join(directory, 'extension.vsix');
			const sigzip = join(directory, 'extension.sigzip');
			await zip(vsix, [{ path: 'extension/package.json', contents: '{}' }]);
			const { privateKey, publicKey } = generateKeyPairSync('ed25519');
			await zip(sigzip, [
				{ path: '.signature.sig', contents: sign(null, await fs.readFile(vsix), privateKey) },
				{ path: '.signature.p7s', contents: Buffer.alloc(0) }
			]);
			const metadataUrl = 'https://open-vsx.org/api/publisher/extension/linux-x64/1.2.3';
			const publicKeyUrl = 'https://open-vsx.org/api/-/public-key/abc1';
			let keyLocation = publicKeyUrl;
			const request: typeof nodeRequest = async options => {
				assert.strictEqual(options.strictSSL, true);
				assert.strictEqual(options.followRedirects, 0);
				let body: string;
				if (options.url === metadataUrl) {
					body = JSON.stringify({ files: { publicKey: keyLocation } });
				} else {
					assert.strictEqual(options.url, publicKeyUrl);
					body = publicKey.export({ type: 'spki', format: 'pem' }).toString();
				}
				return { res: { headers: {}, statusCode: 200 }, stream: bufferToStream(VSBuffer.fromString(body)) };
			};
			const verify = () => verifyOpenVSXSignature('publisher.extension', '1.2.3', TargetPlatform.LINUX_X64, vsix, sigzip, request);
			assert.strictEqual(await verify(), ExtensionSignatureVerificationCode.Success);

			await zip(vsix, [{ path: 'extension/package.json', contents: '{"changed":true}' }]);
			assert.strictEqual(await verify(), ExtensionSignatureVerificationCode.SignatureIsInvalid);

			keyLocation = 'https://example.com/api/-/public-key/abc1';
			assert.strictEqual(await verify(), ExtensionSignatureVerificationCode.Untrusted);
		} finally {
			await fs.rm(directory, { recursive: true, force: true });
		}
	});
});
