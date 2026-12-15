/**
 * Shared by the M5 tests (objects, sync, preview fidelity): run a test document through the
 * patched engine, ordinary or in preview mode, with the object store attached to the hooks.
 * Node-only.
 */
import fs from 'node:fs';
import path from 'node:path';
import type { PageInfo, PdfObject, Resources } from '@texforge/protocol';
import { TF_MODE_DEFAULT, TfMode, type DirFs, type Engine } from '@texforge/engine-wasm';
import { checkpoint, latexArgs, newEngine, newFs, restore, runToEnd, runToPage, type Checkpoint } from '../../../engine-wasm/test/helpers.ts';
import { ObjectStore, type PdfObjectsOutput, type StoreMark } from '../../src/objects/index.ts';
import { SyncSplitter, type SyncMark, type SyncPage } from '../../src/sync/index.ts';

export const DOCS_DIR = path.join(import.meta.dirname, 'docs');
export const PREVIEW = TF_MODE_DEFAULT | TfMode.PREVIEW;
export const ORDINARY = TF_MODE_DEFAULT;

export type Files = Record<string, string | Uint8Array>;

/** The test document `name` (docs/<name>.tex as doc.tex) and the image fixture. */
export function docFiles(name: string, tex?: string): Files {
  return {
    'doc.tex': tex ?? fs.readFileSync(path.join(DOCS_DIR, `${name}.tex`), 'utf8'),
    'photo.jpg': fs.readFileSync(path.join(DOCS_DIR, 'photo.jpg')),
  };
}

/** The PDF as written so far: a view of the overlay file, as core's Vfs.overlayFile gives. */
export function pdfView(dfs: DirFs, file = '/p/doc.pdf'): () => Uint8Array {
  return () => {
    const o = (dfs as unknown as { overlay: Map<string, { data: Uint8Array; length: number }> }).overlay.get(file);
    return o ? o.data.subarray(0, o.length) : new Uint8Array(0);
  };
}

export interface PageEvent {
  index: number;
  pageObject: number;
  parentObject: number;
  info: PageInfo;
}

export interface RunResult {
  history: number;
  dfs: DirFs;
  engine: Engine;
  pdf: Uint8Array;
  log: string;
  out: (name: string) => Uint8Array | undefined;
  pages: PageEvent[];
  objects: Array<{ num: number; kind: number; offset: number }>;
  dests: Array<{ name: string; page: number; x: number; y: number }>;
  store?: ObjectStore;
  sync?: SyncSplitter;
  /** At each page hook: the page's SyncTeX records (with `sync`). */
  syncAtPage: SyncPage[];
  /** At each page hook: the bundle, the resources given out with it, and the time taken (ms). */
  atPage: Array<{ output: PdfObjectsOutput; resources: Resources | null; changed: number[]; ms: number; missing: number[] }>;
  /** Resources given out after the last page (late objects), and the pages they changed. */
  atEnd?: { resources: Resources | null; changed: number[] };
}

export interface RunOptions {
  mode?: number;
  /** Attach an object store (preview mode only). */
  store?: boolean;
  /** Extra engine arguments before the file name (e.g. -synctex=-1). */
  extraArgs?: string[];
  /** Split SyncTeX by page at the page hook (adds -synctex=-1). */
  sync?: boolean;
}

/** A run the test drives: boot, run to a page, checkpoint, restore, run to the end. */
export interface DrivenRun {
  result: RunResult;
  engine: Engine;
  dfs: DirFs;
  runToPage(pages: number): 'yield' | 'end';
  /** Runs to the end, finishes the engine and the store. */
  finish(): RunResult;
  checkpoint(): { cp: Checkpoint; store?: StoreMark; sync?: SyncMark; atPage: number; syncAtPage: number };
  restore(c: ReturnType<DrivenRun['checkpoint']>, epoch: number): void;
}

/** Sets up a run: engine, file system, store and SyncTeX splitter on the hooks; boots. */
export async function openDoc(files: Files, opts: RunOptions = {}): Promise<DrivenRun> {
  const mode = opts.mode ?? PREVIEW;
  const dfs = newFs(files);
  const res = { pages: [], objects: [], dests: [], atPage: [], syncAtPage: [] } as unknown as RunResult;
  const store = opts.store ? new ObjectStore({ read: pdfView(dfs) }) : undefined;
  // SyncTeX writes doc.synctex(busy) and renames it doc.synctex at the end of the job.
  const sync = opts.sync ? new SyncSplitter({ read: pdfView(dfs, '/p/doc.synctex(busy)') }) : undefined;
  const e = await newEngine(dfs, {
    mode,
    events: {
      pdfObject: (num, kind, offset) => {
        res.objects.push({ num, kind, offset });
        store?.pdfObject(num, kind, offset);
      },
      page: (index, pageObject, parentObject, info) => {
        res.pages.push({ index, pageObject, parentObject, info });
        if (sync) res.syncAtPage.push(sync.page(index));
        if (!store) return;
        const t0 = performance.now();
        store.page(index, pageObject, parentObject, info);
        const ch = store.takeChanges();
        const output = store.pageOutput(index);
        const ms = performance.now() - t0;
        res.atPage.push({ output, resources: ch.resources, changed: ch.pages, ms, missing: store.storedPage(index)!.missing.slice() });
      },
      destination: (name, page, x, y) => {
        res.dests.push({ name, page, x, y });
        store?.destination(name, page, x, y);
      },
    },
  });
  const args = latexArgs();
  const extra = [...(opts.extraArgs ?? []), ...(opts.sync ? ['-synctex=-1'] : [])];
  args.splice(args.length - 1, 0, ...extra);
  e.boot(args);
  const out = (name: string) => dfs.written('/p/' + name);
  Object.assign(res, { dfs, engine: e, out, store, sync });
  return {
    result: res,
    engine: e,
    dfs,
    runToPage: (pages) => runToPage(e, pages),
    finish() {
      runToEnd(e);
      res.history = e.finish();
      if (store) {
        store.finish();
        const ch = store.takeChanges();
        res.atEnd = { resources: ch.resources, changed: ch.pages };
      }
      res.pdf = out('doc.pdf') ?? new Uint8Array(0);
      res.log = latin1(out('doc.log') ?? new Uint8Array(0));
      return res;
    },
    checkpoint: () => ({
      cp: checkpoint(e, dfs),
      store: store?.mark(),
      sync: sync?.mark(),
      atPage: res.atPage.length,
      syncAtPage: res.syncAtPage.length,
    }),
    restore(c, epoch) {
      restore(e, dfs, c.cp);
      if (store && c.store) {
        store.rollback(c.store);
        store.epoch = epoch;
      }
      if (sync && c.sync) sync.rollback(c.sync);
      res.atPage.length = c.atPage;
      res.syncAtPage.length = c.syncAtPage;
      res.pages.length = c.atPage;
    },
  };
}

/**
 * One complete run. `files` should include the .aux/.toc/.out of an earlier run so the run is the
 * document's second pass.
 */
export async function runDoc(files: Files, opts: RunOptions = {}): Promise<RunResult> {
  return (await openDoc(files, opts)).finish();
}

/** The auxiliary files a first ordinary run writes, added to `files` for a second pass. */
export async function secondPass(files: Files): Promise<Files> {
  const first = await runDoc(files, { mode: ORDINARY });
  const f = { ...files };
  for (const n of ['doc.aux', 'doc.toc', 'doc.out']) {
    const d = first.out(n);
    if (d) f[n] = d;
  }
  return f;
}

/** One character per byte. */
export function latin1(b: Uint8Array): string {
  let s = '';
  for (let i = 0; i < b.length; i += 8192) s += String.fromCharCode(...b.subarray(i, i + 8192));
  return s;
}

/** Shared objects by number from a run's Resources messages, newest last. */
export function sharedMap(r: RunResult): Map<number, PdfObject> {
  const m = new Map<number, PdfObject>();
  for (const p of r.atPage) for (const o of p.resources?.objects ?? []) m.set(o.num, o);
  for (const o of r.atEnd?.resources?.objects ?? []) m.set(o.num, o);
  return m;
}
