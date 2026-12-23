/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { TestContext } from 'node:test';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Git } from '../git';

// Only child Git processes in this test worker see this configuration.
process.env.GIT_CONFIG_NOSYSTEM = '1';
process.env.GIT_CONFIG_GLOBAL = os.devNull;
process.env.GIT_TERMINAL_PROMPT = '0';
for (const key of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR', 'GIT_AUTHOR_NAME', 'GIT_AUTHOR_EMAIL', 'GIT_COMMITTER_NAME', 'GIT_COMMITTER_EMAIL']) {
	delete process.env[key];
}

export function fixture(t: TestContext) {
	const parent = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'git-desktop-')));
	t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
	const root = path.join(parent, 'working copy');
	fs.mkdirSync(root);
	const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] });
	git('init', '--quiet', '-b', 'main');
	git('config', 'user.name', 'Test User');
	git('config', 'user.email', 'user@example.invalid');
	git('config', 'core.autocrlf', 'false');
	git('config', 'core.precomposeunicode', 'true');
	const write = (name: string, text: string | Buffer) => {
		const target = path.join(root, name);
		fs.mkdirSync(path.dirname(target), { recursive: true });
		fs.writeFileSync(target, text);
	};
	const commit = (message: string) => {
		git('add', '-A');
		git('commit', '-qm', message);
		return git('rev-parse', 'HEAD').trim();
	};
	return { api: new Git('git', root), root, parent, git, write, commit };
}
