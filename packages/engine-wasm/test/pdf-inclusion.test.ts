/**
 * PDF image inclusion (handover/engine-pdf-inclusion.md, docs/04-engine-abi.md §9, patch 0014):
 * pdfTeX's own pdftoepdf.cc and TeX Live's xpdf, in place of mp-tikz-wasm's stub.
 *
 * The figures are corpus/pdf-figures' (made by native tools: corpus/lib/pdf-figures/make.sh) and
 * fixtures/pdf/enc-*.pdf (a red rule by pdfLaTeX, encrypted by qpdf 12 with `--static-id
 * --encrypt [userpw|""] ownerpw 256 [--print=none]`). The reference for a run broken by a
 * checkpoint is the same engine's uninterrupted run (the stock tex.wasm cannot include a PDF).
 *
 *  1. every kind of file: PDF 1.3, 1.5 with object and cross-reference streams, 1.7 with Type 1C
 *     fonts, matplotlib's Type 3, 2.0 (newer than allowed: pdfTeX's warning), a page of many, the
 *     crop box and the media box; the log as native pdfTeX writes it;
 *  2. \pdfinclusioncopyfonts, \pdfminorversion, \pdfinclusionerrorlevel;
 *  3. files pdfTeX cannot use: its own words on the terminal, and the job ends (the session makes
 *     the diagnostic: packages/core/src/host/terminal.ts); a damaged one it repairs;
 *  4. preview mode: every object a page needs exists when the page hook runs (fonts the figure
 *     shares with the text, which pdfTeX would write at the end, included); a figure placed on
 *     two pages is written once;
 *  5. checkpoints taken while an included PDF is open (after \includegraphics read it, before the
 *     shipout that copies it), restored in place, into a fresh instance, and after an edit of the
 *     next line: the run goes on as a clean run does, byte for byte.
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, test } from 'vitest';
import type { PageInfo } from '@texforge/protocol';
import type { DirFs, Engine } from '../src/index.ts';
import { TF_MODE_DEFAULT, TfMode } from '../src/index.ts';
import { ObjectStore } from '../../core/src/objects/index.ts';
import { type Files, FIXTURES, ROOT, checkpoint, digest, haveEngine, haveReference, latexArgs, newEngine, newFs, outputsOf, restore, runToEnd, runToPage } from './helpers.ts';

const PREVIEW = TF_MODE_DEFAULT | TfMode.PREVIEW;
const FIGURES = path.join(ROOT, 'corpus/pdf-figures/figures');
const fig = (name: string) => new Uint8Array(fs.readFileSync(path.join(FIGURES, name)));
const pdfFixture = (name: string) => new Uint8Array(fs.readFileSync(path.join(FIXTURES, 'pdf', name)));
const latin1 = (b: Uint8Array) => Buffer.from(b).toString('latin1');

/** The figures, at the top of the job's folder. */
function figures(): Files {
  return {
    'plot13.pdf': fig('plot13.pdf'),
    'flow15.pdf': fig('flow15.pdf'),
    'bars17.pdf': fig('bars17.pdf'),
    'curve.pdf': fig('curve.pdf'),
    'pages.pdf': fig('pages.pdf'),
    'inner20.pdf': fig('sub/inner20.pdf'),
    'field.png': fig('field.png'),
    'photo.jpg': fig('photo.jpg'),
  };
}

const doc = (body: string, preamble = '') => String.raw`\documentclass{article}
\usepackage{graphicx}
` + preamble + String.raw`\begin{document}
` + body + String.raw`
\end{document}
`;

interface Run {
  history: number;
  status: 'end' | 'exit';
  pdf: Uint8Array | undefined;
  log: string;
  terminal: string;
  objects: number[];
  pages: Array<{ index: number; missing: number[]; own: number[]; needs: number[] }>;
  store: ObjectStore;
  dfs: DirFs;
  engine: Engine;
}

async function run(files: Files, mode = TF_MODE_DEFAULT): Promise<Run> {
  const dfs = newFs(files);
  const objects: number[] = [];
  const pages: Run['pages'] = [];
  const store = new ObjectStore({ read: () => dfs.written('/p/doc.pdf') ?? new Uint8Array(0) });
  const e = await newEngine(dfs, {
    mode,
    events: {
      pdfObject: (n, k, o) => {
        objects.push(n);
        store.pdfObject(n, k, o);
      },
      page: (i, p, q, info: PageInfo) => {
        store.page(i, p, q, info);
        const m = store.pageMessage(i);
        const out = m.output.kind === 'pdf-objects' ? m.output : null;
        pages.push({ index: i, missing: [...store.storedPage(i)!.missing], own: out ? out.own.map((x) => x.num) : [], needs: out ? [...out.needs] : [] });
      },
    },
  });
  e.boot(latexArgs());
  let status: Run['status'] = 'end';
  let history = -1;
  try {
    runToEnd(e);
    history = e.finish();
  } catch (err) {
    if (!/exit/i.test(String(err))) throw err;
    status = 'exit';
  }
  const pdf = dfs.written('/p/doc.pdf');
  const log = dfs.written('/p/doc.log');
  return { history, status, pdf, log: log ? latin1(log) : '', terminal: e.terminal.join('\n'), objects, pages, store, dfs, engine: e };
}

/** Output a test can read: no compressed streams, no object streams. */
const NOOBJSTM = '\\pdfcompresslevel=0 \\pdfobjcompresslevel=0\n';

/** The subset-tagged font names in a PDF (ABCDEF+CMR10): fonts copied from where they were made. */
const subsetTags = (p: Uint8Array) => new Set([...latin1(p).matchAll(/\/FontName \/([A-Z]{6}\+[A-Za-z0-9-]+)/g)].map((m) => m[1]!));

/** The log with TeX's line breaking at 79 columns undone, for messages that span lines. */
const unwrapped = (log: string) => log.split('\n').map((l) => (l.length === 79 ? l : l + '\n')).join('');

describe.skipIf(!haveEngine || !haveReference)('PDF image inclusion', () => {
  test('every kind of file: 1.3, 1.5 with object streams, 1.7 Type 1C, Type 3, 2.0, a page of many; PNG and JPEG', { timeout: 120_000 }, async () => {
    const r = await run({
      ...figures(),
      'doc.tex': doc(String.raw`\includegraphics[width=5cm]{plot13}
\includegraphics[width=5cm]{flow15}
\includegraphics[width=5cm]{bars17}

\includegraphics[width=5cm]{curve}
\includegraphics[page=2,width=3cm]{pages}
\includegraphics[page=3,pagebox=mediabox,width=3cm]{pages}
\includegraphics[width=3cm]{inner20}

\includegraphics[width=3cm]{field.png}
\includegraphics[width=3cm]{photo.jpg}`, NOOBJSTM),
    });
    expect(r.status).toBe('end');
    expect(r.history).toBeLessThan(2);   // 1: box warnings (begin_diagnostic), as natively
    const log = unwrapped(r.log);
    for (const f of ['plot13', 'flow15', 'bars17', 'curve', 'pages', 'inner20']) expect(log).toContain(`<./${f}.pdf>`);
    expect(log).toContain('<./field.png> <./photo.jpg>');
    // As native pdfTeX words it (the program name is argv[0], /bin/pdftex here, pdflatex natively).
    expect(log).toContain('pdfTeX warning: /bin/pdftex (file ./inner20.pdf): PDF inclusion: found PDF version <2.0>, but at most version <1.7> allowed');
    expect(log).toMatch(/Output written on doc\.pdf \(1 page/);
    const pdf = latin1(r.pdf!);
    // One form XObject per PDF placed (pages.pdf twice: two pages of it), each with the box asked for.
    const forms = [...pdf.matchAll(/\/Subtype \/Form[^]*?\/BBox \[([^\]]*)\]/g)].map((m) => m[1]!.trim().split(/\s+/).map(Number));
    expect(forms.length).toBeGreaterThanOrEqual(7);
    // pages.pdf page 2: crop box [20 15 150 100]; page 3, mediabox: 6 cm by 4 cm (170.08 x 113.39 bp).
    expect(forms.some((b) => b.join(' ') === '20 15 150 100')).toBe(true);
    expect(forms.some((b) => b[0] === 0 && b[1] === 0 && Math.abs(b[2]! - 170.079) < 0.01 && Math.abs(b[3]! - 113.386) < 0.01)).toBe(true);
    // The figures' Computer Modern fonts are replaced by the tree's (pdfTeX's default): the log
    // lists the font files embedded from the tree.
    for (const f of ['cmmi10', 'cmss10', 'cmbx10', 'cmti10', 'cmr17', 'cmr9', 'cmr5']) expect(log).toContain(`/fonts/type1/${f}.pfb>`);
  });

  test('\\pdfinclusioncopyfonts=1 copies the figure\'s fonts; \\pdfminorversion and \\pdfinclusionerrorlevel as natively', { timeout: 120_000 }, async () => {
    // No page number: the only fonts are the figure's.
    const replaced = await run({ ...figures(), 'doc.tex': doc(String.raw`\thispagestyle{empty}\includegraphics{plot13}`, NOOBJSTM) });
    const copied = await run({ ...figures(), 'doc.tex': doc(String.raw`\thispagestyle{empty}\includegraphics{plot13}`, NOOBJSTM + String.raw`\pdfinclusioncopyfonts=1
`) });
    expect(replaced.history).toBeLessThan(2);
    expect(copied.history).toBeLessThan(2);
    // Replaced: no font file of the figure's is copied, the tree's are embedded (the log lists them).
    expect(unwrapped(replaced.log)).toMatch(/cmmi10\.pfb>.*cmr10\.pfb>/);
    expect(copied.log).not.toMatch(/\.pfb/);
    // Uncompressed output: a font program pdfTeX writes from the tree shows its clear-text header;
    // one copied from the figure keeps the figure's compression. (Subset tags cannot tell them
    // apart: pdfTeX derives a tag from the glyphs used, and made the figure from the same font.)
    expect(latin1(replaced.pdf!)).toContain('%!PS-AdobeFont-1.0: CMMI10');
    expect(latin1(copied.pdf!)).not.toContain('%!PS-AdobeFont-1.0: CMMI10');
    expect([...subsetTags(copied.pdf!)].sort()).toEqual([...subsetTags(fig('plot13.pdf'))].sort());

    // \pdfminorversion=4 and a PDF 1.5 file: the warning; -1 silences it; 1 makes it an error.
    const v = (pre: string) => run({ ...figures(), 'doc.tex': doc(String.raw`\includegraphics{flow15}`, pre) });
    const warn = await v(String.raw`\pdfminorversion=4
`);
    expect(unwrapped(warn.log)).toContain('pdfTeX warning: /bin/pdftex (file ./flow15.pdf): PDF inclusion: found PDF version <1.5>, but at most version <1.4> allowed');
    expect(warn.history).toBeLessThan(2);
    const quiet = await v(String.raw`\pdfminorversion=4 \pdfinclusionerrorlevel=-1
`);
    expect(quiet.log).not.toContain('PDF inclusion: found PDF version');
    const fail = await v(String.raw`\pdfminorversion=4 \pdfinclusionerrorlevel=1
`);
    expect(fail.status).toBe('exit');
    // On the terminal (the log's end is never written: the engine exits with its buffer unflushed).
    expect(unwrapped(fail.terminal)).toContain('!pdfTeX error: /bin/pdftex (file ./flow15.pdf): PDF inclusion: found PDF version <1.5>, but at most version <1.4> allowed');
  });

  test('files pdfTeX cannot use: its own words, then the job ends; a damaged cross-reference table it repairs', { timeout: 120_000 }, async () => {
    const plot = fig('plot13.pdf');
    const text = latin1(plot);
    const badXref = Buffer.concat([plot.subarray(0, text.lastIndexOf('startxref')), Buffer.from('startxref\n123\n%%EOF\n')]);
    const cases: Array<[string, Uint8Array, RegExp | null]> = [
      ['enc-password.pdf', pdfFixture('enc-password.pdf'), /xpdf: reading PDF image failed/],
      ['enc-noprint.pdf', pdfFixture('enc-noprint.pdf'), /xpdf: reading PDF image failed/],
      ['truncated.pdf', plot.subarray(0, 9000), /xpdf: reading PDF image failed/],
      ['garbage.pdf', new Uint8Array(Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(2048, 0x41), Buffer.from('\n%%EOF\n')])), /xpdf: reading PDF image failed/],
      ['enc-open.pdf', pdfFixture('enc-open.pdf'), null],
      ['bad-xref.pdf', new Uint8Array(badXref), null],
    ];
    for (const [name, bytes, error] of cases) {
      const r = await run({ [name]: bytes, 'doc.tex': doc(`Text.\n\n\\includegraphics{${name.replace(/\.pdf$/, '')}}`) });
      if (error) {
        expect(r.status, name).toBe('exit');
        const t = unwrapped(r.terminal);
        expect(t, name).toContain(`!pdfTeX error: /bin/pdftex (file ./${name}): `);
        expect(t, name).toMatch(error);
        expect(t, name).toContain('==> Fatal error occurred, no output PDF file produced!');
        // As natively: the PDF begun is removed.
        expect(r.dfs.written('/p/doc.pdf'), name).toBeUndefined();
      } else {
        expect(r.status, name).toBe('end');
        expect(r.history, name).toBeLessThan(2);
        expect(r.log, name).toContain(`<./${name}>`);
      }
    }
    // A page that is not there, as natively.
    const r = await run({ 'pages.pdf': fig('pages.pdf'), 'doc.tex': doc(String.raw`\includegraphics[page=5]{pages}`) });
    expect(r.status).toBe('exit');
    expect(unwrapped(r.terminal)).toContain('!pdfTeX error: /bin/pdftex (file ./pages.pdf): PDF inclusion: required page does not exist <3>');
  });

  test('preview mode: nothing a page needs is missing when it ships; a figure on two pages is written once', { timeout: 120_000 }, async () => {
    // Text in Computer Modern first (0010 writes cmr10 whole with page 1), then figures whose fonts
    // pdfTeX replaces by the same font files (the descriptor is shared; the figure needs a font
    // name object of its own), and fonts first met in a figure (cmmi10, cmss10, cmbx10, cmr17).
    const body = String.raw`Some text, $x$ and \textbf{bold}.
\newpage
\includegraphics[width=5cm]{plot13}
\includegraphics[width=5cm]{flow15}
\includegraphics[width=5cm]{bars17}
\includegraphics[width=5cm]{curve}
\includegraphics[page=1,width=3cm]{pages}
\includegraphics[width=3cm]{inner20}
\includegraphics[width=3cm]{field.png}
\newpage
Again: \includegraphics[width=5cm]{plot13} \includegraphics[width=3cm]{field.png}`;
    const files = { ...figures(), 'doc.tex': doc(body) };
    const p = await run(files, PREVIEW);
    expect(p.history).toBeLessThan(2);
    expect(p.pages).toHaveLength(3);
    for (const pg of p.pages) expect(pg.missing, `page ${pg.index + 1}`).toEqual([]);
    // Every object written once.
    expect(new Set(p.objects).size).toBe(p.objects.length);
    // plot13.pdf and field.png on page 3 are page 2's XObjects (pdftex.def places a file it has
    // placed before by the same \pdfximage, as natively): page 3 needs them, writes none of its own.
    const xobjects = (ns: number[]) => ns.filter((n) => /\/Subtype \/(Form|Image)/.test(latin1(p.store.object(n)?.bytes ?? new Uint8Array(0))));
    const page2 = [...p.pages[1]!.own, ...p.pages[1]!.needs];
    expect(xobjects(p.pages[2]!.own)).toEqual([]);
    expect(xobjects(p.pages[2]!.needs).length).toBeGreaterThanOrEqual(2);
    expect(xobjects(p.pages[2]!.needs).every((n) => page2.includes(n))).toBe(true);
    // The ordinary run of the same files: the same pages.
    const o = await run(files);
    expect(o.history).toBeLessThan(2);
    expect(o.log).toMatch(/Output written on doc\.pdf \(3 pages/);
    expect(p.log).toMatch(/Output written on doc\.pdf \(3 pages/);
  });

  // ---------------------------------------------------------------- checkpoints

  const CP_BODY = String.raw`First page text.
\newpage
Second page, before the figure.
\includegraphics[width=4cm]{plot13}
After the figure, on the same page.
More text on the second page.
\newpage
Third page \includegraphics[width=3cm]{plot13} again, and \includegraphics[page=2,width=3cm]{pages}.
\includegraphics[width=3cm]{flow15}`;
  /** The line after the \includegraphics on page 2 ("After the figure..."), 1-based in doc.tex. */
  const AFTER = doc(CP_BODY).split('\n').findIndex((l) => l.startsWith('After the figure')) + 1;

  /** Run with watch on until the boundary before line `n` of /p/doc.tex. */
  function runToLine(e: Engine, dfs: DirFs, n: number): void {
    e.ctl.watch = 1;
    for (;;) {
      const r = e.run(1 << 20);
      e.ctl.event = 0;
      if (r === 'end') throw new Error(`no boundary before line ${n}`);
      if (e.ctl.reason === 'line' && dfs.pathOf(e.ctl.lineHandle) === '/p/doc.tex' && e.ctl.lineNumber === n) break;
    }
    e.ctl.watch = 0;
  }
  /** The handles open on `file` (DirFs hands them out in order from 1). */
  const openOn = (dfs: DirFs, file: string) => Array.from({ length: 200 }, (_, h) => h).filter((h) => dfs.pathOf(h) === file);

  for (const [label, mode] of [['ordinary', TF_MODE_DEFAULT], ['preview', PREVIEW]] as const) {
    test(`${label}: a checkpoint while plot13.pdf is open, restored in place and into a fresh instance, goes on as a clean run`, { timeout: 180_000 }, async () => {
      const files = { ...figures(), 'doc.tex': doc(CP_BODY) };
      const clean = await run(files, mode);
      expect(clean.history).toBeLessThan(2);
      const ref = digest(outputsOf(clean.dfs));

      const dfs = newFs(files);
      const e = await newEngine(dfs, { mode });
      e.boot(latexArgs());
      runToLine(e, dfs, AFTER);
      expect(e.ctl.pages).toBe(1);
      // xpdf holds the figure open (the PdfDocument lives until the shipout that copies the page).
      expect(openOn(dfs, '/p/plot13.pdf')).toHaveLength(1);
      const cp = checkpoint(e, dfs);
      // On to the end (the figure copied, its document closed), then back.
      runToEnd(e);
      expect(e.finish()).toBe(clean.history);
      expect(openOn(dfs, '/p/plot13.pdf')).toHaveLength(0);
      restore(e, dfs, cp);
      expect(openOn(dfs, '/p/plot13.pdf')).toHaveLength(1);
      runToEnd(e);
      expect(e.finish()).toBe(clean.history);
      expect(digest(outputsOf(dfs))).toEqual(ref);

      // The same checkpoint in an instance on which main was never called.
      const dfs2 = newFs(files);
      dfs2.rollback(cp.fs);
      const e2 = await newEngine(dfs2, { mode });
      restore(e2, dfs2, cp);
      expect(e2.ctl.pages).toBe(1);
      runToEnd(e2);
      expect(e2.finish()).toBe(clean.history);
      expect(digest(outputsOf(dfs2))).toEqual(ref);
    });
  }

  test('a checkpoint after page 2 (plot13.pdf copied and closed, read again on page 3), rolled back from the end', { timeout: 120_000 }, async () => {
    const files = { ...figures(), 'doc.tex': doc(CP_BODY) };
    const clean = await run(files, PREVIEW);
    const dfs = newFs(files);
    const e = await newEngine(dfs, { mode: PREVIEW });
    e.boot(latexArgs());
    expect(runToPage(e, 2)).toBe('yield');
    const cp = checkpoint(e, dfs);
    runToEnd(e);
    restore(e, dfs, cp);
    runToEnd(e);
    expect(e.finish()).toBe(clean.history);
    expect(digest(outputsOf(dfs))).toEqual(digest(outputsOf(clean.dfs)));
  });

  test('the checkpoint before the line after the figure is valid for an edit of that line', { timeout: 120_000 }, async () => {
    const files = { ...figures(), 'doc.tex': doc(CP_BODY) };
    const dfs = newFs(files);
    const e = await newEngine(dfs);
    e.boot(latexArgs());
    runToLine(e, dfs, AFTER);
    const cp = checkpoint(e, dfs);
    runToEnd(e);   // the original continuation, then thrown away

    const lines = (files['doc.tex'] as string).split('\n');
    const at = lines.findIndex((l) => l.startsWith('After the figure'));
    expect(at).toBeGreaterThan(0);
    lines[at] = 'An edited line, long enough to fill the rest of the page \\rule{1pt}{15cm} and push the third page on, with \\includegraphics[width=2cm]{curve} too.';
    const edited = { ...files, 'doc.tex': lines.join('\n') };
    const clean = await run(edited);
    dfs.setFile('/p/doc.tex', edited['doc.tex']);
    restore(e, dfs, cp);
    runToEnd(e);
    expect(e.finish()).toBe(clean.history);
    expect(digest(outputsOf(dfs))).toEqual(digest(outputsOf(clean.dfs)));
    expect(clean.log).toContain('<./curve.pdf>');
  });
});
