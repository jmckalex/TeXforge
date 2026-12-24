/**
 * Sorting rows by several keys (docs/25 §3.11, stage 4), on stage 2's rules (sort.ts), so that one
 * key gives `sortRows`'s result exactly:
 *
 * - the header rows stay (`headerRows`), and longtable's head and foot;
 * - the groups are the first key's (`sortGroups`): `\midrule`, `\addlinespace` and the other rules
 *   divide, and a row whose first key's cell is spanned by a `\multicolumn` heads a group; each
 *   group is sorted on its own, and rules stay at their boundaries (they belong to positions);
 * - rows tied by a `\multirow` move together, keyed by their first row;
 * - `rows` limits the sort to the rows in it (a `\multirow` crossing its edge is refused);
 * - each key compares by its own kind: `numeric` through `compareNumeric` (exact decimals, the
 *   column's decimal marker; text after numbers, then missing values, then empty cells, last
 *   either way), `text` with the markup taken out, `locale` by `Intl.Collator` in the document's
 *   language; `auto` (the default) is numeric when every non-empty key of the column reads as a
 *   number (`numberOf`), else locale when a language is given, else text. Empty keys go last
 *   either way. Ties go to the next key, then the rows' order (the sort is stable).
 */
import type { Grid } from './grid.ts';
import { cellOver } from './grid.ts';
import type { EditResult, Replacement } from './edit.ts';
import { ok, refuse, structureRefusal } from './edit.ts';
import { multirowRanges, permuteRows } from './move.ts';
import { compareNumeric, decimalOf } from './numbers.ts';
import type { SortKind } from './sort.ts';
import { headerRows, numberOf, plainText, sortGroups } from './sort.ts';

export interface SortKey {
  col: number;
  descending?: boolean;
  /** Default `auto`. */
  kind?: 'auto' | SortKind;
}

export interface SortKeysOptions {
  /** The document's language (a BCP 47 tag), for `locale` (and `auto` on text). */
  locale?: string;
  /** Sort only these rows (first and last, either order). */
  rows?: [number, number];
  /** Header rows that stay at the top; default detected (`headerRows`). */
  header?: number;
}

/** Sort the body's rows by several keys (see the module's comment). */
export function sortByKeys(g: Grid, keys: readonly SortKey[], o: SortKeysOptions = {}): EditResult & { kinds?: SortKind[]; sorted?: number; header?: number } {
  const why = structureRefusal(g);
  if (why) return refuse(why);
  if (!keys.length) return refuse('no column to sort by');
  for (const k of keys) if (k.col < 0 || k.col >= g.columns) return refuse(`no column ${k.col + 1}`);
  const s = g.table.text;
  const header = o.header ?? headerRows(g);
  let groups = sortGroups(g, keys[0]!.col, header);
  if (o.rows) {
    const a = Math.min(o.rows[0], o.rows[1]);
    const b = Math.max(o.rows[0], o.rows[1]);
    groups = groups.map((x) => ({ rows: x.rows.filter((r) => r >= a && r <= b) }));
  }
  groups = groups.filter((x) => x.rows.length > 1);
  if (!groups.length) return refuse('no rows to sort here (the header and group headings stay where they are)');
  // rows tied by a \multirow move as one, keyed by their first row
  const ties = multirowRanges(g);
  const units: number[][][] = [];
  for (const grp of groups) {
    const list: number[][] = [];
    for (const r of grp.rows) {
      const tie = ties.find(([a, b]) => a <= r && r <= b);
      if (tie && (!grp.rows.includes(tie[0]) || !grp.rows.includes(tie[1]))) return refuse('a \\multirow crosses the edge of the rows sorted');
      if (tie && r !== tie[0]) continue;
      list.push(tie ? Array.from({ length: tie[1] - tie[0] + 1 }, (_, k) => tie[0] + k) : [r]);
    }
    units.push(list);
  }
  const keyOf = (r: number, col: number): string => {
    const c = cellOver(g, r, col);
    return c ? s.slice(c.text.from, c.text.to).trim() : '';
  };
  const firsts = units.flat().map((u) => u[0]!);
  const comparators = keys.map((k) => {
    const texts = firsts.map((r) => keyOf(r, k.col));
    const kind: SortKind = k.kind && k.kind !== 'auto' ? k.kind : texts.filter((t) => t !== '').every((t) => numberOf(t) !== null) && texts.some((t) => t !== '') ? 'numeric' : o.locale ? 'locale' : 'text';
    const desc = k.descending ?? false;
    let cmp: (a: string, b: string) => number;
    if (kind === 'numeric') {
      const numeric = compareNumeric({ decimal: decimalOf(texts), descending: desc });
      cmp = numeric;
    } else {
      let collator: Intl.Collator;
      try {
        collator = new Intl.Collator(kind === 'locale' ? o.locale : 'und', { numeric: true, sensitivity: kind === 'locale' ? 'variant' : 'base' });
      } catch {
        collator = new Intl.Collator('und', { numeric: true, sensitivity: 'base' });
      }
      cmp = (a, b) => {
        if (a === '' || b === '') return a === b ? 0 : a === '' ? 1 : -1;
        const d = collator.compare(plainText(a), plainText(b));
        return desc ? -d : d;
      };
    }
    return { col: k.col, kind, cmp };
  });
  const reps: Replacement[] = [];
  let sorted = 0;
  for (const list of units) {
    const rows = list.map((u, i) => ({ u, i, k: comparators.map((c) => keyOf(u[0]!, c.col)) }));
    rows.sort((a, b) => {
      for (let j = 0; j < comparators.length; j++) {
        const d = comparators[j]!.cmp(a.k[j]!, b.k[j]!);
        if (d !== 0) return d;
      }
      return a.i - b.i;
    });
    const positions = list.flat();
    sorted += positions.length;
    reps.push(...permuteRows(g, positions, rows.flatMap((x) => x.u), { endEmpty: true }));
  }
  const r = ok(s, reps);
  return r.ok ? { ...r, kinds: comparators.map((c) => c.kind), sorted, header } : r;
}
