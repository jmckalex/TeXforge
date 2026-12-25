/**
 * Writing vertical edges (borders.ts): the column spec's rules, and per row a `\multicolumn`'s.
 *
 * - A column boundary asked for in every row whose line the spec draws gets the line in the spec:
 *   `|`, `||`, `!{\vrule width w}` (array), `!{\color{c}\vline}` for a colour other than the
 *   rows' `\arrayrulecolor`.
 * - Asked for in some rows only, each of those rows' cells gets a `\multicolumn{1}{…}{…}` of its
 *   own: the column's spec entry (`>{\bfseries}l`, `p{3cm}`) with the rules the row should have
 *   (the left ones only in the first column, LaTeX's rule: a column's template carries the rules
 *   after it). A cell that already is a `\multicolumn` gets its spec changed; one whose spec comes
 *   back to the column's own is unwrapped, so that setting an edge back gives the text back.
 * - Inside a `\multicolumn`'s span and past a short row's last cell no rule can be drawn: those
 *   edges are left, with a note.
 *
 * In a table whose `&` are lined up, the blanks after a cell wrapped or unwrapped grow or shrink
 * so that the next `&` stands where the other rows have theirs, when the text fits.
 */
import type { BorderLine, BorderMap } from './borders-read.ts';
import { colourArg, drawsLine, mcParts, specBoundaries, vGov } from './borders-read.ts';
import type { WriteCtx } from './borders-h.ts';
import { breaksLinesIn, diffReplacement } from './cells.ts';
import type { Replacement } from './edit.ts';
import { applyReplacements, columnsOfRow } from './edit.ts';
import type { GridCell } from './grid.ts';
import { blank, lineStart, rowStart, rowStop } from './manner.ts';
import type { ColumnType, SpecEntry } from './spec.ts';
import { parseSpec } from './spec.ts';
import { displayWidth } from './scan.ts';

/** One asked vertical edge: row, column boundary, the line wanted, and whether the line there already is it. */
export interface VAsk {
  r: number;
  b: number;
  line: BorderLine | null;
  keep: boolean;
}

type Types = ReadonlyMap<string, ColumnType> | undefined;

/** Commands that read their argument verbatim: TeX refuses them inside a `\multicolumn`'s argument. */
const VERBATIM = /\\(?:verb|Verb|lstinline|mintinline|spverb)(?![A-Za-z@])/;

/** Whether a spec's top-level entries are separated by blanks (`l c r`, `| l | c |`; rules side by side, `||`, count as one). */
function spaced(t: string, es: readonly SpecEntry[]): boolean {
  let pairs = 0;
  for (let i = 1; i < es.length; i++) {
    const a = es[i - 1]!;
    const b = es[i]!;
    if (a.kind === 'trivia' || b.kind === 'trivia') continue;
    if ((a.kind === 'rule' || a.kind === 'sep') && (b.kind === 'rule' || b.kind === 'sep')) continue;
    return false;
  }
  for (let i = 1; i + 1 < es.length; i++) {
    const e = es[i]!;
    if (e.kind !== 'trivia') continue;
    if (t.slice(e.span.from, e.span.to).includes('\n')) return false;
    pairs++;
  }
  return pairs > 0;
}

/** A top-level `*{n}{…}` holding a boundary to change (its inner boundaries, or rules of its own at its edges), or null. */
function repeatToUnroll(t: string, es: readonly SpecEntry[], changes: ReadonlyMap<number, string>): Extract<SpecEntry, { kind: 'repeat' }> | null {
  let col = 0;
  for (const e of es) {
    if (e.kind === 'column') col += e.columns;
    if (e.kind !== 'repeat') continue;
    const body = specBoundaries(e.entries);
    const n = (e.count ?? 1) * (body.length - 1);
    const lead = body[0]!.some((x) => drawsLine(t, x));
    const trail = body[body.length - 1]!.some((x) => drawsLine(t, x));
    for (const b of changes.keys()) if ((col < b && b < col + n) || (b === col && lead) || (b === col + n && trail)) return e;
    col += n;
  }
  return null;
}

/**
 * A spec (its text, without braces) with the lines at some boundaries replaced: `changes` maps a
 * boundary (0 … columns) to the line's new text (`|`, `||`, `!{…}`, or '' for none). Other
 * separators at the boundary (`@{}`) stay. A `*{n}{…}` holding a changed boundary is written out.
 */
export function setSpecLines(text: string, changes: ReadonlyMap<number, string>, types?: Types): { text: string } | { why: string } {
  let t = text;
  for (let i = 0; i < 16; i++) {
    const R = repeatToUnroll(t, parseSpec(t, 0, t.length, { types }), changes);
    if (!R) break;
    if (R.count === null) return { why: 'a rule inside a *{…}{…} whose count is not a number' };
    t = t.slice(0, R.span.from) + t.slice(R.body.inner.from, R.body.inner.to).repeat(R.count) + t.slice(R.span.to);
  }
  const es = parseSpec(t, 0, t.length, { types });
  const lines: SpecEntry[][] = [[]];
  const afterCol: number[] = [];
  let firstCol = -1;
  let col = 0;
  for (const e of es) {
    if (e.kind === 'column' || e.kind === 'repeat') {
      if (firstCol < 0) firstCol = e.span.from;
      const n = e.kind === 'column' ? e.columns : (e.count ?? 1) * (specBoundaries(e.entries).length - 1);
      for (let k = 0; k < n; k++) lines.push([]);
      col += n;
      afterCol[col] = e.span.to;
    } else if (drawsLine(t, e)) lines[lines.length - 1]!.push(e);
  }
  const sp = spaced(t, es);
  const reps: Replacement[] = [];
  for (const [b, nt] of changes) {
    if (b < 0 || b >= lines.length) return { why: `no column boundary ${b}` };
    const ls = lines[b]!;
    if (ls.length) {
      const first = ls[0]!;
      const last = ls[ls.length - 1]!;
      const between = es.filter((e) => e.kind !== 'trivia' && e.span.from >= first.span.from && e.span.to <= last.span.to);
      if (between.every((e) => ls.includes(e))) {
        let from = first.span.from;
        let to = last.span.to;
        if (nt === '' && sp) {
          if (t[to] === ' ') to++;
          else if (t[from - 1] === ' ') from--;
        }
        reps.push({ from, to, insert: nt });
      } else {
        reps.push({ from: first.span.from, to: first.span.to, insert: nt });
        for (const e of ls.slice(1)) reps.push({ from: e.span.from, to: e.span.to, insert: '' });
      }
    } else if (nt !== '') {
      if (b === 0) {
        const at = firstCol >= 0 ? firstCol : t.length;
        reps.push({ from: at, to: at, insert: sp ? `${nt} ` : nt });
      } else {
        const at = afterCol[b];
        if (at === undefined) return { why: 'a rule inside a column type of several columns' };
        reps.push({ from: at, to: at, insert: sp ? ` ${nt}` : nt });
      }
    }
  }
  return { text: applyReplacements(t, reps) };
}

/** A vertical line's text in a spec; `state`: the `\arrayrulecolor` a plain `|` takes in that row. */
export function vText(x: WriteCtx, line: BorderLine | null, state: string | undefined): string {
  if (!line) return '';
  const c = line.colour;
  const plain = c === state;
  const coloured = (rule: string): string => {
    x.packages.add('array');
    x.packages.add('xcolor');
    return `!{\\color${colourArg(c)}${rule}}`;
  };
  switch (line.style) {
    case 'double':
      return plain ? '||' : coloured('\\vline').repeat(2);
    case 'thick': {
      const w = line.width || '1pt';
      if (c !== undefined) return coloured(`\\vrule width ${w}`);
      x.packages.add('array');
      return `!{\\vrule width ${w}}`;
    }
    case 'dashed':
      x.packages.add('arydshln');
      return ':';
    default:
      return plain ? '|' : coloured('\\vline');
  }
}

/** The text of the line-drawing entries among a boundary's. */
const lineTextOf = (s: string, list: readonly SpecEntry[]): string => list.filter((e) => drawsLine(s, e)).map((e) => s.slice(e.span.from, e.span.to)).join('');

/**
 * Write the asked vertical edges into `x.reps`. Returns the vertical edges as they will be (for an
 * `\hhline`'s crossings) and whether a line was added, or the reason it cannot be done.
 */
export function writeVerticals(x: WriteCtx, asks: readonly VAsk[], types?: Types): { vAfter: BorderMap['v']; added: boolean } | string {
  const g = x.g;
  const s = x.s;
  const t = g.table;
  const specB = specBoundaries(t.spec);
  const vAfter = x.map.v.map((row) => [...row]);
  const byB = new Map<number, VAsk[]>();
  for (const a of asks) {
    if (a.keep) continue;
    if (!byB.has(a.b)) byB.set(a.b, []);
    byB.get(a.b)!.push(a);
  }
  const specChanges = new Map<number, string>();
  const changes = new Map<GridCell, { lead?: string; trail?: string }>();
  const change = (gc: GridCell, side: 'lead' | 'trail', text: string): void => {
    const c = changes.get(gc) ?? {};
    c[side] = text;
    changes.set(gc, c);
  };
  let inside = 0;
  let caption = false;
  const short = new Set<number>();
  let added = false;
  for (const [b, list] of [...byB].sort((p, q) => p[0] - q[0])) {
    const govs = g.rows.map((_, r) => vGov(g, r, b));
    const S = lineTextOf(s, specB[b] ?? []);
    const target = new Map<number, string>();
    for (const a of list) {
      const gov = govs[a.r]!;
      if (gov.kind === 'absent' || gov.kind === 'inside' || gov.kind === 'caption') {
        // no rule is drawn there; none asked is already so
        if (a.line && gov.kind === 'absent') short.add(a.r + 1);
        if (a.line && gov.kind === 'inside') inside++;
        if (a.line && gov.kind === 'caption') caption = true;
        continue;
      }
      target.set(a.r, vText(x, a.line, x.rowState[a.r]));
      vAfter[a.r]![b] = a.line;
      if (a.line) added = true;
    }
    if (!target.size) continue;
    // the spec takes the line when every row whose line it draws wants the same
    const P = govs.flatMap((gv, r) => (gv.kind === 'spec' && !gv.extra ? [r] : []));
    const tt = (r: number): string => target.get(r) ?? S;
    const T0 = P.length ? tt(P[0]!) : null;
    const whole = T0 !== null && T0 !== S && P.every((r) => tt(r) === T0);
    if (whole) specChanges.set(b, T0);
    const newS = whole ? T0 : S;
    for (const [r, text] of target) {
      const gov = govs[r]!;
      const side = b === 0 ? 'lead' : 'trail';
      if (gov.extra) change(gov.extra, 'lead', '');
      if (gov.kind === 'mc' || text !== newS) change(gov.cell!, side, text);
    }
  }
  // the spec
  const inner = t.args[t.specArg!]!.inner;
  const oldSpec = s.slice(inner.from, inner.to);
  let newSpec = oldSpec;
  if (specChanges.size) {
    const r = setSpecLines(oldSpec, specChanges, types);
    if ('why' in r) return r.why;
    newSpec = r.text;
    for (const d of diffReplacement(oldSpec, newSpec)) x.reps.push({ from: inner.from + d.from, to: inner.from + d.to, insert: d.insert });
  }
  const newB = specBoundaries(parseSpec(newSpec, 0, newSpec.length, { types })).map((list) => list.map((e) => newSpec.slice(e.span.from, e.span.to)).join(''));
  /** The column's spec entry as a `\multicolumn` takes it (X and tabulary's letters, which it does not take, as l, c, r). */
  const colText = (c: number): { text: string; swapped: boolean } | null => {
    const e = t.columns[c]?.entry;
    if (!e || e.columns !== 1) return null;
    if (e.letter === 'X') return { text: 'l', swapped: true };
    if (t.env === 'tabulary' && 'LCRJ'.includes(e.letter)) return { text: ({ L: 'l', C: 'c', R: 'r', J: 'l' } as Record<string, string>)[e.letter]!, swapped: true };
    return { text: s.slice(e.span.from, e.span.to), swapped: false };
  };
  /** What the spec gives a cell of one column at c, as a `\multicolumn`'s spec (its left rules only in the first column). */
  const template = (c: number): string | null => {
    const ct = colText(c);
    return ct ? `${c === 0 ? (newB[0] ?? '') : ''}${ct.text}${newB[c + 1] ?? ''}` : null;
  };
  for (const [gc, ch] of changes) {
    const cell = gc.cell;
    const map = new Map<number, string>();
    if (ch.lead !== undefined) map.set(0, ch.lead);
    if (ch.trail !== undefined) map.set(1, ch.trail);
    const content = s.slice(cell.content.from, cell.content.to);
    const mc = cell.multicolumn;
    if (mc) {
      if (!mcParts(mc)) return `a \\multicolumn whose spec is not one column (row ${gc.row + 1})`;
      const old = s.slice(mc.spec.inner.from, mc.spec.inner.to);
      const r = setSpecLines(old, map, types);
      if ('why' in r) return r.why;
      const tmpl = gc.colSpan === 1 ? template(gc.col) : null;
      const body = s.slice(mc.body.inner.from, mc.body.inner.to);
      const row = g.rows[gc.row]!.row;
      const emptiesRow = !row.end && body.trim() === '' && row.cells.every((c) => c === cell || c.content.from === c.content.to);
      // back to a plain cell when the spec gives it the same (a break by `\\` in an X or tabulary column stays in the \multicolumn, as the column would end the row)
      if (tmpl !== null && r.text === tmpl && !(colText(gc.col)!.swapped && breaksLinesIn(body)) && !emptiesRow) {
        // an empty cell's blank before its `&`, put there by the wrap, goes with it
        const to = !x.m.aligned && body.trim() === '' && /[ \t]/.test(s[mc.span.from - 1] ?? '\n') && s[mc.span.to] === ' ' && /^ (&|\\\\)/.test(s.slice(mc.span.to, mc.span.to + 3)) ? mc.span.to + 1 : mc.span.to;
        x.reps.push({ from: mc.span.from, to, insert: body });
        pad(x, gc, content, `${s.slice(cell.content.from, mc.span.from)}${body}${s.slice(mc.span.to, cell.content.to)}`);
      } else if (r.text !== old) x.reps.push({ from: mc.spec.inner.from, to: mc.spec.inner.to, insert: r.text });
      continue;
    }
    const tmpl = template(gc.col);
    if (tmpl === null) return `column ${gc.col + 1} is made by a column type of several columns`;
    if (gc.col > 0) map.delete(0);
    const r = setSpecLines(tmpl, map, types);
    if ('why' in r) return r.why;
    if (r.text === tmpl) continue;
    if (VERBATIM.test(content)) return `a cell holds \\verb, which TeX refuses inside the \\multicolumn a rule on part of a column needs (row ${gc.row + 1})`;
    if (colText(gc.col)!.swapped && breaksLinesIn(content)) return `a cell breaks its lines with \\\\: in a \\multicolumn the break would end the row (row ${gc.row + 1})`;
    // an empty cell after a blank: a blank before the `&` too (` \multicolumn{1}{l}{} & `)
    const gap = !x.m.aligned && content === '' && /[ \t]/.test(s[cell.content.from - 1] ?? '\n') && /^(&|\\\\)/.test(s.slice(cell.content.to, cell.content.to + 2)) ? ' ' : '';
    const insert = `\\multicolumn{1}{${r.text}}{${content}}${gap}`;
    x.reps.push({ from: cell.content.from, to: cell.content.to, insert });
    pad(x, gc, content, insert);
  }
  if (inside) x.notes.push('Vertical edges inside a merged cell (\\multicolumn) were left: a merged cell has no rules inside it.');
  if (short.size) x.notes.push(`Row${short.size > 1 ? 's' : ''} ${[...short].sort((p, q) => p - q).join(', ')} ${short.size > 1 ? 'are' : 'is'} short: no vertical rule is drawn past a row's last cell.`);
  if (caption) x.notes.push("longtable's caption row has no vertical rules.");
  return { vAfter, added };
}

/**
 * In a lined-up table, the blanks after a cell whose text changed from `was` to `now` (a wrap or
 * an unwrap), so that the `&` or row end after it stands where the other rows have theirs, when
 * the text fits; else they are left.
 */
function pad(x: WriteCtx, gc: GridCell, was: string, now: string): void {
  if (!x.m.aligned || now.includes('\n') || was.includes('\n')) return;
  const s = x.s;
  const c = gc.cell;
  const row = x.g.rows[gc.row]!.row;
  const last = c === row.cells[row.cells.length - 1];
  const stop = c.amp ? c.amp.from : row.end && last ? row.end.span.from : -1;
  if (stop < 0 || !blank(s, c.content.to, stop)) return;
  const gap = s.slice(c.content.to, stop);
  if (gap.includes('\t') || gap.length < 1) return;
  const ls = lineStart(s, rowStart(row));
  if (s.slice(ls, c.content.from).includes('\n')) return;
  // where the others have it: a row of one line, every column its own cell
  const ref = x.g.rows.map((r) => r.row).find((r) => r !== row && r.cells.length === x.C && !r.cells.some((y) => y.multicolumn) && !s.slice(rowStart(r), rowStop(r)).includes('\n'));
  if (!ref) return;
  const cols = columnsOfRow(s, ref);
  const end = gc.col + gc.colSpan - 1;
  const target = c.amp ? cols.amps[end] : cols.end;
  if (target === undefined || target === null) return;
  const want = target - displayWidth(s.slice(ls, c.content.from)) - displayWidth(now);
  if (want >= 1) x.reps.push({ from: c.content.to, to: stop, insert: ' '.repeat(want) });
}
