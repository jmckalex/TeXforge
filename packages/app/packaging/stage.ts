/**
 * Stage the application for electron-builder:
 *
 *   dist-app/stage/build/      a mirror in which the app's own bin/build.ts runs unchanged: a copy
 *                              of bin/, and links to src/, vendor/ and tsconfig.json. build.ts
 *                              writes its out/ next to itself, so the bundles are exactly what
 *                              `npm run build` makes, and the development out/ (which other
 *                              people's smoke tests may be running from) is never touched.
 *   dist-app/stage/app/        what goes into app.asar: a generated package.json with no
 *                              dependencies, and out/ without source maps.
 *   dist-app/stage/resources/  what goes to Contents/Resources beside the archive (resources.ts).
 *
 *   node packages/app/packaging/stage.ts      (package.ts calls stage())
 */

import { execFileSync } from 'node:child_process';
import { cp, mkdir, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { AUTHOR, DESCRIPTION, LICENCE, PRODUCT_NAME, appDir, mirrorDir, packageVersion, stageDir, stagedAppDir, stagedResourcesDir } from './identity.ts';
import { TEX_DIR, licenceReadme, stageOneResources, texResources } from './resources.ts';

/** Files the packaged app cannot run without (relative to the staged app directory). */
export const REQUIRED_APP_FILES = [
  'package.json',
  'out/main.cjs',
  'out/preload.cjs',
  'out/core.cjs',
  // TeXforge's own snippets (main/snippets.ts) and the script worker with QuickJS (docs/18)
  'out/snippets/latex.snippets',
  'out/renderer/script-worker.js',
  'out/renderer/quickjs.wasm',
  // the symbol palette's window (main/palette.ts)
  'out/palette-preload.cjs',
  'out/renderer/palette.html',
  'out/renderer/palette.js',
  'out/renderer/palette.css',
  // the MCP server (main/mcp-mode.ts, docs/23-mcp.md), MuPDF's wasm beside it, and the lint's worker it shares
  'out/mcp.mjs',
  'out/mupdf-wasm.wasm',
  'out/chktex-worker.cjs',
  // the bibliography panel's window (main/bib-panel.ts)
  'out/bib-panel-preload.cjs',
  'out/renderer/bib-panel.html',
  'out/renderer/bib-panel.js',
  'out/renderer/bib-panel.css',
  // the report window (main/report.ts)
  'out/report-preload.cjs',
  'out/renderer/report.html',
  'out/renderer/report.js',
  'out/renderer/report.css',
  // the Settings window (main/settings-window.ts) and Project Settings (main/project-settings-window.ts)
  'out/settings-preload.cjs',
  'out/renderer/settings.html',
  'out/renderer/settings.js',
  'out/renderer/settings.css',
  'out/project-settings-preload.cjs',
  'out/renderer/project-settings.html',
  'out/renderer/project-settings.js',
  'out/renderer/project-settings.css',
  // a package documentation window (main/package-docs.ts)
  'out/docs-preload.cjs',
  'out/renderer/docs.html',
  'out/renderer/docs.js',
  'out/renderer/docs.css',
  // a picture window (main/picture-window.ts)
  'out/picture-preload.cjs',
  'out/renderer/picture.html',
  'out/renderer/picture.js',
  'out/renderer/picture.css',
  // a table window (main/table-window.ts)
  'out/table-preload.cjs',
  'out/renderer/table.html',
  'out/renderer/table.js',
  'out/renderer/table.css',
  // the help's window (main/help.ts)
  'out/renderer/help.html',
  'out/renderer/help.js',
  'out/renderer/help.css',
  'out/renderer/help-images/window-light.png',
  'out/renderer/help-images/window-dark.png',
  // workers: without them main would parse a bibliography, search a project or read git on its
  // own thread, the core would build formats and font caches, fill XeTeX's font cache and run
  // dvips and Ghostscript on its (and
  // run no biblify: BibTeX, biber and CSL need its thread), and the window would diff and count
  // words on its
  'out/bib-worker.cjs',
  'out/xetex-seed-worker.cjs',
  'out/prepare-worker.cjs',
  'out/dvips-worker.cjs',
  'out/graphics-worker.cjs',
  'out/biblify-worker.cjs',
  // the lint's thread (ChkTeX; without it there is no lint)
  'out/chktex-worker.cjs',
  // the documentation windows' page reader (without it main reads a manual's pages on its own thread)
  'out/docs-worker.cjs',
  'out/project-search-worker.cjs',
  'out/project-git-worker.cjs',
  'out/renderer/tools-worker.js',
  'out/renderer/index.html',
  'out/renderer/renderer.js',
  'out/renderer/renderer.css',
  'out/renderer/raster-worker.js',
  'out/renderer/mupdf-wasm.wasm',
  'out/renderer/file-icons/LICENSE',
];

/** What must never be in the app: sources, maps, tests, dependencies, development files. */
export const FORBIDDEN_IN_APP: Array<{ test: RegExp; why: string }> = [
  { test: /\.map$/, why: 'source map (carries the sources)' },
  { test: /\.(ts|tsx|mts|cts)$/, why: 'TypeScript source' },
  { test: /(^|\/)node_modules(\/|$)/, why: 'node_modules' },
  { test: /(^|\/)(src|test|tests|bench|spikes|corpus)(\/|$)/, why: 'source, test or benchmark tree' },
  { test: /\.(test|e2e|spec)\.[cm]?js$/, why: 'test file' },
  { test: /(^|\/)\.DS_Store$/, why: 'Finder litter' },
];

export function stagedPackageJson(version: string): Record<string, unknown> {
  return {
    name: 'texforge',
    productName: PRODUCT_NAME,
    version,
    description: DESCRIPTION,
    author: AUTHOR,
    license: LICENCE,
    private: true,
    main: 'out/main.cjs',
  };
}

/** Every file under `dir`, relative, sorted, with '/' separators. */
export async function listFiles(dir: string): Promise<string[]> {
  const out: string[] = [];
  async function walk(rel: string): Promise<void> {
    for (const e of await readdir(path.join(dir, rel), { withFileTypes: true })) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) await walk(r);
      else out.push(r);
    }
  }
  await walk('');
  return out.sort();
}

export function forbidden(files: readonly string[]): string[] {
  return files.flatMap((f) => FORBIDDEN_IN_APP.filter((rule) => rule.test.test(f)).map((rule) => `${f}: ${rule.why}`));
}

async function mirrorBuild(): Promise<void> {
  await mkdir(mirrorDir, { recursive: true });
  await cp(path.join(appDir, 'bin'), path.join(mirrorDir, 'bin'), { recursive: true });
  for (const name of ['src', 'vendor', 'tsconfig.json']) {
    await symlink(path.join(appDir, name), path.join(mirrorDir, name));
  }
  // Node strips the types of bin/build.ts as it does in development; out/ lands in the mirror.
  execFileSync(process.execPath, ['--no-warnings', path.join(mirrorDir, 'bin', 'build.ts')], { cwd: mirrorDir, stdio: 'inherit' });
}

export async function stage(version: string = packageVersion()): Promise<{ appFiles: string[]; resources: string[] }> {
  await rm(stageDir, { recursive: true, force: true });
  await mirrorBuild();

  await mkdir(stagedAppDir, { recursive: true });
  await cp(path.join(mirrorDir, 'out'), path.join(stagedAppDir, 'out'), {
    recursive: true,
    filter: (src) => !src.endsWith('.map') && path.basename(src) !== '.DS_Store',
  });
  await writeFile(path.join(stagedAppDir, 'package.json'), `${JSON.stringify(stagedPackageJson(version), null, 2)}\n`);

  await mkdir(stagedResourcesDir, { recursive: true });
  for (const r of [...stageOneResources(), ...texResources()]) {
    await stat(r.from).catch(() => {
      throw new Error(`stage: ${r.from} is missing (${r.why})`);
    });
    await cp(r.from, path.join(stagedResourcesDir, r.to), { recursive: true });
  }
  await writeFile(path.join(stagedResourcesDir, TEX_DIR, 'licenses', 'README.txt'), licenceReadme());

  const appFiles = await listFiles(stagedAppDir);
  const missing = REQUIRED_APP_FILES.filter((f) => !appFiles.includes(f));
  if (missing.length > 0) throw new Error(`stage: the build did not produce ${missing.join(', ')}`);
  const bad = forbidden(appFiles);
  if (bad.length > 0) throw new Error(`stage: these must not ship:\n  ${bad.join('\n  ')}`);
  return { appFiles, resources: await listFiles(stagedResourcesDir) };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const { appFiles, resources } = await stage();
  console.log(`staged ${appFiles.length} app files and ${resources.length} resources in ${path.relative(process.cwd(), stageDir)}`);
}
