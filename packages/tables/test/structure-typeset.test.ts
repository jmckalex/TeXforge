// Real TeX for stages 5 and 8 (docs/25 §4), typeset with TeXforge's pdfTeX in an EngineHost as
// typeset.test.ts does (SyncTeX on), the packages an edit returns added to the preamble as the editor
// adds them:
//
// - made-up papers, each edit measured where it lands: a cell merged both ways across a rule spans
//   both columns and sits between the two rows' baselines, and splits back; a cell aligned right
//   ends where the column's widest cell ends; a longtable's repeated head and continued foot are on
//   the pages they should be (and gone when taken away); turned headers run upwards; a diagonal
//   corner has its row name lower left and its column name upper right; bold and small capitals are
//   set in those fonts; a cell's, a row's and a column's colour and the stripes are painted where
//   asked (pixels of the page); a note's marker is raised after its cell's text and its note is under
//   the table; in S and D columns (tabular and tabularx) the decimal markers of a table with notes are
//   within 0.5 pt of the same table without them; a caption moved below is under the table; the shapes
//   SyncTeX gives are the parse's;
// - the corpus (corpus/tables): each paper typeset after each edit, applied to every table where it
//   applies, one edit a compile: it compiles without errors, every table has the shape the parse
//   predicts, and the marker text the edit wrote is on the pages.
import fs from 'node:fs';
import path from 'node:path';
import * as mupdf from 'mupdf';
import { describe, expect, it } from 'vitest';
import { EngineHost } from '../../core/src/host/engine-host.ts';
import { findTree } from '../../core/src/host/tree.ts';
import type { TexTree } from '../../core/src/host/tree.ts';
import { MemoryDisk } from '../../core/src/vfs/disk.ts';
import {
  addNote, alignmentsAt, applyReplacements, chainEdits, columnTypesIn, foundBlock, gridOf, headerCells, insertColumns, insertRows, matchShape, mergeRange, missingPackages, moveCaption, parseSynctex, parseTable, placeOf,
  predictShape, rotateCells, rowMakersIn, setCellAlignment, setCellColour, setColumnColour, setContinuedFoot, setDiagonal, setRepeatedHead, setRowColour, setStripes, splitMerged, styleCells, tableBlock, tablesIn, tagOf, captionOf,
  removeRepeatedHead, removeFoot, LONG_TABLES, LINE_RULES,
} from '../src/index.ts';
import type { EditResult, Grid, Place, Replacement, SyncBox, SyncFile } from '../src/index.ts';
import { CORPUS } from './corpus.ts';

const NOW = 1735732800;
const papers = fs.readdirSync(CORPUS).filter((f) => f.endsWith('.tex')).sort();

let treeP: Promise<{ tree: TexTree; label: string } | null> | null = null;
function trees(): Promise<{ tree: TexTree; label: string } | null> {
  treeP ??= (async () => {
    try {
      const { resolveDistribution } = await import('../../core/src/host/distribution.ts');
      const d = await resolveDistribution({ kinds: ['latex'] });
      return { tree: d.tree, label: d.tree.label };
    } catch {
      // no TeX Live: the built-in tree
    }
    const t = findTree();
    return t ? { tree: t, label: t.label } : null;
  })();
  return treeP;
}
const haveTree = findTree() !== null || fs.existsSync('/Library/TeX/texbin') || fs.existsSync('/usr/local/texlive');

interface Char {
  c: string;
  x0: number;
  x1: number;
  /** The baseline, and the quad's top and bottom (points from the page's top left). */
  y: number;
  top: number;
  bottom: number;
  font: string;
  size: number;
}
interface Run {
  errors: string[];
  missing: string | null;
  sync: SyncFile | null;
  /** Characters by page (1-based). */
  chars: Map<number, Char[]>;
  text: string;
  pages: string[];
  pdf: Uint8Array | null;
}

const decode = (b: Uint8Array | null | undefined): string => (b ? new TextDecoder().decode(b) : '');

async function typeset(main: string): Promise<Run> {
  const t = await trees();
  if (!t) throw new Error('no TeX');
  const files: Record<string, string | Uint8Array> = { 'main.tex': main };
  for (const f of fs.readdirSync(path.join(CORPUS, 'parts'))) files[`parts/${f}`] = fs.readFileSync(path.join(CORPUS, 'parts', f));
  const h = new EngineHost({ project: new MemoryDisk(files), main: 'main.tex', now: NOW, tree: t.tree, preview: true });
  try {
    await h.boot();
    for (let k = 0; h.status === 'ready'; k++) {
      if (k % 64 === 63) await new Promise((res) => setImmediate(res));
      h.slice(4096);
    }
    const log = decode(h.vfs.overlayFile('/p/main.log'));
    const missing = /^! LaTeX Error: File `([^']+)' not found/m.exec(log)?.[1] ?? null;
    const sync = decode(h.vfs.overlayFile('/p/main.synctex') ?? h.vfs.overlayFile('/p/main.synctex(busy)'));
    const pdf = h.vfs.overlayFile('/p/main.pdf');
    const chars = new Map<number, Char[]>();
    const pages: string[] = [];
    if (pdf && h.status === 'finished') {
      const doc = mupdf.Document.openDocument(pdf.slice(), 'application/pdf');
      for (let i = 0; i < doc.countPages(); i++) {
        const list: Char[] = [];
        const st = doc.loadPage(i).toStructuredText('preserve-whitespace');
        st.walk({
          onChar(c, origin, font, size, quad) {
            const ys = [quad[1], quad[3], quad[5], quad[7]];
            list.push({ c, x0: Math.min(quad[0], quad[2], quad[4], quad[6]), x1: Math.max(quad[0], quad[2], quad[4], quad[6]), y: origin[1], top: Math.min(...ys), bottom: Math.max(...ys), font: font.getName(), size });
          },
        });
        chars.set(i + 1, list);
        pages.push(st.asText());
      }
    }
    return { errors: log.split('\n').filter((l) => l.startsWith('!')), missing, sync: sync ? parseSynctex(sync) : null, chars, text: pages.join('\n'), pages, pdf: pdf ? pdf.slice() : null };
  } finally {
    h.dispose();
  }
}

const lineOf = (s: string, offset: number): number => s.slice(0, offset).split('\n').length;
const pt = (sp: number): number => (sp / 65536) * (72 / 72.27);
const apply = (text: string, r: EditResult): string => {
  if (!r.ok) throw new Error(r.why);
  return applyReplacements(text, r.replacements);
};

/** The preamble given the packages the edits need, as the editor gives it (xcolor with its `table` option). */
function withNeeds(paper: string, packages: readonly string[]): string {
  const need = missingPackages(paper, packages);
  let out = paper;
  if (need.notes.length) out = `\\PassOptionsToPackage{table}{xcolor}\n${out}`;
  const m = /\\documentclass[^\n]*\n/.exec(out);
  if (!m || !need.lines.length) return out;
  const at = m.index + m[0].length;
  return `${out.slice(0, at)}${need.lines.join('\n')}\n${out.slice(at)}`;
}

/** The first run of characters on a page spelling `word`, or null. */
function find(run: Run, word: string, page?: number): { page: number; chars: Char[] } | null {
  for (const [p, list] of run.chars) {
    if (page !== undefined && p !== page) continue;
    const s = list.map((c) => c.c).join('');
    const k = s.indexOf(word);
    if (k >= 0) return { page: p, chars: list.slice(k, k + word.length) };
  }
  return null;
}

/** The alignment of the table at its `\end` line, checked against the parse's shape. */
function alignmentOf(run: Run, doc: string, index: number, o = {}): { rows: SyncBox[]; page: number } {
  const f = tablesIn(doc)[index]!;
  const g = gridOf(parseTable(doc.slice(f.from, f.to), o), o);
  const tag = tagOf(run.sync!, 'main.tex')!;
  const cands = alignmentsAt(run.sync!, tag, lineOf(doc, f.to));
  const shape = predictShape(g);
  if (shape) {
    const m = matchShape(shape, cands);
    expect(m.why, `table ${index + 1}'s shape`).toBeNull();
    return { rows: m.alignment!.rows, page: m.alignment!.page };
  }
  return { rows: cands[0]!.rows, page: cands[0]!.page };
}

/** The cells (non-void hboxes) of a SyncTeX row. */
const cellsOf = (row: SyncBox): SyncBox[] => row.children.filter((c) => c.kind === 'hbox');

/** The colour at a point of a page (points), from a 144 dpi rendering. */
function pixelAt(run: Run, page: number, x: number, y: number): [number, number, number] {
  const doc = mupdf.Document.openDocument(run.pdf!, 'application/pdf');
  const p = doc.loadPage(page - 1);
  const pix = p.toPixmap(mupdf.Matrix.scale(2, 2), mupdf.ColorSpace.DeviceRGB, false);
  const w = pix.getWidth();
  const n = pix.getNumberOfComponents();
  const px = pix.getPixels();
  const i = (Math.round(y * 2) * w + Math.round(x * 2)) * n;
  const out: [number, number, number] = [px[i]!, px[i + 1]!, px[i + 2]!];
  pix.destroy();
  p.destroy();
  return out;
}
const near = (a: readonly number[], b: readonly number[], tol = 12): boolean => a.every((v, k) => Math.abs(v - b[k]!) <= tol);

const PAPER = (preamble: string, body: string): string => `\\documentclass{article}\n${preamble}\\begin{document}\n${body}\n\\end{document}\n`;
const wrapped = (table: string, caption = '\\caption{Some numbers.}\n\\label{tab:x}\n'): string => `\\begin{table}[h]\n\\centering\n${caption}${table}\n\\end{table}`;

describe.skipIf(!haveTree)('stages 5 and 8 measured on made-up papers', () => {
  it('a cell merged both ways across a rule spans both columns, sits between the rows, and splits back', { timeout: 300_000 }, async () => {
    const table = '\\begin{tabular}{|l|l|l|}\n\\hline\nMerged & & Ca \\\\\n\\hline\n & & Fa \\\\\n\\hline\nGg & Hh & Wide cell here \\\\\n\\hline\n\\end{tabular}';
    const g = gridOf(parseTable(table));
    const r = mergeRange(g, { top: 0, left: 0, bottom: 1, right: 1 });
    const merged = apply(table, r);
    expect(merged).toContain('\\cline{3-3}');
    const doc = withNeeds(PAPER('', merged), r.ok ? (r.packages ?? []) : []);
    const run = await typeset(doc);
    expect(run.errors).toEqual([]);
    const a = alignmentOf(run, doc, 0);
    const word = find(run, 'Merged')!;
    const ca = find(run, 'Ca')!.chars[0]!;
    const fa = find(run, 'Fa')!.chars[0]!;
    // between the two rows' baselines
    expect(word.chars[0]!.y).toBeGreaterThan(ca.y);
    expect(word.chars[0]!.y).toBeLessThan(fa.y);
    // across the first two columns: centred in neither, inside both (the third row gives the columns)
    const third = a.rows.filter((x) => cellsOf(x).length === 3).pop()!;
    const [c1, c2] = cellsOf(third);
    expect(word.chars[0]!.x0).toBeGreaterThanOrEqual(pt(c1!.x) - 0.5);
    expect(word.chars[word.chars.length - 1]!.x1).toBeLessThanOrEqual(pt(c2!.x + c2!.W) + 0.5);
    const first = a.rows.find((x) => cellsOf(x).length === 3 && cellsOf(x)[1]!.void)!;
    // SyncTeX gives a span as its first column's box and a void box for each column after it
    const [m1, m2] = cellsOf(first);
    expect(m2!.void).toBe(true);
    expect(Math.abs(pt(m1!.x) - pt(c1!.x)), 'the merged cell starts at the first column').toBeLessThan(0.5);
    expect(Math.abs(pt(m2!.x + m2!.W) - pt(c2!.x + c2!.W)), 'the merged cell ends at the second column').toBeLessThan(0.5);
    // the row below: its \multicolumn{2}{…}{} spans the same columns
    const second = a.rows.filter((x) => cellsOf(x).length === 3 && cellsOf(x)[1]!.void)[1]!;
    expect(cellsOf(second)[0]!.void, 'the empty span below').toBe(true);
    // split back: the rule whole again, the shape the parse's
    const split = apply(merged, splitMerged(gridOf(parseTable(merged)), 0, 0));
    expect(split).not.toContain('\\cline');
    const run2 = await typeset(PAPER('\\usepackage{multirow}\n', split));
    expect(run2.errors).toEqual([]);
    alignmentOf(run2, PAPER('\\usepackage{multirow}\n', split), 0);
  });

  it('a cell aligned right ends where the column ends; rows and columns inserted at once', { timeout: 300_000 }, async () => {
    const table = '\\begin{tabular}{|l|l|}\n\\hline\nWwwwwwwwww & a \\\\\nXx & b \\\\\n\\hline\n\\end{tabular}';
    let t = apply(table, setCellAlignment(gridOf(parseTable(table)), 1, 0, 'r'));
    expect(t).toContain('\\multicolumn{1}{|r|}{Xx}');
    t = apply(t, insertRows(gridOf(parseTable(t)), 2, 2, { rows: [['Zqra', 'Zqrb'], ['Zqrc', 'Zqrd']] }));
    t = apply(t, insertColumns(gridOf(parseTable(t)), 2, 2, { columns: [['Zqca', 'Zqcb'], ['Zqcc']] }));
    const doc = PAPER('', t);
    const run = await typeset(doc);
    expect(run.errors).toEqual([]);
    alignmentOf(run, doc, 0);
    const w = find(run, 'Wwwwwwwwww')!.chars;
    const x = find(run, 'Xx')!.chars;
    expect(x[x.length - 1]!.x1).toBeCloseTo(w[w.length - 1]!.x1, 0);
    for (const m of ['Zqra', 'Zqrb', 'Zqrc', 'Zqrd', 'Zqca', 'Zqcb', 'Zqcc']) expect(run.text).toContain(m);
  });

  it("a longtable's repeated head and continued foot are on the pages they should be, and go again", { timeout: 300_000 }, async () => {
    const rows = Array.from({ length: 110 }, (_, k) => `Place${String.fromCharCode(97 + (k % 26))} & ${k + 1} & east \\\\`).join('\n');
    const table = `\\begin{longtable}{lrl}\n\\caption{Stations.}\\label{tab:st}\\\\\n\\toprule\nStation & Height & Region \\\\\n\\midrule\n${rows}\n\\bottomrule\n\\end{longtable}`;
    let t = apply(table, setRepeatedHead(gridOf(parseTable(table))));
    t = apply(t, setContinuedFoot(gridOf(parseTable(t))));
    const doc = PAPER('\\usepackage{longtable,booktabs}\n', t);
    const run = await typeset(doc);
    expect(run.errors).toEqual([]);
    const n = run.pages.length;
    expect(n).toBeGreaterThanOrEqual(3);
    run.pages.forEach((p, k) => {
      expect(p, `page ${k + 1}: the head`).toContain('Station');
      if (k > 0) expect(p, `page ${k + 1}: the continued caption`).toMatch(/Table 1: \(continued\)/);
      if (k < n - 1) expect(p, `page ${k + 1}: the foot`).toContain('continued on the next page');
      else expect(p, 'the last page: no foot').not.toContain('continued on the next page');
    });
    expect(run.pages[0]).toContain('Table 1: Stations.');
    // taken away again: the head on the first page only
    const back = apply(t, removeFoot(gridOf(parseTable(t))));
    const none = apply(back, removeRepeatedHead(gridOf(parseTable(back))));
    expect(none).toBe(table);
    const run2 = await typeset(PAPER('\\usepackage{longtable,booktabs}\n', none));
    expect(run2.errors).toEqual([]);
    expect(run2.pages.filter((p) => p.includes('Station')).length).toBe(1);
  });

  it('turned headers run upwards (graphicx and makecell); a diagonal corner; bold and small capitals', { timeout: 300_000 }, async () => {
    const table = '\\begin{tabular}{lccc}\n\\toprule\nRooms & Monday & Tuesday & Wednesday \\\\\n\\midrule\nHall & x & & x \\\\\n\\bottomrule\n\\end{tabular}';
    const g = gridOf(parseTable(table));
    const cells = headerCells(g).filter((c) => c.col > 0);
    const r1 = chainEdits(g, [(x) => rotateCells(x, cells), (x) => styleCells(x, [{ row: 0, col: 1 }], 'bold'), (x) => setDiagonal(x, 0, 0, 'Rooms', 'Days'), (x) => styleCells(x, [{ row: 1, col: 0 }], 'smallcaps')]);
    const t1 = apply(table, r1);
    expect(t1).toContain('\\diagbox{Rooms}{Days} & \\rotatebox{90}{\\textbf{Monday}}');
    const doc = withNeeds(PAPER('\\usepackage{booktabs}\n', t1), r1.ok ? (r1.packages ?? []) : []);
    const run = await typeset(doc);
    expect(run.errors).toEqual([]);
    alignmentOf(run, doc, 0);
    for (const w of ['Monday', 'Tuesday', 'Wednesday']) {
      const cs = find(run, w)!.chars;
      // upwards: each letter above the one before, at the same x
      for (let k = 1; k < cs.length; k++) {
        expect(cs[k]!.top, `${w}: letter ${k + 1} above letter ${k}`).toBeLessThan(cs[k - 1]!.top);
        expect(Math.abs(cs[k]!.x0 - cs[0]!.x0), `${w}: one column of letters`).toBeLessThan(3);
      }
    }
    expect(find(run, 'Monday')!.chars[0]!.font).toMatch(/CMBX/i);
    expect(find(run, 'Tuesday')!.chars[0]!.font).not.toMatch(/CMBX/i);
    expect(find(run, 'Hall')!.chars[0]!.font).toMatch(/CMCSC/i);
    const rooms = find(run, 'Rooms')!.chars[0]!;
    const days = find(run, 'Days')!.chars[0]!;
    expect(rooms.x0, 'the row name left of the column name').toBeLessThan(days.x0);
    expect(rooms.y, 'the row name below the column name').toBeGreaterThan(days.y);
    // makecell's \rothead where the paper uses it
    const pre = '\\usepackage{booktabs,makecell}\n\\settowidth\\rotheadsize{Wednesday}\n';
    const r2 = rotateCells(g, cells, { via: 'rothead' });
    const t2 = apply(table, r2);
    expect(t2).toContain('\\rothead{Monday}');
    const doc2 = withNeeds(PAPER(pre, t2), r2.ok ? (r2.packages ?? []) : []);
    const run2 = await typeset(doc2);
    expect(run2.errors).toEqual([]);
    const cs = find(run2, 'Monday')!.chars;
    expect(cs[1]!.top).toBeLessThan(cs[0]!.top);
  });

  it('colours and stripes are painted where asked', { timeout: 300_000 }, async () => {
    const table = '\\begin{tabular}{lll}\nHa & Hb & Hc \\\\\n\\hline\nAa & Bb & Cc \\\\\nDd & Ee & Ff \\\\\nGg & Hh & Ii \\\\\nJj & Kk & Ll \\\\\n\\end{tabular}';
    const g = gridOf(parseTable(table));
    const r = chainEdits(g, [
      (x) => setCellColour(x, [{ row: 1, col: 1 }], { model: 'RGB', spec: '255,0,0' }),
      (x) => setRowColour(x, [3], { model: 'RGB', spec: '0,0,255' }),
      (x) => setColumnColour(x, [2], { model: 'RGB', spec: '0,255,0' }),
    ]);
    const t = apply(table, r);
    // a colour of the document's own
    const doc0 = PAPER('\\definecolor{stripe}{RGB}{255,255,0}\n', wrapped(t));
    const p = placeOf(doc0, tablesIn(doc0)[0]!);
    const s = setStripes(p, { colour: 'stripe' });
    expect(apply(doc0, s)).toContain('\\rowcolors{2}{stripe}{}');
    const doc = withNeeds(apply(doc0, s), [...(r.ok ? (r.packages ?? []) : []), ...(s.ok ? (s.packages ?? []) : [])]);
    expect(doc).toContain('\\usepackage[table]{xcolor}');
    const run = await typeset(doc);
    expect(run.errors).toEqual([]);
    alignmentOf(run, doc, 0);
    /** The colour just left of a cell's text, at its middle height (inside the cell's \tabcolsep). */
    const leftOf = (word: string): [number, number, number] => {
      const f = find(run, word)!;
      const c = f.chars[0]!;
      return pixelAt(run, f.page, c.x0 - 2, (c.top + c.bottom) / 2);
    };
    const RED = [255, 0, 0];
    const BLUE = [0, 0, 255];
    const GREEN = [0, 255, 0];
    const YELLOW = [255, 255, 0];
    const WHITE = [255, 255, 255];
    const is = (word: string, want: number[], what: string): void => expect(near(leftOf(word), want), `${what}: ${leftOf(word).join(',')} left of ${word}`).toBe(true);
    is('Bb', RED, 'the cell');
    is('Gg', BLUE, 'the row');
    is('Hh', BLUE, 'the row');
    is('Cc', GREEN, 'the column');
    is('Hc', GREEN, 'the column in the header');
    // stripes from the body's first row: it plain, the next shaded (a row colour wins over them); the header plain
    is('Ha', WHITE, 'the header');
    is('Aa', WHITE, 'the first body row');
    is('Dd', YELLOW, 'the second body row');
    is('Jj', YELLOW, 'the fourth body row');
  });

  it("in a tblr table, in tabularray's manner: a cell aligned right, colours and stripes painted where asked, a range merged", { timeout: 300_000 }, async () => {
    const table = '\\begin{tblr}{lll}\nHa & Hb & Hc \\\\\n\\hline\nWwwwwwwwww & Bb & Cc \\\\\nXx & Ee & Ff \\\\\nGg & Hh & Ii \\\\\nJj & Kk & Ll \\\\\nMm & & Nn \\\\\n & & Pp \\\\\n\\end{tblr}';
    const g = gridOf(parseTable(table));
    const r = chainEdits(g, [
      (x) => setCellAlignment(x, 2, 0, 'r'),
      (x) => setCellColour(x, [{ row: 1, col: 1 }], 'red'),
      (x) => setRowColour(x, [3], 'blue'),
      (x) => setColumnColour(x, [2], 'green'),
      (x) => mergeRange(x, { top: 5, left: 0, bottom: 6, right: 1 }),
    ]);
    const t = apply(table, r);
    for (const w of ['\\SetCell{r} Xx', '\\SetCell{bg=red} Bb', '\\SetRow{bg=blue} Gg', 'column{3}={bg=green}', '\\SetCell[r=2,c=2]{} Mm']) expect(t).toContain(w);
    expect(t).not.toMatch(/\\(?:multicolumn|multirow|cellcolor|rowcolor|columncolor)/);
    // a colour of the document's own (xcolor's yellow is CMYK)
    const doc0 = PAPER('\\usepackage{tabularray}\n\\definecolor{stripe}{RGB}{255,255,0}\n', wrapped(t));
    const s = setStripes(placeOf(doc0, tablesIn(doc0)[0]!), { colour: 'stripe' });
    const striped = apply(doc0, s);
    expect(striped).toContain('row{odd[2]}={bg=stripe}');
    expect(striped).not.toContain('\\rowcolors');
    const doc = withNeeds(striped, [...(r.ok ? (r.packages ?? []) : []), ...(s.ok ? (s.packages ?? []) : [])]);
    const run = await typeset(doc);
    expect(run.errors).toEqual([]);
    const leftOf = (word: string): [number, number, number] => {
      const f = find(run, word)!;
      const c = f.chars[0]!;
      return pixelAt(run, f.page, c.x0 - 2, (c.top + c.bottom) / 2);
    };
    const is = (word: string, want: number[], what: string): void => expect(near(leftOf(word), want), `${what}: ${leftOf(word).join(',')} left of ${word}`).toBe(true);
    const [RED, BLUE, GREEN, YELLOW, WHITE] = [[255, 0, 0], [0, 0, 255], [0, 255, 0], [255, 255, 0], [255, 255, 255]];
    is('Bb', RED, 'the cell');
    is('Gg', BLUE, 'the row');
    is('Hh', BLUE, 'the row');
    is('Ii', BLUE, "the row (a \\SetRow over the column's key)");
    is('Cc', GREEN, 'the column');
    is('Hc', GREEN, 'the column in the header');
    // stripes from the body's first row (tabularray's rows: 2): it plain, the next shaded; the header plain
    is('Ha', WHITE, 'the header');
    is('Wwwwwwwwww', WHITE, 'the first body row');
    is('Ee', YELLOW, 'the second body row');
    is('Kk', YELLOW, 'the fourth body row');
    // the cell aligned right ends where the column's widest cell ends
    const w = find(run, 'Wwwwwwwwww')!.chars;
    const x = find(run, 'Xx')!.chars;
    expect(Math.abs(x[x.length - 1]!.x1 - w[w.length - 1]!.x1), 'Xx ends where Wwwwwwwwww ends').toBeLessThan(0.5);
    expect(x[0]!.x0 - w[0]!.x0, 'Xx right, not left').toBeGreaterThan(20);
    // the merged cell: between its two rows, from the first column into the second
    const mm = find(run, 'Mm')!.chars[0]!;
    const nn = find(run, 'Nn')!.chars[0]!;
    const pp = find(run, 'Pp')!.chars[0]!;
    expect(mm.y, 'Mm between the rows').toBeGreaterThan(nn.y);
    expect(mm.y).toBeLessThan(pp.y);
    expect(Math.abs(mm.x0 - w[0]!.x0), 'Mm at the first column').toBeLessThan(0.5);
  });

  it('a merged cell anchored at the bottom keeps its colour and text over both rows', { timeout: 300_000 }, async () => {
    const table = '\\begin{tabular}{ll}\n\\hline\nTop & one \\\\\n & two \\\\\n\\hline\nPlain & three \\\\\n\\end{tabular}';
    const g = gridOf(parseTable(table));
    const merged = apply(table, mergeRange(g, { top: 0, left: 0, bottom: 1, right: 0 }, { anchor: 'bottom' }));
    expect(merged).toContain('\\multirow{-2}{*}{Top}');
    const g2 = gridOf(parseTable(merged));
    const slots = [{ row: 0, col: 0 }, { row: 1, col: 0 }];
    const r = setCellColour(g2, slots, { model: 'RGB', spec: '255,0,0' });
    expect(r.ok && r.notes).toBeFalsy();
    const t = apply(merged, r);
    expect(t).toContain('\\multirow{-2}{*}{\\cellcolor[RGB]{255,0,0}Top}');
    // the same counted downwards is noted: the row below covers its text
    const down = apply(table, mergeRange(g, { top: 0, left: 0, bottom: 1, right: 0 }));
    const rd = setCellColour(gridOf(parseTable(down)), slots, 'red');
    expect(rd.ok && rd.notes!.join(' ')).toMatch(/anchor it at the bottom/);
    const doc = withNeeds(PAPER('', t), ['xcolor', 'multirow']);
    const run = await typeset(doc);
    expect(run.errors).toEqual([]);
    alignmentOf(run, doc, 0);
    const top = find(run, 'Top')!;
    const c = top.chars[0]!;
    // beside the text's top (its middle is the seam between the two rows' fills), and the text not painted over
    expect(near(pixelAt(run, top.page, c.x0 - 2, c.top + 1), [255, 0, 0]), 'red beside the text').toBe(true);
    expect(pixelAt(run, top.page, (c.x0 + c.x1) / 2, (c.top + c.bottom) / 2)[0], 'the text over the colour, not under it').toBeLessThan(160);
    const one = find(run, 'one')!.chars[0]!;
    const two = find(run, 'two')!.chars[0]!;
    expect(near(pixelAt(run, top.page, c.x0 - 2, one.y - 3), [255, 0, 0]), 'red in the first row').toBe(true);
    expect(near(pixelAt(run, top.page, c.x0 - 2, two.y - 3), [255, 0, 0]), 'red in the second row').toBe(true);
    expect(c.y, 'the text between the rows').toBeGreaterThan(one.y);
    expect(c.y).toBeLessThan(two.y);
    const plain = find(run, 'Plain')!.chars[0]!;
    expect(near(pixelAt(run, top.page, plain.x0 - 2, plain.y - 3), [255, 255, 255]), 'the next row plain').toBe(true);
  });

  it("a note's marker is raised after its cell's text, its note under the table; a caption moved below", { timeout: 300_000 }, async () => {
    const table = '\\begin{tabular}{lr}\n\\hline\nPlot & Yield \\\\\n\\hline\nNorth & 12 \\\\\nSouth & 9 \\\\\n\\hline\n\\end{tabular}';
    const doc0 = PAPER('', wrapped(table));
    const p = placeOf(doc0, tablesIn(doc0)[0]!);
    const r = addNote(p, 1, 1, 'Measured in June.');
    let doc = apply(doc0, r);
    const p2 = placeOf(doc, tablesIn(doc)[0]!);
    doc = apply(doc, addNote(p2, 0, 1, 'Tonnes per hectare.'));
    expect(doc).toContain('Yield\\tnote{a}');
    expect(doc).toContain('12\\tnote{b}');
    const p3 = placeOf(doc, tablesIn(doc)[0]!);
    expect(captionOf(p3).position).toBe('above');
    doc = withNeeds(apply(doc, moveCaption(p3, 'below')), ['threeparttable']);
    const run = await typeset(doc);
    expect(run.errors).toEqual([]);
    alignmentOf(run, doc, 0);
    const yield_ = find(run, 'Yield')!.chars;
    const marker = find(run, 'Yielda')!.chars[5]!;
    expect(marker.y, 'the marker raised').toBeLessThan(yield_[0]!.y - 1);
    expect(marker.size, 'the marker smaller').toBeLessThan(yield_[0]!.size);
    const note = find(run, 'Tonnes')!.chars[0]!;
    const south = find(run, 'South')!.chars[0]!;
    expect(note.y, 'the note under the table').toBeGreaterThan(south.y);
    const caption = find(run, 'Table 1')!.chars[0]!;
    expect(caption.y, 'the caption under the table').toBeGreaterThan(south.y);
    expect(find(run, 'Measured')).not.toBeNull();
    // the notes in reading order: a (the header's) before b
    expect(find(run, 'Tonnes')!.chars[0]!.y).toBeLessThan(find(run, 'Measured')!.chars[0]!.y);
  });

  it('in S and D columns a note takes no width: the decimal markers with and without notes line up', { timeout: 300_000 }, async () => {
    // the same table three times: (A) without notes, (B) with the notes addNote writes, (C) as B with a
    // bare \tnote (threeparttable overlaps it in tabular, not in tabularx); anchor: the left edge of
    // each body row's decimal marker, superscripts left out
    const NUMS = ['12.5', '3.25', '120.0', '7.125'];
    const envs: Array<[string, (c: string) => string]> = [
      ['tabular', (c) => `\\begin{tabular}{l${c}}`],
      ['tabularx', (c) => `\\begin{tabularx}{\\linewidth}{X${c}}`],
    ];
    const anchor = (run: Run, label: string): number => {
      const l = find(run, label)!;
      const line = (run.chars.get(l.page) ?? []).filter((c) => Math.abs(c.y - l.chars[0]!.y) < 0.5 && c.x0 >= l.chars[1]!.x1 && c.size === l.chars[0]!.size);
      return line.sort((a, b) => a.x0 - b.x0).find((c) => c.c === '.')!.x0;
    };
    for (const [env, open] of envs)
      for (const col of ['S', 'S[table-format=3.3]', 'D{.}{.}{3.3}', 'D{.}{.}{-1}']) {
        const head = col.startsWith('S') ? '{Mass}' : '\\multicolumn{1}{c}{Mass}';
        const table = (t: string): string => `\\begin{center}\n${open(col)}\nName & ${head} \\\\\n${NUMS.map((x, k) => `${t}${k + 1} & ${x} \\\\`).join('\n')}\n\\end{${env}}\n\\end{center}`;
        let doc = PAPER('\\usepackage{siunitx,dcolumn,tabularx}\n', ['A', 'B', 'C'].map(table).join('\n'));
        let packages: readonly string[] = [];
        for (const i of [1, 2])
          for (const [row, text] of [[4, 'Weighed twice.'], [2, 'Estimated.'], [0, 'In grams.']] as const) {
            const r = addNote(placeOf(doc, tablesIn(doc)[i]!), row, 1, text);
            doc = apply(doc, r);
            if (r.ok) packages = r.packages ?? packages;
          }
        expect(doc).toContain('B4 & 7.125\\rlap{\\tnote{c}}');
        expect(doc).toContain(col.startsWith('S') ? '{Mass\\rlap{\\tnote{a}}}' : '\\multicolumn{1}{c}{Mass\\tnote{a}}');
        const cAt = doc.lastIndexOf('\\begin{center}');
        doc = withNeeds(doc.slice(0, cAt) + doc.slice(cAt).replace(/\\rlap\{(\\tnote\{[a-z]\})\}/g, '$1'), packages);
        const run = await typeset(doc);
        expect(run.errors, `${env} ${col}`).toEqual([]);
        const [a, b, c] = ['A', 'B', 'C'].map((t) => NUMS.map((_, k) => anchor(run, `${t}${k + 1}`)));
        const what = `${env} ${col}: A ${a!.map((x) => x.toFixed(2))}, B ${b!.map((x) => x.toFixed(2))}, C ${c!.map((x) => x.toFixed(2))}`;
        expect(Math.max(...b!) - Math.min(...b!), what).toBeLessThanOrEqual(0.5);
        b!.forEach((x, k) => expect(Math.abs(x - a![k]!), what).toBeLessThanOrEqual(0.5));
        // the bare marker moves a column whose width is not reserved, in tabularx
        if (env === 'tabularx' && (col === 'S' || col === 'D{.}{.}{-1}')) expect(Math.max(...c!.map((x, k) => Math.abs(x - a![k]!))), what).toBeGreaterThan(0.5);
      }
  });
});

// ---------------------------------------------------------------- the corpus

interface Kind {
  name: string;
  /** An edit of table i's grid, or of its place in the paper. */
  table?: (g: Grid, i: number, mk: (k: number) => string, o: { types?: ReturnType<typeof columnTypesIn> }) => EditResult | null;
  place?: (p: Place, i: number, mk: (k: number) => string) => EditResult | null;
}

/** The first range from the bottom right that merges, of h rows and w columns (with a full rule between rows when `ruled`). */
function firstMerge(g: Grid, h: number, w: number, ruled = false, types?: ReturnType<typeof columnTypesIn>): EditResult | null {
  for (let r = g.rows.length - h; r >= 0; r--)
    for (let c = g.columns - w; c >= 0; c--) {
      if (ruled && !g.boundaries[r + 1]?.some((x) => LINE_RULES.has(x.name) && x.cols === undefined)) continue;
      const e = mergeRange(g, { top: r, left: c, bottom: r + h - 1, right: c + w - 1 }, { types });
      if (e.ok) return e;
    }
  return null;
}

const KINDS: Kind[] = [
  { name: 'cells merged both ways', table: (g, _i, _mk, o) => firstMerge(g, 2, 2, false, o.types) },
  { name: 'cells merged down across a rule', table: (g, _i, _mk, o) => firstMerge(g, 2, 1, true, o.types) },
  {
    name: 'a cell aligned right',
    table: (g, _i, _mk, o) => {
      for (let r = g.rows.length - 1; r >= 0; r--) {
        const e = setCellAlignment(g, r, 0, 'r', o);
        if (e.ok && e.replacements.length) return e;
      }
      return null;
    },
  },
  { name: 'rows inserted at once', table: (g, _i, mk) => insertRows(g, Math.min(1, g.rows.length), 2, { rows: [Array.from({ length: g.columns }, (_, k) => (k === 0 ? `{${mk(0)}}` : '')), [`{${mk(1)}}`]] }) },
  {
    name: 'the header turned and bold',
    table: (g, _i, _mk, o) => {
      const hc = headerCells(g);
      return hc.length ? chainEdits(g, [(x) => rotateCells(x, hc, o), (x) => styleCells(x, hc, 'bold', o)], o) : null;
    },
  },
  {
    name: 'a diagonal corner',
    table: (g, _i, mk, o) => (headerCells(g).length && g.columns > 1 ? setDiagonal(g, 0, 0, mk(0), mk(1), o) : null),
  },
  {
    name: 'a cell, a row and a column coloured',
    table: (g) =>
      g.rows.length > 1
        ? chainEdits(g, [(x) => setCellColour(x, [{ row: 0, col: x.columns - 1 }], 'red!25'), (x) => setRowColour(x, [x.rows.length - 1], 'blue!15'), (x) => setColumnColour(x, [0], 'green!15')])
        : null,
  },
  { name: 'striped', place: (p) => setStripes(p) },
  {
    name: 'a note',
    place: (p, _i, mk) => {
      const g = p.grid;
      const row = Math.min(g.rows.length - 1, 1);
      const cell = g.rows[row]?.cells[g.rows[row]!.cells.length - 1];
      return cell ? addNote(p, row, cell.col, `${mk(0)} note.`) : null;
    },
  },
  {
    name: 'the caption moved',
    place: (p) => {
      const c = captionOf(p);
      return c.kind === 'float' && c.caption ? moveCaption(p, c.position === 'above' ? 'below' : 'above') : null;
    },
  },
  {
    name: 'a longtable head repeated and a foot added',
    table: (g) => (LONG_TABLES.has(g.table.env) ? chainEdits(g, [(x) => setRepeatedHead(x), (x) => setContinuedFoot(x)]) : null),
  },
];

describe.skipIf(!haveTree)("the corpus typeset after stages 5 and 8's edits", () => {
  for (const name of papers)
    it(name, { timeout: 1_200_000 }, async () => {
      const t = await trees();
      if (!t) return;
      const paper = fs.readFileSync(path.join(CORPUS, name), 'utf8');
      const before = await typeset(paper);
      if (before.missing) {
        expect(t.tree.kind, `${name} needs ${before.missing}`).not.toBe('texlive');
        console.log(`${name} (${t.label}): left out, it needs ${before.missing}`);
        return;
      }
      const o = { types: columnTypesIn(paper), rowMakers: rowMakersIn(paper) };
      const report: string[] = [];
      for (const kind of KINDS) {
        const reps: Replacement[] = [];
        const packages = new Set<string>();
        const marks: { at: number; markers: string[] }[] = [];
        let edited = 0;
        tablesIn(paper).forEach((f, i) => {
          if (foundBlock(f) || f.kind !== 'environment' || f.inDefinition || !f.closed) return;
          const p = placeOf(paper, f, o);
          if (tableBlock(p.grid.table, p.grid)) return;
          const markers: string[] = [];
          const mk = (k: number): string => {
            const m = `Zq${String.fromCharCode(97 + (i % 26))}${String.fromCharCode(97 + k)}`;
            markers.push(m);
            return m;
          };
          let r: EditResult | null = null;
          try {
            r = kind.table ? kind.table(p.grid, i, mk, o) : kind.place!(p, i, mk);
          } catch (e) {
            throw new Error(`${name} table ${i + 1}, ${kind.name}: ${(e as Error).message}`);
          }
          if (!r || !r.ok || !r.replacements.length) return;
          const by = kind.table ? f.from : 0;
          for (const x of r.replacements) reps.push({ from: by + x.from, to: by + x.to, insert: x.insert });
          for (const q of r.packages ?? []) packages.add(q);
          edited++;
          // longtable's head and foot rows repeat on later pages only; these tables fit on one
          if (markers.length && p.grid.rows.every((x) => x.section === 'body')) marks.push({ at: i, markers });
        });
        if (!reps.length) continue;
        // a package that brings array would break a table whose spec is a macro: the editor says so, and the edit is left
        if (missingPackages(paper, [...packages]).notes.some((x) => /array package/.test(x))) {
          report.push(`${kind.name}: left out (its packages bring array, and a spec here is a macro)`);
          continue;
        }
        const text = withNeeds(applyReplacements(paper, reps), [...packages]);
        const after = await typeset(text);
        if (after.missing) {
          expect(t.tree.kind, `${name}, ${kind.name}: needs ${after.missing}`).not.toBe('texlive');
          report.push(`${kind.name}: left out (needs ${after.missing})`);
          continue;
        }
        expect(after.errors, `${name}, ${kind.name}`).toEqual([]);
        const tag = tagOf(after.sync!, 'main.tex')!;
        let confirmed = 0;
        tablesIn(text).forEach((f, i) => {
          if (foundBlock(f) || f.kind !== 'environment') return;
          const g = gridOf(parseTable(text.slice(f.from, f.to), o), o);
          if (tableBlock(g.table, g)) return;
          const shape = predictShape(g);
          if (!shape) return;
          expect(matchShape(shape, alignmentsAt(after.sync!, tag, lineOf(text, f.to))).why, `${name}, ${kind.name}: table ${i + 1}`).toBeNull();
          confirmed++;
        });
        for (const m of marks) for (const x of m.markers) expect(after.text, `${name}, ${kind.name}: table ${m.at + 1}, ${x} on the page`).toContain(x);
        report.push(`${kind.name}: ${edited} tables, compiled, ${confirmed} confirmed`);
      }
      console.log(`${name} (${t.label}): ${report.join('; ') || 'no table takes these edits'}`);
    });
});
