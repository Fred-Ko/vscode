/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fixture } from './fixture';
import { Git } from '../git';
import { IgnoreEdits, appendRules, parentFolders, readRules, rulePath, rulesFor } from '../ignore';

type Ignore = Parameters<typeof rulesFor>[0];
const ignore = (paths: string[], kind: Ignore['kind'] = 'shared', options: { extension?: string; folder?: string } = {}): Ignore => ({ type: 'ignore', kind, paths, ...options });
const saved = () => undefined;

test('부모 폴더는 가까운 순서로 나열하고 선택하지 않은 폴더와 줄바꿈이 들어간 규칙은 거절한다', () => {
	assert.deepEqual(parentFolders('dir/a/b.log'), ['/dir/a', '/dir']);
	assert.deepEqual(parentFolders('b.log'), []);
	assert.deepEqual(rulesFor(ignore(['.gitignore', 'dir/.gitignore', 'dir/a b.txt', 'dir/a b.txt'])), ['dir/a b.txt']);
	assert.deepEqual(rulesFor(ignore(['a.log'], 'shared', { extension: '.log' })), ['*.log']);
	assert.throws(() => rulesFor(ignore(['a.log'], 'local', { extension: '.log' })));
	assert.throws(() => rulesFor(ignore(['a.log'], 'shared', { extension: '.txt' })));
	assert.throws(() => rulesFor(ignore(['.gitignore'])));
	assert.throws(() => rulesFor(ignore(['dir/file'], 'local', { folder: '/other' })));
	assert.throws(() => rulesFor(ignore(['line\nbreak'])));
	assert.equal(appendRules('a\r\nb', ['a', 'c', 'c']), 'a\r\nb\r\nc\r\n');
	assert.equal(appendRules('abc', ['abc']), 'abc');
});

test('선택한 여러 파일만 로컬에서 무시하고 특수 문자는 Git 패턴으로 해석되지 않게 한다', async t => {
	const { api, write, root, git } = fixture(t);
	const names = ['temp/test [1].log', 'temp/!keep', '#data.txt', 'dir/한글.txt'];
	if (process.platform !== 'win32') {
		names.push('temp/test*.txt', 'temp/trailing ');
	}
	for (const file of [...names, 'temp/test 1.log', 'temp/testA.txt']) {
		write(file, 'content');
	}
	const edits = new IgnoreEdits();
	const initial = (await readRules(api, 'local')).text;
	const id = await edits.append(api, ignore(names, 'local'));
	assert.ok(id);
	assert.equal(fs.existsSync(path.join(root, '.gitignore')), false);
	assert.deepEqual((await api.status()).files.map(f => f.path).sort(), ['temp/test 1.log', 'temp/testA.txt']);
	assert.equal(git('diff', '--cached'), '');
	assert.equal(await edits.append(api, ignore(names, 'local')), undefined);
	await edits.undo(api, id!, saved);
	assert.equal((await readRules(api, 'local')).text, initial);
	assert.equal((await api.status()).files.length, names.length + 2);
});

test('상위 폴더를 무시해도 다른 위치의 동명 폴더와 추적 중인 변경은 유지한다', async t => {
	const { api, write, commit, root } = fixture(t);
	write('dir/cache/tracked.log', 'tracked');
	commit('first');
	write('dir/cache/tracked.log', 'edited');
	write('dir/cache/dev.log', 'local');
	write('other/dir/cache/dev.log', 'other');
	const edits = new IgnoreEdits();
	const id = await edits.append(api, ignore(['dir/cache/dev.log'], 'shared', { folder: '/dir/cache' }));
	assert.equal((await readRules(api, 'shared')).text, '/dir/cache\n');
	assert.deepEqual((await api.status()).files.map(f => f.path).sort(), ['.gitignore', 'dir/cache/tracked.log', 'other/dir/cache/dev.log']);
	await edits.undo(api, id!, saved);
	assert.equal(fs.existsSync(path.join(root, '.gitignore')), false);
	assert.equal(fs.readFileSync(path.join(root, 'dir/cache/tracked.log'), 'utf8'), 'edited');
});

test('오래된 알림이나 외부 편집 직후의 실행 취소는 나중에 쓴 규칙을 지우지 않는다', async t => {
	const { api, write } = fixture(t);
	const edits = new IgnoreEdits();
	write('.gitignore', '\uFEFF# comment\r\nline');
	const id1 = await edits.append(api, ignore(['one.txt']));
	const id2 = await edits.append(api, ignore(['two.txt']));
	const after = (await readRules(api, 'shared')).text;
	assert.equal(after, '\uFEFF# comment\r\nline\r\none.txt\r\ntwo.txt\r\n');
	await assert.rejects(edits.undo(api, id1!, saved));
	await assert.rejects(edits.undo(api, id2!, () => { throw new Error('dirty'); }));
	assert.equal((await readRules(api, 'shared')).text, after);
	await edits.undo(api, id2!, saved);
	await edits.undo(api, id1!, saved);
	assert.equal((await readRules(api, 'shared')).text, '\uFEFF# comment\r\nline');
	const id3 = await edits.append(api, ignore(['third.txt']));
	write('.gitignore', 'manual');
	await assert.rejects(edits.undo(api, id3!, saved));
	assert.equal((await readRules(api, 'shared')).text, 'manual');
});

test('연결된 워크트리는 git rev-parse로 찾은 공용 info/exclude를 사용한다', async t => {
	const { api, git, write, commit, parent } = fixture(t);
	write('notes', 'initial');
	commit('first');
	const linked = path.join(parent, 'linked');
	git('worktree', 'add', '--quiet', '-b', 'linked', linked);
	const other = new Git('git', linked);
	const edits = new IgnoreEdits();
	const id = await edits.append(other, ignore(['cache.log'], 'local'));
	assert.equal(await rulePath(other, 'local'), await rulePath(api, 'local'));
	assert.match((await readRules(api, 'local')).text, /cache\.log/);
	await assert.rejects(edits.undo(api, id!, saved));
	await edits.undo(other, id!, saved);
	assert.doesNotMatch((await readRules(api, 'local')).text, /cache\.log/);
});

test('심볼릭 링크와 바이너리 무시 파일은 그대로 둔다', { skip: process.platform === 'win32' }, async t => {
	const { api, root, parent } = fixture(t);
	const outside = path.join(parent, 'external');
	fs.writeFileSync(outside, 'secret');
	const shared = path.join(root, '.gitignore');
	fs.symlinkSync(outside, shared);
	const edits = new IgnoreEdits();
	await assert.rejects(edits.append(api, ignore(['a'])));
	assert.equal(fs.readFileSync(outside, 'utf8'), 'secret');
	fs.unlinkSync(shared);
	fs.writeFileSync(shared, Buffer.from([0, 255]));
	await assert.rejects(edits.append(api, ignore(['a'])));
	assert.deepEqual(fs.readFileSync(shared), Buffer.from([0, 255]));
});
