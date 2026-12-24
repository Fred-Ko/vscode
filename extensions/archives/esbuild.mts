import { copyFileSync } from 'node:fs';
import * as path from 'node:path';
import { resolvePackageDirectory } from '../esbuild-common.mts';
import { run } from '../esbuild-extension-common.mts';

const srcDir = path.join(import.meta.dirname, 'src');
const engine = resolvePackageDirectory(import.meta.dirname, '7z-wasm');

await run({
	platform: 'node',
	entryPoints: {
		main: path.join(srcDir, 'main.ts'),
		worker: path.join(srcDir, 'worker.ts'),
	},
	srcDir,
	outdir: path.join(import.meta.dirname, 'dist'),
}, process.argv, out => {
	// Keep the unmodified, replaceable engine and its license next to the worker.
	for (const file of ['7zz.umd.js', '7zz.wasm', 'License.txt', 'unRarLicense.txt']) {
		copyFileSync(path.join(engine, file), path.join(out, file));
	}
});
