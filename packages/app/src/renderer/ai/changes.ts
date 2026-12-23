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
  // the two marks of a change that only inserts, where a cursor stood in front of what follows
  // (pane.ts)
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
const BEGINS_WITH_LETTER = /^[\p{L}\p{N}\p{M}]/u;
const BEGINS_A_COMMAND = /^\\[\p{L}@]/u;
const ENDS_WITH_WORD = /[\p{L}\p{N}\p{M}]$/u;

const tokens = (text: string): string[] => text.match(TOKEN) ?? [];
/** The lines, each with its line break. */
const lines = (text: string): string[] => text.match(/[^\n]*\n|[^\n]+/g) ?? [];

/**
 * diffLines from the other end, so that of equal parts the later one stays: the lists' common end
 * is left out, the rest compared backwards, a different last part behind each so that diffLines
 * cannot take their common start for granted.
 */
function diffLate(a: readonly string[], b: readonly string[]): LineHunk[] {
  let end = 0;
  while (end < a.length && end < b.length && a[a.length - 1 - end] === b[b.length - 1 - end]) end++;
  const [n, m] = [a.length - end, b.length - end];
  if (n === 0 || m === 0) return n === m ? [] : [{ aFrom: 0, aTo: n, bFrom: 0, bTo: m }];
  // (no part of a text is a line break with something behind it)
  return diffLines([...a.slice(0, n).reverse(), '\n\0a'], [...b.slice(0, m).reverse(), '\n\0b'], MAX_DIFFERENCES + 2)
    .map((h) => ({ aFrom: n - Math.min(h.aTo, n), aTo: n - Math.min(h.aFrom, n), bFrom: m - Math.min(h.bTo, m), bTo: m - Math.min(h.bFrom, m) }))
    .filter((h) => h.aTo > h.aFrom || h.bTo > h.bFrom)
    .reverse();
}

/**
 * Where the parts `a` and `b` of two texts differ; null past `MAX_DIFFERENCES`. Of equal parts
 * the earlier one stays, with `late` the later one.
 */
function compare(a: readonly string[], b: readonly string[], late: boolean): LineHunk[] | null {
  const hunks = late ? diffLate(a, b) : diffLines(a, b, MAX_DIFFERENCES);
  // past the limit diffLines gives one hunk, longer than the limit, with all between the common
  // ends; one with text on one side only is exact all the same
  const [h] = hunks;
  if (hunks.length === 1 && h!.aTo > h!.aFrom && h!.bTo > h!.bFrom && h!.aTo - h!.aFrom + (h!.bTo - h!.bFrom) > MAX_DIFFERENCES) return null;
  return hunks;
}

/**
 * `compare` for words, in which one that each of the two texts has just once counts three times:
 * it says which sentence stayed, where many begin with the same words ('We measured …').
 */
function compareWords(a: readonly string[], b: readonly string[], late: boolean): LineHunk[] | null {
  const counted = (words: readonly string[]): Map<string, number> => words.reduce((n, w) => n.set(w, (n.get(w) ?? 0) + 1), new Map<string, number>());
  const [inA, inB] = [counted(a), counted(b)];
  /** The places of `words`, that of a word found once three times in a row. */
  const weighted = (words: readonly string[]): number[] => words.flatMap((w, i) => (inA.get(w) === 1 && inB.get(w) === 1 ? [i, i, i] : [i]));
  const [x, y] = [weighted(a), weighted(b)];
  // (the three of a word are kept or go together, so a hunk begins and ends between words)
  const hunks = compare(x.map((i) => a[i]!), y.map((i) => b[i]!), late);
  // past the limit, which the threes reach sooner, the words count once each
  return hunks ? hunks.map((h) => ({ aFrom: x[h.aFrom] ?? a.length, aTo: x[h.aTo] ?? a.length, bFrom: y[h.bFrom] ?? b.length, bTo: y[h.bTo] ?? b.length })) : compare(a, b, late);
}

/**
 * Where two texts differ, their words compared first, so that white space, marks and the names of
 * commands, of which there are many, never outweigh a word; then, between two words that both
 * texts have, the names of commands, so that marks never outweigh a '\item'; then the rest.
 * Null past `MAX_DIFFERENCES` words.
 */
function compareByWords(a: readonly string[], b: readonly string[], late: boolean, kinds: readonly RegExp[] = [BEGINS_WITH_LETTER, BEGINS_A_COMMAND]): LineHunk[] | null {
  const [kind, ...rest] = kinds;
  if (!kind) return compare(a, b, late);
  const ofKind = (parts: readonly string[]): number[] => {
    const found: number[] = [];
    for (let i = 0; i < parts.length; i++) if (kind.test(parts[i]!)) found.push(i);
    return found;
  };
  const [inA, inB] = [ofKind(a), ofKind(b)];
  const apart = compareWords(inA.map((i) => a[i]!), inB.map((i) => b[i]!), late);
  if (!apart) return null;
  const out: LineHunk[] = [];
  let [x, y] = [0, 0];
  /** Compare what lies from there to the next ones both have, at `aTo` and `bTo`. */
  const between = (aTo: number, bTo: number): void => {
    const [was, now] = [a.slice(x, aTo), b.slice(y, bTo)];
    for (const h of compareByWords(was, now, late, rest) ?? [{ aFrom: 0, aTo: was.length, bFrom: 0, bTo: now.length }]) out.push({ aFrom: x + h.aFrom, aTo: x + h.aTo, bFrom: y + h.bFrom, bTo: y + h.bTo });
    [x, y] = [aTo + 1, bTo + 1];
  };
  // those between two differences are the same, one for one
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
function differences(was: string, now: string, late: boolean): Difference[] {
  const [a, b] = [tokens(was), tokens(now)];
  const byWords = compareByWords(a, b, late);
  if (byWords) return places(a, b, byWords);
  const [c, d] = [lines(was), lines(now)];
  const byLines = compare(c, d, late);
  return byLines ? places(c, d, byLines) : [{ oldFrom: 0, oldTo: was.length, newFrom: 0, newTo: now.length }];
}

// ---------------------------------------------------------------- where a change is cut

/** The two texts of an edit, and what stands around the old one in its file. */
interface Edit {
  was: string;
  now: string;
  before: string;
  after: string;
}

/** A sentence begins behind this, and ends behind the second (no space needed in Chinese or Japanese). */
const SENTENCE_BEGINS = /(?:[.!?…][)\]}'"’”]*\s+|[。．？！][)\]}'"’”」』）]*\s*)$/;
const SENTENCE_ENDS = /[.!?…。．？！][)\]}'"’”」』）]*$/;
/** What a line that was not merely broken by the hard wrap ends with. */
const ENDS_A_LINE = /(?:[.!?…。．？！][)\]}'"’”」』）]*|\\\\)$/;
/**
 * A text in which a sentence or a paragraph ends, with more behind. (Tested without the white space
 * at the text's end, so that what follows such a break need not be looked for, which would take
 * time squared over a long run of blank lines.)
 */
const HOLDS_A_BREAK = /[.!?…][)\]}'"’”]*\s|[。．？！][)\]}'"’”」』）]*\s*[^)\]}'"’”」』）\s]|\n[ \t]*\n/;
/** Behind a backslash that escapes what follows, or behind the letters of a command's name. */
const AT_ESCAPE = /(?<!\\)(?:\\\\)*\\$/;
const IN_NAME = /(?<!\\)(?:\\\\)*\\[\p{L}@]+$/u;
/** A Chinese or Japanese character, each a word of its own: what ends with one, what begins. */
const ENDS_IN_CJK = /[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}]$/u;
const BEGINS_IN_CJK = /^[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}]/u;

/**
 * How well a change begins or ends between `left` and `right`, the higher the better: at a
 * paragraph; at a line whose end ends a sentence or a row (`\\`); at a sentence; at a line broken
 * inside one, as the hard wrap does; at a word; beside a command or a mark; never inside a word
 * or a name.
 */
function cut(left: string, right: string): number {
  // not between the two halves of a surrogate pair
  if (/[\ud800-\udbff]$/.test(left) && /^[\udc00-\udfff]/.test(right)) return -1;
  if (left === '' || right === '' || /\n[ \t]*\n$/.test(left)) return 11;
  if (left.endsWith('\n') || right.startsWith('\n')) {
    if (!ENDS_A_LINE.test(left.trimEnd())) return 6;
    return left.endsWith('\n') ? 10 : 9;
  }
  if (SENTENCE_BEGINS.test(left)) return 8;
  if (SENTENCE_ENDS.test(left) && /^\s/.test(right)) return 7;
  if (/[\s~]$/.test(left)) return 5;
  if (/^[\s~]/.test(right)) return 4;
  const [ends, begins] = [ENDS_WITH_WORD.test(left), BEGINS_WITH_LETTER.test(right)];
  if (ends && begins && !ENDS_IN_CJK.test(left) && !BEGINS_IN_CJK.test(right)) return 0;
  if (AT_ESCAPE.test(left) || (IN_NAME.test(left) && /^[\p{L}@*]/u.test(right))) return 0;
  // beside a command rather than inside its braces
  if (right.startsWith('\\') || left.endsWith('}')) return 3;
  return ends || begins ? 2 : 1;
}

/** The `cut` at `at` of `text`, in front of which `before` stands and behind which `after`. */
function cutAt(text: string, at: number, { before, after }: Edit): number {
  // (16 characters on each side are enough to tell)
  return cut(at >= 16 ? text.slice(at - 16, at) : (before + text.slice(0, at)).slice(-16), at + 16 <= text.length ? text.slice(at, at + 16) : (text.slice(at) + after).slice(0, 16));
}

/** How far a slid change is looked at from where it was found, and from each end of its way. */
const NEARBY = 1000;

/**
 * Where a text is only put in or only taken away, the same new text often comes from several
 * places: 'a} \cite{' or '\cite{a} ' taken out of '\cite{a} \cite{b}'. Such a difference is
 * moved, between the differences beside it (`low` to `high` in the old text), to where it begins
 * and ends best (`cut`): a sentence or a command then stays whole, with the places in it.
 */
function slid(d: Difference, low: number, high: number, edit: Edit): Difference {
  const insert = d.oldFrom === d.oldTo;
  if (!insert && d.newFrom !== d.newTo) return d;
  // what was put in, in the new text; what was taken away, in the old one
  const [text, from, length] = insert ? [edit.now, d.newFrom, d.newTo - d.newFrom] : [edit.was, d.oldFrom, d.oldTo - d.oldFrom];
  // how far it can move with the same new text: each step needs the letter that leaves it to be
  // the one that enters it
  let [left, right] = [0, 0];
  while (d.oldFrom - left > low && text[from - left - 1] === text[from - left - 1 + length]) left++;
  while (d.oldTo + right < high && text[from + right] === text[from + right + length]) right++;
  if (left + right === 0) return d;
  /** The lower of the two ends first, their sum then. */
  const score = (shift: number): number => {
    const [a, b] = [cutAt(text, from + shift, edit), cutAt(text, from + shift + length, edit)];
    return Math.min(a, b) * 100 + a + b;
  };
  let [best, shift] = [score(0), 0];
  for (const [a, b] of [[-left, Math.min(right, NEARBY - left)], [Math.max(-left, -NEARBY), Math.min(right, NEARBY)], [Math.max(-left, right - NEARBY), right]] as const) {
    for (let s = a; s <= b; s++) {
      const found = s === 0 ? best : score(s);
      if (found > best) [best, shift] = [found, s];
    }
  }
  return { oldFrom: d.oldFrom + shift, oldTo: d.oldTo + shift, newFrom: d.newFrom + shift, newTo: d.newTo + shift };
}

/** `found` with those made one that have nothing but white space between them. */
function joined(found: readonly Difference[], was: string): Difference[] {
  const apart: Difference[] = [];
  for (const d of found) {
    const last = apart[apart.length - 1];
    if (last && /^\s*$/.test(was.slice(last.oldTo, d.oldFrom))) Object.assign(last, { oldTo: d.oldTo, newTo: d.newTo });
    else apart.push({ ...d });
  }
  return apart;
}

/**
 * `a` and `b` as one difference, if both only put text in (or both only take text away) and one of
 * them can be slid across what stands between, up to the other: '(' before a 'We' and the rest of
 * a sentence behind it are that sentence put in front of the 'We'.
 */
function together(a: Difference, b: Difference, edit: Edit): Difference | null {
  const insert = a.oldFrom === a.oldTo && b.oldFrom === b.oldTo;
  if (!insert && !(a.newFrom === a.newTo && b.newFrom === b.newTo)) return null;
  const [text, one, two] = insert ? [edit.now, [a.newFrom, a.newTo], [b.newFrom, b.newTo]] : [edit.was, [a.oldFrom, a.oldTo], [b.oldFrom, b.oldTo]];
  const gap = b.oldFrom - a.oldTo;
  /** Whether the part from..to gives the same new text `gap` further on (back, if negative). */
  const slides = ([from, to]: number[], by: number): boolean => {
    for (let k = Math.min(by, 0); k < Math.max(by, 0); k++) if (text[from! + k] !== text[to! + k]) return false;
    return true;
  };
  if (slides(one!, gap)) return insert ? { ...b, newFrom: a.newFrom + gap } : { ...b, oldFrom: a.oldFrom + gap, newFrom: a.newFrom + gap };
  if (slides(two!, -gap)) return insert ? { ...a, newTo: b.newTo - gap } : { ...a, oldTo: b.oldTo - gap };
  return null;
}

/**
 * The differences found with `late` or without, each slid to where it is cut best; two that can
 * be slid together are one where that is cut better.
 */
function placed(edit: Edit, late: boolean): Difference[] {
  const found = differences(edit.was, edit.now, late);
  const moved: Difference[] = [];
  /** `d` slid between the last of `moved` before it and `high`. */
  const slide = (d: Difference, high: number): Difference => slid(d, moved[moved.length - 1]?.oldTo ?? 0, high, edit);
  found.forEach((d, i) => {
    const high = found[i + 1]?.oldFrom ?? edit.was.length;
    let next = slide(d, high);
    for (let last = moved[moved.length - 1]; last; last = moved[moved.length - 1]) {
      const both = together(last, next, edit);
      if (!both) break;
      moved.pop();
      const one = slide(both, high);
      if (!better([one], [last, next], edit)) {
        moved.push(last);
        break;
      }
      next = one;
    }
    moved.push(next);
  });
  return joined(moved, edit.was);
}

/**
 * Whether `one` says better than `two` what an edit did to a stretch of the text, both keeping as
 * many words: fewer of its changes run from inside one sentence into another (the moved half of a
 * sentence is then taken for half of the next); else it takes away and puts in less, white space
 * aside; else it is cut better, the worst ends compared first.
 */
function better(one: readonly Difference[], two: readonly Difference[], edit: Edit): boolean {
  const weighed = (list: readonly Difference[]): { size: number; across: number; cuts: number[] } => {
    let [size, across] = [0, 0];
    const cuts: number[] = [];
    const weigh = (text: string, from: number, part: string): void => {
      if (part === '') return;
      size += part.replace(/\s+/g, '').length;
      const ends = [cutAt(text, from, edit), cutAt(text, from + part.length, edit)];
      cuts.push(...ends);
      if (Math.min(...ends) < 7 && HOLDS_A_BREAK.test(part.trimEnd())) across++;
    };
    for (const d of list) {
      const c = trimmed(0, edit.was.slice(d.oldFrom, d.oldTo), edit.now.slice(d.newFrom, d.newTo));
      weigh(edit.was, d.oldFrom + c.from, c.expect);
      weigh(edit.now, d.newFrom + c.from, c.insert);
    }
    return { size, across, cuts: cuts.sort((x, y) => x - y) };
  };
  const [p, q] = [weighed(one), weighed(two)];
  if (p.across !== q.across) return p.across < q.across;
  if (p.size !== q.size) return p.size < q.size;
  for (let i = 0; i < Math.min(p.cuts.length, q.cuts.length); i++) if (p.cuts[i] !== q.cuts[i]) return p.cuts[i]! > q.cuts[i]!;
  return p.cuts.length < q.cuts.length;
}

/**
 * Two lists of the differences of one edit, `one` and `two`, which may take different ones of
 * equal words for the words that stayed: for each stretch where they differ, the better of them.
 */
function chosen(one: readonly Difference[], two: readonly Difference[], edit: Edit): Difference[] {
  const out: Difference[] = [];
  /** How far the new text is ahead of the old one behind the first `n` of a list. */
  const ahead = (list: readonly Difference[], n: number): number => (n > 0 ? list[n - 1]!.newTo - list[n - 1]!.oldTo : 0);
  let [i, j] = [0, 0];
  while (i < one.length || j < two.length) {
    const [i0, j0] = [i, j];
    let end = Math.min(one[i]?.oldFrom ?? Infinity, two[j]?.oldFrom ?? Infinity);
    // as far as the two overlap, and until they agree again on what stands where
    for (;;) {
      const [ni, nj] = [i, j];
      while (i < one.length && one[i]!.oldFrom <= end) end = Math.max(end, one[i++]!.oldTo);
      while (j < two.length && two[j]!.oldFrom <= end) end = Math.max(end, two[j++]!.oldTo);
      if (i !== ni || j !== nj) continue;
      if (ahead(one, i) === ahead(two, j) || (i >= one.length && j >= two.length)) break;
      end = Math.min(one[i]?.oldFrom ?? Infinity, two[j]?.oldFrom ?? Infinity);
    }
    const [mine, theirs] = [one.slice(i0, i), two.slice(j0, j)];
    out.push(...(better(theirs, mine, edit) ? theirs : mine));
  }
  return joined(out, edit.was);
}

/**
 * The differences of an edit. Where two words are equal, which of them stayed is not said, so the
 * texts are compared both ways; not where a long text is mostly written anew, which takes time.
 */
function differencesOf(edit: Edit): Difference[] {
  const early = placed(edit, false);
  if (early.length === 0) return early;
  if (edit.was.length > 4000 && early.reduce((n, d) => n + d.oldTo - d.oldFrom, 0) * 2 > edit.was.length) return early;
  return chosen(early, placed(edit, true), edit);
}

// ----------------------------------------------------------------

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
 * for where the changes are cut and for the marks `ahead` and `joins`.
 */
export function changesOf(at: number, oldText: string, newText: string, before = '', after = ''): Change[] {
  const apart = differencesOf({ was: oldText, now: newText, before, after });
  const file = before + oldText + after;
  return apart
    .map((d): Change => {
      const change = trimmed(at + d.oldFrom, oldText.slice(d.oldFrom, d.oldTo), newText.slice(d.newFrom, d.newTo));
      const here = before.length + change.from - at;
      const [behind, next] = [file.slice(Math.max(0, here - 2), here), file.slice(here, here + 3)];
      if (change.expect !== '') return change;
      // what is put in front, a blank or a line break at its end, leaves a cursor with what
      // follows, whatever that begins with; and lines put in front of an empty line too
      const spaced = behind === '' || /\s$/.test(behind);
      if (spaced && /\s$/.test(change.insert) && (/^\S/.test(next) || (change.insert.endsWith('\n') && (behind === '' || behind.endsWith('\n'))))) return { ...change, ahead: true };
      if (!BEGINS_WITH_WORD.test(next) || ENDS_WITH_WORD.test(behind)) return change;
      // does the new text run into the word, as a beginning put before it does?
      const meet = `${[...change.insert.slice(-2)].at(-1) ?? ''}${[...next][0]}`;
      return tokens(meet).length === 1 ? { ...change, joins: true } : { ...change, ahead: true };
    })
    .filter((c) => c.expect !== c.insert);
}
