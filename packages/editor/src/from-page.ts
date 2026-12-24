/**
 * The same words in the source as a drag over the typeset pages highlighted (docs/08 §6, "From a
 * drag on the pages"). The preview hands over the pages' text around the highlight, with the file
 * and line SyncTeX gives each stretch of it; the source is read as its pages print it
 * (from-page-source.ts), and each end of the highlight is found by the words around it:
 *
 *  - an end is aligned with the source around the line SyncTeX gives, the page's words on both
 *    sides of it against the source's (a local alignment that must go through the end, with
 *    pieces that may print anything, footnotes and floats passed over);
 *  - of the places where that fits, the one with the most words in common, nearest the line;
 *  - an end that stands for a whole (a citation, a formula, a sign written another way) takes it
 *    whole, and the ends then go out over commands that print nothing until the braces balance;
 *  - an end that is not found: whole lines, from the first line SyncTeX gives to the last;
 *  - never far beyond the highlight: where whole lines, or words with an end set elsewhere (in a
 *    float, on the title page), would take much more than was highlighted, only where the drag
 *    began.
 *
 * No DOM, no CodeMirror.
 */
import { CHAR, clusterEnd, fold, LIST, PICTURE, readSource, TITLE, type Atom, type Group, type Reading } from './from-page-source.ts';

/** A stretch of the page text that SyncTeX places in a source line. */
export interface PageTextPlace {
  /** `text.slice(from, to)`. */
  from: number;
  to: number;
  file: string;
  /** 1-based, of `version`; 0 for none (a running head). */
  line: number;
  version?: number;
}

/** What a drag over the typeset pages highlighted, as the preview hands it over. */
export interface PageText {
  /** The pages' lines, joined with '\n': the highlight and some text before and after it. */
  text: string;
  places: readonly PageTextPlace[];
  /** The highlighted part, `text.slice(from, to)`. */
  from: number;
  to: number;
  /** The drag began at its end and went back. */
  backward: boolean;
}

/** Where the highlight stands in a source: the words (or the part of them that the source holds in the pages' order), whole lines when they were not found, or only the lines where the drag began when all of them reach far beyond the highlight. */
export interface Found {
  kind: 'words' | 'part' | 'lines' | 'start';
  from: number;
  to: number;
  /** One end is inside a footnote and the other is not inside the same one. */
  cutsNote?: true;
}

/** Files that are not the text the pages came from: made by a run, or outside the project. */
const MADE_FILE = /\.(aux|bbl|bcf|fdb_latexmk|fls|glo|gls|idx|ind|ist|loa|lof|lol|lot|nav|out|run\.xml|snm|tdo|toc|tuc|vrb)$/i;
const inProject = (file: string): boolean => file !== '' && !file.startsWith('/') && !/^[a-z]:[\\/]/i.test(file) && !MADE_FILE.test(file);

/** The place of `text[i]`, or null. `places` are in order and do not overlap. */
function placeAt(places: readonly PageTextPlace[], i: number): PageTextPlace | null {
  let lo = 0;
  let hi = places.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const p = places[mid]!;
    if (i < p.from) hi = mid - 1;
    else if (i >= p.to) lo = mid + 1;
    else return p;
  }
  return null;
}

/**
 * The character where the drag began: the first of the highlight from that end, spaces left out,
 * or -1. A drag that begins on text without a place of its own selects nothing (docs/08 §6).
 */
function beginning(p: PageText): number {
  const step = p.backward ? -1 : 1;
  for (let i = p.backward ? p.to - 1 : p.from; i >= p.from && i < p.to; i += step) if (/\S/.test(p.text[i]!)) return i;
  return -1;
}

/**
 * The file a highlight is selected in: the one where the drag began, and the other file its far
 * end reaches, if it is another. Null: it began on text with no place in the project's files.
 */
export function fileOfPageText(p: PageText): { file: string; other: string | null } | null {
  const k = beginning(p);
  const start = k < 0 ? null : placeAt(p.places, k);
  if (!start || start.line <= 0 || !inProject(start.file)) return null;
  let end = start;
  for (const place of p.places) {
    if (place.line <= 0 || !inProject(place.file) || !/\S/.test(p.text.slice(Math.max(place.from, p.from), Math.min(place.to, p.to)))) continue;
    end = place;
    if (p.backward) break;
  }
  return { file: start.file, other: end.file === start.file ? null : end.file };
}

// ---------------------------------------------------------------- the page's text as a row of characters

interface Unit {
  key: string;
  /** `key` as a number of the source read (-2: not in it). */
  code: number;
  /** Where it is in `text`. */
  at: number;
  /** Whether it is highlighted. */
  lit: boolean;
  /** The page line it is on. */
  row: number;
  /** Its source line in the file selected in, carried through the edits since; 0: none there. */
  line: number;
  /** It may be passed over at no cost: no place in the file, a hyphen of the line breaking, a loose accent. */
  free: boolean;
  /** A word begins here on the page: a space, or a line's end that no word goes on over, is before it. */
  breaks: boolean;
}

const SPACING_ACCENTS = new Set('´`ˆ˜¨˝ˇ˘¯˙˚¸˛');
/** What a word may go on after at a line's end. */
const UNBROKEN = /[-‐–—/\u00ad\p{Script=Hangul}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]$/u;

/** The page text as one character each, spaces left out. */
function unitsOf(p: PageText, file: string, lineNow: (line: number, version: number | undefined) => number): Unit[] {
  const units: Unit[] = [];
  const text = p.text;
  const lines = new Map<string, number>();
  let row = 0;
  // the white space since the last character, and that character
  let space = '';
  let last = '';
  for (let i = 0; i < text.length; ) {
    const c = text[i]!;
    if (/\s/.test(c)) {
      if (c === '\n') row++;
      space += c;
      i++;
      continue;
    }
    const end = clusterEnd(text, i);
    const place = placeAt(p.places, i);
    let line = 0;
    if (place && place.file === file && place.line > 0) {
      const key = `${place.line}:${place.version}`;
      let now = lines.get(key);
      if (now === undefined) lines.set(key, (now = lineNow(place.line, place.version)));
      line = now;
    }
    // a hyphen at a line's end with the word going on below (or a soft one): perhaps the line breaking's
    const broken = c === '\u00ad' || ((c === '-' || c === '‐') && /^[ \t]*\n\s*\p{Ll}/u.test(text.slice(end)));
    const free = line === 0 || broken || SPACING_ACCENTS.has(c);
    let breaks = space !== '' && (!space.includes('\n') || !UNBROKEN.test(last));
    for (const k of text.slice(i, end).normalize('NFKC')) {
      const key = fold(k);
      if (key === '' || /^\s+$/.test(key)) continue;
      units.push({ key, code: -2, at: i, lit: i >= p.from && i < p.to, row, line, free, breaks });
      breaks = false;
    }
    space = '';
    last = text.slice(i, end);
    i = end;
  }
  return units;
}

// ---------------------------------------------------------------- the alignment

const MATCH = 2;
const MISMATCH = -1.5;
/** A character of the page that the source does not have here. */
const PAGE_GAP = -1;
/** An atom of the source that the page does not show here. */
const SOURCE_GAP = -0.8;
/** A character taken by a piece that may print anything. */
const WILD_UNIT = -0.03;
/** An end of the highlight on such a piece: a character found as it is is better. */
const WILD_END = -2;
/** For each source line away from SyncTeX's, up to `LINE_CAP` of them. */
const LINE_COST = 0.15;
const LINE_CAP = 30;
/**
 * A place more than a line after SyncTeX's counts only when no other fits (the penalty outweighs
 * any words): TeX gives the line it has read to, so what it prints is from there or before.
 */
const AHEAD = 1000;
/** A place in a footnote or float that ends on another line than SyncTeX's. */
const ASTRAY = 30;
/** By how much each end's best place must beat the best pair in the pages' order to be believed. */
const REVERSED = 8;
/** What a selection may print beyond the highlight and a quarter of it: of lines the highlight does not stand on, between those it does; and of words with an end that is set elsewhere (about a page). */
const SPARE_LINES = 200;
const SPARE_WORDS = 2000;
/** The lines SyncTeX gives to what one piece prints lie no further apart than this. */
const SPREAD = 2;
/** Caps of wild pieces beyond this count the same when two ends tie. */
const CAP_TIE = 400;
/** Page characters taken on each side of an end. */
const WINDOW = 90;
/** Source lines around SyncTeX's that are looked at first, and at most this many atoms each side. */
const REGION_LINES = 60;
const REGION_ATOMS = 4000;
/** The places kept for each end, to choose a pair from. */
const KEPT = 6;
/**
 * A way that falls this far below its best is given up: what was found beyond such a gap says
 * nothing about an end on this side of it.
 */
const DROP = 12;
/** Page characters within this far of an end count in full, those farther the less the farther. */
const NEAR = 12;
/** Highlighted characters next to an end that the words there must go on through. */
const NEXT = 8;
/** Outside the highlight, past `CLOSE` characters, they count `OUTER` as much again. */
const CLOSE = 3;
const OUTER = 0.6;
const weight = (distance: number, outer: boolean): number => (distance <= CLOSE ? 1 : (outer ? OUTER : 1) * (distance <= NEAR ? 1 : NEAR / distance));

// how a cell of the alignment was reached
const START = 0;
const PASS = 1; // a page character passed over
const DIAG = 2; // a character with an atom
const MORE = 3; // one more character for a wild atom
const SKIP = 4; // an atom passed over
const JUMP = 5; // a footnote or a float passed over

interface Source {
  reading: Reading;
  /** For each atom: its character as a number (`ids`), -1 for none. */
  codes: Int32Array;
  ids: ReadonlyMap<string, number>;
  /** For each atom: the most characters it takes if it may print anything, else 0. */
  cap: Uint16Array;
  /** For each atom: in a footnote or a float, the line that ends it (else 0). */
  aside: Int32Array;
  /** For each boundary: the characters the atoms before it print, footnotes and floats aside. */
  printed: Int32Array;
}

/** One side of an end: the scores of its boundary row, and how every cell was reached. */
interface Half {
  row: Float32Array;
  dir: Uint8Array;
}

/** Page characters `lo`..`e` (before the end) against atoms `a0`..`a1`, ending at each boundary; `outer`: outside the highlight. */
function before(s: Source, units: readonly Unit[], lo: number, e: number, a0: number, a1: number, outer: boolean): Half {
  const m = a1 - a0;
  const rows = e - lo + 1;
  const dir = new Uint8Array(rows * (m + 1));
  let prev = new Float32Array(m + 1);
  let cur = new Float32Array(m + 1);
  // the best each way has had, and how many characters the wild atom left of the boundary has taken
  let top = new Float32Array(m + 1);
  let best = new Float32Array(m + 1);
  let had = new Uint16Array(m + 1);
  let has = new Uint16Array(m + 1);
  const { cap: caps, codes } = s;
  const jumps = s.reading.jumpFrom;
  for (let r = 1; r < rows; r++) {
    const u = units[lo + r - 1]!;
    const code = u.code;
    const w = weight(rows - r, outer);
    const pass = u.free ? 0 : PAGE_GAP * w;
    const match = MATCH * w;
    const mismatch = MISMATCH * w;
    const gap = SOURCE_GAP * w;
    const base = r * (m + 1);
    for (let j = 0; j <= m; j++) {
      let v = 0;
      let d = START;
      let n = 0;
      let k = 0;
      let x = prev[j]! + pass;
      if (x > v) (v = x), (d = PASS), (n = had[j]!), (k = top[j]!);
      if (j > 0) {
        const a = a0 + j - 1;
        const cap = caps[a]!;
        x = prev[j - 1]! + (cap > 0 ? WILD_UNIT : codes[a] === code ? match : mismatch);
        if (x > v) (v = x), (d = DIAG), (n = cap > 0 ? 1 : 0), (k = top[j - 1]!);
        if (cap > 0 && had[j]! < cap && (x = prev[j]! + WILD_UNIT) > v) (v = x), (d = MORE), (n = had[j]! + 1), (k = top[j]!);
        x = cur[j - 1]! + (cap > 0 ? 0 : gap);
        if (x > v) (v = x), (d = SKIP), (n = 0), (k = best[j - 1]!);
        const from = jumps[a0 + j]! - a0;
        if (from >= 0 && from < j && cur[from]! > v) (v = cur[from]!), (d = JUMP), (n = 0), (k = best[from]!);
      }
      if (v < k - DROP) (v = 0), (d = START), (n = 0), (k = 0);
      cur[j] = v;
      best[j] = v > k ? v : k;
      has[j] = n;
      dir[base + j] = d;
    }
    [prev, cur] = [cur, prev];
    [top, best] = [best, top];
    [had, has] = [has, had];
  }
  return { row: prev, dir };
}

/** Page characters after the end (`e`+1..`hi`) against atoms, beginning at each boundary. */
function after(s: Source, units: readonly Unit[], e: number, hi: number, a0: number, a1: number, outer: boolean): Half {
  const m = a1 - a0;
  const rows = hi - e - 1;
  const dir = new Uint8Array(Math.max(0, rows) * (m + 1));
  let next = new Float32Array(m + 1);
  let cur = new Float32Array(m + 1);
  // the same, for the wild atom right of each boundary
  let top = new Float32Array(m + 1);
  let best = new Float32Array(m + 1);
  let had = new Uint16Array(m + 1);
  let has = new Uint16Array(m + 1);
  const { cap: caps, codes } = s;
  const jumps = s.reading.jumpTo;
  for (let r = rows - 1; r >= 0; r--) {
    const u = units[e + 1 + r]!;
    const code = u.code;
    const w = weight(r + 1, outer);
    const pass = u.free ? 0 : PAGE_GAP * w;
    const match = MATCH * w;
    const mismatch = MISMATCH * w;
    const gap = SOURCE_GAP * w;
    const base = r * (m + 1);
    for (let j = m; j >= 0; j--) {
      let v = 0;
      let d = START;
      let n = 0;
      let k = 0;
      let x = next[j]! + pass;
      if (x > v) (v = x), (d = PASS), (n = had[j]!), (k = top[j]!);
      if (j < m) {
        const a = a0 + j;
        const cap = caps[a]!;
        x = next[j + 1]! + (cap > 0 ? WILD_UNIT : codes[a] === code ? match : mismatch);
        if (x > v) (v = x), (d = DIAG), (n = cap > 0 ? 1 : 0), (k = top[j + 1]!);
        if (cap > 0 && had[j]! < cap && (x = next[j]! + WILD_UNIT) > v) (v = x), (d = MORE), (n = had[j]! + 1), (k = top[j]!);
        x = cur[j + 1]! + (cap > 0 ? 0 : gap);
        if (x > v) (v = x), (d = SKIP), (n = 0), (k = best[j + 1]!);
        const to = jumps[a0 + j]! - a0;
        if (to > j && to <= m && cur[to]! > v) (v = cur[to]!), (d = JUMP), (n = 0), (k = best[to]!);
      }
      if (v < k - DROP) (v = 0), (d = START), (n = 0), (k = 0);
      cur[j] = v;
      best[j] = v > k ? v : k;
      has[j] = n;
      dir[base + j] = d;
    }
    [next, cur] = [cur, next];
    [top, best] = [best, top];
    [had, has] = [has, had];
  }
  return { row: next, dir };
}

/** A place an end may be. */
interface Candidate {
  atom: number;
  score: number;
  /** The wild atoms that took characters on the way. */
  eaten: Set<number>;
  /** Enough of the words around it were found. */
  sure: boolean;
  /** Nearly all of them were, and many. */
  strong: boolean;
  /** The score of the alignment on the highlighted side alone. */
  own: number;
  /** It would tear a word of the page apart (`tears`). */
  torn: boolean;
}

/** 1 for a letter or digit written in words with spaces between, 2 for Hangul, else 0. */
const script = (key: string): number => (/^[\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}\p{Nd}]/u.test(key) ? 1 : /^\p{Script=Hangul}/u.test(key) ? 2 : 0);

/**
 * Whether atom `j` as the end at page character `e` would tear a word: the page's word begins (or
 * ends) there and the source's does not, or the page's goes on into the highlight and the source's
 * goes on with something else. `inner`: 1 the start of the highlight, -1 its end.
 */
function tears(s: Source, units: readonly Unit[], e: number, inner: number, j: number): boolean {
  if (inner === 0 || s.cap[j] !== 0) return false;
  const atoms = s.reading.atoms;
  let edge = units[e]!.breaks;
  if (inner < 0) {
    let k = e + 1;
    while (units[k] && !units[k]!.breaks && /^[.,;:!?)"'}]$/.test(units[k]!.key)) k++;
    edge = units[k]?.breaks ?? true;
  }
  // whether atom `k` beside `j` is a character written right against it, `side` 1 after it
  const against = (k: number, side: number): boolean => atoms[k] !== undefined && s.cap[k] === 0 && (side > 0 ? atoms[j]!.to === atoms[k]!.from : atoms[k]!.to === atoms[j]!.from);
  if (edge && against(j - inner, -inner) && script(atoms[j - inner]!.key) !== 0 && script(atoms[j - inner]!.key) === script(atoms[j]!.key)) return true;
  const next = units[e + inner];
  const goesOn = next !== undefined && next.lit && !next.free && !units[inner > 0 ? e + 1 : e]!.breaks;
  return goesOn && against(j + inner, inner) && s.codes[j + inner] !== next.code;
}

/** Index of the first atom on line `line` or after it. */
function atomAtLine(lines: Int32Array, line: number): number {
  let lo = 0;
  let hi = lines.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (lines[mid]! < line) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/**
 * The best places of page character `e` among atoms `a0`..`a1`, with the alignment that goes
 * through them; `share` and `enough`: how much of it must be found (see `candidate`).
 */
function places(s: Source, units: readonly Unit[], e: number, inner: number, a0: number, a1: number, share: number, enough: number): Candidate[] {
  const lo = Math.max(0, e - WINDOW);
  const hi = Math.min(units.length, e + 1 + WINDOW);
  const m = a1 - a0;
  if (m <= 0) return [];
  // what is highlighted tells more about an end than what only surrounds the highlight
  const f = before(s, units, lo, e, a0, a1, inner > 0);
  const b = after(s, units, e, hi, a0, a1, inner < 0);
  const u = units[e]!;
  const top: Array<{ j: number; total: number; left: number; right: number }> = [];
  for (let j = 0; j < m; j++) {
    const a = a0 + j;
    let total: number;
    let left = j;
    let right = j + 1;
    if (s.cap[a]! > 0) {
      if (f.row[j + 1]! > f.row[j]!) left = j + 1;
      if (b.row[j]! > b.row[j + 1]!) right = j;
      // (between two pieces that may print the same, the one that prints more takes it)
      total = f.row[left]! + WILD_END + b.row[right]! + Math.min(s.cap[a]!, CAP_TIE) * 1e-5;
    } else if (s.codes[a] === u.code) total = f.row[j]! + MATCH + b.row[j + 1]!;
    else continue;
    const off = s.reading.lines[a]! - u.line;
    total -= LINE_COST * Math.min(Math.abs(off), LINE_CAP) + (off > 1 ? AHEAD : 0);
    // (a footnote's or float's words have its own line)
    if (s.aside[a]! > 0 && Math.abs(s.aside[a]! - u.line) > 1) total -= ASTRAY;
    if (top.length === KEPT && total <= top[KEPT - 1]!.total) continue;
    let k = top.length;
    while (k > 0 && top[k - 1]!.total < total) k--;
    top.splice(k, 0, { j, total, left, right });
    if (top.length > KEPT) top.pop();
  }
  return top.map((t) => ({ ...candidate(s, units, e, inner, lo, hi, a0, t, f, b, share, enough), own: inner > 0 ? b.row[t.right]! : f.row[t.left]!, torn: tears(s, units, e, inner, a0 + t.j) }));
}

/**
 * Follows a place's alignment both ways: which wild atoms took characters, and how much of the
 * way the alignment goes on the page is found in the source as it is. Sure: `enough` characters
 * (or all there are) and `share` of the way, and three in four of the highlighted characters next
 * to the end (the words must go on from the place itself). What it never reached, a footnote's
 * text at the page's foot or a table set above, says nothing against it.
 */
function candidate(s: Source, units: readonly Unit[], e: number, inner: number, lo: number, hi: number, a0: number, t: { j: number; total: number; left: number; right: number }, f: Half, b: Half, share: number, enough: number): Omit<Candidate, 'own' | 'torn'> {
  const m = f.row.length - 1;
  const eaten = new Set<number>();
  // the source lines SyncTeX gives for what the end's own piece took, when it is one
  let low = Infinity;
  let high = 0;
  let found = 0;
  let missed = 0;
  let taken = 0;
  // the first characters on each side of the end that a piece did not take, and those found there:
  // on the highlighted side …
  let near = 0;
  let beside = 0;
  // … and on the other
  let far = 0;
  let away = 0;
  const count = (i: number, same: boolean): void => {
    if (i === e) return;
    if (inner === 0 || i > e === inner > 0) {
      if (beside < NEXT) (beside++, same && near++);
    } else if (away < NEXT) (away++, same && far++);
  };
  const took = (i: number, a: number): void => {
    if (s.cap[a]! > 0) {
      eaten.add(a);
      taken++;
      const line = units[i]!.line;
      if (a === a0 + t.j && line > 0) (low = Math.min(low, line)), (high = Math.max(high, line));
      return;
    }
    const same = s.codes[a] === units[i]!.code;
    if (same) found++;
    else missed++;
    count(i, same);
  };
  const passed = (i: number): void => {
    if (units[i]!.free) return;
    missed++;
    count(i, false);
  };
  took(e, a0 + t.j);
  let r = e - lo;
  for (let j = t.left; r > 0; ) {
    const d = f.dir[r * (m + 1) + j]!;
    if (d === START) break;
    if (d === PASS) passed(lo + --r);
    else if (d === DIAG) took(lo + --r, a0 + --j);
    else if (d === MORE) took(lo + --r, a0 + j - 1);
    else if (d === SKIP) j--;
    else j = s.reading.jumpFrom[a0 + j]! - a0;
  }
  let i = e + 1;
  for (let j = t.right; i < hi; ) {
    const d = b.dir[(i - e - 1) * (m + 1) + j]!;
    if (d === START) break;
    if (d === PASS) passed(i++);
    else if (d === DIAG) took(i++, a0 + j++);
    else if (d === MORE) took(i++, a0 + j);
    else if (d === SKIP) j++;
    else j = s.reading.jumpTo[a0 + j]! - a0;
  }
  // (highlighted characters beside the end, on its page line, that the way gave up before are not
  // found either; the next line may be a footnote's, which the source has elsewhere)
  const beyond = (k: number): boolean => beside < NEXT && units[k]?.lit === true && units[k]!.row === units[e]!.row;
  if (inner > 0) while (beyond(i)) passed(i++);
  if (inner < 0) for (let k = lo + r - 1; beyond(k); ) passed(k--);
  let placed = 0;
  for (let i = lo; i < hi; i++) if (units[i]!.line > 0 && !units[i]!.free) placed++;
  // (the words go on from the place itself; a piece that may print anything needs some beside it,
  // and what it prints has one line in the source, so SyncTeX does not give it lines far apart)
  const borne = s.cap[a0 + t.j] === 0 || beside > 0 || (away > 0 && 4 * far >= 3 * away);
  const goesOn = 4 * near >= 3 * beside && borne && high - low <= SPREAD;
  const sure = goesOn && found >= Math.min(enough, placed - taken) && found >= share * (found + missed);
  const strong = found >= Math.min(12, placed - taken) && found >= 0.75 * (found + missed);
  return { atom: a0 + t.j, score: t.total, eaten, sure, strong };
}

/**
 * The places of the end at page character `e`: around SyncTeX's line first, else (a title page)
 * anywhere. `inner`: the side of the end that is highlighted (1 after it, -1 before it, 0 both).
 * Just under a list, where an entry of it may carry the line, far more must be found.
 */
function search(s: Source, units: readonly Unit[], e: number, inner: number, listed: boolean): Candidate[] {
  const lines = s.reading.lines;
  const line = units[e]!.line;
  const here = atomAtLine(lines, line);
  const past = atomAtLine(lines, line + 1);
  const a0 = Math.max(atomAtLine(lines, line - REGION_LINES), here - REGION_ATOMS);
  const a1 = Math.min(atomAtLine(lines, line + REGION_LINES + 1), past + REGION_ATOMS);
  const sureIn = (to: number): Candidate[] => places(s, units, e, inner, a0, to, listed ? 0.9 : 0.6, listed ? 12 : 6).filter((c) => c.sure);
  // (a place more than a line after SyncTeX's counts only when nothing else fits: looked at only then)
  const end = Math.min(a1, atomAtLine(lines, line + 2) + 3 * WINDOW);
  let near = sureIn(end);
  if (near.length === 0 && end < a1) near = sureIn(a1);
  // (the title page's words stand in the preamble, perhaps far above: looked for from the start
  // even when something was found near, and nothing after the line can be what it printed; with
  // nothing found near, anywhere)
  if (!onTitlePage(s, line) || (a0 === 0 && (near.length > 0 || a1 === lines.length))) return untorn(lines, near);
  const above = places(s, units, e, inner, 0, near.length > 0 ? past : lines.length, 0.75, 12).filter((c) => c.sure);
  return untorn(lines, above.length > 0 ? above : near);
}

/**
 * A place that tears a word yields to one near it that does not and fits the highlighted words as
 * well. Text typed just before them, not typeset yet, has their first letters too, and stands
 * nearer to the words before; when it is longer than an alignment bridges, those words count for it
 * and not for the true place.
 */
function untorn(lines: Int32Array, found: Candidate[]): Candidate[] {
  return found.filter((c) => !c.torn || !found.some((w) => !w.torn && w.own >= c.own && Math.abs(lines[w.atom]! - lines[c.atom]!) <= SPREAD));
}

/** Whether line `line` makes a title page. */
function onTitlePage(s: Source, line: number): boolean {
  const lines = s.reading.lines;
  for (let a = atomAtLine(lines, line); a < lines.length && lines[a] === line; a++) if (s.reading.atoms[a]!.kind === TITLE) return true;
  return false;
}

// ---------------------------------------------------------------- balance

/**
 * The ends, outward over commands and braces that print nothing, until the braces between them
 * balance; unchanged if something more that prints would have to be taken for that.
 */
function balance(reading: Reading, a: number, b: number, eaten: ReadonlySet<number>): [number, number] {
  const atoms = reading.atoms;
  // (an end in what a command makes stands for the whole command, its other side too)
  let from = Math.min(atoms[a]!.from, atoms[b]!.from);
  let to = Math.max(atoms[a]!.to, atoms[b]!.to);
  const kept: [number, number] = [from, to];
  const prints = (x: Atom, j: number): boolean => x.prints || eaten.has(j);
  for (;;) {
    let outFrom = from;
    let outTo = to;
    for (const g of reading.groups) {
      const open = g.open >= from && g.open < to;
      const close = g.close >= from && g.close < to;
      if (close && !open && g.open < from) outFrom = Math.min(outFrom, g.command);
      if (open && !close && g.close >= to) outTo = Math.max(outTo, g.close + 1);
    }
    if (outFrom === from && outTo === to) return [from, to];
    for (let j = 0; j < atoms.length; j++) {
      if (j >= a && j <= b) continue;
      const x = atoms[j]!;
      if (x.from >= outFrom && x.to <= outTo && !(x.from >= from && x.to <= to) && prints(x, j)) return kept;
    }
    from = outFrom;
    to = outTo;
  }
}

// ---------------------------------------------------------------- the whole

/**
 * Whether the atoms `a`..`b` print, as they stand, far more than the `n` characters highlighted
 * (the footnotes and floats between them aside): then one end is somewhere else. Not asked when an
 * end lies in a footnote or a float, whose text the page puts elsewhere.
 */
function overlong(s: Source, a: number, b: number, n: number): boolean {
  if (s.aside[a] || s.aside[b]) return false;
  let room = 1.25 * n + 60;
  for (let j = a; j <= b; j++) if (s.cap[j] === 0 && !s.aside[j] && --room < 0) return true;
  return false;
}
let last: { source: string; s: Source } | null = null;

/** The source read, kept for the next drag over the same text. */
function read(source: string): Source {
  if (last?.source !== source) {
    const reading = readSource(source);
    const n = reading.atoms.length;
    const ids = new Map<string, number>();
    const codes = new Int32Array(n);
    const cap = new Uint16Array(n);
    for (let j = 0; j < n; j++) {
      const { key, cap: takes } = reading.atoms[j]!;
      let code = key === '' ? -1 : ids.get(key);
      if (code === undefined) ids.set(key, (code = ids.size));
      codes[j] = code;
      cap[j] = takes;
    }
    const aside = new Int32Array(n);
    reading.jumpFrom.forEach((from, j) => from >= 0 && from < j && aside.fill(reading.lines[j - 1]!, from, j));
    const printed = new Int32Array(n + 1);
    for (let j = 0; j < n; j++) printed[j + 1] = printed[j]! + (cap[j] === 0 && aside[j] === 0 ? 1 : 0);
    last = { source, s: { reading, codes, ids, cap, aside, printed } };
  }
  return last.s;
}

/**
 * Text whose source line only makes a list, or only takes a picture: it has no place of its own.
 * A line that prints nothing counts as the last one before it that does: TeX had read on to it
 * (biblatex's list is typeset after a look at the next line).
 */
function madeElsewhere(reading: Reading, line: number): boolean {
  let start = atomAtLine(reading.lines, line);
  if (reading.lines[start] !== line && start > 0) start = atomAtLine(reading.lines, (line = reading.lines[start - 1]!));
  let picture = false;
  let chars = false;
  for (let a = start; a < reading.lines.length && reading.lines[a] === line; a++) {
    const kind = reading.atoms[a]!.kind;
    if (kind === LIST) return true;
    if (kind === PICTURE) picture = true;
    else if (kind === CHAR) chars = true;
  }
  return picture && !chars;
}

/** Whether a list is made just above `line`: words not found there are one of its entries. */
function afterList(reading: Reading, line: number): boolean {
  for (let a = atomAtLine(reading.lines, line) - 1; a >= 0 && reading.lines[a]! >= line - 2; a--) if (reading.atoms[a]!.kind === LIST) return true;
  return false;
}

/** Whether the atoms `a0`..`a1` print far more than the `n` characters highlighted, and `spare` besides: a selection over them would take much that was not shown. */
const farMore = (s: Source, a0: number, a1: number, n: number, spare: number): boolean => a1 > a0 && s.printed[a1]! - s.printed[a0]! > 1.25 * n + spare;

/** The same of the lines between `low` and `high` that nothing highlighted stands on (those it does may be far longer than what was highlighted of them). */
function farLines(s: Source, touched: ReadonlySet<number>, low: number, high: number, n: number): boolean {
  const lines = s.reading.lines;
  let room = 1.25 * n + SPARE_LINES;
  for (let line = low + 1; line < high && room >= 0; line++) if (!touched.has(line)) room -= s.printed[atomAtLine(lines, line + 1)]! - s.printed[atomAtLine(lines, line)]!;
  return room < 0;
}

const NOTE = /^\\(?:footnote|footnotetext|tablefootnote|thanks)(?![A-Za-z])/;

const isNote = (source: string, g: Group): boolean => NOTE.test(source.slice(g.command, g.command + 16));

/** `found`, with `cutsNote` when one of its ends is inside a footnote's braces and the other is not inside the same ones. */
function noted(reading: Reading, source: string, found: Found): Found {
  const inside = (at: number, g: Group): boolean => at > g.open && at <= g.close;
  const cuts = reading.groups.some((g) => inside(found.from, g) !== inside(found.to, g) && isNote(source, g));
  return cuts ? { ...found, cutsNote: true } : found;
}

/** What was edited since the pages were typeset. */
export interface Since {
  /** The text of then. */
  then: string;
  /** The line in that text of the line a page gives. */
  lineThen: (line: number, version: number | undefined) => number;
  /** A position of it in the text now, after (`side` 1) or before (-1) what was put in there; null: no longer known. */
  carry: (pos: number, side: -1 | 1) => number | null;
  /** Whether all that is highlighted was typeset from that text. */
  whole: boolean;
}

/**
 * `findInSource` for a text that may have changed since the pages were typeset (`since`; null: it
 * has not). The words are found exactly in the text of then, and the edits carry their ends: that
 * is the selection while its first and last characters still stand. Else they are looked for in the
 * text now; `moved`: found at another place than the words the page shows.
 */
export function findSince(source: string, p: PageText, file: string, lineNow: (line: number, version: number | undefined) => number, since: Since | null): { found: Found; moved: boolean } | null {
  const words = (f: Found): boolean => f.kind === 'words' || f.kind === 'part';
  const was = since && findInSource(since.then, p, file, since.lineThen);
  if (since && was && words(was) && since.whole) {
    const stands = (at: number): boolean => {
      const here = since.carry(at, 1);
      const next = since.carry(at + 1, -1);
      // (a character typed over keeps its place, so the character is compared too)
      return here !== null && next !== null && here < next && source[here] === since.then[at];
    };
    if (stands(was.from) && stands(was.to - 1)) {
      const kept: Found = { kind: was.kind, from: since.carry(was.from, 1)!, to: since.carry(was.to, -1)! };
      const notes = /\\(?:footnote|footnotetext|tablefootnote|thanks)(?![A-Za-z])/.test(source);
      return { found: notes ? noted(read(source).reading, source, kept) : kept, moved: false };
    }
  }
  const found = findInSource(source, p, file, lineNow);
  if (!found) return null;
  const from = was && words(was) ? since!.carry(was.from, -1) : null;
  const to = was && words(was) ? since!.carry(was.to, 1) : null;
  return { found, moved: words(found) && from !== null && to !== null && (found.to <= from || found.from >= to) };
}

/**
 * Where the highlight of `p` stands in `source`, the text of `file` now; `lineNow` carries a line
 * of a version to the text now. Null: the drag began on text with no place in this text.
 */
export function findInSource(source: string, p: PageText, file: string, lineNow: (line: number, version: number | undefined) => number): Found | null {
  if (!inProject(file)) return null;
  const s = read(source);
  const reading = s.reading;
  const units = unitsOf(p, file, lineNow);
  for (const u of units) u.code = s.ids.get(u.key) ?? -2;
  const lineCount = reading.lineStarts.length;
  const made = new Map<number, boolean>();
  for (const u of units) {
    if (u.line === 0) continue;
    u.line = Math.min(u.line, lineCount);
    let m = made.get(u.line);
    if (m === undefined) made.set(u.line, (m = madeElsewhere(reading, u.line)));
    if (m) (u.line = 0), (u.free = true);
  }
  // the drag began on text with no place of its own here: nothing is selected (docs/08 §6)
  const highlighted = (u: Unit): boolean => u.at >= p.from && u.at < p.to;
  const began = p.backward ? units.findLastIndex(highlighted) : units.findIndex(highlighted);
  if (began < 0 || units[began]!.line === 0) return null;
  // the ends: the first and the last highlighted characters with a place here
  const marked = (u: Unit): boolean => highlighted(u) && u.line > 0;
  const first = units.findIndex((u) => marked(u) && !u.free);
  const final = units.findLastIndex((u) => marked(u) && !u.free);
  if (first < 0) return null;

  const count = units.filter(highlighted).length;
  const listed = afterList(reading, units[began]!.line);
  const a = search(s, units, first, first === final ? 0 : 1, listed);
  const b = first === final ? a : search(s, units, final, -1, listed);
  let best: { from: Candidate; to: Candidate; score: number } | null = null;
  for (const x of a) {
    for (const y of first === final ? [x] : b) {
      if (reading.atoms[x.atom]!.from >= reading.atoms[y.atom]!.to) continue;
      // ends close on the page are close in the source
      const apart = final - first < 60 ? Math.max(0, Math.abs(y.atom - x.atom - (final - first)) - 30) : 0;
      const score = x.score + y.score - 0.1 * apart - (overlong(s, x.atom, y.atom, count) ? AHEAD : 0);
      if (!best || score > best.score) best = { from: x, to: y, score };
    }
  }
  // each end at its best, but the other way round in the source from the pages (a footnote's text
  // at the page's foot, a float, the title printed again): as with two files, the part where the
  // drag began, as far as the source follows the pages
  const [x, y] = [a[0], b[0]];
  const clear = (c: Candidate | undefined): c is Candidate => c !== undefined && c.strong && s.cap[c.atom] === 0;
  const reversed = first !== final && clear(x) && clear(y) && reading.atoms[x.atom]!.from >= reading.atoms[y.atom]!.to && (!best || best.score < x.score + y.score - REVERSED);
  // the same when the order holds, but an end that is set elsewhere than it stands (in a float, on
  // the title page) makes the two take a page of text and more that was not highlighted
  const shown = units.filter(marked).length;
  const setElsewhere = (c: Candidate, u: Unit): boolean => onTitlePage(s, u.line) || (s.aside[c.atom]! > 0 && !reading.groups.some((g) => reading.atoms[c.atom]!.from > g.open && reading.atoms[c.atom]!.from < g.close && isNote(source, g)));
  const astray = best !== null && first !== final && farMore(s, best.from.atom + 1, best.to.atom, shown, SPARE_WORDS) && (setElsewhere(best.from, units[first]!) || setElsewhere(best.to, units[final]!));
  if (reversed || astray) {
    // (a page line less of the highlight, at its far end)
    const cut = p.backward ? p.text.indexOf('\n', p.from) + 1 : p.text.lastIndexOf('\n', p.to - 1);
    if (cut > p.from && cut < p.to) {
      const part = findInSource(source, p.backward ? { ...p, from: cut } : { ...p, to: cut }, file, lineNow);
      return part && { ...part, kind: part.kind === 'words' ? 'part' : part.kind };
    }
  }
  if (best && !astray) {
    const [from, to] = balance(reading, best.from.atom, best.to.atom, new Set([...best.from.eaten, ...best.to.eaten]));
    return noted(reading, source, { kind: 'words', from, to });
  }

  if (listed) return null;
  const whole = (kind: 'lines' | 'start', low: number, high: number): Found => noted(reading, source, { kind, from: reading.lineStarts[low - 1]!, to: high < lineCount ? reading.lineStarts[high]! - 1 : source.length });
  const touched = new Set<number>();
  let low = Infinity;
  let high = 0;
  for (const u of units) {
    if (!marked(u)) continue;
    touched.add(u.line);
    low = Math.min(low, u.line);
    high = Math.max(high, u.line);
  }
  if (!farLines(s, touched, low, high, shown)) return whole('lines', low, high);
  // the lines from where the drag began, as far along it as they stay with the highlight
  low = high = units[began]!.line;
  const step = p.backward ? -1 : 1;
  for (let i = began + step; i >= 0 && i < units.length; i += step) {
    const u = units[i]!;
    if (!marked(u) || (u.line >= low && u.line <= high)) continue;
    const [lo, hi] = [Math.min(low, u.line), Math.max(high, u.line)];
    if (!farLines(s, touched, lo, hi, shown)) [low, high] = [lo, hi];
  }
  return whole('start', low, high);
}
