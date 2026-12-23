/**
 * Header cells (docs/25 §4 "Diagonal or rotated header cells", "Header row bold or small caps";
 * stage 5): turned, split by a diagonal, set in bold, small capitals or italic, and back.
 *
 * What is wrapped is a cell's text (a `\multicolumn`'s or `\multirow`'s argument, else its content),
 * inside a brace group that is the whole text (an `S` column's header, `{Mass}`): `{\rotatebox{90}{Mass}}`.
 * A turned cell's style goes inside the turn (`\rotatebox{90}{\textbf{Mon}}`), so either can be
 * taken away alone.
 *
 * - **Turned** (`rotateCells`): graphicx's `\rotatebox{90}{…}` (the angle may be another), or
 *   makecell's `\rothead{…}` where the paper uses it already (it needs `\rotheadsize` set and the
 *   rotating package). `unrotateCells` takes either off.
 * - **Diagonal** (`setDiagonal`): `\diagbox{below}{above}` (diagbox: the lower left text names the
 *   rows, the upper right the columns), or makecell's `\diaghead{width}{below}{above}` where the
 *   paper uses it, with the column's widest text as the width. `removeDiagonal` writes the text
 *   given in its place.
 * - **Styles** (`styleCells`): `\textbf{…}`, `\textsc{…}`, `\textit{…}`, makecell's `\thead{…}`, or
 *   the declarations `\bfseries …`, `\scshape …`, `\itshape …` where the table writes those. In a
 *   math cell, `\mathbf{…}` and `\mathit{…}`. Cells in the style already and empty cells are left;
 *   the result's `restore` holds each changed cell's old text (setCells gives it back), and
 *   `unstyleCells` takes the style off: set then unset gives the text back.
 *
 * A math cell's text goes into a box command in `$…$` (mathcells.ts `asText`).
 */
import type { Grid, GridCell } from './grid.ts';
import { cellOver } from './grid.ts';
import type { EditResult, Replacement } from './edit.ts';
import { guardText, ok, refuse, takenBefore, withPackages } from './edit.ts';
import type { CellWrite } from './cells.ts';
import { setCells } from './cells.ts';
import type { Span } from './scan.ts';
import { argAt, csAt, csEnd, skipSpaces } from './scan.ts';
import { headerRows } from './sort.ts';
import { asText, cellIsMath, fromText } from './mathcells.ts';
import type { ColumnType } from './spec.ts';
import { loadedPackages } from './around.ts';

export interface CellRef {
  row: number;
  col: number;
}

/** A command at `at` with its arguments by pattern (`[` optional, `{` mandatory), or null. */
function commandAt(s: string, at: number, name: string, pattern: string, to: number): { span: Span; args: Array<{ open: string; span: Span; inner: Span }> } | null {
  if (csAt(s, at) !== name) return null;
  let k = csEnd(at, name);
  const args: Array<{ open: string; span: Span; inner: Span }> = [];
  for (const p of pattern) {
    const j = skipSpaces(s, k, to);
    const open = p === '[' ? '[' : p === '(' ? '(' : '{';
    if (s[j] !== open) {
      if (p !== '{') continue;
      return null;
    }
    const a = argAt(s, j, to);
    if (!a) return null;
    args.push({ open, span: a.span, inner: a.inner });
    k = a.span.to;
  }
  return { span: { from: at, to: k }, args };
}

/** The span without blanks at either end. */
function trimmed(s: string, sp: Span): Span {
  let { from, to } = sp;
  while (from < to && /\s/.test(s[from]!)) from++;
  while (to > from && /\s/.test(s[to - 1]!)) to--;
  return { from, to };
}

/** A cell's text span, inside a brace group that is the whole of it (an S column's header). */
function targetOf(s: string, c: GridCell): Span {
  const t = trimmed(s, c.text);
  if (s[t.from] === '{') {
    const a = argAt(s, t.from, t.to);
    if (a && a.span.to === t.to) return a.inner;
  }
  return c.text;
}

/** Text written back at a row's first cell's start is guarded from what comes before the row (edit.ts `takenBefore`). */
function guarded(g: Grid, c: GridCell, from: number, insert: string): string {
  const s = g.table.text;
  const first = g.rows[c.row]!.row.cells[0];
  if (first !== c.cell || s.slice(c.cell.content.from, from).trim() !== '') return insert;
  return guardText(insert, takenBefore(g, c.row));
}

type Types = ReadonlyMap<string, ColumnType> | undefined;
const isMath = (g: Grid, c: GridCell, types: Types): boolean => cellIsMath(g, c, types);

/** The cells of the slots given (each once, by its first slot), or why not. */
function cellsOf(g: Grid, refs: readonly CellRef[]): GridCell[] | string {
  const out: GridCell[] = [];
  for (const r of refs) {
    const gr = g.rows[r.row];
    if (!gr) return `no row ${r.row + 1}`;
    if (gr.shown) return `row ${r.row + 1} is shown, not editable: ${gr.shown}`;
    const sl = g.slots[r.row]?.[r.col];
    if (!sl) return `no column ${r.col + 1}`;
    if (sl.kind === 'absent') continue;
    const c = sl.kind === 'cell' ? sl.cell : sl.kind === 'spanned' ? sl.by : sl.by;
    if (c.whole) continue;
    if (!out.includes(c)) out.push(c);
  }
  return out;
}

/** The header rows' cells that hold text (the rows above the header's rule; the first column left out on request). */
export function headerCells(g: Grid, o: { rows?: number; skipFirstColumn?: boolean } = {}): CellRef[] {
  const n = o.rows ?? headerRows(g);
  const s = g.table.text;
  const out: CellRef[] = [];
  for (let r = 0; r < Math.min(n, g.rows.length); r++)
    for (const c of g.rows[r]!.cells) {
      if (c.whole || (o.skipFirstColumn && c.col === 0)) continue;
      if (s.slice(c.text.from, c.text.to).trim() === '') continue;
      out.push({ row: r, col: c.col });
    }
  return out;
}

// ---------------------------------------------------------------- turned

export type RotateVia = 'rotatebox' | 'rothead';

export interface Rotation {
  via: RotateVia;
  /** The angle as written (`90`); makecell's `\rothead` turns by `\cellrotangle`. */
  angle: string | null;
  /** The whole command, and its text. */
  span: Span;
  inner: Span;
}

/** The turn that is the whole of [from, to) of s (blanks aside), or null. */
export function rotationOf(s: string, from = 0, to = s.length): Rotation | null {
  const t = trimmed(s, { from, to });
  const rb = commandAt(s, t.from, 'rotatebox', '[{{', t.to);
  if (rb && rb.span.to === t.to) {
    const [angle, body] = rb.args.filter((a) => a.open === '{');
    return { via: 'rotatebox', angle: s.slice(angle!.inner.from, angle!.inner.to).trim(), span: rb.span, inner: body!.inner };
  }
  const rh = commandAt(s, t.from, 'rothead', '[{', t.to);
  if (rh && rh.span.to === t.to) return { via: 'rothead', angle: null, span: rh.span, inner: rh.args.find((a) => a.open === '{')!.inner };
  return null;
}

export interface RotateOptions {
  /** The document's column types, as the grid was read with (a `\newcolumntype` of math). */
  types?: ReadonlyMap<string, ColumnType>;
  via?: RotateVia;
  /** Degrees, for `\rotatebox`; default 90. */
  angle?: number | string;
  /** The main file's text (or its preamble): makecell's `\rothead` is chosen where it is used and `\rotheadsize` set. */
  preamble?: string;
}

/** Turn the cells' text (cells turned already are left). */
export function rotateCells(g: Grid, refs: readonly CellRef[], o: RotateOptions = {}): EditResult {
  const s = g.table.text;
  const cells = cellsOf(g, refs);
  if (typeof cells === 'string') return refuse(cells);
  const pre = o.preamble ?? '';
  const via: RotateVia = o.via ?? (/\\rothead(?![A-Za-z@])/.test(s + pre) ? 'rothead' : 'rotatebox');
  const angle = String(o.angle ?? 90);
  if (!/^-?\d+(?:\.\d+)?$/.test(angle)) return refuse('the angle is a number of degrees');
  if (via === 'rothead' && angle !== '90') return refuse("makecell's \\rothead turns by \\cellrotangle: use \\rotatebox for another angle");
  const reps: Replacement[] = [];
  for (const c of cells) {
    const t = targetOf(s, c);
    const tt = trimmed(s, t);
    if (tt.from === tt.to || rotationOf(s, t.from, t.to)) continue;
    const inner = asText(s.slice(tt.from, tt.to), isMath(g, c, o.types) ? 'math' : 'text');
    reps.push({ from: tt.from, to: tt.to, insert: via === 'rothead' ? `\\rothead{${inner}}` : `\\rotatebox{${angle}}{${inner}}` });
  }
  return withPackages(ok(s, reps), reps.length ? (via === 'rothead' ? ['makecell', 'rotating'] : ['graphicx']) : []);
}

/** Take the turn off the cells' text. */
export function unrotateCells(g: Grid, refs: readonly CellRef[], o: { types?: ReadonlyMap<string, ColumnType> } = {}): EditResult {
  const s = g.table.text;
  const cells = cellsOf(g, refs);
  if (typeof cells === 'string') return refuse(cells);
  const reps: Replacement[] = [];
  for (const c of cells) {
    const t = targetOf(s, c);
    const r = rotationOf(s, t.from, t.to);
    if (!r) continue;
    reps.push({ from: r.span.from, to: r.span.to, insert: guarded(g, c, r.span.from, fromText(s.slice(r.inner.from, r.inner.to), isMath(g, c, o.types) ? 'math' : 'text')) });
  }
  return ok(s, reps);
}

// ---------------------------------------------------------------- diagonal

export interface Diagonal {
  via: 'diagbox' | 'diaghead';
  /** The lower left text (naming the rows) and the upper right one (naming the columns). */
  below: string;
  above: string;
  span: Span;
}

/** The diagonal that is the whole of [from, to) of s, or null. */
export function diagonalOf(s: string, from = 0, to = s.length): Diagonal | null {
  const t = trimmed(s, { from, to });
  const db = commandAt(s, t.from, 'diagbox', '[{{{', t.to) ?? commandAt(s, t.from, 'diagbox', '[{{', t.to);
  if (db && db.span.to === t.to) {
    const m = db.args.filter((a) => a.open === '{');
    return { via: 'diagbox', below: s.slice(m[0]!.inner.from, m[0]!.inner.to), above: s.slice(m[m.length - 1]!.inner.from, m[m.length - 1]!.inner.to), span: db.span };
  }
  const dh = commandAt(s, t.from, 'diaghead', '({{{', t.to);
  if (dh && dh.span.to === t.to) {
    const m = dh.args.filter((a) => a.open === '{');
    return { via: 'diaghead', below: s.slice(m[1]!.inner.from, m[1]!.inner.to), above: s.slice(m[2]!.inner.from, m[2]!.inner.to), span: dh.span };
  }
  return null;
}

export interface DiagonalOptions {
  types?: ReadonlyMap<string, ColumnType>;
  via?: 'diagbox' | 'diaghead';
  /** The main file's text: makecell's `\diaghead` is chosen where the paper uses it and does not load diagbox. */
  preamble?: string;
}

/** Split a cell by a diagonal: `below` names the rows (lower left), `above` the columns (upper right). */
export function setDiagonal(g: Grid, row: number, col: number, below: string, above: string, o: DiagonalOptions = {}): EditResult {
  const s = g.table.text;
  const cells = cellsOf(g, [{ row, col }]);
  if (typeof cells === 'string') return refuse(cells);
  const c = cells[0];
  if (!c) return refuse('no cell there');
  if (c.rowSpan > 1) return refuse('a diagonal in a \\multirow: split the cell first');
  const pre = o.preamble ?? '';
  const loaded = loadedPackages(pre);
  const via = o.via ?? (!loaded.has('diagbox') && /\\diaghead(?![A-Za-z@])/.test(pre + s) ? 'diaghead' : 'diagbox');
  const mode = isMath(g, c, o.types) ? 'math' : 'text';
  const b = asText(below, mode);
  const a = asText(above, mode);
  const t = targetOf(s, c);
  let insert: string;
  if (via === 'diaghead') {
    // the width: the column's widest text
    let widest = `${below}${above}`;
    for (const gr of g.rows) {
      const x = cellOver(g, g.rows.indexOf(gr), c.col);
      if (!x || x === c || x.colSpan > 1) continue;
      const text = s.slice(x.text.from, x.text.to).trim();
      if (text.length > widest.length) widest = text;
    }
    insert = `\\diaghead{${asText(widest, mode)}}{${b}}{${a}}`;
  } else insert = `\\diagbox{${b}}{${a}}`;
  const r = setCells(g, [{ row: c.row, col: c.col, text: t === c.text ? insert : s.slice(c.text.from, t.from) + insert + s.slice(t.to, c.text.to) }]);
  return withPackages(r, [via === 'diaghead' ? 'makecell' : 'diagbox']);
}

/** Take a cell's diagonal away, writing `text` (default nothing) in its place. */
export function removeDiagonal(g: Grid, row: number, col: number, text = ''): EditResult {
  const s = g.table.text;
  const c = cellOver(g, row, col);
  if (!c) return refuse('no cell there');
  const t = targetOf(s, c);
  const d = diagonalOf(s, t.from, t.to);
  if (!d) return refuse('the cell has no diagonal');
  return ok(s, [{ from: d.span.from, to: d.span.to, insert: guarded(g, c, d.span.from, text) }]);
}

// ---------------------------------------------------------------- styles

export type HeaderStyle = 'bold' | 'smallcaps' | 'italic' | 'thead';

const COMMANDS: Record<HeaderStyle, string> = { bold: 'textbf', smallcaps: 'textsc', italic: 'textit', thead: 'thead' };
const DECLARATIONS: Partial<Record<HeaderStyle, string>> = { bold: 'bfseries', smallcaps: 'scshape', italic: 'itshape' };
const MATH: Partial<Record<HeaderStyle, string>> = { bold: 'mathbf', italic: 'mathit' };

/**
 * The text a style is put round, and whether it is mathematics there: inside a whole brace group
 * and inside a turn; a math cell's turned text is `$…$` (a box is text), and its style goes inside
 * the dollars.
 */
function styleTarget(g: Grid, c: GridCell, types: Types): { span: Span; math: boolean } {
  const s = g.table.text;
  const t = targetOf(s, c);
  const r = rotationOf(s, t.from, t.to);
  const math = isMath(g, c, types);
  if (!r) return { span: t, math };
  const inner = trimmed(s, r.inner);
  if (math && s[inner.from] === '$' && s[inner.to - 1] === '$' && inner.to - inner.from >= 2 && fromText(s.slice(inner.from, inner.to), 'math') !== s.slice(inner.from, inner.to))
    return { span: { from: inner.from + 1, to: inner.to - 1 }, math: true };
  return { span: r.inner, math: false };
}

/** The style that is the whole of [from, to) (a command round it, or a declaration at its start), with the text inside. */
export function styleOf(s: string, from = 0, to = s.length): { style: HeaderStyle; form: 'command' | 'declaration' | 'math'; span: Span; inner: Span } | null {
  const t = trimmed(s, { from, to });
  for (const [style, name] of Object.entries(COMMANDS) as Array<[HeaderStyle, string]>) {
    const c = commandAt(s, t.from, name, name === 'thead' ? '[{' : '{', t.to);
    if (c && c.span.to === t.to) return { style, form: 'command', span: c.span, inner: c.args.find((a) => a.open === '{')!.inner };
  }
  for (const [style, name] of Object.entries(MATH) as Array<[HeaderStyle, string]>) {
    const c = commandAt(s, t.from, name, '{', t.to);
    if (c && c.span.to === t.to) return { style, form: 'math', span: c.span, inner: c.args[0]!.inner };
  }
  for (const [style, name] of Object.entries(DECLARATIONS) as Array<[HeaderStyle, string]>) {
    if (csAt(s, t.from) !== name) continue;
    const after = csEnd(t.from, name);
    if (/[A-Za-z@]/.test(s[after] ?? '')) continue;
    let k = after;
    while (k < t.to && (s[k] === ' ' || s[k] === '\t')) k++;
    return { style, form: 'declaration', span: t, inner: { from: k, to: t.to } };
  }
  return null;
}

export interface StyleOptions {
  types?: ReadonlyMap<string, ColumnType>;
  /** `\textbf{…}` or `\bfseries …`; default the form the table writes more often (the command when neither). */
  form?: 'command' | 'declaration';
}

/** Set the cells' text in a style; `restore` gives each changed cell's old text back. */
export function styleCells(g: Grid, refs: readonly CellRef[], style: HeaderStyle, o: StyleOptions = {}): EditResult & { restore?: CellWrite[] } {
  const s = g.table.text;
  const cells = cellsOf(g, refs);
  if (typeof cells === 'string') return refuse(cells);
  const decl = DECLARATIONS[style];
  const count = (re: RegExp): number => s.match(re)?.length ?? 0;
  const form = o.form ?? (decl && count(new RegExp(`\\\\${decl}(?![A-Za-z@])`, 'g')) > count(new RegExp(`\\\\${COMMANDS[style]}(?![A-Za-z@])`, 'g')) ? 'declaration' : 'command');
  const reps: Replacement[] = [];
  const restore: CellWrite[] = [];
  for (const c of cells) {
    const target = styleTarget(g, c, o.types);
    const t = trimmed(s, target.span);
    if (t.from === t.to) continue;
    const now = styleOf(s, t.from, t.to);
    if (now && now.style === style) continue;
    const text = s.slice(t.from, t.to);
    let insert: string;
    if (target.math) {
      const m = MATH[style];
      if (!m) return refuse(style === 'thead' ? 'a math cell is not a \\thead' : 'small capitals have no math form');
      insert = `\\${m}{${text}}`;
    } else insert = form === 'declaration' && decl ? `\\${decl} ${text}` : `\\${COMMANDS[style]}{${text}}`;
    reps.push({ from: t.from, to: t.to, insert });
    restore.push({ row: c.row, col: c.col, text: s.slice(c.text.from, c.text.to) });
  }
  const r = withPackages(ok(s, reps), style === 'thead' && reps.length ? ['makecell'] : []);
  return r.ok ? { ...r, restore } : r;
}

/** Take a style off the cells' text (any of the styles, or only `style`). */
export function unstyleCells(g: Grid, refs: readonly CellRef[], style?: HeaderStyle, o: { types?: ReadonlyMap<string, ColumnType> } = {}): EditResult {
  const s = g.table.text;
  const cells = cellsOf(g, refs);
  if (typeof cells === 'string') return refuse(cells);
  const reps: Replacement[] = [];
  for (const c of cells) {
    const t = styleTarget(g, c, o.types).span;
    const st = styleOf(s, t.from, t.to);
    if (!st || (style && st.style !== style)) continue;
    reps.push({ from: st.span.from, to: st.span.to, insert: guarded(g, c, st.span.from, s.slice(st.inner.from, st.inner.to)) });
  }
  return ok(s, reps);
}
