/**
 * The lint in main (docs/09 §7 "Lint"): the window sends a TeX file's text as its editor holds it
 * (editor lint/watch.ts), and ChkTeX checks it in a worker thread (chktex-worker.ts), one check at
 * a time, each with a time limit: a check that passes it is stopped by ending the thread (the
 * WebAssembly cannot be interrupted otherwise), and the next check starts a new one. The module's
 * memory cannot grow past 64 MB (its build), the thread's own heap is limited too.
 *
 * What ChkTeX is given: the text, the project's `.chktexrc` (read here, at most 256 KB) and the
 * settings' warning changes (`lint.warnings`, checked again here: the window's word is not
 * trusted). It reads nothing else and writes nothing (chktex-run.ts).
 */

import fs from 'node:fs';
import path from 'node:path';
import { Worker } from 'node:worker_threads';

import { parseWarningList, type LintReply, type LintRequest } from '@texforge/editor/lint';

import { hasChktex, tabSizeOf, warningOptions, type ChktexJob, type ChktexOutcome } from './chktex-run.ts';
import type { ChktexWorkerDone } from './chktex-worker.ts';

/** How long a check may take (ms); a long paper takes well under a tenth of this. */
export const CHKTEX_LIMIT_MS = 4000;
/** The most of a file's text a check takes (characters). */
export const CHKTEX_MAX_TEXT = 8 * 1024 * 1024;
/** The most of a .chktexrc read (bytes). */
export const CHKTEX_MAX_RC = 256 * 1024;

export type ChktexResult = { ok: true; out: ChktexOutcome; ms: number } | { ok: false; reason: 'timeout' | 'error' | 'superseded' | 'unavailable'; message: string };

export interface ChktexServiceOptions {
  /** The module's folder: chktex.mjs, chktex.wasm, chktexrc. Null: no lint. */
  dir: string | null;
  /** The worker's file (out/chktex-worker.cjs; the .ts one in tests). Null: no lint. */
  workerFile: string | null;
  /** The time limit of a check (ms). */
  limitMs?: number;
}

interface Pending {
  id: number;
  key: string;
  job: ChktexJob;
  timer: ReturnType<typeof setTimeout> | null;
  resolve: (r: ChktexResult) => void;
}

export class ChktexService {
  readonly #o: ChktexServiceOptions;
  readonly #available: boolean;
  #worker: Worker | null = null;
  readonly #queue: Pending[] = [];
  #running: Pending | null = null;
  #next = 1;
  #closed = false;
  /** Threads ended because a check passed its limit (tests). */
  stopped = 0;

  constructor(o: ChktexServiceOptions) {
    this.#o = o;
    this.#available = o.workerFile !== null && fs.existsSync(o.workerFile) && hasChktex(o.dir);
  }

  available(): boolean {
    return this.#available && !this.#closed;
  }

  /** Check a text; a check of the same `key` (window and file) still waiting is replaced. Never rejects. */
  check(key: string, job: ChktexJob): Promise<ChktexResult> {
    if (!this.available()) return Promise.resolve({ ok: false, reason: 'unavailable', message: 'ChkTeX is not among the resources' });
    return new Promise((resolve) => {
      const i = this.#queue.findIndex((p) => p.key === key);
      if (i >= 0) this.#queue.splice(i, 1)[0]!.resolve({ ok: false, reason: 'superseded', message: 'a newer check replaced it' });
      this.#queue.push({ id: this.#next++, key, job, timer: null, resolve });
      this.#pump();
    });
  }

  close(): void {
    this.#closed = true;
    for (const p of this.#queue.splice(0)) p.resolve({ ok: false, reason: 'unavailable', message: 'closed' });
    if (this.#running) this.#finish(this.#running, { ok: false, reason: 'unavailable', message: 'closed' });
    void this.#worker?.terminate();
    this.#worker = null;
  }

  #thread(): Worker {
    if (this.#worker) return this.#worker;
    const w = new Worker(this.#o.workerFile!, {
      workerData: { dir: this.#o.dir },
      // the module's own memory is capped at 64 MB by its build; this is the thread's JavaScript
      resourceLimits: { maxOldGenerationSizeMb: 96, maxYoungGenerationSizeMb: 16, stackSizeMb: 4 },
      stdout: true,
      stderr: true,
    });
    w.unref();
    w.stdout.resume();
    w.stderr.resume();
    w.on('message', (m: ChktexWorkerDone) => {
      const p = this.#running;
      if (!p || m.id !== p.id) return;
      this.#finish(p, m.ok ? { ok: true, out: m.out, ms: m.ms } : { ok: false, reason: 'error', message: m.error });
    });
    const gone = (why: string): void => {
      if (this.#worker !== w) return;
      this.#worker = null;
      const p = this.#running;
      if (p) this.#finish(p, { ok: false, reason: 'error', message: why });
    };
    w.on('error', (err) => gone(`the lint's thread failed: ${err.message}`));
    w.on('exit', (code) => gone(`the lint's thread ended (${code})`));
    this.#worker = w;
    return w;
  }

  #pump(): void {
    if (this.#running || this.#closed) return;
    const p = this.#queue.shift();
    if (!p) return;
    this.#running = p;
    const limit = this.#o.limitMs ?? CHKTEX_LIMIT_MS;
    let w: Worker;
    try {
      w = this.#thread();
    } catch (err) {
      this.#finish(p, { ok: false, reason: 'error', message: (err as Error).message });
      return;
    }
    p.timer = setTimeout(() => {
      if (this.#running !== p) return;
      // the WebAssembly cannot be interrupted: end the thread; the next check starts another
      this.stopped++;
      this.#worker = null;
      void w.terminate();
      this.#finish(p, { ok: false, reason: 'timeout', message: `the check took longer than ${limit / 1000} s and was stopped` });
    }, limit);
    w.postMessage({ id: p.id, job: p.job });
  }

  #finish(p: Pending, r: ChktexResult): void {
    if (p.timer) clearTimeout(p.timer);
    p.timer = null;
    if (this.#running === p) this.#running = null;
    p.resolve(r);
    queueMicrotask(() => this.#pump());
  }
}

/**
 * ChkTeX's folder: `tex/tools` among the packaged app's resources (only there: the environment
 * cannot move it, packaged-resources.ts); in development TEXFORGE_CHKTEX_DIR, else the
 * repository's engines/dist (where engines/scripts/gate-chktex.sh installs a gated module).
 */
export function chktexDir(packaged: boolean, resourcesPath: string, env: Readonly<Record<string, string | undefined>>, outDir: string): string {
  if (packaged) return path.join(resourcesPath, 'tex', 'tools');
  return env['TEXFORGE_CHKTEX_DIR'] || path.join(outDir, '..', '..', '..', 'engines', 'dist');
}

/** The project's .chktexrc as text, or null (none, too big, unreadable). */
export async function projectRc(root: string): Promise<string | null> {
  const file = path.join(root, '.chktexrc');
  try {
    const st = await fs.promises.stat(file);
    if (!st.isFile() || st.size > CHKTEX_MAX_RC) return null;
    return await fs.promises.readFile(file, 'utf8');
  } catch {
    return null;
  }
}

/** The lint settings main reads (`lint` in settings.json). */
export interface LintSettingsView {
  chktex?: boolean;
  warnings?: string;
}

/**
 * A window's request, answered: checked for its shape (nothing the window sends is trusted), the
 * setting, the project's .chktexrc, the check.
 */
export async function answerLint(service: ChktexService, settings: LintSettingsView | undefined, root: string, windowId: number, request: unknown): Promise<LintReply> {
  if (settings?.chktex === false) return { status: 'off' };
  if (!service.available()) return { status: 'unavailable' };
  const r = request as Partial<LintRequest> | null;
  if (!r || typeof r !== 'object' || typeof r.file !== 'string' || typeof r.text !== 'string' || r.file.length > 4096) return { status: 'error', message: 'a request the lint cannot read' };
  if (r.text.length > CHKTEX_MAX_TEXT) return { status: 'error', message: 'the file is too long for the lint (more than 8 MB)' };
  const list = parseWarningList(settings?.warnings ?? '') ?? { off: [], on: [] };
  const rc = await projectRc(root);
  const result = await service.check(`${windowId}:${r.file}`, { text: r.text, rc, options: warningOptions(list) });
  if (result.ok) return { status: 'ok', warnings: result.out.warnings, notes: result.out.notes, tabSize: tabSizeOf(rc), ms: result.ms };
  if (result.reason === 'superseded') return { status: 'superseded' };
  if (result.reason === 'unavailable') return { status: 'unavailable' };
  return { status: result.reason, message: result.message };
}
