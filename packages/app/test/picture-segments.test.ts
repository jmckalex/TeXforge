/**
 * The Inspector's Segments section, its model (src/picture/segments-model.ts): the rows a path's
 * segments make (ends as the structure list writes them, kinds in words), which actions each row
 * offers and why one cannot apply, and the edits the buttons make, on a picture typeset by
 * TeXforge's own pdfTeX (packages/tikz/test/typeset.ts; needs MPTIKZ_DIR, else that part is skipped)
 * and, without a run, on the text alone.
 */
import { describe, expect, it } from 'vitest';
import { applyReplacements, EDGE_WHY, NO_SHAPE_WHY, parsePicture, type Item, type ItemMatch, type Statement } from '@texforge/tikz';
import { available, typesetPicture } from '../../tikz/test/typeset.ts';
import { matchesFor, typesetOf, type Typeset } from '../src/picture/model.ts';
import { ACTION_TITLES, SEGMENT_ROWS_MAX, segmentEdit, segmentsKey, segmentsView, type SegmentsTarget } from '../src/picture/segments-model.ts';

const PIC = String.raw`\begin{tikzpicture}
  \node[draw] (a) at (0,0) {A};
  \node[draw] (b) at (3,1) {B};
  \draw[->] (a) -- node[auto] {$x$} (b);
  \draw (a) to[bend right=20] (b.north);
  \draw (0,-1) -- (1,-1) .. controls (1.5,-0.5) and (2,-1.5) .. (3,-1) -| (4,0);
  \draw (a) edge[->] (b) edge (0,-1);
  \fill (0,-2) circle (2pt);
\end{tikzpicture}`;

const stOf = (text: string, starts: string): Statement => {
  const p = parsePicture(text);
  const walk = (items: readonly Item[]): Statement | null => {
    for (const it of items) {
      if (it.kind === 'statement' && text.slice(it.span.from, it.span.to).startsWith(starts)) return it;
      if (it.kind === 'scope') {
        const x = walk(it.items);
        if (x) return x;
      }
    }
    return null;
  };
  const st = walk(p.items);
  if (!st) throw new Error(starts);
  return st;
};
const target = (text: string, starts: string, m: ItemMatch | null = null): SegmentsTarget => ({ text, st: stOf(text, starts), m, unit: '', grid: 0.25 });

describe('the rows, without a run', () => {
  it('each segment: its ends as the structure list writes them, its kind in words', () => {
    const v = segmentsView(target(PIC, '\\draw (0,-1)'))!;
    expect(v.rows.map((r) => [r.ends, r.kind])).toEqual([
      ['(0,-1) → (1,-1)', 'straight'],
      ['(1,-1) → (3,-1)', 'curve'],
      ['(3,-1) → (4,0)', 'corner (-|)'],
    ]);
    expect(segmentsView(target(PIC, '\\draw[->] (a)'))!.rows.map((r) => [r.ends, r.kind])).toEqual([['a → b', 'straight']]);
    expect(segmentsView(target(PIC, '\\draw (a) to'))!.rows.map((r) => [r.ends, r.kind])).toEqual([['a → b.north', 'to-path, bend right 20°']]);
  });
  it('the actions each row offers: Curve where it is not a curve, Straighten where it is not straight, Split; Remove Point between two', () => {
    const v = segmentsView(target(PIC, '\\draw (0,-1)'))!;
    const offered = v.rows.map((r) => [!!r.curve, !!r.straighten, !!r.split, !!r.point]);
    expect(offered).toEqual([
      [true, false, true, true],
      [false, true, true, true],
      [true, true, true, false],
    ]);
    // without a run only Straighten can be made: the rest work from the drawing
    expect(v.waiting).toBe(true);
    expect(v.rows[1]!.straighten).toEqual({ ok: true, title: ACTION_TITLES.straighten });
    expect(v.rows[0]!.split).toEqual({ ok: false, title: NO_SHAPE_WHY });
    expect(v.rows.map((r) => r.point?.words)).toEqual(['(1,-1)', '(3,-1)', undefined]);
    expect(v.add.ok).toBe(false);
  });
  it('an edge operation takes none, and says why; a path without segments has no section', () => {
    const v = segmentsView(target(PIC, '\\draw (a) edge'))!;
    expect(v.rows.map((r) => [r.ends, r.kind, r.curve, r.split, r.why])).toEqual([
      ['a → b', 'edge', null, null, EDGE_WHY],
      ['a → (0,-1)', 'edge', null, null, EDGE_WHY],
    ]);
    expect(v.add).toEqual({ ok: false, title: EDGE_WHY });
    expect(segmentsView(target(PIC, '\\fill'))).toBeNull();
    expect(segmentsView(target(PIC, '\\node[draw] (a)'))).toBeNull();
  });
  it('a long path lists its first segments and counts the rest', () => {
    const many = Array.from({ length: SEGMENT_ROWS_MAX + 3 }, (_, i) => `(${i + 1},0)`).join(' -- ');
    const text = `\\begin{tikzpicture}\\draw (0,0) -- ${many};\\end{tikzpicture}`;
    const v = segmentsView(target(text, '\\draw'))!;
    expect([v.rows.length, v.more]).toEqual([SEGMENT_ROWS_MAX, 3]);
    expect(v.rows[SEGMENT_ROWS_MAX - 1]!.point).toBeNull();
  });
  it('Straighten on the text alone, and the key changes with what the section shows', () => {
    const t = target(PIC, '\\draw (0,-1)');
    const e = segmentEdit(t, 'straighten', 1);
    if ('why' in e) throw new Error(e.why);
    const after = applyReplacements(PIC, e.reps);
    expect(after).toContain('\\draw (0,-1) -- (1,-1) -- (3,-1) -| (4,0);');
    expect(segmentsKey(segmentsView(target(after, '\\draw (0,-1)')))).not.toBe(segmentsKey(segmentsView(t)));
  });
});

const paperOf = (pic: string): string => `\\documentclass{article}\n\\usepackage{tikz}\n\\begin{document}\n${pic}\n\\end{document}\n`;
async function typeset(pic: string): Promise<Typeset> {
  const paper = paperOf(pic);
  const from = paper.indexOf(pic);
  const r = await typesetPicture(paper, { from, to: from + pic.length });
  expect(r.errors).toEqual([]);
  return typesetOf(pic, new TextEncoder().encode(r.capture), [0, 0, 200, 200]);
}
/** The window's target for the statement that starts so: its own parse, the typeset's match by order. */
function live(t: Typeset, starts: string): SegmentsTarget {
  const st = stOf(t.text, starts);
  const p = parsePicture(t.text);
  const own = (items: readonly Item[]): Item | undefined => items.find((it) => it.span.from === st.span.from) ?? items.flatMap((it) => (it.kind === 'scope' ? [own(it.items)] : [])).find(Boolean);
  const item = own(p.items)!;
  const m = matchesFor(p, t).get(item)!;
  expect(m.status).toBe('editable');
  return { text: t.text, st: item as Statement, m, unit: '', grid: 0.25 };
}

describe.skipIf(!available())('the rows and edits on a typeset picture', () => {
  it('every action enabled where it applies; each edit typesets', async () => {
    const t0 = await typeset(PIC);
    const v = segmentsView(live(t0, '\\draw (0,-1)'))!;
    expect(v.waiting).toBe(false);
    expect(v.rows.map((r) => [r.curve?.ok, r.straighten?.ok, r.split?.ok, r.point?.remove.ok])).toEqual([
      [true, undefined, true, true],
      [undefined, true, true, false],
      [true, true, true, undefined],
    ]);
    expect(v.rows[1]!.point!.remove.title).toBe('Next to a to-path or a corner: Straighten or Curve that first');
    expect(v.add).toEqual({ ok: true, title: ACTION_TITLES.add });
    const edge = segmentsView(live(t0, '\\draw[->] (a)'))!;
    expect(edge.add.ok).toBe(false);
    expect(edge.add.title).toBe('It ends at the node b: draw on from it with the Edge tool');
    // each action, made and typeset again
    for (const [starts, action, index] of [
      ['\\draw[->] (a)', 'curve', 0],
      ['\\draw[->] (a)', 'split', 0],
      ['\\draw (a) to', 'curve', 0],
      ['\\draw (a) to', 'straighten', 0],
      ['\\draw (0,-1)', 'remove', 0],
      ['\\draw (0,-1)', 'straighten', 2],
      ['\\draw (0,-1)', 'split', 1],
      ['\\draw (0,-1)', 'curve', 2],
      ['\\draw (0,-1)', 'add', -1],
    ] as const) {
      const e = segmentEdit(live(t0, starts), action, index);
      if ('why' in e) throw new Error(`${starts} ${action}: ${e.why}`);
      const next = await typeset(applyReplacements(PIC, e.reps));
      const m = live(next, starts.replace(' to', ' ')).m!;
      expect(m.status, `${starts} ${action}`).toBe('editable');
    }
  });
});
