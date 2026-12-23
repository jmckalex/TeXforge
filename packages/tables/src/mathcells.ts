/**
 * Math cells, the model side (docs/25 §4 "Math cells edited in place"; stage 8). The window edits a
 * math cell with the editor's own math support; this says which cells are math, where their formula
 * is, and keeps the table's edits from breaking them.
 *
 * - **Where a cell is in math mode**: in an `array` (or another math alignment the parser reads), or
 *   in a column whose `>{…}` opens math and whose `<{…}` closes it (`>{$}c<{$}`, `>{\(}c<{\)}`):
 *   its text is a formula without delimiters (`context: 'math'`). Elsewhere a cell's formulas are
 *   its `$…$`, `\(…\)`, `\[…\]`, `$$…$$` and `\ensuremath{…}` (`spans`); `whole` is the one that
 *   is the whole cell, when there is one.
 * - **Keeping edits from breaking them**: a box command (`\rotatebox`, `\diagbox`) sets its argument
 *   in text mode, so text put into one from a math cell is wrapped in `$…$` (`asText`), and taken
 *   out again (`fromText`); font changes in a math cell are `\mathbf`/`\mathit` (headers.ts); a merged
 *   or aligned cell's `\multicolumn` keeps the column's `>{$}`/`<{$}` (structure.ts).
 * - **Text that would break a cell** (`cellTextProblem`): braces or math delimiters that do not
 *   balance, an environment not closed, an `&` or a `\\` at the cell's own level (it would end the
 *   cell or the row), a `$` in a cell already in math mode.
 * - **The formula written** (`setMathText`): the inside of a math cell's delimiters replaced, the
 *   delimiters kept; a cell of a math column written whole; a text cell given `$…$`.
 */
import type { Grid, GridCell } from './grid.ts';
import { cellOver } from './grid.ts';
import type { EditResult } from './edit.ts';
import { refuse } from './edit.ts';
import { setCells } from './cells.ts';
import type { Span } from './scan.ts';
import type { ColumnType } from './spec.ts';
import { columnParts, partsMath } from './columnparts.ts';
import { commentEnd, csAt, csEnd, groupEnd, verbEnd } from './scan.ts';

export type MathKind = '$' | '$$' | '\\(' | '\\[' | 'ensuremath';

export interface MathSpan {
  kind: MathKind;
  /** From the opening delimiter to after the closing one. */
  span: Span;
  /** The formula between them. */
  inner: Span;
}

/** Environments typeset in math mode, whose cells are formulas. */
export const MATH_TABLES: ReadonlySet<string> = new Set(['array', 'NiceArray']);

/** The formulas of a text (or of [from, to) of it), at its own level: comments, `\verb` and escaped dollars skipped. */
export function mathSpans(s: string, from = 0, to = s.length): MathSpan[] {
  const out: MathSpan[] = [];
  for (let i = from; i < to; i++) {
    const c = s[i];
    if (c === '%') {
      i = commentEnd(s, i, to) - 1;
      continue;
    }
    if (c === '\\') {
      const name = csAt(s, i);
      if (name === null) break;
      if (name === 'verb') {
        i = verbEnd(s, i) - 1;
        continue;
      }
      if (name === '(' || name === '[') {
        const close = name === '(' ? '\\)' : '\\]';
        const e = findClose(s, i + 2, to, close);
        if (e >= 0) {
          out.push({ kind: name === '(' ? '\\(' : '\\[', span: { from: i, to: e + 2 }, inner: { from: i + 2, to: e } });
          i = e + 1;
          continue;
        }
      }
      if (name === 'ensuremath') {
        let k = csEnd(i, name);
        while (s[k] === ' ') k++;
        if (s[k] === '{') {
          const g = groupEnd(s, k, to);
          if (g > 0) {
            out.push({ kind: 'ensuremath', span: { from: i, to: g }, inner: { from: k + 1, to: g - 1 } });
            i = g - 1;
            continue;
          }
        }
      }
      i = csEnd(i, name) - 1;
      continue;
    }
    if (c === '$') {
      const display = s[i + 1] === '$';
      const open = display ? 2 : 1;
      const e = findClose(s, i + open, to, display ? '$$' : '$');
      if (e < 0) continue;
      out.push({ kind: display ? '$$' : '$', span: { from: i, to: e + open }, inner: { from: i + open, to: e } });
      i = e + open - 1;
    }
  }
  return out;
}

/** The next `close` from i at brace depth 0, escaped characters and comments skipped; -1 if none before `to`. */
function findClose(s: string, i: number, to: number, close: string): number {
  let depth = 0;
  for (let k = i; k < to; k++) {
    if (depth === 0 && s.startsWith(close, k)) return k;
    const c = s[k];
    if (c === '\\') k++;
    else if (c === '%') k = commentEnd(s, k, to) - 1;
    else if (c === '{') depth++;
    else if (c === '}') depth = Math.max(0, depth - 1);
  }
  return -1;
}

/** Whether a column's cells are in math mode: its `>{…}` opens math and its `<{…}` closes it (through a `\newcolumntype` too), or the table is an `array`. */
export function columnMath(g: Grid, col: number, types?: ReadonlyMap<string, ColumnType>): boolean {
  return MATH_TABLES.has(g.table.env) || partsMath(columnParts(g, col, types));
}

/** Whether a cell is in math mode: by its `\multicolumn`'s own spec, else by its column. */
export function cellIsMath(g: Grid, c: GridCell, types?: ReadonlyMap<string, ColumnType>): boolean {
  if (MATH_TABLES.has(g.table.env)) return true;
  const mc = c.cell.multicolumn;
  if (!mc) return columnMath(g, c.col, types);
  const spec = g.table.text.slice(mc.spec.inner.from, mc.spec.inner.to);
  return partsMath({ pre: /(?:>\s*\{[^{}]*\}\s*)*/.exec(spec.replace(/^[|:\s]*/, ''))![0], post: (/(?:<\s*\{[^{}]*\}\s*)*[|:\s]*$/.exec(spec)?.[0] ?? ''), letter: '', arg: null, defined: false });
}

export interface CellMath {
  /** `math`: the cell's text is a formula without delimiters (an `array`, a `>{$}c<{$}` column). */
  context: 'math' | 'text';
  /** The formulas in its text (offsets of the table's text). */
  spans: MathSpan[];
  /** The formula that is the whole text (blanks aside), when there is one. */
  whole: MathSpan | null;
}

/** The math of the cell over (row, col), or null when there is none there. */
export function cellMath(g: Grid, row: number, col: number, types?: ReadonlyMap<string, ColumnType>): CellMath | null {
  const c = cellOver(g, row, col);
  if (!c) return null;
  const s = g.table.text;
  const context = cellIsMath(g, c, types) ? 'math' : 'text';
  if (context === 'math') return { context, spans: [], whole: null };
  const spans = mathSpans(s, c.text.from, c.text.to);
  const t = s.slice(c.text.from, c.text.to);
  const lead = t.length - t.trimStart().length;
  const trail = t.length - t.trimEnd().length;
  const whole = spans.find((m) => m.span.from === c.text.from + lead && m.span.to === c.text.to - trail) ?? null;
  return { context, spans, whole };
}

/** Text put into a text-mode box (`\rotatebox`, `\diagbox`) from a math cell: wrapped in `$…$`. */
export const asText = (text: string, context: 'math' | 'text'): string => (context === 'math' && text.trim() !== '' ? `$${text}$` : text);

/** The inverse of `asText`: a whole `$…$` taken off in a math cell. */
export function fromText(text: string, context: 'math' | 'text'): string {
  if (context !== 'math') return text;
  const m = mathSpans(text);
  return m.length === 1 && m[0]!.kind === '$' && m[0]!.span.from === 0 && m[0]!.span.to === text.length ? text.slice(1, -1) : text;
}

/**
 * Why a text would break the cell it is written into, or null: braces, math delimiters or
 * environments that do not balance, an `&` or a row end at its own level, a `$` in a math cell.
 * `breaks`: the column's `\\` breaks lines inside the cell (a `>{\raggedright}` column).
 */
export function cellTextProblem(text: string, o: { context?: 'math' | 'text'; breaks?: boolean } = {}): string | null {
  let depth = 0;
  const envs: string[] = [];
  let dollars = 0;
  let parens = 0;
  let brackets = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (c === '%') {
      i = commentEnd(text, i) - 1;
      continue;
    }
    if (c === '{') depth++;
    else if (c === '}') {
      if (--depth < 0) return 'a closing brace has no opening one';
    } else if (c === '$') dollars++;
    else if (c === '&' && depth === 0 && envs.length === 0) return 'an & would end the cell (write \\& for the sign)';
    else if (c === '\\') {
      const name = csAt(text, i);
      if (name === null) return 'a backslash ends the text';
      if (name === 'verb') {
        i = verbEnd(text, i) - 1;
        continue;
      }
      if (name === '(') parens++;
      else if (name === ')') parens--;
      else if (name === '[') brackets++;
      else if (name === ']') brackets--;
      else if ((name === '\\' || name === 'tabularnewline' || name === 'cr') && depth === 0 && envs.length === 0 && !(name === '\\' && o.breaks)) return 'a row end in the text would end the row';
      else if (name === 'begin' || name === 'end') {
        const m = /^\\(?:begin|end)\s*\{([^}]*)\}/.exec(text.slice(i));
        if (m) {
          if (name === 'begin') envs.push(m[1]!);
          else if (envs.pop() !== m[1]) return `\\end{${m[1]}} does not close the environment open there`;
          i += m[0].length - 1;
          continue;
        }
      }
      i = csEnd(i, name) - 1;
    }
  }
  if (depth > 0) return 'a brace is not closed';
  if (envs.length) return `\\begin{${envs[envs.length - 1]}} is not closed`;
  if (parens !== 0) return '\\( and \\) do not pair';
  if (brackets !== 0) return '\\[ and \\] do not pair';
  if (dollars % 2 === 1) return 'a $ is not closed';
  if (o.context === 'math' && dollars > 0) return 'the column is in math mode already: write the formula without $';
  return null;
}

/** Write a cell's formula: inside its delimiters (kept), the whole cell in a math column, or as `$…$` in a text cell. */
export function setMathText(g: Grid, row: number, col: number, formula: string, types?: ReadonlyMap<string, ColumnType>): EditResult {
  const m = cellMath(g, row, col, types);
  if (!m) return refuse('no cell there');
  const c = cellOver(g, row, col)!;
  const s = g.table.text;
  const problem = cellTextProblem(formula, { context: 'math' });
  if (problem) return refuse(problem);
  if (m.context === 'math') return setCells(g, [{ row: c.row, col: c.col, text: formula }]);
  if (m.whole) {
    const text = s.slice(c.text.from, m.whole.inner.from) + formula + s.slice(m.whole.inner.to, c.text.to);
    return setCells(g, [{ row: c.row, col: c.col, text }]);
  }
  if (s.slice(c.text.from, c.text.to).trim() !== '') return refuse('the cell holds text and formulas: edit it as text');
  return setCells(g, [{ row: c.row, col: c.col, text: formula.trim() === '' ? '' : `$${formula}$` }]);
}
