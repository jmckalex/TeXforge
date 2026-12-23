/**
 * What an edit of the side bar's really changes (docs/24-ai-side-bar.md): old_text into new_text
 * as separate changes, so that what both have stays where it is, with the cursor, the selection
 * and the held places in it.
 */

import { diffLines } from '../../shared/line-diff.ts';

/** One change of a file: `insert` in place of from..to, where `expect` stands. */
export interface Change {
  from: number;
  to: number;
  insert: string;
  expect: string;
}

/**
 * Past this many words, runs of white space and marks taken away or added, two texts are compared
 * by lines; past as many lines, not at all.
 */
const MAX_DIFFERENCES = 2000;

/**
 * Words (letters, digits and their marks), runs of white space, and single other characters, a
 * pair of surrogates being one. Chinese and Japanese write no spaces between their words, so each
 * of their characters is one.
 */
const TOKEN = /[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}]|(?:(?![\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}])[\p{L}\p{N}\p{M}])+|\s+|./gsu;

const tokens = (text: string): string[] => text.match(TOKEN) ?? [];
/** The lines, each with its line break. */
const lines = (text: string): string[] => text.match(/[^\n]*\n|[^\n]+/g) ?? [];

/** Where two texts differ: oldFrom..oldTo of the one became newFrom..newTo of the other. */
interface Difference {
  oldFrom: number;
  oldTo: number;
  newFrom: number;
  newTo: number;
}

/** Where the parts `a` and `b` of two texts differ; null past `MAX_DIFFERENCES`. */
function compare(a: string[], b: string[]): Difference[] | null {
  const hunks = diffLines(a, b, MAX_DIFFERENCES);
  // past the limit diffLines gives one hunk, longer than the limit
  if (hunks.length === 1 && hunks[0]!.aTo - hunks[0]!.aFrom + (hunks[0]!.bTo - hunks[0]!.bFrom) > MAX_DIFFERENCES) return null;
  const starts = (parts: string[]): number[] => parts.reduce((at, part) => (at.push(at[at.length - 1]! + part.length), at), [0]);
  const [inA, inB] = [starts(a), starts(b)];
  return hunks.map((h) => ({ oldFrom: inA[h.aFrom]!, oldTo: inA[h.aTo]!, newFrom: inB[h.bFrom]!, newTo: inB[h.bTo]! }));
}

/** `oldText` at `at` into `newText`, without what the two share at their ends. */
function trimmed(at: number, oldText: string, newText: string): Change {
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

/**
 * The changes that turn `oldText`, which stands at `at`, into `newText`: ascending, apart, and in
 * the places of the text as it is now. Without what the two share at their ends, what is left is
 * compared word by word (by lines, past `MAX_DIFFERENCES`), and two changes with nothing but white
 * space between them are one.
 */
export function changesOf(at: number, oldText: string, newText: string): Change[] {
  const whole = trimmed(at, oldText, newText);
  const { expect: was, insert: now } = whole;
  // only added, or only taken away: one change
  if (was === '' || now === '') return was === now ? [] : [whole];
  const found = compare(tokens(was), tokens(now)) ?? compare(lines(was), lines(now));
  if (!found) return [whole];
  const apart: Difference[] = [];
  for (const d of found) {
    const last = apart[apart.length - 1];
    if (last && /^\s*$/.test(was.slice(last.oldTo, d.oldFrom))) Object.assign(last, { oldTo: d.oldTo, newTo: d.newTo });
    else apart.push({ ...d });
  }
  return apart.map((d) => trimmed(whole.from + d.oldFrom, was.slice(d.oldFrom, d.oldTo), now.slice(d.newFrom, d.newTo))).filter((c) => c.expect !== c.insert);
}
