/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fixture } from './fixture';
import { localFile, objectId, requireFiles, stageFiles, parseStatus, SizeLimitError } from '../git';
import { loadDiff, applyHunk, changeTotals } from '../diff';
import type { CancellationToken } from 'vscode';

test('첫 커밋 전에도 와일드카드, 공백, 줄바꿈이 있는 경로만 정확히 선택하고 해제한다', async t => {
	const { api, git, write } = fixture(t);
	const names = process.platform === 'win32' ? ['a [1].txt', '--all'] : ['a [1].txt', '--all', 'line\nbreak', ':(glob)*', 'dir\tname/한글.md'];
	for (const name of names.concat('a 1.txt', 'other.txt')) {
		write(name, 'content');
	}
	const before = await api.status();
	assert.equal(before.branch, 'main');
	assert.equal(before.head, '');
	assert.deepEqual(await api.history(100, 'all', ''), []);
	await stageFiles(api, requireFiles(before.files, names), true);
	assert.deepEqual(git('ls-files', '-z').split('\0').filter(Boolean).sort(), [...names].sort());
	const after = await api.status();
	assert.notEqual(after.revision, before.revision);
	await stageFiles(api, requireFiles(after.files, names), false);
	assert.equal(git('ls-files'), '');
	assert.equal((await api.status()).revision, before.revision);
});

test('이동한 파일은 이전 경로와 현재 경로를 함께 처리하고 첫 커밋과 이동 기록을 연다', async t => {
	const { api, git, write, commit } = fixture(t);
	write('old name.txt', 'hello\n');
	const rootCommit = commit('first');
	git('mv', 'old name.txt', 'new name.txt');
	const rename = (await api.status()).files;
	assert.equal(rename[0].original, 'old name.txt');
	assert.equal(rename[0].path, 'new name.txt');
	assert.equal(rename[0].index, 'R');
	assert.equal((await loadDiff(api, 'new name.txt', true)).before, 'hello\n');
	await stageFiles(api, rename, false);
	assert.equal(git('diff', '--cached', '--name-only'), '');
	assert.equal(git('ls-files'), 'old name.txt\n');
	const head = commit('renamed');
	const old = await loadDiff(api, 'old name.txt', false, rootCommit);
	assert.deepEqual([old.before, old.after], ['', 'hello\n']);
	const now = await loadDiff(api, 'new name.txt', false, head);
	assert.deepEqual([now.before, now.after], ['hello\n', 'hello\n']);
	assert.equal((await api.commitFiles(head))[0].original, 'old name.txt');
	assert.deepStrictEqual((await api.commitFiles(head))[0].stats, { insertions: 0, deletions: 0 });
	const log = await api.history(20, 'mine', head);
	assert.deepEqual(log.map(c => c.message), ['renamed', 'first']);
	assert.deepEqual(log[0].parents, [rootCommit]);
	assert.ok(log[0].refs.includes('main'));
});

test('커밋의 파일별 줄 수는 특수 경로, 바이너리, 추가와 삭제를 구분한다', async t => {
	const { api, write, root, commit, git } = fixture(t);
	const strange = process.platform === 'win32' ? 'dir/name with spaces.txt' : 'dir/한글\tname\nhere.txt';
	write(strange, 'one\ntwo\n');
	write('delete.txt', 'gone\n');
	const initial = commit('initial');
	assert.deepStrictEqual((await api.commitFiles(initial)).map(file => [file.index, file.stats?.insertions]).sort(),
		[['A', 1], ['A', 2]]);
	write(strange, 'one\nreplacement\nextra\n');
	write('added.txt', 'new\n');
	write('other.bin', Buffer.from([1, 0, 2]));
	fs.unlinkSync(path.join(root, 'delete.txt'));
	const head = commit('edit');
	const files = await api.commitFiles(head);
	assert.deepStrictEqual(Object.fromEntries(files.map(file => [file.path, [file.index, file.stats]])), {
		[strange]: ['M', { insertions: 2, deletions: 1 }],
		'added.txt': ['A', { insertions: 1, deletions: 0 }],
		'delete.txt': ['D', { insertions: 0, deletions: 1 }],
		'other.bin': ['A', undefined]
	});
	git('commit', '--allow-empty', '-qm', 'empty');
	assert.deepStrictEqual(await api.commitFiles(git('rev-parse', 'HEAD').trim()), []);
});

test('병합 커밋의 파일 목록과 줄 수는 첫 번째 부모를 기준으로 계산한다', async t => {
	const { api, write, commit, git } = fixture(t);
	write('base', 'base\n');
	commit('common');
	git('switch', '-c', 'other');
	write('other.txt', 'a\nb\n');
	commit('second parent');
	git('switch', 'main');
	write('main.txt', 'main\n');
	commit('first parent');
	git('merge', '--no-edit', 'other');
	const files = await api.commitFiles(git('rev-parse', 'HEAD').trim());
	assert.deepStrictEqual(files.map(f => [f.path, f.stats]), [['other.txt', { insertions: 2, deletions: 0 }]]);
});

test('두 구간 중 하나만 적용하고 다시 해제하며 비교 이후 바뀐 패치는 거절한다', async t => {
	const { api, git, write, commit } = fixture(t);
	const name = 'src/file [1].ts';
	const original = Array.from({ length: 45 }, (_, i) => 'line ' + i).join('\r\n');
	const first = original.replace('line 1\r', 'first\r');
	const both = first.replace('line 40', 'second');
	write(name, original);
	commit('first');
	write(name, both);
	const diff = await loadDiff(api, name, false);
	assert.equal(diff.hunks.length, 2);
	assert.deepEqual([diff.insertions, diff.deletions], [2, 2]);
	await applyHunk(api, name, false, 0, diff.fingerprint!);
	assert.equal(git('show', ':' + name), first);
	assert.deepEqual((await api.status()).files.map(f => f.index + f.worktree), ['MM']);
	const remaining = await loadDiff(api, name, false);
	assert.deepEqual([remaining.before, remaining.after], [first, both]);
	const staged = await loadDiff(api, name, true);
	assert.deepEqual([staged.before, staged.after], [original, first]);
	await applyHunk(api, name, true, 0, staged.fingerprint!);
	assert.equal(git('show', ':' + name), original);
	write(name, both + ' extra');
	await assert.rejects(applyHunk(api, name, false, 1, diff.fingerprint!));
	assert.equal(git('diff', '--cached'), '');
});

test('추가, 삭제, 바이너리, 대형 파일을 구분하고 파일이 없는 경우 잘못된 경로를 읽지 않는다', async t => {
	const { api, write, commit, root } = fixture(t);
	write('removed.md', 'one\ntwo\n');
	commit('first');
	fs.unlinkSync(path.join(root, 'removed.md'));
	write('new.txt', 'hi\n');
	write('binary', Buffer.from([65, 0, 80]));
	write('large', Buffer.alloc(3 * 1024 * 1024 + 1, 65));
	assert.equal((await loadDiff(api, 'removed.md', false)).deletions, 2);
	assert.equal((await loadDiff(api, 'new.txt', false)).insertions, 1);
	for (const name of ['binary', 'large', 'not-changed']) {
		assert.ok((await loadDiff(api, name, false)).unavailable);
	}
	await assert.rejects(api.run(['status'], { max: 1 }), SizeLimitError);
	await assert.rejects(api.run(['status'], { token: { isCancellationRequested: true, onCancellationRequested: () => { throw new Error('cancelled'); } } satisfies CancellationToken }));
	for (const bad of ['../outside', '/absolute', './file', 'sub/.git/info/exclude', 'a\0b']) {
		assert.throws(() => localFile(root, bad));
	}
	assert.throws(() => objectId('--help'));
	assert.throws(() => requireFiles([], ['gone.txt']));
});

test('원격 추적 브랜치 앞뒤 개수와 분리된 HEAD, 충돌 상태를 구분한다', async t => {
	const { api, git, parent, write, commit } = fixture(t);
	write('a.txt', 'start');
	const first = commit('initial');
	const remote = path.join(parent, 'remote.git');
	git('init', '--bare', '-q', remote);
	git('remote', 'add', 'origin', remote);
	git('push', '-u', 'origin', 'main');
	write('a.txt', 'local');
	commit('local');
	const ahead = await api.status();
	assert.deepEqual([ahead.ahead, ahead.behind, ahead.upstream], [1, 0, 'origin/main']);
	git('switch', '--detach', first);
	assert.equal((await api.status()).branch, '');
	git('switch', '-c', 'other');
	write('a.txt', 'other');
	commit('other');
	assert.throws(() => git('merge', 'main'));
	const conflicted = (await api.status()).files;
	assert.equal(conflicted[0].conflict, true);
	assert.equal(conflicted[0].path, 'a.txt');
	await assert.rejects(stageFiles(api, conflicted, true));
	assert.ok((await loadDiff(api, 'a.txt', false)).unavailable);
	assert.equal(parseStatus('# branch.ab +3 -5\0').behind, 5);
});

test('파일별 변경 합계는 인덱스와 작업 트리를 중복 집계하지 않고 새 파일과 이름 변경을 구분한다', async t => {
	const { api, write, commit, git } = fixture(t);
	write('resource.txt', 'a\nb\nc\n');
	write('renamed.txt', 'no change\n');
	const head = commit('initial');
	write('resource.txt', 'a\nb\nc\nd\n');
	git('add', 'resource.txt');
	write('resource.txt', 'a\nb\nd\n');
	write('untracked.txt', 'line 1\nline 2');
	git('mv', 'renamed.txt', 'renamed again.txt');
	assert.deepStrictEqual(await changeTotals(api, head, (await api.status()).files), { insertions: 3, deletions: 1 });
	const many = Array.from({ length: 33 }, (_, i) => ({ path: String(i), index: '.', worktree: '?' }));
	assert.strictEqual(await changeTotals(api, head, many), undefined);
});

test('인덱스에서만 지운 파일은 한 행으로 표시하며 실제 파일을 유지한다', async t => {
	const { api, write, commit, git, root } = fixture(t);
	write('local.txt', 'before\n');
	commit('first');
	git('rm', '--cached', 'local.txt');
	write('local.txt', 'after\n');
	const state = await api.status();
	assert.strictEqual(state.files.length, 1);
	const selected = requireFiles(state.files, ['local.txt']);
	assert.deepStrictEqual([selected[0].index, selected[0].worktree], ['D', '?']);
	assert.strictEqual((await loadDiff(api, 'local.txt', true)).before, 'before\n');
	assert.strictEqual((await loadDiff(api, 'local.txt', false)).after, 'after\n');
	await stageFiles(api, selected, false);
	assert.strictEqual(git('diff', '--cached'), '');
	assert.strictEqual(fs.readFileSync(path.join(root, 'local.txt'), 'utf8'), 'after\n');
});
