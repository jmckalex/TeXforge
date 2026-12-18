// The latex route in the session (docs/08 §9): pdfTeX writes DVI, hands each page over as it ships
// it (patch 0020), and dvips and Ghostscript make it a one-page PDF, sent as a `pdf-file` page when
// it is ready. From a fresh data folder (latex.fmt is built), a PSTricks document (corpus/pstricks)
// is typeset in preview mode; an edit is typeset from a checkpoint and converts only the pages it
// changed; the export makes the whole PDF; click-to-source and the cursor's place land on the text
// as the converted page draws it (dvips puts the DVI origin one inch in from the top left).
//
// The converter is the session's own (dvips.wasm and gs.wasm) where it is, else, or with
// TEXFORGE_DVIPS_TEST=native, native-dvips.ts (TeX Live's dvips and Ghostscript on this computer).
// Skipped without a pdfTeX that hands its DVI pages over, or without either converter.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as mupdf from 'mupdf';
import { afterAll, describe, expect, it } from 'vitest';
import { engineHandsDvi } from '../../src/host/engines.ts';
import { defaultResources } from '../../src/host/resources.ts';
import type { SessionResources } from '../../src/host/resources.ts';
import { dvipsUnavailable } from '../../src/dvips/index.ts';
import type { DvipsFactory } from '../../src/session/dvips-route.ts';
import { RECORD } from '../../src/sync/synctex.ts';
import type { EditScript } from '../../src/conductor/oracle/script.ts';
import { nativeDvips, nativeDvipsAvailable } from './native-dvips.ts';
import type { NativeDvips } from './native-dvips.ts';
import { openSession } from './session-driver.ts';
import type { Opened } from './session-driver.ts';

const base = defaultResources();
const handsDvi = fs.existsSync(path.join(base.engineDir, 'tfpdftex.wasm')) && engineHandsDvi(base.engineDir);
/** The session's own converter (dvips.wasm, gs.wasm) where it is, unless TEXFORGE_DVIPS_TEST=native. */
const wasm = process.env.TEXFORGE_DVIPS_TEST !== 'native' && dvipsUnavailable(base) === null;
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'tf-dvips-'));
afterAll(() => fs.rmSync(scratch, { recursive: true, force: true }));
const haveConverter = wasm || nativeDvipsAvailable();

/** A fresh data folder: no format. */
const resources: SessionResources = { ...base, dataDir: path.join(scratch, 'data') };
const corpus = path.resolve(__dirname, '../../../../corpus/pstricks');

function project(name: string): string {
  const dir = path.join(scratch, name);
  fs.mkdirSync(dir, { recursive: true });
  fs.copyFileSync(path.join(corpus, 'main.tex'), path.join(dir, 'main.tex'));
  return dir;
}

const errors = (o: Opened) => o.client.diagnostics.filter((d) => d.severity === 'error');
const statuses = (o: Opened) => o.messages.flatMap((m) => (m.type === 'status' && m.detail ? [m.detail] : []));

function open(bytes: Uint8Array): mupdf.Document {
  return mupdf.Document.openDocument(bytes, 'application/pdf');
}

/** Each current page's text, as the viewer opens it (one PDF per page). */
function texts(o: Opened): string[] {
  return o.client.current().map((p) => {
    const doc = open(p.bytes);
    try {
      expect(doc.countPages()).toBe(1);
      const pg = doc.loadPage(0);
      const t = pg.toStructuredText('').asText();
      pg.destroy();
      return t;
    } finally {
      doc.destroy();
    }
  });
}

/** Where `word` is drawn on page `index` (PDF points from the top left), as mupdf finds it. */
function wordBox(o: Opened, index: number, word: string): { x: number; y: number; x1: number; y1: number } {
  const doc = open(o.client.pages.get(index)!.bytes);
  try {
    const pg = doc.loadPage(0);
    const hits = (pg.search as (needle: string) => mupdf.Quad[][]).call(pg, word);
    pg.destroy();
    expect(hits.length, `${word} on page ${index}`).toBeGreaterThan(0);
    const q = hits[0]![0]!;
    return { x: Math.min(q[0]!, q[4]!), y: Math.min(q[1]!, q[3]!), x1: Math.max(q[2]!, q[6]!), y1: Math.max(q[5]!, q[7]!) };
  } finally {
    doc.destroy();
  }
}

describe.skipIf(!handsDvi || !haveConverter)('the latex route: PSTricks through dvips and Ghostscript', () => {
  it('typesets in preview mode from a fresh data folder; an edit from a checkpoint; export; click-to-source', { timeout: 900_000 }, async () => {
    const dir = project('pstricks');
    const native: NativeDvips | null = wasm ? null : nativeDvips(dir);
    const dvips: DvipsFactory | undefined = native ? () => native : undefined;
    const o = await openSession(dir, { cacheDir: scratch, engine: 'latex', options: { resources, ...(dvips ? { dvips } : {}) } });
    try {
      expect(o.client.phase, JSON.stringify(errors(o).slice(0, 3))).toBe('settled');
      expect(errors(o)).toEqual([]);
      // Ghostscript's word on PSTricks's transparency, said of every page, is not shown.
      expect(o.client.diagnostics.filter((d) => /transparency/i.test(d.message)).map((d) => d.message)).toEqual([]);
      expect(o.client.violations).toEqual([]);
      expect(statuses(o).some((s) => /^building latex\.fmt|^built latex\.fmt/.test(s)), statuses(o).join('\n')).toBe(true);
      // Every page is a one-page PDF; the text is the document's.
      const pages = o.client.current();
      expect(pages.length).toBe(3);
      expect(o.messages.filter((m) => m.type === 'page').every((m) => m.type === 'page' && m.output.kind === 'pdf-file' && m.output.pageInFile === 0)).toBe(true);
      const t = texts(o);
      expect(t[0]).toMatch(/Drawing with PostScript/);
      expect(t[0]).toMatch(/Two functions drawn by the PostScript interpreter/);
      expect(t[1]).toMatch(/A directed graph with four nodes/);
      expect(t[2]).toMatch(/hatched triangle/);
      // Cross-references are resolved (a second pass ran): no "??".
      expect(t.join('\n')).not.toMatch(/\?\?/);
      expect(pages[0]!.box).toEqual([0, 0, 612, 792]);
      expect(pages.map((p) => p.label)).toEqual(['1', '2', '3']);
      const host = o.session.host!;
      expect(host.output).toBe('dvi');
      expect(host.pages.every((p) => p.bytes.length > 0)).toBe(true);
      // The pages handed over make up the DVI file (preamble, pages: no postamble yet).
      const dviFile = host.vfs.overlayFile(host.dviPath)!;
      const joined = Buffer.concat(host.pages.map((p) => Buffer.from(p.bytes)));
      expect(Buffer.from(dviFile.subarray(0, joined.length)).equals(joined)).toBe(true);

      // Click-to-source and the cursor's place, on page 1: the word "interpreter" in the caption
      // of Figure 1 ("Two functions drawn by the PostScript interpreter.").
      const text = o.text('main.tex');
      const capLine = text.slice(0, text.indexOf('Two functions drawn')).split('\n').length;
      const w = wordBox(o, 0, 'Two functions drawn');
      const inv = await o.request({ type: 'inverse', page: 0, x: (w.x + w.x1) / 2, y: (w.y + w.y1) / 2, id: 7 }, 'inverse', 7);
      expect(inv.file).toBe('main.tex');
      expect(inv.line).toBe(capLine);
      const fwd = await o.request({ type: 'forward', file: 'main.tex', offset: text.indexOf('Two functions drawn'), id: 8 }, 'forward', 8);
      expect(fwd.hits.length).toBeGreaterThan(0);
      // A rectangle of the line holds the words as drawn (the first is the figure above, whose
      // boxes TeX closed on the caption's line).
      const cx = (w.x + w.x1) / 2;
      const cy = (w.y + w.y1) / 2;
      const hit = fwd.hits.find((h) => h.page === 0 && h.rect[0] <= cx && cx <= h.rect[2] && h.rect[1] <= cy && cy <= h.rect[3]);
      expect(hit, JSON.stringify({ w, hits: fwd.hits })).toBeDefined();
      expect(Math.abs(hit!.rect[3] - w.y1)).toBeLessThan(1.5);
      // The known spot: SyncTeX's record of "Two" starts where mupdf finds the word on the page
      // dvips and Ghostscript made, its baseline inside the word's box. Off by the DVI origin (one
      // inch, 72 pt) it would be far outside.
      const sync = host.sync.pageSync(0)!;
      const fi = sync.files.findIndex((f) => f.endsWith('main.tex'));
      const spot = [];
      for (let i = 0; i < sync.records.length; i += RECORD) {
        const [x, y] = [sync.records[i]!, sync.records[i + 1]!];
        if (sync.records[i + 5] === fi && sync.records[i + 6] === capLine && Math.abs(x - w.x) < 0.5 && y > w.y && y < w.y1) spot.push(i);
      }
      expect(spot.length).toBeGreaterThan(0);

      // An edit on page 3: from a checkpoint, not a boot; pages 1 and 2 are not converted again.
      const before = native ? native.counts.page : 0;
      const at = text.indexOf('Hatching, as in the triangle');
      o.edit('main.tex', at, at, 'An edited sentence, typeset again. ');
      const mark = o.messages.length;
      await o.quiet();
      expect(o.client.phase).toBe('settled');
      expect(o.client.violations).toEqual([]);
      // The run's end waited for the last page's PDF; the status said what it waited for.
      const after = o.messages.slice(mark);
      const settledAt = after.findIndex((m) => m.type === 'status' && m.phase === 'settled');
      const lastPageAt = after.findLastIndex((m) => m.type === 'page');
      expect(settledAt).toBeGreaterThan(lastPageAt);
      const timing = o.session.conductor!.timings.at(-1)!;
      expect(timing.rollback).toBe('checkpoint');
      const t2 = texts(o);
      expect(t2.length).toBe(3);
      expect(t2[2]).toMatch(/An edited sentence, typeset again/);
      expect(t2[0]).toBe(t[0]);
      if (native) expect(native.counts.page - before).toBeLessThanOrEqual(2);

      // Export: the whole DVI through dvips and ps2pdf.
      const to = path.join(scratch, 'out.pdf');
      const r = await o.request({ type: 'export', to, engine: 'wasm', id: 9 }, 'export', 9);
      expect(r.ok, JSON.stringify(r.diagnostics)).toBe(true);
      const doc = open(new Uint8Array(fs.readFileSync(to)));
      try {
        expect(doc.countPages()).toBe(3);
        const pg = doc.loadPage(2);
        expect(pg.toStructuredText('').asText()).toMatch(/An edited sentence, typeset again/);
        pg.destroy();
      } finally {
        doc.destroy();
      }
    } finally {
      o.session.dispose();
    }
  });
});

// The master oracle on the latex route (oracle/dvi-check.ts): edits on the PSTricks document,
// each checked against a clean run whose pages are converted the same way, at every step and when
// the session is quiet; one edit changes a label, so a pass follows.
describe.skipIf(!handsDvi || !haveConverter)('the latex route under the oracle', () => {
  it('edits on corpus/pstricks replay with no failure', { timeout: 900_000 }, async () => {
    const { replay } = await import('../../src/conductor/oracle/replay.ts');
    const text = fs.readFileSync(path.join(corpus, 'main.tex'), 'latin1');
    const at = (s: string) => {
      const i = text.indexOf(s);
      expect(i, s).toBeGreaterThanOrEqual(0);
      return i;
    };
    const p3 = at('Hatching, as in the triangle');
    const p1 = at('A function plotted this way');
    const label = at('\\label{fig:nodes}') + '\\label{fig:'.length;
    const events: EditScript['events'] = [
      { type: 'settle' },
      { type: 'view', file: 'main.tex', cursor: p3 },
      { wait: 150, type: 'edit', file: 'main.tex', from: p3, to: p3, insert: 'Typed ' },
      { wait: 150, type: 'edit', file: 'main.tex', from: p3 + 6, to: p3 + 6, insert: 'here. ' },
      { type: 'settle' },
      { type: 'view', file: 'main.tex', cursor: p1 },
      { wait: 150, type: 'edit', file: 'main.tex', from: p1, to: p1, insert: 'On page one. ' },
      { type: 'settle' },
      { wait: 150, type: 'edit', file: 'main.tex', from: label + 5, to: label + 5, insert: 'x' },
      { type: 'settle' },
    ];
    const native = wasm ? null : nativeDvips(scratch);
    const r = await replay({ name: 'pstricks-edits', project: { 'main.tex': text }, main: 'main.tex', engine: 'latex', events }, '.', {
      ...(native ? { dvips: () => native } : {}),
      log: (l) => console.log(l),
    });
    expect(r.failures).toEqual([]);
    expect(r.checks.settled).toBeGreaterThanOrEqual(4);
    expect(r.checks.step).toBeGreaterThan(0);
    expect(r.client.violations).toEqual([]);
  });
});

// The fuzzer's regressions on the latex route (tf fuzz … --engine latex writes them to
// oracle/regressions-dvips): each replays with no failure.
const REGRESSIONS = path.join(path.dirname(new URL(import.meta.url).pathname), '..', 'oracle', 'regressions-dvips');
const regressions = fs.existsSync(REGRESSIONS) ? fs.readdirSync(REGRESSIONS).filter((n) => n.endsWith('.json')).sort() : [];
describe.skipIf(!handsDvi || !haveConverter || regressions.length === 0)('latex route regressions (oracle/regressions-dvips)', () => {
  it.each(regressions)('%s', { timeout: 900_000 }, async (name) => {
    const { replay } = await import('../../src/conductor/oracle/replay.ts');
    const { loadScript } = await import('../../src/conductor/oracle/script.ts');
    const { script, base } = loadScript(path.join(REGRESSIONS, name));
    const native = wasm ? null : nativeDvips(scratch);
    const r = await replay(script, base, { convergent: script.convergent, ...(native ? { dvips: () => native } : {}), log: (l) => console.log(l) });
    expect(r.failures).toEqual([]);
  });
});
