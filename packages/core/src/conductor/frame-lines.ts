/**
 * Errors in a beamer frame, placed at their real line (docs/22 §8 "Context menus, gutter mark and
 * beamer lines, as built").
 *
 * beamer reads a frame's body before typesetting it, once per slide:
 * - a frame that is not `fragile` is read as a macro's argument, so TeX has finished reading the
 *   file up to `\end{frame}` when the body is typeset, and every error in it reports the
 *   `\end{frame}` line. Where it really is can only be read from what TeX shows with the error:
 *   the context levels (the text of the body read up to the error, when TeX shows that level: the
 *   top level, or every level with `\errorcontextlines` raised, as the picture session does) and the
 *   names the message gives (a key, a shape, a function, a control sequence). `placeInFrame`
 *   finds that text in the frame's body, by TeX tokens (TeX prints `\draw [red]` for `\draw[red]`).
 * - a `fragile` frame's body is written line by line to `<jobname>.vrb` and typeset from there, so
 *   its errors report lines of that file. Line k of it is a line of the frame (`vrbSourceLine`):
 *   beamer writes the frame's title first when it is given in braces on the `\begin{frame}` line
 *   (as `\frametitle{…}`), then what follows the options on that line if anything, then the body's
 *   lines as they are. The context's line (`l.k`) is checked against the source line.
 *
 * No Node APIs.
 */

import type { ContextLevel, Diagnostic } from '@texforge/protocol';
import { foundBlock, picturesIn } from '@texforge/tikz';

/** A beamer frame of a file's text, outside comments. */
export interface FrameSpan {
  /** Offsets: `\begin{frame}`, the start of the line after its line, `\end{frame}`. */
  from: number;
  bodyFrom: number;
  endAt: number;
  /** 1-based lines of `\begin{frame}` and `\end{frame}`. */
  beginLine: number;
  endLine: number;
  fragile: boolean;
  /**
   * How many lines of the `.vrb` file come from the `\begin{frame}` line (a fragile frame): one for
   * a title in braces (written as `\frametitle{…}`), one for text after the options and title.
   */
  vrbHead: number;
}

const isLetter = (c: string | undefined): boolean => c !== undefined && /[A-Za-z@]/.test(c);

/** After the group opening at i (`{`, `[` or `<`): braces nest inside all; -1 if it does not close on the line or the next. */
function groupEnd(s: string, i: number): number {
  const close = s[i] === '{' ? '}' : s[i] === '[' ? ']' : '>';
  let depth = 0;
  let lines = 0;
  for (let j = i; j < s.length; j++) {
    const c = s[j]!;
    if (c === '\\') j++;
    else if (c === '\n' && ++lines > 3) return -1;
    else if (c === '{' && close !== '}') {
      const g = groupEnd(s, j);
      if (g < 0) return -1;
      j = g - 1;
    } else if (c === s[i] && close === '}') depth++;
    else if (c === close && (close !== '}' || --depth === 0)) return j + 1;
  }
  return -1;
}

/** Spaces and tabs from i, and one line end not followed by an empty line (TeX's space between arguments). */
function skipSpace(s: string, i: number, newline: boolean): number {
  let j = i;
  while (s[j] === ' ' || s[j] === '\t') j++;
  if (newline && s[j] === '\n') {
    let k = j + 1;
    while (s[k] === ' ' || s[k] === '\t') k++;
    if (s[k] !== '\n') return k;
  }
  return j;
}

/** The beamer frames of a text, in order. */
export function framesIn(s: string): FrameSpan[] {
  const out: FrameSpan[] = [];
  let line = 1;
  let open: { from: number; line: number; bodyFrom: number; fragile: boolean; vrbHead: number } | null = null;
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!;
    if (c === '\n') line++;
    else if (c === '%') {
      while (i + 1 < s.length && s[i + 1] !== '\n') i++;
    } else if (c === '\\') {
      if (s.startsWith('\\begin{frame}', i) && !open) {
        // <overlay>, [<default overlay>], [options], {title}, {subtitle}: on the \begin line (or the next)
        let j = i + '\\begin{frame}'.length;
        let fragile = false;
        for (;;) {
          const k = skipSpace(s, j, false);
          if (s[k] !== '<' && s[k] !== '[') break;
          const g = groupEnd(s, k);
          if (g < 0) break;
          if (s[k] === '[' && /\bfragile\b(?!\s*=\s*false)/.test(s.slice(k, g))) fragile = true;
          j = g;
        }
        let titles = 0;
        for (;;) {
          const k = skipSpace(s, j, false);
          if (s[k] !== '{' || titles === 2) break;
          const g = groupEnd(s, k);
          if (g < 0) break;
          titles++;
          j = g;
        }
        const eol = s.indexOf('\n', j);
        const rest = s.slice(j, eol < 0 ? s.length : eol);
        const vrbHead = (titles === 1 ? 1 : 0) + (rest.trim() !== '' && !rest.trimStart().startsWith('%') ? 1 : 0);
        open = { from: i, line, bodyFrom: eol < 0 ? s.length : eol + 1, fragile, vrbHead };
        i += '\\begin{frame}'.length - 1;
      } else if (s.startsWith('\\end{frame}', i) && open) {
        out.push({ from: open.from, bodyFrom: open.bodyFrom, endAt: i, beginLine: open.line, endLine: line, fragile: open.fragile, vrbHead: open.vrbHead });
        open = null;
        i += '\\end{frame}'.length - 1;
      } else i++;
    }
  }
  return out;
}

/** The frame whose `\end{frame}` is on `line`, or undefined. */
export function frameEndingOn(frames: readonly FrameSpan[], line: number): FrameSpan | undefined {
  return frames.find((f) => f.endLine === line);
}

/** The frame holding offset `at`, or undefined. */
export function frameAt(frames: readonly FrameSpan[], at: number): FrameSpan | undefined {
  return frames.find((f) => f.from <= at && at < f.endAt);
}

// ---------------------------------------------------------------- TeX tokens

interface Token {
  t: string;
  at: number;
  end: number;
}

/**
 * TeX's tokens of a text, roughly as TeX prints a token list: control sequences, then each other
 * character; spaces and line ends dropped (TeX prints a space after a control word, and one for a
 * run of spaces), comments dropped when `comments` (source text, not printed text).
 */
function tokens(s: string, from = 0, to = s.length, comments = true): Token[] {
  const out: Token[] = [];
  for (let i = from; i < to; i++) {
    const c = s[i]!;
    if (c === ' ' || c === '\t' || c === '\n' || c === '\r') continue;
    if (c === '%' && comments) {
      while (i + 1 < to && s[i + 1] !== '\n') i++;
      continue;
    }
    if (c === '\\' && i + 1 < to) {
      let j = i + 1;
      if (isLetter(s[j])) while (j < to && isLetter(s[j])) j++;
      else j++;
      out.push({ t: s.slice(i, j), at: i, end: j });
      i = j - 1;
      continue;
    }
    out.push({ t: c, at: i, end: i + 1 });
  }
  return out;
}

/** A context level's printed text as tokens, without TeX's cut marks and the partial word they leave. */
function printed(text: string, cut: 'start' | 'end'): string[] {
  let s = text;
  let partial = false;
  if (cut === 'start' && s.startsWith('...')) {
    s = s.slice(3);
    partial = true;
  }
  if (cut === 'end' && s.endsWith('...')) {
    s = s.slice(0, -3);
    partial = true;
  }
  const t = tokens(s, 0, s.length, false).map((x) => x.t);
  if (partial) {
    // the cut may leave the tail (or head) of a word, or of a control word without its backslash
    if (cut === 'start') while (t.length > 0 && isLetter(t[0]![0]) && t[0]!.length === 1) t.shift();
    else while (t.length > 0 && isLetter(t.at(-1)![0]) && t.at(-1)!.length === 1) t.pop();
  }
  return t;
}

/**
 * Where `before` ends (and `after` follows) among `body`'s tokens: the offset after the last token
 * of the longest tail of `before` found (its first tokens may be the macro's that holds the body,
 * such as `\begin {beamer@frameslide}`), the place whose following tokens match most of `after`;
 * `score`, the tokens matched.
 */
function locate(body: Token[], before: string[], after: string[]): { at: number; score: number } | null {
  const a = after.slice(0, 12);
  for (let len = Math.min(24, before.length); len >= 1; len--) {
    const b = before.slice(-len);
    let best: { at: number; score: number } | null = null;
    for (let i = b.length - 1; i < body.length; i++) {
      let k = 0;
      while (k < b.length && body[i - k]!.t === b[b.length - 1 - k]) k++;
      if (k < b.length) continue;
      let m = 0;
      while (m < a.length && body[i + 1 + m]?.t === a[m]) m++;
      if (!best || k + m > best.score) best = { at: body[i]!.end, score: k + m };
    }
    if (best) return best;
  }
  return null;
}

/** Control sequences too common to stand for a place. */
const COMMON = new Set(['\\begin', '\\end', '\\par', '\\relax', '\\item', '\\fi', '\\else', '\\hbox', '\\vbox', '\\endgroup', '\\begingroup']);

/**
 * Names a message gives, to look for in the body: a quoted name (`zz', '/tikz/nokey', and a key's
 * last part), and a control sequence the message begins with after its "Package … Error:" (with
 * its first argument: `\bar`, `\begin{itemize}`).
 */
function messageNeedles(message: string): string[][] {
  const first = message.split('\n')[0] ?? '';
  const out: string[] = [];
  for (const m of first.matchAll(/`([^'`]{1,80})'|'([^']{1,80})'/g)) {
    const q = (m[1] ?? m[2])!;
    out.push(q);
    // a key of pgfkeys: its last part, as written in an option
    if (q.startsWith('/') && q.includes('/', 1)) out.push(q.slice(q.lastIndexOf('/') + 1));
  }
  const lead = /^(?:(?:Package|Class) \S+ Error: |LaTeX Error: )?(\\[A-Za-z@]+)(\{[^{}\n]{1,60}\})?/.exec(first);
  if (lead && (!COMMON.has(lead[1]!) || lead[2])) out.push(lead[1]! + (lead[2] ?? ''));
  return out.filter((n) => n.trim() !== '').map((n) => tokens(n, 0, n.length, false).map((x) => x.t));
}

/** The first place of `needle` among `body`'s tokens, as a whole: not inside a longer word. */
function find(body: Token[], needle: string[]): number | null {
  if (needle.length === 0) return null;
  const word = (t: string | undefined): boolean => t !== undefined && t.length === 1 && isLetter(t);
  for (let i = 0; i + needle.length <= body.length; i++) {
    let k = 0;
    while (k < needle.length && body[i + k]!.t === needle[k]) k++;
    if (k < needle.length) continue;
    if (word(needle[0]) && word(body[i - 1]?.t)) continue;
    if (word(needle.at(-1)) && word(body[i + needle.length]?.t)) continue;
    return body[i + needle.length - 1]!.end;
  }
  return null;
}

/**
 * Where in a frame's body (`text`'s `frame`, one that is not fragile) an error is: the offset just
 * after the text TeX had read when it stopped, from the context level that shows the body (the most
 * tokens found in it, at least four), else from the top level's last control sequence or a name
 * the message gives; null when none is found.
 */
export function placeInFrame(text: string, frame: FrameSpan, d: { message: string; context?: readonly ContextLevel[] }): number | null {
  const body = tokens(text, frame.bodyFrom, frame.endAt);
  const levels = (d.context ?? []).filter((c) => !/^l\.\d+$/.test(c.where) && c.where !== '...');
  let best: { at: number; score: number } | null = null;
  for (const c of levels) {
    const before = printed(c.before, 'start');
    if (before.length === 0) continue;
    const found = locate(body, before, printed(c.after, 'end'));
    if (found && (!best || found.score > best.score)) best = found;
  }
  if (best && best.score >= 4) return best.at;
  // a name: an undefined control sequence (the top level's last, `<recently read> \foo`), the message's
  const top = levels[0] ? printed(levels[0].before, 'start') : [];
  const cs = /^Undefined control sequence/.test(d.message) ? top.at(-1) : undefined;
  const needles = [...(cs && cs.startsWith('\\') && cs.length > 1 && !COMMON.has(cs) ? [[cs]] : []), ...messageNeedles(d.message)];
  for (const n of needles) {
    const at = find(body, n);
    if (at !== null) return at;
  }
  return null;
}

/** The text of the file's line TeX showed with an error (its `l.N` level), without the cut marks; null if it showed none. */
export function contextLineText(context: readonly ContextLevel[] | undefined): string | null {
  const l = context?.find((c) => /^l\.\d+$/.test(c.where));
  if (!l) return null;
  return l.before.replace(/^\.\.\./, '') + l.after.replace(/\.\.\.$/, '');
}

/** 1-based line `n` of a text, or null. */
function lineText(s: string, n: number): string | null {
  let at = 0;
  for (let k = 1; k < n; k++) {
    const nl = s.indexOf('\n', at);
    if (nl < 0) return null;
    at = nl + 1;
  }
  const nl = s.indexOf('\n', at);
  return s.slice(at, nl < 0 ? s.length : nl);
}

/**
 * The source line of line `k` of the `.vrb` file beamer wrote for a fragile frame (see above): the
 * `\begin{frame}` line for the lines its title and its rest became, else the body's line. With
 * `shown` (the line's text as TeX showed it), the line is checked: a line whose text does not hold
 * it gives null.
 */
export function vrbSourceLine(text: string, frame: FrameSpan, k: number, shown?: string | null): number | null {
  if (!frame.fragile || k < 1) return null;
  const line = k <= frame.vrbHead ? frame.beginLine : frame.beginLine + k - frame.vrbHead;
  if (line >= frame.endLine) return null;
  // the title's line is written as \frametitle{…}: its braces are on the \begin{frame} line
  const want = (shown ?? '').trim().replace(k <= frame.vrbHead ? /^\\frametitle\s*/ : /^$/, '').replace(/\s+/g, ' ');
  if (want !== '') {
    const src = lineText(text, line);
    if (src === null || !src.replace(/\s+/g, ' ').includes(want)) return null;
  }
  return line;
}

/** The line of offset `at` (1-based). */
export function lineOf(s: string, at: number): number {
  let n = 1;
  for (let i = 0; i < at && i < s.length; i++) if (s.charCodeAt(i) === 10) n++;
  return n;
}

/** The first line of the frame's first picture Edit Picture can open, or null. */
export function firstPictureLine(text: string, frame: FrameSpan): number | null {
  const p = picturesIn(text).find((x) => x.from >= frame.from && x.to <= frame.endAt && !foundBlock(x, { inline: true, diagram: true }));
  return p ? p.line : null;
}

/** A `.vrb` file of beamer's for a job (`main.vrb`, or `main.3.vrb` for a frame `\againframe` names). */
export const isVrbOf = (file: string, jobname: string): boolean => file === `${jobname}.vrb` || new RegExp(`^${jobname.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\.\\d+\\.vrb$`).test(file);

/** What `placeFrameDiagnostic` needs of the session: the texts of project files, and those the run read. */
export interface FrameSources {
  jobname: string;
  /** A project file's text as the run read it, or null. */
  text(file: string): string | null;
  /** The project's TeX files the run read, in the order it opened them (where a `.vrb`'s frame is looked for). */
  files(): readonly string[];
  /** The version of a project file the run read (Diagnostic.version). */
  versionOf(file: string): number | undefined;
}

/** A note on a diagnostic placed here, for its help. */
const note = (d: Diagnostic, words: string): string => (d.help ? `${d.help}\n\n${words}` : words);

/**
 * A diagnostic of the paper's session reported at a beamer frame's end or in a fragile frame's
 * `.vrb` file, placed at its line in the frame's source (with a note in its help saying where TeX
 * put it); any other diagnostic as it is. Not found in a frame that is not fragile: at the frame's
 * first picture with a note, or where TeX put it with a note when the frame has none.
 */
export function placeFrameDiagnostic(d: Diagnostic, src: FrameSources): Diagnostic {
  if (!d.file || !d.line) return d;
  if (isVrbOf(d.file, src.jobname)) {
    const shown = contextLineText(d.context);
    for (const file of src.files()) {
      const text = src.text(file);
      if (text === null || !text.includes('\\begin{frame}')) continue;
      const frames = framesIn(text);
      // without the line's text to check, only a file's one fragile frame
      if (!shown && frames.filter((x) => x.fragile).length > 1) continue;
      for (const f of frames) {
        const line = vrbSourceLine(text, f, d.line, shown);
        if (line === null) continue;
        const { lineTo: _, ...rest } = d;
        const version = src.versionOf(file);
        return { ...rest, file, line, ...(version !== undefined ? { version } : {}), help: note(d, `TeX gave line ${d.line} of ${d.file}, the copy of this fragile frame beamer typesets.`) };
      }
    }
    return d;
  }
  const text = src.text(d.file);
  if (text === null || !text.includes('\\end{frame}')) return d;
  const frame = frameEndingOn(framesIn(text), d.line);
  if (!frame || frame.fragile) return d;
  const at = placeInFrame(text, frame, d);
  const { lineTo: _, ...rest } = d;
  const reported = `TeX gave line ${d.line}, the frame's \\end{frame}: beamer reads a frame before typesetting it`;
  if (at !== null) return { ...rest, line: lineOf(text, at), help: note(d, `${reported}; the line here is where the text TeX had read when it stopped is.`) };
  const picture = firstPictureLine(text, frame);
  if (picture !== null) return { ...rest, line: picture, help: note(d, `${reported}, and where in the frame the error is could not be found: it is shown at the frame's first picture.`) };
  return { ...d, help: note(d, `${reported}: the error is somewhere in the frame, lines ${frame.beginLine} to ${frame.endLine}.`) };
}
