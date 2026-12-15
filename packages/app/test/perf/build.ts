/**
 * The measured build (handover/perf-app.md): a copy of the app as `node bin/build.ts` left it in
 * out/, in test/perf/out/app, with two hooks that only the measurements use:
 *
 *   out/core.cjs                    rebundled from instr/core-entry.ts: instr/core-hook.ts in front
 *                                   of src/core/main.ts (with PERF_CORE_LOG set, every message
 *                                   the core posts is timed and hashed, and the conductor's own
 *                                   keystroke timings are written)
 *   out/renderer/raster-worker.js   instr/worker-hook.js in front (wasm memory, live MuPDF wrappers)
 *
 * Without PERF_CORE_LOG the core hook does nothing. Nothing outside test/perf/out is written.
 *
 *   node bin/build.ts && node test/perf/build.ts
 */

import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

import * as esbuild from 'esbuild';
import { APP_DIR, PERF_SRC } from './paths.ts';

const dest = path.join(PERF_SRC, 'out', 'app');
await rm(dest, { recursive: true, force: true });
await mkdir(dest, { recursive: true });
await cp(path.join(APP_DIR, 'out'), path.join(dest, 'out'), { recursive: true });
await cp(path.join(APP_DIR, 'package.json'), path.join(dest, 'package.json'));
await esbuild.build({
  absWorkingDir: APP_DIR,
  bundle: true,
  sourcemap: 'linked',
  legalComments: 'none',
  logLevel: 'error',
  platform: 'node',
  format: 'cjs',
  target: 'node24',
  external: ['electron'],
  entryPoints: [path.join(PERF_SRC, 'instr', 'core-entry.ts')],
  outfile: path.join(dest, 'out', 'core.cjs'),
});
const worker = path.join(dest, 'out', 'renderer', 'raster-worker.js');
await writeFile(worker, (await readFile(path.join(PERF_SRC, 'instr', 'worker-hook.js'), 'utf8')) + (await readFile(worker, 'utf8')));
console.log(`measured build in ${path.relative(process.cwd(), dest) || dest}`);
