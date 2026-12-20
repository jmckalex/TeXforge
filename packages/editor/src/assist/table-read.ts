/**
 * Tables on the clipboard (docs/09 §7, "Tables from a spreadsheet"): the grid of cells a paste
 * carries, read from the HTML a spreadsheet puts on the clipboard (Excel, Numbers, Google Sheets,
 * LibreOffice, a table copied from a web page) or from tab- or comma-separated text. No DOM: the
 * HTML is read by a small tolerant reader of its own, so that the same code runs in the window
 * and in the tests.
 *
 * What a cell keeps is the text it shows (never a formula: Excel's `x:fmla`, Google Sheets'
 * `data-sheets-formula` and LibreOffice's `sdval` are left aside), with its line breaks made
 * spaces; whether the source says all of it is bold or italic (`<b>`, `<strong>`, `<i>`, `<em>`,
 * `font-weight`, `font-style`, inline or through a class of the HTML's `<style>`); whether it is a
 * `<th>`; and how many columns and rows it covers.
 */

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

interface Tag {
  name: string;
  close: boolean;
  selfClosing: boolean;
  attrs: Map<string, string>;
}

/** A tag's attributes: quoted with `"` or `'`, unquoted (`width=87`, Excel's and LibreOffice's), or bare (`x:num`). */
function parseAttrs(s: string): Map<string, string> {
  const out = new Map<string, string>();
  const re = /([^\s=/>"']+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>"']+)))?/g;
  for (let m = re.exec(s); m !== null; m = re.exec(s)) {
    const key = m[1]!.toLowerCase();
    if (!out.has(key)) out.set(key, decodeEntities(m[2] ?? m[3] ?? m[4] ?? ''));
  }
  return out;
}

/** A CSS declaration list as a map of lower-case properties to values. */
function declarations(css: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const part of css.split(';')) {
    const k = part.indexOf(':');
    if (k < 0) continue;
    out.set(part.slice(0, k).trim().toLowerCase(), part.slice(k + 1).trim().toLowerCase());
  }
  return out;
}

interface Look {
  bold?: boolean;
  italic?: boolean;
  hidden?: boolean;
}

/** What declarations say of weight, slant and display (the `font` shorthand too). */
function lookOf(d: Map<string, string>): Look {
  const look: Look = {};
  const weight = d.get('font-weight');
  if (weight !== undefined) look.bold = /^(bold|bolder|[6-9]00)\b/.test(weight);
  const style = d.get('font-style');
  if (style !== undefined) look.italic = /^(italic|oblique)\b/.test(style);
  const font = d.get('font');
  if (font !== undefined) {
    if (look.bold === undefined && /(^|\s)(bold|bolder|[6-9]00)(\s|$)/.test(font)) look.bold = true;
    if (look.italic === undefined && /(^|\s)(italic|oblique)(\s|$)/.test(font)) look.italic = true;
  }
  if (d.get('display') === 'none') look.hidden = true;
  return look;
}

/**
 * The class rules of a `<style>` element: for each class name, what its rules say of weight and
 * slant (Excel's `.xl65 {font-weight:700;}`, the Cocoa writer's `p.p1 {font: bold 12px …}`).
 */
function classRules(css: string, into: Map<string, Look>): void {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, '').replace(/<!--|-->/g, '');
  const re = /([^{}]+)\{([^{}]*)\}/g;
  for (let m = re.exec(text); m !== null; m = re.exec(text)) {
    const look = lookOf(declarations(m[2]!));
    if (look.bold === undefined && look.italic === undefined && look.hidden === undefined) continue;
    for (const sel of m[1]!.split(',')) {
      const last = sel.trim().split(/\s+|>/).pop() ?? '';
      const cls = /\.([A-Za-z0-9_-]+)$/.exec(last)?.[1];
      if (cls) into.set(cls, { ...into.get(cls), ...look });
    }
  }
}

const BLOCK_IN_CELL = new Set(['p', 'div', 'li', 'tr', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'pre', 'blockquote']);
const VOID = new Set(['br', 'col', 'img', 'meta', 'link', 'hr', 'input', 'wbr', 'area', 'base', 'source']);

interface OpenCell {
  cell: TableCell;
  /** Each run of text, and whether it was bold and italic. */
  runs: Array<{ text: string; bold: boolean; italic: boolean }>;
}

interface Frame {
  name: string;
  bold: boolean;
  italic: boolean;
  hidden: boolean;
}

/** What a table of the HTML holds, and what text stood outside every table. */
interface HtmlRead {
  tables: Array<{ rows: TableCell[][]; nested: boolean }>;
  outside: string;
  /** `<tr>` met outside any `<table>` (a fragment of rows). */
  looseRows: TableCell[][];
}

function readHtml(html: string): HtmlRead {
  // Windows' clipboard format puts a header (`Version:0.9`, `StartHTML:…`) before the markup
  const src = /^\s*Version:\d/.test(html) ? html.slice(Math.max(0, html.indexOf('<'))) : html;
  const classes = new Map<string, Look>();
  const out: HtmlRead = { tables: [], outside: '', looseRows: [] };
  const stack: Frame[] = [{ name: '#root', bold: false, italic: false, hidden: false }];
  let tableDepth = 0;
  let current: { rows: TableCell[][]; nested: boolean } | null = null;
  let row: TableCell[] | null = null;
  let cell: OpenCell | null = null;
  let inHead = false;
  const top = (): Frame => stack[stack.length - 1]!;
  const lookFor = (tag: Tag): Look => {
    const look: Look = {};
    for (const cls of (tag.attrs.get('class') ?? '').split(/\s+/)) {
      const r = classes.get(cls);
      if (r) Object.assign(look, Object.fromEntries(Object.entries(r).filter(([, v]) => v !== undefined)));
    }
    const inline = tag.attrs.get('style');
    if (inline) Object.assign(look, Object.fromEntries(Object.entries(lookOf(declarations(inline))).filter(([, v]) => v !== undefined)));
    return look;
  };
  const text = (t: string): void => {
    if (top().hidden || inHead) return;
    if (cell) cell.runs.push({ text: t, bold: top().bold, italic: top().italic });
    else if (tableDepth === 0) out.outside += t;
  };
  const endCell = (): void => {
    if (!cell) return;
    const c = cell;
    cell = null;
    const joined = cleanText(c.runs.map((r) => r.text).join(''));
    const shown = c.runs.filter((r) => r.text.replace(/[\s\u00a0]/g, '') !== '');
    c.cell.text = joined;
    c.cell.bold = shown.length > 0 && shown.every((r) => r.bold);
    c.cell.italic = shown.length > 0 && shown.every((r) => r.italic);
    (row ??= []).push(c.cell);
  };
  const endRow = (): void => {
    endCell();
    if (row === null) return;
    if (current) current.rows.push(row);
    else out.looseRows.push(row);
    row = null;
  };
  /** Pop the frames above the innermost one named in `names`. */
  const popAbove = (names: readonly string[]): void => {
    for (let k = stack.length - 1; k > 0; k--) {
      if (!names.includes(stack[k]!.name)) continue;
      stack.length = k + 1;
      return;
    }
  };
  const popTo = (name: string): void => {
    for (let k = stack.length - 1; k > 0; k--) {
      if (stack[k]!.name !== name) continue;
      stack.length = k;
      return;
    }
  };

  const lower = src.toLowerCase();
  const tagAt = /<(\/?)([A-Za-z][A-Za-z0-9:_-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>/y;
  let i = 0;
  const n = src.length;
  while (i < n) {
    const lt = src.indexOf('<', i);
    const end = lt < 0 ? n : lt;
    if (end > i) text(decodeEntities(src.slice(i, end)));
    if (lt < 0) break;
    i = lt;
    if (src.startsWith('<!--', i)) {
      const close = src.indexOf('-->', i + 4);
      i = close < 0 ? n : close + 3;
      continue;
    }
    if (src[i + 1] === '!' || src[i + 1] === '?') {
      // a doctype, `<![endif]>`, a processing instruction
      const close = src.indexOf('>', i);
      i = close < 0 ? n : close + 1;
      continue;
    }
    tagAt.lastIndex = i;
    const m = tagAt.exec(src);
    if (!m) {
      text('<');
      i++;
      continue;
    }
    i += m[0].length;
    const tag: Tag = { name: m[2]!.toLowerCase(), close: m[1] === '/', selfClosing: /\/\s*$/.test(m[3]!), attrs: parseAttrs(m[3]!) };
    const name = tag.name;
    if (!tag.close && (name === 'style' || name === 'script' || name === 'title' || name === 'xml')) {
      const close = lower.indexOf(`</${name}`, i);
      const body = src.slice(i, close < 0 ? n : close);
      if (name === 'style') classRules(body, classes);
      i = close < 0 ? n : src.indexOf('>', close) + 1 || n;
      continue;
    }
    if (name === 'head') {
      inHead = !tag.close;
      continue;
    }
    if (tag.close) {
      if (name === 'td' || name === 'th') endCell();
      else if (name === 'tr') endRow();
      else if (name === 'table') {
        endRow();
        if (tableDepth > 0) {
          tableDepth--;
          if (tableDepth === 0 && current) {
            out.tables.push(current);
            current = null;
          }
        }
      } else if (cell && BLOCK_IN_CELL.has(name)) cell.runs.push({ text: ' ', bold: false, italic: false });
      popTo(name);
      continue;
    }
    // an opening tag
    if (name === 'table') {
      if (tableDepth > 0 && current) current.nested = true;
      if (tableDepth === 0) current = { rows: [], nested: false };
      tableDepth++;
    }
    if (tableDepth > 1) {
      // a table inside a cell: its text is the cell's (the whole is not taken as a table anyway)
      if (name === 'br' || BLOCK_IN_CELL.has(name) || name === 'td' || name === 'th') text(' ');
      continue;
    }
    if (name === 'tr') {
      endRow();
      row = [];
      // a row left open (`</tr>` may be left out): its frames go
      popAbove(['table', 'tbody', 'thead', 'tfoot']);
    }
    if (name === 'td' || name === 'th') {
      endCell();
      if (row === null) row = [];
      // a cell left open (`</td>` may be left out): its frames go, so nothing of its look carries over
      popAbove(['tr', 'table', 'tbody', 'thead', 'tfoot']);
      const span = (k: string): number => {
        const v = parseInt(tag.attrs.get(k) ?? '1', 10);
        return Number.isFinite(v) && v >= 1 ? Math.min(v, 1000) : 1;
      };
      const look = lookFor(tag);
      const parent = top();
      const hidden = parent.hidden || look.hidden === true;
      if (!hidden) {
        cell = {
          cell: { text: '', bold: false, italic: false, header: name === 'th', colspan: span('colspan'), rowspan: span('rowspan') },
          runs: [],
        };
      }
      stack.push({ name, bold: look.bold ?? parent.bold, italic: look.italic ?? parent.italic, hidden });
      continue;
    }
    if (name === 'br') {
      text(' ');
      continue;
    }
    if (cell && BLOCK_IN_CELL.has(name)) cell.runs.push({ text: ' ', bold: false, italic: false });
    if (VOID.has(name) || tag.selfClosing) continue;
    const look = lookFor(tag);
    const parent = top();
    const bold = name === 'b' || name === 'strong' ? true : (look.bold ?? parent.bold);
    const italic = name === 'i' || name === 'em' ? true : (look.italic ?? parent.italic);
    stack.push({ name, bold, italic, hidden: parent.hidden || look.hidden === true });
  }
  endRow();
  if (current) out.tables.push(current);
  return out;
}

/** Rows of cells laid out on a grid: spans placed as a browser places them, short rows filled. */
export function layoutRows(rows: TableCell[][], source: TableGrid['source']): TableGrid | null {
  const grid: Array<Array<TableSlot | undefined>> = [];
  rows.forEach((cells, r) => {
    grid[r] ??= [];
    let col = 0;
    for (const cell of cells) {
      while (grid[r]![col] !== undefined) col++;
      for (let dr = 0; dr < cell.rowspan; dr++) {
        // a row span reaches no further than the rows there are (as a browser draws it)
        if (r + dr >= rows.length) {
          cell.rowspan = dr;
          break;
        }
        const target = (grid[r + dr] ??= []);
        for (let dc = 0; dc < cell.colspan; dc++) {
          target[col + dc] = dr === 0 && dc === 0 ? { cell } : { covered: { row: r, col } };
        }
      }
      col += cell.colspan;
    }
  });
  const width = Math.max(0, ...grid.map((r) => r.length));
  if (grid.length === 0 || width === 0) return null;
  const empty = (): TableSlot => ({ cell: { text: '', bold: false, italic: false, header: false, colspan: 1, rowspan: 1 } });
  return { source, rows: grid.map((r) => Array.from({ length: width }, (_, k) => r[k] ?? empty())) };
}

/**
 * The table of clipboard HTML: one table and nothing else (text outside it means the copy was of
 * a page with a table in it, which is pasted as text), no table inside a cell, at least one cell
 * with text. Rows copied without their `<table>` count as one.
 */
export function htmlGrid(html: string): TableGrid | null {
  if (!/<t[rdh][\s>]/i.test(html)) return null;
  const read = readHtml(html);
  if (read.outside.replace(/[\s\u00a0]/g, '') !== '') return null;
  const tables = read.tables.filter((t) => t.rows.length > 0);
  let rows: TableCell[][];
  if (tables.length === 1 && read.looseRows.length === 0) {
    if (tables[0]!.nested) return null;
    rows = tables[0]!.rows;
  } else if (tables.length === 0 && read.looseRows.length > 0) rows = read.looseRows;
  else return null;
  rows = rows.filter((r) => r.length > 0);
  const grid = layoutRows(rows, 'html');
  return grid && !allEmpty(grid) ? grid : null;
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
