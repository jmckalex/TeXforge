/**
 * harness.ts for LuaTeX (M9 stage B): run a LuaLaTeX document through tfluatex, ordinary or in
 * preview mode, with the object store and the SyncTeX splitter on the hooks. Same results as
 * harness.ts's openDoc, so the checks are written once. Node-only.
 *
 * The cache tree /v (lualatex.fmt, luaotfload's cache) is engine-wasm's ensureLuaVar tree, mounted
 * read-only; a run's writes there go to the overlay (a font the seeding did not load is cached
 * again by every run that uses it, which costs time, not correctness).
 *
 * LuaTeX instances are large: a test using this keeps at most three alive and holds
 * LUA_TEST_LOCK (lockLuaTests) for its whole duration.
 */
import fs from 'node:fs';
import path from 'node:path';
import { TF_MODE_DEFAULT, TfMode } from '@texforge/engine-wasm';
import { checkpoint, restore, runToEnd, runToPage } from '../../../engine-wasm/test/helpers.ts';
import { luaArgs, newLuaEngine, newLuaFs } from '../../../engine-wasm/test/luatex-helpers.ts';
import { ObjectStore } from '../../src/objects/index.ts';
import { SyncSplitter } from '../../src/sync/index.ts';
import { DOCS_DIR, latin1, pdfView, type DrivenRun, type Files, type RunOptions, type RunResult } from './harness.ts';

export const LUA_DOCS_DIR = path.join(import.meta.dirname, 'docs-luatex');
export const PREVIEW = TF_MODE_DEFAULT | TfMode.PREVIEW;
export const ORDINARY = TF_MODE_DEFAULT;
/** What the ordinary (reference) run puts first: LuaTeX's names for \pdfcompresslevel=0 \pdfobjcompresslevel=0. */
export const NOCOMPRESS = '\\pdfvariable compresslevel=0 \\pdfvariable objcompresslevel=0\n';

/** docs-luatex/<name>.tex, or the pdfTeX set's docs/<name>.tex, as doc.tex, with the image fixture. */
export function luaDocFiles(name: string, tex?: string): Files {
  const own = path.join(LUA_DOCS_DIR, `${name}.tex`);
  return {
    'doc.tex': tex ?? fs.readFileSync(fs.existsSync(own) ? own : path.join(DOCS_DIR, `${name}.tex`), 'utf8'),
    'photo.jpg': fs.readFileSync(path.join(DOCS_DIR, 'photo.jpg')),
  };
}

/** harness.ts's openDoc, with tfluatex. */
export async function openLuaDoc(files: Files, opts: RunOptions = {}): Promise<DrivenRun> {
  const mode = opts.mode ?? PREVIEW;
  const dfs = newLuaFs(files);
  const res = { pages: [], objects: [], dests: [], atPage: [], syncAtPage: [] } as unknown as RunResult;
  const store = opts.store ? new ObjectStore({ read: pdfView(dfs) }) : undefined;
  const sync = opts.sync ? new SyncSplitter({ read: pdfView(dfs, '/p/doc.synctex(busy)') }) : undefined;
  const e = await newLuaEngine(dfs, {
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
  const args = luaArgs();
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

export async function runLuaDoc(files: Files, opts: RunOptions = {}): Promise<RunResult> {
  return (await openLuaDoc(files, opts)).finish();
}

/** The auxiliary files a first ordinary run writes, added to `files` for a second pass. */
export async function luaSecondPass(files: Files): Promise<Files> {
  const first = await runLuaDoc(files, { mode: ORDINARY });
  const f = { ...files };
  for (const n of ['doc.aux', 'doc.toc', 'doc.out']) {
    const d = first.out(n);
    if (d) f[n] = d;
  }
  return f;
}
