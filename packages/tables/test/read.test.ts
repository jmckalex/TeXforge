// The reading (docs/25 §2): find, parse/print, the grid and the report.
//
// - the parse is lossless: printing each table gives its text, byte for byte, for every table of
//   the corpus (corpus/tables), for generated tables, and for corpus tables cut and spliced at
//   random (text that is not a well-formed table must still print back);
// - generated tables have the rows, columns and spans they were made with;
// - the report of each paper (which tables and cells are editable, which shown and why) is its
//   golden file, `corpus/tables/<paper>.report`, so that a change to the reading shows as a
//   difference. TABLES_GOLDEN=write rewrites the golden files.
import fs from 'node:fs';
import path from 'node:path';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  columnTypesIn, formatReport, gridOf, leaves, parseSpec, parseTable, print, reportTables, rowMakersIn, specLeaves, tableAt, tablesIn, totals,
} from '../src/index.ts';
import { CORPUS } from './corpus.ts';
import { between, letter, tables } from './generated.ts';

const papers = fs.readdirSync(CORPUS).filter((f) => f.endsWith('.tex')).sort();
const read = (name: string): string => fs.readFileSync(path.join(CORPUS, name), 'utf8');

/** The leaves tile [0, text.length) without holes or overlaps. */
function tiles(text: string): boolean {
  const t = parseTable(text);
  let at = 0;
  for (const l of leaves(t)) {
    if (l.from !== at) return false;
    at = l.to;
  }
  return at === text.length;
}

describe('the corpus: parse and print', () => {
  // stage 1 asked for 60 to 120; stages 5, 7 and 8 added papers of their own (31 tables), so the
  // bound is a guard against a reading that finds tables twice, not the corpus's size
  it('holds 60 to 200 tables', () => {
    const n = papers.reduce((k, p) => k + tablesIn(read(p)).length, 0);
    expect(n).toBeGreaterThanOrEqual(60);
    expect(n).toBeLessThanOrEqual(200);
  });
  for (const name of papers)
    it(`${name}: every table prints back byte for byte, its leaves tiling its text`, () => {
      const paper = read(name);
      const o = { types: columnTypesIn(paper) };
      for (const f of tablesIn(paper)) {
        const text = paper.slice(f.from, f.to);
        expect(print(parseTable(text, o)), `table at line ${f.line}`).toBe(text);
        expect(tiles(text), `table at line ${f.line} tiles`).toBe(true);
      }
    });
});

describe('the corpus: reports', () => {
  const golden = process.env.TABLES_GOLDEN === 'write';
  for (const name of papers)
    it(`${name}: the report is the golden file's`, () => {
      const paper = read(name);
      const found = tablesIn(paper);
      const got = formatReport(reportTables(paper, found, { types: columnTypesIn(paper), rowMakers: rowMakersIn(paper) }), { rows: true });
      const file = path.join(CORPUS, name.replace(/\.tex$/, '.report'));
      if (golden) fs.writeFileSync(file, got);
      expect(got).toBe(fs.readFileSync(file, 'utf8'));
    });
  it('most of the corpus is editable', () => {
    let tables = 0;
    let editable = 0;
    let cells = 0;
    let editableCells = 0;
    for (const name of papers) {
      const paper = read(name);
      const t = totals(reportTables(paper, tablesIn(paper), { types: columnTypesIn(paper), rowMakers: rowMakersIn(paper) }));
      tables += t.tables;
      editable += t.tables - t.blocks;
      cells += t.cells;
      editableCells += t.editable;
    }
    expect(editable / tables).toBeGreaterThan(0.75);
    expect(editableCells / cells).toBeGreaterThan(0.85);
  });
});

describe('find', () => {
  it('sees containers, floats, generated tables and tables in definitions', () => {
    const s = [
      '\\begin{table}[t]\\centering\\caption{A}\\label{t:a}',
      '\\resizebox{\\linewidth}{!}{%',
      '\\begin{tabular}{ll}a & b \\\\\\end{tabular}}',
      '\\end{table}',
      '\\newcommand\\mytab{\\begin{tabular}{l}x\\end{tabular}}',
      '\\pgfplotstabletypeset[col sep=comma]{data.csv}',
      '% \\begin{tabular}{l} in a comment \\end{tabular}',
      '\\begin{verbatim}\\begin{tabular}{l}\\end{tabular}\\end{verbatim}',
      '\\begin{tabular}{c} open',
    ].join('\n');
    const found = tablesIn(s);
    expect(found.map((f) => [f.kind, f.env, f.inDefinition, f.closed])).toEqual([
      ['environment', 'tabular', false, true],
      ['environment', 'tabular', true, true],
      ['generated', '\\pgfplotstabletypeset', false, true],
      ['environment', 'tabular', false, false],
    ]);
    expect(found[0]!.containers.map((c) => c.name)).toEqual(['table', '\\resizebox']);
    expect(found[0]!.float).toMatchObject({ env: 'table' });
    expect(found[0]!.float!.captions.length).toBe(1);
    expect(found[0]!.float!.labels.length).toBe(1);
    expect(tableAt(s, s.indexOf('a & b'))?.from).toBe(found[0]!.from);
    expect(tableAt(s, 0)).toBeNull();
  });
});

describe('the grid', () => {
  it('lays out spans, multirows, rules and shown rows', () => {
    const t = [
      '\\begin{tabular}{l*{2}{c}r}',
      '\\toprule',
      '\\multicolumn{2}{c}{Head} & \\multirow{2}{*}{M} & z \\\\',
      '\\cmidrule(lr){1-2}',
      'a & b & & y \\\\',
      'short \\\\',
      '\\input{more} \\\\',
      '\\bottomrule',
      '\\end{tabular}',
    ].join('\n');
    const g = gridOf(parseTable(t));
    expect(g.columns).toBe(4);
    expect(g.rows.length).toBe(4);
    expect(g.slots[0]!.map((x) => x.kind)).toEqual(['cell', 'spanned', 'cell', 'cell']);
    expect(g.slots[1]!.map((x) => x.kind)).toEqual(['cell', 'cell', 'covered', 'cell']);
    expect(g.slots[2]!.map((x) => x.kind)).toEqual(['cell', 'absent', 'absent', 'absent']);
    expect(g.rows[3]!.shown).toMatch(/\\input/);
    expect(g.boundaries.map((b) => b.map((r) => r.name))).toEqual([['toprule'], ['cmidrule'], [], [], ['bottomrule']]);
    expect(g.boundaries[1]![0]!.cols).toEqual([0, 1]);
  });
  it('knows longtable sections, its caption row, and \\endhead lines that make no row', () => {
    const t = [
      '\\begin{longtable}{ll}',
      '\\caption{Long}\\\\',
      'A & B \\\\',
      '\\endfirsthead',
      'A & B \\\\ \\endhead',
      '\\midrule',
      '\\endfoot',
      'a & b \\\\',
      '\\end{longtable}',
    ].join('\n');
    const g = gridOf(parseTable(t));
    expect(g.rows.map((r) => r.section)).toEqual(['firsthead', 'firsthead', 'head', 'body']);
    expect(g.rows[0]!.cells[0]).toMatchObject({ whole: 'caption', colSpan: 2 });
  });
  it('a spec it cannot count makes the table shown', () => {
    const g = gridOf(parseTable('\\begin{tabular}{\\cols}a & b\\end{tabular}'));
    expect(g.uncounted).toBe(true);
  });
});

// ---------------------------------------------------------------- generated tables

describe('generated tables', () => {
  it('print back byte for byte, with the rows, columns and spans they were made with', () => {
    fc.assert(
      fc.property(tables, (m) => {
        const t = parseTable(m.text);
        expect(print(t)).toBe(m.text);
        expect(tiles(m.text)).toBe(true);
        const g = gridOf(t);
        expect(g.columns).toBe(m.columns);
        expect(g.rows.length).toBe(m.rows);
        expect(g.rows.flatMap((r) => r.cells).filter((c) => c.colSpan === 2).length).toBe(m.spans);
      }),
      { numRuns: 400 },
    );
  });
  it('spec entries tile the spec', () => {
    fc.assert(
      fc.property(fc.array(fc.tuple(between, letter), { minLength: 1, maxLength: 6 }), fc.constantFrom('', '*{3}{c}', '*{2}{|l}', ' '), (cols, tail) => {
        const spec = cols.map(([b, l]) => b + l).join('') + tail;
        let at = 0;
        for (const l of specLeaves(parseSpec(spec, 0, spec.length))) {
          expect(l.from).toBe(at);
          at = l.to;
        }
        expect(at).toBe(spec.length);
      }),
      { numRuns: 300 },
    );
  });
  it('corpus tables cut and spliced at random still print back', () => {
    const texts = papers.flatMap((p) => {
      const s = read(p);
      return tablesIn(s).map((f) => s.slice(f.from, f.to));
    });
    const junk = fc.constantFrom('', '&', '\\\\', '{', '}', '%', '\n', '\\multicolumn{2}{c}{', '\\hline', '\\verb|x', '\\end{tabular}', '\\begin{tabular}{l', '[', '\\');
    fc.assert(
      fc.property(fc.nat(texts.length - 1), fc.nat(), fc.nat(40), junk, (k, at, cut, ins) => {
        const t = texts[k]!;
        const i = at % (t.length + 1);
        const text = t.slice(0, i) + ins + t.slice(Math.min(t.length, i + cut));
        expect(print(parseTable(text))).toBe(text);
        expect(tiles(text)).toBe(true);
        gridOf(parseTable(text));
      }),
      { numRuns: 1500 },
    );
  });
});
