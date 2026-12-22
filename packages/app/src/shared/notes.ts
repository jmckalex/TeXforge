/**
 * Notes an author leaves in the sources (docs/11 §5d "Notes"): comments tagged `TODO:`,
 * `FIXME:`, `FIX:`, `XXX:`, and note commands such as todonotes' `\todo{…}` and
 * `\missingfigure{…}` or the author's own (`\rec{CUT: …}{…}`, `\fix{…}`), the commands also
 * when they are written inside a comment (`% \rec{…}{…}`), as they often are. Pure; runs in the
 * renderer's tools worker (renderer/project-tools/tools-worker.ts), over the document's files as
 * the editor has them.
 *
 * A tag is the first word of a comment's text (after the `%` signs and blanks), as hard wrap's
 * tag lines are (docs/09 §3.2, "a word and a colon"), but only the tags named: followed by a
 * colon in any case (`TODO:`, `Todo:`), optionally with a name in brackets (`TODO(rk):`), or
 * written in capitals and followed by a blank or the end of the line (`XXX`, `TODO check`).
 *
 * A note command is found as TeX would read it: outside verbatim (`verbatim`, `lstlisting`,
 * `minted`, the `comment` environment, `\verb`, …), with `\%` not starting a comment. Its text
 * is the first line of its first braced argument, after any `*`, `[…]` and `<…>`; a command
 * being defined (`\newcommand{\rec}`, `\let\x\todo`) and one inside a definition (`#1` in its
 * argument) are not notes.
 *
 * The files: `collectNotes` follows `\input`, `\include`, `\subfile` and the import package's
 * commands from the main file, wherever they stand (also inside a figure, where the word count
 * does not follow them), and says which files it would read but was not given (`wanted`).
 */

import { fromFolder, resolveInclude } from './word-count.ts';

/** The comment tags listed when the settings name none. */
export const DEFAULT_NOTE_TAGS: readonly string[] = ['TODO', 'FIXME', 'FIX', 'XXX'];
/** The note commands listed when the settings name none (todonotes'). */
export const DEFAULT_NOTE_COMMANDS: readonly string[] = ['todo', 'missingfigure'];

export interface NoteOptions {
  /** Comment tags, as the settings write them (`TODO`). */
  tags: readonly string[];
  /** Note commands, without the backslash (`todo`, `rec`). */
  commands: readonly string[];
}

export interface Note {
  file: string;
  /** 1-based line where the note starts (its tag, or its command's backslash). */
  line: number;
  /** 0-based column (UTF-16 units) of that start on its line. */
  column: number;
  /** Offsets in the file's text: where the note starts, and the end of its tag or command name. */
  from: number;
  to: number;
  kind: 'tag' | 'command';
  /** What the panel files it under: the tag in capitals (`TODO`), or the command (`\todo`). */
  tag: string;
  /** The tag or command as the source spells it (`Todo`, `\todo`): the text from `from` to `to`. */
  written: string;
  /** The note's first line of text, blanks run together; '' when it has none. */
  text: string;
  /** Written in a comment (every tag; a command after `%`). */
  comment: boolean;
}

/** A file the text brings in, as written: `\input{name}`, `\include{name}`, `\import{dir}{name}`. */
export interface NoteInclude {
  name: string;
  kind: 'input' | 'texfile' | 'file';
  dir?: string;
}

/** Longest first, so that `FIXME` is tried before `FIX`. */
const byLength = (a: string, b: string): number => b.length - a.length;

/**
 * Names in a setting: separated by commas or blanks, a command's backslash optional
 * (`"todo, \\rec fix"` → todo, rec, fix). Duplicates and what cannot be a name are left out.
 */
export function noteNames(value: string | readonly string[] | undefined, kind: 'tags' | 'commands'): string[] {
  const parts = typeof value === 'string' ? value.split(/[\s,]+/) : [...(value ?? [])];
  const out: string[] = [];
  for (const raw of parts) {
    const p = String(raw).trim().replace(kind === 'commands' ? /^\\/ : /:$/, '');
    if (p === '') continue;
    if (kind === 'commands' ? !/^[A-Za-z@]+$/.test(p) : !/^[\p{L}\p{N}_-]+$/u.test(p)) continue;
    if (!out.includes(p)) out.push(p);
  }
  return out;
}

/**
 * The options in force: the user's settings (absent: the defaults; empty: none), with what the
 * project's `.texforge.toml` adds (`[notes] tags`, `commands`).
 */
export function noteOptions(user: { tags?: string; commands?: string } | undefined, project?: { tags?: readonly string[]; commands?: readonly string[] }): NoteOptions {
  const tags = user?.tags === undefined ? [...DEFAULT_NOTE_TAGS] : noteNames(user.tags, 'tags');
  const commands = user?.commands === undefined ? [...DEFAULT_NOTE_COMMANDS] : noteNames(user.commands, 'commands');
  for (const t of noteNames(project?.tags, 'tags')) if (!tags.some((x) => x.toUpperCase() === t.toUpperCase())) tags.push(t);
  for (const c of noteNames(project?.commands, 'commands')) if (!commands.includes(c)) commands.push(c);
  return { tags, commands };
}

/** Environments whose contents TeX does not read as TeX (or at all): nothing in them is a note. */
const VERBATIM = /^(?:verbatim|Verbatim|BVerbatim|LVerbatim|SaveVerbatim|VerbatimOut|lstlisting|minted|comment|filecontents|luacode|tcblisting)\*?$/;

/** Commands that define the command named after them (`\newcommand{\rec}`, `\def\rec`). */
const DEFINERS = new Set([
  'newcommand', 'renewcommand', 'providecommand', 'DeclareRobustCommand', 'newrobustcmd', 'renewrobustcmd', 'providerobustcmd',
  'NewDocumentCommand', 'RenewDocumentCommand', 'ProvideDocumentCommand', 'DeclareDocumentCommand',
  'NewExpandableDocumentCommand', 'RenewExpandableDocumentCommand', 'ProvideExpandableDocumentCommand', 'DeclareExpandableDocumentCommand',
  'NewCommandCopy', 'RenewCommandCopy', 'DeclareCommandCopy', 'newcommandx', 'renewcommandx', 'providecommandx',
  'def', 'gdef', 'edef', 'xdef', 'let', 'glet', 'robustify', 'pretocmd', 'apptocmd', 'patchcmd', 'xpatchcmd', 'xpretocmd', 'xapptocmd',
]);

/** Commands that bring in a file, and how its name is given (word-count.ts reads them the same way). */
const INCLUDES: Record<string, 'input' | 'texfile' | 'file' | 'dir file'> = {
  input: 'input',
  include: 'texfile',
  subfile: 'file',
  import: 'dir file',
  subimport: 'dir file',
  inputfrom: 'dir file',
  subinputfrom: 'dir file',
  includefrom: 'dir file',
  subincludefrom: 'dir file',
};

const isLetter = (c: number): boolean => (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 64; /* @ */
const isBlank = (c: string | undefined): boolean => c === ' ' || c === '\t' || c === '\r';
const MAX_TEXT = 300;

class Scanner {
  readonly notes: Note[] = [];
  readonly includes: NoteInclude[] = [];
  readonly #text: string;
  readonly #file: string;
  readonly #tags: string[];
  readonly #commands: Set<string>;
  /** Line starts seen so far, for `lineOf`. */
  #line = 1;
  #lineAt = 0;
  #lineStart = 0;

  constructor(text: string, file: string, options: NoteOptions) {
    this.#text = text;
    this.#file = file;
    this.#tags = [...options.tags].sort(byLength);
    this.#commands = new Set(options.commands);
  }

  /** Line (1-based) and the offset its line starts at, for an offset not before the last asked. */
  #place(pos: number): { line: number; start: number } {
    const t = this.#text;
    for (; this.#lineAt < pos; this.#lineAt++) {
      if (t.charCodeAt(this.#lineAt) === 10) {
        this.#line++;
        this.#lineStart = this.#lineAt + 1;
      }
    }
    return { line: this.#line, start: this.#lineStart };
  }

  #note(from: number, to: number, kind: Note['kind'], tag: string, text: string, comment: boolean): void {
    const { line, start } = this.#place(from);
    this.notes.push({ file: this.#file, line, column: from - start, from, to, kind, tag, written: this.#text.slice(from, to), text, comment });
  }

  scan(): void {
    const t = this.#text;
    const n = t.length;
    let i = 0;
    while (i < n) {
      const c = t.charCodeAt(i);
      if (c === 37 /* % */) {
        const nl = t.indexOf('\n', i);
        const end = nl < 0 ? n : nl;
        this.#comment(i, end);
        i = end;
        continue;
      }
      if (c !== 92 /* \ */) {
        i++;
        continue;
      }
      let j = i + 1;
      while (j < n && isLetter(t.charCodeAt(j))) j++;
      if (j === i + 1) {
        // a control symbol: `\%` starts no comment, `\\` is one; a backslash before a line's end is left to it
        i += t[i + 1] === '\n' || i + 1 >= n ? 1 : 2;
        continue;
      }
      const name = t.slice(i + 1, j);
      if (name === 'begin') {
        const env = /^[ \t]*\{([^{}\n]{1,60})\}/.exec(t.slice(j, j + 80));
        if (env && VERBATIM.test(env[1]!.trim())) {
          const close = `\\end{${env[1]!.trim()}}`;
          const e = t.indexOf(close, j + env[0].length);
          i = e < 0 ? n : e + close.length;
          continue;
        }
      } else if (name === 'verb' && j < n) {
        // \verb|…| and \verb*|…|, on one line
        const d = t[j] === '*' ? j + 1 : j;
        const delim = t[d];
        if (delim !== undefined && delim !== '\n' && !isBlank(delim) && !isLetter(t.charCodeAt(d))) {
          const e = t.indexOf(delim, d + 1);
          const nl = t.indexOf('\n', d + 1);
          if (e >= 0 && (nl < 0 || e < nl)) {
            i = e + 1;
            continue;
          }
        }
      } else if (name in INCLUDES) this.#include(name, j);
      if (this.#commands.has(name)) this.#command(i, j, false);
      i = j;
    }
  }

  /** A comment from its `%` to the end of its line: a tag first in it, else note commands in it. */
  #comment(at: number, end: number): void {
    const t = this.#text;
    let k = at;
    while (k < end && (t[k] === '%' || isBlank(t[k]))) k++;
    if (k >= end) return;
    if (this.#tag(k, end)) return;
    for (let i = k; i < end; ) {
      if (t.charCodeAt(i) !== 92) {
        i++;
        continue;
      }
      let j = i + 1;
      while (j < end && isLetter(t.charCodeAt(j))) j++;
      if (j === i + 1) {
        i += 2;
        continue;
      }
      if (this.#commands.has(t.slice(i + 1, j))) this.#command(i, j, true, at);
      i = j;
    }
  }

  /** A tag at `k`, the start of a comment's text: a note, and true. */
  #tag(k: number, end: number): boolean {
    const t = this.#text;
    for (const tag of this.#tags) {
      const word = t.slice(k, k + tag.length);
      if (word.length !== tag.length || word.toUpperCase() !== tag.toUpperCase()) continue;
      const after = k + tag.length;
      if (after < end && /[\p{L}\p{N}_]/u.test(t[after]!)) continue;
      const rest = t.slice(after, end);
      const colon = /^(?:\([^()\n]{0,40}\))?[ \t]*:/.exec(rest);
      let text: string;
      if (colon) text = rest.slice(colon[0].length);
      else if ((rest === '' || isBlank(rest[0])) && word === word.toUpperCase() && word !== word.toLowerCase()) text = rest;
      else continue;
      this.#note(k, after, 'tag', tag.toUpperCase(), tidy(text.replace(/^[ \t]*[-–—:][ \t]*/, '')), true);
      return true;
    }
    return false;
  }

  /**
   * A note command whose backslash is at `at`, its name ending at `j`; `comment`: written after
   * the `%` at `commentAt`, so its argument goes on in the comment (and on the next comment line).
   */
  #command(at: number, j: number, comment: boolean, commentAt = 0): void {
    const t = this.#text;
    if (this.#defined(at, comment ? commentAt : 0)) return;
    // after the name: a star, options in brackets, overlays in angle brackets, blanks and one line break
    let k = j;
    let breaks = 0;
    const blanks = (): boolean => {
      for (;;) {
        while (isBlank(t[k])) k++;
        if (t[k] !== '\n' || breaks > 0) return true;
        breaks++;
        k++;
        while (isBlank(t[k])) k++;
        if (comment) {
          // the argument goes on only on a comment line
          if (t[k] !== '%') return false;
          while (t[k] === '%') k++;
        }
      }
    };
    if (t[k] === '*') k++;
    let going = true;
    for (let guard = 0; guard < 8 && going; guard++) {
      going = blanks();
      if (!going) break;
      const open = t[k];
      if (open !== '[' && open !== '<') break;
      const close = open === '[' ? ']' : '>';
      let depth = 0;
      let e = k + 1;
      const stop = Math.min(t.length, k + 2000);
      for (; e < stop; e++) {
        const c = t[e];
        if (c === '\\') e++;
        else if (c === '{') depth++;
        else if (c === '}') depth--;
        else if (c === close && depth <= 0) break;
      }
      if (e >= stop) break;
      k = e + 1;
    }
    if (going) going = blanks();
    const text = going && t[k] === '{' ? this.#argumentLine(k, comment) : '';
    // `\todo{#1}` in a definition's body
    if (/#\d/.test(text)) return;
    this.#note(at, j, 'command', `\\${t.slice(at + 1, j)}`, text, comment);
  }

  /** The first line of text of the braced argument opening at `k` (the next line's if the first is empty). */
  #argumentLine(k: number, comment: boolean): string {
    const t = this.#text;
    let out = '';
    let depth = 1;
    let i = k + 1;
    for (let lines = 0; lines < 2; lines++) {
      while (i < t.length) {
        const c = t[i]!;
        if (c === '\n') break;
        if (c === '\\') {
          out += t.slice(i, i + 2);
          i += 2;
          continue;
        }
        if (c === '%' && !comment) {
          // the rest of the line is a comment
          const nl = t.indexOf('\n', i);
          i = nl < 0 ? t.length : nl;
          break;
        }
        if (c === '{') depth++;
        else if (c === '}' && --depth === 0) return tidy(out);
        out += c;
        i++;
        if (out.length > MAX_TEXT) return tidy(out);
      }
      if (out.trim() !== '' || i >= t.length) break;
      // nothing yet: the argument's text starts on the next line
      i++;
      while (isBlank(t[i])) i++;
      if (comment) {
        if (t[i] !== '%') break;
        while (t[i] === '%') i++;
      }
    }
    return tidy(out);
  }

  /** Whether the command at `at` is the one being defined: after `\newcommand{`, `\def`, `\let\x=`. */
  #defined(at: number, floor: number): boolean {
    const t = this.#text;
    let k = at;
    const back = (): void => {
      while (k > floor && (isBlank(t[k - 1]) || t[k - 1] === '\n')) k--;
    };
    const wordBefore = (): string | null => {
      let s = k;
      while (s > floor && isLetter(t.charCodeAt(s - 1))) s--;
      if (s === k || s === floor || t[s - 1] !== '\\') return null;
      const w = t.slice(s, k);
      k = s - 1;
      return w;
    };
    back();
    if (t[k - 1] === '=') {
      k--;
      back();
    }
    if (t[k - 1] === '{') {
      k--;
      back();
    }
    if (t[k - 1] === '*') {
      k--;
      back();
    }
    const w = wordBefore();
    if (w === null) return false;
    if (DEFINERS.has(w)) return true;
    // \let\other\todo, \let\other=\todo
    back();
    return wordBefore() === 'let';
  }

  /** `\input{x}`, `\input x`, `\include{x}`, `\import{dir}{x}`: the names given, if they are plain. */
  #include(name: string, j: number): void {
    const t = this.#text;
    const kind = INCLUDES[name]!;
    const rest = t.slice(j, j + 600);
    if (kind === 'input') {
      const m = /^[ \t]*\{([^{}\n%]+)\}/.exec(rest) ?? /^[ \t]+"?([^\s{}%\\"]+)"?/.exec(rest);
      if (m) this.includes.push({ name: m[1]!.trim(), kind });
      return;
    }
    if (kind === 'dir file') {
      const m = /^[ \t]*\{([^{}\n%]*)\}[ \t]*\{([^{}\n%]+)\}/.exec(rest);
      if (m) this.includes.push({ name: m[2]!.trim(), kind: 'file', ...(m[1]!.trim() ? { dir: m[1]!.trim() } : {}) });
      return;
    }
    const m = /^[ \t]*\{([^{}\n%]+)\}/.exec(rest);
    if (m) this.includes.push({ name: m[1]!.trim(), kind });
  }
}

/** Blanks run together and trimmed, at most MAX_TEXT characters. */
function tidy(s: string): string {
  const out = s.replace(/\s+/g, ' ').trim();
  return out.length > MAX_TEXT ? `${out.slice(0, MAX_TEXT - 1).trimEnd()}…` : out;
}

/** The notes of one file, in order, and the files it brings in. */
export function scanNotes(text: string, file: string, options: NoteOptions): { notes: Note[]; includes: NoteInclude[] } {
  const s = new Scanner(text, file, options);
  s.scan();
  return { notes: s.notes, includes: s.includes };
}

export interface CollectedNotes {
  /** Every note, file by file in the order the files are first brought in, each file's in order. */
  notes: Note[];
  /** The files read, main first. */
  files: string[];
  /** Files the document brings in whose text was not given (to read, then ask again). */
  wanted: string[];
}

const MAX_FILES = 2000;

/**
 * The notes of the document whose main file is `main`: it and every file it brings in, from
 * `texts` (null: known to be absent). Names are resolved as TeX resolves them, from the main
 * file's folder (word-count.ts `resolveInclude`), whatever file names them.
 */
export function collectNotes(main: string, texts: Readonly<Record<string, string | null>>, options: NoteOptions): CollectedNotes {
  const slash = main.lastIndexOf('/');
  const folder = slash < 0 ? '' : main.slice(0, slash + 1);
  const notes: Note[] = [];
  const files: string[] = [];
  const seen = new Set<string>();
  const wanted = new Set<string>();
  const visit = (file: string, text: string): void => {
    seen.add(file);
    files.push(file);
    const r = scanNotes(text, file, options);
    notes.push(...r.notes);
    for (const inc of r.includes) {
      if (files.length >= MAX_FILES) return;
      for (const name of resolveInclude(inc.name, inc.kind, inc.dir).map((f) => fromFolder(folder, f))) {
        if (!(name in texts)) {
          wanted.add(name);
          continue;
        }
        const t = texts[name];
        if (t === null || t === undefined) continue;
        if (!seen.has(name)) visit(name, t);
        break;
      }
    }
  };
  const text = texts[main];
  if (typeof text === 'string') visit(main, text);
  else if (!(main in texts)) wanted.add(main);
  return { notes, files, wanted: [...wanted] };
}

/** The tags of these notes with how many each has, in the order first met. */
export function noteTags(notes: readonly Note[]): Array<{ tag: string; count: number }> {
  const counts = new Map<string, number>();
  for (const n of notes) counts.set(n.tag, (counts.get(n.tag) ?? 0) + 1);
  return [...counts].map(([tag, count]) => ({ tag, count }));
}
