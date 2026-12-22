/**
 * Mistakes in a `.bib` file, found as it is typed (docs/09 §7, "Bibliography files"), each with
 * a range, a message in plain words and, where one is safe, a quick fix: changes to the text that
 * the user may apply (one undo step). Nothing here changes the text.
 *
 * - errors: the scanner's syntax errors (missing comma, unbalanced brace, …); a key used twice in
 *   the file, or also in another bibliography the document uses (case ignored, as BibTeX does).
 * - warnings: a field the entry type requires is missing or empty (BibTeX's standard rules, or
 *   biblatex's: `date` stands for `year`, `journal` for `journaltitle`, either of author and
 *   editor where one will do; a field a `crossref` parent gives counts); a field given twice; an
 *   `@string` abbreviation that nothing defines; names separated by commas instead of `and`;
 *   two entries that are probably the same work (the same DOI, or the same title and year).
 * - hints, which `hints: false` leaves out: a capitalised word in a title that a style which
 *   lower-cases titles would lower-case (a proper noun, an acronym), not in braces; a page range
 *   with one hyphen (most styles print it as an en dash anyway, so this is only a hint).
 *
 * Fast on large files: what can be judged from an entry alone is kept per entry text
 * (`BibChecker`), so a check after an edit looks again only at the entry edited; what depends on
 * several entries (duplicates, `@string`s, `crossref`) is a few passes over small maps. Pure.
 */

import { cleanTeX } from '../assist/bib.ts';
import { DEFAULT_FIELD_ORDER, detectLayout, type BibLayout } from './layout.ts';
import { blockAt, stringMacros, valueText, type BibEntry, type BibErrorCode, type BibField, type BibScan, type BibValue, type Span } from './scan.ts';

export type BibCheckSeverity = 'error' | 'warning' | 'hint';

export type BibCheckCode =
  | BibErrorCode
  | 'duplicate-key'
  | 'missing-field'
  | 'empty-field'
  | 'field-twice'
  | 'undefined-string'
  | 'name-commas'
  | 'probable-duplicate'
  | 'title-capital'
  | 'page-hyphen';

export interface BibTextChange {
  from: number;
  to: number;
  insert: string;
}

/** A quick fix: changes made as one step; `cursor`, where the cursor goes afterwards (in the text after the changes). */
export interface BibFix {
  id: string;
  title: string;
  changes: BibTextChange[];
  cursor?: number;
}

export interface BibProblem extends Span {
  severity: BibCheckSeverity;
  code: BibCheckCode;
  message: string;
  /** The key of the entry it is in ('' outside entries). */
  key: string;
  fixes: BibFix[];
}

export interface BibCheckOptions {
  /** The document uses biblatex (its rules for required fields); undefined: guessed from the file's own fields and types. */
  biblatex?: boolean;
  /** Hints (capitals in titles, page ranges with one hyphen). Default: on. */
  hints?: boolean;
  /** The keys of the other bibliographies the document uses, by lower-case key: the file each is in. */
  otherKeys?: ReadonlyMap<string, string>;
  /** `@string` names the other bibliographies define, lower case. */
  otherMacros?: ReadonlySet<string>;
}

// ---------------------------------------------------------------- required fields

type Groups = readonly (readonly string[])[];

const YEAR: readonly string[] = ['year'];
const YD: readonly string[] = ['year', 'date'];

/** BibTeX's standard styles (btxdoc): each group is satisfied by any one of its fields. */
const BIBTEX_REQUIRED: Readonly<Record<string, Groups>> = {
  article: [['author'], ['title'], ['journal'], YEAR],
  book: [['author', 'editor'], ['title'], ['publisher'], YEAR],
  booklet: [['title']],
  conference: [['author'], ['title'], ['booktitle'], YEAR],
  inbook: [['author', 'editor'], ['title'], ['chapter', 'pages'], ['publisher'], YEAR],
  incollection: [['author'], ['title'], ['booktitle'], ['publisher'], YEAR],
  inproceedings: [['author'], ['title'], ['booktitle'], YEAR],
  manual: [['title']],
  mastersthesis: [['author'], ['title'], ['school'], YEAR],
  phdthesis: [['author'], ['title'], ['school'], YEAR],
  proceedings: [['title'], YEAR],
  techreport: [['author'], ['title'], ['institution'], YEAR],
  unpublished: [['author'], ['title'], ['note']],
};

const BL_BOOK: Groups = [['author'], ['title'], YD];
const BL_IN: Groups = [['author'], ['title'], ['booktitle'], YD];
const BL_ANY: Groups = [['author', 'editor'], ['title'], YD];
const BL_EDITED: Groups = [['editor'], ['title'], YD];
const BL_THESIS: Groups = [['author'], ['title'], ['institution', 'school'], YD];

/** biblatex's data model (its manual, §2.1.1); biber reads `journal` as `journaltitle` and `school` as `institution`. */
const BIBLATEX_REQUIRED: Readonly<Record<string, Groups>> = {
  article: [['author'], ['title'], ['journaltitle', 'journal'], YD],
  book: BL_BOOK,
  mvbook: BL_BOOK,
  inbook: BL_IN,
  bookinbook: BL_IN,
  suppbook: BL_IN,
  booklet: BL_ANY,
  collection: BL_EDITED,
  mvcollection: BL_EDITED,
  incollection: BL_IN,
  suppcollection: BL_IN,
  dataset: BL_ANY,
  manual: BL_ANY,
  misc: BL_ANY,
  software: BL_ANY,
  online: [['author', 'editor'], ['title'], YD, ['doi', 'eprint', 'url']],
  electronic: [['author', 'editor'], ['title'], YD, ['doi', 'eprint', 'url']],
  www: [['author', 'editor'], ['title'], YD, ['doi', 'eprint', 'url']],
  patent: [['author'], ['title'], ['number'], YD],
  periodical: BL_EDITED,
  proceedings: [['title'], YD],
  mvproceedings: [['title'], YD],
  inproceedings: BL_IN,
  conference: BL_IN,
  reference: BL_EDITED,
  mvreference: BL_EDITED,
  inreference: BL_IN,
  report: [['author'], ['title'], ['type'], ['institution', 'school'], YD],
  techreport: [['author'], ['title'], ['institution', 'school'], YD],
  thesis: [['author'], ['title'], ['type'], ['institution', 'school'], YD],
  mastersthesis: BL_THESIS,
  phdthesis: BL_THESIS,
  unpublished: BL_BOOK,
};

/** Types and fields only biblatex knows: a file using them is read with biblatex's rules when the document does not say. */
const BIBLATEX_TYPES = new Set(['online', 'report', 'thesis', 'mvbook', 'collection', 'mvcollection', 'dataset', 'software', 'patent', 'periodical', 'reference', 'mvreference', 'inreference', 'mvproceedings', 'bookinbook', 'suppbook', 'suppcollection']);
const BIBLATEX_FIELDS = new Set(['date', 'journaltitle', 'location', 'eprinttype', 'urldate', 'maintitle', 'subtitle']);

/** The abbreviations BibTeX's standard styles define (plain.bst and its kin), besides the months. */
const BST_MACROS: ReadonlySet<string> = new Set([
  'acmcs', 'acta', 'cacm', 'ibmjrd', 'ibmsj', 'ieeese', 'ieeetc', 'ieeetcad', 'ipl', 'jacm', 'jcss', 'scp', 'sicomp', 'tocs', 'tods', 'tog', 'toms', 'toois', 'toplas', 'tcs',
]);

/** Whether the file's own entries use biblatex's types or fields. */
export function looksBiblatex(scan: Pick<BibScan, 'entries'>): boolean {
  for (const e of scan.entries) {
    if (BIBLATEX_TYPES.has(e.type.toLowerCase())) return true;
    for (const f of e.fields) if (BIBLATEX_FIELDS.has(f.name.toLowerCase())) return true;
  }
  return false;
}

// ---------------------------------------------------------------- one entry alone

interface Missing {
  /** The fields any one of which would do, in the order a fix offers them. */
  group: readonly string[];
  /** The field is there but empty (relative positions). */
  empty: Span | null;
}

/** What can be judged from an entry's text alone; positions relative to the entry's start. */
interface Local {
  problems: BibProblem[];
  missing: Missing[];
  /** `crossref` (lower case), or ''. */
  crossref: string;
  /** Inherits from an `xdata` entry: its required fields cannot be judged. */
  xdata: boolean;
  /** Lower-case names of the fields with a value. */
  fields: Set<string>;
  macros: Array<{ name: string; from: number; to: number }>;
  doi: string;
  /** Normalised title and year ('' when either is missing). */
  titleYear: string;
}

const STOP_WORDS = new Set([
  'a', 'an', 'the', 'and', 'or', 'nor', 'but', 'of', 'in', 'on', 'at', 'to', 'for', 'by', 'from', 'with', 'as', 'into', 'onto', 'upon', 'via', 'vs', 'vs.', 'per', 'than', 'over', 'under',
  'de', 'la', 'le', 'les', 'des', 'du', 'der', 'die', 'das', 'und', 'von', 'van', 'zu', 'et', 'y', 'e', 'di', 'del',
]);

const SUFFIX = /^(jr\.?|sr\.?|i{1,3}|iv|v|vi{0,3})$/i;

function isUpper(c: string): boolean {
  return c !== c.toLowerCase() && c === c.toUpperCase();
}

function isLower(c: string): boolean {
  return c !== c.toUpperCase() && c === c.toLowerCase();
}

/** The text of a value with one part in `{…}` or `"…"`, and where its inside starts; null otherwise. */
function single(value: BibValue | null): { inner: string; at: number } | null {
  if (!value || value.parts.length !== 1) return null;
  const p = value.parts[0]!;
  if (p.kind !== 'braced' && p.kind !== 'quoted') return null;
  return { inner: p.inner, at: p.from + 1 };
}

/** Offsets in `s` of the commas outside braces, and whether `and` stands between names outside braces. */
function topLevel(s: string): { commas: number[]; and: boolean } {
  const commas: number[] = [];
  let depth = 0;
  let and = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!;
    if (c === '\\') {
      i++;
      continue;
    }
    if (c === '{') depth++;
    else if (c === '}') depth = Math.max(0, depth - 1);
    else if (depth === 0) {
      if (c === ',') commas.push(i);
      else if ((c === 'a' || c === 'A') && /^and\s/i.test(s.slice(i, i + 4)) && i > 0 && /\s/.test(s[i - 1]!)) and = true;
    }
  }
  return { commas, and };
}

/** Each part is a whole name: two or more words of letters (`John Nash`, `J. F. Nash`). */
function wholeName(part: string): boolean {
  const words = part.trim().split(/\s+/);
  return words.length >= 2 && words.every((w) => /^[\p{L}{}\\'"`~.^-]+$/u.test(w)) && /\p{L}/u.test(part);
}

/** A field's value as one normalised string for comparing titles: TeX, accents, case and punctuation gone. */
export function normaliseTitle(raw: string): string {
  return cleanTeX(raw)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

/** A DOI as written in any of its usual forms (`https://doi.org/…`, `doi:…`), lower case. */
export function normaliseDoi(raw: string): string {
  return raw
    .trim()
    .replace(/^https?:\/\/(dx\.)?doi\.org\//i, '')
    .replace(/^doi:\s*/i, '')
    .toLowerCase();
}

interface Word {
  /** Offsets in the value's inside. */
  from: number;
  to: number;
  text: string;
}

/** The words of a title outside braces (a word may hold a braced group: `G{\"o}del`). */
function titleWords(s: string): Array<Word & { math: boolean }> {
  const out: Array<Word & { math: boolean }> = [];
  let depth = 0;
  let start = -1;
  let math = false;
  const end = (i: number): void => {
    if (start >= 0) out.push({ from: start, to: i, text: s.slice(start, i), math });
    start = -1;
    math = false;
  };
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!;
    if (depth === 0 && /\s/.test(c)) {
      end(i);
      continue;
    }
    if (start < 0) start = i;
    if (c === '\\') {
      i++;
      continue;
    }
    if (c === '{') depth++;
    else if (c === '}') depth = Math.max(0, depth - 1);
    else if (c === '$') math = true;
  }
  end(s.length);
  return out;
}

/** What a word's letters outside braces say: none upper case; the first is; two capitals in a row; a capital after a small letter. */
function capitals(w: string): { upper: boolean; first: boolean; acronym: boolean; inner: boolean; braced: boolean } {
  let depth = 0;
  let upper = false;
  let first: boolean | null = null;
  let acronym = false;
  let inner = false;
  let prev = '';
  let braced = false;
  for (let i = 0; i < w.length; i++) {
    const c = w[i]!;
    if (c === '\\') {
      i++;
      prev = '';
      continue;
    }
    if (c === '{') {
      if (first === null) braced = true;
      depth++;
      prev = '';
      continue;
    }
    if (c === '}') {
      depth = Math.max(0, depth - 1);
      prev = '';
      continue;
    }
    if (depth > 0) continue;
    const letter = isUpper(c) || isLower(c);
    if (!letter) {
      prev = '';
      continue;
    }
    if (first === null) first = isUpper(c);
    if (isUpper(c)) {
      upper = true;
      if (isUpper(prev)) acronym = true;
      if (isLower(prev)) inner = true;
    }
    prev = c;
  }
  return { upper, first: first === true, acronym, inner, braced };
}

/** The word without punctuation round it: what goes in braces. */
function core(w: Word): Word {
  let a = 0;
  let b = w.text.length;
  while (a < b && /[("'`[“‘«]/.test(w.text[a]!)) a++;
  while (b > a && /[.,;:!?)\]"'”’»]/.test(w.text[b - 1]!)) b--;
  return { from: w.from + a, to: w.from + b, text: w.text.slice(a, b) };
}

/** The capitalised words of a title that a style lower-casing titles would lower-case. */
export function titleCapitals(title: string): Word[] {
  const words = titleWords(title);
  // after the first word and after a colon, question or full stop, a capital is the style's own
  const starts = new Set<number>([0]);
  words.forEach((w, i) => {
    if (/[:?!.]["')\]]*$/.test(w.text)) starts.add(i + 1);
  });
  // a title in title case (most words capitalised): only acronyms and words like McKay are a proper noun's sign
  let significant = 0;
  let capitalised = 0;
  words.forEach((w, i) => {
    if (starts.has(i) || w.math || !/\p{L}/u.test(w.text) || STOP_WORDS.has(w.text.toLowerCase())) return;
    significant++;
    const c = capitals(w.text);
    if (c.first || c.upper || c.braced) capitalised++;
  });
  // (one significant word, capitalised, cannot be told from title case: it is taken as that)
  const titleCase = significant >= 1 && capitalised / significant >= 0.8;
  const out: Word[] = [];
  words.forEach((w, i) => {
    if (starts.has(i) || w.math || w.text.startsWith('\\')) return;
    const c = capitals(w.text);
    if (!c.upper) return;
    if (titleCase && !c.acronym && !c.inner) return;
    const k = core(w);
    if (k.text) out.push(k);
  });
  return out;
}

/** A field's own line: nothing but blank space before its name on that line. */
function startsLine(text: string, pos: number): boolean {
  for (let i = pos - 1; i >= 0; i--) {
    const c = text.charCodeAt(i);
    if (c === 10) return true;
    if (c !== 32 && c !== 9) return false;
  }
  return true;
}

function lineStart(text: string, pos: number): number {
  return text.lastIndexOf('\n', pos - 1) + 1;
}

/** The end of the line `pos` is on, past its line ending. */
function nextLine(text: string, pos: number): number {
  const nl = text.indexOf('\n', pos);
  return nl < 0 ? text.length : nl + 1;
}

/** Remove a field given twice, when it has its lines to itself. */
function removeFieldFix(text: string, f: BibField): BibFix | null {
  if (!startsLine(text, f.nameFrom)) return null;
  const end = f.comma >= 0 ? f.comma + 1 : f.value ? f.value.to : f.nameTo;
  const rest = text.slice(end, nextLine(text, end));
  if (!/^[ \t]*\r?\n?$/.test(rest)) return null;
  const from = lineStart(text, f.nameFrom);
  return { id: 'remove-field', title: `Remove This “${f.name}”`, changes: [{ from, to: nextLine(text, end), insert: '' }], cursor: from };
}

function analyse(text: string, e: BibEntry, biblatex: boolean, hints: boolean): Local {
  const problems: BibProblem[] = [];
  const key = e.key;
  const fields = new Set<string>();
  const seen = new Map<string, BibField>();
  const macros: Local['macros'] = [];
  for (const f of e.fields) {
    const name = f.name.toLowerCase();
    const first = seen.get(name);
    if (first) {
      const fix = removeFieldFix(text, f);
      problems.push({
        from: f.nameFrom, to: f.nameTo, severity: 'warning', code: 'field-twice', key,
        message: `“${f.name}” is given twice in this entry: BibTeX and biber use the first and ignore this one.`,
        fixes: fix ? [fix] : [],
      });
    } else seen.set(name, f);
    if (f.value) {
      if (valueText(f.value).trim() !== '' || f.value.parts.some((p) => p.kind === 'macro')) fields.add(name);
      for (const p of f.value.parts) if (p.kind === 'macro') macros.push({ name: p.inner, from: p.from, to: p.to });
    }
  }
  // names separated by commas: `John Nash, Anna Smith`
  for (const name of ['author', 'editor']) {
    const f = seen.get(name);
    const v = f ? single(f.value) : null;
    if (!f || !v) continue;
    const { commas, and } = topLevel(v.inner);
    if (and || commas.length < 2) continue;
    const parts = [0, ...commas.map((c) => c + 1)].map((s, i) => v.inner.slice(s, i < commas.length ? commas[i] : v.inner.length));
    // `Nash, Jr., John` is one name
    if (parts.length === 3 && SUFFIX.test(parts[1]!.trim())) continue;
    if (parts.some((p) => p.trim() === '')) continue;
    const fixes: BibFix[] = [];
    if (parts.every(wholeName)) {
      const changes = commas.map((c) => {
        let to = c + 1;
        while (to < v.inner.length && /\s/.test(v.inner[to]!)) to++;
        return { from: v.at + c, to: v.at + to, insert: ' and ' };
      });
      fixes.push({ id: 'names-and', title: 'Separate the Names with “and”', changes });
    }
    problems.push({
      from: f.value!.from, to: f.value!.to, severity: 'warning', code: 'name-commas', key,
      message: `The names in “${f.name}” are separated by commas: BibTeX needs “and” between names, and would read these as one name.`,
      fixes,
    });
  }
  if (hints) {
    const t = seen.get('title');
    const v = t ? single(t.value) : null;
    if (v) {
      const words = titleCapitals(v.inner);
      const all: BibTextChange[] = words.flatMap((w) => [{ from: v.at + w.from, to: v.at + w.from, insert: '{' }, { from: v.at + w.to, to: v.at + w.to, insert: '}' }]);
      for (const w of words) {
        const fixes: BibFix[] = [{ id: 'brace-word', title: `Protect “${w.text}” with Braces`, changes: [{ from: v.at + w.from, to: v.at + w.from, insert: '{' }, { from: v.at + w.to, to: v.at + w.to, insert: '}' }] }];
        if (words.length > 1) fixes.push({ id: 'brace-title', title: 'Protect All in This Title', changes: all });
        problems.push({
          from: v.at + w.from, to: v.at + w.to, severity: 'hint', code: 'title-capital', key,
          message: `A style that lower-cases titles would print “${lowerOutside(w.text)}”: braces keep it as written, {${w.text}}.`,
          fixes,
        });
      }
    }
    const p = seen.get('pages');
    const pv = p ? single(p.value) : null;
    if (pv) {
      const m = /^(\s*[A-Za-z]?\d+[A-Za-z]?\s*)-(\s*[A-Za-z]?\d+[A-Za-z]?\s*)$/.exec(pv.inner);
      if (m) {
        const at = pv.at + m[1]!.length;
        const fixed = `${m[1]!.trim()}--${m[2]!.trim()}`;
        problems.push({
          from: pv.at, to: pv.at + pv.inner.length, severity: 'hint', code: 'page-hyphen', key,
          message: `A page range is usually written with two hyphens, ${fixed} (an en dash), though most styles turn one into two anyway.`,
          fixes: [{ id: 'page-dash', title: `Write ${fixed}`, changes: [{ from: at, to: at + 1, insert: '--' }] }],
        });
      }
    }
  }
  // required fields (the crossref parent's are added when the whole file is known)
  const missing: Missing[] = [];
  const type = e.type.toLowerCase();
  const groups = (biblatex ? BIBLATEX_REQUIRED : BIBTEX_REQUIRED)[type];
  if (groups && e.key !== '') {
    for (const g of groups) {
      if (g.some((n) => fields.has(n))) continue;
      const there = g.map((n) => seen.get(n)).find((f) => f !== undefined);
      missing.push({ group: g, empty: there ? { from: there.nameFrom, to: there.value ? there.value.to : there.nameTo } : null });
    }
  }
  const crossref = valueText(seen.get('crossref')?.value).trim().toLowerCase();
  const doi = normaliseDoi(valueText(seen.get('doi')?.value));
  const year = (/\d{4}/.exec(valueText((seen.get('year') ?? seen.get('date'))?.value)) ?? [''])[0];
  const title = normaliseTitle(valueText(seen.get('title')?.value));
  return { problems, missing, crossref, xdata: seen.has('xdata'), fields, macros, doi, titleYear: title.length >= 3 && year ? `${title}|${year}` : '' };
}

/** The letters outside braces in lower case, as a style would print them. */
function lowerOutside(w: string): string {
  let depth = 0;
  let out = '';
  for (let i = 0; i < w.length; i++) {
    const c = w[i]!;
    if (c === '\\') {
      out += c + (w[i + 1] ?? '');
      i++;
      continue;
    }
    if (c === '{') depth++;
    else if (c === '}') depth = Math.max(0, depth - 1);
    out += depth === 0 ? c.toLowerCase() : c;
  }
  return out;
}

function shift<T extends Span>(s: T, d: number): T {
  return d === 0 ? s : { ...s, from: s.from + d, to: s.to + d };
}

function shiftProblem(p: BibProblem, d: number): BibProblem {
  if (d === 0) return p;
  return {
    ...p,
    from: p.from + d,
    to: p.to + d,
    fixes: p.fixes.map((f) => ({ ...f, changes: f.changes.map((c) => ({ from: c.from + d, to: c.to + d, insert: c.insert })), ...(f.cursor !== undefined ? { cursor: f.cursor + d } : {}) })),
  };
}

// ---------------------------------------------------------------- adding a field in the entry's layout

function nameCaseOf(name: string): (s: string) => string {
  if (name.length > 1 && name === name.toUpperCase()) return (s) => s.toUpperCase();
  if (name[0] === name[0]!.toUpperCase() && name[0] !== name[0]!.toLowerCase()) return (s) => s[0]!.toUpperCase() + s.slice(1);
  return (s) => s;
}

const DEFAULT_RANK = new Map(DEFAULT_FIELD_ORDER.map((n, i) => [n, i]));

/** The column of `pos` on its line. */
function column(text: string, pos: number): number {
  return pos - lineStart(text, pos);
}

/**
 * Add `name = {}` to an entry, written as its own fields are (indentation, `=` aligned or not,
 * the spaces round it, braces or quotes, the case of names), placed where the file's usual order
 * puts it; the cursor between the braces.
 */
export function addFieldFix(text: string, e: BibEntry, name: string, layout: () => BibLayout): BibFix | null {
  const nl = text.indexOf('\n', e.from);
  const eol = nl > e.from && nl <= e.to && text.charCodeAt(nl - 1) === 13 ? '\r\n' : '\n';
  const withValue = e.fields.filter((f) => f.value && f.eq >= 0);
  const title = `Add an Empty “${name}”`;
  if (withValue.length === 0) {
    const l = layout();
    if (e.keyTo <= e.keyFrom) return null;
    const at = e.keyComma >= 0 ? e.keyComma + 1 : e.keyTo;
    const lead = `${e.keyComma >= 0 ? '' : ','}${eol}${l.indent}`;
    const head = `${lead}${name}${l.spaceBefore}=${l.spaceAfter}`;
    const close = e.closeAt >= 0 && !text.slice(at, e.closeAt).includes('\n') ? eol : '';
    const open = l.delimiter === '"' ? '""' : '{}';
    return { id: `add-${name}`, title, changes: [{ from: at, to: at, insert: `${head}${open}${l.trailingComma ? ',' : ''}${close}` }], cursor: at + head.length + 1 };
  }
  const oneLine = !text.slice(e.from, e.closeAt >= 0 ? e.closeAt : e.to).includes('\n');
  // where: before the first field the file's order puts after it, else after the last
  const l = layout();
  // the file's own order when it has this field, else the usual one; alphabetical when the file and this entry are
  const learned = new Map(l.fieldOrder.map((n, i) => [n, i]));
  const names = withValue.map((f) => f.name.toLowerCase());
  const alpha = l.alphabetical && names.length >= 3 && names.every((n, i) => i === 0 || names[i - 1]! <= n);
  const table = learned.has(name) ? learned : DEFAULT_RANK.has(name) ? DEFAULT_RANK : null;
  let before: BibField | null = null;
  if (!oneLine) {
    for (const f of withValue) {
      const n = f.name.toLowerCase();
      const later = alpha ? n > name : table !== null && table.has(n) && table.get(n)! > table.get(name)!;
      if (later && startsLine(text, f.nameFrom)) {
        before = f;
        break;
      }
    }
  }
  const lined = withValue.filter((f) => startsLine(text, f.nameFrom));
  const model = before ?? lined.at(-1) ?? withValue.at(-1)!;
  const cased = nameCaseOf(model.name)(name);
  // = aligned in this entry: the same column for every field on its own line
  const cols = new Set(lined.map((f) => column(text, f.eq) - column(text, f.nameFrom)));
  let pad = text.slice(model.nameTo, model.eq);
  if (!oneLine && lined.length > 1 && cols.size === 1 && !pad.includes('\n')) {
    const width = [...cols][0]!;
    pad = ' '.repeat(Math.max(1, width - cased.length));
  }
  if (pad.includes('\n')) pad = ' ';
  let after = text.slice(model.eq + 1, model.value!.from);
  if (after.includes('\n')) after = ' ';
  const quoted = withValue.find((f) => f.value!.parts[0]!.kind === 'braced' || f.value!.parts[0]!.kind === 'quoted')?.value!.parts[0]!.kind === 'quoted';
  const open = quoted ? '""' : '{}';
  const field = `${cased}${pad}=${after}`;
  if (before) {
    const at = lineStart(text, before.nameFrom);
    const indent = text.slice(at, before.nameFrom);
    return { id: `add-${name}`, title, changes: [{ from: at, to: at, insert: `${indent}${field}${open},${eol}` }], cursor: at + indent.length + field.length + 1 };
  }
  const last = withValue.at(-1)!;
  const indent = oneLine ? '' : text.slice(lineStart(text, model.nameFrom), model.nameFrom);
  const sep = oneLine ? ' ' : `${eol}${indent}`;
  if (last.comma >= 0) {
    const at = last.comma + 1;
    return { id: `add-${name}`, title, changes: [{ from: at, to: at, insert: `${sep}${field}${open},` }], cursor: at + sep.length + field.length + 1 };
  }
  const at = last.value!.to;
  return { id: `add-${name}`, title, changes: [{ from: at, to: at, insert: `,${sep}${field}${open}` }], cursor: at + 1 + sep.length + field.length + 1 };
}

// ---------------------------------------------------------------- syntax errors' fixes

function syntaxFixes(text: string, scan: BibScan, err: { from: number; to: number; code: BibErrorCode }): BibFix[] {
  if (err.code === 'bad-number') {
    const word = text.slice(err.from, err.to);
    return [{ id: 'brace-number', title: `Put It in Braces: {${word}}`, changes: [{ from: err.from, to: err.to, insert: `{${word}}` }] }];
  }
  if (err.code !== 'missing-comma') return [];
  const b = blockAt(scan, err.from);
  if (!b || b.kind !== 'entry') return [];
  if (err.from === b.keyTo && b.keyComma < 0) return [{ id: 'add-comma', title: 'Add the Comma', changes: [{ from: b.keyTo, to: b.keyTo, insert: ',' }] }];
  if (b.fields.some((f) => f.value && f.value.to === err.to && f.comma < 0)) return [{ id: 'add-comma', title: 'Add the Comma', changes: [{ from: err.to, to: err.to, insert: ',' }] }];
  return [];
}

// ---------------------------------------------------------------- the whole file

function words(names: readonly string[]): string {
  const q = names.map((n) => `“${n}”`);
  return q.length === 1 ? q[0]! : `${q.slice(0, -1).join(', ')} or ${q.at(-1)}`;
}

/** Checks a file, keeping what each entry alone gave for the next check (by the entry's text). */
export class BibChecker {
  #cache = new Map<string, Local>();
  #mode = '';
  #layout: { entries: number; layout: BibLayout } | null = null;

  check(text: string, scan: BibScan, options: BibCheckOptions = {}): BibProblem[] {
    const biblatex = options.biblatex ?? looksBiblatex(scan);
    const hints = options.hints !== false;
    const mode = `${biblatex ? 1 : 0}${hints ? 1 : 0}`;
    if (mode !== this.#mode) {
      this.#cache.clear();
      this.#mode = mode;
    }
    const out: BibProblem[] = [];
    for (const err of scan.errors) out.push({ from: err.from, to: Math.max(err.to, err.from), severity: 'error', code: err.code, message: err.message, key: '', fixes: syntaxFixes(text, scan, err) });
    // each entry alone, from the last check when its text is the same
    const next = new Map<string, Local>();
    const locals: Local[] = [];
    for (const e of scan.entries) {
      const t = text.slice(e.from, e.to);
      let local = next.get(t) ?? this.#cache.get(t);
      if (!local) {
        const a = analyse(text, e, biblatex, hints);
        local = { ...a, problems: a.problems.map((p) => shiftProblem(p, -e.from)), macros: a.macros.map((m) => shift(m, -e.from)), missing: a.missing.map((m) => ({ group: m.group, empty: m.empty ? shift(m.empty, -e.from) : null })) };
      }
      next.set(t, local);
      locals.push(local);
      for (const p of local.problems) out.push(shiftProblem(p, e.from));
    }
    this.#cache = next;
    // lines, for messages that name another entry
    let starts: number[] | null = null;
    const lineOf = (pos: number): number => {
      if (!starts) {
        starts = [0];
        for (let i = text.indexOf('\n'); i >= 0; i = text.indexOf('\n', i + 1)) starts.push(i + 1);
      }
      let lo = 0;
      let hi = starts.length - 1;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (starts[mid]! <= pos) lo = mid;
        else hi = mid - 1;
      }
      return lo + 1;
    };
    const layout = (): BibLayout => {
      if (!this.#layout || this.#layout.entries !== scan.entries.length) this.#layout = { entries: scan.entries.length, layout: detectLayout(text, scan) };
      return this.#layout.layout;
    };
    const entries = scan.entries;
    // keys: twice in the file, or in another bibliography of the document
    const byKey = new Map<string, number[]>();
    entries.forEach((e, i) => {
      if (e.key === '') return;
      const k = e.key.toLowerCase();
      const list = byKey.get(k);
      if (list) list.push(i);
      else byKey.set(k, [i]);
    });
    entries.forEach((e, i) => {
      if (e.key === '') return;
      const k = e.key.toLowerCase();
      const same = byKey.get(k)!;
      if (same.length > 1) {
        const other = entries[same[0] === i ? same[1]! : same[0]!]!;
        const first = same[0] === i;
        out.push({
          from: e.keyFrom, to: e.keyTo, severity: 'error', code: 'duplicate-key', key: e.key,
          message: first
            ? `The key “${e.key}” is used again by the entry on line ${lineOf(other.from)}: BibTeX uses only this first one.`
            : `The key “${e.key}” is already used by the entry on line ${lineOf(other.from)}: BibTeX ignores this one.`,
          fixes: [],
        });
      }
      const elsewhere = options.otherKeys?.get(k);
      if (elsewhere !== undefined) {
        out.push({
          from: e.keyFrom, to: e.keyTo, severity: 'error', code: 'duplicate-key', key: e.key,
          message: `The key “${e.key}” is also in ${elsewhere}, which the document uses too: only one of the two entries will be used.`,
          fixes: [],
        });
      }
    });
    // required fields, with what a crossref parent gives
    entries.forEach((e, i) => {
      const local = locals[i]!;
      if (local.missing.length === 0 || local.xdata) return;
      let parent: Set<string> | null = null;
      if (local.crossref) {
        const p = byKey.get(local.crossref);
        // a parent elsewhere (another file) may give anything: say nothing
        if (!p) return;
        parent = locals[p[0]!]!.fields;
      }
      for (const m of local.missing) {
        if (parent && m.group.some((n) => parent!.has(n) || (n === 'booktitle' && parent!.has('title')))) continue;
        const type = `@${e.type.toLowerCase()}`;
        const who = biblatex ? 'biblatex' : 'BibTeX';
        if (m.empty) {
          const at = shift(m.empty, e.from);
          out.push({ ...at, severity: 'warning', code: 'empty-field', key: e.key, message: `This ${type} needs ${words(m.group)} (${who}), and it is empty here.`, fixes: [] });
          continue;
        }
        const fixes = m.group.slice(0, 2).map((n) => addFieldFix(text, e, n, layout)).filter((f): f is BibFix => f !== null);
        out.push({
          from: e.from, to: e.keyTo > e.keyFrom ? e.keyTo : e.typeTo, severity: 'warning', code: 'missing-field', key: e.key,
          message: m.group.length > 1 ? `This ${type} has no ${words(m.group)}: ${who} needs one of them.` : `This ${type} has no ${words(m.group)}, which ${who} needs.`,
          fixes,
        });
      }
    });
    // @string abbreviations nothing defines
    let defined: Map<string, string> | null = null;
    entries.forEach((e, i) => {
      for (const m of locals[i]!.macros) {
        defined ??= stringMacros(scan);
        const n = m.name.toLowerCase();
        if (defined.has(n) || BST_MACROS.has(n) || options.otherMacros?.has(n)) continue;
        const at = shift(m, e.from);
        out.push({
          ...at, severity: 'warning', code: 'undefined-string', key: e.key,
          message: `No @string defines “${m.name}”, so BibTeX would leave this empty. If it is meant as text, put it in braces.`,
          fixes: [{ id: 'brace-string', title: `Write It as Text: {${m.name}}`, changes: [{ from: at.from, to: at.to, insert: `{${m.name}}` }] }],
        });
      }
    });
    // probably the same work twice: the same DOI, or the same title and year
    const firstOf = new Map<string, number>();
    const flagged = new Set<number>();
    const pair = (i: number, j: number, why: string): void => {
      for (const [a, b] of [[i, j], [j, i]] as const) {
        if (flagged.has(a)) continue;
        flagged.add(a);
        const e = entries[a]!;
        const o = entries[b]!;
        if (e.key === '' || o.key.toLowerCase() === e.key.toLowerCase()) continue;
        out.push({
          from: e.keyFrom, to: e.keyTo, severity: 'warning', code: 'probable-duplicate', key: e.key,
          message: `Probably the same work as “${o.key}” on line ${lineOf(o.from)}: ${why}.`,
          fixes: [],
        });
      }
    };
    locals.forEach((l, i) => {
      for (const [id, why] of [[l.doi ? `doi:${l.doi}` : '', 'the same DOI'], [l.titleYear ? `ty:${l.titleYear}` : '', 'the same title and year']] as const) {
        if (!id) continue;
        const j = firstOf.get(id);
        if (j === undefined) firstOf.set(id, i);
        else {
          pair(j, i, why);
          break;
        }
      }
    });
    out.sort((a, b) => a.from - b.from || a.to - b.to);
    return out;
  }
}

/** Check a file once (no cache kept). */
export function checkBib(text: string, scan: BibScan, options: BibCheckOptions = {}): BibProblem[] {
  return new BibChecker().check(text, scan, options);
}

