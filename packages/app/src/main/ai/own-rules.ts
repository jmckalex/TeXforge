/**
 * What may be read while the side bar's own rules hold (`ai.tools` is `own`, docs/27 §3). Main
 * asks before a call goes on to TeXforge's MCP server, which reads whatever of the project it is
 * asked for: a file or folder with a part that begins with a dot, and a link that leads to one or
 * out of the project, are refused in a sentence that tells the model what to do instead. One
 * exception: a .bib file that is a link out of the project (a bibliography kept in one place for
 * all papers) is read here, in the form of the server's read_file; the server follows no such
 * link. Two tools give text without being told which file, so their answers are looked at when
 * they come (`checkOwnAnswer`). With `mcp` neither is asked.
 */

import { lstat, readFile, realpath, stat } from 'node:fs/promises';
import path from 'node:path';

import type { AiToolAnswer } from '../../shared/ai-tool-set.ts';
import { isWithin, resolveInside } from '../paths.ts';

/** The arguments of the tools that name a file or folder of the project (mcp/tools.ts). */
const NAMING = ['path', 'file', 'folder', 'document', 'lint_file'] as const;
/** The tools that change the file they name. */
const CHANGING: ReadonlySet<string> = new Set(['edit_buffer', 'insert_at_cursor', 'replace_selection']);
/** The most characters of a path in a refusal. */
const SHOWN = 200;
const BIB = /\.bib$/i;

const said = (ok: boolean, text: string): AiToolAnswer => ({ ok, content: [{ type: 'text', text }] });
const shown = (p: string): string => (p.length > SHOWN ? `${p.slice(0, SHOWN)}…` : p);
const partsOf = (p: string): string[] => p.split('/').filter((part) => part !== '' && part !== '.');

// The server's limits and the form of its read_file, written here again: mcp/tools.ts and
// mcp/workspace.ts bring the engine and MuPDF, which main's bundle cannot hold
// (ai-own-rules.test.ts compares the two)
const READ_LIMIT = 4 << 20;
const MAX_LINES = 2000;
const MAX_TEXT = 60_000;

/** Numbered lines of a text, from_line, to_line and line_numbers as read_file takes them, capped. */
function numbered(name: string, source: string, args: Record<string, unknown>): AiToolAnswer {
  const lines = source.split(/\r\n|\n|\r/);
  if (lines.length > 1 && lines[lines.length - 1] === '') lines.pop();
  const from = (args['from_line'] as number | undefined) ?? 1;
  const to = Math.min(lines.length, (args['to_line'] as number | undefined) ?? from + MAX_LINES - 1, from + MAX_LINES - 1);
  if (from > lines.length) return said(false, `${name} has ${lines.length} lines.`);
  const width = String(to).length;
  const withNumbers = args['line_numbers'] !== false;
  let body = lines.slice(from - 1, to).map((l, i) => (withNumbers ? `${String(from + i).padStart(width)}  ${l}` : l)).join('\n');
  let shownTo = to;
  if (body.length > MAX_TEXT) {
    body = body.slice(0, MAX_TEXT);
    body = body.slice(0, body.lastIndexOf('\n'));
    shownTo = from + body.split('\n').length - 1;
  }
  const more = shownTo < lines.length ? `; lines ${shownTo + 1}–${lines.length} not shown (ask with from_line ${shownTo + 1})` : '';
  const out = `${name}: lines ${from}–${shownTo} of ${lines.length}${more}\n${body}`;
  return said(true, out.length <= MAX_TEXT ? out : `${out.slice(0, MAX_TEXT)}\n[… ${out.length - MAX_TEXT} more characters left out]`);
}

/** Whether a name begins with a dot, passing over the characters that some file systems pass over. */
const isHidden = (name: string): boolean => name.replace(/\p{Default_Ignorable_Code_Point}/gu, '').startsWith('.');

/** What stands in the way of reading a path. */
type Barred = 'dots' | 'hidden' | 'linked';

async function barred(rootReal: string, asked: string): Promise<Barred | null> {
  const parts = partsOf(asked);
  if (parts.includes('..')) return 'dots';
  if (parts.some(isHidden)) return 'hidden';
  // each link on the way is followed, and where it leads is judged: a linked folder may hold links
  let at = rootReal;
  for (const part of parts) {
    at = path.join(at, part);
    try {
      if (!(await lstat(at)).isSymbolicLink()) continue;
    } catch {
      return null; // not there: the server says so
    }
    try {
      at = await realpath(at);
    } catch {
      return 'linked'; // a link that leads nowhere, or round
    }
    if (!isWithin(rootReal, at) || path.relative(rootReal, at).split(path.sep).some(isHidden)) return 'linked';
  }
  return null;
}

/** The bibliography outside the project that `asked` is a link to, or null if it is none. */
async function outsideBib(rootReal: string, asked: string): Promise<string | null> {
  const parts = partsOf(asked);
  if (!BIB.test(parts[parts.length - 1] ?? '')) return null;
  try {
    // (refused while links may not lead out: the user's setting “outsideFiles” is “ask”)
    const file = await resolveInside(rootReal, parts.join('/'));
    return !isWithin(rootReal, file) && BIB.test(file) && (await stat(file)).isFile() ? file : null;
  } catch {
    return null;
  }
}

/** Its text, as read_file gives a file of the project. */
async function readBib(file: string, asked: string, args: Record<string, unknown>): Promise<AiToolAnswer> {
  const name = partsOf(asked).join('/');
  try {
    const { size } = await stat(file);
    if (size > READ_LIMIT) return said(false, `${name} is ${size} bytes, more than the ${READ_LIMIT} bytes read_file reads.`);
    const bytes = await readFile(file);
    if (bytes.subarray(0, 8192).includes(0)) return said(false, `${name} is not a text file.`);
    return numbered(name, new TextDecoder().decode(bytes), args);
  } catch (e) {
    return said(false, `${name} could not be read: ${(e as Error).message}`);
  }
}

/** The refusal, in the words of the side bar's editing rules (renderer/ai/own-edits.ts). */
function refusal(tool: string, key: string, asked: string, why: Barred): string {
  const p = shown(asked);
  if (why === 'dots') return `${p} has .. in it, so give the path from the project folder, as list_files gives it.`;
  if (CHANGING.has(tool))
    return why === 'hidden'
      ? `${p} is hidden and can decide what the project may run, so do not change it; tell the user what to change there.`
      : `${p} is reached through a link, so do not change it; tell the user what to change there.`;
  const does = tool === 'list_files' ? 'list' : tool === 'open_in_app' ? 'open' : 'read';
  if (why === 'hidden') return `${p} is hidden, so the side bar does not ${does} it; tell the user.`;
  return `${p} is a link to a ${key === 'folder' ? 'folder' : 'file'} outside the project or to a hidden one, so the side bar does not ${does} it; tell the user.`;
}

/**
 * A call of the side bar's model in the project at `root`: null if it may go on to the server,
 * else the answer the model gets in its place.
 */
export async function checkOwnRules(root: string, tool: string, args: Record<string, unknown>): Promise<AiToolAnswer | null> {
  let rootReal: string;
  try {
    rootReal = await realpath(root);
  } catch {
    return null; // no project folder: the server says so
  }
  for (const key of NAMING) {
    const asked = args[key];
    if (typeof asked !== 'string') continue;
    const why = await barred(rootReal, asked);
    if (why === null) continue;
    const reads = tool === 'read_file' && key === 'path' && args['tex_file'] === undefined;
    if (why === 'linked' && (reads || tool === 'read_buffer')) {
      const file = await outsideBib(rootReal, asked);
      if (file !== null) return reads ? readBib(file, asked, args) : said(false, `${shown(asked)} is a bibliography kept outside the project, so read it with read_file.`);
    }
    return said(false, refusal(tool, key, asked, why));
  }
  return null;
}

/**
 * The server's answer as it may go on to the model: read_buffer without a file gives the one in
 * front, and editor_state the text selected in it, which may be one of the files above.
 */
export async function checkOwnAnswer(root: string, tool: string, args: Record<string, unknown>, answer: AiToolAnswer): Promise<AiToolAnswer> {
  const front = tool === 'read_buffer' && args['file'] === undefined;
  if (!answer.ok || (!front && tool !== 'editor_state')) return answer;
  const text = answer.content[0]?.type === 'text' ? answer.content[0].text : '';
  const untold = said(false, 'What is in front in the window cannot be told, so name the file you mean (list_tabs).');
  if (front) {
    // the header of numbered lines: `main.tex (version 3, unsaved changes): lines 1–20 of 20`
    const name = /^([^\n]*) \(version \d+(?:, unsaved changes)?\): lines /.exec(text)?.[1];
    return name === undefined ? untold : ((await checkOwnRules(root, tool, { file: name })) ?? answer);
  }
  let state: { front?: unknown; selection?: (Record<string, unknown> & { text?: unknown }) | null };
  try {
    state = JSON.parse(text) as typeof state;
  } catch {
    return untold;
  }
  const selection = state.selection;
  if (typeof state.front !== 'string' || !selection || typeof selection.text !== 'string') return answer;
  const file = state.front;
  const barredBy = await checkOwnRules(root, 'read_file', { path: file });
  // (a bibliography outside the project is read: its selection too)
  if (barredBy === null || barredBy.ok) return answer;
  delete selection.text;
  delete selection['characters'];
  delete selection['text_cut'];
  selection['text_left_out'] = (barredBy.content[0] as { text: string }).text.replace(/; tell the user\.$/, '.');
  return said(true, JSON.stringify(state, null, 1));
}
