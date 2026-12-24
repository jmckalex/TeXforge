/**
 * What TeX made of a table, read from SyncTeX (docs/25 §5.2): the alignment's box tree, which the
 * engines write with `-synctex=-1` (TeXforge's preview runs always do), and the shape the parse
 * predicts for it, so that the two can be compared ("confirmed").
 *
 * In SyncTeX a tabular is an hbox holding a vbox (the alignment), whose hbox children are its rows,
 * whose children in turn are its cells: one box per column, a `\multicolumn{n}` being one box and
 * n − 1 void boxes, and a row shorter than the spec only the cells it has. Each `\cline` and each
 * `\cmidrule` makes a row too, as wide as the last column it reaches; `\hline`, the
 * booktabs rules and `\addlinespace` are `\noalign` material and leave no box. Each box carries its
 * place and size (x, y, width, height, depth in scaled points), which is how the window will place
 * its overlay: no marks are put in the cells, so what is measured is the table as written, whatever
 * its cells hold (siunitx columns, macros, any engine).
 */
import type { Grid } from './grid.ts';

export interface SyncBox {
  kind: 'vbox' | 'hbox';
  void: boolean;
  /** The input's tag (see `inputs`) and line. */
  tag: number;
  line: number;
  /** In scaled points: the reference point from the page's top left (y downwards), and the size. */
  x: number;
  y: number;
  W: number;
  H: number;
  D: number;
  children: SyncBox[];
}

export interface SyncPage {
  page: number;
  boxes: SyncBox[];
}

export interface SyncFile {
  /** Tag → file name, as SyncTeX names them. */
  inputs: Map<number, string>;
  pages: SyncPage[];
}

const BOX = /^([[(vh])(\d+),(\d+)(?:,-?\d+)?:(-?\d+),(-?\d+)(?::(-?\d+),(-?\d+),(-?\d+))?/;

/** Read an uncompressed SyncTeX file (`-synctex=-1`) into its pages' box trees. */
export function parseSynctex(text: string): SyncFile {
  const inputs = new Map<number, string>();
  const pages: SyncPage[] = [];
  let page: SyncPage | null = null;
  const stack: SyncBox[] = [];
  for (const line of text.split('\n')) {
    const c = line[0];
    if (c === undefined) continue;
    if (line.startsWith('Input:')) {
      const m = /^Input:(\d+):(.*)$/.exec(line);
      if (m) inputs.set(Number(m[1]), m[2]!);
      continue;
    }
    if (c === '{') {
      page = { page: Number(line.slice(1)), boxes: [] };
      pages.push(page);
      stack.length = 0;
      continue;
    }
    if (c === '}') {
      page = null;
      continue;
    }
    if (!page) continue;
    if (c === ']' || c === ')') {
      stack.pop();
      continue;
    }
    if (c !== '[' && c !== '(' && c !== 'v' && c !== 'h') continue;
    const m = BOX.exec(line);
    if (!m) continue;
    const box: SyncBox = {
      kind: c === '[' || c === 'v' ? 'vbox' : 'hbox',
      void: c === 'v' || c === 'h',
      tag: Number(m[2]),
      line: Number(m[3]),
      x: Number(m[4]),
      y: Number(m[5]),
      W: Number(m[6] ?? 0),
      H: Number(m[7] ?? 0),
      D: Number(m[8] ?? 0),
      children: [],
    };
    (stack.length ? stack[stack.length - 1]!.children : page.boxes).push(box);
    if (!box.void) stack.push(box);
  }
  return { inputs, pages };
}

/** The tag of the input whose name ends with `name` (`main.tex`), or null. */
export function tagOf(f: SyncFile, name: string): number | null {
  for (const [tag, file] of f.inputs) if (file === name || file.endsWith(`/${name}`) || file.endsWith(`/./${name}`)) return tag;
  return null;
}

export interface Alignment {
  page: number;
  box: SyncBox;
  /** The rows: the alignment's hbox children, in order. */
  rows: SyncBox[];
}

/** Whether a vbox looks like an alignment: hbox children (rows), none of whose children is a vbox at the top level only. */
function alignmentLike(b: SyncBox): boolean {
  return b.kind === 'vbox' && !b.void && b.children.some((r) => r.kind === 'hbox' && !r.void);
}

/**
 * The vboxes that may be the alignment of a table whose `\end{…}` is at line `line` of input `tag`
 * (TeX finishes the alignment there, and SyncTeX gives its box that line), in page order, the
 * outermost first when they nest: a paragraph cell's vbox may end on the same line, inside it.
 * `matchShape` picks the one that is the table's.
 */
export function alignmentsAt(f: SyncFile, tag: number, line: number): Alignment[] {
  const out: Alignment[] = [];
  const walk = (b: SyncBox, page: number): void => {
    if (b.tag === tag && b.line === line && alignmentLike(b)) out.push({ page, box: b, rows: b.children.filter((r) => r.kind === 'hbox') });
    for (const c of b.children) walk(c, page);
  };
  for (const p of f.pages) for (const b of p.boxes) walk(b, p.page);
  return out;
}

/** A row's slots: its children that are hboxes, a void one for each column a `\multicolumn` spans past its first. */
export const slotsOf = (row: SyncBox): { boxes: number; voids: number[] } => {
  const cells = row.children.filter((c) => c.kind === 'hbox');
  return { boxes: cells.length, voids: cells.flatMap((c, k) => (c.void ? [k] : [])) };
};

export interface ShapeRow {
  /** A data row (its index in the grid), or a rule row made by `\cline`/`\cmidrule`. */
  kind: 'data' | 'rule';
  row?: number;
  /** Slots: boxes plus void boxes. */
  slots: number;
  /** For data rows, the slots that are void (columns spanned by a `\multicolumn` past its first). */
  voids?: number[];
}

/**
 * The rows TeX makes of a table, from its grid: per boundary, a row for each `\cline` and each
 * `\cmidrule` (booktabs draws two on one line by backing up between their rows), as wide as the
 * last column it reaches; per logical row, one slot per column its cells take. Null when the table
 * has rows the parse does not lay out (shown rows, a spec it cannot count), rules whose rows are
 * not modelled (`\hhline`), or for longtable, whose rows go to the page one by one.
 */
export function predictShape(g: Grid): ShapeRow[] | null {
  if (/^(longtable|xltabular|supertabular|xtabular)/.test(g.table.env)) return null;
  // tabularray builds its table from boxes of its own, not one \halign (stage 7: not compared)
  if (g.table.tblr) return null;
  if (g.uncounted || g.table.begin === null || g.rows.some((r) => r.shown)) return null;
  if (g.boundaries.some((b) => b.some((r) => r.name === 'hhline' || r.name === 'Xcline' || r.name === 'cdashline'))) return null;
  const out: ShapeRow[] = [];
  const rules = (k: number): void => {
    for (const r of g.boundaries[k] ?? []) if ((r.name === 'cline' || r.name === 'cmidrule') && r.cols) out.push({ kind: 'rule', slots: r.cols[1] + 1 });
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

/** How the measured alignment compares with the prediction: null when they agree, else what differs. */
export function compareShape(predicted: readonly ShapeRow[], a: Alignment): string | null {
  if (predicted.length !== a.rows.length) return `${a.rows.length} rows in the alignment, ${predicted.length} predicted (${a.rows.map((r) => slotsOf(r).boxes).join(' ')} vs ${predicted.map((p) => p.slots).join(' ')})`;
  for (let k = 0; k < predicted.length; k++) {
    const p = predicted[k]!;
    const m = slotsOf(a.rows[k]!);
    if (m.boxes !== p.slots) return `row ${k + 1} (${p.kind}${p.row !== undefined ? ` ${p.row + 1}` : ''}): ${m.boxes} slots measured, ${p.slots} predicted`;
    if (p.kind === 'data' && p.voids && p.voids.join() !== m.voids.join()) return `row ${k + 1}: void slots ${m.voids.join(',') || 'none'} measured, ${p.voids.join(',') || 'none'} predicted`;
  }
  return null;
}

/** The first of the candidates whose shape is the predicted one; else the first candidate's difference (or that there is none). */
export function matchShape(predicted: readonly ShapeRow[], candidates: readonly Alignment[]): { alignment: Alignment | null; why: string | null } {
  if (!candidates.length) return { alignment: null, why: 'no alignment at the line in SyncTeX' };
  for (const a of candidates) if (compareShape(predicted, a) === null) return { alignment: a, why: null };
  return { alignment: null, why: compareShape(predicted, candidates[0]!) };
}
