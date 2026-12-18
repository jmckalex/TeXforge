/**
 * A small editor for `.texforge.toml`: one key of one table set, changed or removed, every other
 * byte of the file as it was (comments, order, spacing, line endings). The file is not parsed and
 * written again: its lines are scanned for table headers and `key = value` entries, the one entry
 * is changed in place, and the result is checked by reading both texts with a real TOML reader
 * (smol-toml): the new one must hold exactly what the old one did, but for that key. Anything this
 * does not edit (a dotted key or an inline table for the table asked for, a value it cannot scan,
 * a file that is not TOML) is refused with an error saying so, so that the user is told rather than
 * the file damaged.
 *
 * - A value is replaced in place: what stands before it (indentation, the key, the spacing around
 *   `=`) and after it (a comment) is kept.
 * - A key that is not there is added after the table's last entry (or first, `first`), indented
 *   and aligned as the entry before it; a table that is not there is added at the end.
 * - A key removed takes its line, and its own comment on that line, with it. A table left with no
 *   entries, no comments and a bare header goes too.
 * - A key renamed (`renameTomlKey`) is changed where it stands, its value and comment kept.
 * - A key that is not a bare key (`"figures/plot.tex"`, `"slides.tex"`) is written in quotes, and
 *   such a key as the file has it is one key, never a dotted one.
 */

import { parse } from 'smol-toml';

export type TomlValue = string | number | boolean | readonly string[];

/** This edit was not made: the file is left as it was. */
export class TomlEditRefused extends Error {}

interface Header {
  kind: 'header';
  name: string;
  array: boolean;
  start: number;
  end: number;
  comment: boolean;
}
interface Entry {
  kind: 'entry';
  table: string;
  /** The key, split at its dots and unquoted. */
  key: string[];
  start: number;
  valueStart: number;
  valueEnd: number;
  /** End of the last line of the entry (before its newline). */
  end: number;
}
interface Other {
  kind: 'other';
  blank: boolean;
  start: number;
  end: number;
}
type Item = Header | Entry | Other;

const BARE = /^[A-Za-z0-9_-]+/;

/** A dotted key as written (`a."b c".d`): its parts, unquoted; null if it is not one. */
function keyParts(src: string): string[] | null {
  const parts: string[] = [];
  let i = 0;
  for (;;) {
    while (src[i] === ' ' || src[i] === '\t') i++;
    const c = src[i];
    if (c === '"' || c === "'") {
      const close = src.indexOf(c, i + 1);
      if (close < 0) return null;
      parts.push(src.slice(i + 1, close));
      i = close + 1;
    } else {
      const m = BARE.exec(src.slice(i));
      if (!m) return null;
      parts.push(m[0]);
      i += m[0].length;
    }
    while (src[i] === ' ' || src[i] === '\t') i++;
    if (i >= src.length) return parts;
    if (src[i] !== '.') return null;
    i++;
  }
}

/** The end of the TOML value that starts at `pos` (after spaces); throws if it is not one this scans. */
function scanValue(src: string, pos: number): number {
  let i = pos;
  while (src[i] === ' ' || src[i] === '\t') i++;
  const refuse = (): never => {
    throw new TomlEditRefused('a value it cannot read');
  };
  const skipSpace = (): void => {
    for (;;) {
      while (i < src.length && /[ \t\r\n]/.test(src[i]!)) i++;
      if (src[i] !== '#') return;
      while (i < src.length && src[i] !== '\n') i++;
    }
  };
  const one = (): void => {
    const c = src[i];
    if (src.startsWith('"""', i) || src.startsWith("'''", i)) {
      const q = src.slice(i, i + 3);
      let j = i + 3;
      for (;;) {
        const k = src.indexOf(q, j);
        if (k < 0) refuse();
        // a basic string's `\"""` does not close it
        let backslashes = 0;
        for (let b = k - 1; q === '"""' && b >= i + 3 && src[b] === '\\'; b--) backslashes++;
        if (backslashes % 2 === 1) {
          j = k + 1;
          continue;
        }
        i = k + 3;
        // up to two more quotes belong to the string
        while (src[i] === q[0] && i < k + 5) i++;
        return;
      }
    }
    if (c === '"') {
      let j = i + 1;
      while (j < src.length && src[j] !== '"' && src[j] !== '\n') j += src[j] === '\\' ? 2 : 1;
      if (src[j] !== '"') refuse();
      i = j + 1;
      return;
    }
    if (c === "'") {
      const k = src.indexOf("'", i + 1);
      if (k < 0 || src.slice(i + 1, k).includes('\n')) refuse();
      i = k + 1;
      return;
    }
    if (c === '[') {
      i++;
      for (;;) {
        skipSpace();
        if (src[i] === ']') {
          i++;
          return;
        }
        one();
        skipSpace();
        if (src[i] === ',') i++;
        else if (src[i] === ']') {
          i++;
          return;
        } else refuse();
      }
    }
    if (c === '{') {
      i++;
      for (;;) {
        while (src[i] === ' ' || src[i] === '\t') i++;
        if (src[i] === '}') {
          i++;
          return;
        }
        const eq = src.indexOf('=', i);
        if (eq < 0 || keyParts(src.slice(i, eq)) === null) refuse();
        i = eq + 1;
        while (src[i] === ' ' || src[i] === '\t') i++;
        one();
        while (src[i] === ' ' || src[i] === '\t') i++;
        if (src[i] === ',') i++;
        else if (src[i] === '}') {
          i++;
          return;
        } else refuse();
      }
    }
    // a number, a boolean, a date: up to a space, a comment or what closes an array or table
    const start = i;
    while (i < src.length && !/[ \t\r\n#,\]}]/.test(src[i]!)) i++;
    if (i === start) refuse();
  };
  one();
  return i;
}

/** Read the lines of `src` (newlines only) into headers, entries and the rest. */
function scan(src: string): Item[] {
  const items: Item[] = [];
  let table = '';
  let pos = 0;
  while (pos < src.length) {
    const nl = src.indexOf('\n', pos);
    const lineEnd = nl < 0 ? src.length : nl;
    const line = src.slice(pos, lineEnd);
    const t = line.trim();
    if (t === '' || t.startsWith('#')) {
      items.push({ kind: 'other', blank: t === '', start: pos, end: lineEnd });
    } else if (t.startsWith('[')) {
      const array = t.startsWith('[[');
      const m = array ? /^\[\[(.+?)\]\]\s*(#.*)?$/.exec(t) : /^\[(.+?)\]\s*(#.*)?$/.exec(t);
      const parts = m ? keyParts(m[1]!) : null;
      if (!m || !parts) throw new TomlEditRefused(`a line it cannot read: ${t.slice(0, 60)}`);
      table = parts.join('.');
      items.push({ kind: 'header', name: table, array, start: pos, end: lineEnd, comment: m[2] !== undefined });
    } else {
      const eq = line.indexOf('=');
      // the key ends at the first `=` outside quotes
      let k = 0;
      let quote: string | null = null;
      for (; k < line.length; k++) {
        const c = line[k]!;
        if (quote) {
          if (c === quote) quote = null;
        } else if (c === '"' || c === "'") quote = c;
        else if (c === '=') break;
      }
      const parts = eq < 0 || k >= line.length ? null : keyParts(line.slice(0, k));
      if (!parts) throw new TomlEditRefused(`a line it cannot read: ${t.slice(0, 60)}`);
      const valueStart = pos + k + 1 + (/^[ \t]*/.exec(line.slice(k + 1))?.[0].length ?? 0);
      const valueEnd = scanValue(src, valueStart);
      const restNl = src.indexOf('\n', valueEnd);
      const end = restNl < 0 ? src.length : restNl;
      if (!/^[ \t]*(#.*)?$/.test(src.slice(valueEnd, end).replace(/\r$/, ''))) throw new TomlEditRefused(`text after a value: ${t.slice(0, 60)}`);
      items.push({ kind: 'entry', table, key: parts, start: pos, valueStart, valueEnd, end });
      pos = end + 1;
      continue;
    }
    pos = lineEnd + 1;
  }
  return items;
}

/** A value as TOML writes it. */
export function tomlValue(v: TomlValue): string {
  if (typeof v === 'string') return tomlString(v);
  if (typeof v === 'boolean') return v ? 'true' : 'false';
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) throw new TomlEditRefused('not a number TOML can hold');
    return String(v);
  }
  return `[${v.map(tomlString).join(', ')}]`;
}

function tomlString(s: string): string {
  // JSON's escapes are TOML's, but for a lone surrogate, which TOML cannot hold
  if (/[\uD800-\uDFFF]/.test(s.replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g, ''))) throw new TomlEditRefused('a string TOML cannot hold');
  return JSON.stringify(s);
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v) && !(v instanceof Date);
const canonical = (v: unknown): unknown =>
  Array.isArray(v) ? v.map(canonical) : isObj(v) ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, canonical(v[k])])) : v instanceof Date ? v.toISOString() : v;

/**
 * `text` with `[table] key` set to `value`, or removed (`value` undefined). Throws
 * `TomlEditRefused` when the file holds the table or key in a form this does not edit, when the
 * file is not TOML, or when the result would not read back as the file with only that change.
 */
export function setTomlValue(text: string, table: string, key: string, value: TomlValue | undefined, options: { first?: boolean } = {}): string {
  const { crlf, src, before, items } = prepare(text, table, key);
  const header = items.find((it): it is Header => it.kind === 'header' && it.name === table);
  const entries = items.filter((it): it is Entry => it.kind === 'entry' && it.table === table && it.key.length === 1);
  const entry = entries.find((e) => e.key[0] === key);

  let out: string;
  if (entry && value !== undefined) {
    out = src.slice(0, entry.valueStart) + tomlValue(value) + src.slice(entry.valueEnd);
  } else if (entry) {
    out = src.slice(0, entry.start) + src.slice(Math.min(entry.end + 1, src.length));
    out = dropEmptyTable(out, table);
  } else if (value === undefined) {
    return text;
  } else if (header) {
    const prev = options.first ? undefined : entries.at(-1);
    const like = prev ?? entries[0];
    const line = (like ? entryPrefix(src, like, key) : `${tomlKey(key)} = `) + tomlValue(value);
    // after the end of a line: before its newline, or at the end of a file without one
    const at = prev ? prev.end : header.end;
    out = at < src.length ? `${src.slice(0, at)}\n${line}${src.slice(at)}` : `${src}\n${line}\n`;
  } else {
    const body = src.replace(/\s+$/, '');
    out = (body.length > 0 ? `${body}\n\n` : '') + `[${tomlKey(table)}]\n${tomlKey(key)} = ${tomlValue(value)}\n`;
  }

  // the result must read back as the file with only this change
  const after = reread(out);
  const expected = structuredClone(before);
  const t = (expected[table] ??= {}) as Obj;
  if (value === undefined) {
    delete t[key];
    if (Object.keys(t).length === 0 && !isObj(after[table])) delete expected[table];
  } else t[key] = Array.isArray(value) ? [...value] : value;
  return finish(out, after, expected, crlf);
}

/**
 * `text` with the key `from` of `[table]` renamed `to`, where it stands: its indentation, value
 * and comment kept. If `to` is there already, it takes `from`'s value and `from` goes. Throws
 * `TomlEditRefused` as `setTomlValue` does, and when `from` is not a key of the table.
 */
export function renameTomlKey(text: string, table: string, from: string, to: string): string {
  if (from === to) return text;
  const { crlf, src, before, items } = prepare(text, table, from);
  const t = before[table];
  const value = isObj(t) ? t[from] : undefined;
  const entry = items.find((it): it is Entry => it.kind === 'entry' && it.table === table && it.key.length === 1 && it.key[0] === from);
  if (!entry || value === undefined) throw new TomlEditRefused(`[${table}] has no key ${JSON.stringify(from)}`);
  if (items.some((it) => it.kind === 'entry' && it.table === table && it.key[0] === to)) {
    if (!(typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean')) throw new TomlEditRefused(`[${table}] ${JSON.stringify(from)} holds a value this cannot move`);
    return setTomlValue(setTomlValue(text, table, to, value), table, from, undefined);
  }
  const m = /^([ \t]*)(.*?)([ \t]*=[ \t]*)$/.exec(src.slice(entry.start, entry.valueStart));
  if (!m) throw new TomlEditRefused('the file could not be changed safely; change it by hand');
  const out = src.slice(0, entry.start) + m[1] + tomlKey(to) + m[3] + src.slice(entry.valueStart);
  const after = reread(out);
  const expected = structuredClone(before);
  const e = expected[table] as Obj;
  e[to] = e[from];
  delete e[from];
  return finish(out, after, expected, crlf);
}

/** The file read, and refused if it is not TOML, or if it holds `[table] key` in a form this does not edit. */
function prepare(text: string, table: string, key: string): { crlf: boolean; src: string; before: Obj; items: Item[] } {
  const crlf = text.includes('\r\n');
  const src = crlf ? text.replace(/\r\n/g, '\n') : text;
  let before: Obj;
  try {
    before = parse(src) as Obj;
  } catch (err) {
    throw new TomlEditRefused(`it is not valid TOML (${(err as Error).message.split('\n')[0]}); fix it by hand first`);
  }
  const items = scan(src);
  const byHand = `${table}.${key} is written in a form this cannot change (a dotted key or an inline table); change it by hand`;
  for (const it of items) {
    if (it.kind === 'entry' && it.table === '' && it.key[0] === table) throw new TomlEditRefused(byHand);
    if (it.kind === 'entry' && it.table === table && it.key.length > 1 && it.key[0] === key) throw new TomlEditRefused(byHand);
    if (it.kind === 'header' && it.name === table && it.array) throw new TomlEditRefused(byHand);
  }
  return { crlf, src, before, items };
}

function reread(out: string): Obj {
  try {
    return parse(out) as Obj;
  } catch {
    throw new TomlEditRefused('the file could not be changed safely; change it by hand');
  }
}

/** `out`, if it reads back as `expected`, with the file's line endings. */
function finish(out: string, after: Obj, expected: Obj, crlf: boolean): string {
  if (JSON.stringify(canonical(after)) !== JSON.stringify(canonical(expected))) throw new TomlEditRefused('the file could not be changed safely; change it by hand');
  return crlf ? out.replace(/\n/g, '\r\n') : out;
}

/** A key as TOML writes it: bare if it can be, else quoted (`"figures/plot.tex"`). */
export function tomlKey(key: string): string {
  return /^[A-Za-z0-9_-]+$/.test(key) ? key : tomlString(key);
}

/** `key = ` indented as the entry `like` is, and with its `=` in the same column if it lines them up. */
function entryPrefix(src: string, like: Entry, key: string): string {
  const prefix = src.slice(like.start, like.valueStart);
  const written = tomlKey(key);
  const m = /^([ \t]*)(.*?)([ \t]*)=([ \t]*)$/.exec(prefix);
  if (!m) return `${written} = `;
  const space = m[3]!;
  // `main   = …`: aligned; `main = …`: not
  const gap = space.length > 1 ? ' '.repeat(Math.max(1, m[2]!.length + space.length - written.length)) : space;
  return `${m[1]}${written}${gap}=${m[4]}`;
}

/** Take out the header of `table` if nothing is left under it but blank lines, and it has no comment. */
function dropEmptyTable(src: string, table: string): string {
  const items = scan(src);
  const h = items.findIndex((it) => it.kind === 'header' && it.name === table);
  if (h < 0) return src;
  const header = items[h] as Header;
  let j = h + 1;
  while (j < items.length && items[j]!.kind === 'other' && (items[j] as Other).blank) j++;
  if (header.comment || (j < items.length && items[j]!.kind !== 'header')) return src;
  const end = j < items.length ? items[j]!.start : src.length;
  let out = src.slice(0, header.start) + src.slice(end);
  // at the end of the file: no blank lines left behind
  if (end >= src.length) out = out.replace(/\n\s*$/, '\n');
  return out.trim() === '' ? '' : out;
}
