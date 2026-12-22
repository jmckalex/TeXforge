/**
 * Entries fetched by DOI or arXiv ID, the pure part (docs/09 §7, "Bibliography files"; the app's
 * Insert → References → Add Entry from DOI or arXiv…, whose request is main's): the ID read from
 * whatever was pasted (a DOI, a doi.org or publisher address, an arXiv ID old or new, an arXiv
 * address), the address asked, the answer read into a tidy entry (Crossref's or DataCite's BibTeX,
 * arXiv's Atom), the IDs an entry already in a file stands for (duplicates), and the entry written
 * in the file's own layout with a key of the file's kind. No DOM, no Node, no network.
 *
 * Cleaning: the key and the layout are the file's (`makeKey`, `detectLayout` + `formatEntry`);
 * HTML in a value becomes TeX (`<i>` → `\textit`, `<sub>` → `\textsubscript`, other tags
 * dropped) and its entities characters (`&amp;` → `\&`); `month` is BibTeX's macro (`jan`); a
 * `url` that only repeats the DOI is left out, as are `issn`, `keywords`, `abstract` and
 * `copyright`; a page range's dash is `--`; Unicode is kept as given.
 */

import { makeKey, type KeyPatterns } from './key.ts';
import { DEFAULT_FIELD_ORDER, detectLayout, entrySeparator, formatEntry, type BibLayout, type FormatField } from './layout.ts';
import { entryAt, fieldText, scanBib, stringMacros, type BibEntry, type BibScan } from './scan.ts';

// ---------------------------------------------------------------- the ID

/** A DOI as given (no `doi:` or address), or an arXiv ID (`2101.01234`, `hep-th/9901001`) and its version (`v2`, or ''). */
export type WorkId = { kind: 'doi'; doi: string } | { kind: 'arxiv'; id: string; version: string };

/** Longer input is not looked at. */
const MAX_INPUT = 2000;
/** A DOI: `10.`, the registrant's digits, `/`, then anything printable. */
const DOI_IN_TEXT = /\b10\.\d{4,9}\/[^\s"<>]+/;
const ARXIV_NEW = /^(\d{2})(\d{2})\.(\d{4,5})(v\d+)?$/;
const ARXIV_OLD = /^([a-z]+(?:-[a-z]+)?)(?:\.[a-z-]+)?\/(\d{2})(\d{2})(\d{3})(v\d+)?$/i;
/** Address endings after a DOI that are not part of it (`…/abstract`, `….pdf`). */
const URL_TAIL = /(?:\/(?:abstract|full|fulltext|full-text|pdf|epdf|pdfdirect|epub|html|summary|meta|references|citedby|figures|issuetoc|suppl_file))+$|\.pdf$/i;

/** An arXiv ID, new style (`2101.01234v2`) or old (`hep-th/9901001`, `math.GT/0309136` → `math/0309136`), or null. */
function arxivId(s: string): WorkId | null {
  const n = ARXIV_NEW.exec(s);
  if (n) {
    const yymm = Number(n[1]! + n[2]!);
    const month = Number(n[2]);
    // four digits after the dot until 2014, five from 2015
    if (month < 1 || month > 12 || yymm < 704 || (n[3]!.length === 5) !== yymm >= 1501) return null;
    return { kind: 'arxiv', id: `${n[1]}${n[2]}.${n[3]}`, version: n[4] ?? '' };
  }
  const o = ARXIV_OLD.exec(s);
  if (o) {
    const month = Number(o[3]);
    if (month < 1 || month > 12) return null;
    return { kind: 'arxiv', id: `${o[1]!.toLowerCase()}/${o[2]}${o[3]}${o[4]}`, version: o[5] ?? '' };
  }
  return null;
}

/** `%2F` and the like decoded, when the text came from an address; left alone if it does not decode. */
function decoded(s: string): string {
  if (!/%[0-9a-f]{2}/i.test(s)) return s;
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

/** Trailing punctuation that is the sentence's, not the DOI's: `.`, `,`, `;`, and a `)` or `]` with no partner. */
function trimDoi(doi: string): string {
  let d = doi;
  for (;;) {
    const before = d;
    d = d.replace(/[.,;:'"’”]+$/, '');
    for (const [open, close] of [['(', ')'], ['[', ']']] as const) {
      if (d.endsWith(close) && d.split(open).length < d.split(close).length) d = d.slice(0, -1);
    }
    if (d === before) return d;
  }
}

/**
 * What was pasted, read as a DOI or an arXiv ID: `10.1073/pnas.36.1.48`, `doi:…`,
 * `https://doi.org/…`, `https://dx.doi.org/…`, a publisher's address with a DOI in it, a
 * reference with its DOI; `2101.01234`, `2101.01234v2`, `arXiv:…`, `hep-th/9901001`,
 * `https://arxiv.org/abs/…` and `/pdf/…`; arXiv's own DOIs (`10.48550/arXiv.2101.01234`) as arXiv
 * IDs. Null when it is neither.
 */
export function parseWorkId(input: string): WorkId | null {
  let s = input.trim();
  if (s === '' || s.length > MAX_INPUT) return null;
  s = s.replace(/^[<"'“‘]+|[>"'”’]+$/g, '').trim();
  const address = /^[a-z][a-z0-9+.-]*:\/\//i.test(s) || (!/^10\./.test(s) && /^(?:www\.|dx\.)?[a-z0-9-]+(?:\.[a-z0-9-]+)+\//i.test(s));
  // an arXiv address: /abs/, /pdf/, /html/, /format/
  const ax = /(?:^|[/.])arxiv\.org\/(?:abs|pdf|html|format)\/([^?#\s]+)/i.exec(s);
  if (ax) return arxivId(decoded(ax[1]!).replace(/\.pdf$/i, '').replace(/\/+$/, ''));
  // arXiv: prefix, anywhere ("arXiv:2101.01234", "arXiv preprint arXiv:hep-th/9901001")
  const pre = /\barxiv:\s*([a-z-]+(?:\.[a-z-]+)?\/\d{7}(?:v\d+)?|\d{4}\.\d{4,5}(?:v\d+)?)/i.exec(s);
  // a DOI, anywhere
  const d = DOI_IN_TEXT.exec(address ? decoded(s) : s);
  if (d) {
    let doi = d[0];
    if (address) doi = doi.replace(/[?#].*$/, '').replace(URL_TAIL, '');
    doi = trimDoi(doi);
    const ar = /^10\.48550\/arxiv\.(.+)$/i.exec(doi);
    if (ar) return arxivId(ar[1]!);
    if (!pre || (pre.index ?? 0) > (d.index ?? 0)) return /^10\.\d{4,9}\/[\x21-\x7e]+$/.test(doi) ? { kind: 'doi', doi } : null;
  }
  if (pre) return arxivId(pre[1]!);
  return arxivId(s);
}

/** How the ID is shown: `10.1073/pnas.36.1.48`, `2101.01234v2`. */
export function workIdText(id: WorkId): string {
  return id.kind === 'doi' ? id.doi : id.id + id.version;
}

/** The one request for an ID: the address (the ID its only variable part) and the answer's type. */
export function lookupRequest(id: WorkId): { url: string; accept: string; host: 'doi.org' | 'arxiv.org' } {
  if (id.kind === 'doi') {
    const path = id.doi.split('/').map(encodeURIComponent).join('/');
    return { url: `https://doi.org/${path}`, accept: 'application/x-bibtex', host: 'doi.org' };
  }
  return { url: `https://export.arxiv.org/api/query?id_list=${id.id}${id.version}`, accept: 'application/atom+xml', host: 'arxiv.org' };
}

// ---------------------------------------------------------------- the answer

/** An entry read from an answer: lower-case type and field names, cleaned values, in the usual order; and what it stands for. */
export interface FetchedEntry {
  type: string;
  fields: FormatField[];
  /** Its DOI, or ''. */
  doi: string;
  /** Its arXiv ID without a version, or ''. */
  arxiv: string;
}

/** Fields left out of a fetched entry. */
const DROPPED = new Set(['issn', 'keywords', 'abstract', 'copyright']);
/** Fields whose values are addresses or identifiers: no TeX made of them. */
const VERBATIM = new Set(['url', 'doi', 'eprint', 'archiveprefix', 'primaryclass', 'isbn']);
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

/** BibTeX's month macro for `Jan`, `{jun}`, `June`, `6`; null for anything else. */
export function monthMacro(v: string): string | null {
  const t = v.trim().toLowerCase().replace(/\.$/, '');
  if (/^\d{1,2}$/.test(t)) return MONTHS[Number(t) - 1] ?? null;
  for (const m of MONTHS) if (t === m || (t.length >= 3 && MONTH_WORDS[m]!.startsWith(t))) return m;
  return null;
}

const MONTH_WORDS: Record<string, string> = {
  jan: 'january', feb: 'february', mar: 'march', apr: 'april', may: 'may', jun: 'june',
  jul: 'july', aug: 'august', sep: 'september', oct: 'october', nov: 'november', dec: 'december',
};

const ENTITIES: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0', ndash: '–', mdash: '—', hellip: '…', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', minus: '−', times: '×',
};

/** HTML's and XML's entities as characters (`&amp;` → `&`, `&#x2013;` → `–`); an unknown name is kept. */
export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]{2,8});/gi, (m, e: string) => {
    if (e[0] === '#') {
      const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return n > 0 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff) ? String.fromCodePoint(n) : m;
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

const TAG_TEX: Record<string, string> = {
  i: '\\textit', em: '\\emph', b: '\\textbf', strong: '\\textbf', sub: '\\textsubscript', sup: '\\textsuperscript', scp: '\\textsc', sc: '\\textsc', tt: '\\texttt', code: '\\texttt', u: '\\underline',
};

/**
 * HTML in a value as TeX: inline tags (`<i>n</i>` → `\textit{n}`), the line breaks and
 * indentation Crossref puts around them taken out (`in\n  <i>n</i>\n  -person` → `in \textit{n}-person`),
 * other tags (MathML, `<p>`) dropped with their text kept.
 */
export function htmlToTeX(s: string): string {
  if (!/<\/?[a-z]/i.test(s)) return s;
  let t = s
    // before an opening tag: a space, unless after an opening bracket or a hyphen
    .replace(/[ \t]*\n\s*(?=<[a-z])/gi, (_m: string, at: number, all: string) => (at === 0 || /[\s([{‘“-]/.test(all[at - 1]!) ? '' : ' '))
    // after a closing tag: nothing before punctuation, a space before a word
    .replace(/(<\/[a-z][\w:.-]*>)[ \t]*\n\s*/gi, (m: string, tag: string, at: number, all: string) => {
      const next = all[at + m.length] ?? '';
      return /[\p{L}\p{N}([{‘“]/u.test(next) ? `${tag} ` : tag;
    });
  // the innermost known tags first, until none is left
  for (let i = 0; i < 20; i++) {
    const next = t.replace(/<([a-z]+)\b[^<>]*>([^<]*)<\/\1\s*>/gi, (m, tag: string, inner: string) => {
      const cmd = TAG_TEX[tag.toLowerCase()];
      return cmd ? `${cmd}{${inner}}` : inner;
    });
    if (next === t) break;
    t = next;
  }
  return t.replace(/<\/?[a-z][\w:.-]*(?:\s[^<>]*)?\/?>/gi, '');
}

/** `&`, `%` and `#` that TeX would take as its own, escaped (an escaped one is left alone). */
function escapeSpecials(s: string): string {
  return s.replace(/(?<!\\)([&%#])/g, '\\$1');
}

/** A value from an answer, cleaned for a field of this name. */
export function cleanValue(name: string, raw: string): string {
  const n = name.toLowerCase();
  if (VERBATIM.has(n)) {
    const v = decodeEntities(raw).replace(/\s+/g, ' ').trim();
    return n === 'doi' ? v.replace(/^(?:https?:\/\/(?:dx\.)?doi\.org\/|doi:\s*)/i, '') : v;
  }
  let v = escapeSpecials(decodeEntities(htmlToTeX(raw))).replace(/\s+/g, ' ').trim();
  if (n === 'pages') v = v.replace(/\s*[–—−‐-]+\s*/g, '--');
  return v;
}

/** Fields in BibTeX's usual order (the layout reorders them as the file has them). */
function usualOrder(fields: FormatField[]): FormatField[] {
  const rank = new Map(DEFAULT_FIELD_ORDER.map((n, i) => [n, i]));
  return fields.map((f, i) => ({ f, i })).sort((a, b) => (rank.get(a.f.name) ?? 1e9) - (rank.get(b.f.name) ?? 1e9) || a.i - b.i).map((x) => x.f);
}

/** Whether a `url` only repeats the DOI. */
function urlIsDoi(url: string, doi: string): boolean {
  const m = /^https?:\/\/(?:dx\.)?doi\.org\/(.+)$/i.exec(url.trim());
  return !!m && doi !== '' && decoded(m[1]!).toLowerCase() === doi.toLowerCase();
}

/** The fetched entry's identities, as `workIdsOf` gives them for an entry in a file. */
function finish(type: string, fields: FormatField[]): FetchedEntry {
  const doi = fields.find((f) => f.name === 'doi')?.value ?? '';
  const eprint = fields.find((f) => f.name === 'eprint')?.value ?? '';
  const ax = eprint ? arxivId(eprint) : null;
  return { type, fields: usualOrder(fields), doi, arxiv: ax?.kind === 'arxiv' ? ax.id : '' };
}

/** Crossref's or DataCite's BibTeX (one entry, often on one line, with its own key) as a tidy entry; null if it has none. */
export function entryFromBibtex(text: string): FetchedEntry | null {
  const scan = scanBib(text);
  const e = scan.entries.find((x) => x.closeAt >= 0 && x.fields.length > 0);
  if (!e) return null;
  const fields: FormatField[] = [];
  for (const f of e.fields) {
    if (!f.value) continue;
    const name = f.name.toLowerCase();
    if (DROPPED.has(name) || name === '' || fields.some((x) => x.name === name)) continue;
    const raw = f.value.parts.map((p) => p.inner).join('');
    if (name === 'month') {
      const m = monthMacro(decodeEntities(raw));
      fields.push(m ? { name, value: m, raw: true } : { name, value: cleanValue(name, raw) });
      continue;
    }
    const value = cleanValue(name, raw);
    if (value !== '') fields.push({ name, value });
  }
  const doi = fields.find((f) => f.name === 'doi')?.value ?? '';
  const kept = fields.filter((f) => !(f.name === 'url' && urlIsDoi(f.value, doi)));
  return finish(e.type.toLowerCase(), kept);
}

/** An element's text inside `xml` (its first), entities decoded; '' if absent. */
function elementText(xml: string, name: string): string {
  const m = new RegExp(`<${name.replace(/[.:]/g, '\\$&')}\\b[^>]*>([\\s\\S]*?)</${name.replace(/[.:]/g, '\\$&')}\\s*>`).exec(xml);
  if (!m) return '';
  return decodeEntities(m[1]!.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')).replace(/\s+/g, ' ').trim();
}

/**
 * arXiv's Atom answer for one ID as an entry: `@misc` with the authors as arXiv gives them, the
 * title, the year of the first version, `eprint`, `archiveprefix`, `primaryclass`, and the
 * published version's `doi` and journal reference (in `note`: it is free text, not a journal's
 * name) when the record has them. `none` when arXiv has no such paper; null when the answer is
 * not arXiv's feed.
 */
export function entryFromArxiv(xml: string): { found: FetchedEntry } | 'none' | null {
  if (!/<feed\b/.test(xml)) return null;
  const prefix = /xmlns:([A-Za-z_][\w.-]*)\s*=\s*["']http:\/\/arxiv\.org\/schemas\/atom["']/.exec(xml)?.[1] ?? 'arxiv';
  const entry = /<entry\b[^>]*>([\s\S]*?)<\/entry\s*>/.exec(xml)?.[1];
  if (entry === undefined) return 'none';
  const idText = elementText(entry, 'id');
  const title = elementText(entry, 'title');
  if (/\/api\/errors/.test(idText) || title === 'Error') return 'none';
  const abs = /arxiv\.org\/abs\/(.+?)(v\d+)?$/i.exec(idText);
  const id = abs ? arxivId(abs[1]!) : null;
  if (!id || id.kind !== 'arxiv' || title === '') return null;
  const authors = [...entry.matchAll(/<author\b[^>]*>([\s\S]*?)<\/author\s*>/g)].map((m) => elementText(m[1]!, 'name')).filter(Boolean);
  const year = /^(\d{4})-/.exec(elementText(entry, 'published'))?.[1] ?? '';
  const attr = (el: string): string => new RegExp(`<${el}\\b[^>]*\\bterm\\s*=\\s*"([^"]*)"`).exec(entry)?.[1] ?? '';
  const primary = attr(`${prefix}:primary_category`) || attr('category');
  const doi = elementText(entry, `${prefix}:doi`);
  const journal = elementText(entry, `${prefix}:journal_ref`);
  const fields: FormatField[] = [];
  const add = (name: string, raw: string): void => {
    const value = cleanValue(name, raw);
    if (value) fields.push({ name, value });
  };
  add('author', authors.join(' and '));
  // arXiv's text is already characters: only TeX's specials need escaping
  fields.push({ name: 'title', value: escapeSpecials(title) });
  add('year', year);
  add('eprint', id.id);
  add('archiveprefix', 'arXiv');
  add('primaryclass', primary);
  add('doi', doi);
  if (journal) fields.push({ name: 'note', value: escapeSpecials(journal) });
  return { found: finish('misc', fields) };
}

// ---------------------------------------------------------------- duplicates

/** An ID as compared: `doi:` and the DOI in lower case, or `arxiv:` and the ID without its version. */
export function idKey(id: WorkId): string {
  return id.kind === 'doi' ? `doi:${id.doi.toLowerCase()}` : `arxiv:${id.id.toLowerCase()}`;
}

/** What a fetched entry stands for: its DOI, its arXiv ID, and arXiv's own DOI for that ID. */
export function fetchedIds(f: Pick<FetchedEntry, 'doi' | 'arxiv'>): Set<string> {
  const out = new Set<string>();
  if (f.doi) {
    const id = parseWorkId(f.doi);
    if (id) out.add(idKey(id));
  }
  if (f.arxiv) out.add(`arxiv:${f.arxiv.toLowerCase()}`);
  return out;
}

/**
 * What an entry in a file stands for: its `doi`, a DOI or arXiv address in `url`, its `eprint`
 * when that is an arXiv ID, and `arXiv:…` written in `journal`, `note` or `howpublished` (Google
 * Scholar's "arXiv preprint arXiv:…").
 */
export function workIdsOf(entry: Pick<BibEntry, 'fields'>, macros?: ReadonlyMap<string, string>): Set<string> {
  const out = new Set<string>();
  const take = (s: string): void => {
    const id = s ? parseWorkId(s) : null;
    if (id) out.add(idKey(id));
  };
  take(fieldText(entry, 'doi', macros));
  const url = fieldText(entry, 'url', macros);
  if (/doi\.org\/|arxiv\.org\//i.test(url)) take(url);
  const eprint = fieldText(entry, 'eprint', macros).trim();
  const archive = (fieldText(entry, 'archiveprefix', macros) || fieldText(entry, 'eprinttype', macros)).trim();
  if (eprint && (archive === '' || /^arxiv$/i.test(archive))) {
    const a = arxivId(eprint.replace(/^arxiv:\s*/i, ''));
    if (a) out.add(idKey(a));
  }
  for (const f of ['journal', 'note', 'howpublished']) {
    const t = fieldText(entry, f, macros);
    if (/arxiv:/i.test(t)) take(t);
  }
  return out;
}

/** The first entry of a scanned file that stands for one of `ids`, or null. */
export function findDuplicate(scan: BibScan, ids: ReadonlySet<string>): BibEntry | null {
  if (ids.size === 0) return null;
  const macros = stringMacros(scan);
  for (const e of scan.entries) for (const k of workIdsOf(e, macros)) if (ids.has(k)) return e;
  return null;
}

// ---------------------------------------------------------------- writing it

/** The fields `makeKey` reads, from a fetched entry. */
export function fetchedKeyFields(f: Pick<FetchedEntry, 'fields'>): { author?: string; editor?: string; year?: string; date?: string; title?: string } {
  const v = (n: string): string | undefined => f.fields.find((x) => x.name === n)?.value;
  return { author: v('author'), editor: v('editor'), year: v('year'), date: v('date'), title: v('title') };
}

/** A fetched entry written for a file: its key (the user's `patterns`, clear of `taken` and the file's own keys), the layout and the entry's text. */
export function entryForFile(f: FetchedEntry, fileText: string, taken: Iterable<string> = [], patterns?: KeyPatterns): { key: string; layout: BibLayout; text: string } {
  const scan = scanBib(fileText);
  const layout = detectLayout(fileText, scan);
  const all = new Set<string>(taken);
  for (const e of scan.entries) if (e.key) all.add(e.key);
  const key = makeKey(fetchedKeyFields(f), all, patterns);
  return { key, layout, text: formatEntry({ type: f.type, key, fields: f.fields }, layout, { sort: true }) };
}

/**
 * Where an entry goes in a file and what is inserted: after the entry holding `at` (the cursor),
 * or after the file's last text when `at` is null or between entries; the layout's empty lines
 * before it, and a final line end if the file had none. `entryFrom` is where the entry starts in
 * the file afterwards.
 */
export function insertionFor(fileText: string, at: number | null, entryText: string, layout: BibLayout): { from: number; insert: string; entryFrom: number } {
  const sep = entrySeparator(layout);
  const holder = at === null ? null : entryAt(scanBib(fileText), at);
  if (holder && holder.closeAt >= 0) return { from: holder.to, insert: sep + entryText, entryFrom: holder.to + sep.length };
  const end = fileText.replace(/\s+$/, '').length;
  const lead = end > 0 ? sep : '';
  const tail = end === fileText.length ? layout.eol : '';
  return { from: end, insert: lead + entryText + tail, entryFrom: end + lead.length };
}
