// Script test runner — 与 run-render-tests.mjs 同构，扫描 tests/script/*.test.ts。
// 差异：为 esbuild 增加 '@' 路径别名（src 模块内部使用 @/ 导入），
// 并跳过仍停留在 vitest 语法的历史测试文件（项目未安装 vitest，无法运行）。
import { build } from 'esbuild';
import { mkdir, readFile, readdir, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { spawn } from 'node:child_process';

const root = resolve(new URL('..', import.meta.url).pathname);
const sourceDir = join(root, 'tests', 'script');
const outputDir = join(root, '.tmp-script-tests');
await rm(outputDir, { recursive: true, force: true });
await mkdir(outputDir, { recursive: true });

const testFiles = [];
for (const file of (await readdir(sourceDir)).filter((f) => f.endsWith('.test.ts')).sort()) {
  const content = await readFile(join(sourceDir, file), 'utf-8');
  if (/from\s+['"]vitest['"]/.test(content)) {
    console.warn(`[run-script-tests] 跳过 vitest 风格测试（未安装 vitest）: ${file}`);
    continue;
  }
  testFiles.push(file);
}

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
    alias: { '@': join(root, 'src') },
  });
  bundledFiles.push(outfile);
}

if (bundledFiles.length === 0) {
  console.log('[run-script-tests] 没有可运行的测试文件');
  process.exit(0);
}

const child = spawn(process.execPath, ['--test', '--test-reporter=spec', ...bundledFiles], { stdio: 'inherit' });
child.on('exit', async (code, signal) => {
  await rm(outputDir, { recursive: true, force: true });
  process.exit(signal ? 1 : (code ?? 1));
});
