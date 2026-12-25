/**
 * Colour in tables (docs/25 §4 "Zebra stripes", "Cell colours"; stage 5): colortbl's commands, which
 * xcolor's `table` option loads (`packages: ['xcolor']` stands for `\usepackage[table]{xcolor}`).
 *
 * - **Stripes** (`setStripes`, `removeStripes`, `stripesOf`): `\rowcolors{start}{odd}{even}` right
 *   before the table (its own line when the table starts its line). It stays in force to the end of
 *   the group it is in: in a float that is the float; a table in no environment but the document
 *   stripes the tables after it too, which the result notes. Rows are counted as colortbl counts
 *   them, every `\cr`: a `\cline` or `\cmidrule` is a row too. By default the body's first row is
 *   plain and its second shaded (`gray!10`), the header left out. A `\rowcolors` that is not the
 *   table's own (before an earlier table in the same group) is not taken away.
 * - **A cell** (`setCellColour`): `\cellcolor{c}` at the start of its text (inside a `\multicolumn`'s
 *   argument, before a `\multirow`); the covered cells of a merged cell are coloured each in its own
 *   source cell. Changed in place, or taken away (`null`).
 * - **A row** (`setRowColour`): `\rowcolor{c}` before the row's first cell (`\rowcolor{c} a & b \\`),
 *   its first cell guarded from the optional arguments `\rowcolor` may still take.
 * - **A column** (`setColumnColour`): `>{\columncolor{c}}` before its spec entry (a `*{n}{…}` opened
 *   round it); a `>{…}` holding only the colour goes with it.
 *
 * A colour is an expression the document's xcolor reads (`gray!10`, a `\definecolor`'s name) or a
 * model and its values (`{ model: 'HTML', spec: 'D9E7F5' }`). The palette a window offers can come
 * from `@texforge/tikz`'s `documentColours` (xcolor's names, the option's sets, the preamble's own).
 */
import type { Grid, GridCell } from './grid.ts';
import type { Lead } from './parse.ts';
import { rowStart } from './manner.ts';
import type { EditResult, Replacement } from './edit.ts';
import { guardMoved, ok, refuse, structureRefusal, withPackages } from './edit.ts';
import type { Span } from './scan.ts';
import { argAt, commentEnd, csAt, csEnd, groupEnd, lineCounter, skipSpaces } from './scan.ts';
import { headerRows } from './sort.ts';
import type { Place } from './around.ts';
import { containersOut, lineBefore, removeSpan } from './around.ts';
import type { CellRef } from './headers.ts';
import type { SpecEntry } from './spec.ts';
import { tblrCellColourOf, tblrColours, tblrColumnColourOf, tblrRemoveStripes, tblrRowColourOf, tblrSetCellColour, tblrSetColumnColour, tblrSetRowColour, tblrSetStripes, tblrStripesOf } from './tblr-style.ts';

export type Colour = string | { model: string; spec: string };

/** A colour's arguments as colortbl takes them: `{gray!10}`, `[HTML]{D9E7F5}`. */
export const colourArgs = (c: Colour): string => (typeof c === 'string' ? `{${c}}` : `[${c.model}]{${c.spec}}`);

/** A colour command's `[model]{spec}` arguments at `at` (after its name and blanks), as a span and as text. */
function colourAt(s: string, at: number, to = s.length): { span: Span; text: string } | null {
  let k = skipSpaces(s, at, to);
  const from = k;
  if (s[k] === '[') {
    const g = groupEnd(s, k, to);
    if (g < 0) return null;
    k = skipSpaces(s, g, to);
  }
  if (s[k] !== '{') return null;
  const g = groupEnd(s, k, to);
  if (g < 0) return null;
  return { span: { from, to: g }, text: s.slice(from, g) };
}

/** A colour's arguments as written read back: `{gray!10}` → `gray!10`, `[HTML]{D9E7F5}` → the model and values. */
export function colourFromArgs(text: string): Colour {
  const m = /^\s*(?:\[([^\]]*)\])?\s*\{([\s\S]*)\}\s*$/.exec(text);
  if (!m) return text;
  return m[1] !== undefined ? { model: m[1].trim(), spec: m[2]!.trim() } : m[2]!.trim();
}

// ---------------------------------------------------------------- stripes

export interface Stripes {
  /** The first row striped (colortbl counts every `\cr`, rule rows of `\cline` and `\cmidrule` too). */
  start: number;
  odd: string;
  even: string;
  /** `\rowcolors*`, and its optional commands (`[\hline]`). */
  star: boolean;
  commands: string | null;
  /** The command, in the place's text. */
  span: Span;
  /** The table's own: in the table's innermost environment, or with only blanks between it and the table. */
  own: boolean;
  line: number;
}

/** The `\rowcolors` in force at the table: the last one before it at its own level in its innermost environment (or the document). */
export function stripesOf(p: Place): Stripes | null {
  if (p.grid.tblr) return tblrStripesOf(p);
  const s = p.text;
  const f = p.found;
  // the innermost environment holding the table (a box command's group is read through), or the document
  const inner = containersOut(f).find((c) => !c.name.startsWith('\\'));
  const doc = /\\begin\s*\{document\}/.exec(s);
  const from = inner ? s.indexOf('}', inner.from) + 1 : doc && doc.index < f.from ? doc.index + doc[0].length : 0;
  let depth = 0;
  let found: Stripes | null = null;
  const lineOf = lineCounter(s);
  // the groups of box commands holding the table (`\resizebox{…}{!}{`) are read through
  const boxes = containersOut(f).filter((c) => c.name.startsWith('\\') && c.from >= from);
  for (let i = from; i < f.from; i++) {
    const c = s[i];
    if (c === '%') {
      i = commentEnd(s, i) - 1;
      continue;
    }
    if (c === '{' && boxes.some((b) => i > b.from && groupEnd(s, i) === b.to)) continue;
    if (c === '{') depth++;
    else if (c === '}') depth--;
    if (c !== '\\') continue;
    const name = csAt(s, i);
    if (name === null) break;
    const after = csEnd(i, name);
    if (name === 'begin') depth++;
    else if (name === 'end') depth--;
    else if (name === 'rowcolors' && depth === 0) {
      let k = after;
      const star = s[k] === '*';
      if (star) k++;
      k = skipSpaces(s, k);
      let commands: string | null = null;
      if (s[k] === '[') {
        const a = argAt(s, k);
        if (!a) continue;
        commands = s.slice(a.inner.from, a.inner.to);
        k = skipSpaces(s, a.span.to);
      }
      const args: string[] = [];
      for (let n = 0; n < 3; n++) {
        k = skipSpaces(s, k);
        const a = s[k] === '{' ? argAt(s, k) : null;
        if (!a) break;
        args.push(s.slice(a.inner.from, a.inner.to));
        k = a.span.to;
      }
      if (args.length === 3) {
        const own = inner !== undefined || /^\s*$/.test(s.slice(k, f.from).replace(/%[^\n]*/g, ''));
        found = { start: Number(args[0]!.trim()) || 1, odd: args[1]!.trim(), even: args[2]!.trim(), star, commands, span: { from: i, to: k }, own, line: lineOf(i) };
      }
      i = k - 1;
      continue;
    }
    i = after - 1;
  }
  return found;
}

/** The row number colortbl gives the body's first row: every `\cr` before it counted (rule rows of `\cline` and `\cmidrule` too). */
export function firstBodyRow(g: Grid, header = headerRows(g)): number {
  let n = header;
  for (let b = 0; b <= header; b++) n += g.boundaries[b]!.filter((r) => (r.name === 'cline' || r.name === 'cmidrule') && r.cols).length;
  return n + 1;
}

export interface StripeOptions {
  /** The first row striped; default the body's first row (`firstBodyRow`). */
  start?: number;
  /** The shading; default `gray!10`. */
  colour?: string;
  /** The body's first row plain (default) or shaded. */
  first?: 'plain' | 'shaded';
  /** The odd and even rows' colours, written as given (an empty one is no colour). */
  odd?: string;
  even?: string;
}

/** Stripe the table's rows: `\rowcolors` right before it (or its own one changed). */
export function setStripes(p: Place, o: StripeOptions = {}): EditResult & { notes?: string[] } {
  if (p.grid.tblr) return tblrSetStripes(p, o);
  const s = p.text;
  const g = p.grid;
  if (g.table.begin === null) return refuse('not a table environment');
  const start = o.start ?? firstBodyRow(g);
  const colour = o.colour ?? 'gray!10';
  // the first striped row plain: the shade on rows of the other parity
  const shadeOdd = (o.first ?? 'plain') === 'plain' ? start % 2 === 0 : start % 2 === 1;
  const odd = o.odd ?? (shadeOdd ? colour : '');
  const even = o.even ?? (shadeOdd ? '' : colour);
  const cmd = `\\rowcolors{${start}}{${odd}}{${even}}`;
  const now = stripesOf(p);
  const notes: string[] = [];
  let r: EditResult;
  if (now && now.own) r = ok(s, [{ from: now.span.from, to: now.span.to, insert: now.star || now.commands !== null ? `\\rowcolors${now.star ? '*' : ''}${now.commands !== null ? `[${now.commands}]` : ''}{${start}}{${odd}}{${even}}` : cmd }]);
  else {
    if (now) notes.push(`the \\rowcolors at line ${now.line} stripes this table already; this one takes its place from here on`);
    r = ok(s, [lineBefore(s, stripesAnchor(p), cmd)]);
  }
  if (!containersOut(p.found).length) notes.push('\\rowcolors stays in force to the end of the group: the tables after this one are striped too');
  if (g.boundaries.slice(firstBodyRowIndex(g) + 1).some((b) => b.some((x) => (x.name === 'cline' || x.name === 'cmidrule') && x.cols))) notes.push('a \\cline or \\cmidrule in the body counts as a row: the stripes change step there');
  const out = withPackages(r, ['xcolor']);
  return out.ok ? { ...out, ...(notes.length ? { notes } : {}) } : out;
}

const firstBodyRowIndex = (g: Grid): number => headerRows(g);

/** Where a new `\rowcolors` goes: before the outermost box command holding the table inside its environment, else before the table. */
function stripesAnchor(p: Place): number {
  let at = p.found.from;
  for (const c of containersOut(p.found)) {
    if (!c.name.startsWith('\\')) break;
    at = c.from;
  }
  return at;
}

/** Take the table's own stripes away. */
export function removeStripes(p: Place): EditResult {
  if (p.grid.tblr) return tblrRemoveStripes(p);
  const now = stripesOf(p);
  if (!now) return refuse('the table has no stripes');
  if (!now.own) return refuse(`the stripes come from the \\rowcolors at line ${now.line}, which stripes the tables after it too`);
  return ok(p.text, [removeSpan(p.text, now.span)]);
}

// ---------------------------------------------------------------- cells

/** The source cells the slots name: a covered slot's own cell, a spanned slot's \multicolumn (each once). */
function colourCells(g: Grid, refs: readonly CellRef[]): GridCell[] | string {
  const out: GridCell[] = [];
  for (const r of refs) {
    const gr = g.rows[r.row];
    if (!gr) return `no row ${r.row + 1}`;
    if (gr.shown) return `row ${r.row + 1} is shown, not editable: ${gr.shown}`;
    const sl = g.slots[r.row]?.[r.col];
    if (!sl) return `no column ${r.col + 1}`;
    const c = sl.kind === 'cell' ? sl.cell : sl.kind === 'spanned' ? sl.by : sl.kind === 'covered' ? sl.own : null;
    if (!c || c.whole || out.includes(c)) continue;
    out.push(c);
  }
  return out;
}

/**
 * Where a cell's `\cellcolor` goes: at its text's start, inside a `\multicolumn`'s or `\multirow`'s
 * last argument (colortbl reads it anywhere in the cell, and there the parse still sees the span).
 */
function colourSlot(g: Grid, c: GridCell): number {
  return skipSpaces(g.table.text, c.text.from, c.text.to);
}

/** A cell's `\cellcolor`, or null. */
export function cellColourOf(g: Grid, row: number, col: number): { colour: Colour; span: Span } | null {
  if (g.tblr) return tblrCellColourOf(g, row, col);
  const sl = g.slots[row]?.[col];
  const c = !sl ? null : sl.kind === 'cell' ? sl.cell : sl.kind === 'spanned' ? sl.by : sl.kind === 'covered' ? sl.own : null;
  if (!c) return null;
  const s = g.table.text;
  const at = colourSlot(g, c);
  if (csAt(s, at) !== 'cellcolor') return null;
  const a = colourAt(s, csEnd(at, 'cellcolor'), c.cell.content.to);
  return a ? { colour: colourFromArgs(a.text), span: { from: at, to: a.span.to } } : null;
}

/**
 * Where a `\cellcolor` goes in a cell, and what is written: at its text's start; in an empty cell,
 * before its `&` (or row end) after the blanks there, with a blank after it when one stood before
 * (`& \cellcolor{c} &`), so that taking it away gives the text back.
 */
function colourInsert(g: Grid, c: GridCell, cmd: string): Replacement {
  const s = g.table.text;
  const mc = c.cell.multicolumn;
  const cc = c.cell.content;
  if (mc || cc.from !== cc.to) {
    const at = colourSlot(g, c);
    return { from: at, to: at, insert: cmd };
  }
  const stop = c.cell.amp ? c.cell.amp.from : c.cell.span.to;
  let at = c.cell.span.from;
  while (at < stop && /\s/.test(s[at]!)) at++;
  return { from: at, to: at, insert: at > 0 && /\s/.test(s[at - 1]!) ? `${cmd} ` : cmd };
}

/**
 * Colour the cells (or, with `null`, take their colour away). A `\multirow` counted downwards whose
 * rows below are coloured is noted: colortbl paints each row after the one above, over the text
 * reaching into it; anchored at the bottom (`\multirow{-n}`) it is painted last.
 */
export function setCellColour(g: Grid, refs: readonly CellRef[], colour: Colour | null): EditResult & { notes?: string[] } {
  if (g.tblr) return tblrSetCellColour(g, refs, colour);
  const s = g.table.text;
  const cells = colourCells(g, refs);
  if (typeof cells === 'string') return refuse(cells);
  const reps: Replacement[] = [];
  for (const c of cells) {
    const now = cellColourOf(g, c.row, c.col) ?? ownColour(g, c);
    if (now) {
      if (colour === null) {
        let to = now.span.to;
        // the blank written after it goes with it, when one stands before it
        if (now.span.from > 0 && /\s/.test(s[now.span.from - 1]!)) while (s[to] === ' ' || s[to] === '\t') to++;
        reps.push({ from: now.span.from, to, insert: '' });
      } else {
        const a = colourAt(s, csEnd(now.span.from, 'cellcolor'))!;
        reps.push({ from: a.span.from, to: a.span.to, insert: colourArgs(colour) });
      }
    } else if (colour !== null) reps.push(colourInsert(g, c, `\\cellcolor${colourArgs(colour)}`));
  }
  if (colour === null) guardMoved(g, reps, (r) => r);
  const r = withPackages(ok(s, reps), colour !== null && reps.length ? ['xcolor'] : []);
  const over = colour !== null && cells.some((c) => c.rowSpan > 1 && (c.cell.multirow?.n ?? 0) > 0 && refs.some((x) => x.row > c.row && x.row < c.row + c.rowSpan && x.col >= c.col && x.col < c.col + c.colSpan));
  return over && r.ok ? { ...r, notes: ['The rows below a \\multirow are painted after it and cover its text: anchor it at the bottom (merge with the text in the last row).'] } : r;
}

/** The `\cellcolor` of a cell found where `colourInsert` writes it (an empty cell's, before its `&`). */
function ownColour(g: Grid, c: GridCell): { span: Span } | null {
  const s = g.table.text;
  const cc = c.cell.content;
  if (c.cell.multicolumn) return null;
  const at = skipSpaces(s, cc.from, cc.to);
  if (csAt(s, at) !== 'cellcolor') return null;
  const a = colourAt(s, csEnd(at, 'cellcolor'), cc.to);
  return a ? { span: { from: at, to: a.span.to } } : null;
}

// ---------------------------------------------------------------- rows

/** A row's `\rowcolor` (in its lead), or null. */
export function rowColourOf(g: Grid, row: number): { colour: Colour; lead: Lead } | null {
  if (g.tblr) return tblrRowColourOf(g, row);
  const gr = g.rows[row];
  if (!gr) return null;
  const s = g.table.text;
  const lead = [...gr.row.lead].reverse().find((x): x is Lead => x.kind === 'lead' && x.name === 'rowcolor');
  if (!lead) return null;
  const a = colourAt(s, csEnd(lead.span.from, 'rowcolor'), lead.span.to);
  return a ? { colour: colourFromArgs(a.text), lead } : null;
}

/** Colour whole rows (or, with `null`, take their `\rowcolor` away). */
export function setRowColour(g: Grid, rows: readonly number[], colour: Colour | null): EditResult {
  if (g.tblr) return tblrSetRowColour(g, rows, colour);
  const s = g.table.text;
  if (g.table.begin === null) return refuse('not a table environment');
  const reps: Replacement[] = [];
  for (const row of [...new Set(rows)]) {
    const gr = g.rows[row];
    if (!gr) return refuse(`no row ${row + 1}`);
    if (gr.shown) return refuse(`row ${row + 1} is shown, not editable: ${gr.shown}`);
    if (gr.cells.some((c) => c.whole)) return refuse("longtable's caption row is not coloured as a row");
    const now = rowColourOf(g, row);
    if (now) {
      if (colour === null) reps.push(removeSpan(s, now.lead.span));
      else {
        const a = colourAt(s, csEnd(now.lead.span.from, 'rowcolor'), now.lead.span.to)!;
        reps.push({ from: a.span.from, to: a.span.to, insert: colourArgs(colour) });
      }
    } else if (colour !== null) {
      const at = rowStart(gr.row);
      reps.push({ from: at, to: at, insert: `\\rowcolor${colourArgs(colour)} ` });
    }
  }
  guardMoved(g, reps, (r) => r);
  return withPackages(ok(s, reps), colour !== null && reps.length ? ['xcolor'] : []);
}

// ---------------------------------------------------------------- columns

type ColumnEntry = Extract<SpecEntry, { kind: 'column' }>;

/** A column's `\columncolor` in its `>{…}`, with the `>{…}` holding it. */
function columnColourIn(s: string, e: ColumnEntry): { colour: Colour; command: Span; pre: Span; alone: boolean } | null {
  for (const p of e.pre) {
    const t = s.slice(p.inner.from, p.inner.to);
    const m = /\\columncolor(?![A-Za-z@])/.exec(t);
    if (!m) continue;
    const at = p.inner.from + m.index;
    const a = colourAt(s, at + m[0].length, p.inner.to);
    if (!a) continue;
    let to = a.span.to;
    while (s[to] === ' ' || s[to] === '\t') to++;
    const alone = s.slice(p.inner.from, at).trim() === '' && s.slice(to, p.inner.to).trim() === '';
    return { colour: colourFromArgs(a.text), command: { from: at, to }, pre: p.span, alone };
  }
  return null;
}

/** A column's `\columncolor`, or null. */
export function columnColourOf(g: Grid, col: number): Colour | null {
  if (g.tblr) return tblrColumnColourOf(g, col);
  const e = g.table.columns[col]?.entry;
  return e ? (columnColourIn(g.table.text, e)?.colour ?? null) : null;
}

/** Colour whole columns in the spec (or, with `null`, take their `\columncolor` away). */
export function setColumnColour(g: Grid, cols: readonly number[], colour: Colour | null): EditResult {
  if (g.tblr) return tblrSetColumnColour(g, cols, colour);
  const why = structureRefusal(g);
  if (why) return refuse(why);
  const s = g.table.text;
  const reps: Replacement[] = [];
  const done = new Set<unknown>();
  for (const col of [...new Set(cols)].sort((a, b) => a - b)) {
    const c = g.table.columns[col];
    if (!c) return refuse(`no column ${col + 1}`);
    const e = c.entry;
    if (e.columns !== 1) return refuse('a column type of several columns');
    const now = columnColourIn(s, e);
    const R = c.repeats[0]?.entry;
    if (R && (done.has(R) || (now === null && colour === null))) continue;
    let entry: string;
    if (now) entry = colour === null ? (now.alone ? s.slice(e.span.from, now.pre.from) + s.slice(now.pre.to, e.span.to) : s.slice(e.span.from, now.command.from) + s.slice(now.command.to, e.span.to)) : s.slice(e.span.from, now.command.from) + `\\columncolor${colourArgs(colour)}` + s.slice(now.command.to, e.span.to);
    else if (colour !== null) entry = `>{\\columncolor${colourArgs(colour)}}${s.slice(e.span.from, e.span.to)}`;
    else continue;
    if (!R) {
      reps.push({ from: e.span.from, to: e.span.to, insert: entry });
      continue;
    }
    // a column inside *{n}{…}: the repeat opened round it (repeats of two or more kept)
    if (c.repeats.length > 1 || R.count === null || R.entries.filter((x) => x.kind !== 'trivia').length !== 1) return refuse('a column inside a nested *{…}{…} or a repeat of several columns');
    const unit = s.slice(R.body.inner.from, R.body.inner.to);
    const before = c.repeats[0]!.copy;
    const after = R.count - before - 1;
    const rep = (k: number): string => (k === 0 ? '' : k === 1 ? unit : `*{${k}}{${unit}}`);
    // other columns of the same repeat chosen too are coloured alike: the repeat then stays one
    const chosen = cols.filter((k) => g.table.columns[k]?.repeats[0]?.entry === R).length;
    reps.push({ from: R.span.from, to: R.span.to, insert: chosen === R.count ? `*{${R.count}}{${entry}}` : `${rep(before)}${entry}${rep(after)}` });
    done.add(R);
  }
  return withPackages(ok(s, reps), colour !== null && reps.length ? ['xcolor'] : []);
}

// ---------------------------------------------------------------- reading

/** The colours a table uses: its cells', rows', columns' and rules', as written. */
export function tableColours(g: Grid): string[] {
  const s = g.table.text;
  const out = new Set<string>(g.tblr ? tblrColours(g) : []);
  const re = /\\(?:cellcolor|rowcolor|columncolor|arrayrulecolor|color|textcolor|colorbox|doublerulesepcolor)(?![A-Za-z@])\s*/g;
  for (let m = re.exec(s); m; m = re.exec(s)) {
    const a = colourAt(s, m.index + m[0].length);
    if (a) {
      const c = colourFromArgs(a.text);
      out.add(typeof c === 'string' ? c : `[${c.model}]{${c.spec}}`);
    }
  }
  return [...out];
}
