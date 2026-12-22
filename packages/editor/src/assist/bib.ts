/**
 * Bibliographies for citation completion (docs/09 §7, "Assistance"): a `.bib` parser, a packed
 * index made from its entries, and the search over that index.
 *
 * The parse runs off the interface thread (main's worker, `packages/app/src/main/assist/`); what
 * crosses to the window is one `PackedBib`: two strings and two offset tables, which structured
 * clone copies as blocks, not as tens of thousands of small objects. The window searches the
 * packed strings directly: a query is a few `indexOf` calls over the search string, and an
 * entry's fields are cut out of the display string only for the rows shown. Pure: no Node, no
 * DOM, no CodeMirror.
 */

export interface BibEntry {
  key: string;
  type: string;
  /** Authors' names as written in the file (TeX and all), or the editors' when there are no authors. */
  names: string[];
  year: string;
  title: string;
  /** The names are the editors' (the entry gives no authors). */
  editors?: boolean;
  /** Where it appeared: the journal, or the book or proceedings it is part of. */
  container?: string;
  /** Volume and number, pages, and the publisher, school or institution: "12(3), 45–67, MIT Press". */
  details?: string;
}

/** A parsed bibliography, packed for the window. */
export interface PackedBib {
  /**
   * Per entry `key \x01 authors \x01 year \x01 title \x01 names \x01 type \x01 container \x01
   * details`, one after another (the last four for the bibliography panel: `detailsOf`).
   */
  display: string;
  /** Per entry ` words… `: lower case, accents taken off, key parts, every name, year, title. */
  search: string;
  /** Where each entry starts in `display` and in `search`; one more element than entries. */
  dStarts: Int32Array;
  sStarts: Int32Array;
  count: number;
  /** The `@string` names the file defines, lower case (the `.bib` checks: an abbreviation defined in another bibliography). */
  macros?: string[];
}

export interface BibRow {
  key: string;
  authors: string;
  year: string;
  title: string;
  /** Index in its bibliography (file order). */
  index: number;
}

// ---------------------------------------------------------------- TeX in field values

const ACCENTS: Record<string, string> = { '"': '̈', "'": '́', '`': '̀', '^': '̂', '~': '̃', '=': '̄', '.': '̇', u: '̆', v: '̌', H: '̋', c: '̧', k: '̨', r: '̊', d: '̣', b: '̱' };
const SYMBOLS: Record<string, string> = { ss: 'ß', o: 'ø', O: 'Ø', ae: 'æ', AE: 'Æ', oe: 'œ', OE: 'Œ', aa: 'å', AA: 'Å', l: 'ł', L: 'Ł', i: 'ı', j: 'ȷ', '&': '&', '%': '%', $: '$', '#': '#', _: '_', textendash: '–', textemdash: '—', TeX: 'TeX', LaTeX: 'LaTeX' };

/** A field value as a person reads it: accents made characters, braces and commands taken off. */
export function cleanTeX(raw: string): string {
  let s = raw;
  if (/[\\{}~$]/.test(s)) {
    // \"{o}, {\"o}, \"o, \c{c}, \v s
    s = s.replace(/\\([`'^"~=.])\s*(?:\{\s*\\?([A-Za-z])\s*\}|\\?([A-Za-z]))/g, (_m, a: string, b?: string, c?: string) => ((b ?? c ?? '') + ACCENTS[a]!).normalize('NFC'));
    s = s.replace(/\\([uvHckrdb])\s*(?:\{\s*\\?([A-Za-z])\s*\}|\s+\\?([A-Za-z]))/g, (_m, a: string, b?: string, c?: string) => ((b ?? c ?? '') + ACCENTS[a]!).normalize('NFC'));
    s = s.replace(/\\(ss|o|O|ae|AE|oe|OE|aa|AA|l|L|i|j|textendash|textemdash|TeX|LaTeX)(?![A-Za-z])\s*(\{\})?|\\([&%$#_])/g, (_m, a?: string, _b?: string, c?: string) => SYMBOLS[a ?? c ?? ''] ?? '');
    s = s.replace(/\\[A-Za-z@]+\*?\s*/g, '').replace(/\\(.)/g, '$1');
    s = s.replace(/[{}$]/g, '').replace(/~/g, ' ');
  }
  return s.replace(/---/g, '—').replace(/--/g, '–').replace(/\s+/g, ' ').trim();
}

/** Lower case, accents taken off: what a query and the index are compared in. */
export function fold(s: string): string {
  return s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
}

/** The names of an `author` field: split at `and` outside braces. */
export function splitNames(raw: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let from = 0;
  for (let i = 0; i < raw.length; i++) {
    const c = raw.charCodeAt(i);
    if (c === 123) depth++;
    else if (c === 125) depth--;
    else if (depth === 0 && (c === 32 || c === 9 || c === 10 || c === 13)) {
      const m = /^\s+and\s+/i.exec(raw.slice(i, i + 12));
      if (m) {
        out.push(raw.slice(from, i));
        i += m[0].length - 1;
        from = i + 1;
      }
    }
  }
  out.push(raw.slice(from));
  return out.map((n) => n.trim()).filter((n) => n.length > 0);
}

/** The family name of a name as BibTeX writes it ("Last, First", "First Last", "{Corporate Body}"). */
export function familyName(raw: string): string {
  const t = raw.trim();
  if (/^\{[^{}]*\}$/.test(t)) return cleanTeX(t);
  if (t.toLowerCase() === 'others') return 'others';
  let depth = 0;
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (c === '{') depth++;
    else if (c === '}') depth--;
    else if (c === ',' && depth === 0) return cleanTeX(t.slice(0, i));
  }
  // First von Last: the last word outside braces (a braced group is one word)
  const words: string[] = [];
  depth = 0;
  let w = '';
  for (const c of t) {
    if (c === '{') depth++;
    if (c === '}') depth--;
    if (/\s/.test(c) && depth === 0) {
      if (w) words.push(w);
      w = '';
    } else w += c;
  }
  if (w) words.push(w);
  return cleanTeX(words[words.length - 1] ?? t);
}

/** "Smith", "Smith & Jones", "Smith, Jones & Lee", "Smith et al." */
export function authorsLine(names: readonly string[]): string {
  const fam = names.map(familyName);
  const others = fam.includes('others');
  const real = fam.filter((f) => f !== 'others');
  if (real.length === 0) return '';
  if (real.length > 3 || (others && real.length >= 1)) return `${real[0]} et al.`;
  if (real.length === 1) return real[0]!;
  return `${real.slice(0, -1).join(', ')} & ${real[real.length - 1]}`;
}

/** A name as a person reads it, given names first: "von Neumann, John" → "John von Neumann". */
export function readableName(raw: string): string {
  const t = raw.trim();
  if (/^\{[^{}]*\}$/.test(t)) return cleanTeX(t);
  const parts: string[] = [];
  let depth = 0;
  let from = 0;
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (c === '{') depth++;
    else if (c === '}') depth--;
    else if (c === ',' && depth === 0) {
      parts.push(t.slice(from, i).trim());
      from = i + 1;
    }
  }
  parts.push(t.slice(from).trim());
  // "Last, First", "von Last, Jr, First"
  const name = parts.length === 1 ? t : parts.length === 2 ? `${parts[1]} ${parts[0]}` : `${parts[2]} ${parts[0]}, ${parts[1]}`;
  return cleanTeX(name);
}

const NAMES_SHOWN = 8;

/** Every name, given names first: "Kurt Gödel, John von Neumann and The Vienna Circle"; past eight, "et al.". */
export function namesLine(names: readonly string[]): string {
  const real = names.filter((n) => n.trim().toLowerCase() !== 'others').map(readableName);
  if (real.length === 0) return '';
  if (real.length > NAMES_SHOWN || real.length < names.length) return `${real.slice(0, NAMES_SHOWN).join(', ')} et al.`;
  if (real.length === 1) return real[0]!;
  return `${real.slice(0, -1).join(', ')} and ${real[real.length - 1]}`;
}

// ---------------------------------------------------------------- the parser

const MONTHS: Record<string, string> = { jan: 'January', feb: 'February', mar: 'March', apr: 'April', may: 'May', jun: 'June', jul: 'July', aug: 'August', sep: 'September', oct: 'October', nov: 'November', dec: 'December' };
const WANTED = new Set(['author', 'editor', 'year', 'date', 'title', 'journal', 'journaltitle', 'booktitle', 'volume', 'number', 'pages', 'publisher', 'school', 'institution']);

/** Skip a braced group starting at `i` (at `{`); the index after its `}`, or -1. */
function skipBraces(text: string, i: number): number {
  let depth = 0;
  for (let k = i; k < text.length; k++) {
    const c = text.charCodeAt(k);
    if (c === 123) depth++;
    else if (c === 125 && --depth === 0) return k + 1;
  }
  return -1;
}

function isSpace(c: number): boolean {
  return c === 32 || c === 9 || c === 10 || c === 13;
}

function isNameChar(c: number): boolean {
  // anything BibTeX allows in a field or type name, roughly: not blank, not = , { } ( ) " # %
  return c > 32 && c !== 61 && c !== 44 && c !== 123 && c !== 125 && c !== 40 && c !== 41 && c !== 34 && c !== 35 && c !== 37;
}

/**
 * Parse a `.bib` file: entries with their key, type, names, year and title. `@string` macros are
 * expanded, `@comment` and `@preamble` skipped; a malformed entry is dropped and reading resumes
 * at the next `@`. Fast enough for tens of megabytes (one pass, `indexOf` between entries).
 */
export function parseBib(text: string): BibEntry[] {
  const out: BibEntry[] = [];
  const strings = new Map<string, string>(Object.entries(MONTHS));
  const n = text.length;
  let i = 0;
  while (i < n) {
    const at = text.indexOf('@', i);
    if (at < 0) break;
    let k = at + 1;
    while (k < n && isSpace(text.charCodeAt(k))) k++;
    const t0 = k;
    while (k < n && isNameChar(text.charCodeAt(k))) k++;
    const type = text.slice(t0, k).toLowerCase();
    while (k < n && isSpace(text.charCodeAt(k))) k++;
    const open = text[k];
    if (type === '' || (open !== '{' && open !== '(')) {
      i = at + 1;
      continue;
    }
    const close = open === '{' ? 125 : 41;
    if (type === 'comment' || type === 'preamble') {
      const e = open === '{' ? skipBraces(text, k) : text.indexOf(')', k);
      i = e < 0 ? at + 1 : e;
      continue;
    }
    k++;
    let key = '';
    if (type !== 'string') {
      while (k < n && isSpace(text.charCodeAt(k))) k++;
      const k0 = k;
      while (k < n && text.charCodeAt(k) !== 44 && text.charCodeAt(k) !== close && !isSpace(text.charCodeAt(k))) k++;
      key = text.slice(k0, k);
      while (k < n && isSpace(text.charCodeAt(k))) k++;
    }
    const fields = new Map<string, string>();
    let ok = true;
    // fields: name = value (# value)*, separated by commas
    for (;;) {
      while (k < n && (isSpace(text.charCodeAt(k)) || text.charCodeAt(k) === 44)) k++;
      if (k >= n) {
        ok = false;
        break;
      }
      if (text.charCodeAt(k) === close) {
        k++;
        break;
      }
      const f0 = k;
      while (k < n && isNameChar(text.charCodeAt(k))) k++;
      const name = text.slice(f0, k).toLowerCase();
      while (k < n && isSpace(text.charCodeAt(k))) k++;
      if (name === '' || text.charCodeAt(k) !== 61) {
        ok = false;
        break;
      }
      k++;
      let value = '';
      const keep = type === 'string' || WANTED.has(name);
      for (;;) {
        while (k < n && isSpace(text.charCodeAt(k))) k++;
        const c = text.charCodeAt(k);
        if (c === 123) {
          const e = skipBraces(text, k);
          if (e < 0) {
            ok = false;
            break;
          }
          if (keep) value += text.slice(k + 1, e - 1);
          k = e;
        } else if (c === 34) {
          // "…", braces inside balanced
          let depth = 0;
          let e = k + 1;
          for (; e < n; e++) {
            const d = text.charCodeAt(e);
            if (d === 123) depth++;
            else if (d === 125) depth--;
            else if (d === 34 && depth === 0) break;
          }
          if (e >= n) {
            ok = false;
            break;
          }
          if (keep) value += text.slice(k + 1, e);
          k = e + 1;
        } else {
          const w0 = k;
          while (k < n && isNameChar(text.charCodeAt(k))) k++;
          if (k === w0) {
            ok = false;
            break;
          }
          const word = text.slice(w0, k);
          if (keep) value += /^\d+$/.test(word) ? word : (strings.get(word.toLowerCase()) ?? word);
        }
        while (k < n && isSpace(text.charCodeAt(k))) k++;
        if (text.charCodeAt(k) === 35) {
          k++;
          continue;
        }
        break;
      }
      if (!ok) break;
      if (type === 'string') strings.set(name, value);
      else if (keep && !fields.has(name)) fields.set(name, value);
    }
    if (!ok) {
      // resume at the next @ that begins a line, past this one
      const nl = text.indexOf('\n@', at + 1);
      i = nl < 0 ? n : nl + 1;
      continue;
    }
    i = k;
    if (type === 'string' || key === '') continue;
    const yearRaw = fields.get('year') ?? fields.get('date') ?? '';
    const year = /\d{4}/.exec(yearRaw)?.[0] ?? cleanTeX(yearRaw);
    const author = fields.get('author');
    const names = splitNames(author ?? fields.get('editor') ?? '');
    const field = (name: string): string => {
      const v = fields.get(name);
      return v === undefined ? '' : cleanTeX(v);
    };
    const container = field('journal') || field('journaltitle') || field('booktitle');
    const volume = field('volume');
    const number = field('number');
    const issue = volume ? (number ? `${volume}(${number})` : volume) : number ? `no. ${number}` : '';
    const details = [issue, field('pages'), field('publisher') || field('school') || field('institution')].filter(Boolean).join(', ');
    out.push({
      key,
      type,
      names,
      year,
      title: cleanTeX(fields.get('title') ?? ''),
      ...(author === undefined && names.length > 0 ? { editors: true } : {}),
      ...(container ? { container } : {}),
      ...(details ? { details } : {}),
    });
  }
  return out;
}

// ---------------------------------------------------------------- the packed index

/** The words of a key for searching: `smith2001evolution` → smith2001evolution smith 2001 evolution. */
function keyWords(key: string): string[] {
  const parts = key.split(/[^A-Za-z0-9]+|(?<=[A-Za-z])(?=\d)|(?<=\d)(?=[A-Za-z])/).filter(Boolean);
  return [key, ...parts];
}

/** Folded words, each once, in their order. */
function words(s: string): string[] {
  return [...new Set(fold(s).split(/[^\p{L}\p{N}]+/u).filter(Boolean))];
}

/**
 * Pack entries for the window. An entry's search row is ` key words \x02 name words \x03 year
 * title words ` (folded, each word once), so a hit's place in its row says what it matched.
 */
export function packBib(entries: readonly BibEntry[]): PackedBib {
  const display: string[] = [];
  const search: string[] = [];
  const dStarts = new Int32Array(entries.length + 1);
  const sStarts = new Int32Array(entries.length + 1);
  let d = 0;
  let s = 0;
  entries.forEach((e, i) => {
    const names = namesLine(e.names) + (e.editors ? (e.names.length > 1 ? ' (eds.)' : ' (ed.)') : '');
    const dRow = `${e.key}\x01${authorsLine(e.names)}\x01${e.year}\x01${e.title}\x01${names}\x01${e.type}\x01${e.container ?? ''}\x01${e.details ?? ''}`;
    const kw = [...new Set(keyWords(e.key).map(fold))];
    const nw = words(e.names.map(cleanTeX).join(' '));
    const tw = words(`${e.year} ${e.title}`);
    const sRow = ` ${kw.join(' ')} \x02 ${nw.join(' ')} \x03 ${tw.join(' ')} `;
    dStarts[i] = d;
    sStarts[i] = s;
    display.push(dRow);
    search.push(sRow);
    d += dRow.length;
    s += sRow.length;
  });
  dStarts[entries.length] = d;
  sStarts[entries.length] = s;
  return { display: display.join(''), search: search.join(''), dStarts, sStarts, count: entries.length };
}

/** An entry of a packed bibliography, cut out of its display string. */
export function rowOf(p: PackedBib, index: number): BibRow {
  const [key = '', authors = '', year = '', title = ''] = p.display.slice(p.dStarts[index]!, p.dStarts[index + 1]!).split('\x01');
  return { key, authors, year, title, index };
}

/** What the bibliography panel shows of an entry beyond its row: every name, the type, where it appeared. */
export interface BibDetails {
  /** "Kurt Gödel and John von Neumann", with " (ed.)" or " (eds.)" for editors. */
  names: string;
  /** The entry type in lower case: article, book, incollection… */
  type: string;
  container: string;
  details: string;
}

export function detailsOf(p: PackedBib, index: number): BibDetails {
  const [, , , , names = '', type = '', container = '', details = ''] = p.display.slice(p.dStarts[index]!, p.dStarts[index + 1]!).split('\x01');
  return { names, type, container, details };
}

/** An entry's search row: its folded key, name, year and title words (what citation completion matches). */
export function searchRowOf(p: PackedBib, index: number): string {
  return p.search.slice(p.sStarts[index]!, p.sStarts[index + 1]!);
}

function entryAt(starts: Int32Array, count: number, pos: number): number {
  let lo = 0;
  let hi = count - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (starts[mid]! <= pos) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

export interface BibHit {
  bib: PackedBib;
  index: number;
  /** Higher first: the key begins with the query, then a key word does, then a name, then the title or year. */
  score: number;
}

/** The words of a query, folded; the longest first (it is the one scanned for). */
export function queryWords(query: string): string[] {
  return words(query).sort((a, b) => b.length - a.length);
}

export interface SearchState {
  /** Next bibliography and position in its search string. */
  bib: number;
  from: number;
  hits: BibHit[];
  done: boolean;
}

/**
 * Advance a search by at most `budget` characters of search string; `searchBib` runs it to the
 * end, the completion source in slices between which the window can take a keystroke. Every word
 * of the query must begin a word of the entry (key, any author's or editor's name, year, title).
 */
export function searchStep(bibs: readonly PackedBib[], query: string, st: SearchState, budget = Infinity, cap = 2000): SearchState {
  const qw = queryWords(query);
  if (qw.length === 0) {
    for (const bib of bibs) for (let i = 0; i < bib.count && st.hits.length < cap; i++) st.hits.push({ bib, index: i, score: 0 });
    st.done = true;
    return st;
  }
  const needle = ' ' + qw[0]!;
  const others = qw.slice(1).map((w) => ' ' + w);
  const whole = ' ' + fold(query).trim();
  let spent = 0;
  while (st.bib < bibs.length) {
    const bib = bibs[st.bib]!;
    const hay = bib.search;
    for (;;) {
      const at = hay.indexOf(needle, st.from);
      if (at < 0 || st.hits.length >= cap) {
        spent += hay.length - st.from;
        st.bib++;
        st.from = 0;
        break;
      }
      const index = entryAt(bib.sStarts, bib.count, at);
      const start = bib.sStarts[index]!;
      const end = bib.sStarts[index + 1]!;
      spent += end - st.from;
      st.from = end; // one hit per entry
      const row = others.length > 0 ? hay.slice(start, end) : '';
      if (others.every((w) => row.includes(w))) {
        const names = hay.indexOf('\x02', start);
        const rest = hay.indexOf('\x03', names);
        const score = hay.startsWith(whole, start) ? 4 : at < names ? 3 : at < rest ? 2 : 1;
        st.hits.push({ bib, index, score });
      }
      if (spent >= budget) return st;
    }
    if (spent >= budget && st.bib < bibs.length) return st;
  }
  st.done = true;
  return st;
}

/** The best `limit` hits of a finished search: by score, then in file order. */
export function bestHits(st: SearchState, limit = 100): BibHit[] {
  return [...st.hits].sort((a, b) => b.score - a.score).slice(0, limit);
}

/** Search to the end at once (tests, small bibliographies). */
export function searchBib(bibs: readonly PackedBib[], query: string, limit = 100): BibHit[] {
  return bestHits(searchStep(bibs, query, { bib: 0, from: 0, hits: [], done: false }), limit);
}
