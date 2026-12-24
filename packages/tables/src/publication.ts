/**
 * Make It Publication Quality (docs/25 §3.8): a table in booktabs' style.
 *
 * - The full rules (`\hline`, `\firsthline`, `\lasthline`, makecell's `\Xhline`, arydshln's
 *   `\hdashline`) at the top become `\toprule`, at the bottom `\bottomrule`, under the header
 *   `\midrule`. The header's rule is the first doubled one, else (in a grid, a rule at every
 *   boundary) the one under the first row, else the first rule inside the table. A doubled rule
 *   becomes one. The other full rules go in a grid; in a table that is not one they divided
 *   groups and become `\addlinespace`.
 * - A table without a top or a bottom rule gets one; one with no rules and a first row that reads
 *   as a header (bold or small capitals, or text over numbers) gets a `\midrule` under it.
 * - `\cline{a-b}` (and `\cdashline`, `\Xcline`) becomes `\cmidrule(lr){a-b}`, trimmed only on the
 *   sides that are inside the table; booktabs' rules already there are kept, trims included.
 * - Vertical rules (`|`, arydshln's `:`) go from the spec and from every `\multicolumn`'s spec.
 * - booktabs is needed.
 *
 * Refused: `\hhline` (its argument draws its own rules), longtable's heads and feet (a later
 * stage). Not invertible; its oracle is golden outputs and a compile with the shape confirmed.
 */
import type { Grid, Rule } from './grid.ts';
import type { Lead } from './parse.ts';
import { blank, lineEnd, lineStart, mannerOf, rowStart, rowStop } from './manner.ts';
import type { EditResult, Replacement } from './edit.ts';
import { guardMoved, ok, refuse, withPackages } from './edit.ts';
import type { SpecEntry } from './spec.ts';
import { headerRows, ruledEverywhere } from './sort.ts';

const FULL = new Set(['hline', 'firsthline', 'lasthline', 'Xhline', 'hdashline']);
const PARTIAL = new Set(['cline', 'cdashline', 'Xcline']);

/** The replacement taking a lead away: its line when it has the line to itself, else it and the blanks before it. */
function removeLead(s: string, l: Lead): Replacement {
  const ls = lineStart(s, l.span.from);
  const le = lineEnd(s, l.span.to);
  if (blank(s, ls, l.span.from) && blank(s, l.span.to, le)) return { from: ls, to: Math.min(s.length, le + 1), insert: '' };
  let from = l.span.from;
  while (from > 0 && (s[from - 1] === ' ' || s[from - 1] === '\t') && from > ls) from--;
  if (from === ls) {
    // first on its line, others after it: it and the blanks after it
    let to = l.span.to;
    while (s[to] === ' ' || s[to] === '\t') to++;
    return { from: l.span.from, to, insert: '' };
  }
  return { from, to: l.span.to, insert: '' };
}

/** The vertical rules of spec entries, as replacements taking them away (one blank beside each in a spaced spec). */
function specRules(s: string, entries: readonly SpecEntry[], out: Replacement[]): void {
  for (const e of entries) {
    if (e.kind === 'repeat') specRules(s, e.entries, out);
    if (e.kind !== 'rule') continue;
    let { from, to } = e.span;
    if (s[to] === ' ') to++;
    else if (s[from - 1] === ' ' && s[from - 2] !== '{') from--;
    out.push({ from, to, insert: '' });
  }
}

/** Convert the table to booktabs' style. */
export function publicationStyle(g: Grid): EditResult & { changed?: string[] } {
  const t = g.table;
  const s = t.text;
  if (t.begin === null) return refuse('not a table environment');
  if (g.tblr) return refuse("a tblr table: its rules are tabularray's booktabs library and keys (a later stage)");
  const all = g.boundaries.flat();
  if (all.some((r) => r.name === 'hhline')) return refuse('an \\hhline draws its own rules (a later stage)');
  if (g.rows.some((r) => r.section !== 'body')) return refuse("longtable's heads and feet are converted in a later stage");
  if (g.rows.length === 0) return refuse('the table has no rows');
  const n = g.rows.length;
  const w = g.columns;
  const m = mannerOf(g);
  const reps: Replacement[] = [];
  const changed: string[] = [];
  const fulls = (b: number): Rule[] => g.boundaries[b]!.filter((r) => FULL.has(r.name));
  const inner = Array.from({ length: Math.max(0, n - 1) }, (_, k) => k + 1);
  const grid = ruledEverywhere(g);
  let header = inner.find((b) => fulls(b).length >= 2) ?? (grid ? 1 : inner.find((b) => fulls(b).length > 0)) ?? -1;
  const hasBooktabs = all.some((r) => r.name === 'toprule' || r.name === 'midrule' || r.name === 'bottomrule');
  // full rules
  for (let b = 0; b <= n; b++) {
    const f = fulls(b);
    if (!f.length) continue;
    const want = b === 0 ? 'toprule' : b === n ? 'bottomrule' : b === header ? 'midrule' : grid ? null : 'addlinespace';
    const already = g.boundaries[b]!.some((r) => r.name === want);
    f.forEach((r, k) => {
      if (k === 0 && want && !already) reps.push({ from: r.lead.span.from, to: r.lead.span.to, insert: `\\${want}` });
      else reps.push(removeLead(s, r.lead));
    });
  }
  if (reps.length) changed.push('rules');
  // the top, the bottom, a header's rule where there is none
  const indent = m.indent;
  const first = g.rows[0]!.row;
  const last = g.rows[n - 1]!.row;
  const has = (b: number, names: string[]): boolean => g.boundaries[b]!.some((r) => names.includes(r.name) || FULL.has(r.name));
  if (!has(0, ['toprule'])) {
    const start = rowStart(first);
    const ls = lineStart(s, start);
    reps.push(blank(s, ls, start) ? { from: ls, to: ls, insert: `${indent}\\toprule\n` } : { from: start, to: start, insert: '\\toprule ' });
    changed.push('top rule');
  }
  const after = (r: typeof last, insert: string): Replacement => {
    const stop = rowStop(r);
    if (!r.end) return { from: stop, to: stop, insert: `${m.endSep}${m.rowEnd}\n${indent}${insert}` };
    const le = lineEnd(s, stop);
    const at = /^[ \t\r]*(%.*)?$/.test(s.slice(stop, le)) ? le : stop;
    return { from: at, to: at, insert: `\n${indent}${insert}` };
  };
  if (!has(n, ['bottomrule'])) {
    reps.push(after(last, '\\bottomrule'));
    changed.push('bottom rule');
  }
  if (header < 0 && !hasBooktabs && n >= 2) {
    const h = headerRows(g);
    if (h > 0 && h < n && !g.boundaries[h]!.some((r) => r.name === 'midrule')) {
      header = h;
      reps.push(after(g.rows[h - 1]!.row, '\\midrule'));
      changed.push('header rule');
    }
  }
  // partial rules
  for (const r of all) {
    if (!PARTIAL.has(r.name) || !r.lead.range) continue;
    const { from, to } = r.lead.range;
    const trim = `${from > 1 ? 'l' : ''}${to < w ? 'r' : ''}`;
    reps.push({ from: r.lead.span.from, to: r.lead.span.to, insert: `\\cmidrule${trim ? `(${trim})` : ''}{${s.slice(r.lead.range.span.from, r.lead.range.span.to).trim()}}` });
    if (!changed.includes('partial rules')) changed.push('partial rules');
  }
  // vertical rules
  const vertical: Replacement[] = [];
  specRules(s, t.spec, vertical);
  for (const gr of g.rows) for (const c of gr.cells) if (c.cell.multicolumn) specRules(s, c.cell.multicolumn.specEntries, vertical);
  if (vertical.length) changed.push('vertical rules');
  reps.push(...vertical);
  if (!changed.length) return refuse('the table is in booktabs’ style already');
  // booktabs' rules take `[` (and `(` in a longtable) where `\hline` took nothing, and a row end
  // takes `[` and `*` where a rule it replaced stood between
  guardMoved(g, reps, (r) => r);
  const r = withPackages(ok(s, reps), ['booktabs']);
  return r.ok ? { ...r, changed } : r;
}
