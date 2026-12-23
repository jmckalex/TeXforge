/**
 * What an edit of the side bar's really changes (docs/24-ai-side-bar.md): old_text into new_text
 * as separate changes, so that what both have stays where it is, with the cursor, the selection
 * and the held places in it.
 */

import { diffLines, type LineHunk } from '../../shared/line-diff.ts';

/** One change of a file: `insert` in place of from..to, where `expect` stands. */
export interface Change {
  from: number;
  to: number;
  insert: string;
  expect: string;
  // the two marks of a change that only inserts in front of a word and behind none, where a cursor
  // stood before that word (pane.ts)
  /** The cursor is to go behind what is inserted. */
  ahead?: true;
  /** What is inserted becomes the word's beginning: a held place stays in front of it. */
  joins?: true;
}

/**
 * Past this many words taken away or added, two texts are compared by lines; past as many lines,
 * not at all.
 */
const MAX_DIFFERENCES = 2000;

/**
 * Words (LaTeX commands; letters, digits and their marks), runs of white space, and single other
 * characters, a backslash with the one it escapes and a pair of surrogates being one. Chinese and
 * Japanese write no spaces between their words, so each of their characters is one.
 */
const TOKEN = /\\(?:[\p{L}@]+\*?|.)|[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}]|(?:(?![\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}])[\p{L}\p{N}\p{M}])+|\s+|./gsu;
/** How a text begins that begins with a word, and ends that ends with one. */
const BEGINS_WITH_WORD = /^(?:\\[\p{L}@]|[\p{L}\p{N}\p{M}])/u;
const ENDS_WITH_WORD = /[\p{L}\p{N}\p{M}]$/u;

const tokens = (text: string): string[] => text.match(TOKEN) ?? [];
/** The lines, each with its line break. */
const lines = (text: string): string[] => text.match(/[^\n]*\n|[^\n]+/g) ?? [];

/** Where the parts `a` and `b` of two texts differ; null past `MAX_DIFFERENCES`. */
function compare(a: readonly string[], b: readonly string[]): LineHunk[] | null {
  const hunks = diffLines(a, b, MAX_DIFFERENCES);
  // past the limit diffLines gives one hunk, longer than the limit, with all between the common
  // ends; one with text on one side only is exact all the same
  const [h] = hunks;
  if (hunks.length === 1 && h!.aTo > h!.aFrom && h!.bTo > h!.bFrom && h!.aTo - h!.aFrom + (h!.bTo - h!.bFrom) > MAX_DIFFERENCES) return null;
  return hunks;
}

/**
 * Where two texts differ, their words compared first, so that white space and marks, of which
 * there are many, never outweigh a word; then what lies between two words that both texts have.
 * Null past `MAX_DIFFERENCES` words.
 */
function compareByWords(a: readonly string[], b: readonly string[]): LineHunk[] | null {
  const wordsIn = (parts: readonly string[]): number[] => {
    const found: number[] = [];
    for (let i = 0; i < parts.length; i++) if (BEGINS_WITH_WORD.test(parts[i]!)) found.push(i);
    return found;
  };
  const [inA, inB] = [wordsIn(a), wordsIn(b)];
  const apart = compare(inA.map((i) => a[i]!), inB.map((i) => b[i]!));
  if (!apart) return null;
  const out: LineHunk[] = [];
  let [x, y] = [0, 0];
  /** Compare what lies from there to the next words both have, at `aTo` and `bTo`. */
  const between = (aTo: number, bTo: number): void => {
    const [was, now] = [a.slice(x, aTo), b.slice(y, bTo)];
    for (const h of compare(was, now) ?? [{ aFrom: 0, aTo: was.length, bFrom: 0, bTo: now.length }]) out.push({ aFrom: x + h.aFrom, aTo: x + h.aTo, bFrom: y + h.bFrom, bTo: y + h.bTo });
    [x, y] = [aTo + 1, bTo + 1];
  };
  // the words between two differences are the same, one for one
  let [i, j] = [0, 0];
  for (const h of [...apart, { aFrom: inA.length, aTo: inA.length, bFrom: inB.length, bTo: inB.length }]) {
    for (; i < h.aFrom; i++, j++) between(inA[i]!, inB[j]!);
    [i, j] = [h.aTo, h.bTo];
  }
  between(a.length, b.length);
  return out;
}

/** Where two texts differ: oldFrom..oldTo of the one became newFrom..newTo of the other. */
interface Difference {
  oldFrom: number;
  oldTo: number;
  newFrom: number;
  newTo: number;
}

/** The hunks of the parts `a` and `b` as places in their texts. */
function places(a: readonly string[], b: readonly string[], hunks: readonly LineHunk[]): Difference[] {
  const starts = (parts: readonly string[]): number[] => parts.reduce((at, part) => (at.push(at[at.length - 1]! + part.length), at), [0]);
  const [inA, inB] = [starts(a), starts(b)];
  return hunks.map((h) => ({ oldFrom: inA[h.aFrom]!, oldTo: inA[h.aTo]!, newFrom: inB[h.bFrom]!, newTo: inB[h.bTo]! }));
}

/** Where two texts differ: word by word, by lines past `MAX_DIFFERENCES`, else as a whole. */
function differences(was: string, now: string): Difference[] {
  const [a, b] = [tokens(was), tokens(now)];
  const byWords = compareByWords(a, b);
  if (byWords) return places(a, b, byWords);
  const [c, d] = [lines(was), lines(now)];
  const byLines = compare(c, d);
  return byLines ? places(c, d, byLines) : [{ oldFrom: 0, oldTo: was.length, newFrom: 0, newTo: now.length }];
}

/** `oldText` at `at` into `newText`; if both have text, without what the two share at their ends. */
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
 * the places of the text as it is now; two with nothing but white space between them are one.
 * `before` and `after` are what stands around `oldText` in its file (a few characters of each),
 * for the marks `ahead` and `joins`.
 */
export function changesOf(at: number, oldText: string, newText: string, before = '', after = ''): Change[] {
  const apart: Difference[] = [];
  for (const d of differences(oldText, newText)) {
    const last = apart[apart.length - 1];
    if (last && /^\s*$/.test(oldText.slice(last.oldTo, d.oldFrom))) Object.assign(last, { oldTo: d.oldTo, newTo: d.newTo });
    else apart.push({ ...d });
  }
  const file = before + oldText + after;
  return apart
    .map((d): Change => {
      const change = trimmed(at + d.oldFrom, oldText.slice(d.oldFrom, d.oldTo), newText.slice(d.newFrom, d.newTo));
      const here = before.length + change.from - at;
      const [behind, next] = [file.slice(Math.max(0, here - 2), here), file.slice(here, here + 3)];
      if (change.expect !== '' || !BEGINS_WITH_WORD.test(next) || ENDS_WITH_WORD.test(behind)) return change;
      // does the new text run into the word, as a beginning put before it does?
      const meet = `${[...change.insert.slice(-2)].at(-1) ?? ''}${[...next][0]}`;
      return tokens(meet).length === 1 ? { ...change, joins: true } : { ...change, ahead: true };
    })
    .filter((c) => c.expect !== c.insert);
}
