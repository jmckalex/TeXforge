/**
 * The five tools of the AI side bar (docs/24-ai-side-bar.md), carried out in the window, which has
 * the text, the cursor and the editor; shared/ai-tools.ts has their schemas, and main has checked
 * each call's arguments against them.
 *
 * The document is untrusted text: whatever it makes the model ask for, only text files of the open
 * project are read and edited, and never something that decides what may run. A refusal is an
 * ordinary result with `ok` false and a sentence that says what to do instead, so that the model
 * can try again. Without the DOM, so that unit tests load it.
 */

import type { Diagnostic, FileId } from '@texforge/protocol';
import type { AiToolCall, AiToolResult } from '../../shared/ai-api.ts';
import type { FileEntry, FileKind } from '../../shared/api.ts';
import type { EditorPane } from '../panes.ts';
import { clip, numberedLine } from './context.ts';

export interface ToolHost {
  /** The project's files, as the side bar on the left lists them. */
  files(): readonly FileEntry[];
  /** The text of a project file with its unsaved changes; null if it cannot be read as text. */
  text(file: FileId): Promise<string | null>;
  /** Open a file's tab without showing it, if it is not open. False if that failed. */
  openQuietly(file: FileId): Promise<boolean>;
  editor: Required<Pick<EditorPane, 'applyEdit' | 'heldPlace' | 'busyWith'>>;
  /** The problems as the window shows them now. */
  diagnostics(): readonly Diagnostic[];
  /** Whether the answer the call is part of has been stopped: applyEdit then changes nothing. */
  stopped?(): boolean;
}

/** What one call of read_file gives at most. */
const READ_LINES = 1500;
const READ_CHARS = 60_000;
const LISTED_FILES = 500;
/** The most characters of the changed lines shown after an edit. */
const SHOWN_CHARS = 8000;
const PROBLEMS = 50;
/** Occurrences of old_text are counted up to here. */
const MANY = 1000;
/**
 * Signs that the model gave more than what replaces the selection, in characters of the paragraph
 * around it: the `NEXT` directly before it or after it; or stretches of `PART` or more from
 * anywhere there that make `LONG` together.
 */
const NEXT = 40;
const PART = 30;
const LONG = 100;
/** How long an edit waits for an input method to finish composing, and how often it looks (ms). */
const COMPOSING_MS = 5000;
const COMPOSING_STEP_MS = 50;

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

const refuse = (text: string): AiToolResult => ({ ok: false, text });
const unixEnds = (s: string): string => s.replace(/\r\n?/g, '\n');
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
  const want = path.toLowerCase().replace(/\\/g, '/').replace(/^(?:\.{0,2}\/)+/, '');
  const unlike = (p: string): number => {
    const q = p.toLowerCase();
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

/** The listed file of a path, exactly as list_files gives it; or why there is none. */
function lookUp(host: ToolHost, path: string): FileEntry | string {
  const files = host.files();
  const entry = files.find((f) => f.path === path);
  if (entry) return entry;
  const near = similar(path, files.map((f) => f.path));
  return `No file of the project is called ${clip(path, 200)}, so ${near.length > 0 ? `use one of these paths instead: ${near.join(', ')}.` : 'call list_files and use a path exactly as it gives it.'}`;
}

/** Why the model may not change the file at `path`, or null: only text files of the project, and nothing that decides what may run. */
function mayNotEdit(host: ToolHost, path: string): string | null {
  const entry = lookUp(host, path);
  if (typeof entry === 'string') return entry;
  const parts = path.split('/');
  if (parts.some((p) => p.startsWith('.'))) return `${path} is hidden and can decide what the project may run, so do not change it; tell the user what to change there.`;
  if (parts[parts.length - 1]!.toLowerCase() === 'latexmkrc') return `${path} decides what runs when the project is built, so do not change it; tell the user what to change there.`;
  if (!TEXT_KINDS.has(entry.kind)) return `${path} is not a text file, so it cannot be changed; change a .tex, .bib or text file instead.`;
  // where a link leads is not known here: it may be out of the project, or to one of the files above
  if (entry.link || entry.via) return `${path} is reached through a link, so do not change it; tell the user what to change there.`;
  return null;
}

/** A file's text, or null if it is not one to be read as text. */
async function textOf(host: ToolHost, file: FileId): Promise<string | null> {
  const text = await host.text(file);
  return text === null || text.includes('\0') ? null : text;
}

const unreadable = (path: string): string => `${path} cannot be read as text, so leave it and tell the user.`;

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

/** Where `needle` stands in `text`, overlapping places counted, at most `most` of them. */
function occurrences(text: string, needle: string, most: number): number[] {
  const out: number[] = [];
  for (let i = text.indexOf(needle); i >= 0 && out.length < most; i = text.indexOf(needle, i + 1)) out.push(i);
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

/** old_text is not there; if one place differs from it only in white space, its lines are shown. */
function notFound(path: string, text: string, oldText: string): string {
  const near = looseMatches(text, oldText);
  if (near.length !== 1) return `old_text is not in ${path}, so read the file again with read_file and copy the text exactly, with its line breaks.`;
  const first = linesAt(text, [near[0]!.from])[0]!;
  const last = linesAt(text, [near[0]!.to - 1])[0]!;
  const part = numbered(text.split('\n'), first, last, SHOWN_CHARS - 500);
  const more = part.cut || part.last < last ? '\n[cut: read_file gives the rest]' : '';
  return `old_text is not in ${path} as written, only with other spaces and line breaks, so copy it exactly from ${span(first, last)}:\n${part.rows.join('\n')}${more}`;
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

// ---------------------------------------------------------------- the tools

async function readFile(host: ToolHost, args: Record<string, unknown>): Promise<AiToolResult> {
  const path = String(args['path']);
  const entry = lookUp(host, path);
  if (typeof entry === 'string') return refuse(entry);
  if (!TEXT_KINDS.has(entry.kind)) return refuse(`${path} is not a text file, so it cannot be read; read a .tex, .bib or text file instead.`);
  const text = await textOf(host, path);
  if (text === null) return refuse(unreadable(path));
  if (text === '') return { ok: true, text: `${path} is empty.` };
  const lines = text.split('\n');
  const from = typeof args['from_line'] === 'number' ? args['from_line'] : 1;
  const to = typeof args['to_line'] === 'number' ? Math.min(args['to_line'], lines.length) : lines.length;
  if (from > lines.length) return refuse(`${path} has ${lines.length} lines, so give a from_line of ${lines.length} or less.`);
  if (to < from) return refuse(`to_line is before from_line, so give a to_line of ${from} or more, or leave it out.`);
  // (the first line and the notes have the rest of the room)
  const part = numbered(lines, from, Math.min(to, from + READ_LINES - 1), READ_CHARS - 500 - path.length);
  const out = [`${path}, lines ${from} to ${part.last} of ${lines.length}`, ...part.rows];
  if (part.cut) out.push(`Line ${from} is cut: only the first ${part.cut.kept} of its ${part.cut.of} characters are shown.`);
  if (part.last < to) out.push(`Left out: ${span(part.last + 1, to)}; call read_file with from_line ${part.last + 1} to go on.`);
  return { ok: true, text: out.join('\n') };
}

function listFiles(host: ToolHost): AiToolResult {
  const files = host.files();
  if (files.length === 0) return { ok: true, text: 'The project has no files.' };
  const rows = files.slice(0, LISTED_FILES).map((f) => `${f.path} (${f.size} bytes, ${f.kind})`);
  if (files.length > LISTED_FILES) rows.push(`${files.length - LISTED_FILES} more files are not listed; ask the user for the path of one you miss.`);
  return { ok: true, text: rows.join('\n') };
}

/** The result of an edit: the changed lines as they now read, and where they are (for the side bar's Show). */
async function edited(host: ToolHost, path: string, lines: { fromLine: number; toLine: number }, done: string): Promise<AiToolResult> {
  const { fromLine, toLine } = lines;
  const now = ((await host.text(path)) ?? '').split('\n');
  const part = numbered(now, fromLine, toLine, SHOWN_CHARS - 300 - path.length);
  const out = [`${done} ${path}; ${span(fromLine, toLine)} now read${fromLine === toLine ? 's' : ''}:`, ...part.rows];
  if (part.cut) out.push(`Line ${fromLine} is cut here.`);
  if (part.last < toLine) out.push(`Left out: ${span(part.last + 1, toLine)}; read_file gives the rest.`);
  return { ok: true, text: out.join('\n'), edit: { file: path, fromLine, toLine } };
}

/** Why applyEdit did nothing to `file`, in words for the model: a stop, a command of the editor, else `changed`. */
const notDone = (host: ToolHost, file: FileId, changed: string): AiToolResult =>
  refuse(host.stopped?.() ? 'Stopped by the user.' : host.editor.busyWith(file) === 'command' ? 'The editor is carrying out another command, so try again.' : changed);

/**
 * Waits while the user composes in `file` with an input method (Korean, Japanese, Chinese): a
 * change then would break the syllable. Why the change is not made after all, or null. Nothing
 * comes between this and the read of the text and its change, which follow at once.
 */
async function composed(host: ToolHost, file: FileId): Promise<string | null> {
  for (const end = Date.now() + COMPOSING_MS; host.editor.busyWith(file) === 'composing'; ) {
    if (host.stopped?.()) return 'Stopped by the user.';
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
 * stands elsewhere in the paragraph is no sign of it. White space counts as one space.
 */
function repeatsAround(text: string, from: number, to: number, insert: string): boolean {
  const flat = (s: string): string => s.replace(/\s+/g, ' ');
  const [put, was] = [flat(insert), flat(text.slice(from, to))];
  const [before, after] = around(text, from, to).map(flat) as [string, string];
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

/** Where old_text stands, exactly once, if the change may be made there; else why not. */
function placeOfOld(path: string, text: string, oldText: string, newText: string): number | string {
  let at = 0;
  if (oldText === '') {
    if (text !== '') return 'old_text is empty, which is only for an empty file, so give the text to replace, or use insert_at_cursor.';
  } else {
    const found = occurrences(text, oldText, MANY);
    if (found.length === 0) return notFound(path, text, oldText);
    if (found.length > 1) {
      const times = found.length === MANY ? `${MANY} times or more` : `${found.length} times`;
      return `old_text occurs ${times} in ${path}, in ${lineList(linesAt(text, found))}, so give more of the text around the one you mean, until it occurs only once.`;
    }
    at = found[0]!;
  }
  return addsProgram(path, text, text.slice(0, at) + newText + text.slice(at + oldText.length)) ?? at;
}

/**
 * The change of `oldText` at `at` into `newText`, without what the two share at their ends, so
 * that the cursor and the held places there stay where they are.
 */
function smallest(at: number, oldText: string, newText: string): { from: number; to: number; insert: string; expect: string } {
  const most = Math.min(oldText.length, newText.length);
  let head = 0;
  while (head < most && oldText[head] === newText[head]) head++;
  let tail = 0;
  while (tail < most - head && oldText[oldText.length - 1 - tail] === newText[newText.length - 1 - tail]) tail++;
  // not between the two halves of a surrogate pair
  if (/[\ud800-\udbff]$/.test(oldText.slice(0, head))) head--;
  if (/^[\udc00-\udfff]/.test(oldText.slice(oldText.length - tail))) tail--;
  return { from: at + head, to: at + oldText.length - tail, insert: newText.slice(head, newText.length - tail), expect: oldText.slice(head, oldText.length - tail) };
}

async function editFile(host: ToolHost, args: Record<string, unknown>): Promise<AiToolResult> {
  const path = String(args['path']);
  const no = mayNotEdit(host, path);
  if (no !== null) return refuse(no);
  const oldText = unixEnds(String(args['old_text']));
  const newText = unixEnds(String(args['new_text']));
  if (oldText === newText) return refuse('old_text and new_text are the same, so give a new_text that differs, or change nothing.');
  // looked for before the file is opened, so that a refused edit opens no tab
  const read = await textOf(host, path);
  if (read === null) return refuse(unreadable(path));
  const early = placeOfOld(path, read, oldText, newText);
  if (typeof early === 'string') return refuse(early);
  if (!(await host.openQuietly(path))) return refuse(`${path} could not be opened, so leave it as it is and tell the user.`);
  const typing = await composed(host, path);
  if (typing !== null) return refuse(typing);
  // and again: the open buffer may differ from what was read, or have changed meanwhile
  const text = await textOf(host, path);
  if (text === null) return refuse(unreadable(path));
  const at = placeOfOld(path, text, oldText, newText);
  if (typeof at === 'string') return refuse(at);
  const lines = host.editor.applyEdit(path, smallest(at, oldText, newText));
  if (lines === null) return notDone(host, path, `${path} changed just now, so read it again and retry.`);
  return edited(host, path, lines, 'Edited');
}

async function insertAtCursor(host: ToolHost, args: Record<string, unknown>, place: string): Promise<AiToolResult> {
  const held = host.editor.heldPlace(place);
  if (held === null) return refuse('The file the cursor was in is not open any more, or no file was on screen, so use edit_file with a path and the text to replace.');
  const path = held.file;
  const no = mayNotEdit(host, path);
  if (no !== null) return refuse(no);
  const insert = unixEnds(String(args['text']));
  const typing = await composed(host, path);
  if (typing !== null) return refuse(typing);
  const text = await textOf(host, path);
  // where the place is now: it moves with whatever is typed while the text is read
  const at = host.editor.heldPlace(place);
  if (text === null || at === null || at.file !== path) return refuse(`${path} changed just now, so read it again and use edit_file.`);
  const replaced = text.slice(at.from, at.to);
  // what was selected is replaced only as it was: typed over, it is the user's now (and not sent
  // on to edit_file, which could write over the new words)
  if (at.selected !== '' && replaced !== at.selected) return refuse('The user has changed the selected text since, so leave those lines as they are and write your text in the answer instead.');
  if (replaced === insert) return refuse(insert === '' ? 'text is empty, so give the text to insert.' : 'That text is already there, so go on without inserting it.');
  if (at.from !== at.to && repeatsAround(text, at.from, at.to, insert)) return refuse('The new text repeats what stands around the selection, so give only what replaces the selected text.');
  const program = addsProgram(path, text, text.slice(0, at.from) + insert + text.slice(at.to));
  if (program !== null) return refuse(program);
  const lines = host.editor.applyEdit(path, { from: at.from, to: at.to, insert, expect: replaced });
  if (lines === null) return notDone(host, path, `${path} changed just now, so read it again and use edit_file.`);
  return edited(host, path, lines, at.from === at.to ? 'Inserted into' : 'Replaced the selection in');
}

function problems(host: ToolHost): AiToolResult {
  const all = host.diagnostics();
  if (all.length === 0) return { ok: true, text: 'There are no errors or warnings.' };
  const rank = { error: 0, warning: 1, info: 2 };
  const oneLine = (s: string): string => clip(s.replace(/\s*\n\s*/g, ' ').trim(), 500);
  const rows = [...all]
    .sort((a, b) => rank[a.severity] - rank[b.severity])
    .slice(0, PROBLEMS)
    .map((d) => {
      const file = d.file ?? (d.treeFile === undefined ? null : `${d.treeFile} (TeX installation)`);
      const line = d.line === undefined ? '' : `, line ${d.line}`;
      return `${d.severity}${file === null ? line : ` in ${file}${line}`}: ${oneLine(d.message)}${d.help ? `\n    help: ${oneLine(d.help)}` : ''}`;
    });
  if (all.length > PROBLEMS) rows.push(`${all.length - PROBLEMS} more are left out.`);
  return { ok: true, text: rows.join('\n') };
}

/** Carry out one call. `place` is the name under which the cursor's place was held for this message. */
export async function runTool(host: ToolHost, call: AiToolCall, place: string): Promise<AiToolResult> {
  try {
    switch (call.name) {
      case 'read_file':
        return await readFile(host, call.args);
      case 'list_files':
        return listFiles(host);
      case 'edit_file':
        return await editFile(host, call.args);
      case 'insert_at_cursor':
        return await insertAtCursor(host, call.args, place);
      case 'problems':
        return problems(host);
      default:
        return refuse(`There is no tool called ${String(call.name)}, so use one of those you were given.`);
    }
  } catch (err) {
    return refuse(`${call.name} failed (${err instanceof Error ? err.message : String(err)}), so try again, or tell the user.`);
  }
}
