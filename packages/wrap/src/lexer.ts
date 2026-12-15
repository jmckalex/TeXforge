// The scanner's lexer (docs/09-editor.md §3): a light, single pass over the text that
// finds what matters for wrapping — control sequences, braces and brackets, `$`,
// comments, white space and line ends, inline verbatim, and the raw contents of
// verbatim-like environments. It is not a TeX parser, and it is deliberately not shared
// with the oracle (oracle.ts), which models TeX's reader on its own.

import { INLINE_VERBATIM, SHORTVERB_ON, SHORTVERB_OFF, CLASS_SHORTVERBS } from './tables.ts';

export type LexKind =
  | 'ws' // spaces and tabs inside a line
  | 'nl' // a line feed
  | 'cw' // control word
  | 'cs' // control symbol (name is the character; '\n' for a backslash ending a line)
  | 'ob' // {
  | 'cb' // }
  | 'obk' // [
  | 'cbk' // ]
  | 'dol' // $
  | 'cm' // % to the end of the line
  | 'verb' // inline verbatim, command and argument
  | 'raw' // the contents of a verbatim-like environment, through its \end{name}
  | 'tx' // anything else
  | 'hat'; // ^^

export interface Lex {
  k: LexKind;
  s: number;
  e: number;
  /** Control word name, or control symbol character. */
  name?: string;
  /** For \begin and \end: the environment name, and the offset just after its `}`. */
  env?: string;
  argEnd?: number;
  /** An inline verbatim or raw region that is not closed. */
  bad?: boolean;
  /** Set by the scanner: part of a protected region that lies within one line. */
  glue?: boolean;
}

const isLetterCode = (c: number): boolean => (c >= 97 && c <= 122) || (c >= 65 && c <= 90);

/** End of the line holding `i`, and the same with trailing spaces removed (as TeX reads it). */
function lineEnds(text: string, i: number): { end: number; stripped: number } {
  let end = text.indexOf('\n', i);
  if (end < 0) end = text.length;
  let stripped = end;
  while (stripped > i && text.charCodeAt(stripped - 1) === 32) stripped--;
  return { end, stripped };
}

/** A balanced `{…}` starting at `p` and closing before `limit`; the offset after `}`, or -1. */
function braced(text: string, p: number, limit: number): number {
  if (text[p] !== '{') return -1;
  let depth = 0;
  for (let i = p; i < limit; i++) {
    const c = text[i];
    if (c === '{') depth++;
    else if (c === '}') {
      depth--;
      if (depth === 0) return i + 1;
    }
  }
  return -1;
}

function skipBlanks(text: string, p: number, limit: number): number {
  while (p < limit && (text[p] === ' ' || text[p] === '\t')) p++;
  return p;
}

/**
 * The environment argument of \begin or \end whose name ends at `p`: blanks, at most one
 * line end, blanks, then `{name}` on one line. Mirrors what TeX would read.
 */
export function envArgument(text: string, p: number): { name: string; argEnd: number; sameLine: boolean } | null {
  let { stripped, end } = lineEnds(text, p);
  let q = skipBlanks(text, p, stripped);
  let sameLine = true;
  if (q >= stripped && end < text.length) {
    const next = lineEnds(text, end + 1);
    q = skipBlanks(text, end + 1, next.stripped);
    stripped = next.stripped;
    sameLine = false;
  }
  if (text[q] !== '{') return null;
  const close = text.indexOf('}', q + 1);
  if (close < 0 || close >= stripped) return null;
  const name = text.slice(q + 1, close);
  if (name === '' || /[{\\%]/.test(name)) return null;
  return { name, argEnd: close + 1, sameLine };
}

export interface LexContext {
  isVerbatimEnv: (name: string) => boolean;
}

/** The `]` matching the `[` at `p` (braces nest, `\x` escapes), before `limit`; or -1. */
function bracketClose(text: string, p: number, limit: number): number {
  let depth = 0;
  for (let i = p + 1; i < limit; i++) {
    const c = text[i];
    if (c === '\\') i++;
    else if (c === '{') depth++;
    else if (c === '}') { if (depth === 0) return -1; depth--; }
    else if (c === ']' && depth === 0) return i;
  }
  return -1;
}

/**
 * What the lexer carries from one line to the next: `@` as a letter, the short-verbatim
 * characters in force, the class's short verbs (turned on at \begin{document}), whether a
 * class and \begin{document} were seen. At the start of a blank line this is all of it
 * (a pending verbatim region begins on the line after its \begin, never on a blank line).
 */
export interface LexState {
  readonly atLetter: boolean;
  /** Sorted. */
  readonly shortVerbs: readonly string[];
  readonly classVerbs: readonly string[];
  readonly sawClass: boolean;
  readonly inDocument: boolean;
}

export const INITIAL_LEX_STATE: LexState = Object.freeze({
  atLetter: false, shortVerbs: [], classVerbs: [], sawClass: false, inDocument: false,
});

export function sameLexState(a: LexState, b: LexState): boolean {
  return a.atLetter === b.atLetter && a.sawClass === b.sawClass && a.inDocument === b.inDocument &&
    a.shortVerbs.join('\0') === b.shortVerbs.join('\0') && a.classVerbs.join('\0') === b.classVerbs.join('\0');
}

export interface LexRun {
  lexemes: Lex[];
  /** Each change of state, at the offset where the new state holds (the end of the lexeme that caused it). */
  changes: Array<{ pos: number; state: LexState }>;
}

/** Lex the whole text. */
export function lex(text: string, ctx: LexContext): Lex[] {
  return lexRange(text, ctx, 0, text.length, INITIAL_LEX_STATE).lexemes;
}

/**
 * Lex from `from` (0, or the start of a line, in `state`) until a lexeme would start at or
 * after `to`. A lexeme begun before `to` is finished, whatever its length (a verbatim
 * region runs to its \end). Lexing the text in windows gives the same lexemes as lexing it
 * whole, provided each window starts in the state the whole run had there.
 */
export function lexRange(text: string, ctx: LexContext, from: number, to: number, state: LexState): LexRun {
  const out: Lex[] = [];
  const changes: LexRun['changes'] = [];
  const n = text.length;
  let i = from;
  let atLetter = state.atLetter;
  const shortVerbs = new Set<string>(state.shortVerbs);
  let classVerbs: readonly string[] = state.classVerbs;
  let sawClass = state.sawClass;
  let inDocument = state.inDocument;
  let pendingRaw: { at: number; env: string } | null = null;
  const changed = (pos: number): void => {
    changes.push({ pos, state: { atLetter, shortVerbs: [...shortVerbs].sort(), classVerbs, sawClass, inDocument } });
  };

  const emitRaw = (from: number, env: string): void => {
    const tag = `\\end{${env}}`;
    const at = text.indexOf(tag, from);
    if (at < 0) {
      out.push({ k: 'raw', s: from, e: n, bad: true });
      i = n;
    } else {
      out.push({ k: 'raw', s: from, e: at + tag.length });
      i = at + tag.length;
    }
  };

  while (i < n && (i < to || pendingRaw !== null)) {
    if (pendingRaw !== null && i >= pendingRaw.at) {
      const env = pendingRaw.env;
      pendingRaw = null;
      emitRaw(i, env);
      continue;
    }
    const c = text.charCodeAt(i);
    // line feed
    if (c === 10) {
      out.push({ k: 'nl', s: i, e: i + 1 });
      i++;
      continue;
    }
    // blanks
    if (c === 32 || c === 9) {
      let j = i + 1;
      while (j < n && (text.charCodeAt(j) === 32 || text.charCodeAt(j) === 9)) j++;
      out.push({ k: 'ws', s: i, e: j });
      i = j;
      continue;
    }
    // comment
    if (c === 37) {
      const { end } = lineEnds(text, i);
      out.push({ k: 'cm', s: i, e: end });
      i = end;
      continue;
    }
    // control sequence
    if (c === 92) {
      const d = i + 1 < n ? text.charCodeAt(i + 1) : -1;
      if (d === -1 || d === 10) {
        out.push({ k: 'cs', s: i, e: i + 1, name: '\n' });
        i++;
        continue;
      }
      if (isLetterCode(d) || (atLetter && d === 64)) {
        let j = i + 2;
        while (j < n) {
          const x = text.charCodeAt(j);
          if (isLetterCode(x) || (atLetter && x === 64)) j++;
          else break;
        }
        const name = text.slice(i + 1, j);
        const iv = INLINE_VERBATIM.get(name);
        if (iv) {
          const { stripped, end } = lineEnds(text, j);
          let p = j;
          if (iv.star && text[p] === '*') p++;
          if (name !== 'verb') p = skipBlanks(text, p, stripped);
          if (iv.opt && text[p] === '[') {
            const close = bracketClose(text, p, stripped);
            if (close >= 0) p = skipBlanks(text, close + 1, stripped);
          }
          let ok = true;
          for (let k = 0; k < iv.pre && ok; k++) {
            const e = braced(text, p, stripped);
            if (e < 0) ok = false;
            else p = skipBlanks(text, e, stripped);
          }
          let stop = -1;
          if (ok && p < stripped) {
            if (text[p] === '{' && iv.arg !== 'delim') stop = braced(text, p, stripped);
            else {
              const delim = text[p]!;
              const close = text.indexOf(delim, p + 1);
              if (close >= 0 && close < stripped && !(iv.arg !== 'delim' && (delim === ' ' || delim === '\t'))) {
                stop = close + 1;
              }
            }
          }
          if (stop < 0) out.push({ k: 'verb', s: i, e: end, bad: true, name });
          else out.push({ k: 'verb', s: i, e: stop, name });
          i = stop < 0 ? end : stop;
          continue;
        }
        if (SHORTVERB_ON.has(name) || SHORTVERB_OFF.has(name)) {
          const { stripped } = lineEnds(text, j);
          let p = skipBlanks(text, j, stripped);
          if (text[p] === '*') p++;
          if (text[p] === '[') {
            const close = bracketClose(text, p, stripped);
            if (close >= 0) p = close + 1;
          }
          const m = /^\{\\(.)\}|^\\(.)|^\{(.)\}|^([^\s{\\])/u.exec(text.slice(p, stripped));
          // a character we cannot read, or one that cannot be meant (`}` closing a definition
          // the declaration sits in, `#` a parameter, `\\`, `%`, a brace, a blank): the
          // scanner refuses the file
          const unreadable = !m || /^[{}#\\%\s]$/.test(m[1] ?? m[2] ?? m[3] ?? m[4] ?? '');
          out.push({ k: 'cw', s: i, e: j, name, bad: unreadable });
          i = j;
          if (m && !unreadable) {
            const ch = m[1] ?? m[2] ?? m[3] ?? m[4] ?? '';
            const end = p + m[0].length;
            out.push({ k: 'tx', s: j, e: end });
            i = end;
            const had = shortVerbs.has(ch);
            if (SHORTVERB_ON.has(name)) shortVerbs.add(ch);
            else shortVerbs.delete(ch);
            if (had !== shortVerbs.has(ch)) changed(i);
          }
          continue;
        }
        if (name === 'begin' || name === 'end') {
          const arg = envArgument(text, j);
          if (arg) {
            const lx: Lex = { k: 'cw', s: i, e: arg.sameLine ? arg.argEnd : j, name, env: arg.name, argEnd: arg.argEnd };
            out.push(lx);
            i = lx.e;
            if (name === 'begin') {
              if (arg.name === 'document' && !inDocument) {
                inDocument = true;
                for (const v of classVerbs) shortVerbs.add(v);
                changed(i);
              } else if (ctx.isVerbatimEnv(arg.name)) {
                if (arg.sameLine) emitRaw(arg.argEnd, arg.name);
                else pendingRaw = { at: arg.argEnd, env: arg.name };
              }
            }
            continue;
          }
        } else if (name === 'makeatletter') {
          if (!atLetter) { atLetter = true; changed(j); }
        } else if (name === 'makeatother') {
          if (atLetter) { atLetter = false; changed(j); }
        } else if ((name === 'documentclass' || name === 'documentstyle') && !sawClass && !inDocument) {
          sawClass = true;
          const { stripped } = lineEnds(text, j);
          let p = skipBlanks(text, j, stripped);
          if (text[p] === '[') {
            const close = bracketClose(text, p, stripped);
            if (close >= 0) p = skipBlanks(text, close + 1, stripped);
          }
          const m = /^\{([^}]*)\}/.exec(text.slice(p, stripped));
          if (m) classVerbs = CLASS_SHORTVERBS.get(m[1]!.trim()) ?? [];
          changed(j);
        }
        out.push({ k: 'cw', s: i, e: j, name });
        i = j;
        continue;
      }
      // control symbol: one character (a whole surrogate pair)
      let len = 1;
      if (d >= 0xd800 && d < 0xdc00 && i + 2 < n) len = 2;
      out.push({ k: 'cs', s: i, e: i + 1 + len, name: text.slice(i + 1, i + 1 + len) });
      i += 1 + len;
      continue;
    }
    if (c === 123) { out.push({ k: 'ob', s: i, e: i + 1 }); i++; continue; }
    if (c === 125) { out.push({ k: 'cb', s: i, e: i + 1 }); i++; continue; }
    if (c === 91) { out.push({ k: 'obk', s: i, e: i + 1 }); i++; continue; }
    if (c === 93) { out.push({ k: 'cbk', s: i, e: i + 1 }); i++; continue; }
    if (c === 36) { out.push({ k: 'dol', s: i, e: i + 1 }); i++; continue; }
    if (c === 94 && text.charCodeAt(i + 1) === 94) {
      out.push({ k: 'hat', s: i, e: i + 2 });
      i += 2;
      continue;
    }
    if (shortVerbs.size > 0 && shortVerbs.has(text[i]!)) {
      const { stripped, end } = lineEnds(text, i);
      const close = text.indexOf(text[i]!, i + 1);
      if (close < 0 || close >= stripped) {
        out.push({ k: 'verb', s: i, e: end, bad: true });
        i = end;
      } else {
        out.push({ k: 'verb', s: i, e: close + 1 });
        i = close + 1;
      }
      continue;
    }
    // a run of ordinary characters
    let j = i + 1;
    if (c !== 94) {
      while (j < n) {
        const x = text.charCodeAt(j);
        if (x === 10 || x === 32 || x === 9 || x === 37 || x === 92 || x === 123 || x === 125 ||
            x === 91 || x === 93 || x === 36 || x === 94) break;
        if (shortVerbs.size > 0 && shortVerbs.has(text[j]!)) break;
        j++;
      }
    }
    out.push({ k: 'tx', s: i, e: j });
    i = j;
  }
  return { lexemes: out, changes };
}
