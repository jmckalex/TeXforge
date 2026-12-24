/**
 * Helpers shared by stage 8a's modules (repeat.ts, matrix.ts, plot.ts, inline.ts): reading TeX text
 * (groups, blanks and comments, lengths) and setting a key in any option list, not only an owner's
 * first one (edit.ts's `setOption` writes a statement's, a node's, a scope's or the picture's).
 */
import type { Replacement } from './edit.ts';
import { formatNumber, UNIT } from './geometry.ts';
import type { Option, Options, Span } from './parse.ts';

export const isBlank = (c: string | undefined): boolean => c === ' ' || c === '\t' || c === '\n' || c === '\r';

/** The control word or symbol at i (its name, without the backslash), or null. */
export function csAt(s: string, i: number): string | null {
  if (s[i] !== '\\') return null;
  let j = i + 1;
  if (!/[A-Za-z@]/.test(s[j] ?? '')) return j < s.length ? s[j]! : null;
  while (/[A-Za-z@]/.test(s[j] ?? '')) j++;
  return s.slice(i + 1, j);
}

/** After the group opening at i (`{`, `[` or `(`), braces nesting inside all three; -1 when it does not close before `end`. */
export function groupEnd(s: string, i: number, end = s.length): number {
  const o = s[i];
  const close = o === '{' ? '}' : o === '[' ? ']' : ')';
  let depth = 0;
  for (let j = i; j < end; j++) {
    const c = s[j]!;
    if (c === '\\') j++;
    else if (c === '%') while (j < end && s[j] !== '\n') j++;
    else if (c === '{' && o !== '{') {
      const g = groupEnd(s, j, end);
      if (g < 0) return -1;
      j = g - 1;
    } else if (c === o) depth++;
    else if (c === close && --depth === 0) return j + 1;
  }
  return -1;
}

/** After blanks and comments from i. */
export function trivia(s: string, i: number, end = s.length): number {
  while (i < end) {
    if (isBlank(s[i])) i++;
    else if (s[i] === '%') while (i < end && s[i] !== '\n') i++;
    else break;
  }
  return i;
}

/** The span without blanks and comments at either end (from = to, at the first blank, when nothing is left). */
export function trimTeX(s: string, from: number, to: number): Span {
  const a = trivia(s, from, to);
  let last = a;
  for (let j = a; j < to; j++) {
    const c = s[j]!;
    if (c === '%') while (j < to && s[j] !== '\n') j++;
    else if (c === '\\') {
      j++;
      last = Math.min(to, j + 1);
    } else if (!isBlank(c)) last = j + 1;
  }
  return { from: a, to: Math.max(a, last) };
}

/** The column of an offset on its line, and whether only blanks come before it there. */
export function columnOf(s: string, at: number): { col: number; lineStart: number; first: boolean } {
  const lineStart = s.lastIndexOf('\n', at - 1) + 1;
  return { col: at - lineStart, lineStart, first: /^[ \t]*$/.test(s.slice(lineStart, at)) };
}

/** The indentation of the line an offset is on. */
export function indentAt(s: string, at: number): string {
  const start = s.lastIndexOf('\n', at - 1) + 1;
  return /^[ \t]*/.exec(s.slice(start))![0];
}

/** A length as TeX writes one in the units it knows without a font (`2mm`, `-1.5pt`); null otherwise. */
export function lengthPt(s: string): number | null {
  const m = /^\s*([-+]?(?:\d+\.?\d*|\.\d+))\s*(pt|cm|mm|in|bp|pc|sp|dd|cc)\s*$/.exec(s);
  return m ? Number(m[1]) * UNIT[m[2]!]! : null;
}

/** A number written short (at most five decimals, no trailing zeros), as an author would. */
export function shortNumber(v: number): string {
  return formatNumber(v, 1, 0.000005);
}

/** Replacements that change something (the text at each span is not already the insert). */
export const changed = (text: string, reps: Replacement[]): Replacement[] => reps.filter((r) => text.slice(r.from, r.to) !== r.insert);

/** The value of a key in an option list (its text), `true` when the key stands alone, undefined when absent. */
export function optionValue(text: string, list: Options | undefined, key: string): string | true | undefined {
  const o = list?.list.find((x) => x.key === key);
  if (!o) return undefined;
  return o.value ? text.slice(o.value.from, o.value.to) : true;
}

/**
 * Set a key in one option list, as edit.ts's `setOption` does in an owner's: the value replaced where
 * the key is (`true`: the key alone), the key added at the end, or (`null`) removed with its comma
 * (the brackets too when it is the only key). `list` undefined: a list `[key]` is made at `at`.
 */
export function setKey(text: string, list: Options | undefined, at: number, key: string, value: string | true | null): Replacement[] {
  const entry = value === true ? key : `${key}=${value}`;
  const found = list?.list.find((o) => o.key === key);
  if (found) {
    if (value === null) return removeKey(list!, found);
    if (value === true) return changed(text, [{ from: found.span.from, to: found.span.to, insert: key }]);
    if (found.value) return changed(text, [{ from: found.value.from, to: found.value.to, insert: value }]);
    return [{ from: found.keySpan.to, to: found.keySpan.to, insert: `=${value}` }];
  }
  if (value === null) return [];
  if (!list) return [{ from: at, to: at, insert: `[${entry}]` }];
  const last = list.list[list.list.length - 1];
  if (!last) return [{ from: list.span.from + 1, to: list.span.to - 1, insert: entry }];
  const sep = /,\s/.test(text.slice(list.span.from, list.span.to)) || list.list.length === 1 ? ', ' : ',';
  return [{ from: last.span.to, to: last.span.to, insert: `${sep}${entry}` }];
}

/** An option removed with its comma; the brackets too when it is the only one (edit.ts's `removeOption`, copied: it is not exported). */
export function removeKey(list: Options, op: Option): Replacement[] {
  const i = list.list.indexOf(op);
  const next = list.list[i + 1];
  const prev = list.list[i - 1];
  if (next) return [{ from: op.span.from, to: next.span.from, insert: '' }];
  if (prev) return [{ from: prev.span.to, to: op.span.to, insert: '' }];
  return [{ from: list.span.from, to: list.span.to, insert: '' }];
}
