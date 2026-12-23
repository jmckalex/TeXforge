/**
 * Splitting a wide table in two (docs/25 stage 7), its key column (or columns) repeated in both, the
 * columns the author picks going to the second; and joining two such tables back. The second table
 * is a copy of the first's float with the columns taken out by stage 1's `deleteColumn` (so its
 * rules, spans and spec stay right), and its caption either the first's "(continued)", under the
 * same number, or both numbered a and b (Table 3a, Table 3b). Labels stay unique: the second's gets
 * `-continued` or `b`.
 */
import { indentOf, lineEndOf, lineStartOf, startsLine } from './layout-around.ts';
import type { Replacement } from './edit.ts';
import { applyReplacements, deleteColumn, insertColumn } from './edit.ts';
import type { FoundTable } from './find.ts';
import type { GridOptions } from './grid.ts';
import { gridOf } from './grid.ts';
import type { LayoutResult } from './layout-util.ts';
import { done, no } from './layout-util.ts';
import type { ParseOptions } from './parse.ts';
import { parseTable } from './parse.ts';
import { argAt } from './scan.ts';

export interface SplitOptions extends ParseOptions, GridOptions {
  /** The key columns (0-based), repeated in both tables; the first column by default. */
  key?: readonly number[];
  /** The columns (0-based) that go to the second table; the right half of the others by default. */
  second?: readonly number[];
  /** `continued`: the second's caption is the first's with "(continued)", under the same number; `ab`: Table 3a and Table 3b. */
  captions?: 'continued' | 'ab';
}

/** The table's text with columns taken out, highest first, by stage 1's deleteColumn. */
function withoutColumns(text: string, cols: readonly number[], o: ParseOptions & GridOptions): string | { why: string } {
  let out = text;
  for (const c of [...cols].sort((a, b) => b - a)) {
    const g = gridOf(parseTable(out, o), o);
    const r = deleteColumn(g, c);
    if (!r.ok) return { why: `column ${c + 1}: ${r.why}` };
    out = applyReplacements(out, r.replacements);
  }
  return out;
}

/** `\caption[…]{…}`'s text arguments' spans in a float's text. */
function captionArgs(s: string, from: number, to: number): { cmd: number; short: { from: number; to: number } | null; long: { from: number; to: number } } | null {
  const re = /\\caption(?![A-Za-z@])\*?/g;
  re.lastIndex = from;
  const m = re.exec(s);
  if (!m || m.index >= to) return null;
  let k = re.lastIndex;
  while (s[k] === ' ') k++;
  let short = null;
  if (s[k] === '[') {
    const a = argAt(s, k);
    if (!a) return null;
    short = a.inner;
    k = a.span.to;
    while (s[k] === ' ') k++;
  }
  const a = s[k] === '{' ? argAt(s, k) : null;
  return a ? { cmd: m.index, short, long: a.inner } : null;
}

/** Labels in a float's text: the `{…}` insides of its `\label`s. */
function labelArgs(s: string, from: number, to: number): Array<{ from: number; to: number }> {
  const out: Array<{ from: number; to: number }> = [];
  const re = /\\label\s*\{([^{}]*)\}/g;
  re.lastIndex = from;
  for (let m = re.exec(s); m && m.index < to; m = re.exec(s)) {
    const at = m.index + m[0].indexOf('{') + 1;
    out.push({ from: at, to: at + m[1]!.length });
  }
  return out;
}

const AB_FIRST = '\\let\\origthetable\\thetable\\renewcommand{\\thetable}{\\origthetable a}';
const AB_SECOND = '\\addtocounter{table}{-1}\\let\\origthetable\\thetable\\renewcommand{\\thetable}{\\origthetable b}';
const CONTINUED = '\\addtocounter{table}{-1}';

/**
 * Split the table in two: the first keeps the key columns and the others not chosen, the second
 * (a copy of the float after it, separated by a blank line) the key columns and those chosen.
 */
export function splitTable(doc: string, f: FoundTable, o: SplitOptions = {}): LayoutResult {
  if (f.kind !== 'environment' || !f.closed) return no('not a whole table environment');
  const text = doc.slice(f.from, f.to);
  const t = parseTable(text, o);
  if (t.env === 'longtable' || t.env === 'xltabular' || t.env === 'longtblr') return no('a longtable breaks across pages already: split it by hand');
  const g = gridOf(t, o);
  if (g.uncounted) return no('the column spec cannot be counted');
  const key = [...(o.key ?? [0])];
  const rest = [...Array(g.columns).keys()].filter((c) => !key.includes(c));
  const second = [...(o.second ?? rest.slice(Math.ceil(rest.length / 2)))].sort((a, b) => a - b);
  if (!second.length) return no('no columns for the second table');
  if (second.some((c) => key.includes(c) || c < 0 || c >= g.columns)) return no('the second table’s columns must be columns of the table other than the key');
  const first = rest.filter((c) => !second.includes(c));
  if (!first.length) return no('no columns left for the first table beside the key');
  const a = withoutColumns(text, second, o);
  if (typeof a !== 'string') return no(a.why);
  const b = withoutColumns(text, first, o);
  if (typeof b !== 'string') return no(b.why);
  const fl = f.float && f.float.env !== 'longtable' ? f.float : null;
  const mode = o.captions ?? 'continued';
  const notes: string[] = [];
  if (!fl) {
    // no float: the two tables one after the other
    const ind = indentOf(doc, f.from);
    return done(doc, [{ from: f.from, to: f.to, insert: `${a}\n\n${ind}${b}` }], [], ['the table is in no float: the two follow each other'], doc);
  }
  // the second float: the first's text with the second table, its caption and labels changed
  const flText = doc.slice(fl.from, fl.to);
  const tIn = f.from - fl.from;
  let second2 = flText.slice(0, tIn) + b + flText.slice(tIn + text.length);
  let first2 = flText.slice(0, tIn) + a + flText.slice(tIn + text.length);
  const fix = (s: string, which: 'first' | 'second'): string => {
    const reps: Replacement[] = [];
    const cap = captionArgs(s, 0, s.length);
    for (const l of labelArgs(s, 0, s.length)) if (which === 'second') reps.push({ from: l.to, to: l.to, insert: mode === 'ab' ? 'b' : '-continued' });
    if (cap) {
      if (which === 'second' && mode === 'continued') {
        reps.push({ from: cap.long.to, to: cap.long.to, insert: ' (continued)' });
        reps.push({ from: cap.cmd, to: cap.cmd, insert: `${CONTINUED}` + (startsLine(s, cap.cmd) ? `\n${indentOf(s, cap.cmd)}` : '') });
        if (cap.short) reps.push({ from: cap.short.to, to: cap.short.to, insert: ' (continued)' });
      }
      if (mode === 'ab') reps.push({ from: cap.cmd, to: cap.cmd, insert: (which === 'first' ? AB_FIRST : AB_SECOND) + (startsLine(s, cap.cmd) ? `\n${indentOf(s, cap.cmd)}` : '') });
    }
    return applyReplacements(s, reps);
  };
  if (!captionArgs(flText, 0, flText.length)) notes.push('the float has no caption: the second has none either');
  first2 = fix(first2, 'first');
  second2 = fix(second2, 'second');
  const ind = indentOf(doc, fl.from);
  return done(doc, [{ from: fl.from, to: fl.to, insert: `${first2}\n\n${ind}${second2}` }], [], notes, doc);
}

/**
 * Join a table split by `splitTable` (or two tables with the same rows and key columns): the
 * second's other columns are added to the first, after its last column, by stage 1's
 * `insertColumn`, and the second (with its float) goes, with the a/b numbering of the first.
 */
export function joinTables(doc: string, f1: FoundTable, f2: FoundTable, o: ParseOptions & GridOptions = {}): LayoutResult {
  if (f1.kind !== 'environment' || f2.kind !== 'environment' || f2.from < f1.to) return no('two tables, the first before the second');
  const t1 = parseTable(doc.slice(f1.from, f1.to), o);
  const t2 = parseTable(doc.slice(f2.from, f2.to), o);
  const g1 = gridOf(t1, o);
  const g2 = gridOf(t2, o);
  if (g1.rows.length !== g2.rows.length) return no(`the tables have ${g1.rows.length} and ${g2.rows.length} rows`);
  const txt = (g: typeof g1, r: number, c: number): string | null => {
    const cell = g.rows[r]!.cells.find((x) => x.col === c);
    return cell && cell.colSpan === 1 ? g.table.text.slice(cell.text.from, cell.text.to).trim() : null;
  };
  /** A cell as written (with its \multicolumn{1}{…}{…}, when it has one), for copying. */
  const written = (g: typeof g1, r: number, c: number): string => {
    const cell = g.rows[r]!.cells.find((x) => x.col === c);
    return cell && cell.colSpan === 1 ? g.table.text.slice(cell.cell.content.from, cell.cell.content.to) : '';
  };
  // rows that are one cell across the whole table in both, with the same text (a title row): it spans the joined table
  const whole = (g: typeof g1, r: number): string | null => {
    const cs = g.rows[r]!.cells;
    return cs.length === 1 && cs[0]!.colSpan === g.columns && cs[0]!.cell.multicolumn ? g.table.text.slice(cs[0]!.text.from, cs[0]!.text.to).trim() : null;
  };
  const across = g1.rows.map((_, r) => whole(g1, r) !== null && whole(g1, r) === whole(g2, r));
  // the key: the leading columns the same in every other row
  let k = 0;
  while (k < Math.min(g1.columns, g2.columns) && g1.rows.every((_, r) => across[r] || (txt(g1, r, k) !== null && txt(g1, r, k) === txt(g2, r, k)))) k++;
  if (k === 0) return no('the tables share no key column (their first columns differ)');
  if (g2.rows.some((gr, r) => !across[r] && gr.cells.some((c) => c.col + c.colSpan > k && c.colSpan > 1))) return no('the second table has cells spanning columns');
  let text = doc.slice(f1.from, f1.to);
  const added = g2.columns - k;
  for (let c = k; c < g2.columns; c++) {
    const g = gridOf(parseTable(text, o), o);
    const e = t2.columns[c]?.entry;
    const r = insertColumn(g, g.columns, { spec: e ? t2.text.slice(e.span.from, e.span.to) : 'l', cells: g2.rows.map((_, ri) => (across[ri] ? '' : written(g2, ri, c))) });
    if (!r.ok) return no(r.why);
    text = applyReplacements(text, r.replacements);
  }
  if (across.some((x) => x)) {
    // the title rows: their \multicolumn spans the added columns, the empty cells put after it go
    const g = gridOf(parseTable(text, o), o);
    const fix: Replacement[] = [];
    g.rows.forEach((gr, r) => {
      if (!across[r]) return;
      const mc = gr.cells[0]!.cell.multicolumn!;
      fix.push({ from: mc.nArg.inner.from, to: mc.nArg.inner.to, insert: String((mc.n ?? 1) + added) });
      const last = gr.row.cells[gr.row.cells.length - 1]!;
      fix.push({ from: gr.cells[0]!.cell.content.to, to: last.content.to, insert: '' });
    });
    text = applyReplacements(text, fix);
  }
  const reps: Replacement[] = [{ from: f1.from, to: f1.to, insert: text }];
  // the second goes: its float (or the table), with the blank lines before it
  const fl2 = f2.float && f2.float.env !== 'longtable' ? f2.float : null;
  const gone = fl2 ?? { from: f2.from, to: f2.to };
  let from = startsLine(doc, gone.from) ? lineStartOf(doc, gone.from) : gone.from;
  const fl1 = f1.float && f1.float.env !== 'longtable' ? f1.float : null;
  const stop = fl1 ? fl1.to : f1.to;
  while (from > stop && /\s/.test(doc[from - 1]!)) from--;
  if (from < gone.from && stop <= from) reps.push({ from, to: gone.to, insert: '' });
  else reps.push({ from: gone.from, to: gone.to, insert: '' });
  // the first's a numbering goes
  if (fl1) {
    const at = doc.indexOf(AB_FIRST, fl1.from);
    if (at >= 0 && at < fl1.to) {
      const end = at + AB_FIRST.length;
      const lineGone = startsLine(doc, at) && lineEndOf(doc, end) === end;
      reps.push(lineGone ? { from: lineStartOf(doc, at), to: end + 1, insert: '' } : { from: at, to: end, insert: '' });
    }
  }
  return done(doc, reps, [], [], doc);
}
