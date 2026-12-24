import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { gzipSync } from 'node:zlib';
import { createRequire } from 'node:module';
import { parentPort, workerData } from 'node:worker_threads';
import type factory from '7z-wasm';
import { type Entry, type Request, validateName } from './archive';

const limit = 128 * 1024 * 1024;
const maxEntries = 10000;
const tooLarge = '한 작업에서 최대 128 MiB, 10,000개 항목까지 처리할 수 있습니다.';

async function execute(request: Request): Promise<Entry[]> {
	const load = createRequire(__filename);
	const engine: typeof factory = load(fs.existsSync(path.join(__dirname, '7zz.umd.js')) ? './7zz.umd.js' : '7z-wasm');
	let output = '';
	const log = (line: string) => {
		if (output.length > 8 * 1024 * 1024) {
			throw new Error(tooLarge);
		}
		output += line + '\n';
	};
	const module = await engine({ print: log, printErr: log, stdin: () => { throw new Error('PASSWORD'); } });
	const memory = module.FS;
	// No NODEFS mounts. Even malformed archives can only address this disposable filesystem.
	const write = memory.write.bind(memory);
	let written = 0;
	memory.write = (stream, buffer, offset, length, position, own) => {
		written += length;
		if (written > limit * 2 || (position ?? 0) + length > limit * 2) {
			throw new Error(tooLarge);
		}
		return write(stream, buffer, offset, length, position, own);
	};
	function invoke(args: string[]): string {
		output = '';
		// The CLI must never wait for an interactive password on worker stdin.
		const value = request.password ?? (request.action === 'compress' ? undefined : randomUUID());
		const password = value ? ['-p' + value] : [];
		const code = module.callMain([args[0], '-bd', '-y', '-spd', ...password, ...args.slice(1)]) as unknown as number;
		if (code !== 0) {
			if (/password|encrypted/i.test(output)) {
				throw new Error('PASSWORD');
			}
			throw new Error('압축 작업에 실패했습니다. 파일 형식과 손상 여부를 확인하세요.');
		}
		return output;
	}

	let count = 0;
	let bytes = 0;
	function add(source: string, name: string): void {
		validateName(name);
		const stat = fs.lstatSync(source);
		if (++count > maxEntries || (bytes += stat.size) > limit) {
			throw new Error(tooLarge);
		}
		if (stat.isDirectory()) {
			memory.mkdir(name);
			for (const child of fs.readdirSync(source)) {
				add(path.join(source, child), name + '/' + child);
			}
		} else if (stat.isFile()) {
			memory.writeFile(name, fs.readFileSync(source));
		} else {
			throw new Error('심볼릭 링크와 특수 파일은 지원하지 않습니다.');
		}
	}

	memory.mkdir('/work');
	memory.chdir('/work');
	if (request.action === 'compress') {
		if (new Set(request.paths.map(source => path.basename(source))).size !== request.paths.length) {
			throw new Error('같은 이름의 파일이 여러 개 있습니다.');
		}
		for (const source of request.paths) {
			add(source, path.basename(source));
		}
		const name = 'archive.' + request.format;
		const encryption = request.password ? [request.format === '7z' ? '-mhe=on' : '-mem=AES256'] : [];
		const format = request.format === 'tar.gz' ? 'tar' : request.format;
		invoke(['a', '-t' + format, ...encryption, '/archive.' + format, '.']);
		const outputBytes = memory.readFile('/archive.' + format);
		const data = request.format === 'tar.gz' ? new Uint8Array(gzipSync(outputBytes)) : outputBytes;
		return [{ name, size: data.length, directory: false, data }];
	}

	if (!fs.lstatSync(request.archive).isFile()) {
		throw new Error('압축 파일을 선택하세요.');
	}
	let input = path.basename(request.archive);
	add(request.archive, input);
	if (/\.(tgz|tar\.(gz|xz|bz2))$/i.test(input)) {
		invoke(['e', './' + input, '-o/layer']);
		const files = memory.readdir('/layer').filter(name => name !== '.' && name !== '..');
		if (files.length !== 1 || !memory.isFile(memory.lstat('/layer/' + files[0]).mode)) {
			throw new Error('TAR 파일을 읽을 수 없습니다.');
		}
		input = 'payload.tar';
		memory.chdir('/layer');
		if (files[0] !== input) {
			memory.rename(files[0], input);
		}
	}

	const listing = invoke(['l', '-ba', '-slt', './' + input]);
	const entries: Entry[] = [];
	const originalNames = new Map<string, string>();
	bytes = 0;
	for (const block of listing.split(/\n\n+/)) {
		const raw = /^Path = (.*)$/m.exec(block)?.[1];
		if (!raw || raw === '.' || raw === './' || raw === '._.') {
			continue;
		}
		const name = raw.replace(/^\.\//, '').replace(/\/$/, '');
		validateName(name);
		if (originalNames.has(name) || /^(Symbolic Link|Hard Link) = .+$/m.test(block)) {
			throw new Error('중복 경로나 링크가 포함된 압축 파일은 지원하지 않습니다.');
		}
		originalNames.set(name, raw);
		const size = Number(/^Size = (\d+)$/m.exec(block)?.[1] ?? 0);
		if (entries.length >= maxEntries || (bytes += size) > limit) {
			throw new Error(tooLarge);
		}
		entries.push({ name, size, directory: /^(Folder = \+|Attributes = D|Mode = d)/m.test(block) });
	}
	if (request.action === 'preview' || !entries.length) {
		return entries;
	}
	const selected = request.selected && new Set(request.selected);
	const result = entries.filter(entry => !selected || selected.has(entry.name));
	if (result.length) {
		invoke(['x', '-aos', '-o/result', './' + input, '--', ...(selected ? result.map(entry => originalNames.get(entry.name)!) : [])]);
	}
	for (const entry of result) {
		const file = '/result/' + entry.name;
		const stat = memory.lstat(file);
		if (entry.directory ? !memory.isDir(stat.mode) : !memory.isFile(stat.mode)) {
			throw new Error('일반 파일과 폴더만 추출할 수 있습니다.');
		}
		if (!entry.directory) {
			if (stat.size !== entry.size) {
				throw new Error('추출한 파일의 크기가 목록과 다릅니다.');
			}
			entry.data = memory.readFile(file);
		}
	}
	return result;
}

execute(workerData).then(entries => parentPort?.postMessage(entries, entries.flatMap(entry => entry.data ? [entry.data.buffer as ArrayBuffer] : [])));
