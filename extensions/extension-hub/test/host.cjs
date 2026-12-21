/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

const assert = require('node:assert/strict');
const vscode = require('vscode');

// Run with --extensionDevelopmentPath pointing at a compiled extension-hub checkout
// and --extensionTestsPath pointing at this file in a disposable desktop profile.
exports.run = async () => {
	const hub = vscode.extensions.getExtension('vscode.extension-hub');
	assert.ok(hub);
	const before = vscode.extensions.all.map(e => e.id).sort();
	await hub.activate();
	const registered = await vscode.commands.getCommands();
	assert.ok(registered.includes('_extensionHub.getInstalled'));
	assert.ok(registered.includes('_extensionHub.restartExtensions'));
	assert.deepEqual(await vscode.commands.executeCommand('_extensionHub.getInstalled', []), []);
	for (const command of hub.packageJSON.contributes.commands) {
		assert.ok(registered.includes(command.command), command.command);
	}
	await vscode.commands.executeCommand('extensionHub.library.focus');
	const opened = () => vscode.window.tabGroups.all.some(group => group.tabs.some(tab => tab.label === 'Extension Hub'));
	await vscode.commands.executeCommand('extensionHub.open');
	if (!opened()) {
		await new Promise((resolve, reject) => {
			const deadline = setTimeout(() => {
				subscription.dispose();
				reject(new Error('Extension Hub tab did not open.'));
			}, 10000);
			const subscription = vscode.window.tabGroups.onDidChangeTabs(() => {
				if (opened()) {
					clearTimeout(deadline);
					subscription.dispose();
					resolve();
				}
			});
		});
	}
	assert.deepEqual(vscode.extensions.all.map(e => e.id).sort(), before);
};
