/**
 * The table's parser (docs/25 §2.1): a lossless reading of one table environment, from its
 * `\begin` to its `\end`, into its arguments, its column spec (spec.ts) and its body as rows of
 * cells.
 *
 * Every byte belongs to exactly one leaf (`leaves`), and `print` gives the text back: the property
 * the tests check over the corpus and generated tables. It never throws. What it does not know
 * stays text inside a cell; a row the parse cannot trust is marked by the grid (grid.ts), never
 * dropped or rewritten.
 *
 * The body at the table's own level (not inside braces, a nested environment or `\verb`):
 *
 * - `&` ends a cell;
 * - `\\` (with `*` and `[len]`, which LaTeX looks for past blanks and one line end), `\tabularnewline`,
 *   `\cr`, `\crcr`, and longtable's `\endhead`, `\endfirsthead`, `\endfoot`, `\endlastfoot` and
 *   `\kill` end a row. In a column whose `>{…}` says `\raggedright`, `\centering` or `\raggedleft`
 *   without `\arraybackslash`, `\\` is a line break of the cell, not a row end (spec.ts
 *   `breaksLines`);
 * - before a row's first cell: rules (`\hline`, `\cline`, booktabs', makecell's, hhline's,
 *   arydshln's), `\addlinespace`, `\noalign`, `\rowcolor`, `\arrayrulecolor`, page-break commands,
 *   blanks and comments: the row's lead;
 * - anything else is a cell's text.
 */
import type { Arg, Span } from './scan.ts';
import { argAt, beginAt, commentEnd, csAt, csEnd, envEnd, isBlank, isLetter, skipSpaces, verbEnd } from './scan.ts';
import type { ColumnType, SpecColumn, SpecEntry } from './spec.ts';
import { breaksLines, expandColumns, parseSpec, specLeaves } from './spec.ts';
import type { TblrSpec } from './tblr-spec.ts';
import { readTblrInner, spanOptions, TBLR_ENVS } from './tblr-spec.ts';

export type { Arg, Span } from './scan.ts';

/** Commands of a row's lead: a rule, space or colour between rows. */
export interface Lead {
  kind: 'lead';
  name: string;
  span: Span;
  /** Optional `[…]` and `(…)` arguments and mandatory `{…}` ones, in order. */
  args: Arg[];
  /** For `\cline{a-b}`, `\cmidrule{a-b}` and their relatives: the columns, 1-based, and the text holding them. */
  range?: { from: number; to: number; span: Span };
}

export interface Trivia {
  kind: 'trivia';
  /** Blanks or a comment (`%` to its line's end, without the line end). */
  span: Span;
}

export interface Multicolumn {
  span: Span;
  n: number | null;
  nArg: Arg;
  spec: Arg;
  specEntries: SpecEntry[];
  body: Arg;
}

export interface Multirow {
  span: Span;
  /** Rows, possibly negative (upwards); null when not a whole number. */
  n: number | null;
  nArg: Arg;
  /** The text: the last argument. */
  body: Arg;
}

/** tabularray's `\SetCell[r=…,c=…]{styles}` at a cell's start (stage 7). */
export interface SetCell {
  span: Span;
  /** The optional argument (the span options), or null. */
  opt: Arg | null;
  styles: Arg;
  /** Rows and columns spanned; null when a value is not a number. */
  r: number | null;
  c: number | null;
}

export interface Cell {
  kind: 'cell';
  /** From after the previous `&` (or the row's lead) to the next `&` or row end. */
  span: Span;
  /** Its text without blanks and comments at either end; empty at the cell's start when there is none. */
  content: Span;
  /** The `&` after it, or null for the row's last cell. */
  amp: Span | null;
  multicolumn?: Multicolumn;
  multirow?: Multirow;
  /** In a tblr table: its `\SetCell`, when the cell starts with one. */
  setCell?: SetCell;
  /** In a tblr table: the table commands at the cell's start (`\SetCell`, `\SetVline`, `\SetColumn` …), which an edit of its text keeps. */
  commands?: Span;
}

export type RowEndKind = '\\\\' | 'tabularnewline' | 'cr' | 'crcr' | 'endhead' | 'endfirsthead' | 'endfoot' | 'endlastfoot' | 'kill';

export interface RowEnd {
  kind: RowEndKind;
  /** From the command to the end of its optional argument. */
  span: Span;
  star: boolean;
  opt?: Arg;
}

export interface Row {
  kind: 'row';
  span: Span;
  lead: Array<Lead | Trivia>;
  /** Empty for the tail: rules after the last row end, with no cell. */
  cells: Cell[];
  end: RowEnd | null;
}

export interface Table {
  kind: 'table';
  text: string;
  env: string;
  /** `\begin{env}`; null when the text does not start with one (then the whole text is the body). */
  begin: Span | null;
  /** The environment's arguments, with the blanks before each (gaps) as leaves of their own. */
  args: Arg[];
  /** Index into args of the column spec, of the width (tabular*, tabularx…), of the position. */
  specArg: number | null;
  widthArg: number | null;
  posArg: number | null;
  spec: SpecEntry[];
  /** The columns of the spec, expanded. */
  columns: SpecColumn[];
  body: Span;
  rows: Row[];
  end: Span | null;
  /**
   * A tabularray table (`tblr`, `longtblr`, `talltblr`; stage 7): its inner spec read as keys or as a
   * column spec alone (tblr-spec.ts), and its outer spec. `spec` and `columns` are then the colspec's
   * (the colspec key's value, or the whole inner argument), and `specArg` is the inner argument.
   */
  tblr?: TblrSpec & { outer: Arg | null };
}

export interface ParseOptions {
  /** Column types the document defines (spec.ts `columnTypesIn`). */
  types?: ReadonlyMap<string, ColumnType>;
}

/**
 * Environments read as tables, and their arguments before the body: `[` optional, `{` mandatory,
 * `s` the column spec (mandatory), `w` a width (mandatory). Arguments after the spec: none, except
 * NiceTabular's options.
 */
export const TABLE_ENVS: Readonly<Record<string, string>> = {
  tabular: '[s', 'tabular*': 'w[s', tabularx: 'w[s', tabulary: 'w[s', xltabular: '[ws',
  longtable: '[s', 'longtable*': '[s', array: '[s', supertabular: 's', 'supertabular*': 'ws', mpsupertabular: 's', 'mpsupertabular*': 'ws', xtabular: '[s', 'xtabular*': 'w[s',
  NiceTabular: '[s[', 'NiceTabular*': 'w[s[', NiceTabularX: 'w[s[', NiceArray: '[s[',
  tblr: '[s', longtblr: '[s', talltblr: '[s',
};

/**
 * Rules and other commands of a row's lead, and their arguments (`[` optional, `(` optional, `{`
 * mandatory, `r` a range `{a-b}`). booktabs' `(` on `\toprule`, `\midrule` and `\bottomrule` is
 * theirs only in a longtable (`leadPattern`).
 */
const LEAD: Readonly<Record<string, string>> = {
  hline: '', firsthline: '[', lasthline: '[', hdashline: '[', toprule: '[(', midrule: '[(', bottomrule: '[(',
  cline: 'r', cmidrule: '[(r', cdashline: 'r', Xcline: 'r{', Xhline: '{', specialrule: '{{{', addlinespace: '[', morecmidrules: '',
  hhline: '{', noalign: '{', rowcolor: '[{[[', arrayrulecolor: '[{', hiderowcolors: '', showrowcolors: '', rowcolors: '[{{{', 'rowcolors*': '[{{{',
  pagebreak: '[', nopagebreak: '[', newpage: '', clearpage: '', SetHline: '[{{', SetRow: '[{',
};

/**
 * Environments built on longtable. In them booktabs' `\toprule`, `\midrule` and `\bottomrule` take a
 * `(trim)` after their `[width]` (booktabs' `\@BLTrule`, chosen when `\hline` is longtable's);
 * elsewhere they take only `[width]`, and a `(` after one is the next cell's text.
 */
export const LONG_RULE_ENVS: ReadonlySet<string> = new Set(['longtable', 'longtable*', 'xltabular']);
const TRIMMED_IN_LONGTABLE: ReadonlySet<string> = new Set(['toprule', 'midrule', 'bottomrule']);

/**
 * tabularray's table commands before a row's first cell, where they differ from the kernel's:
 * `\hline[styles]`, `\cline[styles]{cols}`, booktabs' rules with `[options]` (its library),
 * `\SetHline[index]{cols}{styles}`, `\SetHlines`, `\SetRow[…]{…}`, `\SetRows`, `\hborder{…}`.
 */
const TBLR_LEAD: Readonly<Record<string, string>> = {
  hline: '[', cline: '[r', firsthline: '[', lasthline: '[', toprule: '[', midrule: '[', bottomrule: '[', cmidrule: '[r', cmidrulemore: '[r', morecmidrules: '',
  SetHline: '[{{', SetHlines: '[{{', SetRow: '[{', SetRows: '[{', hborder: '{', pagebreak: '[', nopagebreak: '[',
};

/** A lead command's arguments in a table that is (`long`) or is not built on longtable, or a tabularray table; undefined when it is no lead command. */
function leadPattern(name: string, long: boolean, tblr = false): string | undefined {
  if (tblr) return TBLR_LEAD[name];
  const p = LEAD[name];
  return p !== undefined && !long && TRIMMED_IN_LONGTABLE.has(name) ? p.replace('(', '') : p;
}

/**
 * The openers TeX would still take as a lead item's arguments after it: its optional arguments
 * (`[`, `(`) after the last one it has. A row's first text starting with one is guarded (edit.ts
 * `takenBefore`).
 */
export function openersAfter(s: string, lead: Lead, long: boolean, tblr = false): string {
  const p = (leadPattern(lead.name, long, tblr) ?? '').replace('r', '{');
  let k = 0;
  let ai = 0;
  for (let i = 0; i < p.length && ai < lead.args.length; i++) {
    const open = p[i] === '[' ? '[' : p[i] === '(' ? '(' : '{';
    if (s[lead.args[ai]!.span.from] === open) {
      ai++;
      k = i + 1;
    }
  }
  return [...p.slice(k)].filter((c) => c === '[' || c === '(').join('');
}

/** Whether a text, put at a row's start, would begin the row's lead (a rule or colour command), not its first cell. */
export function leadsRow(text: string): boolean {
  const m = /^\s*\\([A-Za-z@]+\*?)/.exec(text);
  return m !== null && LEAD[m[1]!] !== undefined;
}

const ROW_ENDS: ReadonlySet<string> = new Set(['tabularnewline', 'cr', 'crcr', 'endhead', 'endfirsthead', 'endfoot', 'endlastfoot', 'kill']);

/** Read `pattern`'s arguments from j: optional ones skipped when absent. Null when a mandatory one is missing. */
function readArgs(s: string, j: number, end: number, pattern: string): { args: Arg[]; to: number } | null {
  const args: Arg[] = [];
  let k = j;
  for (const p of pattern) {
    const at = skipSpaces(s, k, end);
    const open = p === '[' ? '[' : p === '(' ? '(' : '{';
    if (s[at] !== open) {
      if (p === '[' || p === '(') continue;
      return null;
    }
    const a = argAt(s, at, end);
    if (!a) return null;
    args.push(a);
    k = a.span.to;
  }
  return { args, to: k };
}

interface Item {
  kind: 'trivia' | 'lead' | 'amp' | 'end' | 'text';
  span: Span;
  lead?: Lead;
  end?: RowEnd;
}

/** One item of the body at i, at the table's own level. `inCell`: a cell has begun (rules are text then). */
function itemAt(s: string, i: number, to: number, inCell: boolean, cellBreaks: boolean, long = false, tblr = false): Item {
  const c = s[i]!;
  if (isBlank(c)) {
    let j = i;
    while (j < to && isBlank(s[j])) j++;
    return { kind: 'trivia', span: { from: i, to: j } };
  }
  if (c === '%') return { kind: 'trivia', span: { from: i, to: commentEnd(s, i, to) } };
  if (c === '&') return { kind: 'amp', span: { from: i, to: i + 1 } };
  if (c === '{') {
    const a = argAt(s, i, to);
    return { kind: 'text', span: { from: i, to: a ? a.span.to : to } };
  }
  if (c !== '\\') return { kind: 'text', span: { from: i, to: i + 1 } };
  const name = csAt(s, i);
  if (name === null) return { kind: 'text', span: { from: i, to: Math.min(to, i + 1) } };
  const after = csEnd(i, name);
  if (name === '\\' && !cellBreaks) {
    // \\, \\*, \\[len]: LaTeX looks for * and [ past blanks (\@ifstar, \@ifnextchar)
    let k = skipSpaces(s, after, to);
    let star = false;
    let endAt = after;
    if (s[k] === '*') {
      star = true;
      endAt = k + 1;
      k = skipSpaces(s, k + 1, to);
    }
    let opt: Arg | undefined;
    if (s[k] === '[') {
      const a = argAt(s, k, to);
      if (a) {
        opt = a;
        endAt = a.span.to;
      }
    }
    return { kind: 'end', span: { from: i, to: endAt }, end: { kind: '\\\\', span: { from: i, to: endAt }, star, ...(opt ? { opt } : {}) } };
  }
  if (ROW_ENDS.has(name)) {
    let endAt = after;
    let opt: Arg | undefined;
    if (name === 'tabularnewline') {
      const k = skipSpaces(s, after, to);
      if (s[k] === '[') {
        const a = argAt(s, k, to);
        if (a) {
          opt = a;
          endAt = a.span.to;
        }
      }
    }
    return { kind: 'end', span: { from: i, to: endAt }, end: { kind: name as RowEndKind, span: { from: i, to: endAt }, star: false, ...(opt ? { opt } : {}) } };
  }
  const leadArgs = inCell ? undefined : leadPattern(name, long, tblr);
  if (leadArgs !== undefined) {
    const pattern = leadArgs.replace('r', '{');
    let j = after;
    if (name === 'rowcolors' && s[j] === '*') j++;
    const r = readArgs(s, j, to, pattern);
    if (r) {
      const lead: Lead = { kind: 'lead', name, span: { from: i, to: r.to }, args: r.args };
      if (leadArgs.includes('r')) {
        const a = r.args.find((x) => s[x.span.from] === '{');
        const m = a ? /^\s*(\d+)\s*-\s*(\d+)\s*$/.exec(s.slice(a.inner.from, a.inner.to)) : null;
        if (a && m) lead.range = { from: Number(m[1]), to: Number(m[2]), span: a.inner };
      }
      return { kind: 'lead', span: lead.span, lead };
    }
  }
  if (name === 'begin') {
    const b = beginAt(s, i);
    if (b) {
      const e = envEnd(s, b.name, b.after, to);
      return { kind: 'text', span: { from: i, to: e < 0 ? to : e + `\\end{${b.name}}`.length } };
    }
  }
  if (name === 'verb') return { kind: 'text', span: { from: i, to: Math.min(to, verbEnd(s, i)) } };
  if (isLetter(name[0]) && s[after] === '[') {
    // a command's optional argument is its own: a \\ or & inside it is not the table's (`\csvreader[late after line=\\]`)
    const a = argAt(s, after, to);
    if (a) return { kind: 'text', span: { from: i, to: a.span.to } };
  }
  return { kind: 'text', span: { from: i, to: after } };
}

/** tabularray's table commands that may stand at a cell's start, and their arguments. */
const TBLR_CELL_COMMANDS: Readonly<Record<string, string>> = { SetCell: '[{', SetCells: '[{', SetColumn: '[{', SetColumns: '[{', SetVline: '[{{', SetVlines: '[{{', vline: '[', rline: '[{', vborder: '{' };

/** In a tblr table: the table commands at a cell's start, and its `\SetCell`. */
function tblrCommandsOf(s: string, cell: Cell): void {
  const c = cell.content;
  let at = c.from;
  let last = -1;
  for (;;) {
    const name = csAt(s, at);
    if (name === null || TBLR_CELL_COMMANDS[name] === undefined || isLetter(s[at + 1 + name.length])) break;
    const r = readArgs(s, at + 1 + name.length, c.to, TBLR_CELL_COMMANDS[name]!);
    if (!r || (TBLR_CELL_COMMANDS[name]!.includes('{') && !r.args.some((a) => s[a.span.from] === '{'))) break;
    if (name === 'SetCell' && !cell.setCell) {
      const opt = r.args.find((a) => s[a.span.from] === '[') ?? null;
      const styles = r.args.find((a) => s[a.span.from] === '{')!;
      const so = spanOptions(s, opt);
      cell.setCell = { span: { from: at, to: r.to }, opt, styles, r: so ? so.r : null, c: so ? so.c : null };
    }
    last = r.to;
    at = skipSpaces(s, r.to, c.to);
  }
  if (last >= 0) cell.commands = { from: c.from, to: last };
}

/** `\multicolumn{n}{spec}{text}` at the content's start, and `\multirow…{text}` (possibly inside it). */
function spansOf(s: string, cell: Cell, o: ParseOptions, tblr = false): void {
  const c = cell.content;
  if (c.from === c.to) return;
  if (tblr) {
    tblrCommandsOf(s, cell);
    return;
  }
  let at = c.from;
  if (s.startsWith('\\multicolumn', at) && !isLetter(s[at + 12])) {
    const r = readArgs(s, at + 12, c.to, '{{{');
    if (r) {
      const [nArg, spec, body] = r.args as [Arg, Arg, Arg];
      const t = s.slice(nArg.inner.from, nArg.inner.to).trim();
      cell.multicolumn = { span: { from: at, to: r.to }, n: /^\d+$/.test(t) ? Number(t) : null, nArg, spec, specEntries: parseSpec(s, spec.inner.from, spec.inner.to, o), body };
      at = skipSpaces(s, body.inner.from, body.inner.to);
    }
  }
  if (s.startsWith('\\multirow', at) && !isLetter(s[at + 9])) {
    // \multirow[vpos]{nrows}[bigstruts]{width}[vmove]{text}
    const r = readArgs(s, at + 9, c.to, '[{[{[{');
    if (r) {
      const mand = r.args.filter((a) => s[a.span.from] === '{');
      const nArg = mand[0]!;
      const t = s.slice(nArg.inner.from, nArg.inner.to).trim();
      cell.multirow = { span: { from: at, to: r.to }, n: /^-?\d+$/.test(t) ? Number(t) : null, nArg, body: mand[mand.length - 1]! };
    }
  }
}

/** Parse the body [from, to) of a table whose columns are `columns` into rows; `long`: the table is built on longtable (`LONG_RULE_ENVS`). */
export function parseBody(s: string, from: number, to: number, columns: readonly SpecColumn[], o: ParseOptions = {}, long = false, tblr = false): Row[] {
  const rows: Row[] = [];
  let i = from;
  while (i < to) {
    const row: Row = { kind: 'row', span: { from: i, to: i }, lead: [], cells: [], end: null };
    // the lead
    let j = i;
    for (;;) {
      if (j >= to) break;
      const it = itemAt(s, j, to, false, false, long, tblr);
      if (it.kind === 'trivia') row.lead.push({ kind: 'trivia', span: it.span });
      else if (it.kind === 'lead') row.lead.push(it.lead!);
      else break;
      j = it.span.to;
    }
    if (j >= to) {
      // the tail: rules and blanks after the last row end
      row.span = { from: i, to };
      if (row.lead.length) rows.push(row);
      break;
    }
    // the cells
    let cellFrom = j;
    let col = 0;
    let first = -1;
    let last = -1;
    const finish = (endAt: number, amp: Span | null): void => {
      const content = first < 0 ? { from: cellFrom, to: cellFrom } : { from: first, to: last };
      const cell: Cell = { kind: 'cell', span: { from: cellFrom, to: endAt }, content, amp };
      spansOf(s, cell, o, tblr);
      row.cells.push(cell);
      col += cell.multicolumn?.n ?? 1;
      first = -1;
      last = -1;
    };
    while (j < to) {
      const spanned = columns[col];
      const multicolumnHere = first >= 0 && s.startsWith('\\multicolumn', first);
      const it = itemAt(s, j, to, true, !tblr && !multicolumnHere && breaksLines(s, spanned?.entry), false, tblr);
      if (it.kind === 'amp') {
        finish(j, it.span);
        j = it.span.to;
        cellFrom = j;
        continue;
      }
      if (it.kind === 'end') {
        finish(j, null);
        row.end = it.end!;
        j = it.span.to;
        break;
      }
      if (it.kind === 'text' || it.kind === 'lead') {
        if (first < 0) first = it.span.from;
        last = it.span.to;
      }
      j = it.span.to;
    }
    if (!row.end) finish(j, null);
    row.span = { from: i, to: j };
    rows.push(row);
    i = j;
  }
  return rows;
}

/**
 * Parse one table: `text` from `\begin{env}` to after `\end{env}` (a text that does not start with
 * a table environment is read as a body alone, with no spec).
 */
export function parseTable(text: string, o: ParseOptions = {}): Table {
  const b = beginAt(text, 0);
  const pattern = b ? TABLE_ENVS[b.name] : undefined;
  if (!b || pattern === undefined) {
    return { kind: 'table', text, env: '', begin: null, args: [], specArg: null, widthArg: null, posArg: null, spec: [], columns: [], body: { from: 0, to: text.length }, rows: parseBody(text, 0, text.length, [], o), end: null };
  }
  const env = b.name;
  const endTag = `\\end{${env}}`;
  let endAt = text.endsWith(endTag) ? text.length - endTag.length : -1;
  // `\\end{…}` is a row end and the letters "end": the tag counts only after an even run of backslashes
  let slashes = 0;
  while (endAt - slashes - 1 >= 0 && text[endAt - slashes - 1] === '\\') slashes++;
  if (slashes % 2 === 1) endAt = -1;
  const limit = endAt < 0 ? text.length : endAt;
  const args: Arg[] = [];
  let specArg: number | null = null;
  let widthArg: number | null = null;
  let posArg: number | null = null;
  let k = b.after;
  for (const p of pattern) {
    const at = skipSpaces(text, k, limit, false);
    const open = p === '[' ? '[' : '{';
    if (text[at] !== open) {
      if (p === '[') continue;
      break;
    }
    const a = argAt(text, at, limit);
    if (!a) break;
    if (p === 's') specArg = args.length;
    else if (p === 'w') widthArg = args.length;
    else if (p === '[' && specArg === null && posArg === null) posArg = args.length;
    args.push(a);
    k = a.span.to;
  }
  const isTblr = TBLR_ENVS.has(env);
  // tabularray: the inner spec is keys or a column spec alone; the spec entries are the colspec's
  const tblr = isTblr && specArg !== null ? { ...readTblrInner(text, args[specArg]!), outer: posArg !== null ? args[posArg]! : null } : undefined;
  const specSpan = tblr ? tblr.colspec : specArg !== null ? args[specArg]!.inner : null;
  const spec = specSpan ? parseSpec(text, specSpan.from, specSpan.to, isTblr ? { tblr: true } : o) : [];
  const columns = [...expandColumns(spec)];
  // the body starts right after the last argument read; blanks between arguments are leaves of their own
  const body = { from: k, to: limit };
  return {
    kind: 'table', text, env, begin: { from: 0, to: b.after }, args, specArg, widthArg, posArg, spec, columns, body,
    rows: parseBody(text, body.from, body.to, columns, o, LONG_RULE_ENVS.has(env), isTblr), end: endAt < 0 ? null : { from: endAt, to: text.length },
    ...(tblr ? { tblr } : {}),
  };
}

/** The leaves of a table, in order: they tile its text (the parser's invariant). */
export function leaves(t: Table): Span[] {
  const out: Span[] = [];
  let at = 0;
  const push = (sp: Span): void => {
    if (sp.from > at) out.push({ from: at, to: sp.from }); // a gap: blanks between arguments
    out.push(sp);
    at = sp.to;
  };
  if (t.begin) push(t.begin);
  t.args.forEach((a, i) => {
    if (i === t.specArg) {
      push({ from: a.span.from, to: a.inner.from });
      for (const l of specLeaves(t.spec)) push(l);
      push({ from: a.inner.to, to: a.span.to });
    } else push(a.span);
  });
  for (const r of t.rows) {
    for (const l of r.lead) push(l.span);
    for (const c of r.cells) {
      push(c.span);
      if (c.amp) push(c.amp);
    }
    if (r.end) push(r.end.span);
  }
  if (t.end) push(t.end);
  else if (at < t.text.length) push({ from: at, to: t.text.length });
  return out;
}

/** The table's text from its leaves (equal to `t.text` whenever the leaves tile it). */
export function print(t: Table): string {
  let out = '';
  let at = 0;
  for (const l of leaves(t)) {
    if (l.from !== at) return out + '\u0000'; // a hole or an overlap: never equal to the text
    out += t.text.slice(l.from, l.to);
    at = l.to;
  }
  return at === t.text.length ? out : out + '\u0000';
}

/** The rows with cells (the logical rows), in order: the tail and empty segments left out. */
export function dataRows(t: Table): Row[] {
  return t.rows.filter((r) => r.cells.length > 0);
}

/** Whether a row's cells hold no text at all and it has a row end (an empty row TeX still sets). */
export function isEmptyRow(r: Row): boolean {
  return r.cells.every((c) => c.content.from === c.content.to);
}
