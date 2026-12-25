/**
 * tabularray's specifications (docs/25 stage 7): `\begin{tblr}[<outer>]{<inner>}`, read without
 * expanding anything, by offsets into the table's text, so that edits keep the author's key-value
 * manner.
 *
 * - **The inner spec** is either a column spec alone (`{lX[2]r}`, `{|l|c|}`) or keys (`{colspec={…},
 *   hlines, row{1}={font=\bfseries}, cell{2}{1}={r=2}{c}}`). tabularray decides as this does: the
 *   first item's name (before `=`, before `{`) is one of its inner keys, or the whole argument is a
 *   column spec (`\__tblr_parse_table_spec:n`).
 * - **Keys** are split at commas outside braces; a key's name may carry selectors (`cell{i}{j}`,
 *   `row{i}`, `column{j}`, `hline{i}`, `vline{j}`, `hborder{i}`, `vborder{j}`); its value is the text
 *   after `=`, whose brace groups are kept (`{r=2,c=2}{c,azure7}`: the span options and the styles).
 * - **Selectors** (`1`, `2-4`, `1,3`, `odd`, `even[3]`, `Z`, `Z[2]`, `2-Z`, `every[2]{1}{-2}`, `-`)
 *   are read into items whose literal numbers keep their offsets, so that a row or column inserted or
 *   deleted renumbers them in place (tblr-edit.ts).
 *
 * Nothing here throws; what cannot be read is kept as text (`known: false`).
 */
import type { Arg, Span } from './scan.ts';
import { argAt, commentEnd } from './scan.ts';

/** The tabularray environments read as tables. */
export const TBLR_ENVS: ReadonlySet<string> = new Set(['tblr', 'longtblr', 'talltblr']);

/** tabularray's inner keys (`\__tblr_keys_define:nn { table/inner }`, TeX Live 2025's 2025A). */
export const TBLR_INNER_KEYS: ReadonlySet<string> = new Set([
  'name', 'colspec', 'rowspec', 'width', 'hspan', 'vspan', 'stretch', 'columns', 'rows', 'cells', 'hlines', 'vlines', 'leftsep', 'rightsep', 'colsep',
  'abovesep', 'belowsep', 'rowsep', 'rulesep', 'rowhead', 'rowfoot', 'delimiter', 'baseline', 'column', 'row', 'cell', 'hline', 'vline', 'hborder', 'vborder',
]);

/** Keys whose selectors name rows (`row{i}`, `hline{i}` …) or columns, by argument: `r` rows, `c` columns. */
export const SELECTOR_AXES: Readonly<Record<string, string>> = { cell: 'rc', row: 'r', hline: 'r', hborder: 'r', column: 'c', vline: 'c', vborder: 'c' };

export interface TblrKey {
  /** The name without its selectors (`cell`, `colspec`, `hlines`). */
  name: string;
  /** The whole item, without the commas and blanks round it. */
  span: Span;
  /** The selector groups after the name (`{2}{1-3}`), in order. */
  selectors: Arg[];
  /** The value after `=` (without the blanks round it), or null for a key alone (`hlines`). */
  value: Span | null;
  /** The value's brace groups at its top level (`{r=2}{c}` → two). */
  groups: Arg[];
}

export interface TblrSpec {
  /** `keys` when the inner spec is a list of keys, `colspec` when it is a column spec alone. */
  form: 'keys' | 'colspec';
  /** The inner argument as read. */
  inner: Arg;
  keys: TblrKey[];
  /** The column spec's text: the colspec key's value inside its braces, or the whole inner argument; null when there is none. */
  colspec: Span | null;
  /** The colspec key, in the keys form. */
  colspecKey: TblrKey | null;
}

/** The items of a key list at commas outside braces: each item's span without the blanks and comments round it. */
export function listItems(s: string, inner: Span): Span[] {
  const out: Span[] = [];
  let depth = 0;
  let start = inner.from;
  const push = (end: number): void => {
    let a = start;
    let b = end;
    for (;;) {
      while (a < b && /\s/.test(s[a]!)) a++;
      if (s[a] === '%' && a < b) {
        a = Math.min(b, commentEnd(s, a, b) + 1);
        continue;
      }
      break;
    }
    while (b > a && /\s/.test(s[b - 1]!)) b--;
    // a comment at the item's end (`hlines, % note\n`) is not the item's
    const line = s.slice(a, b);
    const pc = commentAt(line);
    if (pc >= 0) {
      b = a + pc;
      while (b > a && /\s/.test(s[b - 1]!)) b--;
    }
    if (a < b) out.push({ from: a, to: b });
  };
  for (let i = inner.from; i < inner.to; i++) {
    const c = s[i];
    if (c === '\\') i++;
    else if (c === '%') i = commentEnd(s, i, inner.to);
    else if (c === '{') depth++;
    else if (c === '}') depth--;
    else if (c === ',' && depth === 0) {
      push(i);
      start = i + 1;
    }
  }
  push(inner.to);
  return out;
}

/** The index of a comment's `%` in a line of TeX outside braces' escapes, or -1. */
function commentAt(t: string): number {
  for (let i = 0; i < t.length; i++) {
    if (t[i] === '\\') i++;
    else if (t[i] === '%') return i;
  }
  return -1;
}

/** One key of a list. */
export function readKey(s: string, item: Span): TblrKey {
  let eq = -1;
  let depth = 0;
  for (let i = item.from; i < item.to; i++) {
    const c = s[i];
    if (c === '\\') i++;
    else if (c === '{') depth++;
    else if (c === '}') depth--;
    else if (c === '=' && depth === 0) {
      eq = i;
      break;
    }
  }
  const nameEnd = eq < 0 ? item.to : eq;
  let n = item.from;
  while (n < nameEnd && s[n] !== '{') n++;
  let nameTo = n;
  while (nameTo > item.from && /\s/.test(s[nameTo - 1]!)) nameTo--;
  const selectors: Arg[] = [];
  let k = n;
  while (k < nameEnd) {
    while (k < nameEnd && /\s/.test(s[k]!)) k++;
    if (s[k] !== '{') break;
    const a = argAt(s, k, nameEnd);
    if (!a) break;
    selectors.push(a);
    k = a.span.to;
  }
  let value: Span | null = null;
  const groups: Arg[] = [];
  if (eq >= 0) {
    let a = eq + 1;
    while (a < item.to && /\s/.test(s[a]!)) a++;
    value = { from: a, to: item.to };
    let j = a;
    while (j < item.to) {
      if (s[j] === '{') {
        const g = argAt(s, j, item.to);
        if (!g) break;
        groups.push(g);
        j = g.span.to;
      } else if (/\s/.test(s[j]!)) j++;
      else break;
    }
    // groups count only when the whole value is groups (`{r=2}{c}`), not text with a group in it
    if (j < item.to) groups.length = 0;
  }
  return { name: s.slice(item.from, nameTo).trim(), span: item, selectors, value, groups };
}

/** The keys of a list (`{a=1, b, c{2}={x}}`). */
export function readKeys(s: string, inner: Span): TblrKey[] {
  return listItems(s, inner).map((it) => readKey(s, it));
}

/** Whether the inner spec is keys (its first item's name is an inner key), as tabularray decides. */
export function innerIsKeys(s: string, inner: Span): boolean {
  const first = listItems(s, inner)[0];
  if (!first) return true; // an empty inner spec: no column spec (`\begin{tblr}{}`)
  return TBLR_INNER_KEYS.has(readKey(s, first).name);
}

/** Read the inner spec at `inner` (the mandatory argument, braces included). */
export function readTblrInner(s: string, inner: Arg): TblrSpec {
  if (!innerIsKeys(s, inner.inner)) return { form: 'colspec', inner, keys: [], colspec: inner.inner, colspecKey: null };
  const keys = readKeys(s, inner.inner);
  const ck = [...keys].reverse().find((k) => k.name === 'colspec' && k.value !== null) ?? null;
  let colspec: Span | null = null;
  if (ck && ck.value) colspec = ck.groups.length === 1 ? ck.groups[0]!.inner : ck.value;
  return { form: 'keys', inner, keys, colspec, colspecKey: ck };
}

// ---------------------------------------------------------------- selectors

/** An index: a literal number (with its text's span) or one counted from the end (`Z`, `Y`, …, `Z[2]`). */
export type TblrIndex = { kind: 'number'; n: number; span: Span } | { kind: 'end'; letter: string; back: number; span: Span };

export type SelectorItem =
  | { kind: 'one'; at: TblrIndex; span: Span }
  | { kind: 'range'; from: TblrIndex; to: TblrIndex; span: Span }
  | { kind: 'odd' | 'even'; start: number; span: Span }
  | { kind: 'all'; span: Span }
  | { kind: 'other'; span: Span };

/** `Z` is the last, `Y` the one before, down to `U` (tabularray's child indexers). */
const FROM_END = 'ZYXWVU';

function readIndex(s: string, from: number, to: number): TblrIndex | null {
  const t = s.slice(from, to);
  const m = /^\s*(\d+)\s*$/.exec(t);
  if (m) {
    const a = from + t.indexOf(m[1]!);
    return { kind: 'number', n: Number(m[1]), span: { from: a, to: a + m[1]!.length } };
  }
  const e = /^\s*([UVWXYZ])\s*(?:\[\s*(\d+)\s*\])?\s*$/.exec(t);
  if (e) {
    const back = FROM_END.indexOf(e[1]!) + (e[2] ? Number(e[2]) - 1 : 0);
    return { kind: 'end', letter: e[1]!, back, span: { from, to } };
  }
  return null;
}

/** The items of a selector's text in [from, to). */
export function readSelector(s: string, span: Span): SelectorItem[] {
  const out: SelectorItem[] = [];
  for (const it of listItems(s, span)) {
    const t = s.slice(it.from, it.to);
    if (t === '-') {
      out.push({ kind: 'all', span: it });
      continue;
    }
    const oe = /^(odd|even)\s*(?:\[\s*(\d+)\s*\])?$/.exec(t);
    if (oe) {
      out.push({ kind: oe[1] as 'odd' | 'even', start: oe[2] ? Number(oe[2]) : oe[1] === 'odd' ? 1 : 2, span: it });
      continue;
    }
    // a range a-b (not `-` at the start: a negative number is no index here)
    let dash = -1;
    for (let i = it.from + 1; i < it.to; i++) if (s[i] === '-' && s[i - 1] !== '[') {
      dash = i;
      break;
    }
    if (dash > 0) {
      const a = readIndex(s, it.from, dash);
      const b = readIndex(s, dash + 1, it.to);
      if (a && b) {
        out.push({ kind: 'range', from: a, to: b, span: it });
        continue;
      }
    }
    const one = readIndex(s, it.from, it.to);
    out.push(one ? { kind: 'one', at: one, span: it } : { kind: 'other', span: it });
  }
  return out;
}

/** An index's value (1-based) among n. */
export const indexValue = (x: TblrIndex, n: number): number => (x.kind === 'number' ? x.n : n - x.back);

/** The 1-based indices a selector names among n (unknown items name none and set `unknown`). */
export function resolveSelector(items: readonly SelectorItem[], n: number): { indices: number[]; unknown: boolean } {
  const out = new Set<number>();
  let unknown = false;
  for (const it of items) {
    if (it.kind === 'all') for (let k = 1; k <= n; k++) out.add(k);
    else if (it.kind === 'one') out.add(indexValue(it.at, n));
    else if (it.kind === 'range') for (let k = indexValue(it.from, n); k <= indexValue(it.to, n); k++) out.add(k);
    else if (it.kind === 'odd' || it.kind === 'even') for (let k = it.start; k <= n; k += 2) out.add(k);
    else unknown = true;
  }
  return { indices: [...out].filter((k) => k >= 1 && k <= n).sort((a, b) => a - b), unknown };
}

/**
 * A selector renumbered for an index inserted (`by` 1: a new index `at`, 1-based, the old `at` and
 * those after it moving up) or deleted (`by` −1: index `at` goes): the replacements in its text, or
 * `remove` when nothing it named is left. Literal numbers move; indices counted from the end (`Z`)
 * and `odd`/`even` keep their words (they name places, not rows). A range the new index falls
 * inside (after its first) grows. `boundary`: the selector names boundaries (`hline{k}` is the
 * line above row k), and a deletion at `at` merges boundaries `at − 1` and `at`: `at` and those
 * after it move down, nothing goes.
 */
export function renumberSelector(s: string, items: readonly SelectorItem[], at: number, by: 1 | -1, n: number, boundary = false): { reps: Array<{ from: number; to: number; insert: string }>; remove: boolean } {
  const reps: Array<{ from: number; to: number; insert: string }> = [];
  const gone: SelectorItem[] = [];
  const set = (x: TblrIndex, v: number): void => {
    if (x.kind === 'number' && v !== x.n) reps.push({ from: x.span.from, to: x.span.to, insert: String(v) });
  };
  for (const it of items) {
    if (it.kind === 'one') {
      if (it.at.kind !== 'number') continue;
      const v = it.at.n;
      if (by === 1) set(it.at, v >= at ? v + 1 : v);
      else if (boundary) set(it.at, v >= at ? v - 1 : v);
      else if (v === at) gone.push(it);
      else set(it.at, v > at ? v - 1 : v);
    } else if (it.kind === 'range') {
      const a = indexValue(it.from, n);
      const b = indexValue(it.to, n);
      if (by === 1) {
        // inserted before the range: both ends move; inside it (after its first): it grows
        if (it.from.kind === 'number') set(it.from, a >= at ? a + 1 : a);
        if (it.to.kind === 'number') set(it.to, b >= at ? b + 1 : b);
      } else if (boundary) {
        if (it.from.kind === 'number') set(it.from, a >= at ? a - 1 : a);
        if (it.to.kind === 'number') set(it.to, b >= at ? b - 1 : b);
      } else {
        if (a === at && b === at) {
          gone.push(it);
          continue;
        }
        if (it.from.kind === 'number') set(it.from, a > at ? a - 1 : a);
        if (it.to.kind === 'number') set(it.to, b >= at ? b - 1 : b);
      }
    }
  }
  const remove = gone.length > 0 && gone.length === items.length;
  if (!remove)
    for (const it of gone) {
      // the item and its comma (the one before it, or after it when it is the first)
      const i = items.indexOf(it);
      if (i > 0) reps.push({ from: items[i - 1]!.span.to, to: it.span.to, insert: '' });
      else reps.push({ from: it.span.from, to: items[1]!.span.from, insert: '' });
    }
  return { reps, remove };
}

/** Whether a selector is made of literal numbers and ranges of them only (a place an edit can name exactly). */
export const literalSelector = (items: readonly SelectorItem[]): boolean => items.every((it) => (it.kind === 'one' && it.at.kind === 'number') || (it.kind === 'range' && it.from.kind === 'number' && it.to.kind === 'number'));

/** `r=2,c=3` read from a span option group: rows and columns (1 when absent), null when a value is not a number. */
export function spanOptions(s: string, g: Arg | null | undefined): { r: number; c: number; rSpan: Span | null; cSpan: Span | null } | null {
  if (!g) return { r: 1, c: 1, rSpan: null, cSpan: null };
  let r = 1;
  let c = 1;
  let rSpan: Span | null = null;
  let cSpan: Span | null = null;
  for (const k of readKeys(s, g.inner)) {
    if (k.name !== 'r' && k.name !== 'c') continue;
    if (!k.value) return null;
    const t = s.slice(k.value.from, k.value.to).trim();
    if (!/^\d+$/.test(t)) return null;
    if (k.name === 'r') {
      r = Number(t);
      rSpan = k.value;
    } else {
      c = Number(t);
      cSpan = k.value;
    }
  }
  return { r, c, rSpan, cSpan };
}

/** tabularray's column types defined in a text (`\NewTblrColumnType{x}[1][default]{…}`, `\NewColumnType`): letter → arguments. */
export function tblrColumnTypesIn(s: string): Map<string, { args: number; optional: boolean; body: string }> {
  const out = new Map<string, { args: number; optional: boolean; body: string }>();
  const re = /\\(?:NewTblrColumnType|NewColumnType|NewTblrColumnRowType|NewColumnRowType)\s*\{(.)\}\s*(?:\[(\d)\])?\s*(\[[^\]]*\])?\s*\{/g;
  for (let m = re.exec(s); m; m = re.exec(s)) {
    const a = argAt(s, re.lastIndex - 1);
    if (!a) continue;
    out.set(m[1]!, { args: m[2] ? Number(m[2]) : 0, optional: m[3] !== undefined, body: s.slice(a.inner.from, a.inner.to) });
    re.lastIndex = a.span.to;
  }
  return out;
}
