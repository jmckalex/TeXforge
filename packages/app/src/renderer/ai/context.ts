/**
 * The editor's state as the AI side bar (docs/27-ai-side-bar.md) tells the model, read when a
 * message is sent: the numbered lines about the cursor, the selection and a few facts. Pure and
 * without the DOM, so that unit tests load it; main writes the words round it (main/ai/prompt.ts).
 */

import type { FileId, Structure } from '@texforge/protocol';
import { AI_LIMITS, type AiContext } from '../../shared/ai-api.ts';

export interface ContextSource {
  /** The file on screen; null if none is. */
  file: FileId | null;
  text: string;
  /** The cursor and the selection, offsets in `text`. */
  head: number;
  from: number;
  to: number;
  /** The line of `text` on which the heading above the cursor stands (`sectionAbove`); null if none. */
  section: number | null;
  openFiles: readonly FileId[];
  mainFile: FileId | null;
  engine: string;
  errors: number;
}

/** Lines before and after the cursor, and the most characters of them and of the selection. */
const LINES_AROUND = 40;
const AROUND_CHARS = AI_LIMITS.around;
const SELECTION_CHARS = AI_LIMITS.selection;
/** The most characters of a heading's line. */
const HEADING_CHARS = 200;
/** A sectioning command, KOMA-Script's too; what a comment holds is taken off the line first. */
const HEADING = /\\(?:part|chapter|(?:sub){0,2}section|(?:sub)?paragraph|add(?:part|chap|sec))(?![A-Za-z@])/;

/** A line as the model sees it, with its number (from 1): `   201| …`. */
export const numberedLine = (n: number, text: string): string => `${String(n).padStart(6)}| ${text}`;

/**
 * The line of the last heading of `file` at or before line `line`, as the outline has it, or null.
 * A heading of another file is never named, so that a bibliography or a table's file, which come
 * after every heading of the document, are not told its last one. Only the line is taken: the
 * outline's titles are what TeX wrote, and can hold whatever a document read, from anywhere.
 */
export function sectionAbove(outline: Structure['outline'], file: FileId, line: number): number | null {
  let best: number | null = null;
  for (const o of outline) if (o.file === file && o.line !== undefined && o.line <= line && (best === null || o.line > best)) best = o.line;
  return best;
}

const highSurrogate = (c: number): boolean => c >= 0xd800 && c <= 0xdbff;
const lowSurrogate = (c: number): boolean => c >= 0xdc00 && c <= 0xdfff;

/** At most `max` UTF-16 units of `s`, and never half of a pair. */
export function clip(s: string, max: number): string {
  if (s.length <= max) return s;
  return s.slice(0, Math.max(0, highSurrogate(s.charCodeAt(max - 1)) ? max - 1 : max));
}

/** The number (from 1) of the line a position is on. */
function lineOf(text: string, pos: number): number {
  let n = 1;
  for (let i = text.indexOf('\n'); i >= 0 && i < pos; i = text.indexOf('\n', i + 1)) n++;
  return n;
}

/** A line too long for its room, cut about the cursor, with how much is cut at each end. */
function cutAbout(line: string, column: number, room: number): string {
  // room for the cursor's mark and the two notes
  const space = room - 80;
  let end = Math.min(line.length, Math.max(0, column - Math.floor(space / 2)) + space);
  let start = Math.max(0, end - space);
  if (lowSurrogate(line.charCodeAt(start))) start++;
  if (highSurrogate(line.charCodeAt(end - 1))) end--;
  const note = (n: number): string => `[cut: ${n} characters]`;
  return `${start > 0 ? note(start) : ''}${line.slice(start, column)}<cursor>${line.slice(column, end)}${end < line.length ? note(line.length - end) : ''}`;
}

const leftOut = (first: number, last: number): string => `[cut: ${first === last ? `line ${first} is` : `lines ${first} to ${last} are`} left out]`;

/**
 * A heading's line as the source has it now, for the model: trimmed and cut; null if no heading
 * command stands on it (the text changed since it was typeset).
 */
function headingLine(line: string | undefined): string | null {
  const code = line?.replace(/(?<!\\)((?:\\\\)*)%.*/, '$1').replaceAll('\\\\', '');
  return code !== undefined && HEADING.test(code) ? clip(line!.trim(), HEADING_CHARS) : null;
}

/**
 * The numbered lines about the cursor (`row` from 0, `column` in UTF-16 units) with `<cursor>` at
 * its place: the cursor's own line first in the budget, then lines before and after in turn, at
 * most `LINES_AROUND` of each, while they fit.
 */
function around(lines: readonly string[], row: number, column: number): string {
  // room for the two notes of lines left out
  const room = AROUND_CHARS - 200;
  const own = lines[row]!;
  const number = numberedLine(row + 1, '');
  let cursorLine = `${number}${own.slice(0, column)}<cursor>${own.slice(column)}`;
  if (cursorLine.length > room) cursorLine = number + cutAbout(own, column, room - number.length);
  let left = room - cursorLine.length;
  const before = { step: -1, rows: [] as string[], full: false };
  const after = { step: 1, rows: [] as string[], full: false };
  for (let k = 1; k <= LINES_AROUND; k++) {
    for (const side of [before, after]) {
      const at = row + side.step * k;
      if (side.full || at < 0 || at >= lines.length) continue;
      const line = numberedLine(at + 1, lines[at]!);
      if (line.length + 1 > left) side.full = true;
      else {
        side.rows.push(line);
        left -= line.length + 1;
      }
    }
  }
  const out = [...before.rows.reverse(), cursorLine, ...after.rows];
  const first = Math.max(0, row - LINES_AROUND);
  const last = Math.min(lines.length - 1, row + LINES_AROUND);
  if (before.full) out.unshift(leftOut(first + 1, row - before.rows.length));
  if (after.full) out.push(leftOut(row + after.rows.length + 2, last + 1));
  return out.join('\n');
}

export function readContext(source: ContextSource): AiContext {
  const facts = { openFiles: source.openFiles.slice(0, AI_LIMITS.openFiles), mainFile: source.mainFile, engine: source.engine, errors: source.errors };
  if (source.file === null) return { file: null, line: 1, column: 1, selection: null, around: '', section: null, ...facts };
  const { text } = source;
  const inText = (n: number): number => Math.max(0, Math.min(n, text.length));
  const head = inText(source.head);
  const from = inText(Math.min(source.from, source.to));
  const to = inText(Math.max(source.from, source.to));
  const line = lineOf(text, head);
  const lineStart = head === 0 ? 0 : text.lastIndexOf('\n', head - 1) + 1;

  let selection: AiContext['selection'] = null;
  if (from < to) {
    let selected = text.slice(from, to);
    if (selected.length > SELECTION_CHARS) {
      const kept = clip(selected, SELECTION_CHARS - 200);
      selected = `${kept}\n[cut: the selection has ${selected.length} characters and only the first ${kept.length} are shown; replace_selection would replace all of it]`;
    }
    // a selection that ends with a line break does not take the line after it
    selection = { fromLine: lineOf(text, from), toLine: lineOf(text, text[to - 1] === '\n' ? to - 1 : to), text: selected };
  }

  const lines = text.split('\n');
  return {
    file: source.file,
    line,
    column: [...text.slice(lineStart, head)].length + 1,
    selection,
    around: around(lines, line - 1, head - lineStart),
    section: source.section === null ? null : headingLine(lines[source.section - 1]),
    ...facts,
  };
}
