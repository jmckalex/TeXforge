/**
 * Tables on the clipboard (docs/09 §7, "Tables from a spreadsheet"): the grid of cells a paste
 * carries, read from the HTML a spreadsheet puts on the clipboard (Excel, Numbers, Google Sheets,
 * LibreOffice, a table copied from a web page) or from tab- or comma-separated text. No DOM: the
 * HTML is read by packages/tables' clipboard reader (io/html.ts `clipboardHtmlTable`), linear in
 * the HTML's length and bounded, so that the same code runs in the window and in the tests.
 *
 * What a cell keeps is the text it shows (never a formula: Excel's `x:fmla`, Google Sheets'
 * `data-sheets-formula` and LibreOffice's `sdval` are left aside), with its line breaks made
 * spaces; whether the source says all of it is bold or italic (`<b>`, `<strong>`, `<i>`, `<em>`,
 * `font-weight`, `font-style`, inline or through a class of the HTML's `<style>`); whether it is a
 * `<th>`; and how many columns and rows it covers.
 */

import { clipboardHtmlTable } from '@texforge/tables';

export interface TableCell {
  /** The text the cell shows: blank space collapsed, line breaks made spaces, trimmed. */
  text: string;
  bold: boolean;
  italic: boolean;
  /** A `<th>` (a header cell, by the source's own word). */
  header: boolean;
  colspan: number;
  rowspan: number;
}

/** A slot of the grid: a cell that starts there, or a place a merged cell covers. */
export type TableSlot = { cell: TableCell } | { covered: { row: number; col: number } };

/** A rectangular grid of slots, every row as long as the widest. */
export interface TableGrid {
  rows: TableSlot[][];
  /** Where it came from: HTML (spans, bold, italic, `<th>` known), or delimited text. */
  source: 'html' | 'tsv' | 'csv';
}

export const isCell = (s: TableSlot | undefined): s is { cell: TableCell } => s !== undefined && 'cell' in s;

/** The grid's number of columns. */
export const columnsOf = (g: TableGrid): number => g.rows[0]?.length ?? 0;

/** A cell of delimited text. */
function plainCell(text: string): TableCell {
  return { text: cleanText(text), bold: false, italic: false, header: false, colspan: 1, rowspan: 1 };
}

/** Line breaks made spaces, runs of blank space one space, the ends trimmed. */
function cleanText(s: string): string {
  return s.replace(/[\s\u00a0]+/g, ' ').trim();
}

/** Every cell's text empty. */
function allEmpty(g: TableGrid): boolean {
  return g.rows.every((r) => r.every((s) => !isCell(s) || s.cell.text === ''));
}

// ---------------------------------------------------------------- delimited text

/**
 * Fields of delimited text, as a spreadsheet writes them: a field may be quoted (`"…"`, a quote
 * doubled inside), and then holds delimiters and line breaks. Line ends are `\r\n`, `\n` or `\r`;
 * one at the very end ends the last row. Null when a quote is left open.
 */
export function splitDelimited(text: string, sep: string): string[][] | null {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let i = 0;
  const n = text.length;
  let fieldStart = true;
  while (i < n) {
    const c = text[i]!;
    if (fieldStart && c === '"') {
      // a quoted field: to the closing quote, a doubled quote standing for one
      let j = i + 1;
      let value = '';
      for (;;) {
        if (j >= n) return null;
        const d = text[j]!;
        if (d === '"') {
          if (text[j + 1] === '"') {
            value += '"';
            j += 2;
            continue;
          }
          j++;
          break;
        }
        value += d;
        j++;
      }
      // text after the closing quote before the delimiter: kept, as spreadsheets read it
      while (j < n && text[j] !== sep && text[j] !== '\n' && text[j] !== '\r') value += text[j++];
      field = value;
      i = j;
      fieldStart = false;
      continue;
    }
    if (c === sep) {
      row.push(field);
      field = '';
      fieldStart = true;
      i++;
      continue;
    }
    if (c === '\n' || c === '\r') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
      fieldStart = true;
      i += c === '\r' && text[i + 1] === '\n' ? 2 : 1;
      continue;
    }
    field += c;
    fieldStart = false;
    i++;
  }
  if (!fieldStart || field !== '' || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

/** Text that is LaTeX already (a tabular's rows copied from a source): never read as a table. */
function looksLikeLatex(text: string): boolean {
  return /\\\\\s*(?:\[[^\]\n]*\])?\s*$/m.test(text) || /\\(?:begin|end)\s*\{/.test(text) || /\\(?:hline|toprule|midrule|bottomrule|multicolumn)\b/.test(text);
}

export interface ShapeOptions {
  /** The fewest rows (default 2). */
  minRows?: number;
  /** The fewest columns (default 2). */
  minColumns?: number;
}

/**
 * Tab-separated text as a spreadsheet copies it: every row with the same number of tabs, at least
 * `minRows` rows of `minColumns` cells, no column empty in every row (text indented with tabs is
 * not a table), and not LaTeX already. Null otherwise: the text is pasted as text.
 */
export function tsvGrid(text: string, o: ShapeOptions = {}): TableGrid | null {
  if (!text.includes('\t') || looksLikeLatex(text)) return null;
  const minRows = o.minRows ?? 2;
  const minColumns = o.minColumns ?? 2;
  const consistent = (rows: string[][] | null): rows is string[][] =>
    rows !== null && rows.length >= minRows && rows[0]!.length >= minColumns && rows.every((r) => r.length === rows[0]!.length);
  let rows = splitDelimited(text, '\t');
  // a quote at a field's start that is not a spreadsheet's quoting: the fields as they stand
  if (!consistent(rows)) rows = text.replace(/(\r\n|\r|\n)$/, '').split(/\r\n|\r|\n/).map((l) => l.split('\t'));
  if (!consistent(rows)) return null;
  const width = rows[0]!.length;
  for (let c = 0; c < width; c++) if (rows.every((r) => cleanText(r[c]!) === '')) return null;
  const grid: TableGrid = { source: 'tsv', rows: rows.map((r) => r.map((f) => ({ cell: plainCell(f) }))) };
  return allEmpty(grid) ? null : grid;
}

/**
 * Delimited text of any kind, for Paste as Table: tabs, semicolons (a CSV where the comma is the
 * decimal mark), commas or bars, whichever splits the most rows into the same number of fields
 * (two at least); a single column when none does. Short rows are filled with empty cells.
 */
export function delimitedGrid(text: string): TableGrid | null {
  if (text.trim() === '') return null;
  let best: { rows: string[][]; score: number; sep: string } | null = null;
  for (const sep of ['\t', ';', ',', '|']) {
    if (!text.includes(sep)) continue;
    const rows = splitDelimited(text, sep);
    if (!rows || rows.length === 0) continue;
    const counts = new Map<number, number>();
    for (const r of rows) counts.set(r.length, (counts.get(r.length) ?? 0) + 1);
    const [width, often] = [...counts.entries()].sort((a, b) => b[1] - a[1] || b[0] - a[0])[0]!;
    if (width < 2) continue;
    // rows of the usual width count; a tab-separated text wins ties (it is a spreadsheet's)
    const score = often * 100 + (sep === '\t' ? 1 : 0);
    if (!best || score > best.score) best = { rows, score, sep };
  }
  const rows = best?.rows ?? text.replace(/(\r\n|\r|\n)$/, '').split(/\r\n|\r|\n/).map((l) => [l]);
  const width = Math.max(...rows.map((r) => r.length));
  const grid: TableGrid = {
    source: best?.sep === '\t' ? 'tsv' : 'csv',
    rows: rows.map((r) => Array.from({ length: width }, (_, k) => ({ cell: plainCell(r[k] ?? '') }))),
  };
  return allEmpty(grid) ? null : grid;
}

// ---------------------------------------------------------------- HTML

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0', ensp: '\u2002', emsp: '\u2003', thinsp: '\u2009',
  ndash: '\u2013', mdash: '\u2014', minus: '\u2212', lsquo: '\u2018', rsquo: '\u2019', sbquo: '\u201a', ldquo: '\u201c', rdquo: '\u201d',
  bdquo: '\u201e', hellip: '\u2026', bull: '\u2022', middot: '\u00b7', times: '\u00d7', divide: '\u00f7', plusmn: '\u00b1', deg: '\u00b0',
  micro: '\u00b5', para: '\u00b6', sect: '\u00a7', copy: '\u00a9', reg: '\u00ae', trade: '\u2122', euro: '\u20ac', pound: '\u00a3',
  yen: '\u00a5', cent: '\u00a2', laquo: '\u00ab', raquo: '\u00bb', iexcl: '\u00a1', iquest: '\u00bf', shy: '\u00ad', frac12: '\u00bd',
  frac14: '\u00bc', frac34: '\u00be', sup2: '\u00b2', sup3: '\u00b3', permil: '\u2030', prime: '\u2032', Prime: '\u2033',
  auml: 'ä', ouml: 'ö', uuml: 'ü', Auml: 'Ä', Ouml: 'Ö', Uuml: 'Ü', szlig: 'ß', eacute: 'é', egrave: 'è', ecirc: 'ê', aacute: 'á',
  agrave: 'à', acirc: 'â', iacute: 'í', oacute: 'ó', uacute: 'ú', ntilde: 'ñ', Ntilde: 'Ñ', ccedil: 'ç', Ccedil: 'Ç', Eacute: 'É',
  aring: 'å', Aring: 'Å', aelig: 'æ', AElig: 'Æ', oslash: 'ø', Oslash: 'Ø',
};

/** HTML's character references decoded (numeric, and the common named ones); others kept as written. */
export function decodeEntities(s: string): string {
  if (!s.includes('&')) return s;
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]*);?/gi, (m, name: string) => {
    if (name[0] === '#') {
      const code = name[1] === 'x' || name[1] === 'X' ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : m;
    }
    return NAMED_ENTITIES[name] ?? m;
  });
}

/**
 * The table of clipboard HTML: one table and nothing else (text outside it means the copy was of
 * a page with a table in it, which is pasted as text), no table inside a cell, at least one cell
 * with text. Rows copied without their `<table>` count as one.
 */
export function htmlGrid(html: string): TableGrid | null {
  // packages/tables' reader: linear and bounded (the HTML is untrusted), the same grid as this module's reader gave
  const r = clipboardHtmlTable(html);
  if (!r.ok) return null;
  return { source: 'html', rows: r.value.rows.map((row) => row.map((s): TableSlot => ('cell' in s ? { cell: (({ align: _, ...c }) => c)(s.cell) } : s))) };
}

// ---------------------------------------------------------------- what a paste carries

export interface ClipboardData {
  html?: string;
  text?: string;
}

export interface ClipboardOptions extends ShapeOptions {
  /** Paste as Table: any delimited text (CSV included), and any table shape. */
  explicit?: boolean;
}

/**
 * The table a paste carries, or null for text. HTML with a table comes first, when the plain
 * text beside it is tab-separated too (as every spreadsheet's is; a page whose code view is a
 * table puts its lines without tabs) or absent. Then tab-separated text. Comma-separated text only
 * when asked for (Paste as Table): commas are common in prose. The shape (`minRows`,
 * `minColumns`) holds for both, unless `explicit`.
 */
export function clipboardTable(data: ClipboardData, o: ClipboardOptions = {}): TableGrid | null {
  const text = data.text ?? '';
  const minRows = o.explicit ? 1 : (o.minRows ?? 2);
  const minColumns = o.explicit ? 1 : (o.minColumns ?? 2);
  const shaped = (g: TableGrid | null): TableGrid | null => (g && g.rows.length >= minRows && columnsOf(g) >= minColumns ? g : null);
  if (data.html && (o.explicit || text === '' || text.includes('\t'))) {
    const g = shaped(htmlGrid(data.html));
    if (g) return g;
  }
  if (o.explicit) return shaped(delimitedGrid(text));
  return shaped(tsvGrid(text, { minRows, minColumns }));
}
