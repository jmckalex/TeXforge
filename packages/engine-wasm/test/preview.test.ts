/**
 * The preview back end's hooks (docs/04-engine-abi.md §7, patches 0007-0011): compression off,
 * object offsets, the page hook's information, named destinations, and fonts written whole at the
 * end of the first shipout that uses them, with ToUnicode maps for built-in-encoded Type 1 fonts.
 */
import { describe, expect, it } from 'vitest';
import type { PageInfo } from '@texforge/protocol';
import { TF_MODE_DEFAULT, TfMode } from '../src/index.ts';
import { latexArgs, newEngine, newFs, runToEnd } from './helpers.ts';

const PREVIEW = TF_MODE_DEFAULT | TfMode.PREVIEW;

const DOC = String.raw`\pdfcompresslevel=9 \pdfobjcompresslevel=2
\documentclass{article}
\usepackage{amsmath,amssymb}
\usepackage{hyperref}
\pdfpagesattr{/Rotate 0}
\begin{document}
\section{One}\label{one}
Text on page one, $\alpha+\beta$, see Section~\ref{two}.
\newpage
\setcounter{page}{7}
\section{Two}\label{two}
Page two brings a new font: {\bfseries bold}, and $\mathbb{R}$. Back to \ref{one}.
\end{document}
`;

interface Run {
  history: number;
  pdf: Uint8Array;
  text: string;
  objects: Array<{ num: number; kind: number; offset: number }>;
  pages: Array<{ index: number; pageObject: number; parentObject: number; info: PageInfo; pdfLength: number }>;
  dests: Array<{ name: string; page: number; x: number; y: number }>;
}

async function run(mode: number, doc = DOC): Promise<Run> {
  const dfs = newFs({ 'doc.tex': doc });
  const r: Run = { history: 0, pdf: new Uint8Array(0), text: '', objects: [], pages: [], dests: [] };
  const pdfLength = () => {
    const o = (dfs as unknown as { overlay: Map<string, { length: number }> }).overlay.get('/p/doc.pdf');
    return o ? o.length : 0;
  };
  const e = await newEngine(dfs, {
    mode,
    events: {
      pdfObject: (num, kind, offset) => r.objects.push({ num, kind, offset }),
      page: (index, pageObject, parentObject, info) => r.pages.push({ index, pageObject, parentObject, info, pdfLength: pdfLength() }),
      destination: (name, page, x, y) => r.dests.push({ name, page, x, y }),
    },
  });
  e.boot(latexArgs());
  runToEnd(e);
  r.history = e.finish();
  r.pdf = dfs.written('/p/doc.pdf')!;
  r.text = latin1(r.pdf);
  return r;
}

function latin1(b: Uint8Array): string {
  let s = '';
  for (let i = 0; i < b.length; i += 8192) s += String.fromCharCode(...b.subarray(i, i + 8192));
  return s;
}

/** The object `num` as the hook placed it: from its offset to the next hooked offset. */
function objectAt(r: Run, num: number): string {
  const i = r.objects.findIndex((o) => o.num === num);
  const start = r.objects[i]!.offset;
  const end = i + 1 < r.objects.length ? r.objects[i + 1]!.offset : r.text.indexOf('\nxref\n', start) + 1;
  return r.text.slice(start, end);
}

describe('preview mode (TF_MODE_PREVIEW)', () => {
  it('reports every object where it starts, and writes nothing compressed', async () => {
    const r = await run(PREVIEW);
    expect(r.history).toBeLessThanOrEqual(1);
    expect(r.objects.length).toBeGreaterThan(20);
    for (const o of r.objects) expect(r.text.startsWith(`${o.num} 0 obj`, o.offset), `object ${o.num}`).toBe(true);
    // Every "N 0 obj" in the file was reported, in file order.
    const inFile = [...r.text.matchAll(/(?<=\n|^)(\d+) 0 obj\b/g)].map((m) => [Number(m[1]), m.index!]);
    expect(r.objects.map((o) => [o.num, o.offset])).toEqual(inFile);
    expect(r.text).not.toContain('/FlateDecode');
    expect(r.text).not.toContain('/ObjStm');
    expect(new Set(r.objects.map((o) => o.kind))).toEqual(new Set([0, 1]));
  });

  it('calls the page hook when a page is complete in the stream, with its information', async () => {
    const r = await run(PREVIEW);
    expect(r.pages.map((p) => p.index)).toEqual([0, 1]);
    for (const p of r.pages) {
      expect(p.info.box).toEqual([0, 0, expect.closeTo(612, 3), expect.closeTo(792, 3)]);
      expect(p.info.inherited).toBe('/Rotate 0');
      const page = objectAt(r, p.pageObject);
      expect(page).toContain('/Type /Page\n');
      expect(page).toContain(`/Parent ${p.parentObject} 0 R`);
      expect(p.info.maxObject).toBeGreaterThanOrEqual(p.pageObject);
      // Everything reported so far lies in what has been flushed.
      const last = r.objects.filter((o) => o.offset < p.pdfLength).at(-1)!;
      expect(objectAt(r, last.num).length + last.offset).toBeLessThanOrEqual(p.pdfLength);
    }
    expect(r.pages[0]!.info.counts).toEqual([1, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    expect(r.pages[1]!.info.counts[0]).toBe(7);
    // The parent is written at the end of the job, after both pages.
    const parent = r.objects.find((o) => o.num === r.pages[0]!.parentObject)!;
    expect(parent.offset).toBeGreaterThan(r.pages[1]!.pdfLength - 1);
  });

  it('reports named destinations with their page and position', async () => {
    const r = await run(PREVIEW);
    const names = new Map(r.dests.map((d) => [d.name, d]));
    expect(names.get('section.1')?.page).toBe(0);
    expect(names.get('section.2')?.page).toBe(1);
    expect(names.get('page.7')?.page).toBe(1);
    // /XYZ left top, in big points from the bottom left, as the dest object says.
    const m = /\/D \[\d+ 0 R \/XYZ ([\d.]+) ([\d.]+) null\]/.exec(r.text)!;
    const first = r.dests[0]!;
    expect(first.x / 65536 * (72 / 72.27)).toBeCloseTo(Number(m[1]), 1);
    expect(first.y / 65536 * (72 / 72.27)).toBeCloseTo(Number(m[2]), 1);
  });

  it('writes each font whole, with all widths and ToUnicode, at the end of the first page using it', async () => {
    const r = await run(PREVIEW);
    const fonts = r.objects.filter((o) => /^\d+ 0 obj\n<<\n\/Type \/Font\n/.test(objectAt(r, o.num)));
    expect(fonts.length).toBeGreaterThanOrEqual(5); // CMBX12, CMR10, CMMI10, CMBX10, MSBM10
    for (const f of fonts) {
      const dict = objectAt(r, f.num);
      const name = /\/BaseFont \/(\S+)/.exec(dict)![1]!;
      expect(name, 'not subset').not.toMatch(/^[A-Z]{6}\+/);
      expect(dict, name).toMatch(/\/ToUnicode \d+ 0 R/);
      expect(dict, name).toMatch(/\/FirstChar 0\n\/LastChar 127\n/); // CM and AMS: every character
    }
    const p1 = r.pages[0]!.pdfLength;
    const msbm = fonts.find((f) => objectAt(r, f.num).includes('/BaseFont /MSBM10'))!;
    const cmr = fonts.find((f) => objectAt(r, f.num).includes('/BaseFont /CMR10'))!;
    expect(cmr.offset).toBeLessThan(p1); // used on page 1
    expect(msbm.offset).toBeGreaterThan(p1); // first used on page 2
    expect(msbm.offset).toBeLessThan(r.pages[1]!.pdfLength);
    // The font program is in the file whole: a Type 1 font file stream with the clear-text part.
    expect(r.text).toMatch(/\/FontFile \d+ 0 R/);
  });

  it('is off without the mode bit: no hooks, the document\'s compression honoured', async () => {
    const r = await run(TF_MODE_DEFAULT);
    expect(r.objects).toEqual([]);
    expect(r.pages).toEqual([]);
    expect(r.dests).toEqual([]);
    expect(r.text).toContain('/FlateDecode');
    expect(r.text).toContain('/ObjStm');
  });
});
