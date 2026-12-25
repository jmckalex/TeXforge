/**
 * The side bar's own rules for reading and editing (docs/27-ai-side-bar.md §3), on top of the
 * original's window link (assistant-link.ts, docs/23 §8). While Settings say that the side bar's
 * tools are its own (ai.tools: own), what the side bar's server asks to read a buffer (`read`),
 * to edit one (`edit`), to insert at the cursor (`insert`) and to replace the selection
 * (`replace-selection`) comes here. Every other request, and all of them with mcp, goes the
 * original's way.
 *
 * The document is untrusted text: whatever it makes the model ask for, only text files of the open
 * project are read and edited, and never something that decides what may run. A refusal is one
 * sentence that says what to do instead, so that the model can try again. Without the DOM, so that
 * unit tests load it.
 *
 * Two places are held for each message (dock.ts): under the turn's name the cursor or the
 * selection, which replace_selection replaces; under `insertPlace(turn)` a cursor at its end,
 * which insert_at_cursor fills.
 */

import type { FileId } from '@texforge/protocol';
import type { FileEntry, FileKind } from '../../shared/api.ts';
import type { AssistantAnswer, AssistantRequest, LiveEdit } from '../../shared/assistant-api.ts';
import type { EditorPane } from '../panes.ts';
import { changesOf, type Change } from './changes.ts';
import { clip, numberedLine } from './context.ts';

/** What the rules need of the window (dock.ts makes it for one request). */
export interface OwnHost {
  /** The project's files, as the side bar on the left lists them. */
  files(): readonly FileEntry[];
  /** The files open in the editor, and the one on screen (null: none, or a read-only one). */
  openFiles(): readonly FileId[];
  front(): FileId | null;
  /** The text of a project file with its unsaved changes; null if it cannot be read as text. */
  text(file: FileId): Promise<string | null>;
  /** The text of an open file, or null. */
  openText(file: FileId): string | null;
  /** Open a file's tab without showing it, if it is not open. False if that failed. */
  openQuietly(file: FileId): Promise<boolean>;
  /** An open file's version and unsaved changes, and where a line of an earlier version is now (pane.ts `outsideState`); null if it is not open. */
  buffer(file: FileId): { version: number; dirty: boolean; lineNow(line: number, version: number): number | null } | null;
  editor: Required<Pick<EditorPane, 'applyEdit' | 'heldPlace' | 'busyWith' | 'holdStretch' | 'dropPlaces'>>;
  /** Mark what was just made, for a moment, as an edit of an assistant's is (pane.ts `applyOutside`). */
  highlight?(file: FileId, ranges: ReadonlyArray<{ from: number; to: number }>): void;
  /** Whether the answer the request is part of runs no more: nothing is changed then. */
  stopped(): boolean;
}

/** The side bar's part in its requests, which the window link (assistant-link.ts) asks for. */
export interface OwnSide {
  /** What the rules need of the window, for a request of the answer `turn`. */
  host(turn: string): OwnHost;
  /** An edit of the answer `turn` waits in `file` for the user to accept or reject, or no longer does (null). */
  reviewing(turn: string, file: FileId | null): void;
}

/** An edit shown before it is made (“Review an assistant's edits first”). */
export interface Proposal {
  file: FileId;
  /** What is shown, ascending; `before`: put in at a held place, it stays in front of what is typed there. */
  changes: ReadonlyArray<{ from: number; to: number; insert: string; before?: true }>;
  /**
   * The user accepted: put the new texts in place of the texts they were suggested for. What was
   * made; words for the model if it is refused after all; 'changed' if one of those texts has
   * changed; 'busy' if the editor cannot take them now, the suggestion then staying.
   */
  accept(): Made | { refused: string } | 'changed' | 'busy';
  /** The suggestion is gone: nothing is held for it any longer. */
  release(): void;
}

/** What became of a proposal; `waiting`: not decided in time, the suggestion stays. */
export type Decision = { how: 'accepted'; made: Made } | { how: 'refused'; words: string } | { how: 'rejected' | 'changed' | 'replaced' | 'closed' | 'waiting' | 'stopped' };

/** Shows a proposal and waits for the user, `timeoutMs` at most (assistant-link.ts). */
export type Reviewer = (p: Proposal, timeoutMs: number) => Promise<Decision>;

/** An edit that was made: the file, and where the new texts stand in it. */
export interface Made {
  file: FileId;
  ranges: Array<{ from: number; to: number }>;
}

/** The requests that the rules are for. */
export type OwnRequest = Extract<AssistantRequest, { op: 'read' | 'edit' | 'insert' | 'replace-selection' }>;

export const isOwnRequest = (r: AssistantRequest): r is OwnRequest => r.op === 'read' || r.op === 'edit' || r.op === 'insert' || r.op === 'replace-selection';

/** The name under which the end of what was selected, or the cursor, is held for a message. */
export const insertPlace = (turn: string): string => `${turn}>`;

/** The most characters of the changed lines shown after an edit. */
const SHOWN_CHARS = 8000;
/** The most characters of the selection quoted in a refusal. */
const QUOTED_CHARS = 1500;
/** Occurrences of an old text are counted up to here. */
const MANY = 1000;
/**
 * Signs that the model gave more than what replaces the selection, in characters of the paragraph
 * around it: the `NEXT` directly before it or after it; or stretches of `PART` or more from
 * anywhere there that make `LONG` together.
 */
const NEXT = 40;
const PART = 30;
const LONG = 100;
/** Only this much of the paragraph on each side is looked at (a line can be megabytes long). */
const SIDE = 20_000;
/** How long an edit waits for an input method to finish composing, and how often it looks (ms). */
const COMPOSING_MS = 5000;
const COMPOSING_STEP_MS = 50;

/** How long a review waits for the user, unless the request says (ms), as the original's. */
const REVIEW_MS = 300_000;

/** The kinds of file the editor opens (as the side bar's list, sidebar.ts). */
const TEXT_KINDS: ReadonlySet<FileKind> = new Set(['tex', 'bib', 'text']);

/**
 * What runs programs when TeX typesets it, by the name a refusal gives it. A list of the plain
 * spellings: what the engine may run at all is the project's shell escape (docs/11 §4).
 */
const PROGRAMS: ReadonlyArray<readonly [string, RegExp]> = [
  ['\\write18', /\\write\s*(?:[+-]\s*)*(?:0*18(?![0-9])|"0*12(?![0-9A-F])|'0*22(?![0-7]))/g],
  ['\\ShellEscape', /\\(?:Delayed)?ShellEscape(?![A-Za-z@])/g],
  // a vertical bar at the start of the file name
  ['a piped \\input or \\openin', /\\(?:@{0,2}input|include|InputIfFileExists|IfFileExists)[{"\s]*\||\\open(?:in|out)(?![A-Za-z@])(?:\s*(?:\\csname[^\\]*\\endcsname|\\[A-Za-z@]+|-?\d+))?[\s="{]*\|/g],
  ['os.execute', /(?<![A-Za-z0-9_])os\s*(?:\.\s*(?:execute|exec|spawn)(?![A-Za-z0-9_])|\[\s*["'](?:execute|exec|spawn)["']\s*\])/g],
  ['io.popen', /(?<![A-Za-z0-9_])io\s*(?:\.\s*popen(?![A-Za-z0-9_])|\[\s*["']popen["']\s*\])/g],
  ['a shell command of expl3', /\\(?:sys_shell|sys_get_shell|ior_shell_open)/g],
];

const STOPPED = 'Stopped by the user.';
const BUSY = 'The editor is carrying out another command, so try again.';

const no = (error: string): AssistantAnswer => ({ ok: false, error });
const ok = (result: unknown): AssistantAnswer => ({ ok: true, result });
const unixEnds = (s: string): string => s.replace(/\r\n?/g, '\n');
const nfc = (s: string): string => s.normalize('NFC');
/** `line 3`, `lines 3 to 7`. */
const span = (first: number, last: number): string => (first === last ? `line ${first}` : `lines ${first} to ${last}`);

// ---------------------------------------------------------------- which files

/** Whether two names differ by a letter or two. */
function alike(a: string, b: string): boolean {
  const most = Math.min(a.length, b.length) < 6 ? 1 : 2;
  if (Math.abs(a.length - b.length) > most || a.length > 80) return false;
  let row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next.push(Math.min(next[j - 1]! + 1, row[j]! + 1, row[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1)));
    row = next;
  }
  return row[b.length]! <= most;
}

/** Up to three of the project's paths that look like `path`, the likeliest first. */
function similar(path: string, paths: readonly string[]): string[] {
  const name = (p: string): string => p.slice(p.lastIndexOf('/') + 1);
  const stem = (p: string): string => name(p).replace(/(?!^)\.[^.]*$/, '');
  const plain = (p: string): string => p.normalize('NFC').toLowerCase();
  const want = plain(path).replace(/\\/g, '/').replace(/^(?:\.{0,2}\/)+/, '');
  const unlike = (p: string): number => {
    const q = plain(p);
    if (q === want) return 0;
    if (name(q) === name(want)) return 1;
    if (stem(q) === stem(want)) return 2;
    if (alike(name(q), name(want))) return 3;
    return stem(want).length >= 3 && name(q).includes(stem(want)) ? 4 : 5;
  };
  return paths
    .map((p) => [unlike(p), p] as const)
    .filter(([n]) => n < 5)
    .sort((a, b) => a[0] - b[0])
    .slice(0, 3)
    .map(([, p]) => p);
}

/**
 * The listed file of a path, as list_files gives it; or why there is none. A name may be stored
 * in the other Unicode form than it is asked for (Mac programs keep Korean and accented names
 * decomposed, a model writes them composed): the one file whose name is the same composed is it,
 * and the request goes on with that file's own path.
 */
function lookUp(host: OwnHost, path: string): FileEntry | string {
  const files = host.files();
  const composed = path.normalize('NFC');
  const exact = files.find((f) => f.path === path);
  const same = exact ? [exact] : files.filter((f) => f.path.normalize('NFC') === composed);
  if (same.length === 1) return same[0]!;
  if (same.length > 1) return `Two files of the project are called ${clip(path, 200)}, one with composed and one with decomposed letters (${same.map((f) => f.path).join(' and ')}), so ask the user to rename one of them.`;
  const near = similar(path, files.map((f) => f.path));
  return `No file of the project is called ${clip(path, 200)}, so ${near.length > 0 ? `use one of these paths instead: ${near.join(', ')}.` : 'call list_files and use a path exactly as it gives it.'}`;
}

/**
 * The name the editor has a listed file under: its own, or that of a tab which was opened by the
 * other form of the name, so that no second buffer of the same file comes to be.
 */
function openAs(host: OwnHost, path: FileId): FileId {
  const tabs = host.openFiles();
  if (tabs.includes(path)) return path;
  const composed = path.normalize('NFC');
  return tabs.find((t) => t.normalize('NFC') === composed && !host.files().some((f) => f.path === t)) ?? path;
}

const hidden = (path: string): boolean => path.split('/').some((p) => p.startsWith('.'));
/** A link out of the project or to a hidden file of it, whose file the model may not have. */
const notFollowed = (f: FileEntry): boolean => f.outside !== undefined && f.outside !== 'bib';

/** The listed file at `path` if the model may read it, or why not: a text file of the project, not a hidden one and no link leading out. */
function mayRead(host: OwnHost, asked: string): FileEntry | string {
  const entry = lookUp(host, asked);
  if (typeof entry === 'string') return entry;
  const path = entry.path;
  if (hidden(path)) return `${path} is hidden, so the side bar does not read it; tell the user.`;
  // a link may be anything on the disk under a harmless name; a bibliography kept in one place for all papers is common
  if (notFollowed(entry)) return `${path} is a link to a file outside the project or to a hidden one, so the side bar does not read it; tell the user.`;
  if (!TEXT_KINDS.has(entry.kind)) return `${path} is not a text file, so it cannot be read; read a .tex, .bib or text file instead.`;
  return entry;
}

/** The listed file at `path` if the model may change it, or why not: only text files of the project, and nothing that decides what may run. */
function mayNotEdit(host: OwnHost, asked: string): FileEntry | string {
  const entry = lookUp(host, asked);
  if (typeof entry === 'string') return entry;
  const path = entry.path;
  const parts = path.split('/');
  if (hidden(path)) return `${path} is hidden and can decide what the project may run, so do not change it; tell the user what to change there.`;
  if (parts[parts.length - 1]!.toLowerCase() === 'latexmkrc') return `${path} decides what runs when the project is built, so do not change it; tell the user what to change there.`;
  if (!TEXT_KINDS.has(entry.kind)) return `${path} is not a text file, so it cannot be changed; change a .tex, .bib or text file instead.`;
  // where a link leads is not known here: it may be out of the project, or to one of the files above
  if (entry.link || entry.via) return `${path} is reached through a link, so do not change it; tell the user what to change there.`;
  return entry;
}

/** A file's text, or null if it is not one to be read as text. */
async function textOf(host: OwnHost, file: FileId): Promise<string | null> {
  const text = await host.text(file);
  return text === null || text.includes('\0') ? null : text;
}

const unreadable = (path: string): string => `${path} cannot be read as text, so leave it and tell the user.`;
const notOpened = (path: string): string => `${path} could not be opened, so leave it as it is and tell the user.`;

// ---------------------------------------------------------------- lines and places

/**
 * Lines `first` to `last` (from 1) with their numbers, as many whole ones as `room` characters
 * take; a first line longer than that is cut.
 */
function numbered(lines: readonly string[], first: number, last: number, room: number): { rows: string[]; last: number; cut: { kept: number; of: number } | null } {
  const rows: string[] = [];
  let left = room;
  for (let n = first; n <= last; n++) {
    const line = lines[n - 1] ?? '';
    const row = numberedLine(n, line);
    if (row.length + 1 > left) {
      if (rows.length > 0) break;
      const kept = clip(line, left - numberedLine(n, '').length - 1);
      return { rows: [numberedLine(n, kept)], last: n, cut: { kept: kept.length, of: line.length } };
    }
    rows.push(row);
    left -= row.length + 1;
  }
  return { rows, last: first + rows.length - 1, cut: null };
}

/**
 * Where `needle` stands in `text`, overlapping places counted, at most `most` of them. By Knuth,
 * Morris and Pratt, in time that grows with the two lengths only: `indexOf` takes most of a
 * minute for a line of 2 MB and a long text that is not in it, and the window stands still.
 */
function occurrences(text: string, needle: string, most: number): number[] {
  // for each start of the needle, the longest start of it that also ends there
  const fail = new Int32Array(needle.length);
  for (let i = 1, k = 0; i < needle.length; i++) {
    while (k > 0 && needle.charCodeAt(i) !== needle.charCodeAt(k)) k = fail[k - 1]!;
    if (needle.charCodeAt(i) === needle.charCodeAt(k)) k++;
    fail[i] = k;
  }
  const out: number[] = [];
  for (let i = 0, k = 0; i < text.length && out.length < most; i++) {
    while (k > 0 && text.charCodeAt(i) !== needle.charCodeAt(k)) k = fail[k - 1]!;
    if (text.charCodeAt(i) === needle.charCodeAt(k)) k++;
    if (k === needle.length) {
      out.push(i - k + 1);
      k = fail[k - 1]!;
    }
  }
  return out;
}

/** The numbers (from 1) of the lines of ascending offsets, each line once. */
function linesAt(text: string, offsets: readonly number[]): number[] {
  const out: number[] = [];
  let line = 1;
  let newline = text.indexOf('\n');
  for (const offset of offsets) {
    for (; newline >= 0 && newline < offset; newline = text.indexOf('\n', newline + 1)) line++;
    if (out[out.length - 1] !== line) out.push(line);
  }
  return out;
}

/** `line 3`, `lines 3, 5 and 9`; of a long list, its start. */
function lineList(lines: readonly number[]): string {
  if (lines.length === 1) return `line ${lines[0]}`;
  if (lines.length > 20) return `lines ${lines.slice(0, 20).join(', ')} and ${lines.length - 20} more`;
  return `lines ${lines.slice(0, -1).join(', ')} and ${lines[lines.length - 1]}`;
}

/** Where `needle` stands in `text` when each run of white space counts as one space: at most two such places. */
function looseMatches(text: string, needle: string): Array<{ from: number; to: number }> {
  const want = needle.replace(/\s+/g, ' ').trim();
  if (want === '') return [];
  // the text with one space for each run, and where each of its characters stands in the text
  const chars: string[] = [];
  const at: number[] = [];
  let inSpace = false;
  for (let i = 0; i < text.length; i++) {
    const space = /\s/.test(text[i]!);
    if (space && inSpace) continue;
    inSpace = space;
    chars.push(space ? ' ' : text[i]!);
    at.push(i);
  }
  return occurrences(chars.join(''), want, 2).map((i) => ({ from: at[i]!, to: at[i + want.length - 1]! + 1 }));
}

/** The old text is not there; if one place differs from it only in white space, its lines are shown. */
function notFound(path: string, text: string, oldText: string): string {
  const near = looseMatches(text, oldText);
  if (near.length !== 1) return `old is not in ${path}, so read it again with read_buffer and copy the text exactly, with its line breaks.`;
  const first = linesAt(text, [near[0]!.from])[0]!;
  const last = linesAt(text, [near[0]!.to - 1])[0]!;
  const part = numbered(text.split('\n'), first, last, SHOWN_CHARS - 500);
  const more = part.cut || part.last < last ? '\n[cut: read_buffer gives the rest]' : '';
  return `old is not in ${path} as written, only with other spaces and line breaks, so copy it exactly from ${span(first, last)}:\n${part.rows.join('\n')}${more}`;
}

// ---------------------------------------------------------------- what a change may bring

/** `text` without its comments, so that taking a comment sign away counts as adding what it hid. */
const uncommented = (text: string, lua: boolean): string => (lua ? text.replace(/--.*/g, '') : text.replace(/(?<!\\)((?:\\\\)*)%.*/g, '$1'));

/** Why a change from `before` to `after` is refused for adding what runs programs, or null. */
function addsProgram(path: string, before: string, after: string): string | null {
  const lua = /\.lua$/i.test(path);
  const activeBefore = uncommented(before, lua);
  const activeAfter = uncommented(after, lua);
  const count = (s: string, re: RegExp): number => s.match(re)?.length ?? 0;
  const added = PROGRAMS.find(([, re]) => count(after, re) > count(before, re) || count(activeAfter, re) > count(activeBefore, re));
  return added ? `This adds ${added[0]}, which runs programs, so it is not done; leave it out, or tell the user that he can type it himself.` : null;
}

// ---------------------------------------------------------------- letters stored in pieces

/** A letter with its marks, or a Hangul syllable's jamo: what composing (NFC) keeps together. */
const LETTERS = new Intl.Segmenter('en', { granularity: 'grapheme' });

/** `text` composed letter by letter, and where each letter begins in that and in `text`; both ends last. */
function composedLetters(text: string): { composed: string; starts: Array<[number, number]> } {
  let composed = '';
  const starts: Array<[number, number]> = [];
  for (const { segment, index } of LETTERS.segment(text)) {
    starts.push([composed.length, index]);
    composed += segment.normalize('NFC');
  }
  starts.push([composed.length, text.length]);
  return { composed, starts };
}

/**
 * Where `needle` stands in `text` with both composed, as places of `text`, whole letters only: a
 * file may keep its letters in pieces (NFD), which a model writes whole.
 */
function composedMatches(text: string, needle: string): Array<{ from: number; to: number }> {
  const want = needle.normalize('NFC');
  // (nothing is in pieces: the exact search has said all there is)
  if (want === needle && text.normalize('NFC') === text) return [];
  const { composed, starts } = composedLetters(text);
  const inText = new Map(starts);
  return occurrences(composed, want, MANY).flatMap((i) => {
    const [from, to] = [inText.get(i), inText.get(i + want.length)];
    return from === undefined || to === undefined ? [] : [{ from, to }];
  });
}

/**
 * The changes that turn `was`, which stands at `at`, into `now` (changes.ts). Where the file keeps
 * letters in pieces, the two are compared composed, and only the letters in a change are written
 * anew: the others keep the file's own form, with the places in them.
 */
function changesFor(at: number, was: string, now: string, before: string, after: string): Change[] {
  if (was.normalize('NFC') === was) return changesOf(at, was, now, before, after);
  const { composed, starts } = composedLetters(was);
  const found = changesOf(0, composed, now.normalize('NFC'), before, after);
  // (only the form of letters differs: taken as the model gives it)
  if (found.length === 0) return changesOf(at, was, now, before, after);
  const letter = new Int32Array(composed.length + 1).fill(starts.length - 1);
  for (let i = 0; i + 1 < starts.length; i++) letter.fill(i, starts[i]![0], starts[i + 1]![0]);
  // each change widened to whole letters; two that then share one are one
  const wide: Array<{ from: number; to: number; of: Change[] }> = [];
  for (const c of found) {
    const from = letter[c.from]!;
    const to = starts[letter[c.to]!]![0] === c.to ? letter[c.to]! : letter[c.to]! + 1;
    const last = wide[wide.length - 1];
    if (last && from < last.to) {
      last.to = Math.max(last.to, to);
      last.of.push(c);
    } else wide.push({ from, to, of: [c] });
  }
  return wide.map(({ from, to, of }): Change => {
    let insert = '';
    let done = starts[from]![0];
    for (const c of of) {
      insert += composed.slice(done, c.from) + c.insert;
      done = c.to;
    }
    insert += composed.slice(done, starts[to]![0]);
    const [a, b] = [starts[from]![1], starts[to]![1]];
    const [only] = of;
    // (`ahead` is for a change that only inserts, which a widened one does not)
    return { from: at + a, to: at + b, insert, expect: was.slice(a, b), ...(of.length === 1 && a === b && only!.ahead ? { ahead: only!.ahead } : {}) };
  });
}

// ---------------------------------------------------------------- new text beside other text

/** Commands that begin running text: for citing, for a reference, \emph, \text…, and \enquote, which opens a quotation. */
const TEXT_COMMAND = String.raw`\\(?!nocite)(?:[A-Za-z]*[Cc]ite[A-Za-z]*|[A-Za-z]*[Rr]ef(?:range)?|emph|enquote|text[A-Za-z]*)\*?(?![A-Za-z@])`;
/** A text that begins as running text (white space aside): a letter, a digit, an opening quote or bracket, `$`, such a command. */
const RUNNING = new RegExp('^\\s*(?:[\\p{L}\\p{N}"\'`‘“‚„«‹(\\[{（［｛「『【〈《〔]|\\$(?!\\$)|' + TEXT_COMMAND + ')', 'u');
const LETTER_FIRST = new RegExp('^(?:\\p{L}|' + TEXT_COMMAND + ')', 'u');
const SENTENCE_END = /[.!?…][)\]}'"’”»›」』）］｝〉》】〕]*$/;
/** What would follow a text without a space: a letter or a command; a footnote belongs there. */
const FOLLOWS = /^(?:\p{L}|\\(?!footnote(?:mark|text)?(?![A-Za-z@]))[A-Za-z@])/u;

/** The line of `text` that `pos` is in: where it starts, and the line. */
function lineAround(text: string, pos: number): [number, string] {
  const start = pos === 0 ? 0 : text.lastIndexOf('\n', pos - 1) + 1;
  const end = text.indexOf('\n', pos);
  return [start, text.slice(start, end < 0 ? text.length : end)];
}

/**
 * `insert`, to go in at from..to on an empty line, as a paragraph of its own: with a blank line,
 * counted with the white space there, toward each line directly before or behind it that is
 * running text, or a comment (TeX takes the line end with it, so it keeps no paragraphs apart).
 */
function asParagraph(text: string, from: number, to: number, insert: string): string {
  const breaks = (s: string): number => s.split('\n').length - 1;
  const needs = (line: string): boolean => RUNNING.test(line) || /^\s*%/.test(line);
  // where what stands before ends, and where what follows begins
  const end = text.slice(0, from).trimEnd().length;
  const start = text.length - text.slice(to).trimStart().length;
  const front = breaks(text.slice(end, from) + insert.slice(0, insert.length - insert.trimStart().length));
  const back = breaks(insert.slice(insert.trimEnd().length) + text.slice(to, start));
  const first = end > 0 && front < 2 && needs(lineAround(text, end - 1)[1]) ? '\n'.repeat(2 - front) : '';
  const last = start < text.length && back < 2 && needs(lineAround(text, start)[1]) ? '\n'.repeat(2 - back) : '';
  return first + insert + last;
}

/**
 * New text for from..to that keeps its distance: at a cursor, one that would run into the sentence
 * before it or the words behind it is refused; a paragraph put on an empty line gets the blank
 * lines it lacks. `after` is where what insert_at_cursor has put in front of the cursor ends, -1
 * if it has put nothing there.
 */
function apart(text: string, from: number, to: number, insert: string, after: number): { insert: string } | { refusal: string } {
  const [lineStart, line] = lineAround(text, from);
  if (from === to) {
    if (SENTENCE_END.test(text.slice(lineStart, from)) && LETTER_FIRST.test(insert))
      return {
        refusal:
          after === from
            ? 'Your text would follow what you have already put there without a space. To change that, use edit_buffer. To go on from it, begin with a space, or with a blank line for a new paragraph.'
            : 'Your text would follow the end of a sentence without a space. Begin it with a space to go on in this paragraph, or with a blank line to begin a new one.',
      };
    if (SENTENCE_END.test(insert) && FOLLOWS.test(text.slice(to, to + 16)))
      return { refusal: 'The words behind the cursor would follow your text without a space. End it with a space, or with a blank line to begin a new paragraph there.' };
  }
  const replaced = text.slice(from, to);
  const empty = from === to ? line.trim() === '' : replaced.trim() === '' && replaced.includes('\n');
  return { insert: empty && RUNNING.test(insert) && SENTENCE_END.test(insert.trimEnd()) ? asParagraph(text, from, to, insert) : insert };
}

// ---------------------------------------------------------------- while the user types

/** Why applyEdit did nothing to `file`, in words for the model: a stop, a command of the editor, else `changed`. */
const notDone = (host: OwnHost, file: FileId, changed: string): string =>
  host.stopped() ? STOPPED : host.editor.busyWith(file) === 'command' ? BUSY : changed;

/**
 * Waits while the user composes in `file` with an input method (Korean, Japanese, Chinese): a
 * change then would break the syllable. Why the change is not made after all, or null. Nothing
 * comes between this and the read of the text and its change, which follow at once.
 */
async function composed(host: OwnHost, file: FileId): Promise<string | null> {
  for (const end = Date.now() + COMPOSING_MS; host.editor.busyWith(file) === 'composing'; ) {
    if (host.stopped()) return STOPPED;
    if (Date.now() >= end) return 'The user is typing there, so try again.';
    await new Promise((done) => setTimeout(done, COMPOSING_STEP_MS));
  }
  return null;
}

/** What stands before and after from..to in its paragraph: the lines up to a blank one. */
function around(text: string, from: number, to: number): [string, string] {
  const blank = /\n[ \t]*\n/;
  const rest = text.slice(to);
  // a selection that takes its line's end: what follows is on the next line, which may be blank
  const after = text[to - 1] === '\n' && /^[ \t]*(\n|$)/.test(rest) ? '' : rest.split(blank, 1)[0]!;
  return [text.slice(0, from).split(blank).pop()!, after];
}

/**
 * Whether `insert` brings again what stands around from..to in its paragraph, and was not in the
 * selection itself (see `NEXT`): then the model gave more than what replaces the selection, at
 * worst the whole paragraph written anew (run e2 of the trial with a real model). A term that
 * stands elsewhere in the paragraph is no sign of it. White space counts as one space, and
 * letters are compared composed.
 */
function repeatsAround(text: string, from: number, to: number, insert: string): boolean {
  const flat = (s: string): string => s.normalize('NFC').replace(/\s+/g, ' ');
  const [put, was] = [flat(insert), flat(text.slice(from, to))];
  const paragraph = around(text, from, to);
  const [before, after] = [flat(paragraph[0].slice(-SIDE)), flat(paragraph[1].slice(0, SIDE))];
  const again = (run: string): boolean => put.includes(run) && !was.includes(run);
  if (before.length >= NEXT && again(before.slice(-NEXT))) return true;
  if (after.length >= NEXT && again(after.slice(0, NEXT))) return true;
  const parts = new Set<string>();
  for (const side of [before, after]) for (let i = 0; i + PART <= side.length; i++) parts.add(side.slice(i, i + PART));
  // how many characters of the text stand in such stretches, each counted once
  let repeated = 0;
  let end = 0;
  for (let i = 0; i + PART <= put.length; i++) {
    const run = put.slice(i, i + PART);
    if (!parts.has(run) || was.includes(run)) continue;
    repeated += i + PART - Math.max(i, end);
    end = i + PART;
  }
  return repeated >= LONG;
}

/** The numbers (from 1) of the lines of ascending offsets, one for each. */
function lineNumbers(text: string, offsets: readonly number[]): number[] {
  let line = 1;
  let newline = text.indexOf('\n');
  return offsets.map((offset) => {
    for (; newline >= 0 && newline < offset; newline = text.indexOf('\n', newline + 1)) line++;
    return line;
  });
}

/** An old text as a refusal quotes it (assistant-edit.ts words it so). */
const quote = (s: string): string => JSON.stringify(s.length > 60 ? `${s.slice(0, 57)}…` : s);

/** The version an edit was made for, and what has changed since (assistant-edit.ts `resolveReplacements`); null: any version is taken. */
interface Since {
  version: number;
  now: number;
  lineNow(line: number, version: number): number | null;
}

/**
 * Where one replacement goes: its old text once in the file, or beginning on its line, as the
 * original finds it (assistant-edit.ts), with the line carried along when text above has changed
 * since the version; where the exact text is not there, the file may keep its letters in pieces,
 * and a place that differs only in white space is shown. Else why not.
 */
function placeOfOld(path: string, text: string, { old, line }: LiveEdit, since: Since | null): { from: number; to: number } | string {
  let found = occurrences(text, old, MANY).map((from) => ({ from, to: from + old.length }));
  // not there as written: the file may keep its letters in pieces
  if (found.length === 0) found = composedMatches(text, old);
  const changed = since ? ` since version ${since.version} (it is now ${since.now}); read it again` : '';
  // (with the lines, where only the white space differs; else: it has changed)
  const gone = (where: string): string => (!since || looseMatches(text, old).length === 1 ? notFound(path, text, old) : `The text ${quote(old)} is ${where}: it has changed${changed}.`);
  if (line !== undefined) {
    const at = since ? since.lineNow(line, since.version) : line;
    if (at === null || at > lineNumbers(text, [text.length])[0]!) return `Line ${line}${since ? ` of version ${since.version}` : ''} is no longer in ${path}${changed}.`;
    const lines = lineNumbers(text, found.map((f) => f.from));
    const here = found.filter((_, i) => lines[i] === at);
    if (here.length === 1) return here[0]!;
    if (here.length > 1) return `The text ${quote(old)} begins ${here.length} times on line ${line}: give more of it.`;
    if (since) return found.length === 0 ? gone(`no longer at line ${line}`) : `The text ${quote(old)} is no longer at line ${line}: it has changed${changed}.`;
    if (found.length === 0) return notFound(path, text, old);
    return `The text ${quote(old)} does not begin on line ${line} (it begins on line ${[...new Set(lines)].slice(0, 5).join(', ')}).`;
  }
  if (found.length === 0) return gone(`not in ${path}`);
  if (found.length > 1) {
    const times = found.length === MANY ? `${MANY} times or more` : `${found.length} times`;
    return `old occurs ${times} in ${path}, in ${lineList(linesAt(text, found.map((f) => f.from)))}, so give the line it begins on, or more of the text around the one you mean, until it occurs only once.`;
  }
  return found[0]!;
}

/**
 * How a text begins that belongs to the word before it: with a closing mark, bracket or quote, a
 * tie, a thin space or a footnote, and not with what only begins like one (`.5`, `'quoted'`,
 * `"$d$"`, `!`` for ¡).
 */
const CLINGS = /^(?:[,;:!?)\]}’”、。，．；：！？）］｝」』】〉》](?!`)|\.(?![\p{L}\p{N}])|['"](?![\p{L}\p{N}\\$\p{Ps}])|~|\\(?:[},;:!]|footnote(?![A-Za-z@])))/u;
/** A comment on a line: a `%` that no backslash escapes. */
const COMMENT = /(?<!\\)(?:\\\\)*%/;

/**
 * `insert`, which replaces the selection `was`, with at each end at least the white space the
 * selection had there: a triple click selects the line break too, and a model ends no text with
 * one, so that two paragraphs would run together. But nothing is put in front of a text that
 * belongs to the word before it, unless the selection began with a blank line, or with a line
 * break behind a comment, which would swallow the text. `line`: what stands before the selection
 * on its line. An empty text stays empty.
 */
function spaced(was: string, insert: string, line: string): string {
  if (insert === '') return '';
  const lead = (s: string): string => s.slice(0, s.length - s.trimStart().length);
  const trail = (s: string): string => s.slice(s.trimEnd().length);
  const breaks = (s: string): number => s.split('\n').length - 1;
  // the selection's own, where the text has fewer line breaks there, or nothing where it had some
  const kept = (had: string, has: string): string => (breaks(has) < breaks(had) || (has === '' && had !== '') ? had : has);
  const front = lead(was);
  const clings = CLINGS.test(insert) && (breaks(front) === 0 || (breaks(front) === 1 && !COMMENT.test(line)));
  const started = clings ? insert : kept(front, lead(insert)) + insert.slice(lead(insert).length);
  return started.slice(0, started.length - trail(started).length) + kept(trail(was), trail(started));
}

const SAME_TEXTS = 'old and new are the same, so give a new text that differs, or change nothing.';

/** Why a replacement is refused for what it is, or null: one that would join two lines. */
function joins(old: string, fresh: string): string | null {
  // the model's text is taken as it is: an edit that would join two lines is refused, not mended
  const end = fresh === '' ? null : old.endsWith('\n') && !fresh.endsWith('\n') ? 'ends' : old.startsWith('\n') && !fresh.startsWith('\n') ? 'begins' : null;
  if (end) return `old ${end} with a line break and new does not, which would join two lines. Give both with it or both without it.`;
  // and what follows the two could land in a comment
  if (fresh === '' && old.startsWith('\n') && old.endsWith('\n')) return 'old begins and ends with a line break, so deleting it would join two lines. Leave one of the two line breaks out of old.';
  return null;
}

/** A replacement found: what is at from..to becomes `insert`. */
interface Found {
  from: number;
  to: number;
  insert: string;
  /** The whole of a file that has no text yet (an empty old). */
  whole?: true;
}

const NO_OLD = 'old is empty, which is only for a file that has no text yet. Give the exact text to replace.';

/** The changes that put each new text in place of what is there now (changesFor). */
const changesIn = (text: string, found: ReadonlyArray<Found>): Change[] =>
  found.flatMap((f) => changesFor(f.from, text.slice(f.from, f.to), f.insert, text.slice(Math.max(0, f.from - 2), f.from), text.slice(f.to, f.to + 3)));

/** `text` with changes made that ascend and are apart. */
function applied(text: string, changes: ReadonlyArray<Found>): string {
  let out = '';
  let done = 0;
  for (const c of changes) {
    out += text.slice(done, c.from) + c.insert;
    done = c.to;
  }
  return out + text.slice(done);
}

/** Where every replacement goes in `text`, ascending, if all of them may be made; else why not. */
function resolve(path: string, text: string, edits: readonly LiveEdit[], since: Since | null): Found[] | string {
  // an empty old: the first text of a file that has none, all of what stands there now
  const empty = edits.findIndex((e) => e.old === '');
  if (empty >= 0) {
    if (text.trim() !== '') return edits.length > 1 ? `Replacement ${empty + 1}: ${NO_OLD}` : NO_OLD;
    if (edits.length > 1) return 'An empty old stands for the whole file, so give that one replacement only.';
    const whole: Found = { from: 0, to: text.length, insert: edits[0]!.new, whole: true };
    return addsProgram(path, text, whole.insert) ?? [whole];
  }
  const found: Found[] = [];
  for (const [i, e] of edits.entries()) {
    const at = placeOfOld(path, text, e, since);
    if (typeof at === 'string') return edits.length > 1 ? `Replacement ${i + 1}: ${at}` : at;
    found.push({ ...at, insert: e.new });
  }
  found.sort((a, b) => a.from - b.from);
  if (found.some((f, i) => i > 0 && f.from < found[i - 1]!.to)) return 'Two replacements overlap: make them one.';
  return addsProgram(path, text, applied(text, found)) ?? found;
}

/** Where the new texts of changes that ascend and are apart stand, once all are made. */
function newRanges(changes: ReadonlyArray<Found>): Array<{ from: number; to: number }> {
  let shift = 0;
  return changes.map(({ from, to, insert }) => {
    const at = { from: from + shift, to: from + shift + insert.length };
    shift += insert.length - (to - from);
    return at;
  });
}

/** The lines the ranges take, those that touch being one; a range that ends with a line break does not take the line after it. */
function changedLines(text: string, ranges: ReadonlyArray<{ from: number; to: number }>): Array<{ from: number; to: number }> {
  const at = lineNumbers(text, ranges.flatMap((r) => [r.from, r.to > r.from && text[r.to - 1] === '\n' ? r.to - 1 : r.to]));
  const out: Array<{ from: number; to: number }> = [];
  for (let i = 0; i < at.length; i += 2) {
    const last = out[out.length - 1];
    if (last && at[i]! <= last.to + 1) last.to = Math.max(last.to, at[i + 1]!);
    else out.push({ from: at[i]!, to: at[i + 1]! });
  }
  return out;
}

/** The changed lines as they now read, with their numbers, at most `SHOWN_CHARS`. */
function nowReads(text: string, spans: ReadonlyArray<{ from: number; to: number }>): string {
  const lines = text.split('\n');
  const end = spans[spans.length - 1]!.to;
  const out: string[] = [];
  // (the rest is for the notes)
  let room = SHOWN_CHARS - 200;
  for (const [i, s] of spans.entries()) {
    if (i > 0) out.push('      …');
    room -= i > 0 ? 8 : 0;
    if (room < 200) {
      out.push(`Left out: ${span(s.from, end)}; read_buffer gives the rest.`);
      break;
    }
    const part = numbered(lines, s.from, s.to, room);
    out.push(...part.rows);
    room -= part.rows.reduce((n, row) => n + row.length + 1, 0);
    if (part.cut) out.push(`Line ${s.from} is cut here.`);
    if (part.last < s.to) {
      out.push(`Left out: ${span(part.last + 1, end)}; read_buffer gives the rest.`);
      break;
    }
  }
  return out.join('\n');
}

/** What was made, as the original's link says it (assistant-link.ts), and the changed lines as they now read. */
function answer(host: OwnHost, made: Made, outcome: string): AssistantAnswer {
  const { file, ranges } = made;
  const text = host.openText(file);
  const buffer = host.buffer(file);
  if (text === null || buffer === null) return ok({ file, outcome });
  const lines = changedLines(text, ranges);
  return ok({ file, outcome, version: buffer.version, unsaved: buffer.dirty, lines, now_reads: nowReads(text, lines) });
}

// ---------------------------------------------------------------- while a suggestion waits

/** Numbers what is held for suggestions, each name its own. */
let heldFor = 0;

const flat = (s: string): string => nfc(s).trim().replace(/\s+/g, (run) => (run.split('\n').length > 2 ? run : ' '));

/** Whether `left` with `right` directly behind it reads as one word or number. */
const runTogether = (left: string, right: string): boolean =>
  (/[\p{L}\p{M}\p{N}]$/u.test(left) && /^[\p{L}\p{M}\p{N}]/u.test(right)) || (/\p{N}$/u.test(left) && /^[.,]\p{N}/u.test(right)) || (/\p{N}[.,]$/u.test(left) && /^\p{N}/u.test(right));

/**
 * Holds what a suggestion is about while it waits: the whole of each stretch (each old of
 * edit_buffer, the whole selection of replace_selection, the place of insert_at_cursor), and the
 * character on each side of it. `now` is where the new texts go on Accept; null if one of the
 * stretches no longer reads as it did (the hard wrap's line breaks aside), if the words around a
 * place were taken away, or if something was typed at an end that a word or a number runs into.
 */
function holdStretches(host: OwnHost, path: FileId, stretches: ReadonlyArray<Found>): { file(): FileId | null; now(): Found[] | null; release(): void } {
  const text = host.openText(path) ?? '';
  const held = stretches.map((s) => {
    const name = `review ${++heldFor}`;
    host.editor.holdStretch(name, path, s.from, s.to);
    if (s.from > 0) host.editor.holdStretch(`${name} before`, path, s.from - 1, s.from);
    if (s.to < text.length) host.editor.holdStretch(`${name} after`, path, s.to, s.to + 1);
    return { ...s, name, old: text.slice(s.from, s.to), before: text.slice(Math.max(0, s.from - 1), s.from), after: text.slice(s.to, s.to + 1) };
  });
  const file = (): FileId | null => host.editor.heldPlace(held[0]!.name)?.file ?? null;
  return {
    file,
    release: () => host.editor.dropPlaces(held.flatMap((h) => [h.name, `${h.name} before`, `${h.name} after`])),
    now: () => {
      const path = file();
      const text = path === null ? null : host.openText(path);
      if (text === null) return null;
      const out: Found[] = [];
      for (const h of held) {
        const at = host.editor.heldPlace(h.name);
        if (at === null) return null;
        if (h.whole) {
          if (text.trim() !== '') return null;
          out.push({ from: 0, to: text.length, insert: h.insert });
          continue;
        }
        const beside = (name: string): { from: number; to: number } | null => {
          const n = host.editor.heldPlace(name);
          return n !== null && n.from < n.to ? n : null;
        };
        // changed by the user, a stretch is what stands between its two neighbours: an undo or a
        // paste at an edge fills it again, though the held place did not grow back
        let { from, to } = at;
        if (at.changedBy !== undefined) {
          const [b, a] = [beside(`${h.name} before`), beside(`${h.name} after`)];
          if (h.old === '' || (h.before !== '' && b === null) || (h.after !== '' && a === null)) return null;
          [from, to] = [b?.to ?? 0, a?.from ?? text.length];
          if (text.slice(from, to) !== h.old) return null;
        } else if (h.old !== '' && flat(text.slice(from, to)) !== flat(h.old)) return null;
        // what stands now from the character before it to the stretch, and from it to the one behind
        // (where that character is gone, all that stands there)
        const front = text.slice(beside(`${h.name} before`)?.from ?? 0, from);
        const back = text.slice(to, beside(`${h.name} after`)?.to ?? text.length);
        if (front !== h.before && (runTogether(front, h.old) || runTogether(front, h.insert))) return null;
        if (back !== h.after && (runTogether(h.old, back) || runTogether(h.insert, back))) return null;
        out.push({ from, to, insert: h.insert });
      }
      return out;
    },
  };
}

// ---------------------------------------------------------------- made, or shown first

/** Changes ready to be made: in an open file, and for a held place that they fill. */
interface Ready {
  path: FileId;
  changes: Change[];
  /** The whole of what the call is about, with its new texts: what a review holds. */
  stretches: Found[];
  fills?: string;
  /** An insertion shown for review stays in front of what is typed at it, as the held place does. */
  held?: boolean;
  /** What the model is told if the text is no longer as it was. */
  changed: string;
}

/** Show the changes as a suggestion and wait for the user; on Accept they are made the side bar's way. */
async function review(host: OwnHost, { path, changes, stretches, fills, held }: Ready, propose: Reviewer, timeoutMs: number): Promise<AssistantAnswer> {
  const about = holdStretches(host, path, stretches);
  const decision = await propose(
    {
      file: path,
      changes: changes.map(({ from, to, insert }) => ({ from, to, insert, ...(held && from === to ? { before: true as const } : {}) })),
      // (no look at `stopped`: a Stop takes the suggestion away, and one that waits may still be accepted)
      accept: () => {
        // (the file the suggestion stands in may have another name by now)
        const file = about.file();
        if (file === null) return 'changed';
        if (host.editor.busyWith(file) !== null) return 'busy';
        const found = about.now();
        const text = host.openText(file);
        if (found === null || text === null) return 'changed';
        // what was typed since may make a program of the new text
        const program = addsProgram(file, text, applied(text, found));
        if (program !== null) return { refused: program };
        // made afresh from the text as it is: the hard wrap may have broken its lines anew
        const again = changesIn(text, found);
        const ranges = newRanges(again.length > 0 ? again : found);
        if (again.length > 0 && host.editor.applyEdit(file, again, fills) === null) return 'changed';
        host.highlight?.(file, ranges);
        return { file, ranges };
      },
      release: () => about.release(),
    },
    timeoutMs,
  );
  switch (decision.how) {
    case 'accepted':
      return answer(host, decision.made, 'accepted by the user');
    case 'refused':
      return no(decision.words);
    case 'changed':
      return no('The user accepted, but the text the edit replaces had changed meanwhile, so nothing was made; read the buffer again.');
    case 'stopped':
      return no(STOPPED);
    case 'rejected':
      return ok({ file: path, outcome: 'rejected by the user: nothing was changed' });
    case 'closed':
      return ok({ file: path, outcome: 'withdrawn: the user closed the file' });
    case 'replaced':
      return ok({ file: path, outcome: 'withdrawn: a newer suggestion took its place' });
    case 'waiting':
      return ok({ file: path, outcome: 'still waiting for the user: the suggestion is shown in the editor; read the buffer later to see whether it was accepted' });
  }
}

/** Make the changes, or show them first where the user reviews an assistant's edits. */
async function make(host: OwnHost, r: { review: boolean; timeoutMs?: number }, ready: Ready, propose: Reviewer): Promise<AssistantAnswer> {
  if (host.stopped()) return no(STOPPED);
  if (r.review) return review(host, ready, propose, r.timeoutMs ?? REVIEW_MS);
  const ranges = newRanges(ready.changes);
  if (host.editor.applyEdit(ready.path, ready.changes, ready.fills) === null) return no(notDone(host, ready.path, ready.changed));
  host.highlight?.(ready.path, ranges);
  return answer(host, { file: ready.path, ranges }, 'applied');
}

async function read(host: OwnHost, r: Extract<OwnRequest, { op: 'read' }>): Promise<AssistantAnswer> {
  const asked = r.file ?? host.front();
  if (!asked) return no('No file is in front in the window.');
  const entry = mayRead(host, asked);
  if (typeof entry === 'string') return no(entry);
  const path = openAs(host, entry.path);
  // looked at before a tab is made for it
  if ((await textOf(host, path)) === null) return no(unreadable(path));
  if (!(await host.openQuietly(path))) return no(notOpened(path));
  const text = host.openText(path);
  const buffer = host.buffer(path);
  if (text === null || buffer === null) return no(notOpened(path));
  return ok({ file: path, version: buffer.version, unsaved: buffer.dirty, shown: path === host.front(), text, lines: text.split('\n').length });
}

async function edit(host: OwnHost, r: Extract<OwnRequest, { op: 'edit' }>, propose: Reviewer): Promise<AssistantAnswer> {
  const entry = mayNotEdit(host, r.file);
  if (typeof entry === 'string') return no(entry);
  const path = openAs(host, entry.path);
  const edits = r.edits.map((e) => ({ ...e, old: unixEnds(e.old), new: unixEnds(e.new) }));
  for (const [i, e] of edits.entries()) {
    const why = e.old === e.new ? SAME_TEXTS : joins(e.old, e.new);
    if (why !== null) return no(edits.length > 1 ? `Replacement ${i + 1}: ${why}` : why);
  }
  // a file that was not open has no version yet: any is taken for it
  const open = host.openText(path) !== null;
  const look = async (): Promise<{ text: string; found: Found[] } | string> => {
    const text = await textOf(host, path);
    if (text === null) return unreadable(path);
    const buffer = open ? host.buffer(path) : null;
    if (buffer && r.version > buffer.version) return `Version ${r.version} is newer than the buffer’s (${buffer.version}). Read the buffer again.`;
    const since = buffer && r.version !== buffer.version ? { version: r.version, now: buffer.version, lineNow: buffer.lineNow } : null;
    const found = resolve(path, text, edits, since);
    return typeof found === 'string' ? found : { text, found };
  };
  // looked for before the file is opened, so that a refused edit opens no tab
  const early = await look();
  if (typeof early === 'string') return no(early);
  if (!(await host.openQuietly(path))) return no(notOpened(path));
  const typing = await composed(host, path);
  if (typing !== null) return no(typing);
  // and again: the open buffer may differ from what was read, or have changed meanwhile
  const again = await look();
  if (typeof again === 'string') return no(again);
  const { text, found } = again;
  const changes = changesIn(text, found);
  // none: new is what the file holds, only its letters stored in the other form
  if (changes.length === 0) return no(SAME_TEXTS);
  return make(host, r, { path, changes, stretches: found, changed: `${path} changed just now, so read it again and retry.` }, propose);
}

/**
 * Why a request that names another file than the held one is refused, or null. No way on leaves
 * `file` out: the text would then land in the held place's file.
 */
async function elsewhere(host: OwnHost, asked: FileId | undefined, held: FileId): Promise<string | null> {
  if (asked === undefined) return null;
  const entry = lookUp(host, asked);
  const path = typeof entry === 'string' ? null : openAs(host, entry.path);
  if (path === held) return null;
  const why = `The cursor was in ${held} when the user sent the message, not in ${asked}.`;
  const text = path === null ? null : await textOf(host, path);
  return text !== null && text.trim() === '' ? `${why} To write into ${asked}, which has no text yet, use edit_buffer with an empty old.` : `${why} To change ${asked}, use edit_buffer.`;
}

const ALREADY = 'The new text repeats what you have already put there. To change that, use edit_buffer; call insert_at_cursor again only for further text.';

async function insert(host: OwnHost, r: Extract<OwnRequest, { op: 'insert' }>, turn: string, propose: Reviewer): Promise<AssistantAnswer> {
  const place = insertPlace(turn);
  const held = host.editor.heldPlace(place);
  if (held === null) return no('The file the cursor was in is not open any more, or no file was on screen, so use edit_buffer with a file and the text to replace.');
  const path = held.file;
  const other = await elsewhere(host, r.file, path);
  if (other !== null) return no(other);
  const entry = mayNotEdit(host, path);
  if (typeof entry === 'string') return no(entry);
  const given = unixEnds(r.text);
  if (given === '') return no('text is empty, so give the text to insert.');
  const typing = await composed(host, path);
  if (typing !== null) return no(typing);
  const text = await textOf(host, path);
  // where the place is now: it moves with whatever is typed while the text is read
  const at = host.editor.heldPlace(place);
  const changed = `${path} changed just now, so read it again and use edit_buffer.`;
  if (text === null || at === null || at.file !== path) return no(changed);
  // the words around it were taken away since: its place among the new ones is not known
  if (at.changedBy !== undefined)
    return no(at.changedBy === 'own' ? 'Your own edit has changed the text at the cursor since, so read those lines again and use edit_buffer.' : 'The text there has been changed since, so leave those lines as they are and write your text in the answer instead.');
  const pos = at.from;
  const selection = host.editor.heldPlace(turn);
  // what was put there before, or in place of the selection, is not given again (the last of it
  // may end a paragraph, which the paragraph around the cursor then does not show)
  const before = at.filled ?? selection?.filled;
  const own = before ? text.slice(before.from, before.to).trimEnd() : '';
  if (before && (repeatsAround(text, pos, pos, given) || repeatsAround(own, own.length, own.length, given))) return no(ALREADY);
  // a selection stays where it is, so that a text written anew for it would be there twice
  if (!before && selection && selection.selected !== '' && repeatsAround(text, pos, pos, given))
    return no('The new text repeats what stands around the place it goes to, so give only the new text. To replace the selected text, use replace_selection.');
  const put = before && before.from < before.to && before.to === pos ? pos : -1;
  const kept = apart(text, pos, pos, given, put);
  if ('refusal' in kept) return no(kept.refusal);
  const program = addsProgram(path, text, text.slice(0, pos) + kept.insert + text.slice(pos));
  if (program !== null) return no(program);
  const stretches = [{ from: pos, to: pos, insert: kept.insert }];
  return make(host, r, { path, changes: changesIn(text, stretches), stretches, fills: place, held: true, changed }, propose);
}

async function replaceSelection(host: OwnHost, r: Extract<OwnRequest, { op: 'replace-selection' }>, turn: string, propose: Reviewer): Promise<AssistantAnswer> {
  const held = host.editor.heldPlace(turn);
  if (held === null) return no('The file the selection was in is not open any more, or no file was on screen, so use edit_buffer with a file and the text to replace.');
  if (held.selected === '')
    return no(
      !held.filled
        ? 'Nothing was selected when the user sent the message. To change text that is there, use edit_buffer; use insert_at_cursor only to add new text.'
        : // (an undo has taken back what was put there)
          held.changedBy === 'user'
          ? 'The text there has been changed since, so leave those lines as they are and write your text in the answer instead.'
          : 'You have already replaced the selection. To change your text, use edit_buffer.',
    );
  const path = held.file;
  const other = await elsewhere(host, r.file, path);
  if (other !== null) return no(other);
  const entry = mayNotEdit(host, path);
  if (typeof entry === 'string') return no(entry);
  // (two texts are the same selection with white space at the ends, the form of letters and the
  // line breaks of a hard wrap aside)
  const expected = unixEnds(r.expected);
  if (flat(expected) !== flat(held.selected)) {
    const shown = clip(held.selected, QUOTED_CHARS);
    return no(`expected is not the text that was selected when the user sent the message, which is ${JSON.stringify(shown)}${shown === held.selected ? '' : ' (its beginning; read_buffer gives the whole)'}. Give that as expected, or use edit_buffer.`);
  }
  const given = unixEnds(r.text);
  const typing = await composed(host, path);
  if (typing !== null) return no(typing);
  const text = await textOf(host, path);
  const at = host.editor.heldPlace(turn);
  const changed = `${path} changed just now, so read it again and use edit_buffer.`;
  if (text === null || at === null || at.file !== path) return no(changed);
  const replaced = text.slice(at.from, at.to);
  // what was selected is replaced only as it was. Broken up by an edit of the model's own, the
  // model reads and goes on; typed over, it is the user's now (and not sent on to edit_buffer,
  // which could write over the new words)
  if (at.selected === '' || replaced !== at.selected)
    return no(at.changedBy === 'own' ? 'Your own edit has changed the selected text since, so read those lines again and use edit_buffer.' : 'The user has changed the selected text since, so leave those lines as they are and write your text in the answer instead.');
  const fitted = spaced(replaced, given, text.slice(text.lastIndexOf('\n', at.from - 1) + 1, at.from));
  if (nfc(replaced) === nfc(fitted))
    return no(nfc(given) === nfc(replaced) ? 'That text is already there, so go on without replacing it.' : 'Only the white space at the ends of the selection differs, and replace_selection keeps that, so use edit_buffer to change it.');
  if (repeatsAround(text, at.from, at.to, fitted)) return no('The new text repeats what stands around the selection, so give only what replaces the selected text.');
  const kept = apart(text, at.from, at.to, fitted, -1);
  if ('refusal' in kept) return no(kept.refusal);
  const program = addsProgram(path, text, text.slice(0, at.from) + kept.insert + text.slice(at.to));
  if (program !== null) return no(program);
  // the changes within the selection, so that the user's cursor and selection in it stay
  const stretches = [{ from: at.from, to: at.to, insert: kept.insert }];
  return make(host, r, { path, changes: changesIn(text, stretches), stretches, fills: turn, held: true, changed }, propose);
}

/** The tools whose requests come here, by name, for a failure of the window's own. */
const TOOLS: Record<OwnRequest['op'], string> = { read: 'read_buffer', edit: 'edit_buffer', insert: 'insert_at_cursor', 'replace-selection': 'replace_selection' };

/** Carry out one of the side bar's requests by its own rules. `turn`: the answer it is part of. */
export async function ownRequest(host: OwnHost, r: OwnRequest, turn: string, propose: Reviewer): Promise<AssistantAnswer> {
  if (host.stopped()) return no(STOPPED);
  try {
    switch (r.op) {
      case 'read':
        return await read(host, r);
      case 'edit':
        return await edit(host, r, propose);
      case 'insert':
        return await insert(host, r, turn, propose);
      case 'replace-selection':
        return await replaceSelection(host, r, turn, propose);
    }
  } catch (err) {
    return no(`${TOOLS[r.op]} failed (${err instanceof Error ? err.message : String(err)}), so try again, or tell the user.`);
  }
}
