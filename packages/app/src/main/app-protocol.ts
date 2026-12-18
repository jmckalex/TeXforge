/**
 * The renderer is served from a privileged custom scheme, `texforge://app/…`, not from file://,
 * so that it has a real origin, can read nothing but its own bundle, and gets its
 * Content-Security-Policy as a response header (docs/11 §3).
 */

import { readFile } from 'node:fs/promises';
import path from 'node:path';

import { protocol } from 'electron';

import { APP_SCHEME } from '../shared/api.ts';
import { resolveInside } from './paths.ts';

/**
 * No remote anything; scripts and styles from the bundle only; no inline script or eval.
 * WebAssembly runs only in dedicated workers, the preview's raster workers (MuPDF, M7) and the
 * script worker (QuickJS, docs/18): a dedicated worker runs under its own response's policy, so
 * `'wasm-unsafe-eval'` is in those responses' policy only, and the page's stays as it is.
 */
export const CONTENT_SECURITY_POLICY = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' blob: data:",
  "font-src 'self'",
  "connect-src 'self'",
  "worker-src 'self' blob:",
  "frame-src 'none'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join('; ');

/** The preview's raster worker script (packages/preview, `RASTER_WORKER_FILE`) and its policy. */
export const RASTER_WORKER_PATH = 'raster-worker.js';
export const RASTER_WORKER_POLICY = CONTENT_SECURITY_POLICY.replace("script-src 'self'", "script-src 'self' 'wasm-unsafe-eval'");
/**
 * The window's script worker (renderer/scripts/worker.ts, docs/18 §2.2): QuickJS, which is
 * WebAssembly, so the same allowance; the scripts it runs are inside QuickJS and see none of it.
 */
export const SCRIPT_WORKER_PATH = 'script-worker.js';
export const SCRIPT_WORKER_POLICY = RASTER_WORKER_POLICY;
const WASM_WORKERS: ReadonlyMap<string, string> = new Map([
  [RASTER_WORKER_PATH, RASTER_WORKER_POLICY],
  [SCRIPT_WORKER_PATH, SCRIPT_WORKER_POLICY],
]);

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
};

/** Must run before the app is ready. */
export function registerAppScheme(): void {
  protocol.registerSchemesAsPrivileged([
    { scheme: APP_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, codeCache: true } },
  ]);
}

/** Serve `texforge://app/<path>` from `rendererDir` (the bundle). */
export function handleAppScheme(rendererDir: string): void {
  protocol.handle(APP_SCHEME, async (request) => {
    const url = new URL(request.url);
    if (url.host !== 'app' || request.method !== 'GET') return new Response(null, { status: 404 });
    const rel = decodeURIComponent(url.pathname).replace(/^\/+/, '') || 'index.html';
    try {
      const abs = await resolveInside(rendererDir, rel, { links: 'confine' });
      const body = await readFile(abs);
      return new Response(body, {
        status: 200,
        headers: {
          'Content-Type': TYPES[path.extname(abs).toLowerCase()] ?? 'application/octet-stream',
          'Content-Security-Policy': WASM_WORKERS.get(rel) ?? CONTENT_SECURITY_POLICY,
          'X-Content-Type-Options': 'nosniff',
          'Cache-Control': 'no-cache',
        },
      });
    } catch {
      return new Response(null, { status: 404 });
    }
  });
}
