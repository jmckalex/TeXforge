/**
 * The column step of forward search (sync/search.ts, docs/08-preview.md §6): where the cursor is
 * in its source line, as the share (0 to 1) of what the line's records hold that comes before it,
 * in the order the page's records hold it. What a footnote's argument typesets comes after the
 * rest (it is at the page's foot, after the body, with the line's records), from `\footnote`,
 * `\footnotetext`, `\thanks` and `\tablefootnote`, the argument opened on an earlier line of the
 * paragraph too. Inside a table that is not so, and the footnote's text counts for nothing (a
 * cursor in it is at its mark): in a `tabular` (`array`, `tabularx` …) LaTeX drops it, or
 * `tablefootnote` sets it after the table under the line of the table's end; a minipage's
 * footnotes (under the table, with the line's records) and a `longtable`'s (at the page's foot)
 * come after the rest. Control words, braces, environments' names and comments typeset nothing
 * and count for nothing, nor do blanks at either end of a line. Undefined without text, or for
 * a line with nothing in it.
 *
 * A macro's argument is read whole before any of it is typeset, so SyncTeX gives all of it the
 * line TeX was reading then: where the command's last argument ends (an inline todo note over
 * twenty lines has the records of its last line only). So a line's records hold the text of the
 * arguments that end on it, from the lines before too, and not the text of an argument that
 * goes on past it: a line's share counts what its records hold (`readingOf` says which line holds
 * the text at the cursor). An argument here is a group right after a control word (spaces
 * between), after an argument (`}{`), or after an optional argument (`]{`); not after the box
 * primitives and declarations that take a group typeset as it is read (`\hbox{`, `\small{`).
 *
 * No Node APIs.
 */
export function columnOf(text: Uint8Array | null, offset: number): number | undefined {
  const s = scan(text, offset);
  return s ? s.share(0) : undefined;
}

/** Where the text at the cursor is recorded (columnOf). */
export interface Reading {
  /** How many lines after the cursor's that is: 0 unless the cursor is in an argument that ends on a later line. */
  ahead: number;
  /** The cursor's share of what that line's records hold. */
  column: number | undefined;
}

/**
 * Which line's records hold the text at the cursor, and its share there: the line where the
 * argument it is in ends, or its own. Undefined when the cursor is in no such argument and its
 * line typesets nothing (a blank line, a comment, `\end{figure}`).
 */
export function readingOf(text: Uint8Array | null, offset: number): Reading | undefined {
  const s = scan(text, offset);
  if (!s) return undefined;
  const column = s.share(s.ahead);
  if (s.ahead === 0 && column === undefined) return undefined;
  return { ahead: s.ahead, column };
}

/** Whose argument a group is: none; a footnote's at the page's foot (or a minipage's), with the line's records, after the rest; a footnote's dropped, or set elsewhere under another line, nothing. */
const Note = { None: 0, Foot: 1, Lost: 2 } as const;
type Note = (typeof Note)[keyof typeof Note];

const FOOTNOTES = new Set(['footnote', 'footnotetext', 'thanks', 'tablefootnote']);
/** Alignments whose cells' footnotes LaTeX drops (a minipage around them keeps them). */
const TABULARS = new Set(['tabular', 'tabular*', 'tabularx', 'tabulary', 'array']);
/**
 * Control words whose group after them is not read as an argument: TeX's boxes (typeset as they
 * are read), declarations often written before a group, TikZ's node and matrix (the text of a
 * node is typeset as it is read).
 */
const NOT_ARGUMENT = new Set([
  'hbox', 'vbox', 'vtop', 'vcenter', 'halign', 'valign', 'noalign', 'vadjust', 'insert',
  'begingroup', 'bgroup', 'relax', 'par', 'item', 'noindent', 'indent', 'leavevmode', 'centering',
  'raggedright', 'raggedleft', 'tiny', 'scriptsize', 'footnotesize', 'small', 'normalsize', 'large',
  'Large', 'LARGE', 'huge', 'Huge', 'bf', 'it', 'em', 'rm', 'sf', 'tt', 'sc', 'sl', 'bfseries',
  'mdseries', 'itshape', 'upshape', 'slshape', 'scshape', 'rmfamily', 'sffamily', 'ttfamily',
  'normalfont', 'selectfont', 'quad', 'qquad', 'hfill', 'vfill', 'hfil', 'vfil', 'newline',
  'linebreak', 'bigskip', 'medskip', 'smallskip', 'displaystyle', 'textstyle', 'scriptstyle',
  'singlespacing', 'onehalfspacing', 'doublespacing', 'protect', 'node', 'matrix',
]);

/** How far past the cursor's line an argument is followed to its end. */
const AHEAD_BYTES = 16384;

interface Scan {
  /** Lines after the cursor's where the text at the cursor is recorded. */
  ahead: number;
  /** The cursor's share of what line `cursor's + rel` records. */
  share(rel: number): number | undefined;
}

function scan(text: Uint8Array | null, offset: number): Scan | null {
  if (!text) return null;
  const at = Math.min(Math.max(0, offset), text.length);
  let s = at;
  while (s > 0 && text[s - 1] !== 0x0a) s--;
  let e = at;
  while (e < text.length && text[e] !== 0x0a && text[e] !== 0x0d) e++;
  // Which groups the line is in: read from the paragraph's start (a blank line), at most 8 KB back.
  let from = s;
  while (from > 0 && s - from < 8192) {
    const b = from - 1; // the newline before the line starting at `from`
    let a = b;
    while (a > 0 && text[a - 1] !== 0x0a) a--;
    if (isBlank(text, a, b)) break;
    from = a;
  }
  // Past the line while an argument open there goes on (to the end of the line it ends on).
  const limit = Math.min(text.length, e + AHEAD_BYTES);
  const size = limit - from;
  const weight = new Uint8Array(size); // 0 nothing, 1 main text, 2 a footnote's (after the rest)
  const chainOf = new Int32Array(size).fill(-1); // the outermost argument a character is in
  const ends: number[] = []; // per argument chain (a command's arguments): where its last one ends
  const stack: Array<{ note: Note; chain: number }> = []; // per open group: whose argument, which chain (-1 none)
  const envs: string[] = []; // the environments open, from the paragraph's start
  let inNote = 0, inLost = 0, argDepth = 0, outer = -1, chainAtCursor = -2; // -2: the cursor not reached yet
  let prev: { kind: 'cs' | 'arg' | 'opt'; chain: number } | null = null; // what a `{` or `[` here would follow
  let optional: { chain: number; depth: number } | null = null; // an optional argument open
  const mark = (k: number, w: number) => {
    weight[k - from] = w;
    chainOf[k - from] = argDepth > 0 ? outer : -1;
  };
  const textWeight = () => (inLost > 0 ? 0 : inNote > 0 ? 2 : 1);
  let i = from;
  let pending: Note = Note.None; // a footnote command (and its optional argument) seen, its `{` not yet
  for (;;) {
    if (chainAtCursor === -2 && i >= at) chainAtCursor = argDepth > 0 ? outer : -1; // (a control word or a comment may step over it)
    if (i >= limit) break;
    if (i >= e && argDepth === 0 && (i === limit || text[i] === 0x0a)) break;
    const c = text[i]!;
    if (c === 0x25 /* % */) {
      // a comment: nothing, nor the line's end after it (`}%` then `{` is still the next argument)
      while (i < limit && text[i] !== 0x0a) i++;
      const nl = i;
      i++;
      while (i < limit && (text[i] === 0x20 || text[i] === 0x09)) i++;
      if (nl >= e && argDepth === 0 && !(prev && (text[i] === 0x7b || text[i] === 0x5b))) {
        i = nl;
        break;
      }
      continue;
    }
    if (c === 0x5c /* \ */) {
      let j = i + 1;
      prev = null;
      if (j < limit && isLetter(text[j]!)) {
        while (j < limit && isLetter(text[j]!)) j++;
        const name = latin(text, i + 1, j);
        if (FOOTNOTES.has(name)) pending = lostIn(envs, name) ? Note.Lost : Note.Foot;
        if ((name === 'begin' || name === 'end') && text[j] === 0x7b) {
          // an environment's name: nothing typeset
          let k = j + 1;
          while (k < limit && text[k] !== 0x7d && text[k] !== 0x0a) k++;
          const env = latin(text, j + 1, k);
          if (name === 'begin') envs.push(env);
          else if (envs.lastIndexOf(env) >= 0) envs.length = envs.lastIndexOf(env);
          j = Math.min(limit, k + 1);
        } else if (!NOT_ARGUMENT.has(name)) prev = { kind: 'cs', chain: -1 };
      } else if (j < limit) {
        mark(j, textWeight()); // \% \{ \$ …: one character
        j++;
      }
      i = j;
      continue;
    }
    if (c === 0x5b /* [ */ && pending !== Note.None) {
      // the footnote's optional argument: its number
      while (i < limit && text[i] !== 0x5d) i++;
      i++;
      continue;
    }
    if (c === 0x5b /* [ */ && prev && !optional) {
      // a command's optional argument: what follows it is still the command's
      const chain: number = prev.kind === 'cs' ? ends.push(-1) - 1 : prev.chain;
      optional = { chain, depth: stack.length };
      prev = null;
      mark(i, textWeight());
      i++;
      continue;
    }
    if (c === 0x5d /* ] */ && optional && optional.depth === stack.length) {
      prev = { kind: 'opt', chain: optional.chain };
      optional = null;
      mark(i, textWeight());
      i++;
      continue;
    }
    if (c === 0x7b /* { */) {
      let chain = -1;
      if (prev) chain = prev.kind === 'cs' ? ends.push(-1) - 1 : prev.chain;
      stack.push({ note: pending, chain });
      if (pending === Note.Foot) inNote++;
      else if (pending === Note.Lost) inLost++;
      if (chain >= 0 && argDepth++ === 0) outer = chain;
      pending = Note.None;
      prev = null;
      i++;
      continue;
    }
    if (c === 0x7d /* } */) {
      const g = stack.pop();
      prev = null;
      if (g?.note === Note.Foot) inNote--;
      else if (g?.note === Note.Lost) inLost--;
      if (g && g.chain >= 0) {
        ends[g.chain] = i;
        argDepth--;
        prev = { kind: 'arg', chain: g.chain };
      }
      i++;
      continue;
    }
    const space = c === 0x20 || c === 0x09 || c === 0x0a || c === 0x0d;
    if (!space) pending = Note.None;
    // TeX skips spaces (and a line's end) after a control word, not between arguments here
    if (!(space && prev?.kind === 'cs' && !(c === 0x0a && isBlankAfter(text, i + 1, limit)))) prev = null;
    mark(i, c === 0x0a || c === 0x0d ? 0 : textWeight());
    i++;
  }
  const end = i; // what was read: [from, end)
  // Blanks at either end of a line count for nothing (TeX skips them).
  for (let a = from; a < end; ) {
    let b = a;
    while (b < end && text[b] !== 0x0a) b++;
    for (let k = a; k < b && isSpace(text[k]!); k++) weight[k - from] = 0;
    for (let k = b - 1; k >= a && (isSpace(text[k]!) || text[k] === 0x0d); k--) weight[k - from] = 0;
    a = b + 1;
  }
  // Each character's line, counted from the cursor's (0), and the line whose records hold it.
  const lineOf = new Int32Array(Math.max(0, end - from) + 1);
  {
    let n = 0;
    for (let k = s - 1; k >= from; k--) if (text[k] === 0x0a) n--;
    for (let k = from; k <= end; k++) {
      lineOf[k - from] = n;
      if (k < end && text[k] === 0x0a) n++;
    }
  }
  const held = (k: number) => {
    const ch = chainOf[k - from]!;
    const close = ch >= 0 ? ends[ch]! : -1;
    return close >= from && close < end ? lineOf[close - from]! : lineOf[k - from]!;
  };
  const closeAtCursor = chainAtCursor >= 0 ? ends[chainAtCursor]! : -1;
  const ahead = closeAtCursor >= from && closeAtCursor < end ? Math.max(0, lineOf[closeAtCursor - from]!) : 0;
  const w = (k: number) => (k >= from && k < end ? weight[k - from]! : 0);
  return {
    ahead,
    share(rel: number) {
      let main = 0, note = 0;
      for (let k = from; k < end; k++) {
        const x = weight[k - from]!;
        if (x === 0 || held(k) !== rel) continue;
        if (x === 1) main++;
        else note++;
      }
      if (main + note === 0) return undefined;
      // The cursor's place: the text before it that the line holds, footnotes' after the rest.
      const cursorInNote = at < e && w(at) === 2 ? true : at > s && w(at - 1) === 2 && (at >= e || w(at) !== 1);
      let before = 0;
      for (let k = from; k < at; k++) if (weight[k - from] === (cursorInNote ? 2 : 1) && held(k) === rel) before++;
      if (cursorInNote) before += main;
      return Math.min(1, Math.max(0, before / (main + note)));
    },
  };
}

/** Whether footnote command `name` in environments `envs` (outermost first) sets its text nowhere near the line's records. */
function lostIn(envs: readonly string[], name: string): boolean {
  // \tablefootnote: after the table (the float, or the tabular), under its last line
  if (name === 'tablefootnote') return envs.some((x) => TABULARS.has(x) || x === 'table' || x === 'table*');
  for (let k = envs.length - 1; k >= 0; k--) {
    const x = envs[k]!;
    if (x === 'longtable' || x === 'minipage') return false;
    if (TABULARS.has(x)) return !envs.slice(0, k).includes('minipage');
  }
  return false;
}

const isLetter = (b: number) => (b >= 0x41 && b <= 0x5a) || (b >= 0x61 && b <= 0x7a) || b === 0x40;
const isSpace = (b: number) => b === 0x20 || b === 0x09;
function isBlank(t: Uint8Array, a: number, b: number): boolean {
  for (let k = a; k < b; k++) if (!isSpace(t[k]!) && t[k] !== 0x0d) return false;
  return true;
}
/** Whether the line starting at `a` is blank (a paragraph's end: `\par`). */
function isBlankAfter(t: Uint8Array, a: number, limit: number): boolean {
  let b = a;
  while (b < limit && t[b] !== 0x0a) b++;
  return isBlank(t, a, b);
}
function latin(t: Uint8Array, a: number, b: number): string {
  let s = '';
  for (let k = a; k < b; k++) s += String.fromCharCode(t[k]!);
  return s;
}
