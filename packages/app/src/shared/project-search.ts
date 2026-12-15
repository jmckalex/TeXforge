/**
 * Find and replace across the project (handover/project-tools.md): the query, the matching and
 * the replacing, shared by main's search worker (files on disk) and the renderer (the editor's
 * open buffers, whose unsaved text is what is searched and changed). Pure: no Node, no DOM.
 *
 * Offsets are UTF-16 code units of the decoded text with '\n' line ends, which is what the editor
 * holds and what main's file layer reads (shared/text-format.ts `decodeText`).
 *
 * Replacement text is inserted as written. In a regular expression search, `$1`…`$99`, `$<name>`,
 * `$&` and `$$` stand for the groups, the match and a dollar sign, as in JavaScript; in a literal
 * search nothing is interpreted.
 */

export interface SearchOptions {
  query: string;
  regex: boolean;
  matchCase: boolean;
  wholeWord: boolean;
}

/** The limits stated in the panel (docs/11 §5, "Find in Project"). */
export const SEARCH_LIMITS = {
  /** Larger files are not searched. */
  maxFileBytes: 2 * 1024 * 1024,
  /** Matches reported, all files together. */
  maxMatches: 10_000,
  /** Matches reported in one file. */
  maxMatchesPerFile: 2_000,
  /** Files listed (the side bar's listing limit, files.ts). */
  maxFiles: 5_000,
  /** A query longer than this is refused. */
  maxQuery: 1_000,
} as const;

export type Compiled = { ok: true; re: RegExp } | { ok: false; error: string };

const escape = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * The query as a global regular expression, or why it cannot be. Whole word: the match may not
 * have a letter, digit or underscore on either side (any script).
 */
export function compileQuery(o: SearchOptions): Compiled {
  if (o.query === '') return { ok: false, error: '' };
  if (o.query.length > SEARCH_LIMITS.maxQuery) return { ok: false, error: `The search is longer than ${SEARCH_LIMITS.maxQuery} characters.` };
  let source = o.regex ? o.query : escape(o.query);
  if (o.wholeWord) source = `(?<![\\p{L}\\p{N}_])(?:${source})(?![\\p{L}\\p{N}_])`;
  try {
    return { ok: true, re: new RegExp(source, `gmu${o.matchCase ? '' : 'i'}`) };
  } catch (err) {
    return { ok: false, error: `Not a valid regular expression: ${(err as Error).message.replace(/^Invalid regular expression: /, '')}` };
  }
}

export interface Match {
  from: number;
  to: number;
  /** 1-based. */
  line: number;
  /** 0-based, UTF-16 units from the line's start. */
  column: number;
  /** The matched text. */
  text: string;
  /** The line around the match, for the results list (cut short around a long line). */
  before: string;
  after: string;
  /** What the match becomes with the replacement given, if one was. */
  replacement?: string;
}

const CONTEXT_BEFORE = 50;
const CONTEXT_AFTER = 120;

/**
 * Every non-empty match of `re` in `text`, in order, at most `limit`. A zero-length match (`^`,
 * `a*`) is skipped: it cannot be shown or replaced. With `replace`, each match carries what it
 * would become.
 */
export function findMatches(text: string, re: RegExp, limit: number = SEARCH_LIMITS.maxMatchesPerFile, replace?: { text: string; regex: boolean }): { matches: Match[]; truncated: boolean } {
  const out: Match[] = [];
  const g = new RegExp(re.source, re.flags.includes('g') ? re.flags : `${re.flags}g`);
  let line = 1;
  let lineStart = 0;
  let scanned = 0;
  let truncated = false;
  for (let m = g.exec(text); m !== null; m = g.exec(text)) {
    if (m[0].length === 0) {
      // step over the empty match (a whole code point under the u flag)
      g.lastIndex = m.index + (text.codePointAt(m.index)! > 0xffff ? 2 : 1);
      if (g.lastIndex > text.length) break;
      continue;
    }
    if (out.length >= limit) {
      truncated = true;
      break;
    }
    const from = m.index;
    const to = from + m[0].length;
    // advance the line counter to `from`
    for (let nl = text.indexOf('\n', scanned); nl !== -1 && nl < from; nl = text.indexOf('\n', nl + 1)) {
      line++;
      lineStart = nl + 1;
      scanned = nl + 1;
    }
    if (scanned < from) scanned = from;
    let lineEnd = text.indexOf('\n', from);
    if (lineEnd === -1) lineEnd = text.length;
    const matchEnd = Math.min(to, lineEnd);
    const b0 = Math.max(lineStart, from - CONTEXT_BEFORE);
    const a1 = Math.min(lineEnd, matchEnd + CONTEXT_AFTER);
    const match: Match = {
      from,
      to,
      line,
      column: from - lineStart,
      text: m[0],
      before: (b0 > lineStart ? '…' : '') + text.slice(b0, from).replace(/^\s+/, b0 > lineStart ? '' : ''),
      after: text.slice(matchEnd, a1) + (a1 < lineEnd ? '…' : ''),
    };
    if (replace) match.replacement = replace.regex ? expandReplacement(replace.text, m) : replace.text;
    out.push(match);
  }
  return { matches: out, truncated };
}

/**
 * What a regular-expression replacement becomes for one match: `$1`…`$99` (a group that did not
 * take part is empty; `$n` beyond the groups stays as written), `$<name>`, `$&`, `` $` ``, `$'`,
 * `$$`.
 */
export function expandReplacement(replace: string, m: RegExpExecArray): string {
  if (!replace.includes('$')) return replace;
  const input = m.input;
  let out = '';
  for (let i = 0; i < replace.length; i++) {
    const c = replace[i]!;
    if (c !== '$' || i + 1 >= replace.length) {
      out += c;
      continue;
    }
    const n = replace[i + 1]!;
    if (n === '$') {
      out += '$';
      i++;
    } else if (n === '&') {
      out += m[0];
      i++;
    } else if (n === '`') {
      out += input.slice(0, m.index);
      i++;
    } else if (n === "'") {
      out += input.slice(m.index + m[0].length);
      i++;
    } else if (n === '<' && m.groups) {
      const close = replace.indexOf('>', i + 2);
      if (close === -1) {
        out += c;
        continue;
      }
      out += m.groups[replace.slice(i + 2, close)] ?? '';
      i = close;
    } else if (n >= '0' && n <= '9') {
      const two = replace.slice(i + 1, i + 3);
      const groups = m.length - 1;
      if (/^\d\d$/.test(two) && Number(two) >= 1 && Number(two) <= groups) {
        out += m[Number(two)] ?? '';
        i += 2;
      } else if (Number(n) >= 1 && Number(n) <= groups) {
        out += m[Number(n)] ?? '';
        i++;
      } else out += c;
    } else out += c;
  }
  return out;
}

export interface TextEdit {
  from: number;
  to: number;
  insert: string;
}

/** A match the user saw: where it was and what it said (to check it is still there). */
export interface ExpectedMatch {
  from: number;
  to: number;
  text: string;
}

/**
 * The edits that replace matches of `options` in `text`: all of them, or only those listed in
 * `only` that are still where they were with the same text (a match that moved or changed is left
 * alone and counted in `missed`).
 */
export function replacementEdits(text: string, options: SearchOptions, replace: string, only?: readonly ExpectedMatch[]): { edits: TextEdit[]; missed: number } | { error: string } {
  const c = compileQuery(options);
  if (!c.ok) return { error: c.error || 'Nothing to search for.' };
  const { matches } = findMatches(text, c.re, Number.MAX_SAFE_INTEGER, { text: replace, regex: options.regex });
  if (!only) return { edits: matches.map((m) => ({ from: m.from, to: m.to, insert: m.replacement! })), missed: 0 };
  const byFrom = new Map(matches.map((m) => [m.from, m]));
  const edits: TextEdit[] = [];
  let missed = 0;
  for (const e of [...only].sort((a, b) => a.from - b.from)) {
    const m = byFrom.get(e.from);
    if (!m || m.to !== e.to || m.text !== e.text) {
      missed++;
      continue;
    }
    if (edits.length > 0 && edits[edits.length - 1]!.to > m.from) continue;
    edits.push({ from: m.from, to: m.to, insert: m.replacement! });
  }
  return { edits, missed };
}

/** `text` with `edits` (ascending, not overlapping) applied. */
export function applyEdits(text: string, edits: readonly TextEdit[]): string {
  let out = '';
  let at = 0;
  for (const e of edits) {
    out += text.slice(at, e.from) + e.insert;
    at = e.to;
  }
  return out + text.slice(at);
}

// ---------------------------------------------------------------- which files are searched

/** Build output, binaries and the like: never searched (by extension, lower case). */
const SKIPPED_EXTENSIONS = new Set([
  // build output of TeX and its tools
  'aux', 'log', 'toc', 'lof', 'lot', 'out', 'fls', 'fdb_latexmk', 'synctex', 'bbl', 'blg', 'bcf', 'xdv', 'dvi', 'idx', 'ind', 'ilg',
  'glo', 'gls', 'glg', 'acn', 'acr', 'alg', 'nav', 'snm', 'vrb', 'thm', 'loa', 'lol', 'nlo', 'nls', 'brf', 'maf', 'mtc', 'ptc',
  'upa', 'upb', 'auxlock', 'tdo', 'xmpi', 'run.xml', 'fmt', 'tf-save',
  // binary
  'pdf', 'png', 'jpg', 'jpeg', 'gif', 'webp', 'tif', 'tiff', 'bmp', 'ico', 'icns', 'heic', 'psd', 'ai', 'eps', 'ps', 'svg', 'svgz',
  'zip', 'gz', 'tgz', 'bz2', 'xz', 'zst', '7z', 'rar', 'dmg', 'iso', 'jar',
  'otf', 'ttf', 'ttc', 'woff', 'woff2', 'pfb', 'pfm', 'afm', 'tfm', 'vf', 'pk', 'gf',
  'mp3', 'mp4', 'm4a', 'mov', 'avi', 'wav', 'flac', 'ogg', 'webm',
  'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'odt', 'ods', 'odp', 'key', 'pages', 'numbers', 'rtf',
  'o', 'a', 'so', 'dylib', 'dll', 'exe', 'class', 'pyc', 'wasm', 'sqlite', 'db', 'bin', 'dat',
]);

/** Whether a file of the project is searched at all, by its name (contents are checked too). */
export function searchableName(path: string): boolean {
  const parts = path.split('/');
  // generated folders: minted's cache, latexmk's and TeXforge's own output folders
  if (parts.slice(0, -1).some((p) => p.startsWith('_minted') || p === 'svg-inkscape')) return false;
  const name = parts[parts.length - 1]!.toLowerCase();
  if (name === '.ds_store' || name.endsWith('~') || name.endsWith('.tf-save')) return false;
  if (name.endsWith('.synctex.gz') || name.endsWith('.run.xml')) return false;
  const dot = name.lastIndexOf('.');
  return dot <= 0 || !SKIPPED_EXTENSIONS.has(name.slice(dot + 1));
}

/**
 * Whether bytes look like a binary file: a NUL in the first 8 KiB, unless the file starts with a
 * UTF-16 byte-order mark (its text has NULs).
 */
export function looksBinary(bytes: Uint8Array): boolean {
  if (bytes.length >= 2 && ((bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0xfe && bytes[1] === 0xff))) return false;
  const n = Math.min(bytes.length, 8192);
  for (let i = 0; i < n; i++) if (bytes[i] === 0) return true;
  return false;
}

/**
 * Paths a TeX file names outside the project (a full path in `\input`, `\include`,
 * `\bibliography`, `\addbibresource`, `\includegraphics`): the panel says these are neither
 * searched nor changed.
 */
export function outsideReferences(text: string): string[] {
  const out = new Set<string>();
  const re = /\\(?:input|include|subfile|bibliography|addbibresource|includegraphics|import|subimport)\*?\s*(?:\[[^\]\n]*\]\s*)*\{\s*((?:\/|~\/)[^}\n]*)\}/g;
  for (let m = re.exec(text); m !== null; m = re.exec(text)) {
    // a comment before the command on its line hides it
    const ls = text.lastIndexOf('\n', m.index) + 1;
    if (/(^|[^\\])(\\\\)*%/.test(text.slice(ls, m.index))) continue;
    for (const p of m[1]!.split(',')) if (p.trim().startsWith('/') || p.trim().startsWith('~/')) out.add(p.trim());
  }
  return [...out];
}

// ---------------------------------------------------------------- what crosses IPC

export interface SearchRequest {
  options: SearchOptions;
  /** With a replacement, every match carries what it would become (the preview). */
  replace?: string;
  /** The text of buffers open in the editor with unsaved changes: searched instead of the disk. */
  buffers: Array<{ path: string; text: string }>;
}

export interface FileResult {
  path: string;
  matches: Match[];
  truncated: boolean;
  /** The text searched was the editor's buffer, not the disk. */
  buffer: boolean;
  /** The file's real path is outside the project (a symbolic link): never changed on disk. */
  outside: boolean;
  /** The disk stamp the matches were found in (closed files). */
  stamp?: { mtimeMs: number; size: number };
}

export interface SearchResponse {
  ok: boolean;
  error?: string;
  files: FileResult[];
  /** Files searched; and skipped because too large, binary or unreadable. */
  searched: number;
  skipped: { large: string[]; binary: number; unreadable: number };
  matches: number;
  /** The match limit was reached: there are more. */
  truncated: boolean;
  /** Full paths outside the project that the project's files name (not searched, not changed). */
  outsideRefs: string[];
  /** The project may read files outside its folder (the user's `outsideFiles` setting). */
  readsOutside: boolean;
  ms: number;
  /** The id of main's worker thread that searched (never 0, main's own thread); set by search-host.ts. */
  thread?: number;
}

export interface ReplaceRequest {
  path: string;
  options: SearchOptions;
  replace: string;
  /** Only these matches (each must still be there); absent: every match in the file. */
  only?: ExpectedMatch[];
}
