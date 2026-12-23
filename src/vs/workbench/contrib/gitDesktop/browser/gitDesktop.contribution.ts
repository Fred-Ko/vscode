/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './media/gitDesktop.css';
import { Codicon } from '../../../../base/common/codicons.js';
import { localize, localize2 } from '../../../../nls.js';
import { Action2, MenuId, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { CommandsRegistry } from '../../../../platform/commands/common/commands.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import { SyncDescriptor } from '../../../../platform/instantiation/common/descriptors.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { registerIcon } from '../../../../platform/theme/common/iconRegistry.js';
import { EditorPaneDescriptor, IEditorPaneRegistry } from '../../../browser/editor.js';
import { ViewPaneContainer } from '../../../browser/parts/views/viewPaneContainer.js';
import { EditorExtensions } from '../../../common/editor.js';
import { Extensions as ViewExtensions, IViewContainersRegistry, IViewsRegistry, ViewContainerLocation } from '../../../common/views.js';
import { IViewsService } from '../../../services/views/common/viewsService.js';
import { GitDesktopEditor } from './editor.js';
import { GitDesktopInput } from './gitDesktopInput.js';
import { GitGraphView } from './graph.js';
import { GitDesktopService, graphContainer, graphId, IGitDesktopService, sidebarContainer, sidebarId } from './service.js';
import { GitDesktopView } from './sidebar.js';

const category = localize2('gitDesktop', "Git Desktop");
const graph = localize2('gitGraph', "Git Graph");
const available = ContextKeyExpr.has('gitDesktop.available');
const inSidebar = ContextKeyExpr.equals('view', sidebarId);
const inEither = ContextKeyExpr.or(inSidebar, ContextKeyExpr.equals('view', graphId));
const containers = Registry.as<IViewContainersRegistry>(ViewExtensions.ViewContainersRegistry);
const views = Registry.as<IViewsRegistry>(ViewExtensions.ViewsRegistry);

registerSingleton(IGitDesktopService, GitDesktopService, InstantiationType.Delayed);
CommandsRegistry.registerCommand('_gitDesktop.changed', accessor => accessor.get(IGitDesktopService).changed());

const sidebar = containers.registerViewContainer({
	id: sidebarContainer, title: category, order: 3, hideIfEmpty: true,
	ctorDescriptor: new SyncDescriptor(ViewPaneContainer, [sidebarContainer, { mergeViewWithContainerWhenSingleView: true }]),
	icon: registerIcon('git-desktop-view', Codicon.githubInverted, localize('viewIcon', "Git Desktop view icon."))
}, ViewContainerLocation.Sidebar);

const panel = containers.registerViewContainer({
	id: graphContainer, title: graph, order: 0, hideIfEmpty: true,
	ctorDescriptor: new SyncDescriptor(ViewPaneContainer, [graphContainer, { mergeViewWithContainerWhenSingleView: true }]),
	icon: registerIcon('git-desktop-graph', Codicon.gitBranch, localize('graphIcon', "Git Graph view icon."))
}, ViewContainerLocation.Panel);

views.registerViews([{ id: sidebarId, name: category, when: available, canMoveView: true, ctorDescriptor: new SyncDescriptor(GitDesktopView) }], sidebar);
views.registerViews([{ id: graphId, name: graph, when: available, canMoveView: true, ctorDescriptor: new SyncDescriptor(GitGraphView) }], panel);
Registry.as<IEditorPaneRegistry>(EditorExtensions.EditorPane).registerEditorPane(
	EditorPaneDescriptor.create(GitDesktopEditor, GitDesktopInput.ID, category.value),
	[new SyncDescriptor(GitDesktopInput)]
);

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: 'gitDesktop.open', category, title: localize2('open', "Open Git Desktop"), f1: true, precondition: available,
			icon: Codicon.openPreview,
			menu: [
				{ id: MenuId.ViewTitle, when: inSidebar, group: 'navigation', order: 1 },
				{ id: MenuId.SCMTitle, when: available, group: '9_gitDesktop', order: 1 }
			]
		});
	}
	override async run(accessor: ServicesAccessor) {
		const desktop = accessor.get(IGitDesktopService);
		await accessor.get(IViewsService).openView(sidebarId, true);
		desktop.open();
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: 'gitDesktop.showGraph', category, title: localize2('showGraph', "Show Git Graph"), f1: true, precondition: available,
			menu: { id: MenuId.ViewTitle, when: inSidebar, group: '2_views' }
		});
	}
	override async run(accessor: ServicesAccessor) {
		await accessor.get(IViewsService).openView(graphId, true);
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: 'gitDesktop.refresh', category, title: localize2('refresh', "Refresh"), f1: true, precondition: available, icon: Codicon.refresh,
			menu: { id: MenuId.ViewTitle, when: inEither, group: 'navigation', order: 2 }
		});
	}
	override run(accessor: ServicesAccessor) {
		return accessor.get(IGitDesktopService).refresh(true);
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: 'gitDesktop.switchRepository', category, title: localize2('switch', "Switch Repository..."), f1: true, precondition: available,
			menu: { id: MenuId.ViewTitle, when: inSidebar, group: '1_repository', order: 1 }
		});
	}
	override run(accessor: ServicesAccessor) {
		return accessor.get(IGitDesktopService).chooseRepository();
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: 'gitDesktop.defaultRepositoryWindow', category, title: localize2('defaultWindow', "Default Repository Window..."), f1: true, precondition: available,
			menu: { id: MenuId.ViewTitle, when: inSidebar, group: '1_repository', order: 2 }
		});
	}
	override run(accessor: ServicesAccessor) {
		return accessor.get(IGitDesktopService).configureWindow();
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: 'gitDesktop.ignoreRules', category, title: localize2('rules', "Manage Ignore Rules..."), f1: true, precondition: available,
			menu: { id: MenuId.ViewTitle, when: inSidebar, group: '1_repository', order: 3 }
		});
	}
	override async run(accessor: ServicesAccessor) {
		const desktop = accessor.get(IGitDesktopService);
		if (!desktop.root) {
			await desktop.refresh();
		}
		if (desktop.root) {
			await desktop.execute({ type: 'rules' });
		} else {
			await desktop.chooseRepository();
		}
	}
});
