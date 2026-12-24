/**
 * Delimited text, read and written (docs/25 §4, stage 9): CSV by RFC 4180 (fields quoted with `"`,
 * a quote doubled inside, separators and line breaks inside quotes), TSV, and the `;` and `|`
 * files spreadsheets write where the comma is the decimal mark. The separator is sniffed from the
 * first 64 KiB when not given, the header row guessed (values.ts), each column's kind found.
 *
 * Reading is lenient as spreadsheets are: text after a closing quote is kept, a quote inside an
 * unquoted field is a character, a quote left open runs to the end of the file (with a notice),
 * blank lines are skipped. It is bounded: bytes, rows, columns, cells, a cell's length and time
 * (data.ts `ReadLimits`); past any of them the read stops with the reason, never a partial table.
 */
import type { DataGrid, Deadline, IoResult, ReadLimits } from './data.ts';
import { deadline, done, fail, limitsWith, rectangular } from './data.ts';
import type { Encoding } from './text.ts';
import { decodeText } from './text.ts';
import { columnKinds, guessHeader } from './values.ts';

export type Separator = ',' | ';' | '\t' | '|';

export const SEPARATORS: readonly Separator[] = ['\t', ';', ',', '|'];

export interface DelimitedOptions {
  /** Sniffed when not given. */
  separator?: Separator;
  /** Whether the first row is a header; guessed when not given. */
  header?: boolean;
  limits?: Partial<ReadLimits>;
}

export interface DelimitedTable extends DataGrid {
  separator: Separator;
  /** The encoding the bytes were read in ('utf-8' for text given as a string). */
  encoding: Encoding;
}

/**
 * The records of delimited text: each a list of fields. `limits` bound rows, fields per record and
 * a field's length; past one, the reason. A quote left open is reported in `open` (the record it
 * started in), its field running to the end.
 */
export function splitRecords(text: string, sep: string, limits: ReadLimits, clock: Deadline = deadline(limits.timeLimitMs)): IoResult<string[][]> {
  const rows: string[][] = [];
  const notices: string[] = [];
  const n = text.length;
  let row: string[] = [];
  let i = 0;
  const pushField = (f: string): string | null => {
    if (f.length > limits.maxCellLength) return `a cell in row ${rows.length + 1} is longer than ${limits.maxCellLength} characters`;
    if (row.length >= limits.maxColumns) return `row ${rows.length + 1} has more than ${limits.maxColumns} columns`;
    row.push(f);
    return null;
  };
  const pushRow = (): string | null => {
    // a blank line (one empty field) is skipped
    if (!(row.length === 1 && row[0] === '')) {
      if (rows.length >= limits.maxRows) return `the file has more than ${limits.maxRows} rows`;
      rows.push(row);
      if ((rows.length & 4095) === 0 && clock.over()) return 'the file took too long to read';
    }
    row = [];
    return null;
  };
  while (i <= n) {
    // a field starts at i
    let field: string;
    if (text.charCodeAt(i) === 34 /* " */) {
      let j = i + 1;
      const parts: string[] = [];
      let from = j;
      let closed = false;
      while (j < n) {
        const q = text.indexOf('"', j);
        if (q < 0) break;
        if (text.charCodeAt(q + 1) === 34) {
          parts.push(text.slice(from, q + 1));
          j = q + 2;
          from = j;
          continue;
        }
        parts.push(text.slice(from, q));
        j = q + 1;
        closed = true;
        break;
      }
      if (!closed) {
        parts.push(text.slice(from));
        notices.push(`a quote opened in row ${rows.length + 1} is not closed: the rest of the file is in that cell`);
        j = n;
      }
      // text after the closing quote, up to the separator or line end, is kept
      let k = j;
      while (k < n) {
        const c = text[k]!;
        if (c === sep || c === '\n' || c === '\r') break;
        k++;
      }
      if (k > j) parts.push(text.slice(j, k));
      field = parts.join('');
      i = k;
    } else {
      let k = i;
      while (k < n) {
        const c = text[k]!;
        if (c === sep || c === '\n' || c === '\r') break;
        k++;
      }
      field = text.slice(i, k);
      i = k;
    }
    const e = pushField(field);
    if (e) return fail(e);
    if (i >= n) {
      const r = pushRow();
      if (r) return fail(r);
      break;
    }
    const c = text[i]!;
    if (c === sep) {
      i++;
      continue;
    }
    // a line end: \r\n, \n or \r; one at the very end ends the last row
    i += c === '\r' && text[i + 1] === '\n' ? 2 : 1;
    const r = pushRow();
    if (r) return fail(r);
    if (i >= n) break;
  }
  return done(rows, notices);
}

/**
 * The separator of delimited text: of tab, `;`, `,` and `|`, the one that splits the most rows of
 * the first 64 KiB into the same number of fields (two at least), in that order when tied (a tab
 * is rarely data; `;` files hold decimal commas). Null when none splits rows in two.
 */
export function sniffSeparator(text: string): Separator | null {
  let sample = text.length > 65_536 ? text.slice(0, 65_536) : text;
  if (sample.length < text.length) {
    const nl = sample.lastIndexOf('\n');
    if (nl > 0) sample = sample.slice(0, nl);
  }
  const limits = limitsWith({ maxRows: 2_000, maxColumns: 10_000, maxCellLength: 65_536, timeLimitMs: 1_000 });
  let best: { sep: Separator; score: number } | null = null;
  for (const sep of SEPARATORS) {
    if (!sample.includes(sep)) continue;
    const r = splitRecords(sample, sep, limits);
    if (!r.ok || r.value.length === 0) continue;
    const counts = new Map<number, number>();
    for (const row of r.value) counts.set(row.length, (counts.get(row.length) ?? 0) + 1);
    const [width, often] = [...counts.entries()].sort((a, b) => b[1] - a[1] || b[0] - a[0])[0]!;
    if (width < 2) continue;
    const score = often / r.value.length;
    if (!best || score > best.score + 1e-9) best = { sep, score };
  }
  return best?.sep ?? null;
}

/**
 * Delimited text (bytes in any encoding text.ts reads, or a string) as a grid: rectangular, short
 * rows padded with empty cells, the separator sniffed and the header guessed unless given, each
 * column's kind. Cell text is as the file has it (blanks kept), quotes undone.
 */
export function readDelimited(input: Uint8Array | string, o: DelimitedOptions = {}): IoResult<DelimitedTable> {
  try {
    const limits = limitsWith(o.limits);
    const clock = deadline(limits.timeLimitMs);
    if (input.length > limits.maxBytes) return fail(`the file is larger than ${limits.maxBytes} bytes`);
    const { text, encoding } = typeof input === 'string' ? { text: input, encoding: 'utf-8' as Encoding } : decodeText(input);
    const notices: string[] = [];
    if (encoding === 'windows-1252') notices.push('the file is not UTF-8: read as Windows-1252');
    const sep = o.separator ?? sniffSeparator(text) ?? ',';
    const r = splitRecords(text, sep, limits, clock);
    if (!r.ok) return r;
    notices.push(...r.notices);
    const { rows, columns } = rectangular(r.value);
    if (rows.length * columns > limits.maxCells) return fail(`the table has more than ${limits.maxCells} cells`);
    const widths = new Set(r.value.map((x) => x.length));
    if (widths.size > 1) notices.push(`rows have from ${Math.min(...widths)} to ${columns} cells: short rows are filled with empty cells`);
    const header = o.header === undefined ? guessHeader(rows, columns) : o.header && rows.length > 0 ? 1 : 0;
    return done({ rows, columns, spans: [], header, align: Array.from({ length: columns }, () => null), kinds: columnKinds(rows, columns, header), separator: sep, encoding }, notices);
  } catch (e) {
    // a last guard: nothing above should throw
    return fail(`the file could not be read (${e instanceof Error ? e.message : String(e)})`);
  }
}

export interface WriteDelimitedOptions {
  /** Default `,`. */
  separator?: string;
  /**
   * How a field holding the separator is protected: `rfc4180` quotes it with `"` (a quote doubled),
   * also a field holding a quote or a line break; `braces` wraps it in `{…}`, as csvsimple and
   * pgfplotstable read (a line break becomes a space). Default `rfc4180`.
   */
  quoting?: 'rfc4180' | 'braces';
  /** Default `\n`; `\r\n` is RFC 4180's. Every row ends with one. */
  lineEnd?: string;
  /**
   * A field that a spreadsheet would take as a formula (`=`, `@`, a tab or carriage return first,
   * or `+`/`-` not starting a number) gets a `'` first. Off by default: it changes the data.
   */
  formulaGuard?: boolean;
}

const FORMULA = /^[=@\t\r]|^[+-](?![\d.])/;

/** Rows of fields as delimited text. */
export function writeDelimited(rows: readonly (readonly string[])[], o: WriteDelimitedOptions = {}): string {
  const sep = o.separator ?? ',';
  const lineEnd = o.lineEnd ?? '\n';
  const field = (f: string): string => {
    let t = f;
    if (o.formulaGuard && FORMULA.test(t)) t = `'${t}`;
    if (o.quoting === 'braces') {
      const flat = t.replace(/\r\n|\r|\n/g, ' ');
      return flat.includes(sep) || (sep === ' ' && flat === '') ? `{${flat}}` : flat;
    }
    return t.includes(sep) || t.includes('"') || t.includes('\n') || t.includes('\r') ? `"${t.replace(/"/g, '""')}"` : t;
  };
  return rows.map((r) => r.map(field).join(sep) + lineEnd).join('');
}
