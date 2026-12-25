/**
 * The column spec (docs/25 §1.2): `{l|c>{\bfseries}r@{}p{3cm}*{3}{c}S[table-format=2.1]}` read into
 * entries with spans, losslessly (the entries tile the spec's text), and expanded into columns and
 * the boundaries between them.
 *
 * - A column is a letter with its arguments (`p{3cm}`, `w{l}{2cm}`, `D{.}{.}{2}`, `S[…]`), with the
 *   `>{…}` before it and the `<{…}` after it.
 * - Between columns: `|` (and arydshln's `:`), `@{…}` and `!{…}`.
 * - `*{n}{…}` repeats its body n times; its columns are the body's, n times over.
 * - A letter defined by `\newcolumntype` (found in the document, `columnTypesIn`) is a column, or
 *   several when its definition holds several. A letter the parser does not know is assumed to be
 *   one column (`known: false`): the report says so, and the run decides (docs/25 §2.5).
 * - A control sequence in the spec other than in an argument (`{\mycols}`) cannot be counted: the
 *   entry is `unknown` and the table is opened as a block.
 */
import type { Arg, Span } from './scan.ts';
import { argAt, commentEnd, csAt, csEnd, isBlank, skipTrivia } from './scan.ts';

export type SpecEntry =
  | {
      kind: 'column';
      /** From the first `>{…}` to the last `<{…}`. */
      span: Span;
      /** The letter and its arguments. */
      core: Span;
      letter: string;
      args: Arg[];
      pre: Arg[];
      post: Arg[];
      /** A letter the parser knows (or the document defines). */
      known: boolean;
      /** How many columns it makes (a `\newcolumntype` may make several). */
      columns: number;
    }
  | { kind: 'rule'; span: Span; text: string }
  | { kind: 'sep'; span: Span; at: '@' | '!'; arg: Arg }
  | { kind: 'repeat'; span: Span; count: number | null; countArg: Arg; body: Arg; entries: SpecEntry[] }
  | { kind: 'trivia'; span: Span }
  | { kind: 'unknown'; span: Span; text: string };

export interface ColumnType {
  /** Number of arguments (`\newcolumntype{P}[1]{…}`). */
  args: number;
  body: string;
}

/** Letters and the arguments they take: `{` mandatory, `[` optional. */
const BUILTIN: Record<string, string> = {
  l: '', c: '', r: '',
  p: '{', m: '{', b: '{',
  X: '[', // tabularx (no argument), tabu and tblr (an optional one)
  S: '[', s: '[', // siunitx
  w: '{{', W: '{{', // array 2.5
  D: '{{{', // dcolumn
  L: '', C: '', R: '', J: '', // tabulary
  Q: '[', // tabularray
  V: '{', // varwidth
};

export interface SpecOptions {
  /** Column types the document defines (`columnTypesIn`), which take precedence over the built-in letters. */
  types?: ReadonlyMap<string, ColumnType>;
  /**
   * tabularray's column spec (stage 7): `|[dashed]` and `>[2pt]{…}`/`<[2pt]{…}` take an optional
   * argument, and its letters `j`, `t{…}`, `h{…}`, `f{…}`, `Q[…]` are known.
   */
  tblr?: boolean;
}

/** tabularray's letters beyond the kernel's and array's (`\NewTblrColumnType` in tabularray.sty). */
const TBLR_LETTERS: Record<string, string> = { j: '', t: '{', h: '{', f: '{', Q: '[', X: '[' };

/** The `\newcolumntype` definitions of a text (and `\renewcolumntype`, `\providecolumntype`). */
export function columnTypesIn(s: string): Map<string, ColumnType> {
  const out = new Map<string, ColumnType>();
  const re = /\\(?:new|renew|provide)columntype\s*\{(.)\}\s*(?:\[(\d)\])?\s*\{/g;
  for (let m = re.exec(s); m; m = re.exec(s)) {
    const open = re.lastIndex - 1;
    const a = argAt(s, open);
    if (!a) continue;
    out.set(m[1]!, { args: m[2] ? Number(m[2]) : 0, body: s.slice(a.inner.from, a.inner.to) });
    re.lastIndex = a.span.to;
  }
  return out;
}

/** Columns a spec makes (for a column type's body); null when it cannot be counted. */
function countColumns(text: string, o: SpecOptions, depth: number): number | null {
  if (depth > 8) return null;
  const entries = parseSpecText(text, 0, text.length, o, depth + 1);
  let n = 0;
  for (const c of expandColumns(entries)) {
    void c;
    n++;
  }
  return entries.some((e) => e.kind === 'unknown') ? null : n;
}

/** Parse the spec text in [from, to) of s. */
export function parseSpec(s: string, from: number, to: number, o: SpecOptions = {}): SpecEntry[] {
  return parseSpecText(s, from, to, o, 0);
}

function parseSpecText(s: string, from: number, to: number, o: SpecOptions, depth: number): SpecEntry[] {
  const out: SpecEntry[] = [];
  let pending: Arg[] = [];
  let pendingFrom = -1;
  let i = from;
  const flushPending = (): void => {
    // `>{…}` with no column after it: kept as an unknown entry so that nothing is lost
    if (pending.length) out.push({ kind: 'unknown', span: { from: pendingFrom, to: i }, text: s.slice(pendingFrom, i) });
    pending = [];
    pendingFrom = -1;
  };
  const argsFor = (pattern: string, j: number): { args: Arg[]; end: number } | null => {
    const args: Arg[] = [];
    let k = j;
    for (const p of pattern) {
      const at = skipTrivia(s, k, to);
      if (p === '[') {
        if (s[at] !== '[') continue;
        const a = argAt(s, at, to);
        if (!a) return null;
        args.push(a);
        k = a.span.to;
      } else {
        if (s[at] !== '{') {
          // a single token as the argument (`p3cm` is not TeX, but `w l{2cm}` is unusual): not read
          return null;
        }
        const a = argAt(s, at, to);
        if (!a) return null;
        args.push(a);
        k = a.span.to;
      }
    }
    return { args, end: k };
  };
  while (i < to) {
    const c = s[i]!;
    if (isBlank(c) || c === '%') {
      let j = i;
      while (j < to && (isBlank(s[j]) || s[j] === '%')) j = s[j] === '%' ? commentEnd(s, j, to) : j + 1;
      if (pending.length === 0) out.push({ kind: 'trivia', span: { from: i, to: j } });
      // blanks between `>{…}` and its column belong to the column's span
      i = j;
      continue;
    }
    if (c === '>' ) {
      let at = skipTrivia(s, i + 1, to);
      if (o.tblr && s[at] === '[') {
        // tabularray's `>[space]{…}`
        const opt = argAt(s, at, to);
        if (opt) at = skipTrivia(s, opt.span.to, to);
      }
      const a = s[at] === '{' ? argAt(s, at, to) : null;
      if (!a) {
        out.push({ kind: 'unknown', span: { from: i, to: i + 1 }, text: '>' });
        i++;
        continue;
      }
      if (pendingFrom < 0) pendingFrom = i;
      pending.push({ span: { from: i, to: a.span.to }, inner: a.inner });
      i = a.span.to;
      continue;
    }
    if (c === '<') {
      // `l <{…}`: the blanks between the column and its `<{…}` are the column's
      if (out.length >= 2 && out[out.length - 1]!.kind === 'trivia' && out[out.length - 2]!.kind === 'column' && pending.length === 0) {
        const t = out.pop()!;
        out[out.length - 1]!.span = { from: out[out.length - 1]!.span.from, to: t.span.to };
      }
      const last = out[out.length - 1];
      let at = skipTrivia(s, i + 1, to);
      if (o.tblr && s[at] === '[') {
        const opt = argAt(s, at, to);
        if (opt) at = skipTrivia(s, opt.span.to, to);
      }
      const a = s[at] === '{' ? argAt(s, at, to) : null;
      if (!a || !last || last.kind !== 'column' || pending.length) {
        out.push({ kind: 'unknown', span: { from: i, to: a ? a.span.to : i + 1 }, text: s.slice(i, a ? a.span.to : i + 1) });
        i = a ? a.span.to : i + 1;
        continue;
      }
      last.post.push({ span: { from: i, to: a.span.to }, inner: a.inner });
      last.span = { from: last.span.from, to: a.span.to };
      i = a.span.to;
      continue;
    }
    if (c === '|' || c === ':') {
      flushPending();
      // tabularray's `|[dashed]`: the rule with its options
      const opt = o.tblr && c === '|' && s[i + 1] === '[' ? argAt(s, i + 1, to) : null;
      const end = opt ? opt.span.to : i + 1;
      out.push({ kind: 'rule', span: { from: i, to: end }, text: s.slice(i, end) });
      i = end;
      continue;
    }
    if (c === '@' || c === '!') {
      flushPending();
      const at = skipTrivia(s, i + 1, to);
      const a = s[at] === '{' ? argAt(s, at, to) : null;
      if (!a) {
        out.push({ kind: 'unknown', span: { from: i, to: i + 1 }, text: c });
        i++;
        continue;
      }
      out.push({ kind: 'sep', span: { from: i, to: a.span.to }, at: c, arg: { span: { from: at, to: a.span.to }, inner: a.inner } });
      i = a.span.to;
      continue;
    }
    if (c === '*') {
      flushPending();
      const a1at = skipTrivia(s, i + 1, to);
      const a1 = s[a1at] === '{' ? argAt(s, a1at, to) : null;
      const a2at = a1 ? skipTrivia(s, a1.span.to, to) : -1;
      const a2 = a1 && s[a2at] === '{' ? argAt(s, a2at, to) : null;
      if (!a1 || !a2) {
        out.push({ kind: 'unknown', span: { from: i, to: i + 1 }, text: '*' });
        i++;
        continue;
      }
      const t = s.slice(a1.inner.from, a1.inner.to).trim();
      const count = /^\d+$/.test(t) ? Number(t) : null;
      out.push({ kind: 'repeat', span: { from: i, to: a2.span.to }, count, countArg: a1, body: a2, entries: parseSpecText(s, a2.inner.from, a2.inner.to, o, depth) });
      i = a2.span.to;
      continue;
    }
    if (c === '\\' || c === '{' || c === '}' || c === '[' || c === ']') {
      // a macro in the spec (or a stray group): its columns cannot be counted here
      flushPending();
      let j = i + 1;
      if (c === '\\') {
        const name = csAt(s, i);
        j = name ? csEnd(i, name) : i + 1;
      } else if (c === '{' || c === '[') {
        const a = argAt(s, i, to);
        j = a ? a.span.to : i + 1;
      }
      out.push({ kind: 'unknown', span: { from: i, to: j }, text: s.slice(i, j) });
      i = j;
      continue;
    }
    // a column letter
    const user = o.types?.get(c);
    const pattern = user ? '{'.repeat(user.args) : (o.tblr ? TBLR_LETTERS[c] : undefined) ?? BUILTIN[c];
    const known = pattern !== undefined;
    const read = argsFor(pattern ?? '', i + 1);
    const coreEnd = read ? read.end : i + 1;
    let columns = 1;
    if (user && depth < 8) {
      const n = countColumns(user.body.replace(/#\d/g, 'x'), { ...o, types: new Map([...(o.types ?? [])].filter(([k]) => k !== c)) }, depth);
      columns = n ?? 1;
    }
    const start = pendingFrom >= 0 ? pendingFrom : i;
    out.push({ kind: 'column', span: { from: start, to: coreEnd }, core: { from: i, to: coreEnd }, letter: c, args: read ? read.args : [], pre: pending, post: [], known: known && read !== null, columns });
    pending = [];
    pendingFrom = -1;
    i = coreEnd;
  }
  flushPending();
  return out;
}

/** One column of the expanded spec: its entry, and the repeats it lies in (outermost first) with the copy's index. */
export interface SpecColumn {
  entry: Extract<SpecEntry, { kind: 'column' }>;
  /** Which of the entry's columns (a newcolumntype making several). */
  part: number;
  repeats: Array<{ entry: Extract<SpecEntry, { kind: 'repeat' }>; copy: number }>;
}

/** The columns of the entries, in order, repeats expanded (a repeat without a literal count counts once). */
export function* expandColumns(entries: readonly SpecEntry[], repeats: SpecColumn['repeats'] = []): Generator<SpecColumn> {
  for (const e of entries) {
    if (e.kind === 'column') for (let k = 0; k < e.columns; k++) yield { entry: e, part: k, repeats };
    else if (e.kind === 'repeat') {
      const n = e.count ?? 1;
      for (let copy = 0; copy < n; copy++) yield* expandColumns(e.entries, [...repeats, { entry: e, copy }]);
    }
  }
}

/** The leaves of the entries (repeats opened), in order: they tile the spec's text. */
export function specLeaves(entries: readonly SpecEntry[]): Span[] {
  const out: Span[] = [];
  for (const e of entries) {
    if (e.kind === 'repeat') {
      out.push({ from: e.span.from, to: e.body.inner.from });
      out.push(...specLeaves(e.entries));
      out.push({ from: e.body.inner.to, to: e.span.to });
    } else out.push(e.span);
  }
  return out;
}

/** Whether the spec can be counted: no unknown entry, no repeat without a literal count. */
export function specCountable(entries: readonly SpecEntry[]): boolean {
  return entries.every((e) => (e.kind === 'unknown' ? false : e.kind === 'repeat' ? e.count !== null && specCountable(e.entries) : true));
}

/** Letters of columns the parser assumed to be one column each. */
export function assumedLetters(entries: readonly SpecEntry[]): string[] {
  const out: string[] = [];
  for (const e of entries) {
    if (e.kind === 'column' && !e.known && !out.includes(e.letter)) out.push(e.letter);
    if (e.kind === 'repeat') for (const l of assumedLetters(e.entries)) if (!out.includes(l)) out.push(l);
  }
  return out;
}

/** Whether a column's `>{…}` makes `\\` a line break inside its cells (`\raggedright` without `\arraybackslash`). */
export function breaksLines(s: string, col: Extract<SpecEntry, { kind: 'column' }> | undefined): boolean {
  if (!col) return false;
  for (const p of col.pre) {
    const t = s.slice(p.inner.from, p.inner.to);
    const m = /\\(?:raggedright|raggedleft|centering|RaggedRight|RaggedLeft|Centering)(?![A-Za-z@])/.exec(t);
    if (m && !/\\arraybackslash(?![A-Za-z@])/.test(t.slice(m.index))) return true;
  }
  return false;
}
