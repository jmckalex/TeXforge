/**
 * PDF image inclusion in tfluatex (handover/engine-pdf-inclusion.md): LuaTeX reads included PDFs
 * with its own pplib, which mp-tikz-wasm's build already had, so nothing was missing; these are
 * the checks pdf-inclusion.test.ts makes of pdfTeX, for LuaTeX. Figures from corpus/pdf-figures
 * and fixtures/pdf/ (see pdf-inclusion.test.ts).
 *
 *  1. every kind of file, in the ordinary and the preview back end; LuaTeX's warning for a PDF
 *     newer than allowed, in its words;
 *  2. preview mode: every object a page needs exists when the page hook runs; every object once;
 *  3. an encrypted file: LuaTeX's fatal error, reported through tf_diag with file and line;
 *  4. a checkpoint while an included PDF is open, restored in place: the run goes on as a clean
 *     run does, byte for byte.
 *
 * LuaTeX instances are large: one test file at a time (the lock), at most two instances alive.
 */
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import type { EngineDiagnostic, PageInfo } from '@texforge/protocol';
import type { DirFs, Engine } from '../src/index.ts';
import { TF_MODE_DEFAULT, TfMode } from '../src/index.ts';
import { ObjectStore } from '../../core/src/objects/index.ts';
import { type Files, FIXTURES, ROOT, checkpoint, digest, outputsOf, restore, runToEnd } from './helpers.ts';
import { ensureLuaVar, gcNow, haveLuaEngine, lockLuaTests, LUA_LOCK_WAIT_MS, luaArgs, newLuaEngine, newLuaFs, unlockLuaTests } from './luatex-helpers.ts';

beforeAll(lockLuaTests, LUA_LOCK_WAIT_MS);
afterAll(unlockLuaTests);

const PREVIEW = TF_MODE_DEFAULT | TfMode.PREVIEW;
const FIGURES = path.join(ROOT, 'corpus/pdf-figures/figures');
const fig = (name: string) => new Uint8Array(fs.readFileSync(path.join(FIGURES, name)));
const latin1 = (b: Uint8Array) => Buffer.from(b).toString('latin1');

function files(body: string): Files {
  return {
    'plot13.pdf': fig('plot13.pdf'),
    'flow15.pdf': fig('flow15.pdf'),
    'bars17.pdf': fig('bars17.pdf'),
    'curve.pdf': fig('curve.pdf'),
    'pages.pdf': fig('pages.pdf'),
    'inner20.pdf': fig('sub/inner20.pdf'),
    'field.png': fig('field.png'),
    'enc-password.pdf': new Uint8Array(fs.readFileSync(path.join(FIXTURES, 'pdf/enc-password.pdf'))),
    'doc.tex': '\\documentclass{article}\n\\usepackage{graphicx}\n\\begin{document}\n' + body + '\n\\end{document}\n',
  };
}

const BODY = String.raw`Some text first.
\newpage
\includegraphics[width=4cm]{plot13}
\includegraphics[width=4cm]{flow15}
\includegraphics[width=4cm]{bars17}
\includegraphics[width=4cm]{curve}
After the figures.
\includegraphics[page=2,width=3cm]{pages}
\includegraphics[width=3cm]{inner20}
\includegraphics[width=3cm]{field.png}
\newpage
Again \includegraphics[width=4cm]{plot13}`;

interface Run {
  status: 'end' | 'exit';
  history: number;
  log: string;
  objects: number[];
  missing: number[][];
  diagnostics: EngineDiagnostic[];
  dfs: DirFs;
  engine: Engine;
}

async function run(f: Files, mode: number): Promise<Run> {
  const dfs = newLuaFs(f);
  const objects: number[] = [];
  const missing: number[][] = [];
  const diagnostics: EngineDiagnostic[] = [];
  const store = new ObjectStore({ read: () => dfs.written('/p/doc.pdf') ?? new Uint8Array(0) });
  const e = await newLuaEngine(dfs, {
    mode,
    events: {
      pdfObject: (n, k, o) => {
        objects.push(n);
        store.pdfObject(n, k, o);
      },
      page: (i, p, q, info: PageInfo) => {
        store.page(i, p, q, info);
        missing.push([...store.storedPage(i)!.missing]);
      },
      diagnostic: (d) => diagnostics.push(d),
    },
  });
  e.boot(luaArgs());
  let status: Run['status'] = 'end';
  let history = -1;
  try {
    runToEnd(e);
    history = e.finish();
  } catch (err) {
    if (!/exit/i.test(String(err))) throw err;
    status = 'exit';
  }
  const log = dfs.written('/p/doc.log');
  return { status, history, log: log ? latin1(log) : '', objects, missing, diagnostics, dfs, engine: e };
}

describe.skipIf(!haveLuaEngine)('PDF image inclusion in LuaTeX', () => {
  beforeAll(() => ensureLuaVar(), 300_000);

  test('every kind of file, ordinary and preview; in preview mode nothing a page needs is missing, every object once', { timeout: 300_000 }, async () => {
    for (const [label, mode] of [['ordinary', TF_MODE_DEFAULT], ['preview', PREVIEW]] as const) {
      const r = await run(files(BODY), mode);
      expect(r.status, label).toBe('end');
      expect(r.history, label).toBeLessThan(2);
      const log = r.log;
      // LuaTeX breaks long lines of the log; joined up, the messages read whole.
      const joined = r.log.replace(/\n/g, '');
      for (const f of ['plot13', 'flow15', 'bars17', 'curve', 'pages', 'inner20']) expect(joined, label).toContain(`<./${f}.pdf>`);
      expect(joined, label).toContain("warning  (file inner20.pdf) (pdf inclusion): PDF inclusion: found PDF version '2.0', but at most version '1.7' allowed");
      expect(log, label).toMatch(/Output written on doc\.pdf \(3 pages/);
      if (mode === PREVIEW) {
        expect(r.missing).toHaveLength(3);
        r.missing.forEach((m, i) => expect(m, `page ${i + 1}`).toEqual([]));
        expect(new Set(r.objects).size).toBe(r.objects.length);
      }
      r.engine.dispose();
      gcNow();
    }
  });

  test('an encrypted file: LuaTeX\'s fatal error through tf_diag, at the line', { timeout: 300_000 }, async () => {
    const r = await run(files('Text.\n\n\\includegraphics{enc-password}'), TF_MODE_DEFAULT);
    expect(r.status).toBe('exit');
    const fatal = r.diagnostics.find((d) => d.kind === 'fatal');
    expect(fatal?.message).toBe("error:  (file enc-password.pdf) (pdf inclusion): the pdf file './enc-password.pdf' is encrypted, passwords wrong");
    expect(fatal?.line).toBe(6);
    expect(r.dfs.pathOf(fatal!.handle)).toBe('/p/doc.tex');
    r.engine.dispose();
    gcNow();
  });

  test('a checkpoint while plot13.pdf is open, restored in place, goes on as a clean run', { timeout: 300_000 }, async () => {
    const f = files(BODY);
    const clean = await run(f, PREVIEW);
    const ref = digest(outputsOf(clean.dfs));
    const history = clean.history;
    clean.engine.dispose();
    gcNow();

    const dfs = newLuaFs(f);
    const e = await newLuaEngine(dfs, { mode: PREVIEW });
    e.boot(luaArgs());
    // The boundary before "After the figures.": the figures above it read, page 2 not shipped.
    const after = (f['doc.tex'] as string).split('\n').findIndex((l) => l.startsWith('After the figures')) + 1;
    e.ctl.watch = 1;
    for (;;) {
      const s = e.run(1 << 20);
      e.ctl.event = 0;
      if (s === 'end') throw new Error('no boundary');
      if (e.ctl.reason === 'line' && dfs.pathOf(e.ctl.lineHandle) === '/p/doc.tex' && e.ctl.lineNumber === after) break;
    }
    e.ctl.watch = 0;
    expect(e.ctl.pages).toBe(1);
    const cp = checkpoint(e, dfs);
    runToEnd(e);
    expect(e.finish()).toBe(history);
    restore(e, dfs, cp);
    runToEnd(e);
    expect(e.finish()).toBe(history);
    expect(digest(outputsOf(dfs))).toEqual(ref);
    e.dispose();
    gcNow();
  });
});
