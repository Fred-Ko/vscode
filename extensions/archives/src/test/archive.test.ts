import { strict as assert } from 'node:assert';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { test, type TestContext } from 'node:test';
import { gzipSync } from 'node:zlib';
import { runWorker, saveEntries, validateName } from '../archive';

async function fixture(t: TestContext) {
	const root = await fs.mkdtemp(path.join(os.tmpdir(), 'archives-'));
	t.after(() => fs.rm(root, { recursive: true, force: true }));
	const folder = path.join(root, 'folder');
	await fs.mkdir(folder);
	await fs.mkdir(path.join(folder, 'empty'));
	await fs.writeFile(path.join(folder, '한 글.txt'), '테스트');
	await fs.writeFile(path.join(folder, '-file'), Buffer.from([0, 255]));
	return { root, folder };
}

for (const format of ['zip', '7z', 'tar', 'tar.gz'] as const) {
	test(format + ' 목록, 선택 추출, 빈 폴더 및 전체 추출', async t => {
		const { root, folder } = await fixture(t);
		const [compressed] = await runWorker({ action: 'compress', format, paths: [folder] });
		const archive = path.join(root, 'test.' + format);
		await fs.writeFile(archive, compressed.data!);
		const list = await runWorker({ action: 'preview', archive });
		assert.equal(list.length, 4);
		assert.ok(list.every(entry => !entry.data));
		const name = list.find(entry => entry.name.endsWith('.txt'))!.name;
		const selected = await runWorker({ action: 'extract', archive, selected: [name] });
		assert.equal(selected.length, 1);
		assert.equal(Buffer.from(selected[0].data!).toString(), '테스트');
		const destination = path.join(root, 'result');
		await saveEntries(destination, await runWorker({ action: 'extract', archive }));
		assert.deepEqual(await fs.readdir(path.join(destination, 'folder/empty')), []);
		assert.deepEqual(await fs.readFile(path.join(destination, 'folder/-file')), Buffer.from([0, 255]));
		if (format === 'tar') {
			await fs.writeFile(archive + '.gz', gzipSync(compressed.data!));
			assert.equal((await runWorker({ action: 'extract', archive: archive + '.gz' })).length, 4);
		}
	});

	if (format === 'zip' || format === '7z') {
		test(format + ' 암호 누락, 오류 및 올바른 암호', async t => {
			const { root, folder } = await fixture(t);
			const [file] = await runWorker({ action: 'compress', format, paths: [folder], password: 'secret' });
			const archive = path.join(root, 'secure.' + format);
			await fs.writeFile(archive, file.data!);
			await assert.rejects(runWorker({ action: 'extract', archive }), /PASSWORD/);
			await assert.rejects(runWorker({ action: 'extract', archive, password: 'wrong' }), /PASSWORD/);
			assert.equal((await runWorker({ action: 'extract', archive, password: 'secret' })).length, 4);
		});
	}
}

test('경로 이탈, 기기 이름, 기존 파일 덮어쓰기와 중복 항목 차단', async t => {
	for (const name of ['../bad', 'a/../../bad', '/root', 'C:/bad', 'a\\b', 'NUL.txt', 'x:stream']) {
		assert.throws(() => validateName(name));
	}
	const { root, folder } = await fixture(t);
	const entry = { name: '-file', directory: false, size: 1, data: new Uint8Array([1]) };
	await assert.rejects(saveEntries(folder, [entry]), { code: 'EEXIST' });
	assert.deepEqual(await fs.readFile(path.join(folder, '-file')), Buffer.from([0, 255]));
	const destination = path.join(root, 'duplicate');
	await assert.rejects(saveEntries(destination, [entry, entry]), { code: 'EEXIST' });
	await assert.rejects(fs.stat(destination), { code: 'ENOENT' });
});

test('링크 및 용량 초과 파일 압축 거부', async t => {
	const { root, folder } = await fixture(t);
	const link = path.join(root, 'link');
	await fs.symlink(folder, link, 'junction');
	await assert.rejects(runWorker({ action: 'compress', format: 'zip', paths: [link] }), /링크/);
	const large = path.join(root, 'large');
	await fs.writeFile(large, '');
	await fs.truncate(large, 129 * 1024 * 1024);
	await assert.rejects(runWorker({ action: 'compress', format: 'zip', paths: [large] }), /128 MiB/);
});
