// Matrix rows and columns inserted or deleted: the references elsewhere in the picture to a matrix
// of nodes' cells by their automatic names (`m-2-1`) renumbered so that they keep naming the same
// cells; with TeX, a line drawn between two cells still joins them after a row is inserted above.
import { describe, expect, it } from 'vitest';
import type { Item, Replacement, Statement } from '../src/index.ts';
import {
  applyReplacements,
  cellReferences,
  deleteColumn,
  deleteRow,
  flatItems,
  insertColumn,
  insertRow,
  matchPicture,
  parsePicture,
  picturesIn,
  print,
  readCapture,
  readMatrix,
  referencesTo,
} from '../src/index.ts';
import { available, typesetPicture } from './typeset.ts';

/** An edit applied: its replacements do not overlap, and the text parses and prints back. */
function apply(text: string, reps: readonly Replacement[] | null): string {
  expect(reps).not.toBeNull();
  const sorted = [...reps!].sort((a, b) => a.from - b.from || a.to - b.to);
  for (let k = 1; k < sorted.length; k++) expect(sorted[k]!.from).toBeGreaterThanOrEqual(sorted[k - 1]!.to);
  const out = applyReplacements(text, reps!);
  expect(print(parsePicture(out))).toBe(out);
  return out;
}

const pic = (body: string): string => `\\begin{tikzpicture}\n${body}\n\\end{tikzpicture}`;
const items = (t: string): Item[] => flatItems(parsePicture(t).items).map((x) => x.item);
const matrices = (t: string) => items(t).filter((i): i is Statement => i.kind === 'statement' && i.command === 'matrix').map((i) => readMatrix(t, i)!);
const firstMatrix = (t: string) => matrices(t)[0]!;
/** The picture's lines after the matrix. */
const after = (t: string): string => t.slice(t.indexOf('\n  };\n') + 6, t.indexOf('\\end{tikzpicture}'));

const grid = '  \\matrix (m) [matrix of nodes, row sep=2mm] {\n    a & b \\\\\n    c & d \\\\\n    e & f \\\\\n  };\n';

describe('renumbering references to matrix cells', () => {
  const t = pic(grid + '  \\draw (m-1-1) -- (m-2-2) -- (m-3-1);');

  it('inserts a row before, between and after', () => {
    expect(after(apply(t, insertRow(t, firstMatrix(t), 1)))).toBe('  \\draw (m-2-1) -- (m-3-2) -- (m-4-1);\n');
    expect(after(apply(t, insertRow(t, firstMatrix(t), 2)))).toBe('  \\draw (m-1-1) -- (m-3-2) -- (m-4-1);\n');
    expect(after(apply(t, insertRow(t, firstMatrix(t), 3)))).toBe('  \\draw (m-1-1) -- (m-2-2) -- (m-4-1);\n');
    expect(after(apply(t, insertRow(t, firstMatrix(t), 4)))).toBe('  \\draw (m-1-1) -- (m-2-2) -- (m-3-1);\n');
  });

  it('deletes a row: the references below move up, those to it are left and reported', () => {
    const mx = firstMatrix(t);
    const out = apply(t, deleteRow(t, mx, 2));
    expect(out).toContain('    a & b \\\\\n    e & f \\\\\n  };');
    expect(after(out)).toBe('  \\draw (m-1-1) -- (m-2-2) -- (m-2-1);\n');
    const gone = referencesTo(t, mx, 'row', 2);
    expect(gone.map((r) => t.slice(r.span.from, r.span.to))).toEqual(['m-2-2']);
    expect(gone[0]).toMatchObject({ row: 2, column: 2 });
    expect(referencesTo(t, mx, 'row', 1).map((r) => r.column)).toEqual([1]);
  });

  it('inserts and deletes a column', () => {
    const mx = firstMatrix(t);
    expect(after(apply(t, insertColumn(t, mx, 1)))).toBe('  \\draw (m-1-2) -- (m-2-3) -- (m-3-2);\n');
    expect(after(apply(t, insertColumn(t, mx, 2)))).toBe('  \\draw (m-1-1) -- (m-2-3) -- (m-3-1);\n');
    expect(after(apply(t, insertColumn(t, mx, 3)))).toBe('  \\draw (m-1-1) -- (m-2-2) -- (m-3-1);\n');
    const del = apply(t, deleteColumn(t, mx, 1));
    expect(del).toContain('    b \\\\\n    d \\\\\n    f \\\\');
    expect(after(del)).toBe('  \\draw (m-1-1) -- (m-2-1) -- (m-3-1);\n');
    expect(referencesTo(t, mx, 'column', 1).map((r) => t.slice(r.span.from, r.span.to))).toEqual(['m-1-1', 'm-3-1']);
    expect(after(apply(t, deleteColumn(t, mx, 2)))).toBe('  \\draw (m-1-1) -- (m-2-2) -- (m-3-1);\n');
  });

  it('keeps anchors, and reads every place a node name goes', () => {
    const lines = [
      '  \\draw (m-2-1.north) to[bend left] (m-2-2.30) edge (m-3-1.north east);',
      '  \\path ($(m-1-1)!0.5!(m-2-2)$) node {mid} ++(m-3-2);',
      '  \\node[draw, fit=(m-1-1) (m-2-2)] {};',
      '  \\draw (m-2-1 |- m-3-2) -- (m-1-1-|m-2-2) -- (m-3-1) |- (m-2-2);',
      '  \\foreach \\n in {m-2-1,m-3-2} \\fill (\\n) circle (1pt);',
      '  \\node[below=of m-2-1] {x};',
      '  \\draw ( m-2-2 ) -- (intersection of m-1-1--m-2-1 and m-1-2--m-2-2);',
    ];
    const s = pic(grid + lines.join('\n'));
    expect(after(apply(s, insertRow(s, firstMatrix(s), 2)))).toBe(
      [
        '  \\draw (m-3-1.north) to[bend left] (m-3-2.30) edge (m-4-1.north east);',
        '  \\path ($(m-1-1)!0.5!(m-3-2)$) node {mid} ++(m-4-2);',
        '  \\node[draw, fit=(m-1-1) (m-3-2)] {};',
        '  \\draw (m-3-1 |- m-4-2) -- (m-1-1-|m-3-2) -- (m-4-1) |- (m-3-2);',
        '  \\foreach \\n in {m-3-1,m-4-2} \\fill (\\n) circle (1pt);',
        '  \\node[below=of m-3-1] {x};',
        '  \\draw ( m-3-2 ) -- (intersection of m-1-1--m-3-1 and m-1-2--m-3-2);',
        '',
      ].join('\n'),
    );
  });

  it("leaves another matrix's names alone, and reads a hyphenated name", () => {
    const s = pic(
      grid +
        '  \\matrix (my-m) [matrix of nodes] at (4,0) {\n    p & q \\\\\n    r & s \\\\\n  };\n' +
        '  \\matrix (m-1) [matrix of math nodes] at (8,0) {\n    x \\\\\n    y \\\\\n  };\n' +
        '  \\draw (m-2-1) -- (my-m-2-1) -- (m-1-2-1) -- (n-2-1) -- (km-2-1);',
    );
    const [m, my, m1] = matrices(s);
    expect(my!.name).toBe('my-m');
    const last = (u: string): string => u.slice(u.lastIndexOf('\\draw'), u.indexOf('\\end{tikzpicture}'));
    expect(last(apply(s, insertRow(s, m!, 1)))).toBe('\\draw (m-3-1) -- (my-m-2-1) -- (m-1-2-1) -- (n-2-1) -- (km-2-1);\n');
    expect(last(apply(s, insertRow(s, my!, 1)))).toBe('\\draw (m-2-1) -- (my-m-3-1) -- (m-1-2-1) -- (n-2-1) -- (km-2-1);\n');
    expect(last(apply(s, insertColumn(s, my!, 1)))).toBe('\\draw (m-2-1) -- (my-m-2-2) -- (m-1-2-1) -- (n-2-1) -- (km-2-1);\n');
    expect(last(apply(s, insertRow(s, m1!, 2)))).toBe('\\draw (m-2-1) -- (my-m-2-1) -- (m-1-3-1) -- (n-2-1) -- (km-2-1);\n');
    expect(cellReferences(s, my!).map((r) => [r.row, r.column])).toEqual([[2, 1]]);
  });

  it('leaves a cell with a name of its own, a comment and node texts alone', () => {
    const s = pic(
      '  \\matrix (m) [matrix of nodes] {\n    a & b \\\\\n    |(x)| c & |[name=y, red]| d \\\\\n    (m-2-1) & f \\\\\n  };\n' +
        '  \\draw (x) -- (y) -- (m-2-1) -- (m-2-2) -- (m-3-2); % (m-3-2)\n' +
        '  \\node at (0,0) {(m-3-2)} node[below] {m-3-2};\n' +
        '  \\matrix (n) [matrix of nodes] at (3,0) {\n    (m-3-2) \\\\\n  };',
    );
    const mx = firstMatrix(s);
    const out = apply(s, insertRow(s, mx, 1));
    // the cells named x and y have no m-2-1 and m-2-2 (TikZ's name=m-2-1 comes first and is overridden): those name nothing, before and after
    expect(out).toContain('  \\draw (x) -- (y) -- (m-2-1) -- (m-2-2) -- (m-4-2); % (m-3-2)\n');
    expect(out).toContain('{(m-3-2)} node[below] {m-3-2};');
    expect(out).toContain('    (m-2-1) & f \\\\');
    expect(out).toContain('    (m-3-2) \\\\');
    expect(cellReferences(s, mx).map((r) => s.slice(r.span.from, r.span.to))).toEqual(['m-3-2']);
  });

  it('renumbers nothing for a matrix without automatic names', () => {
    const cells = pic('  \\matrix (m) {\n    \\node {a}; \\\\\n    \\node {b}; \\\\\n  };\n  \\draw (m-2-1) -- (1,1);');
    expect(after(apply(cells, insertRow(cells, firstMatrix(cells), 1)))).toBe('  \\draw (m-2-1) -- (1,1);\n');
    const unnamed = pic('  \\matrix [matrix of nodes] {\n    a \\\\\n    b \\\\\n  };\n  \\draw (m-2-1) -- (1,1);');
    expect(cellReferences(unnamed, firstMatrix(unnamed))).toEqual([]);
    // a name built with a macro, or a cell beyond the matrix, is not read
    const s = pic(grid + '  \\draw (m-\\i-1) -- (m-9-1) -- (m-01-1) -- (m-2-1);');
    expect(after(apply(s, insertRow(s, firstMatrix(s), 1)))).toBe('  \\draw (m-\\i-1) -- (m-9-1) -- (m-01-1) -- (m-3-1);\n');
  });
});

describe.skipIf(!available())('with TeX: a renumbered reference names the same cell', () => {
  it('joins the same two cells after a row is inserted above them', { timeout: 300_000 }, async () => {
    // anchored at its south west, the matrix grows upward: the old rows stay where they were
    const paper =
      '\\documentclass{article}\n\\usepackage{tikz}\n\\usetikzlibrary{matrix}\n\\begin{document}\n\\begin{tikzpicture}\n' +
      '  \\matrix (m) [matrix of nodes, anchor=south west, row sep=2mm, column sep=3mm] at (0,0) {\n    a & bbb \\\\\n    cc & d \\\\\n  };\n' +
      '  \\draw (m-2-1) -- (m-2-2);\n  \\coordinate (p) at (m-2-1.center);\n  \\coordinate (q) at (m-2-2.center);\n' +
      '\\end{tikzpicture}\n\\end{document}\n';
    const f = picturesIn(paper)[0]!;
    const centres = async (replace?: string): Promise<Map<string, number[]>> => {
      const run = await typesetPicture(paper, f, replace ? { replace } : {});
      expect(run.errors).toEqual([]);
      const match = matchPicture(run.pic, run.marked, readCapture(run.capture));
      const out = new Map<string, number[]>();
      for (const m of match.items) for (const s of m.statements) for (const node of s.allNodes) if (node.name === 'p' || node.name === 'q') out.set(node.name, node.anchors.center!);
      return out;
    };
    const text = paper.slice(f.from, f.to);
    const before = await centres();
    const edited = apply(text, insertRow(text, firstMatrix(text), 1, ['x', 'y']));
    expect(edited).toContain('\\draw (m-3-1) -- (m-3-2);');
    const now = await centres(edited);
    for (const k of ['p', 'q']) {
      expect(now.get(k), k).toBeDefined();
      expect(now.get(k)![0]).toBeCloseTo(before.get(k)![0]!, 2);
      expect(now.get(k)![1]).toBeCloseTo(before.get(k)![1]!, 2);
    }
    // the old names now name the new row's cells, elsewhere
    const unrenumbered = edited.replace('(m-3-1.center)', '(m-2-1.center)');
    const moved = await centres(unrenumbered);
    expect(Math.abs(moved.get('p')![1]! - before.get('p')![1]!)).toBeGreaterThan(1);
  });
});
