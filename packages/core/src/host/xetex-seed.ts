/**
 * Filling XeTeX's font cache before the first document (xetex-var.ts, "Seeding"), in a worker
 * thread of its own: the scan is one uninterruptible call into fontconfig (12 s for TeX Live 2025's
 * OpenType directories and the computer's fonts on an M4 Max), and the core serves every window's
 * session on one thread. Only the session that needs the cache waits for it.
 *
 * Two ways in: the session, at its first XeLaTeX open of a distribution (session.ts), and
 * `prepareXeTeXFonts`, which fills the cache ahead of time in the background (the application's
 * core calls it some time after it starts: packages/app/src/core/prepare-fonts.ts).
 *
 * The worker opens the same distribution again from the session's resources (texdist's discovery
 * is cached) and checks that it arrives at the same cache tree; when it cannot (a session given
 * trees of its own: tests, `tf`) or there is no worker file, the run is made here instead.
 *
 * The worker's file: beside this module when running from source (`xetex-seed-worker.ts`), beside
 * the bundle in the application (`out/xetex-seed-worker.cjs`, packages/app/bin/build.ts).
 */
import fs from 'node:fs';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { openDistribution } from './distribution.ts';
import { engineBuildId } from './format.ts';
import { hereFile } from './locate.ts';
import { defaultResources } from './resources.ts';
import type { SessionResources } from './resources.ts';
import type { TexTree } from './tree.ts';
import { forgetFontFolderCaches, prepareXeVar, runXeSeed, writeXeVarManifest, xeVarDir, xeVarKey, xeVarState } from './xetex-var.ts';

export interface XeSeedResult {
  ok: boolean;
  ms: number;
  /** Where it ran. */
  where: 'worker' | 'here';
  error?: string;
}

/** What the worker is given: enough to open the same distribution and find the same cache tree. */
export interface XeSeedRequest {
  resources: SessionResources;
  prefer: 'auto' | 'builtin';
  dir: string;
  key: string;
  refresh: boolean;
  now: number;
}

/** The worker's file, or null when there is none (then the run is made in this thread). */
export function seedWorkerFile(): string | null {
  const here = hereFile();
  if (!here) return null;
  const f = here.endsWith('.ts') ? path.join(path.dirname(here), 'xetex-seed-worker.ts') : path.join(path.dirname(here), 'xetex-seed-worker.cjs');
  return fs.existsSync(f) ? f : null;
}

const running = new Map<string, Promise<XeSeedResult>>();

/**
 * The seeding run for an opened tree, in a worker when it can be (`inline`: never). Writes the
 * manifest when it succeeds. One at a time per cache tree: a second request waits for the first.
 * Never rejects: a failure is a result with `ok: false`.
 */
export function seedXeVar(o: { tree: TexTree; dir: string; resources: SessionResources; refresh: boolean; now: number; inline?: boolean }): Promise<XeSeedResult> {
  const known = running.get(o.dir);
  if (known) return known;
  const p = (async (): Promise<XeSeedResult> => {
    const t0 = performance.now();
    try {
      return await seedOnce(o);
    } catch (e) {
      return { ok: false, ms: performance.now() - t0, where: 'here', error: `XeTeX's font list could not be prepared: ${(e as Error).message}` };
    }
  })();
  running.set(o.dir, p);
  void p.finally(() => running.delete(o.dir));
  return p;
}

async function seedOnce(o: Parameters<typeof seedXeVar>[0]): Promise<XeSeedResult> {
  prepareXeVar(o.dir, o.tree);
  if (o.refresh) forgetFontFolderCaches(o.dir, (o.tree.xetexFonts?.folders ?? []).map((f) => f.engine));
  const file = o.inline ? null : seedWorkerFile();
  if (file) {
    const r = await inWorker(file, {
      resources: o.resources,
      prefer: o.tree.kind === 'builtin' ? 'builtin' : 'auto',
      dir: o.dir,
      key: xeVarKey(o.tree, engineBuildId(o.resources.engineDir, 'xetex')),
      refresh: o.refresh,
      now: o.now,
    });
    if (r.ok || !/another cache tree/.test(r.error ?? '')) return r;
  }
  return seedHere(o.tree, o.dir, o.resources, o.refresh, o.now);
}

/** The run in this thread, and the manifest. */
export async function seedHere(tree: TexTree, dir: string, resources: Pick<SessionResources, 'engineDir'>, refresh: boolean, now: number): Promise<XeSeedResult> {
  const buildId = engineBuildId(resources.engineDir, 'xetex');
  const r = await runXeSeed({ tree, dir, engineDir: resources.engineDir, now });
  if (r.error || r.history >= 3) {
    const tail = r.log.split('\n').filter((l) => l.startsWith('!')).slice(0, 2).join('; ');
    return { ok: false, ms: r.ms, where: 'here', error: `XeTeX's font list could not be prepared (${r.error ?? `history ${r.history}`})${tail ? `: ${tail}` : ''}` };
  }
  const fonts = tree.systemFonts?.fingerprint();
  try {
    writeXeVarManifest(dir, { engine: buildId, key: xeVarKey(tree, buildId), ...(fonts ? { fonts } : {}) }, r.ms, refresh);
  } catch {
    // seeding again next time costs a run, nothing else
  }
  return { ok: true, ms: r.ms, where: 'here' };
}

function inWorker(file: string, req: XeSeedRequest): Promise<XeSeedResult> {
  return new Promise((resolve) => {
    let w: Worker;
    try {
      // The bundle's code is read and evaluated rather than the file named: that works inside
      // app.asar too (as the application's other workers do). Source runs as it is (Node strips the types).
      w = file.endsWith('.ts') ? new Worker(file, { workerData: req, name: 'texforge-xetex-fonts' }) : new Worker(fs.readFileSync(file, 'utf8'), { eval: true, workerData: req, name: 'texforge-xetex-fonts' });
    } catch (e) {
      resolve({ ok: false, ms: 0, where: 'worker', error: `the font list's thread could not start: ${(e as Error).message}` });
      return;
    }
    let done = false;
    w.once('message', (m: XeSeedResult) => {
      done = true;
      resolve({ ...m, where: 'worker' });
      void w.terminate();
    });
    w.once('error', (e) => {
      if (!done) resolve({ ok: false, ms: 0, where: 'worker', error: `the font list's thread stopped: ${e.message}` });
      done = true;
    });
    w.once('exit', (code) => {
      if (!done) resolve({ ok: false, ms: 0, where: 'worker', error: `the font list's thread ended (${code})` });
      done = true;
    });
  });
}

/**
 * Fill XeTeX's font cache for the distribution these resources open, ahead of time and in the
 * background, if it is not filled yet: the second way in (see the header). Resolves when done; a
 * session opened meanwhile waits for the same run.
 */
export async function prepareXeTeXFonts(o: { resources?: SessionResources; prefer?: 'auto' | 'builtin'; now?: number } = {}): Promise<XeSeedResult | 'ready'> {
  const resources = o.resources ?? defaultResources();
  const d = await openDistribution({ resources, engine: 'xetex', ...(o.prefer ? { prefer: o.prefer } : {}) });
  const dir = xeVarDir(resources, d.tree, engineBuildId(resources.engineDir, 'xetex'));
  prepareXeVar(dir, d.tree);
  const state = xeVarState(dir, d.tree.systemFonts?.fingerprint() ?? null);
  if (state === 'ready') return 'ready';
  return seedXeVar({ tree: d.tree, dir, resources, refresh: state === 'fonts-changed', now: o.now ?? 1735732800 });
}

/**
 * XeTeX's cache tree for a tree, made and filled if it is not (the oracle's replay, `tf`, tests):
 * the directory, or an error when it could not be filled.
 */
export async function ensureXeVar(o: { resources: SessionResources; tree: TexTree; now?: number }): Promise<string> {
  const dir = xeVarDir(o.resources, o.tree, engineBuildId(o.resources.engineDir, 'xetex'));
  prepareXeVar(dir, o.tree);
  const state = xeVarState(dir, o.tree.systemFonts?.fingerprint() ?? null);
  if (state === 'ready') return dir;
  const r = await seedXeVar({ tree: o.tree, dir, resources: o.resources, refresh: state === 'fonts-changed', now: o.now ?? 1735732800 });
  if (!r.ok) throw new Error(r.error ?? "XeTeX's font list could not be prepared");
  return dir;
}
