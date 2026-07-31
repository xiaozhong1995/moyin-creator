import { build } from 'esbuild';
import { mkdir, readdir, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { spawn } from 'node:child_process';

const root = resolve(new URL('..', import.meta.url).pathname);
const sourceDir = join(root, 'tests', 'render');
const outputDir = join(root, '.tmp-render-tests');
await rm(outputDir, { recursive: true, force: true });
await mkdir(outputDir, { recursive: true });

const testFiles = (await readdir(sourceDir)).filter((file) => file.endsWith('.test.ts')).sort();
const bundledFiles = [];
for (const file of testFiles) {
  const outfile = join(outputDir, file.replace(/\.ts$/, '.mjs'));
  await build({
    entryPoints: [join(sourceDir, file)],
    outfile,
    bundle: true,
    platform: 'node',
    format: 'esm',
    packages: 'external',
    sourcemap: false,
    logLevel: 'silent',
  });
  bundledFiles.push(outfile);
}

const child = spawn(process.execPath, ['--test', '--test-reporter=spec', ...bundledFiles], { stdio: 'inherit' });
child.on('exit', async (code, signal) => {
  await rm(outputDir, { recursive: true, force: true });
  process.exit(signal ? 1 : (code ?? 1));
});
