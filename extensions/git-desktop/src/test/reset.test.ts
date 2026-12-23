/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { ensureReady, Git } from '../git';
import { resetToCommit } from '../reset';
import { fixture } from './fixture';

const saved = () => undefined;
const accept = async () => true;
const status = async (git: Git) => ensureReady(git, (await git.status()).revision);

function history(t: TestContext) {
	const repo = fixture(t);
	repo.write('tracked.txt', 'target\n');
	const target = repo.commit('target commit');
	repo.write('tracked.txt', 'head\n');
	const head = repo.commit('second commit');
	repo.write('tracked.txt', 'staged\n');
	repo.git('add', 'tracked.txt');
	repo.write('tracked.txt', 'working\n');
	repo.write('notes.txt', 'untracked\n');
	return { ...repo, target, head };
}

for (const mode of ['soft', 'mixed', 'hard'] as const) {
	test(mode + ' 모드는 확인한 커밋으로만 이동하고 각 방식의 파일·인덱스 동작을 지킨다', async t => {
		const { api, git, root, target, head } = history(t);
		git('update-ref', 'refs/remotes/origin/main', head);
		let prompts = 0;
		const changed = await resetToCommit(api, await status(api), target, mode, async plan => {
			prompts++;
			assert.deepStrictEqual(plan, { mode, branch: 'main', head, target, removed: 1, incoming: 0, staged: 1, unstaged: 1, subject: 'target commit' });
			return true;
		}, saved);
		assert.strictEqual(prompts, 1);
		assert.strictEqual(changed, true);
		assert.strictEqual(git('rev-parse', 'HEAD').trim(), target);
		assert.strictEqual(git('rev-parse', 'ORIG_HEAD').trim(), head);
		assert.strictEqual(git('rev-parse', 'refs/remotes/origin/main').trim(), head);
		assert.strictEqual(git('show', ':tracked.txt'), mode === 'soft' ? 'staged\n' : 'target\n');
		assert.strictEqual(fs.readFileSync(path.join(root, 'tracked.txt'), 'utf8'), mode === 'hard' ? 'target\n' : 'working\n');
		assert.strictEqual(fs.readFileSync(path.join(root, 'notes.txt'), 'utf8'), 'untracked\n');
	});
}

test('리셋 확인을 취소하면 브랜치, 스테이징, 파일 내용을 유지한다', async t => {
	const { api, git, root, target, head } = history(t);
	const initial = await status(api);
	for (const mode of ['soft', 'mixed', 'hard'] as const) {
		assert.strictEqual(await resetToCommit(api, initial, target, mode, async () => false, saved), false);
		assert.strictEqual(git('rev-parse', 'HEAD').trim(), head);
		assert.strictEqual(git('show', ':tracked.txt'), 'staged\n');
		assert.strictEqual(fs.readFileSync(path.join(root, 'tracked.txt'), 'utf8'), 'working\n');
	}
});

test('Hard 확인 중 덮어쓴 작업 파일과 저장하지 않은 변경은 보호한다', async t => {
	const { api, git, root, target, head, write } = history(t);
	const initial = await status(api);
	await assert.rejects(resetToCommit(api, initial, target, 'hard', accept, () => { throw new Error('dirty'); }), /dirty/);
	await assert.rejects(resetToCommit(api, initial, target, 'hard', async () => {
		write('tracked.txt', 'edited during confirmation\n');
		return true;
	}, saved), /변경/);
	assert.strictEqual(git('rev-parse', 'HEAD').trim(), head);
	assert.strictEqual(fs.readFileSync(path.join(root, 'tracked.txt'), 'utf8'), 'edited during confirmation\n');
});

test('대상과 충돌하는 무시 파일을 Hard로 덮어쓰지 않고 같은 폴더의 다른 파일은 허용한다', async t => {
	const { api, git, root, write, commit } = fixture(t);
	write('cache/output.txt', 'tracked');
	const target = commit('target');
	git('rm', 'cache/output.txt');
	write('.gitignore', 'cache/\n');
	const head = commit('ignore cache');
	write('cache/keep.txt', 'keep');
	const initial = await status(api);
	await assert.rejects(resetToCommit(api, initial, target, 'hard', async () => {
		write('cache/output.txt', 'ignored');
		return true;
	}, saved), /덮어/);
	assert.strictEqual(git('rev-parse', 'HEAD').trim(), head);
	assert.strictEqual(fs.readFileSync(path.join(root, 'cache/output.txt'), 'utf8'), 'ignored');
	fs.unlinkSync(path.join(root, 'cache/output.txt'));
	assert.strictEqual(await resetToCommit(api, initial, target, 'hard', accept, saved), true);
	assert.strictEqual(fs.readFileSync(path.join(root, 'cache/keep.txt'), 'utf8'), 'keep');
});

test('브랜치 전환, 병합 시작, 분리된 HEAD와 잘못된 커밋은 리셋을 중단한다', async t => {
	const { api, git, root, target, head } = history(t);
	const initial = await status(api);
	await assert.rejects(resetToCommit(api, initial, '--hard', 'soft', accept, saved));
	await assert.rejects(resetToCommit(api, initial, target, 'mixed', async () => {
		git('switch', '-c', 'elsewhere');
		return true;
	}, saved));
	assert.strictEqual(git('rev-parse', 'HEAD').trim(), head);
	const next = await status(api);
	await assert.rejects(resetToCommit(api, next, target, 'soft', async () => {
		fs.writeFileSync(path.join(root, '.git', 'MERGE_HEAD'), target + '\n');
		return true;
	}, saved));
	fs.unlinkSync(path.join(root, '.git', 'MERGE_HEAD'));
	git('switch', '--detach', head);
	await assert.rejects(resetToCommit(api, await status(api), target, 'hard', accept, saved));
	assert.strictEqual(git('rev-parse', 'HEAD').trim(), head);
});
