/**
 * tikz-cd diagrams read (docs/24-tikz-cd.md §2.4): a `tikzcd` environment, or plain TeX's
 * `\tikzcd … \endtikzcd`, as a grid of cells with arrows. Pure and lossless: spans into the text,
 * nothing normalised.
 *
 * The grid is stage 8a's (matrix.ts `splitCells`: rows at `\\` and `\pgfmatrixendrow`, cells at `&`,
 * the `ampersand replacement` or `\pgfmatrixnextcell`, outside braces and comments, each separator
 * with the `[length]` after it), with one addition: an arrow's command, bracket and groups are read
 * as one unit. A cell is its `|[…]|` prefix, its text, its arrows and the other commands in it.
 *
 * An arrow is read as tikz-cd 1.0 reads it (tikzlibrarycd.code.tex): `\arrow` or `\ar`, then a
 * bracket (delimited by the first `]` outside braces, as TeX delimits it), then in the older syntax a
 * direction group and label groups, each label group with its `[options]`; a short command (`\rar`,
 * `\dlar` …) is the older syntax with its direction in its name. Its ends follow tikz-cd's own rule:
 * both are the home cell (where the command is written) unless a key says otherwise; letters count
 * from the home, `r-c` is a place, anything else a node's name; the older syntax's direction is a
 * `to=` before the bracket's keys, and a later key wins.
 */
import type { MatrixCell, MatrixRow } from './matrix.ts';
import { splitCells } from './matrix.ts';
import type { Option, Options, Span } from './parse.ts';
import { csAt, groupEnd, isBlank, trimTeX } from './texts.ts';

/** An end of an arrow: a place of the grid, or a node's name (an alias, a label's `name=`). */
export type CdEnd = { kind: 'place'; row: number; column: number } | { kind: 'name'; name: string };

/** How an end is written: not at all (the home), by letters, as `r-c`, or as a name. */
export type CdEndForm = 'home' | 'letters' | 'place' | 'name';

export interface CdLabel {
  /** quotes: an entry `"text"…` of the bracket; group: the older syntax's `[options]{text}`. */
  form: 'quotes' | 'group';
  /** The whole label: the entry, or `[options]{text}`. */
  span: Span;
  /** The text, inside the quotes or the group's braces (a braced quoted text keeps its braces). */
  text: Span;
  /** On the arrow's right: `'` after the closing quote, or `swap` (or `'`) among its options. */
  swap: boolean;
  /** The `'` after the closing quote. */
  quote: Span | null;
  /** Its options: what follows the quote (`description`, `{near end, red}`), or the group's `[…]`; null when none. */
  options: Span | null;
}

export interface CdArrow {
  /** From the command to after its last bracket or group. */
  span: Span;
  /** `arrow`, `ar` or a short command (`rar`, `dlar` …). */
  command: string;
  commandSpan: Span;
  /** current: `\arrow[…]`; older: `\arrow[…]{dr}{f}`; short: `\rar[…]{f}`. */
  syntax: 'current' | 'older' | 'short';
  /** The cell the command is written in (1-based). */
  home: { row: number; column: number };
  /** Its bracket (the first `[…]`): the arrow's options. */
  options: Options | null;
  /** The entries that give its ends, the last of each (the one that counts): letters (`dr`), `to=`, `from=`. */
  direction: Option | null;
  to: Option | null;
  from: Option | null;
  /** The older syntax's direction group `{dr}`. */
  group: Span | null;
  /** Its labels in order: the bracket's quoted ones, then the older syntax's groups. */
  labels: CdLabel[];
  /** A `swap` (or `'`) among the arrow's own entries: every label on the other side. */
  swap: boolean;
  start: CdEnd;
  target: CdEnd;
  startForm: CdEndForm;
  targetForm: CdEndForm;
  /** Every part read: no macro parameter (`#1`), no form the reader does not know. */
  whole: boolean;
  /** Why it is not whole. */
  problem?: string;
}

export interface CdCell extends MatrixCell {
  /** The cell's own text, after its prefix: before its first arrow (empty when it has none before). */
  text: Span;
  /** Text after an arrow too (the cell's text in pieces). */
  mixed: boolean;
  arrows: CdArrow[];
  /** Other commands in it, outside its arrows, in order, each once: an author's macro may make arrows or cells. */
  macros: string[];
  /** Names its prefix gives its node (`alias=`, `name=`, `|(x)|`). */
  names: string[];
}

export interface CdRow extends MatrixRow {
  cells: CdCell[];
}

export interface Diagram {
  text: string;
  /** environment: `\begin{tikzcd} … \end{tikzcd}`; plain: `\tikzcd … \endtikzcd`. */
  form: 'environment' | 'plain';
  begin: Span;
  /** The diagram's options (`[column sep=large]`). */
  options: Options | null;
  /** Between the options and the end. */
  body: Span;
  end: Span | null;
  /** The cell separator: `&`, or the `ampersand replacement` (`\&`). */
  ampersand: string;
  rows: CdRow[];
  /** The most cells in a row. */
  columns: number;
  /** Every arrow, in reading order (TeX's drawing order). */
  arrows: CdArrow[];
  /** `math mode=false`: cells are text. */
  mathMode: boolean;
  /** `row sep`, `column sep`, `sep` (the last of each). */
  rowSep: Option | null;
  columnSep: Option | null;
  sep: Option | null;
  /** relative: no arrow gives both ends as places; absolute: every arrow does; mixed; none: no arrows. */
  manner: 'relative' | 'absolute' | 'mixed' | 'none';
  /** The arrow command the diagram writes (`ar` when its arrows are `\ar`). */
  command: 'arrow' | 'ar';
}

/** tikz-cd's short commands and their directions. */
export const SHORT_ARROWS: Readonly<Record<string, string>> = { rar: 'r', lar: 'l', dar: 'd', uar: 'u', urar: 'ur', ular: 'ul', drar: 'dr', dlar: 'dl' };
/** Commands that make an arrow in a diagram. */
export const ARROW_COMMANDS: ReadonlySet<string> = new Set(['arrow', 'ar', ...Object.keys(SHORT_ARROWS)]);

const DIRECTION = /^[lrud]+$/;

/** The step letters make: downs less ups, rights less lefts. */
export function directionStep(letters: string): [number, number] {
  let r = 0;
  let c = 0;
  for (const ch of letters) {
    if (ch === 'r') c++;
    else if (ch === 'l') c--;
    else if (ch === 'd') r++;
    else if (ch === 'u') r--;
  }
  return [r, c];
}

/**
 * Where `\pgfutil@ifnextchar` and an undelimited argument look: past blanks, one line break and
 * comments, not past a blank line (TeX's `\par`).
 */
function peek(s: string, k: number, end: number): number {
  let breaks = 0;
  while (k < end) {
    const c = s[k];
    if (c === ' ' || c === '\t' || c === '\r') k++;
    else if (c === '\n') {
      if (++breaks > 1) return k;
      k++;
    } else if (c === '%') {
      // a comment takes its line's end with it: the next line starts as after a line break
      while (k < end && s[k] !== '\n') k++;
      k++;
      breaks = 1;
    } else break;
  }
  return Math.min(k, end);
}

/** After `[…]` opening at i, as TeX delimits `[#1]`: the first `]` outside braces; -1 when there is none before `end`. */
function bracketEnd(s: string, i: number, end: number): number {
  for (let j = i + 1; j < end; j++) {
    const c = s[j]!;
    if (c === '\\') j++;
    else if (c === '%') while (j < end && s[j] !== '\n') j++;
    else if (c === '{') {
      const g = groupEnd(s, j, end);
      if (g < 0) return -1;
      j = g - 1;
    } else if (c === ']') return j + 1;
  }
  return -1;
}

/** The first `"` that closes a quoted label's text opened at i (outside braces), or -1. */
function closingQuote(s: string, i: number, end: number): number {
  for (let j = i + 1; j < end; j++) {
    const c = s[j]!;
    if (c === '\\') j++;
    else if (c === '{') {
      const g = groupEnd(s, j, end);
      if (g < 0) return -1;
      j = g - 1;
    } else if (c === '"') return j;
  }
  return -1;
}

/**
 * An option list whose `[` is at `at` and whose `]` ends at `close` (exclusive), split as pgfkeys
 * splits it: at commas outside braces; the key ends at the first `=` outside braces and outside a
 * quoted label (`"a=b"` is a label). Spans as parse.ts gives them, so texts.ts's `setKey` serves.
 */
export function cdOptions(s: string, at: number, close: number): Options {
  const list: Option[] = [];
  const push = (a: number, b: number): void => {
    const sp = trimTeX(s, a, b);
    if (sp.from === sp.to) return;
    let eq = -1;
    if (s[sp.from] !== '"')
      for (let k = sp.from; k < sp.to; k++) {
        const c = s[k]!;
        if (c === '\\') k++;
        else if (c === '{') {
          const g = groupEnd(s, k, sp.to);
          if (g < 0) break;
          k = g - 1;
        } else if (c === '=') {
          eq = k;
          break;
        }
      }
    if (eq < 0) list.push({ kind: 'option', span: sp, key: s.slice(sp.from, sp.to), keySpan: sp });
    else {
      const keySpan = trimTeX(s, sp.from, eq);
      list.push({ kind: 'option', span: sp, key: s.slice(keySpan.from, keySpan.to), keySpan, value: trimTeX(s, eq + 1, sp.to) });
    }
  };
  let start = at + 1;
  for (let j = at + 1; j < close - 1; j++) {
    const c = s[j]!;
    if (c === '\\') j++;
    else if (c === '%') while (j < close - 1 && s[j] !== '\n') j++;
    else if (c === '{') {
      const g = groupEnd(s, j, close - 1);
      if (g < 0) break;
      j = g - 1;
    } else if (c === ',') {
      push(start, j);
      start = j + 1;
    }
  }
  push(start, close - 1);
  return { kind: 'options', span: { from: at, to: close }, list };
}

/** A value without one pair of braces round it, trimmed (pgfkeys takes one off). */
const unbrace = (v: string): string => {
  const t = v.trim();
  return t.startsWith('{') && t.endsWith('}') ? t.slice(1, -1).trim() : t;
};

/** What a `to=` or `from=` value (or a direction) names, written in the home cell: tikz-cd's order is a place, letters, a name. */
function endOf(v: string, home: { row: number; column: number }): { end: CdEnd; form: CdEndForm } {
  const m = /^(\d+)-(\d+)$/.exec(v);
  if (m) return { end: { kind: 'place', row: Number(m[1]), column: Number(m[2]) }, form: 'place' };
  if (v === '') return { end: { kind: 'place', ...home }, form: 'home' };
  if (DIRECTION.test(v)) {
    const [dr, dc] = directionStep(v);
    return { end: { kind: 'place', row: home.row + dr, column: home.column + dc }, form: 'letters' };
  }
  return { end: { kind: 'name', name: v }, form: 'name' };
}

/** A quoted label from a bracket's entry. */
function quoted(s: string, e: Option): CdLabel | null {
  const q = closingQuote(s, e.span.from, e.span.to);
  if (q < 0) return null;
  let r = q + 1;
  const quote = s[r] === "'" ? { from: r, to: r + 1 } : null;
  if (quote) r++;
  const rest = trimTeX(s, r, e.span.to);
  const opts = rest.from < rest.to ? rest : null;
  const optsText = opts ? unbrace(s.slice(opts.from, opts.to)) : '';
  const swap = !!quote || /(^|,)\s*(swap|')\s*(,|$)/.test(optsText);
  return { form: 'quotes', span: e.span, text: { from: e.span.from + 1, to: q }, swap, quote, options: opts };
}

/** The arrow whose command (`name`) is at i, written in cell `home`; reading stops at `end`. */
function readArrow(s: string, i: number, end: number, name: string, home: { row: number; column: number }): CdArrow {
  const commandSpan = { from: i, to: i + 1 + name.length };
  const short = SHORT_ARROWS[name];
  const a: CdArrow = {
    span: { from: i, to: commandSpan.to },
    command: name,
    commandSpan,
    syntax: short ? 'short' : 'current',
    home,
    options: null,
    direction: null,
    to: null,
    from: null,
    group: null,
    labels: [],
    swap: false,
    start: { kind: 'place', ...home },
    target: { kind: 'place', ...home },
    startForm: 'home',
    targetForm: 'home',
    whole: true,
  };
  const fail = (why: string): void => {
    if (a.whole) a.problem = why;
    a.whole = false;
  };
  let j = commandSpan.to;
  let k = peek(s, j, end);
  if (s[k] === '[') {
    const close = bracketEnd(s, k, end);
    if (close < 0) {
      fail('its bracket is not closed');
      return a;
    }
    a.options = cdOptions(s, k, close);
    j = close;
    k = peek(s, j, end);
  }
  // the older syntax: a direction group (none for a short command), then labels, each a group with an [options] before it or not
  const labelGroups = (): void => {
    for (;;) {
      let q = peek(s, j, end);
      let opts: Span | null = null;
      if (s[q] === '[') {
        const close = bracketEnd(s, q, end);
        if (close < 0) return fail("a label's options are not closed");
        opts = { from: q, to: close };
        q = peek(s, close, end);
        if (s[q] !== '{') return fail('a label is not in braces');
      } else if (s[q] !== '{') return;
      const g = groupEnd(s, q, end);
      if (g < 0) return fail('a label group is not closed');
      const optsText = opts ? s.slice(opts.from + 1, opts.to - 1) : '';
      a.labels.push({ form: 'group', span: { from: opts?.from ?? q, to: g }, text: { from: q + 1, to: g - 1 }, swap: /(^|,)\s*(swap|')\s*(,|$)/.test(optsText), quote: null, options: opts });
      j = g;
    }
  };
  let target: { end: CdEnd; form: CdEndForm } | null = null;
  let start: { end: CdEnd; form: CdEndForm } | null = null;
  if (short) {
    target = endOf(short, home);
    labelGroups();
  } else if (s[k] === '{' || !a.options) {
    // `\arrow{dr}…`, or `\arrow[…]{dr}…`; `\arrow` with neither reads its next token as the direction
    if (s[k] !== '{') fail('no bracket and no direction group');
    else {
      const g = groupEnd(s, k, end);
      if (g < 0) fail('its direction group is not closed');
      else {
        a.syntax = 'older';
        a.group = { from: k, to: g };
        target = endOf(unbrace(s.slice(k + 1, g - 1)), home);
        j = g;
        labelGroups();
      }
    }
  }
  a.span.to = j;
  // the bracket's entries in order, after the older syntax's `to=` (a later key wins)
  for (const e of a.options?.list ?? []) {
    const t = s.slice(e.span.from, e.span.to);
    if (/#\d/.test(t)) fail(`a macro parameter in it (${t.slice(0, 40)})`);
    if (s[e.span.from] === '"') {
      const l = quoted(s, e);
      if (l) a.labels.push(l);
      else fail(`a label's quotes are not closed (${t.slice(0, 40)})`);
    } else if (DIRECTION.test(e.key)) {
      a.direction = e;
      target = endOf(e.key, home);
    } else if (e.key === 'to' && e.value) {
      a.to = e;
      target = endOf(unbrace(s.slice(e.value.from, e.value.to)), home);
    } else if (e.key === 'from' && e.value) {
      a.from = e;
      start = endOf(unbrace(s.slice(e.value.from, e.value.to)), home);
    } else if (e.key === 'swap' || e.key === "'") a.swap = true;
  }
  // the older syntax's labels come after the bracket's in tikz-cd's list (`…,#1,"{label}"{…}`)
  a.labels.sort((x, y) => (x.form === y.form ? 0 : x.form === 'quotes' ? -1 : 1));
  if (target) {
    a.target = target.end;
    a.targetForm = target.form;
  }
  if (start) {
    a.start = start.end;
    a.startForm = start.form;
  }
  return a;
}

/** The control words in a span outside some spans (arrows), each once, in order. */
function commandsIn(s: string, from: number, to: number, outside: readonly Span[]): string[] {
  const out: string[] = [];
  for (let j = from; j < to; j++) {
    const skip = outside.find((o) => o.from <= j && j < o.to);
    if (skip) {
      j = skip.to - 1;
      continue;
    }
    const c = s[j]!;
    if (c === '%') while (j < to && s[j] !== '\n') j++;
    else if (c === '\\') {
      const cs = csAt(s, j);
      if (cs && /^[A-Za-z@]/.test(cs) && !out.includes(cs)) out.push(cs);
      j += cs?.length ?? 0;
    }
  }
  return out;
}

/** A tikz-cd diagram's text (from `\begin{tikzcd}` or `\tikzcd` to its end) read; null when it is not one. */
export function readDiagram(text: string): Diagram | null {
  let form: Diagram['form'];
  let i: number;
  const lead = trimTeX(text, 0, text.length).from;
  if (text.startsWith('\\begin{tikzcd}', lead)) {
    form = 'environment';
    i = lead + 14;
  } else if (csAt(text, lead) === 'tikzcd') {
    form = 'plain';
    i = lead + 7;
  } else return null;
  const begin = { from: lead, to: i };
  const endText = form === 'environment' ? '\\end{tikzcd}' : '\\endtikzcd';
  const e = text.lastIndexOf(endText);
  const bodyEnd = e < begin.to ? text.length : e;
  let options: Options | null = null;
  const k = peek(text, i, bodyEnd);
  if (text[k] === '[') {
    const close = bracketEnd(text, k, bodyEnd);
    if (close > 0) {
      options = cdOptions(text, k, close);
      i = close;
    }
  }
  const last = (key: string): Option | null => [...(options?.list ?? [])].reverse().find((o) => o.key === key) ?? null;
  const rep = last('ampersand replacement');
  const ampersand = rep?.value ? text.slice(rep.value.from, rep.value.to).trim() : '&';
  const mm = last('math mode');
  const mathMode = !(mm?.value && text.slice(mm.value.from, mm.value.to).trim() === 'false');
  const d: Diagram = {
    text,
    form,
    begin,
    options,
    body: { from: i, to: bodyEnd },
    end: e < begin.to ? null : { from: e, to: e + endText.length },
    ampersand,
    rows: [],
    columns: 0,
    arrows: [],
    mathMode,
    rowSep: last('row sep'),
    columnSep: last('column sep'),
    sep: last('sep'),
    manner: 'none',
    command: 'arrow',
  };
  // the grid: stage 8a's splitter, each arrow skipped as a unit where it is met (read again below, from its cell)
  const grid = { kind: (mathMode ? 'math nodes' : 'nodes') as 'math nodes' | 'nodes', body: d.body, ampersand, rows: [] as MatrixRow[], columns: 0 };
  const met: Array<{ at: number; name: string }> = [];
  splitCells(text, grid, (at, name) => {
    if (!ARROW_COMMANDS.has(name)) return at;
    met.push({ at, name });
    return readArrow(text, at, d.body.to, name, { row: 0, column: 0 }).span.to;
  });
  d.columns = grid.columns;
  for (const row of grid.rows) {
    const cells: CdCell[] = row.cells.map((cl) => {
      const home = { row: cl.row, column: cl.column };
      const arrows = met.filter((m) => cl.span.from <= m.at && m.at < cl.span.to).map((m) => readArrow(text, m.at, d.body.to, m.name, home));
      d.arrows.push(...arrows);
      const after = cl.prefix ? cl.prefix.span.to : cl.content.from;
      const firstArrow = arrows[0]?.span.from ?? cl.content.to;
      const own = trimTeX(text, after, Math.max(after, Math.min(firstArrow, cl.content.to)));
      let mixed = false;
      for (let n = 0; n < arrows.length; n++) {
        const gapEnd = n + 1 < arrows.length ? arrows[n + 1]!.span.from : Math.max(arrows[n]!.span.to, cl.content.to);
        const gap = trimTeX(text, arrows[n]!.span.to, gapEnd);
        if (gap.from < gap.to) mixed = true;
      }
      const names: string[] = [];
      if (cl.prefix?.name) names.push(cl.prefix.name.text);
      for (const o of cl.prefix?.options?.list ?? []) if ((o.key === 'alias' || o.key === 'name') && o.value) names.push(unbrace(text.slice(o.value.from, o.value.to)));
      return {
        ...cl,
        text: own.from < own.to ? own : { from: own.from, to: own.from },
        mixed,
        arrows,
        macros: commandsIn(text, cl.content.from, cl.content.to, arrows.map((a) => a.span)),
        names,
      };
    });
    d.rows.push({ ...row, cells });
  }
  const all = d.arrows;
  const placed = all.filter((a) => a.startForm === 'place' && a.targetForm === 'place').length;
  d.manner = all.length === 0 ? 'none' : placed === all.length ? 'absolute' : placed === 0 ? 'relative' : 'mixed';
  d.command = all.length > 0 && all.every((a) => a.command === 'ar') ? 'ar' : 'arrow';
  return d;
}

/** The cells in reading order. */
export const diagramCells = (d: Diagram): CdCell[] => d.rows.flatMap((r) => r.cells);

/** The cell at a place (1-based), or null. */
export const diagramCell = (d: Diagram, row: number, column: number): CdCell | null => d.rows[row - 1]?.cells[column - 1] ?? null;

/** An end as text: `r-c`, or the name. */
export const endText = (e: CdEnd): string => (e.kind === 'place' ? `${e.row}-${e.column}` : e.name);

/** Where a diagram sits in its paper (docs/24 §1.7). */
export interface DiagramPlace {
  /** display: `\[ … \]` or `$$ … $$`; environment: equation, gather*, figure, center …; argument: a command's (`\fbox{…}`); math: `$ … $`; text: a line of text. */
  kind: 'display' | 'environment' | 'argument' | 'math' | 'text';
  /** The environment's or the command's name, or `\[`, `$$`, `$`. */
  name: string | null;
  /** Its body is read whole before any of it runs (amsmath's alignments, a command's argument): one line for all of it, and `&` is the outer alignment's. */
  readWhole: boolean;
}

/** amsmath's displays that read their body whole (and typeset it twice). */
const READ_WHOLE = /^(align|alignat|flalign|xalignat|xxalignat|gather|multline|split|aligned|gathered|alignedat)\*?$/;
const VERBATIM_ENVS = /^(verbatim|Verbatim|lstlisting|minted|comment|BVerbatim|LVerbatim)\*?$/;

/** Where the diagram starting at `at` sits in `paper`: the innermost display, environment, command argument or math round it. */
export function diagramPlace(paper: string, at: number): DiagramPlace {
  type Frame = { kind: 'env' | 'display' | 'dollars' | 'math' | 'group'; name: string | null };
  const stack: Frame[] = [];
  const popTo = (kind: Frame['kind'], name?: string): void => {
    for (let n = stack.length - 1; n >= 0; n--)
      if (stack[n]!.kind === kind && (name === undefined || stack[n]!.name === name)) {
        stack.length = n;
        return;
      }
  };
  let lastCommand: { name: string; end: number } | null = null;
  for (let j = 0; j < at; j++) {
    const c = paper[j]!;
    if (c === '%') {
      while (j < at && paper[j] !== '\n') j++;
      continue;
    }
    if (c === '\\') {
      const cs = csAt(paper, j);
      if (!cs) continue;
      const after = j + 1 + cs.length;
      if (cs === 'begin' || cs === 'end') {
        const g = paper[after] === '{' ? groupEnd(paper, after, at) : -1;
        if (g > 0) {
          const env = paper.slice(after + 1, g - 1);
          if (cs === 'begin' && VERBATIM_ENVS.test(env)) {
            const e = paper.indexOf(`\\end{${env}}`, g);
            j = e < 0 || e >= at ? at : e + env.length + 5;
            continue;
          }
          if (cs === 'begin') stack.push({ kind: 'env', name: env });
          else popTo('env', env);
          j = g - 1;
          lastCommand = null;
          continue;
        }
      }
      if (cs === '[') stack.push({ kind: 'display', name: '\\[' });
      else if (cs === ']') popTo('display');
      else if (cs === '(') stack.push({ kind: 'math', name: '\\(' });
      else if (cs === ')') popTo('math');
      else if (cs === 'verb') {
        const d = paper[after];
        const e = d ? paper.indexOf(d, after + 1) : -1;
        j = e < 0 ? at : e;
        continue;
      }
      lastCommand = /^[A-Za-z@]/.test(cs) ? { name: cs, end: after } : null;
      j = after - 1;
      continue;
    }
    if (c === '$') {
      if (paper[j + 1] === '$') {
        if (stack[stack.length - 1]?.kind === 'dollars') stack.pop();
        else stack.push({ kind: 'dollars', name: '$$' });
        j++;
      } else if (stack[stack.length - 1]?.kind === 'math' && stack[stack.length - 1]!.name === '$') stack.pop();
      else stack.push({ kind: 'math', name: '$' });
      lastCommand = null;
      continue;
    }
    if (c === '{') {
      // a command's argument when only blanks, `[…]` and earlier `{…}` arguments stand between them
      const owner = lastCommand && /^\s*$/.test(paper.slice(lastCommand.end, j)) ? lastCommand.name : null;
      stack.push({ kind: 'group', name: owner });
      if (owner) lastCommand = null;
      continue;
    }
    if (c === '}') {
      // a command's next argument may follow (`\fcolorbox{red}{white}{…}`)
      const top = stack[stack.length - 1];
      popTo('group');
      lastCommand = top?.kind === 'group' && top.name ? { name: top.name, end: j + 1 } : null;
      continue;
    }
    if (c === '[' && lastCommand) {
      const close = bracketEnd(paper, j, at);
      if (close > 0) {
        j = close - 1;
        lastCommand.end = close;
      }
      continue;
    }
    if (!isBlank(c)) lastCommand = null;
  }
  for (let n = stack.length - 1; n >= 0; n--) {
    const f = stack[n]!;
    if (f.kind === 'group' && !f.name) continue;
    if (f.kind === 'env' && f.name === 'document') break;
    switch (f.kind) {
      case 'display':
      case 'dollars':
        return { kind: 'display', name: f.name, readWhole: false };
      case 'math':
        return { kind: 'math', name: f.name, readWhole: false };
      case 'group':
        return { kind: 'argument', name: f.name, readWhole: true };
      case 'env':
        return { kind: 'environment', name: f.name, readWhole: READ_WHOLE.test(f.name ?? '') };
    }
  }
  return { kind: 'text', name: null, readWhole: false };
}

/** A place in words, for the report. */
export function placeText(p: DiagramPlace): string {
  switch (p.kind) {
    case 'display':
      return p.name === '$$' ? 'in $$ … $$' : 'in \\[ … \\]';
    case 'math':
      return p.name === '$' ? 'in $ … $' : 'in \\( … \\)';
    case 'argument':
      return `in \\${p.name}'s argument (read whole)`;
    case 'environment':
      return `in ${p.name}${p.readWhole ? ' (read whole)' : ''}`;
    default:
      return 'in a line of text';
  }
}
