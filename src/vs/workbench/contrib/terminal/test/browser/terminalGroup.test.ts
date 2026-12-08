/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { deepStrictEqual, strictEqual } from 'assert';
import { Dimension } from '../../../../../base/browser/dom.js';
import { Emitter } from '../../../../../base/common/event.js';
import { toDisposable } from '../../../../../base/common/lifecycle.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { CommandsRegistry } from '../../../../../platform/commands/common/commands.js';
import { TestInstantiationService } from '../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { TerminalCapabilityStore } from '../../../../../platform/terminal/common/capabilities/terminalCapabilityStore.js';
import { IViewDescriptorService, ViewContainerLocation } from '../../../../common/views.js';
import { IWorkbenchLayoutService, Parts, Position } from '../../../../services/layout/browser/layoutService.js';
import { IPaneCompositePartService } from '../../../../services/panecomposite/browser/panecomposite.js';
import { Direction, ITerminalConfigurationService, ITerminalEditingService, ITerminalEditorService, ITerminalGroupService, ITerminalInstance, ITerminalInstanceService, ITerminalService } from '../../browser/terminal.js';
import { TerminalGroup } from '../../browser/terminalGroup.js';
import { registerTerminalPaneLayoutActions } from '../../browser/terminalPaneLayoutActions.js';
import { ITerminalProfileResolverService, ITerminalProfileService, TerminalCommandId } from '../../common/terminal.js';

suite('Workbench - TerminalGroup pane zoom', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	let instantiationService: TestInstantiationService;
	let position: Position;
	let nextId: number;
	let focusedInstance: ITerminalInstance | undefined;
	let instances: TestTerminalInstance[];

	class TestTerminalInstance extends mock<ITerminalInstance>() {
		override readonly instanceId = nextId++;
		override readonly persistentProcessId = this.instanceId;
		override readonly shouldPersist = true;
		override readonly capabilities = store.add(new TerminalCapabilityStore());
		readonly disposed = store.add(new Emitter<ITerminalInstance>());
		override readonly onDisposed = this.disposed.event;
		readonly focused = store.add(new Emitter<ITerminalInstance>());
		override readonly onDidFocus = this.focused.event;
		override disableLayout = false;
		override readonly domElement = document.createElement('div');
		visible = false;
		dimensions = new Dimension(0, 0);
		attachments = 0;

		override attachToElement(element: HTMLElement): void {
			this.attachments++;
			element.appendChild(this.domElement);
		}
		override detachFromElement(): void { this.domElement.remove(); }
		override layout(dimensions: Dimension): void {
			if (!this.disableLayout) {
				this.dimensions = dimensions;
			}
		}
		override setVisible(visible: boolean): void { this.visible = visible; }
		override focus(): void {
			focusedInstance = this;
			this.focused.fire(this);
		}
	}

	function createInstance(): TestTerminalInstance {
		const instance = new TestTerminalInstance();
		instances.push(instance);
		return instance;
	}

	function createGroup(count = 3, sizes = [0.2, 0.3, 0.5]): TerminalGroup {
		const container = document.createElement('div');
		document.body.appendChild(container);
		store.add(toDisposable(() => container.remove()));
		const group = store.add(instantiationService.createInstance(TerminalGroup, container, undefined));
		for (let i = 0; i < count; i++) {
			group.addInstance(createInstance());
			group.setActiveInstanceByIndex(i);
		}
		group.setVisible(true);
		group.layout(1000, 600);
		if (count === sizes.length) {
			group.resizePanes(sizes.slice());
		}
		group.setActiveInstanceByIndex(Math.min(1, count - 1));
		group.activeInstance?.focus();
		return group;
	}

	function layout(group: TerminalGroup): number[] {
		return group.getLayoutInfo(true).terminals.map(t => Math.round(t.relativeSize * 1000));
	}

	setup(() => {
		position = Position.BOTTOM;
		nextId = 1;
		instances = [];
		focusedInstance = undefined;
		instantiationService = store.add(new TestInstantiationService());
		instantiationService.stub(ITerminalConfigurationService, {});
		instantiationService.stub(ITerminalConfigurationService, 'getFont', () => ({ charWidth: 10, charHeight: 20 }));
		instantiationService.stub(ITerminalInstanceService, { createInstance: () => createInstance() });
		instantiationService.stub(IWorkbenchLayoutService, { getPanelPosition: () => position });
		instantiationService.stub(IViewDescriptorService, { getViewLocationById: () => ViewContainerLocation.Panel });
		instantiationService.stub(IPaneCompositePartService, {});
	});

	test('균등화 명령은 확대를 해제하고 활성 터미널과 다른 그룹 배치를 유지한다', async () => {
		const group = createGroup();
		const other = createGroup(2, [0.3, 0.7]);
		const active = group.activeInstance!;
		const originalInstances = group.terminalInstances.slice();
		group.togglePaneZoom();
		instantiationService.stub(ITerminalGroupService, {
			activeGroup: group,
			showPanel: async () => { group.activeInstance?.focus(); }
		});
		instantiationService.stub(ITerminalService, {});
		instantiationService.stub(ITerminalEditorService, {});
		instantiationService.stub(ITerminalEditingService, {});
		instantiationService.stub(ITerminalProfileService, {});
		instantiationService.stub(ITerminalProfileResolverService, {});
		store.add(registerTerminalPaneLayoutActions());
		await CommandsRegistry.getCommand(TerminalCommandId.EqualizePanes)!.handler(instantiationService);
		strictEqual(group.isPaneZoomed, false);
		deepStrictEqual(group.terminalInstances, originalInstances);
		strictEqual(focusedInstance, active);
		strictEqual(instances.slice(0, 3).every(i => i.visible), true);
		strictEqual(layout(group).every(size => Math.abs(size - 1000 / 3) <= 1), true);
		deepStrictEqual(layout(other), [300, 700]);
	});

	teardown(() => {
		for (const instance of instances) {
			instance.disposed.fire(instance);
		}
	});

	test('단일 터미널 그룹은 변경하지 않는다', () => {
		const group = createGroup(1);
		group.togglePaneZoom();
		deepStrictEqual({ zoomed: group.isPaneZoomed, visible: instances[0].visible, width: instances[0].dimensions.width }, { zoomed: false, visible: true, width: 1000 });
	});

	test('선택한 분할만 확대하고 반복 복원해도 순서와 비율을 보존한다', () => {
		const group = createGroup();
		const original = [...group.terminalInstances];
		for (let i = 0; i < 10; i++) {
			group.togglePaneZoom();
			deepStrictEqual({ zoomed: group.isPaneZoomed, visible: instances.map(i => i.visible), width: instances[1].dimensions.width, saved: layout(group) }, { zoomed: true, visible: [false, true, false], width: 1000, saved: [200, 300, 500] });
			group.togglePaneZoom();
			deepStrictEqual({ visible: instances.map(i => i.visible), widths: instances.map(i => i.dimensions.width), attachments: instances.map(i => i.attachments) }, { visible: [true, true, true], widths: [200, 300, 500], attachments: [1, 1, 1] });
		}
		deepStrictEqual(group.terminalInstances, original);
		strictEqual(focusedInstance, original[1]);
	});

	test('확대 중 창 크기가 바뀌면 전체 크기를 전달하고 원래 비율로 복원한다', () => {
		const group = createGroup();
		group.togglePaneZoom();
		group.layout(1600, 800);
		deepStrictEqual(instances[1].dimensions, { width: 1600, height: 800 });
		group.togglePaneZoom();
		deepStrictEqual(instances.map(i => i.dimensions.width), [320, 480, 800]);
	});

	test('다른 그룹으로 전환해도 그룹마다 확대 상태를 유지한다', () => {
		const first = createGroup();
		const second = createGroup(2, [0.4, 0.6]);
		first.togglePaneZoom();
		first.setVisible(false);
		second.setVisible(true);
		second.togglePaneZoom();
		second.setVisible(false);
		first.setVisible(true);
		deepStrictEqual({ zoomed: [first.isPaneZoomed, second.isPaneZoomed], visible: instances.map(i => i.visible) }, { zoomed: [true, true], visible: [false, true, false, false, false] });
		first.togglePaneZoom();
		deepStrictEqual([layout(first), second.isPaneZoomed], [[200, 300, 500], true]);
	});

	test('숨겨진 터미널을 선택하면 복원하고 선택한 터미널에 포커스한다', () => {
		const group = createGroup();
		group.togglePaneZoom();
		group.setActiveInstanceByIndex(2);
		group.activeInstance?.focus();
		deepStrictEqual({ zoomed: group.isPaneZoomed, visible: instances.map(i => i.visible), focused: focusedInstance?.instanceId, layout: layout(group) }, { zoomed: false, visible: [true, true, true], focused: 3, layout: [200, 300, 500] });
	});

	test('확대된 터미널의 재선택은 확대를 유지한다', () => {
		const group = createGroup();
		group.togglePaneZoom();
		group.setActiveInstanceByIndex(1, true);
		strictEqual(group.isPaneZoomed, true);
	});

	test('숨겨진 터미널이 종료되면 확대를 유지하고 남은 비율로 복원한다', () => {
		const group = createGroup();
		group.togglePaneZoom();
		instances[0].disposed.fire(instances[0]);
		deepStrictEqual({ zoomed: group.isPaneZoomed, active: group.activeInstance?.instanceId, saved: layout(group), width: instances[1].dimensions.width }, { zoomed: true, active: 2, saved: [375, 625], width: 1000 });
		group.togglePaneZoom();
		deepStrictEqual(group.terminalInstances.map(i => i.instanceId), [2, 3]);
		deepStrictEqual(instances.slice(1).map(i => i.dimensions.width), [375, 625]);
	});

	test('확대된 터미널이 종료되면 나머지 터미널을 표시한다', () => {
		const group = createGroup();
		group.togglePaneZoom();
		instances[1].disposed.fire(instances[1]);
		deepStrictEqual({ zoomed: group.isPaneZoomed, ids: group.terminalInstances.map(i => i.instanceId), visible: group.terminalInstances.map(i => instances.find(t => t === i)?.visible) }, { zoomed: false, ids: [1, 3], visible: [true, true] });
		strictEqual(focusedInstance, group.activeInstance);
	});

	test('새 분할을 추가하기 전에 확대를 해제한다', () => {
		const group = createGroup();
		group.togglePaneZoom();
		group.split({});
		deepStrictEqual({ zoomed: group.isPaneZoomed, ids: group.terminalInstances.map(i => i.instanceId) }, { zoomed: false, ids: [1, 2, 4, 3] });
	});

	for (const panelPosition of [Position.BOTTOM, Position.TOP, Position.LEFT, Position.RIGHT]) {
		test(`패널 위치 ${panelPosition}에서 패널 크기 조정은 개별 확대와 복원 비율을 유지한다`, () => {
			position = panelPosition;
			const group = createGroup();
			const savedLayout = layout(group);
			const active = group.activeInstance;
			const resizes: number[] = [];
			instantiationService.stub(IPaneCompositePartService, 'getPartId', () => Parts.PANEL_PART);
			instantiationService.stub(IWorkbenchLayoutService, 'resizePart', (_part: Parts, width: number, height: number) => {
				resizes.push(width);
				group.layout(1000 + width, 600 + height);
			});
			group.togglePaneZoom();
			const directions = panelPosition === Position.BOTTOM || panelPosition === Position.TOP
				? [Direction.Up, Direction.Down]
				: [Direction.Left, Direction.Right];
			const zoomed: boolean[] = [];
			for (const direction of directions) {
				group.resizePane(direction);
				zoomed.push(group.isPaneZoomed);
			}
			const state = { zoomed, visible: instances.map(i => i.visible), saved: layout(group), active: group.activeInstance === active, focus: focusedInstance === active, resizes };
			group.togglePaneZoom();
			const firstResize = panelPosition === Position.TOP || panelPosition === Position.LEFT ? -1 : 1;
			const amount = panelPosition === Position.TOP || panelPosition === Position.BOTTOM ? 80 : 40;
			deepStrictEqual({ ...state, restored: layout(group) }, {
				zoomed: [true, true], visible: [false, true, false], saved: savedLayout, active: true, focus: true,
				resizes: [firstResize * amount, -firstResize * amount], restored: savedLayout
			});
		});
	}

	test('분할 비율 조정과 균등화는 확대를 해제한 뒤 적용한다', () => {
		const group = createGroup();
		group.togglePaneZoom();
		group.resizePane(Direction.Left);
		strictEqual(group.isPaneZoomed, false);
		group.togglePaneZoom();
		group.resizePanes([1 / 3, 1 / 3, 1 / 3]);
		strictEqual(group.isPaneZoomed, false);
		strictEqual(layout(group).every(size => Math.abs(size - 1000 / 3) < 1), true);
	});

	test('그룹 사이 이동은 양쪽 그룹의 확대를 해제한다', () => {
		const first = createGroup();
		const second = createGroup(2, [0.4, 0.6]);
		first.togglePaneZoom();
		second.togglePaneZoom();
		const moved = first.terminalInstances[0];
		first.removeInstance(moved);
		second.addInstance(moved);
		deepStrictEqual({ zoomed: [first.isPaneZoomed, second.isPaneZoomed], first: first.terminalInstances.map(i => i.instanceId), second: second.terminalInstances.map(i => i.instanceId) }, { zoomed: [false, false], first: [2, 3], second: [4, 5, 1] });
	});

	test('확대 중 분할 방향이 바뀌어도 복원 비율을 유지한다', () => {
		const group = createGroup();
		group.togglePaneZoom();
		position = Position.RIGHT;
		group.layout(800, 1000);
		deepStrictEqual({ visible: instances.map(i => i.visible), dimensions: instances[1].dimensions }, { visible: [false, true, false], dimensions: { width: 800, height: 1000 } });
		group.togglePaneZoom();
		deepStrictEqual(instances.map(i => i.dimensions.height), [200, 300, 500]);
	});

	test('재시작용 배치에는 확대 상태 대신 원래 분할 비율을 저장한다', () => {
		const group = createGroup();
		group.togglePaneZoom();
		const saved = group.getLayoutInfo(true);
		const restored = createGroup(3, saved.terminals.map(t => t.relativeSize));
		deepStrictEqual({ zoomed: restored.isPaneZoomed, saved: layout(restored) }, { zoomed: false, saved: [200, 300, 500] });
	});
});
