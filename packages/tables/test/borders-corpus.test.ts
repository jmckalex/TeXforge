// Borders (docs/25 §3.8, borders.ts) over the corpus (corpus/tables): every structurally editable
// table, every preset on each single cell, each row, each column and the whole table:
//
// - the result parses and prints back byte for byte, has the same rows and columns, and every
//   cell keeps its text (a first cell's guard aside);
// - `bordersOf` the result has the asked edges as asked (or as they were, where no rule can be
//   drawn: inside a merged cell, past a short row) and every other edge as before;
// - the inverse (the asked edges set back to the lines `bordersOf` read before) gives the borders
//   back, and the text byte for byte where the table was in a form the writer produces: always
//   from the text the first round left (the writer's own form).
import { describe, expect, it } from 'vitest';
import { applyReplacements, bordersOf, BORDER_PRESETS, cellText, edgeLine, gridOf, parseTable, presetEdges, print, sameLine, setBorders, setEdgeLines } from '../src/index.ts';
import type { BorderLine, BorderMap, BorderPreset, BorderStyle, CellRange, Edge, EditResult, Grid } from '../src/index.ts';
import { normColour } from '../src/borders-read.ts';
import { corpusTables } from './corpus.ts';
import type { Case } from './corpus.ts';

const grid = (text: string, o: Case['o'] = {}): Grid => gridOf(parseTable(text, o), o);
const apply = (text: string, r: EditResult): string => {
  if (!r.ok) throw new Error(r.why);
  return applyReplacements(text, r.replacements);
};
const editable = (g: Grid): boolean => !g.uncounted && g.rows.every((r) => r.shown === null) && g.table.begin !== null && g.rows.length > 0;
/** Every cell's text by slot, a first cell's guard (`{}` before `[`, `*`, `(`) left out. */
const cellsOf = (g: Grid): string[][] => g.rows.map((_, r) => Array.from({ length: g.columns }, (_, c) => (cellText(g, r, c) ?? '∅').replace(/^\{\}(?=\s*[[*(\\])/, '')));

/** Refusals the borders may give, in words. */
const BORDER_WHY = /tblr|hhline|Xcline|multicolumn|column type|verb|breaks its lines|longtable|mixed with|comment|second line|not read|booktabs|count|shown|cannot be counted|no rows|outside/;

const key = (e: Edge): string => (e.kind === 'h' ? `h${e.boundary},${e.col}` : `v${e.row},${e.boundary}`);

/** Every edge of a map. */
function allEdges(m: BorderMap): Edge[] {
  const out: Edge[] = [];
  for (let k = 0; k <= m.rows; k++) for (let c = 0; c < m.columns; c++) out.push({ kind: 'h', boundary: k, col: c });
  for (let r = 0; r < m.rows; r++) for (let b = 0; b <= m.columns; b++) out.push({ kind: 'v', row: r, boundary: b });
  return out;
}

/** Whether a line is what a style asks for (single: any single-weight line; a colour left unsaid: any). */
function fits(l: BorderLine | null, style: BorderStyle | null): boolean {
  if (style === null) return l === null;
  if (!l) return false;
  if (style.colour !== undefined && (l.colour ?? '') !== (normColour(style.colour) ?? '')) return false;
  if (style.line === 'double') return l.style === 'double';
  if (style.line === 'thick') return l.style === 'thick' && l.width === (style.width ?? '1pt');
  return l.style === 'single' || l.style === 'heavy' || l.style === 'light';
}

/** Whether an edge can carry a line at all: not inside a merged cell, not past a short row's last cell, not longtable's caption row. */
function drawable(g: Grid, e: Edge): boolean {
  if (e.kind === 'v') {
    const cells = g.rows[e.row]!.cells;
    if (cells.some((c) => c.whole)) return false;
    const last = cells[cells.length - 1]!;
    if (e.boundary > last.col + last.colSpan) return false;
    return !cells.some((c) => c.col < e.boundary && e.boundary < c.col + c.colSpan);
  }
  if (e.boundary === 0 || e.boundary === g.rows.length) return true;
  const merged = (r: number): unknown => {
    const sl = g.slots[r]![e.col]!;
    const c = sl.kind === 'cell' ? sl.cell : sl.kind === 'absent' ? null : sl.by;
    return c && c.rowSpan > 1 ? c : null;
  };
  const m = merged(e.boundary);
  return !(m && merged(e.boundary - 1) === m);
}

/** One edit checked: its result read again against what was asked. Returns the text, or null for a refusal. */
function check(c: Case, g: Grid, range: CellRange, preset: BorderPreset, style: BorderStyle, o: { booktabs?: boolean } = {}): { text: string; asked: Edge[] } | null {
  const r = setBorders(g, range, preset, style, { ...o, types: c.o.types });
  if (!r.ok) {
    expect(r.why, `${preset} refused`).toMatch(BORDER_WHY);
    return null;
  }
  const text = apply(c.text, r);
  const g2 = grid(text, c.o);
  expect(print(g2.table), `${preset}: the round trip`).toBe(text);
  expect([g2.rows.length, g2.columns], `${preset}: rows and columns`).toEqual([g.rows.length, g.columns]);
  expect(cellsOf(g2), `${preset}: cells`).toEqual(cellsOf(g));
  const before = bordersOf(g);
  const after = bordersOf(g2);
  const asked = new Map<string, { e: Edge; style: BorderStyle | null }>();
  for (const gr of presetEdges(g, range, preset, style)) for (const e of gr.edges) asked.set(key(e), { e, style: gr.style });
  for (const e of allEdges(before)) {
    const a = asked.get(key(e));
    const was = edgeLine(before, e);
    const now = edgeLine(after, e);
    const where = `${preset} on ${JSON.stringify(range)}: edge ${key(e)}`;
    if (!a) expect(sameLine(now, was), `${where} (not asked) was ${JSON.stringify(was)}, is ${JSON.stringify(now)}`).toBe(true);
    else if (!drawable(g, e) && a.style !== null) expect(sameLine(now, was), `${where} (not drawable)`).toBe(true);
    else expect(fits(now, a.style), `${where}: ${JSON.stringify(now)} for ${JSON.stringify(a.style)}`).toBe(true);
  }
  return { text, asked: [...asked.values()].map((x) => x.e) };
}

/** The inverse of an edit: the asked edges set back to their old lines. */
function inverse(c: Case, text: string, before: BorderMap, asked: readonly Edge[]): string {
  const g2 = grid(text, c.o);
  const r = setEdgeLines(g2, asked.map((e) => ({ edge: e, line: edgeLine(before, e) })), { types: c.o.types });
  expect(r.ok, r.ok ? '' : r.why).toBe(true);
  const back = apply(text, r);
  const g3 = grid(back, c.o);
  expect(print(g3.table)).toBe(back);
  const now = bordersOf(g3);
  for (const e of allEdges(before)) expect(sameLine(edgeLine(now, e), edgeLine(before, e)), `inverse: edge ${key(e)} ${JSON.stringify(edgeLine(now, e))} for ${JSON.stringify(edgeLine(before, e))}`).toBe(true);
  expect(cellsOf(g3)).toEqual(cellsOf(grid(c.text, c.o)));
  return back;
}

/** The ranges tried on a table: each cell, each row, each column, the whole table. */
function rangesOf(g: Grid): CellRange[] {
  const out: CellRange[] = [];
  for (let r = 0; r < g.rows.length; r++) for (let col = 0; col < g.columns; col++) out.push({ top: r, left: col, bottom: r, right: col });
  for (let r = 0; r < g.rows.length; r++) out.push({ top: r, left: 0, bottom: r, right: g.columns - 1 });
  for (let col = 0; col < g.columns; col++) out.push({ top: 0, left: col, bottom: g.rows.length - 1, right: col });
  out.push({ top: 0, left: 0, bottom: g.rows.length - 1, right: g.columns - 1 });
  return out;
}

const STYLES: BorderStyle[] = [{ line: 'single' }, { line: 'double' }, { line: 'thick', width: '0.8pt' }, { line: 'single', colour: 'red' }, { line: 'booktabs' }];

let exact = 0;
let total = 0;

describe('borders over the corpus', () => {
  const cases = corpusTables().filter((c) => editable(grid(c.text, c.o)));
  it('has editable tables to try', () => expect(cases.length).toBeGreaterThan(40));
  for (const c of cases) {
    it(`${c.name}: presets, read back, and their inverses`, () => {
      const g = grid(c.text, c.o);
      const before = bordersOf(g);
      for (const range of rangesOf(g)) {
        const whole = range.top === 0 && range.left === 0 && range.bottom === g.rows.length - 1 && range.right === g.columns - 1;
        for (const preset of BORDER_PRESETS) {
          for (const style of whole ? STYLES : STYLES.slice(0, 1)) {
            const done = check(c, g, range, preset, style);
            if (!done) continue;
            const back = inverse(c, done.text, before, done.asked);
            total++;
            if (back === c.text) {
              exact++;
              continue;
            }
            // from the writer's own form the round trip is exact
            const g3 = grid(back, c.o);
            const again = check({ ...c, text: back }, g3, range, preset, style);
            if (!again) continue;
            expect(inverse({ ...c, text: back }, again.text, bordersOf(g3), again.asked), `${preset} on ${JSON.stringify(range)} from the writer's form`).toBe(back);
          }
        }
      }
    });
  }
  it('gives most texts back byte for byte the first time', () => {
    console.log(`borders over the corpus: ${exact} of ${total} inverses byte for byte at once`);
    expect(exact / Math.max(1, total)).toBeGreaterThan(0.6);
  });
});
