/**
 * The picture window's diagram mode, its model (src/picture/diagram-model.ts, docs/24 §4): on a
 * diagram typeset by pdfLaTeX (packages/tikz/test/fixtures/cd-iso.*: one cell's arrows made by a
 * command) and on diagrams typeset here with TeXforge's own pdfTeX (needs MPTIKZ_DIR, else
 * skipped): the grid's origins and the places beyond, cells' boxes, arrows' paths and marks, the
 * structure list, the Inspector's words, the selection tied to the source both ways, the arrow
 * keys; and an arrow's keys read for the Inspector.
 */

import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { picturesIn, readDiagram, type Diagram } from '@texforge/tikz';
import { available, typesetPicture } from '../../tikz/test/typeset.ts';
import { arrowKeys, diagramChip, diagramCounts, diagramTypesetOf, diagramView, inspectorOf, isDiagramText, labelWords, moveSelection, selectionAt, selectionSpan, structureOf } from '../src/picture/diagram-model.ts';
import { typesetOf } from '../src/picture/model.ts';

const dir = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../../tikz/test/fixtures');
const text = fs.readFileSync(path.join(dir, 'cd-iso.tex'), 'utf8').trimEnd();
const capture = new Uint8Array(fs.readFileSync(path.join(dir, 'cd-iso.tfcap')));
const t = typesetOf(text, capture, [0, 0, 66, 46.3]);
const dt = diagramTypesetOf(t);
const d = readDiagram(text)!;

const contains = (b: readonly number[], p: readonly number[]): boolean => b[0]! <= p[0]! && p[0]! <= b[2]! && b[1]! <= p[1]! && p[1]! <= b[3]!;

describe('the view: what the canvas draws', () => {
  const v = diagramView(d, dt);

  it('the grid: origins from the run, one more row and column beyond, places with dots, cells with their nodes', () => {
    expect(isDiagramText(text)).toBe(true);
    expect(isDiagramText('\\begin{tikzpicture}\\end{tikzpicture}')).toBe(false);
    expect([v.rows, v.columns, v.mode, v.current]).toEqual([2, 2, 'editable', true]);
    expect(v.xs).toHaveLength(3);
    expect(v.ys).toHaveLength(3);
    // columns left to right, rows downwards (the canvas's y is upwards); the step beyond is the last gap
    expect(v.xs[1]! > v.xs[0]! && v.xs[2]! > v.xs[1]!).toBe(true);
    expect(v.ys[1]! < v.ys[0]! && v.ys[2]! < v.ys[1]!).toBe(true);
    expect(v.xs[2]! - v.xs[1]!).toBeCloseTo(v.xs[1]! - v.xs[0]!, 5);
    expect(v.places).toHaveLength(9);
    const filled = v.places.filter((p) => p.filled);
    expect(filled.map((p) => `${p.row}-${p.column}`)).toEqual(['1-1', '1-2', '2-1', '2-2']);
    for (const p of filled) expect(contains(p.box, p.centre)).toBe(true);
    expect(v.places.filter((p) => p.beyond)).toHaveLength(5);
    // the frame covers the places beyond
    for (const p of v.places) expect(contains(v.frame!, p.centre)).toBe(true);
    expect(diagramChip(d)).toBe('commutative diagram, 2 × 2');
  });

  it('arrows: each read arrow with its status, path and label boxes; the run’s other arrows unread', () => {
    expect(v.arrows.map((a) => [a.status, a.labels, !!a.path, a.labelBoxes.length])).toEqual([
      // a cell whose run drew more arrows than were read: its arrows are shown, tied to no path (the run's are unread)
      ['shown', 'shown', false, 0],
      ['editable', 'editable', true, 1],
    ]);
    expect(v.arrows[0]!.why).toBe('an arrow here is made by a command (\\iso)');
    expect(v.unread).toHaveLength(4);
    expect(v.unread.every((u) => u.path)).toBe(true);
    expect(diagramCounts(d, v)).toEqual({ cells: 4, arrows: 2, shown: 1 });
  });

  it('a keystroke ahead of TeX: places by place; arrows only while the readings agree', () => {
    const typed = readDiagram(text.replace('B \\arrow', 'Bee \\arrow'))!;
    const a = diagramView(typed, dt);
    expect(a.current).toBe(false);
    expect(a.arrows.map((x) => x.status)).toEqual(['shown', 'editable']);
    const more = readDiagram(text.replace('& D', '& D \\arrow[l]'))!;
    const b = diagramView(more, dt);
    expect(b.arrows.map((x) => [x.status, !!x.path])).toEqual([
      ['unknown', false],
      ['unknown', false],
      ['unknown', false],
    ]);
    // a column typed: placed by the last gap until TeX says
    const wide = readDiagram(text.replace('& B', '& B & E'))!;
    const c = diagramView(wide, dt);
    expect(c.columns).toBe(3);
    expect(c.xs).toHaveLength(4);
    expect(c.places.find((p) => p.row === 1 && p.column === 3)!.filled).toBe(false);
  });

  it('before any typeset: no geometry, statuses unknown', () => {
    const v0 = diagramView(d, null);
    expect([v0.frame, v0.places.length, v0.mode]).toEqual([null, 0, 'unknown']);
    expect(v0.arrows.map((a) => a.status)).toEqual(['unknown', 'unknown']);
  });
});

describe('the structure list and the Inspector', () => {
  const v = diagramView(d, dt);

  it('rows, their cells, each cell’s arrows under it, then what commands drew', () => {
    const rows = structureOf(d, v);
    expect(rows.map((r) => [r.kind, r.depth, r.label, r.detail, r.status])).toEqual([
      ['row', 0, 'Row 1', '2 of 2 places filled', 'none'],
      ['cell', 1, 'A \\iso', '1-1', 'editable'],
      ['arrow', 2, 'A \\iso → C \\iso', 'g', 'shown'],
      ['cell', 1, 'B', '1-2', 'editable'],
      ['arrow', 2, 'B → D \\iso[u, bend ri…', 'h', 'editable'],
      ['row', 0, 'Row 2', '2 of 2 places filled', 'none'],
      ['cell', 1, 'C \\iso', '2-1', 'editable'],
      ['cell', 1, 'D \\iso[u, bend right=60]', '2-2', 'editable'],
      ['note', 0, 'Drawn by TeX alone', 'not selectable', 'none'],
      ['unread', 1, 'An arrow from 1-1', '\\iso', 'shown'],
      ['unread', 1, 'An arrow from 1-1', '\\iso', 'shown'],
      ['unread', 1, 'An arrow from 2-1', '\\iso', 'shown'],
      ['unread', 1, 'An arrow from 2-2', '\\iso', 'shown'],
    ]);
    expect(rows[9]!.why).toBe('Drawn by TeX from 1-1, whose arrows are shown: an arrow here is made by a command (\\iso). Not selectable.');
    expect(rows[11]!.why).toBe('Made by a command (\\iso) in 2-1: drawn by TeX, not selectable.');
    expect(rows[2]!.why).toBe('an arrow here is made by a command (\\iso)');
    expect(rows[2]!.select).toEqual({ kind: 'arrow', index: 0 });
    expect(rows[9]!.select).toBeNull();
  });

  it('the Inspector: an arrow’s ends, label and keys; a cell’s text and place; a row’s extra space; the diagram', () => {
    const a = inspectorOf(d, v, { kind: 'arrow', index: 1 });
    expect([a.head, a.detail]).toEqual(['Arrow B → D \\iso[u, bend ri…', 'Editable']);
    const f = Object.fromEntries(a.sections.flatMap((s) => s.fields).map((x) => [x.id ?? x.label, x.value]));
    expect(f['diagram-arrow-from']).toBe('1-2 (B)');
    expect(f['diagram-arrow-to']).toBe('2-2 (D \\iso[u, bend ri…)');
    expect(f['diagram-arrow-label-0']).toBe('on its left, the middle');
    expect(f['diagram-arrow-head']).toBe('arrow (the default)');
    const shown = inspectorOf(d, v, { kind: 'arrow', index: 0 });
    expect(shown.detail).toBe('Shown only');
    expect(shown.why).toEqual(['Shown: an arrow here is made by a command (\\iso).']);
    const c = inspectorOf(d, v, { kind: 'cell', row: 1, column: 2 });
    expect(c.head).toBe('Cell 1-2');
    expect(c.sections[0]!.fields.map((x) => x.value)).toEqual(['B', 'none', 'none', 'row 1, column 2 (1-2)', '1 written in it']);
    const empty = inspectorOf(d, v, { kind: 'cell', row: 3, column: 1 });
    expect(empty.head).toBe('An empty place, 3-1');
    const all = inspectorOf(d, v, null);
    expect([all.head, all.detail]).toEqual(['Commutative diagram, 2 × 2', '4 cells, 2 arrows, 1 shown']);
    const gaps = readDiagram('\\begin{tikzcd}[row sep=large, cramped, ampersand replacement=\\&] A \\&[2em] B \\\\[1ex] C \\& D \\end{tikzcd}')!;
    const gv = diagramView(gaps, null);
    expect(inspectorOf(gaps, gv, { kind: 'row', row: 1 }).sections[0]!.fields[0]!.value).toBe('[1ex]');
    expect(inspectorOf(gaps, gv, { kind: 'column', column: 2 }).sections[0]!.fields[0]!.value).toBe('[2em]');
    const top = inspectorOf(gaps, gv, null).sections;
    expect(top[0]!.fields.map((x) => x.value)).toEqual(['large', 'normal (the default)', 'yes']);
    expect(top[1]!.fields.map((x) => x.value)).toEqual(['ampersand replacement=\\&']);
  });

  it('a block: every part shown, with the reason', () => {
    const cd = '\\begin{tikzcd} A \\arrow[r] & B \\end{tikzcd}';
    const blocked = diagramTypesetOf(typesetOf(cd, new TextEncoder().encode('UNSUPPORTED cd internal \\tikzcd@ar@start\nTFCAP 1 pdftex 3.1.11\nBEGIN 1\nBOX 1pt 1pt 0pt\nPAGE\n'), [0, 0, 1, 1]));
    const bd = readDiagram(cd)!;
    const bv = diagramView(bd, blocked);
    expect(bv.mode).toBe('block');
    expect(structureOf(bd, bv).filter((r) => r.kind !== 'row').every((r) => r.status === 'shown')).toBe(true);
    expect(inspectorOf(bd, bv, { kind: 'arrow', index: 0 }).why[0]).toMatch(/^The whole diagram is shown: the capture macros do not support this tikz-cd/);
  });
});

describe('the selection and the source', () => {
  it('a selection selects its text; the cursor selects what it is in', () => {
    const sp = (sel: Parameters<typeof selectionSpan>[1]): string => {
      const r = selectionSpan(d, sel)!;
      return text.slice(r.from, r.to);
    };
    expect(sp({ kind: 'arrow', index: 1 })).toBe('\\arrow[d, "h"]');
    expect(sp({ kind: 'cell', row: 1, column: 2 })).toBe('B');
    expect(sp({ kind: 'cell', row: 1, column: 1 })).toBe('A \\iso');
    expect(sp({ kind: 'row', row: 2 })).toBe('C \\iso & D \\iso[u, bend right=60]');
    expect(sp({ kind: 'column', column: 2 })).toBe('B');
    expect(selectionAt(d, text.indexOf('"h"'))).toEqual({ kind: 'arrow', index: 1 });
    expect(selectionAt(d, text.indexOf('B'))).toEqual({ kind: 'cell', row: 1, column: 2 });
    expect(selectionAt(d, 3)).toBeNull();
    // round trip: every arrow and every cell
    d.arrows.forEach((_, i) => expect(selectionAt(d, selectionSpan(d, { kind: 'arrow', index: i })!.from)).toEqual({ kind: 'arrow', index: i }));
    for (const r of d.rows) for (const c of r.cells) expect(selectionAt(d, selectionSpan(d, { kind: 'cell', row: c.row, column: c.column })!.from)).toEqual({ kind: 'cell', row: c.row, column: c.column });
    // an empty place: a point between its separators, which selects it again
    const holes: Diagram = readDiagram('\\begin{tikzcd} A & & C \\end{tikzcd}')!;
    const at = selectionSpan(holes, { kind: 'cell', row: 1, column: 2 })!;
    expect(at.from).toBe(at.to);
    expect(selectionAt(holes, at.from)).toEqual({ kind: 'cell', row: 1, column: 2 });
  });

  it('the arrow keys: place to place within the grid; rows and columns along themselves', () => {
    expect(moveSelection(d, null, 'ArrowRight')).toEqual({ kind: 'cell', row: 1, column: 1 });
    expect(moveSelection(d, { kind: 'cell', row: 1, column: 1 }, 'ArrowRight')).toEqual({ kind: 'cell', row: 1, column: 2 });
    expect(moveSelection(d, { kind: 'cell', row: 1, column: 2 }, 'ArrowRight')).toEqual({ kind: 'cell', row: 1, column: 2 });
    expect(moveSelection(d, { kind: 'cell', row: 1, column: 2 }, 'ArrowDown')).toEqual({ kind: 'cell', row: 2, column: 2 });
    expect(moveSelection(d, { kind: 'row', row: 1 }, 'ArrowDown')).toEqual({ kind: 'row', row: 2 });
    expect(moveSelection(d, { kind: 'column', column: 2 }, 'ArrowLeft')).toEqual({ kind: 'column', column: 1 });
    expect(moveSelection(d, { kind: 'arrow', index: 1 }, 'ArrowUp')).toEqual({ kind: 'cell', row: 1, column: 2 });
  });
});

describe('an arrow’s keys, read for the Inspector', () => {
  const read = (body: string): { a: NonNullable<ReturnType<typeof readDiagram>>['arrows'][number]; t: string } => {
    const t = `\\begin{tikzcd} A ${body} & B \\end{tikzcd}`;
    return { a: readDiagram(t)!.arrows[0]!, t };
  };

  it('heads, tails, lines, shift, bend, crossing over, colour and width; the rest under Other', () => {
    const { a, t } = read('\\arrow[r, hook, two heads, dashed, shift left=2, bend right, crossing over, red, thick, looseness=2, "f"]');
    expect(arrowKeys(t, a)).toEqual({ head: 'two heads', tail: 'hook', line: 'dashed', shift: 'left 2', bend: 'right 30°', crossingOver: true, colour: 'red', width: 'thick', other: ['looseness=2'] });
    const named = read('\\arrow[r, mapsto]');
    expect(arrowKeys(named.t, named.a).tail).toBe('maps to');
    const back = read('\\arrow[r, hookleftarrow, draw=blue!50, line width=1pt]');
    expect(arrowKeys(back.t, back.a)).toMatchObject({ tail: 'hook', colour: 'blue!50', width: '1pt', other: ['hookleftarrow (drawn from its target to its start)'] });
    const dbl = read('\\arrow[r, Rightarrow, bend left=40]');
    expect(arrowKeys(dbl.t, dbl.a)).toMatchObject({ line: 'double (Rightarrow)', bend: 'left 40°' });
  });

  it('labels: their side along the arrow, on it, where along it', () => {
    const { a, t } = read('\\arrow[r, "f", "g"\', "h" description, "k"\' {near end, red}, "m" {pos=0.3}]');
    expect(a.labels.map((l) => labelWords(t, a, l)).map((w) => [w.side, w.on, w.position])).toEqual([
      ['left', false, 'the middle'],
      ['right', false, 'the middle'],
      ['left', true, 'the middle'],
      ['right', false, 'near end'],
      ['left', false, 'pos=0.3'],
    ]);
    const swapped = read('\\arrow[r, "f", swap]');
    expect(labelWords(swapped.t, swapped.a, swapped.a.labels[0]!).side).toBe('right');
  });
});

const engine = available();

describe.skipIf(!engine)('with TeX: the corpus’s diagrams as the window draws them', () => {
  const CORPUS = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../../../corpus/tikz-pictures');

  it('every editable arrow has a path; every cell its node box round its centre; the origins in order', { timeout: 300_000 }, async () => {
    let arrows = 0;
    let cells = 0;
    for (const name of ['tikzcd-basics.tex', 'tikzcd-absolute.tex', 'tikzcd-twocells.tex']) {
      const paper = fs.readFileSync(path.join(CORPUS, name), 'utf8');
      const found = picturesIn(paper).filter((f) => f.kind === 'diagram' && !f.inDefinition).slice(0, 4);
      for (const f of found) {
        const r = await typesetPicture(paper, { from: f.from, to: f.to });
        expect(r.errors).toEqual([]);
        const pic = paper.slice(f.from, f.to);
        const view = diagramView(readDiagram(pic), diagramTypesetOf(typesetOf(pic, new TextEncoder().encode(r.capture), [0, 0, 100, 100])));
        expect(view.mode, `${name} line ${f.line}: ${view.why}`).toBe('editable');
        for (let i = 1; i < view.xs.length; i++) expect(view.xs[i]!).toBeGreaterThan(view.xs[i - 1]!);
        for (let i = 1; i < view.ys.length; i++) expect(view.ys[i]!).toBeLessThan(view.ys[i - 1]!);
        for (const a of view.arrows) if (a.status === 'editable') expect(a.path, `${name} line ${f.line} arrow ${a.index}`).toBeTruthy();
        for (const p of view.places.filter((x) => x.filled)) expect(contains(p.box, p.centre)).toBe(true);
        arrows += view.arrows.filter((a) => a.path).length;
        cells += view.places.filter((x) => x.filled).length;
      }
    }
    expect(arrows).toBeGreaterThan(20);
    expect(cells).toBeGreaterThan(20);
  });
});
