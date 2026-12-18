/**
 * Patch 0020 (docs/04-engine-abi.md §7.10): pdfTeX in preview mode hands the host each page it
 * ships as DVI (events.dviPage), the preamble with the first.
 *
 * 1. The DVI file is unchanged: mode 0, every hook on but preview, and preview, against
 *    mp-tikz-wasm's stock tex.wasm (and, with TF_BASELINE_ENGINE_DIR, against another tfpdftex
 *    build, such as the one before the patch).
 * 2. Page by page: the preamble and the pages handed over are the final DVI file cut at its bops,
 *    on documents with several fonts, dvips's specials (header=, !, literal PostScript, PSTricks),
 *    colour across a page break, pages larger than dvi_buf, empty pages, and \shipout from an
 *    output routine, outside one, and from build_page with no output routine (several pages
 *    between two quiescent points).
 * 3. Each font is defined before its first use, in the first page that uses it, and only there.
 * 4. With -synctex=-1 the page's SyncTeX sheet is complete when the page is handed over: the
 *    core's SyncSplitter splits it there, as it splits the whole file.
 * 5. A checkpoint restored mid-document gives the same pages and bytes as a clean run.
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, test } from 'vitest';
import { SyncSplitter, splitWholeSynctex, type SyncPage } from '../../core/src/sync/synctex.ts';
import { Engine, TF_MODE_DEFAULT, TfMode, defaultEngineDir } from '../src/index.ts';
import {
  type Files,
  type Outputs,
  checkpoint,
  digest,
  haveEngine,
  haveReference,
  newEngine,
  newFs,
  outputsOf,
  restore,
  runStock,
  runToEnd,
  runToPage,
} from './helpers.ts';

const PREVIEW = TF_MODE_DEFAULT | TfMode.PREVIEW;
const BASELINE = process.env.TF_BASELINE_ENGINE_DIR;

/** LaTeX to DVI, with SyncTeX on as the session runs it. */
function dviArgs(sync = true): string[] {
  return ['-fmt=latex', '-interaction=nonstopmode', '-no-parse-first-line', '-output-format=dvi', ...(sync ? ['-synctex=-1'] : []), '-jobname=doc', 'doc.tex'];
}

// ---------------------------------------------------------------- the documents

const PARA =
  'The quick brown fox jumps over the lazy dog, while the philosopher considers whether a paragraph, once broken into lines, can ever truly be said to be the same paragraph again. ';
const para = (n: number) => PARA.repeat(n) + '\n\n';
/** A literal PostScript special of about `n` bytes, on lines of 70 or so. */
const bigSpecial = (n: number) => `\\special{" ${'0 0 moveto 1 1 rlineto\n'.repeat(Math.ceil(n / 22))}}`;

const DOCS: Record<string, string> = {
  fonts: String.raw`\documentclass{article}
\begin{document}
Roman only on the first page. ${para(12)}
\newpage
Then \textbf{bold} and \textit{italic} on the second. ${para(4)}
\newpage
\texttt{Typewriter}, $x^2 + \int_0^1 f(x)\,dx = \sum_{n} a_n$, {\Large large} and {\small small}.
\section{A section}
${para(3)}
\end{document}
`,
  specials: String.raw`\documentclass{article}
\usepackage{pstricks}
\special{header=tf-first.pro}
\special{!/tfdefined 1 def}
\special{papersize=210mm,297mm}
\begin{document}
Literal PostScript\special{" newpath 0 0 moveto 20 20 lineto stroke} and
\special{ps: gsave 0 setgray grestore} specials.

\begin{pspicture}(0,0)(3,3)\psline[linecolor=red](0,0)(3,3)\pscircle(1.5,1.5){1}\psframe(0,0)(3,3)\end{pspicture}
\newpage
\special{header=tf-second.pro}\special{!/tfsecond 2 def}
Page two. \begin{pspicture}(0,0)(2,2)\psdots(1,1)(0.5,0.5)\pspolygon(0,0)(2,0)(1,2)\end{pspicture}
\end{document}
`,
  colour: String.raw`\documentclass{article}
\usepackage{color}
\begin{document}
Black first. \color{red}${para(20)}Still red, \textcolor{blue}{blue inside red}, and red again.
\pagecolor{yellow}\color{green} Green to the end. ${para(14)}
\end{document}
`,
  big: String.raw`\documentclass{article}
\begin{document}
Before. ${bigSpecial(70000)} After.
\newpage
{\tiny ${para(50)}}
\newpage
${bigSpecial(9000)}${bigSpecial(9000)}${bigSpecial(9000)} Three in a row.
\newpage
Small page after the big ones.
\end{document}
`,
  empty: String.raw`\documentclass{article}
\pagestyle{empty}
\begin{document}
\shipout\hbox{}
Text on a page of its own.
\newpage
\null\newpage
\shipout\vbox{}
\shipout\hbox{}
Last.
\end{document}
`,
  output: String.raw`\documentclass{article}
\begin{document}
LaTeX's own output routine first. ${para(10)}
\clearpage
\begingroup
\output={\shipout\box255}
A plain output routine. ${para(2)}\par\penalty-10000
\endgroup
\begingroup
\output={}\vsize=60pt
No output routine: TeX ships each page itself. ${para(8)}\par\penalty-10000
\endgroup
\clearpage
\shipout\vbox{\hbox{Shipped from the main vertical list.}}
The end.
\end{document}
`,
};

// ---------------------------------------------------------------- DVI

const BOP = 139, EOP = 140, POST = 248, POST_POST = 249;

/** Where each page's bop is, and the postamble, from the back-pointers. */
function dviLayout(dvi: Uint8Array): { bops: number[]; post: number } {
  let q = dvi.length - 1;
  while (dvi[q] === 223) q--;
  const be32 = (at: number) => new DataView(dvi.buffer, dvi.byteOffset).getInt32(at);
  expect(dvi[q - 5]).toBe(POST_POST);
  const post = be32(q - 4);
  expect(dvi[post]).toBe(POST);
  const bops: number[] = [];
  for (let p = be32(post + 1); p >= 0; p = be32(p + 41)) {
    expect(dvi[p]).toBe(BOP);
    bops.unshift(p);
  }
  return { bops, post };
}

/** The DVI commands of a page, as [opcode, offset, length]. */
function commands(b: Uint8Array): Array<[number, number, number]> {
  const out: Array<[number, number, number]> = [];
  const u = (at: number, k: number) => {
    let v = 0;
    for (let i = 0; i < k; i++) v = v * 256 + b[at + i]!;
    return v;
  };
  for (let at = 0; at < b.length; ) {
    const op = b[at]!;
    let len: number;
    if (op <= 127 || op === 138 || op === EOP || op === 141 || op === 142 || (op >= 171 && op <= 234)) len = 1;
    else if (op <= 131) len = 1 + (op - 127);
    else if (op === 132 || op === 137) len = 9;
    else if (op <= 136) len = 1 + (op - 132);
    else if (op === BOP) len = 45;
    else if (op >= 143 && op <= 146) len = 1 + (op - 142);
    else if (op >= 147 && op <= 151) len = 1 + (op - 147);
    else if (op >= 152 && op <= 156) len = 1 + (op - 152);
    else if (op >= 157 && op <= 160) len = 1 + (op - 156);
    else if (op >= 161 && op <= 165) len = 1 + (op - 161);
    else if (op >= 166 && op <= 170) len = 1 + (op - 166);
    else if (op >= 235 && op <= 238) len = 1 + (op - 234);
    else if (op >= 239 && op <= 242) len = 1 + (op - 238) + u(at + 1, op - 238);
    else if (op >= 243 && op <= 246) len = 1 + (op - 242) + 14 + b[at + (op - 242) + 13]! + b[at + (op - 242) + 14]!;
    else throw new Error(`DVI: command ${op} at ${at}`);
    out.push([op, at, len]);
    at += len;
  }
  return out;
}

/** Font numbers defined and selected in a page, in order: ['def', k] and ['use', k]. */
function fontEvents(page: Uint8Array): Array<['def' | 'use', number]> {
  const ev: Array<['def' | 'use', number]> = [];
  const u = (at: number, k: number) => {
    let v = 0;
    for (let i = 0; i < k; i++) v = v * 256 + page[at + i]!;
    return v;
  };
  for (const [op, at] of commands(page)) {
    if (op >= 171 && op <= 234) ev.push(['use', op - 171]);
    else if (op >= 235 && op <= 238) ev.push(['use', u(at + 1, op - 234)]);
    else if (op >= 243 && op <= 246) ev.push(['def', u(at + 1, op - 242)]);
  }
  return ev;
}

const cat = (parts: Uint8Array[]) => Buffer.concat(parts.map((p) => Buffer.from(p.buffer, p.byteOffset, p.byteLength)));
const same = (a: Uint8Array | undefined, b: Uint8Array | undefined) => !!a && !!b && Buffer.compare(Buffer.from(a), Buffer.from(b)) === 0;

// ---------------------------------------------------------------- runs

interface Handed {
  index: number;
  page: Uint8Array;
  preamble: Uint8Array | null;
  /** The page's SyncTeX, split at the hand-over, or the splitter's error. */
  sync: SyncPage | string;
  /** Pages handed over in the same slice before this one. */
  inSlice: number;
}

interface PreviewRun {
  status: number;
  outputs: Outputs;
  pages: Handed[];
  engine: Engine;
}

async function runPreview(files: Files, countdown = 2048): Promise<PreviewRun> {
  const dfs = newFs(files);
  const sync = new SyncSplitter({ read: () => dfs.written('/p/doc.synctex(busy)') ?? new Uint8Array(0) });
  const pages: Handed[] = [];
  let inSlice = 0;
  const e = await newEngine(dfs, {
    mode: PREVIEW,
    events: {
      dviPage: (index, page, preamble) => {
        let s: SyncPage | string;
        try {
          s = sync.page(index);
        } catch (err) {
          s = (err as Error).message;
        }
        pages.push({ index, page, preamble, sync: s, inSlice: inSlice++ });
      },
    },
  });
  e.boot(dviArgs());
  for (;;) {
    inSlice = 0;
    const r = e.run(countdown);
    e.ctl.event = 0;
    if (r === 'end') break;
  }
  const status = e.finish();
  return { status, outputs: outputsOf(dfs), pages, engine: e };
}

async function runMode(files: Files, mode: number, args: string[], engineDir?: string): Promise<{ status: number; outputs: Outputs }> {
  const dfs = newFs(files);
  const e = await newEngine(dfs, { mode, ...(engineDir ? { engineDir } : {}) });
  if (!(mode & TfMode.SLICED)) return { status: e.runWhole(args), outputs: outputsOf(dfs) };
  e.boot(args);
  runToEnd(e, 2048);
  return { status: e.finish(), outputs: outputsOf(dfs) };
}

// ---------------------------------------------------------------- the gates

describe.skipIf(!haveEngine || !haveReference)('0020: DVI pages for the preview', () => {
  test('the build hands DVI pages over', async () => {
    const e = await newEngine(newFs({}));
    expect(e.hasDviPages).toBe(true);
  });

  for (const [name, doc] of Object.entries(DOCS)) {
    test(`${name}: the DVI is unchanged, and the pages handed over are the DVI cut at its bops`, { timeout: 180_000 }, async () => {
      const files = { 'doc.tex': doc };

      // 1. Stock DVI unchanged, in every mode.
      const ref = await runStock(files, dviArgs(false));
      expect(ref.status).toBe(0);
      const dvi = ref.outputs.get('doc.dvi')!;
      expect(dvi.length).toBeGreaterThan(0);
      const whole = await runMode(files, 0, dviArgs(false));
      expect(digest(whole.outputs)).toEqual(digest(ref.outputs));
      const sliced = await runMode(files, TF_MODE_DEFAULT, dviArgs(false));
      expect(digest(sliced.outputs)).toEqual(digest(ref.outputs));
      if (BASELINE) {
        const before = await runMode(files, 0, dviArgs(false), BASELINE);
        expect(digest(before.outputs)).toEqual(digest(ref.outputs));
      }
      // With SyncTeX: preview mode writes what the other modes write (the DVI, SyncTeX, the log).
      const plain = await runMode(files, TF_MODE_DEFAULT, dviArgs());
      const p = await runPreview(files);
      expect(p.status).toBe(0);
      expect(digest(p.outputs)).toEqual(digest(plain.outputs));
      expect(same(p.outputs.get('doc.dvi'), dvi)).toBe(true);

      // 2. Page by page: the preamble with the first page only, then the file cut at its bops.
      const { bops, post } = dviLayout(dvi);
      expect(p.pages.map((h) => h.index)).toEqual(bops.map((_, i) => i));
      expect(p.pages.map((h) => h.preamble !== null)).toEqual(bops.map((_, i) => i === 0));
      expect(same(p.pages[0]!.preamble!, dvi.subarray(0, bops[0]))).toBe(true);
      for (let i = 0; i < bops.length; i++) {
        const page = p.pages[i]!.page;
        expect(page[0]).toBe(BOP);
        expect(page[page.length - 1]).toBe(EOP);
        expect(same(page, dvi.subarray(bops[i], i + 1 < bops.length ? bops[i + 1] : post)), `page ${i}`).toBe(true);
      }
      expect(same(cat([p.pages[0]!.preamble!, ...p.pages.map((h) => h.page)]), dvi.subarray(0, post))).toBe(true);

      // 3. Fonts: defined once, in the first page that uses them, before the first use.
      const defined = new Set<number>();
      for (const h of p.pages) {
        const ev = fontEvents(h.page);
        const here = new Set<number>();
        for (const [what, k] of ev) {
          if (what === 'def') {
            expect(defined.has(k) || here.has(k), `font ${k} defined again on page ${h.index}`).toBe(false);
            here.add(k);
          } else expect(defined.has(k) || here.has(k), `font ${k} used on page ${h.index} before its definition`).toBe(true);
        }
        for (const k of here) expect(ev.some(([w, f]) => w === 'use' && f === k), `font ${k} defined on page ${h.index} but not used there`).toBe(true);
        for (const k of here) defined.add(k);
      }
      expect(defined.size).toBeGreaterThan(0);

      // 4. SyncTeX: each page's sheet was complete at its hand-over, and splits as the whole file does.
      const errors = p.pages.filter((h) => typeof h.sync === 'string').map((h) => `${h.index}: ${h.sync}`);
      expect(errors).toEqual([]);
      const synctex = p.outputs.get('doc.synctex')!;
      expect(synctex.length).toBeGreaterThan(0);
      const wholeSplit = splitWholeSynctex(synctex);
      expect(wholeSplit.length).toBe(bops.length);
      p.pages.forEach((h, i) => {
        const s = h.sync as SyncPage;
        expect(s.files).toEqual(wholeSplit[i]!.files);
        expect(Buffer.from(s.records.buffer).equals(Buffer.from(wholeSplit[i]!.records.buffer)), `sync page ${i}`).toBe(true);
      });

      // What each document is there for.
      if (name === 'big') expect(p.pages.some((h) => h.page.length > 2 * 16384)).toBe(true);
      if (name === 'empty') expect(p.pages.some((h) => h.page.length === 45 + 1)).toBe(true);
      if (name === 'output') expect(Math.max(...p.pages.map((h) => h.inSlice))).toBeGreaterThan(0);
      if (name === 'specials') {
        const text = Buffer.from(dvi).toString('latin1');
        for (const s of ['header=tf-first.pro', 'header=tf-second.pro', '!/tfsecond', '" newpath', 'ps: gsave', 'pstricks.pro']) expect(text).toContain(s);
      }
      if (name === 'colour') {
        // The page colour is a background special.
        const text = (h: Handed) => Buffer.from(h.page).toString('latin1');
        // Red is pushed on page 1 and still in force on page 2 (dvips keeps the stack across pages).
        expect(text(p.pages[0]!)).toContain('color push rgb 1 0 0');
        expect(text(p.pages[1]!)).not.toContain('color push rgb 1 0 0');
        expect(text(p.pages[1]!)).toContain('color push rgb 0 0 1');
        expect(Buffer.from(dvi).toString('latin1')).toContain('background');
      }
    });
  }

  test('a checkpoint restored mid-document gives the same pages and bytes as a clean run', { timeout: 180_000 }, async () => {
    const files = { 'doc.tex': DOCS.fonts! + '' };
    files['doc.tex'] = files['doc.tex'].replace('\\end{document}', `\\newpage\n\\textsf{Sans} at the end. ${para(3)}\\end{document}`);
    const clean = await runPreview(files);
    expect(clean.pages.length).toBeGreaterThanOrEqual(4);

    const dfs = newFs(files);
    const got: Array<{ index: number; page: Uint8Array; preamble: Uint8Array | null }> = [];
    const e = await newEngine(dfs, { mode: PREVIEW, events: { dviPage: (index, page, preamble) => got.push({ index, page, preamble }) } });
    e.boot(dviArgs());
    expect(runToPage(e, 2)).toBe('yield');
    expect(got.length).toBe(2);
    const cp = checkpoint(e, dfs);
    runToEnd(e);
    expect(e.finish()).toBe(0);
    const first = { pages: got.splice(0), dvi: dfs.written('/p/doc.dvi')!, synctex: dfs.written('/p/doc.synctex')! };

    restore(e, dfs, cp);
    runToEnd(e);
    expect(e.finish()).toBe(0);
    const again = { pages: got.splice(0), dvi: dfs.written('/p/doc.dvi')!, synctex: dfs.written('/p/doc.synctex')! };

    const want = clean.pages.map(({ index, page, preamble }) => ({ index, page, preamble }));
    expect(first.pages).toEqual(want);
    expect(again.pages).toEqual(want.slice(2));
    expect(again.pages.every((h) => h.preamble === null)).toBe(true);
    for (const r of [first, again]) {
      expect(same(r.dvi, clean.outputs.get('doc.dvi'))).toBe(true);
      expect(same(r.synctex, clean.outputs.get('doc.synctex'))).toBe(true);
    }

    // From the boot checkpoint: the preamble comes again, with page 0.
    const boot = newFs(files);
    const e2 = await newEngine(boot, { mode: PREVIEW, events: { dviPage: (index, page, preamble) => got.push({ index, page, preamble }) } });
    e2.boot(dviArgs());
    const cp0 = checkpoint(e2, boot);
    runToEnd(e2);
    e2.finish();
    got.length = 0;
    restore(e2, boot, cp0);
    runToEnd(e2);
    expect(e2.finish()).toBe(0);
    expect(got).toEqual(want);
  });

  test('PDF output in preview mode hands no DVI page over', async () => {
    let n = 0;
    const dfs = newFs({ 'doc.tex': '\\documentclass{article}\\begin{document}PDF.\\end{document}\n' });
    const e = await newEngine(dfs, { mode: PREVIEW, events: { dviPage: () => void n++ } });
    e.boot(['-fmt=latex', '-interaction=nonstopmode', '-no-parse-first-line', '-output-format=pdf', '-jobname=doc', 'doc.tex']);
    runToEnd(e);
    expect(e.finish()).toBe(0);
    expect(e.ctl.pages).toBe(1);
    expect(n).toBe(0);
  });

  // The other engines' modules never import tf_dvi_page.
  test.skipIf(!fs.existsSync(path.join(defaultEngineDir(), 'tfxetex.wasm')))('a build without the hand-over refuses the event', async () => {
    await expect(Engine.create({ fs: newFs({}), kind: 'xetex', events: { dviPage: () => {} } })).rejects.toThrow(/no DVI page hand-over \(patch 0020\)/);
  });
});
