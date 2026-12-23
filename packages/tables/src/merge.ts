/**
 * Merging and splitting cells (docs/25 §3.6).
 *
 * - **Right** (`mergeRight`): the cell and the one after it become `\multicolumn{n}{spec}{text}`.
 *   The spec takes the first column's alignment (`l`, `c`, `r`; a paragraph column's is `l`, any
 *   other `c`) and repeats the rules and separators of the outer boundaries: the left one only
 *   at the table's left edge, since the rule between two columns belongs to the column on its
 *   left (`\multicolumn{2}{|c|}` at the first column, `{c|}` further in). A `\multicolumn`
 *   already there grows. The texts are joined with a space.
 * - **Down** (`mergeDown`): the cell becomes `\multirow{2}{*}{text}` (or its `\multirow` counts
 *   one more), the cell below is emptied, its text joined into the merged one. A rule between
 *   the two rows is refused (it would cross the merged cell), as is a `\multicolumn` (both ways
 *   at once is a later stage). multirow is needed.
 * - **Split** (`splitCell`): a `\multicolumn{n}{…}{text}` becomes the text and n − 1 empty cells;
 *   a `\multirow{…}{text}` becomes the text (the cells below it are there already).
 *
 * Merge then split gives the cells back: the text joined stays in the first cell.
 */
import type { Grid, GridCell } from './grid.ts';
import { cellAt, LINE_RULES } from './grid.ts';
import { mannerOf } from './manner.ts';
import type { EditResult, Replacement } from './edit.ts';
import { guardText, ok, refuse, sepParts, structureRefusal, takenBefore, withPackages } from './edit.ts';
import type { SpecEntry } from './spec.ts';
import { finish } from './finish.ts';
import { breaksLinesIn } from './cells.ts';
import type { FinishOptions } from './finish.ts';

/** The rules and separators at each boundary of the expanded spec (columns + 1 of them), as written. */
export function boundaryTexts(g: Grid): string[] {
  const s = g.table.text;
  const out: string[] = [''];
  const walk = (entries: readonly SpecEntry[]): void => {
    for (const e of entries) {
      if (e.kind === 'column') for (let k = 0; k < e.columns; k++) out.push('');
      else if (e.kind === 'rule' || e.kind === 'sep') out[out.length - 1] += s.slice(e.span.from, e.span.to);
      else if (e.kind === 'repeat') for (let k = 0; k < (e.count ?? 1); k++) walk(e.entries);
    }
  };
  walk(g.table.spec);
  return out;
}

/** The letter a merged cell takes from column `col`. */
function letterOf(g: Grid, col: number): string {
  const e = g.table.columns[col]?.entry;
  if (!e) return 'c';
  if (e.letter === 'l' || e.letter === 'c' || e.letter === 'r') return e.letter;
  if (e.letter === 'p' || e.letter === 'm' || e.letter === 'b' || e.letter === 'X') return 'l';
  return 'c';
}

const join = (a: string, b: string): string => (a === '' ? b : b === '' ? a : `${a} ${b}`);

/** Commands that read their argument verbatim: TeX refuses them inside another command's argument. */
const VERBATIM = /\\(?:verb|Verb|lstinline|mintinline|spverb)(?![A-Za-z@])/;

/** Why the texts may not go into a `\\multicolumn`'s or `\\multirow`'s argument, or null. */
function argumentRefusal(...texts: string[]): string | null {
  if (texts.some((t) => VERBATIM.test(t))) return 'a cell holds \\verb, which TeX refuses inside the merged cell’s argument';
  if (texts.some(breaksLinesIn)) return 'a cell breaks its lines with \\\\: merged, the break would end the row';
  return null;
}

/** The text of a cell as a merge reads it: a `\multicolumn`'s or `\multirow`'s last argument, or the content. */
const textOf = (g: Grid, c: GridCell): string => g.table.text.slice(c.text.from, c.text.to);

/** Merge the cell over (row, col) with the cell after it in its row. */
export function mergeRight(g: Grid, row: number, col: number, o: FinishOptions = {}): EditResult {
  const why = structureRefusal(g);
  if (why) return refuse(why);
  const s = g.table.text;
  const sl = g.slots[row]?.[col];
  if (!sl) return refuse('no cell there');
  if (sl.kind === 'covered') return refuse('the cell is covered by a \\multirow');
  if (sl.kind === 'absent') return refuse('no cell there (a short row)');
  const a = sl.kind === 'cell' ? sl.cell : sl.by;
  if (a.whole) return refuse("longtable's caption row spans every column already");
  const nextCol = a.col + a.colSpan;
  if (nextCol >= g.columns) return refuse('the cell is the last of its row');
  const nsl = g.slots[row]![nextCol]!;
  if (nsl.kind !== 'cell') return refuse(nsl.kind === 'absent' ? 'no cell after it (a short row)' : 'the cell after it is covered by a \\multirow');
  const b = nsl.cell;
  if (a.cell.multirow || b.cell.multirow) return refuse('a \\multirow is merged across columns in a later stage');
  const argWhy = argumentRefusal(textOf(g, a), textOf(g, b));
  if (argWhy) return refuse(argWhy);
  const n = a.colSpan + b.colSpan;
  const bounds = boundaryTexts(g);
  let spec: string;
  if (a.cell.multicolumn) {
    // the spec there already, its right edge's rules taken from the new right boundary
    const inner = s.slice(a.cell.multicolumn.spec.inner.from, a.cell.multicolumn.spec.inner.to);
    const tail = /[|:]*(?:\s*@\{[^{}]*\}|\s*!\{[^{}]*\})*\s*$/.exec(inner)!;
    spec = inner.slice(0, inner.length - tail[0].length) + (bounds[a.col + n] ?? '');
  } else spec = `${a.col === 0 ? (bounds[0] ?? '') : ''}${letterOf(g, a.col)}${bounds[a.col + n] ?? ''}`;
  const text = join(textOf(g, a), textOf(g, b));
  return finish(g, ok(s, [{ from: a.cell.content.from, to: b.cell.content.to, insert: `\\multicolumn{${n}}{${spec}}{${text}}` }]), o);
}

/** Merge the cell at (row, col) with the cell below it (below its `\multirow`'s rows when it has one). */
export function mergeDown(g: Grid, row: number, col: number, o: FinishOptions = {}): EditResult {
  const why = structureRefusal(g);
  if (why) return refuse(why);
  const s = g.table.text;
  const sl = g.slots[row]?.[col];
  if (!sl) return refuse('no cell there');
  const found: GridCell | null = sl.kind === 'cell' ? sl.cell : sl.kind === 'covered' ? sl.by : sl.kind === 'spanned' ? sl.by : null;
  if (!found) return refuse('no cell there (a short row)');
  const a: GridCell = found;
  if (a.colSpan > 1 || a.cell.multicolumn) return refuse('a \\multicolumn is merged down in a later stage');
  if (a.cell.multirow && (a.cell.multirow.n ?? 0) < 0) return refuse('a \\multirow counted upwards');
  const top = a.row;
  const span = a.rowSpan;
  const below = top + span;
  if (below >= g.rows.length) return refuse('the cell is in the last row');
  if (g.rows[below]!.shown) return refuse(`the row below is shown, not editable: ${g.rows[below]!.shown}`);
  if (g.rows[below]!.section !== g.rows[top]!.section) return refuse('the row below is in another longtable section');
  const rules = g.boundaries[below]!.filter((r) => LINE_RULES.has(r.name) && (r.cols === undefined || (r.cols[0] <= a.col && a.col <= r.cols[1])));
  if (rules.length) return refuse(`a \\${rules[0]!.name} between the rows would cross the merged cell`);
  const bsl = g.slots[below]![col]!;
  const b = cellAt(g, below, a.col);
  if (bsl.kind === 'spanned' || bsl.kind === 'covered' || (b && (b.colSpan > 1 || b.cell.multirow))) return refuse('the cell below spans columns or rows');
  const belowText = b ? textOf(g, b) : '';
  const argWhy = argumentRefusal(textOf(g, a), belowText);
  if (argWhy) return refuse(argWhy);
  const letter = g.table.columns[a.col]?.entry.letter;
  if (letter === 'S' || letter === 's') return refuse('an S column reads its cells as numbers: a \\multirow in it is braced by hand');
  const reps: Replacement[] = [];
  const text = join(textOf(g, a), belowText);
  if (a.cell.multirow) {
    const mr = a.cell.multirow;
    reps.push({ from: mr.nArg.inner.from, to: mr.nArg.inner.to, insert: String(span + 1) });
    reps.push({ from: mr.body.inner.from, to: mr.body.inner.to, insert: text });
  } else reps.push({ from: a.cell.content.from, to: a.cell.content.to, insert: `\\multirow{2}{*}{${text}}` });
  if (b && belowText !== '') {
    reps.push({ from: b.cell.content.from, to: b.cell.content.to, insert: '' });
    // a last row without its row end, left empty, would be no row: it gets its end
    const br = g.rows[below]!.row;
    if (!br.end && br.cells.every((x) => x === b.cell || x.content.from === x.content.to)) reps.push({ from: b.cell.content.to, to: b.cell.content.to, insert: mannerOf(g).rowEnd });
  }
  return finish(g, withPackages(ok(s, reps), ['multirow']), o);
}

/** Split the merged cell over (row, col): a `\multicolumn` into its columns, a `\multirow` into its rows. */
export function splitCell(g: Grid, row: number, col: number, o: FinishOptions = {}): EditResult {
  const why = structureRefusal(g);
  if (why) return refuse(why);
  const s = g.table.text;
  const sl = g.slots[row]?.[col];
  if (!sl || sl.kind === 'absent') return refuse('no cell there');
  const c = sl.kind === 'cell' ? sl.cell : sl.by;
  if (c.whole) return refuse("longtable's caption row is not a merged cell");
  // the merged text, now the row's first cell's own, guarded from what comes before it (edit.ts takenBefore)
  const firstGuarded = (t: string): string => (c.cell === g.rows[c.row]!.row.cells[0] ? guardText(t, takenBefore(g, c.row)) : t);
  const mc = c.cell.multicolumn;
  const mr = c.cell.multirow;
  if (mc && mr) return refuse('a cell merged both ways is split in a later stage');
  if (mc) {
    if (mc.n === null) return refuse('a \\multicolumn whose count is not a number');
    const { left } = sepParts(mannerOf(g));
    const text = firstGuarded(s.slice(mc.body.inner.from, mc.body.inner.to));
    return finish(g, ok(s, [{ from: c.cell.content.from, to: c.cell.content.to, insert: `${text}${`${left}&`.repeat(mc.n - 1)}` }]), o);
  }
  if (mr) return finish(g, ok(s, [{ from: c.cell.content.from, to: c.cell.content.to, insert: firstGuarded(s.slice(mr.body.inner.from, mr.body.inner.to)) }]), o);
  return refuse('the cell is not merged');
}
