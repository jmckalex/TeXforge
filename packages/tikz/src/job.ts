/**
 * What the picture session gives the engine (docs/22 §1.3, §1.4): the job's first line, which
 * defines `\tfthis` to read the capture macros where the picture is; and the picture's text with
 * `\tfthis` before its `\begin` and a mark, `\tfmark{k}`, before each item and each `\end`, so
 * that the capture's records can be tied to items whatever line TeX thinks it is on (a picture
 * inside a macro's argument reports one line for all of it). Only tokens TikZ runs between
 * statements are added; no line of the paper moves.
 */
import type { Item, Picture, Scope } from './parse.ts';
import { flatItems } from './parse.ts';

/** The macro file's name as the job's first line reads it, unless the session names another. */
export const CAPTURE_MACROS = 'tfcapture.tex';

/** The capture file the macros write: `<jobname>.tfcap`, in the job's directory. */
export function captureFile(jobname: string): string {
  return `${jobname}.tfcap`;
}

/**
 * The job's first line (no line break: put it before the main file's first line, so that no line
 * moves). It defines `\tfthis` to read the macro file there and then, in a group, with the
 * catcodes the file needs and no end-of-line character, by TeX's own `\input` (no LaTeX file
 * hook runs); the file then redefines `\tfthis` to mark the next picture. Plain TeX too.
 */
export function prelude(file: string = CAPTURE_MACROS): string {
  if (/[{}\\%#\s]/.test(file)) throw new Error(`the capture macros' file name cannot hold braces, blanks, % # or \\: ${file}`);
  // by number: plain TeX's \+ is \outer, so `\+ cannot be written in a definition
  const catcodes = [['@', 11], ...[...':;|<>=!?,.-+\'"`'].map((c) => [c, 12] as const)]
    .map(([c, v]) => `\\catcode${(c as string).charCodeAt(0)} ${v} `)
    .join('');
  return (
    `\\def\\tfthis{\\begingroup\\endlinechar-1 \\escapechar92 ${catcodes}` +
    `\\csname\\ifcsname tex_input:D\\endcsname tex_input:D\\else input\\fi\\endcsname{${file}}\\endgroup\\tfthis}`
  );
}

/** What a mark stands before: an item, or the end of a scope (null: of the picture). */
export type MarkTarget = { kind: 'item'; item: Item } | { kind: 'end'; scope: Scope | null };

export interface MarkedPicture {
  /** The picture's text as the job reads it: `\tfthis`, then the text with its marks. */
  text: string;
  /** Mark k's target. */
  marks: MarkTarget[];
  /** Where each mark was inserted, in the picture's own text. */
  at: number[];
  /** An offset of the picture's text → the same place in the job's text. */
  toJob(offset: number): number;
  /** An offset of the job's text → the picture's (inside an inserted token: where it was inserted). */
  fromJob(offset: number): number;
}

export const THIS = '\\tfthis';
export const markText = (k: number): string => `\\tfmark{${k}}`;

/**
 * The picture marked. With `marks: false` only `\tfthis` is added (the picture as written, for the
 * check that marks change nothing).
 */
export function markPicture(pic: Picture, o: { marks?: boolean } = {}): MarkedPicture {
  const marks: MarkTarget[] = [];
  const at: number[] = [];
  if (pic.begin && o.marks !== false) {
    const add = (offset: number, target: MarkTarget): void => {
      marks.push(target);
      at.push(offset);
    };
    for (const { item } of flatItems(pic.items)) add(item.span.from, { kind: 'item', item });
    // the ends: a scope's after its items (scopes nest: an inner end comes before an outer one's)
    const ends: Array<{ offset: number; scope: Scope | null }> = [];
    const walk = (items: readonly Item[]): void => {
      for (const it of items)
        if (it.kind === 'scope') {
          walk(it.items);
          if (it.end) ends.push({ offset: it.end.from, scope: it });
        }
    };
    walk(pic.items);
    if (pic.end) ends.push({ offset: pic.end.from, scope: null });
    for (const e of ends) add(e.offset, { kind: 'end', scope: e.scope });
    // in text order (stable: at one offset, item marks keep their order)
    const order = at.map((_, i) => i).sort((a, b) => at[a]! - at[b]! || a - b);
    const m2 = order.map((i) => marks[i]!);
    const a2 = order.map((i) => at[i]!);
    marks.splice(0, marks.length, ...m2);
    at.splice(0, at.length, ...a2);
  }
  const begin = pic.begin?.from ?? 0;
  const inserts: Array<{ at: number; text: string }> = [{ at: begin, text: THIS }, ...at.map((a, k) => ({ at: a, text: markText(k) }))];
  inserts.sort((a, b) => a.at - b.at);
  let text = '';
  let last = 0;
  for (const ins of inserts) {
    text += pic.text.slice(last, ins.at) + ins.text;
    last = ins.at;
  }
  text += pic.text.slice(last);
  const toJob = (offset: number): number => {
    let shift = 0;
    for (const ins of inserts) if (ins.at <= offset) shift += ins.text.length;
    return offset + shift;
  };
  const fromJob = (offset: number): number => {
    let shift = 0;
    for (const ins of inserts) {
      const jobAt = ins.at + shift;
      if (offset < jobAt) break;
      if (offset < jobAt + ins.text.length) return ins.at;
      shift += ins.text.length;
    }
    return offset - shift;
  };
  return { text, marks, at, toJob, fromJob };
}
