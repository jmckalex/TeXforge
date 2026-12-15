// The token-equivalence oracle (docs/09-editor.md §5): a small model of TeX's reader
// (TeX: The Program, §§343–356) with LaTeX's default category codes. Two texts are
// equivalent when their token lists are equal. Every wrap operation is tested against it.
//
// Modelled, because they decide whether a change of white space changes the document:
// - lines end at LF, CR or CRLF; trailing spaces (not tabs) are removed; the end-of-line
//   character is appended and read as a space (state M), \par (state N) or nothing (S);
// - states N, M, S; spaces skipped in N and S; control words absorb following spaces;
// - `%` comments; ^^ notation; ignored (NUL) and invalid (DEL) characters;
// - \makeatletter / \makeatother (the category of @);
// - inline verbatim (\verb, \lstinline, \mintinline, \mint, \url, \path, \nolinkurl, the
//   first argument of \href) and short verbatim characters (\MakeShortVerb and friends,
//   and the classes that declare them): compared as bytes;
// - \obeylines and \obeyspaces, until the group that issued them ends: line ends, or
//   spaces, become active characters that are compared one by one;
// - protected regions, compared as bytes: the preamble, everything after \end{document},
//   `% texforge: off` … `% texforge: on`, verbatim-like environments (to the literal
//   \end{name}), and layout environments, \[…\] and $$…$$ (their contents; the
//   indentation of a closing line that begins with the closing command is not included).
//
// The rules for regions, shared with the scanner (docs/09-editor.md §3.1), are:
// R1 preamble mode runs from \documentclass (or \documentstyle) to \begin{document};
//    in it no mathematics, display or layout region is tracked;
// R2 a verbatim-like environment is raw to its literal \end{name}, wherever it begins;
// R3 a layout environment opens a region when no layout or display region is open, and
//    closes at its matching \end (same-name nesting counted);
// R4 \[ opens a display region when no region is open and not in mathematics; \] closes;
// R5 $ outside mathematics opens inline mathematics, or $$ display mathematics (a region
//    if no other is open); $ closes inline, $$ closes display;
// R6 \( and \) open and close inline mathematics;
// R7 a brace group opened right after a text command (\text, \mbox, …) in mathematics is
//    text, and mathematics resumes when it closes;
// R8 a blank line outside regions (an end of line read as \par: not under \obeylines), and
//    \begin{document}, end mathematics for good: no group closed later resumes it;
// R9 \end{document} ends the document: the rest is raw.
//
// Not modelled: \catcode assignments and other changes of category codes. The scanner
// refuses files that make them (scan.ts), so the model is never asked about them.

import { INLINE_VERBATIM, SHORTVERB_ON, SHORTVERB_OFF, CLASS_SHORTVERBS, TEXT_IN_MATH_COMMANDS } from './tables.ts';

export interface OracleOptions {
  /** Environments read to their literal `\end{name}` and compared as bytes. */
  isVerbatimEnv: (name: string) => boolean;
  /** Environments whose contents are compared as bytes (nesting-aware). */
  isLayoutEnv: (name: string) => boolean;
}

const OFF_RE = /^[ \t]*%+[ \t]*texforge:[ \t]*off[ \t]*$/i;
const ON_RE = /^[ \t]*%+[ \t]*texforge:[ \t]*on[ \t]*$/i;

interface Line {
  start: number; // offset of the line in the text
  buf: string; // content with trailing spaces removed (no terminator)
  contentEnd: number; // offset just after the content including trailing spaces
}

function splitLines(text: string): Line[] {
  const lines: Line[] = [];
  let i = 0;
  const n = text.length;
  while (i < n) {
    let j = i;
    while (j < n) {
      const c = text.charCodeAt(j);
      if (c === 10 || c === 13) break;
      j++;
    }
    let k = j;
    while (k > i && text.charCodeAt(k - 1) === 32) k--;
    lines.push({ start: i, buf: text.slice(i, k), contentEnd: j });
    if (j >= n) { i = n; break; }
    if (text.charCodeAt(j) === 13 && text.charCodeAt(j + 1) === 10) i = j + 2;
    else i = j + 1;
  }
  return lines;
}

const isLetter = (c: string): boolean => (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z');
const isHex = (c: string | undefined): boolean => c !== undefined && /^[0-9a-f]$/.test(c);

type Mode = 0 | 1 | 2 | 3 | 4; // none, $ inline, \( inline, $$ display, \[ display

interface Group {
  kind: 'brace' | 'semi' | 'env';
  obeyLines: boolean;
  obeySpaces: boolean;
  math: Mode;
  /** Opened by a text command inside mathematics: mathematics resumes when it closes. */
  textMath: boolean;
}

/** The token list of `text` under the model above. */
/** Index of the `]` closing the optional argument opened at `p`, braces nesting; -1 if none. */
function optionalEnd(buf: string, p: number): number {
  let depth = 0;
  for (let i = p + 1; i < buf.length; i++) {
    const c = buf[i];
    if (c === '\\') i++;
    else if (c === '{') depth++;
    else if (c === '}') {
      if (depth === 0) return -1;
      depth--;
    } else if (c === ']' && depth === 0) return i;
  }
  return -1;
}

export function texTokens(text: string, opts: OracleOptions): string[] {
  const out: string[] = [];
  const lines = splitLines(text);
  let atLetter = false;
  const shortVerbs = new Set<string>();
  let pendingClassVerbs: readonly string[] = [];
  let obeyLines = false;
  let obeySpaces = false;
  let math: Mode = 0;
  const groups: Group[] = [];
  let inDocument = false;
  let sawDocumentClass = false;
  let preambleMode = false;
  // protected regions in progress
  let offStart = -1;
  let layout = null as { name: string; depth: number; start: number } | null;
  let display = null as { kind: '[' | '$'; start: number } | null;

  const cat = (c: string): number => {
    switch (c) {
      case '\\': return 0;
      case '{': return 1;
      case '}': return 2;
      case '$': return 3;
      case '&': return 4;
      case '\r': return 5;
      case '#': return 6;
      case '^': return 7;
      case '_': return 8;
      case '\0': return 9;
      case ' ': case '\t': return 10;
      case '~': case '\f': return 13;
      case '%': return 14;
      case '\x7f': return 15;
      case '@': return atLetter ? 11 : 12;
    }
    return isLetter(c) ? 11 : 12;
  };

  let li = 0;
  let loc = 0;
  let state: 'N' | 'M' | 'S' = 'N';
  let stopped = false;

  const lineOf = (offset: number): number => {
    let lo = 0;
    let hi = lines.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (lines[mid]!.start <= offset) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  };
  /** Where a closing command at text offset `at` ends a region: its line start if only blanks precede it. */
  const regionEnd = (at: number): number => {
    const l = lines[lineOf(at)]!;
    return /^[ \t]*$/.test(text.slice(l.start, at)) ? l.start : at;
  };
  const jumpTo = (offset: number): void => {
    li = lineOf(offset);
    loc = offset - lines[li]!.start;
  };

  /** Character at `pos` of the current line, the end-of-line character at `limit`. */
  const charAt = (buf: string, pos: number): string => {
    if (pos === buf.length) return '\r';
    if (pos > buf.length) return '';
    const c = buf.charCodeAt(pos);
    if (c >= 0xd800 && c < 0xdc00 && pos + 1 < buf.length) return buf.slice(pos, pos + 2);
    return buf[pos]!;
  };

  /** Read `{…}` at `pos` (no line ends), returning the position after `}`, or -1. */
  const braced = (buf: string, pos: number): number => {
    if (buf[pos] !== '{') return -1;
    let depth = 0;
    for (let i = pos; i < buf.length; i++) {
      const c = buf[i];
      if (c === '{') depth++;
      else if (c === '}') { depth--; if (depth === 0) return i + 1; }
    }
    return -1;
  };
  const skipSpaces = (buf: string, pos: number): number => {
    while (pos < buf.length && (buf[pos] === ' ' || buf[pos] === '\t')) pos++;
    return pos;
  };

  /** An environment name after \begin or \end at `pos` (spaces and one line end allowed before `{`). */
  const envArg = (pos: number): { name: string; endLine: number; endLoc: number } | null => {
    let l = li;
    let buf = lines[l]!.buf;
    let p = skipSpaces(buf, pos);
    if (p >= buf.length && l + 1 < lines.length) {
      l++;
      buf = lines[l]!.buf;
      p = skipSpaces(buf, 0);
    }
    if (buf[p] !== '{') return null;
    const close = buf.indexOf('}', p + 1);
    if (close < 0) return null;
    const name = buf.slice(p + 1, close);
    if (/[{\\%]/.test(name) || name === '') return null;
    return { name, endLine: l, endLoc: close + 1 };
  };

  const pushGroup = (kind: Group['kind'], textMath = false): void => {
    groups.push({ kind, obeyLines, obeySpaces, math, textMath });
  };
  const popGroup = (kind: Group['kind']): void => {
    // \end pops to the nearest environment group; } and \endgroup pop one group
    let g: Group | undefined;
    if (kind === 'env') {
      while (groups.length > 0) {
        g = groups.pop()!;
        if (g.kind === 'env') break;
      }
    } else g = groups.pop();
    if (g) {
      obeyLines = g.obeyLines;
      obeySpaces = g.obeySpaces;
      if (g.textMath) math = g.math;
    }
  };
  let lastControlWord = '';
  /** R8: mathematics ends, and no text group opened in it brings it back when it closes. */
  const endMath = (): void => {
    math = 0;
    for (const g of groups) g.textMath = false;
  };

  /** Handle a control word just read (the backslash at `csStart`); return true if it emitted itself. */
  const controlWord = (name: string, csStart: number, after: number): boolean => {
    const line = lines[li]!;
    const buf = line.buf;
    const iv = INLINE_VERBATIM.get(name);
    if (iv) {
      let p = after;
      if (iv.star && buf[p] === '*') p++;
      if (name !== 'verb') p = skipSpaces(buf, p);
      if (iv.opt && buf[p] === '[') {
        const close = optionalEnd(buf, p);
        if (close >= 0) p = skipSpaces(buf, close + 1);
      }
      let ok = true;
      for (let k = 0; k < iv.pre && ok; k++) {
        const e = braced(buf, p);
        if (e < 0) ok = false;
        else p = skipSpaces(buf, e);
      }
      let end = -1;
      if (ok && p < buf.length) {
        if (buf[p] === '{' && iv.arg !== 'delim') end = braced(buf, p);
        else {
          const d = buf[p]!;
          const close = buf.indexOf(d, p + 1);
          if (close >= 0 && !(iv.arg !== 'delim' && (d === ' ' || d === '\t'))) end = close + 1;
        }
      }
      if (end < 0) {
        // unterminated: the rest of the line, its end included
        out.push('V!' + buf.slice(csStart));
        loc = buf.length + 1;
        state = 'N';
        return true;
      }
      out.push('V:' + buf.slice(csStart, end));
      loc = end;
      state = 'M';
      return true;
    }
    if (SHORTVERB_ON.has(name) || SHORTVERB_OFF.has(name)) {
      let p = skipSpaces(buf, after);
      if (buf[p] === '*') p++;
      if (buf[p] === '[') {
        const close = optionalEnd(buf, p);
        if (close >= 0) p = close + 1;
      }
      let ch = '';
      let end = p;
      const m = /^\{\\(.)\}|^\\(.)|^\{(.)\}|^([^\s{\\])/u.exec(buf.slice(p));
      if (m && !/^[{}#\\%\s]$/.test(m[1] ?? m[2] ?? m[3] ?? m[4] ?? '')) {
        ch = m[1] ?? m[2] ?? m[3] ?? m[4] ?? '';
        end = p + m[0].length;
      }
      out.push('\\' + name);
      if (ch !== '') {
        out.push('D:' + buf.slice(after, end));
        if (SHORTVERB_ON.has(name)) shortVerbs.add(ch);
        else shortVerbs.delete(ch);
        loc = end;
        state = 'M';
      } else {
        loc = after;
        state = 'S';
      }
      return true;
    }
    switch (name) {
      case 'makeatletter': atLetter = true; break;
      case 'makeatother': atLetter = false; break;
      case 'obeylines': case 'obeycr': obeyLines = true; break;
      case 'restorecr': obeyLines = false; break;
      case 'obeyspaces': obeySpaces = true; break;
      case 'obeywhitespace': obeyLines = true; obeySpaces = true; break;
      case 'begingroup': case 'bgroup': pushGroup('semi'); break;
      case 'endgroup': case 'egroup': popGroup('semi'); break;
      case 'documentclass': case 'documentstyle': {
        if (!inDocument && !sawDocumentClass) {
          sawDocumentClass = true;
          preambleMode = true;
          let p = skipSpaces(buf, after);
          if (buf[p] === '[') {
            const close = optionalEnd(buf, p);
            if (close >= 0) p = skipSpaces(buf, close + 1);
          }
          const m = /^\{([^}]*)\}/.exec(buf.slice(p));
          if (m) pendingClassVerbs = CLASS_SHORTVERBS.get(m[1]!.trim()) ?? [];
        }
        break;
      }
      case 'begin': case 'end': {
        const arg = envArg(after);
        if (!arg) break;
        // emit the command and its argument as the reader would
        out.push('\\' + name, '1:{');
        for (const c of arg.name) out.push(c === ' ' ? ' ' : `${cat(c)}:${c}`);
        out.push('2:}');
        const argLine = lines[arg.endLine]!;
        const argEndOffset = argLine.start + arg.endLoc;
        li = arg.endLine;
        loc = arg.endLoc;
        state = 'M';
        const env = arg.name;
        if (name === 'begin') {
          if (env === 'document' && !inDocument && layout === null && display === null) {
            inDocument = true;
            preambleMode = false;
            endMath();
            out.push('R:' + text.slice(0, argLine.contentEnd));
            for (const c of pendingClassVerbs) shortVerbs.add(c);
            pushGroup('env');
            return true;
          }
          if (opts.isVerbatimEnv(env)) {
            const endTag = `\\end{${env}}`;
            const at = text.indexOf(endTag, argEndOffset);
            if (at < 0) {
              out.push('R:' + text.slice(argEndOffset));
              stopped = true;
              return true;
            }
            out.push('R:' + text.slice(argEndOffset, at + endTag.length));
            jumpTo(at + endTag.length);
            state = 'M';
            return true;
          }
          if (layout !== null && layout.name === env) layout.depth++;
          else if (layout === null && display === null && !preambleMode && opts.isLayoutEnv(env)) {
            layout = { name: env, depth: 0, start: argEndOffset };
          }
          pushGroup('env');
        } else {
          if (env === 'document' && inDocument && layout === null && display === null) {
            out.push('R:' + text.slice(argEndOffset));
            stopped = true;
            return true;
          }
          if (layout !== null && layout.name === env) {
            if (layout.depth === 0) {
              out.push('R:' + text.slice(layout.start, regionEnd(csStart + line.start)));
              layout = null;
            } else layout.depth--;
          }
          popGroup('env');
        }
        return true;
      }
    }
    return false;
  };

  while (!stopped && li < lines.length) {
    const line = lines[li]!;
    const buf = line.buf;
    if (loc === 0 && state === 'N') {
      const raw = text.slice(line.start, line.contentEnd);
      if (offStart < 0 && OFF_RE.test(raw)) offStart = line.start;
      else if (offStart >= 0 && ON_RE.test(raw)) {
        out.push('R:' + text.slice(offStart, line.contentEnd));
        offStart = -1;
      }
    }
    if (loc > buf.length) {
      li++;
      loc = 0;
      state = 'N';
      continue;
    }
    let ch = charAt(buf, loc);
    let width = ch.length;
    let c = cat(ch);
    // ^^ notation (§352): the second ^ must come before the end-of-line character, and
    // the character after it may be that character itself
    if (c === 7 && loc + 1 < buf.length && buf[loc + 1] === ch) {
      const a = charAt(buf, loc + 2);
      const b = charAt(buf, loc + 3);
      if (isHex(a) && isHex(b)) {
        ch = String.fromCharCode(parseInt(a + b, 16));
        width = 4;
        c = cat(ch);
      } else if (a.length === 1 && a.charCodeAt(0) < 128) {
        const code = a.charCodeAt(0);
        ch = String.fromCharCode(code < 64 ? code + 64 : code - 64);
        width = 3;
        c = cat(ch);
      }
    }
    if (loc === buf.length) {
      // the end-of-line character
      if (obeyLines) { out.push('A:\r'); }
      else if (state === 'N') {
        out.push('\\par');
        if (layout === null && display === null) endMath();
      } else if (state === 'M') out.push(' ');
      li++;
      loc = 0;
      state = 'N';
      continue;
    }
    if (shortVerbs.has(ch) && width === ch.length) {
      const close = buf.indexOf(ch, loc + ch.length);
      if (close < 0) {
        out.push('V:' + text.slice(line.start + loc, line.contentEnd));
        li++;
        loc = 0;
        state = 'N';
        continue;
      }
      out.push('V:' + buf.slice(loc, close + ch.length));
      loc = close + ch.length;
      state = 'M';
      continue;
    }
    switch (c) {
      case 0: {
        const csStart = loc;
        let p = loc + width;
        const next = charAt(buf, p);
        if (next !== '' && next !== '\r' && cat(next) === 11) {
          let q = p;
          while (q < buf.length && cat(buf[q]!) === 11) q++;
          const name = buf.slice(p, q);
          loc = q;
          state = 'S';
          if (!controlWord(name, csStart, q)) out.push('\\' + name);
          lastControlWord = name;
          continue;
        }
        // control symbol
        const sym = next === '' ? '\r' : next;
        out.push('\\' + sym);
        lastControlWord = '';
        p += next === '' ? 1 : next.length;
        loc = p;
        state = cat(sym) === 10 ? 'S' : 'M';
        if (sym === '\r') { li++; loc = 0; state = 'N'; continue; }
        if (!preambleMode) {
          if (sym === '[' && layout === null && display === null && math === 0) {
            display = { kind: '[', start: line.start + p };
            math = 4;
          } else if (sym === ']' && display !== null && display.kind === '[') {
            out.push('R:' + text.slice(display.start, regionEnd(line.start + csStart)));
            display = null;
            math = 0;
          } else if (sym === '(' && math === 0) math = 2;
          else if (sym === ')' && math === 2) math = 0;
        }
        continue;
      }
      case 5:
        // ^^M or similar inside a line: end of line, rest dropped
        if (state === 'N') out.push('\\par');
        else if (state === 'M') out.push(' ');
        li++;
        loc = 0;
        state = 'N';
        continue;
      case 9:
        loc += width;
        continue;
      case 10:
        if (ch === ' ' && obeySpaces) {
          out.push('A: ');
          state = 'M';
        } else if (state === 'M') {
          out.push(' ');
          state = 'S';
        }
        loc += width;
        continue;
      case 14:
        li++;
        loc = 0;
        state = 'N';
        continue;
      case 15:
        out.push('X:' + ch);
        loc += width;
        continue;
      case 1: {
        out.push('1:' + ch);
        const textMath = math !== 0 && !preambleMode && TEXT_IN_MATH_COMMANDS.has(lastControlWord);
        pushGroup('brace', textMath);
        if (textMath) math = 0;
        lastControlWord = '';
        loc += width;
        state = 'M';
        continue;
      }
      case 2:
        out.push('2:' + ch);
        popGroup('brace');
        lastControlWord = '';
        loc += width;
        state = 'M';
        continue;
      case 3: {
        out.push('3:' + ch);
        const start = loc;
        loc += width;
        state = 'M';
        lastControlWord = '';
        const doubled = charAt(buf, loc) === '$';
        if (preambleMode) continue;
        if (math === 0) {
          if (doubled) {
            out.push('3:$');
            loc += 1;
            if (layout === null && display === null) display = { kind: '$', start: line.start + loc };
            math = 3;
          } else math = 1;
        } else if (math === 1) math = 0;
        else if (math === 3 && doubled) {
          out.push('3:$');
          loc += 1;
          if (display !== null && display.kind === '$') {
            out.push('R:' + text.slice(display.start, regionEnd(line.start + start)));
            display = null;
          }
          math = 0;
        }
        continue;
      }
      default:
        out.push(`${c}:${ch}`);
        lastControlWord = '';
        loc += width;
        state = 'M';
        continue;
    }
  }
  const openLayout = layout as { start: number } | null;
  const openDisplay = display as { start: number } | null;
  if (offStart >= 0) out.push('R:' + text.slice(offStart));
  if (openLayout !== null) out.push('R:' + text.slice(openLayout.start));
  if (openDisplay !== null) out.push('R:' + text.slice(openDisplay.start));
  return out;
}

export interface Difference {
  index: number;
  before: string | undefined;
  after: string | undefined;
  /** A few tokens around the difference, for messages. */
  context: string;
}

/** The first difference between two token lists, or null if they are equal. */
export function firstDifference(a: readonly string[], b: readonly string[]): Difference | null {
  const n = Math.max(a.length, b.length);
  for (let i = 0; i < n; i++) {
    if (a[i] !== b[i]) {
      const show = (t: readonly string[]): string =>
        t.slice(Math.max(0, i - 6), i + 6).map((x) => JSON.stringify(x)).join(' ');
      return { index: i, before: a[i], after: b[i], context: `before: ${show(a)}\n after: ${show(b)}` };
    }
  }
  return null;
}
