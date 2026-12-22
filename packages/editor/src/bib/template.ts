/**
 * A new entry's template, written in the file's layout (docs/09 §7, "Bibliography files"):
 * `@article{|,` with the type's required fields, their values empty, laid out as the file's own
 * entries are (indentation, `=` aligned or not, case, braces or quotes, the closing brace). The
 * editor makes the key and each value a field to fill (bib/write.ts). Pure.
 */

import { entrySeparator, formatEntry, orderFields, type BibLayout } from './layout.ts';
import type { BibScan } from './scan.ts';

export interface EntryTemplate {
  text: string;
  /** Where the key goes (empty unless one was given). */
  key: [number, number];
  /** Each field's value, between its delimiters, in the order written. */
  values: Array<{ name: string; range: [number, number] }>;
}

const KEY_MARK = '\u0002';
const mark = (i: number): string => `\u0001${String.fromCharCode(0x41 + i)}\u0001`;

/**
 * The template of an entry of `type` with these fields (in the layout's order), and `key` if
 * given. Empty values are written delimited (`{}` or `""`), whatever the layout does with numbers.
 */
export function entryTemplate(type: string, fields: readonly string[], layout: BibLayout, key = ''): EntryTemplate {
  const ordered = orderFields(fields.map((name) => ({ name })), layout).slice(0, 26);
  const written = formatEntry(
    { type, key: KEY_MARK, fields: ordered.map((f, i) => ({ name: f.name, value: mark(i) })) },
    // a marker is not a number: the layout's choice of delimiter stands
    { ...layout, bareNumbers: false },
  );
  // positions without the markers
  let text = '';
  let keyAt = 0;
  const at: number[] = [];
  for (let i = 0; i < written.length; i++) {
    const c = written[i]!;
    if (c === KEY_MARK) {
      keyAt = text.length;
      text += key;
    } else if (c === '\u0001') {
      at[written.charCodeAt(i + 1) - 0x41] = text.length;
      i += 2;
    } else text += c;
  }
  return {
    text,
    key: [keyAt, keyAt + key.length],
    values: ordered.map((f, i) => ({ name: f.name, range: [at[i]!, at[i]!] as [number, number] })),
  };
}

/** `@string{name = {}}` in the layout: where the name and the value go. */
export function stringTemplate(layout: BibLayout): { text: string; name: number; value: number } {
  const type = layout.typeCase === 'upper' ? 'STRING' : layout.typeCase === 'capital' ? 'String' : 'string';
  const head = `@${type}{`;
  const eq = `${layout.spaceBefore || ' '}=${layout.spaceAfter}`;
  const open = layout.delimiter === '"' ? '"' : '{';
  const close = layout.delimiter === '"' ? '"' : '}';
  return { text: `${head}${eq}${open}${close}}`, name: head.length, value: head.length + eq.length + 1 };
}

/** Where a new entry goes: the blank space [from, to) replaced by `before`, the entry, `after`. */
export interface EntryPlace {
  from: number;
  to: number;
  before: string;
  after: string;
}

/**
 * Where Edit → BibTeX → New Entry writes an entry, for the cursor at `pos`: after the block the
 * cursor is in (an entry, `@string`, `@preamble`, `@comment`); in text between entries (`%`
 * lines), after that text, or before it when it stands directly above the next block (as Sort
 * Entries keeps such text with its entry); elsewhere at the cursor, which at the end is the end of
 * the file. The blank space around the place becomes the file's separation between entries (none
 * before at the start of the file; at the end, a line end after it if the file ended with one).
 */
export function newEntryPlace(text: string, scan: BibScan, pos: number, layout: BibLayout): EntryPlace {
  const blocks = scan.blocks;
  const i = blocks.findIndex((b) => (b.from < pos && pos < b.to) || (b.kind === 'text' && b.to === pos && b.from < pos));
  let at = pos;
  if (i >= 0) {
    const b = blocks[i]!;
    const next = blocks[i + 1];
    at = b.kind === 'text' && next && !/\n[ \t]*\r?\n/.test(text.slice(b.to, next.from)) ? b.from : b.to;
  }
  let from = at;
  while (from > 0 && /\s/.test(text.charAt(from - 1))) from--;
  let to = at;
  while (to < text.length && /\s/.test(text.charAt(to))) to++;
  const sep = entrySeparator(layout);
  const before = from > 0 ? sep : '';
  const after = to < text.length ? sep : text.slice(from, to).includes('\n') || text.length === 0 ? layout.eol : '';
  return { from, to, before, after };
}
