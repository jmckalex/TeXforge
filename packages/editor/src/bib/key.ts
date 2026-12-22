/**
 * Citation keys made from an entry (docs/09 §7, "Bibliography files"). By default as Google
 * Scholar makes them: `nash1950equilibrium`. The first author's surname (the first editor's when
 * there is no author), with its von part ("van Fraassen" → `vanfraassen`), in lower case without
 * accents or anything but letters; the year (`year`, or the first four digits of `date`); the first
 * word of the title that is not a short English word (`a`, `the`, `on`, …), in lower case ASCII. A
 * part the entry lacks is left out. A key already taken gets `b`, then `c`, ….
 *
 * The user's own form is a pattern (Settings → Bibliography Files; `KeyPatterns`), one for one
 * author and others for two and for three or more: `%A:%y`, `%A/%B:%y`, `%A/etal:%y` make
 * `Nash:1950`, `Lewis/Skyrms:1996`, `Nash/etal:1950`. The default pattern, `%a%y%t`, is the form
 * above. Pure.
 */

import { cleanTeX, splitNames } from '../assist/bib.ts';
import { fieldText, type BibEntry } from './scan.ts';

/** The fields a key is made from, as written in the file (TeX and braces allowed). */
export interface KeyFields {
  author?: string;
  editor?: string;
  year?: string;
  date?: string;
  title?: string;
}

/** Words a title's first word is not taken from. */
export const TITLE_STOP_WORDS: ReadonlySet<string> = new Set([
  'a', 'an', 'the', 'on', 'of', 'in', 'and', 'for', 'to', 'with', 'at', 'by', 'from', 'is', 'are', 'as', 'or', 'into', 'onto', 'upon', 'about', 'its',
]);

/** Letters without their accents, in lower case ASCII: `Gödel` → `godel`, `Łukasiewicz` → `lukasiewicz`, `ß` → `ss`. */
export function asciiFold(s: string): string {
  return asciiFoldCase(s).toLowerCase();
}

/** Letters without their accents, their case kept: `Gödel` → `Godel`, `Łukasiewicz` → `Lukasiewicz`, `Ærø` → `Aero`. */
export function asciiFoldCase(s: string): string {
  return s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[ßæœøłđðþıȷÆŒØŁĐÐÞ]/g, (c) => FOLD[c] ?? c);
}

const FOLD: Record<string, string> = { ß: 'ss', æ: 'ae', œ: 'oe', ø: 'o', ł: 'l', đ: 'd', ð: 'd', þ: 'th', ı: 'i', ȷ: 'j', Æ: 'Ae', Œ: 'Oe', Ø: 'O', Ł: 'L', Đ: 'D', Ð: 'D', Þ: 'Th' };

/** Split a name at blank space outside braces (a braced group is one word). */
function words(name: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let w = '';
  for (const c of name) {
    if (c === '{') depth++;
    else if (c === '}') depth--;
    if (depth === 0 && /\s/.test(c)) {
      if (w) out.push(w);
      w = '';
    } else w += c;
  }
  if (w) out.push(w);
  return out;
}

/** Whether a name word is a von particle: its first letter, outside braces and commands, is lower case. */
function isVon(word: string): boolean {
  // BibTeX's rule: the first letter at brace depth 0 decides; `{\"u}ber`-style special characters count by their letter
  let depth = 0;
  for (let i = 0; i < word.length; i++) {
    const c = word[i]!;
    if (c === '{') {
      // a special character `{\…}` at depth 0 counts by its first letter after the command
      if (depth === 0 && word[i + 1] === '\\') {
        const m = /^\{\\[A-Za-z]+\s*\{?\s*([A-Za-z])|^\{\\[^A-Za-z]\s*\{?\s*([A-Za-z])/.exec(word.slice(i));
        const l = m?.[1] ?? m?.[2];
        if (l) return l === l.toLowerCase();
      }
      depth++;
    } else if (c === '}') depth--;
    else if (depth === 0 && /\p{L}/u.test(c)) return c === c.toLowerCase() && c !== c.toUpperCase();
  }
  return false;
}

/** The von and last parts of a name, as BibTeX splits it: "Bas C. van Fraassen", "van Fraassen, Bas C." → "van Fraassen". */
export function surnameOf(raw: string): string {
  const t = raw.trim();
  if (t === '') return '';
  if (/^\{[^{}]*\}$/.test(t)) return cleanTeX(t);
  // "von Last, Jr, First" and "von Last, First": the part before the first comma outside braces
  let depth = 0;
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (c === '{') depth++;
    else if (c === '}') depth--;
    else if (c === ',' && depth === 0) return cleanTeX(t.slice(0, i));
  }
  // "First von Last": von from the first lower-case word to the last one before the final word
  const w = words(t);
  if (w.length <= 1) return cleanTeX(t);
  let first = -1;
  let last = -1;
  for (let i = 0; i < w.length - 1; i++) {
    if (isVon(w[i]!)) {
      if (first < 0) first = i;
      last = i;
    }
  }
  const from = first >= 0 ? first : w.length - 1;
  // with no von part, the last word alone; with one, von words then every word after the last of them
  return cleanTeX((first >= 0 ? w.slice(from) : w.slice(-1)).join(' ')) || cleanTeX(w[w.length - 1]!);
}

/** The names of the author field, else of the editor field; `others` ("and others") said apart. */
function namesOf(fields: KeyFields): { names: string[]; others: boolean } {
  const field = fields.author?.trim() ? fields.author : fields.editor;
  if (!field) return { names: [], others: false };
  const all = splitNames(field);
  const names = all.filter((n) => n.trim().toLowerCase() !== 'others');
  return { names, others: names.length < all.length };
}

/** A name's surname with its von part, TeX taken out; Google Scholar writes "Nash Jr, John F": the generation is not part of it. */
function surname(name: string | undefined): string {
  return name ? surnameOf(name).replace(/(?<=\S)\s+(?:jr|sr|ii|iii|iv)\.?$/i, '') : '';
}

/** A surname in lower case, letters only: `vanfraassen`, `smithjones`, `oneill`. */
function surnameLower(s: string): string {
  return asciiFold(s).replace(/[^a-z]/g, '');
}

/** A surname capitalised, each word's first letter, the words joined, a hyphen kept: `VanFraassen`, `Smith-Jones`, `ONeill`. */
function surnameCapital(s: string): string {
  return asciiFoldCase(s)
    .split(/\s+/)
    .map((w) => w.replace(/[^A-Za-z-]/g, ''))
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join('')
    .replace(/^-+|-+$/g, '')
    .replace(/-{2,}/g, '-');
}

/** The year: four digits from `year`, else the first four digits of `date`. */
function yearKey(year: string | undefined, date: string | undefined): string {
  return /\d{4}/.exec(year ?? '')?.[0] ?? /\d{4}/.exec(date ?? '')?.[0] ?? '';
}

/** The first title word not in the stop list, mathematics and braces taken out, in lower case ASCII. */
export function titleWord(title: string | undefined): string {
  if (!title) return '';
  const text = cleanTeX(title.replace(/\$\$[^$]*\$\$|\$[^$]*\$|\\\([^]*?\\\)/g, ' '));
  for (const w of text.split(/\s+/)) {
    const word = asciiFold(w).replace(/[^a-z0-9]/g, '');
    if (word && !TITLE_STOP_WORDS.has(word)) return word;
  }
  return '';
}

/** The key's suffix for the n-th clash: 1 → `b`, 2 → `c`, … 25 → `z`, 26 → `ba`, …. */
function suffix(n: number): string {
  let s = '';
  let k = n;
  do {
    s = String.fromCharCode(97 + (k % 26)) + s;
    k = Math.floor(k / 26);
  } while (k > 0);
  return s;
}

/** The user's patterns for keys (the `bib` settings): each absent or empty one is as the first; the first absent or empty: `%a%y%t`. */
export interface KeyPatterns {
  /** One author (and none, and two or more when the others are empty). */
  keyPattern?: string;
  /** Two authors. */
  keyPatternTwoAuthors?: string;
  /** Three or more authors, or a list ending in "and others". */
  keyPatternManyAuthors?: string;
}

/** The default pattern: Google Scholar's form, `nash1950equilibrium`. */
export const DEFAULT_KEY_PATTERN = '%a%y%t';
/** A pattern's length, characters at most. */
export const KEY_PATTERN_MAX = 100;
/** The variables, in the order the messages name them. */
const VARIABLES = ['%a', '%A', '%b', '%B', '%c', '%C', '%n', '%N', '%y', '%t', '%T'];
/** What a key cannot hold besides blank space (BibTeX's and biber's syntax, and TeX's when the key is cited). */
const KEY_REFUSED = /[,{}()"#%'=\\~]/g;

/** `a, b or c`. */
const orList = (xs: string[]): string => (xs.length <= 1 ? (xs[0] ?? '') : `${xs.slice(0, -1).join(', ')} or ${xs.at(-1)!}`);

type Token = { lit: string } | { v: string; sep: string };

/** A pattern's pieces: literal text, and variables (`%N[sep]`'s separator with it); or what is wrong with it. */
function tokens(p: string): Token[] | string {
  const out: Token[] = [];
  let lit = '';
  for (let i = 0; i < p.length; i++) {
    const c = p[i]!;
    if (c !== '%') {
      lit += c;
      continue;
    }
    const v = p[i + 1];
    if (v === undefined) return `A % is followed by a variable’s letter: ${orList(VARIABLES)}.`;
    if (!VARIABLES.includes(`%${v}`)) return `%${v} is not a variable. The variables are ${orList(VARIABLES)}.`;
    if (lit) out.push({ lit });
    lit = '';
    i++;
    let sep = '';
    if ((v === 'n' || v === 'N') && p[i + 1] === '[') {
      const close = p.indexOf(']', i + 2);
      if (close < 0) return `%${v}[ needs its ]: %${v}[/] puts a / between the names.`;
      sep = p.slice(i + 2, close);
      i = close;
    }
    out.push({ v, sep });
  }
  if (lit) out.push({ lit });
  return out;
}

/** What is wrong with a key pattern, in words for the Settings window; null when it is fine (empty too: the default). */
export function keyPatternProblem(p: string): string | null {
  if (p.length > KEY_PATTERN_MAX) return `Enter at most ${KEY_PATTERN_MAX} characters.`;
  const t = tokens(p);
  if (typeof t === 'string') return t;
  const text = t.map((x) => ('lit' in x ? x.lit : x.sep)).join('');
  const bad: string[] = [];
  if (/[\s\p{Cc}]/u.test(text)) bad.push('a space');
  for (const c of new Set(text.match(KEY_REFUSED) ?? [])) bad.push(c);
  return bad.length > 0 ? `A key cannot hold ${orList(bad)}.` : null;
}

/** The pattern for an entry with these names. */
function patternFor(count: number, others: boolean, patterns: KeyPatterns | undefined): string {
  const first = patterns?.keyPattern?.trim() || DEFAULT_KEY_PATTERN;
  if (count >= 3 || (others && count >= 1)) return patterns?.keyPatternManyAuthors?.trim() || first;
  if (count === 2) return patterns?.keyPatternTwoAuthors?.trim() || first;
  return first;
}

const PUNCTUATION_ONLY = /^[^\p{L}\p{N}]*$/u;

/** A pattern filled in from the fields; '' when nothing in it had a value. A pattern with a problem gives ''. */
function expand(pattern: string, fields: KeyFields, names: string[]): string {
  const t = tokens(pattern);
  if (typeof t === 'string') return '';
  const value = (v: string, sep: string): string => {
    switch (v) {
      case 'a':
      case 'b':
      case 'c':
        return surnameLower(surname(names['abc'.indexOf(v)]));
      case 'A':
      case 'B':
      case 'C':
        return surnameCapital(surname(names['ABC'.indexOf(v)]));
      case 'n':
      case 'N':
        return names
          .map((n) => (v === 'n' ? surnameLower(surname(n)) : surnameCapital(surname(n))))
          .filter(Boolean)
          .join(sep);
      case 'y':
        return yearKey(fields.year, fields.date);
      case 't':
        return titleWord(fields.title);
      case 'T': {
        const w = titleWord(fields.title);
        return w.charAt(0).toUpperCase() + w.slice(1);
      }
    }
    return '';
  };
  // a variable without a value takes the separator before it along (`%A/%B:%y` without a second author: `Nash:1950`)
  const out: Array<{ text: string; lit: boolean }> = [];
  for (const x of t) {
    if ('lit' in x) {
      out.push({ text: x.lit, lit: true });
      continue;
    }
    const v = value(x.v, x.sep);
    if (v) out.push({ text: v, lit: false });
    else if (out.at(-1)?.lit && PUNCTUATION_ONLY.test(out.at(-1)!.text)) out.pop();
  }
  // no separator left dangling at either end; nothing a key cannot hold (a pattern refused in Settings never gets here)
  return out
    .map((x) => x.text)
    .join('')
    .replace(/[\s\p{Cc}]+/gu, '')
    .replace(KEY_REFUSED, '')
    .replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
}

/**
 * The key for an entry's fields: `nash1950equilibrium`, or as the user's `patterns` say (every
 * caller passes the user's patterns: the `bib` settings). With `taken` (keys in use, compared
 * without regard to case), a clash adds `b`, `c`, …. A pattern that gives nothing for an entry
 * falls back to `%a%y%t`; an entry with none of the parts gets `key`.
 */
export function makeKey(fields: KeyFields, taken?: ReadonlySet<string> | Iterable<string>, patterns?: KeyPatterns): string {
  const { names, others } = namesOf(fields);
  const base = expand(patternFor(names.length, others, patterns), fields, names) || expand(DEFAULT_KEY_PATTERN, fields, names) || 'key';
  if (!taken) return base;
  const lower = new Set<string>();
  for (const k of taken as Iterable<string>) lower.add(k.toLowerCase());
  if (!lower.has(base.toLowerCase())) return base;
  for (let n = 1; ; n++) {
    const k = base + suffix(n);
    if (!lower.has(k.toLowerCase())) return k;
  }
}

/** The fields `makeKey` reads, from a scanned entry (`@string` names expanded from `macros`). */
export function keyFieldsOf(entry: Pick<BibEntry, 'fields'>, macros?: ReadonlyMap<string, string>): KeyFields {
  return {
    author: fieldText(entry, 'author', macros),
    editor: fieldText(entry, 'editor', macros),
    year: fieldText(entry, 'year', macros),
    date: fieldText(entry, 'date', macros),
    title: fieldText(entry, 'title', macros),
  };
}
