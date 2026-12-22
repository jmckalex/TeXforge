// Saved typesetting reopened on another day (persist/, docs/06 §7, docs/05 §5 "The clock"): the
// run goes on from the latest saved checkpoint taken before the document first read the date, with
// the new date written into it (patch 0060: \time..\year, expl3's date constants, the creation
// date; the log's first line), and ends as a fresh run on the new day ends: the pages, their Sync,
// the diagnostics, the destinations, the .aux and the .log, byte for byte. Per engine: \today in
// the body (from after the preamble), \the\year before \documentclass (from boot), no date at all
// (nothing typeset again), hyperref with an .out file on disk (patch 0061), and in LuaLaTeX
// os.date in a \directlua.
// Made-up documents; skipped without a TeX Live (latexmk on the PATH), as the other session tests.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { EngineName, PdfObject } from '@texforge/protocol';
import { afterAll, describe, expect, it } from 'vitest';
import { assemblePage } from '../../../preview/src/assemble/assemble.ts';
import type { PdfObjectsOutput } from '../../src/objects/index.ts';
import { NOW, openSession, which } from './session-driver.ts';
import type { Opened } from './session-driver.ts';

const scratch = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tf-saved-date-')));
process.env.TEXFORGE_DATA_DIR ??= path.join(scratch, 'data');
afterAll(() => fs.rmSync(scratch, { recursive: true, force: true }));
const latexmk = which('latexmk');
const DAY = 86400;
const dec = new TextDecoder('latin1');

const para = (n: number) => `Paragraph ${n}, which goes on for a while so that its lines break and the pages fill: ${'words that are only here to take up room and make a page, '.repeat(6)}and so it ends.`;
const text = (from: number, n: number) => Array.from({ length: n }, (_, k) => para(from + k)).join('\n\n');

const DOCS = {
  today: (pre = '') => `\\documentclass{article}\n${pre}\\begin{document}\n${text(1, 24)}\n\nToday is \\today.\n\n${text(25, 8)}\n\\end{document}\n`,
  year: () => `\\edef\\yr{\\number\\year}\n\\documentclass{article}\n\\begin{document}\n${text(1, 12)}\n\nThe year is \\yr.\n\\end{document}\n`,
  none: () => `\\documentclass{article}\n\\begin{document}\n\\section{One}\\label{one}\n${text(1, 16)}\n\nSee Section~\\ref{one}.\n\\end{document}\n`,
  hyperref: () => `\\documentclass{article}\n\\usepackage{hyperref}\n\\begin{document}\n\\section{One}\\label{one}\n${text(1, 16)}\n\nSee Section~\\ref{one}.\n\\end{document}\n`,
  lua: () => `\\documentclass{article}\n\\begin{document}\n${text(1, 24)}\n\nIt is \\directlua{local d = os.date("!*t") tex.sprint(d.year .. "-" .. d.month .. "-" .. d.day)}.\n\n${text(25, 8)}\n\\end{document}\n`,
};

let dirs = 0;
function project(body: string, files: Record<string, string> = {}): string {
  const dir = path.join(scratch, `p${++dirs}`);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'main.tex'), body);
  for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), text);
  return dir;
}

interface Shown {
  pages: string[];
  syncs: string[];
  diagnostics: string;
  destinations: string;
  aux: string;
  log: string;
}

function shown(o: Opened): Shown {
  const pages: string[] = [];
  const syncs: string[] = [];
  const bundles = o.client.currentBundles();
  if (bundles.length > 0) {
    for (const b of bundles) pages.push(Buffer.from(assemblePage(b.output as PdfObjectsOutput, (n) => (b.resolved.get(n) ? ({ num: n, bytes: b.resolved.get(n)! } as PdfObject) : o.shared.get(n))).bytes).toString('base64'));
  } else for (const p of o.client.current()) pages.push(Buffer.from(p.bytes).toString('base64'));
  for (let i = 0; i < pages.length; i++) {
    const s = o.client.syncs.get(i);
    syncs.push(s ? `${s.files.join('|')}:${Buffer.from(s.records.buffer, s.records.byteOffset, s.records.byteLength).toString('base64')}` : '');
  }
  const file = (p: string) => dec.decode(o.session.host!.vfs.overlayFile(p) ?? new Uint8Array());
  return {
    pages,
    syncs,
    diagnostics: JSON.stringify(o.client.diagnostics.map((d) => ({ ...d, order: undefined }))),
    destinations: JSON.stringify([...o.client.destinations].map(([k, v]) => [k, v.page, v.x, v.y]).sort()),
    aux: file('/p/main.aux'),
    log: file('/p/main.log'),
  };
}

function expectSame(a: Shown, b: Shown): void {
  expect(b.pages.length).toBeGreaterThan(0);
  expect(a.pages.length).toBe(b.pages.length);
  for (let i = 0; i < a.pages.length; i++) expect(a.pages[i] === b.pages[i], `page ${i}`).toBe(true);
  expect(a.syncs).toEqual(b.syncs);
  expect(a.diagnostics).toBe(b.diagnostics);
  expect(a.destinations).toBe(b.destinations);
  expect(a.aux).toBe(b.aux);
  expect(a.log.length).toBeGreaterThan(0);
  if (a.log !== b.log) {
    // The first line that differs, rather than two whole logs.
    const x = a.log.split('\n');
    const y = b.log.split('\n');
    const i = x.findIndex((l, k) => l !== y[k]);
    expect(x[i < 0 ? x.length : i], `log line ${i < 0 ? x.length + 1 : i + 1}`).toBe(y[i < 0 ? x.length : i]);
  }
}

let caches = 0;
const open = (dir: string, engine: EngineName, day: number, saved?: string) =>
  openSession(dir, { cacheDir: path.join(scratch, 'c'), engine, settings: { date: { fixed: day } }, options: saved ? { saved: { dir: saved, idleMs: 0 } } : {} });

/** Saved on `day1`, read back on `day2`: how, and the same as a fresh run on `day2`. */
async function reopen(body: string, engine: EngineName, o: { day1?: number; day2?: number; files?: Record<string, string> } = {}) {
  const dir = project(body, o.files);
  const saved = path.join(scratch, `cache${++caches}`);
  const day1 = o.day1 ?? NOW, day2 = o.day2 ?? NOW + DAY;
  const a = await open(dir, engine, day1, saved);
  expect(a.client.phase).toBe('settled');
  expect(a.session.saver?.last, 'saved when quiet').not.toBeNull();
  a.session.dispose();
  const b = await open(dir, engine, day2, saved);
  const adoption = b.session.adoption!;
  const injectFailed = b.session.conductor!.counts.injectFailed;
  expect(b.client.violations).toEqual([]);
  const got = shown(b);
  b.session.dispose();
  const f = await open(dir, engine, day2);
  const want = shown(f);
  f.session.dispose();
  expectSame(got, want);
  expect(got.log).toContain(new Date(day2 * 1000).getUTCFullYear().toString());
  return { adoption, injectFailed };
}

const ENGINES: EngineName[] = ['pdflatex', 'xelatex', 'lualatex'];

describe.skipIf(!latexmk)('saved typesetting on another day', () => {
  for (const engine of ENGINES) {
    describe(engine, () => {
      it('\\today in the body: from a checkpoint after the preamble', async () => {
        const { adoption, injectFailed } = await reopen(DOCS.today(), engine);
        expect(adoption.outcome, adoption.error).toBe('partly');
        expect(adoption.cause).toMatch(/clock/);
        expect(adoption.from?.kind).not.toBe('boot');
        expect(injectFailed).toBe(0);
      }, 600_000);

      it('\\the\\year before \\documentclass: from boot', async () => {
        const { adoption } = await reopen(DOCS.year(), engine);
        expect(adoption.outcome, adoption.error).toBe('partly');
        expect(adoption.from?.kind ?? 'boot').toBe('boot');
        expect(adoption.pages).toBe(0);
      }, 600_000);

      it('no date at all: nothing typeset again', async () => {
        const { adoption } = await reopen(DOCS.none(), engine);
        expect(adoption.outcome, adoption.error).toBe('adopted');
      }, 600_000);

      it('hyperref (its creation date, the size of its .out file): nothing typeset again', async () => {
        // An earlier run's .out on disk: rerunfilecheck asks for its size (patch 0061), not its time.
        const out = '\\BOOKMARK [1][-]{section.1}{\\376\\377\\000O\\000n\\000e}{}% 1\n';
        const { adoption } = await reopen(DOCS.hyperref(), engine, { files: { 'main.out': out } });
        expect(adoption.outcome, adoption.error + ' ' + adoption.cause).toBe('adopted');
      }, 600_000);
    });
  }

  it('LuaLaTeX: os.date in a \\directlua in the body, from a checkpoint after the preamble', async () => {
    const { adoption, injectFailed } = await reopen(DOCS.lua(), 'lualatex');
    expect(adoption.outcome, adoption.error).toBe('partly');
    expect(adoption.from?.kind).not.toBe('boot');
    expect(injectFailed).toBe(0);
  }, 600_000);

  for (const engine of ['pdflatex', 'lualatex'] as const) {
    it(`${engine}: the 9th to the 10th and back to the 1st, a log date of another length: the rest of the log moves with it`, async () => {
      for (const [d1, d2] of [[8, 9], [30, 31]] as const) {
        const { adoption, injectFailed } = await reopen(DOCS.today(), engine, { day1: NOW + d1 * DAY, day2: NOW + d2 * DAY });
        expect(adoption.outcome, adoption.error).toBe('partly');
        expect(adoption.from?.kind).not.toBe('boot');
        expect(injectFailed).toBe(0);
      }
      // Nothing read the date: nothing typeset again, the finished log's first line rewritten.
      const { adoption } = await reopen(DOCS.none(), engine, { day1: NOW + 8 * DAY, day2: NOW + 9 * DAY });
      expect(adoption.outcome, adoption.error).toBe('adopted');
    }, 600_000);
  }
});
