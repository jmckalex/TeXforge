/**
 * The logical grid (docs/25 §2.2): a table's rows of cells laid out on slots, with spans, the rules
 * between rows, longtable's sections, and what the parse cannot vouch for.
 *
 * - Columns come from the spec (expanded). A row's cells take slots left to right, `\multicolumn{n}`
 *   taking n. A row with fewer cells than columns has absent slots (TeX leaves them empty; no text
 *   is there to edit until one is written). A row with more is a problem: TeX stops with "Extra
 *   alignment tab".
 * - `\multirow{n}` covers the slots of the n − 1 rows below (above, for a negative n) in its
 *   columns. Those rows still hold cells of their own in the source, usually empty: they are
 *   covered, and their text is kept.
 * - Rules sit on boundaries: boundary k is above logical row k (k = rows: below the last).
 * - A row is shown, not editable, when the parse cannot say where its cells are: it holds a command
 *   that the document defines to write `&` or `\\`, a command that reads rows from elsewhere
 *   (`\input`, `\csvreader`…), or more cells than there are columns.
 */
import type { Cell, Lead, Row, Table } from './parse.ts';
import { dataRows, isEmptyRow } from './parse.ts';
import { argAt, csAt, csEnd, groupEnd, skipSpaces } from './scan.ts';
import type { Span } from './scan.ts';
import { assumedLetters, specCountable } from './spec.ts';
import type { TblrGrid } from './tblr-grid.ts';
import { applyTblrSpans } from './tblr-grid.ts';
import { readSelector } from './tblr-spec.ts';

export type Section = 'body' | 'firsthead' | 'head' | 'foot' | 'lastfoot' | 'kill';

export interface GridCell {
  /** Logical row and first slot. */
  row: number;
  col: number;
  colSpan: number;
  /** 1, or the multirow's rows (counted downwards; an upward one is placed at its top row). */
  rowSpan: number;
  /** The source cell. */
  cell: Cell;
  /** The text an edit of the cell's text replaces: the multicolumn's or multirow's last argument's inside, or the content. */
  text: Span;
  /** A cell that spans every column by itself: longtable's `\caption` row (longtable makes it a `\multicolumn` of all columns). */
  whole?: 'caption';
}

export type Slot = { kind: 'cell'; cell: GridCell } | { kind: 'spanned'; by: GridCell } | { kind: 'covered'; by: GridCell; own: GridCell | null } | { kind: 'absent' };

export interface GridRow {
  /** Index into `table.rows`. */
  source: number;
  row: Row;
  section: Section;
  cells: GridCell[];
  /** Why the row is shown, not editable; null when editable. */
  shown: string | null;
}

export interface Rule {
  /** The lead command (`hline`, `cline`, `toprule`, `cmidrule`, `addlinespace`, …). */
  name: string;
  lead: Lead;
  /** 0-based first and last column, for a partial rule. */
  cols?: [number, number];
  /** Index into `table.rows` of the row whose lead holds it. */
  source: number;
}

export interface Grid {
  table: Table;
  /** Columns from the spec; for a table whose spec cannot be counted, the most cells in a row. */
  columns: number;
  /** The spec could not be counted (a macro in it): columns is a guess from the rows. */
  uncounted: boolean;
  /** Column letters assumed to be one column each (not known to the parser nor defined in the document). */
  assumed: string[];
  rows: GridRow[];
  /** rows × columns. */
  slots: Slot[][];
  /** rows + 1 boundaries, each with its rules in order. */
  boundaries: Rule[][];
  /** Other lead commands (colours, page breaks) are rules too, by name; these are the rows' `\rowcolor`s. */
  problems: string[];
  /** A tabularray table laid out with its spans (tblr-grid.ts); absent for other tables and for a tblr table's flat grid. */
  tblr?: TblrGrid;
}

export interface GridOptions {
  /** Commands the document defines whose bodies write `&`, `\\` or a rule (macrosIn): a row holding one is shown. */
  rowMakers?: ReadonlyMap<string, string>;
  /** A tblr table's grid without its spans, each source cell in its own slot (the tblr edits work on its body this way). */
  flat?: boolean;
}

/** tabularray's commands that stand at a cell's start: laid out (spans) or kept, not reasons to show the row, in a tblr table. */
const TBLR_COMMANDS: ReadonlySet<string> = new Set(['SetCell', 'SetCells', 'SetColumn', 'SetColumns', 'SetVline', 'SetVlines', 'vline', 'rline', 'vborder']);

/** Commands that read rows from elsewhere, or make them. */
const ROW_SOURCES: Readonly<Record<string, string>> = {
  input: 'rows read from a file by \\input',
  include: 'rows read from a file by \\include',
  csvreader: 'rows written by \\csvreader',
  csvloop: 'rows written by \\csvloop',
  DTLforeach: 'rows written by \\DTLforeach',
  'DTLforeach*': 'rows written by \\DTLforeach',
  foreach: 'rows written by \\foreach',
  pgfplotsforeachungrouped: 'rows written by a pgfplots loop',
  forcsvlist: 'rows written by \\forcsvlist',
  xintFor: 'rows written by \\xintFor',
  whiledo: 'rows written by \\whiledo',
  loop: 'rows written by \\loop',
  Block: "nicematrix's \\Block, whose span the parse does not lay out",
  SetCell: "tabularray's \\SetCell, whose span the parse does not lay out",
};

/**
 * The commands a text defines (`\newcommand`, `\def` and relatives) whose body writes `&`, `\\`,
 * `\tabularnewline` or a rule at its own level: name → what it writes.
 */
export function rowMakersIn(s: string): Map<string, string> {
  const out = new Map<string, string>();
  const re = /\\(?:(?:re)?newcommand\*?|providecommand\*?|DeclareRobustCommand\*?|NewDocumentCommand|RenewDocumentCommand|DeclareDocumentCommand|[gex]?def)\s*\{?\s*\\([A-Za-z@]+)\s*\}?/g;
  for (let m = re.exec(s); m; m = re.exec(s)) {
    let k = re.lastIndex;
    // skip the argument count, defaults or parameter text up to the body's brace
    for (let n = 0; n < 4; n++) {
      k = skipSpaces(s, k);
      if (s[k] === '[') {
        const g = groupEnd(s, k);
        if (g < 0) break;
        k = g;
      } else if (s[k] === '{' && /NewDocumentCommand|RenewDocumentCommand|DeclareDocumentCommand/.test(m[0]) && n === 0) {
        const g = groupEnd(s, k); // xparse's argument spec
        if (g < 0) break;
        k = g;
      } else break;
    }
    while (k < s.length && s[k] !== '{' && s[k] !== '\n' && /[#\d\s]/.test(s[k]!)) k++;
    if (s[k] !== '{') continue;
    const a = argAt(s, k);
    if (!a) continue;
    const body = s.slice(a.inner.from, a.inner.to);
    const what = topLevelWrites(body);
    if (what) out.set(m[1]!, what);
    re.lastIndex = a.span.to;
  }
  return out;
}

/** What a body writes at its own level that ends a cell or row, or rules: `&`, `\\`, … (null: none). */
function topLevelWrites(body: string): string | null {
  let depth = 0;
  for (let i = 0; i < body.length; i++) {
    const c = body[i]!;
    if (c === '%') {
      const nl = body.indexOf('\n', i);
      i = nl < 0 ? body.length : nl;
    } else if (c === '{') depth++;
    else if (c === '}') depth--;
    else if (c === '\\') {
      const name = csAt(body, i);
      if (name === null) break;
      if (depth === 0 && (name === '\\' || name === 'tabularnewline' || name === 'cr')) return '\\\\';
      if (depth === 0 && (name === 'hline' || name === 'toprule' || name === 'midrule' || name === 'bottomrule' || name === 'cline')) return `\\${name}`;
      if (name === 'begin') {
        // an environment in the body (a whole table): its & are its own
        const close = body.indexOf('\\end', i);
        if (close > i) i = close + 3;
        continue;
      }
      i = csEnd(i, name) - 1;
    } else if (c === '&' && depth === 0) return '&';
  }
  return null;
}

/** Commands used at the table's own level of a cell's text (not inside its braces). */
function* commandsIn(s: string, sp: Span): Generator<{ name: string; at: number }> {
  for (let i = sp.from; i < sp.to; i++) {
    const c = s[i]!;
    if (c === '\\') {
      const name = csAt(s, i);
      if (name === null) return;
      yield { name, at: i };
      i = csEnd(i, name) - 1;
    } else if (c === '%') {
      const nl = s.indexOf('\n', i);
      i = nl < 0 || nl > sp.to ? sp.to : nl;
    }
  }
}

/** Environments whose `\caption` is a row of its own, a `\multicolumn` of all the columns. */
const LONG_CAPTIONS = new Set(['longtable', 'longtable*', 'xltabular']);

/** Row ends that begin with `\crcr`: with nothing before them since the last row end, they make no row. */
const CRCR_ENDS = new Set(['crcr', 'endhead', 'endfirsthead', 'endfoot', 'endlastfoot']);

/** Whether a source row is a row of the alignment (not only rules, nor a `\crcr` kind of end with nothing before it). */
export function isRow(r: Row): boolean {
  if (r.cells.length === 0) return false;
  return !(r.end && CRCR_ENDS.has(r.end.kind) && isEmptyRow(r));
}

const isLetterAt = (s: string, i: number): boolean => /[A-Za-z@]/.test(s[i] ?? '');

const SECTION_OF: Readonly<Record<string, Section>> = { endfirsthead: 'firsthead', endhead: 'head', endfoot: 'foot', endlastfoot: 'lastfoot' };

/** The logical grid of a parsed table. */
export function gridOf(t: Table, o: GridOptions = {}): Grid {
  const s = t.text;
  const problems: string[] = [];
  const counted = t.begin !== null && t.specArg !== null && specCountable(t.spec);
  const rows: GridRow[] = [];
  // longtable: the rows before \endfirsthead, \endhead … are that section's (marked when the end is met)
  let pending: GridRow[] = [];
  t.rows.forEach((r, source) => {
    if (!isRow(r)) {
      const end = r.end?.kind;
      if (end && SECTION_OF[end]) {
        for (const p of pending) p.section = SECTION_OF[end]!;
        pending = [];
      }
      return;
    }
    const gr: GridRow = { source, row: r, section: 'body', cells: [], shown: null };
    rows.push(gr);
    pending.push(gr);
    const end = r.end?.kind;
    if (end && SECTION_OF[end]) {
      for (const p of pending) p.section = SECTION_OF[end]!;
      pending = [];
    } else if (end === 'kill') gr.section = 'kill';
    // shown: commands that write cells or rows
    for (const c of r.cells) {
      for (const { name } of commandsIn(s, c.content)) {
        if (gr.shown) break;
        const maker = o.rowMakers?.get(name);
        if (maker) gr.shown = `\\${name} writes ${maker} (its definition in the document)`;
        else if (ROW_SOURCES[name] && !(t.tblr && TBLR_COMMANDS.has(name))) gr.shown = ROW_SOURCES[name]!;
      }
      if (c.multicolumn && c.multicolumn.n === null && !gr.shown) gr.shown = 'a \\multicolumn whose count is not a number';
    }
  });
  const widest = Math.max(0, ...rows.map((r) => r.row.cells.reduce((k, c) => k + (c.multicolumn?.n ?? 1), 0)));
  // a tblr table without a colspec has the columns its rows have (tabularray counts them)
  const bodyCounted = t.tblr !== undefined && t.tblr.colspec === null;
  const columns = bodyCounted ? widest : counted ? t.columns.length : widest;
  const slots: Slot[][] = rows.map(() => Array.from({ length: columns }, (): Slot => ({ kind: 'absent' })));
  rows.forEach((gr, ri) => {
    let col = 0;
    const caption = LONG_CAPTIONS.has(t.env) && gr.row.cells.length === 1 && s.startsWith('\\caption', gr.row.cells[0]!.content.from) && !isLetterAt(s, gr.row.cells[0]!.content.from + 8);
    for (const cell of gr.row.cells) {
      const span = caption ? Math.max(1, columns) : Math.max(1, cell.multicolumn?.n ?? 1);
      const text = cell.multirow ? cell.multirow.body.inner : cell.multicolumn ? cell.multicolumn.body.inner : cell.commands ? { from: Math.min(cell.content.to, skipSpaces(s, cell.commands.to, cell.content.to)), to: cell.content.to } : cell.content;
      const g: GridCell = { row: ri, col, colSpan: span, rowSpan: 1, cell, text };
      if (caption) g.whole = 'caption';
      gr.cells.push(g);
      if (col + span > columns) {
        if (!gr.shown) gr.shown = `more cells than the spec's ${columns} column${columns === 1 ? '' : 's'} (TeX stops with an error)`;
      } else {
        slots[ri]![col] = { kind: 'cell', cell: g };
        for (let k = 1; k < span; k++) slots[ri]![col + k] = { kind: 'spanned', by: g };
      }
      col += span;
    }
  });
  // multirow coverage
  rows.forEach((gr, ri) => {
    for (const g of gr.cells) {
      const n = g.cell.multirow?.n;
      if (!n || n === 1 || n === -1 || n === 0) continue;
      const [top, bottom] = n > 0 ? [ri, ri + n - 1] : [ri + n + 1, ri];
      if (top < 0 || bottom >= rows.length) {
        problems.push(`row ${ri + 1}: \\multirow{${n}} reaches past the table`);
        continue;
      }
      g.rowSpan = bottom - top + 1;
      for (let r = top; r <= bottom; r++) {
        if (r === ri) continue;
        for (let k = 0; k < g.colSpan && g.col + k < columns; k++) {
          const here = slots[r]![g.col + k]!;
          const own = here.kind === 'cell' ? here.cell : here.kind === 'spanned' ? here.by : null;
          slots[r]![g.col + k] = { kind: 'covered', by: g, own };
        }
      }
    }
  });
  // rules on boundaries: the lead of row k's source row is boundary k's; the tail's is the last
  const boundaries: Rule[][] = Array.from({ length: rows.length + 1 }, () => []);
  let b = 0;
  t.rows.forEach((r, source) => {
    for (const l of r.lead) {
      if (l.kind !== 'lead') continue;
      const rule: Rule = { name: l.name, lead: l, source };
      if (l.range) rule.cols = [l.range.from - 1, l.range.to - 1];
      else if (t.tblr && (l.name === 'cline' || l.name === 'cmidrule')) {
        // tabularray's `\cline{2}`: one column
        const a = l.args.find((x) => s[x.span.from] === '{');
        const it = a ? readSelector(s, a.inner) : [];
        if (it.length === 1 && it[0]!.kind === 'one' && it[0]!.at.kind === 'number') rule.cols = [it[0]!.at.n - 1, it[0]!.at.n - 1];
      }
      boundaries[b]!.push(rule);
    }
    if (isRow(r)) b++;
  });
  if (!counted && !bodyCounted && t.begin !== null && t.specArg !== null) problems.push('the column spec cannot be counted');
  const g: Grid = { table: t, columns, uncounted: !counted && !bodyCounted, assumed: assumedLetters(t.spec), rows, slots, boundaries, problems };
  if (t.tblr && !o.flat) g.tblr = applyTblrSpans(g);
  return g;
}

/** The grid cell at a slot (the one spanning or covering it is not returned: only a cell that starts there or a covered cell's own). */
export function cellAt(g: Grid, row: number, col: number): GridCell | null {
  const sl = g.slots[row]?.[col];
  if (!sl) return null;
  if (sl.kind === 'cell') return sl.cell;
  if (sl.kind === 'covered') return sl.own && sl.own.col === col ? sl.own : null;
  return null;
}

/** The grid cell whose slots include (row, col): the spanning or covering one too. */
export function cellOver(g: Grid, row: number, col: number): GridCell | null {
  const sl = g.slots[row]?.[col];
  if (!sl) return null;
  if (sl.kind === 'cell') return sl.cell;
  if (sl.kind === 'spanned') return sl.by;
  if (sl.kind === 'covered') return sl.by;
  return null;
}

/** Rules that draw lines (not spaces or colours). */
export const LINE_RULES: ReadonlySet<string> = new Set(['hline', 'firsthline', 'lasthline', 'hdashline', 'toprule', 'midrule', 'bottomrule', 'cline', 'cmidrule', 'cdashline', 'Xcline', 'Xhline', 'specialrule', 'hhline']);
export const BOOKTABS_RULES: ReadonlySet<string> = new Set(['toprule', 'midrule', 'bottomrule', 'cmidrule', 'specialrule', 'addlinespace', 'morecmidrules']);

/** Whether the table's rows are all editable and its columns counted. */
export function fullyEditable(g: Grid): boolean {
  return !g.uncounted && g.rows.every((r) => r.shown === null);
}

/** The data rows of the table in order (re-exported for edits). */
export { dataRows };
