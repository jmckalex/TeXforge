/**
 * Bundle the app with esbuild. Electron's Node does not strip TypeScript, so unlike the rest of
 * the repository the app is bundled:
 *
 *   src/main/main.ts       → out/main.cjs              Electron main (Node 24, CommonJS)
 *   src/preload/preload.ts → out/preload.cjs           sandboxed preload (may require only 'electron')
 *   src/core/main.ts       → out/core.cjs              the core, an Electron utility process
 *   @texforge/core's host/xetex-seed-worker.ts → out/xetex-seed-worker.cjs   the core's thread that
 *                                                      fills XeTeX's font cache (found beside core.cjs)
 *   @texforge/core's host/prepare-worker.ts → out/prepare-worker.cjs   the core's thread that builds
 *                                                      formats and LuaLaTeX's font caches (beside core.cjs)
 *   @texforge/core's graphics/worker.ts → out/graphics-worker.cjs   the core's thread that draws
 *                                                      MetaPost (mplib) and PostScript (Ghostscript) files
 *   @texforge/texdist's tools/biblify-worker.ts → out/biblify-worker.cjs   the core's thread that
 *                                                      runs biblify.wasm (found beside core.cjs)
 *   src/main/assist/chktex-worker.ts → out/chktex-worker.cjs   main's thread that runs ChkTeX (the lint)
 *   src/main/docs-worker.ts → out/docs-worker.cjs   main's thread that reads a manual's page boxes (package-docs.ts)
 *   src/mcp/electron.ts    → out/mcp.mjs               the MCP server (main/mcp-mode.ts; an ES module:
 *                            out/mupdf-wasm.wasm      MuPDF's has a top-level await), MuPDF's wasm beside it
 *   src/renderer/main.ts   → out/renderer/renderer.js  the window (Chromium 152, ES module)
 *                            out/renderer/renderer.css, index.html
 *   src/settings/*-page.ts → out/renderer/settings.js, project-settings.js  the two settings windows
 *                            (settings.html, project-settings.html), each with its own preload
 *   src/help/page.ts       → out/renderer/help.js      the help window's page (help.html, help.css:
 *                                                      made from src/help/content/ by src/help/build.ts)
 *   src/docs/main.ts       → out/renderer/docs.js      a package documentation window (docs.html, docs.css;
 *                                                      main/package-docs.ts), with its own preload
 *   src/picture/main.ts    → out/renderer/picture.js   a picture window (picture.html, picture.css;
 *                                                      main/picture-window.ts, docs/22), with its own preload
 *   src/table/main.ts      → out/renderer/table.js     a table window (table.html, table.css;
 *                                                      main/table-window.ts, docs/25 §5), with its own preload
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
/**
 * The core's sources, found as Node finds the package (through the workspace's node_modules), so
 * that the packaging mirror (packaging/stage.ts), which is not beside packages/core, finds them too.
 */
const coreSrc = path.dirname(fileURLToPath(import.meta.resolve('@texforge/core')));
/** texdist's sources, likewise. */
const texdistSrc = path.dirname(fileURLToPath(import.meta.resolve('@texforge/texdist')));

export type BundleName = 'main' | 'preload' | 'core' | 'renderer' | 'raster-worker' | 'palette-preload' | 'palette' | 'bib-panel-preload' | 'bib-panel' | 'report-preload' | 'report' | 'settings-preload' | 'settings' | 'project-settings-preload' | 'project-settings' | 'help' | 'docs-preload' | 'docs' | 'picture-preload' | 'picture' | 'table-preload' | 'table' | 'project-search-worker' | 'project-git-worker' | 'tools-worker' | 'bib-worker' | 'xetex-seed-worker' | 'prepare-worker' | 'dvips-worker' | 'graphics-worker' | 'biblify-worker' | 'script-worker' | 'chktex-worker' | 'docs-worker' | 'mcp';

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
    // the bibliography panel's window (main/bib-panel.ts): its own preload and page
    { name: 'bib-panel-preload', options: { ...node, entryPoints: ['src/preload/bib-panel-preload.ts'], outfile: 'out/bib-panel-preload.cjs' } },
    {
      name: 'bib-panel',
      options: { ...common, platform: 'browser', format: 'esm', target: 'chrome152', entryPoints: ['src/bib-panel/main.ts'], outfile: 'out/renderer/bib-panel.js' },
    },
    // the report window (main/report.ts, Help → Report a Problem…): its own preload and page
    { name: 'report-preload', options: { ...node, entryPoints: ['src/preload/report-preload.ts'], outfile: 'out/report-preload.cjs' } },
    {
      name: 'report',
      options: { ...common, platform: 'browser', format: 'esm', target: 'chrome152', entryPoints: ['src/report/main.ts'], outfile: 'out/renderer/report.js' },
    },
    // the Settings window (main/settings-window.ts) and Project Settings (main/project-settings-window.ts):
    // a preload and a page each
    { name: 'settings-preload', options: { ...node, entryPoints: ['src/preload/settings-preload.ts'], outfile: 'out/settings-preload.cjs' } },
    {
      name: 'settings',
      options: { ...common, platform: 'browser', format: 'esm', target: 'chrome152', entryPoints: ['src/settings/settings-page.ts'], outfile: 'out/renderer/settings.js' },
    },
    { name: 'project-settings-preload', options: { ...node, entryPoints: ['src/preload/project-settings-preload.ts'], outfile: 'out/project-settings-preload.cjs' } },
    {
      name: 'project-settings',
      options: { ...common, platform: 'browser', format: 'esm', target: 'chrome152', entryPoints: ['src/settings/project-page.ts'], outfile: 'out/renderer/project-settings.js' },
    },
    // a package documentation window (main/package-docs.ts): its own preload and page, the preview's viewer in it
    { name: 'docs-preload', options: { ...node, entryPoints: ['src/preload/docs-preload.ts'], outfile: 'out/docs-preload.cjs' } },
    {
      name: 'docs',
      options: { ...common, platform: 'browser', format: 'esm', target: 'chrome152', entryPoints: ['src/docs/main.ts'], outfile: 'out/renderer/docs.js' },
    },
    // a picture window (main/picture-window.ts, docs/22 §3): its own preload and page, the preview's viewer in it
    { name: 'picture-preload', options: { ...node, entryPoints: ['src/preload/picture-preload.ts'], outfile: 'out/picture-preload.cjs' } },
    {
      name: 'picture',
      options: { ...common, platform: 'browser', format: 'esm', target: 'chrome152', entryPoints: ['src/picture/main.ts'], outfile: 'out/renderer/picture.js' },
    },
    // a table window (main/table-window.ts, docs/25 §5): its own preload and page, the preview's viewer in it
    { name: 'table-preload', options: { ...node, entryPoints: ['src/preload/table-preload.ts'], outfile: 'out/table-preload.cjs' } },
    {
      name: 'table',
      options: { ...common, platform: 'browser', format: 'esm', target: 'chrome152', entryPoints: ['src/table/main.ts'], outfile: 'out/renderer/table.js' },
    },
    // the help's window (main/help.ts): its page's script; the page itself is made by copyStatic
    {
      name: 'help',
      options: { ...common, platform: 'browser', format: 'esm', target: 'chrome152', entryPoints: ['src/help/page.ts'], outfile: 'out/renderer/help.js' },
    },
    { name: 'core', options: { ...node, entryPoints: ['src/core/main.ts'], outfile: 'out/core.cjs' } },
    // the core's worker thread that fills XeTeX's font cache (core's host/xetex-seed.ts looks for it
    // beside core.cjs)
    { name: 'xetex-seed-worker', options: { ...node, entryPoints: [path.join(coreSrc, 'host', 'xetex-seed-worker.ts')], outfile: 'out/xetex-seed-worker.cjs' } },
    // the core's worker thread for one-time preparation: formats, LuaLaTeX's font cache and faces
    // (core's host/prepare.ts looks for it beside core.cjs)
    { name: 'prepare-worker', options: { ...node, entryPoints: [path.join(coreSrc, 'host', 'prepare-worker.ts')], outfile: 'out/prepare-worker.cjs' } },
    // the core's worker thread for the dvips route: dvips.wasm and Ghostscript (core's dvips/converter.ts
    // looks for it beside core.cjs)
    { name: 'dvips-worker', options: { ...node, entryPoints: [path.join(coreSrc, 'dvips', 'worker.ts')], outfile: 'out/dvips-worker.cjs' } },
    // the core's worker thread for graphics files (core's graphics/runner.ts looks for it beside core.cjs)
    { name: 'graphics-worker', options: { ...node, entryPoints: [path.join(coreSrc, 'graphics', 'worker.ts')], outfile: 'out/graphics-worker.cjs' } },
    // the core's worker thread for biblify (BibTeX, biber, CSL), with a stack deep enough for every
    // depth BibTeX allows (texdist's tools/biblify.ts looks for it beside core.cjs)
    { name: 'biblify-worker', options: { ...node, entryPoints: [path.join(texdistSrc, 'tools', 'biblify-worker.ts')], outfile: 'out/biblify-worker.cjs' } },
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
    // the window's script worker (docs/18 §2.2): QuickJS, its WebAssembly copied beside it by copyStatic
    {
      name: 'script-worker',
      options: { ...common, platform: 'browser', format: 'esm', target: 'chrome152', entryPoints: ['src/renderer/scripts/worker.ts'], outfile: 'out/renderer/script-worker.js' },
    },
    // editing assistance (handover/editor-assist.md): the worker thread in main that parses bibliographies
    { name: 'bib-worker', options: { ...node, entryPoints: ['src/main/assist/bib-worker.ts'], outfile: 'out/bib-worker.cjs' } },
    // the lint's worker thread in main: ChkTeX in WebAssembly (assist/chktex-service.ts); the module itself is a resource
    { name: 'chktex-worker', options: { ...node, entryPoints: ['src/main/assist/chktex-worker.ts'], outfile: 'out/chktex-worker.cjs' } },
    // the documentation windows' page reader, a worker thread in main (package-docs.ts DocPages)
    { name: 'docs-worker', options: { ...node, entryPoints: ['src/main/docs-worker.ts'], outfile: 'out/docs-worker.cjs' } },
    // the MCP server, loaded by main/mcp-mode.ts in a process of its own (docs/23-mcp.md): an ES
    // module because MuPDF's is (a top-level await); `require` made for the CommonJS it bundles
    {
      name: 'mcp',
      options: {
        ...node,
        format: 'esm',
        entryPoints: ['src/mcp/electron.ts'],
        outfile: 'out/mcp.mjs',
        banner: { js: "import { createRequire as __texforgeRequire } from 'node:module'; const require = __texforgeRequire(import.meta.url);" },
      },
    },
  ];
}

export async function copyStatic(): Promise<void> {
  await mkdir(path.join(outDir, 'renderer'), { recursive: true });
  await copyFile(path.join(appDir, 'src/renderer/index.html'), path.join(outDir, 'renderer/index.html'));
  await copyFile(path.join(appDir, 'src/palette/palette.html'), path.join(outDir, 'renderer/palette.html'));
  await copyFile(path.join(appDir, 'src/bib-panel/bib-panel.html'), path.join(outDir, 'renderer/bib-panel.html'));
  await copyFile(path.join(appDir, 'src/report/report.html'), path.join(outDir, 'renderer/report.html'));
  await copyFile(path.join(appDir, 'src/docs/docs.html'), path.join(outDir, 'renderer/docs.html'));
  await copyFile(path.join(appDir, 'src/picture/picture.html'), path.join(outDir, 'renderer/picture.html'));
  await copyFile(path.join(appDir, 'src/table/table.html'), path.join(outDir, 'renderer/table.html'));
  await copyFile(path.join(appDir, 'src/settings/settings.html'), path.join(outDir, 'renderer/settings.html'));
  await copyFile(path.join(appDir, 'src/settings/project-settings.html'), path.join(outDir, 'renderer/project-settings.html'));
  await copyFile(mupdfWasm, path.join(outDir, 'renderer', MUPDF_WASM_FILE));
  // and beside the MCP server's bundle (mcp/mupdf-setup.ts reads it from there)
  await copyFile(mupdfWasm, path.join(outDir, MUPDF_WASM_FILE));
  // QuickJS for the script worker (docs/18 §2.2)
  await copyFile(fileURLToPath(import.meta.resolve('@jitl/quickjs-wasmfile-release-sync/wasm')), path.join(outDir, 'renderer', 'quickjs.wasm'));
  // TeXforge's own snippets (docs/18 §3.1), read by main/snippets.ts beside main.cjs
  await mkdir(path.join(outDir, 'snippets'), { recursive: true });
  // (found through the editor package, as the bundles find it: packaging's mirror has no ../editor beside it)
  await copyFile(fileURLToPath(new URL('latex.snippets', import.meta.resolve('@texforge/editor/snippets'))), path.join(outDir, 'snippets/latex.snippets'));
  await (await import('./copy-file-icons.ts')).copyFileIcons(path.join(outDir, 'renderer'));
  // the help: help.html from src/help/content/*.md, with tables made from the code, and help.css
  await (await import('../src/help/build.ts')).writeHelp(path.join(outDir, 'renderer'));
}

/** A sandboxed preload has no Node: its bundle may require nothing but 'electron'. */
export async function checkPreload(): Promise<void> {
  for (const file of ['preload.cjs', 'palette-preload.cjs', 'bib-panel-preload.cjs', 'report-preload.cjs', 'settings-preload.cjs', 'project-settings-preload.cjs', 'docs-preload.cjs', 'picture-preload.cjs', 'table-preload.cjs']) {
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
