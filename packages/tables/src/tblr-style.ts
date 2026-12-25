/**
 * Stage 5's cell edits in a tabularray table (docs/25 stage 7, with stage 5): tabularray takes no
 * `\multicolumn`, `\multirow`, `\cellcolor`, `\rowcolor`, `\columncolor` or `\rowcolors`, so
 * structure.ts and colours.ts hand a tblr grid here, and each edit is written in tabularray's own
 * manner, with its exact inverse:
 *
 * - **a range merged** (`tblrMergeRange`): `\SetCell[r=m,c=n]{}` in its first cell, the other cells'
 *   texts joined into it in reading order and emptied (tabularray leaves its rules out inside a span
 *   by itself); split by tblr-edit.ts's `tblrSplitCell`;
 * - **a cell's alignment** (`tblrSetCellAlignment`): its `\SetCell{r}`, a halign in a `\SetCell`
 *   there already changed, or taken away (`null`);
 * - **a cell's colour** (`tblrSetCellColour`): `bg=` in its `\SetCell` (the span's own for a covered
 *   slot);
 * - **a row's colour** (`tblrSetRowColour`): `\SetRow{bg=…}` before the row's first cell, or `bg=` in
 *   a `\SetRow` there;
 * - **a column's colour** (`tblrSetColumnColour`): a `column{j}={bg=…}` key of the inner spec;
 * - **stripes** (`tblrSetStripes`): `row{odd[k]}={bg=…}` and `row{even[k]}={bg=…}` keys, from the
 *   body's first row (tabularray counts rows, not rules).
 *
 * A `\SetCell` written here goes where colours.ts writes `\cellcolor` (at the text's start, or in an
 * empty cell after its blanks, with a blank after it when one stood before), and goes with that
 * blank, so taking it away gives the text back byte for byte. A colour is a name or an xcolor
 * expression: tabularray sets `bg=` with `\color{…}`, so a model and its values (`[RGB]{…}`) are
 * refused, to be named with `\definecolor` first. A cell or row styled by a `cell{i}{j}` key of the
 * inner spec is refused (the key and the `\SetCell` would both say).
 */
import type { EditResult, Replacement } from './edit.ts';
import { ok, refuse, withPackages } from './edit.ts';
import type { Grid, GridCell } from './grid.ts';
import type { Lead } from './parse.ts';
import { rowStart } from './manner.ts';
import type { Span } from './scan.ts';
import { lineCounter, skipSpaces } from './scan.ts';
import { headerRows } from './sort.ts';
import type { Place } from './around.ts';
import { removeSpan } from './around.ts';
import type { TblrKey } from './tblr-spec.ts';
import { readKeys, readSelector, resolveSelector } from './tblr-spec.ts';
import { editTblrKeys, keyFullName, keyRemovals, tblrSplitCell } from './tblr-edit.ts';

/** A colour as colours.ts takes it (an expression, or a model and its values). */
type AnyColour = string | { model: string; spec: string };
type Align = 'l' | 'c' | 'r';
interface Ref {
  row: number;
  col: number;
}

const HALIGN = new Set(['l', 'c', 'r', 'j']);
const MODEL_WHY = "tabularray's bg= takes a colour's name or an expression (gray!10): name a colour given by its values with \\definecolor first";

/** The halign of a style list: a letter alone (`r`) or `halign=r`. */
const halignKey = (keys: readonly TblrKey[]): TblrKey | undefined => [...keys].reverse().find((k) => (k.value === null && HALIGN.has(k.name)) || k.name === 'halign');
const bgKey = (keys: readonly TblrKey[]): TblrKey | undefined => [...keys].reverse().find((k) => k.name === 'bg' && k.value !== null);
const valueOf = (s: string, k: TblrKey): string => (k.value ? s.slice(k.value.from, k.value.to) : k.name).replace(/^\{([^{}]*)\}$/, '$1').trim();

/** The source cell standing for a slot: its own, a span's for a spanned or covered slot. */
function cellAt(g: Grid, row: number, col: number): GridCell | null {
  const sl = g.slots[row]?.[col];
  if (!sl) return null;
  return sl.kind === 'cell' ? sl.cell : sl.kind === 'spanned' || sl.kind === 'covered' ? sl.by : null;
}

/** The styles of `cell{i}{j}` keys naming a cell, last first. */
function cellKeyStyles(g: Grid, c: GridCell): TblrKey[] {
  const t = g.table;
  const s = t.text;
  const out: TblrKey[] = [];
  for (const k of t.tblr?.keys ?? []) {
    if (k.name !== 'cell' || k.selectors.length !== 2 || !k.groups.length) continue;
    const rs = resolveSelector(readSelector(s, k.selectors[0]!.inner), g.rows.length);
    const cs = resolveSelector(readSelector(s, k.selectors[1]!.inner), g.columns);
    if (!rs.indices.includes(c.row + 1) || !cs.indices.includes(c.col + 1)) continue;
    out.push(...readKeys(s, k.groups[k.groups.length - 1]!.inner));
  }
  return out.reverse();
}

/** Where a new `\SetCell` goes in a cell and what is written (colours.ts's place for `\cellcolor`). */
function cellInsert(g: Grid, c: GridCell, cmd: string): Replacement {
  const s = g.table.text;
  const cc = c.cell.content;
  if (cc.from !== cc.to) return { from: cc.from, to: cc.from, insert: `${cmd} ` };
  const stop = c.cell.amp ? c.cell.amp.from : c.cell.span.to;
  let at = c.cell.span.from;
  while (at < stop && /\s/.test(s[at]!)) at++;
  return { from: at, to: at, insert: at > 0 && /\s/.test(s[at - 1]!) ? `${cmd} ` : cmd };
}

/** A cell's `\SetCell` taken away, with the blank written after it. */
function setCellRemoval(g: Grid, c: GridCell): Replacement {
  const s = g.table.text;
  const sc = c.cell.setCell!;
  let to = sc.span.to;
  if (sc.span.from > 0 && /\s/.test(s[sc.span.from - 1]!)) while (s[to] === ' ' || s[to] === '\t') to++;
  else to = skipSpaces(s, sc.span.to, c.cell.content.to);
  return { from: sc.span.from, to, insert: '' };
}

/**
 * Style keys set in a style list `{…}` (a `\SetCell`'s, a `\SetRow`'s, a key's value): `halign`
 * writes the letter alone (or `halign=`'s value where it is written so), others `name=value`; null
 * takes the key away. Gives the replacements, or `empty` when nothing would be left in the list.
 */
function styleEdits(s: string, inner: Span, set: ReadonlyArray<readonly [string, string | null]>): { reps: Replacement[]; empty: boolean } {
  const keys = readKeys(s, inner);
  const gone = new Set<TblrKey>();
  const reps: Replacement[] = [];
  const adds: string[] = [];
  for (const [name, v] of set) {
    const k = name === 'halign' ? halignKey(keys) : keys.find((x) => x.name === name);
    if (!k) {
      if (v !== null) adds.push(name === 'halign' ? v : `${name}=${v}`);
      continue;
    }
    if (v === null) gone.add(k);
    else if (k.value) {
      if (s.slice(k.value.from, k.value.to) !== v) reps.push({ from: k.value.from, to: k.value.to, insert: v });
    } else if (s.slice(k.span.from, k.span.to) !== v) reps.push({ from: k.span.from, to: k.span.to, insert: v });
  }
  const kept = keys.filter((k) => !gone.has(k));
  if (!kept.length && !adds.length) return { reps: [], empty: true };
  if (!kept.length) return { reps: [{ from: inner.from, to: inner.to, insert: adds.join(',') }], empty: false };
  reps.push(...keyRemovals(keys, gone));
  if (adds.length) reps.push({ from: kept[kept.length - 1]!.span.to, to: kept[kept.length - 1]!.span.to, insert: adds.map((x) => `,${x}`).join('') });
  return { reps, empty: false };
}

/** A cell's `\SetCell` styles set: the command written, changed, or taken away when nothing is left in it. */
function setCellStyles(g: Grid, c: GridCell, set: ReadonlyArray<readonly [string, string | null]>): Replacement[] {
  const s = g.table.text;
  const sc = c.cell.setCell;
  if (!sc) {
    const add = set.filter(([, v]) => v !== null).map(([k, v]) => (k === 'halign' ? v! : `${k}=${v}`));
    return add.length ? [cellInsert(g, c, `\\SetCell{${add.join(',')}}`)] : [];
  }
  const e = styleEdits(s, sc.styles.inner, set);
  if (!e.empty) return e.reps;
  if (!sc.opt) return [setCellRemoval(g, c)];
  return sc.styles.inner.from === sc.styles.inner.to ? [] : [{ from: sc.styles.inner.from, to: sc.styles.inner.to, insert: '' }];
}

// ---------------------------------------------------------------- merging

/** Merge a range of a tblr table: `\SetCell[r=…,c=…]{}` in its first cell, the texts joined there and the other cells emptied. */
export function tblrMergeRange(g: Grid, range: { top: number; left: number; bottom: number; right: number }): EditResult {
  const s = g.table.text;
  if (g.table.begin === null) return refuse('not a table environment');
  if (g.uncounted) return refuse('the column spec cannot be counted');
  const top = Math.min(range.top, range.bottom);
  const bottom = Math.max(range.top, range.bottom);
  const left = Math.min(range.left, range.right);
  const right = Math.max(range.left, range.right);
  if (top < 0 || bottom >= g.rows.length || left < 0 || right >= g.columns) return refuse('the range reaches past the table');
  if (top === bottom && left === right) return refuse('a single cell: nothing to merge');
  for (let r = top; r <= bottom; r++) if (g.rows[r]!.shown) return refuse(`a row is shown, not editable: ${g.rows[r]!.shown}`);
  const first = cellAt(g, top, left);
  if (!first || first.row !== top || first.col !== left) return refuse('a merged cell reaches into the range from outside');
  if (first.row + first.rowSpan - 1 > bottom || first.col + first.colSpan - 1 > right) return refuse('a merged cell reaches out of the range');
  const cells: GridCell[] = [];
  for (let r = top; r <= bottom; r++)
    for (let col = left; col <= right; col++) {
      const sl = g.slots[r]![col]!;
      if (sl.kind === 'absent') return refuse(`a short row: row ${r + 1} has no cell in column ${col + 1}`);
      if (sl.kind === 'spanned') {
        if (sl.by !== first) return refuse('a merged cell in the range: split it first');
        continue;
      }
      const own = sl.kind === 'cell' ? sl.cell : sl.own;
      if (!own) return refuse(`a short row: row ${r + 1} has no cell in column ${col + 1}`);
      if (own !== first && (own.rowSpan > 1 || own.colSpan > 1)) return refuse('a merged cell in the range: split it first');
      if (sl.kind === 'covered' && sl.by !== first) return refuse('a merged cell in the range: split it first');
      cells.push(own);
    }
  const keySpan = g.tblr!.spans.some((sp) => sp.row === top && sp.col === left && sp.source === 'key');
  if (keySpan) return refuse('the span is set by a cell key of the inner spec');
  const texts = cells.map((c) => s.slice(c.text.from, c.text.to)).filter((t) => t !== '');
  const reps: Replacement[] = [];
  const m = bottom - top + 1;
  const n = right - left + 1;
  const sc = first.cell.setCell;
  if (!sc) reps.push({ from: first.text.from, to: first.text.from, insert: `\\SetCell[${[m > 1 ? `r=${m}` : '', n > 1 ? `c=${n}` : ''].filter(Boolean).join(',')}]{} ` });
  else {
    const keys = sc.opt ? readKeys(s, sc.opt.inner) : [];
    const want: Array<[string, number]> = [['r', m], ['c', n]];
    const gone = new Set(keys.filter((k) => (k.name === 'r' || k.name === 'c') && want.find(([x]) => x === k.name)![1] === 1));
    for (const [name, v] of want) {
      const k = keys.find((x) => x.name === name);
      if (k?.value && v !== 1) reps.push({ from: k.value.from, to: k.value.to, insert: String(v) });
    }
    const added = want.filter(([name, v]) => v !== 1 && !keys.some((k) => k.name === name)).map(([k, v]) => `${k}=${v}`);
    if (!sc.opt) reps.push({ from: sc.span.from + '\\SetCell'.length, to: sc.span.from + '\\SetCell'.length, insert: `[${added.join(',')}]` });
    else {
      reps.push(...keyRemovals(keys, gone));
      const kept = keys.filter((k) => !gone.has(k));
      if (added.length) reps.push(kept.length ? { from: kept[kept.length - 1]!.span.to, to: kept[kept.length - 1]!.span.to, insert: `,${added.join(',')}` } : { from: sc.opt.inner.from, to: sc.opt.inner.to, insert: added.join(',') });
    }
  }
  const joined = texts.join(' ');
  if (joined !== s.slice(first.text.from, first.text.to)) reps.push({ from: first.text.from, to: first.text.to, insert: joined });
  for (const c of cells) if (c !== first && c.text.from !== c.text.to) reps.push({ from: c.text.from, to: c.text.to, insert: '' });
  // a `\SetCell[…]{} ` put before a text that is replaced: one replacement
  const out: Replacement[] = [];
  for (const r of reps) {
    const same = out.find((x) => x.from === r.from && x.to === x.from && r.to > r.from);
    if (same) {
      same.to = r.to;
      same.insert += r.insert;
    } else out.push({ ...r });
  }
  return ok(s, out);
}

/** Split the merged cell over a slot of a tblr table (tblr-edit.ts's `tblrSplitCell`). */
export const tblrSplitMerged = (g: Grid, row: number, col: number): EditResult => tblrSplitCell(g, row, col);

// ---------------------------------------------------------------- a cell's alignment

/** A tblr cell's alignment: its own (`\SetCell`'s halign, or a `cell{i}{j}` key's), else its column's. */
export function tblrCellAlignmentOf(g: Grid, row: number, col: number): { align: Align | null; own: boolean } {
  const s = g.table.text;
  const c = cellAt(g, row, col);
  const as = (v: string): Align | null => (v === 'l' || v === 'c' || v === 'r' ? v : v === 'j' ? 'l' : null);
  if (c?.cell.setCell) {
    const h = halignKey(readKeys(s, c.cell.setCell.styles.inner));
    if (h) return { align: as(valueOf(s, h)), own: true };
  }
  if (c) {
    const h = halignKey(cellKeyStyles(g, c));
    if (h) return { align: as(valueOf(s, h)), own: true };
  }
  const e = g.table.columns[c ? c.col : col]?.entry;
  if (!e) return { align: null, own: false };
  if (HALIGN.has(e.letter)) return { align: as(e.letter), own: false };
  if (e.letter === 'Q' || e.letter === 'X') {
    const opt = e.args.find((x) => s[x.span.from] === '[');
    const h = opt ? halignKey(readKeys(s, opt.inner)) : undefined;
    return { align: h ? as(valueOf(s, h)) : 'l', own: false };
  }
  return { align: 'ptmbhf'.includes(e.letter) ? 'l' : null, own: false };
}

/** Align one cell of a tblr table: its `\SetCell{r}` (a halign there changed), or with null its column's again. */
export function tblrSetCellAlignment(g: Grid, row: number, col: number, a: Align | null): EditResult {
  const s = g.table.text;
  if (g.table.begin === null) return refuse('not a table environment');
  if (g.uncounted) return refuse('the column spec cannot be counted');
  const gr = g.rows[row];
  if (!gr) return refuse(`no row ${row + 1}`);
  if (gr.shown) return refuse(`the row is shown, not editable: ${gr.shown}`);
  const sl = g.slots[row]?.[col];
  if (!sl || sl.kind === 'absent') return refuse('no cell there (a short row)');
  if (sl.kind === 'covered') return refuse('the cell is covered by a span: align the merged cell');
  const c = sl.kind === 'cell' ? sl.cell : sl.by;
  if (halignKey(cellKeyStyles(g, c))) return refuse("the cell's alignment is set by a cell key of the inner spec");
  return ok(s, setCellStyles(g, c, [['halign', a]]));
}

// ---------------------------------------------------------------- colours

/** A tblr cell's colour: `bg=` in its `\SetCell` (a span's for a covered slot), with the value's span. */
export function tblrCellColourOf(g: Grid, row: number, col: number): { colour: string; span: Span } | null {
  const c = cellAt(g, row, col);
  const sc = c?.cell.setCell;
  if (!sc) return null;
  const s = g.table.text;
  const k = bgKey(readKeys(s, sc.styles.inner));
  return k ? { colour: valueOf(s, k), span: k.value! } : null;
}

/** Colour cells of a tblr table (`bg=` in their `\SetCell`), or with null take it away. */
export function tblrSetCellColour(g: Grid, refs: readonly Ref[], colour: AnyColour | null): EditResult {
  if (colour !== null && typeof colour !== 'string') return refuse(MODEL_WHY);
  const s = g.table.text;
  const cells: GridCell[] = [];
  for (const r of refs) {
    const gr = g.rows[r.row];
    if (!gr) return refuse(`no row ${r.row + 1}`);
    if (gr.shown) return refuse(`row ${r.row + 1} is shown, not editable: ${gr.shown}`);
    const c = cellAt(g, r.row, r.col);
    if (!c || c.whole || cells.includes(c)) continue;
    if (bgKey(cellKeyStyles(g, c))) return refuse(`the colour of cell ${c.row + 1},${c.col + 1} is set by a cell key of the inner spec`);
    cells.push(c);
  }
  const reps = cells.flatMap((c) => setCellStyles(g, c, [['bg', colour]]));
  return withPackages(ok(s, reps), colour !== null && reps.length ? ['xcolor'] : []);
}

/** A tblr row's colour: `bg=` in the `\SetRow` before its first cell. */
export function tblrRowColourOf(g: Grid, row: number): { colour: string; lead: Lead } | null {
  const gr = g.rows[row];
  if (!gr) return null;
  const s = g.table.text;
  const lead = [...gr.row.lead].reverse().find((x): x is Lead => x.kind === 'lead' && x.name === 'SetRow');
  const styles = lead?.args.find((a) => s[a.span.from] === '{');
  if (!lead || !styles) return null;
  const k = bgKey(readKeys(s, styles.inner));
  return k ? { colour: valueOf(s, k), lead } : null;
}

/** Colour whole rows of a tblr table (`\SetRow{bg=…}`), or with null take it away. */
export function tblrSetRowColour(g: Grid, rows: readonly number[], colour: AnyColour | null): EditResult {
  if (colour !== null && typeof colour !== 'string') return refuse(MODEL_WHY);
  const s = g.table.text;
  if (g.table.begin === null) return refuse('not a table environment');
  const reps: Replacement[] = [];
  for (const row of [...new Set(rows)]) {
    const gr = g.rows[row];
    if (!gr) return refuse(`no row ${row + 1}`);
    if (gr.shown) return refuse(`row ${row + 1} is shown, not editable: ${gr.shown}`);
    const lead = [...gr.row.lead].reverse().find((x): x is Lead => x.kind === 'lead' && x.name === 'SetRow');
    const styles = lead?.args.find((a) => s[a.span.from] === '{');
    if (lead && styles) {
      const e = styleEdits(s, styles.inner, [['bg', colour]]);
      if (e.empty) reps.push(lead.args.some((a) => s[a.span.from] === '[') ? { from: styles.inner.from, to: styles.inner.to, insert: '' } : removeSpan(s, lead.span));
      else reps.push(...e.reps);
    } else if (colour !== null) {
      const at = rowStart(gr.row);
      reps.push({ from: at, to: at, insert: `\\SetRow{bg=${colour}} ` });
    }
  }
  return withPackages(ok(s, reps), colour !== null && reps.length ? ['xcolor'] : []);
}

/** The `column{j}` keys naming a column (1-based `j`), each with the columns it names. */
function columnKeys(g: Grid, col: number): Array<{ key: TblrKey; alone: boolean }> {
  const t = g.table;
  const s = t.text;
  const out: Array<{ key: TblrKey; alone: boolean }> = [];
  for (const k of t.tblr?.keys ?? []) {
    if (k.name !== 'column' || k.selectors.length !== 1) continue;
    const r = resolveSelector(readSelector(s, k.selectors[0]!.inner), g.columns);
    if (r.indices.includes(col + 1)) out.push({ key: k, alone: r.indices.length === 1 && !r.unknown });
  }
  return out;
}

/** The styles group of a key's value (`={bg=…,fg=…}`), or null. */
const stylesGroup = (s: string, k: TblrKey): Span | null => (k.value && k.groups.length === 1 && k.groups[0]!.span.from === k.value.from && k.groups[0]!.span.to === k.value.to ? k.groups[0]!.inner : null);

/** A tblr column's colour: `bg=` in the last `column{j}` key naming it. */
export function tblrColumnColourOf(g: Grid, col: number): string | null {
  const s = g.table.text;
  for (const { key } of columnKeys(g, col).reverse()) {
    const inner = stylesGroup(s, key);
    const k = inner ? bgKey(readKeys(s, inner)) : undefined;
    if (k) return valueOf(s, k);
  }
  return null;
}

/** Colour whole columns of a tblr table (a `column{j}={bg=…}` key each), or with null take the colour away. */
export function tblrSetColumnColour(g: Grid, cols: readonly number[], colour: AnyColour | null): EditResult {
  if (colour !== null && typeof colour !== 'string') return refuse(MODEL_WHY);
  const t = g.table;
  const s = t.text;
  if (t.begin === null) return refuse('not a table environment');
  if (g.uncounted) return refuse('the column spec cannot be counted');
  const remove: TblrKey[] = [];
  const add: Array<[string, string]> = [];
  const replace: Replacement[] = [];
  for (const col of [...new Set(cols)].sort((a, b) => a - b)) {
    if (col < 0 || col >= g.columns) return refuse(`no column ${col + 1}`);
    const keys = columnKeys(g, col);
    const coloured = keys.filter(({ key }) => {
      const inner = stylesGroup(s, key);
      return inner ? bgKey(readKeys(s, inner)) !== undefined : false;
    });
    if (coloured.some((x) => !x.alone)) return refuse(`the colour of column ${col + 1} is set by a column key for several columns`);
    const mine = coloured[coloured.length - 1] ?? keys.filter((x) => x.alone && stylesGroup(s, x.key)).pop();
    if (!mine) {
      if (colour !== null) add.push([`column{${col + 1}}`, `{bg=${colour}}`]);
      continue;
    }
    const inner = stylesGroup(s, mine.key)!;
    const e = styleEdits(s, inner, [['bg', colour]]);
    if (e.empty) remove.push(mine.key);
    else replace.push(...e.reps);
  }
  return withPackages(ok(s, editTblrKeys(t, remove, add, replace)), colour !== null && (add.length || replace.length) ? ['xcolor'] : []);
}

// ---------------------------------------------------------------- stripes

/** The stripes of a tblr table: `row{odd…}` and `row{even…}` keys whose value is a background alone. */
function stripeKeys(g: Grid): Array<{ key: TblrKey; parity: 'odd' | 'even'; start: number; colour: string }> {
  const t = g.table;
  const s = t.text;
  const out: Array<{ key: TblrKey; parity: 'odd' | 'even'; start: number; colour: string }> = [];
  for (const k of t.tblr?.keys ?? []) {
    if (k.name !== 'row' || k.selectors.length !== 1) continue;
    const items = readSelector(s, k.selectors[0]!.inner);
    const it = items[0];
    if (items.length !== 1 || !it || (it.kind !== 'odd' && it.kind !== 'even')) continue;
    const inner = stylesGroup(s, k);
    const styles = inner ? readKeys(s, inner) : [];
    if (styles.length !== 1 || styles[0]!.name !== 'bg' || !styles[0]!.value) continue;
    out.push({ key: k, parity: it.kind, start: it.start, colour: valueOf(s, styles[0]!) });
  }
  return out;
}

/** The stripes of a tblr table as colours.ts's `Stripes` (spans in the place's text). */
export function tblrStripesOf(p: Place): { start: number; odd: string; even: string; star: boolean; commands: string | null; span: Span; own: boolean; line: number } | null {
  const ks = stripeKeys(p.grid);
  if (!ks.length) return null;
  const at = p.found.from;
  const from = at + Math.min(...ks.map((k) => k.key.span.from));
  return {
    start: Math.min(...ks.map((k) => k.start)),
    odd: ks.find((k) => k.parity === 'odd')?.colour ?? '',
    even: ks.find((k) => k.parity === 'even')?.colour ?? '',
    star: false,
    commands: null,
    span: { from, to: at + Math.max(...ks.map((k) => k.key.span.to)) },
    own: true,
    line: lineCounter(p.text)(from),
  };
}

/**
 * Stripe a tblr table's rows by keys: `row{odd[k]}`/`row{even[k]}={bg=…}` from row k (tabularray's
 * rows, 1-based; by default the body's first, plain, the next shaded), its own stripes replaced.
 */
export function tblrSetStripes(p: Place, o: { start?: number; colour?: string; first?: 'plain' | 'shaded'; odd?: string; even?: string } = {}): EditResult {
  const g = p.grid;
  if (g.table.begin === null) return refuse('not a table environment');
  const start = o.start ?? headerRows(g) + 1;
  const colour = o.colour ?? 'gray!10';
  const shadeOdd = (o.first ?? 'plain') === 'plain' ? start % 2 === 0 : start % 2 === 1;
  const odd = o.odd ?? (shadeOdd ? colour : '');
  const even = o.even ?? (shadeOdd ? '' : colour);
  const sel = (parity: 'odd' | 'even'): string => (start <= (parity === 'odd' ? 1 : 2) ? parity : `${parity}[${start}]`);
  const add: Array<[string, string]> = [];
  if (odd !== '') add.push([`row{${sel('odd')}}`, `{bg=${odd}}`]);
  if (even !== '') add.push([`row{${sel('even')}}`, `{bg=${even}}`]);
  const old = stripeKeys(g).map((k) => k.key);
  const s = g.table.text;
  // the same keys again: nothing to write
  const same = old.length === add.length && old.every((k, i) => keyFullName(s, k) === add[i]![0] && s.slice(k.value!.from, k.value!.to) === add[i]![1]);
  const reps = same ? [] : editTblrKeys(g.table, old, add);
  const at = p.found.from;
  return withPackages(ok(p.text, reps.map((r) => ({ from: at + r.from, to: at + r.to, insert: r.insert }))), add.length ? ['xcolor'] : []);
}

/** Take a tblr table's stripes (its `row{odd…}`/`row{even…}` background keys) away. */
export function tblrRemoveStripes(p: Place): EditResult {
  const old = stripeKeys(p.grid).map((k) => k.key);
  if (!old.length) return refuse('the table has no stripes');
  const at = p.found.from;
  return ok(p.text, editTblrKeys(p.grid.table, old, []).map((r) => ({ from: at + r.from, to: at + r.to, insert: r.insert })));
}

/** The colours a tblr table's styles name (`bg=`, `fg=`, rule colours), as written. */
export function tblrColours(g: Grid): string[] {
  const s = g.table.text;
  const out = new Set<string>();
  const re = /(?<![A-Za-z])(?:bg|fg|rulecolor)\s*=\s*(\{[^{}]*\}|[^,}\]\s]+)/g;
  for (let m = re.exec(s); m; m = re.exec(s)) out.add(m[1]!.replace(/^\{([^{}]*)\}$/, '$1').trim());
  return [...out];
}
