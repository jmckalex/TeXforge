/**
 * What an edit of the side bar's really changes (docs/27-ai-side-bar.md): old_text into new_text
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
  /**
   * The mark of a change that only inserts: a cursor where it is made goes behind the new text,
   * because it stood in front of what follows there, or because the new text is a footnote of the
   * word it stands behind. Without it the cursor stays in front (pane.ts).
   */
  ahead?: true;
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
 * diffLines, but taking only the lists' common start for granted: the rest is compared with a
 * different last part behind each, so that of equal parts the earlier one stays at the lists' end
 * too ('We measured trust.' into 'We measured loyalty. It was high.' keeps the first full stop).
 * Where only one list has anything between the common ends, that one hunk is exact however long.
 */
function diffEarly(a: readonly string[], b: readonly string[]): LineHunk[] {
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let end = 0;
  while (end < a.length - start && end < b.length - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end++;
  const [n, m] = [a.length - start, b.length - start];
  if (n === end || m === end) return diffLines(a, b, MAX_DIFFERENCES);
  // (no part of a text is a line break with something behind it)
  return diffLines([...a.slice(start), '\n\0a'], [...b.slice(start), '\n\0b'], MAX_DIFFERENCES + 2)
    .map((h) => ({ aFrom: start + Math.min(h.aFrom, n), aTo: start + Math.min(h.aTo, n), bFrom: start + Math.min(h.bFrom, m), bTo: start + Math.min(h.bTo, m) }))
    .filter((h) => h.aTo > h.aFrom || h.bTo > h.bFrom);
}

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
  const hunks = late ? diffLate(a, b) : diffEarly(a, b);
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
 * texts have, the names of commands, so that marks never outweigh them; then the ends of sentences
 * and paragraphs, so that blanks never outweigh a full stop; then the rest.
 * Null past `MAX_DIFFERENCES` words.
 */
function compareByWords(a: readonly string[], b: readonly string[], late: boolean, kinds: readonly Kind[] = KINDS): LineHunk[] | null {
  const [kind, ...rest] = kinds;
  if (!kind) return compare(a, b, late);
  const [inA, inB] = [kind(a), kind(b)];
  const apart = compareWords(inA.map((i) => a[i]!), inB.map((i) => b[i]!), late);
  if (!apart) return null;
  const out: LineHunk[] = [];
  let [x, y] = [0, 0];
  /** Compare what lies from there to the next ones both have, at `aTo` and `bTo`. */
  const between = (aTo: number, bTo: number): void => {
    const [was, now] = [a.slice(x, aTo), b.slice(y, bTo)];
    // (nothing to compare where one of the two has nothing there)
    const hunks = was.length && now.length ? compareByWords(was, now, late, rest) : was.length || now.length ? [{ aFrom: 0, aTo: was.length, bFrom: 0, bTo: now.length }] : [];
    for (const h of hunks ?? [{ aFrom: 0, aTo: was.length, bFrom: 0, bTo: now.length }]) out.push({ aFrom: x + h.aFrom, aTo: x + h.aTo, bFrom: y + h.bFrom, bTo: y + h.bTo });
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

/** A kind of the parts of a text that are compared before the others: where those of it are. */
type Kind = (parts: readonly string[]) => number[];

const such =
  (pattern: RegExp): Kind =>
  (parts) => {
    const found: number[] = [];
    for (let i = 0; i < parts.length; i++) if (pattern.test(parts[i]!)) found.push(i);
    return found;
  };

/**
 * The marks that end a sentence, and the blank lines that end a paragraph: not the stop of an
 * abbreviation or of a number, and no mark between brackets.
 */
const sentenceEnds: Kind = (parts) => {
  const found: number[] = [];
  let depth = 0;
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i]!;
    if (part === '(' || part === '[' || part === '{') depth++;
    else if (part === ')' || part === ']' || part === '}') depth = Math.max(0, depth - 1);
    else if (/\n[ \t]*\n/.test(part)) found.push(i);
    else if (/^[。．？！]$/.test(part)) found.push(i);
    else if (depth === 0 && /^[.!?…]$/.test(part) && !ABBREVIATION.test(parts[i - 1] ?? '')) {
      // (white space or nothing behind it and its closing marks, or a footnote)
      let next = i + 1;
      while (/^[)\]}'"’”]$/.test(parts[next] ?? '')) next++;
      if (/^$|^\s|^\\footnote$/.test(parts[next] ?? '')) found.push(i);
    }
  }
  return found;
};

/** The kinds compared first, in this order: words, the names of commands, the ends of sentences. */
const KINDS: readonly Kind[] = [such(BEGINS_WITH_LETTER), such(BEGINS_A_COMMAND), sentenceEnds];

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

/** What ends a sentence, a table row or a field of a BibTeX entry, with white space or nothing behind it. */
const END_MARK = /^(?:[.!?…][)\]}'"’”]*(?=\s|$)|[。．？！][)\]}'"’”」』）]*|(?:\\\\|\},)(?=\s|$))/;
/** A sentence's beginning, behind the end of the one before: also a footnote, which belongs to it. */
const BEGINS_A_SENTENCE = /^\s*(?=[\p{Lu}\p{sc=Hangul}\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}$“]|``|\\[A-Za-z])/u;
/** Words, a Chinese or Japanese character being one. */
const WORD = /[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}]|[\p{L}\p{N}]+/gu;
/** A word whose full stop ends no sentence: a letter alone (an initial, 'e.g.') or a usual abbreviation. */
const ABBREVIATION = /(?<![\p{L}\p{N}])(?:[A-Za-z]|al|approx|cf|Ch|Co|Dr|Eqs?|Figs?|Inc|Jr|Ltd|Mr|Mrs|Ms|Mt|No|pp|Prof|resp|Sec|Sr|St|Tab|Univ|Vol|vs)$/u;
/** A sentence's end, or a row's or a field's, somewhere in a text. */
const HOLDS_AN_END = /[.!?…][)\]}'"’”]*(?!\S)|[。．？！]|\\\\|\},/;

/** Whether every bracket and brace of `text` is closed in it, and none that it did not open. */
function balanced(text: string): boolean {
  let depth = 0;
  for (const [m] of text.matchAll(/\\[\s\S]|[()[\]{}]/g)) {
    if (m === '(' || m === '[' || m === '{') depth++;
    else if (m.length === 1 && --depth < 0) return false;
  }
  return depth === 0;
}

/**
 * Text put in, or taken away, right before the end of a sentence, a row or a field that holds such
 * an end itself runs from inside one into the next: 'trust.' into 'trust and loyalty. It was high.'
 * is not ' and loyalty. It was high' put in before the old full stop, which would then end the
 * added sentence; and in 'loyalty. It was high' for 'trust' it ends 'loyalty'. The difference as
 * two, the old end kept where it first comes again; else `d`.
 */
function keptEnd(d: Difference, edit: Edit): Difference[] {
  const c = trimmed(d.oldFrom, edit.was.slice(d.oldFrom, d.oldTo), edit.now.slice(d.newFrom, d.newTo));
  const taken = c.insert === '';
  const mark = END_MARK.exec(edit.was.slice(c.to))?.[0];
  // (what is replaced must lie within one sentence)
  if (mark === undefined || (!taken && HOLDS_AN_END.test(c.expect))) return [d];
  // what is put in or taken away, and where the change is in the new text
  const [part, at] = [taken ? c.expect : c.insert, d.newFrom + c.from - d.oldFrom];
  for (let k = part.indexOf(mark); k >= 0; k = part.indexOf(mark, k + 1)) {
    const [first, rest] = [part.slice(0, k), part.slice(k + mark.length)];
    const sentence = /^[.!?…。．？！]/.test(mark);
    if (sentence ? !BEGINS_A_SENTENCE.test(rest) || (rest.match(WORD)?.length ?? 0) < 2 || (/^[.!?…]/.test(mark) && !/^(?:\s|\\footnote)/.test(rest)) : !/^\s/.test(rest)) continue;
    if (mark.startsWith('.') && ABBREVIATION.test(edit.was.slice(Math.max(0, c.from - 8), c.from) + first)) continue;
    if (!balanced(first) || !balanced(rest + mark)) continue;
    const size = mark.length;
    const two: Difference[] = taken
      ? [
          { oldFrom: c.from, oldTo: c.from + k, newFrom: at, newTo: at },
          { oldFrom: c.from + k + size, oldTo: c.to + size, newFrom: at + size, newTo: at + size },
        ]
      : [
          { oldFrom: c.from, oldTo: c.to, newFrom: at, newTo: at + k },
          { oldFrom: c.to + size, oldTo: c.to + size, newFrom: at + k + size, newTo: at + part.length + size },
        ];
    return two.filter((x) => x.oldTo > x.oldFrom || x.newTo > x.newFrom);
  }
  return [d];
}

/** How much alike two words are that are one word changed (its ending or particle, or letters within it): 0 if not, 2 if equal. */
function alike(one: string, two: string): number {
  if (one === two) return 2;
  const [a, b] = [[...one], [...two]];
  const most = Math.min(a.length, b.length);
  let start = 0;
  while (start < most && a[start] === b[start]) start++;
  let end = 0;
  while (end < most - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end++;
  // more than half of the longer one is at the beginning and the end of both
  const share = (start + end) / Math.max(a.length, b.length);
  return start + end >= 2 && share > 0.5 ? 1 + share : 0;
}

/** Past this many words on either side a difference is not looked into word by word. */
const MAX_PAIRED = 200;

/**
 * A difference in which words of the old text stand changed among other words of the new one
 * ('effect' into 'trust effects'), as one difference for each such word and one for each stretch
 * between them: a place beside the word then stays beside it. Not in a text written anew, where
 * fewer than half of the words of the shorter side are found again.
 */
function byWord(d: Difference, edit: Edit): Difference[] {
  const words = (text: string, from: number, to: number): Array<{ from: number; to: number; word: string }> =>
    [...text.slice(from, to).matchAll(TOKEN)].filter(([t]) => BEGINS_WITH_WORD.test(t)).map((m) => ({ from: from + m.index, to: from + m.index + m[0].length, word: m[0] }));
  if (d.oldFrom === d.oldTo || d.newFrom === d.newTo) return [d];
  const [a, b] = [words(edit.was, d.oldFrom, d.oldTo), words(edit.now, d.newFrom, d.newTo)];
  if (a.length === 0 || b.length === 0 || a.length > MAX_PAIRED || b.length > MAX_PAIRED) return [d];
  // what a pair is worth: more pairs first, then the more alike
  const same = a.map((x) => b.map((y) => { const like = alike(x.word, y.word); return like ? 1000 + like : 0; }));
  // most[i][j]: the best worth there is from a[i] and b[j] on
  const most = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) most[i]![j] = Math.max(most[i + 1]![j]!, most[i]![j + 1]!, same[i]![j] ? most[i + 1]![j + 1]! + same[i]![j]! : 0);
  const pairs: Array<[number, number]> = [];
  for (let i = 0, j = 0; i < a.length && j < b.length; ) {
    if (same[i]![j] && most[i]![j] === most[i + 1]![j + 1]! + same[i]![j]!) pairs.push([i++, j++]);
    else if (most[i + 1]![j]! >= most[i]![j + 1]!) i++;
    else j++;
  }
  if (pairs.length === 0 || pairs.length * 2 < Math.min(a.length, b.length)) return [d];
  const out: Difference[] = [];
  let [x, y] = [d.oldFrom, d.newFrom];
  const upTo = (oldTo: number, newTo: number): void => {
    if (edit.was.slice(x, oldTo) !== edit.now.slice(y, newTo)) out.push({ oldFrom: x, oldTo, newFrom: y, newTo });
    [x, y] = [oldTo, newTo];
  };
  for (const [i, j] of pairs) {
    upTo(a[i]!.from, b[j]!.from);
    upTo(a[i]!.to, b[j]!.to);
  }
  upTo(d.oldTo, d.newTo);
  return out;
}

/** `found` with footnotes and the words that changed apart, and the ends of sentences where they were. */
function refined(found: readonly Difference[], edit: Edit): Difference[] {
  const split = found.flatMap((d) => footnoteApart(d, edit)).flatMap((d) => byWord(d, edit));
  // (what byWord leaves as putting in only, or taking away only, is slid to where it is cut best)
  const apart: Difference[] = [];
  split.forEach((d, i) => apart.push(slid(d, apart[i - 1]?.oldTo ?? 0, split[i + 1]?.oldFrom ?? edit.was.length, edit)));
  const out: Difference[] = [];
  for (let i = 0; i < apart.length; i++) {
    const [d, next] = [apart[i]!, apart[i + 1]];
    const two = keptEnd(d, edit);
    const last = two[two.length - 1]!;
    if (two[0] === d || !next || last.oldTo < next.oldFrom) out.push(...two);
    else if (last.oldTo === next.oldFrom) {
      // (made one with the next, which begins where it ends)
      out.push(...two.slice(0, -1));
      apart[i + 1] = { ...next, oldFrom: last.oldFrom, newFrom: last.newFrom };
    } else out.push(d);
  }
  return out;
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

/** Whether every brace of `text` closes in it, and it closes none that it did not open. */
function bracesBalanced(text: string): boolean {
  let depth = 0;
  for (const [m] of text.matchAll(/\\[\s\S]|[{}]/g)) {
    if (m === '{') depth++;
    else if (m === '}' && --depth < 0) return false;
  }
  return depth === 0;
}

/**
 * Whether `one` says better than `two` what an edit did to a stretch of the text, both keeping as
 * many words: fewer of its changes run from inside one sentence into another (the moved half of a
 * sentence is then taken for half of the next), or from inside braces to outside them; else it
 * takes away and puts in less, white space aside; else it is cut better, the worst ends compared
 * first.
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
      if (!bracesBalanced(part)) across++;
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
  if (edit.was.length > 4000 && early.reduce((n, d) => n + d.oldTo - d.oldFrom, 0) * 2 > edit.was.length) return refined(early, edit);
  return refined(chosen(early, placed(edit, true), edit), edit);
}

// ----------------------------------------------------------------

/** How long the footnote is that `text` begins with: `\footnote{…}`, also `\footnote[1]{…}`; 0 if it begins with none. */
function footnoteAt(text: string): number {
  const opening = /^\\footnote\s*(?:\[[^\]]*\]\s*)?\{/.exec(text)?.[0];
  if (opening === undefined) return 0;
  // to the brace that closes it, past escaped ones and comments
  let depth = 0;
  for (const m of text.slice(opening.length - 1).matchAll(/\\[\s\S]|%[^\n]*|[{}]/g)) {
    if (m[0] === '{') depth++;
    else if (m[0] === '}' && --depth === 0) return opening.length + m.index;
  }
  return 0;
}

/** Whether `text` is one footnote and nothing else. */
const isFootnote = (text: string): boolean => text !== '' && footnoteAt(text) === text.length;

/**
 * A footnote put in with more behind it, where the white space behind the footnote is the old
 * text's too: the footnote by itself, and the rest behind that white space. It belongs to the word
 * before it, and a cursor there goes behind it.
 */
function footnoteApart(d: Difference, edit: Edit): Difference[] {
  const note = footnoteAt(edit.now.slice(d.newFrom, d.newTo));
  const space = note ? /^\s*/.exec(edit.now.slice(d.newFrom + note, d.newTo))![0] : '';
  const [from, to] = [d.oldFrom + space.length, Math.max(d.oldTo, d.oldFrom + space.length)];
  if (space === '' || d.newFrom + note + space.length === d.newTo || edit.was.slice(d.oldFrom, from) !== space || (d.oldTo > d.oldFrom && d.oldTo < from)) return [d];
  // (where nothing was replaced, the rest is put in behind the old white space, its own at its end)
  const behind = d.newFrom + note + space.length;
  return [
    { oldFrom: d.oldFrom, oldTo: d.oldFrom, newFrom: d.newFrom, newTo: d.newFrom + note },
    { oldFrom: from, oldTo: to, newFrom: behind, newTo: d.oldTo > d.oldFrom ? d.newTo : d.newTo + space.length },
  ];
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
 * for where the changes are cut and for the mark `ahead`.
 */
export function changesOf(at: number, oldText: string, newText: string, before = '', after = ''): Change[] {
  const apart = differencesOf({ was: oldText, now: newText, before, after });
  const file = before + oldText + after;
  const changes = apart.map((d) => trimmed(at + d.oldFrom, oldText.slice(d.oldFrom, d.oldTo), newText.slice(d.newFrom, d.newTo)));
  return changes
    .reduce<Change[]>((out, change) => {
      // (two insertions at one place are one)
      const last = out[out.length - 1];
      if (last && last.expect === '' && change.expect === '' && last.from === change.from) last.insert += change.insert;
      else out.push(change);
      return out;
    }, [])
    .map((change): Change => {
      const here = before.length + change.from - at;
      const [behind, next] = [file.slice(Math.max(0, here - 2), here), file.slice(here, here + 3)];
      if (change.expect !== '') return change;
      // what is typed next does not belong between a word and its footnote
      if (isFootnote(change.insert)) return { ...change, ahead: true };
      // what is put in front, a blank or a line break at its end, leaves a cursor with what
      // follows, whatever that begins with; and lines put in front of an empty line too
      const spaced = behind === '' || /\s$/.test(behind);
      if (spaced && /\s$/.test(change.insert) && (/^\S/.test(next) || (change.insert.endsWith('\n') && (behind === '' || behind.endsWith('\n'))))) return { ...change, ahead: true };
      if (!BEGINS_WITH_WORD.test(next) || ENDS_WITH_WORD.test(behind)) return change;
      // what runs into the word is its beginning, and the cursor stays in front of the whole word
      const meet = `${[...change.insert.slice(-2)].at(-1) ?? ''}${[...next][0]}`;
      return tokens(meet).length === 1 ? change : { ...change, ahead: true };
    })
    .filter((c) => c.expect !== c.insert);
}
