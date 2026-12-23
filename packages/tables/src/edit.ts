/**
 * Edit functions (docs/25 §3): pure, from the grid and an intent to a list of replacements of
 * spans of the table's text. Untouched bytes are never written again, so the author's layout,
 * comments and macros stay; what is written follows the manner read from the table (manner.ts).
 * An intent that changes nothing gives no replacement; one the grid cannot vouch for (a shown row
 * in the way, a spec that cannot be counted) is refused with a reason.
 *
 * Each edit has an inverse that gives the text back byte for byte: delete the row that was
 * inserted, delete the column that was inserted, set the cell's old text again
 * (`test/edit.test.ts` checks it over the corpus and generated tables).
 */
import type { Grid, GridCell } from './grid.ts';
import { gridOf } from './grid.ts';
import type { GridOptions } from './grid.ts';
import type { Manner } from './manner.ts';
import { blank, lineEnd, lineStart, mannerOf, rowStart, rowStop } from './manner.ts';
import type { Cell, Lead, ParseOptions, Row, Table } from './parse.ts';
import { leadsRow, LONG_RULE_ENVS, openersAfter, parseTable, TABLE_ENVS } from './parse.ts';
import { displayWidth } from './scan.ts';
import type { SpecColumn, SpecEntry } from './spec.ts';
import { tblrDeleteColumn, tblrDeleteRow, tblrInsertColumn, tblrInsertRow } from './tblr-edit.ts';

export interface Replacement {
  from: number;
  to: number;
  insert: string;
}

export type EditResult = { ok: true; replacements: Replacement[]; packages?: string[] } | { ok: false; why: string };

/** A result that needs packages in the preamble (`\\multirow`'s multirow, booktabs' rules, array's `>{…}`). */
export const withPackages = (r: EditResult, packages: readonly string[]): EditResult => (r.ok && packages.length ? { ...r, packages: [...packages] } : r);

/**
 * `{}` before a row's first text when what comes before it in the source would take the text's
 * start as an argument: `taken` holds those openers (`[`, `*`, `(`; see `takenBefore`). Text
 * starting with a rule or colour command is always guarded: at a row's start it would join the
 * row's lead. The guard goes after the text's leading blanks (TeX looks past them too).
 */
export const guardText = (text: string, taken: string): string => {
  const lead = /^\s*/.exec(text)![0];
  const c = text[lead.length];
  return (c !== undefined && taken.includes(c)) || leadsRow(text) ? `${lead}{}${text.slice(lead.length)}` : text;
};

/**
 * What the source before row `row`'s first cell would take of its text: after a row end (`\\`,
 * `\tabularnewline`), its star and optional argument (`*`, `[`); after a lead item (a rule, a
 * colour command), the optional arguments it may still take: booktabs' rules take `[`, and in a
 * longtable `(` (parse.ts `openersAfter`); at the body's start, an environment's optional argument
 * after its spec (NiceTabular's).
 */
export function takenBefore(g: Grid, row: number): string {
  const s = g.table.text;
  const r = g.rows[row]?.row;
  const leads = r ? r.lead.filter((x): x is Lead => x.kind === 'lead') : [];
  if (leads.length) return openersAfter(s, leads[leads.length - 1]!, LONG_RULE_ENVS.has(g.table.env));
  if (row === 0) return /s.*\[/.test(TABLE_ENVS[g.table.env] ?? '') ? '[' : '';
  const prev = g.rows[row - 1]?.row.end;
  return prev && (prev.kind === '\\\\' || prev.kind === 'tabularnewline') ? '[*' : '';
}

/**
 * `{}` added to `reps` for the first cells of rows that the replacements put after something that
 * would take their start as an argument and did not before (a rule where a row end stood, booktabs'
 * rule where `\hline` stood, a longtable's rule where a row ended). `rowAfter(r)`: row r's index in
 * the result, null when the replacements take it away; the rows kept keep their first cells. What
 * each row follows in the result is read with every first cell held off by a `{}`, so that nothing
 * can take it there.
 */
export function guardMoved(g: Grid, reps: Replacement[], rowAfter: (r: number) => number | null): void {
  const s = g.table.text;
  const kept = g.rows.flatMap((gr, r) => {
    const c = gr.row.cells[0];
    const k = rowAfter(r);
    if (!c || k === null) return [];
    const was = s.slice(c.content.from, c.content.to);
    const blanks = /^\s*/.exec(was)![0].length;
    return was[blanks] === undefined ? [] : [{ r, k, at: c.content.from + blanks, ch: was[blanks]! }];
  });
  if (!kept.length) return;
  /** `{}` at `at`, after an insertion already there (a rule or row put before it). */
  const put = (list: Replacement[], at: number): void => {
    const same = list.find((x) => x.from === at && x.to === at);
    if (same) same.insert += '{}';
    else list.push({ from: at, to: at, insert: '{}' });
  };
  const held = reps.map((x) => ({ ...x }));
  for (const x of kept) put(held, x.at);
  const after = gridOf(parseTable(applyReplacements(s, held)));
  for (const x of kept) if (after.rows[x.k] && takenBefore(after, x.k).includes(x.ch) && !takenBefore(g, x.r).includes(x.ch)) put(reps, x.at);
}

/**
 * A row's first cell as written after a row end: `\\` looks past blanks and one line break for `*`
 * and `[` (its star and optional argument), so text starting with either is guarded by `{}`; so is
 * text starting with a rule or colour command, which at a row's start would begin its lead (also in
 * the first row: `afterEnd` false). Where the grid is known, `guardText(text, takenBefore(g, row))`
 * is exact.
 */
export const guardFirst = (text: string, afterEnd = true): string => guardText(text, afterEnd ? '[*' : '');

/** A result of replacements (those that change nothing left out). */
export const ok = (text: string, reps: Replacement[]): EditResult => ({ ok: true, replacements: reps.filter((r) => text.slice(r.from, r.to) !== r.insert) });
/** A refusal with its reason. */
export const refuse = (why: string): EditResult => ({ ok: false, why });

/** The text with replacements made (they must not overlap; their offsets are the text's). */
export function applyReplacements(text: string, reps: readonly Replacement[]): string {
  let out = text;
  for (const r of [...reps].sort((a, b) => b.from - a.from || b.to - a.to)) out = out.slice(0, r.from) + r.insert + out.slice(r.to);
  return out;
}

/**
 * The replacements sorted, with those that overlap or touch (an insertion where another
 * replacement starts or ends) merged into one: a list the editor can take as one change set,
 * giving the same text as `applyReplacements`.
 */
export function normalizeReplacements(text: string, reps: readonly Replacement[]): Replacement[] {
  const sorted = [...reps].sort((a, b) => a.from - b.from || a.to - b.to);
  const out: Replacement[] = [];
  let group: Replacement[] = [];
  let gFrom = 0;
  let gTo = -1;
  const flush = (): void => {
    if (!group.length) return;
    if (group.length === 1) out.push(group[0]!);
    else {
      const inner = group.map((r) => ({ from: r.from - gFrom, to: r.to - gFrom, insert: r.insert }));
      out.push({ from: gFrom, to: gTo, insert: applyReplacements(text.slice(gFrom, gTo), inner) });
    }
    group = [];
  };
  for (const r of sorted) {
    if (group.length && r.from <= gTo) {
      group.push(r);
      gTo = Math.max(gTo, r.to);
      continue;
    }
    flush();
    group = [r];
    gFrom = r.from;
    gTo = r.to;
  }
  flush();
  return out.filter((r) => text.slice(r.from, r.to) !== r.insert);
}

/** Parse and lay out a table's text (a convenience for callers and tests). */
export function gridOfText(text: string, o: ParseOptions & GridOptions = {}): Grid {
  return gridOf(parseTable(text, o), o);
}

/** Why the grid's structure may not be edited, or null. */
export function structureRefusal(g: Grid): string | null {
  if (g.table.begin === null) return 'not a table environment';
  if (g.uncounted) return 'the column spec cannot be counted';
  const shown = g.rows.find((r) => r.shown);
  if (shown) return `a row is shown, not editable: ${shown.shown}`;
  // stage 7: a tblr table's rows and columns go through tblr-edit.ts (insertRow and its kin hand it on); other structural edits refuse it
  if (g.tblr) return "a tblr table: its cell keys and spans are kept by tblr-edit.ts's edits";
  return null;
}

/** The text before and after `&` in the manner's separator. */
export const sepParts = (m: Manner): { left: string; right: string } => {
  const k = m.sep.indexOf('&');
  return { left: m.sep.slice(0, k), right: m.sep.slice(k + 1) };
};

// ---------------------------------------------------------------- cells

/**
 * Set a cell's text: the content between its blanks, or the last argument of its `\multicolumn`
 * or `\multirow`. In a table whose `&` are lined up, the blanks after the cell grow or shrink so
 * that the next `&` stays where it was, when the new text fits. A slot with no cell yet (a short
 * row) gets the `&`s it needs.
 */
export function setCellText(g: Grid, row: number, col: number, text: string): EditResult {
  // (a first cell's text starting with `[` or `*` is guarded: guardFirst)
  const t = g.table;
  const s = t.text;
  const gr = g.rows[row];
  if (!gr) return refuse(`no row ${row + 1}`);
  if (col < 0 || col >= g.columns) return refuse(`no column ${col + 1}`);
  if (gr.shown) return refuse(`the row is shown, not editable: ${gr.shown}`);
  const sl = g.slots[row]![col]!;
  const cell: GridCell | null = sl.kind === 'cell' ? sl.cell : sl.kind === 'spanned' ? sl.by : sl.kind === 'covered' ? sl.own : null;
  const m = mannerOf(g);
  if (sl.kind === 'absent') {
    // a short row: append empty cells up to the column, then this one
    const last = gr.cells[gr.cells.length - 1]!;
    const width = last.col + last.colSpan;
    const { left, right } = sepParts(m);
    let ins = '';
    for (let k = width; k <= col; k++) ins += `${left}&${k === col ? right + text : ''}`;
    return ok(s, [{ from: last.cell.content.to, to: last.cell.content.to, insert: ins }]);
  }
  if (!cell) return refuse('no cell of its own at that slot');
  if (cell.col === 0 && cell.text === cell.cell.content && cell.cell === gr.row.cells[0]) text = guardText(text, takenBefore(g, row));
  const reps: Replacement[] = [{ from: cell.text.from, to: cell.text.to, insert: text }];
  if (m.aligned && cell.text === cell.cell.content) {
    const c = cell.cell;
    const stop = c.amp ? c.amp.from : gr.row.end && c === gr.row.cells[gr.row.cells.length - 1] ? gr.row.end.span.from : -1;
    if (stop >= 0 && blank(s, c.content.to, stop) && !text.includes('\n')) {
      const gap = s.slice(c.content.to, stop);
      const old = displayWidth(s.slice(c.content.from, c.content.to));
      const want = gap.length + old - displayWidth(text);
      if (!gap.includes('\t') && want >= 1 && gap.length >= 1) reps.push({ from: c.content.to, to: stop, insert: ' '.repeat(want) });
    }
  }
  return ok(s, reps);
}

// ---------------------------------------------------------------- rows

/** The display column at which each `&` and the row end of a lined-up row stand, from its line's start. */
export function columnsOfRow(s: string, r: Row): { amps: number[]; end: number | null } {
  const ls = lineStart(s, rowStart(r));
  return {
    amps: r.cells.filter((c) => c.amp).map((c) => displayWidth(s.slice(ls, c.amp!.from))),
    end: r.end ? displayWidth(s.slice(ls, r.end.span.from)) : null,
  };
}

/** A new row's text (without line breaks around it), in the table's manner. */
export function rowText(g: Grid, cells: readonly string[], m: Manner = mannerOf(g), o: { end?: boolean } = {}): string {
  const s = g.table.text;
  const { left, right } = sepParts(m);
  const end = o.end === false ? '' : m.rowEnd;
  const ref = m.aligned ? g.rows.map((r) => r.row).find((r) => r.cells.length === g.columns && !r.cells.some((c) => c.multicolumn) && !s.slice(rowStart(r), rowStop(r)).includes('\n')) : undefined;
  if (ref) {
    const cols = columnsOfRow(s, ref);
    const indent = m.indent;
    let line = indent;
    cells.forEach((c, k) => {
      line += c;
      if (k < cells.length - 1) {
        const target = cols.amps[k];
        const w = displayWidth(line + left);
        line += target !== undefined && w <= target ? ' '.repeat(target - displayWidth(line)) : left;
        line += `&${right}`;
      }
    });
    if (end) {
      const w = displayWidth(line + m.endSep);
      line += cols.end !== null && w <= cols.end ? ' '.repeat(cols.end - displayWidth(line)) : cells[cells.length - 1] === '' ? '' : m.endSep;
      line += end;
    }
    return line.slice(indent.length);
  }
  let body = '';
  cells.forEach((c, k) => {
    if (k > 0) body += `${cells[k - 1] === '' ? '' : left}&${c === '' ? '' : right}`;
    body += c;
  });
  if (!end) return body;
  return `${body}${cells[cells.length - 1] === '' && cells.length > 1 ? (body.endsWith(' ') ? '' : ' ') : body === '' ? '' : m.endSep}${end}`;
}

/** Multirows whose rows a new row at index `at` falls inside (strictly below their top). */
function multirowsAcross(g: Grid, at: number): GridCell[] {
  const out: GridCell[] = [];
  for (const gr of g.rows)
    for (const c of gr.cells) {
      const n = c.cell.multirow?.n;
      if (!n || Math.abs(n) <= 1) continue;
      const top = n > 0 ? c.row : c.row + n + 1;
      const bottom = n > 0 ? c.row + n - 1 : c.row;
      if (top < at && at <= bottom) out.push(c);
    }
  return out;
}

/** A multirow's count changed by `by`, its sign kept. */
function multirowCount(c: GridCell, by: number): Replacement {
  const mr = c.cell.multirow!;
  const n = mr.n!;
  const next = n > 0 ? n + by : n - by;
  return { from: mr.nArg.inner.from, to: mr.nArg.inner.to, insert: String(next) };
}

export interface InsertRowOptions {
  /** The new row's cells (LaTeX text); default empty. Fewer than the columns: empty ones added. */
  cells?: readonly string[];
  /**
   * Where between the rules at the boundary: `below` (default) puts it right after row `at − 1`,
   * before the rules under that row (in its section); `above` puts it right before row `at`, after
   * the rules above that row. Row 0 is always below the top rules; the last row always above the
   * bottom ones.
   */
  side?: 'below' | 'above';
}

/**
 * Insert a row so that it becomes logical row `at` (0 … rows). It is written in the table's manner:
 * on a line of its own at the rows' indentation (or on the line, when rows share lines), cells
 * joined as the others are, lined up when they are; in a grid of `\hline`s it gets its rule. A
 * `\multirow` whose rows it falls inside counts one more.
 */
export function insertRow(g: Grid, at: number, o: InsertRowOptions = {}): EditResult {
  if (g.tblr) return tblrInsertRow(g, at, o);
  const why = structureRefusal(g);
  if (why) return refuse(why);
  const t = g.table;
  const s = t.text;
  if (at < 0 || at > g.rows.length) return refuse(`no place ${at} for a row`);
  const m = mannerOf(g);
  // what the new row's text follows: row `at`'s rules when it goes above it (and at the top), else a row end
  const above = g.rows.length === 0 || at === 0 || (at < g.rows.length && (o.side ?? 'below') === 'above');
  const cells = Array.from({ length: g.columns }, (_, k) => (k === 0 ? guardText(o.cells?.[k] ?? '', above && g.rows.length ? takenBefore(g, at) : '[*') : (o.cells?.[k] ?? '')));
  const reps: Replacement[] = multirowsAcross(g, at).map((c) => multirowCount(c, 1));
  if (g.rows.length === 0) {
    // an empty table: after the spec, on a line of its own
    return ok(s, [{ from: t.body.from, to: t.body.from, insert: `\n${m.indent}${rowText(g, cells, m)}` }]);
  }
  const row = rowText(g, cells, m);
  // in a grid of rules, the new row brings the rule run that separates rows
  const run = m.grid ? ruleRun(g, Math.min(Math.max(at, 1), g.rows.length - 1)) : null;
  const withRun = (x: string): string => (run ? `${x}${run.onRowLine ? ' ' : `\n${m.indent}`}${run.text}` : x);
  const prev = at > 0 ? g.rows[at - 1]!.row : null;
  const next = at < g.rows.length ? g.rows[at]!.row : null;
  const side = at === 0 ? 'above' : at === g.rows.length ? 'below' : (o.side ?? 'below');
  if (side === 'below' && prev) {
    const stop = rowStop(prev);
    if (!prev.end) {
      // the last row had no row end: it gets one, and the new row goes without, as the last
      const last = rowText(g, cells, m, { end: false });
      return ok(s, [...reps, { from: stop, to: stop, insert: `${m.endSep}${m.rowEnd}${rowStartsLine(s, prev) ? `\n${m.indent}` : ' '}${last}` }]);
    }
    if (!rowStartsLine(s, prev) || m.perLine === 'several') return ok(s, [...reps, { from: stop, to: stop, insert: ` ${row}` }]);
    if (run) {
      // after the rule run below prev
      const leads = g.boundaries[at]!.filter((r) => r.cols === undefined).map((r) => r.lead);
      const after = leads.length ? leads[leads.length - 1]!.span.to : stop;
      const end = /^[ \t\r]*(%.*)?$/.test(s.slice(after, lineEnd(s, after))) ? lineEnd(s, after) : after;
      return ok(s, [...reps, { from: end, to: end, insert: `\n${m.indent}${withRun(row)}` }]);
    }
    const end = restOf(s, prev, next) === 'blank' ? lineEnd(s, stop) : stop;
    return ok(s, [...reps, { from: end, to: end, insert: `\n${m.indent}${row}` }]);
  }
  // above `next`: at its line's start when it starts its line, else just before it. `next` then
  // follows the new row's end instead of its rules: its first cell is guarded if that end would take its start
  const start = rowStart(next!);
  const guard = reguard(g, at, '[*');
  /** The new row's insertion, with the guard when it falls at the same place (it goes after the row). */
  const put = (at: number, insert: string): Replacement[] => (guard[0]?.from === at ? [{ from: at, to: at, insert: `${insert}{}` }] : [{ from: at, to: at, insert }, ...guard]);
  if (rowStartsLine(s, next!) && m.perLine !== 'several') {
    const ls = lineStart(s, start);
    return ok(s, [...reps, ...put(ls, `${m.indent}${withRun(row)}\n`)]);
  }
  return ok(s, [...reps, ...put(start, `${row} `)]);
}

/** `{}` for row `row`'s first cell when it is to follow what takes `taken` and did not before (a row end where a rule stood). */
function reguard(g: Grid, row: number, taken: string): Replacement[] {
  const c = g.rows[row]?.row.cells[0];
  if (!c) return [];
  const t = g.table.text.slice(c.content.from, c.content.to);
  const blanks = /^\s*/.exec(t)![0].length;
  const ch = t[blanks];
  if (ch === undefined || !taken.includes(ch) || takenBefore(g, row).includes(ch)) return [];
  return [{ from: c.content.from + blanks, to: c.content.from + blanks, insert: '{}' }];
}

/** The full rules at boundary k (between rows k − 1 and k) as written, and whether they follow the row end on its line. */
function ruleRun(g: Grid, k: number): { text: string; onRowLine: boolean } | null {
  const s = g.table.text;
  const leads = g.boundaries[k]?.filter((r) => r.cols === undefined).map((r) => r.lead) ?? [];
  if (!leads.length) return null;
  const above = g.rows[k - 1]?.row;
  const from = leads[0]!.span.from;
  return { text: s.slice(from, leads[leads.length - 1]!.span.to), onRowLine: above ? !s.slice(rowStop(above), from).includes('\n') : false };
}

/** Whether only blanks stand before the row's text on its line. */
export function rowStartsLine(s: string, r: Row): boolean {
  const a = rowStart(r);
  return blank(s, lineStart(s, a), a);
}

/** What follows a row's end on its line: nothing (or a comment), the next row's rules only, or the next row. */
function restOf(s: string, r: Row, next: Row | null): 'blank' | 'rules' | 'row' {
  const stop = rowStop(r);
  const le = lineEnd(s, stop);
  const rest = s.slice(stop, le);
  if (/^[ \t\r]*(%.*)?$/.test(rest)) return 'blank';
  if (next && rowStart(next) < le) return 'row';
  return 'rules';
}

/**
 * Delete logical row `at`, with its line when it has one to itself, and in a grid of `\hline`s the
 * rule under it. A `\multirow` whose rows include it counts one fewer (the row holding the
 * `\multirow` takes it away).
 */
export function deleteRow(g: Grid, at: number): EditResult {
  if (g.tblr) return tblrDeleteRow(g, at);
  const r = rowDeletion(g, at);
  // the row after it may now follow a rule or row end that takes its start
  if (r.ok) guardMoved(g, r.replacements, (k) => (k < at ? k : k === at ? null : k - 1));
  return r;
}

function rowDeletion(g: Grid, at: number): EditResult {
  const why = structureRefusal(g);
  if (why) return refuse(why);
  const t = g.table;
  const s = t.text;
  const gr = g.rows[at];
  if (!gr) return refuse(`no row ${at + 1}`);
  if (g.rows.length === 1) return refuse('the table has one row');
  const m = mannerOf(g);
  const r = gr.row;
  const reps: Replacement[] = [];
  // multirows that cover this row from above or below
  for (const other of g.rows)
    for (const c of other.cells) {
      const n = c.cell.multirow?.n;
      if (!n || Math.abs(n) <= 1 || c.row === at) continue;
      const top = n > 0 ? c.row : c.row + n + 1;
      const bottom = n > 0 ? c.row + n - 1 : c.row;
      if (top <= at && at <= bottom) reps.push(multirowCount(c, -1));
    }
  const prev = at > 0 ? g.rows[at - 1]!.row : null;
  const next = at + 1 < g.rows.length ? g.rows[at + 1]!.row : null;
  const start = rowStart(r);
  let stop = rowStop(r);
  if (!r.end && prev && prev.end) {
    // the last row, without a row end: the row before loses its end too, as insertRow gave it
    const lastOfPrev = prev.cells[prev.cells.length - 1]!.content.to;
    return ok(s, [...reps, { from: lastOfPrev, to: rowStop(r), insert: '' }]);
  }
  const startsLine = rowStartsLine(s, r);
  if (!startsLine || m.perLine === 'several') {
    // rows sharing a line: the row and the blanks before it (not a line's indentation), else the row and the blanks after it
    let from = start;
    while (from > 0 && (s[from - 1] === ' ' || s[from - 1] === '\t')) from--;
    if (from < start && from !== lineStart(s, start)) return ok(s, [...reps, { from, to: stop, insert: '' }]);
    let to = stop;
    while (s[to] === ' ' || s[to] === '\t') to++;
    return ok(s, [...reps, { from: start, to, insert: '' }]);
  }
  if (m.grid) {
    // the rules under it, which the row brought
    const leads = g.boundaries[at + 1]!.filter((x) => x.cols === undefined).map((x) => x.lead);
    const lastLead = leads[leads.length - 1];
    if (lastLead && (next === null || lastLead.span.to <= rowStart(next))) stop = lastLead.span.to;
  }
  const le = lineEnd(s, stop);
  const rest = s.slice(stop, le);
  if (/^[ \t\r]*(%.*)?$/.test(rest)) {
    const ls = lineStart(s, start);
    return ok(s, [...reps, { from: ls, to: Math.min(s.length, le + 1), insert: '' }]);
  }
  if (next && rowStart(next) < le) return ok(s, [...reps, { from: start, to: rowStart(next), insert: '' }]);
  // rules follow on its line: the row and the line break before it go, the rules stay
  const ls = lineStart(s, start);
  return ok(s, [...reps, { from: Math.max(t.body.from, ls - 1), to: stop, insert: '' }]);
}

// ---------------------------------------------------------------- columns

type ColumnEntry = Extract<SpecEntry, { kind: 'column' }>;
type RepeatEntry = Extract<SpecEntry, { kind: 'repeat' }>;

/** The spec entry of the top level that holds column k: the column, or the repeat it lies in. */
function topEntry(c: SpecColumn): ColumnEntry | RepeatEntry {
  return c.repeats[0]?.entry ?? c.entry;
}

/** The top-level entries between two top-level entries (exclusive), as text without blanks. */
function between(t: Table, a: SpecEntry | null, b: SpecEntry | null): SpecEntry[] {
  const from = a ? a.span.to : t.args[t.specArg!]!.inner.from;
  const to = b ? b.span.from : t.args[t.specArg!]!.inner.to;
  return t.spec.filter((e) => e.kind !== 'trivia' && e.span.from >= from && e.span.to <= to);
}

/** The spec's boundaries as text (rules and separators between columns, blanks left out), when it has no repeats. */
function boundaryTexts(t: Table): string[] | null {
  if (t.spec.some((e) => e.kind === 'repeat')) return null;
  const cols = t.spec.filter((e): e is ColumnEntry => e.kind === 'column');
  if (cols.some((c) => c.columns !== 1)) return null;
  const out: string[] = [];
  for (let k = 0; k <= cols.length; k++) out.push(between(t, cols[k - 1] ?? null, cols[k] ?? null).map((e) => t.text.slice(e.span.from, e.span.to)).join(''));
  return out;
}

/** Whether the spec's entries are separated by blanks (`l c r`). */
function spacedSpec(t: Table): boolean {
  const gaps = t.spec.filter((e) => e.kind === 'trivia' && e.span.from > t.args[t.specArg!]!.inner.from && e.span.to < t.args[t.specArg!]!.inner.to);
  const tops = t.spec.filter((e) => e.kind !== 'trivia').length;
  return tops > 1 && gaps.length >= tops - 1 && gaps.every((e) => !t.text.slice(e.span.from, e.span.to).includes('\n'));
}

/** Whether every boundary of the spec, the outer ones included, has the same rule text, not empty (`|l|c|r|`). */
function ruledSpec(t: Table): string | null {
  const b = boundaryTexts(t);
  if (!b || b.length < 3 || b[0] === '' || !b.every((x) => x === b[0])) return null;
  return b[0]!;
}

/** The replacement in the spec for a new column at boundary `at`. */
function specInsert(t: Table, at: number, side: 'left' | 'right', text: string): Replacement[] | string {
  const s = t.text;
  const cols = t.columns;
  const n = cols.length;
  const left = at > 0 ? cols[at - 1]! : null;
  const right = at < n ? cols[at]! : null;
  const rep = (left && left.repeats[0]) ?? (right && right.repeats[0]);
  if (rep) {
    const R = rep.entry;
    const unit = R.entries.filter((e) => e.kind !== 'trivia');
    const unitText = unit.length === 1 && unit[0]!.kind === 'column' && unit[0]!.columns === 1 ? s.slice(unit[0]!.span.from, unit[0]!.span.to) : null;
    const inside = left?.repeats[0]?.entry === R && right?.repeats[0]?.entry === R;
    if (unitText !== null && unitText === text && R.count !== null) return [{ from: R.countArg.inner.from, to: R.countArg.inner.to, insert: String(R.count + 1) }];
    if (inside) {
      // expand the repeat, the new column among its copies
      if (R.count === null || R.entries.some((e) => e.kind === 'repeat')) return 'a column inside a nested or uncounted *{…}{…}';
      const body = s.slice(R.body.inner.from, R.body.inner.to);
      const per = R.entries.reduce((k, e) => k + (e.kind === 'column' ? e.columns : 0), 0);
      const first = cols.findIndex((c) => c.repeats[0]?.entry === R);
      const k = (at - first) / per;
      if (!Number.isInteger(k)) return 'a column inside a repeated group of several columns';
      return [{ from: R.span.from, to: R.span.to, insert: `${body.repeat(k)}${text}${body.repeat(R.count - k)}` }];
    }
  }
  const spaced = spacedSpec(t);
  const ruled = ruledSpec(t);
  const a = left ? topEntry(left) : null;
  const b = right ? topEntry(right) : null;
  if (!b || (at > 0 && side === 'left' && a)) {
    // after the column on the left, before the boundary
    const pos = a!.span.to;
    return [{ from: pos, to: pos, insert: `${ruled ?? ''}${spaced ? ' ' : ''}${text}` }];
  }
  const pos = b.span.from;
  return [{ from: pos, to: pos, insert: `${text}${ruled ?? ''}${spaced ? ' ' : ''}` }];
}

/** The replacement in the spec that takes column `at` away (the mirror of specInsert). */
function specDelete(t: Table, at: number): Replacement[] | string {
  const s = t.text;
  const cols = t.columns;
  const n = cols.length;
  const c = cols[at]!;
  const R = c.repeats[0]?.entry;
  if (R) {
    if (R.count === null || R.entries.some((e) => e.kind === 'repeat')) return 'a column inside a nested or uncounted *{…}{…}';
    const per = R.entries.reduce((k, e) => k + (e.kind === 'column' ? e.columns : 0), 0);
    if (per === 1 && R.count > 1) return [{ from: R.countArg.inner.from, to: R.countArg.inner.to, insert: String(R.count - 1) }];
    if (per > 1) return 'a column inside a repeated group of several columns';
    // a repeat of one: the repeat goes, as a column would
  }
  if (c.entry.columns !== 1) return 'a column made by a column type of several columns';
  const e = R ?? c.entry;
  const spaced = spacedSpec(t);
  const ruled = ruledSpec(t);
  const inner = t.args[t.specArg!]!.inner;
  let from = e.span.from;
  let to = e.span.to;
  if (ruled) {
    if (at < n - 1) to = topEntry(cols[at + 1]!).span.from;
    else from = topEntry(cols[at - 1]!).span.to;
  }
  if (spaced) {
    if (at < n - 1 && /^[ \t]/.test(s.slice(to, to + 1)) && !ruled) to++;
    else if (at < n - 1 && ruled && /[ \t]$/.test(s.slice(from - 1, from)) === false && /^[ \t]/.test(s.slice(to, to + 1))) to++;
    else if (at === n - 1 && /[ \t]$/.test(s.slice(Math.max(inner.from, from - 1), from))) from--;
  }
  return [{ from, to, insert: '' }];
}

/** A cline/cmidrule range renumbered (or the rule removed) for a column inserted (+1) or deleted (−1) at `at`. */
function rangeEdit(s: string, lead: Lead, at: number, by: 1 | -1): Replacement | null {
  const r = lead.range!;
  const d = at + 1; // the column, 1-based
  let { from, to } = r;
  if (by === 1) {
    if (d <= from) {
      from++;
      to++;
    } else if (d <= to) to++;
    else return null;
  } else {
    if (d < from) {
      from--;
      to--;
    } else if (d <= to) {
      if (from === to) {
        // the rule's only column goes: the rule goes, with the blanks after it on its line
        let e = lead.span.to;
        while (s[e] === ' ' || s[e] === '\t') e++;
        return { from: lead.span.from, to: e, insert: '' };
      }
      to--;
    } else return null;
  }
  const text = s.slice(r.span.from, r.span.to);
  const m = /^(\s*)(\d+)(\s*-\s*)(\d+)(\s*)$/.exec(text)!;
  return { from: r.span.from, to: r.span.to, insert: `${m[1]}${from}${m[3]}${to}${m[5]}` };
}

export interface InsertColumnOptions {
  /** The new column's spec text (`l`, `p{3cm}`, `S[table-format=2.1]`); default a copy of its neighbour's. */
  spec?: string;
  /** The new column's cells, by logical row; default empty. */
  cells?: readonly string[];
  /** Which neighbour the new column is written beside in the spec when a rule or separator lies between: `right` of column at − 1 (default) or `left` of column at. */
  side?: 'left' | 'right';
}

/**
 * Insert a column so that it becomes column `at` (0 … columns): the spec gets its entry (a copy of
 * its neighbour's by default; in a spec ruled at every boundary, with its rule; in a `*{n}{…}` of
 * the same column, n + 1), every row a cell (a `\multicolumn` it falls inside spans one more), and
 * `\cline` and `\cmidrule` ranges are renumbered.
 */
export function insertColumn(g: Grid, at: number, o: InsertColumnOptions = {}): EditResult {
  if (g.tblr) return tblrInsertColumn(g, at, o);
  const why = structureRefusal(g);
  if (why) return refuse(why);
  const t = g.table;
  const s = t.text;
  if (at < 0 || at > g.columns) return refuse(`no place ${at} for a column`);
  if (g.boundaries.some((b) => b.some((r) => r.name === 'hhline'))) return refuse('an \\hhline names every column (a later stage)');
  const ref = t.columns[at > 0 ? at - 1 : 0];
  const specText = o.spec ?? (ref && ref.entry.columns === 1 ? s.slice(ref.entry.span.from, ref.entry.span.to) : 'l');
  const sp = specInsert(t, at, o.side ?? 'right', specText);
  if (typeof sp === 'string') return refuse(sp);
  const reps: Replacement[] = [...sp];
  const m = mannerOf(g);
  const { left, right } = sepParts(m);
  const texts = g.rows.map((_, r) => (at === 0 ? guardText(o.cells?.[r] ?? '', takenBefore(g, r)) : (o.cells?.[r] ?? '')));
  const width = Math.max(0, ...texts.map((x) => displayWidth(x)));
  const padded = (x: string): string => (m.aligned ? x + ' '.repeat(width - displayWidth(x)) : x);
  g.rows.forEach((gr, r) => {
    const content = texts[r]!;
    const cells = gr.cells;
    if (cells.some((c) => c.whole)) return;
    const across = cells.find((c) => c.col < at && at < c.col + c.colSpan);
    if (across) {
      const mc = across.cell.multicolumn!;
      reps.push({ from: mc.nArg.inner.from, to: mc.nArg.inner.to, insert: String(mc.n! + 1) });
      return;
    }
    const rowWidth = cells.reduce((k, c) => Math.max(k, c.col + c.colSpan), 0);
    if (at === 0) {
      const c0 = cells[0]!.cell;
      reps.push({ from: c0.content.from, to: c0.content.from, insert: m.aligned ? `${padded(content)}${left}&${right}` : content === '' ? `&${right}` : `${content}${left}&${right}` });
      return;
    }
    if (at > rowWidth) {
      // a short row: only a cell with text needs writing, after the empty cells before it
      if (content === '') return;
      const last = cells[cells.length - 1]!.cell;
      let ins = '';
      for (let k = rowWidth; k < at; k++) ins += `${left}&`;
      reps.push({ from: last.content.to, to: last.content.to, insert: `${ins}${left}&${right}${content}` });
      return;
    }
    const prev = cells.find((c) => c.col + c.colSpan === at)!;
    const pc = prev.cell;
    if (m.aligned) {
      // before the & after the previous cell (or the row end), so that the & columns keep their places
      const stop = pc.amp ? pc.amp.from : gr.row.end ? gr.row.end.span.from : pc.content.to;
      if (pc.amp) reps.push({ from: stop, to: stop, insert: `&${right}${padded(content)}${left}` });
      else reps.push({ from: stop, to: stop, insert: `&${right}${padded(content)}${gr.row.end ? m.endSep : ''}` });
      return;
    }
    if (pc === gr.row.cells[0] && pc.content.from === pc.content.to && pc.amp) {
      // an empty first cell: its blanks are the row's lead, so the new cell goes after its &
      reps.push({ from: pc.amp.from, to: pc.amp.from, insert: `&${content === '' ? '' : right + content}${left}` });
      return;
    }
    reps.push({ from: pc.content.to, to: pc.content.to, insert: `${left}&${content === '' ? '' : right + content}` });
  });
  for (const b of g.boundaries) for (const rule of b) if (rule.lead.range) {
    const e = rangeEdit(s, rule.lead, at, 1);
    if (e) reps.push(e);
  }
  return ok(s, reps);
}

/**
 * Delete column `at`: its spec entry (with its rule in a ruled spec; n − 1 in a `*{n}{…}`), its cell
 * in every row (a `\multicolumn` over it spans one fewer), and `\cline` and `\cmidrule` ranges
 * renumbered (a rule over that column alone goes).
 */
export function deleteColumn(g: Grid, at: number): EditResult {
  if (g.tblr) return tblrDeleteColumn(g, at);
  const why = structureRefusal(g);
  if (why) return refuse(why);
  const t = g.table;
  const s = t.text;
  if (at < 0 || at >= g.columns) return refuse(`no column ${at + 1}`);
  if (g.columns === 1) return refuse('the table has one column');
  if (g.boundaries.some((b) => b.some((r) => r.name === 'hhline'))) return refuse('an \\hhline names every column (a later stage)');
  const sp = specDelete(t, at);
  if (typeof sp === 'string') return refuse(sp);
  const reps: Replacement[] = [...sp];
  const m = mannerOf(g);
  for (const gr of g.rows) {
    const cells = gr.cells;
    if (cells.some((c) => c.whole)) continue;
    const over = cells.find((c) => c.col <= at && at < c.col + c.colSpan);
    if (!over) continue; // a short row
    if (over.colSpan > 1) {
      const mc = over.cell.multicolumn!;
      reps.push({ from: mc.nArg.inner.from, to: mc.nArg.inner.to, insert: String(mc.n! - 1) });
      continue;
    }
    const c = over.cell;
    const i = gr.row.cells.indexOf(c);
    if (gr.row.cells.length === 1) {
      reps.push({ from: c.content.from, to: c.content.to, insert: '' });
      continue;
    }
    if (i === 0) {
      // the cell, its &, and the blanks after it on the line; an empty cell lined up, the padding before its & too
      let e = c.amp!.to;
      while (s[e] === ' ' || s[e] === '\t') e++;
      let from = c.content.from;
      if (m.aligned && from === c.content.to) {
        const ls = lineStart(s, from);
        const keep = blank(s, ls, from) ? Math.min(from, ls + m.indent.length) : from;
        while (from > keep && (s[from - 1] === ' ' || s[from - 1] === '\t')) from--;
      }
      reps.push({ from, to: e, insert: '' });
      // the next cell is now the first: guarded from what comes before the row, if that would take its start
      const nx = gr.row.cells[1]!;
      const nt = s.slice(nx.content.from, nx.content.to);
      const nb = /^\s*/.exec(nt)![0].length;
      if (nt[nb] !== undefined && (takenBefore(g, g.rows.indexOf(gr)).includes(nt[nb]!) || leadsRow(nt))) reps.push({ from: nx.content.from + nb, to: nx.content.from + nb, insert: '{}' });
      continue;
    }
    const prev = gr.row.cells[i - 1]!;
    if (i === 1 && prev.content.from === prev.content.to && !m.aligned) {
      // after an empty first cell (whose blanks are the row's lead): its & and this cell
      reps.push({ from: prev.amp!.from, to: c.amp ? c.amp.from : c.content.to, insert: '' });
      continue;
    }
    if (m.aligned) {
      const stop = c.amp ? c.amp.from : gr.row.end ? gr.row.end.span.from : c.content.to;
      reps.push({ from: prev.amp!.from, to: stop, insert: '' });
      continue;
    }
    reps.push({ from: prev.content.to, to: c.content.to, insert: '' });
  }
  for (const b of g.boundaries) for (const rule of b) if (rule.lead.range) {
    const e = rangeEdit(s, rule.lead, at, -1);
    if (e) reps.push(e);
  }
  return ok(s, reps);
}

/** The cell of a grid at (row, col) that an edit of its text changes (for callers that show it). */
export function cellText(g: Grid, row: number, col: number): string | null {
  const sl = g.slots[row]?.[col];
  if (!sl) return null;
  const c = sl.kind === 'cell' ? sl.cell : sl.kind === 'spanned' ? sl.by : sl.kind === 'covered' ? sl.own : null;
  return c ? g.table.text.slice(c.text.from, c.text.to) : null;
}

export type { Cell };
