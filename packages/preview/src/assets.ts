/**
 * Where the files a bundler needs for the viewer are (`@texforge/preview/assets`, Node only):
 * the raster worker's entry, to be bundled as an ES module worker served beside the page as
 * `raster-worker.js`, and MuPDF's wasm file, to be copied next to it (the worker finds it with
 * `new URL('mupdf-wasm.wasm', import.meta.url)`).
 *
 * The worker bundle must leave out `node:fs` and `module` (MuPDF's Node branch, never taken in a
 * worker), and its response needs `'wasm-unsafe-eval'` in its Content-Security-Policy: a
 * dedicated worker runs under its own response's policy, so the page's policy can stay strict.
 */
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);

/** The worker's entry module (TypeScript). */
export const rasterWorkerEntry: string = join(here, 'worker', 'raster-worker.ts');

/** The file name the pane loads the worker from, relative to the page. */
export const RASTER_WORKER_FILE = 'raster-worker.js';

/** MuPDF's wasm binary, and the name it must have next to the worker. */
export const mupdfWasm: string = join(dirname(require.resolve('mupdf')), 'mupdf-wasm.wasm');
export const MUPDF_WASM_FILE = 'mupdf-wasm.wasm';

/** What the worker bundle must not try to resolve. */
export const rasterWorkerExternal: readonly string[] = ['node:fs', 'module'];
