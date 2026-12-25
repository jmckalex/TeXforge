/**
 * Ranges of a table's grid (docs/25 §4 row 1, stage 4): what the table window's selection holds,
 * and what the range edits share (block.ts, fill.ts, multisort.ts, search.ts, multi.ts). Pure; no
 * DOM.
 *
 * - **Cells in a range.** Every grid cell whose slots meet the range, each once: a `\multicolumn`
 *   or `\multirow` that reaches in counts, wherever its text is written. A cell a `\multirow`
 *   covers keeps a source cell of its own (usually empty): it is under the span, not in the range.
 * - **Expanding.** A spreadsheet's selection grows to take whole merged cells: `expandRange` grows
 *   the range until every span that meets it lies inside it.
 * - **Editable.** A range's cells may be written when the table is a table environment, its spec
 *   counted, and no row of the range is shown (grid.ts).
 * - **A slot's text.** A cell's text (the `\multicolumn`'s or `\multirow`'s last argument, or the
 *   content) where a cell starts; '' where a span covers the slot or the row is short.
 * - **A text a cell can hold.** Text written into a cell must not end the cell or the row (a bare
 *   `&`, `\\`, `\tabularnewline` or `\cr` at the cell's own level), leave a group or environment
 *   open or close one it did not open, hide the rest of the row in a comment, or start a span the
 *   grid did not ask for (`\multicolumn`, `\multirow` at its start): `cellWriteProblem`.
 * - **Steps.** Edits made in turn, each on the text the last one left (the table parsed again
 *   after each: a parse is milliseconds), given back as replacements of the first text: `Steps`.
 *   They are the edits' own replacements carried back to the first text, so untouched bytes stay
 *   untouched, not one replacement from the first change to the last.
 */
import type { CellRange } from './cellrange.ts';
import { clampRange, normalizeRange } from './cellrange.ts';
import type { Grid, GridCell, GridOptions } from './grid.ts';
import { gridOf } from './grid.ts';
import type { EditResult, Replacement } from './edit.ts';
import { applyReplacements, normalizeReplacements } from './edit.ts';
import { diffReplacement } from './cells.ts';
import type { ParseOptions } from './parse.ts';
import { parseTable } from './parse.ts';
import { breaksLines } from './spec.ts';
import { csAt, csEnd, isLetter } from './scan.ts';

// ---------------------------------------------------------------- spans and ranges

/** The slots a grid cell covers: its row (or a `\multirow`'s rows, upward ones too) and its columns, cut to the grid. */
export function cellRect(g: Grid, c: GridCell): CellRange {
  const up = (c.cell.multirow?.n ?? 1) < 0;
  const top = c.rowSpan > 1 && up ? c.row - c.rowSpan + 1 : c.row;
  return { top, left: c.col, bottom: top + c.rowSpan - 1, right: Math.min(g.columns - 1, c.col + c.colSpan - 1) };
}

/** Whether a cell spans more than its slot. */
export const isSpan = (c: GridCell): boolean => c.colSpan > 1 || c.rowSpan > 1 || c.whole !== undefined;

const meets = (a: CellRange, b: CellRange): boolean => a.top <= b.bottom && b.top <= a.bottom && a.left <= b.right && b.left <= a.right;
const inside = (a: CellRange, b: CellRange): boolean => a.top >= b.top && a.bottom <= b.bottom && a.left >= b.left && a.right <= b.right;

/** The grid cells whose slots meet the range, each once, in reading order (by first slot). Covered cells' own cells are left out. */
export function rangeCells(g: Grid, range: CellRange): GridCell[] {
  const r = clampRange(g, range);
  if (!r) return [];
  const seen = new Set<GridCell>();
  const out: Array<{ c: GridCell; at: CellRange }> = [];
  for (let row = r.top; row <= r.bottom; row++)
    for (let col = r.left; col <= r.right; col++) {
      const sl = g.slots[row]![col]!;
      const c = sl.kind === 'cell' ? sl.cell : sl.kind === 'spanned' || sl.kind === 'covered' ? sl.by : null;
      if (!c || seen.has(c)) continue;
      seen.add(c);
      out.push({ c, at: cellRect(g, c) });
    }
  return out.sort((a, b) => a.at.top - b.at.top || a.at.left - b.at.left).map((x) => x.c);
}

/**
 * The range grown until every span that meets it lies inside it, as a spreadsheet selects merged
 * cells (cut to the grid; null when nothing of the range is in the grid).
 */
export function expandRange(g: Grid, range: CellRange): CellRange | null {
  const start = clampRange(g, range);
  if (!start) return null;
  let r: CellRange = start;
  for (;;) {
    let grown: CellRange = r;
    for (const c of rangeCells(g, r)) {
      const at = cellRect(g, c);
      grown = { top: Math.min(grown.top, at.top), left: Math.min(grown.left, at.left), bottom: Math.max(grown.bottom, at.bottom), right: Math.max(grown.right, at.right) };
    }
    if (grown.top === r.top && grown.left === r.left && grown.bottom === r.bottom && grown.right === r.right) return r;
    r = grown;
  }
}

/** The spans that meet the range without lying inside it (the edges a range edit would cut). */
export function spansAcross(g: Grid, range: CellRange): GridCell[] {
  const r = normalizeRange(range);
  return rangeCells(g, r).filter((c) => isSpan(c) && !inside(cellRect(g, c), r));
}

/** Why the cells of a range may not be written, or null: not a table, an uncounted spec, a shown row, a range off the grid. */
export function rangeRefusal(g: Grid, range: CellRange): string | null {
  if (g.table.begin === null) return 'not a table environment';
  if (g.uncounted) return 'the column spec cannot be counted';
  const n = normalizeRange(range);
  if (n.top < 0 || n.left < 0 || n.bottom >= g.rows.length || n.right >= g.columns) return 'the range reaches outside the table';
  for (let r = n.top; r <= n.bottom; r++) {
    const why = g.rows[r]!.shown;
    if (why) return `row ${r + 1} is shown, not editable: ${why}`;
  }
  return null;
}

/** Whether the cells of a range may be written. */
export const rangeEditable = (g: Grid, range: CellRange): boolean => rangeRefusal(g, range) === null;

/** The text of the slot: a cell's text where a cell starts, null where a span covers it, '' in a short row. */
export function slotText(g: Grid, row: number, col: number): string | null {
  const sl = g.slots[row]?.[col];
  if (!sl) return null;
  if (sl.kind === 'absent') return '';
  if (sl.kind !== 'cell') return null;
  return g.table.text.slice(sl.cell.text.from, sl.cell.text.to);
}

/**
 * The text of each slot of the range (rows × columns of the range): a cell's text where a cell
 * starts (a span's at its first slot: its top row's for a `\multirow`), '' where a span covers the
 * slot or the row is short.
 */
export function rangeTexts(g: Grid, range: CellRange): string[][] {
  const r = normalizeRange(range);
  const out: string[][] = [];
  for (let row = r.top; row <= r.bottom; row++) {
    const line: string[] = [];
    for (let col = r.left; col <= r.right; col++) line.push(originText(g, row, col) ?? '');
    out.push(line);
  }
  return out;
}

/** The cell whose first slot (its top-left, an upward `\multirow`'s top row) is (row, col), or null. */
export function cellStartingAt(g: Grid, row: number, col: number): GridCell | null {
  const sl = g.slots[row]?.[col];
  if (!sl || sl.kind === 'absent') return null;
  const c = sl.kind === 'cell' ? sl.cell : sl.by;
  const at = cellRect(g, c);
  return at.top === row && at.left === col ? c : null;
}

/** The text of the cell starting at a slot, '' for a short row's slot, null where a span covers it. */
function originText(g: Grid, row: number, col: number): string | null {
  const sl = g.slots[row]?.[col];
  if (!sl) return null;
  if (sl.kind === 'absent') return '';
  const c = cellStartingAt(g, row, col);
  return c ? g.table.text.slice(c.text.from, c.text.to) : null;
}

// ---------------------------------------------------------------- what a cell can hold

const ROW_ENDS = new Set(['\\', 'tabularnewline', 'cr', 'crcr', 'endhead', 'endfirsthead', 'endfoot', 'endlastfoot', 'kill']);

/**
 * Why `text` cannot be written as the text of a cell in column `col`, or null. It must not end the
 * cell or the row at its own level (outside braces and environments): a bare `&`, a row end (`\\`
 * is allowed in a column whose `>{\raggedright}` makes it a line break), an `\end` without its
 * `\begin`; nor leave a brace or an environment open, close a brace it did not open, hide the rest
 * of the row in a `%` comment that does not end inside it, or begin with `\multicolumn` or
 * `\multirow` (which would merge cells the grid did not merge).
 */
export function cellWriteProblem(g: Grid, col: number, text: string): string | null {
  const breaks = breaksLines(g.table.text, g.table.columns[col]?.entry);
  if (/^\s*\\(?:multicolumn|multirow)(?![A-Za-z@])/.test(text)) return 'a \\multicolumn or \\multirow at a cell’s start would merge cells (merge them instead)';
  let depth = 0;
  const envs: string[] = [];
  const n = text.length;
  for (let i = 0; i < n; i++) {
    const c = text[i]!;
    if (c === '\\') {
      const name = csAt(text, i);
      if (name === null) return 'a lone \\ at the end';
      if (name === 'verb') {
        let j = i + 5;
        if (text[j] === '*') j++;
        const d = text[j];
        const close = d === undefined || isLetter(d) || /\s/.test(d) ? -1 : text.indexOf(d, j + 1);
        if (close < 0) return 'a \\verb is not closed';
        i = close;
        continue;
      }
      const top = depth === 0 && envs.length === 0;
      if (top && ROW_ENDS.has(name) && !(name === '\\' && breaks)) return `a ${name === '\\' ? '\\\\' : `\\${name}`} would end the row`;
      if (name === 'begin' || name === 'end') {
        const envName = /\s*\{([^{}]*)\}/y;
        envName.lastIndex = csEnd(i, name);
        const m = envName.exec(text);
        if (m) {
          if (name === 'begin') envs.push(m[1]!);
          else if (envs.length === 0) return `an \\end{${m[1]}} closes what the cell did not open`;
          else envs.pop();
          i = csEnd(i, name) + m[0].length - 1;
          continue;
        }
      }
      i = csEnd(i, name) - 1;
    } else if (c === '{') depth++;
    else if (c === '}') {
      if (--depth < 0) return 'a } closes a group the cell did not open';
    } else if (c === '&' && depth === 0 && envs.length === 0) return 'a bare & would begin another cell';
    else if (c === '%') {
      const nl = text.indexOf('\n', i);
      if (nl < 0) return 'a % comment would hide the rest of the row';
      i = nl;
    }
  }
  if (depth > 0) return 'a { is not closed';
  if (envs.length) return `an \\begin{${envs[envs.length - 1]}} is not closed`;
  return null;
}

/** The first problem of texts written into cells, as `row r, column c: why`, or null. */
export function writesProblem(g: Grid, writes: ReadonlyArray<{ row: number; col: number; text: string }>): string | null {
  for (const w of writes) {
    const why = cellWriteProblem(g, w.col, w.text);
    if (why) return `row ${w.row + 1}, column ${w.col + 1}: ${why}`;
  }
  // the one cell of a last row with no row end, emptied, leaves no row (LaTeX counts none there)
  const last = g.rows[g.rows.length - 1];
  if (last && !last.row.end && last.row.cells.length === 1 && g.rows.length > 1) {
    const w = writes.find((x) => x.row === g.rows.length - 1 && cellStartingAt(g, x.row, x.col) !== null);
    if (w && w.text.trim() === '') return `row ${w.row + 1} has no \\\\ to end it: emptied, it would be no row`;
  }
  return null;
}

// ---------------------------------------------------------------- minimal replacements

/** A replacement cut to what it changes: the text it keeps at either end left out. */
export function trimReplacement(text: string, r: Replacement): Replacement {
  const old = text.slice(r.from, r.to);
  const ins = r.insert;
  let p = 0;
  const n = Math.min(old.length, ins.length);
  while (p < n && old.charCodeAt(p) === ins.charCodeAt(p)) p++;
  let q = 0;
  while (q < n - p && old.charCodeAt(old.length - 1 - q) === ins.charCodeAt(ins.length - 1 - q)) q++;
  return { from: r.from + p, to: r.to - q, insert: ins.slice(p, ins.length - q) };
}

/** Replacements each cut to what it changes, sorted, those that touch merged (one change set for the editor). */
export function minimalReplacements(text: string, reps: readonly Replacement[]): Replacement[] {
  return normalizeReplacements(text, reps.map((r) => trimReplacement(text, r)));
}

/** A result with its replacements made minimal. */
export function minimal(text: string, r: EditResult): EditResult {
  return r.ok ? { ...r, replacements: minimalReplacements(text, r.replacements) } : r;
}

// ---------------------------------------------------------------- steps

/**
 * Edits made in turn: each step's replacements are made on the text the last step left, and the
 * table is parsed again. `replacements()` gives them as replacements of the first text: each
 * step's own replacements carried back, merged where they meet (one change set; untouched bytes
 * are not written again).
 */
export class Steps {
  /** The text after the steps so far, and its grid. */
  text: string;
  grid: Grid;
  readonly first: Grid;
  private readonly o: ParseOptions & GridOptions;
  /** Against the first text: sorted, not overlapping. */
  private hunks: Replacement[] = [];
  packages = new Set<string>();

  constructor(g: Grid, o: ParseOptions & GridOptions = {}) {
    this.first = g;
    this.grid = g;
    this.text = g.table.text;
    this.o = o;
  }

  /** Make an edit's replacements (on the current text); the reason when it refuses, else null. */
  step(r: EditResult): string | null {
    if (!r.ok) return r.why;
    for (const p of r.packages ?? []) this.packages.add(p);
    if (!r.replacements.length) return null;
    this.hunks = compose(this.hunks, this.text, r.replacements);
    this.text = applyReplacements(this.text, r.replacements);
    this.grid = gridOf(parseTable(this.text, this.o), this.o);
    return null;
  }

  /** The steps as replacements of the first text, each cut to what it changes. */
  replacements(): Replacement[] {
    const s = this.first.table.text;
    const out = minimalReplacements(s, this.hunks);
    // a guard: the composition must give the text the steps made
    return applyReplacements(s, out) === this.text ? out : diffReplacement(s, this.text);
  }

  /** The steps as one result. */
  result(): EditResult {
    const reps = this.replacements();
    return this.packages.size ? { ok: true, replacements: reps, packages: [...this.packages] } : { ok: true, replacements: reps };
  }
}

/**
 * Replacements of a first text A (`hunks`, sorted and apart) followed by replacements of the text
 * B they made (`reps`, on `current` = B), as replacements of A: each of `reps` is carried back to
 * A's offsets, and where it meets a hunk (overlapping or touching it in B) the two become one.
 */
function compose(hunks: readonly Replacement[], current: string, reps: readonly Replacement[]): Replacement[] {
  interface Item {
    from: number;
    to: number;
    hunk?: Replacement;
    rep?: Replacement;
  }
  const items: Item[] = [];
  let delta = 0;
  for (const h of hunks) {
    const from = h.from + delta;
    items.push({ from, to: from + h.insert.length, hunk: h });
    delta += h.insert.length - (h.to - h.from);
  }
  for (const r of reps) items.push({ from: r.from, to: r.to, rep: r });
  items.sort((a, b) => a.from - b.from || a.to - b.to || (a.hunk ? -1 : 1) - (b.hunk ? -1 : 1));
  const out: Replacement[] = [];
  /** B − A before the group being read: the hunks already passed. */
  let net = 0;
  const grow = (h: Replacement): number => h.insert.length - (h.to - h.from);
  for (let i = 0; i < items.length; ) {
    const group: Item[] = [items[i]!];
    let gFrom = items[i]!.from;
    let gTo = items[i]!.to;
    for (i++; i < items.length && items[i]!.from <= gTo; i++) {
      group.push(items[i]!);
      gTo = Math.max(gTo, items[i]!.to);
    }
    gFrom = Math.min(...group.map((x) => x.from));
    const hs = group.filter((x) => x.hunk);
    const rs = group.filter((x) => x.rep);
    const inGroup = hs.reduce((k, x) => k + grow(x.hunk!), 0);
    if (!rs.length) {
      for (const x of hs) out.push(x.hunk!);
      net += inGroup;
      continue;
    }
    const firstHunk = hs[0];
    const lastHunk = hs[hs.length - 1];
    const aFrom = firstHunk && firstHunk.from === gFrom ? firstHunk.hunk!.from : gFrom - net;
    const aTo = lastHunk && lastHunk.to === gTo ? lastHunk.hunk!.to : gTo - net - inGroup;
    const local = rs.map((x) => ({ from: x.rep!.from - gFrom, to: x.rep!.to - gFrom, insert: x.rep!.insert }));
    out.push({ from: aFrom, to: aTo, insert: applyReplacements(current.slice(gFrom, gTo), local) });
    net += inGroup;
  }
  return out;
}
