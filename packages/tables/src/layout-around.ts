/**
 * What lies around a table in its buffer (docs/25 stage 7), for the edits that change it: the float,
 * the wrappers (`\resizebox`, adjustbox, `landscape`), an environment's head and foot, and lines put
 * in or taken out at the author's indentation.
 */
import type { Replacement } from './edit.ts';
import type { Container, FoundTable } from './find.ts';
import { FLOATS } from './find.ts';
import { argAt, commentEnd, skipTrivia } from './scan.ts';

/** An environment container's parts: after its `\begin{name}` and the arguments on that line, and where its `\end{name}` starts. */
export function envParts(doc: string, c: Container): { headTo: number; endFrom: number } {
  const begin = `\\begin{${c.name}}`;
  let k = c.from + begin.length;
  for (;;) {
    let j = k;
    while (doc[j] === ' ' || doc[j] === '\t') j++;
    if (doc[j] !== '[' && doc[j] !== '{') break;
    const a = argAt(doc, j);
    if (!a) break;
    k = a.span.to;
  }
  return { headTo: k, endFrom: c.to - `\\end{${c.name}}`.length };
}

/** Whether [from, to) holds only blanks and comments. */
export function onlyTrivia(doc: string, from: number, to: number): boolean {
  return skipTrivia(doc, from, to) >= to;
}

/** Whether [from, to) holds only blanks, comments and commands of `allowed` (with their brace arguments). */
export function onlyThese(doc: string, from: number, to: number, allowed: RegExp): boolean {
  let i = from;
  while (i < to) {
    i = skipTrivia(doc, i, to);
    if (i >= to) return true;
    const m = allowed.exec(doc.slice(i, to));
    if (!m || m.index !== 0) return false;
    i += m[0].length;
  }
  return true;
}

/** The float holding the table (a `table`, `table*`, `sidewaystable` …), as a container. */
export function floatOf(f: FoundTable): Container | null {
  for (let k = f.containers.length - 1; k >= 0; k--) if (FLOATS.has(f.containers[k]!.name) && f.containers[k]!.name !== 'longtable') return f.containers[k]!;
  return null;
}

/** The innermost container of the table, or null. */
export const innermost = (f: FoundTable): Container | null => f.containers[f.containers.length - 1] ?? null;

/** The container just round the table, when nothing but blanks and comments lies between them; for an environment its head's arguments count as its own. */
export function wrapperOf(doc: string, f: FoundTable, names: ReadonlySet<string>): Container | null {
  const c = innermost(f);
  if (!c || !names.has(c.name)) return null;
  if (c.name.startsWith('\\')) {
    // a box command: its last argument holds the table alone
    const open = lastArgOpen(doc, c);
    if (open < 0) return null;
    return onlyTrivia(doc, open + 1, f.from) && onlyTrivia(doc, f.to, c.to - 1) ? c : null;
  }
  const p = envParts(doc, c);
  return onlyTrivia(doc, p.headTo, f.from) && onlyTrivia(doc, f.to, p.endFrom) ? c : null;
}

/** The `{` of a box command's last argument. */
export function lastArgOpen(doc: string, c: Container): number {
  // the last argument ends at c.to; find its matching open brace by walking the arguments from the command
  let k = c.from + c.name.length;
  if (doc[k] === '*') k++;
  let last = -1;
  for (;;) {
    let j = k;
    while (j < c.to && /\s/.test(doc[j]!)) j++;
    if (doc[j] !== '{' && doc[j] !== '[') break;
    const a = argAt(doc, j);
    if (!a || a.span.to > c.to) break;
    if (doc[j] === '{') last = j;
    k = a.span.to;
    if (k === c.to) break;
  }
  return last;
}

/** The start of the line holding i. */
export const lineStartOf = (s: string, i: number): number => s.lastIndexOf('\n', i - 1) + 1;
/** The end of the line holding i (its `\n`'s index, or the text's end). */
export const lineEndOf = (s: string, i: number): number => {
  const n = s.indexOf('\n', i);
  return n < 0 ? s.length : n;
};
/** The blanks that start the line holding i. */
export const indentOf = (s: string, i: number): string => /^[ \t]*/.exec(s.slice(lineStartOf(s, i)))![0];
/** Whether only blanks stand before i on its line. */
export const startsLine = (s: string, i: number): boolean => /^[ \t]*$/.test(s.slice(lineStartOf(s, i), i));
/** Whether only blanks (or a comment) stand after i on its line. */
export const endsLine = (s: string, i: number): boolean => /^[ \t]*(%.*)?$/.test(s.slice(i, lineEndOf(s, i)));

/**
 * The replacements that put `before` on a line of its own before the range [from, to) and `after`
 * on a line of its own after it, at the indentation of the range's first line; inline (with no line
 * break) where the range shares its line with other text.
 */
export function wrapLines(doc: string, from: number, to: number, before: string, after: string): Replacement[] {
  const ind = indentOf(doc, from);
  const reps: Replacement[] = [];
  if (before) reps.push(startsLine(doc, from) ? { from: lineStartOf(doc, from), to: lineStartOf(doc, from), insert: `${ind}${before}\n` } : { from, to: from, insert: before });
  if (after) reps.push(endsLine(doc, to) ? { from: to, to, insert: `\n${ind}${after}` } : { from: to, to, insert: after });
  return reps;
}

/** The replacement that takes [from, to) away, with its whole line when nothing else is on it. */
export function removeRange(doc: string, from: number, to: number): Replacement {
  const ls = lineStartOf(doc, from);
  const le = lineEndOf(doc, to);
  if (/^[ \t]*$/.test(doc.slice(ls, from)) && /^[ \t]*$/.test(doc.slice(to, le))) return { from: ls, to: Math.min(doc.length, le + 1), insert: '' };
  return { from, to, insert: '' };
}

/** A line of the text holding [from, to): its text after the first `%` left out. */
export function textOutsideComments(s: string, from: number, to: number): string {
  let out = '';
  for (let i = from; i < to; i++) {
    if (s[i] === '\\') {
      out += s.slice(i, i + 2);
      i++;
    } else if (s[i] === '%') i = commentEnd(s, i, to) - 1;
    else out += s[i];
  }
  return out;
}
