/**
 * A `.bib` file of only the entries a document cites (Project → Extract Cited References…,
 * docs/11 §5f): each entry copied as it is written in the document's `.bib` files (its layout,
 * its field order, its comments inside), with the entries it needs (`crossref`, biblatex's
 * `xref`, `xdata`, `related`, a set's `entryset`), the `@string` definitions they use and every
 * `@preamble`, in the order they come in the files (BibTeX wants a cross-referenced entry after
 * the entries that name it, and a string defined before it is used: both hold of a subsequence).
 *
 * The scanner follows BibTeX's grammar (bibtex.web §223 on): `@type{key, field = value, …}` or
 * with parentheses, values `{…}`, `"…"`, numbers and string names joined by `#`; text outside
 * entries is a comment, `@comment` is skipped. Keys and string names are matched without regard
 * to case, as BibTeX does, and the first entry of a key wins. Text is a byte string (one
 * character per byte), so whatever the files' encoding, the bytes are copied unchanged.
 */

export interface BibItem {
  kind: 'entry' | 'string' | 'preamble';
  /** The entry type, lower case (`article`, `string`, `preamble`). */
  type: string;
  /** The entry's key, or the string's name, as written ('' for a preamble). */
  key: string;
  /** Where it is in the text: from its `@` to its closing delimiter, inclusive. */
  start: number;
  end: number;
  /** Fields by lower-case name: the text of their quoted or braced parts, and the string names used. */
  fields: Map<string, { literal: string; macros: string[] }>;
  /** Every string name used, lower case (all fields; a string's or preamble's value). */
  macros: string[];
}

export interface BibProblem {
  at: number;
  message: string;
}

const WS = /\s/;
/** BibTeX's identifier characters: anything printable but these (bibtex.web §31 `id_class`). */
const NOT_ID = new Set([...'"#%\'(),={}']);
const isId = (c: string | undefined): c is string => c !== undefined && !WS.test(c) && !NOT_ID.has(c);

/** Read the items of a `.bib` text. */
export function scanBib(text: string): { items: BibItem[]; problems: BibProblem[] } {
  const items: BibItem[] = [];
  const problems: BibProblem[] = [];
  let i = 0;
  const ws = (): void => {
    while (i < text.length && WS.test(text[i]!)) i++;
  };
  const ident = (): string => {
    const from = i;
    while (isId(text[i])) i++;
    return text.slice(from, i);
  };
  class Bad extends Error {}
  const fail = (message: string): never => {
    throw new Bad(message);
  };
  /** A braced group from `i` (at `{`): its inside. */
  const braced = (): string => {
    const from = i;
    let depth = 0;
    for (; i < text.length; i++) {
      if (text[i] === '{') depth++;
      else if (text[i] === '}' && --depth === 0) {
        i++;
        return text.slice(from + 1, i - 1);
      }
    }
    return fail('a brace is not closed');
  };
  /** A value: parts joined by `#`. */
  const value = (close: string): { literal: string; macros: string[] } => {
    let literal = '';
    const macros: string[] = [];
    for (;;) {
      ws();
      const c = text[i];
      if (c === '{') literal += braced();
      else if (c === '"') {
        const from = ++i;
        let depth = 0;
        for (; ; i++) {
          if (i >= text.length) fail('a quote is not closed');
          if (text[i] === '{') depth++;
          else if (text[i] === '}') depth--;
          else if (text[i] === '"' && depth === 0) break;
        }
        literal += text.slice(from, i++);
      } else if (c !== undefined && /[0-9]/.test(c)) {
        const from = i;
        while (/[0-9]/.test(text[i] ?? '')) i++;
        literal += text.slice(from, i);
      } else if (isId(c)) macros.push(ident().toLowerCase());
      else fail(c === close ? 'a field has no value' : `unexpected ${c === undefined ? 'end of file' : `“${c}”`} in a value`);
      ws();
      if (text[i] !== '#') return { literal, macros };
      i++;
    }
  };
  for (;;) {
    const at = text.indexOf('@', i);
    if (at < 0) break;
    i = at + 1;
    try {
      ws();
      const type = ident().toLowerCase();
      if (!type) continue;
      ws();
      const open = text[i];
      if (type === 'comment') {
        // biber reads @comment{…} as a group; BibTeX skips the word: both skip a group after it
        if (open === '{') braced();
        else if (open === '(') {
          const close = text.indexOf(')', i);
          i = close < 0 ? text.length : close + 1;
        }
        continue;
      }
      if (open !== '{' && open !== '(') fail(`“@${type}” is not followed by “{” or “(”`);
      const close = open === '{' ? '}' : ')';
      i++;
      const fields = new Map<string, { literal: string; macros: string[] }>();
      const macros: string[] = [];
      let kind: BibItem['kind'] = 'entry';
      let key = '';
      if (type === 'preamble') {
        kind = 'preamble';
        macros.push(...value(close).macros);
      } else if (type === 'string') {
        kind = 'string';
        ws();
        key = ident();
        if (!key) fail('a string has no name');
        ws();
        if (text[i] !== '=') fail(`“=” missing after the string name ${key}`);
        i++;
        macros.push(...value(close).macros);
      } else {
        ws();
        const from = i;
        while (i < text.length && text[i] !== ',' && text[i] !== close && !WS.test(text[i]!)) i++;
        key = text.slice(from, i);
        for (;;) {
          ws();
          if (text[i] === close) break;
          if (text[i] !== ',') fail(key ? `a comma or “${close}” is missing in ${key}` : 'an entry has no key');
          i++;
          ws();
          if (text[i] === close) break;
          const name = ident().toLowerCase();
          if (!name) fail(`a field name is missing in ${key}`);
          ws();
          if (text[i] !== '=') fail(`“=” missing after ${name} in ${key}`);
          i++;
          const v = value(close);
          if (!fields.has(name)) fields.set(name, v);
          macros.push(...v.macros);
        }
      }
      ws();
      if (text[i] !== close) fail(`“${close}” missing at the end of ${key || `@${type}`}`);
      items.push({ kind, type, key, start: at, end: i + 1, fields, macros });
      i++;
    } catch (e) {
      if (!(e instanceof Bad)) throw e;
      problems.push({ at, message: e.message });
      i = at + 1;
    }
  }
  return { items, problems };
}

export interface BibSource {
  /** The name shown (as the document names it). */
  name: string;
  /** Its bytes, one character each. */
  text: string;
}

export interface ExtractResult {
  /** The new file, one character per byte. */
  text: string;
  entries: number;
  strings: number;
  preambles: number;
  /** Keys cited that no file has (in the order cited). */
  missing: string[];
  /** Entries named by an entry copied (its crossref, xdata…) that no file has. */
  linkedMissing: Array<{ from: string; field: string; key: string }>;
  /** What could not be read (an entry skipped), by file and line. */
  problems: Array<{ file: string; line: number; message: string }>;
}

/** Fields naming one other entry, and fields naming a comma-separated list of them. */
const ONE = ['crossref', 'xref'];
const MANY = ['xdata', 'related', 'entryset'];

/**
 * The entries `cited` needs from `sources` (in the order the document names them), as a new `.bib`
 * text that begins with `header` (comment lines; an `@` in it is taken out, BibTeX would read one).
 */
export function extractCited(sources: readonly BibSource[], cited: { keys: readonly string[]; all: boolean }, header = ''): ExtractResult {
  type Placed = BibItem & { file: number };
  const all: Placed[] = [];
  const problems: ExtractResult['problems'] = [];
  sources.forEach((s, file) => {
    const r = scanBib(s.text);
    for (const it of r.items) all.push({ ...it, file });
    for (const p of r.problems) problems.push({ file: s.name, line: lineAt(s.text, p.at), message: p.message });
  });
  const entries = new Map<string, Placed>();
  for (const it of all) if (it.kind === 'entry' && it.key && !entries.has(it.key.toLowerCase())) entries.set(it.key.toLowerCase(), it);
  // biblatex's `ids`: other keys an entry is cited by
  const aliases = new Map<string, Placed>();
  for (const it of entries.values()) {
    for (const a of splitKeys(it.fields.get('ids')?.literal ?? '')) if (!entries.has(a.toLowerCase()) && !aliases.has(a.toLowerCase())) aliases.set(a.toLowerCase(), it);
  }
  const find = (k: string): Placed | undefined => entries.get(k.toLowerCase()) ?? aliases.get(k.toLowerCase());

  const chosen = new Set<Placed>();
  const missing: string[] = [];
  const linkedMissing: ExtractResult['linkedMissing'] = [];
  const queue: Placed[] = [];
  const take = (e: Placed): void => {
    if (!chosen.has(e)) {
      chosen.add(e);
      queue.push(e);
    }
  };
  if (cited.all) for (const e of entries.values()) take(e);
  for (const k of cited.keys) {
    const e = find(k);
    if (e) take(e);
    else missing.push(k);
  }
  while (queue.length > 0) {
    const e = queue.shift()!;
    for (const field of [...ONE, ...MANY]) {
      const v = e.fields.get(field);
      if (!v) continue;
      for (const k of ONE.includes(field) ? [v.literal.trim()].filter(Boolean) : splitKeys(v.literal)) {
        const t = find(k);
        if (t) take(t);
        else linkedMissing.push({ from: e.key, field, key: k });
      }
    }
  }

  const preambles = all.filter((it) => it.kind === 'preamble');
  // the strings used, through other strings too
  const definitions = new Map<string, Placed[]>();
  for (const it of all) if (it.kind === 'string') definitions.set(it.key.toLowerCase(), [...(definitions.get(it.key.toLowerCase()) ?? []), it]);
  const used = new Set<string>();
  const pending = [...chosen, ...preambles].flatMap((it) => it.macros);
  while (pending.length > 0) {
    const m = pending.pop()!;
    if (used.has(m)) continue;
    used.add(m);
    for (const d of definitions.get(m) ?? []) pending.push(...d.macros);
  }
  // (a name with no definition, `jan` say, is the style's: nothing to copy)
  const strings = all.filter((it) => it.kind === 'string' && used.has(it.key.toLowerCase()));

  const keep = new Set<Placed>([...preambles, ...strings, ...chosen]);
  const eol = sources.some((s) => s.text.includes('\r\n')) ? '\r\n' : '\n';
  const parts = all.filter((it) => keep.has(it)).map((it) => sources[it.file]!.text.slice(it.start, it.end));
  const head = header
    .replace(/@/g, '')
    .split(/\r?\n/)
    .filter((l) => l.trim())
    .map((l) => (l.startsWith('%') ? l : `% ${l}`));
  const text = [...(head.length ? [head.join(eol)] : []), ...parts].join(eol + eol) + eol;
  return { text, entries: chosen.size, strings: strings.length, preambles: preambles.length, missing, linkedMissing, problems };
}

/** A comma-separated list of keys. */
function splitKeys(s: string): string[] {
  return s
    .split(',')
    .map((k) => k.trim())
    .filter(Boolean);
}

function lineAt(text: string, at: number): number {
  let n = 1;
  for (let i = text.indexOf('\n'); i >= 0 && i < at; i = text.indexOf('\n', i + 1)) n++;
  return n;
}

/** A sensible name for the new file: `refs-cited.bib` for one data file, else `<job>-cited.bib`. */
export function extractedName(data: readonly string[], job: string): string {
  const base = (n: string): string => n.replace(/\\/g, '/').split('/').pop()!.replace(/\.bib$/i, '');
  const stem = data.length === 1 ? base(data[0]!) : job;
  return `${stem.replace(/[\x00-\x1f<>:"|?*]/g, '_') || 'references'}-cited.bib`;
}
