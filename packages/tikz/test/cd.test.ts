// tikz-cd diagrams without TeX (docs/24 stage C1): the reader (cd.ts) on the forms of §1, losslessly;
// the finder's kind and plain form; no marks in a diagram; where a diagram sits; the A, G and C
// records read; and the check (cdmatch.ts) per cell and per arrow on a capture made by pdfTeX
// (fixtures/cd-iso.*: an arrow made by a macro) and on records written by hand. The reader and the
// check are given random and garbled input, which must never throw. With TeX: a tikz-cd whose
// internals are not as the capture macros expect makes the diagram a block and leaves a picture be.
import fs from 'node:fs';
import path from 'node:path';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  CAPTURE_LIMITS, diagramCell, diagramCells, diagramPlace, endText, foundBlock, markPicture, matchDiagram, matchPicture, parsePicture, picturesIn, placeText, readCapture, readDiagram,
} from '../src/index.ts';
import type { CdArrow, Diagram } from '../src/index.ts';
import { available, typesetPicture } from './typeset.ts';

const here = path.dirname(new URL(import.meta.url).pathname);
const read = (t: string): Diagram => {
  const d = readDiagram(t);
  if (!d) throw new Error('not read');
  return d;
};
const slice = (t: string, sp: { from: number; to: number } | null | undefined): string | null => (sp ? t.slice(sp.from, sp.to) : null);
const ends = (a: CdArrow): string => `${endText(a.start)}>${endText(a.target)}`;

describe('the reader', () => {
  it('a square: the grid, the cells and their text, the arrows with their ends and labels', () => {
    const t = '\\begin{tikzcd}[column sep=large]\n  A \\arrow[r, "f"] \\arrow[d, "g"\'] & B \\arrow[d, "h"] \\\\\n  C \\arrow[r, "k"\'] & D\n\\end{tikzcd}';
    const d = read(t);
    expect(d.form).toBe('environment');
    expect(slice(t, d.options?.span)).toBe('[column sep=large]');
    expect(d.columnSep?.key).toBe('column sep');
    expect([d.rows.length, d.columns]).toEqual([2, 2]);
    expect(diagramCells(d).map((c) => slice(t, c.text))).toEqual(['A', 'B', 'C', 'D']);
    expect(d.arrows.map(ends)).toEqual(['1-1>1-2', '1-1>2-1', '1-2>2-2', '2-1>2-2']);
    expect(d.arrows.map((a) => `${a.home.row}-${a.home.column}`)).toEqual(['1-1', '1-1', '1-2', '2-1']);
    expect(d.arrows.map((a) => a.labels.map((l) => `${slice(t, l.text)}${l.swap ? "'" : ''}`).join())).toEqual(['f', "g'", 'h', "k'"]);
    expect(d.arrows.map((a) => slice(t, a.span))).toEqual(['\\arrow[r, "f"]', '\\arrow[d, "g"\']', '\\arrow[d, "h"]', '\\arrow[r, "k"\']']);
    expect(d.arrows.every((a) => a.whole && a.syntax === 'current' && a.targetForm === 'letters' && a.startForm === 'home')).toBe(true);
    expect(d.manner).toBe('relative');
    expect(diagramCell(d, 2, 1)!.arrows).toHaveLength(1);
  });

  it('labels: either side, options after the quote, braced text, several, empty and named', () => {
    const t = '\\begin{tikzcd} P \\arrow[r, "a" near start, "b"\', "h" swap, "{(f, g)}", "\\eta"\' {near end, font=\\small}, ""{name=U, below}, "x=y"] & Q \\end{tikzcd}';
    const a = read(t).arrows[0]!;
    expect(a.labels.map((l) => slice(t, l.text))).toEqual(['a', 'b', 'h', '{(f, g)}', '\\eta', '', 'x=y']);
    expect(a.labels.map((l) => l.swap)).toEqual([false, true, true, false, true, false, false]);
    expect(a.labels.map((l) => slice(t, l.options))).toEqual(['near start', null, 'swap', null, '{near end, font=\\small}', '{name=U, below}', null]);
    expect(slice(t, a.labels[1]!.quote)).toBe("'");
    expect(ends(a)).toBe('1-1>1-2');
  });

  it('ends: to= and from= with places, letters and names; a later key wins; the older syntax first', () => {
    const t =
      '\\begin{tikzcd}\n  A \\arrow[to=2-2] \\arrow[to=dr, from=1-2] \\arrow[to=corner] \\arrow[r, to=d] & B \\\\\n  |[alias=corner]| C & D \\arrow[from=uu] \\arrow[from=1-1, to=1-2] \\arrow[red]{u}[swap]{f}\n\\end{tikzcd}';
    const d = read(t);
    expect(d.arrows.map(ends)).toEqual(['1-1>2-2', '1-2>2-2', '1-1>corner', '1-1>2-1', '0-2>2-2', '1-1>1-2', '2-2>1-2']);
    expect(d.arrows.map((a) => `${a.startForm}/${a.targetForm}`)).toEqual(['home/place', 'place/letters', 'home/name', 'home/letters', 'letters/home', 'place/place', 'home/letters']);
    expect(slice(t, d.arrows[3]!.direction?.span)).toBe('r');
    expect(slice(t, d.arrows[3]!.to?.span)).toBe('to=d');
    expect(diagramCell(d, 2, 1)!.names).toEqual(['corner']);
    expect(d.manner).toBe('mixed');
    const older = d.arrows[6]!;
    expect([older.syntax, slice(t, older.group), slice(t, older.options?.span), older.labels.map((l) => [slice(t, l.text), l.swap, l.form])]).toEqual(['older', '{u}', '[red]', [['f', true, 'group']]]);
  });

  it('the older syntax and the short commands, read in their own syntax', () => {
    const t = '\\begin{tikzcd}\n  A \\arrow{d} \\arrow{r}[near start]{\\phi}[near end]{\\psi} \\rar{f} \\dar[swap]{g} \\drar[dashed]{d} & B \\\\\n  C & D \\uar[bend right, swap]{u} \\lar\n\\end{tikzcd}';
    const d = read(t);
    expect(d.arrows.map((a) => a.command)).toEqual(['arrow', 'arrow', 'rar', 'dar', 'drar', 'uar', 'lar']);
    expect(d.arrows.map((a) => a.syntax)).toEqual(['older', 'older', 'short', 'short', 'short', 'short', 'short']);
    expect(d.arrows.map(ends)).toEqual(['1-1>2-1', '1-1>1-2', '1-1>1-2', '1-1>2-1', '1-1>2-2', '2-2>1-2', '2-2>2-1']);
    expect(d.arrows.map((a) => a.labels.map((l) => slice(t, l.text)).join())).toEqual(['', '\\phi,\\psi', 'f', 'g', 'd', 'u', '']);
    expect(d.arrows[1]!.labels.map((l) => slice(t, l.options))).toEqual(['[near start]', '[near end]']);
    expect(d.arrows[3]!.swap).toBe(true);
    expect(slice(t, d.arrows[5]!.options?.span)).toBe('[bend right, swap]');
    expect(slice(t, d.arrows[6]!.span)).toBe('\\lar');
  });

  it('another separator, \\ar, extra space after a separator, a last row ended, empty cells and {}', () => {
    const t = '\\begin{tikzcd}[ampersand replacement=\\&]\n  A \\ar[r] \\&[2em] B \\\\[1ex]\n  \\& {} \\& \\ar[from=l, to=u] \\\\\n\\end{tikzcd}';
    const d = read(t);
    expect(d.ampersand).toBe('\\&');
    expect(d.command).toBe('ar');
    expect(d.rows.length).toBe(2);
    expect(slice(t, d.rows[0]!.cells[0]!.next)).toBe('\\&[2em]');
    expect(slice(t, d.rows[0]!.gap)).toBe('[1ex]');
    expect(diagramCells(d).map((c) => `${c.row}-${c.column}:${c.empty ? 'empty' : slice(t, c.text)}`)).toEqual(['1-1:A', '1-2:B', '2-1:empty', '2-2:{}', '2-3:']);
    // a cell that holds only an arrow is not empty: TeX makes a node there
    expect(diagramCell(d, 2, 3)!.arrows.map(ends)).toEqual(['2-2>1-3']);
  });

  it("an arrow's bracket and groups are one unit: no separator inside them; the bracket ends at TeX's ]", () => {
    const t = '\\begin{tikzcd} A \\arrow[r, "a \\\\ b", start anchor={[yshift=-1ex]south}] \\arrow{r}{x \\\\ y} & B \\end{tikzcd}';
    const d = read(t);
    expect([d.rows.length, d.columns]).toEqual([1, 2]);
    expect(d.arrows.map((a) => slice(t, a.span))).toEqual(['\\arrow[r, "a \\\\ b", start anchor={[yshift=-1ex]south}]', '\\arrow{r}{x \\\\ y}']);
    expect(d.arrows[0]!.options!.list.map((o) => o.key)).toEqual(['r', '"a \\\\ b"', 'start anchor']);
  });

  it('as TeX looks for a bracket: past a line break and comments, not past a blank line', () => {
    const t = '\\begin{tikzcd} A \\arrow % to the right\n   [r] \\arrow\n\n[d] & B \\\\ C \\end{tikzcd}';
    const d = read(t);
    expect(d.arrows.map((a) => slice(t, a.span))).toEqual(['\\arrow % to the right\n   [r]', '\\arrow']);
    expect(d.arrows[1]!.whole).toBe(false);
  });

  it('a cell: its prefix and names, text in pieces, other commands', () => {
    const t = '\\begin{tikzcd} |[draw, alias=X, font=\\large]| \\cat{C} \\arrow[r] \\iso & B \\arrow[l] \\end{tikzcd}';
    const c = diagramCell(read(t), 1, 1)!;
    expect(slice(t, c.prefix!.span)).toBe('|[draw, alias=X, font=\\large]|');
    expect(c.names).toEqual(['X']);
    expect(slice(t, c.text)).toBe('\\cat{C}');
    expect(c.mixed).toBe(true);
    expect(c.macros).toEqual(['large', 'cat', 'iso']);
  });

  it('not whole: a macro parameter, a bracket not closed', () => {
    expect(read('\\begin{tikzcd} A \\arrow[#1, "f"] & B \\end{tikzcd}').arrows[0]!.whole).toBe(false);
    const open = read('\\begin{tikzcd} A \\arrow[r, "f" & B \\end{tikzcd}').arrows[0]!;
    expect([open.whole, open.problem]).toEqual([false, 'its bracket is not closed']);
  });

  it("an absolute diagram (programs' manner); the plain form; math mode=false; one line; comments", () => {
    const abs = read('\\begin{tikzcd}\n\tA & B \\\\\n\tC & D\n\t\\arrow["f", from=1-1, to=1-2]\n\t\\arrow["g"\', from=1-1, to=2-1]\n\\end{tikzcd}');
    expect([abs.manner, abs.arrows.map((a) => `${a.home.row}-${a.home.column}`).join(), abs.arrows.map(ends).join()]).toEqual(['absolute', '2-2,2-2', '1-1>1-2,1-1>2-1']);
    const plain = '\\tikzcd\n  A \\arrow[r, "f"] & B\n\\endtikzcd';
    const p = read(plain);
    expect([p.form, slice(plain, p.end), p.arrows.length]).toEqual(['plain', '\\endtikzcd', 1]);
    expect(read('\\begin{tikzcd}[math mode=false] source & tree \\end{tikzcd}').mathMode).toBe(false);
    const commented = '\\begin{tikzcd}\n  % the top row & more\n  A \\arrow[r] & B \\\\ % and 100\\% of it\n  C & D % the end\n\\end{tikzcd}';
    const c = read(commented);
    expect(diagramCells(c).map((x) => slice(commented, x.text))).toEqual(['A', 'B', 'C', 'D']);
  });

  it('is lossless and never throws on random or cut text', () => {
    const t = fs.readFileSync(path.join(here, '../../../corpus/tikz-pictures/tikzcd-arrows.tex'), 'utf8');
    for (const f of picturesIn(t)) {
      const text = t.slice(f.from, f.to);
      const d = read(text);
      for (const c of diagramCells(d)) expect(c.span.from <= c.content.from && c.content.to <= c.span.to).toBe(true);
      for (const a of d.arrows) expect(text.slice(a.commandSpan.from, a.commandSpan.to)).toMatch(/^\\(arrow|ar|[dlru]+ar)$/);
    }
    const head = fc.constantFrom('\\begin{tikzcd}', '\\tikzcd', '\\begin{tikzcd}[', '');
    const bits = fc.array(fc.constantFrom('A', '&', '\\\\', '\\arrow', '\\ar', '\\rar', '[', ']', '{', '}', '"', "'", ',', '=', 'r', 'dr', 'to=1-2', 'from=u', '%', '\n', ' ', '|', '#1', '\\&', '\\end{tikzcd}'), { maxLength: 40 });
    fc.assert(fc.property(head, bits, fc.string({ maxLength: 20 }), (h, b, junk) => void readDiagram(h + b.join('') + junk)), { numRuns: 2000 });
  });
});

describe('finding a diagram, marking it, where it sits', () => {
  const paper =
    '\\newcommand{\\sq}{\\begin{tikzcd} A & B \\end{tikzcd}}\n\\[\n\\begin{tikzcd} A \\arrow[r] & B \\end{tikzcd}\n\\]\nText \\tikzcd A & B \\endtikzcd and\n\\begin{gather*}\n\\begin{tikzcd}[ampersand replacement=\\&] A \\& B \\end{tikzcd}\n\\end{gather*}\n\\fbox{\\begin{tikzcd}[ampersand replacement=\\&] A \\end{tikzcd}}\n\\begin{equation}\\label{e}\n\\begin{tikzcd} X \\end{tikzcd}\n\\end{equation}\n\\begin{circuitikz}\\end{circuitikz}';
  const found = picturesIn(paper);
  it('a tikzcd environment and the plain form are pictures of kind diagram; one in a definition is a block', () => {
    expect(found.map((f) => [f.kind, f.env, f.inDefinition, !!f.plain])).toEqual([
      ['diagram', 'tikzcd', true, false],
      ['diagram', 'tikzcd', false, false],
      ['diagram', 'tikzcd', false, true],
      ['diagram', 'tikzcd', false, false],
      ['diagram', 'tikzcd', false, false],
      ['diagram', 'tikzcd', false, false],
      ['library', 'circuitikz', false, false],
    ]);
    expect(paper.slice(found[2]!.from, found[2]!.to)).toBe('\\tikzcd A & B \\endtikzcd');
    // the picture window still refuses a diagram (no window in C1); the report reads it
    expect(foundBlock(found[1]!)?.code).toBe('library');
    expect(foundBlock(found[1]!, { diagram: true })).toBeNull();
    expect(foundBlock(found[0]!, { diagram: true })?.code).toBe('in-definition');
    expect(foundBlock(found[6]!, { diagram: true })?.code).toBe('library');
  });

  it('marked with \\tfthis alone: no mark inside a diagram (a mark at a cell would hide |[…]| and make a node of an empty cell)', () => {
    for (const f of found.slice(1, 6)) {
      const text = paper.slice(f.from, f.to);
      const m = markPicture(parsePicture(text));
      expect(m.text).toBe(`\\tfthis${text}`);
      expect(m.marks).toEqual([]);
    }
  });

  it('where each sits: a display, a line of text, a display read whole, an argument, an equation', () => {
    expect(found.slice(1, 6).map((f) => placeText(diagramPlace(paper, f.from)))).toEqual(['in \\[ … \\]', 'in a line of text', 'in gather* (read whole)', "in \\fbox's argument (read whole)", 'in equation']);
    expect(diagramPlace('$$ \\begin{tikzcd}', 3)).toEqual({ kind: 'display', name: '$$', readWhole: false });
    expect(diagramPlace('A map $\\begin{tikzcd}', 7).kind).toBe('math');
    expect(diagramPlace('\\fcolorbox{red}{white}{\\begin{tikzcd}', 23)).toEqual({ kind: 'argument', name: 'fcolorbox', readWhole: true });
    expect(diagramPlace('{\\tikzcdset{x={y}} \\[ \\begin{tikzcd}', 23).kind).toBe('display');
  });
});

describe('the A, G and C records', () => {
  it('are read: A on its statement, G with its C records; bad ones skipped; UNSUPPORTED cd apart', () => {
    const cap = readCapture(
      [
        'TFCAP 1 pdftex 3.1.11',
        'UNSUPPORTED cd macro \\tikzcd@arrow',
        'BEGIN 3',
        'G tikz@f@1|2 2 -31.5pt -21.3pt| 9.0pt 53.7pt| 35.2pt 0pt|10.95pt 4.71pt',
        'C tikz@f@1-1-1|{1}{1}|asymmetrical rectangle|;center=-22.5pt,16.6pt;base=-22.5pt,13.9pt',
        'C tikz@f@1-2-2|{2}{2}|asymmetrical rectangle|;center=22.1pt,-18.6pt',
        'C bad|{x}{1}|s|',
        'S 5',
        'A 1 1 4|tikz@f@1-1-1|tikz@f@1-1-2||.north',
        'A 1 1 4|again|x||',
        'E',
        'A 1 1 4|outside|x||',
        'G short|1 1 0pt 0pt||',
        'BOX 1pt 1pt 0pt',
        'PAGE',
      ].join('\n'),
    );
    expect(cap.unsupported).toEqual([]);
    expect(cap.cdUnsupported).toEqual(['macro \\tikzcd@arrow']);
    expect(cap.grids).toHaveLength(1);
    const g = cap.grids[0]!;
    expect([g.name, g.rows, g.columns, g.em, g.ex, g.nested]).toEqual(['tikz@f@1', 2, 2, 10.95, 4.71, false]);
    expect(g.x.map((v) => +v.toFixed(2))).toEqual([-22.5, 22.2]);
    expect(g.y.map((v) => +v.toFixed(2))).toEqual([13.9, -21.3]);
    expect(g.cells.map((c) => [c.name, c.row, c.column, Object.keys(c.anchors).length])).toEqual([
      ['tikz@f@1-1-1', 1, 1, 2],
      ['tikz@f@1-2-2', 2, 2, 1],
    ]);
    const st = cap.segments[0]!.statements[0]!;
    expect(st.arrow).toEqual({ row: 1, column: 1, line: 4, start: 'tikz@f@1-1-1', target: 'tikz@f@1-1-2', startAnchor: '', endAnchor: '.north' });
    // C with a bad cell, a second A on one statement, an A outside a statement, a G with lists of the wrong length
    expect(cap.skipped).toBe(4);
  });

  it('never throw and stay within their caps on garbled records', () => {
    const rec = fc.oneof(
      fc.constantFrom('A', 'G', 'C', 'S 1', 'E', 'UNSUPPORTED cd x', 'G a|1 1 0pt 0pt| 0pt| 0pt|1pt 1pt', 'C a-1-1|{1}{1}|s|;center=0pt,0pt', 'A 1 1 1|a|b||'),
      fc.string({ maxLength: 40 }).map((s) => `A ${s}`),
      fc.string({ maxLength: 40 }).map((s) => `G ${s}`),
      fc.string({ maxLength: 40 }).map((s) => `C ${s}`),
    );
    fc.assert(
      fc.property(fc.array(rec, { maxLength: 30 }), (rs) => {
        const cap = readCapture(['TFCAP 1 pdftex 3.1.11', 'BEGIN 1', ...rs, 'PAGE'].join('\n'));
        expect(cap.cdUnsupported.length).toBeLessThanOrEqual(64);
        for (const g of cap.grids) {
          expect(g.x.length).toBe(g.columns);
          expect(g.rows).toBeLessThanOrEqual(CAPTURE_LIMITS.gridSize);
        }
        void matchDiagram(readDiagram('\\begin{tikzcd} a \\arrow[r] & b \\end{tikzcd}'), cap);
      }),
      { numRuns: 1000 },
    );
  });
});

describe('the check', () => {
  const text = fs.readFileSync(path.join(here, 'fixtures/cd-iso.tex'), 'utf8');
  const capture = fs.readFileSync(path.join(here, 'fixtures/cd-iso.tfcap'), 'utf8');

  it("on a run: one macro-made arrow makes only its own cell's arrows shown; ends and labels confirmed", () => {
    const m = matchDiagram(readDiagram(text), readCapture(capture));
    expect(m.mode).toBe('editable');
    expect(m.cells.map((c) => [c.cell.row, c.cell.column, !!c.node])).toEqual([
      [1, 1, true],
      [1, 2, true],
      [2, 1, true],
      [2, 2, true],
    ]);
    expect(m.ran).toHaveLength(5);
    expect(m.arrows.map((a) => [endText(a.arrow.start), a.status, a.why?.text ?? null])).toEqual([
      ['1-1', 'shown', 'an arrow here is made by a command (\\iso)'],
      ['1-2', 'editable', null],
    ]);
    expect(m.arrows[1]!.labels).toBe('editable');
    expect(m.arrows[1]!.labelNodes).toHaveLength(1);
    expect(m.unread).toHaveLength(4);
    // each cell node's base is its row's and column's origin
    for (const c of m.grid!.cells) {
      const base = c.anchors.base!;
      expect(Math.abs(base[0] - m.grid!.x[c.column - 1]!)).toBeLessThan(0.02);
      expect(Math.abs(base[1] - m.grid!.y[c.row - 1]!)).toBeLessThan(0.02);
    }
  });

  const square = '\\begin{tikzcd} A \\arrow[r, "f"] & B \\\\ C & D \\end{tikzcd}';
  const records = (extra: string[]): string =>
    [
      'TFCAP 1 pdftex 3.1.11',
      'BEGIN 1',
      'G m|2 2 0pt 0pt| 0pt 20pt| 0pt -20pt|10pt 4pt',
      'C m-1-1|{1}{1}|r|;center=0pt,0pt',
      'C m-1-2|{1}{2}|r|;center=20pt,0pt',
      'C m-2-1|{2}{1}|r|;center=0pt,-20pt',
      'C m-2-2|{2}{2}|r|;center=20pt,-20pt',
      ...extra,
      'BOX 1pt 1pt 0pt',
      'PAGE',
    ].join('\n');

  it('per arrow: ends as read, labels counted; a wrong end shows the arrow, a label too many only its labels', () => {
    const ok = matchDiagram(read(square), readCapture(records(['S 1', 'A 1 1 1|m-1-1|m-1-2||', 'N tf@anon@1|rectangle|south|1|1pt 1pt 0pt|{1}{0}{0}{1}{0pt}{0pt}|', 'E'])));
    expect([ok.arrows[0]!.status, ok.arrows[0]!.labels]).toEqual(['editable', 'editable']);
    const wrongEnd = matchDiagram(read(square), readCapture(records(['S 1', 'A 1 1 1|m-1-1|m-2-2||', 'E'])));
    expect(wrongEnd.arrows[0]!.why).toEqual({ code: 'ends', text: 'the run joined 1-1 and 2-2 where the text says 1-1 and 1-2' });
    const moreLabels = matchDiagram(
      read(square),
      readCapture(records(['S 1', 'A 1 1 1|m-1-1|m-1-2||', 'N tf@anon@1|r|south|1|1pt 1pt 0pt||', 'N tf@anon@2|r|south|1|1pt 1pt 0pt||', 'N tikzcd@nodea|coordinate|center|1|0pt 0pt 0pt||', 'E'])),
    );
    expect([moreLabels.arrows[0]!.status, moreLabels.arrows[0]!.labels, moreLabels.arrows[0]!.labelsWhy?.text]).toEqual(['editable', 'shown', 'the run made 2 labels where 1 was read']);
  });

  it("per diagram: cells the text does not show make a block; so do the capture macros' refusals", () => {
    const extra = matchDiagram(read('\\begin{tikzcd} \\three{A}{B} \\\\ C & D \\end{tikzcd}'), readCapture(records([])));
    expect(extra.mode).toBe('block');
    expect(extra.why!.text).toBe('its cells are not the ones its text shows: the run made 1 cell where the text has none (1-2): commands in its cells (\\three)');
    const refused = matchDiagram(read(square), readCapture(`UNSUPPORTED cd internal \\tikzcd@ar@start\n${records([])}`));
    expect([refused.mode, refused.why?.code]).toEqual(['block', 'unsupported']);
    const unclosed = matchDiagram(read(square), readCapture('TFCAP 1 pdftex 3.1.11\nBEGIN 1\n'));
    expect(unclosed.why?.code).toBe('incomplete');
    const empty = matchDiagram(read('\\begin{tikzcd}\\end{tikzcd}'), readCapture('TFCAP 1 pdftex 3.1.11\nBEGIN 1\nBOX 0pt 0pt 0pt\nPAGE\n'));
    expect([empty.mode, empty.cells.length]).toEqual(['editable', 0]);
  });
});

describe.skipIf(!available())('with TeX: the capture macros check tikz-cd first', () => {
  it("a tikz-cd unlike the one they know: UNSUPPORTED cd, no A, G or C, the diagram a block; a picture is read as before", { timeout: 300_000 }, async () => {
    // \tikzcd@arrow wrapped by the paper: it still draws, but its definition no longer shows where
    // tikz-cd keeps the cell and the line
    const paper =
      '\\documentclass{article}\n\\usepackage{tikz-cd}\n\\makeatletter\n\\let\\myoldarrow\\tikzcd@arrow\n\\def\\tikzcd@arrow{\\myoldarrow}\n\\makeatother\n\\begin{document}\n' +
      '\\[\n\\begin{tikzcd}\n  A \\arrow[r, "f"] & B\n\\end{tikzcd}\n\\]\n\\begin{tikzpicture}\n  \\draw (0,0) -- (1,1);\n\\end{tikzpicture}\n\\end{document}\n';
    const [diagram, picture] = picturesIn(paper);
    const d = await typesetPicture(paper, diagram!);
    expect(d.errors).toEqual([]);
    const cap = readCapture(d.capture);
    expect(cap.cdUnsupported).toEqual(['macro \\tikzcd@arrow']);
    expect(cap.unsupported).toEqual([]);
    expect(cap.grids).toEqual([]);
    expect(d.capture).not.toMatch(/^[AGC] /m);
    const m = matchDiagram(readDiagram(d.pic.text), cap);
    expect([m.mode, m.why?.code, m.why?.text]).toEqual(['block', 'unsupported', "the capture macros do not support this tikz-cd or pgf's matrices (pgf 3.1.11): macro \\tikzcd@arrow"]);
    const p = await typesetPicture(paper, picture!);
    expect(p.errors).toEqual([]);
    const pm = matchPicture(p.pic, p.marked, readCapture(p.capture));
    expect([pm.mode, pm.items.map((i) => i.status)]).toEqual(['editable', ['editable']]);
  });
});
