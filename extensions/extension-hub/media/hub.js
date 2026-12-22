/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

'use strict';

const api = acquireVsCodeApi();
const byId = id => document.getElementById(id);
const content = byId('content');
const filter = byId('filter');
const search = byId('search');
const ui = { tab: 'library', id: undefined, filter: 'all', search: '', ...api.getState() };
let model;
let visibleUpdates = [];
search.value = ui.search;

function node(tag, text, className) {
	const el = document.createElement(tag);
	if (text !== undefined) {
		el.textContent = text;
	}
	if (className) {
		el.className = className;
	}
	return el;
}

function action(label, command, entry, style) {
	const button = node('button', label, style);
	button.dataset.action = command;
	if (entry) {
		button.dataset.id = entry.info.id;
	}
	return button;
}

function formatted(date) {
	return date ? new Date(date).toLocaleString() : 'Not checked yet';
}

function empty(title, description, add) {
	const block = node('div', undefined, 'empty');
	block.append(node('h2', title), node('p', description));
	if (add) {
		block.append(action('Add Extension Source', 'add', undefined, 'primary'));
	}
	content.append(block);
}

function mark(name) {
	const paths = {
		git: 'M6 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6m0 0v6m0 6a3 3 0 1 0 0-6 3 3 0 0 0 0 6M18 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6m0 0c0 6-1 8-9 8',
		grid: 'M3 4h7v7H3zM3 14h7v7H3zM13 14h7v7h-7zM17 2l5 5-5 5-5-5z',
		file: 'M5 2h9l5 5v15H5zM14 2v6h5m-9 3h2m-2 3h2m-2 3h2',
		folder: 'M2 6V4h7l3 3h10v13H2V6zM2 10h20'
	};
	const ns = 'http://www.w3.org/2000/svg';
	const svg = document.createElementNS(ns, 'svg');
	svg.setAttribute('viewBox', '0 0 24 24');
	svg.setAttribute('aria-hidden', 'true');
	const line = document.createElementNS(ns, 'path');
	line.setAttribute('d', paths[name]);
	svg.append(line);
	return svg;
}

function icon(entry) {
	const image = node('div', undefined, 'icon');
	image.append(mark(({ github: 'git', forgejo: 'git', file: 'file', directory: 'folder' })[entry.kind] ?? 'grid'));
	image.setAttribute('aria-hidden', 'true');
	if (entry.icon) {
		const img = node('img');
		img.src = entry.icon;
		img.alt = '';
		image.replaceChildren(img);
	}
	return image;
}

function headline(entry) {
	const title = node('div', undefined, 'heading');
	const info = entry.info;
	const extension = action(info.title, 'details', entry, 'link title');
	const version = entry.installed ? `v${entry.installed}${entry.runtime.disabled ? ' · Disabled' : ''}` : entry.inactive || entry.removed ? 'Not installed' : 'Available';
	const available = entry.installed === entry.latest?.version ? 'new build' : `v${entry.latest?.version}`;
	title.append(extension, node('span', entry.update ? `${version} → ${available}` : version, entry.update ? 'new' : 'muted'));
	return title;
}

function primary(entry) {
	if (entry.unmanaged) {
		return action('Add Source…', 'adopt', entry);
	}
	if (entry.paused) {
		return action('Resume', 'toggleSource', entry);
	}
	if (!entry.installed) {
		return action('Install', 'install', entry, entry.runtime.action ? undefined : 'primary');
	}
	if (entry.update) {
		return action('Update', 'update', entry, entry.runtime.action ? undefined : 'primary');
	}
	return action('Manage', 'manage', entry);
}

function row(entry) {
	const el = node('article', undefined, 'row');
	const body = node('div', undefined, 'body');
	body.append(headline(entry));
	const tags = [entry.info.id, entry.source, entry.paused ? 'Paused' : entry.pinned ? 'Pinned' : entry.autoUpdate ? 'Auto update' : '', ...entry.groups];
	body.append(node('div', tags.filter(Boolean).join('  ·  '), 'muted line'), node('p', entry.info.description, 'description'));
	if (entry.error) {
		body.append(node('p', entry.error, 'error'));
	}
	const operations = node('div', undefined, 'actions');
	operations.append(entry.runtime.action ? action(entry.runtime.action, 'applyChanges', entry, 'primary') : primary(entry), action('Details', 'details', entry));
	el.append(icon(entry), body, operations);
	content.append(el);
}

function library() {
	const groups = new Set(model.entries.flatMap(entry => entry.groups));
	const choices = [['all', 'All extensions'], ['update', 'Updates'], ['installed', 'Installed'], ['available', 'Available'], ['inactive', 'Inactive'], ['paused', 'Paused'], ['error', 'Errors']];
	if (model.remote) {
		choices.push(['managed', 'Managed'], ['unmanaged', 'Not managed']);
	}
	for (const name of [...groups].sort()) {
		choices.push([`group:${name}`, `Group · ${name}`]);
	}
	filter.replaceChildren(...choices.map(([value, label]) => new Option(label, value)));
	if (!choices.some(([value]) => value === ui.filter)) {
		ui.filter = 'all';
	}
	filter.value = ui.filter;
	const query = ui.search.trim().toLowerCase();
	const entries = model.entries.filter(entry => {
		const searchable = [entry.info.id, entry.info.title, entry.info.description, entry.source, entry.kind, ...entry.groups].join(' ').toLowerCase();
		if (!searchable.includes(query)) {
			return false;
		}
		switch (ui.filter) {
			case 'all': return true;
			case 'managed': return !entry.unmanaged;
			case 'unmanaged': return entry.unmanaged;
			case 'update': return entry.update;
			case 'installed': return entry.installed;
			case 'available': return !entry.installed && !entry.inactive;
			case 'inactive': return entry.inactive;
			case 'paused': return entry.paused;
			case 'error': return entry.error;
			default: return entry.groups.includes(ui.filter.slice(6));
		}
	});
	visibleUpdates = entries.filter(entry => entry.update).map(entry => entry.info.id);
	byId('updateAll').textContent = ui.filter === 'all' && !query ? 'Update All' : 'Update Filtered';
	if (!model.entries.length) {
		const choices = node('div', undefined, 'choices');
		choices.append(node('h2', 'Add an extension'), node('p', 'Choose a source to inspect the package before installing it.', 'muted'));
		for (const [label, command, detail, glyph] of [
			['GitHub Releases', 'addGitHub', 'Browse private repositories or enter a repository URL.', 'git'],
			['Open VSX', 'addMarketplace', 'Look up a marketplace extension by publisher and name.', 'grid'],
			['VSIX File', 'addFile', model.remote ? 'Select a package for the remote host.' : 'Select a package on this computer.', 'file'],
			[model.remote ? 'Remote Directory' : 'Local Directory', 'addDirectory', 'Track new builds in a folder.', 'folder']
		]) {
			const choice = action('', command, undefined, 'choice');
			const copy = node('span');
			copy.append(node('strong', label), node('span', detail, 'muted'));
			choice.append(mark(glyph), copy, node('span', '→', 'next'));
			choices.append(choice);
		}
		const links = node('div', undefined, 'actions tools');
		links.append(action('More Sources…', 'add', undefined, 'link'), action('Manage Installed…', 'adopt', undefined, 'link'), action('Import VSIX Manager…', 'migrate', undefined, 'link'));
		choices.append(links);
		content.append(choices);
	} else if (!entries.length) {
		empty('No matching extensions', 'Change your search or filter to see more.');
	} else {
		entries.sort((a, b) => Number(b.update) - Number(a.update) || a.info.title.localeCompare(b.info.title)).forEach(row);
	}
}

function properties(values) {
	const table = node('dl');
	for (const [key, value] of values) {
		if (value !== undefined && value !== '') {
			table.append(node('dt', key), node('dd', value));
		}
	}
	content.append(table);
}

function details(entry) {
	content.append(action('← Back to Library', 'back', undefined, 'link back'));
	const intro = node('div', undefined, 'intro');
	const body = node('div');
	body.append(node('h2', entry.info.title), node('p', entry.info.id, 'muted'), node('p', entry.info.description));
	intro.append(icon(entry), body);
	content.append(intro);
	const buttons = node('div', undefined, 'actions');
	if (entry.runtime.action) {
		const pending = entry.runtime.action === 'Reload Window'
			? 'This window is still using the previous build. Reload to apply the new files.'
			: `This window is still using v${entry.runtime.loaded}. Restart extensions to apply the change.`;
		content.append(node('p', pending, 'new'));
		buttons.append(action(entry.runtime.action, 'applyChanges', entry, 'primary'));
	}
	buttons.append(primary(entry));
	if (entry.unmanaged) {
		buttons.append(action('Manage in Extensions', 'manage', entry), action('Uninstall', 'uninstall', entry, 'danger'));
		content.append(buttons, node('h3', 'Installed on this host'));
		properties([['Version', entry.installed], ['Status', entry.runtime.disabled ? 'Disabled' : 'Enabled'], ['Source', 'Not managed']]);
		return;
	}
	if (!entry.paused) {
		buttons.append(action('Choose Version…', 'versions', entry), action('Release Notes', 'notes', entry));
	}
	if (!entry.paused && (entry.current || entry.installed)) {
		const label = !entry.current ? 'Install from Source…' : entry.installed ? 'Reinstall…' : 'Reinstall Cached Build…';
		buttons.append(action(label, 'reinstall', entry));
	}
	if (entry.update || entry.paused) {
		buttons.append(action('Manage in Extensions', 'manage', entry, 'link'));
	}
	content.append(buttons);
	if (entry.error) {
		content.append(node('p', entry.error, 'error'), action('Retry Check', 'check', entry));
	}
	content.append(node('h3', 'Builds'));
	properties([
		['Installed', entry.installed ?? 'Not installed'],
		['Status', entry.runtime.disabled ? 'Disabled' : entry.runtime.action],
		['Latest', entry.latest && (entry.latest.version === entry.latest.tag ? entry.latest.version : `${entry.latest.version} · ${entry.latest.tag}`)],
		['New build', entry.update && entry.latest.version === entry.installed ? (entry.latest.digest ?? entry.latest.key).slice(0, 12) : undefined],
		['Pinned', entry.pinned ? 'Yes' : 'No'],
		['Last checked', formatted(entry.checked)],
		[entry.installed ? 'Package' : 'Cached package', entry.current?.name],
		['SHA-256', entry.current?.hash],
		['Dependencies', entry.info.dependencies.join(', ')]
	]);
	const controls = node('div', undefined, 'actions');
	if (entry.installed || entry.pinned) {
		controls.append(action(entry.pinned ? 'Unpin Build' : 'Pin Build', 'pin', entry));
	}
	if (entry.previous.length) {
		controls.append(action(`Roll Back (${entry.previous.length})…`, 'rollback', entry));
	}
	if (entry.update || (entry.ignored && entry.ignored === entry.latest?.key)) {
		controls.append(action(entry.ignored === entry.latest?.key ? 'Undo Skip' : 'Skip This Build', 'ignore', entry));
	}
	if (entry.current && entry.installed) {
		controls.append(action(entry.autoUpdate ? 'Turn Off Auto Update' : 'Turn On Auto Update', 'autoUpdate', entry));
	}
	content.append(controls, node('h3', 'Source'));
	properties([
		['Location', entry.source], ['Fallback', entry.fallback ? entry.fallback + (entry.usingFallback ? ' (in use)' : '') : undefined], ['Channel', entry.channel === 'preview' ? 'Include pre-releases' : 'Stable'],
		['Auto update', entry.autoUpdate ? (model.autoUpdate && model.autoCheck && !entry.pinned && !entry.paused ? 'On' : 'Suspended') : 'Off'],
		['Groups', entry.groups.join(', ') || 'None']
	]);
	const actions = node('div', undefined, 'actions');
	actions.append(action('Edit Source…', 'edit', entry), action(entry.fallback ? 'Manage Fallback…' : 'Add Fallback…', 'fallback', entry), action('Edit Groups…', 'group', entry), action(entry.paused ? 'Resume Source' : 'Pause Source', 'toggleSource', entry));
	if (entry.link) {
		actions.append(action('Open Source ↗', 'link', entry, 'link'));
	}
	const remove = node('div', undefined, 'actions footer');
	remove.append(action('Stop Managing', 'remove', entry));
	if (entry.installed) {
		remove.append(action('Uninstall', 'uninstall', entry, 'danger'));
	}
	content.append(actions, remove);
}

function sources() {
	const tools = node('div', undefined, 'actions tools');
	tools.append(action('GitHub Account…', 'github'), action('Manage Installed…', 'adopt'), action('Import…', 'import'), action('Import VSIX Manager…', 'migrate'), action('Export…', 'export'), action('Install Missing…', 'synchronize'));
	content.append(tools);
	const managed = model.entries.filter(entry => !entry.unmanaged);
	if (!managed.length) {
		empty('No registered sources', 'Add a release, a marketplace extension or a local package.', true);
	}
	for (const entry of managed) {
		const el = node('article', undefined, 'row source');
		const body = node('div', undefined, 'body');
		body.append(action(entry.info.id, 'details', entry, 'link title'), node('p', entry.source), node('div', `${entry.kind} · ${entry.paused ? 'Paused' : formatted(entry.checked)}`, 'muted'));
		if (entry.error) {
			body.append(node('p', entry.error, 'error'));
		}
		const actions = node('div', undefined, 'actions');
		actions.append(action(entry.paused ? 'Resume' : 'Pause', 'toggleSource', entry), action('Edit…', 'edit', entry));
		el.append(body, actions);
		content.append(el);
	}
}

function activity() {
	const tools = node('div', undefined, 'actions tools');
	tools.append(action('Show Log', 'log'), action('Clear Rollback Cache…', 'clearCache'));
	content.append(tools);
	if (!model.activity.length) {
		empty('No activity yet', 'Installs, updates and failures will appear here.');
	}
	for (const item of model.activity) {
		const el = node('article', undefined, 'event');
		el.append(node('time', formatted(item.date), 'muted'), node('strong', item.id), node('div', item.message, item.failed ? 'error' : ''));
		content.append(el);
	}
}

function render() {
	if (!model) {
		return;
	}
	const focused = document.activeElement;
	const selected = model.entries.find(entry => entry.info.id === ui.id);
	byId('toolbar').hidden = ui.tab !== 'library' || !!selected || !model.entries.length;
	byId('summary').textContent = model.entries.length ? `Managed: ${model.entries.filter(e => !e.unmanaged).length} · Updates: ${model.entries.filter(e => e.update).length} · ${model.lastCheck ? 'Checked ' + formatted(model.lastCheck) : 'No full check yet'}` : 'Manage extensions from your own sources.';
	byId('status').textContent = [model.remote && `${model.remote.label} · ${model.remote.platform}`, model.busy].filter(Boolean).join(' · ');
	for (const button of document.querySelectorAll('[data-tab]')) {
		button.setAttribute('aria-current', button.dataset.tab === ui.tab ? 'page' : 'false');
	}
	content.replaceChildren();
	if (ui.tab === 'sources') {
		sources();
	} else if (ui.tab === 'activity') {
		activity();
	} else if (selected) {
		details(selected);
	} else {
		library();
	}
	const buttons = [...document.querySelectorAll('[data-action]')];
	for (const button of buttons) {
		button.disabled = !!model.busy && !['details', 'back', 'settings', 'log'].includes(button.dataset.action);
	}
	byId('updateAll').disabled ||= !visibleUpdates.length;
	if (focused?.dataset.action && !focused.isConnected) {
		buttons.find(btn => btn.dataset.action === focused.dataset.action && btn.dataset.id === focused.dataset.id)?.focus({ preventScroll: true });
	}
	api.setState(ui);
}

document.addEventListener('click', event => {
	const button = event.target.closest('button');
	if (!button) {
		return;
	}
	const { tab, action: command, id } = button.dataset;
	if (tab || command === 'details' || command === 'back') {
		ui.tab = tab ?? 'library';
		ui.id = id;
		render();
		window.scrollTo(0, 0);
		(content.querySelector('.back') ?? (ui.tab === 'library' ? search : button)).focus();
	} else if (command === 'updateAll') {
		api.postMessage({ command: 'update', ids: visibleUpdates });
	} else if (command) {
		api.postMessage({ command, id });
	}
});
search.addEventListener('input', () => { ui.search = search.value; render(); });
filter.addEventListener('change', () => { ui.filter = filter.value; render(); });
window.addEventListener('message', event => {
	model = event.data;
	if (model.destination) {
		ui.tab = model.destination.tab;
		ui.id = model.destination.id;
	}
	render();
});
api.postMessage({ command: 'ready' });
