/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Schemas } from '../../../../base/common/network.js';
import { URI, type UriComponents } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';
import { CommandsRegistry, ICommandService } from '../../../../platform/commands/common/commands.js';
import { ExtensionType } from '../../../../platform/extensions/common/extensions.js';
import type { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { IWorkbenchEnvironmentService } from '../../../services/environment/common/environmentService.js';
import { IExtensionService } from '../../../services/extensions/common/extensions.js';
import { IRemoteAgentService } from '../../../services/remote/common/remoteAgentService.js';
import { IExtensionManagementServerService, INSTALL_REMOTE_ONLY, IWorkbenchExtensionEnablementService, IWorkbenchExtensionManagementService } from '../../../services/extensionManagement/common/extensionManagement.js';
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

/** Bind every operation to the authority that supplied this window's library. Never fall back to local. */
function remoteServer(accessor: ServicesAccessor, expected: string) {
	const authority = accessor.get(IWorkbenchEnvironmentService).remoteAuthority;
	const server = accessor.get(IExtensionManagementServerService).remoteExtensionManagementServer;
	const connection = accessor.get(IRemoteAgentService).getConnection();
	if (!server || !authority || authority !== expected || connection?.remoteAuthority !== authority) {
		throw new Error(localize('hubRemoteMissing', "The remote host is unavailable or has changed. Reconnect the window."));
	}
	return server;
}

CommandsRegistry.registerCommand('_extensionHub.remoteTarget', async accessor => {
	const authority = accessor.get(IWorkbenchEnvironmentService).remoteAuthority;
	const server = remoteServer(accessor, authority ?? '');
	const agent = accessor.get(IRemoteAgentService);
	const [environment, platform] = await Promise.all([agent.getEnvironment(), server.extensionManagementService.getTargetPlatform()]);
	if (!environment || !authority) {
		throw new Error(localize('hubRemoteEnvironment', "Cannot resolve the remote extension environment."));
	}
	return { authority, label: server.label, platform, home: environment.userHome.path };
});

CommandsRegistry.registerCommand('_extensionHub.remoteProfile', async (accessor, authority: string) => {
	const server = remoteServer(accessor, authority);
	const enablement = accessor.get(IWorkbenchExtensionEnablementService);
	const extensions = accessor.get(IExtensionService);
	const installed = await server.extensionManagementService.getInstalled(ExtensionType.User);
	const status = extensions.getExtensionsStatus();
	return {
		installed: installed.filter(e => !e.isBuiltin).map(e => ({
			id: e.identifier.id.toLowerCase(), title: e.manifest.displayName || e.identifier.id,
			description: e.manifest.description, version: e.manifest.version,
			enabled: enablement.isEnabled(e), installedTimestamp: e.installedTimestamp
		})),
		loaded: extensions.extensions.filter(e => !e.isBuiltin && e.extensionLocation.scheme === Schemas.vscodeRemote && e.extensionLocation.authority === authority)
			.map(e => ({ id: e.identifier.value.toLowerCase(), version: e.version, active: !!status[e.identifier.value]?.activationStarted }))
	};
});

CommandsRegistry.registerCommand('_extensionHub.installRemote', async (accessor, authority: string, resource: UriComponents, id: string) => {
	remoteServer(accessor, authority);
	const service = accessor.get(IWorkbenchExtensionManagementService);
	const file = URI.revive(resource);
	if (file.scheme !== Schemas.file || !file.path.endsWith('.vsix')) {
		throw new Error(localize('hubInvalidPackage', "Expected a staged VSIX file."));
	}
	const manifest = await service.getManifest(file);
	if (`${manifest.publisher}.${manifest.name}`.toLowerCase() !== id) {
		throw new Error(localize('hubWrongPackage', "The VSIX identity changed. Check the package and try again."));
	}
	await service.installVSIX(file, manifest, { installGivenVersion: true, context: { [INSTALL_REMOTE_ONLY]: true } });
});

CommandsRegistry.registerCommand('_extensionHub.uninstallRemote', async (accessor, authority: string, id: string) => {
	const service = remoteServer(accessor, authority).extensionManagementService;
	const installed = await service.getInstalled(ExtensionType.User);
	const extension = installed.find(e => !e.isBuiltin && e.identifier.id.toLowerCase() === id);
	if (!extension) {
		throw new Error(localize('hubNotOnServer', "The extension is not installed in this remote profile."));
	}
	await service.uninstall(extension);
});

CommandsRegistry.registerCommand('_extensionHub.manageRemote', async (accessor, authority: string, id: string) => {
	const server = remoteServer(accessor, authority);
	const workbench = accessor.get(IExtensionsWorkbenchService);
	await workbench.whenInitialized;
	const extension = workbench.installed.find(e => e.server === server && e.identifier.id.toLowerCase() === id);
	if (!extension) {
		throw new Error(localize('hubNotOnServer', "The extension is not installed in this remote profile."));
	}
	await workbench.open(extension);
});
