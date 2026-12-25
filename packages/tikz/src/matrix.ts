/**
 * Matrices (docs/22 §8, stage 8a): a `\matrix … {…};` read as a grid, its cells matched to the nodes
 * the run made and placed on the canvas, and edits that keep the author's layout.
 *
 * The parser reads a `\matrix` with nothing else on its path as a node whose text is the cells; here
 * the cells are split: rows at `\\` (or `\pgfmatrixendrow`), cells at `&` (its `ampersand
 * replacement`, or `\pgfmatrixnextcell`), each outside braces, with an `[…]` after either kept as the
 * extra separation it is. A `matrix of nodes` (or `of math nodes`) cell is text with an optional
 * `|[options] (name)|` before it; another matrix's cell holds statements.
 *
 * Placing. The capture's records for a cell's nodes are made while the cell is typeset in a box of
 * its own, before pgf lays out the alignment: their anchors are the cell's, not the canvas's. pgf then
 * shifts each node by its cell's origin and by the matrix node's `text` anchor
 * (`\pgf@matrix@shift@nodes@initial`, `…@secondary`). `matrixCells` lays the grid out again as pgf
 * does, from each cell's extent (the soft paths it built: pgf's bounding box counts path points, not
 * line widths) and the separations, and checks the result against the matrix node's text box from
 * the run: the width and height must agree to 0.05 pt. When the separations cannot be read (a font
 * unit, a macro, `between origins`), the uniform ones that give the run's size are taken instead
 * (`placed: 'solved'`). A transformed matrix node (rotated, `transform shape`) is not placed.
 */
import type { CapNode, CapStatement, Pt } from './capture.ts';
import { softPath } from './capture.ts';
import type { Replacement } from './edit.ts';
import { setNodeText, setOption } from './edit.ts';
import { tidy } from './layout.ts';
import type { ItemMatch } from './match.ts';
import type { Item, NodeSpec, Option, Options, Span, Statement } from './parse.ts';
import { flatItems, nodeSpecs, parseItems, parseOptions, parsePicture } from './parse.ts';
import { changed, columnOf, csAt, groupEnd, isBlank, lengthPt, optionValue, setKey, trimTeX, trivia } from './texts.ts';

export interface MatrixCell {
  /** 1-based, as TikZ names cells (`m-2-3`). */
  row: number;
  column: number;
  /** From after the separator before it to the separator after it (or the row's end). */
  span: Span;
  /** Its content without blanks and comments at either end (empty: from = to). */
  content: Span;
  empty: boolean;
  /** A matrix of nodes: `|[options] (name)|` before the text. */
  prefix?: { span: Span; options?: Options; name?: { span: Span; text: string } };
  /** A matrix of nodes: the node's text (after the prefix), trimmed. */
  text?: Span;
  /** Another matrix: the cell's items. */
  items?: Item[];
  /** The separator after it (with an `[…]` after it), or null for a row's last cell. */
  next: Span | null;
}

export interface MatrixRow {
  row: number;
  /** From its first cell's start to after its end (`\\` and an `[…]` after it). */
  span: Span;
  cells: MatrixCell[];
  /** `\\` (or `\pgfmatrixendrow`) with an `[…]` after it; null when the row is not ended. */
  end: Span | null;
  /** The `[…]` after the end: an extra separation below the row. */
  gap?: Span;
}

export interface Matrix {
  statement: Statement;
  /** The matrix node: its options, name and `at`, its text the cells in braces. */
  spec: NodeSpec;
  kind: 'nodes' | 'math nodes' | 'cells';
  /** `(m)` or `name=m`; null for an unnamed matrix (TikZ lends one). */
  name: string | null;
  /** Between the braces. */
  body: Span;
  rows: MatrixRow[];
  /** The most cells in a row. */
  columns: number;
  /** The cell separator new cells are written with. */
  ampersand: string;
  rowSep: Option | null;
  columnSep: Option | null;
  /** `row 2/.style={…}`, `column 1/.style=…` and `row 1 column 2/.style` of the matrix's options. */
  rowStyles: Map<number, Option>;
  columnStyles: Map<number, Option>;
  cellStyles: Map<string, Option>;
  /** `nodes in empty cells`. */
  emptyNodes: boolean;
}

const optionsOfSpec = (spec: NodeSpec): Option[] => [...(spec.options?.list ?? []), ...(spec.options2?.list ?? [])];

/** A `\matrix` statement read as a grid; null when it is not one the parser read whole. */
export function readMatrix(text: string, st: Statement): Matrix | null {
  if (st.command !== 'matrix' || !st.whole) return null;
  const spec = st.ops[0];
  if (spec?.kind !== 'nodespec' || !spec.text) return null;
  const opts = optionsOfSpec(spec);
  const has = (k: string): boolean => opts.some((o) => o.key === k);
  const kind = has('matrix of math nodes') ? 'math nodes' : has('matrix of nodes') ? 'nodes' : 'cells';
  const named = opts.find((o) => o.key === 'name' && o.value);
  const name = spec.name?.text ?? (named?.value ? text.slice(named.value.from, named.value.to).trim() : null);
  const rep = opts.find((o) => o.key === 'ampersand replacement' && o.value);
  const amp = rep?.value ? text.slice(rep.value.from, rep.value.to).trim() : '&';
  const mx: Matrix = {
    statement: st,
    spec,
    kind,
    name,
    body: spec.text.inner,
    rows: [],
    columns: 0,
    ampersand: amp,
    rowSep: opts.find((o) => o.key === 'row sep') ?? null,
    columnSep: opts.find((o) => o.key === 'column sep') ?? null,
    rowStyles: new Map(),
    columnStyles: new Map(),
    cellStyles: new Map(),
    emptyNodes: has('nodes in empty cells'),
  };
  for (const o of opts) {
    const m = /^(?:row (\d+))?\s*(?:column (\d+))?\/\.(?:append )?style$/.exec(o.key);
    if (!m || (!m[1] && !m[2])) continue;
    if (m[1] && m[2]) mx.cellStyles.set(`${m[1]}-${m[2]}`, o);
    else if (m[1]) mx.rowStyles.set(Number(m[1]), o);
    else mx.columnStyles.set(Number(m[2]), o);
  }
  splitCells(text, mx);
  return mx;
}

/** What `splitCells` reads and fills: a matrix's grid, or a tikz-cd diagram's (docs/24 §2.4, cd.ts). */
export type MatrixGrid = Pick<Matrix, 'kind' | 'body' | 'ampersand' | 'rows' | 'columns'>;

/**
 * The separators of a matrix's body, outside braces: cells and rows. `skip`, given a control word's
 * position and name, may return where a unit that holds no separator ends (a tikz-cd `\arrow` with its
 * bracket and groups), or `at` to read on as usual.
 */
export function splitCells(text: string, mx: MatrixGrid, skip?: (at: number, name: string) => number): void {
  const { from, to } = mx.body;
  const ampCs = mx.ampersand.startsWith('\\') ? mx.ampersand.slice(1) : null;
  let rowStart = from;
  let cellStart = from;
  let cells: MatrixCell[] = [];
  const optionAfter = (j: number): number => {
    // pgf looks for `[` past blanks (\pgfutil@ifnextchar), not past a blank line
    let k = j;
    let nl = 0;
    while (k < to && isBlank(text[k]) && !(text[k] === '\n' && ++nl > 1)) k++;
    if (text[k] !== '[') return j;
    const g = groupEnd(text, k, to);
    return g < 0 ? j : g;
  };
  const cell = (end: number, next: Span | null): void => {
    const span = { from: cellStart, to: end };
    cells.push({ row: mx.rows.length + 1, column: cells.length + 1, span, content: trimTeX(text, span.from, span.to), empty: false, next });
  };
  let j = from;
  while (j < to) {
    const c = text[j]!;
    if (c === '%') {
      while (j < to && text[j] !== '\n') j++;
      continue;
    }
    if (c === '{') {
      const g = groupEnd(text, j, to);
      if (g < 0) break;
      j = g;
      continue;
    }
    if (c === '&' && mx.ampersand === '&') {
      const e = optionAfter(j + 1);
      cell(j, { from: j, to: e });
      cellStart = e;
      j = e;
      continue;
    }
    if (c === '\\') {
      const cs = csAt(text, j);
      const len = 1 + (cs?.length ?? 0);
      if (cs === '\\' || cs === 'pgfmatrixendrow') {
        const e = optionAfter(j + len);
        cell(j, null);
        const row: MatrixRow = { row: mx.rows.length + 1, span: { from: rowStart, to: e }, cells, end: { from: j, to: e } };
        if (e > j + len) row.gap = { from: text.indexOf('[', j + len), to: e };
        mx.rows.push(row);
        cells = [];
        rowStart = cellStart = e;
        j = e;
        continue;
      }
      if (cs === 'pgfmatrixnextcell' || (ampCs !== null && cs === ampCs)) {
        const e = optionAfter(j + len);
        cell(j, { from: j, to: e });
        cellStart = e;
        j = e;
        continue;
      }
      const past = cs && skip ? skip(j, cs) : j;
      j = past > j ? past : j + len;
      continue;
    }
    j++;
  }
  // what follows the last row's end: a row not ended, unless it is only blanks
  if (cells.length > 0 || trimTeX(text, cellStart, to).to > trimTeX(text, cellStart, to).from) {
    cell(to, null);
    mx.rows.push({ row: mx.rows.length + 1, span: { from: rowStart, to }, cells, end: null });
  }
  for (const row of mx.rows) {
    // an empty row before `}` written as `\\` alone is a row of one empty cell: TikZ makes it so too
    for (const cl of row.cells) readCell(text, mx, cl);
    mx.columns = Math.max(mx.columns, row.cells.length);
  }
}

function readCell(text: string, mx: Pick<Matrix, 'kind'>, cl: MatrixCell): void {
  cl.empty = cl.content.from === cl.content.to;
  if (cl.empty) {
    // an empty cell's place: after one blank following the separator (on a line of its own: where the separator is)
    const nl = text.lastIndexOf('\n', cl.span.to - 1);
    const at = nl >= cl.span.from ? cl.span.to : isBlank(text[cl.span.from]) && cl.span.from < cl.span.to ? cl.span.from + 1 : cl.span.from;
    cl.content = { from: at, to: at };
  }
  if (mx.kind === 'cells') {
    cl.items = parseItems(text, cl.span.from, cl.span.to);
    return;
  }
  let t = cl.content.from;
  if (text[t] === '|') {
    const close = text.indexOf('|', t + 1);
    if (close > 0 && close < cl.content.to) {
      const prefix: NonNullable<MatrixCell['prefix']> = { span: { from: t, to: close + 1 } };
      let k = t + 1;
      for (;;) {
        while (k < close && isBlank(text[k])) k++;
        if (text[k] === '[' && !prefix.options) {
          const o = parseOptions(text, k, close);
          if (!o) break;
          prefix.options = o;
          k = o.span.to;
        } else if (text[k] === '(' && !prefix.name) {
          const g = groupEnd(text, k, close);
          if (g < 0) break;
          prefix.name = { span: { from: k, to: g }, text: text.slice(k + 1, g - 1).trim() };
          k = g;
        } else break;
      }
      cl.prefix = prefix;
      t = close + 1;
    }
  }
  const sp = trimTeX(text, t, cl.content.to);
  cl.text = sp.from === sp.to ? { from: t, to: t } : sp;
}

/** The cells in row-major order. */
export const cellsOf = (mx: Matrix): MatrixCell[] => mx.rows.flatMap((r) => r.cells);

/** The cell at a row and column (1-based), or null. */
export const cellAt = (mx: Matrix, row: number, column: number): MatrixCell | null => mx.rows[row - 1]?.cells[column - 1] ?? null;

/** The name TikZ gives a cell's node in a matrix of nodes (`m-2-3`): its `|(name)|`, else the matrix's name and place. */
export function cellName(mx: Matrix, cl: MatrixCell, lent: string | null = null): string | null {
  if (cl.prefix?.name) return cl.prefix.name.text;
  const m = mx.name ?? lent;
  return m && mx.kind !== 'cells' ? `${m}-${cl.row}-${cl.column}` : null;
}

/** A reference to a matrix's cell by the name TikZ gives it (`m-2-3`). */
export interface CellReference {
  /** The name as written, from the matrix's name to the column's last digit (parentheses and anchor outside). */
  span: Span;
  row: number;
  column: number;
  /** The row's digits and the column's. */
  rowSpan: Span;
  columnSpan: Span;
}

/** Comments: from an unescaped `%` to the end of its line. */
function commentSpans(text: string): Span[] {
  const out: Span[] = [];
  for (let j = 0; j < text.length; j++) {
    if (text[j] === '\\') j++;
    else if (text[j] === '%') {
      const e = text.indexOf('\n', j);
      const to = e < 0 ? text.length : e;
      out.push({ from: j, to });
      j = to;
    }
  }
  return out;
}

/** The node texts of a picture's statements, a matrix of nodes' cell texts among them: data, where a name is no reference. */
function nodeTexts(text: string): Span[] {
  const out: Span[] = [];
  const walk = (items: readonly Item[]): void => {
    for (const { item } of flatItems(items)) {
      if (item.kind !== 'statement') continue;
      const mx = item.command === 'matrix' ? readMatrix(text, item) : null;
      if (!mx) {
        // a matrix not read whole: its whole body
        for (const spec of nodeSpecs(item)) if (spec.text) out.push(spec.text.inner);
        continue;
      }
      for (const cl of cellsOf(mx)) {
        if (cl.text) out.push(cl.text);
        if (cl.items) walk(cl.items);
      }
    }
  };
  const pic = parsePicture(text);
  walk(pic.begin ? pic.items : parseItems(text, 0, text.length));
  return out;
}

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * The references in a picture's text to a matrix of nodes' cells by the names TikZ gives them: the
 * matrix's name and the last two `-<digits>` (`my-m-2-3`), wherever a node name goes (`(m-2-1)`,
 * `(m-2-1.north)`, calc, `(m-1-1 |- m-2-2)`, `fit=(…)`, `of m-2-1`, a `\foreach` list). Only a cell
 * that exists and has that name counts: one named `|(x)|` or `|[name=x]|` is x alone (TikZ's
 * `name=m-r-c` comes first and is overridden). Left out: comments, node texts (cells' too), names
 * built with a macro (`m-\i-1`); none for an unnamed matrix or one not of nodes (no automatic names).
 */
export function cellReferences(text: string, mx: Matrix): CellReference[] {
  if (!mx.name || mx.kind === 'cells') return [];
  const skip = [...commentSpans(text), ...nodeTexts(text)];
  // before: what can come before a node name (`(`, `{`, `,`, `=`, a blank; `--`, `|-`, `-|` of the intersection forms); after: an anchor, the end, those forms
  const re = new RegExp(`(?:^|(?<=[\\s({,=|])|(?<=[-|]-))${escapeRe(mx.name)}-(\\d+)-(\\d+)(?=[\\s).,;}\\]|]|-[-|]|$)`, 'g');
  const out: CellReference[] = [];
  for (const m of text.matchAll(re)) {
    const from = m.index;
    const to = from + m[0].length;
    if (skip.some((s) => s.from < to && from < s.to)) continue;
    const row = Number(m[1]);
    const column = Number(m[2]);
    const cl = cellAt(mx, row, column);
    // `m-01-1` is not a cell's name; nor is `m-2-1` when that cell is named otherwise
    if (!cl || m[0] !== `${mx.name}-${row}-${column}` || cl.prefix?.name || cl.prefix?.options?.list.some((o) => o.key === 'name')) continue;
    const columnFrom = to - m[2]!.length;
    const rowFrom = columnFrom - 1 - m[1]!.length;
    out.push({ span: { from, to }, row, column, rowSpan: { from: rowFrom, to: rowFrom + m[1]!.length }, columnSpan: { from: columnFrom, to } });
  }
  return out;
}

/**
 * The references (`cellReferences`) to the cells of one row or column: those `deleteRow` or
 * `deleteColumn` would leave naming no cell (they are left as written), for the window to say so.
 * A row's only cell is not deleted by `deleteColumn`, so not counted.
 */
export function referencesTo(text: string, mx: Matrix, which: 'row' | 'column', n: number): CellReference[] {
  return cellReferences(text, mx).filter((r) => (which === 'row' ? r.row === n : r.column === n && mx.rows[r.row - 1]!.cells.length > 1));
}

/**
 * An edit's replacements with the references to the cells it moves renumbered (`which` from `from`
 * on by +1; after `from` by -1, the deleted one's left), tidied. A reference inside text the edit
 * replaces (a deleted cell's prefix) is left to it.
 */
function withReferences(text: string, mx: Matrix, reps: Replacement[], which: 'row' | 'column', from: number, by: 1 | -1): Replacement[] | null {
  const moved: Replacement[] = [];
  for (const ref of cellReferences(text, mx)) {
    const n = which === 'row' ? ref.row : ref.column;
    if (by === 1 ? n < from : n <= from) continue;
    if (reps.some((r) => r.from < ref.span.to && ref.span.from < r.to)) continue;
    const sp = which === 'row' ? ref.rowSpan : ref.columnSpan;
    moved.push({ from: sp.from, to: sp.to, insert: String(n + by) });
  }
  return tidy(text, [...reps, ...moved]);
}

const labels = (list: readonly Option[]): number => list.filter((o) => o.key === 'label' || o.key === 'pin').length;

/** How many nodes a cell's items make (their node parts, labels and pins), or null when one of its items may make nodes the parse cannot count. */
function cellNodeCount(cl: MatrixCell): number | null {
  let n = 0;
  for (const { item } of flatItems(cl.items ?? [])) {
    if (item.kind === 'scope') continue;
    if (item.kind === 'opaque') {
      if (item.what === 'text' || item.what === 'definition') continue;
      return null;
    }
    if (!item.whole) return null;
    for (const spec of nodeSpecs(item)) n += 1 + labels([...(spec.options?.list ?? []), ...(spec.options2?.list ?? [])]);
  }
  return n;
}

/** The nodes a cell makes: a node cell's node and its labels, or its statements' nodes; null when unknown. */
function nodesOfCell(mx: Matrix, cl: MatrixCell): number | null {
  if (mx.kind === 'cells') return cellNodeCount(cl);
  if (cl.empty && !cl.prefix && !mx.emptyNodes) return 0;
  return 1 + labels(cl.prefix?.options?.list ?? []);
}

/** How many nodes a matrix's cells make (before the matrix node, in the run's order); null when the parse cannot say. */
export function matrixCellNodes(text: string, st: Statement): number | null {
  const mx = readMatrix(text, st);
  if (!mx) return null;
  // a style that gives every cell a label, or nodes made by a style or a macro, would make more
  if (optionsOfSpec(mx.spec).some((o) => /^(?:nodes|every cell|cells)$/.test(o.key) && o.value && /\b(?:label|pin)\s*=/.test(text.slice(o.value.from, o.value.to)))) return null;
  let n = 0;
  for (const cl of cellsOf(mx)) {
    const k = nodesOfCell(mx, cl);
    if (k === null) return null;
    n += k;
  }
  return n;
}

// ---------------------------------------------------------------- matching and placing

export interface CellMatch {
  cell: MatrixCell;
  /** Its nodes as the run made them (the first is a node cell's own), anchors and outline on the canvas when the matrix is placed. */
  nodes: CapNode[];
  /** Its extent on the canvas (pgf's: the points of the paths it built); null when not placed, or an empty cell. */
  box: { minx: number; miny: number; maxx: number; maxy: number } | null;
  /** The run's statements for it (in its own coordinates, as the capture has them). */
  statements: CapStatement[];
}

export interface MatrixMatch {
  matrix: Matrix;
  /** The matrix node as the run made it. */
  node: CapNode | null;
  cells: CellMatch[];
  /** exact: laid out with the separations read and found the run's size; solved: with separations found from the run's size; null: not placed. */
  placed: 'exact' | 'solved' | null;
  why: string | null;
}

type Box = [number, number, number, number];

/** The extent of soft paths (pgf's: every point, supports included; a rectangle by its corners). */
function extent(paths: Array<string | null>): Box | null {
  let b: Box | null = null;
  const add = (x: number, y: number): void => {
    b = b ? [Math.min(b[0], x), Math.min(b[1], y), Math.max(b[2], x), Math.max(b[3], y)] : [x, y, x, y];
  };
  for (const p of paths) {
    if (!p) continue;
    let corner: Pt | null = null;
    for (const [kind, x, y] of softPath(p)) {
      if (kind === 'rectcorner') {
        corner = [x, y];
        add(x, y);
      } else if (kind === 'rectsize' && corner) {
        add(corner[0] + x, corner[1] + y);
        corner = null;
      } else if (kind !== 'closepath') add(x, y);
    }
  }
  return b;
}

function statementPaths(s: CapStatement, out: Array<string | null>): void {
  out.push(s.path);
  for (const n of s.nodes) out.push(n.outline);
  for (const c of s.children) statementPaths(c, out);
}

const WIDTHS: Record<string, number> = { 'ultra thin': 0.1, 'very thin': 0.2, thin: 0.4, semithick: 0.6, thick: 0.8, 'very thick': 1.2, 'ultra thick': 1.6 };

/** Half the line width a cell's text sets last (`thick`, `line width=…`); TikZ's 0.4pt when it sets none. */
function halfWidth(text: string): number {
  let w = 0.4;
  for (const m of text.matchAll(/(ultra thin|very thin|thin|semithick|very thick|ultra thick|thick|line width\s*=\s*([^,\]}]+))/g)) {
    if (m[2]) w = lengthPt(m[2].trim()) ?? w;
    else w = WIDTHS[m[1]!] ?? w;
  }
  return w / 2;
}

/**
 * The extents of a statement's stroked paths, each grown by half the line width (pgf counts a stroked
 * path so): a node's outline by its outer sep (half the line width unless set), another path by `half`.
 */
function strokedBoxes(s: CapStatement, half: number, out: Box[]): void {
  const uses = s.uses.filter((u) => u === 'stroke' || u === 'fill' || u === 'fillstroke' || u === 'discard');
  s.drawn.forEach((p, i) => {
    const u = uses[i];
    if (u !== 'stroke' && u !== 'fillstroke') return;
    const b = extent([p]);
    if (!b) return;
    const n = s.nodes.find((x) => x.outline === p);
    const e = n?.anchors.east;
    const h = n && e && e[0] - b[2] >= 0 && e[0] - b[2] < 5 ? e[0] - b[2] : half;
    out.push([b[0] - h, b[1] - h, b[2] + h, b[3] + h]);
  });
  for (const c of s.children) strokedBoxes(c, half, out);
}

const union = (a: Box | null, b: Box | null): Box | null => (!a ? b : !b ? a : [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])]);

const shiftPath = (p: string | null, d: Pt): string | null =>
  p === null ? null : p.replace(/\{(-?[\d.]+)pt\}\{(-?[\d.]+)pt\}/g, (all, x: string, y: string, off: number) => {
    // a rectangle's size is not a point
    if (p.slice(Math.max(0, off - 12), off).endsWith('rectsizetoken ')) return all;
    return `{${(Number(x) + d[0]).toFixed(5)}pt}{${(Number(y) + d[1]).toFixed(5)}pt}`;
  });

/** A node moved by d on the canvas: anchors, its matrix's shift and its outline. */
export function shiftNode(n: CapNode, d: Pt): CapNode {
  const anchors: Record<string, Pt> = Object.create(null);
  for (const [k, p] of Object.entries(n.anchors)) anchors[k] = [p[0] + d[0], p[1] + d[1]];
  const matrix = n.matrix ? ([n.matrix[0], n.matrix[1], n.matrix[2], n.matrix[3], n.matrix[4] + d[0], n.matrix[5] + d[1]] as CapNode['matrix']) : null;
  return { ...n, anchors, matrix, outline: shiftPath(n.outline, d) };
}

/** The extra separation an `[…]` after a separator gives, in pt (0 without one); null when it cannot be read. */
function extraPt(text: string, sp: Span | null | undefined): number | null {
  if (!sp) return 0;
  const b = text.indexOf('[', sp.from);
  if (b < 0 || b >= sp.to) return 0;
  return lengthPt(text.slice(b + 1, sp.to - 1));
}

/** A `row sep` or `column sep` as written, in pt (0 when absent); null when it cannot be read. */
function sepPt(text: string, o: Option | null): number | null {
  if (!o) return 0;
  if (!o.value) return null;
  return lengthPt(text.slice(o.value.from, o.value.to));
}

/** A matrix's cells matched to the run's nodes and placed on the canvas. */
export function matrixCells(text: string, mx: Matrix, m: ItemMatch): MatrixMatch {
  const out: MatrixMatch = { matrix: mx, node: null, cells: cellsOf(mx).map((cell) => ({ cell, nodes: [], box: null, statements: [] })), placed: null, why: null };
  const c = m.statements[0];
  if (m.statements.length !== 1 || !c) return { ...out, why: 'the run made no matrix for it' };
  let count = 0;
  const per: number[] = [];
  for (const cm of out.cells) {
    const k = nodesOfCell(mx, cm.cell);
    if (k === null) return { ...out, why: "a cell's nodes cannot be counted from its text" };
    per.push(k);
    count += k;
  }
  if (c.allNodes.length < count + 1) return { ...out, why: `${c.allNodes.length} nodes where ${count + 1} were read` };
  out.node = c.allNodes[count]!;
  // nodes, in order; a cell's statements: a node cell's is the node's own, another's are its path statements
  let k = 0;
  let s = 0;
  out.cells.forEach((cm, i) => {
    cm.nodes = c.allNodes.slice(k, k + per[i]!);
    k += per[i]!;
    const statements = mx.kind === 'cells' ? flatItems(cm.cell.items ?? []).filter((x) => x.item.kind === 'statement').length : cm.nodes.length > 0 ? 1 : 0;
    cm.statements = c.children.slice(s, s + statements);
    s += statements;
  });
  if (s !== c.children.length) return { ...out, why: `${c.children.length} statements in the cells where ${s} were read` };
  // the layout
  const node = out.node;
  const t = node.anchors.text;
  const mt = node.matrix;
  if (!t) return { ...out, why: 'the matrix node has no text anchor' };
  if (mt && (Math.abs(mt[0] - 1) > 1e-4 || Math.abs(mt[3] - 1) > 1e-4 || Math.abs(mt[1]) > 1e-4 || Math.abs(mt[2]) > 1e-4)) return { ...out, why: 'the matrix is turned or scaled: its cells are not placed' };
  const boxes = out.cells.map((cm) => {
    const paths: Array<string | null> = [];
    for (const st of cm.statements) statementPaths(st, paths);
    if (mx.kind !== 'cells') for (const n of cm.nodes) paths.push(n.outline);
    const stroked: Box[] = [];
    const half = halfWidth(text.slice(cm.cell.span.from, cm.cell.span.to));
    for (const st of cm.statements) strokedBoxes(st, half, stroked);
    return stroked.reduce<Box | null>(union, extent(paths)) ?? ([0, 0, 0, 0] as Box);
  });
  const placed = layout(text, mx, boxes, node);
  if (!placed) return { ...out, why: "the cells' extents and separations do not give the matrix's size" };
  out.placed = placed.how;
  out.cells.forEach((cm, i) => {
    const d: Pt = [placed.x[cm.cell.column - 1]! + t[0], placed.y[cm.cell.row - 1]! + t[1]];
    cm.nodes = cm.nodes.map((n) => shiftNode(n, d));
    const b = boxes[i]!;
    cm.box = cm.cell.empty && !cm.nodes.length ? null : { minx: b[0] + d[0], miny: b[1] + d[1], maxx: b[2] + d[0], maxy: b[3] + d[1] };
  });
  return out;
}

/**
 * The cells' origins (x per column, y per row, from the text box's left end of the last row's
 * baseline) as pgf computes them (\pgf@matrix@compute@origin), checked against the run's text box.
 */
function layout(text: string, mx: Matrix, boxes: Box[], node: CapNode): { x: number[]; y: number[]; how: 'exact' | 'solved' } | null {
  const cells = cellsOf(mx);
  const nr = mx.rows.length;
  const nc = mx.columns;
  if (nr === 0 || nc === 0) return null;
  const minx = new Array<number>(nc).fill(Infinity);
  const maxx = new Array<number>(nc).fill(-Infinity);
  const maxy = new Array<number>(nr).fill(0);
  const miny = new Array<number>(nr).fill(0);
  cells.forEach((cl, i) => {
    const [x0, y0, x1, y1] = boxes[i]!;
    const c = cl.column - 1;
    const r = cl.row - 1;
    minx[c] = Math.min(minx[c]!, x0);
    maxx[c] = Math.max(maxx[c]!, x1);
    maxy[r] = Math.max(maxy[r]!, y1);
    miny[r] = Math.min(miny[r]!, y0);
  });
  // the extra separations: a column's from the first row that reaches it (`&[…]`), a row's from its `\\[…]`
  const colExtra = new Array<number>(nc).fill(0);
  const seen = new Array<boolean>(nc).fill(false);
  for (const row of mx.rows)
    row.cells.forEach((cl, k) => {
      if (k + 1 < nc && cl.next && !seen[k + 1]) {
        seen[k + 1] = true;
        colExtra[k + 1] = extraPt(text, cl.next) ?? NaN;
      }
    });
  const rowExtra = mx.rows.map((r) => extraPt(text, r.gap ?? null) ?? NaN);
  if (colExtra.some(Number.isNaN) || rowExtra.some(Number.isNaN)) return null;
  const place = (colSep: number, rowSep: number): { x: number[]; y: number[]; wd: number; ht: number; dp: number } => {
    const x = [-minx[0]!];
    for (let c = 1; c < nc; c++) x.push(x[c - 1]! + maxx[c - 1]! - minx[c]! + colSep + colExtra[c]!);
    const y = new Array<number>(nr).fill(0);
    for (let r = nr - 2; r >= 0; r--) y[r] = y[r + 1]! + maxy[r + 1]! - miny[r]! + rowSep + rowExtra[r]!;
    return { x, y, wd: x[nc - 1]! + maxx[nc - 1]!, ht: y[0]! + maxy[0]!, dp: -miny[nr - 1]! };
  };
  const want = node.text;
  const ok = (p: { wd: number; ht: number; dp: number }): boolean => Math.abs(p.wd - want.wd) < 0.05 && Math.abs(p.ht - want.ht) < 0.05 && Math.abs(p.dp - want.dp) < 0.05;
  const cs = /between (origins|borders)/.test(mx.columnSep?.value ? text.slice(mx.columnSep.value.from, mx.columnSep.value.to) : '') ? null : sepPt(text, mx.columnSep);
  const rs = /between (origins|borders)/.test(mx.rowSep?.value ? text.slice(mx.rowSep.value.from, mx.rowSep.value.to) : '') ? null : sepPt(text, mx.rowSep);
  if (cs !== null && rs !== null) {
    const p = place(cs, rs);
    if (ok(p)) return { x: p.x, y: p.y, how: 'exact' };
  }
  // the separations the run's size asks for, the same between every two columns (rows)
  const zero = place(0, 0);
  const colSep = nc > 1 ? (want.wd - zero.wd) / (nc - 1) : 0;
  const rowSep = nr > 1 ? (want.ht - zero.ht) / (nr - 1) : 0;
  const p = place(colSep, rowSep);
  return ok(p) && colSep > -1e-3 && rowSep > -1e-3 ? { x: p.x, y: p.y, how: 'solved' } : null;
}

// ---------------------------------------------------------------- edits

/** The separators' columns of a row on lines of its own, for alignment: the column of each separator and of its end. */
function sepColumns(text: string, row: MatrixRow): number[] | null {
  if (!rowStart(text, row).own) return null;
  const cols = row.cells.filter((c) => c.next).map((c) => columnOf(text, c.next!.from).col);
  if (row.end) cols.push(columnOf(text, row.end.from).col);
  return cols;
}

/** Whether a separator's column is shared with another row (the author aligned the `&`s). */
function aligned(text: string, mx: Matrix, row: MatrixRow, k: number): boolean {
  const mine = sepColumns(text, row)?.[k];
  if (mine === undefined) return false;
  return mx.rows.some((r) => r !== row && sepColumns(text, r)?.[k] === mine && r.cells.length === row.cells.length);
}

/**
 * Text replacing a span in a cell, the blanks after it taken or given so that the separator after it
 * stays in its column when the author aligned the columns (and the blanks allow it).
 */
function inCell(text: string, mx: Matrix, cl: MatrixCell, at: Span, insert: string): Replacement[] {
  const rep: Replacement = { from: at.from, to: at.to, insert };
  const row = mx.rows[cl.row - 1]!;
  const after = cl.next ?? (cl.column === row.cells.length ? row.end : null);
  if (!after || !aligned(text, mx, row, cl.column - 1)) return changed(text, [rep]);
  let blanks = 0;
  while (at.to + blanks < after.from && (text[at.to + blanks] === ' ' || text[at.to + blanks] === '\t')) blanks++;
  if (at.to + blanks !== after.from) return changed(text, [rep]);
  const delta = insert.length - (at.to - at.from);
  if (delta > 0) {
    const take = Math.min(delta, blanks - 1);
    if (take > 0) rep.to = at.to + take;
  } else if (delta < 0) rep.insert = insert + ' '.repeat(-delta);
  return changed(text, [rep]);
}

/**
 * A cell's text: a matrix of nodes' node text (an empty cell gets it at its place); another
 * matrix's cell with one node, that node's text. Null when the cell does not exist or holds no single node.
 */
export function setCellText(text: string, mx: Matrix, row: number, column: number, value: string): Replacement[] | null {
  const cl = cellAt(mx, row, column);
  if (!cl) return null;
  if (mx.kind === 'cells') {
    const specs = flatItems(cl.items ?? []).flatMap((x) => (x.item.kind === 'statement' ? nodeSpecs(x.item) : []));
    if (specs.length !== 1 || !specs[0]!.text) return null;
    return setNodeText(text, specs[0]!, value);
  }
  if (cl.empty && !cl.prefix) return inCell(text, mx, cl, cl.text!, spaced(text, cl.text!.from, value));
  return inCell(text, mx, cl, cl.text!, value);
}

/** Text put at a place between blanks: a blank added on a side that has none. */
function spaced(text: string, at: number, value: string): string {
  return `${isBlank(text[at - 1]) ? '' : ' '}${value}${isBlank(text[at]) ? '' : ' '}`;
}

/** A cell's node's name: `|(name)|` in a matrix of nodes (added, or replaced), `(name)` of another matrix's single node. */
export function setCellName(text: string, mx: Matrix, row: number, column: number, name: string): Replacement[] | null {
  const cl = cellAt(mx, row, column);
  if (!cl || !/^[^\s()|,;{}[\]]+(?: [^\s()|,;{}[\]]+)*$/.test(name)) return null;
  if (mx.kind === 'cells') {
    const specs = flatItems(cl.items ?? []).flatMap((x) => (x.item.kind === 'statement' ? nodeSpecs(x.item) : []));
    const spec = specs.length === 1 ? specs[0]! : null;
    if (!spec) return null;
    if (spec.name) return changed(text, [{ from: spec.name.span.from + 1, to: spec.name.span.to - 1, insert: name }]);
    const at = spec.options?.span.to ?? spec.wordSpan?.to ?? spec.span.from;
    return [{ from: at, to: at, insert: spec.options || spec.wordSpan ? ` (${name})` : `(${name}) ` }];
  }
  const p = cl.prefix;
  if (p?.name) return changed(text, [{ from: p.name.span.from + 1, to: p.name.span.to - 1, insert: name }]);
  if (p) {
    const at = p.options ? p.options.span.to : p.span.from + 1;
    return [{ from: at, to: at, insert: p.options ? ` (${name})` : `(${name})` }];
  }
  return inCell(text, mx, cl, { from: cl.text!.from, to: cl.text!.from }, cl.empty ? spaced(text, cl.text!.from, `|(${name})|`) : `|(${name})| `);
}

/** `row sep` or `column sep` of the matrix: set, or (null) removed. */
export function setMatrixSep(text: string, mx: Matrix, which: 'row' | 'column', value: string | null): Replacement[] {
  const key = `${which} sep`;
  if (mx.spec.options) return setOption(text, mx.statement, key, value);
  return setKey(text, undefined, mx.statement.commandSpan.to, key, value);
}

/** The extra separation below a row (`\\[2mm]`): set, or (null) removed. Null when the row has no end. */
export function setRowGap(text: string, mx: Matrix, row: number, value: string | null): Replacement[] | null {
  const r = mx.rows[row - 1];
  if (!r?.end) return null;
  if (r.gap) return value === null ? [{ from: r.gap.from, to: r.gap.to, insert: '' }] : changed(text, [{ from: r.gap.from + 1, to: r.gap.to - 1, insert: value }]);
  if (value === null) return [];
  const at = r.end.from + (text.startsWith('\\\\', r.end.from) ? 2 : '\\pgfmatrixendrow'.length);
  return [{ from: at, to: at, insert: `[${value}]` }];
}

/** `row N/.style` and `column N/.style` keys renumbered when rows or columns move (`by` +1 or -1 from `from` on; `drop` the deleted one's). */
function renumber(text: string, mx: Matrix, which: 'row' | 'column', from: number, by: 1 | -1): Replacement[] {
  const out: Replacement[] = [];
  const re = which === 'row' ? /(row )(\d+)/ : /(column )(\d+)/;
  for (const o of optionsOfSpec(mx.spec)) {
    if (!/\/\.(?:append )?style$/.test(o.key)) continue;
    const key = text.slice(o.keySpan.from, o.keySpan.to);
    const m = re.exec(key);
    if (!m) continue;
    const n = Number(m[2]);
    if (by === -1 && n === from) {
      out.push(...removeStyle(mx, o));
      continue;
    }
    if (n < from) continue;
    const at = o.keySpan.from + m.index + m[1]!.length;
    out.push({ from: at, to: at + m[2]!.length, insert: String(n + by) });
  }
  return out;
}

function removeStyle(mx: Matrix, o: Option): Replacement[] {
  const list = [mx.spec.options, mx.spec.options2].find((l) => l?.list.includes(o));
  if (!list) return [];
  const i = list.list.indexOf(o);
  const next = list.list[i + 1];
  const prev = list.list[i - 1];
  if (next) return [{ from: o.span.from, to: next.span.from, insert: '' }];
  if (prev) return [{ from: prev.span.to, to: o.span.to, insert: '' }];
  return [{ from: list.span.from, to: list.span.to, insert: '' }];
}

/** Where a row's text begins (past blanks and comments), and whether it begins a line. */
function rowStart(text: string, row: MatrixRow): { at: number; own: boolean; lineStart: number } {
  const at = trivia(text, row.span.from, row.span.to);
  const c = columnOf(text, at);
  return { at, own: c.first, lineStart: c.lineStart };
}

/** A new row's text, laid out as `like` is (its cells' and separators' columns, its indentation), or for one line. */
function rowText(text: string, mx: Matrix, like: MatrixRow, values: readonly string[]): { line: string; own: boolean } {
  const amp = mx.ampersand;
  const end = like.end && text.startsWith('\\pgfmatrixendrow', like.end.from) ? '\\pgfmatrixendrow' : '\\\\';
  const start = rowStart(text, like);
  if (!start.own) return { line: `${values.join(` ${amp} `)} ${end}`, own: false };
  const col = (at: number): number => columnOf(text, at).col;
  let line = text.slice(start.lineStart, start.at);
  const pad = (c: number): void => {
    if (line.length < c) line += ' '.repeat(c - line.length);
  };
  const blank = (): void => {
    if (!/[ \t]$/.test(line)) line += ' ';
  };
  values.forEach((v, k) => {
    const cl = like.cells[k];
    if (k > 0) {
      const sep = like.cells[k - 1]?.next;
      if (sep) pad(col(sep.from));
      blank();
      line += amp;
      blank();
    }
    if (cl && !cl.empty) pad(col(cl.content.from));
    line += v;
  });
  if (like.end && values.length === like.cells.length) pad(col(like.end.from));
  blank();
  return { line: line + end, own: true };
}

/** A row inserted before row `at` (rows + 1: after the last), its cells `values` (empty ones by default), laid out as its neighbour; the references to the cells below renumbered (`cellReferences`). */
export function insertRow(text: string, mx: Matrix, at: number, values?: readonly string[]): Replacement[] | null {
  if (at < 1 || at > mx.rows.length + 1 || mx.rows.length === 0) return null;
  const like = mx.rows[Math.min(at, mx.rows.length) - 1]!;
  const vals = values ?? new Array<string>(Math.max(1, like.cells.length)).fill('');
  const { line, own } = rowText(text, mx, like, vals);
  const styles = renumber(text, mx, 'row', at, 1);
  const start = rowStart(text, like);
  if (at <= mx.rows.length) return withReferences(text, mx, [own ? { from: start.lineStart, to: start.lineStart, insert: `${line}\n` } : { from: start.at, to: start.at, insert: `${line} ` }, ...styles], 'row', at, 1);
  if (!like.end) return null;
  return withReferences(text, mx, [{ from: like.end.to, to: like.end.to, insert: own ? `\n${line}` : ` ${line}` }, ...styles], 'row', at, 1);
}

/** A row deleted, with its line when it is on lines of its own; the references to the cells below renumbered, those to its own left (`referencesTo`). */
export function deleteRow(text: string, mx: Matrix, row: number): Replacement[] | null {
  const r = mx.rows[row - 1];
  if (!r || mx.rows.length === 1) return null;
  const start = rowStart(text, r);
  let to = r.span.to;
  const styles = renumber(text, mx, 'row', row, -1);
  if (start.own) {
    let k = to;
    while (k < text.length && (text[k] === ' ' || text[k] === '\t')) k++;
    if (text[k] === '\n') return withReferences(text, mx, [{ from: start.lineStart, to: k + 1, insert: '' }, ...styles], 'row', row, -1);
  }
  while (to < mx.body.to && (text[to] === ' ' || text[to] === '\t')) to++;
  return withReferences(text, mx, [{ from: start.at, to, insert: '' }, ...styles], 'row', row, -1);
}

/** A column inserted before column `at` (columns + 1: after the last) in every row long enough, its cells `values[row - 1]`, padded alike so aligned columns stay aligned; the references to the cells after it renumbered. */
export function insertColumn(text: string, mx: Matrix, at: number, values?: readonly string[]): Replacement[] | null {
  if (at < 1 || at > mx.columns + 1) return null;
  const amp = mx.ampersand;
  const vals = mx.rows.map((_, i) => values?.[i] ?? '');
  const width = Math.max(...vals.map((v) => v.length));
  const out: Replacement[] = [];
  mx.rows.forEach((row, i) => {
    const v = vals[i]!.padEnd(width);
    const cl = row.cells[at - 1];
    if (cl) {
      out.push({ from: cl.content.from, to: cl.content.from, insert: `${v} ${amp} ` });
      return;
    }
    const prev = row.cells[at - 2];
    if (!prev || row.cells.length !== at - 1) return;
    const where = row.end ? row.end.from : prev.span.to;
    const before = isBlank(text[where - 1]) ? '' : ' ';
    out.push({ from: where, to: where, insert: `${before}${amp} ${v} ` });
  });
  return withReferences(text, mx, [...out, ...renumber(text, mx, 'column', at, 1)], 'column', at, 1);
}

/** A column deleted from every row that has it, with one separator, so aligned columns stay aligned; the references to the cells after it renumbered, those to its own left (`referencesTo`). */
export function deleteColumn(text: string, mx: Matrix, column: number): Replacement[] | null {
  if (column < 1 || column > mx.columns || mx.columns === 1) return null;
  const out: Replacement[] = [];
  for (const row of mx.rows) {
    const cl = row.cells[column - 1];
    if (!cl) continue;
    if (cl.next) {
      const prev = row.cells[column - 2];
      // a middle cell: from after the separator before it to after its own; the first: to the next cell's content
      if (prev?.next) out.push({ from: prev.next.to, to: cl.next.to, insert: '' });
      else out.push({ from: cl.content.from, to: row.cells[column]!.content.from, insert: '' });
    } else {
      const prev = row.cells[column - 2];
      if (!prev?.next) continue;
      const to = row.end ? row.end.from : cl.content.to;
      out.push({ from: prev.next.from, to, insert: isBlank(text[prev.next.from - 1]) || !row.end ? '' : ' ' });
    }
  }
  return withReferences(text, mx, [...out, ...renumber(text, mx, 'column', column, -1)], 'column', column, -1);
}

/** The text of the matrix's options that sets a key (for the Inspector), or undefined. */
export function matrixOption(text: string, mx: Matrix, key: string): string | true | undefined {
  return optionValue(text, mx.spec.options, key) ?? optionValue(text, mx.spec.options2, key);
}
