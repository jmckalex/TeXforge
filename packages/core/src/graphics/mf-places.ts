/**
 * Where each character of a Metafont run was begun: the file and line of its `beginchar`, as
 * Metafont itself reports it, for the preview's pages and Outline (graphics/session.ts). A font
 * such as Computer Modern's `cmr10.mf` is only parameters and `generate roman`: its characters are
 * in the files Metafont reads after it (`romanu.mf` …), and the code alone does not say which,
 * since a code may be defined in several files under conditions.
 *
 * The run (worker.ts) appends to `extra_beginchar`, which plain's `beginchar` scans once the code
 * is known, a macro that shows the code with `showstopping` on: Metafont then prints the context,
 * whose last line is the line of the file being read (`l.13 beginchar("A",…`); the file is the one
 * the log's parentheses have open. It does so in batch mode, so the reports go to the log only.
 *
 * `unmark` takes the reports out of the transcript and puts back what Metafont would have written
 * without them: the command line as typed, and each line a report broke. `batchmode`, as any mode
 * command, first ends the line (an empty one if it was empty), and after the report Metafont writes
 * as at the start of a line; so what follows is joined to the line broken where Metafont would
 * have written it there (after the space it puts before a character's `[65]` or a file's `(name`,
 * if there was room; straight after for a `)`; an empty line, a print_ln, ends it), and the line
 * wrapped again at the log's width (`max_print_line`, read from the `**` line). On Computer Modern
 * and the test's font the transcript is the same byte for byte; it can differ by a space when the
 * terminal's column was not the log's (tracing sent to the log only just before a `beginchar`).
 */

import type { CharSpan } from './mp-scan.ts';

/** The string each report shows, before the code. */
export const MF_MARK = 'texforge-beginchar';

/** The statements, on the command line after `nonstopmode;`, that make each `beginchar` report itself. */
export const MF_MARK_SETUP =
  `def texforge_beginchar_=batchmode;begingroup interim showstopping:=1;show "${MF_MARK} "&decimal charcode;endgroup;nonstopmode enddef;` +
  'extra_beginchar:=extra_beginchar&"texforge_beginchar_;";';

/** A `beginchar` Metafont reported: the code it was given, the files open (as the log names them) and the line. */
export interface MfMark {
  code: number;
  /** The files being read, the first outermost: the last is the one `beginchar` was read from. */
  files: string[];
  /** Its line (that of the end of `beginchar`'s arguments), or null if Metafont showed none. */
  line: number | null;
}

/**
 * The report of each character of a GF file, given their codes in the order they were shipped: in
 * order when there are as many reports (a code can change before it is shipped, as Computer Modern's
 * `code_offset` does), else the next report with the same code; null for none.
 */
export function marksOfChars(codes: readonly number[], marks: readonly MfMark[]): Array<MfMark | null> {
  if (marks.length === codes.length) return [...marks];
  let from = 0;
  return codes.map((code) => {
    for (let k = from; k < marks.length; k++) {
      if (marks[k]!.code === code) {
        from = k + 1;
        return marks[k]!;
      }
    }
    return null;
  });
}

/** The span a character reported at `line` is in: the last `beginchar` at or before it, if the line is inside it. */
export function spanAtLine(spans: readonly CharSpan[], bytes: Uint8Array, line: number): CharSpan | null {
  let found: CharSpan | null = null;
  for (const s of spans) if (s.line <= line) found = s;
  if (!found) return null;
  let end = found.line;
  for (let i = found.from; i < found.to && i < bytes.length; i++) if (bytes[i] === 10) end++;
  return line <= end ? found : null;
}

/** The line of a Metafont file that reads `printed` (`input roman`, Computer Modern's `generate roman`), or null. */
export function inputLine(bytes: Uint8Array, printed: string): number | null {
  const name = printed.slice(printed.lastIndexOf('/') + 1).replace(/\.mf$/i, '');
  const esc = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const reads = new RegExp(`(?:^|[^A-Za-z_])(?:input|generate)\\s+(?:\\S*/)?${esc}(?:\\.mf)?(?![A-Za-z0-9_.])`);
  const named = new RegExp(`(?:^|[^A-Za-z_])${esc}(?![A-Za-z_])`);
  const lines = new TextDecoder('latin1').decode(bytes).split('\n').map((l) => l.replace(/%.*/, ''));
  const k = lines.findIndex((l) => reads.test(l));
  const j = k >= 0 ? k : lines.findIndex((l) => named.test(l));
  return j >= 0 ? j + 1 : null;
}

/** A name Metafont printed after `(`: a path, up to a space or a bracket (as mp-log.ts reads them). */
const OPENED = /^\(([^\s()[\]{}]+)/;
const MARK_LINE = new RegExp(`^>> "${MF_MARK} (-?\\d+(?:\\.\\d+)?)"$`);

/**
 * The transcript without the reports, and the reports in the order Metafont made them. `typed` is
 * the command line as run (with `MF_MARK_SETUP`) and `plain` as it would have been without it.
 */
export function unmark(log: string, typed: string, plain: string): { log: string; marks: MfMark[] } {
  const { text, width } = restoreCommandLine(log, typed, plain);
  // without a width read from the log, nothing is taken as wrapped
  const W = width ?? Number.MAX_SAFE_INTEGER;
  const phys = text.split('\n');
  // logical lines: a physical line of exactly the width was wrapped and goes on in the next
  const lines: Array<{ pieces: string[]; text: string }> = [];
  for (let i = 0, pieces: string[] = []; i < phys.length; i++) {
    const p = phys[i]!;
    pieces.push(p);
    if (p.length === W && i < phys.length - 1) continue;
    lines.push({ pieces, text: pieces.join('') });
    pieces = [];
  }
  const isMark = (k: number): boolean => k < lines.length && MARK_LINE.test(lines[k]!.text);
  const marks: MfMark[] = [];
  /** The lines put back: as they were (`pieces`), or made anew and wrapped again. */
  const out: Array<{ pieces: string[] | null; text: string; joined: boolean }> = [];
  const files: string[] = [];
  let i = 0;
  while (i < lines.length) {
    const l = lines[i]!;
    if (!isMark(i)) {
      out.push({ pieces: l.pieces, text: l.text, joined: false });
      i++;
      if (l.text.startsWith('! ')) {
        // an error: its context and help are the source's text, not files, to the empty line
        for (; i < lines.length && lines[i]!.text !== '' && !isMark(i); i++) out.push({ pieces: lines[i]!.pieces, text: lines[i]!.text, joined: false });
      } else scanFiles(l.text, files);
      continue;
    }
    // `batchmode` began a line: an empty one if the line was empty, else it broke the line
    let prev = out.at(-1);
    let open = false;
    if (prev && prev.pieces?.at(-1) === '') {
      if (prev.text === '') {
        out.pop();
        prev = undefined;
      } else open = true; // a line that ended at the width: wrapped, then the empty line
    } else if (prev) open = true;
    // the reports, each `>> "…"`, `! OK.`, the context, then two empty lines (the help's end, `nonstopmode`)
    let k = i;
    for (;;) {
      const v = Math.round(Number(MARK_LINE.exec(lines[k]!.text)![1]));
      let at: number | null = null;
      for (k++; k < lines.length && lines[k]!.text !== ''; k++) {
        // a context line as wide as the log was taken as wrapped: its own lines
        for (const piece of lines[k]!.pieces) {
          const c = /^l\.(\d+) /.exec(piece);
          if (c) at = Number(c[1]);
        }
      }
      marks.push({ code: ((v % 256) + 256) % 256, files: [...files], line: at });
      k++;
      if (k < lines.length && lines[k]!.text === '') k++;
      // another straight after: its `batchmode` line is empty
      if (lines[k]?.text === '' && isMark(k + 1)) k++;
      if (!isMark(k)) break;
    }
    i = k;
    const next = lines[i];
    if (!prev || !open || !next) continue;
    const f = prev.text.length % W;
    if (f === 0) {
      // the line had just been wrapped: what follows was written as it would have been
      prev.text += next.text;
      prev.pieces = null;
      scanFiles(next.text, files);
      i++;
      continue;
    }
    // What follows was written at the start of a line; it goes on in the line broken if Metafont
    // would have written it there: after the space it puts before a character's `[65]` or a
    // file's `(name` when the line is not empty and there is room, or straight after for a `)`.
    // An empty line is a print_ln, which ends the broken line; anything else began a line anyway.
    const name = OPENED.exec(next.text)?.[1];
    const join =
      next.text === '' ? ''
      : next.text.startsWith('[') ? (f > W - 9 ? null : ' ')
      : name !== undefined ? (f + name.length > W - 2 ? null : ' ')
      : next.text.startsWith(')') ? ''
      : null;
    if (join === null) continue;
    // and further along, where the line is now longer, a space Metafont put before a `(name` or a
    // `[65]` is a new line if it would not have had room
    const [first, ...more] = rebreak(prev.text + join + next.text, prev.text.length + join.length, W);
    prev.text = first!;
    prev.pieces = null;
    prev.joined = true;
    for (const m of more) out.push({ pieces: null, text: m, joined: true });
    scanFiles(next.text, files);
    i++;
  }
  const physical: string[] = [];
  for (const o of out) physical.push(...(o.pieces ?? wrap(o.text, W, o.joined)));
  return { log: physical.join('\n'), marks };
}

/**
 * A line put back, split where Metafont would have begun a new line in place of a space from
 * `from` on: before a `(name` that would not fit (start_input: the terminal's column and the
 * name past `max_print_line - 2`), before a `[65]` past `max_print_line - 9` (ship_out).
 */
function rebreak(text: string, from: number, W: number): string[] {
  const out: string[] = [];
  let start = 0;
  const re = / (?:\(([^\s()[\]{}]+)|\[\d)/g;
  re.lastIndex = from;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    const column = (m.index - start) % W;
    if (m[1] !== undefined ? column + m[1].length > W - 2 : column > W - 9) {
      out.push(text.slice(start, m.index));
      start = m.index + 1;
    }
  }
  out.push(text.slice(start));
  return out;
}

/** A logical line as Metafont writes it: broken after every `W` characters. */
function wrap(text: string, W: number, joined: boolean): string[] {
  if (text.length === 0) return [''];
  const parts: string[] = [];
  for (let k = 0; k < text.length; k += W) parts.push(text.slice(k, k + W));
  // a line that ends at the width ends with a wrap: then an empty line if a print_ln followed,
  // which a line rebuilt from pieces cannot tell; a new line (print_nl) adds none
  if (text.length % W === 0 && !joined) parts.push('');
  return parts;
}

function scanFiles(line: string, files: string[]): void {
  for (let k = 0; k < line.length; k++) {
    const c = line[k];
    if (c === '(') {
      const m = OPENED.exec(line.slice(k));
      if (m) {
        files.push(m[1]!);
        k += m[0].length - 1;
      } else files.push('');
    } else if (c === ')') files.pop();
  }
}

/** The log with its `**` line as typed without the reports, and the log's width read from it. */
function restoreCommandLine(log: string, typed: string, plain: string): { text: string; width: number | null } {
  const start = log.startsWith('**') ? 0 : log.indexOf('\n**') + 1;
  if (start === 0 && !log.startsWith('**')) return { text: log, width: null };
  const want = `**${typed}`;
  const lines: string[] = [];
  let end = start;
  let joined = '';
  while (joined.length < want.length && end < log.length) {
    const nl = log.indexOf('\n', end);
    const line = log.slice(end, nl < 0 ? log.length : nl);
    lines.push(line);
    joined += line;
    end = nl < 0 ? log.length : nl + 1;
  }
  // the command is longer than a line (the setup alone is): its first line is as wide as the log
  if (joined !== want || lines.length < 2) return { text: log, width: null };
  const W = lines[0]!.length;
  // a command that ends at the width: the wrap, then print_ln's empty line
  if (want.length % W === 0 && log.startsWith('\n', end)) end++;
  return { text: log.slice(0, start) + wrap(`**${plain}`, W, false).join('\n') + '\n' + log.slice(end), width: W };
}
