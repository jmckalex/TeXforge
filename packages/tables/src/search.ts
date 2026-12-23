/**
 * Find and replace in a table (docs/25 §3.12, stage 4): in cell texts only (a cell's text: the
 * content, or the last argument of its `\multicolumn` or `\multirow`), in the whole table or a
 * range (the cells whose slots meet it), never in the spec, the rules, the row ends or comments
 * between rows. Rows the grid shows rather than edits are left out.
 *
 * - The query is plain text or a regular expression (JavaScript's), case-insensitive unless asked;
 *   `wholeCell` matches a cell's whole text. Empty matches are left out (a pattern that can match
 *   nothing would otherwise match between every two characters).
 * - A replacement is written once per cell (as `setCells` writes: one Undo), with `$1`, `$<name>`,
 *   `$&` and `$$` in a regular expression's replacement; a plain query's replacement is literal.
 *   The result is refused when a new text would break the table (range.ts `cellWriteProblem`: an
 *   unbalanced brace, a bare `&` or `\\` at the cell's level, an open comment), with the cell.
 */
import type { CellRange } from './cellrange.ts';
import { normalizeRange } from './cellrange.ts';
import type { Grid, GridCell } from './grid.ts';
import type { EditResult } from './edit.ts';
import { ok } from './edit.ts';
import type { CellWrite } from './cells.ts';
import { setCells } from './cells.ts';
import { cellRect, minimal, writesProblem } from './range.ts';

export interface FindOptions {
  /** The query is a regular expression. */
  regex?: boolean;
  caseSensitive?: boolean;
  /** Only a cell's whole text matches. */
  wholeCell?: boolean;
  /** Only the cells whose slots meet this range. */
  range?: CellRange;
}

export interface FindMatch {
  /** The cell's logical row and first slot. */
  row: number;
  col: number;
  /** Offsets in the table's text, inside the cell's text. */
  from: number;
  to: number;
}

const escapeRegex = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Why a query cannot be searched for (empty, an invalid regular expression), or null. */
export function queryError(query: string, o: FindOptions = {}): string | null {
  if (query === '') return 'nothing to find';
  if (!o.regex) return null;
  try {
    new RegExp(query, 'g');
    return null;
  } catch (e) {
    return `the regular expression is not valid (${e instanceof Error ? e.message : String(e)})`;
  }
}

/** The query as a global regular expression, or null. */
function matcher(query: string, o: FindOptions): RegExp | null {
  if (queryError(query, o)) return null;
  const body = o.regex ? query : escapeRegex(query);
  return new RegExp(o.wholeCell ? `^(?:${body})$` : body, `g${o.caseSensitive ? '' : 'i'}`);
}

/** The cells a search reads, in reading order: every source cell of the editable rows (a covered cell's own included), those meeting the range when one is given. */
function cellsSearched(g: Grid, range?: CellRange): GridCell[] {
  const r = range ? normalizeRange(range) : null;
  const out: GridCell[] = [];
  for (const gr of g.rows) {
    if (gr.shown) continue;
    for (const c of gr.cells) {
      if (c.col >= g.columns) continue;
      if (r) {
        const sl = g.slots[c.row]![c.col]!;
        const at = sl.kind === 'covered' ? { top: c.row, bottom: c.row, left: c.col, right: c.col } : cellRect(g, c);
        if (at.top > r.bottom || at.bottom < r.top || at.left > r.right || at.right < r.left) continue;
      }
      out.push(c);
    }
  }
  return out;
}

/** Every match of the query in the table's cell texts (none for an empty or invalid query). */
export function findInTable(g: Grid, query: string, o: FindOptions = {}): FindMatch[] {
  const re = matcher(query, o);
  if (!re) return [];
  const s = g.table.text;
  const out: FindMatch[] = [];
  for (const c of cellsSearched(g, o.range)) {
    const text = s.slice(c.text.from, c.text.to);
    re.lastIndex = 0;
    for (let m = re.exec(text); m; m = re.exec(text)) {
      if (m[0] === '') {
        re.lastIndex++;
        continue;
      }
      out.push({ row: c.row, col: c.col, from: c.text.from + m.index, to: c.text.from + m.index + m[0].length });
    }
  }
  return out;
}

/** `template` with `$1`, `$<name>`, `$&`, `` $` ``, `$'` and `$$` filled from a match (as `String.prototype.replace` does). */
export function expandReplacement(template: string, m: RegExpExecArray, input: string): string {
  return template.replace(/\$(\$|&|`|'|<([^>]*)>|(\d{1,2}))/g, (all, what: string, name: string | undefined, num: string | undefined) => {
    if (what === '$') return '$';
    if (what === '&') return m[0];
    if (what === '`') return input.slice(0, m.index);
    if (what === "'") return input.slice(m.index + m[0].length);
    if (name !== undefined) return m.groups && name in m.groups ? (m.groups[name] ?? '') : all;
    if (num !== undefined) {
      // two digits when that group exists, else one and a digit after it
      const two = Number(num);
      if (num.length === 2 && two >= 1 && two < m.length) return m[two] ?? '';
      const one = Number(num[0]);
      if (one >= 1 && one < m.length) return (m[one] ?? '') + (num.length === 2 ? num[1] : '');
      return all;
    }
    return all;
  });
}

/** Replace every match of the query in the table's cell texts: one write per cell, as one result with the count of matches replaced. */
export function replaceInTable(g: Grid, query: string, replacement: string, o: FindOptions = {}): EditResult & { count: number } {
  const err = queryError(query, o);
  if (err) return { ok: false, why: err, count: 0 };
  const re = matcher(query, o)!;
  const s = g.table.text;
  const writes: CellWrite[] = [];
  let count = 0;
  for (const c of cellsSearched(g, o.range)) {
    const text = s.slice(c.text.from, c.text.to);
    re.lastIndex = 0;
    let out = '';
    let at = 0;
    let n = 0;
    for (let m = re.exec(text); m; m = re.exec(text)) {
      if (m[0] === '') {
        re.lastIndex++;
        continue;
      }
      out += text.slice(at, m.index) + (o.regex ? expandReplacement(replacement, m, text) : replacement);
      at = m.index + m[0].length;
      n++;
    }
    if (!n) continue;
    out += text.slice(at);
    count += n;
    if (out !== text) writes.push({ row: c.row, col: c.col, text: out });
  }
  if (!writes.length) return { ...ok(s, []), count } as EditResult & { count: number };
  const bad = writesProblem(g, writes);
  if (bad) return { ok: false, why: bad, count: 0 };
  const r = minimal(s, setCells(g, writes));
  return r.ok ? { ...r, count } : { ...r, count: 0 };
}
