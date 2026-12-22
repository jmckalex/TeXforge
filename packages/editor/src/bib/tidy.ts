/**
 * Tidy Entry and Tidy File (docs/09 §7, "Bibliography files"): entries written again in the
 * file's layout (bib/layout.ts, learnt from the whole file), their fields in the order of the
 * `bib.fieldOrder` setting or else the file's usual order (for that type of entry). Every value's text is kept exactly as
 * it is, and so are `%` lines inside an entry, each going with the field below it. An entry with a
 * mistake in it is left as it is. Also the writer pasted entries share (`writeEntry`). Pure.
 */

import { applyCase, detectLayout, orderFields, type BibLayout } from './layout.ts';
import { scanBib, type BibEntry, type BibField, type BibScan } from './scan.ts';

/** The names of `bib.fieldOrder`: separated by commas or blanks, in lower case, each once. */
export function parseFieldOrder(s: string | undefined | null): string[] {
  if (!s) return [];
  const out: string[] = [];
  for (const w of s.split(/[\s,;]+/)) {
    const n = w.trim().toLowerCase();
    if (n && /^[a-z][\w:.+-]*$/.test(n) && !out.includes(n)) out.push(n);
  }
  return out;
}

/** The layout with these fields first, in this order, then the rest in the layout's own; none: the layout as it is. */
export function withFieldOrder(layout: BibLayout, order: readonly string[]): BibLayout {
  if (order.length === 0) return layout;
  return { ...layout, alphabetical: false, fieldOrder: [...order, ...layout.fieldOrder.filter((n) => !order.includes(n))] };
}

/** The text before `pos` on its line. */
function lineBefore(text: string, pos: number): string {
  const nl = text.lastIndexOf('\n', pos - 1);
  return text.slice(nl + 1, pos);
}

/** Whether `"…"` can hold this text: braces balanced, no `"` outside them. */
function quotable(v: string): boolean {
  let depth = 0;
  for (const c of v) {
    if (c === '{') depth++;
    else if (c === '}' && --depth < 0) return false;
    else if (c === '"' && depth === 0) return false;
  }
  return depth === 0;
}

export interface WriteOptions {
  /** Another key than the entry's. */
  key?: string;
  /**
   * Values of one braced or quoted part (or one number) given the layout's delimiters: braces or
   * quotes, bare numbers. For entries coming from elsewhere (a paste); never for the file's own.
   */
  redelimit?: boolean;
  /** Put the fields in the layout's order (default true). */
  sort?: boolean;
}

/** A value as written, or in the layout's delimiters (`redelimit`). */
function valueOf(f: BibField, layout: BibLayout, o: WriteOptions): string {
  const v = f.value!;
  let raw = v.raw;
  if (o.redelimit && v.parts.length === 1) {
    const p = v.parts[0]!;
    if (p.kind === 'braced' || p.kind === 'quoted' || p.kind === 'number') {
      const inner = p.inner;
      if (layout.bareNumbers && /^\d+$/.test(inner)) raw = inner;
      else if (p.kind === 'number') raw = layout.delimiter === '"' ? `"${inner}"` : `{${inner}}`;
      else if (layout.delimiter === '"' && quotable(inner)) raw = `"${inner}"`;
      else raw = `{${inner}}`;
    }
  }
  return o.redelimit ? raw.replace(/\r?\n/g, layout.eol) : raw;
}

/**
 * An entry written in the layout: its type in the layout's case, its key (or `o.key`), each field
 * at the layout's indentation with `=` where the layout puts it, values as written, `%` lines
 * before the field they stood before (the last ones before the closing brace), the closing brace
 * where the layout puts it. Null when the entry cannot be written so: a mistake in it, or `%`
 * lines in a file whose entries are on one line.
 */
export function writeEntry(entry: BibEntry, text: string, layout: BibLayout, o: WriteOptions = {}): string | null {
  if (entry.errors.length > 0 || entry.closeAt < 0 || entry.fields.some((f) => !f.value || f.eq < 0)) return null;
  const close = entry.open === '(' ? ')' : '}';
  const head = `@${applyCase(entry.type, layout.typeCase)}${entry.open}${o.key ?? entry.key}`;
  if (entry.fields.length === 0) return entry.comments.length === 0 ? `${head}${entry.keyComma >= 0 ? ',' : ''}${close}` : null;
  // each field with the `%` lines just before it; the ones after the last field stay at the end
  const before = new Map<BibField, string[]>();
  const trailing: string[] = [];
  let c = 0;
  for (const f of entry.fields) {
    const mine: string[] = [];
    while (c < entry.comments.length && entry.comments[c]!.from < f.from) {
      const s = entry.comments[c++]!;
      mine.push(lineBefore(text, s.from).replace(/\S.*$/, '') + text.slice(s.from, s.to));
    }
    before.set(f, mine);
  }
  while (c < entry.comments.length) {
    const s = entry.comments[c++]!;
    trailing.push(lineBefore(text, s.from).replace(/\S.*$/, '') + text.slice(s.from, s.to));
  }
  const fields = o.sort === false ? entry.fields : orderFields(entry.fields, layout);
  const names = fields.map((f) => applyCase(f.name, layout.fieldCase));
  const values = fields.map((f) => valueOf(f, layout, o));
  if (layout.oneLine) {
    if (entry.comments.length > 0) return null;
    const body = fields.map((_, i) => `${names[i]}${layout.spaceBefore}=${layout.spaceAfter}${values[i]}`);
    return `${head}, ${body.join(', ')}${layout.trailingComma ? ',' : ''}${close}`;
  }
  const longest = Math.max(0, ...names.map((n) => n.length));
  const eol = layout.eol;
  const lines: string[] = [];
  fields.forEach((f, i) => {
    for (const l of before.get(f) ?? []) lines.push(l);
    const name = names[i]!;
    let pad: string;
    if (layout.align === 'entry') pad = ' '.repeat(longest - name.length + layout.gap);
    else if (layout.align === 'file') pad = ' '.repeat(Math.max(1, layout.eqOffset - name.length));
    else pad = layout.spaceBefore;
    const comma = i < fields.length - 1 || layout.trailingComma ? ',' : '';
    lines.push(`${layout.indent}${name}${pad}=${layout.spaceAfter}${values[i]}${comma}`);
  });
  lines.push(...trailing);
  if (layout.closing === 'last' && trailing.length === 0) return `${head},${eol}${lines.join(eol)}${close}`;
  return `${head},${eol}${lines.join(eol)}${eol}${layout.closingIndent}${close}`;
}

/** A file's layout and the usual order of fields in each type's entries: what Tidy, templates and pastes write in. */
export interface FileLayout {
  layout: BibLayout;
  /** By type (lower case): field names, most usual first. */
  orders: ReadonlyMap<string, readonly string[]>;
}

/**
 * The usual order of fields in each type's entries (by each field's mean place in its entries),
 * so that a file whose articles and books each keep an order of their own (JabRef's: required
 * fields, then optional ones) is kept so.
 */
export function typeOrders(scan: BibScan): Map<string, string[]> {
  const pos = new Map<string, Map<string, { sum: number; n: number }>>();
  for (const e of scan.entries) {
    if (e.errors.length > 0 || e.fields.length === 0) continue;
    const t = e.type.toLowerCase();
    let m = pos.get(t);
    if (!m) pos.set(t, (m = new Map()));
    const names = e.fields.map((f) => f.name.toLowerCase());
    names.forEach((n, i) => {
      const p = m!.get(n) ?? { sum: 0, n: 0 };
      p.sum += names.length === 1 ? 0 : i / (names.length - 1);
      p.n++;
      m!.set(n, p);
    });
  }
  const out = new Map<string, string[]>();
  for (const [t, m] of pos) {
    out.set(t, [...m].sort((a, b) => a[1].sum / a[1].n - b[1].sum / b[1].n || b[1].n - a[1].n || (a[0] < b[0] ? -1 : 1)).map(([n]) => n));
  }
  return out;
}

/** What a file is written in: its layout, learnt from the whole file, and its types' orders. */
export function fileLayout(text: string, scan: BibScan = scanBib(text)): FileLayout {
  return { layout: detectLayout(text, scan), orders: typeOrders(scan) };
}

/**
 * The layout for an entry of `type`: the fields named by the setting first (`order`), then the
 * usual order of the file's entries of that type, then the file's usual order.
 */
export function layoutFor(f: FileLayout, type: string, order: readonly string[] = []): BibLayout {
  const own = f.orders.get(type.toLowerCase()) ?? [];
  // an alphabetical file stays so; a type whose entries keep another order keeps that
  const sorted = own.every((n, i) => i === 0 || own[i - 1]! <= n);
  const base = own.length && !(f.layout.alphabetical && sorted) ? { ...f.layout, alphabetical: false, fieldOrder: [...own, ...f.layout.fieldOrder.filter((n) => !own.includes(n))] } : f.layout;
  return withFieldOrder(base, order);
}

export interface TidyChange {
  from: number;
  to: number;
  insert: string;
}

/** The entry rewritten in the layout, as a change; null when it is tidy already or cannot be tidied (`writeEntry`). */
export function tidyEntry(entry: BibEntry, text: string, layout: BibLayout): TidyChange | null {
  const written = writeEntry(entry, text, layout);
  if (written === null || written === text.slice(entry.from, entry.to)) return null;
  return { from: entry.from, to: entry.to, insert: written };
}

export interface TidyFileResult {
  changes: TidyChange[];
  /** Entries in the file. */
  entries: number;
  /** Entries left as they were because of a mistake in them. */
  skipped: number;
}

/** Every entry of the file in its layout: the changes (only entries that change), in file order. */
export function tidyFile(text: string, order: readonly string[] = [], scan: BibScan = scanBib(text)): TidyFileResult {
  const f = fileLayout(text, scan);
  const changes: TidyChange[] = [];
  let skipped = 0;
  for (const e of scan.entries) {
    const written = writeEntry(e, text, layoutFor(f, e.type, order));
    if (written === null) {
      skipped++;
      continue;
    }
    if (written !== text.slice(e.from, e.to)) changes.push({ from: e.from, to: e.to, insert: written });
  }
  return { changes, entries: scan.entries.length, skipped };
}
