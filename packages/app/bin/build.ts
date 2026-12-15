/**
 * Bundle the app with esbuild. Electron's Node does not strip TypeScript, so unlike the rest of
 * the repository the app is bundled:
 *
 *   src/main/main.ts       → out/main.cjs              Electron main (Node 24, CommonJS)
 *   src/preload/preload.ts → out/preload.cjs           sandboxed preload (may require only 'electron')
 *   src/core/main.ts       → out/core.cjs              the core, an Electron utility process
 *   src/renderer/main.ts   → out/renderer/renderer.js  the window (Chromium 152, ES module)
 *                            out/renderer/renderer.css, index.html
 *   @texforge/preview/worker → out/renderer/raster-worker.js  the preview's raster worker (ES module),
 *                            out/renderer/mupdf-wasm.wasm     with MuPDF's wasm beside it
 *
 *   node bin/build.ts [--minify]
 */

import { copyFile, mkdir, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import * as esbuild from 'esbuild';
import { MUPDF_WASM_FILE, mupdfWasm, RASTER_WORKER_FILE, rasterWorkerEntry, rasterWorkerExternal } from '@texforge/preview/assets';

export const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const outDir = path.join(appDir, 'out');

export type BundleName = 'main' | 'preload' | 'core' | 'renderer' | 'raster-worker' | 'palette-preload' | 'palette' | 'project-search-worker' | 'project-git-worker' | 'tools-worker' | 'bib-worker';

export function configs(options: { minify?: boolean } = {}): Array<{ name: BundleName; options: esbuild.BuildOptions }> {
  const common: esbuild.BuildOptions = {
    absWorkingDir: appDir,
    bundle: true,
    sourcemap: 'linked',
    minify: options.minify === true,
    legalComments: 'none',
    logLevel: 'warning',
  };
  const node: esbuild.BuildOptions = { ...common, platform: 'node', format: 'cjs', target: 'node24', external: ['electron'] };
  return [
    { name: 'main', options: { ...node, entryPoints: ['src/main/main.ts'], outfile: 'out/main.cjs' } },
    { name: 'preload', options: { ...node, entryPoints: ['src/preload/preload.ts'], outfile: 'out/preload.cjs' } },
    // the math symbol palette's window (main/palette.ts): its own preload and page
    { name: 'palette-preload', options: { ...node, entryPoints: ['src/preload/palette-preload.ts'], outfile: 'out/palette-preload.cjs' } },
    {
      name: 'palette',
      options: { ...common, platform: 'browser', format: 'esm', target: 'chrome152', entryPoints: ['src/palette/main.ts'], outfile: 'out/renderer/palette.js' },
    },
    { name: 'core', options: { ...node, entryPoints: ['src/core/main.ts'], outfile: 'out/core.cjs' } },
    {
      name: 'renderer',
      options: { ...common, platform: 'browser', format: 'esm', target: 'chrome152', entryPoints: ['src/renderer/main.ts'], outfile: 'out/renderer/renderer.js' },
    },
    {
      name: 'raster-worker',
      options: {
        ...common,
        platform: 'browser',
        format: 'esm',
        target: 'chrome152',
        entryPoints: [rasterWorkerEntry],
        outfile: `out/renderer/${RASTER_WORKER_FILE}`,
        external: [...rasterWorkerExternal],
      },
    },
    // the project tools (handover/project-tools.md): Find in Project's worker thread in main, and
    // the window's worker for word counts and change-mark diffs
    { name: 'project-search-worker', options: { ...node, entryPoints: ['src/main/project-tools/search-worker.ts'], outfile: 'out/project-search-worker.cjs' } },
    // the change marks' git reader, a worker thread in main (git-host.ts)
    { name: 'project-git-worker', options: { ...node, entryPoints: ['src/main/project-tools/git-worker.ts'], outfile: 'out/project-git-worker.cjs' } },
    {
      name: 'tools-worker',
      options: { ...common, platform: 'browser', format: 'esm', target: 'chrome152', entryPoints: ['src/renderer/project-tools/tools-worker.ts'], outfile: 'out/renderer/tools-worker.js' },
    },
    // editing assistance (handover/editor-assist.md): the worker thread in main that parses bibliographies
    { name: 'bib-worker', options: { ...node, entryPoints: ['src/main/assist/bib-worker.ts'], outfile: 'out/bib-worker.cjs' } },
  ];
}

export async function copyStatic(): Promise<void> {
  await mkdir(path.join(outDir, 'renderer'), { recursive: true });
  await copyFile(path.join(appDir, 'src/renderer/index.html'), path.join(outDir, 'renderer/index.html'));
  await copyFile(path.join(appDir, 'src/palette/palette.html'), path.join(outDir, 'renderer/palette.html'));
  await copyFile(mupdfWasm, path.join(outDir, 'renderer', MUPDF_WASM_FILE));
  await (await import('./copy-file-icons.ts')).copyFileIcons(path.join(outDir, 'renderer'));
}

/** A sandboxed preload has no Node: its bundle may require nothing but 'electron'. */
export async function checkPreload(): Promise<void> {
  for (const file of ['preload.cjs', 'palette-preload.cjs']) {
    const code = await readFile(path.join(outDir, file), 'utf8');
    const required = [...code.matchAll(/\brequire\(\s*["']([^"']+)["']\s*\)/g)].map((m) => m[1]!);
    const bad = required.filter((r) => r !== 'electron');
    if (bad.length > 0) throw new Error(`${file} requires ${bad.join(', ')}; a sandboxed preload may require only 'electron'`);
  }
}

export async function buildAll(options: { minify?: boolean } = {}): Promise<void> {
  await rm(outDir, { recursive: true, force: true });
  await Promise.all(configs(options).map((c) => esbuild.build(c.options)));
  await copyStatic();
  await checkPreload();
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1] === fileURLToPath(import.meta.url)) {
  const t0 = performance.now();
  await buildAll({ minify: process.argv.includes('--minify') });
  console.log(`built ${path.relative(process.cwd(), outDir) || outDir} in ${Math.round(performance.now() - t0)} ms`);
}
