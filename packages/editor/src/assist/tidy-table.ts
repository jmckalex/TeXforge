/**
 * Tidy Table (`edit.tidy-table`): with the cursor in a `tabular`, `tabularx`, `longtable`,
 * `array`, `align`, `alignat`, a `matrix` or a `cases` environment (and their relatives), line
 * up the `&` separators and the `\\` of its rows.
 *
 * Only blank space is changed, and only where TeX ignores it: around `&`, before `\\`, and at
 * the start of a line. Every alignment cell begins with `\ignorespaces` and ends with
 * `\unskip` (LaTeX's and the array package's templates; in amsmath's environments the cells are
 * mathematics, where spaces count for nothing), so the typeset table is the same. Line breaks
 * are never added or removed. `\&`, comments, braces, nested environments, `\verb`,
 * `\multicolumn`, rules (`\hline`, booktabs) and `\\[2pt]` are respected: `&` and `\\` count
 * only at the table's own level, and the text after a row's `\\` on its line is kept as it is.
 *
 * A table is left alone, with a reason, when lining it up would not make sense: a row whose
 * cells are spread over several lines, two rows on one line, or a row that would become too
 * long. A row that continues on the next lines (its `&`s all on its first line) is lined up by
 * its `&`s; its `\\` is not. The result must be text that hard wrap leaves exactly as it is in
 * both modes (it does: these environments are protected regions, docs/09 §3.1); the command
 * checks that and refuses otherwise.
 */

import { displayWidth, formatRange, tables, type Change, type WrapSettings } from '@texforge/wrap';

/** The environments Tidy Table lines up. */
export const TIDY_ENVIRONMENTS = /^(?:tabular\*?|tabularx|tabulary|longtable\*?|array|align\*?|alignat\*?|flalign\*?|aligned|alignedat|eqnarray\*?|split|(?:p|b|B|v|V|small)?matrix\*?|cases\*?|dcases\*?|rcases)$/;

/** The arguments `\begin{name}` takes before the body: `[` optional, `{` mandatory. */
function beginArguments(name: string): string {
  const n = name.replace(/\*$/, '');
  if (name === 'tabular*' || n === 'tabularx' || n === 'tabulary') return '{[{';
  if (n === 'tabular' || n === 'longtable' || n === 'array') return '[{';
  if (n === 'alignat') return '{';
  if (n === 'alignedat') return '[{';
  if (n === 'aligned' || /matrix\*$/.test(name) || name === 'dcases*' || name === 'cases*') return '[';
  return '';
}

export interface TidyOptions {
  /** Hard-wrap settings of the file: the result must be left alone by both modes. */
  wrap?: Partial<WrapSettings>;
  /** Display width of a tab. Default the wrap settings' or 8. */
  tabWidth?: number;
}

export type TidyResult =
  | { ok: true; env: string; changes: Change[]; rows: number }
  | { ok: false; env?: string; reason: string };

interface Span {
  name: string;
  /** The backslash of `\begin`. */
  begin: number;
  /** Just after `\begin{name}`. */
  beginEnd: number;
  /** The backslash of `\end`. */
  endStart: number;
  /** Just after `\end{name}`. */
  end: number;
}

const isLetter = (c: string | undefined): boolean => c !== undefined && /[A-Za-z@]/.test(c);

/**
 * Every environment of the text (outside comments, `\verb` and verbatim environments), with its
 * `\begin` and `\end`. Unmatched ones are dropped.
 */
export function environmentSpans(text: string): Span[] {
  const out: Span[] = [];
  const stack: Array<{ name: string; begin: number; beginEnd: number }> = [];
  const n = text.length;
  let i = 0;
  while (i < n) {
    const c = text[i]!;
    if (c === '%') {
      const nl = text.indexOf('\n', i);
      i = nl < 0 ? n : nl;
      continue;
    }
    if (c !== '\\') {
      i++;
      continue;
    }
    const at = i;
    i++;
    if (!isLetter(text[i])) {
      i++; // a control symbol: \\, \%, \{, \&
      continue;
    }
    let j = i;
    while (j < n && isLetter(text[j])) j++;
    const cs = text.slice(i, j);
    i = j;
    if (cs === 'verb') {
      if (text[i] === '*') i++;
      const delim = text[i];
      if (delim === undefined || delim === '\n') continue;
      const close = text.indexOf(delim, i + 1);
      const nl = text.indexOf('\n', i + 1);
      i = close < 0 || (nl >= 0 && nl < close) ? i + 1 : close + 1;
      continue;
    }
    if (cs !== 'begin' && cs !== 'end') continue;
    let k = i;
    while (k < n && (text[k] === ' ' || text[k] === '\t')) k++;
    if (text[k] !== '{') continue;
    const close = text.indexOf('}', k);
    const nl = text.indexOf('\n', k);
    if (close < 0 || (nl >= 0 && nl < close)) continue;
    const name = text.slice(k + 1, close).trim();
    if (/[\\{%]/.test(name)) continue;
    i = close + 1;
    if (cs === 'begin') {
      if (tables.VERBATIM_ENVS.has(name)) {
        // its contents are not TeX: skip to the first literal \end{name}, as TeX reads them
        const endTag = `\\end{${name}}`;
        const e = text.indexOf(endTag, i);
        if (e < 0) return out;
        out.push({ name, begin: at, beginEnd: i, endStart: e, end: e + endTag.length });
        i = e + endTag.length;
        continue;
      }
      stack.push({ name, begin: at, beginEnd: i });
    } else {
      for (let s = stack.length - 1; s >= 0; s--) {
        if (stack[s]!.name !== name) continue;
        const f = stack[s]!;
        stack.length = s;
        out.push({ name, begin: f.begin, beginEnd: f.beginEnd, endStart: at, end: i });
        break;
      }
    }
  }
  return out;
}

/** The innermost environment Tidy Table handles that holds `pos` (on its `\begin` or `\end` too). */
export function tableAt(text: string, pos: number): Span | null {
  let best: Span | null = null;
  for (const s of environmentSpans(text)) {
    if (!TIDY_ENVIRONMENTS.test(s.name) || pos < s.begin || pos > s.end) continue;
    if (best === null || s.end - s.begin < best.end - best.begin) best = s;
  }
  return best;
}

/** After `\begin{name}` at `from`: skip its arguments on the same line. Null if one is missing. */
function skipArguments(text: string, from: number, spec: string): number | null {
  let i = from;
  for (const kind of spec) {
    let k = i;
    while (text[k] === ' ' || text[k] === '\t') k++;
    const open = kind === '[' ? '[' : '{';
    if (text[k] !== open) {
      if (kind === '[') continue;
      return null;
    }
    const closeCh = kind === '[' ? ']' : '}';
    let depth = 0;
    let j = k;
    for (; j < text.length; j++) {
      const c = text[j]!;
      if (c === '\\') {
        j++;
        continue;
      }
      if (c === '\n' && kind === '[') return null;
      if (c === '{') depth++;
      else if (c === '}') {
        if (kind === '{' && depth === 1) break;
        depth--;
      } else if (c === closeCh && depth === 0) break;
    }
    if (j >= text.length) return null;
    i = j + 1;
  }
  return i;
}

interface BodyEvents {
  amps: number[];
  rowEnds: Array<{ from: number; to: number }>;
  /** Unescaped `%` of each comment, at the table's level or not. */
  comments: number[];
}

/** Separators, row ends and comments of the body [from, to), at the table's own level. */
function scanBody(text: string, from: number, to: number): BodyEvents {
  const ev: BodyEvents = { amps: [], rowEnds: [], comments: [] };
  let depth = 0;
  let envDepth = 0;
  let i = from;
  while (i < to) {
    const c = text[i]!;
    if (c === '%') {
      ev.comments.push(i);
      const nl = text.indexOf('\n', i);
      i = nl < 0 || nl > to ? to : nl;
      continue;
    }
    if (c === '{') depth++;
    else if (c === '}') depth = Math.max(0, depth - 1);
    else if (c === '&' && depth === 0 && envDepth === 0) ev.amps.push(i);
    if (c !== '\\') {
      i++;
      continue;
    }
    const at = i;
    const next = text[i + 1];
    if (next === '\\') {
      i += 2;
      if (depth === 0 && envDepth === 0) {
        // the row end with its star and optional argument, when they follow at once
        if (text[i] === '*') i++;
        if (text[i] === '[') {
          const close = text.indexOf(']', i);
          const nl = text.indexOf('\n', i);
          if (close >= 0 && close < to && (nl < 0 || close < nl)) i = close + 1;
        }
        ev.rowEnds.push({ from: at, to: i });
      }
      continue;
    }
    if (!isLetter(next)) {
      i += 2;
      continue;
    }
    let j = i + 1;
    while (j < to && isLetter(text[j])) j++;
    const cs = text.slice(i + 1, j);
    i = j;
    if (cs === 'verb') {
      if (text[i] === '*') i++;
      const delim = text[i];
      if (delim === undefined || delim === '\n') continue;
      const close = text.indexOf(delim, i + 1);
      const nl = text.indexOf('\n', i + 1);
      i = close < 0 || (nl >= 0 && nl < close) ? i + 1 : close + 1;
    } else if (cs === 'tabularnewline' && depth === 0 && envDepth === 0) {
      ev.rowEnds.push({ from: at, to: i });
    } else if (cs === 'begin' || cs === 'end') {
      let k = i;
      while (text[k] === ' ' || text[k] === '\t') k++;
      if (text[k] === '{') {
        const close = text.indexOf('}', k);
        if (close >= 0 && close < to) {
          envDepth = Math.max(0, envDepth + (cs === 'begin' ? 1 : -1));
          i = close + 1;
        }
      }
    }
  }
  return ev;
}

interface Cell {
  /** The cell's text, blank space at both ends removed (a control space kept). */
  content: string;
  /** Where that text starts and ends. */
  from: number;
  to: number;
  /** Columns it covers (`\multicolumn{n}`). */
  span: number;
}

interface AlignedLine {
  lineFrom: number;
  lineTo: number;
  /** Verbatim text before the first cell's content: the indentation, or `… \begin{x}{…} `. */
  prefix: string;
  /** The line holds the `\begin` (its prefix is kept as it is). */
  first: boolean;
  cells: Cell[];
  /** The row ends on this line, after the last cell: its `\\` is lined up too. */
  closed: boolean;
  /** Kept as it is after the last cell's content: `\\[2pt] \hline % note`, or blanks and a comment. */
  suffix: string;
  /** The line's display width as it was (up to the row end, comments not counted). */
  width: number;
}

/** Blank space at the ends of [from, to) removed; a control space (`\ `) is content. */
function trimmed(text: string, from: number, to: number): { from: number; to: number } {
  let a = from;
  let b = to;
  while (a < b && (text[a] === ' ' || text[a] === '\t')) a++;
  while (b > a && (text[b - 1] === ' ' || text[b - 1] === '\t')) b--;
  if (b < to) {
    let k = b - 1;
    let backslashes = 0;
    while (k >= a && text[k] === '\\') {
      backslashes++;
      k--;
    }
    if (backslashes % 2 === 1) b++; // `\ ` at the end: its space belongs to it
  }
  return { from: a, to: b };
}

const MULTICOLUMN = /^\\multicolumn\s*\{\s*(\d+)\s*\}/;

/** What may stand between rows on lines of its own: rules, longtable's head and foot marks. */
const RULES_ONLY = new RegExp(
  '^(?:\\s|\\\\(?:hline|hdashline|toprule|midrule|bottomrule|morecmidrules|endfirsthead|endhead|endfoot|endlastfoot|notag|nonumber)(?![A-Za-z@])' +
    '|\\\\cline\\s*\\{[^{}]*\\}|\\\\cmidrule\\s*(?:\\([^)]*\\))?\\s*(?:\\[[^\\]]*\\])?\\s*\\{[^{}]*\\}' +
    '|\\\\addlinespace\\s*(?:\\[[^\\]]*\\])?|\\\\specialrule\\s*\\{[^{}]*\\}\\s*\\{[^{}]*\\}\\s*\\{[^{}]*\\}' +
    '|\\\\noalign\\s*\\{[^{}]*\\}|\\\\intertext\\s*\\{[^{}]*\\})*$',
);

/** Comments (an unescaped `%` to the end of its line) taken out. */
function withoutComments(s: string): string {
  return s.replace(/(^|[^\\])((?:\\\\)*)%[^\n]*/g, '$1$2');
}

/**
 * Tidy the table at `pos`. The changes replace only runs of blank space (spaces and tabs) by
 * other runs, so the text's characters other than blanks stay the same, in the same order.
 */
export function tidyTable(text: string, pos: number, options: TidyOptions = {}): TidyResult {
  const span = tableAt(text, pos);
  if (span === null) return { ok: false, reason: 'The cursor is not in a table (tabular, array, align, a matrix or cases).' };
  const env = span.name;
  const bodyStart = skipArguments(text, span.beginEnd, beginArguments(env));
  if (bodyStart === null) return { ok: false, env, reason: `The arguments of \\begin{${env}} are not on its line.` };
  const tabWidth = options.tabWidth ?? options.wrap?.tabWidth ?? 8;
  const width = (s: string, start = 0): number => displayWidth(s, tabWidth, start);
  const endStart = span.endStart;
  const ev = scanBody(text, bodyStart, endStart);

  // the lines of the body: from the line holding \begin to the line holding \end
  const firstLineFrom = text.lastIndexOf('\n', bodyStart - 1) + 1;
  const lines: Array<{ from: number; to: number }> = [];
  for (let at = firstLineFrom; ; ) {
    const nl = text.indexOf('\n', at);
    const to = nl < 0 ? text.length : nl;
    lines.push({ from: at, to });
    if (nl < 0 || to >= endStart) break;
    at = nl + 1;
  }
  const lineOf = (p: number): number => {
    let lo = 0;
    let hi = lines.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (lines[mid]!.from <= p) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  };

  // every row's separators on one line
  const ends = ev.rowEnds.map((r) => r.from);
  let r = 0;
  let rowLine = -1;
  for (const a of ev.amps) {
    while (r < ends.length && ends[r]! < a) {
      r++;
      rowLine = -1;
    }
    const l = lineOf(a);
    if (rowLine === -1) rowLine = l;
    else if (l !== rowLine) return { ok: false, env, reason: 'A row has its cells on several lines; it cannot be lined up.' };
  }

  // the lines to line up: those holding separators
  const ampsByLine = new Map<number, number[]>();
  for (const a of ev.amps) {
    const l = lineOf(a);
    ampsByLine.set(l, [...(ampsByLine.get(l) ?? []), a]);
  }
  if (ampsByLine.size === 0) return { ok: false, env, reason: `This ${env} has no & to line up.` };

  const aligned: AlignedLine[] = [];
  for (const [l, amps] of [...ampsByLine.entries()].sort((a, b) => a[0] - b[0])) {
    const line = lines[l]!;
    const first = line.from <= bodyStart && bodyStart <= line.to;
    const start = first ? bodyStart : line.from;
    const stop = Math.min(line.to, endStart);
    const rowEndsHere = ev.rowEnds.filter((x) => x.from >= start && x.from < stop);
    const firstAmp = amps[0]!;
    const lastAmp = amps[amps.length - 1]!;
    if (rowEndsHere.some((x) => x.from < lastAmp)) return { ok: false, env, reason: 'Two rows share a line; Tidy Table changes only blank space, never line breaks.' };
    if (rowEndsHere.length > 1) return { ok: false, env, reason: 'Two rows share a line; Tidy Table changes only blank space, never line breaks.' };
    const rowEnd = rowEndsHere[0] ?? null;
    // the row must begin on this line: before it, since the last row's end, only rules and comments
    const prevEnd = Math.max(bodyStart, ...ev.rowEnds.filter((x) => x.to <= start).map((x) => x.to));
    if (prevEnd < start && !RULES_ONLY.test(withoutComments(text.slice(prevEnd, start)))) {
      return { ok: false, env, reason: 'A row begins on an earlier line than its cells; it cannot be lined up.' };
    }
    const comment = ev.comments.find((c) => c > lastAmp && c < stop && (rowEnd === null || c < rowEnd.from)) ?? -1;
    const contentEnd = rowEnd ? rowEnd.from : comment >= 0 ? comment : stop;
    // cells
    const bounds: Array<[number, number]> = [];
    let from = start;
    for (const a of amps) {
      bounds.push([from, a]);
      from = a + 1;
    }
    bounds.push([from, contentEnd]);
    const cells: Cell[] = bounds.map(([a, b]) => {
      const t = trimmed(text, a, b);
      const content = text.slice(t.from, t.to);
      const m = MULTICOLUMN.exec(content);
      return { content, from: t.from, to: t.to, span: m ? Math.max(1, Number(m[1])) : 1 };
    });
    const c0 = cells[0]!;
    const prefixEnd = c0.content === '' ? Math.min(c0.from, firstAmp) : c0.from;
    const prefix = text.slice(line.from, prefixEnd);
    if (!first && /[^ \t]/.test(prefix)) return { ok: false, env, reason: 'Unexpected text before a row.' };
    const last = cells[cells.length - 1]!;
    const suffix = rowEnd ? text.slice(rowEnd.from, line.to) : text.slice(last.content === '' ? lastAmp + 1 : last.to, line.to);
    const widthEnd = rowEnd ? rowEnd.to : last.to;
    aligned.push({ lineFrom: line.from, lineTo: line.to, prefix, first, cells, closed: rowEnd !== null, suffix, width: width(text.slice(line.from, widthEnd)) });
  }

  // the indentation of the rows: the first row's (or, when it shares the \begin's line, its column)
  const lead = aligned[0]!;
  let base: number;
  let indent: string;
  if (lead.first) {
    base = width(lead.prefix);
    indent = ' '.repeat(base);
  } else {
    indent = lead.prefix;
    base = width(indent);
  }
  if (aligned.some((a, k) => k > 0 && a.first)) return { ok: false, env, reason: 'Unexpected layout of the rows.' };

  // column widths: single cells, then \multicolumn cells widen their last column if they must
  const W: number[] = [];
  const counted = (a: AlignedLine, k: number): boolean => k < a.cells.length - 1 || a.closed;
  for (const a of aligned) {
    let col = 0;
    a.cells.forEach((c, k) => {
      while (W.length < col + c.span) W.push(0);
      if (c.span === 1 && counted(a, k)) W[col] = Math.max(W[col]!, width(c.content));
      col += c.span;
    });
  }
  // after a column whose cells are all empty, no blank before its `&`; after an `&` whose cells all
  // began at once (`&=` in an align), none after it
  const glued: boolean[] = W.map(() => false);
  const spaced: boolean[] = W.map(() => false);
  for (const a of aligned) {
    let col = 0;
    a.cells.forEach((c, k) => {
      if (k > 0 && c.content !== '') {
        if (/[ \t]/.test(text[c.from - 1] ?? '')) spaced[col] = true;
        else glued[col] = true;
      }
      col += c.span;
    });
  }
  for (let j = 0; j < glued.length; j++) glued[j] = glued[j]! && !spaced[j]!;
  const separator = (j: number): string => `${W[j] === 0 ? '' : ' '}&${glued[j + 1] ? '' : ' '}`;
  const sepWidth = (j: number): number => separator(j).length;
  const spanWidth = (col: number, n: number): number => {
    let w = 0;
    for (let j = col; j < col + n; j++) w += W[j]! + (j < col + n - 1 ? sepWidth(j) : 0);
    return w;
  };
  for (const a of aligned) {
    let col = 0;
    a.cells.forEach((c, k) => {
      if (c.span > 1 && counted(a, k)) {
        const need = width(c.content) - spanWidth(col, c.span);
        if (need > 0) W[col + c.span - 1]! += need;
      }
      col += c.span;
    });
  }
  const colStart = (col: number): number => {
    let x = base;
    for (let j = 0; j < col; j++) x += W[j]! + sepWidth(j);
    return x;
  };

  // where the \\ go: after the widest closed row
  let target = 0;
  for (const a of aligned) {
    if (!a.closed) continue;
    let col = 0;
    for (let k = 0; k < a.cells.length - 1; k++) col += a.cells[k]!.span;
    target = Math.max(target, colStart(col) + width(a.cells[a.cells.length - 1]!.content));
  }

  // too long to line up sensibly
  const column = options.wrap?.column ?? 80;
  const longest = Math.max(...aligned.map((a) => a.width));
  const limit = Math.max(Math.round(Math.max(column, longest) * 1.25), longest + 8);
  const built: Array<{ a: AlignedLine; text: string }> = [];
  for (const a of aligned) {
    let out = a.first ? a.prefix : indent;
    let x = base;
    let col = 0;
    a.cells.forEach((c, k) => {
      const lastCell = k === a.cells.length - 1;
      if (k > 0) {
        const sep = separator(col - 1);
        out += sep;
        x += sep.length;
      }
      out += c.content;
      x += width(c.content);
      if (!lastCell) {
        const goal = colStart(col) + spanWidth(col, c.span);
        if (goal > x) {
          out += ' '.repeat(goal - x);
          x = goal;
        }
      } else if (a.closed) {
        if (target > x) {
          out += ' '.repeat(target - x);
          x = target;
        }
      }
      col += c.span;
    });
    if (a.closed) {
      out += ' ' + a.suffix;
    } else {
      if (a.cells[a.cells.length - 1]!.content === '') out = out.replace(/[ \t]+$/, '');
      out += a.suffix;
    }
    const rowWidth = width(a.closed ? out.slice(0, out.length - a.suffix.length) : out.slice(0, out.length - a.suffix.length)) + (a.closed ? 2 : 0);
    if (rowWidth > limit) return { ok: false, env, reason: `A row would be ${rowWidth} columns wide; the table is left as it is.` };
    built.push({ a, text: out });
  }

  // blank runs only: walk the old and the new line together
  const changes: Change[] = [];
  for (const { a, text: now } of built) {
    const old = text.slice(a.lineFrom, a.lineTo);
    const diff = blankChanges(old, now, a.lineFrom);
    if (diff === null) return { ok: false, env, reason: 'Tidy Table would have changed more than blank space; nothing was changed.' };
    changes.push(...diff);
  }
  if (changes.length > 0 && options.wrap && options.wrap.mode !== 'soft') {
    // hard wrap must leave the lines tidied as they are, in both modes (only those: the
    // formatter may have its own views on the indentation of the \begin and \end lines, which
    // Tidy Table does not touch)
    const after = applyAll(text, changes);
    const delta = after.length - text.length;
    const first = built.find((b) => b.text !== text.slice(b.a.lineFrom, b.a.lineTo))!.a.lineFrom;
    const lastLine = [...built].reverse().find((b) => b.text !== text.slice(b.a.lineFrom, b.a.lineTo))!.a.lineTo;
    for (const mode of ['fill', 'sentence'] as const) {
      const w = formatRange(after, first, lastLine + delta, { ...options.wrap, mode });
      if (w.length > 0) return { ok: false, env, reason: 'Hard wrap would change the tidied table here; it is left as it is.' };
    }
  }
  return { ok: true, env, changes, rows: aligned.length };
}

/** The changes turning `old` into `now` when they differ only in runs of spaces and tabs; else null. */
export function blankChanges(old: string, now: string, offset = 0): Change[] | null {
  const out: Change[] = [];
  let i = 0;
  let j = 0;
  const blank = (c: string | undefined): boolean => c === ' ' || c === '\t';
  while (i < old.length || j < now.length) {
    if (blank(old[i]) || blank(now[j])) {
      let i2 = i;
      while (blank(old[i2])) i2++;
      let j2 = j;
      while (blank(now[j2])) j2++;
      const a = old.slice(i, i2);
      const b = now.slice(j, j2);
      if (a !== b) out.push({ from: offset + i, to: offset + i2, insert: b });
      i = i2;
      j = j2;
      continue;
    }
    if (old[i] !== now[j]) return null;
    i++;
    j++;
  }
  return out;
}

function applyAll(text: string, changes: readonly Change[]): string {
  let out = '';
  let at = 0;
  for (const c of [...changes].sort((a, b) => a.from - b.from)) {
    out += text.slice(at, c.from) + c.insert;
    at = c.to;
  }
  return out + text.slice(at);
}
