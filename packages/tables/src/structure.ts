/**
 * Merging and splitting over rows and both ways, and a single cell's alignment (docs/25 §3.6, §3.7;
 * stage 5).
 *
 * - **Merge a range** (`mergeRange`): the cells of a rectangle become one.
 *   - Across columns only: `\multicolumn{n}{spec}{text}`.
 *   - Down only: `\multirow{m}{*}{text}` in the top cell (or the bottom one, `anchor: 'bottom'`,
 *     with a negative count: colortbl paints each row's background after the row above, so a
 *     coloured table keeps the text in its last row), the other cells emptied.
 *   - Both: `\multicolumn{n}{spec}{\multirow{m}{*}{text}}` in that row and `\multicolumn{n}{spec}{}`
 *     in the others, the standard idiom.
 *
 *   The texts of the cells are joined with a space, in reading order. The spec takes the first
 *   column's alignment and its `>{…}`/`<{…}` (a `>{$}c<{$}` column stays mathematics, a
 *   `>{\bfseries}` one bold), and repeats the rules and separators of the range's outer boundaries:
 *   the left one only at the table's left edge, since a rule between two columns belongs to the
 *   column on its left. A full rule between the merged rows becomes partial rules over the other
 *   columns, in its own family: `\hline` → `\cline`, `\midrule` → `\cmidrule` (its width kept),
 *   makecell's `\Xhline` → `\Xcline`, arydshln's `\hdashline` → `\cdashline`, written one after
 *   another with nothing between. A partial rule that crosses the range is cut round it.
 *   Refused: a doubled rule, a rule under the range alone, a rule that would vanish (the range
 *   spans every column), a rule with no partial form (`\specialrule`, `\hhline`), a merged cell
 *   reaching out of the range, a short row, `\verb` or a line break in a cell, a `\multirow` alone in
 *   siunitx's `S` column.
 * - **Split** (`splitMerged`): the merged cell over a slot becomes its cells again: its text in its
 *   first (top-left) cell, `\multicolumn{n}{…}{}` in the other rows back to n empty cells. With
 *   `rules: 'join'` (the default) partial rules interrupted exactly at the cell (one ending just
 *   left of it and one starting just right of it, of the same command and options, with only
 *   blanks between; or one reaching the table's edge) are joined again: into the full rule when
 *   they then cross every column. Merge then split gives the text back byte for byte when the cells
 *   other than the first were empty.
 * - **A cell's alignment** (`setCellAlignment`): `\multicolumn{1}{r}{text}`, with the column's
 *   decorations and the boundary rules repeated (§3.7); a paragraph column keeps its width with
 *   `>{\raggedleft\arraybackslash}`. A `\multicolumn` there already has its letter changed. `null`
 *   takes a `\multicolumn{1}` away again: the inverse.
 */
import type { Grid, GridCell } from './grid.ts';
import { cellOver, LINE_RULES } from './grid.ts';
import type { Lead } from './parse.ts';
import { mannerOf } from './manner.ts';
import type { EditResult, Replacement } from './edit.ts';
import { guardMoved, guardText, ok, refuse, sepParts, structureRefusal, takenBefore, withPackages } from './edit.ts';
import { boundaryTexts } from './merge.ts';
import { breaksLinesIn, setCells } from './cells.ts';
import type { CellWrite } from './cells.ts';
import { finish } from './finish.ts';
import type { FinishOptions } from './finish.ts';
import { alignmentOf } from './align-column.ts';
import type { SpecEntry } from './spec.ts';
import { asText, cellIsMath, fromText, MATH_TABLES } from './mathcells.ts';
import type { ColumnType } from './spec.ts';
import { ALIGNING, columnParts, paragraphAlignment, partsMath, withoutAligning } from './columnparts.ts';
import { tblrCellAlignmentOf, tblrMergeRange, tblrSetCellAlignment, tblrSplitMerged } from './tblr-style.ts';

type ColumnEntry = Extract<SpecEntry, { kind: 'column' }>;

/** A rectangle of slots, rows and columns 0-based and inclusive. */
export interface CellRange {
  top: number;
  left: number;
  bottom: number;
  right: number;
}

/** The rows and columns a grid cell takes (an upward `\multirow` reaches above its own row). */
export interface CellExtent {
  cell: GridCell;
  top: number;
  bottom: number;
  left: number;
  right: number;
}

export function extentOf(c: GridCell): CellExtent {
  const n = c.cell.multirow?.n ?? 1;
  const top = c.rowSpan > 1 && n < 0 ? c.row - c.rowSpan + 1 : c.row;
  return { cell: c, top, bottom: top + c.rowSpan - 1, left: c.col, right: c.col + c.colSpan - 1 };
}

/** The range normalised (corners in any order). */
export const rangeOf = (r: CellRange): CellRange => ({ top: Math.min(r.top, r.bottom), bottom: Math.max(r.top, r.bottom), left: Math.min(r.left, r.right), right: Math.max(r.left, r.right) });

/** Commands that read their argument verbatim: TeX refuses them inside another command's argument. */
const VERBATIM = /\\(?:verb|Verb|lstinline|mintinline|spverb)(?![A-Za-z@])/;

/** Why the texts may not go into a `\multicolumn`'s or `\multirow`'s argument, or null. */
export function argumentRefusal(...texts: string[]): string | null {
  if (texts.some((t) => VERBATIM.test(t))) return 'a cell holds \\verb, which TeX refuses inside the merged cell’s argument';
  if (texts.some(breaksLinesIn)) return 'a cell breaks its lines with \\\\: merged, the break would end the row';
  return null;
}

const textOf = (g: Grid, c: GridCell): string => g.table.text.slice(c.text.from, c.text.to);

// ---------------------------------------------------------------- column specs for one cell

const COMMAND = { l: '\\raggedright', c: '\\centering', r: '\\raggedleft' } as const;
const PARAGRAPH = new Set(['p', 'm', 'b']);

/** A column's `>{…}` and `<{…}` as written, alignment commands taken out (a part left empty goes). */
export function decorations(s: string, e: ColumnEntry): { pre: string; post: string } {
  const keep = (args: ColumnEntry['pre'], mark: '>' | '<'): string =>
    args
      .map((p) => {
        const inner = s.slice(p.inner.from, p.inner.to).replace(ALIGNING, '');
        return inner.trim() === '' ? '' : `${mark}{${inner}}`;
      })
      .join('');
  return { pre: keep(e.pre, '>'), post: keep(e.post, '<') };
}

type Types = ReadonlyMap<string, ColumnType> | undefined;

/** The letter a merged cell takes from column `col`: its alignment when it states one, `l` for a paragraph column, else `c`. */
export function letterOf(g: Grid, col: number, types?: Types): 'l' | 'c' | 'r' {
  const p = columnParts(g, col, types);
  if (p?.defined) {
    if (p.letter === 'l' || p.letter === 'c' || p.letter === 'r') return p.letter;
    if (PARAGRAPH.has(p.letter)) return paragraphAlignment(p.pre) ?? 'l';
    return p.letter === 'X' ? 'l' : 'c';
  }
  const e = g.table.columns[col]?.entry;
  if (!e) return 'c';
  const a = alignmentOf(g.table.text, e);
  if (a === 'l' || a === 'c' || a === 'r') return a;
  if (typeof a === 'object' || e.letter === 'X') return 'l';
  return 'c';
}

/** Whether column `col`'s cells are mathematics (an `array`, or `>{$}…<{$}`, through a `\newcolumntype` too). */
const mathColumn = (g: Grid, col: number, types?: Types): boolean => MATH_TABLES.has(g.table.env) || partsMath(columnParts(g, col, types));

/**
 * The spec of a `\multicolumn` over columns [left, right] of a cell: the left boundary's rules at the
 * table's left edge, the first column's decorations and `letter`, the right boundary's rules.
 */
function spanSpec(g: Grid, left: number, right: number, letter: string, types?: Types): string {
  const bounds = boundaryTexts(g);
  const p = columnParts(g, left, types);
  const pre = p ? withoutAligning(p.pre, '>') : '';
  const post = p ? withoutAligning(p.post, '<') : '';
  return `${left === 0 ? (bounds[0] ?? '') : ''}${pre}${letter}${post}${bounds[right + 1] ?? ''}`;
}

/** The spec of a merged cell whose first cell may hold a `\multicolumn` already: its left part kept, its right edge's rules the range's. */
function mergedSpec(g: Grid, left: number, right: number, first: GridCell, types?: Types): string {
  const s = g.table.text;
  const mc = first.cell.multicolumn;
  if (mc && first.col === left) {
    const inner = s.slice(mc.spec.inner.from, mc.spec.inner.to);
    const tail = /[|:]*(?:\s*@\{[^{}]*\}|\s*!\{[^{}]*\})*\s*$/.exec(inner)!;
    return inner.slice(0, inner.length - tail[0].length) + (boundaryTexts(g)[right + 1] ?? '');
  }
  return spanSpec(g, left, right, letterOf(g, left, types), types);
}

// ---------------------------------------------------------------- rules round a merged cell

const PARTIAL_OF: Readonly<Record<string, string>> = { hline: 'cline', midrule: 'cmidrule', Xhline: 'Xcline', hdashline: 'cdashline' };
const FULL_OF: Readonly<Record<string, string>> = { cline: 'hline', cmidrule: 'midrule', Xcline: 'Xhline', cdashline: 'hdashline' };

/** A full rule's argument opening with `open`, as written (full rules have no range). */
const argText = (s: string, l: Lead, open: string): string => {
  const a = l.args.find((x) => s[x.span.from] === open);
  return a ? s.slice(a.span.from, a.span.to) : '';
};

/** A full rule's partial form over columns a..b (1-based), or null when it has none. */
function partialText(s: string, l: Lead, a: number, b: number): string | null {
  switch (l.name) {
    case 'hline':
      return `\\cline{${a}-${b}}`;
    case 'midrule':
      if (l.args.some((x) => s[x.span.from] === '(')) return null;
      return `\\cmidrule${argText(s, l, '[')}{${a}-${b}}`;
    case 'Xhline':
      return `\\Xcline{${a}-${b}}${argText(s, l, '{')}`;
    case 'hdashline':
      return l.args.length ? null : `\\cdashline{${a}-${b}}`;
    default:
      return null;
  }
}

/** A partial rule's text over columns a..b (1-based), its other arguments as written. */
function rangedText(s: string, l: Lead, a: number, b: number): string {
  const r = l.range!;
  const m = /^(\s*)\d+(\s*-\s*)\d+(\s*)$/.exec(s.slice(r.span.from, r.span.to));
  const range = m ? `${m[1]}${a}${m[2]}${b}${m[3]}` : `${a}-${b}`;
  return s.slice(l.span.from, r.span.from) + range + s.slice(r.span.to, l.span.to);
}

/** A partial rule's full form (when its range is every column), or null: a trimmed `\cmidrule` has none. */
function fullText(s: string, l: Lead): string | null {
  const opts = l.args.filter((x) => x.inner !== l.range?.span);
  switch (l.name) {
    case 'cline':
      return '\\hline';
    case 'cmidrule': {
      if (opts.some((x) => s[x.span.from] === '(')) return null;
      const w = opts.find((x) => s[x.span.from] === '[');
      return `\\midrule${w ? s.slice(w.span.from, w.span.to) : ''}`;
    }
    case 'Xcline': {
      const w = opts.find((x) => s[x.span.from] === '{');
      return w ? `\\Xhline${s.slice(w.span.from, w.span.to)}` : null;
    }
    case 'cdashline':
      return '\\hdashline';
    default:
      return null;
  }
}

/** A partial rule with its range left out: two rules of the same command and options compare equal. */
const restOf = (s: string, l: Lead): string => `${s.slice(l.span.from, l.range!.span.from)}#${s.slice(l.range!.span.to, l.span.to)}`;

/** The runs of columns outside [left, right] in 0..w−1, 1-based. */
function runsOutside(left: number, right: number, w: number, within: [number, number] = [0, w - 1]): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  if (left > within[0]) out.push([within[0] + 1, Math.min(left - 1, within[1]) + 1]);
  if (right < within[1]) out.push([Math.max(right + 1, within[0]) + 1, within[1] + 1]);
  return out;
}

/** The rules at the boundaries inside a merged range, rewritten round it; or why not. */
function rulesRound(g: Grid, r: CellRange): Replacement[] | string {
  const s = g.table.text;
  const w = g.columns;
  const reps: Replacement[] = [];
  for (let k = r.top + 1; k <= r.bottom; k++) {
    const lines = g.boundaries[k]!.filter((x) => LINE_RULES.has(x.name));
    if (lines.filter((x) => x.cols === undefined).length > 1) return 'a doubled rule between the rows would cross the merged cell';
    for (const rule of lines) {
      if (rule.cols === undefined) {
        const runs = runsOutside(r.left, r.right, w);
        if (!runs.length) return `the \\${rule.name} between the rows would vanish: the merged cell spans every column`;
        const parts = runs.map(([a, b]) => partialText(s, rule.lead, a, b));
        if (parts.some((p) => p === null)) return `a \\${rule.name} between the rows would cross the merged cell (it has no partial form)`;
        reps.push({ from: rule.lead.span.from, to: rule.lead.span.to, insert: parts.join('') });
        continue;
      }
      const [a, b] = rule.cols;
      if (b < r.left || a > r.right) continue;
      if (rule.name === 'hhline' || !rule.lead.range) return `a \\${rule.name} between the rows would cross the merged cell`;
      const runs = runsOutside(r.left, r.right, w, [a, b]);
      if (!runs.length) return `a \\${rule.name} under the merged cells alone would vanish`;
      reps.push({ from: rule.lead.span.from, to: rule.lead.span.to, insert: runs.map(([x, y]) => rangedText(s, rule.lead, x, y)).join('') });
    }
  }
  return reps;
}

/** The partial rules interrupted at a cell, joined again (split's `rules: 'join'`). */
function rulesJoined(g: Grid, e: CellExtent): Replacement[] {
  const s = g.table.text;
  const w = g.columns;
  const reps: Replacement[] = [];
  for (let k = e.top + 1; k <= e.bottom; k++) {
    const parts = g.boundaries[k]!.filter((x) => x.cols !== undefined && x.lead.range && FULL_OF[x.name] !== undefined);
    const L = e.left > 0 ? parts.find((x) => x.cols![1] === e.left - 1) : undefined;
    const R = e.right < w - 1 ? parts.find((x) => x.cols![0] === e.right + 1) : undefined;
    if ((e.left > 0 && !L) || (e.right < w - 1 && !R) || (!L && !R)) continue;
    if (L && R) {
      if (L.name !== R.name || restOf(s, L.lead) !== restOf(s, R.lead)) continue;
      if (L.lead.span.to > R.lead.span.from || !/^[ \t]*$/.test(s.slice(L.lead.span.to, R.lead.span.from))) continue;
    }
    const lo = L ? L.cols![0] : 0;
    const hi = R ? R.cols![1] : w - 1;
    const one = (L ?? R)!;
    const text = lo === 0 && hi === w - 1 ? (fullText(s, one.lead) ?? rangedText(s, one.lead, 1, w)) : rangedText(s, one.lead, lo + 1, hi + 1);
    reps.push({ from: (L ?? R)!.lead.span.from, to: (R ?? L)!.lead.span.to, insert: text });
  }
  return reps;
}

// ---------------------------------------------------------------- merging

export interface MergeOptions extends FinishOptions {
  /** The row holding the text and the `\multirow`: the top (default) or the bottom (a negative count). */
  anchor?: 'top' | 'bottom';
  /** The document's column types (spec.ts `columnTypesIn`), as the grid was read with. */
  types?: ReadonlyMap<string, ColumnType>;
}

/** The source cells of row r whose first slot lies in [left, right]. */
const cellsIn = (g: Grid, r: number, left: number, right: number): GridCell[] => g.rows[r]!.cells.filter((c) => c.col >= left && c.col <= right);

/** Merge the cells of a range into one. */
export function mergeRange(g: Grid, range: CellRange, o: MergeOptions = {}): EditResult {
  if (g.tblr) return tblrMergeRange(g, range);
  const why = structureRefusal(g);
  if (why) return refuse(why);
  const s = g.table.text;
  const r = rangeOf(range);
  const { top, left, bottom, right } = r;
  if (top < 0 || bottom >= g.rows.length || left < 0 || right >= g.columns) return refuse('the range reaches past the table');
  const m = bottom - top + 1;
  const n = right - left + 1;
  if (m === 1 && n === 1) return refuse('a single cell: nothing to merge');
  for (let row = top; row <= bottom; row++) {
    const gr = g.rows[row]!;
    if (gr.cells.some((c) => c.whole)) return refuse("longtable's caption row spans every column already");
    if (gr.section !== g.rows[top]!.section) return refuse('the rows are in different longtable sections');
  }
  // every slot has a cell, and every cell lies wholly inside the range
  for (let row = top; row <= bottom; row++)
    for (let col = left; col <= right; col++) {
      const sl = g.slots[row]![col]!;
      if (sl.kind === 'absent') return refuse(`a short row: row ${row + 1} has no cell in column ${col + 1}`);
      if (sl.kind === 'covered' && !sl.own) return refuse(`a short row under a \\multirow: row ${row + 1} has no cell in column ${col + 1}`);
      for (const c of sl.kind === 'covered' ? [sl.by, sl.own!] : [sl.kind === 'cell' ? sl.cell : sl.by]) {
        const e = extentOf(c);
        if (e.top < top || e.bottom > bottom || e.left < left || e.right > right) return refuse('a merged cell reaches out of the range');
      }
    }
  const rows = Array.from({ length: m }, (_, k) => cellsIn(g, top + k, left, right));
  for (const [k, list] of rows.entries()) if (list.reduce((x, c) => x + c.colSpan, 0) !== n) return refuse(`a short row: row ${top + k + 1} does not fill the range`);
  const cells = rows.flat();
  const argWhy = argumentRefusal(...cells.map((c) => textOf(g, c)));
  if (argWhy) return refuse(argWhy);
  if (n === 1 && m > 1 && /^[Ss]$/.test(g.table.columns[left]?.entry.letter ?? '')) return refuse('an S column reads its cells as numbers: a \\multirow in it is braced by hand');
  const anchor = o.anchor === 'bottom' && m > 1 ? bottom : top;
  const spec = n > 1 ? mergedSpec(g, left, right, rows[0]![0]!, o.types) : '';
  // the merged cell is mathematics when its spec (or its one column) makes it so; a text cell takes
  // the formulas of math cells as $…$, a math cell takes no text cell
  const merged = MATH_TABLES.has(g.table.env) || (n > 1 ? /^(?:[^{}]|\{[^{}]*\})*>\{[^{}]*\$/.test(spec) && /<\{[^{}]*\$/.test(spec) : mathColumn(g, left, o.types));
  const parts: string[] = [];
  for (const c of cells) {
    const t = textOf(g, c);
    if (t.trim() === '') continue;
    const math = cellIsMath(g, c, o.types);
    if (math === merged) parts.push(t);
    else if (math) parts.push(asText(t, 'math'));
    else return refuse('the range mixes text cells into a math column: merge them from the text column');
  }
  const text = parts.join(' ');
  // \multirow sets its text in a box, in text mode: in a math cell, the text keeps its $…$
  const inner = m > 1 ? `\\multirow{${anchor === top ? m : -m}}{*}{${merged ? asText(text, 'math') : text}}` : text;
  const full = n > 1 ? `\\multicolumn{${n}}{${spec}}{${inner}}` : inner;
  const filler = n > 1 ? `\\multicolumn{${n}}{${spec}}{}` : '';
  const reps: Replacement[] = [];
  const writes: CellWrite[] = [];
  for (const [k, list] of rows.entries()) {
    const row = top + k;
    const content = row === anchor ? full : filler;
    if (n === 1) {
      writes.push({ row, col: left, text: content });
      continue;
    }
    const fc = list[0]!.cell;
    const lc = list[list.length - 1]!.cell;
    // an empty first cell starts the span at its `&`, so the blanks before it stay as the separator's
    const from = fc.content.from === fc.content.to && fc.amp ? fc.amp.from : fc.content.from;
    reps.push({ from, to: lc.content.to, insert: content });
  }
  if (writes.length) {
    const w = setCells(g, writes, { whole: true });
    if (!w.ok) return w;
    reps.push(...w.replacements);
  }
  // a last row without its row end, left empty, would be no row: it gets its end
  for (let row = top; row <= bottom; row++) {
    if (row === anchor || n > 1) continue;
    const br = g.rows[row]!.row;
    if (br.end) continue;
    const mine = new Set(rows[row - top]!.map((c) => c.cell));
    if (br.cells.every((x) => mine.has(x) || x.content.from === x.content.to)) {
      const last = br.cells[br.cells.length - 1]!;
      reps.push({ from: last.content.to, to: last.content.to, insert: mannerOf(g).rowEnd });
    }
  }
  const rules = rulesRound(g, r);
  if (typeof rules === 'string') return refuse(rules);
  reps.push(...rules);
  guardMoved(g, reps, (x) => x);
  return finish(g, withPackages(ok(s, reps), m > 1 ? ['multirow'] : []), o);
}

// ---------------------------------------------------------------- splitting

export interface SplitOptions extends FinishOptions {
  /** Partial rules interrupted at the cell joined again (default), or kept as they are. */
  rules?: 'join' | 'keep';
  /** The document's column types, as the grid was read with. */
  types?: ReadonlyMap<string, ColumnType>;
}

/** n cells' texts written in the table's manner: `a & &`, `& &` (the forms a merge took away). */
function cellsText(g: Grid, texts: readonly string[]): string {
  const { left, right } = sepParts(mannerOf(g));
  let out = texts[0] ?? '';
  for (let k = 1; k < texts.length; k++) out += `${k === 1 && texts[0] === '' ? '' : left}&${texts[k] === '' ? '' : right + texts[k]}`;
  return out;
}

/** Split the merged cell over (row, col) into its cells (both ways), its rules joined again. */
export function splitMerged(g: Grid, row: number, col: number, o: SplitOptions = {}): EditResult {
  if (g.tblr) return tblrSplitMerged(g, row, col);
  const why = structureRefusal(g);
  if (why) return refuse(why);
  const s = g.table.text;
  const sl = g.slots[row]?.[col];
  if (!sl || sl.kind === 'absent') return refuse('no cell there');
  const c = sl.kind === 'cell' ? sl.cell : sl.by;
  if (c.whole) return refuse("longtable's caption row is not a merged cell");
  const mc = c.cell.multicolumn;
  const mr = c.cell.multirow;
  if (!mc && !mr) return refuse('the cell is not merged');
  if (mc && mc.n === null) return refuse('a \\multicolumn whose count is not a number');
  if (mr && mr.n === null) return refuse('a \\multirow whose count is not a number');
  const e = extentOf(c);
  const n = c.colSpan;
  const reps: Replacement[] = [];
  const first = (r: number, cell: GridCell, t: string): string => (cell.cell === g.rows[r]!.row.cells[0] ? guardText(t, takenBefore(g, r)) : t);
  // the text, with what stands round a \multirow inside the \multicolumn's argument (or the cell's content)
  const around = mr ? (mc ? mc.body.inner : c.cell.content) : null;
  const math = cellIsMath(g, c, o.types);
  const own = mr && math ? fromText(textOf(g, c), 'math') : textOf(g, c);
  const text = around ? s.slice(around.from, mr!.span.from) + own + s.slice(mr!.span.to, around.to) : own;
  if (n === 1) {
    // a \multirow alone: written back as merging wrote it, in the separator's spacing when it empties the cell
    const w = setCells(g, [{ row: c.row, col: c.col, text }], { whole: true });
    if (!w.ok) return w;
    reps.push(...w.replacements);
  } else reps.push({ from: c.cell.content.from, to: mc!.span.to, insert: first(c.row, c, cellsText(g, [text, ...Array.from({ length: n - 1 }, () => '')])) });
  if (n > 1)
    for (let r = e.top; r <= e.bottom; r++) {
      if (r === c.row) continue;
      const own = g.rows[r]!.cells.find((x) => x.col === e.left);
      if (!own || own.colSpan !== n || !own.cell.multicolumn || own.cell.multirow) continue;
      const body = textOf(g, own);
      reps.push({ from: own.cell.content.from, to: own.cell.multicolumn.span.to, insert: first(r, own, cellsText(g, [body, ...Array.from({ length: n - 1 }, () => '')])) });
    }
  if (o.rules !== 'keep' && e.bottom > e.top) reps.push(...rulesJoined(g, e));
  return finish(g, ok(s, reps), o);
}

// ---------------------------------------------------------------- one cell's alignment

export type CellAlignment = 'l' | 'c' | 'r';

/** The spec of a `\multicolumn{1}` aligning a cell of column `col` as `a`, or why not. */
function cellSpec(g: Grid, col: number, a: CellAlignment, types?: Types): string | { why: string } {
  const p = columnParts(g, col, types);
  if (!p) return { why: g.table.columns[col] ? 'a column of the document’s own type that is not read here' : `no column ${col + 1}` };
  if (p.letter === 'X') return { why: "an X column's width is tabularx's: a cell of it is not aligned alone" };
  if (/^[SD]$/.test(p.letter) && !p.defined) return { why: 'a number column aligns its numbers: a cell of it is aligned through its options' };
  const bounds = boundaryTexts(g);
  const pre = withoutAligning(p.pre, '>');
  const post = withoutAligning(p.post, '<');
  let core: string = a;
  if (PARAGRAPH.has(p.letter) && p.arg) core = `>{${COMMAND[a]}\\arraybackslash}${p.letter}${p.arg}`;
  else if ((p.letter === 'w' || p.letter === 'W') && !p.defined) {
    const e = g.table.columns[col]!.entry;
    if (e.args[1]) core = `${p.letter}{${a}}${g.table.text.slice(e.args[1].span.from, e.args[1].span.to)}`;
  }
  return `${col === 0 ? (bounds[0] ?? '') : ''}${pre}${core}${post}${bounds[col + 1] ?? ''}`;
}

/** A cell's alignment: its own (a `\multicolumn`'s letter) or its column's; null when neither says l, c or r. */
export function cellAlignmentOf(g: Grid, row: number, col: number): { align: CellAlignment | null; own: boolean } {
  if (g.tblr) return tblrCellAlignmentOf(g, row, col);
  const c = cellOver(g, row, col);
  const mc = c?.cell.multicolumn;
  const s = g.table.text;
  if (mc) {
    const e = mc.specEntries.find((x): x is ColumnEntry => x.kind === 'column');
    const a = e ? alignmentOf(s, e) : null;
    return { align: a === 'l' || a === 'c' || a === 'r' ? a : null, own: true };
  }
  const e = g.table.columns[c ? c.col : col]?.entry;
  const a = e ? alignmentOf(s, e) : null;
  return { align: a === 'l' || a === 'c' || a === 'r' ? a : typeof a === 'object' && a !== null ? 'l' : null, own: false };
}

/**
 * Align one cell: `\multicolumn{1}{spec}{text}` (a `\multicolumn` there already gets the letter), or
 * with `null` the cell back to its column's alignment (a `\multicolumn{1}` taken away).
 */
export function setCellAlignment(g: Grid, row: number, col: number, a: CellAlignment | null, o: { types?: ReadonlyMap<string, ColumnType> } = {}): EditResult {
  if (g.tblr) return tblrSetCellAlignment(g, row, col, a);
  const s = g.table.text;
  if (g.table.begin === null) return refuse('not a table environment');
  if (g.uncounted) return refuse('the column spec cannot be counted');
  const gr = g.rows[row];
  if (!gr) return refuse(`no row ${row + 1}`);
  if (gr.shown) return refuse(`the row is shown, not editable: ${gr.shown}`);
  const sl = g.slots[row]?.[col];
  if (!sl || sl.kind === 'absent') return refuse('no cell there (a short row)');
  if (sl.kind === 'covered') return refuse('the cell is covered by a \\multirow: align the merged cell');
  const c = sl.kind === 'cell' ? sl.cell : sl.by;
  if (c.whole) return refuse("longtable's caption row is not aligned as a cell");
  const mc = c.cell.multicolumn;
  if (mc) {
    if (a === null) {
      if (mc.n !== 1) return refuse('a merged cell keeps an alignment of its own');
      const body = s.slice(mc.body.inner.from, mc.body.inner.to);
      return ok(s, [{ from: c.cell.content.from, to: mc.span.to, insert: c.cell === gr.row.cells[0] ? guardText(body, takenBefore(g, row)) : body }]);
    }
    const e = mc.specEntries.find((x): x is ColumnEntry => x.kind === 'column');
    if (!e) return refuse("the \\multicolumn's spec has no column");
    if (e.letter === 'l' || e.letter === 'c' || e.letter === 'r') return ok(s, [{ from: e.core.from, to: e.core.to, insert: a }]);
    if (PARAGRAPH.has(e.letter)) {
      const pre = e.pre.map((p) => s.slice(p.inner.from, p.inner.to).replace(ALIGNING, '')).filter((x) => x.trim() !== '').map((x) => `>{${x}}`).join('');
      return ok(s, [{ from: e.span.from, to: e.core.from, insert: `>{${COMMAND[a]}\\arraybackslash}${pre}` }]);
    }
    return refuse(`a ${e.letter} column in a \\multicolumn is not aligned here`);
  }
  if (a === null) return ok(s, []);
  const spec = cellSpec(g, c.col, a, o.types);
  if (typeof spec === 'object') return refuse(spec.why);
  const content = s.slice(c.cell.content.from, c.cell.content.to);
  if (argumentRefusal(content)) return refuse(argumentRefusal(content)!);
  const hadArray = s.slice(g.table.args[g.table.specArg!]!.inner.from, g.table.args[g.table.specArg!]!.inner.to).includes('>{');
  return withPackages(ok(s, [{ from: c.cell.content.from, to: c.cell.content.to, insert: `\\multicolumn{1}{${spec}}{${content}}` }]), spec.includes('>{') && !hadArray ? ['array'] : []);
}
