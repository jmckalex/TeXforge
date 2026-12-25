/**
 * The low-level reading shared by the finder and the parser (docs/25 §2.1): control sequences,
 * groups, environments' ends, `\verb`, comments and blanks, over a string, by offsets. Nothing here
 * throws: a group that does not close ends at -1 and the caller decides.
 */

export interface Span {
  from: number;
  to: number;
}

/** A group with its delimiters (`{…}`, `[…]`, `(…)`) and what is between them. */
export interface Arg {
  span: Span;
  inner: Span;
}

export const isLetter = (c: string | undefined): boolean => c !== undefined && ((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || c === '@');
export const isBlank = (c: string | undefined): boolean => c === ' ' || c === '\t' || c === '\n' || c === '\r';

/** The name of the control sequence at i (without its backslash), or null when s[i] is not `\`. */
export function csAt(s: string, i: number): string | null {
  if (s[i] !== '\\') return null;
  let j = i + 1;
  if (j >= s.length) return null;
  if (!isLetter(s[j])) return s[j]!;
  while (isLetter(s[j])) j++;
  return s.slice(i + 1, j);
}

/** After the control sequence at i (name from csAt). */
export const csEnd = (i: number, name: string): number => i + 1 + name.length;

/** After a comment starting at i (`%`): the index of its line's `\n` (or the end). */
export function commentEnd(s: string, i: number, end = s.length): number {
  const nl = s.indexOf('\n', i);
  return nl < 0 || nl > end ? end : nl;
}

/** After `\verb<d>…<d>` whose `\verb` starts at i (or `\verb*`); just after the name when it does not close on its line. */
export function verbEnd(s: string, i: number): number {
  let j = i + 5;
  if (s[j] === '*') j++;
  const d = s[j];
  if (d === undefined || d === '\n' || isLetter(d) || d === ' ') return j;
  const close = s.indexOf(d, j + 1);
  const nl = s.indexOf('\n', j + 1);
  return close < 0 || (nl >= 0 && nl < close) ? j : close + 1;
}

/**
 * The end of the group opening at `open` (`{`, `[` or `(`): the index after its close, or -1 when
 * it does not close before `end`. Braces nest inside all three; inside `[` and `(` a brace group
 * is skipped whole (so `[{]}]` is one group). Control sequences and comments are skipped.
 */
export function groupEnd(s: string, open: number, end = s.length): number {
  const o = s[open];
  const close = o === '{' ? '}' : o === '[' ? ']' : o === '(' ? ')' : '';
  if (!close) return -1;
  let depth = 0;
  for (let j = open; j < end; j++) {
    const c = s[j]!;
    if (c === '\\') j++;
    else if (c === '%') j = commentEnd(s, j, end);
    else if (c === '{' && o !== '{') {
      const g = groupEnd(s, j, end);
      if (g < 0) return -1;
      j = g - 1;
    } else if (c === o) depth++;
    else if (c === close && --depth === 0) return j + 1;
  }
  return -1;
}

/** The group at `open` as an Arg, or null. */
export function argAt(s: string, open: number, end = s.length): Arg | null {
  const g = groupEnd(s, open, end);
  return g < 0 ? null : { span: { from: open, to: g }, inner: { from: open + 1, to: g - 1 } };
}

/**
 * After the blanks TeX skips before an argument from i: spaces, tabs and one line end (a blank line
 * is a paragraph and stops it); with `comments`, comments too (TeX drops them as it reads).
 */
export function skipSpaces(s: string, i: number, end = s.length, comments = true): number {
  let nl = 0;
  while (i < end) {
    const c = s[i];
    if (c === ' ' || c === '\t' || c === '\r') i++;
    else if (c === '\n') {
      if (++nl > 1) return i;
      i++;
    } else if (c === '%' && comments) {
      i = commentEnd(s, i, end);
    } else break;
  }
  return i;
}

/** After blanks and comments of any kind (blank lines included) from i. */
export function skipTrivia(s: string, i: number, end = s.length): number {
  while (i < end) {
    const c = s[i];
    if (isBlank(c)) i++;
    else if (c === '%') i = commentEnd(s, i, end);
    else break;
  }
  return i;
}

/**
 * Where `\end{env}` matching an environment opened before i begins; -1 if none before `end`.
 * Comments and `\verb` are skipped; nested environments of the same name count.
 */
export function envEnd(s: string, env: string, i: number, end = s.length): number {
  const b = `\\begin{${env}}`;
  const e = `\\end{${env}}`;
  let depth = 1;
  for (let j = i; j < end; j++) {
    const c = s[j]!;
    if (c === '%') j = commentEnd(s, j, end);
    else if (c === '\\') {
      if (s.startsWith(e, j)) {
        if (--depth === 0) return j;
        j += e.length - 1;
      } else if (s.startsWith(b, j)) {
        depth++;
        j += b.length - 1;
      } else if (s.startsWith('\\verb', j) && !isLetter(s[j + 5])) j = verbEnd(s, j) - 1;
      else j++;
    }
  }
  return -1;
}

/** `\begin{name}` at i: its name and the index after the closing brace, or null. */
export function beginAt(s: string, i: number, word = 'begin'): { name: string; after: number } | null {
  if (!s.startsWith(`\\${word}`, i) || isLetter(s[i + word.length + 1])) return null;
  let k = i + word.length + 1;
  while (s[k] === ' ' || s[k] === '\t') k++;
  if (s[k] !== '{') return null;
  const close = s.indexOf('}', k);
  const nl = s.indexOf('\n', k);
  if (close < 0 || (nl >= 0 && nl < close)) return null;
  const name = s.slice(k + 1, close).trim();
  if (name === '' || /[\\{%]/.test(name)) return null;
  return { name, after: close + 1 };
}

/** 1-based line of `offset`, counted from a known place forward (amortised for increasing offsets). */
export function lineCounter(s: string): (offset: number) => number {
  let at = 0;
  let line = 1;
  return (offset: number): number => {
    if (offset < at) {
      at = 0;
      line = 1;
    }
    for (let i = at; i < offset; i++) if (s.charCodeAt(i) === 10) line++;
    at = offset;
    return line;
  };
}

/** Display width of a string (a tab to the next multiple of `tab`), from column `col`. */
export function displayWidth(t: string, col = 0, tab = 8): number {
  let c = col;
  for (const ch of t) c = ch === '\t' ? (Math.floor(c / tab) + 1) * tab : c + 1;
  return c - col;
}
