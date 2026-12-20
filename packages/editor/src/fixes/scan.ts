/**
 * Reading the source for the quick fixes (docs/09 §7 "Quick fixes"): where TeX stood on a line,
 * from its error context; the brace a group began with; the environments open at a place. Plain
 * functions of the text, no editor state.
 */

import type { ContextLevel } from '@texforge/protocol';

/** Whether the character at `i` is escaped by an odd number of backslashes before it. */
export function escaped(text: string, i: number): boolean {
  let n = 0;
  for (let j = i - 1; j >= 0 && text[j] === '\\'; j--) n++;
  return n % 2 === 1;
}

/** Where a line's comment starts (an unescaped `%`), or the line's length. */
export function commentStart(line: string): number {
  for (let i = 0; i < line.length; i++) if (line[i] === '%' && !escaped(line, i)) return i;
  return line.length;
}

/** The line's text as TeX prints it in an error context, and for each printed character the source index it came from. */
function printed(line: string): { text: string; source: number[] } {
  let text = '';
  const source: number[] = [];
  for (let i = 0; i < line.length; i++) {
    const c = line.charCodeAt(i);
    const shown = c < 32 ? `^^${String.fromCharCode(c + 64)}` : c === 127 ? '^^?' : line[i]!;
    for (let k = 0; k < shown.length; k++) source.push(i);
    text += shown;
  }
  source.push(line.length);
  return { text, source };
}

/**
 * The column (0-based, in `line`) where TeX stood when it reported an error, from its context's
 * file level (`before`, `after`): null when the line no longer reads as TeX showed it, or when
 * the place is not certain (a cut `before` that matches at two places).
 */
export function columnOf(line: string, level: Pick<ContextLevel, 'before' | 'after'>): number | null {
  const p = printed(line.replace(/[ ]+$/, ''));
  const cutBefore = level.before.startsWith('...');
  const before = cutBefore ? level.before.slice(3) : level.before;
  const cutAfter = level.after.endsWith('...');
  const after = cutAfter ? level.after.slice(0, -3) : level.after;
  const fits = (at: number): boolean => p.text.startsWith(after, at) && (cutAfter || p.text.length - at === after.length);
  if (!cutBefore) {
    if (!p.text.startsWith(before)) return null;
    return fits(before.length) ? p.source[before.length]! : null;
  }
  let found: number | null = null;
  for (let at = p.text.indexOf(before); at >= 0; at = p.text.indexOf(before, at + 1)) {
    const end = at + before.length;
    if (!fits(end)) continue;
    if (found !== null && found !== end) return null;
    found = end;
  }
  return found === null ? null : p.source[found]!;
}

/** The file level of a context (`l.N`), or null. */
export function fileLevel(context: readonly ContextLevel[] | undefined): ContextLevel | null {
  return context?.find((l) => l.where.startsWith('l.')) ?? null;
}

/**
 * The control sequence TeX had just read at the innermost level of its context (an undefined
 * one's name, without the backslash), or null when that level does not end with one.
 */
export function lastControlSequence(context: readonly ContextLevel[] | undefined): string | null {
  const first = context?.[0];
  if (!first) return null;
  const m = /\\([A-Za-z@]+|[^A-Za-z@\s])\s*$/.exec(first.before);
  if (!m) return null;
  // a control word must not be the tail of a longer one cut by "..."
  return m[1]!;
}

/**
 * A function of a whole text, computed once per text: the last few texts' results are kept (the
 * fixes of a hundred errors in a long file read the same text a hundred times).
 */
function perText<T>(fn: (text: string) => T, size = 4): (text: string) => T {
  const kept: Array<{ text: string; value: T }> = [];
  return (text) => {
    const i = kept.findIndex((k) => k.text === text);
    if (i >= 0) return kept[i]!.value;
    const value = fn(text);
    kept.unshift({ text, value });
    if (kept.length > size) kept.pop();
    return value;
  };
}

/** Lines of `text` as offsets: the start of each line. */
export const lineStarts = perText((text: string): number[] => {
  const out = [0];
  for (let i = text.indexOf('\n'); i >= 0; i = text.indexOf('\n', i + 1)) out.push(i + 1);
  return out;
});

/** The text with its comments blanked out (same length, same offsets). */
const uncommented = perText((text: string): string =>
  text
    .split('\n')
    .map((l) => {
      const c = commentStart(l);
      return c < l.length ? l.slice(0, c) + ' '.repeat(l.length - c) : l;
    })
    .join('\n'),
);

/** The line (1-based) holding offset `pos`. */
export function lineAt(starts: readonly number[], pos: number): number {
  let lo = 0;
  let hi = starts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (starts[mid]! <= pos) lo = mid;
    else hi = mid - 1;
  }
  return lo + 1;
}

/** The text of line `n` (1-based) and where it starts, or null. */
export function lineOf(text: string, starts: readonly number[], n: number): { from: number; text: string } | null {
  if (n < 1 || n > starts.length) return null;
  const from = starts[n - 1]!;
  const end = n < starts.length ? starts[n]! - 1 : text.length;
  return { from, text: text.slice(from, end).replace(/\r$/, '') };
}

const isBlank = (s: string): boolean => s.trim() === '';

/**
 * The `{` before `pos` that no `}` closes before `pos`, scanning back (comments and escaped
 * braces passed over); with `paragraph`, no further back than the blank line that begins the
 * paragraph holding `pos`. Null when there is none.
 */
export function unclosedBrace(text: string, pos: number, o: { paragraph?: boolean; maxLines?: number } = {}): number | null {
  const starts = lineStarts(text);
  let n = lineAt(starts, pos);
  let depth = 0;
  let lines = 0;
  const max = o.maxLines ?? 5000;
  for (; n >= 1 && lines < max; n--, lines++) {
    const l = lineOf(text, starts, n)!;
    if (o.paragraph && lines > 0 && isBlank(l.text)) return null;
    const end = Math.min(commentStart(l.text), n === lineAt(starts, pos) ? pos - l.from : l.text.length);
    for (let i = end - 1; i >= 0; i--) {
      const c = l.text[i];
      if ((c !== '{' && c !== '}') || escaped(l.text, i)) continue;
      if (c === '}') depth++;
      else if (depth === 0) return l.from + i;
      else depth--;
    }
  }
  return null;
}

/** Environments whose text is verbatim: nothing inside them begins or ends another. */
const VERBATIM = new Set(['verbatim', 'verbatim*', 'Verbatim', 'BVerbatim', 'LVerbatim', 'lstlisting', 'minted', 'comment', 'filecontents', 'filecontents*']);

export interface OpenEnvironment {
  name: string;
  /** The offset of its `\begin`. */
  at: number;
}

/**
 * The environments open at `pos`, outermost first, from the `\begin` and `\end` lines before it
 * (comments passed over; an `\end` that closes none open is passed over, one that closes an
 * outer environment closes the inner ones too).
 */
export function openEnvironments(text: string, pos: number): OpenEnvironment[] {
  const stack: OpenEnvironment[] = [];
  for (const e of environmentTags(text)) {
    if (e.at >= pos || e.end > pos) break;
    const top = stack.at(-1);
    if (top && VERBATIM.has(top.name) && !(e.kind === 'end' && e.name === top.name)) continue;
    if (e.kind === 'begin') stack.push({ name: e.name, at: e.at });
    else {
      const i = stack.map((o) => o.name).lastIndexOf(e.name);
      if (i >= 0) stack.length = i;
    }
  }
  return stack;
}

/** Every `\begin{x}` and `\end{x}` of a text outside comments, in order. */
const environmentTags = perText((text: string): Array<{ kind: 'begin' | 'end'; name: string; at: number; end: number }> => {
  const code = uncommented(text);
  const out: Array<{ kind: 'begin' | 'end'; name: string; at: number; end: number }> = [];
  const re = /\\(begin|end)\s*\{([^{}\\%\n]*)\}/g;
  for (let m = re.exec(code); m !== null; m = re.exec(code)) {
    if (escaped(code, m.index)) continue;
    out.push({ kind: m[1] as 'begin' | 'end', name: m[2]!.trim(), at: m.index, end: m.index + m[0].length });
  }
  return out;
});

/** The `\end{name}` that closes the `\begin{name}` ending at `after`, or null (same-name nesting counted). */
export function matchingEnd(text: string, after: number, name: string): { from: number; to: number } | null {
  const esc = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`\\\\(begin|end)\\s*\\{\\s*${esc}\\s*\\}`, 'g');
  re.lastIndex = after;
  let depth = 0;
  for (let m = re.exec(text); m !== null; m = re.exec(text)) {
    const lineStart = text.lastIndexOf('\n', m.index) + 1;
    if (commentStart(text.slice(lineStart, m.index + 1)) < m.index - lineStart) continue;
    if (escaped(text, m.index)) continue;
    if (m[1] === 'begin') depth++;
    else if (depth === 0) return { from: m.index, to: m.index + m[0].length };
    else depth--;
  }
  return null;
}

/** Every `\name` on `line` (not followed by a letter), as offsets within the line. */
export function commandsIn(line: string, name: string): Array<{ from: number; to: number }> {
  const out: Array<{ from: number; to: number }> = [];
  const code = line.slice(0, commentStart(line));
  const target = `\\${name}`;
  for (let i = code.indexOf(target); i >= 0; i = code.indexOf(target, i + 1)) {
    if (escaped(code, i)) continue;
    const next = code[i + target.length];
    if (/^[A-Za-z@]+$/.test(name) && next !== undefined && /[A-Za-z@]/.test(next)) continue;
    out.push({ from: i, to: i + target.length });
  }
  return out;
}

/** Whether `\name` is written anywhere in `text`, outside comments. */
export function mentions(text: string, name: string): boolean {
  if (!text.includes(`\\${name}`)) return false;
  const code = uncommented(text);
  const target = `\\${name}`;
  for (let i = code.indexOf(target); i >= 0; i = code.indexOf(target, i + 1)) {
    const next = code[i + target.length];
    if (!escaped(code, i) && (next === undefined || !/[A-Za-z@]/.test(next))) return true;
  }
  return false;
}

/**
 * Names a document defines for itself: `\newcommand{\x}`, `\def\x`, `\DeclareMathOperator{\x}`,
 * `\NewDocumentCommand{\x}` and their kin, and environments by `\newenvironment{x}`,
 * `\newtheorem{x}` and their kin.
 */
export const ownDefinitions = perText((text: string): { commands: Set<string>; environments: Set<string> } => {
  const commands = new Set<string>();
  const environments = new Set<string>();
  const code = uncommented(text);
  const cmd = /\\(?:(?:re)?newcommand|providecommand|DeclareRobustCommand|(?:New|Renew|Provide|Declare)(?:Expandable)?DocumentCommand|DeclareMathOperator|DeclarePairedDelimiter[A-Z]*|newrobustcmd|let|[gex]?def)\*?\s*\{?\s*\\([A-Za-z@]+)/g;
  for (let m = cmd.exec(code); m !== null; m = cmd.exec(code)) commands.add(m[1]!);
  const env = /\\(?:(?:re)?newenvironment|(?:New|Renew|Provide|Declare)DocumentEnvironment|newtheorem|declaretheorem|newtcolorbox|newlist|newmdenv|lstnewenvironment|newfloat|DeclareFloatingEnvironment)\*?\s*(?:\[[^\]]*\]\s*)?\{([^{}\\%]+)\}/g;
  for (let m = env.exec(code); m !== null; m = env.exec(code)) environments.add(m[1]!.trim());
  return { commands, environments };
});

/** The document class a main file names, or null. */
export const documentClass = perText((text: string): string | null => {
  return /\\documentclass\s*(?:\[[^\]]*\])?\s*\{([^}]+)\}/.exec(uncommented(text))?.[1]?.trim() ?? null;
});
