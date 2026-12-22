/**
 * The bibliography's `.bbl` put into the document in place of `\bibliography{…}`, and taken out
 * again (Project → Inline Bibliography from .bbl, Remove Inlined Bibliography; docs/11 §5f). For
 * a journal or arXiv that wants one `.tex` file and runs no BibTeX: the document then typesets
 * to the same pages with no `.bib` and no `.bbl`.
 *
 * Inlining comments out the one `\bibliography{…}` line of the document's files (its place, if it
 * is commented out already, is that line, left as it is) and puts the `.bbl` on the lines after it,
 * between two marker comments. `\bibliographystyle{…}` stays: it writes nothing but `\bibstyle`
 * into the `.aux`, which runs no program once `\bibliography` is gone, and natbib (and others)
 * take the citations' brackets and punctuation from it (`\bibstyle@plainnat`): commented out,
 * the citations would change. Removing takes the block out and gives the line back as it was, to
 * the byte. Plain functions of the files' text ('\n' line ends, as the editor holds it).
 */

import type { BibliographyFiles } from '@texforge/protocol';

import type { Encoding } from './text-format.ts';

/** The first line of the block (followed by the `.bbl`'s name; the next line says how to take it out). */
export const INLINE_BEGIN = '% >>> TeXforge: inlined bibliography';
/** The last line of the block. */
export const INLINE_END = '% <<< TeXforge: end of inlined bibliography';
/** Put at the end of the `\bibliography` line commented out (and taken off again). */
export const INLINE_TAG = ' % TeXforge: inlined below';

export interface SourceText {
  file: string;
  text: string;
}

export interface Change {
  from: number;
  to: number;
  insert: string;
}

export type InlinePlan = { ok: true; file: string; line: number; changes: Change[]; commented: boolean } | { ok: false; reason: string };
export type RestorePlan = { ok: true; edits: Array<{ file: string; changes: Change[] }>; blocks: number; uncommented: number } | { ok: false; reason: string };

/** The first `%` that starts a comment (not `\%`), or -1. */
function commentAt(line: string): number {
  for (let i = 0; i < line.length; i++) {
    if (line[i] === '\\') i++;
    else if (line[i] === '%') return i;
  }
  return -1;
}

/** `\bibliography` itself (not `\bibliographystyle`) in `s`, from `from`: its index, or -1. */
function commandAt(s: string, from = 0): number {
  const re = /\\bibliography(?![A-Za-z@])/g;
  re.lastIndex = from;
  for (let m = re.exec(s); m; m = re.exec(s)) {
    // not `\\bibliography` (a line break, then the word)
    let slashes = 0;
    for (let j = m.index - 1; j >= 0 && s[j] === '\\'; j--) slashes++;
    if (slashes % 2 === 0) return m.index;
  }
  return -1;
}

interface Line {
  file: string;
  /** 1-based. */
  number: number;
  start: number;
  /** Before the '\n' (or the end of the text). */
  end: number;
  text: string;
}

function* lines(f: SourceText): Generator<Line> {
  let start = 0;
  for (let n = 1; start <= f.text.length; n++) {
    const nl = f.text.indexOf('\n', start);
    const end = nl < 0 ? f.text.length : nl;
    yield { file: f.file, number: n, start, end, text: f.text.slice(start, end) };
    if (nl < 0) break;
    start = nl + 1;
  }
}

/** The `\bibliography{…}` command at `at` in the line: the index after its argument, or -1. */
function argumentEnd(line: string, at: number): number {
  let i = at + '\\bibliography'.length;
  while (line[i] === ' ' || line[i] === '\t') i++;
  if (line[i] !== '{') return -1;
  let depth = 0;
  for (; i < line.length; i++) {
    if (line[i] === '{') depth++;
    else if (line[i] === '}' && --depth === 0) return i + 1;
  }
  return -1;
}

const where = (l: Line): string => `${l.file}, line ${l.number}`;

/** Where a block is: the lines from INLINE_BEGIN to INLINE_END. */
function blocks(f: SourceText): Array<{ begin: Line; end: Line | null }> {
  const out: Array<{ begin: Line; end: Line | null }> = [];
  let open: Line | null = null;
  for (const l of lines(f)) {
    if (l.text.startsWith(INLINE_BEGIN)) {
      if (open) out.push({ begin: open, end: null });
      open = l;
    } else if (open && l.text === INLINE_END) {
      out.push({ begin: open, end: l });
      open = null;
    }
  }
  if (open) out.push({ begin: open, end: null });
  return out;
}

/** The lines with `\bibliography` in force, and those that are a comment naming it. */
function bibliographyLines(files: readonly SourceText[]): { active: Array<{ line: Line; at: number }>; commented: Array<{ line: Line; at: number }> } | { reason: string } {
  const active: Array<{ line: Line; at: number }> = [];
  const commented: Array<{ line: Line; at: number }> = [];
  for (const f of files) {
    for (const l of lines(f)) {
      const c = commentAt(l.text);
      const code = c < 0 ? l.text : l.text.slice(0, c);
      const at = commandAt(code);
      if (at >= 0) {
        if (commandAt(code, at + 1) >= 0) return { reason: `${where(l)} has \\bibliography twice.` };
        active.push({ line: l, at });
        continue;
      }
      // a line that is a comment from its start, naming \bibliography
      if (c >= 0 && l.text.slice(0, c).trim() === '' && commandAt(l.text, c) >= 0) commented.push({ line: l, at: c });
    }
  }
  return { active, commented };
}

/**
 * The edit that makes the document's one `\bibliography{…}` name `name` alone (a new `.bib`,
 * as the document names files: relative to the main file's folder, without `.bib`).
 */
export function planRepoint(files: readonly SourceText[], name: string): { ok: true; file: string; line: number; changes: Change[] } | { ok: false; reason: string } {
  const found = bibliographyLines(files);
  if ('reason' in found) return { ok: false, reason: found.reason };
  if (found.active.length !== 1) return { ok: false, reason: found.active.length === 0 ? 'The document has no \\bibliography{…} line in force.' : `The document has \\bibliography in ${found.active.length} places.` };
  const { line, at } = found.active[0]!;
  const end = argumentEnd(line.text, at);
  if (end < 0) return { ok: false, reason: `${where(line)}: the argument of \\bibliography does not close on its line.` };
  const open = line.text.indexOf('{', at);
  return { ok: true, file: line.file, line: line.number, changes: [{ from: line.start + open + 1, to: line.start + end - 1, insert: name }] };
}

/** Whether the bibliography is inlined in one of the files already (a block's first line). */
export function hasInlined(files: readonly SourceText[]): boolean {
  return files.some((f) => blocks(f).length > 0);
}

/** Refusal of a second inlining. */
export const INLINED_ALREADY = 'The bibliography is inlined already: Remove Inlined Bibliography takes it out.';

/**
 * The edit that puts `bbl` (the `.bbl`'s text) into the document, in place of its one
 * `\bibliography{…}` line; `files` are the document's own files, the main file first.
 */
export function planInline(files: readonly SourceText[], bbl: string, job: string): InlinePlan {
  if (hasInlined(files)) return { ok: false, reason: INLINED_ALREADY };
  const found = bibliographyLines(files);
  if ('reason' in found) return { ok: false, reason: found.reason };
  const { active, commented } = found;
  if (active.length > 1) return { ok: false, reason: `The document has \\bibliography in ${active.length} places (${active.map((a) => where(a.line)).join('; ')}): inlining takes one.` };
  const bblText = bbl.replace(/\r\n?/g, '\n');
  const body = bblText.endsWith('\n') ? bblText : bblText + '\n';
  const block = `${INLINE_BEGIN}, from ${job}.bbl\n% (Project → Remove Inlined Bibliography takes it out)\n${body}${INLINE_END}`;
  const insertAfter = (l: Line, newLine: string): Change => {
    const f = files.find((x) => x.file === l.file)!;
    // the last line, with no line end: the block goes on lines of its own, ending as the file did
    if (l.end === f.text.length) return { from: l.start, to: l.end, insert: `${newLine}\n${block}` };
    return { from: l.start, to: l.end + 1, insert: `${newLine}\n${block}\n` };
  };
  if (active.length === 1) {
    const { line, at } = active[0]!;
    const end = argumentEnd(line.text, at);
    if (end < 0) return { ok: false, reason: `${where(line)}: the argument of \\bibliography does not close on its line.` };
    const c = commentAt(line.text);
    const after = (c < 0 ? line.text.slice(end) : line.text.slice(end, c)).trim();
    if (after) return { ok: false, reason: `${where(line)} has more after \\bibliography{…} (${after.slice(0, 40)}): put it on a line of its own first.` };
    const newLine = `${line.text.slice(0, at)}%${line.text.slice(at)}${INLINE_TAG}`;
    return { ok: true, file: line.file, line: line.number, changes: [insertAfter(line, newLine)], commented: false };
  }
  if (commented.length === 1) {
    const { line } = commented[0]!;
    return { ok: true, file: line.file, line: line.number, changes: [insertAfter(line, line.text)], commented: true };
  }
  if (commented.length > 1) return { ok: false, reason: `There is no \\bibliography line, and ${commented.length} commented out (${commented.map((a) => where(a.line)).join('; ')}): uncomment the one to use.` };
  return { ok: false, reason: 'The document has no \\bibliography line to put the bibliography in place of.' };
}

/** The edits that take every inlined block out and give the `\bibliography` lines back. */
export function planRestore(files: readonly SourceText[]): RestorePlan {
  const edits: Array<{ file: string; changes: Change[] }> = [];
  let count = 0;
  let uncommented = 0;
  for (const f of files) {
    const found = blocks(f);
    if (found.length === 0) continue;
    const unclosed = found.find((b) => b.end === null);
    if (unclosed) return { ok: false, reason: `${where(unclosed.begin)}: the inlined bibliography has no end marker (${INLINE_END}); take it out by hand.` };
    const all = [...lines(f)];
    const changes: Change[] = [];
    for (const b of found) {
      const end = b.end!;
      const before = all[b.begin.number - 2];
      const atEof = end.end === f.text.length;
      // the line before the block: given back as it was if inlining commented it out
      if (before && before.text.endsWith(INLINE_TAG)) {
        const line = before.text.slice(0, -INLINE_TAG.length);
        const c = commentAt(line);
        if (c >= 0 && commandAt(line, c) === c + 1) {
          const restored = line.slice(0, c) + line.slice(c + 1);
          changes.push({ from: before.start, to: atEof ? end.end : end.end + 1, insert: atEof ? restored : `${restored}\n` });
          uncommented++;
          count++;
          continue;
        }
      }
      // (inserted after a line that ended the file: the '\n' before the block goes too)
      changes.push(atEof && b.begin.start > 0 ? { from: b.begin.start - 1, to: end.end, insert: '' } : { from: b.begin.start, to: atEof ? end.end : end.end + 1, insert: '' });
      count++;
    }
    edits.push({ file: f.file, changes });
  }
  if (count === 0) return { ok: false, reason: 'The document has no inlined bibliography to take out.' };
  return { ok: true, edits, blocks: count, uncommented };
}

/**
 * The `.bbl` to inline from the session's bibliography files (object -6), as text in the target
 * file's encoding; or why not: a run not finished, biblatex or citation-style-language, no `.bbl`,
 * or one that is out of date.
 */
export function bblToInline(state: BibliographyFiles, encoding: Encoding): { ok: true; bbl: string; job: string } | { ok: false; reason: string } {
  if (!state.settled) return { ok: false, reason: 'The document has not finished typesetting: inline the bibliography once it has.' };
  if (state.program === 'biber')
    return {
      ok: false,
      reason:
        'This document uses biblatex. Its .bbl is data for biblatex to read (\\entry … \\endentry), not text to typeset, and it works only with the biblatex that wrote it: it cannot go into the document. A journal or arXiv that accepts biblatex takes the .bbl file itself, beside the .tex.',
    };
  if (state.program === 'citeproc')
    return {
      ok: false,
      reason:
        'This document uses citation-style-language. It reads its .bbl at \\begin{document} for the citations as well as for the bibliography (and under LuaLaTeX uses none), so the .bbl cannot be put in place of \\printbibliography.',
    };
  if (state.program === null) return { ok: false, reason: 'The document was last typeset with no BibTeX bibliography: there is no \\bibdata in its .aux (no \\bibliography{…}, or nothing cited).' };
  const file = state.files.find((f) => f.name === `${state.job}.bbl`);
  if (!file) return { ok: false, reason: `There is no ${state.job}.bbl: BibTeX has not made one. Its messages are in the log.` };
  if (!state.current)
    return {
      ok: false,
      reason: `${state.job}.bbl is out of date: it is not from BibTeX's run on the document's citations and .bib files as they are now (a .bib or .bst BibTeX could not find keeps the older .bbl; its messages are in the log).`,
    };
  if (encoding === 'latin1') return { ok: true, bbl: file.bytes, job: state.job };
  if (encoding !== 'utf-8') return { ok: false, reason: 'The file is UTF-16: the .bbl’s bytes cannot go into it as they are.' };
  try {
    return { ok: true, bbl: new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(file.bytes, (c) => c.charCodeAt(0))), job: state.job };
  } catch {
    return { ok: false, reason: `${state.job}.bbl is not UTF-8 (its .bib files are in another encoding), and the file it would go into is.` };
  }
}
