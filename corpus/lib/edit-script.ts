/**
 * Edit scripts: reproducible sequences of edits to a document, for the property tests, the fuzzer
 * and the benchmarks (docs/12 §2–§5).
 *
 * A script is JSON. Each step waits `delay` milliseconds, then sends its `changes` as one
 * `FilesChanged` and, if present, its `view` as one `View` (docs/03 §2). Edits are the protocol's:
 * UTF-8 byte offsets into the file's previous version, ascending and non-overlapping; inserted text
 * and whole-file texts are strings, to be sent as their UTF-8 bytes. Versions are per file, start
 * at 1 for the first change after the base, and only increase, also across a deletion and
 * re-creation, as `World.apply` requires.
 *
 * Everything here is a pure function of its arguments: the generators take the document's files
 * and a seed and return the same script on every machine.
 */
import { createHash } from 'node:crypto';
import type { FileChange, FilesChanged, View } from '../../packages/protocol/src/session.ts';
import type { Alternative, Manifest } from './manifest.ts';
import { manifestJobs } from './manifest.ts';
import { Rng } from './rng.ts';

// ---------------------------------------------------------------- the format

export const SCRIPT_FORMAT = 'texforge-edit-script';

/** One edit: replace bytes [from, to) of the previous version with `insert`. */
export interface ScriptEdit {
  from: number;
  to: number;
  insert: string;
}

/** One file's change. Exactly one of `edits`, `text` and `deleted`. */
export interface ScriptChange {
  file: string;
  version: number;
  edits?: ScriptEdit[];
  /** The whole new content: the file is created or replaced. */
  text?: string;
  deleted?: true;
}

/** As the protocol's `View`; `cursor.offset` is a byte offset into the file after this step. */
export interface ScriptView {
  pages: { first: number; last: number } | null;
  cursor: { file: string; offset: number } | null;
  follow: boolean;
}

export interface Step {
  /** Milliseconds to wait after the previous step before sending this one. */
  delay: number;
  changes: ScriptChange[];
  view?: ScriptView;
  /** What the step does, for people reading a failing script. Not sent. */
  op?: string;
}

export interface EditScript {
  format: typeof SCRIPT_FORMAT;
  version: 1;
  kind: 'typing' | 'fuzz' | 'recorded';
  seed: number;
  /** The corpus document the script was made for, if any. */
  document?: string;
  /** The generator's options, so the script can be made again. */
  options?: Record<string, unknown>;
  /** sha256 of every base file, by path: the script applies to exactly these files. */
  base: Record<string, string>;
  steps: Step[];
}

/** A project's files by project-relative path. */
export type FileSet = Map<string, Uint8Array>;

// ---------------------------------------------------------------- UTF-8 helpers

const encoder = new TextEncoder();
const strict = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

/** The number of UTF-8 bytes in a string (lone surrogates count as U+FFFD, as TextEncoder does). */
export function utf8Length(s: string): number {
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length && (s.charCodeAt(i + 1) & 0xfc00) === 0xdc00) {
      n += 4;
      i++;
    } else n += 3;
  }
  return n;
}

/** The UTF-8 byte offset of a UTF-16 index into `text`. */
export function byteOffset(text: string, index: number): number {
  return utf8Length(text.slice(0, index));
}

/** The UTF-16 index of a UTF-8 byte offset into `text`, which must fall on a code point boundary. */
export function charIndex(text: string, offset: number): number {
  let n = 0;
  let i = 0;
  while (n < offset && i < text.length) {
    const c = text.charCodeAt(i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xd800 && c <= 0xdbff && i + 1 < text.length && (text.charCodeAt(i + 1) & 0xfc00) === 0xdc00) {
      n += 4;
      i++;
    } else n += 3;
    i++;
  }
  if (n !== offset) throw new RangeError(`byte offset ${offset} is not on a code point boundary`);
  return i;
}

/** The text of valid UTF-8, or null. */
export function decodeUtf8(bytes: Uint8Array): string | null {
  try {
    return strict.decode(bytes);
  } catch {
    return null;
  }
}

export function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

/** sha256 of each file, keys in path order. */
export function baseHashes(files: ReadonlyMap<string, Uint8Array>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const path of [...files.keys()].sort()) out[path] = sha256(files.get(path) as Uint8Array);
  return out;
}

function isBoundary(bytes: Uint8Array, offset: number): boolean {
  return offset === bytes.length || ((bytes[offset] as number) & 0xc0) !== 0x80;
}

// ---------------------------------------------------------------- applying

/** Apply one change's edits to bytes. Throws, as the session does, on edits out of range or order. */
export function applyEdits(old: Uint8Array, edits: readonly ScriptEdit[]): Uint8Array {
  const inserts = edits.map((e) => encoder.encode(e.insert));
  let size = old.length;
  let last = 0;
  edits.forEach((e, i) => {
    if (!(Number.isInteger(e.from) && Number.isInteger(e.to)) || e.from < last || e.to < e.from || e.to > old.length) {
      throw new RangeError(`edit [${e.from}, ${e.to}) out of order or out of range for ${old.length} bytes`);
    }
    size += (inserts[i] as Uint8Array).length - (e.to - e.from);
    last = e.to;
  });
  const out = new Uint8Array(size);
  let src = 0;
  let dst = 0;
  edits.forEach((e, i) => {
    const ins = inserts[i] as Uint8Array;
    out.set(old.subarray(src, e.from), dst);
    dst += e.from - src;
    out.set(ins, dst);
    dst += ins.length;
    src = e.to;
  });
  out.set(old.subarray(src), dst);
  return out;
}

/** Apply a change to a file set in place. */
export function applyChange(files: FileSet, change: ScriptChange): void {
  if (change.deleted) {
    if (!files.has(change.file)) throw new Error(`deleting ${change.file}, which does not exist`);
    files.delete(change.file);
  } else if (change.text !== undefined) {
    files.set(change.file, encoder.encode(change.text));
  } else if (change.edits) {
    const old = files.get(change.file);
    if (!old) throw new Error(`editing ${change.file}, which does not exist`);
    files.set(change.file, applyEdits(old, change.edits));
  } else throw new Error(`change to ${change.file} has no edits, text or deleted`);
}

/** A new file set: `files` after one step. */
export function applyStep(files: ReadonlyMap<string, Uint8Array>, step: Step): FileSet {
  const out: FileSet = new Map(files);
  for (const ch of step.changes) applyChange(out, ch);
  return out;
}

/** The files after the first `count` steps (all of them by default): any intermediate state. */
export function applyScript(base: ReadonlyMap<string, Uint8Array>, script: EditScript, count = script.steps.length): FileSet {
  const files: FileSet = new Map(base);
  for (const step of script.steps.slice(0, count)) for (const ch of step.changes) applyChange(files, ch);
  return files;
}

/** Every state of a script in turn: after step 0, step 1 … The yielded map is a fresh copy. */
export function* replay(base: ReadonlyMap<string, Uint8Array>, script: EditScript): Generator<{ index: number; step: Step; files: FileSet }> {
  const files: FileSet = new Map(base);
  for (const [index, step] of script.steps.entries()) {
    for (const ch of step.changes) applyChange(files, ch);
    yield { index, step, files: new Map(files) };
  }
}

/**
 * Everything wrong with a script against its base, or nothing: format, base hashes, versions,
 * edits in range, ascending, non-overlapping and on code point boundaries, every text file valid
 * UTF-8 after every step, and views that point into existing files.
 */
export function checkScript(base: ReadonlyMap<string, Uint8Array>, script: EditScript): string[] {
  const problems: string[] = [];
  if (script.format !== SCRIPT_FORMAT || script.version !== 1) problems.push(`not a version 1 ${SCRIPT_FORMAT}`);
  const hashes = baseHashes(base);
  const want = Object.keys(script.base).sort();
  if (want.join('\0') !== Object.keys(hashes).join('\0')) problems.push('the base files differ from the script\'s');
  else for (const p of want) if (hashes[p] !== script.base[p]) problems.push(`base file ${p} differs from the script's`);
  const files: FileSet = new Map(base);
  const text = new Set([...base].filter(([, b]) => decodeUtf8(b) !== null).map(([p]) => p));
  const versions = new Map<string, number>();
  for (const p of base.keys()) versions.set(p, 0);
  script.steps.forEach((step, i) => {
    const at = `step ${i}`;
    if (!Number.isInteger(step.delay) || step.delay < 0) problems.push(`${at}: delay ${step.delay}`);
    if (step.changes.length === 0 && !step.view) problems.push(`${at}: no changes and no view`);
    for (const ch of step.changes) {
      const where = `${at}, ${ch.file} v${ch.version}`;
      const kinds = Number(ch.edits !== undefined) + Number(ch.text !== undefined) + Number(ch.deleted === true);
      if (kinds !== 1) {
        problems.push(`${where}: needs exactly one of edits, text and deleted`);
        continue;
      }
      const prev = versions.get(ch.file);
      if (!Number.isInteger(ch.version) || ch.version < 1 || (prev !== undefined && ch.version <= prev)) {
        problems.push(`${where}: version not above ${prev ?? 0}`);
      }
      versions.set(ch.file, Math.max(ch.version, prev ?? 0));
      const old = files.get(ch.file);
      if (ch.deleted) {
        if (!old) problems.push(`${where}: deletes a file that does not exist`);
        else files.delete(ch.file);
        text.delete(ch.file);
        continue;
      }
      if (ch.text !== undefined) {
        if (typeof ch.text !== 'string') problems.push(`${where}: text is not a string`);
        files.set(ch.file, encoder.encode(ch.text));
        text.add(ch.file);
        continue;
      }
      if (!old) {
        problems.push(`${where}: edits a file that does not exist`);
        continue;
      }
      let last = 0;
      let ok = true;
      for (const e of ch.edits as ScriptEdit[]) {
        if (!Number.isInteger(e.from) || !Number.isInteger(e.to) || e.from < 0 || e.to < e.from || e.to > old.length) {
          problems.push(`${where}: edit [${e.from}, ${e.to}) out of range for ${old.length} bytes`);
          ok = false;
        } else if (e.from < last) {
          problems.push(`${where}: edit [${e.from}, ${e.to}) overlaps or precedes the edit before it`);
          ok = false;
        } else if (text.has(ch.file) && !(isBoundary(old, e.from) && isBoundary(old, e.to))) {
          problems.push(`${where}: edit [${e.from}, ${e.to}) splits a UTF-8 sequence`);
          ok = false;
        }
        if (typeof e.insert !== 'string') {
          problems.push(`${where}: insert is not a string`);
          ok = false;
        }
        last = Math.max(last, e.to);
      }
      if (!ok) continue;
      const next = applyEdits(old, ch.edits as ScriptEdit[]);
      if (text.has(ch.file) && decodeUtf8(next) === null) problems.push(`${where}: result is not valid UTF-8`);
      files.set(ch.file, next);
    }
    const v = step.view;
    if (v) {
      if (v.pages !== null && !(Number.isInteger(v.pages.first) && Number.isInteger(v.pages.last) && v.pages.first >= 0 && v.pages.first <= v.pages.last)) {
        problems.push(`${at}: view pages ${JSON.stringify(v.pages)}`);
      }
      if (v.cursor !== null) {
        const b = files.get(v.cursor.file);
        if (!b) problems.push(`${at}: view cursor in ${v.cursor.file}, which does not exist`);
        else if (!Number.isInteger(v.cursor.offset) || v.cursor.offset < 0 || v.cursor.offset > b.length || !isBoundary(b, v.cursor.offset)) {
          problems.push(`${at}: view cursor offset ${v.cursor.offset} invalid for ${b.length} bytes`);
        }
      }
      if (typeof v.follow !== 'boolean') problems.push(`${at}: view follow is not boolean`);
    }
  });
  return problems;
}

// ---------------------------------------------------------------- to the protocol

export function toFileChange(ch: ScriptChange): FileChange {
  const out: FileChange = { file: ch.file, version: ch.version };
  if (ch.deleted) out.deleted = true;
  else if (ch.text !== undefined) out.text = encoder.encode(ch.text);
  else out.edits = (ch.edits ?? []).map((e) => ({ from: e.from, to: e.to, insert: encoder.encode(e.insert) }));
  return out;
}

/** The step's `FilesChanged`, or null if it changes nothing. */
export function toFilesChanged(step: Step): FilesChanged | null {
  return step.changes.length === 0 ? null : { type: 'files', changes: step.changes.map(toFileChange) };
}

/** The step's `View`, or null. */
export function toView(step: Step): View | null {
  return step.view ? { type: 'view', pages: step.view.pages, cursor: step.view.cursor, follow: step.view.follow } : null;
}

/** The messages a client sends for one step, in order. */
export function toMessages(step: Step): Array<FilesChanged | View> {
  const out: Array<FilesChanged | View> = [];
  const f = toFilesChanged(step);
  if (f) out.push(f);
  const v = toView(step);
  if (v) out.push(v);
  return out;
}

// ---------------------------------------------------------------- editing state for the generators

/** An edit in UTF-16 indices of the current text; converted to bytes when committed. */
interface CharEdit {
  from: number;
  to: number;
  insert: string;
}

const TEXT_FILE = /\.(tex|ltx|bib|sty|cls|dtx|ins|cfg|def|bbx|cbx|lbx|lua|py|txt|toml|md|ist|bst|c|h|js|ts|json|csv)$/i;
const TEX_FILE = /\.(tex|ltx)$/i;

/** Files the generators may edit: known text extensions whose bytes are valid UTF-8. */
export function textFiles(files: ReadonlyMap<string, Uint8Array>): string[] {
  return [...files.keys()].filter((p) => TEXT_FILE.test(p) && decodeUtf8(files.get(p) as Uint8Array) !== null).sort();
}

interface UndoRecord {
  file: string;
  after: string;
  inverse: CharEdit[];
}

class State {
  readonly binary = new Map<string, Uint8Array>();
  readonly texts = new Map<string, string>();
  readonly versions = new Map<string, number>();
  readonly base: ReadonlyMap<string, Uint8Array>;
  readonly undo: UndoRecord[] = [];

  constructor(base: ReadonlyMap<string, Uint8Array>) {
    this.base = base;
    const text = new Set(textFiles(base));
    for (const path of [...base.keys()].sort()) {
      const bytes = base.get(path) as Uint8Array;
      if (text.has(path)) this.texts.set(path, decodeUtf8(bytes) as string);
      else this.binary.set(path, bytes);
      this.versions.set(path, 0);
    }
  }

  exists(path: string): boolean {
    return this.texts.has(path) || this.binary.has(path);
  }

  text(path: string): string {
    const t = this.texts.get(path);
    if (t === undefined) throw new Error(`no text file ${path}`);
    return t;
  }

  textPaths(filter: RegExp = TEXT_FILE): string[] {
    return [...this.texts.keys()].filter((p) => filter.test(p)).sort();
  }

  nextVersion(path: string): number {
    const v = (this.versions.get(path) ?? 0) + 1;
    this.versions.set(path, v);
    return v;
  }

  /** Commit edits to a text file; returns the change. Edits must be ascending and non-overlapping. */
  edit(path: string, edits: CharEdit[], record = true): ScriptChange {
    const old = this.text(path);
    const sorted = [...edits].sort((a, b) => a.from - b.from || a.to - b.to);
    let last = 0;
    for (const e of sorted) {
      if (e.from < last || e.to < e.from || e.to > old.length) throw new Error(`bad edit [${e.from}, ${e.to}) in ${path}`);
      last = e.to;
    }
    // Byte offsets, computed incrementally in one pass over the old text.
    const out: ScriptEdit[] = [];
    let ci = 0;
    let bi = 0;
    const advance = (to: number): number => {
      bi += utf8Length(old.slice(ci, to));
      ci = to;
      return bi;
    };
    for (const e of sorted) {
      const from = advance(e.from);
      const to = advance(e.to);
      out.push({ from, to, insert: e.insert });
    }
    let next = '';
    let src = 0;
    const inverse: CharEdit[] = [];
    for (const e of sorted) {
      next += old.slice(src, e.from);
      inverse.push({ from: next.length, to: next.length + e.insert.length, insert: old.slice(e.from, e.to) });
      next += e.insert;
      src = e.to;
    }
    next += old.slice(src);
    this.texts.set(path, next);
    if (record) this.undo.push({ file: path, after: next, inverse });
    if (this.undo.length > 50) this.undo.shift();
    return { file: path, version: this.nextVersion(path), edits: out };
  }

  write(path: string, text: string): ScriptChange {
    this.binary.delete(path);
    this.texts.set(path, text);
    return { file: path, version: this.nextVersion(path), text };
  }

  remove(path: string): ScriptChange {
    this.texts.delete(path);
    this.binary.delete(path);
    return { file: path, version: this.nextVersion(path), deleted: true };
  }
}

// ---------------------------------------------------------------- reading TeX sources

interface Line {
  /** Index of the first character. */
  start: number;
  /** Index just past the last character, before the line ending. */
  end: number;
  /** Index of the next line's start (end plus the length of the line ending). */
  next: number;
}

/** Lines, with LF, CR LF and bare CR all ending a line. A last line with no ending is included. */
export function splitLines(text: string): Line[] {
  const out: Line[] = [];
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c === 10 || c === 13) {
      const next = c === 13 && text.charCodeAt(i + 1) === 10 ? i + 2 : i + 1;
      out.push({ start, end: i, next });
      start = next;
      i = next - 1;
    }
  }
  if (start < text.length) out.push({ start, end: text.length, next: text.length });
  return out;
}

/** The line ending the file mostly uses. */
function lineEnding(text: string): string {
  const crlf = (text.match(/\r\n/g) ?? []).length;
  const cr = (text.match(/\r(?!\n)/g) ?? []).length;
  const lf = (text.match(/(?<!\r)\n/g) ?? []).length;
  return crlf > lf && crlf >= cr ? '\r\n' : cr > lf ? '\r' : '\n';
}

/** Index of the first unescaped '%' in a line, or the line's length. */
function commentStart(line: string): number {
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === '\\') i++;
    else if (c === '%') return i;
  }
  return line.length;
}

/** Net brace depth of a stretch of TeX, ignoring escaped braces. Comments are not skipped. */
function braceBalance(s: string): number {
  let d = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '\\') i++;
    else if (c === '{') d++;
    else if (c === '}') d--;
  }
  return d;
}

/**
 * Constructs whose damage can stop a run outright or loop forever: a missing file, a package or
 * class that is not there, a verbatim environment or conditional left open, an environment whose
 * `\end` no longer matches (inside a beamer frame, an amsmath display or a float that swallows
 * the rest of the file), the end of the document, a macro definition. Lines containing them, or
 * with unbalanced braces, are never touched by the fuzzer unless fatal edits are allowed.
 */
const FRAGILE = new RegExp(
  [
    '\\\\(?:begin|end)\\s*\\{',
    '\\\\(?:input|include|includeonly|InputIfFileExists|IfFileExists|lstinputlisting|verbatiminput|includegraphics|graphicspath|bibliography|addbibresource|usepackage|RequirePackage|documentclass|LoadClass|usetikzlibrary|usepgfplotslibrary|usetheme|usecolortheme|usefonttheme|useinnertheme|useoutertheme|directlua|luaexec|iffalse|iftrue|if[a-zA-Z@]*|fi|else|or|loop|repeat|makeatletter|makeatother|bye|csname|endcsname|def|edef|gdef|xdef|let|futurelet|expandafter|catcode|newcommand|renewcommand|providecommand|DeclareRobustCommand|Declare[A-Za-z]*|NewDocumentCommand|RenewDocumentCommand|newenvironment|renewenvironment|halign|valign|openout|openin|read|write|closeout|immediate|newwrite|verb|lstinline|setmainfont|setsansfont|setmonofont|setmathfont|newfontfamily|fontspec|dump|special|pdfliteral|tracingall|ExplSyntaxOn|ExplSyntaxOff|makeindex|makeglossaries|printindex|printglossaries|tikz|draw|node|path|fill|filldraw|shade|clip|coordinate|foreach|addplot|addplot3|pgf[a-zA-Z@]*)(?![a-zA-Z@])',
    '\\\\end(?![a-zA-Z@]|\\s*\\{)',
  ].join('|'),
);

function isFragile(line: string): boolean {
  if (FRAGILE.test(line)) return true;
  const c = commentStart(line);
  return braceBalance(line.slice(0, c)) !== 0 || braceBalance(line.slice(c)) !== 0;
}

/** Commands that load files and may spread their arguments over several lines. */
const LOADER = /\\(?:usepackage|RequirePackage|documentclass|LoadClass|usetikzlibrary|usepgfplotslibrary|use(?:inner|outer|color|font)?theme|setmainfont|setsansfont|setmonofont|setmathfont|newfontfamily|fontspec)\s*(?:\[[^\]]*\]\s*)?(?:\{[^{}]*\})?(?:\s*\[[^\]]*\])?/g;

/**
 * Regions where any damage is dangerous: TikZ and pgfplots code, where a stray paragraph break
 * or a broken key can loop forever or skip to the end of the file; page-breaking tables, whose
 * damaged heads loop; and key-value settings.
 */
const PICTURE = /\\begin\s*\{(tikzpicture|pgfpicture|axis|semilogxaxis|semilogyaxis|loglogaxis|polaraxis|groupplot|tikzcd|forest|circuitikz|longtable\*?|xltabular|supertabular|longtabu)\}[\s\S]*?\\end\s*\{\1\}/g;
const SETTINGS = /\\(?:tikzset|pgfplotsset|pgfkeys|tikzstyle|lstset|hypersetup|geometry|sisetup|setbeamertemplate|setbeamercolor|setbeamerfont|captionsetup)\s*(?:\[[^\]]*\]\s*)?\{/g;

/** Per line of `splitLines(text)`: is it fragile, on its own or as part of a fragile region? */
function fragileFlags(text: string, lines: readonly Line[]): boolean[] {
  const flags = lines.map((l) => isFragile(text.slice(l.start, l.end)));
  const mark = (a: number, b: number): void => {
    lines.forEach((l, i) => {
      if (l.start < b && l.next > a) flags[i] = true;
    });
  };
  for (const m of text.matchAll(LOADER)) mark(m.index as number, (m.index as number) + m[0].length);
  for (const m of text.matchAll(PICTURE)) mark(m.index as number, (m.index as number) + m[0].length);
  for (const m of text.matchAll(SETTINGS)) {
    // To the brace that closes the argument.
    let depth = 0;
    let end = text.length;
    for (let i = (m.index as number) + m[0].length - 1; i < text.length; i++) {
      const c = text[i];
      if (c === '\\') i++;
      else if (c === '{') depth++;
      else if (c === '}' && --depth === 0) {
        end = i + 1;
        break;
      }
    }
    mark(m.index as number, end);
  }
  return flags;
}

/** Index range of the document body: after `\begin{document}`'s line, before `\end{document}`'s. */
function body(text: string): { from: number; to: number } {
  const b = /\\begin\s*\{document\}[^\n\r]*(\r\n|\r|\n)?/.exec(text);
  const e = /(^|[\n\r])[^\n\r%]*\\end\s*\{document\}/.exec(text);
  const bye = /(^|[\n\r])\s*\\bye\b/.exec(text);
  const from = b ? b.index + b[0].length : 0;
  let to = text.length;
  if (e && e.index >= from) to = e.index + e[1]!.length;
  else if (bye && bye.index >= from) to = bye.index + bye[1]!.length;
  return { from, to };
}

const SAFE_ENVS = new Set(['document', 'frame', 'multicols', 'abstract', 'quote', 'quotation', 'center', 'flushleft', 'flushright', 'proof']);

/** Is index `at` (a line start) at brace depth 0 and only inside environments a paragraph may sit in? */
function topLevel(text: string, at: number, broken: boolean): boolean {
  let depth = 0;
  const envs: string[] = [];
  const re = /\\(begin|end)\s*\{([^}]*)\}|\\.|%[^\n\r]*|[{}]/gs;
  re.lastIndex = 0;
  for (let m = re.exec(text); m && m.index < at; m = re.exec(text)) {
    const s = m[0];
    if (m[1] === 'begin') envs.push(m[2] as string);
    else if (m[1] === 'end') {
      const k = envs.lastIndexOf(m[2] as string);
      if (k >= 0) envs.length = k;
    } else if (s === '{') depth++;
    else if (s === '}') depth--;
  }
  // beamer collects a frame's body up to \end{frame}: an unbalanced brace there swallows the file.
  return depth === 0 && envs.every((e) => SAFE_ENVS.has(e.replace(/\*$/, '')) && !(broken && e === 'frame'));
}

function labelsIn(state: State): string[] {
  const out = new Set<string>();
  for (const p of state.textPaths(TEX_FILE)) for (const m of state.text(p).matchAll(/\\label\{([^{}%\\]+)\}/g)) out.add(m[1] as string);
  return [...out].sort();
}

function bibKeysIn(state: State): string[] {
  const out = new Set<string>();
  for (const p of state.textPaths(/\.bib$/i)) for (const m of state.text(p).matchAll(/@(?!comment|string|preamble)\w+\s*\{\s*([^,\s{}]+)\s*,/gi)) out.add(m[1] as string);
  return [...out].sort();
}

function isPlain(state: State): boolean {
  return !state.textPaths(TEX_FILE).some((p) => /\\documentclass/.test(state.text(p)));
}

function indentOf(line: string): string {
  return /^[ \t]*/.exec(line)?.[0] ?? '';
}

function codePoints(s: string): number {
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0xdc00 || c > 0xdfff) n++;
  }
  return n;
}

/** Move an index off the second half of a surrogate pair. */
function snap(text: string, i: number): number {
  return i > 0 && i < text.length && (text.charCodeAt(i) & 0xfc00) === 0xdc00 ? i - 1 : i;
}

// ---------------------------------------------------------------- text to type and paste

/** Paragraphs to type. Those marked plain use nothing that plain TeX lacks. */
const PARAGRAPHS: Array<{ text: string; plain: boolean }> = [
  { plain: true, text: 'A compositor setting type by hand picked each letter from the case, upside down and from left to right, and could set about fifteen hundred letters an hour.' },
  { plain: true, text: 'The tide at London Bridge turns about fifty minutes later each day, because the Moon returns to the same place in the sky about fifty minutes later than it did the day before.' },
  { plain: true, text: 'If the series $1 + 1/4 + 1/9 + \\cdots$ converges, its sum must lie between $1.6$ and $1.7$, and Euler showed that it is exactly $\\pi^2/6$.' },
  { plain: false, text: 'The \\emph{first} proof was not the shortest: it took three pages, used the product formula for the sine, and left a gap that was closed only a century later.' },
  { plain: false, text: 'We write $f(x) = \\sum_{k=0}^{n} a_k x^k$ and ask how quickly $\\lvert f(x) \\rvert$ can grow when every coefficient lies between $-1$ and~$1$.' },
  { plain: true, text: 'Café owners in Zürich complained that the new clocks ran fast in winter and slow in summer — exactly what a brass pendulum does as it shrinks and grows.' },
  { plain: false, text: 'Section~\\ref{sec:intro} gave the definition; here we need only the fact that a break at a hyphen costs more than a break at a space, and that two in a row cost more still.' },
  { plain: true, text: 'Every page has a top and a bottom, and the art of making pages is mostly the art of deciding what to do when a paragraph does not fit between them.' },
  { plain: false, text: 'The values in the table are rounded to three places,\\footnote{The unrounded values are in the appendix.} which is more than the instrument could measure.' },
  { plain: true, text: 'Nobody remembers who first called it a “widow”, but the name stuck: a single line, alone at the top of a page, separated from the paragraph it belongs to.' },
  { plain: false, text: 'With \\textbf{bold} headings and \\textit{italic} captions the page looked busy, so the designer took both away and used small capitals for everything.' },
  { plain: true, text: 'The naïve estimate gives $n^2$ comparisons; sorting first brings it down to $n \\log n$, and for the sizes in question that is the difference between a second and a day.' },
];

/** Well-formed fragments to paste. `{label}` and `{key}` are filled from the document. */
const VALID_LATEX = [
  'A pasted paragraph that says very little, at some length, so that it takes up a few lines and moves everything after it down the page.',
  '\\begin{itemize}\n  \\item A first point.\n  \\item A second point, longer than the first.\n\\end{itemize}',
  '\\begin{equation}\n  e^{i\\pi} + 1 = 0\n\\end{equation}',
  '\\[ \\sum_{k=1}^{n} k = \\frac{n(n+1)}{2} \\]',
  'A sentence with a footnote.\\footnote{The footnote has a sentence of its own.} Then another.',
  '\\begin{center}\n  \\rule{4cm}{1.5cm}\n\\end{center}',
  '\\begin{figure}[htbp]\n  \\centering\n  \\rule{0.5\\linewidth}{2cm}\n  \\caption{A pasted figure.}\n\\end{figure}',
  '\\begin{tabular}{ll}\n  left & right \\\\\n  below & beside\n\\end{tabular}',
  'Café, naïve, Zürich — “quoted” text with an apostrophe’s worth of Unicode.',
  'See page~\\pageref{{label}} for what \\ref{{label}} says.',
  'As \\cite{{key}} showed, and as nobody has since denied.',
  '\\section{A pasted section}\nIt has one short paragraph.',
  '\\noindent\\textbf{Note.} A paragraph with a bold run-in heading.',
];

const VALID_PLAIN = [
  'A pasted paragraph that says very little, at some length, so that it takes up a few lines and moves everything after it down the page.',
  '$$ a^2 + b^2 = c^2 $$',
  '{\\bf Bold} and {\\it italic} and {\\tt typewriter} text in one line.',
  '\\centerline{A centred line}',
  'A sentence with a footnote.\\footnote{*}{The footnote has a sentence of its own.} Then another.',
  '\\noindent A paragraph without indentation, and $x_1 + x_2$ in it.',
];

/** Broken fragments that make errors but let the run continue. */
const BROKEN = [
  '{\\itshape a group that is never closed',
  'a closing brace with nothing to close}',
  '\\end{itemize}',
  '\\begin{itemize}\n  \\item a list that is never ended',
  '\\frobnicate{an undefined command}',
  'superscript x^2 outside mathematics',
  '$mathematics that is never closed',
  'an ampersand & where none belongs',
  'a reference to \\ref{no:such:label} and a citation of \\cite{nobody2099}',
  '\\\\ a line break with no line to end',
  '\\hbox to 2cm{this box is much too narrow for what is in it}',
  '\\label{fuzz:twice}\\label{fuzz:twice}',
  'a snowman ☃ that pdfTeX has no glyph for',
  '\\end{document}',
];

/** Broken fragments that stop the run (docs/04 §11) or exhaust TeX's memory. */
const FATAL = [
  '\\input{no-such-file}',
  '\\begin{verbatim}\nverbatim text that is never ended',
  '\\iffalse never closed',
  '\\textbf{an argument that runs to the end of the file',
  '\\def\\fuzzloop{\\fuzzloop\\fuzzloop}\\fuzzloop',
];

const SNIPPETS = [' ', 'the ', 'e', 'type ', 'é', '—', '’', '~', '--', '\\,', '{}', '$x$', '\\emph{new}', 'and ', '0', '.', ', ', 'Zürich ', '\\relax ', 'ß'];

const WORDS = ['measure', 'paragraph', 'line', 'page', 'river', 'clock', 'number', 'quietly', 'never', 'Ä', 'œuvre'];

function fillFragment(rng: Rng, s: string, labels: readonly string[], keys: readonly string[]): string | null {
  if (s.includes('{label}') && labels.length === 0) return null;
  if (s.includes('{key}') && keys.length === 0) return null;
  return s.replaceAll('{label}', labels.length ? rng.pick(labels) : '').replaceAll('{key}', keys.length ? rng.pick(keys) : '');
}

function pause(rng: Rng): number {
  const band = rng.weighted<[number, number]>([
    [[0, 20], 30],
    [[20, 200], 35],
    [[200, 1500], 25],
    [[1500, 6000], 8],
    [[6000, 20000], 2],
  ]);
  return rng.int(band[0], band[1]);
}

function keystrokeDelay(rng: Rng, ch: string): number {
  const base = rng.weighted<[number, number]>([
    [[50, 180], 70],
    [[180, 600], 25],
    [[600, 2500], 5],
  ]);
  const extra = ch === ' ' ? 30 : ch === '\n' ? 300 : /[.,;:]/.test(ch) ? 120 : 0;
  return rng.int(base[0], base[1]) + extra;
}

const NEIGHBOURS: Record<string, string> = {
  a: 'qsz', b: 'vgn', c: 'xdv', d: 'sfe', e: 'wrd', f: 'dgr', g: 'fht', h: 'gjy', i: 'uok', j: 'hku', k: 'jli', l: 'ko', m: 'nj',
  n: 'bmh', o: 'ipl', p: 'ol', q: 'wa', r: 'etf', s: 'adw', t: 'ryg', u: 'yij', v: 'cbf', w: 'qes', x: 'zcs', y: 'tuh', z: 'xa',
};

// ---------------------------------------------------------------- synthetic typing

export interface TypingOptions {
  seed: number;
  /** How many places to type at; each gets one paragraph or sentence. Default 6. */
  bursts?: number;
  /** Paragraphs to type instead of the built-in ones. */
  paragraphs?: readonly string[];
  /** Files to type into; default every .tex file. */
  files?: readonly string[];
  /** Probability of a typo per letter, corrected with backspaces. Default 0.03. */
  typo?: number;
  /** The editor closes `{` as it is typed and types over the `}`. Default true. */
  autoClose?: boolean;
  /** Hard-wrap column (docs/09): a line that grows past it is broken at a space. Null: off. Default 80. */
  wrap?: number | null;
  document?: string;
}

/**
 * Typing: characters of a paragraph inserted one at a time, with typos corrected by backspace, at
 * random places in random files. One keystroke is one step; when the line passes the wrap column
 * the keystroke's change also replaces an earlier space with a line break, as hard wrap does.
 */
export function typingScript(files: ReadonlyMap<string, Uint8Array>, options: TypingOptions): EditScript {
  const rng = new Rng(options.seed);
  const state = new State(files);
  const typo = options.typo ?? 0.03;
  const autoClose = options.autoClose ?? true;
  const wrap = options.wrap === undefined ? 80 : options.wrap;
  const plain = isPlain(state);
  const pool = options.paragraphs ?? PARAGRAPHS.filter((p) => p.plain || !plain).map((p) => p.text);
  const targets = (options.files ?? state.textPaths(TEX_FILE)).filter((p) => state.texts.has(p)).sort();
  const steps: Step[] = [];
  if (targets.length === 0 || pool.length === 0) return finish('typing', options, files, steps);

  let carry = 0; // delay of keystrokes that changed nothing, added to the next step
  for (let b = 0; b < (options.bursts ?? 6); b++) {
    const file = rng.pick(targets);
    const place = typingPlace(rng, state.text(file));
    if (!place) continue;
    let cursor = place.at;
    let pendingClosers = 0;
    let first = true;
    const paragraph = rng.pick(pool);
    let text: string;
    if (place.mode === 'insert') {
      const sentences = paragraph.split(/(?<=\.) /);
      text = `${rng.pick(sentences)} `;
    } else if (place.mode === 'append') text = ` ${paragraph}`;
    else text = `\n\n${paragraph}`;

    // Expand into keystrokes, with typos and their corrections.
    const keys: Array<{ type: 'char'; ch: string } | { type: 'backspace' }> = [];
    const chars = Array.from(text);
    for (let i = 0; i < chars.length; i++) {
      const ch = chars[i] as string;
      const n = NEIGHBOURS[ch.toLowerCase()];
      if (n && rng.chance(typo)) {
        keys.push({ type: 'char', ch: n[rng.int(0, n.length - 1)] as string });
        let more = 0;
        while (more < 2 && rng.chance(0.5) && i + more + 1 < chars.length && /[a-z]/i.test(chars[i + more + 1] as string)) {
          keys.push({ type: 'char', ch: chars[i + more + 1] as string });
          more++;
        }
        for (let k = 0; k <= more; k++) keys.push({ type: 'backspace' });
      }
      keys.push({ type: 'char', ch });
    }

    for (const key of keys) {
      const cur = state.text(file);
      const delay = carry + (first ? rng.int(1000, 8000) : keystrokeDelay(rng, key.type === 'char' ? key.ch : ''));
      carry = 0;
      let change: ScriptChange;
      let newline = false;
      if (key.type === 'backspace') {
        if (cursor === 0) continue;
        const prev = snap(cur, cursor - 1);
        if (cur[prev] === '{' && cur[cursor] === '}' && pendingClosers > 0) {
          change = state.edit(file, [{ from: prev, to: cursor + 1, insert: '' }], false);
          pendingClosers--;
        } else change = state.edit(file, [{ from: prev, to: cursor, insert: '' }], false);
        cursor = prev;
      } else {
        const ch = key.ch;
        if (ch === '}' && pendingClosers > 0 && cur[cursor] === '}') {
          cursor++;
          pendingClosers--;
          carry = delay;
          continue;
        }
        const lineStart = Math.max(cur.lastIndexOf('\n', cursor - 1), cur.lastIndexOf('\r', cursor - 1)) + 1;
        const lineText = cur.slice(lineStart, cursor);
        const indent = indentOf(lineText);
        let insert = ch === '{' && autoClose ? '{}' : ch === '\n' ? `\n${indent}` : ch;
        const edits: CharEdit[] = [];
        if (ch === '\n') newline = true;
        else if (wrap !== null && codePoints(lineText) + 1 > wrap) {
          // Hard wrap: break at the last space that leaves the line within the column, never
          // inside a comment or a line with \verb.
          const typed = lineText + ch;
          const limit = Math.min(commentStart(typed), typed.length);
          let breakAt = -1;
          if (!typed.includes('\\verb')) {
            for (let k = limit - 1; k > indent.length; k--) {
              if (typed[k] === ' ' && codePoints(typed.slice(0, k)) <= wrap) {
                breakAt = k;
                break;
              }
            }
          }
          if (breakAt === lineText.length) insert = `\n${indent}`; // the typed space itself
          else if (breakAt >= 0) edits.push({ from: lineStart + breakAt, to: lineStart + breakAt + 1, insert: `\n${indent}` });
          if (breakAt >= 0) newline = true;
        }
        edits.push({ from: cursor, to: cursor, insert });
        change = state.edit(file, edits, false);
        const shift = edits.length === 2 ? indent.length : 0;
        cursor += shift + (insert === '{}' ? 1 : insert.length);
        if (insert === '{}') pendingClosers++;
      }
      const step: Step = { delay, changes: [change] };
      if (first) step.op = `type: ${place.mode}`;
      if (first || newline) step.view = { pages: null, cursor: { file, offset: byteOffset(state.text(file), cursor) }, follow: true };
      steps.push(step);
      first = false;
    }
  }
  return finish('typing', options, files, steps);
}

/** Where to type: the end of a prose line, a word boundary inside one, or a new paragraph. */
function typingPlace(rng: Rng, text: string): { at: number; mode: 'append' | 'insert' | 'paragraph' } | null {
  const { from, to } = body(text);
  const all = splitLines(text);
  const flags = fragileFlags(text, all);
  const lines = all.filter((l, i) => l.start >= from && l.end <= to && !flags[i]);
  const prose = lines.filter((l) => {
    const s = text.slice(l.start, l.end);
    return /^\s*[A-Za-z(`]/.test(s) && commentStart(s) === s.length;
  });
  const usable = prose.length ? prose : lines.filter((l) => l.end > l.start && !/^\s*%/.test(text.slice(l.start, l.end)));
  if (usable.length === 0) return null;
  const line = rng.pick(usable);
  const mode = rng.weighted<'append' | 'insert' | 'paragraph'>([
    ['append', 55],
    ['insert', 25],
    ['paragraph', prose.length ? 20 : 0],
  ]);
  if (mode === 'insert') {
    const s = text.slice(line.start, line.end);
    const spaces: number[] = [];
    for (let i = indentOf(s).length; i < s.length; i++) if (s[i] === ' ') spaces.push(i + 1);
    if (spaces.length) return { at: line.start + rng.pick(spaces), mode };
  }
  return { at: line.end, mode: mode === 'insert' ? 'append' : mode };
}

// ---------------------------------------------------------------- fuzzed edits

export interface FuzzOptions {
  seed: number;
  /** Number of steps. Default 150. */
  steps?: number;
  /** Also make edits that stop the run (missing \input, unclosed verbatim, …). Default false. */
  allowFatal?: boolean;
  /** The main file and any others never to delete or rename. */
  protect?: readonly string[];
  /** The manifest's alternatives, swapped in as whole-option replacements. */
  alternatives?: readonly Alternative[];
  /** Roughly how many pages the document has, for views. Default 10. */
  pages?: number;
  document?: string;
}

type Op = (ctx: FuzzContext) => { changes: ScriptChange[]; view?: ScriptView } | null;

interface FuzzContext {
  rng: Rng;
  state: State;
  options: FuzzOptions;
  allowFatal: boolean;
  plain: boolean;
  protect: Set<string>;
  created: Set<string>;
  deleted: Map<string, string>;
  counter: { n: number };
}

/**
 * Fuzzed edits: random insertions, deletions, line joins and splits, pastes of TeX fragments
 * (some broken: unbalanced braces, a stray \end, an undefined command), re-wrapped paragraphs,
 * commented lines, changed line endings, undo, the manifest's alternatives, file creation,
 * deletion and renaming, .bib edits, view changes and pauses of every length.
 *
 * Unless `allowFatal`, edits keep away from constructs whose damage stops the run, so that every
 * state can be compared page by page; this is a heuristic, not a guarantee (docs/12 §2 compares
 * fatal states too).
 */
export function fuzzScript(files: ReadonlyMap<string, Uint8Array>, options: FuzzOptions): EditScript {
  const rng = new Rng(options.seed);
  const state = new State(files);
  const ctx: FuzzContext = {
    rng,
    state,
    options,
    allowFatal: options.allowFatal ?? false,
    plain: isPlain(state),
    protect: new Set(options.protect ?? []),
    created: new Set(),
    deleted: new Map(),
    counter: { n: 0 },
  };
  const ops: Array<[string, Op, number]> = [
    ['insert', opInsert, 14],
    ['delete', opDelete, 10],
    ['join', opJoin, 5],
    ['split', opSplit, 6],
    ['paste', opPaste, 8],
    ['paste-broken', opPasteBroken, 6],
    ['refill', opRefill, 4],
    ['comment', opComment, 4],
    ['line-ending', opLineEnding, 3],
    ['undo', opUndo, 6],
    ['alternative', opAlternative, (options.alternatives ?? []).length ? 4 : 0],
    ['create', opCreate, 2],
    ['delete-file', opDeleteFile, 2],
    ['rename', opRename, 2],
    ['restore', opRestore, 1],
    ['bib', opBib, state.textPaths(/\.bib$/i).length ? 5 : 0],
    ['view', opView, 4],
    ['replace', opReplace, 2],
  ];
  const steps: Step[] = [];
  const total = options.steps ?? 150;
  let guard = 0;
  while (steps.length < total && guard++ < total * 50) {
    const batch = rng.chance(0.15) ? rng.int(2, 3) : 1;
    const changes: ScriptChange[] = [];
    let view: ScriptView | undefined;
    const names: string[] = [];
    for (let k = 0; k < batch; k++) {
      for (let attempt = 0; attempt < 20; attempt++) {
        const [name, op] = rng.weighted(ops.map(([n, f, w]) => [[n, f] as const, w] as const));
        // A view goes last in its step, so that it points into the files as the step leaves them.
        if (name === 'view' && k < batch - 1) continue;
        const r = op(ctx);
        if (!r) continue;
        changes.push(...r.changes);
        if (r.view) view = r.view;
        names.push(name);
        break;
      }
    }
    if (changes.length === 0 && !view) continue;
    const step: Step = { delay: pause(rng), changes, op: names.join(' + ') };
    if (view) step.view = view;
    steps.push(step);
  }
  return finish('fuzz', options, files, steps);
}

/** Fuzz options for a corpus document: its alternatives, its job mains protected, its page count. */
export function manifestFuzzOptions(m: Manifest): Pick<FuzzOptions, 'protect' | 'alternatives' | 'pages' | 'document'> {
  const out: Pick<FuzzOptions, 'protect' | 'alternatives' | 'pages' | 'document'> = {
    protect: manifestJobs(m).map((j) => j.main),
    pages: Math.max(1, m.pages),
    document: m.name,
  };
  if (m.alternatives) out.alternatives = m.alternatives;
  return out;
}

function finish(kind: 'typing' | 'fuzz', options: TypingOptions | FuzzOptions, files: ReadonlyMap<string, Uint8Array>, steps: Step[]): EditScript {
  const opts: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(options)) if (k !== 'seed' && k !== 'document' && v !== undefined) opts[k] = v;
  const script: EditScript = { format: SCRIPT_FORMAT, version: 1, kind, seed: options.seed, base: baseHashes(files), steps };
  if (options.document) script.document = options.document;
  if (Object.keys(opts).length) script.options = opts;
  return script;
}

/** Text files the fuzzer may edit, weighted towards TeX sources. */
function pickFile(ctx: FuzzContext, filter: RegExp = TEXT_FILE): string | null {
  const paths = ctx.state.textPaths(filter);
  if (paths.length === 0) return null;
  return ctx.rng.weighted(paths.map((p) => [p, TEX_FILE.test(p) ? 6 : /\.bib$/i.test(p) ? 2 : 1] as const));
}

/** Lines that may be edited: all of them if fatal edits are allowed, else the non-fragile ones. */
function editableLines(ctx: FuzzContext, text: string): Line[] {
  const lines = splitLines(text);
  if (ctx.allowFatal) return lines;
  const flags = fragileFlags(text, lines);
  return lines.filter((_, i) => !flags[i]);
}

/** After edits, are the lines they touch still safe? Always true when fatal edits are allowed. */
function stillSafe(ctx: FuzzContext, text: string, edits: readonly CharEdit[]): boolean {
  if (ctx.allowFatal) return true;
  let next = '';
  let src = 0;
  const spans: Array<[number, number]> = [];
  for (const e of [...edits].sort((a, b) => a.from - b.from)) {
    next += text.slice(src, e.from);
    spans.push([next.length, next.length + e.insert.length]);
    next += e.insert;
    src = e.to;
  }
  next += text.slice(src);
  for (const [a, b] of spans) {
    const start = Math.max(next.lastIndexOf('\n', a - 1), next.lastIndexOf('\r', a - 1)) + 1;
    let end = b;
    while (end < next.length && next[end] !== '\n' && next[end] !== '\r') end++;
    for (const line of next.slice(start, end).split(/\r\n|\r|\n/)) if (isFragile(line)) return false;
  }
  return true;
}

function tryEdit(ctx: FuzzContext, file: string, edits: CharEdit[]): { changes: ScriptChange[] } | null {
  if (!stillSafe(ctx, ctx.state.text(file), edits)) return null;
  return { changes: [ctx.state.edit(file, edits)] };
}

/**
 * Is index `i` just after a backslash or inside a control word? An edit there makes a different
 * command (`\label` with "and " inserted after the backslash becomes `\and label`), which can
 * be any primitive at all.
 */
function inControlWord(text: string, i: number): boolean {
  let k = i - 1;
  while (k >= 0 && /[A-Za-z@]/.test(text[k] as string)) k--;
  return k >= 0 && text[k] === '\\';
}

/** A random index inside an editable line (at its end included), never inside a control word. */
function randomPoint(ctx: FuzzContext, text: string): number | null {
  const lines = editableLines(ctx, text);
  if (lines.length === 0) return null;
  for (let attempt = 0; attempt < 8; attempt++) {
    const l = ctx.rng.pick(lines);
    const i = snap(text, ctx.rng.int(l.start, l.end));
    if (ctx.allowFatal || !inControlWord(text, i)) return i;
  }
  return null;
}

const opInsert: Op = (ctx) => {
  const file = pickFile(ctx);
  if (!file) return null;
  const text = ctx.state.text(file);
  const at = randomPoint(ctx, text);
  if (at === null) return null;
  const r = ctx.rng;
  const insert = r.chance(0.7) ? r.pick(SNIPPETS) : `${r.pick(WORDS)} `;
  return tryEdit(ctx, file, [{ from: at, to: at, insert }]);
};

const opDelete: Op = (ctx) => {
  const file = pickFile(ctx);
  if (!file) return null;
  const text = ctx.state.text(file);
  const at = randomPoint(ctx, text);
  if (at === null) return null;
  const r = ctx.rng;
  const len = r.weighted([[1, 40], [r.int(2, 12), 35], [r.int(13, 200), 20], [r.int(201, 2000), 5]] as const);
  const to = snap(text, Math.min(text.length, at + len));
  if (to <= at) return null;
  if (!ctx.allowFatal && inControlWord(text, to)) return null;
  const gone = text.slice(at, to);
  if (!ctx.allowFatal) {
    // Every line the deletion touches must be editable, and what goes must be brace-balanced.
    if (braceBalance(gone) !== 0) return null;
    const lines = splitLines(text);
    const flags = fragileFlags(text, lines);
    for (const [i, l] of lines.entries()) if (l.next > at && l.start < to && flags[i]) return null;
  }
  return tryEdit(ctx, file, [{ from: at, to, insert: '' }]);
};

const opJoin: Op = (ctx) => {
  const file = pickFile(ctx);
  if (!file) return null;
  const text = ctx.state.text(file);
  const lines = splitLines(text);
  const editable = new Set(editableLines(ctx, text).map((l) => l.start));
  const candidates = lines.filter((l, i) => i + 1 < lines.length && l.next > l.end && editable.has(l.start) && editable.has((lines[i + 1] as Line).start));
  if (candidates.length === 0) return null;
  const l = ctx.rng.pick(candidates);
  // Joining with nothing after a control word would make a longer one.
  const glue = ctx.rng.chance(0.7) || (!ctx.allowFatal && inControlWord(text, l.end)) ? ' ' : '';
  return tryEdit(ctx, file, [{ from: l.end, to: l.next, insert: glue }]);
};

const opSplit: Op = (ctx) => {
  const file = pickFile(ctx);
  if (!file) return null;
  const text = ctx.state.text(file);
  const lines = editableLines(ctx, text).filter((l) => l.end - l.start > 10);
  if (lines.length === 0) return null;
  const l = ctx.rng.pick(lines);
  const s = text.slice(l.start, l.end);
  const spaces: number[] = [];
  for (let i = 1; i < s.length; i++) if (s[i] === ' ') spaces.push(l.start + i);
  const eol = lineEnding(text);
  const at = spaces.length && ctx.rng.chance(0.8) ? ctx.rng.pick(spaces) : snap(text, ctx.rng.int(l.start + 1, l.end - 1));
  if (!ctx.allowFatal && inControlWord(text, at)) return null;
  const isSpace = text[at] === ' ';
  return tryEdit(ctx, file, [{ from: at, to: isSpace ? at + 1 : at, insert: eol + indentOf(s) }]);
};

/** Line starts in the body where a paragraph may go: blank lines first, at top level. */
function pastePoints(ctx: FuzzContext, text: string, broken: boolean): number[] {
  const { from, to } = body(text);
  const lines = splitLines(text).filter((l) => l.start >= from && l.start <= to);
  const blank = lines.filter((l) => /^\s*$/.test(text.slice(l.start, l.end)));
  const pool = (blank.length ? blank : lines).map((l) => l.start);
  // topLevel scans from the start of the file, so check only a few candidates.
  const picked = ctx.rng.shuffle([...pool]).slice(0, 8);
  return picked.filter((p) => ctx.allowFatal || topLevel(text, p, broken)).sort((a, b) => a - b);
}

function paste(ctx: FuzzContext, fragment: string, checkSafe: boolean): { changes: ScriptChange[] } | null {
  const file = pickFile(ctx, TEX_FILE);
  if (!file) return null;
  const text = ctx.state.text(file);
  const points = pastePoints(ctx, text, !checkSafe);
  if (points.length === 0) return null;
  const at = ctx.rng.pick(points);
  const eol = lineEnding(text);
  const insert = `${fragment.replaceAll('\n', eol)}${eol}`;
  const edits = [{ from: at, to: at, insert }];
  if (checkSafe && !stillSafe(ctx, text, edits)) return null;
  return { changes: [ctx.state.edit(file, edits)] };
}

const opPaste: Op = (ctx) => {
  const r = ctx.rng;
  const pool = ctx.plain ? VALID_PLAIN : VALID_LATEX;
  const fragment = fillFragment(r, r.pick(pool), labelsIn(ctx.state), bibKeysIn(ctx.state));
  return fragment === null ? null : paste(ctx, fragment, true);
};

const opPasteBroken: Op = (ctx) => {
  const r = ctx.rng;
  const pool = ctx.allowFatal && r.chance(0.3) ? FATAL : BROKEN;
  // Broken fragments are unbalanced on purpose; they go only where that cannot swallow the file.
  return paste(ctx, r.pick(pool), false);
};

const opRefill: Op = (ctx) => {
  const file = pickFile(ctx, TEX_FILE);
  if (!file) return null;
  const text = ctx.state.text(file);
  const lines = splitLines(text);
  const flags = fragileFlags(text, lines);
  const fragile = new Set(lines.filter((_, k) => flags[k]));
  const ok = (l: Line): boolean => {
    const s = text.slice(l.start, l.end);
    return /\S/.test(s) && !s.includes('%') && !/^\s*\\(begin|end|item|section|chapter|subsection|\[|\])/.test(s) && (ctx.allowFatal || !fragile.has(l));
  };
  // Runs of at least two refillable lines: a paragraph, as hard wrap would refill it.
  const runs: Array<[number, number]> = [];
  for (let i = 0; i < lines.length; ) {
    if (!ok(lines[i] as Line)) {
      i++;
      continue;
    }
    let j = i;
    while (j + 1 < lines.length && ok(lines[j + 1] as Line)) j++;
    if (j > i) runs.push([i, j]);
    i = j + 1;
  }
  if (runs.length === 0) return null;
  const [i, j] = ctx.rng.pick(runs);
  const first = lines[i] as Line;
  const indent = indentOf(text.slice(first.start, first.end));
  const start = first.start + indent.length;
  const para = text.slice(start, (lines[j] as Line).end);
  const words = [...para.matchAll(/\S+/g)];
  if (words.length < 2) return null;
  const column = ctx.rng.int(40, 100);
  const eol = lineEnding(text);
  const edits: CharEdit[] = [];
  let col = codePoints(indent) + codePoints((words[0] as RegExpMatchArray)[0]);
  for (let k = 1; k < words.length; k++) {
    const prev = words[k - 1] as RegExpMatchArray;
    const word = words[k] as RegExpMatchArray;
    const gapFrom = start + (prev.index as number) + prev[0].length;
    const gapTo = start + (word.index as number);
    const w = codePoints(word[0]);
    let sep: string;
    if (col + 1 + w > column) {
      sep = eol + indent;
      col = codePoints(indent) + w;
    } else {
      sep = ' ';
      col += 1 + w;
    }
    if (text.slice(gapFrom, gapTo) !== sep) edits.push({ from: gapFrom, to: gapTo, insert: sep });
  }
  if (edits.length === 0) return null;
  return tryEdit(ctx, file, edits);
};

const opComment: Op = (ctx) => {
  const file = pickFile(ctx, TEX_FILE);
  if (!file) return null;
  const text = ctx.state.text(file);
  const lines = editableLines(ctx, text).filter((l) => l.end > l.start);
  if (lines.length === 0) return null;
  const l = ctx.rng.pick(lines);
  const s = text.slice(l.start, l.end);
  const ind = indentOf(s).length;
  if (s.slice(ind).startsWith('%')) {
    const n = s.slice(ind).startsWith('% ') ? 2 : 1;
    return tryEdit(ctx, file, [{ from: l.start + ind, to: l.start + ind + n, insert: '' }]);
  }
  return tryEdit(ctx, file, [{ from: l.start + ind, to: l.start + ind, insert: '% ' }]);
};

const opLineEnding: Op = (ctx) => {
  const file = pickFile(ctx);
  if (!file) return null;
  const text = ctx.state.text(file);
  const r = ctx.rng;
  const mode = r.weighted([['one', 50], ['final', 30], ['all', 20]] as const);
  if (mode === 'all') {
    const to = r.pick(['\n', '\r\n', '\r']);
    const next = text.replace(/\r\n|\r|\n/g, to);
    if (next === text) return null;
    return { changes: [ctx.state.write(file, next)] };
  }
  if (mode === 'final') {
    const m = /(\r\n|\r|\n)$/.exec(text);
    if (m) return { changes: [ctx.state.edit(file, [{ from: text.length - m[0].length, to: text.length, insert: '' }])] };
    return { changes: [ctx.state.edit(file, [{ from: text.length, to: text.length, insert: lineEnding(text) }])] };
  }
  const lines = splitLines(text).filter((l) => l.next > l.end);
  if (lines.length === 0) return null;
  const l = r.pick(lines);
  const old = text.slice(l.end, l.next);
  const choices = ['\n', '\r\n', '\r'].filter((e) => e !== old);
  // A bare CR followed by a line feed would read as one CR LF: keep the line count.
  const insert = r.pick(choices);
  if (insert === '\r' && text[l.next] === '\n') return null;
  return { changes: [ctx.state.edit(file, [{ from: l.end, to: l.next, insert }])] };
};

const opUndo: Op = (ctx) => {
  const rec = ctx.state.undo.pop();
  if (!rec) return null;
  if (!ctx.state.texts.has(rec.file) || ctx.state.text(rec.file) !== rec.after) return null;
  return { changes: [ctx.state.edit(rec.file, rec.inverse, false)] };
};

const opAlternative: Op = (ctx) => {
  const alts = (ctx.options.alternatives ?? []).filter((a) => ctx.state.texts.has(a.file));
  if (alts.length === 0) return null;
  const alt = ctx.rng.pick(alts);
  const text = ctx.state.text(alt.file);
  const present = alt.options.filter((o) => text.split(o).length === 2);
  if (present.length === 0) return null;
  const cur = ctx.rng.pick(present);
  const others = alt.options.filter((o) => o !== cur);
  const at = text.indexOf(cur);
  return { changes: [ctx.state.edit(alt.file, [{ from: at, to: at + cur.length, insert: ctx.rng.pick(others) }])] };
};

/** \input{x}, \include{x}, \bibliography{a,b} …: each argument naming a file, with its span. */
const REFERENCE = /\\(input|include|includeonly|InputIfFileExists|lstinputlisting|verbatiminput|includegraphics|bibliography|addbibresource|subfile)(?![a-zA-Z@])\s*(?:\[[^\]]*\]\s*)?(?:\{([^{}]*)\}|([^\s{}%\\]+))/g;

interface Reference {
  file: string;
  command: string;
  /** Span of the whole command, and of the one name within it. */
  cmdFrom: number;
  cmdTo: number;
  from: number;
  to: number;
}

function referencesTo(state: State, path: string): Reference[] {
  const out: Reference[] = [];
  const stem = path.replace(/\.[^./]*$/, '');
  for (const file of state.textPaths(TEX_FILE)) {
    const text = state.text(file);
    for (const m of text.matchAll(REFERENCE)) {
      const arg = m[2] ?? m[3] ?? '';
      const argStart = (m.index as number) + m[0].lastIndexOf(arg);
      let off = 0;
      for (const part of arg.split(',')) {
        const name = part.trim();
        const at = argStart + off + part.indexOf(name);
        if (name && (name === path || name === stem)) out.push({ file, command: m[1] as string, cmdFrom: m.index as number, cmdTo: (m.index as number) + m[0].length, from: at, to: at + name.length });
        off += part.length + 1;
      }
    }
  }
  return out;
}

/** Is the file's name (with its extension) mentioned anywhere but in references we understand? */
function mentionedElsewhere(state: State, path: string, refs: readonly Reference[]): boolean {
  const name = path.split('/').pop() as string;
  for (const file of state.textPaths()) {
    if (file === path) continue;
    const text = state.text(file);
    let i = text.indexOf(name);
    while (i >= 0) {
      if (!refs.some((r) => r.file === file && i >= r.from && i < r.to)) return true;
      i = text.indexOf(name, i + 1);
    }
  }
  return false;
}

const opCreate: Op = (ctx) => {
  const r = ctx.rng;
  const host = pickFile(ctx, TEX_FILE);
  if (!host) return null;
  const n = ++ctx.counter.n;
  const dir = r.chance(0.3) ? 'fuzz/' : '';
  const path = `${dir}fuzz-${n}.tex`;
  if (ctx.state.exists(path)) return null;
  const pool = ctx.plain ? VALID_PLAIN : VALID_LATEX;
  const body = fillFragment(r, r.pick(pool), labelsIn(ctx.state), bibKeysIn(ctx.state)) ?? pool[0] as string;
  const changes: ScriptChange[] = [ctx.state.write(path, `% Created by the fuzzer.\n${body}\n`)];
  ctx.created.add(path);
  if (r.chance(0.8)) {
    // Read it from a top-level point of some TeX file, in the same step.
    const text = ctx.state.text(host);
    // Where a broken fragment could go too: later edits may break the new file.
    const points = pastePoints(ctx, text, true);
    if (points.length) {
      const at = r.pick(points);
      changes.push(ctx.state.edit(host, [{ from: at, to: at, insert: `\\input{${path.replace(/\.tex$/, '')}}${lineEnding(text)}` }], false));
    }
  }
  return { changes };
};

const opDeleteFile: Op = (ctx) => {
  const r = ctx.rng;
  const kinds = ctx.allowFatal ? TEXT_FILE : /\.(tex|bib)$/i;
  const candidates = ctx.state.textPaths(kinds).filter((p) => !ctx.protect.has(p) && (ctx.created.has(p) || r.chance(0.3)));
  if (candidates.length === 0) return null;
  const path = r.pick(candidates);
  const refs = referencesTo(ctx.state, path);
  if (!ctx.allowFatal && mentionedElsewhere(ctx.state, path, refs)) return null;
  const changes: ScriptChange[] = [];
  if (!ctx.allowFatal || r.chance(0.5)) {
    // Remove the commands that would stop the run without the file; \include and the
    // bibliography commands only warn.
    const byFile = new Map<string, CharEdit[]>();
    for (const ref of refs) {
      if (/^(include|includeonly|bibliography|addbibresource|InputIfFileExists)$/.test(ref.command)) continue;
      const list = byFile.get(ref.file) ?? [];
      if (!list.some((e) => e.from === ref.cmdFrom)) list.push({ from: ref.cmdFrom, to: ref.cmdTo, insert: '' });
      byFile.set(ref.file, list);
    }
    for (const [file, edits] of byFile) changes.push(ctx.state.edit(file, edits, false));
  }
  const old = ctx.state.text(path);
  changes.push(ctx.state.remove(path));
  if (!ctx.created.has(path)) ctx.deleted.set(path, old);
  ctx.created.delete(path);
  return { changes };
};

const opRename: Op = (ctx) => {
  const r = ctx.rng;
  const candidates = ctx.state.textPaths(/\.(tex|bib)$/i).filter((p) => !ctx.protect.has(p));
  if (candidates.length === 0) return null;
  const path = r.pick(candidates);
  const refs = referencesTo(ctx.state, path);
  if (!ctx.allowFatal && mentionedElsewhere(ctx.state, path, refs)) return null;
  const slash = path.lastIndexOf('/');
  const to = `${path.slice(0, slash + 1)}renamed-${++ctx.counter.n}-${path.slice(slash + 1)}`;
  if (ctx.state.exists(to)) return null;
  const text = ctx.state.text(path);
  const changes: ScriptChange[] = [ctx.state.remove(path), ctx.state.write(to, text)];
  const stemFrom = path.replace(/\.[^./]*$/, '');
  const stemTo = to.replace(/\.[^./]*$/, '');
  const byFile = new Map<string, CharEdit[]>();
  for (const ref of refs) {
    if (ref.file === path) continue;
    const name = ctx.state.text(ref.file).slice(ref.from, ref.to);
    const list = byFile.get(ref.file) ?? [];
    list.push({ from: ref.from, to: ref.to, insert: name === stemFrom ? stemTo : to });
    byFile.set(ref.file, list);
  }
  for (const [file, edits] of byFile) changes.push(ctx.state.edit(file, edits, false));
  if (ctx.created.delete(path)) ctx.created.add(to);
  return { changes };
};

/** Does `text` read a file of the base that no longer exists (renamed or deleted since)? */
function dangling(state: State, text: string): boolean {
  for (const m of text.matchAll(REFERENCE)) {
    for (const part of (m[2] ?? m[3] ?? '').split(',')) {
      const name = part.trim();
      for (const p of [name, `${name}.tex`, `${name}.bib`]) if (state.base.has(p) && !state.exists(p)) return true;
    }
  }
  return false;
}

const opRestore: Op = (ctx) => {
  const paths = [...ctx.deleted.keys()].filter((p) => !ctx.state.exists(p)).sort();
  if (paths.length === 0) return null;
  const path = ctx.rng.pick(paths);
  const text = ctx.deleted.get(path) as string;
  ctx.deleted.delete(path);
  return { changes: [ctx.state.write(path, text)] };
};

const opBib: Op = (ctx) => {
  const file = pickFile(ctx, /\.bib$/i);
  if (!file) return null;
  const text = ctx.state.text(file);
  const r = ctx.rng;
  const eol = lineEnding(text);
  const mode = r.weighted([['year', 30], ['title', 25], ['add', 20], ['remove', 15], ['corrupt', 10]] as const);
  if (mode === 'year') {
    const years = [...text.matchAll(/(year\s*=\s*[{"]?)(\d{4})/gi)];
    if (years.length === 0) return null;
    const m = r.pick(years);
    const at = (m.index as number) + (m[1] as string).length;
    return { changes: [ctx.state.edit(file, [{ from: at, to: at + 4, insert: String(r.int(1450, 2030)) }])] };
  }
  if (mode === 'title') {
    const titles = [...text.matchAll(/(title\s*=\s*\{)/gi)];
    if (titles.length === 0) return null;
    const m = r.pick(titles);
    const at = (m.index as number) + (m[1] as string).length;
    return { changes: [ctx.state.edit(file, [{ from: at, to: at, insert: `${r.pick(['New ', 'Revised ', 'Über ', 'Collected '])}` }])] };
  }
  if (mode === 'add') {
    const key = `fuzz${++ctx.counter.n}`;
    const entry = `${eol}@book{${key},${eol}  author    = {Fuzzer, Ann and Müller, Jörg},${eol}  title     = {A Book Added While the Document Was Open},${eol}  publisher = {Nobody},${eol}  year      = {${r.int(1900, 2025)}},${eol}}${eol}`;
    return { changes: [ctx.state.edit(file, [{ from: text.length, to: text.length, insert: entry }])] };
  }
  const entries = [...text.matchAll(/@\w+\s*\{/g)].map((m) => m.index as number);
  if (entries.length === 0) return null;
  const start = r.pick(entries);
  // The entry ends where its braces balance.
  let depth = 0;
  let end = -1;
  for (let i = text.indexOf('{', start); i < text.length; i++) {
    if (text[i] === '{') depth++;
    else if (text[i] === '}' && --depth === 0) {
      end = i + 1;
      break;
    }
  }
  if (end < 0) return null;
  if (mode === 'remove') return { changes: [ctx.state.edit(file, [{ from: start, to: end, insert: '' }])] };
  // corrupt: drop the comma after a field, which BibTeX and biber report and survive.
  const comma = text.slice(start, end).search(/\},\s*[\n\r]/);
  if (comma < 0) return null;
  return { changes: [ctx.state.edit(file, [{ from: start + comma + 1, to: start + comma + 2, insert: '' }])] };
};

const opView: Op = (ctx) => {
  const r = ctx.rng;
  const pages = Math.max(1, ctx.options.pages ?? 10);
  const first = r.int(0, pages - 1);
  const last = Math.min(pages - 1, first + r.int(0, 2));
  let cursor: ScriptView['cursor'] = null;
  const file = pickFile(ctx);
  if (file && r.chance(0.8)) {
    const text = ctx.state.text(file);
    cursor = { file, offset: byteOffset(text, snap(text, r.int(0, text.length))) };
  }
  return { changes: [], view: { pages: r.chance(0.9) ? { first, last } : null, cursor, follow: r.chance(0.5) } };
};

const opReplace: Op = (ctx) => {
  const r = ctx.rng;
  const file = pickFile(ctx);
  if (!file) return null;
  const text = ctx.state.text(file);
  const base = ctx.state.base.get(file);
  const original = base ? decodeUtf8(base) : null;
  if (original !== null && original !== text && r.chance(0.6) && (ctx.allowFatal || !dangling(ctx.state, original))) {
    // As if restored from version control: the same bytes as the base.
    return { changes: [ctx.state.write(file, original)] };
  }
  // As if an editor trimmed trailing whitespace on save.
  const trimmed = text.replace(/[ \t]+(?=\r\n|\r|\n|$)/g, '');
  return { changes: [ctx.state.write(file, trimmed)] };
};
