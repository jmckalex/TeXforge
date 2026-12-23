/**
 * pgfplots axes read from the picture's text (docs/26-pgfplots.md §2): the parser keeps an axis
 * environment as one opaque item; this reads its span again as an axis: its options, each
 * `\addplot` with its options and data source (inline `coordinates`, inline `table`, a table from a
 * file or a macro, an expression), legend entries, `\nextgroupplot`s, and what it does not read
 * (loops, macros), kept as parts it never writes. Offsets are the picture's, like the parser's, and
 * every byte of the axis belongs to one part or to the trivia between them, so edits are
 * replacements of spans and untouched bytes are never produced again.
 */
import type { Option, Options, Span } from './parse.ts';

/** Environments read as axes. polaraxis, smithchart and ternaryaxis are read but not transformed (their maps are not affine). */
export const AXIS_ENVIRONMENTS: ReadonlySet<string> = new Set(['axis', 'semilogxaxis', 'semilogyaxis', 'loglogaxis', 'groupplot', 'polaraxis', 'smithchart', 'ternaryaxis']);
/** The axis environments whose data map onto the canvas through an affine map of (log) data. */
export const AFFINE_AXES: ReadonlySet<string> = new Set(['axis', 'semilogxaxis', 'semilogyaxis', 'loglogaxis', 'groupplot']);

export interface DataNum {
  span: Span;
  text: string;
  /** The number, or null for a symbolic coordinate, a macro or an expression. NaN for nan, ±Infinity for inf. */
  value: number | null;
}

/** One point of an inline `coordinates {…}`: `(x,y)` or `(x,y,z)`, maybe with an error and a meta value. */
export interface CoordPoint {
  /** From `(` to the end of the meta value or error. */
  span: Span;
  /** The parentheses. */
  paren: Span;
  nums: DataNum[];
  error?: { span: Span; kind: '+-' | '+=' | '-='; nums: DataNum[] };
  /** `[…]` after the point, with the brackets. */
  meta?: Span;
}

export interface TableCell {
  span: Span;
  text: string;
  value: number | null;
}

export interface TableRow {
  /** The row's text from its first cell to its last (without the row separator). */
  span: Span;
  /** The whole line: from the line's start to after its separator (newline or `\\`), for deletion. */
  line: Span;
  cells: TableCell[];
}

export type ColSep = 'space' | 'comma' | 'semicolon' | 'colon' | 'tab' | 'ampersand';

/** A table inside `table {…}`. */
export interface InlineTable {
  /** Between the braces. */
  body: Span;
  rowSep: 'newline' | '\\\\';
  colSep: ColSep;
  header: TableCell[] | null;
  rows: TableRow[];
  /** The columns of x, y (and z), or null when computed (`x expr`) or not found. */
  cols: Array<number | null>;
  /** Why the table is not read for editing (a comment inside a row, an unknown column, …); null when it is. */
  unread: string | null;
}

export type PlotSource =
  | { kind: 'coordinates'; span: Span; body: Span; points: CoordPoint[]; unread: string | null }
  | { kind: 'table'; span: Span; options: Options | null; arg: Span; inline: InlineTable | null; file: string | null; macro: string | null }
  | { kind: 'expression'; span: Span; inner: Span; parametric: boolean; keyword: boolean }
  | { kind: 'fill between'; span: Span }
  | { kind: 'other'; span: Span; what: string };

export interface PlotText {
  kind: 'plot';
  /** `\addplot` to its `;`. */
  span: Span;
  /** `\addplot`, `\addplot3`, with the `+` when there is one. */
  command: Span;
  three: boolean;
  plus: boolean;
  options: Options | null;
  /** Where a new option list goes: after the command (and its `+`). */
  optionsAt: number;
  source: PlotSource;
  /** After the source, before the `;` (`\closedcycle`, nodes). */
  tail: Span;
}

export interface LegendEntry {
  /** The entry's text (without braces around it). */
  span: Span;
  text: string;
  /** In braces of its own (`{b, c}`) in a list. */
  braced?: boolean;
}

export type AxisPart =
  | PlotText
  | { kind: 'legendentry'; span: Span; options: Options | null; arg: Span; inner: Span; expanded: boolean }
  | { kind: 'legend'; span: Span; arg: Span; entries: LegendEntry[]; sep: ',' | '\\\\' }
  | { kind: 'nextgroupplot'; span: Span; options: Options | null; optionsAt: number }
  | { kind: 'loop'; span: Span; command: string }
  | { kind: 'other'; span: Span; command: string };

/** One axis: an environment, or one `\nextgroupplot` of a groupplot. */
export interface AxisText {
  env: string;
  /** The environment, `\begin` to `\end`. */
  span: Span;
  begin: Span;
  /** The environment's options (for a groupplot's panel: the `\nextgroupplot`'s). */
  options: Options | null;
  /** Where a new option list goes. */
  optionsAt: number;
  /** For a groupplot's panel: the environment's options, which all panels share. */
  shared?: Options | null;
  /** The panel's index in its groupplot. */
  panel?: number;
  /** The parts of this axis (for a panel: from its `\nextgroupplot` to the next). */
  parts: AxisPart[];
  plots: PlotText[];
  /** Where the body is (for a panel: from after its `\nextgroupplot`). */
  body: Span;
  end: Span;
  /** A part that makes plots the text does not show one by one (a loop, a macro): plots cannot be counted. */
  loops: boolean;
}

// --- the lexer: the same rules as parse.ts's Reader (copied here, not shared, so that parse.ts stays as it is) ---

const isLetter = (c: string | undefined): boolean => c !== undefined && /[A-Za-z@]/.test(c);
const isBlank = (c: string | undefined): boolean => c === ' ' || c === '\t' || c === '\n' || c === '\r';

/** After blanks and comments from i. */
export function trivia(s: string, i: number, end = s.length): number {
  while (i < end) {
    const c = s[i];
    if (isBlank(c)) i++;
    else if (c === '%') while (i < end && s[i] !== '\n') i++;
    else break;
  }
  return i;
}

/** A control word or symbol at i: its name, or null. */
function cs(s: string, i: number): string | null {
  if (s[i] !== '\\') return null;
  let j = i + 1;
  if (!isLetter(s[j])) return j < s.length ? s[j]! : null;
  while (isLetter(s[j])) j++;
  return s.slice(i + 1, j);
}

/** The end of the group opening at `open` (`{`, `[` or `(`): after its close, or -1. Braces nest inside all three. */
export function group(s: string, open: number, end = s.length): number {
  const o = s[open];
  const close = o === '{' ? '}' : o === '[' ? ']' : ')';
  let depth = 0;
  let j = open;
  while (j < end) {
    const c = s[j]!;
    if (c === '\\') j += 2;
    else if (c === '%') while (j < end && s[j] !== '\n') j++;
    else if (c === '{' && o !== '{') {
      j = group(s, j, end);
      if (j < 0) return -1;
    } else {
      if (c === o) depth++;
      else if (c === close && --depth === 0) return j + 1;
      j++;
    }
  }
  return -1;
}

/** The `;` ending a statement from i, outside groups; -1 when there is none before end. */
function semicolon(s: string, i: number, end: number): number {
  let j = i;
  while (j < end) {
    const c = s[j]!;
    if (c === '\\') j += 2;
    else if (c === '%') while (j < end && s[j] !== '\n') j++;
    else if (c === '{' || c === '[' || c === '(') {
      const g = group(s, j, end);
      if (g < 0) return -1;
      j = g;
    } else if (c === ';') return j;
    else j++;
  }
  return -1;
}

/** Where `\end{env}` closes the environment opened before `from` (nested ones matched); -1 when it does not. */
function envEnd(s: string, env: string, from: number, end = s.length): number {
  const b = `\\begin{${env}}`;
  const e = `\\end{${env}}`;
  let depth = 1;
  let j = from;
  while (j < end) {
    const c = s[j]!;
    if (c === '%') while (j < end && s[j] !== '\n') j++;
    else if (c === '\\') {
      if (s.startsWith(e, j)) {
        if (--depth === 0) return j;
        j += e.length;
      } else if (s.startsWith(b, j)) {
        depth++;
        j += b.length;
      } else j += 2;
    } else j++;
  }
  return -1;
}

/** The span without blanks at either end, nor comments before or after the text. */
function tidy(s: string, from: number, to: number): Span {
  from = trivia(s, from, to);
  // the text's last character outside a trailing comment
  let last = from;
  for (let k = from; k < to; k++) {
    const c = s[k]!;
    if (c === '\\') {
      k++;
      last = Math.min(k + 1, to);
    } else if (c === '%') while (k < to && s[k] !== '\n') k++;
    else if (!isBlank(c)) last = k + 1;
  }
  return { from, to: Math.max(from, last) };
}

/**
 * A key-value list in brackets or braces at `open` (`[…]` or `{…}`), as parse.ts's options are, with
 * comments between entries left out of the entries. Null when the group does not close.
 */
export function optionList(s: string, open: number, end = s.length): Options | null {
  const to = group(s, open, end);
  if (to < 0) return null;
  const list: Option[] = [];
  const push = (a: number, b: number): void => {
    const sp = tidy(s, a, b);
    if (sp.to === sp.from) return;
    let eq = -1;
    let d = 0;
    for (let k = sp.from; k < sp.to; k++) {
      const c = s[k]!;
      if (c === '\\') k++;
      else if (c === '{' || c === '(' || c === '[') d++;
      else if (c === '}' || c === ')' || c === ']') d--;
      else if (c === '=' && d === 0) {
        eq = k;
        break;
      }
    }
    if (eq < 0) list.push({ kind: 'option', span: sp, key: s.slice(sp.from, sp.to), keySpan: sp });
    else {
      const keySpan = tidy(s, sp.from, eq);
      const value = tidy(s, eq + 1, sp.to);
      list.push({ kind: 'option', span: sp, key: s.slice(keySpan.from, keySpan.to).replace(/\s+/g, ' '), keySpan, value });
    }
  };
  let depth = 0;
  let start = open + 1;
  for (let j = open + 1; j < to - 1; j++) {
    const c = s[j]!;
    if (c === '\\') j++;
    else if (c === '%') while (j < to - 1 && s[j] !== '\n') j++;
    else if (c === '{' || c === '(' || c === '[') depth++;
    else if (c === '}' || c === ')' || c === ']') depth--;
    else if (c === ',' && depth === 0) {
      push(start, j);
      start = j + 1;
    }
  }
  push(start, to - 1);
  return { kind: 'options', span: { from: open, to }, list };
}

/** An option's value text, braces around it taken off; '' for a key alone; null when absent. */
export function optionText(s: string, list: Options | null | undefined, key: string): string | null {
  const o = findOption(list, key);
  if (!o) return null;
  if (!o.value) return '';
  return unbrace(s.slice(o.value.from, o.value.to));
}

/** The last entry of a key in a list (pgfkeys: the last one wins). */
export function findOption(list: Options | null | undefined, key: string): Option | undefined {
  if (!list) return undefined;
  for (let i = list.list.length - 1; i >= 0; i--) if (list.list[i]!.key === key) return list.list[i];
  return undefined;
}

/** A text without one pair of braces around all of it. */
export function unbrace(t: string): string {
  const v = t.trim();
  if (v.startsWith('{') && group(v, 0) === v.length) return v.slice(1, -1);
  return v;
}

// --- numbers ---

const NUMBER = /^[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?$/;

/** A data value as pgfplots reads it: a number, nan, inf; null for anything else. */
export function dataValue(t: string): number | null {
  const v = t.trim();
  if (NUMBER.test(v)) return Number(v);
  if (/^[-+]?(?:nan|NaN)$/.test(v)) return NaN;
  if (/^\+?inf$/.test(v)) return Infinity;
  if (/^-inf$/.test(v)) return -Infinity;
  return null;
}

function dataNum(s: string, from: number, to: number): DataNum {
  const sp = tidy(s, from, to);
  const text = s.slice(sp.from, sp.to);
  return { span: sp, text, value: dataValue(text) };
}

/** The components of a parenthesised tuple at `open`, split at commas outside groups. */
function tuple(s: string, open: number, close: number): DataNum[] {
  const out: DataNum[] = [];
  let depth = 0;
  let start = open + 1;
  for (let j = open + 1; j < close - 1; j++) {
    const c = s[j]!;
    if (c === '\\') j++;
    else if (c === '{' || c === '(' || c === '[') depth++;
    else if (c === '}' || c === ')' || c === ']') depth--;
    else if (c === ',' && depth === 0) {
      out.push(dataNum(s, start, j));
      start = j + 1;
    }
  }
  out.push(dataNum(s, start, close - 1));
  return out;
}

// --- sources ---

/** The points of `coordinates {…}` between `from` and `to` (the braces' inside). */
export function readCoordinates(s: string, from: number, to: number): { points: CoordPoint[]; unread: string | null } {
  const points: CoordPoint[] = [];
  let i = trivia(s, from, to);
  while (i < to) {
    if (s[i] !== '(') return { points, unread: s[i] === '\\' ? `a macro (\\${cs(s, i) ?? ''})` : 'text that is not a point' };
    const close = group(s, i, to);
    if (close < 0) return { points, unread: 'a point not closed' };
    const p: CoordPoint = { span: { from: i, to: close }, paren: { from: i, to: close }, nums: tuple(s, i, close) };
    let j = trivia(s, close, to);
    const err = s.slice(j, j + 2);
    if (err === '+-' || err === '+=' || err === '-=') {
      const k = trivia(s, j + 2, to);
      const e = s[k] === '(' ? group(s, k, to) : -1;
      if (e < 0) return { points, unread: 'an error not read' };
      p.error = { span: { from: j, to: e }, kind: err, nums: tuple(s, k, e) };
      p.span.to = e;
      j = trivia(s, e, to);
    }
    if (s[j] === '[') {
      const e = group(s, j, to);
      if (e < 0) return { points, unread: 'a meta value not closed' };
      p.meta = { from: j, to: e };
      p.span.to = e;
      j = trivia(s, e, to);
    }
    points.push(p);
    i = j;
  }
  return { points, unread: null };
}

const COL_SEPS: Record<string, ColSep> = { space: 'space', comma: 'comma', semicolon: 'semicolon', colon: 'colon', tab: 'tab', '&': 'ampersand', ampersand: 'ampersand' };
const SEP_CHAR: Record<ColSep, string> = { space: ' ', comma: ',', semicolon: ';', colon: ':', tab: '\t', ampersand: '&' };

/** The text that separates columns in a table written with this separator. */
export const colSepText = (sep: ColSep): string => SEP_CHAR[sep];

/**
 * An inline table between `from` and `to` (the braces' inside), with the table's options (`x=`,
 * `y index=`, `col sep=`, `row sep=`, `header=`). Rows are lines (or end at `\\` with `row sep=\\`);
 * lines starting with `#` or `%` are comments; blank lines are skipped.
 */
export function readInlineTable(s: string, from: number, to: number, opts: Options | null, optsText: string = s): InlineTable {
  const t: InlineTable = { body: { from, to }, rowSep: 'newline', colSep: 'space', header: null, rows: [], cols: [null, null, null], unread: null };
  const rs = optionText(optsText, opts, 'row sep');
  if (rs !== null) {
    if (rs === '\\\\') t.rowSep = '\\\\';
    else if (rs !== 'newline') t.unread = `row sep=${rs}`;
  }
  const cs = optionText(optsText, opts, 'col sep');
  if (cs !== null) {
    const sep = COL_SEPS[cs];
    if (sep) t.colSep = sep;
    else t.unread = `col sep=${cs}`;
  }
  for (const k of ['skip first n', 'ignore chars', 'comment chars', 'string replace', 'skip coords between index', 'each nth point', 'select coords between index']) if (findOption(opts, k)) t.unread = `${k}=`;
  // rows: the line ends (or \\) between from and to
  const lines: Span[] = [];
  const ends: number[] = [];
  if (t.rowSep === 'newline') {
    let a = from;
    for (let k = from; k <= to; k++)
      if (k === to || s[k] === '\n') {
        lines.push({ from: a, to: k });
        ends.push(Math.min(k + 1, to));
        a = k + 1;
      }
  } else {
    let a = from;
    for (let k = from; k < to; k++) {
      if (s[k] === '%') while (k < to && s[k] !== '\n') k++;
      else if (s[k] === '\\' && s[k + 1] === '\\') {
        lines.push({ from: a, to: k });
        let e = k + 2;
        // the line's blanks up to its newline belong to the row that ends here
        while (e < to && (s[e] === ' ' || s[e] === '\t')) e++;
        if (s[e] === '\n') e++;
        ends.push(e);
        a = e;
        k++;
      }
    }
    if (tidy(s, a, to).to > tidy(s, a, to).from) {
      lines.push({ from: a, to });
      ends.push(to);
    }
  }
  const sepChar = SEP_CHAR[t.colSep];
  for (const [n, line] of lines.entries()) {
    let a = line.from;
    while (a < line.to && isBlank(s[a])) a++;
    if (a >= line.to) continue;
    if (s[a] === '%' || s[a] === '#') continue;
    // a comment after the row's data: TeX would take the line's end with it
    let b = line.to;
    for (let k = a; k < line.to; k++)
      if (s[k] === '\\' && s[k + 1] !== '\\') k++;
      else if (s[k] === '%') {
        t.unread = 'a comment after a row';
        b = k;
        break;
      }
    while (b > a && isBlank(s[b - 1])) b--;
    const cells: TableCell[] = [];
    if (t.colSep === 'space') {
      let k = a;
      while (k < b) {
        while (k < b && isBlank(s[k])) k++;
        if (k >= b) break;
        let e = k;
        if (s[k] === '{') e = group(s, k, b);
        else while (e < b && !isBlank(s[e])) e++;
        if (e < 0) {
          t.unread = 'a cell not closed';
          break;
        }
        cells.push({ span: { from: k, to: e }, text: s.slice(k, e), value: dataValue(s.slice(k, e)) });
        k = e;
      }
    } else {
      let k = a;
      let start = a;
      for (; k <= b; k++)
        if (k === b || s[k] === sepChar) {
          const sp = tidy(s, start, k);
          cells.push({ span: sp, text: s.slice(sp.from, sp.to), value: dataValue(s.slice(sp.from, sp.to)) });
          start = k + 1;
        } else if (s[k] === '{') {
          const g = group(s, k, b);
          if (g < 0) {
            t.unread = 'a cell not closed';
            break;
          }
          k = g - 1;
        }
    }
    // the line from its start (its indentation) to the next row's start
    const lineStart = line.from;
    t.rows.push({ span: { from: a, to: b }, line: { from: lineStart, to: ends[n]! }, cells });
  }
  // the header: pgfplots' `header=true` takes the first row when one of its cells is not a number
  const header = optionText(optsText, opts, 'header');
  const first = t.rows[0];
  if (first && header !== 'false' && (header === 'has colnames' || first.cells.some((c) => c.value === null))) {
    t.header = first.cells;
    t.rows.shift();
  }
  const width = t.header?.length ?? t.rows[0]?.cells.length ?? 0;
  if (t.rows.some((r) => r.cells.length !== width)) t.unread ??= 'rows with other numbers of cells';
  // the columns of x, y, z
  const names = t.header?.map((c) => c.text) ?? [];
  ['x', 'y', 'z'].forEach((axis, i) => {
    if (findOption(opts, `${axis} expr`)) return;
    const byName = optionText(optsText, opts, axis);
    const byIndex = optionText(optsText, opts, `${axis} index`);
    let col: number | null = null;
    if (byName !== null) {
      const k = names.indexOf(byName);
      col = k >= 0 ? k : null;
      if (k < 0 && i < 2) t.unread ??= `no column ${byName}`;
    } else if (byIndex !== null) col = /^\d+$/.test(byIndex) ? Number(byIndex) : null;
    else if (i < 2) col = width >= 2 ? i : null;
    else col = null;
    t.cols[i] = col;
  });
  return t;
}

/**
 * The data source of a plot from `i` (after the command and its options) to the `;` at `end`:
 * its kind and span; where it ends.
 */
function readSource(s: string, i: number, end: number): { source: PlotSource; to: number } {
  const at = trivia(s, i, end);
  const word = /^[A-Za-z]+(?: between)?/.exec(s.slice(at, Math.min(end, at + 40)))?.[0] ?? '';
  if (word === 'coordinates') {
    const o = trivia(s, at + word.length, end);
    const g = s[o] === '{' ? group(s, o, end) : -1;
    if (g < 0) return { source: { kind: 'other', span: { from: at, to: end }, what: 'coordinates not closed' }, to: end };
    const { points, unread } = readCoordinates(s, o + 1, g - 1);
    return { source: { kind: 'coordinates', span: { from: at, to: g }, body: { from: o + 1, to: g - 1 }, points, unread }, to: g };
  }
  if (word === 'table') {
    let o = trivia(s, at + word.length, end);
    let opts: Options | null = null;
    if (s[o] === '[') {
      opts = optionList(s, o, end);
      if (!opts) return { source: { kind: 'other', span: { from: at, to: end }, what: 'table options not closed' }, to: end };
      o = trivia(s, opts.span.to, end);
    }
    if (s[o] === '{') {
      const g = group(s, o, end);
      if (g < 0) return { source: { kind: 'other', span: { from: at, to: end }, what: 'a table not closed' }, to: end };
      const inner = s.slice(o + 1, g - 1);
      const span = { from: at, to: g };
      const arg = { from: o, to: g };
      const trimmed = inner.trim();
      if (/^\\[A-Za-z@]+$/.test(trimmed)) return { source: { kind: 'table', span, options: opts, arg, inline: null, file: null, macro: trimmed }, to: g };
      const inline = /[\s]/.test(trimmed) || (optionText(s, opts, 'row sep') === '\\\\' && trimmed.includes('\\\\'));
      if (!inline) return { source: { kind: 'table', span, options: opts, arg, inline: null, file: trimmed, macro: null }, to: g };
      return { source: { kind: 'table', span, options: opts, arg, inline: readInlineTable(s, o + 1, g - 1, opts), file: null, macro: null }, to: g };
    }
    // `table file.dat` without braces is not read
    return { source: { kind: 'other', span: { from: at, to: end }, what: 'a table without braces' }, to: end };
  }
  if (word === 'fill between') {
    let o = trivia(s, at + word.length, end);
    if (s[o] === '[') o = group(s, o, end);
    if (o < 0) o = end;
    return { source: { kind: 'fill between', span: { from: at, to: o } }, to: o };
  }
  if (word === 'expression') {
    const o = trivia(s, at + word.length, end);
    const g = s[o] === '{' ? group(s, o, end) : -1;
    if (g < 0) return { source: { kind: 'other', span: { from: at, to: end }, what: 'an expression not closed' }, to: end };
    return { source: { kind: 'expression', span: { from: at, to: g }, inner: { from: o + 1, to: g - 1 }, parametric: false, keyword: true }, to: g };
  }
  if (s[at] === '{') {
    const g = group(s, at, end);
    if (g < 0) return { source: { kind: 'other', span: { from: at, to: end }, what: 'an expression not closed' }, to: end };
    return { source: { kind: 'expression', span: { from: at, to: g }, inner: { from: at + 1, to: g - 1 }, parametric: false, keyword: false }, to: g };
  }
  if (s[at] === '(') {
    const g = group(s, at, end);
    if (g < 0) return { source: { kind: 'other', span: { from: at, to: end }, what: 'an expression not closed' }, to: end };
    return { source: { kind: 'expression', span: { from: at, to: g }, inner: { from: at + 1, to: g - 1 }, parametric: true, keyword: false }, to: g };
  }
  const what = word || (s[at] === '\\' ? (cs(s, at) ?? '?') : s.slice(at, at + 1));
  return { source: { kind: 'other', span: { from: at, to: end }, what }, to: end };
}

/** `\addplot…;` from `i` (at the backslash) to `semi` (the `;`). */
function readPlot(s: string, i: number, name: string, semi: number): PlotText {
  let j = i + 1 + name.length;
  const three = name === 'addplot3';
  let plus = false;
  const k = trivia(s, j, semi);
  if (s[k] === '+') {
    plus = true;
    j = k + 1;
  }
  const command = { from: i, to: j };
  let options: Options | null = null;
  let o = trivia(s, j, semi);
  if (s[o] === '[') {
    options = optionList(s, o, semi);
    if (options) o = options.span.to;
  }
  const { source, to } = readSource(s, options ? options.span.to : j, semi);
  const tail = { from: Math.min(to, semi), to: semi };
  return { kind: 'plot', span: { from: i, to: semi + 1 }, command, three, plus, options, optionsAt: j, source, tail };
}

/** The entries of `\legend{…}` or `legend entries={…}` between from and to: commas (or `\\`) outside groups. */
export function legendEntries(s: string, from: number, to: number): { entries: LegendEntry[]; sep: ',' | '\\\\' } {
  const entries: LegendEntry[] = [];
  let depth = 0;
  // a \\ outside braces makes it the separator (pgfplots: then commas are part of the entries)
  let sep: ',' | '\\\\' = ',';
  for (let k = from; k < to; k++) {
    const c = s[k]!;
    if (c === '\\') {
      if (s[k + 1] === '\\' && depth === 0) sep = '\\\\';
      k++;
    } else if (c === '{') depth++;
    else if (c === '}') depth--;
  }
  depth = 0;
  let start = from;
  const push = (a: number, b: number): void => {
    const sp = tidy(s, a, b);
    let text = s.slice(sp.from, sp.to);
    let span = sp;
    let braced = false;
    if (text.startsWith('{') && group(s, sp.from, sp.to) === sp.to) {
      span = { from: sp.from + 1, to: sp.to - 1 };
      text = text.slice(1, -1);
      braced = true;
    }
    entries.push(braced ? { span, text, braced } : { span, text });
  };
  for (let k = from; k < to; k++) {
    const c = s[k]!;
    if (c === '\\') {
      if (sep === '\\\\' && s[k + 1] === '\\' && depth === 0) {
        push(start, k);
        start = k + 2;
      }
      k++;
    } else if (c === '{') depth++;
    else if (c === '}') depth--;
    else if (c === ',' && depth === 0 && sep === ',') {
      push(start, k);
      start = k + 1;
    }
  }
  if (sep === ',' || tidy(s, start, to).to > tidy(s, start, to).from) push(start, to);
  // `\legend{}`: no entries
  if (entries.length === 1 && entries[0]!.text === '' && sep === ',') entries.length = 0;
  return { entries, sep };
}

const LOOPS = new Set(['foreach', 'pgfplotsinvokeforeach', 'pgfplotsforeachungrouped', 'pgfplotsinvokeforeachungrouped']);
const PATHS = new Set(['path', 'draw', 'fill', 'filldraw', 'clip', 'shade', 'shadedraw', 'pattern', 'node', 'coordinate', 'matrix', 'pic', 'useasboundingbox']);

/** The parts of an axis body between from and to. */
function readParts(s: string, from: number, to: number): AxisPart[] {
  const parts: AxisPart[] = [];
  let i = trivia(s, from, to);
  while (i < to) {
    const c = s[i];
    if (c !== '\\') {
      // text the reader does not know: up to the next command or line end
      let e = i + 1;
      if (c === '{') e = group(s, i, to);
      if (e < 0) e = to;
      else if (c !== '{') while (e < to && s[e] !== '\\' && s[e] !== '\n') e++;
      parts.push({ kind: 'other', span: { from: i, to: e }, command: '' });
      i = trivia(s, e, to);
      continue;
    }
    let name = cs(s, i) ?? '';
    // \addplot3: the 3 is not a letter
    if (name === 'addplot' && s[i + 8] === '3') name = 'addplot3';
    const after = i + 1 + name.length;
    let e = -1;
    if (name === 'addplot' || name === 'addplot3') {
      const semi = semicolon(s, after, to);
      if (semi >= 0) {
        parts.push(readPlot(s, i, name, semi));
        i = trivia(s, semi + 1, to);
        continue;
      }
      e = to;
    } else if (name === 'addlegendentry' || name === 'addlegendentryexpanded') {
      let k = trivia(s, after, to);
      let options: Options | null = null;
      if (s[k] === '[') {
        options = optionList(s, k, to);
        if (options) k = trivia(s, options.span.to, to);
      }
      const g = s[k] === '{' ? group(s, k, to) : -1;
      if (g >= 0) {
        parts.push({ kind: 'legendentry', span: { from: i, to: g }, options, arg: { from: k, to: g }, inner: { from: k + 1, to: g - 1 }, expanded: name === 'addlegendentryexpanded' });
        i = trivia(s, g, to);
        continue;
      }
      e = after;
    } else if (name === 'legend') {
      const k = trivia(s, after, to);
      const g = s[k] === '{' ? group(s, k, to) : -1;
      if (g >= 0) {
        const { entries, sep } = legendEntries(s, k + 1, g - 1);
        parts.push({ kind: 'legend', span: { from: i, to: g }, arg: { from: k, to: g }, entries, sep });
        i = trivia(s, g, to);
        continue;
      }
      e = after;
    } else if (name === 'nextgroupplot') {
      const k = trivia(s, after, to);
      let options: Options | null = null;
      if (s[k] === '[') options = optionList(s, k, to);
      const endAt = options ? options.span.to : after;
      parts.push({ kind: 'nextgroupplot', span: { from: i, to: endAt }, options, optionsAt: after });
      i = trivia(s, endAt, to);
      continue;
    } else if (LOOPS.has(name)) {
      // \foreach … {body} or … statement; — \pgfplotsinvokeforeach{list}{body}
      if (name === 'foreach' || name === 'pgfplotsforeachungrouped') {
        const inAt = s.indexOf(' in', after);
        let k = inAt >= 0 && inAt < to ? trivia(s, inAt + 3, to) : -1;
        if (k >= 0 && s[k] === '{') k = group(s, k, to);
        if (k > 0) {
          k = trivia(s, k, to);
          e = s[k] === '{' ? group(s, k, to) : semicolon(s, k, to) + 1;
        }
      } else {
        let k = trivia(s, after, to);
        if (s[k] === '{') k = group(s, k, to);
        if (k > 0) {
          k = trivia(s, k, to);
          e = s[k] === '{' ? group(s, k, to) : -1;
        }
      }
      if (e <= 0) e = to;
      parts.push({ kind: 'loop', span: { from: i, to: e }, command: name });
      i = trivia(s, e, to);
      continue;
    } else if (name === 'begin') {
      const k = trivia(s, after, to);
      const g = s[k] === '{' ? group(s, k, to) : -1;
      if (g >= 0) {
        const env = s.slice(k + 1, g - 1).trim();
        const en = envEnd(s, env, g, to);
        e = en >= 0 ? en + `\\end{${env}}`.length : to;
      } else e = after;
    } else if (PATHS.has(name)) {
      const semi = semicolon(s, after, to);
      e = semi >= 0 ? semi + 1 : to;
    } else {
      // a command and the groups right after it (\pgfplotsset{…}, \closedcycle, \def\x{…})
      e = after;
      for (;;) {
        const k = trivia(s, e, to);
        if (s[k] === '{' || s[k] === '[') {
          const g = group(s, k, to);
          if (g < 0) break;
          e = g;
        } else if ((name === 'def' || name === 'gdef' || name === 'edef' || name === 'let' || name === 'newcommand' || name === 'renewcommand') && s[k] === '\\' && e === after) {
          e = k + 1 + (cs(s, k)?.length ?? 1);
        } else break;
      }
    }
    parts.push({ kind: 'other', span: { from: i, to: e }, command: name });
    i = trivia(s, e, to);
  }
  return parts;
}

/** Parts that make plots the text does not show one by one: a loop, or a macro the author defined. */
function hasLoops(parts: readonly AxisPart[]): boolean {
  return parts.some((p) => p.kind === 'loop' || (p.kind === 'other' && p.command !== '' && !PATHS.has(p.command) && !KNOWN_COMMANDS.has(p.command)));
}

/** Commands inside an axis that draw no plot. */
const KNOWN_COMMANDS = new Set(['addlegendimage', 'ref', 'pgfplotsset', 'pgfplotsextra', 'closedcycle', 'begin', 'label', 'pgfmathsetmacro', 'pgfmathtruncatemacro', 'def', 'let', 'newcommand', 'renewcommand', 'tikzset', 'pgfkeys', 'pgfplotstableread', 'pgfplotsinvokeforeach', 'coordindex', 'pgfplotsforeachungrouped', 'relax', 'par', 'pgfplotsmarklistnext', 'only', 'pause', 'onslide', 'pgfonlayer', 'endpgfonlayer', 'pgfplotsunitxlabel', 'pgfplotsunitylabel', 'color', 'colorlet', 'definecolor']);

/**
 * The axes of an axis environment at `span` of the picture's text `s` (one, or one per
 * `\nextgroupplot` of a groupplot); null when the span is not an axis environment.
 */
export function readAxis(s: string, span: Span): AxisText[] | null {
  const m = /^\\begin\s*\{([A-Za-z]+)\}/.exec(s.slice(span.from, span.to));
  if (!m || !AXIS_ENVIRONMENTS.has(m[1]!)) return null;
  const env = m[1]!;
  const beginTo = span.from + m[0].length;
  const endText = `\\end{${env}}`;
  const endFrom = s.lastIndexOf(endText, span.to);
  if (endFrom < beginTo) return null;
  const end = { from: endFrom, to: endFrom + endText.length };
  let k = trivia(s, beginTo, endFrom);
  let options: Options | null = null;
  if (s[k] === '[') {
    options = optionList(s, k, endFrom);
    if (options) k = options.span.to;
  }
  const bodyFrom = options ? options.span.to : beginTo;
  const parts = readParts(s, bodyFrom, endFrom);
  const begin = { from: span.from, to: beginTo };
  if (env !== 'groupplot') {
    const plots = parts.filter((p): p is PlotText => p.kind === 'plot');
    return [{ env, span: { ...span }, begin, options, optionsAt: beginTo, parts, plots, body: { from: bodyFrom, to: endFrom }, end, loops: hasLoops(parts) }];
  }
  // a groupplot: a panel from each \nextgroupplot to the next
  const out: AxisText[] = [];
  let cur: AxisPart[] | null = null;
  let head: Extract<AxisPart, { kind: 'nextgroupplot' }> | null = null;
  const flush = (to: number): void => {
    if (!head || !cur) return;
    const plots = cur.filter((p): p is PlotText => p.kind === 'plot');
    out.push({ env, span: { ...span }, begin, options: head.options, optionsAt: head.optionsAt, shared: options, panel: out.length, parts: cur, plots, body: { from: head.span.to, to }, end, loops: hasLoops(cur) });
  };
  for (const p of parts)
    if (p.kind === 'nextgroupplot') {
      flush(p.span.from);
      head = p;
      cur = [];
    } else cur?.push(p);
  flush(endFrom);
  return out;
}

/** The axis key's value as written for this axis: its own options, then (a panel) the groupplot's. */
export function axisOptionText(s: string, axis: AxisText, key: string): string | null {
  return optionText(s, axis.options, key) ?? optionText(s, axis.shared, key);
}

/** The legend's entries as the text gives them, in order, and where they come from. */
export interface LegendRead {
  /** How the entries are written: `\legend{…}` (which overrides the rest), `legend entries=`, `\addlegendentry`s, or none. */
  manner: 'legend' | 'entries' | 'addlegendentry' | 'none';
  entries: Array<LegendEntry & { part: AxisPart | null }>;
  /** The `\legend` command or the `legend entries` option. */
  list: Extract<AxisPart, { kind: 'legend' }> | Option | null;
}

/** The legend's entries: `\legend{…}` wins; else `legend entries=` then each `\addlegendentry` in order. */
export function legendOf(s: string, axis: AxisText): LegendRead {
  const legends = axis.parts.filter((p): p is Extract<AxisPart, { kind: 'legend' }> => p.kind === 'legend');
  const last = legends[legends.length - 1];
  if (last) return { manner: 'legend', entries: last.entries.map((e) => ({ ...e, part: last })), list: last };
  const out: LegendRead = { manner: 'none', entries: [], list: null };
  const opt = findOption(axis.options, 'legend entries') ?? findOption(axis.shared, 'legend entries');
  if (opt?.value) {
    const v = opt.value;
    const inner = s[v.from] === '{' && group(s, v.from, v.to) === v.to ? { from: v.from + 1, to: v.to - 1 } : v;
    out.manner = 'entries';
    out.list = opt;
    for (const e of legendEntries(s, inner.from, inner.to).entries) out.entries.push({ ...e, part: null });
  }
  for (const p of axis.parts)
    if (p.kind === 'legendentry') {
      if (out.manner === 'none') out.manner = 'addlegendentry';
      out.entries.push({ span: p.inner, text: s.slice(p.inner.from, p.inner.to), part: p });
    }
  return out;
}

/** Whether a plot is left out of the legend and of the cycle list (`forget plot`). */
export const forgotten = (s: string, p: PlotText): boolean => findOption(p.options, 'forget plot') !== undefined && optionText(s, p.options, 'forget plot') !== 'false';

/**
 * What takes the legend's entries, in order: the plots not forgotten (`fill between` too, as
 * pgfplots counts it) and each `\addlegendimage`, which takes an entry without a plot.
 */
export function legendPlots(s: string, axis: AxisText): AxisPart[] {
  return axis.parts.filter((p) => (p.kind === 'plot' && !forgotten(s, p)) || (p.kind === 'other' && p.command === 'addlegendimage'));
}
