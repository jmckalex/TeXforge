/**
 * M9, Stage B: tfluatex's preview back end (docs/04-engine-abi.md §7, patches/luatex 0007-0011),
 * the LuaTeX counterpart of preview.test.ts: compression off whatever the document asks (also for
 * an object that asks for its own level from Lua), every object reported where it starts, the
 * page hook's information (media box, counts, the page-tree parent, \pdfvariable pagesattr and
 * pdf.setpagesattributes as the inherited attributes; not called for a form), named destinations
 * with their page and position, and fonts written whole at the end of the first shipout that uses
 * them: Type 0 fonts from luaotfload (CFF and TrueType outlines) with /W and ToUnicode for every
 * glyph, Type 1 fonts with built-in encodings and their ToUnicode maps; a font first used in a
 * form that a page ships is written with the form. Off without the mode bit.
 *
 * The page-by-page fidelity checks (content streams, pixels, rollback, SyncTeX) are in
 * packages/core/test/preview-fidelity/luatex-fidelity.test.ts.
 */
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import type { PageInfo } from '@texforge/protocol';
import { TF_MODE_DEFAULT, TfMode } from '../src/index.ts';
import { ensureLuaVar, gcNow, haveLuaEngine, lockLuaTests, LUA_LOCK_WAIT_MS, luaArgs, newLuaEngine, newLuaFs, unlockLuaTests } from './luatex-helpers.ts';

beforeAll(lockLuaTests, LUA_LOCK_WAIT_MS);
afterAll(unlockLuaTests);

const PREVIEW = TF_MODE_DEFAULT | TfMode.PREVIEW;

const DOC = String.raw`\pdfvariable compresslevel=9 \pdfvariable objcompresslevel=2
\documentclass{article}
\usepackage{fontspec}
\usepackage{amsmath}
\usepackage{hyperref}
\ifdefined\pdfglyphtounicode\else\protected\def\pdfglyphtounicode{\pdfextension glyphtounicode}\fi
\input glyphtounicode
\pdfvariable gentounicode=1
\pdfvariable pagesattr{/Rotate 0}
\directlua{pdf.setpagesattributes("/CropBox [0 0 612 792]")}
\newfontfamily\classico{URWClassico-Regular.ttf}
\setbox0\hbox{\classico A form with Classico in it}\saveboxresource 0
\edef\formindex{\the\lastsavedboxresourceindex}
\directlua{pdf.obj{type = "stream", string = "0 0 1 RG", compresslevel = 9, immediate = true}}
\begin{document}
\section{One}\label{one}
Text on page one, $\alpha+\beta=\gamma$, see Section~\ref{two}.
\newpage
\setcounter{page}{7}
\section{Two}\label{two}
Page two brings new fonts: \emph{italic}, and the form: \useboxresource\formindex. Back to \ref{one}.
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
  const dfs = newLuaFs({ 'doc.tex': doc });
  const r: Run = { history: 0, pdf: new Uint8Array(0), text: '', objects: [], pages: [], dests: [] };
  const pdfLength = () => {
    const o = (dfs as unknown as { overlay: Map<string, { length: number }> }).overlay.get('/p/doc.pdf');
    return o ? o.length : 0;
  };
  const e = await newLuaEngine(dfs, {
    mode,
    events: {
      pdfObject: (num, kind, offset) => r.objects.push({ num, kind, offset }),
      page: (index, pageObject, parentObject, info) => r.pages.push({ index, pageObject, parentObject, info, pdfLength: pdfLength() }),
      destination: (name, page, x, y) => r.dests.push({ name, page, x, y }),
    },
  });
  e.boot(luaArgs());
  for (;;) {
    const s = e.run(1 << 20);
    e.ctl.event = 0;
    if (s === 'end') break;
  }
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

let preview: Run;
let ordinary: Run;

beforeAll(async () => {
  if (!haveLuaEngine) return;
  await ensureLuaVar();
  preview = await run(PREVIEW);
  gcNow();
  ordinary = await run(TF_MODE_DEFAULT);
  gcNow();
}, 300_000);

describe.skipIf(!haveLuaEngine)('preview mode (TF_MODE_PREVIEW), LuaTeX', () => {
  test('reports every object where it starts, and writes nothing compressed', () => {
    const r = preview;
    expect(r.history).toBeLessThanOrEqual(1);
    expect(r.objects.length).toBeGreaterThan(30);
    for (const o of r.objects) expect(r.text.startsWith(`${o.num} 0 obj`, o.offset), `object ${o.num}`).toBe(true);
    // Every "N 0 obj" in the file was reported, in file order; LuaTeX begins every object with pdf_begin_obj.
    const inFile = [...r.text.matchAll(/(?<=\n|^)(\d+) 0 obj\b/g)].map((m) => [Number(m[1]), m.index!]);
    expect(r.objects.map((o) => [o.num, o.offset])).toEqual(inFile);
    expect(new Set(r.objects.map((o) => o.kind))).toEqual(new Set([0]));
    // \pdfvariable compresslevel=9 and pdf.obj{compresslevel = 9} are not honoured; no object streams.
    expect(r.text).not.toContain('/FlateDecode');
    expect(r.text).not.toContain('/ObjStm');
    expect(r.text).toContain('0 0 1 RG');
    expect(r.text).toMatch(/\ntrailer\n/); // a classic cross-reference table
  });

  test('calls the page hook when a page is complete in the stream, with its information, and not for the form', () => {
    const r = preview;
    expect(r.pages.map((p) => p.index)).toEqual([0, 1]);
    for (const p of r.pages) {
      expect(p.info.box).toEqual([0, 0, expect.closeTo(612, 3), expect.closeTo(792, 3)]);
      expect(p.info.inherited).toBe('/Rotate 0 /CropBox [0 0 612 792]');
      const page = objectAt(r, p.pageObject);
      expect(page).toContain('/Type /Page ');
      expect(page).toContain(`/Parent ${p.parentObject} 0 R`);
      expect(page).toMatch(/\/MediaBox \[ ?0 0 61[12](\.\d+)? 79[12](\.\d+)? ?\]/);
      expect(p.info.maxObject).toBeGreaterThanOrEqual(p.pageObject);
      // Everything reported so far lies in what has been flushed.
      const last = r.objects.filter((o) => o.offset < p.pdfLength).at(-1)!;
      expect(objectAt(r, last.num).length + last.offset).toBeLessThanOrEqual(p.pdfLength);
    }
    expect(r.pages[0]!.info.counts).toEqual([1, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    expect(r.pages[1]!.info.counts[0]).toBe(7);
    // The form (shipped by page 2's pdf_end_page) is written before page 2's hook.
    const form = r.objects.find((o) => /\/Subtype \/Form\b/.test(objectAt(r, o.num)))!;
    expect(form.offset).toBeGreaterThan(r.pages[0]!.pdfLength);
    expect(form.offset).toBeLessThan(r.pages[1]!.pdfLength);
    // The parent is written at the end of the job, after both pages, with the attributes.
    const parent = r.objects.find((o) => o.num === r.pages[0]!.parentObject)!;
    expect(parent.offset).toBeGreaterThan(r.pages[1]!.pdfLength - 1);
    expect(objectAt(r, parent.num)).toMatch(/\/Rotate 0 +\/CropBox \[0 0 612 792\]/);
  });

  test('reports named destinations with their page and position', () => {
    const r = preview;
    const names = new Map(r.dests.map((d) => [d.name, d]));
    expect(names.get('section.1')?.page).toBe(0);
    expect(names.get('section.2')?.page).toBe(1);
    expect(names.get('page.7')?.page).toBe(1);
    // /XYZ left top, in big points from the bottom left, as the destination object says.
    for (const name of ['section.1', 'section.2']) {
      const d = names.get(name)!;
      const objs = r.objects.map((o) => objectAt(r, o.num)).filter((t) => t.includes('/XYZ'));
      const bp = (sp: number) => (sp / 65536) * (72 / 72.27);
      const found = objs.some((t) => {
        const m = /\/XYZ ([\d.]+) ([\d.]+) null/.exec(t);
        return m !== null && Math.abs(Number(m[1]) - bp(d.x)) < 0.01 && Math.abs(Number(m[2]) - bp(d.y)) < 0.01;
      });
      expect(found, name).toBe(true);
    }
  });

  test('writes each font whole, with all widths and ToUnicode, at the end of the first shipout using it', () => {
    const r = preview;
    const fontObjs = r.objects.filter((o) => /^\d+ 0 obj\n<< *\/Type \/Font /.test(objectAt(r, o.num)));
    const top = fontObjs.filter((o) => !/\/Subtype \/CIDFontType/.test(objectAt(r, o.num)));
    const byName = (s: string) => top.find((f) => objectAt(r, f.num).includes(`/BaseFont /${s}`));
    for (const f of top) {
      const dict = objectAt(r, f.num);
      const name = /\/BaseFont \/(\S+)/.exec(dict)![1]!;
      expect(name, 'not subset').not.toMatch(/^[A-Z]{6}\+/);
      expect(dict, name).toMatch(/\/ToUnicode \d+ 0 R/);
    }
    const p1 = r.pages[0]!.pdfLength, p2 = r.pages[1]!.pdfLength;
    // Latin Modern OpenType (CFF): on page 1, the CFF table whole; /W covers every glyph.
    const lm = byName('LMRoman10-Regular')!;
    expect(lm.offset).toBeLessThan(p1);
    expect(objectAt(r, lm.num)).toContain('/Subtype /Type0');
    expect(r.text).toMatch(/\/Subtype \/CIDFontType0C/);
    const cid = fontObjs.find((o) => /\/Subtype \/CIDFontType0\b/.test(objectAt(r, o.num)) && objectAt(r, o.num).includes('LMRoman10-Regular'))!;
    const w = Number(/\/W (\d+) 0 R/.exec(objectAt(r, cid.num))![1]);
    const widths = objectAt(r, w).replace(/^\d+ 0 obj/, '').match(/-?\d+(\.\d+)?/g)!.length;
    expect(widths).toBeGreaterThan(400); // every glyph, not the thirty or so the page uses
    // Computer Modern math: Type 1 with a built-in encoding, a ToUnicode map, every character.
    const cmmi = byName('CMMI10')!;
    expect(cmmi.offset).toBeLessThan(p1);
    expect(objectAt(r, cmmi.num)).toMatch(/\/FirstChar 0\n?\s*\/LastChar 127/);
    // The italic is first used on page 2; Classico first in the form page 2 ships, written with it.
    const it = byName('LMRoman10-Italic')!;
    expect(it.offset).toBeGreaterThan(p1);
    expect(it.offset).toBeLessThan(p2);
    const classico = byName('URWClassico-Regular')!;
    expect(classico.offset).toBeGreaterThan(p1);
    expect(classico.offset).toBeLessThan(p2);
    expect(r.text).toMatch(/\/Subtype \/CIDFontType2\b/);
    expect(r.text).toMatch(/\/FontFile2 \d+ 0 R/);
  });

  test('is off without the mode bit: no hooks, the document\'s compression honoured', () => {
    const r = ordinary;
    expect(r.history).toBe(preview.history);
    expect(r.objects).toEqual([]);
    expect(r.pages).toEqual([]);
    expect(r.dests).toEqual([]);
    expect(r.text).toContain('/FlateDecode');
    expect(r.text).toContain('/ObjStm');
  });
});
