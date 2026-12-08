/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import assert from 'assert';
import { URI } from '../../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { withChatSurfaceMeta } from '../../../../../../platform/agentHost/common/meta/agentChatSurfaceMeta.js';
import { toWorkspaceFolder } from '../../../../../../platform/workspace/common/workspace.js';
import { getInlineChatSessionFolder } from '../../../browser/agentSessions/agentHost/agentHostSessionListController.js';

suite('Inline chat session folder', () => {
	ensureNoDisposablesAreLeakedInTestSuite();
	const target = URI.file('/private/tmp/example/main.py');
	const metadata = withChatSurfaceMeta(undefined, { surface: 'editorInline', targetUri: target.toString() });
	test('uses the target parent rather than home in a folderless window', () => {
		assert.strictEqual(getInlineChatSessionFolder(metadata, { getWorkspaceFolder: () => null })?.fsPath, URI.file('/private/tmp/example').fsPath);
	});
	test('keeps the workspace root for files in a project', () => {
		const root = toWorkspaceFolder(URI.file('/private/tmp'));
		assert.strictEqual(getInlineChatSessionFolder(metadata, { getWorkspaceFolder: () => root }), root.uri);
	});
	test('does not choose local folders for other surfaces or remote files', () => {
		const workspace = { getWorkspaceFolder: () => null };
		assert.strictEqual(getInlineChatSessionFolder(undefined, workspace), undefined);
		assert.strictEqual(getInlineChatSessionFolder(withChatSurfaceMeta(undefined, { surface: 'editorInline', targetUri: 'vscode-remote://host/project/main.py' }), workspace), undefined);
	});
});
