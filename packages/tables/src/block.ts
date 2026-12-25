/**
 * Blocks of cells copied and pasted (docs/25 §3.9, §4 row 1, stage 4): within a table, between
 * tables, and with spreadsheets (Excel, Numbers, Google Sheets, LibreOffice) both ways.
 *
 * - **Copy** (`copyBlock`) gives three things for one range:
 *   - `source`: each slot's LaTeX text ('' where a span covers the slot or the row is short), with
 *     the range's merged cells in `spans`;
 *   - `tsv`: the cells as plain text (detex.ts), tab-separated, as a spreadsheet wants;
 *   - `html`: a `<table data-texforge-cells="1">` with `colspan` and `rowspan` for `\multicolumn`
 *     and `\multirow`, a cell wholly `\textbf`/`\textit`/`\emph` carried as `<b>`/`<i>`, and each
 *     cell's exact LaTeX in a `data-latex` attribute, so that a paste into a TeXforge table takes
 *     the source exactly while a spreadsheet takes the text.
 * - **Reading the clipboard** (`readClipboard`): our own HTML gives the `data-latex` texts back
 *   exactly; other HTML goes through `clipboardHtmlTable` (when the plain text beside it is absent
 *   or tab-separated, as every spreadsheet's is), its text escaped (`escapeCell`) with bold and
 *   italic as `\textbf` and `\emph` where not every cell has them (the editor's paste, stage 2);
 *   plain text through `readDelimited` (tab-separated; comma- or semicolon-separated when it has
 *   several lines, no tab, and the separator is clear; else one cell per line), escaped. All three
 *   are bounded as the readers are (data.ts limits).
 * - **Paste** (`pasteBlock`) writes a block over a target range, as a spreadsheet does:
 *   - a one-cell target (or a target that is exactly one merged cell) takes the block at its
 *     corner, the table growing by rows at its end and columns at its right when the block reaches
 *     past them (`insertRow`, `insertColumn`, in the table's manner);
 *   - a one-cell block fills every cell of a larger target;
 *   - a block whose size divides the target's is tiled over it;
 *   - any other size is refused, with the sizes;
 *   - a merged cell of the table must lie inside the target, and the block must have no text in
 *     the slots it covers ("across a span boundary" is refused, with the cell); its text goes in
 *     the merged cell. A merged cell of the block where the table has plain cells is written as its
 *     text in the first cell, the others emptied (a notice says so);
 *   - every text is checked (range.ts `cellWriteProblem`): no bare `&`, row end, open group or
 *     comment that would break the table; text that is not a number is braced in an `S` column;
 *   - one result, its replacements minimal. A table whose `&` were lined up and are not after the
 *     paste is lined up again (finish.ts).
 */
import type { CellRange } from './cellrange.ts';
import { normalizeRange, rangeSize } from './cellrange.ts';
import type { Grid, GridCell, GridOptions } from './grid.ts';
import type { ParseOptions } from './parse.ts';
import type { EditResult } from './edit.ts';
import { insertColumn, insertRow, refuse, structureRefusal, takenBefore } from './edit.ts';
import type { CellWrite } from './cells.ts';
import { setCells } from './cells.ts';
import { finish } from './finish.ts';
import type { FinishOptions } from './finish.ts';
import { mannerOf } from './manner.ts';
import { readCell } from './numbers.ts';
import { numberOf } from './sort.ts';
import { escapeCell } from './write.ts';
import { argAt } from './scan.ts';
import type { DataSpan, ReadLimits } from './io/data.ts';
import { limitsWith } from './io/data.ts';
import type { HtmlCell, HtmlLimits } from './io/html.ts';
import { clipboardHtmlTable, decodeEntities, layoutHtmlRows } from './io/html.ts';
import { readDelimited, sniffSeparator, writeDelimited } from './io/csv.ts';
import type { DetexOptions } from './io/detex.ts';
import { detex } from './io/detex.ts';
import { cellRect, cellStartingAt, isSpan, rangeCells, rangeTexts, Steps, writesProblem } from './range.ts';

/** A block of cells: rows of LaTeX cell texts ('' in a slot a span covers), and its merged cells (top-left slot and size, relative to the block). */
export interface Block {
  cells: string[][];
  spans: DataSpan[];
}

export interface CopiedBlock extends Block {
  /** Each slot's LaTeX text (the same as `cells`). */
  source: string[][];
  /** Plain text, tab-separated, a line per row (each ending with `\n`). */
  tsv: string;
  /** `<table data-texforge-cells="1">…</table>`, after a `<meta charset="utf-8">`. */
  html: string;
}

/** The attribute that marks a table as a TeXforge copy, whose cells carry their LaTeX in `data-latex`. */
export const TEXFORGE_CELLS = 'data-texforge-cells';

// ---------------------------------------------------------------- copy

const escText = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const escAttr = (s: string): string => escText(s).replace(/"/g, '&quot;').replace(/\n/g, '&#10;').replace(/\r/g, '&#13;').replace(/\t/g, '&#9;');

/** Whether a cell's whole text is set bold or italic (`\textbf{…}`, `{\bfseries …}`, `\textit{…}`, `\emph{…}`, `{\itshape …}`), nested either way. */
export function emphasisOf(text: string): { bold: boolean; italic: boolean } {
  let t = text.trim();
  let bold = false;
  let italic = false;
  for (let k = 0; k < 4; k++) {
    const m = /^\\(textbf|textit|emph|textsl)\s*\{/.exec(t);
    if (m) {
      const a = argAt(t, m[0].length - 1);
      if (!a || a.span.to !== t.length) break;
      if (m[1] === 'textbf') bold = true;
      else italic = true;
      t = t.slice(a.inner.from, a.inner.to).trim();
      continue;
    }
    if (t.startsWith('{')) {
      const a = argAt(t, 0);
      const d = /^\{\s*\\(bfseries|itshape|slshape|em)(?![A-Za-z@])/.exec(t);
      if (!a || a.span.to !== t.length || !d) break;
      if (d[1] === 'bfseries') bold = true;
      else italic = true;
      t = t.slice(d[0].length, t.length - 1).trim();
      continue;
    }
    const d = /^\\(bfseries|itshape)(?![A-Za-z@])\s*/.exec(t);
    if (d) {
      if (d[1] === 'bfseries') bold = true;
      else italic = true;
      t = t.slice(d[0].length);
      continue;
    }
    break;
  }
  return { bold, italic };
}

/** The merged cells of a range, relative to it (a span reaching outside the range is cut to it). */
function spansIn(g: Grid, r: CellRange): DataSpan[] {
  const out: DataSpan[] = [];
  for (const c of rangeCells(g, r)) {
    if (!isSpan(c)) continue;
    const at = cellRect(g, c);
    if (at.top < r.top || at.left < r.left) continue; // its text is outside: its slots here are ''
    const rows = Math.min(at.bottom, r.bottom) - at.top + 1;
    const cols = Math.min(at.right, r.right) - at.left + 1;
    if (rows > 1 || cols > 1) out.push({ row: at.top - r.top, col: at.left - r.left, rows, cols });
  }
  return out;
}

/** The cells of a range as a block: each slot's text, and the range's merged cells (a span reaching in from outside gives '' and no span). */
export function rangeBlock(g: Grid, range: CellRange): Block {
  const r = normalizeRange(range);
  const cells = rangeTexts(g, r);
  // a row's first cell without the `{}` its place needs (a paste into a first cell adds it again)
  if (r.left === 0)
    for (const c of rangeCells(g, r)) {
      if (c.col !== 0) continue;
      const i = cellRect(g, c).top - r.top;
      const t = cells[i]?.[0];
      if (t !== undefined) cells[i]![0] = unguarded(g, c, t);
    }
  return { cells, spans: spansIn(g, r) };
}

/** A first cell's text without a leading `{}` that only keeps what comes before (a `\\`, a rule) from taking its start. */
function unguarded(g: Grid, c: GridCell, text: string): string {
  if (!text.startsWith('{}')) return text;
  const first = g.rows[c.row]?.row.cells[0];
  if (!first || g.table.text.slice(first.span.from, c.text.from).trim() !== '') return text;
  const next = text.slice(2).trimStart()[0];
  return next !== undefined && takenBefore(g, c.row).includes(next) ? text.slice(2) : text;
}

/** The cells of a range as a TeXforge block, plain text and HTML (for the clipboard). */
export function copyBlock(g: Grid, range: CellRange, o: DetexOptions = {}): CopiedBlock {
  const r = normalizeRange(range);
  const { cells: source, spans } = rangeBlock(g, r);
  const plain = source.map((row) => row.map((t) => (t === '' ? '' : detex(t, { ...o, markup: 'plain' }))));
  const tsv = writeDelimited(plain, { separator: '\t' });
  // HTML: a <td> where a cell starts in the range, nothing where a span of the range covers
  const covered = new Set<string>();
  for (const sp of spans) for (let i = 0; i < sp.rows; i++) for (let j = 0; j < sp.cols; j++) if (i || j) covered.add(`${sp.row + i},${sp.col + j}`);
  const lines: string[] = [];
  source.forEach((row, i) => {
    let tr = '<tr>';
    row.forEach((t, j) => {
      if (covered.has(`${i},${j}`)) return;
      const sp = spans.find((x) => x.row === i && x.col === j);
      const span = sp ? `${sp.cols > 1 ? ` colspan="${sp.cols}"` : ''}${sp.rows > 1 ? ` rowspan="${sp.rows}"` : ''}` : '';
      const e = emphasisOf(t);
      let shown = escText(plain[i]![j]!);
      if (e.italic && shown) shown = `<i>${shown}</i>`;
      if (e.bold && shown) shown = `<b>${shown}</b>`;
      tr += `<td${span} data-latex="${escAttr(t)}">${shown}</td>`;
    });
    lines.push(`${tr}</tr>`);
  });
  const html = `<meta charset="utf-8"><table ${TEXFORGE_CELLS}="1">${lines.join('')}</table>`;
  return { cells: source, source, spans, tsv, html };
}

// ---------------------------------------------------------------- reading the clipboard

export interface ClipboardInput {
  html?: string;
  text?: string;
}

export type ClipboardBlock = { ok: true; block: Block; from: 'texforge' | 'html' | 'text'; notices: string[] } | { ok: false; why: string };

const isSpace = (c: number): boolean => c === 32 || c === 9 || c === 10 || c === 13 || c === 12;

/**
 * The tag at `<` (index i): its lower-case name, whether it closes, its attributes; null when what
 * follows `<` is not a tag; `end: -1` when the tag runs to the input's end (nothing after it can be
 * read). Linear in the tag's length.
 */
function tagAt(s: string, i: number): { name: string; close: boolean; attrs: Map<string, string>; end: number } | null {
  let j = i + 1;
  const close = s[j] === '/';
  if (close) j++;
  const from = j;
  while (j < s.length && /[A-Za-z0-9]/.test(s[j]!)) j++;
  if (j === from) return null;
  const name = s.slice(from, j).toLowerCase();
  const attrs = new Map<string, string>();
  for (;;) {
    while (j < s.length && (isSpace(s.charCodeAt(j)) || s[j] === '/')) j++;
    if (j >= s.length) return { name, close, attrs, end: -1 };
    if (s[j] === '>') return { name, close, attrs, end: j + 1 };
    const k = j;
    while (j < s.length && !isSpace(s.charCodeAt(j)) && s[j] !== '=' && s[j] !== '>' && s[j] !== '/') j++;
    const key = s.slice(k, j).toLowerCase();
    while (j < s.length && isSpace(s.charCodeAt(j))) j++;
    let value = '';
    if (s[j] === '=') {
      j++;
      while (j < s.length && isSpace(s.charCodeAt(j))) j++;
      const q = s[j];
      if (q === '"' || q === "'") {
        const e = s.indexOf(q, j + 1);
        if (e < 0) return { name, close, attrs, end: -1 };
        value = s.slice(j + 1, e);
        j = e + 1;
      } else {
        const v = j;
        while (j < s.length && !isSpace(s.charCodeAt(j)) && s[j] !== '>') j++;
        value = s.slice(v, j);
      }
    }
    if (key && !attrs.has(key) && attrs.size < 64) attrs.set(key, decodeEntities(value));
  }
}

/**
 * A TeXforge copy's cells from clipboard HTML (the table marked `data-texforge-cells`), each slot's
 * text its `data-latex`; null when the HTML holds no such table, or a cell without `data-latex`
 * (then it is read as any HTML). Bounded: bytes, cells, columns, a cell's length, spans.
 */
export function readTexforgeHtml(html: string, limits: Partial<ReadLimits> = {}): { ok: true; block: Block } | { ok: false; why: string } | null {
  const L = limitsWith(limits);
  if (html.length > L.maxBytes) return { ok: false, why: `the HTML is larger than ${L.maxBytes} characters` };
  const mark = html.indexOf(TEXFORGE_CELLS);
  if (mark < 0) return null;
  const lower = html.slice(0, mark).toLowerCase();
  const open = lower.lastIndexOf('<table');
  if (open < 0) return null;
  const first = tagAt(html, open);
  if (!first || first.end < 0 || first.name !== 'table' || first.close || !first.attrs.has(TEXFORGE_CELLS) || first.end <= mark) return null;
  const rows: HtmlCell[][] = [];
  let row: HtmlCell[] | null = null;
  let cells = 0;
  for (let i = first.end; i < html.length; ) {
    const lt = html.indexOf('<', i);
    if (lt < 0) return null;
    const tag = tagAt(html, lt);
    if (!tag) {
      i = lt + 1;
      continue;
    }
    if (tag.end < 0) return null;
    i = tag.end;
    if (tag.name === 'table') {
      if (tag.close) break;
      return null; // a table inside: not ours
    }
    if (tag.name === 'tr' && !tag.close) {
      row = [];
      rows.push(row);
      if (rows.length > L.maxRows) return { ok: false, why: `the HTML has more than ${L.maxRows} rows` };
    } else if ((tag.name === 'td' || tag.name === 'th') && !tag.close) {
      const latex = tag.attrs.get('data-latex');
      if (latex === undefined) return null;
      if (latex.length > L.maxCellLength) return { ok: false, why: `a cell is longer than ${L.maxCellLength} characters` };
      if (++cells > L.maxCells) return { ok: false, why: `the HTML has more than ${L.maxCells} cells` };
      const span = (k: string): number => {
        const v = parseInt(tag.attrs.get(k) ?? '1', 10);
        return Number.isFinite(v) && v >= 1 ? Math.min(v, 1000) : 1;
      };
      if (!row) {
        row = [];
        rows.push(row);
      }
      row.push({ text: latex, bold: false, italic: false, header: tag.name === 'th', colspan: span('colspan'), rowspan: span('rowspan') });
    }
  }
  const laid = layoutHtmlRows(rows.filter((x) => x.length > 0), L);
  if (!laid.ok) return { ok: false, why: laid.why };
  const out: Block = { cells: [], spans: [] };
  laid.value.rows.forEach((r, ri) => {
    out.cells.push(
      r.map((sl, ci) => {
        if (!('cell' in sl)) return '';
        if (sl.cell.colspan > 1 || sl.cell.rowspan > 1) out.spans.push({ row: ri, col: ci, rows: sl.cell.rowspan, cols: sl.cell.colspan });
        return sl.cell.text;
      }),
    );
  });
  return { ok: true, block: out };
}

const clean = (s: string): string => s.replace(/[\s\u00a0]+/g, ' ').trim();

/**
 * What a paste carries, as LaTeX cell texts: a TeXforge copy exactly (its `data-latex`), other HTML
 * and plain text escaped. HTML comes first when the plain text beside it is absent or
 * tab-separated (a page copied from a browser has its own text beside its HTML).
 */
export function readClipboard(input: ClipboardInput, limits: Partial<HtmlLimits> = {}): ClipboardBlock {
  const text = input.text ?? '';
  if (input.html) {
    const ours = readTexforgeHtml(input.html, limits);
    if (ours) return ours.ok ? { ok: true, block: ours.block, from: 'texforge', notices: [] } : ours;
    if (text === '' || text.includes('\t')) {
      const r = clipboardHtmlTable(input.html, limits);
      if (r.ok) {
        const all = r.value.rows.flatMap((row) => row.flatMap((s) => ('cell' in s && s.cell.text !== '' ? [s.cell] : [])));
        const allBold = all.length > 0 && all.every((c) => c.bold);
        const allItalic = all.length > 0 && all.every((c) => c.italic);
        const block: Block = { cells: [], spans: [] };
        r.value.rows.forEach((row, ri) =>
          block.cells.push(
            row.map((sl, ci) => {
              if (!('cell' in sl)) return '';
              const c = sl.cell;
              if (c.colspan > 1 || c.rowspan > 1) block.spans.push({ row: ri, col: ci, rows: c.rowspan, cols: c.colspan });
              let t = escapeCell(c.text);
              if (t === '') return '';
              if (c.italic && !allItalic) t = `\\emph{${t}}`;
              if (c.bold && !allBold) t = `\\textbf{${t}}`;
              return t;
            }),
          ),
        );
        return { ok: true, block, from: 'html', notices: r.notices };
      }
    }
  }
  if (text === '') return { ok: false, why: 'the clipboard holds no cells' };
  if (text.length > limitsWith(limits).maxBytes) return { ok: false, why: `the text is larger than ${limitsWith(limits).maxBytes} characters` };
  const lines = text.replace(/(?:\r\n|\r|\n)+$/, '').split(/\r\n|\r|\n/);
  const sniffed = sniffSeparator(text);
  const sep = text.includes('\t') ? '\t' : lines.length > 1 && (sniffed === ',' || sniffed === ';') ? sniffed : null;
  if (sep === null) {
    // one cell per line (no separator: a word, a line, lines)
    if (lines.length > limitsWith(limits).maxRows) return { ok: false, why: `the text has more than ${limitsWith(limits).maxRows} lines` };
    return { ok: true, block: { cells: lines.map((l) => [escapeCell(clean(l))]), spans: [] }, from: 'text', notices: [] };
  }
  const r = readDelimited(text, { separator: sep, header: false, limits });
  if (!r.ok) return r;
  return { ok: true, block: { cells: r.value.rows.map((row) => row.map((t) => escapeCell(clean(t)))), spans: [] }, from: 'text', notices: r.notices };
}

// ---------------------------------------------------------------- writing a block

export interface WriteBlockOptions extends ParseOptions, GridOptions, FinishOptions {
  /** The block's merged cells must be the table's, slot for slot (fill): otherwise refused. */
  strict?: boolean;
}

export type BlockResult = EditResult & { rowsAdded?: number; columnsAdded?: number; notices?: string[] };

const asBlock = (b: Block | readonly (readonly string[])[]): Block => (isRows(b) ? { cells: b.map((r) => [...r]), spans: [] } : b);
const isRows = (b: Block | readonly (readonly string[])[]): b is readonly (readonly string[])[] => Array.isArray(b);

/** Whether a column is siunitx's `S` (its cells read as numbers). */
const sColumn = (g: Grid, col: number): boolean => {
  const e = g.table.columns[Math.min(col, g.table.columns.length - 1)]?.entry;
  return e?.letter === 'S' || e?.letter === 's';
};

/** Text written into an `S` column braced when it is not a number (as `pasteGrid` does), unless it stays as it was. */
function forColumn(g: Grid, col: number, text: string, now: string | null, inSpan: boolean): string {
  if (inSpan || text === now || !sColumn(g, col)) return text;
  const t = text.trim();
  if (t === '' || wholeGroup(t) || numberOf(text) !== null || readCell(text).kind === 'number') return text;
  return `{${text}}`;
}

/** Whether `t` is one brace group: its first `{` closes at its last character. */
function wholeGroup(t: string): boolean {
  if (!t.startsWith('{')) return false;
  let depth = 0;
  for (let i = 0; i < t.length; i++) {
    const ch = t[i];
    if (ch === '\\') i++;
    else if (ch === '{') depth++;
    else if (ch === '}' && --depth === 0) return i === t.length - 1;
  }
  return false;
}

/**
 * Write `block` with its top-left slot at (top, left), the table growing by rows at its end and
 * columns at its right when the block reaches past them. Merged cells as `pasteBlock` says.
 */
export function writeBlock(g: Grid, top: number, left: number, input: Block | readonly (readonly string[])[], o: WriteBlockOptions = {}): BlockResult {
  const block = asBlock(input);
  const h = block.cells.length;
  const w = Math.max(0, ...block.cells.map((r) => r.length));
  if (h === 0 || w === 0) return refuse('nothing to paste');
  if (top < 0 || top >= g.rows.length || left < 0 || left >= g.columns) return refuse('no cell there');
  if (g.table.begin === null) return refuse('not a table environment');
  if (g.uncounted) return refuse('the column spec cannot be counted');
  const text = (i: number, j: number): string => block.cells[i]?.[j] ?? '';
  const rowsAdded = Math.max(0, top + h - g.rows.length);
  const columnsAdded = Math.max(0, left + w - g.columns);
  if (rowsAdded || columnsAdded) {
    const why = structureRefusal(g);
    if (why) return refuse(why);
  }
  const notices = new Set<string>();
  const inGrid: CellRange = { top, left, bottom: Math.min(g.rows.length, top + h) - 1, right: Math.min(g.columns, left + w) - 1 };
  for (let r = inGrid.top; r <= inGrid.bottom; r++) if (g.rows[r]!.shown) return refuse(`row ${r + 1} is shown, not editable: ${g.rows[r]!.shown}`);
  // the block's spans, by their top-left slot, and the slots they cover
  const blockSpan = new Map<string, DataSpan>();
  const blockCovered = new Set<string>();
  for (const sp of block.spans) {
    blockSpan.set(`${sp.row},${sp.col}`, sp);
    for (let i = 0; i < sp.rows; i++) for (let j = 0; j < sp.cols; j++) if (i || j) blockCovered.add(`${sp.row + i},${sp.col + j}`);
  }
  const writes: CellWrite[] = [];
  const s = g.table.text;
  const own = (c: GridCell): string => s.slice(c.text.from, c.text.to);
  // the table's cells there: a merged one must lie inside, with no text in the block where it covers
  const handled = new Set<GridCell>();
  for (const c of rangeCells(g, inGrid)) {
    handled.add(c);
    const at = cellRect(g, c);
    const i = at.top - top;
    const j = at.left - left;
    if (isSpan(c)) {
      if (at.top < inGrid.top || at.left < inGrid.left || at.bottom > top + h - 1 || at.right > left + w - 1) {
        return refuse(`the merged cell at row ${at.top + 1}, column ${at.left + 1} reaches outside the cells written`);
      }
      for (let a = 0; a < at.bottom - at.top + 1; a++)
        for (let b = 0; b < at.right - at.left + 1; b++) {
          if (!a && !b) continue;
          if (text(i + a, j + b) !== '') return refuse(`row ${at.top + a + 1}, column ${at.left + b + 1} would get text, but the table's merged cell at row ${at.top + 1}, column ${at.left + 1} covers it`);
        }
      const sp = blockSpan.get(`${i},${j}`);
      const same = sp !== undefined && sp.rows === at.bottom - at.top + 1 && sp.cols === at.right - at.left + 1;
      if (!same && o.strict) return refuse(`the cells are merged differently (row ${at.top + 1}, column ${at.left + 1})`);
      if (!same && sp) notices.add('merged cells are pasted as their text in their first cell');
    } else {
      const sp = blockSpan.get(`${i},${j}`);
      if (sp && (sp.rows > 1 || sp.cols > 1)) {
        if (o.strict) return refuse(`the cells are merged differently (row ${at.top + 1}, column ${at.left + 1})`);
        notices.add('merged cells are pasted as their text in their first cell');
      }
      if (blockCovered.has(`${i},${j}`) && o.strict) return refuse(`the cells are merged differently (row ${at.top + 1}, column ${at.left + 1})`);
    }
    // compared without a first cell's guard: setCells puts it back where the place needs it
    const now = c.col === 0 ? unguarded(g, c, own(c)) : own(c);
    const t = forColumn(g, c.col, text(i, j), now, c.colSpan > 1 || c.cell.multicolumn !== undefined || c.whole !== undefined);
    if (t !== now) writes.push({ row: c.row, col: c.col, text: t });
  }
  // short rows' absent slots
  for (let r = inGrid.top; r <= inGrid.bottom; r++)
    for (let col = inGrid.left; col <= inGrid.right; col++) {
      if (g.slots[r]![col]!.kind !== 'absent') continue;
      const t = forColumn(g, col, text(r - top, col - left), '', false);
      if (blockSpan.has(`${r - top},${col - left}`) && o.strict) return refuse(`the cells are merged differently (row ${r + 1}, column ${col + 1})`);
      if (t !== '') writes.push({ row: r, col, text: t });
    }
  const bad = writesProblem(g, writes);
  if (bad) return refuse(bad);
  const steps = new Steps(g, o);
  const why = steps.step(setCells(g, writes));
  if (why) return refuse(why);
  if (block.spans.some((sp) => sp.row + top >= g.rows.length || sp.col + left >= g.columns)) {
    if (o.strict) return refuse('the cells are merged differently past the table’s end');
    notices.add('merged cells are pasted as their text in their first cell');
  }
  // new columns at the right, their text in the rows there already
  for (let k = 0; k < columnsAdded; k++) {
    const cur = steps.grid;
    const at = cur.columns;
    const texts = cur.rows.map((_, r) => (r >= top && r < top + h ? forColumn(cur, at, text(r - top, at - left), null, false) : ''));
    const bad2 = writesProblem(cur, texts.map((t, r) => ({ row: r, col: at, text: t })));
    if (bad2) return refuse(bad2);
    const why2 = steps.step(insertColumn(cur, at, { side: 'right', cells: texts }));
    if (why2) return refuse(why2);
  }
  // new rows at the end, with their text
  for (let k = 0; k < rowsAdded; k++) {
    const cur = steps.grid;
    const i = g.rows.length + k - top;
    const texts = Array.from({ length: cur.columns }, (_, c) => (c >= left && c < left + w ? forColumn(cur, c, text(i, c - left), null, false) : ''));
    const bad3 = writesProblem(cur, texts.map((t, c) => ({ row: cur.rows.length, col: c, text: t })));
    if (bad3) return refuse(bad3);
    const why3 = steps.step(insertRow(cur, cur.rows.length, { cells: texts }));
    if (why3) return refuse(why3);
  }
  let r: EditResult = steps.result();
  // lined up before and not after: lined up again
  if (r.ok && r.replacements.length && mannerOf(g).aligned && !mannerOf(steps.grid).aligned) r = finish(g, r, o);
  const extra = { ...(rowsAdded ? { rowsAdded } : {}), ...(columnsAdded ? { columnsAdded } : {}), ...(notices.size ? { notices: [...notices] } : {}) };
  return r.ok ? { ...r, ...extra } : r;
}

/** A block repeated `down` × `across` times. */
function tile(b: Block, down: number, across: number): Block {
  const h = b.cells.length;
  const w = Math.max(0, ...b.cells.map((r) => r.length));
  const cells: string[][] = [];
  for (let i = 0; i < h * down; i++) cells.push(Array.from({ length: w * across }, (_, j) => b.cells[i % h]?.[j % w] ?? ''));
  const spans: DataSpan[] = [];
  for (let a = 0; a < down; a++) for (let c = 0; c < across; c++) for (const sp of b.spans) spans.push({ ...sp, row: sp.row + a * h, col: sp.col + c * w });
  return { cells, spans };
}

/**
 * Paste a block over a target range, as a spreadsheet does (see the module's comment): at a one-cell
 * target's corner (growing the table), filling a larger target with a one-cell block, tiling a
 * target whose size the block's divides; other sizes refused.
 */
export function pasteBlock(g: Grid, target: CellRange, input: Block | readonly (readonly string[])[], o: WriteBlockOptions = {}): BlockResult {
  const block = asBlock(input);
  const t = normalizeRange(target);
  const h = block.cells.length;
  const w = Math.max(0, ...block.cells.map((r) => r.length));
  if (h === 0 || w === 0) return refuse('nothing to paste');
  if (t.top < 0 || t.left < 0 || t.top >= g.rows.length || t.left >= g.columns) return refuse('no cell there');
  const { rows: H, columns: W } = rangeSize(t);
  // a target that is one cell, merged or not, takes the block at its corner (a one-cell block goes into the cell)
  const one = cellStartingAt(g, t.top, t.left);
  const oneAt = one ? cellRect(g, one) : null;
  const single = (H === 1 && W === 1) || (oneAt !== null && oneAt.top === t.top && oneAt.left === t.left && oneAt.bottom === t.bottom && oneAt.right === t.right);
  if (single && !(h === 1 && w === 1 && oneAt)) return writeBlock(g, t.top, t.left, block, o);
  const into = single && oneAt ? oneAt : t;
  if (into.bottom >= g.rows.length || into.right >= g.columns) return refuse('the range reaches outside the table');
  if (h === 1 && w === 1) {
    // one text into every cell of the range
    const t = into;
    const why = fillRefusal(g, t);
    if (why) return refuse(why);
    const writes: CellWrite[] = [];
    const s = g.table.text;
    for (const c of rangeCells(g, t)) {
      const now = s.slice(c.text.from, c.text.to);
      const x = forColumn(g, c.col, block.cells[0]![0]!, now, isSpan(c));
      if (x !== now) writes.push({ row: c.row, col: c.col, text: x });
    }
    for (let r = t.top; r <= t.bottom; r++)
      for (let col = t.left; col <= t.right; col++) if (g.slots[r]![col]!.kind === 'absent' && block.cells[0]![0] !== '') writes.push({ row: r, col, text: forColumn(g, col, block.cells[0]![0]!, '', false) });
    const bad = writesProblem(g, writes);
    if (bad) return refuse(bad);
    const steps = new Steps(g, o);
    const why2 = steps.step(setCells(g, writes));
    if (why2) return refuse(why2);
    let r: EditResult = steps.result();
    if (r.ok && r.replacements.length && mannerOf(g).aligned && !mannerOf(steps.grid).aligned) r = finish(g, r, o);
    return r;
  }
  if (H % h !== 0 || W % w !== 0) return refuse(`the ${h} × ${w} cells copied do not tile the ${H} × ${W} cells selected: select one cell, or a multiple of the copy’s size`);
  return writeBlock(g, t.top, t.left, tile(block, H / h, W / w), o);
}

/** Why a range may not take one text in every cell: a shown row, a merged cell reaching outside it. */
function fillRefusal(g: Grid, t: CellRange): string | null {
  if (g.table.begin === null) return 'not a table environment';
  if (g.uncounted) return 'the column spec cannot be counted';
  for (let r = t.top; r <= t.bottom; r++) if (g.rows[r]!.shown) return `row ${r + 1} is shown, not editable: ${g.rows[r]!.shown}`;
  for (const c of rangeCells(g, t)) {
    const at = cellRect(g, c);
    if (at.top < t.top || at.left < t.left || at.bottom > t.bottom || at.right > t.right) return `the merged cell at row ${at.top + 1}, column ${at.left + 1} reaches outside the cells written`;
  }
  return null;
}
