/**
 * Builds the app with the viewer's fixture session in place of the session (the gate's "real
 * Electron renderer with the fixture session"), into packages/preview/build/app-fixture, using
 * the app's own bundle configuration (packages/app/bin/build.ts) so that what is tested is what
 * ships, except for the one import `src/core/main.ts` makes of `./session-factory.ts`, which is
 * pointed at test/fixture/fixture-session.ts.
 *
 *   node packages/preview/bin/app-with-fixture.ts
 *   electron packages/preview/build/app-fixture        (TEXFORGE_HEADLESS=1 to keep it hidden)
 *
 * The fixture's options come from the environment (fixture-session.ts, fixtureOptionsFromEnv):
 * TEXFORGE_FIXTURE_CYCLE, TEXFORGE_FIXTURE_EDIT_MS, TEXFORGE_FIXTURE_PAGE_MS.
 */
import { copyFile, mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import * as esbuild from 'esbuild';
import { MUPDF_WASM_FILE, mupdfWasm } from '../src/assets.ts';
import { appDir, configs } from '../../app/bin/build.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
export const previewDir = path.resolve(here, '..');
export const fixtureAppDir = path.join(previewDir, 'build', 'app-fixture');
const fixtureSession = path.join(previewDir, 'test', 'fixture', 'fixture-session.ts');

const redirectSession: esbuild.Plugin = {
  name: 'fixture-session',
  setup(build) {
    build.onResolve({ filter: /^\.\/session-factory\.ts$/ }, (args) => {
      if (path.resolve(args.resolveDir) !== path.join(appDir, 'src', 'core')) return undefined;
      return { path: fixtureSession };
    });
  },
};

export async function buildFixtureApp(): Promise<string> {
  await rm(fixtureAppDir, { recursive: true, force: true });
  await mkdir(path.join(fixtureAppDir, 'renderer'), { recursive: true });
  await Promise.all(
    configs().map(({ name, options }) => {
      const outfile = path.join(fixtureAppDir, path.relative(path.join(appDir, 'out'), path.resolve(appDir, options.outfile!)));
      return esbuild.build({ ...options, outfile, plugins: name === 'core' ? [redirectSession] : options.plugins });
    }),
  );
  await copyFile(path.join(appDir, 'src/renderer/index.html'), path.join(fixtureAppDir, 'renderer/index.html'));
  await copyFile(mupdfWasm, path.join(fixtureAppDir, 'renderer', MUPDF_WASM_FILE));
  // Electron runs a folder through its package.json's main.
  await writeFile(path.join(fixtureAppDir, 'package.json'), JSON.stringify({ name: 'texforge-fixture', productName: 'TeXforge', version: '0.0.0', main: 'main.cjs' }, null, 2));
  return fixtureAppDir;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const t0 = performance.now();
  await buildFixtureApp();
  console.log(`built ${path.relative(process.cwd(), fixtureAppDir)} in ${Math.round(performance.now() - t0)} ms`);
}
