// Borders in real TeX (docs/25 §3.8, borders.ts): presets applied to hand-made tables, each result
// typeset with TeXforge's pdfTeX in an EngineHost (SyncTeX on, as the preview does) with only the
// packages the edit returns (and those the table had):
//
// - it compiles without errors;
// - the alignment SyncTeX gives has the rows the grid predicts (`predictShape`, with a row for each
//   `\hhline` and `\Xcline` too, as TeX makes them);
// - the page drawn by mupdf at 4× has a line along every edge `bordersOf` reads one on, found
//   from the SyncTeX boxes of the cells, and none along the others: two lines for a double, one
//   at least 1pt across for a thick one, red pixels for a red one.
//
// The tree: the session's (texdist's discovery: the machine's TeX Live, with booktabs, makecell,
// hhline, colortbl and multirow); left out without one.
import * as mupdf from 'mupdf';
import { describe, expect, it } from 'vitest';
import { EngineHost } from '../../core/src/host/engine-host.ts';
import type { TexTree } from '../../core/src/host/tree.ts';
import { MemoryDisk } from '../../core/src/vfs/disk.ts';
import { alignmentsAt, applyReplacements, bordersOf, edgeLine, gridOf, matchShape, parseSynctex, parseTable, predictShape, setBorders, tagOf } from '../src/index.ts';
import type { BorderMap, BorderOptions, BorderPreset, BorderStyle, CellRange, Edge, Grid, ShapeRow, SyncBox, SyncFile } from '../src/index.ts';

const NOW = 1735732800;

let treeP: Promise<TexTree | null> | null = null;
/** TeX Live through texdist, or null (makecell, hhline and colortbl are not in the built-in tree). */
function tree(): Promise<TexTree | null> {
  treeP ??= (async () => {
    try {
      const { resolveDistribution } = await import('../../core/src/host/distribution.ts');
      const d = await resolveDistribution({ kinds: ['latex'] });
      return d.tree.kind === 'texlive' ? d.tree : null;
    } catch {
      return null;
    }
  })();
  return treeP;
}

const decode = (b: Uint8Array | null | undefined): string => (b ? new TextDecoder().decode(b) : '');

interface Typeset {
  errors: string[];
  sync: SyncFile | null;
  page: mupdf.Page | null;
}

async function typeset(main: string): Promise<Typeset> {
  const t = await tree();
  if (!t) throw new Error('no TeX');
  const h = new EngineHost({ project: new MemoryDisk({ 'main.tex': main }), main: 'main.tex', now: NOW, tree: t, preview: true });
  try {
    await h.boot();
    for (let k = 0; h.status === 'ready'; k++) {
      if (k % 64 === 63) await new Promise((res) => setImmediate(res));
      h.slice(4096);
    }
    const log = decode(h.vfs.overlayFile('/p/main.log'));
    const sync = decode(h.vfs.overlayFile('/p/main.synctex') ?? h.vfs.overlayFile('/p/main.synctex(busy)'));
    const pdf = h.vfs.overlayFile('/p/main.pdf');
    const page = pdf && h.status === 'finished' ? mupdf.Document.openDocument(pdf.slice(), 'application/pdf').loadPage(0) : null;
    return { errors: log.split('\n').filter((l) => l.startsWith('!')), sync: sync ? parseSynctex(sync) : null, page };
  } finally {
    h.dispose();
  }
}

const PACKAGE_LINE: Record<string, string> = { xcolor: '\\usepackage[table]{xcolor}' };
const document = (table: string, packages: readonly string[]): string =>
  `\\documentclass{article}\n${[...new Set(packages)].sort().map((p) => PACKAGE_LINE[p] ?? `\\usepackage{${p}}`).join('\n')}\n\\pagestyle{empty}\n\\begin{document}\n${table}\n\\end{document}\n`;

/** The rows TeX makes: `predictShape`, and where it gives none, with `\hhline` (a row of every slot) and `\Xcline` (a row as wide as its last column) as rows too. */
function shapeOf(g: Grid): ShapeRow[] | null {
  const plain = predictShape(g);
  if (plain) return plain;
  if (g.boundaries.some((b) => b.some((r) => r.name === 'cdashline'))) return null;
  const out: ShapeRow[] = [];
  const rules = (k: number): void => {
    for (const r of g.boundaries[k] ?? []) {
      if ((r.name === 'cline' || r.name === 'cmidrule' || r.name === 'Xcline') && r.cols) out.push({ kind: 'rule', slots: r.cols[1] + 1 });
      if (r.name === 'hhline') out.push({ kind: 'rule', slots: g.columns });
    }
  };
  g.rows.forEach((gr, k) => {
    rules(k);
    const voids: number[] = [];
    let slots = 0;
    for (const c of gr.cells) {
      for (let j = 1; j < c.colSpan; j++) voids.push(slots + j);
      slots += c.colSpan;
    }
    out.push({ kind: 'data', row: k, slots, voids });
  });
  rules(g.rows.length);
  return out;
}

// ---------------------------------------------------------------- the page's pixels

const SCALE = 4;
/** SyncTeX's scaled points to pixels at 4× (pdfTeX's SyncTeX: unit 1, no offsets, from the page's top left). */
const px = (sp: number): number => (sp / 65536) * (72 / 72.27) * SCALE;

class Pixels {
  readonly w: number;
  readonly h: number;
  private readonly stride: number;
  private readonly n: number;
  private readonly p: Uint8ClampedArray;
  constructor(page: mupdf.Page) {
    const pm = page.toPixmap(mupdf.Matrix.scale(SCALE, SCALE), mupdf.ColorSpace.DeviceRGB, false, true);
    this.w = pm.getWidth();
    this.h = pm.getHeight();
    this.stride = pm.getStride();
    this.n = pm.getNumberOfComponents();
    this.p = pm.getPixels();
  }
  rgb(x: number, y: number): [number, number, number] {
    const i = y * this.stride + x * this.n;
    return [this.p[i]!, this.p[i + 1]!, this.p[i + 2]!];
  }
  dark(x: number, y: number): boolean {
    if (x < 0 || y < 0 || x >= this.w || y >= this.h) return false;
    return Math.min(...this.rgb(x, y)) < 160;
  }
}

/** Runs of dark pixels along a line of pixels: [first, last] each. */
function runs(dark: (i: number) => boolean, from: number, to: number): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  for (let i = from; i <= to; i++) {
    if (!dark(i)) continue;
    const a = i;
    while (i + 1 <= to && dark(i + 1)) i++;
    out.push([a, i]);
  }
  return out;
}

interface Seen {
  /** The share of the edge's length that has a dark pixel across it. */
  cover: number;
  /** Across the edge at its middle: the dark runs (two for a double) and the widest's width. */
  lines: number;
  width: number;
  /** Whether the darkest pixel at its middle is red. */
  red: boolean;
}

/**
 * What the page shows along one edge, from the SyncTeX boxes of the rows (data rows only) and their
 * cells' slots. `below`: how far a rule may reach into the row below the boundary, in pixels
 * (makecell's `\Xcline` backs up by its width, as the kernel's `\cline` does by `\arrayrulewidth`).
 */
function seen(pix: Pixels, rows: readonly SyncBox[], e: Edge, below = 0): Seen {
  const top = (b: SyncBox): number => px(b.y - b.H);
  const bottom = (b: SyncBox): number => px(b.y + b.D);
  const slot = (row: SyncBox, c: number): SyncBox => row.children.filter((b) => b.kind === 'hbox')[c]!;
  const OUT = 28;
  let along: [number, number];
  let across: [number, number];
  let dark: (a: number, b: number) => boolean;
  if (e.kind === 'h') {
    const n = rows.length;
    across = [Math.floor(e.boundary > 0 ? bottom(rows[e.boundary - 1]!) - 1 : top(rows[0]!) - OUT), Math.ceil(e.boundary < n ? top(rows[e.boundary]!) + 1 + below : bottom(rows[n - 1]!) + OUT)];
    const cell = slot(rows[Math.min(e.boundary, n - 1)]!, e.col);
    // the middle of the cell's width (booktabs' trims take up to 0.5em off a \cmidrule's ends)
    along = [Math.ceil(px(cell.x + 0.3 * cell.W)), Math.floor(px(cell.x + 0.7 * cell.W))];
    dark = (a, b) => pix.dark(a, b);
  } else {
    const row = rows[e.row]!;
    const cells = row.children.filter((b) => b.kind === 'hbox');
    const at = e.boundary === 0 ? px(cells[0]!.x) : px(cells[e.boundary - 1]!.x + cells[e.boundary - 1]!.W);
    across = [Math.floor(at - 16), Math.ceil(at + 16)];
    const h = bottom(row) - top(row);
    along = [Math.ceil(top(row) + 0.2 * h), Math.floor(bottom(row) - 0.2 * h)];
    dark = (a, b) => pix.dark(b, a);
  }
  let hit = 0;
  for (let a = along[0]; a <= along[1]; a++) {
    let any = false;
    for (let b = across[0]; b <= across[1] && !any; b++) any = dark(a, b);
    if (any) hit++;
  }
  const mid = Math.round((along[0] + along[1]) / 2);
  const rs = runs((b) => dark(mid, b), across[0], across[1]);
  let red = false;
  let darkest = 765;
  for (const [a, b] of rs)
    for (let i = a; i <= b; i++) {
      const [r, g, bl] = e.kind === 'h' ? pix.rgb(mid, i) : pix.rgb(i, mid);
      if (r + g + bl < darkest) {
        darkest = r + g + bl;
        red = r > 150 && g < 110 && bl < 110;
      }
    }
  return { cover: hit / Math.max(1, along[1] - along[0] + 1), lines: rs.length, width: Math.max(0, ...rs.map(([a, b]) => b - a + 1)), red };
}

// ---------------------------------------------------------------- the cases

const PLAIN = String.raw`\begin{tabular}{lcr}
Fruit & Colour & Weight \\
Apple & red & 182 \\
Pear & green & 178 \\
Plum & purple & 65 \\
\end{tabular}`;

const HLINE = String.raw`\begin{tabular}{lcr}
\hline
Fruit & Colour & Weight \\
\hline
Apple & red & 182 \\
Pear & green & 178 \\
Plum & purple & 65 \\
\hline
\end{tabular}`;

const RULED = String.raw`\begin{tabular}{|l|c|r|}
\hline
Fruit & Colour & Weight \\
\hline
Apple & red & 182 \\
Pear & green & 178 \\
Plum & purple & 65 \\
\hline
\end{tabular}`;

const BOOK = String.raw`\begin{tabular}{lrr}
\toprule
Name & Mass & Count \\
\midrule
Alder & 1.5 & 20 \\
Birch & 3.25 & 41 \\
Cedar & 7.0 & 9 \\
\bottomrule
\end{tabular}`;

const SPANS = String.raw`\begin{tabular}{|l|c|c|}
\hline
\multirow{2}{*}{Group} & \multicolumn{2}{c|}{Score} \\
\cline{2-3}
 & Low & High \\
\hline
Alder & 1 & 2 \\
Birch & 3 & 4 \\
\hline
\end{tabular}`;

interface Case {
  name: string;
  table: string;
  packages: string[];
  range: CellRange;
  preset: BorderPreset;
  style: BorderStyle;
  o?: BorderOptions;
}

const inner: CellRange = { top: 1, left: 1, bottom: 2, right: 2 };
const whole: CellRange = { top: 0, left: 0, bottom: 3, right: 2 };
const CASES: Case[] = [
  { name: 'bottom, a \\cline', table: HLINE, packages: [], range: inner, preset: 'bottom', style: { line: 'single' } },
  { name: 'all, inside part of a plain table', table: PLAIN, packages: [], range: { top: 1, left: 0, bottom: 2, right: 1 }, preset: 'all', style: { line: 'single' } },
  { name: 'outside, the whole table (the spec and \\hline)', table: PLAIN, packages: [], range: whole, preset: 'outside', style: { line: 'single' } },
  { name: 'inside-h, full rows', table: HLINE, packages: [], range: { top: 1, left: 0, bottom: 3, right: 2 }, preset: 'inside-h', style: { line: 'single' } },
  { name: 'inside-v, the whole table (the spec)', table: PLAIN, packages: [], range: whole, preset: 'inside-v', style: { line: 'single' } },
  { name: 'thick box (\\Xcline, \\vrule width)', table: PLAIN, packages: [], range: inner, preset: 'thick-box', style: { line: 'single' } },
  { name: 'thick box, 2pt, in a ruled table', table: RULED, packages: [], range: inner, preset: 'thick-box', style: { line: 'single', width: '2pt' } },
  { name: 'double bottom, part of a row (\\hhline)', table: PLAIN, packages: [], range: { top: 1, left: 0, bottom: 2, right: 1 }, preset: 'double-bottom', style: { line: 'single' } },
  { name: 'double bottom, a whole row (\\hline\\hline)', table: PLAIN, packages: [], range: { top: 1, left: 0, bottom: 1, right: 2 }, preset: 'double-bottom', style: { line: 'single' } },
  { name: 'double bottom across vertical rules (\\hhline with crossings)', table: RULED, packages: [], range: { top: 1, left: 1, bottom: 1, right: 2 }, preset: 'double-bottom', style: { line: 'single' } },
  { name: 'all double, the whole table (|| and \\hhline)', table: PLAIN, packages: [], range: whole, preset: 'all', style: { line: 'double' } },
  { name: 'right, part of a column (\\multicolumn)', table: PLAIN, packages: [], range: { top: 1, left: 1, bottom: 2, right: 1 }, preset: 'right', style: { line: 'single' } },
  { name: 'outside in red (\\arrayrulecolor, \\color in the spec)', table: PLAIN, packages: [], range: inner, preset: 'outside', style: { line: 'single', colour: 'red' } },
  { name: 'all in red, the whole table', table: PLAIN, packages: [], range: whole, preset: 'all', style: { line: 'single', colour: 'red' } },
  { name: 'thick box in red, whole rows (\\specialrule, \\color\\vrule width)', table: PLAIN, packages: [], range: { top: 1, left: 0, bottom: 2, right: 2 }, preset: 'thick-box', style: { line: 'single', colour: 'red' } },
  { name: 'double bottom in red across vertical rules (\hhline)', table: RULED, packages: [], range: { top: 1, left: 1, bottom: 1, right: 2 }, preset: 'double-bottom', style: { line: 'single', colour: 'red' } },
  { name: 'all double in red, the whole table', table: PLAIN, packages: [], range: whole, preset: 'all', style: { line: 'double', colour: 'red' } },
  { name: 'none, inside a ruled table', table: RULED, packages: [], range: inner, preset: 'none', style: { line: 'single' } },
  { name: 'booktabs: top and bottom of the body (\\midrule)', table: BOOK, packages: ['booktabs'], range: { top: 1, left: 0, bottom: 2, right: 2 }, preset: 'top-bottom', style: { line: 'single' } },
  { name: 'booktabs: bottom of two columns (\\cmidrule)', table: BOOK, packages: ['booktabs'], range: { top: 1, left: 1, bottom: 1, right: 2 }, preset: 'bottom', style: { line: 'single' } },
  { name: 'booktabs: double bottom (\\midrule\\midrule)', table: BOOK, packages: ['booktabs'], range: { top: 1, left: 0, bottom: 1, right: 2 }, preset: 'double-bottom', style: { line: 'single' } },
  { name: 'booktabs: thick box (\\specialrule, against booktabs)', table: BOOK, packages: ['booktabs'], range: inner, preset: 'thick-box', style: { line: 'single' } },
  { name: 'booktabs: red bottom', table: BOOK, packages: ['booktabs'], range: { top: 2, left: 0, bottom: 2, right: 2 }, preset: 'bottom', style: { line: 'single', colour: 'red' } },
  { name: 'booktabs: thick box in red', table: BOOK, packages: ['booktabs'], range: { top: 1, left: 0, bottom: 2, right: 2 }, preset: 'thick-box', style: { line: 'single', colour: 'red' } },
  { name: 'booktabs: double bottom in red, part of a row (\cmidrule, \morecmidrules)', table: BOOK, packages: ['booktabs'], range: { top: 1, left: 1, bottom: 1, right: 2 }, preset: 'double-bottom', style: { line: 'single', colour: 'red' } },
  { name: 'booktabs style in a plain table (the option)', table: PLAIN, packages: [], range: whole, preset: 'top-bottom', style: { line: 'single' }, o: { booktabs: true } },
  { name: 'spans: all, the whole table', table: SPANS, packages: ['multirow'], range: whole, preset: 'all', style: { line: 'single' } },
  { name: 'spans: thick box', table: SPANS, packages: ['multirow'], range: { top: 0, left: 0, bottom: 2, right: 1 }, preset: 'thick-box', style: { line: 'single' } },
];

/** Whether an edge lies inside a merged cell (between the columns of a \multicolumn, between the rows of a \multirow). */
function inside(g: Grid, e: Edge): boolean {
  if (e.kind === 'v') return g.rows[e.row]!.cells.some((c) => c.col < e.boundary && e.boundary < c.col + c.colSpan);
  if (e.boundary === 0 || e.boundary === g.rows.length) return false;
  return g.rows.some((gr) => gr.cells.some((c) => c.rowSpan > 1 && c.row < e.boundary && e.boundary < c.row + c.rowSpan && c.col <= e.col && e.col < c.col + c.colSpan));
}

/** Every edge of a map. */
function allEdges(m: BorderMap): Edge[] {
  const out: Edge[] = [];
  for (let k = 0; k <= m.rows; k++) for (let c = 0; c < m.columns; c++) out.push({ kind: 'h', boundary: k, col: c });
  for (let r = 0; r < m.rows; r++) for (let b = 0; b <= m.columns; b++) out.push({ kind: 'v', row: r, boundary: b });
  return out;
}

describe('borders typeset', () => {
  for (const c of CASES)
    it(c.name, { timeout: 120_000 }, async (ctx) => {
      if (!(await tree())) ctx.skip();
      const g = gridOf(parseTable(c.table));
      const r = setBorders(g, c.range, c.preset, c.style, c.o);
      if (!r.ok) throw new Error(r.why);
      const text = applyReplacements(c.table, r.replacements);
      const main = document(text, [...c.packages, ...(r.packages ?? [])]);
      const out = await typeset(main);
      expect(out.errors, `${c.name}:\n${text}`).toEqual([]);
      expect(out.page).not.toBeNull();
      // the rows, as SyncTeX gives them
      const g2 = gridOf(parseTable(text));
      const shape = shapeOf(g2)!;
      expect(shape, 'a shape to compare').not.toBeNull();
      const endLine = main.split('\n').findIndex((l) => l.startsWith('\\end{tabular}')) + 1;
      const m = matchShape(shape, alignmentsAt(out.sync!, tagOf(out.sync!, 'main.tex')!, endLine));
      expect(m.why, `${c.name}: the rows TeX made\n${text}`).toBeNull();
      const rows = shape.flatMap((s, k) => (s.kind === 'data' ? [m.alignment!.rows[k]!] : []));
      // the lines, as the page shows them
      const pix = new Pixels(out.page!);
      const map = bordersOf(g2);
      const wrong: string[] = [];
      for (const e of allEdges(map)) {
        // inside a merged cell no rule is drawn, and its text may cross the edge
        if (inside(g2, e)) continue;
        const l = edgeLine(map, e);
        const v = seen(pix, rows, e, l?.style === 'thick' ? Math.ceil(px(65536 * parseFloat(l.width ?? '1'))) : 0);
        const where = `${e.kind === 'h' ? `h ${e.boundary},${e.col}` : `v ${e.row},${e.boundary}`} ${l ? `${l.style}${l.width ? ` ${l.width}` : ''}${l.colour ? ` ${l.colour}` : ''}` : 'none'}`;
        if (!l) {
          if (v.cover > 0.1) wrong.push(`${where}: a line drawn (${v.cover.toFixed(2)})`);
          continue;
        }
        if (v.cover < 0.9) wrong.push(`${where}: no line drawn (${v.cover.toFixed(2)})`);
        else if (l.style === 'double' && v.lines < 2) wrong.push(`${where}: ${v.lines} line(s) drawn`);
        // (a thick \Xcline reaches into the row below, where tall letters may touch it: a second run)
        else if (l.style !== 'double' && v.lines !== 1 && !(l.style === 'thick' && e.kind === 'h')) wrong.push(`${where}: ${v.lines} lines drawn`);
        else if (l.style === 'thick' && v.width < px(65536 * parseFloat(l.width ?? '1')) - 1) wrong.push(`${where}: ${v.width}px across`);
        if (v.cover >= 0.9 && (l.colour === 'red') !== v.red) wrong.push(`${where}: ${v.red ? 'red' : 'not red'}`);
      }
      expect(wrong, `${c.name}\n${text}`).toEqual([]);
    });
});
