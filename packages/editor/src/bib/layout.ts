/**
 * A `.bib` file's layout, learnt from its entries, and an entry written in it (docs/09 §7,
 * "Bibliography files"). `detectLayout` reads how the file's entries are written: the
 * indentation, whether `=` is aligned (across the file, within each entry, or not at all), the
 * case of field names and entry types, braces or quotes, bare numbers, a comma after the last
 * field, where the closing brace goes, the blank lines between entries, the usual field order and
 * the line ending. `formatEntry` writes an entry that way, so that an entry added by a command
 * (a template, a paste, a DOI) looks like its neighbours. Neither changes the file. Pure.
 */

import { scanBib, type BibEntry, type BibScan } from './scan.ts';

export type NameCase = 'lower' | 'upper' | 'capital';

export interface BibLayout {
  /** What a field line starts with: `'  '`, `'\t'`, `'    '`. */
  indent: string;
  /**
   * Where `=` goes: `file`, at the same place in every entry (`eqOffset` characters after the
   * field name's start); `entry`, aligned within each entry, one `gap` after its longest name;
   * `none`, `spaceBefore` after the name.
   */
  align: 'file' | 'entry' | 'none';
  eqOffset: number;
  gap: number;
  spaceBefore: string;
  /** Between `=` and the value. */
  spaceAfter: string;
  fieldCase: NameCase;
  typeCase: NameCase;
  /** How values are delimited. */
  delimiter: '{' | '"';
  /** Numbers written without delimiters: `year = 1950`. */
  bareNumbers: boolean;
  /** A comma after the last field. */
  trailingComma: boolean;
  /** The closing brace on a line of its own (`closingIndent` before it), or right after the last field (`}}`). */
  closing: 'line' | 'last';
  closingIndent: string;
  /** Empty lines between entries. */
  blankLines: number;
  /** Entries written on one line: `@misc{key, title = {…}, year = {2001}}`. */
  oneLine: boolean;
  /** The usual order of fields, lower case, most usual first. */
  fieldOrder: string[];
  /** Fields are in alphabetical order (BibDesk's way). */
  alphabetical: boolean;
  eol: '\n' | '\r\n';
}

/** The usual order of fields when a file gives none. */
export const DEFAULT_FIELD_ORDER: readonly string[] = [
  'author', 'editor', 'title', 'subtitle', 'booktitle', 'journal', 'journaltitle', 'year', 'date', 'month', 'volume', 'number', 'pages',
  'edition', 'series', 'chapter', 'publisher', 'address', 'location', 'institution', 'school', 'organization', 'howpublished', 'type',
  'note', 'isbn', 'issn', 'doi', 'eprint', 'eprinttype', 'archiveprefix', 'primaryclass', 'url', 'urldate', 'abstract', 'keywords', 'file',
];

/** The layout of an empty file: two spaces, `=` aligned per entry, lower case, braces, a trailing comma, one empty line. */
export const DEFAULT_LAYOUT: Readonly<BibLayout> = {
  indent: '  ',
  align: 'entry',
  eqOffset: 0,
  gap: 1,
  spaceBefore: ' ',
  spaceAfter: ' ',
  fieldCase: 'lower',
  typeCase: 'lower',
  delimiter: '{',
  bareNumbers: false,
  trailingComma: true,
  closing: 'line',
  closingIndent: '',
  blankLines: 1,
  oneLine: false,
  fieldOrder: [...DEFAULT_FIELD_ORDER],
  alphabetical: false,
  eol: '\n',
};

// ---------------------------------------------------------------- detecting

class Votes<T> {
  readonly #counts = new Map<T, number>();
  add(v: T, weight = 1): void {
    this.#counts.set(v, (this.#counts.get(v) ?? 0) + weight);
  }
  get total(): number {
    let t = 0;
    for (const c of this.#counts.values()) t += c;
    return t;
  }
  count(v: T): number {
    return this.#counts.get(v) ?? 0;
  }
  /** The most common value, or `fallback` with no votes (the first seen wins a tie). */
  top(fallback: T): T {
    let best = fallback;
    let n = 0;
    for (const [v, c] of this.#counts) {
      if (c > n) {
        best = v;
        n = c;
      }
    }
    return best;
  }
}

function caseOf(s: string): NameCase | null {
  const letters = s.replace(/[^A-Za-z]/g, '');
  if (letters === '') return null;
  if (letters === letters.toLowerCase()) return 'lower';
  if (letters === letters.toUpperCase()) return letters.length > 1 ? 'upper' : 'capital';
  if (letters[0] === letters[0]!.toUpperCase() && letters.slice(1) === letters.slice(1).toLowerCase()) return 'capital';
  return null;
}

/** The text from the start of `pos`'s line to `pos`. */
function before(text: string, pos: number): string {
  const nl = text.lastIndexOf('\n', pos - 1);
  return text.slice(nl + 1, pos);
}

/** Whether a field's value is one number, bare or delimited (`1950`, `{1950}`, `"36"`). */
function numeric(f: BibEntry['fields'][number]): 'bare' | 'delimited' | null {
  const p = f.value?.parts;
  if (!p || p.length !== 1) return null;
  if (p[0]!.kind === 'number') return 'bare';
  if ((p[0]!.kind === 'braced' || p[0]!.kind === 'quoted') && /^\d+$/.test(p[0]!.inner)) return 'delimited';
  return null;
}

/** Learn the layout from a file's entries (`text`, or a scan of it). An empty file gives `DEFAULT_LAYOUT`. */
export function detectLayout(text: string, scan: BibScan = scanBib(text)): BibLayout {
  const entries = scan.entries.filter((e) => e.closeAt >= 0 && e.errors.length === 0);
  const indent = new Votes<string>();
  const align = new Votes<'file' | 'entry' | 'none'>();
  const eqOffset = new Votes<number>();
  const gap = new Votes<number>();
  const spaceBefore = new Votes<string>();
  const spaceAfter = new Votes<string>();
  const fieldCase = new Votes<NameCase>();
  const typeCase = new Votes<NameCase>();
  const delimiter = new Votes<'{' | '"'>();
  const bare = new Votes<boolean>();
  const trailing = new Votes<boolean>();
  const closing = new Votes<string>();
  const oneLine = new Votes<boolean>();
  const alpha = new Votes<boolean>();
  const position = new Map<string, { sum: number; n: number }>();

  for (const e of entries) {
    const tc = caseOf(e.type);
    if (tc) typeCase.add(tc);
    if (e.fields.length === 0) continue;
    const multi = text.slice(e.from, e.to).includes('\n');
    oneLine.add(!multi);
    const last = e.fields[e.fields.length - 1]!;
    trailing.add(last.comma >= 0);
    // fields that start a line
    const lineFields = e.fields.filter((f) => f.eq >= 0 && /^[ \t]*$/.test(before(text, f.nameFrom)));
    for (const f of lineFields) indent.add(before(text, f.nameFrom));
    for (const f of e.fields) {
      const fc = caseOf(f.name);
      if (fc) fieldCase.add(fc);
      for (const p of f.value?.parts ?? []) if (p.kind === 'braced' || p.kind === 'quoted') delimiter.add(p.kind === 'braced' ? '{' : '"');
      const num = numeric(f);
      if (num) bare.add(num === 'bare');
      if (f.eq >= 0 && f.value) spaceAfter.add(text.slice(f.eq + 1, f.value.from));
    }
    // alignment: within an entry with names of different lengths, are the `=` in one column?
    if (lineFields.length >= 2) {
      const offsets = lineFields.map((f) => f.eq - f.nameFrom);
      const lengths = lineFields.map((f) => f.nameTo - f.nameFrom);
      const same = offsets.every((o) => o === offsets[0]);
      const varied = lengths.some((l) => l !== lengths[0]);
      if (varied) {
        if (same) {
          align.add('entry');
          eqOffset.add(offsets[0]!);
          gap.add(offsets[0]! - Math.max(...lengths));
        } else {
          align.add('none');
          for (const f of lineFields) spaceBefore.add(text.slice(f.nameTo, f.eq));
        }
      }
    } else if (multi || lineFields.length === 0) {
      for (const f of e.fields) if (f.eq >= 0) spaceBefore.add(text.slice(f.nameTo, f.eq));
    }
    if (!multi) for (const f of e.fields) if (f.eq >= 0) spaceBefore.add(text.slice(f.nameTo, f.eq));
    // the closing brace: alone on its line, or straight after the last field
    if (multi) {
      const lead = before(text, e.closeAt);
      closing.add(/^[ \t]*$/.test(lead) ? `line:${lead}` : 'last');
    }
    // field order
    const names = e.fields.map((f) => f.name.toLowerCase());
    if (names.length >= 3) alpha.add(names.every((n, i) => i === 0 || names[i - 1]! <= n));
    names.forEach((n, i) => {
      const p = position.get(n) ?? { sum: 0, n: 0 };
      p.sum += names.length === 1 ? 0 : i / (names.length - 1);
      p.n++;
      position.set(n, p);
    });
  }

  // aligned entries all at one offset: aligned across the file
  let alignment = align.top(entries.length === 0 ? DEFAULT_LAYOUT.align : 'none');
  if (alignment === 'entry' && eqOffset.count(eqOffset.top(0)) === align.count('entry') && align.count('entry') >= 2) {
    // entries' longest names differ but the `=` stay put: the file aligns them to one column
    alignment = gap.count(gap.top(1)) === align.count('entry') ? 'entry' : 'file';
  }

  // blank lines between entries
  const blank = new Votes<number>();
  for (let i = 1; i < scan.blocks.length; i++) {
    const a = scan.blocks[i - 1]!;
    const b = scan.blocks[i]!;
    if (a.kind === 'text' || b.kind === 'text') continue;
    const between = text.slice(a.to, b.from);
    blank.add(Math.max(0, between.split('\n').length - 2));
  }

  const order = [...position.entries()]
    .sort((a, b) => a[1].sum / a[1].n - b[1].sum / b[1].n || b[1].n - a[1].n || (a[0] < b[0] ? -1 : 1))
    .map(([n]) => n);
  const close = closing.top(`line:${DEFAULT_LAYOUT.closingIndent}`);
  const crlf = (text.match(/\r\n/g)?.length ?? 0) * 2 > (text.match(/\n/g)?.length ?? 0);
  return {
    indent: indent.top(DEFAULT_LAYOUT.indent),
    align: alignment,
    eqOffset: eqOffset.top(0),
    gap: Math.max(1, gap.top(1)),
    spaceBefore: spaceBefore.top(entries.length === 0 ? DEFAULT_LAYOUT.spaceBefore : ' '),
    spaceAfter: spaceAfter.top(DEFAULT_LAYOUT.spaceAfter),
    fieldCase: fieldCase.top(DEFAULT_LAYOUT.fieldCase),
    typeCase: typeCase.top(DEFAULT_LAYOUT.typeCase),
    delimiter: delimiter.top(DEFAULT_LAYOUT.delimiter),
    bareNumbers: bare.total > 0 ? bare.count(true) > bare.count(false) : DEFAULT_LAYOUT.bareNumbers,
    trailingComma: trailing.total > 0 ? trailing.count(true) >= trailing.count(false) : DEFAULT_LAYOUT.trailingComma,
    closing: close === 'last' ? 'last' : 'line',
    closingIndent: close.startsWith('line:') ? close.slice(5) : '',
    blankLines: blank.top(DEFAULT_LAYOUT.blankLines),
    oneLine: oneLine.total > 0 && oneLine.count(true) > oneLine.count(false),
    fieldOrder: order.length > 0 ? order : [...DEFAULT_FIELD_ORDER],
    alphabetical: alpha.total > 0 && alpha.count(true) > alpha.count(false),
    eol: crlf ? '\r\n' : '\n',
  };
}

// ---------------------------------------------------------------- writing

/** A field to write: `value` is the text inside the delimiters, or with `raw` a BibTeX value as it is (`jan`, `{A} # b`, `"x"`). */
export interface FormatField {
  name: string;
  value: string;
  raw?: boolean;
}

export interface FormatEntry {
  type: string;
  key: string;
  fields: readonly FormatField[];
}

export interface FormatOptions {
  /** Put the fields in the layout's order (default: as given). */
  sort?: boolean;
}

export function applyCase(name: string, c: NameCase): string {
  if (c === 'upper') return name.toUpperCase();
  if (c === 'capital') return name.charAt(0).toUpperCase() + name.slice(1).toLowerCase();
  return name.toLowerCase();
}

/** Whether `"…"` can hold this text: no `"` outside braces and balanced braces. */
function quotable(v: string): boolean {
  let depth = 0;
  for (const c of v) {
    if (c === '{') depth++;
    else if (c === '}' && --depth < 0) return false;
    else if (c === '"' && depth === 0) return false;
  }
  return depth === 0;
}

function delimit(f: FormatField, layout: BibLayout): string {
  if (f.raw) return f.value;
  if (layout.bareNumbers && /^\d+$/.test(f.value)) return f.value;
  if (layout.delimiter === '"' && quotable(f.value)) return `"${f.value}"`;
  return `{${f.value}}`;
}

/** Fields in the layout's order: known names by it (or alphabetically), the others after them in their own order. */
export function orderFields<T extends { name: string }>(fields: readonly T[], layout: BibLayout): T[] {
  const rank = new Map(layout.fieldOrder.map((n, i) => [n, i]));
  const indexed = fields.map((f, i) => ({ f, i, r: rank.get(f.name.toLowerCase()) }));
  if (layout.alphabetical) return indexed.sort((a, b) => (a.f.name.toLowerCase() < b.f.name.toLowerCase() ? -1 : a.f.name.toLowerCase() > b.f.name.toLowerCase() ? 1 : a.i - b.i)).map((x) => x.f);
  return indexed.sort((a, b) => (a.r ?? 1e9) - (b.r ?? 1e9) || a.i - b.i).map((x) => x.f);
}

/** An entry written in the layout (no line ending after it; the layout's `eol` inside). */
export function formatEntry(entry: FormatEntry, layout: BibLayout, options: FormatOptions = {}): string {
  const fields = options.sort ? orderFields(entry.fields, layout) : [...entry.fields];
  const type = applyCase(entry.type.replace(/^@/, ''), layout.typeCase);
  const head = `@${type}{${entry.key}`;
  const names = fields.map((f) => applyCase(f.name, layout.fieldCase));
  if (layout.oneLine) {
    const body = fields.map((f, i) => `${names[i]}${layout.spaceBefore}=${layout.spaceAfter}${delimit(f, layout)}`);
    return `${head}${body.length ? ', ' + body.join(', ') : ''}${layout.trailingComma && body.length ? ',' : ''}}`;
  }
  const longest = Math.max(0, ...names.map((n) => n.length));
  const lines = fields.map((f, i) => {
    const name = names[i]!;
    let pad: string;
    if (layout.align === 'entry') pad = ' '.repeat(longest - name.length + layout.gap);
    else if (layout.align === 'file') pad = ' '.repeat(Math.max(1, layout.eqOffset - name.length));
    else pad = layout.spaceBefore;
    const comma = i < fields.length - 1 || layout.trailingComma ? ',' : '';
    return `${layout.indent}${name}${pad}=${layout.spaceAfter}${delimit(f, layout).replace(/\r?\n/g, layout.eol)}${comma}`;
  });
  const eol = layout.eol;
  if (lines.length === 0) return `${head},${eol}}`;
  if (layout.closing === 'last') return `${head},${eol}${lines.join(eol)}}`;
  return `${head},${eol}${lines.join(eol)}${eol}${layout.closingIndent}}`;
}

/** A scanned entry as `formatEntry` takes it: its values raw, as written. */
export function formatEntryOf(entry: BibEntry): FormatEntry {
  return {
    type: entry.type,
    key: entry.key,
    fields: entry.fields.filter((f) => f.value).map((f) => ({ name: f.name, value: f.value!.raw, raw: true })),
  };
}

/** What goes between two entries: the line ending and the layout's empty lines. */
export function entrySeparator(layout: BibLayout): string {
  return layout.eol.repeat(layout.blankLines + 1);
}
