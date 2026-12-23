/**
 * Cells by place (docs/25 §3.2, §4 "Tab between cells"): which cell an offset of the table's text
 * is in, the cell before or after it in reading order, and several cells written at once (the
 * paste into a table, a column moved, a merge).
 *
 * An offset is in a cell from the start of its span (just after the `&` before it, or the first
 * cell's text) to its `&` or the row end; the blanks before a row's first cell on its line count
 * as that cell's. After a row's end, on its line, the offset is after the row (`after`).
 */
import type { Grid, GridCell } from './grid.ts';
import { blank, lineEnd, lineStart, mannerOf, rowStart, rowStop } from './manner.ts';
import { displayWidth } from './scan.ts';
import type { EditResult, Replacement } from './edit.ts';
import { guardText, ok, refuse, sepParts, takenBefore } from './edit.ts';

export interface CellPlace {
  /** Logical row and the slot of the cell (its first, for a span). */
  row: number;
  col: number;
  cell: GridCell;
  /** The offset is after the row's end, on its line (the row's last cell is given). */
  after?: true;
}

/** The cell an offset of the table's text is in, or null (a rule's line, the spec, between rows). */
export function cellAtOffset(g: Grid, offset: number): CellPlace | null {
  const s = g.table.text;
  for (const [ri, gr] of g.rows.entries()) {
    const r = gr.row;
    const first = r.cells[0]!;
    const start = rowStart(r);
    const stop = rowStop(r);
    // the blanks before the first cell on its line
    const from = blank(s, lineStart(s, start), start) ? lineStart(s, start) : start;
    if (offset < from) continue;
    if (offset > lineEnd(s, stop)) continue;
    if (offset > stop || (r.end && offset > r.end.span.from)) {
      // after the row end, on its line: only blanks or a comment may come before the offset, and
      // the next row's text (on the same line) is the next row's
      if (!r.end) continue;
      const next = g.rows[ri + 1];
      if (next && offset >= rowStart(next.row)) continue;
      if (offset > stop && !/^[ \t]*(%.*)?$/.test(s.slice(stop, offset))) continue;
      const last = gr.cells[gr.cells.length - 1];
      if (!last) return null;
      return { row: ri, col: last.col, cell: last, after: true };
    }
    for (const gc of gr.cells) {
      const c = gc.cell;
      const end = c.amp ? c.amp.from : r.end ? r.end.span.from : c.span.to;
      const begin = c === first ? from : c.span.from;
      if (offset >= begin && offset <= end) return { row: ri, col: gc.col, cell: gc };
    }
    // a cell span the offset falls in past the last cell (an unended row's tail)
    const last = gr.cells[gr.cells.length - 1];
    if (last && offset >= last.cell.span.from) return { row: ri, col: last.col, cell: last };
  }
  return null;
}

/** The cell after (dir 1) or before (dir −1) a cell in reading order, or null at the table's end or start. */
export function nextCell(g: Grid, row: number, col: number, dir: 1 | -1): GridCell | null {
  const gr = g.rows[row];
  if (!gr) return null;
  const k = gr.cells.findIndex((c) => c.col === col);
  const same = gr.cells[k + dir];
  if (k >= 0 && same) return same;
  for (let r = row + dir; r >= 0 && r < g.rows.length; r += dir) {
    const cells = g.rows[r]!.cells;
    if (cells.length) return dir === 1 ? cells[0]! : cells[cells.length - 1]!;
  }
  return null;
}

export interface CellWrite {
  row: number;
  col: number;
  /** The new text (LaTeX). */
  text: string;
}

export interface SetCellsOptions {
  /**
   * Replace the whole content (a `\multicolumn` or `\multirow` with it), not only its text. For
   * edits that carry cells about (a column moved), where a span must go with its text.
   */
  whole?: boolean;
}

/**
 * Write several cells at once: each cell's text replaced (as `setCellText` does), absent slots of
 * a short row given the `&`s they need, all in one list of replacements. A slot spanned by a
 * `\multicolumn` other than at its first column, or covered by a `\multirow` with no cell of its
 * own, is refused, as is a shown row.
 */
export function setCells(g: Grid, writes: readonly CellWrite[], o: SetCellsOptions = {}): EditResult {
  const s = g.table.text;
  const m = mannerOf(g);
  const { left, right } = sepParts(m);
  const reps: Replacement[] = [];
  const seen = new Set<string>();
  // slots past a short row's last cell: the `&`s and text appended after that cell
  const absent = new Map<number, Map<number, string>>();
  for (const w of writes) {
    const gr = g.rows[w.row];
    if (!gr) return refuse(`no row ${w.row + 1}`);
    if (w.col < 0 || w.col >= g.columns) return refuse(`no column ${w.col + 1}`);
    if (gr.shown) return refuse(`row ${w.row + 1} is shown, not editable: ${gr.shown}`);
    const key = `${w.row},${w.col}`;
    if (seen.has(key)) return refuse(`cell ${w.row + 1},${w.col + 1} is written twice`);
    seen.add(key);
    if (g.slots[w.row]![w.col]!.kind === 'absent') {
      if (!absent.has(w.row)) absent.set(w.row, new Map());
      absent.get(w.row)!.set(w.col, w.text);
    }
  }
  const appended = new Map<number, string>();
  for (const [row, cols] of absent) {
    const gr = g.rows[row]!;
    const last = gr.cells[gr.cells.length - 1]!;
    const to = Math.max(...cols.keys());
    let ins = '';
    for (let k = last.col + last.colSpan; k <= to; k++) {
      const t = cols.get(k) ?? '';
      ins += `${left}&${t === '' ? '' : right + t}`;
    }
    appended.set(row, ins);
  }
  for (const w of writes) {
    const gr = g.rows[w.row]!;
    const sl = g.slots[w.row]![w.col]!;
    if (sl.kind === 'absent') continue;
    const cell = sl.kind === 'cell' ? sl.cell : sl.kind === 'covered' ? sl.own : sl.by;
    if (!cell || (sl.kind === 'spanned' && cell.col !== w.col) || (sl.kind === 'covered' && (!sl.own || sl.own.col !== w.col))) {
      return refuse(sl.kind === 'spanned' ? `cell ${w.row + 1},${w.col + 1} is spanned by a \\multicolumn` : `cell ${w.row + 1},${w.col + 1} is covered by a \\multirow`);
    }
    const span = o.whole ? cell.cell.content : cell.text;
    let text = w.text;
    const c = cell.cell;
    const first = c === gr.row.cells[0];
    const lastCell = c === gr.row.cells[gr.row.cells.length - 1];
    if (first && span.from === c.content.from) text = guardText(text, takenBefore(g, w.row));
    const append = lastCell ? appended.get(w.row) : undefined;
    if (append !== undefined) {
      // the cells appended after it go with its text, in one replacement
      appended.delete(w.row);
      if (span === c.content) reps.push({ from: span.from, to: span.to, insert: text + append });
      else reps.push({ from: span.from, to: span.to, insert: text }, { from: c.content.to, to: c.content.to, insert: append });
      continue;
    }
    // where the cell's text stops: its &, or the row end after the row's last cell
    const stop = c.amp ? c.amp.from : gr.row.end && lastCell ? gr.row.end.span.from : -1;
    const empty = c.content.from === c.content.to;
    const from = first ? c.content.from : c.span.from;
    const simple = stop >= 0 && span === c.content && !/[\n%]/.test(s.slice(from, stop));
    if (simple && empty !== (text === '')) {
      // a cell filled or emptied: written in the separator's spacing (`& x &`, `& &`; a first
      // cell `x & `, `& `), so that filling and emptying again give the text back. In a lined-up
      // table the blanks keep the & after it where it stood.
      const after = c.amp ? left : m.endSep;
      let insert = text === '' ? (first ? '' : left) : `${first ? '' : right}${text}${after}`;
      if (m.aligned && !s.slice(from, stop).includes('\t')) {
        const core = text === '' ? (first ? '' : right) : `${first ? '' : right}${text}`;
        insert = core + ' '.repeat(Math.max(text === '' && first ? 0 : after.length, displayWidth(s.slice(from, stop)) - displayWidth(core)));
      }
      reps.push({ from, to: stop, insert });
      continue;
    }
    reps.push({ from: span.from, to: span.to, insert: text });
    if (m.aligned && span === c.content && stop >= 0 && blank(s, c.content.to, stop) && !text.includes('\n')) {
      // the blanks after the cell keep the next & (or the row end) where it stood, when the text fits
      const gap = s.slice(c.content.to, stop);
      const want = gap.length + displayWidth(s.slice(c.content.from, c.content.to)) - displayWidth(text);
      if (!gap.includes('\t') && want >= 1 && gap.length >= 1) reps.push({ from: c.content.to, to: stop, insert: ' '.repeat(want) });
    }
  }
  for (const [row, ins] of appended) {
    const gr = g.rows[row]!;
    const last = gr.cells[gr.cells.length - 1]!;
    reps.push({ from: last.cell.content.to, to: last.cell.content.to, insert: ins });
  }
  return ok(s, reps);
}

/**
 * One replacement turning `a` into `b`: the text between their common start and common end.
 * For edits made in several steps (each on the text the last left), given to the editor as one
 * change.
 */
export function diffReplacement(a: string, b: string): Replacement[] {
  if (a === b) return [];
  let i = 0;
  const n = Math.min(a.length, b.length);
  while (i < n && a.charCodeAt(i) === b.charCodeAt(i)) i++;
  let j = 0;
  while (j < n - i && a.charCodeAt(a.length - 1 - j) === b.charCodeAt(b.length - 1 - j)) j++;
  return [{ from: i, to: a.length - j, insert: b.slice(i, b.length - j) }];
}

/**
 * Whether a cell's text breaks its lines with `\\` or `\tabularnewline` at its own level (in a
 * column whose `>{\raggedright}` lets it): moved into another column, that would end the row.
 */
export function breaksLinesIn(text: string): boolean {
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (ch === '%') {
      while (i < text.length && text[i] !== '\n') i++;
    } else if (ch === '{') depth++;
    else if (ch === '}') depth = Math.max(0, depth - 1);
    else if (ch === '\\') {
      if (depth === 0 && (text[i + 1] === '\\' || text.startsWith('tabularnewline', i + 1))) return true;
      i++;
    }
  }
  return false;
}
