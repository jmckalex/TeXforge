/**
 * Editing tabularray tables (docs/25 stage 7). A tblr table's body is written as a tabular's (`&`,
 * `\\`), so its rows and columns are inserted and deleted by stage 1's edits on its flat grid (each
 * source cell in its own slot: a covered cell is a cell of the source); what is tabularray's own is
 * kept in step here:
 *
 * - **selectors** of the inner spec's keys (`cell{i}{j}`, `row{i}`, `column{j}`, `hline{i}`,
 *   `vline{j}`, `hborder`, `vborder`) and of the body's rules (`\cline{2-3}`, `\SetHline[1]{2}{…}`)
 *   are renumbered in place; a key or rule left naming nothing goes; `Z`, `odd` and their kin name
 *   places and keep their words;
 * - **spans** (`\SetCell[r=2,c=2]` or a key's `{r=2,c=2}`) grow or shrink when a row or column is
 *   inserted or deleted inside them; a row or column where a span of several starts is refused;
 * - `rowhead` and `rowfoot` count the rows inserted or deleted in a head or foot.
 *
 * Every edit has the inverse stage 1's have (insert then delete gives the text back byte for byte).
 * Stage 1's `insertRow`, `deleteRow`, `insertColumn` and `deleteColumn` hand a tblr grid here, so the
 * window and the commands need nothing new for them. Merging writes `\SetCell` (tabularray refuses
 * `\multicolumn` and `\multirow`), and alignment writes the colspec's letter or a `Q[…]`/`X[…]`
 * option. Keys are set in the inner spec's own manner (`setTblrKeys`).
 */
import type { EditResult, InsertColumnOptions, InsertRowOptions, Replacement } from './edit.ts';
import { deleteColumn, deleteRow, insertColumn, insertRow, ok, refuse } from './edit.ts';
import type { Grid, GridCell } from './grid.ts';
import { gridOf } from './grid.ts';
import type { Lead, Table } from './parse.ts';
import { skipSpaces } from './scan.ts';
import type { SpecColumn, SpecEntry } from './spec.ts';
import type { TblrSpan } from './tblr-grid.ts';
import type { TblrKey } from './tblr-spec.ts';
import { readKeys, readSelector, renumberSelector, SELECTOR_AXES } from './tblr-spec.ts';

/** Whether a grid is a tblr table's laid out with its spans. */
export const isTblr = (g: Grid): boolean => g.tblr !== undefined;

/** The flat grid of a tblr table: each source cell in its own slot, no spans. */
export function flatGrid(g: Grid): Grid {
  return gridOf(g.table, { flat: true });
}

/**
 * The flat grid with a column spec stage 1's column edits can write into: a tblr table without a
 * colspec gets empty stand-in columns at the inner spec's start, so that what stage 1 writes in the
 * spec is nothing.
 */
function writableFlat(g: Grid): Grid {
  const flat = flatGrid(g);
  const t = flat.table;
  if (t.tblr?.colspec || t.specArg === null) return flat;
  const at = t.args[t.specArg]!.inner.from;
  const entry: Extract<SpecEntry, { kind: 'column' }> = { kind: 'column', span: { from: at, to: at }, core: { from: at, to: at }, letter: 'l', args: [], pre: [], post: [], known: true, columns: 1 };
  const columns: SpecColumn[] = Array.from({ length: flat.columns }, () => ({ entry, part: 0, repeats: [] }));
  return { ...flat, table: { ...t, columns } };
}

/** Why the tblr table's structure may not be edited, or null. */
function tblrRefusal(g: Grid): string | null {
  if (g.table.begin === null) return 'not a table environment';
  if (g.uncounted) return 'the column spec cannot be counted';
  const shown = g.rows.find((r) => r.shown);
  if (shown) return `a row is shown, not editable: ${shown.shown}`;
  return null;
}

/** The replacements that take a key out of the inner spec with its comma (the one before it, or after it when it is the first). */
export function keyRemovals(keys: readonly TblrKey[], gone: ReadonlySet<TblrKey>): Replacement[] {
  const out: Replacement[] = [];
  const kept = keys.filter((k) => !gone.has(k));
  const firstKept = kept[0] ? keys.indexOf(kept[0]) : keys.length;
  keys.forEach((k, i) => {
    if (!gone.has(k)) return;
    if (i < firstKept) out.push({ from: k.span.from, to: keys[i + 1] ? keys[i + 1]!.span.from : k.span.to, insert: '' });
    else out.push({ from: keys[i - 1]!.span.to, to: k.span.to, insert: '' });
  });
  return out;
}

/** A lead removed with the blanks after it on its line (as stage 1 removes a rule over a deleted column alone). */
function leadRemoval(s: string, lead: Lead): Replacement {
  let e = lead.span.to;
  while (s[e] === ' ' || s[e] === '\t') e++;
  return { from: lead.span.from, to: e, insert: '' };
}

/**
 * Selectors renumbered along one axis (`r` rows, `c` columns): `at` is the 1-based index inserted
 * (`by` 1) or deleted (−1) among `n`, `bAt` the boundary index for rules (hline/vline). Keys and
 * body rules left naming nothing go.
 */
function renumberAll(g: Grid, axis: 'r' | 'c', at: number, by: 1 | -1, bAt: number, n: number): Replacement[] {
  const t = g.table;
  const s = t.text;
  const reps: Replacement[] = [];
  const keys = t.tblr?.form === 'keys' ? t.tblr.keys : [];
  const gone = new Set<TblrKey>();
  for (const k of keys) {
    const axes = SELECTOR_AXES[k.name];
    if (!axes) continue;
    k.selectors.forEach((sel, i) => {
      if (axes[i] !== axis || gone.has(k)) return;
      const boundary = k.name === 'hline' || k.name === 'hborder' || k.name === 'vline' || k.name === 'vborder';
      const r = renumberSelector(s, readSelector(s, sel.inner), boundary ? bAt : at, by, n + (boundary ? 1 : 0), boundary);
      if (r.remove) gone.add(k);
      else reps.push(...r.reps);
    });
  }
  // head and foot counts
  for (const k of keys) {
    if ((k.name !== 'rowhead' && k.name !== 'rowfoot') || axis !== 'r' || !k.value) continue;
    const v = Number(s.slice(k.value.from, k.value.to).trim());
    if (!Number.isInteger(v) || v <= 0) continue;
    const i0 = at - 1; // 0-based
    let next = v;
    if (k.name === 'rowhead') next = by === 1 ? (i0 < v ? v + 1 : v) : i0 < v ? v - 1 : v;
    else next = by === 1 ? (i0 > n - v ? v + 1 : v) : i0 >= n - v ? v - 1 : v;
    if (next !== v) reps.push({ from: k.value.from, to: k.value.to, insert: String(next) });
  }
  const dropped = keyRemovals(keys, gone);
  // a removed key's own renumbering is left out
  const inGone = (r: Replacement): boolean => [...gone].some((k) => r.from >= k.span.from && r.to <= k.span.to);
  const out = reps.filter((r) => !inGone(r));
  out.push(...dropped);
  if (axis === 'c') {
    // the body's rules over columns that stage 1 does not renumber (`\cline{2}`, `\cline{2-Z}`, `\SetHline[1]{2-3}{…}`)
    for (const row of t.rows)
      for (const l of row.lead) {
        if (l.kind !== 'lead') continue;
        const mand = l.args.filter((a) => s[a.span.from] === '{');
        let sel = null;
        if ((l.name === 'cline' || l.name === 'cmidrule' || l.name === 'cmidrulemore') && !l.range) sel = mand[0];
        else if (l.name === 'SetHline' || l.name === 'SetHlines') sel = mand[0];
        if (!sel) continue;
        const r = renumberSelector(s, readSelector(s, sel.inner), at, by, n);
        if (r.remove) out.push(leadRemoval(s, l));
        else out.push(...r.reps);
      }
  }
  return out;
}

/** The new values of span counts (`r` or `c`), written where the spans have them; a key naming several spans that would differ is refused. */
function spanCounts(g: Grid, changes: ReadonlyArray<{ span: TblrSpan; axis: 'r' | 'c'; value: number }>): Replacement[] | string {
  const reps: Replacement[] = [];
  const byKey = new Map<TblrKey, number>();
  for (const ch of changes) {
    const where = ch.axis === 'r' ? ch.span.rSpan : ch.span.cSpan;
    if (!where) return 'a tblr span whose count is not written';
    if (ch.span.key) {
      const was = byKey.get(ch.span.key);
      if (was !== undefined && was !== ch.value) return 'a cell key names several spans that the edit would change apart';
      if (was !== undefined) continue;
      byKey.set(ch.span.key, ch.value);
      // every span the key names must change alike
      const others = g.tblr!.spans.filter((x) => x.key === ch.span.key && x !== ch.span);
      if (others.some((x) => !changes.some((c) => c.span === x && c.axis === ch.axis))) return 'a cell key names several spans, not all of which the edit changes';
    }
    reps.push({ from: where.from, to: where.to, insert: String(ch.value) });
  }
  return reps;
}

/** Stage 1's result with tblr's own replacements added (or a refusal). */
function joined(text: string, base: EditResult, extra: Replacement[] | string): EditResult {
  if (!base.ok) return base;
  if (typeof extra === 'string') return refuse(extra);
  return ok(text, [...base.replacements, ...extra]);
}

// ---------------------------------------------------------------- rows and columns

/** Insert a row in a tblr table (stage 1's `insertRow`, with spans and selectors kept in step). */
export function tblrInsertRow(g: Grid, at: number, o: InsertRowOptions = {}): EditResult {
  const why = tblrRefusal(g);
  if (why) return refuse(why);
  if (at < 0 || at > g.rows.length) return refuse(`no place ${at} for a row`);
  const base = insertRow(flatGrid(g), at, o);
  if (!base.ok) return base;
  const n = g.rows.length;
  const side = at === 0 ? 'above' : at === n ? 'below' : (o.side ?? 'below');
  const changes = g.tblr!.spans.filter((sp) => sp.r > 1 && sp.row < at && at <= sp.row + sp.r - 1).map((span) => ({ span, axis: 'r' as const, value: span.r + 1 }));
  const counts = spanCounts(g, changes);
  if (typeof counts === 'string') return refuse(counts);
  return joined(g.table.text, base, [...counts, ...renumberAll(g, 'r', at + 1, 1, side === 'below' ? at + 1 : at + 2, n)]);
}

/** Delete a row of a tblr table. A row where a span of several rows starts is refused. */
export function tblrDeleteRow(g: Grid, at: number): EditResult {
  const why = tblrRefusal(g);
  if (why) return refuse(why);
  if (!g.rows[at]) return refuse(`no row ${at + 1}`);
  const starts = g.tblr!.spans.find((sp) => sp.row === at && sp.r > 1);
  if (starts) return refuse('a tblr span of several rows starts in the row: split the cell first');
  const base = deleteRow(flatGrid(g), at);
  if (!base.ok) return base;
  const n = g.rows.length;
  const changes = g.tblr!.spans.filter((sp) => sp.r > 1 && sp.row < at && at <= sp.row + sp.r - 1).map((span) => ({ span, axis: 'r' as const, value: span.r - 1 }));
  const counts = spanCounts(g, changes);
  if (typeof counts === 'string') return refuse(counts);
  return joined(g.table.text, base, [...counts, ...renumberAll(g, 'r', at + 1, -1, at + 2, n)]);
}

/** Insert a column in a tblr table: the colspec's entry (when it has one), a cell in every row, spans and selectors in step. */
export function tblrInsertColumn(g: Grid, at: number, o: InsertColumnOptions = {}): EditResult {
  const why = tblrRefusal(g);
  if (why) return refuse(why);
  if (at < 0 || at > g.columns) return refuse(`no place ${at} for a column`);
  const base = insertColumn(writableFlat(g), at, o);
  if (!base.ok) return base;
  const n = g.columns;
  const side = at === 0 ? 'left' : at === n ? 'right' : (o.side ?? 'right');
  const changes = g.tblr!.spans.filter((sp) => sp.c > 1 && sp.col < at && at <= sp.col + sp.c - 1).map((span) => ({ span, axis: 'c' as const, value: span.c + 1 }));
  const counts = spanCounts(g, changes);
  if (typeof counts === 'string') return refuse(counts);
  return joined(g.table.text, base, [...counts, ...renumberAll(g, 'c', at + 1, 1, side === 'right' ? at + 1 : at + 2, n)]);
}

/** Delete a column of a tblr table. A column where a span of several columns starts is refused. */
export function tblrDeleteColumn(g: Grid, at: number): EditResult {
  const why = tblrRefusal(g);
  if (why) return refuse(why);
  if (at < 0 || at >= g.columns) return refuse(`no column ${at + 1}`);
  const starts = g.tblr!.spans.find((sp) => sp.col === at && sp.c > 1);
  if (starts) return refuse('a tblr span of several columns starts in the column: split the cell first');
  const base = deleteColumn(writableFlat(g), at);
  if (!base.ok) return base;
  const n = g.columns;
  const changes = g.tblr!.spans.filter((sp) => sp.c > 1 && sp.col < at && at <= sp.col + sp.c - 1).map((span) => ({ span, axis: 'c' as const, value: span.c - 1 }));
  const counts = spanCounts(g, changes);
  if (typeof counts === 'string') return refuse(counts);
  return joined(g.table.text, base, [...counts, ...renumberAll(g, 'c', at + 1, -1, at + 2, n)]);
}

// ---------------------------------------------------------------- merging

const joinText = (a: string, b: string): string => (a === '' ? b : b === '' ? a : `${a} ${b}`);

/** The replacements that set a cell's span counts (`r`, `c`): its `\SetCell`'s option changed, or a `\SetCell[…]{}` put before its text. */
function setSpan(g: Grid, c: GridCell, r: number, cols: number): Replacement[] | string {
  const s = g.table.text;
  const sc = c.cell.setCell;
  if (g.tblr!.spans.some((sp) => sp.row === c.row && sp.col === c.col && sp.source === 'key')) return 'the span is set by a cell key of the inner spec';
  const want: Array<[string, number]> = [['r', r], ['c', cols]];
  if (!sc) {
    const opt = want.filter(([, v]) => v !== 1).map(([k, v]) => `${k}=${v}`).join(',');
    if (!opt) return [];
    return [{ from: c.text.from, to: c.text.from, insert: `\\SetCell[${opt}]{} ` }];
  }
  const keys = sc.opt ? readKeys(s, sc.opt.inner) : [];
  const reps: Replacement[] = [];
  const keep = keys.filter((k) => k.name !== 'r' && k.name !== 'c');
  for (const [name, v] of want) {
    const k = keys.find((x) => x.name === name);
    if (k && k.value && v !== 1) reps.push({ from: k.value.from, to: k.value.to, insert: String(v) });
  }
  const goneKeys = new Set(keys.filter((k) => (k.name === 'r' || k.name === 'c') && want.find(([n]) => n === k.name)![1] === 1));
  const added = want.filter(([name, v]) => v !== 1 && !keys.some((k) => k.name === name)).map(([k, v]) => `${k}=${v}`);
  const left = keys.length - goneKeys.size + added.length;
  const styles = s.slice(sc.styles.inner.from, sc.styles.inner.to).trim();
  if (left === 0 && styles === '') {
    // nothing left to say: the command goes, with the blanks after it
    return [{ from: sc.span.from, to: skipSpaces(s, sc.span.to, c.cell.content.to), insert: '' }];
  }
  if (left === 0 && sc.opt) return [{ from: sc.opt.span.from, to: sc.opt.span.to, insert: '' }];
  reps.push(...keyRemovals(keys, goneKeys));
  if (added.length) {
    if (!sc.opt) reps.push({ from: sc.span.from + '\\SetCell'.length, to: sc.span.from + '\\SetCell'.length, insert: `[${added.join(',')}]` });
    else if (!keys.length) reps.push({ from: sc.opt.inner.from, to: sc.opt.inner.to, insert: added.join(',') });
    else reps.push({ from: keys[keys.length - 1]!.span.to, to: keys[keys.length - 1]!.span.to, insert: `,${added.join(',')}` });
  }
  void keep;
  return reps;
}

/** Merge the cell over (row, col) with the cell after its span in a tblr table: `\SetCell[c=…]`, the texts joined, the covered cell emptied. */
export function tblrMergeRight(g: Grid, row: number, col: number): EditResult {
  const why = tblrRefusal(g);
  if (why) return refuse(why);
  const s = g.table.text;
  const sl = g.slots[row]?.[col];
  if (!sl || sl.kind === 'absent') return refuse('no cell there');
  const a = sl.kind === 'cell' ? sl.cell : sl.by;
  if (a.rowSpan > 1) return refuse('a cell spanning rows is merged right in a later stage');
  const nextCol = a.col + a.colSpan;
  if (nextCol >= g.columns) return refuse('the cell is in the last column');
  const bsl = g.slots[a.row]![nextCol]!;
  if (bsl.kind !== 'cell') return refuse('the cell after it is covered or absent');
  const b = bsl.cell;
  if (b.rowSpan > 1 || b.colSpan > 1) return refuse('the cell after it spans rows or columns');
  const span = setSpan(g, a, 1, a.colSpan + b.colSpan);
  if (typeof span === 'string') return refuse(span);
  const bt = s.slice(b.text.from, b.text.to);
  const reps: Replacement[] = [...span];
  if (bt !== '') {
    reps.push({ from: a.text.from, to: a.text.to, insert: joinText(s.slice(a.text.from, a.text.to), bt) });
    reps.push({ from: b.text.from, to: b.text.to, insert: '' });
  }
  return ok(s, mergeAt(reps));
}

/** Merge the cell over (row, col) with the cell below its span: `\SetCell[r=…]`, the texts joined, the covered cell emptied. */
export function tblrMergeDown(g: Grid, row: number, col: number): EditResult {
  const why = tblrRefusal(g);
  if (why) return refuse(why);
  const s = g.table.text;
  const sl = g.slots[row]?.[col];
  if (!sl || sl.kind === 'absent') return refuse('no cell there');
  const a = sl.kind === 'cell' ? sl.cell : sl.by;
  if (a.colSpan > 1) return refuse('a cell spanning columns is merged down in a later stage');
  const below = a.row + a.rowSpan;
  if (below >= g.rows.length) return refuse('the cell is in the last row');
  const bsl = g.slots[below]![a.col]!;
  if (bsl.kind !== 'cell') return refuse('the cell below is covered or absent');
  const b = bsl.cell;
  if (b.rowSpan > 1 || b.colSpan > 1) return refuse('the cell below spans rows or columns');
  const span = setSpan(g, a, a.rowSpan + 1, 1);
  if (typeof span === 'string') return refuse(span);
  const bt = s.slice(b.text.from, b.text.to);
  const reps: Replacement[] = [...span];
  if (bt !== '') {
    reps.push({ from: a.text.from, to: a.text.to, insert: joinText(s.slice(a.text.from, a.text.to), bt) });
    reps.push({ from: b.text.from, to: b.text.to, insert: '' });
  }
  return ok(s, mergeAt(reps));
}

/** Split a tblr span: its `r` and `c` go (the `\SetCell` too when nothing else is left in it); the text stays in the first cell. */
export function tblrSplitCell(g: Grid, row: number, col: number): EditResult {
  const why = tblrRefusal(g);
  if (why) return refuse(why);
  const sl = g.slots[row]?.[col];
  if (!sl || sl.kind === 'absent') return refuse('no cell there');
  const c = sl.kind === 'cell' ? sl.cell : sl.by;
  if (c.rowSpan === 1 && c.colSpan === 1) return refuse('the cell is not merged');
  const span = setSpan(g, c, 1, 1);
  if (typeof span === 'string') return refuse(span);
  return ok(g.table.text, span);
}

/** Insertions at the same point merged in order (a `\SetCell` put before a text that is replaced). */
function mergeAt(reps: Replacement[]): Replacement[] {
  const out: Replacement[] = [];
  for (const r of reps) {
    const same = out.find((x) => x.from === r.from && x.to === x.from && r.to > r.from);
    if (same) {
      same.to = r.to;
      same.insert += r.insert;
    } else out.push({ ...r });
  }
  return out;
}

// ---------------------------------------------------------------- alignment

/** The halign value of a `Q[…]`/`X[…]` option list, and the item holding it. */
const HALIGN = new Set(['l', 'c', 'r', 'j']);

/** Set column `col`'s horizontal alignment in a tblr table: the colspec's letter (`l c r j`), or the `Q[…]`/`X[…]` option. */
export function tblrSetAlignment(g: Grid, col: number, a: 'l' | 'c' | 'r' | 'j'): EditResult {
  const why = tblrRefusal(g);
  if (why) return refuse(why);
  const t = g.table;
  const s = t.text;
  if (!t.tblr?.colspec) return refuse('the tblr table has no colspec: its alignment is a column key (a later stage)');
  const c = t.columns[col];
  if (!c) return refuse(`no column ${col + 1}`);
  if (c.repeats.length) return refuse('a column inside *{n}{…}');
  const e = c.entry;
  if (HALIGN.has(e.letter)) return ok(s, [{ from: e.core.from, to: e.core.from + 1, insert: a }]);
  if (e.letter === 'Q' || e.letter === 'X') {
    const opt = e.args.find((x) => s[x.span.from] === '[');
    if (!opt) return ok(s, [{ from: e.core.from + 1, to: e.core.from + 1, insert: `[${a}]` }]);
    const keys = readKeys(s, opt.inner);
    const h = keys.find((k) => (k.value === null && HALIGN.has(k.name)) || k.name === 'halign');
    if (h) return ok(s, [h.value ? { from: h.value.from, to: h.value.to, insert: a } : { from: h.span.from, to: h.span.to, insert: a }]);
    if (!keys.length) return ok(s, [{ from: opt.inner.from, to: opt.inner.to, insert: a }]);
    return ok(s, [{ from: keys[keys.length - 1]!.span.to, to: keys[keys.length - 1]!.span.to, insert: `,${a}` }]);
  }
  if ('ptmbhf'.includes(e.letter) && e.args[0]) {
    // `p{3cm}` is tabularray's `Q[p,wd=3cm]`: written so, with the alignment
    const w = s.slice(e.args[0].inner.from, e.args[0].inner.to);
    return ok(s, [{ from: e.core.from, to: e.core.to, insert: `Q[${e.letter},wd=${w},${a}]` }]);
  }
  return refuse(`a ${e.letter} column cannot be aligned here`);
}

// ---------------------------------------------------------------- keys

/** How the inner spec's keys are written: their separator, the `=` and the line a new key goes on. */
function keyManner(t: Table): { sep: string; eq: string; trailing: boolean; indent: string | null } {
  const s = t.text;
  const keys = t.tblr!.keys;
  const inner = t.tblr!.inner.inner;
  let sep = ', ';
  if (keys.length >= 2) {
    const between = s.slice(keys[0]!.span.to, keys[1]!.span.from);
    sep = between.includes('\n') ? `,\n${/[ \t]*$/.exec(between)![0]}` : /,\s/.test(between) ? ', ' : ',';
  }
  const eq = keys.some((k) => k.value && /\s=\s/.test(s.slice(k.span.from, k.value.to))) ? ' = ' : '=';
  const last = keys[keys.length - 1];
  const trailing = last ? /^\s*,/.test(s.slice(last.span.to, inner.to)) : false;
  const indent = last && s.slice(inner.from, keys[0]!.span.from).includes('\n') ? /[ \t]*$/.exec(s.slice(inner.from, keys[0]!.span.from))![0] : null;
  return { sep, eq, trailing, indent };
}

/**
 * Set keys of a tblr table's inner spec (`stretch`, `colsep`, `width`, `hlines` …), each to a value,
 * to a key alone (`''` writes `hlines` without `=`), or away (null), in the spec's manner: a key there
 * gets its value replaced, a new one goes after the last (on a line of its own when the keys are),
 * and a spec that is a column spec alone becomes `colspec={…}` with the keys after it.
 */
export function setTblrKeys(t: Table, set: ReadonlyArray<readonly [string, string | null]>): Replacement[] | string {
  if (!t.tblr) return 'not a tblr table';
  const s = t.text;
  const sp = t.tblr;
  const write = (k: string, v: string, eq: string): string => (v === '' ? k : `${k}${eq}${v}`);
  if (sp.form === 'colspec') {
    const add = set.filter(([, v]) => v !== null);
    if (!add.length) return [];
    const cs = s.slice(sp.inner.inner.from, sp.inner.inner.to);
    return [{ from: sp.inner.inner.from, to: sp.inner.inner.to, insert: `colspec={${cs}}, ${add.map(([k, v]) => write(k, v!, '=')).join(', ')}` }];
  }
  const m = keyManner(t);
  const reps: Replacement[] = [];
  const gone = new Set<TblrKey>();
  const adds: string[] = [];
  for (const [name, value] of set) {
    const have = sp.keys.filter((k) => k.name === name && k.selectors.length === 0);
    if (!have.length) {
      if (value !== null) adds.push(write(name, value, m.eq));
      continue;
    }
    const last = have[have.length - 1]!;
    for (const k of have) if (k !== last || value === null) gone.add(k);
    if (value === null) continue;
    if (value === '') reps.push({ from: last.span.from, to: last.span.to, insert: name });
    else if (last.value) {
      if (s.slice(last.value.from, last.value.to) !== value) reps.push({ from: last.value.from, to: last.value.to, insert: value });
    } else reps.push({ from: last.span.from, to: last.span.to, insert: write(name, value, m.eq) });
  }
  reps.push(...keyRemovals(sp.keys, gone));
  if (adds.length) {
    const kept = sp.keys.filter((k) => !gone.has(k));
    const last = kept[kept.length - 1];
    if (!last) reps.push({ from: sp.inner.inner.from, to: sp.inner.inner.to, insert: adds.join(m.sep) });
    else if (m.trailing) {
      // `…,\n}`: after the last key's comma, each new key with its own
      const comma = s.indexOf(',', last.span.to);
      reps.push({ from: comma + 1, to: comma + 1, insert: adds.map((x) => `${m.sep.startsWith(',\n') ? m.sep.slice(1) : ' '}${x},`).join('') });
    } else reps.push({ from: last.span.to, to: last.span.to, insert: adds.map((x) => `${m.sep}${x}`).join('') });
  }
  return reps;
}

/** A key's name with its selectors, blanks taken out (`column{2}`, `row{odd[3]}`, `stretch`). */
export function keyFullName(s: string, k: TblrKey): string {
  const end = k.selectors.length ? k.selectors[k.selectors.length - 1]!.span.to : k.span.from + k.name.length;
  return s.slice(k.span.from, end).replace(/\s+/g, '');
}

/**
 * Edit a tblr table's inner keys at once: keys taken away, keys added (name with selectors, value;
 * `''` a key alone) after the last in the spec's manner, and replacements inside keys that stay. A
 * spec that is a column spec alone becomes `colspec={…}` with the new keys after it; one left with
 * only a `colspec={…}` written so (first, nothing round it) goes back to the column spec alone, the
 * inverse.
 */
export function editTblrKeys(t: Table, remove: readonly TblrKey[], add: ReadonlyArray<readonly [string, string]>, replace: readonly Replacement[] = []): Replacement[] {
  const s = t.text;
  const sp = t.tblr!;
  const write = (k: string, v: string, eq: string): string => (v === '' ? k : `${k}${eq}${v}`);
  if (sp.form === 'colspec') {
    if (!add.length) return [];
    const cs = s.slice(sp.inner.inner.from, sp.inner.inner.to);
    return [{ from: sp.inner.inner.from, to: sp.inner.inner.to, insert: `colspec={${cs}}, ${add.map(([k, v]) => write(k, v, '=')).join(', ')}` }];
  }
  const gone = new Set(remove);
  const kept = sp.keys.filter((k) => !gone.has(k));
  const ck = sp.colspecKey;
  if (!add.length && !replace.length && gone.size && ck && sp.colspec && kept.length === 1 && kept[0] === ck && ck.span.from === sp.inner.inner.from && s.slice(ck.span.from, ck.span.to) === `colspec={${s.slice(sp.colspec.from, sp.colspec.to)}}`)
    return [{ from: sp.inner.inner.from, to: sp.inner.inner.to, insert: s.slice(sp.colspec.from, sp.colspec.to) }];
  const m = keyManner(t);
  const reps: Replacement[] = [...replace, ...keyRemovals(sp.keys, gone)];
  if (add.length) {
    const adds = add.map(([k, v]) => write(k, v, m.eq));
    const last = kept[kept.length - 1];
    if (!last) reps.push({ from: sp.inner.inner.from, to: sp.inner.inner.to, insert: adds.join(m.sep) });
    else if (m.trailing) {
      const comma = s.indexOf(',', last.span.to);
      reps.push({ from: comma + 1, to: comma + 1, insert: adds.map((x) => `${m.sep.startsWith(',\n') ? m.sep.slice(1) : ' '}${x},`).join('') });
    } else reps.push({ from: last.span.to, to: last.span.to, insert: adds.map((x) => `${m.sep}${x}`).join('') });
  }
  return reps;
}

/** The value of a tblr table's inner key (the last one written), or null. */
export function tblrKeyValue(t: Table, name: string): { key: TblrKey; text: string | null } | null {
  const k = [...(t.tblr?.keys ?? [])].reverse().find((x) => x.name === name && x.selectors.length === 0);
  if (!k) return null;
  const v = k.value ? t.text.slice(k.value.from, k.value.to) : null;
  return { key: k, text: v && v.startsWith('{') && v.endsWith('}') ? v.slice(1, -1) : v };
}

