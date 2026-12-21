/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CommandsRegistry, ICommandService } from '../../../../platform/commands/common/commands.js';
import { ExtensionType } from '../../../../platform/extensions/common/extensions.js';
import { IExtensionManagementServerService, IWorkbenchExtensionEnablementService } from '../../../services/extensionManagement/common/extensionManagement.js';
import { IExtensionsWorkbenchService } from '../common/extensions.js';

// The extension host can retain an old version until a restart. Read the active local profile instead.
CommandsRegistry.registerCommand('_extensionHub.getInstalled', async (accessor, ids: string[]) => {
	const server = accessor.get(IExtensionManagementServerService).localExtensionManagementServer;
	const enablement = accessor.get(IWorkbenchExtensionEnablementService);
	if (!server) {
		throw new Error('No local extension management server.');
	}
	const requested = new Set(ids);
	const installed = await server.extensionManagementService.getInstalled(ExtensionType.User);
	return installed.filter(extension => requested.has(extension.identifier.id.toLowerCase())).map(extension => ({
		id: extension.identifier.id.toLowerCase(),
		version: extension.manifest.version,
		enabled: enablement.isEnabled(extension),
		installedTimestamp: extension.installedTimestamp
	}));
});

// Use the same operation as the Extensions view so the new manifests are applied on restart.
CommandsRegistry.registerCommand('_extensionHub.restartExtensions', async (accessor, reopen?: string) => {
	const commands = accessor.get(ICommandService);
	await accessor.get(IExtensionsWorkbenchService).updateRunningExtensions();
	// The old webview's message handlers belong to the stopped host.
	if (typeof reopen === 'string') {
		await commands.executeCommand('extensionHub.open', reopen);
	}
});
