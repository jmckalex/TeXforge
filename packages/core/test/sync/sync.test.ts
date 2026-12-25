/**
 * SyncTeX by page (docs/08-preview.md §6). Unit tests on a hand-written sheet, then M5's gate 6
 * on the engine: the records split at each page hook of the preview run agree with the ordinary
 * run's .synctex, and forward search followed by inverse search returns the line it started from.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { columnOf, forwardSearch, inverseSearch, linesShown, readingOf, RECORD, splitWholeSynctex, SyncSplitter } from '../../src/sync/index.ts';
import { docFiles, latin1, ORDINARY, PREVIEW, runDoc, secondPass, type RunResult } from '../preview-fidelity/harness.ts';

const enc = new TextEncoder();
const BP = 65536 * (72.27 / 72); // scaled points per big point
const sp = (bp: number) => Math.round(bp * BP);

describe('SyncSplitter', () => {
  const head = 'SyncTeX Version:1\nInput:1:/p/./doc.tex\nOutput:pdf\nMagnification:1000\nUnit:1\nX Offset:0\nY Offset:0\nContent:\n';
  // One line of text from source line 5: "ab" ends at 30bp, a kern to 40bp, "cd" (line 6) to 60bp.
  const sheet = (n: number) =>
    `!100\n{${n}\n[1,9:0,0:${sp(612)},${sp(792)},0\n(1,5:${sp(10)},${sp(100)}:${sp(50)},${sp(8)},${sp(2)}\n` +
    `x1,5:${sp(30)},${sp(100)}\nk1,5:${sp(40)},${sp(100)}:${sp(10)}\nx1,6:${sp(60)},${sp(100)}\n)\n]\n!50\n}${n}\n`;

  it('turns a sheet into cells that tile each line, in points from the top left', () => {
    let text = head + sheet(1);
    const s = new SyncSplitter({ read: () => enc.encode(text) });
    const p = s.page(0);
    expect(p.files).toEqual(['/p/doc.tex']);
    const rec = Array.from(p.records, (v) => Math.round(v * 1000) / 1000);
    expect(rec).toEqual([
      10, 100, 20, 8, 2, 0, 5, -1, // "ab": from the hbox's left edge to the x record
      30, 100, 10, 8, 2, 0, 5, -1, // the kern
      40, 100, 20, 8, 2, 0, 6, -1, // "cd"
    ]);
    // An incomplete sheet is not taken; once complete it is.
    text += 'Input:2:/p/./b.tex\n' + sheet(2).slice(0, 30);
    expect(() => s.page(1)).toThrow(/no complete sheet/);
    const m = s.mark();
    text = head + sheet(1) + 'Input:2:/p/./b.tex\n' + sheet(2);
    expect(s.page(1).records.length).toBe(3 * RECORD);
    s.rollback(m);
    expect(s.pageCount).toBe(1);
    expect(s.page(1).index).toBe(1);
  });

  it('reads an Input name as UTF-8, as the engines write it: accented folders and file names', () => {
    // a project under a folder with an accent, and a file whose name has two (NFC and NFD alike)
    for (const form of ['NFC', 'NFD'] as const) {
      const root = '/Users/someone/Investigación'.normalize(form);
      const file = 'Capítulo señal.tex'.normalize(form);
      const text = head.replace('Input:1:/p/./doc.tex', `Input:1:${root}/./${file}`) + sheet(1);
      const s = new SyncSplitter({ read: () => enc.encode(text), root });
      expect(s.page(0).files).toEqual([`/p/${file}`]);
    }
    // bytes that are not UTF-8 are still read, one character each
    const [before, after] = head.split('doc.tex') as [string, string];
    const odd = new Uint8Array([...enc.encode(`${before}caf`), 0xe9, ...enc.encode(`.tex${after}${sheet(1)}`)]);
    expect(new SyncSplitter({ read: () => odd }).page(0).files).toEqual(['/p/caf\u00e9.tex']);
  });

  it('skips the sheets LuaTeX writes for form XObjects, between pages and inside a page\'s sheet', () => {
    // As LuaTeX numbers them, {k+1 … }k with k pages shipped so far: a form shipped before page 1
    // ({1 … }0), page 1 with a form shipped inside its sheet ({2 … }1, as pdf_end_page ships the
    // forms a page is the first to use), then a form between pages 1 and 2 ({2 … }1), then page 2.
    const form = (open: number, close: number) =>
      `{${open}\n(1,9:0,${sp(700)}:${sp(100)},${sp(100)},0\n[1,9:0,${sp(600)}:0,${sp(100)},0\n]\ng1,9:${sp(100)},${sp(700)}\n)\n}${close}\n`;
    const page1 = sheet(1).replace(/\]\n!50\n\}1\n$/, `]\n${form(2, 1)}!50\n}1\n`);
    const text = head + form(1, 0) + page1 + form(2, 1) + sheet(2);
    const s = new SyncSplitter({ read: () => enc.encode(text) });
    const plain = new SyncSplitter({ read: () => enc.encode(head + sheet(1)) }).page(0);
    expect(s.page(0).records).toEqual(plain.records);
    expect(s.page(1).records).toEqual(plain.records);
    expect(splitWholeSynctex(enc.encode(text)).length).toBe(2);
  });

  it("makes one place of a line's pieces that touch, a raised mark among them, kept whether or not the text's records cover it", () => {
    const rec = (x: number, y: number, w: number, h: number, d: number, line: number) => [x, y, w, h, d, 0, line, -1];
    const at = (...r: number[][]) => forwardSearch([{ index: 0, records: new Float32Array(r.flat()), files: ['a.tex'] }], 'a.tex', 5);
    // the mark (a nested box) first, then the text on both sides of it
    expect(at(rec(200, 96, 4, 3, 0, 5), rec(72, 100, 128, 8, 2, 5), rec(204, 100, 96, 8, 2, 5))).toEqual([{ page: 0, rect: [72, 92, 300, 102] }]);
    // the text's run over the mark (`\tnote` sets it over the text)
    expect(at(rec(150, 96, 4, 3, 0, 5), rec(72, 100, 228, 8, 2, 5))).toEqual([{ page: 0, rect: [72, 92, 300, 102] }]);
    // a record left of the run it follows extends it
    expect(at(rec(200, 100, 100, 8, 2, 5), rec(72, 100, 128, 8, 2, 5))).toEqual([{ page: 0, rect: [72, 92, 300, 102] }]);
    // typeset lines one above the other stay apart
    expect(at(rec(72, 100, 228, 8, 2, 5), rec(72, 110, 228, 8, 2, 5)).length).toBe(2);
  });

  it('searches forward to merged rectangles and back to the line', () => {
    const p = splitWholeSynctex(enc.encode(head + sheet(1)))[0]!;
    const hits = forwardSearch([p], '/p/doc.tex', 5);
    expect(hits.map((h) => h.rect.map((v) => Math.round(v)))).toEqual([[10, 92, 40, 102]]);
    expect(inverseSearch(p, 25, 99)).toEqual({ file: '/p/doc.tex', line: 5 });
    expect(inverseSearch(p, 45, 99)).toEqual({ file: '/p/doc.tex', line: 6 });
    expect(inverseSearch(p, 300, 400)).toEqual({ file: '/p/doc.tex', line: 6 }); // nearest
    expect(forwardSearch([p], '/p/doc.tex', 7)[0]!.rect.map((v) => Math.round(v))).toEqual([40, 92, 60, 102]); // nearest line
  });

  it("with the cursor's column, the place it is typeset in comes first (a line broken across a page)", () => {
    // Line 9 ends page 0 (300 points wide) and begins page 1 (100 points wide); line 8 before it.
    const rec = (x: number, y: number, w: number, line: number) => [x, y, w, 8, 2, 0, line, -1];
    const p0 = { index: 0, files: ['/p/doc.tex'], records: Float32Array.from([...rec(72, 600, 300, 8), ...rec(72, 614, 300, 9)]) };
    const p1 = { index: 1, files: ['/p/doc.tex'], records: Float32Array.from([...rec(72, 100, 100, 9), ...rec(172, 100, 200, 10)]) };
    const pagesOf = (hs: { page: number }[]) => hs.map((h) => h.page);
    expect(pagesOf(forwardSearch([p0, p1], '/p/doc.tex', 9))).toEqual([0, 1]);
    expect(pagesOf(forwardSearch([p0, p1], '/p/doc.tex', 9, 0.5))).toEqual([0, 1]);
    expect(pagesOf(forwardSearch([p0, p1], '/p/doc.tex', 9, 0.8))).toEqual([1, 0]);
    expect(pagesOf(forwardSearch([p0, p1], '/p/doc.tex', 9, 1))).toEqual([1, 0]);
    expect(pagesOf(forwardSearch([p0, p1], '/p/doc.tex', 8, 0.9))).toEqual([0]);
    // The column of an offset: blanks at either end of the line left out.
    const t = enc.encode('first\n  abcdefghij  \nlast');
    expect(columnOf(t, 8)).toBe(0);
    expect(columnOf(t, 13)).toBe(0.5);
    expect(columnOf(t, 18)).toBe(1);
    expect(columnOf(t, 2)).toBe(0.4);
    expect(columnOf(null, 2)).toBeUndefined();
    // What typesets nothing counts for nothing (control words, braces, a comment); a footnote's
    // text comes after the rest of the line (it is at the page's foot), also a footnote opened on
    // an earlier line of the paragraph.
    const u = 'aaaa \\emph{bbbb}\\footnote{cccc dddd} eeee % ffff\nnext';
    const at = (s: string, w: string) => columnOf(enc.encode(s), s.indexOf(w) + 2)!;
    expect([at(u, 'aaaa'), at(u, 'bbbb'), at(u, 'eeee'), at(u, 'ffff')].map((v) => Math.round(v * 24))).toEqual([2, 7, 12, 15]);
    expect([at(u, 'cccc'), at(u, 'dddd')].map((v) => Math.round(v * 24))).toEqual([17, 22]);
    // A footnote over several lines is read whole: its text is recorded at the line where it
    // ends, after the main text there. The line it starts on holds the text before it and the
    // mark: the cursor in the footnote there is at the mark, the line's end.
    const v = 'one two\\footnote{note starts\nnote goes on\nnote ends} main goes on\n\nnext';
    expect(at(v, 'starts')).toBe(1);
    expect(Math.round(at(v, 'ends') * 45)).toBe(43);
    expect(Math.round(at(v, ' goes on\n\n') * 45)).toBe(7);
  });

  it("puts the text of a macro's argument over several lines at the line where the macro's last argument ends (readingOf)", () => {
    const read = (s: string, w: string) => readingOf(enc.encode(s), s.indexOf(w) + 2);
    // an inline note: each line of it ahead of the line its records have, in order there
    const n = 'before\n\\rnote{aaaa bbbb}{cccc dddd\neeee ffff\ngggg hhhh}\nafter more\n';
    const r = ['aaaa', 'cccc', 'dddd', 'eeee', 'ffff', 'gggg', 'hhhh'].map((w) => read(n, w)!);
    expect(r.map((x) => x.ahead)).toEqual([2, 2, 2, 1, 1, 0, 0]);
    for (let k = 1; k < r.length; k++) expect(r[k]!.column!).toBeGreaterThan(r[k - 1]!.column!);
    expect(columnOf(enc.encode(n), n.indexOf('cccc'))).toBeUndefined(); // its first line's records hold nothing
    expect(read(n, 'after')).toEqual({ ahead: 0, column: 0.2 });
    // arguments chained over a comment's line end, an optional argument first
    const m = '\\rnote{aaaa\nbbbb}%\n  {cccc\ndddd}\n';
    expect(['aaaa', 'bbbb', 'cccc', 'dddd'].map((w) => read(m, w)!.ahead)).toEqual([3, 2, 1, 0]);
    expect(read('\\todo[inline, color=red]{aaaa\nbbbb}\n', 'aaaa')!.ahead).toBe(1);
    expect(read('\\fbox{\\parbox{5cm}{aaaa\nbbbb}}\n', 'aaaa')!.ahead).toBe(1);
    expect(read('\\colorbox{red}{aaaa\nbbbb}\n', 'aaaa')!.ahead).toBe(1);
    // the cursor in a control word inside the argument
    const q = '\\rnote{aaaa}{\\textbf{x}\nyy}\n';
    expect(readingOf(enc.encode(q), q.indexOf('textbf') + 2)!.ahead).toBe(1);
    // groups typeset as they are read: TeX's boxes, declarations
    for (const g of ['\\hbox{aaaa\nbbbb}\n', '{\\small aaaa\nbbbb}\n', '\\small{aaaa\nbbbb}\n', '\\begin{tcolorbox}\naaaa\nbbbb\n\\end{tcolorbox}\n']) {
      expect(read(g, 'aaaa')!.ahead).toBe(0);
    }
    // a line that typesets nothing, in no argument
    expect(read('aaaa\n\n% cc\nbbbb\n', '% cc')).toBeUndefined();
  });

  it("for a line without records shows the line its argument ends on, and never a copy of a box made there (a strut pages later)", () => {
    const rec = (x: number, y: number, w: number, h: number, d: number, line: number) => [x, y, w, h, d, 0, line, -1];
    const page = (index: number, ...r: number[][]) => ({ index, files: ['a.tex'], records: new Float32Array(r.flat()) });
    const rects = (hs: { page: number; rect: number[] }[]) => hs.map((h) => [h.page, h.rect.map(Math.round)]);
    // Page 0: line 1, then a note of three typeset lines all with line 10 (read whole), in a box
    // over them. Page 1: text of line 100 and a strut's copy of `\strutbox` made at line 3
    // (`\onehalfspacing`), no width. Page 2: text of line 140 and an empty box of line 150 (a
    // subfigure's float).
    const p0 = page(0, rec(72, 100, 300, 8, 2, 1), rec(70, 192, 304, 8, 36, 10), rec(72, 200, 300, 8, 2, 10), rec(72, 212, 300, 8, 2, 10), rec(72, 224, 300, 8, 2, 10));
    const p1 = page(1, rec(72, 100, 300, 8, 2, 100), rec(150, 300, 0, 12, 5, 3));
    const p2 = page(2, rec(72, 100, 300, 8, 2, 140), rec(72, 300, 0, 0, 0, 150));
    const pages = [p0, p1, p2];
    expect(linesShown(p1, 'a.tex')).toEqual({ all: [3, 100], solid: [100], shown: [100] });
    expect(linesShown(p2, 'a.tex').shown).toEqual([140, 150]);
    // line 3's record shows nothing: the nearest line shown
    expect(rects(forwardSearch(pages, 'a.tex', 3))).toEqual([[0, [72, 92, 372, 102]]]);
    // a line of the note (5 lines before its end): the note's line, the cursor's share of it first
    expect(rects(forwardSearch(pages, 'a.tex', 5, undefined, { ahead: 5, column: 0.5 }))).toEqual([
      [0, [72, 204, 372, 214]],
      [0, [72, 192, 372, 202]],
      [0, [72, 216, 372, 226]],
    ]);
    expect(rects(forwardSearch(pages, 'a.tex', 5))).toEqual([[0, [72, 92, 372, 102]]]); // in no argument: the nearest
    // the box over the note's lines is left out; the empty box near its text kept
    expect(rects(forwardSearch(pages, 'a.tex', 10, 0.9))[0]).toEqual([0, [72, 216, 372, 226]]);
    expect(rects(forwardSearch(pages, 'a.tex', 150))).toEqual([[2, [72, 300, 72, 300]]]);
    // a table's row of paragraph cells (each a box of the row's height over its lines) stays one place
    const t = page(0, rec(72, 100, 150, 8, 30, 20), rec(74, 100, 140, 8, 2, 20), rec(74, 120, 140, 8, 2, 20), rec(222, 100, 150, 8, 30, 20), rec(224, 100, 140, 8, 2, 20), rec(224, 120, 140, 8, 2, 20));
    expect(rects(forwardSearch([t], 'a.tex', 20))).toEqual([[0, [72, 92, 372, 130]]]);
  });

  it("in a table, a footnote's text counts where LaTeX sets it: nowhere in a tabular, after the rest in a longtable or a minipage", () => {
    const row = 'aaaa & bbbb\\footnote{cccc dddd} eeee & ffff \\\\\n';
    const at = (s: string, w: string) => columnOf(enc.encode(s), s.indexOf(w) + 2)!;
    const plain = 'aaaa & bbbb eeee & ffff \\\\\n';
    for (const env of ['tabular', 'tabularx', 'threeparttable}\n\\begin{tabular']) {
      const t = `\\begin{table}\n\\begin{${env}}{ll}\n${row}\\end{tabular}\n`;
      // dropped: the cells around it as without it, the cursor in it at its mark
      expect([at(t, 'ffff'), at(t, 'eeee')]).toEqual([at(plain, 'ffff'), at(plain, 'eeee')]);
      expect(at(t, 'dddd')).toBe(columnOf(enc.encode(t), t.indexOf('\\footnote'))!);
    }
    for (const env of ['longtable', 'minipage}{5cm}\n\\begin{tabular']) {
      const t = `\\begin{${env}}{ll}\n${row}`;
      expect(at(t, 'cccc')).toBeGreaterThan(at(t, 'ffff'));
    }
    const tf = `\\begin{table}\n\\begin{tabular}{ll}\n${row.replace('\\footnote', '\\tablefootnote')}`;
    expect(at(tf, 'ffff')).toBe(at(plain, 'ffff'));
    // an environment's name typesets nothing
    expect(columnOf(enc.encode('\\end{itemize}aaaa'), 15)).toBe(0.5);
  });

  // Records the engines give a line that did not write them (strayCells, pageFurniture). A sheet
  // written as SyncTeX lines with positions in big points; the page is 612 by 792, shipped while
  // line 30 was read unless said otherwise.
  const page = (records: string[], ship = 30) => {
    const toSp = (r: string) => {
      const colon = r.indexOf(':');
      return r.slice(0, colon) + r.slice(colon).replace(/-?\d+(\.\d+)?/g, (n) => String(sp(Number(n))));
    };
    const body = [`[1,${ship}:0,0:612,792,0`, ...records, ']'].map(toSp).join('\n');
    return splitWholeSynctex(enc.encode(`${head}!100\n{1\n${body}\n!50\n}1\n`))[0]!;
  };
  /** [x, width, line] of the records on baseline y. */
  const cellsAt = (p: { records: Float32Array }, y: number) => {
    const out: number[][] = [];
    for (let i = 0; i < p.records.length; i += RECORD) {
      if (Math.abs(p.records[i + 1]! - y) < 0.01) out.push([Math.round(p.records[i]!), Math.round(p.records[i + 2]!), p.records[i + 6]!]);
    }
    return out;
  };
  const rect = (p: { index: number; records: Float32Array; files: string[] }, line: number, column?: number) =>
    forwardSearch([p], '/p/doc.tex', line, column)[0]?.rect.map((v) => Math.round(v));

  it("gives the start of a paragraph's typeset lines, and its fill, to the paragraph, not to the line that ended it", () => {
    // A paragraph on line 5 ended by `\item` on line 7, whose text is ended by line 8. Every
    // typeset line is an hbox of the line that ended the paragraph; its first cell is of that line
    // too (but on the paragraph's first typeset line), and so is the \parfillskip.
    const p = page([
      '[1,30:72,72:468,648,0',
      '(1,7:72,100:468,8,2', 'h1,5:72,100:15,0,0', 'x1,5:120,100', 'g1,5:124,100', 'x1,5:540,100', ')',
      '(1,7:72,112:468,8,2', 'x1,7:100,112', 'g1,5:104,112', 'x1,5:200,112', 'g1,7:540,112', 'g1,7:540,112', ')',
      '(1,8:72,124:468,8,2', 'x1,7:150,124', 'g1,8:540,124', 'g1,8:540,124', ')',
      ']',
    ]);
    expect(cellsAt(p, 112)).toEqual([[72, 28, 5], [100, 4, 5], [104, 96, 5], [200, 340, 0], [540, 0, 0]]);
    expect(cellsAt(p, 124)).toEqual([[72, 78, 7], [150, 390, 0], [540, 0, 0]]);
    // Following line 7 shows the item, not the start of the paragraph's second line.
    expect(rect(p, 7)).toEqual([72, 116, 150, 126]);
    expect(rect(p, 5, 0.9)).toEqual([72, 104, 200, 114]);
  });

  it("gives a paragraph's short last line, with nothing else in it, the paragraph's line (XeTeX's fill is a kern)", () => {
    const p = page([
      '[1,30:72,72:468,648,0',
      '(1,8:72,100:468,8,2', 'k1,7:120,100:4', 'k1,7:540,100:0', ')',
      '(1,8:72,112:468,8,2', 'k1,8:540,112:400', 'g1,8:540,112', ')',
      ']',
    ]);
    expect(cellsAt(p, 112)).toEqual([[72, 68, 7], [140, 400, 0], [540, 0, 0]]);
    expect(rect(p, 7, 0.99)).toEqual([72, 104, 140, 114]);
  });

  it("gives the first word of a source line inside a typeset line to its line (pdfTeX's first x is the line before's)", () => {
    const p = page([
      '[1,30:72,72:468,648,0',
      '(1,9:72,100:468,8,2', 'x1,5:100,100', 'k1,5:104,100:4', 'k1,6:104,100:1', 'x1,5:120,100', 'x1,6:150,100', 'g1,9:540,100', ')',
      '(1,9:72,112:468,8,2', 'x1,6:300,112', 'g1,9:540,112', ')',
      ']',
    ]);
    expect(cellsAt(p, 100)).toEqual([[72, 28, 5], [100, 4, 5], [104, 0, 6], [104, 16, 6], [120, 30, 6], [150, 390, 0]]);
    expect(rect(p, 5)).toEqual([72, 92, 104, 102]);
  });

  it("gives the page's furniture no line, and the shipped line's kerns in the text the text's line (LuaTeX)", () => {
    // Shipped while line 20 was read: the running head and the page number are of line 20, and
    // LuaTeX gives line 20 the font kerns of the page's text and the x records after them.
    const p = page(
      [
        '(1,20:72,50:468,8,2', 'x1,20:200,50', 'g1,20:540,50', ')',
        '[1,20:72,72:468,648,0',
        '(1,6:72,100:468,8,2', 'x1,5:110,100', 'k1,20:110,100:-1', 'x1,20:130,100', 'g1,5:134,100', 'x1,5:540,100', ')',
        '(1,6:72,112:468,8,2', 'x1,5:300,112', 'g1,6:540,112', ')',
        ']',
        '(1,20:72,740:468,8,2', 'x1,20:310,740', ')',
      ],
      20,
    );
    expect(cellsAt(p, 50)).toEqual([[72, 128, 0], [200, 340, 0]]);
    expect(cellsAt(p, 100)).toEqual([[72, 38, 5], [110, 0, 5], [110, 20, 5], [130, 4, 5], [134, 406, 5]]);
    expect(cellsAt(p, 740)).toEqual([[72, 238, 0]]);
    // Following line 20 shows the nearest line that is on the page, not the running head.
    expect(rect(p, 20)).toEqual([72, 92, 540, 102]);
  });

  it("gives the glue at the end of a table's row, recorded once the next row's line was read, to the row's text", () => {
    // Row 1 is line 12; its box and its last cell were closed after line 13 was read (`\\`):
    // the last cell's kern and glue at the end have line 13. Following line 13 showed the end of
    // row 1 before row 2.
    const p = page([
      '[1,30:72,72:468,648,0',
      '(1,13:72,100:300,8,2', 'g1,12:72,100',
      '(1,12:72,100:100,8,2', 'g1,12:78,100', 'x1,12:120,100', 'x1,12:166,100', 'g1,12:172,100', ')',
      '(1,13:172,100:200,8,2', 'g1,12:178,100', 'x1,12:220,100', 'x1,12:364,100', 'k1,13:366,100:2', 'g1,13:372,100', ')',
      'g1,13:372,100', ')',
      '(1,14:72,112:300,8,2', 'g1,13:72,112',
      '(1,13:72,112:300,8,2', 'g1,13:78,112', 'x1,13:300,112', 'g1,13:372,112', ')',
      'g1,14:372,112', ')',
      ']',
    ]);
    expect(cellsAt(p, 100).filter((c) => c[2] === 13)).toEqual([]);
    expect(rect(p, 13)).toEqual([72, 104, 372, 114]);
  });

  it("gives LuaTeX's kerns of the shipped line in a box of one line's text (a cell, a footnote) that line", () => {
    const p = page(['[1,24:72,72:468,648,0', '(1,13:72,120:300,8,2', 'x1,13:100,120', 'k1,24:130,120:0', 'x1,24:140,120', 'x1,13:160,120', 'g1,13:372,120', ')', ']'], 24);
    // (the glue to the box's right edge is the line's fill: line 0)
    expect(cellsAt(p, 120).map((c) => c[2])).toEqual([13, 13, 13, 13, 0]);
  });

  it("takes a paragraph's earlier line only from the box just before (a longtable's row and a footnote under it share a box)", () => {
    const p = page([
      '[1,30:72,72:468,648,0',
      '(1,15:72,100:468,8,2', 'x1,14:300,100', 'g1,15:540,100', ')',
      '(1,16:72,112:468,8,2', 'x1,15:300,112', 'g1,16:540,112', ')',
      '(1,15:72,600:468,8,2', 'x1,15:300,600', ')',
      '(1,15:72,612:468,8,2', 'x1,15:300,612', ')',
      ']',
    ]);
    expect([...cellsAt(p, 600), ...cellsAt(p, 612)].map((c) => c[2])).toEqual([15, 15]);
  });

  it("leaves the shipped line's text alone when it is the page's only text", () => {
    // One typeset line, of the shipped line: its own text, not furniture.
    const one = page(['[1,30:72,72:468,648,0', '(1,30:72,100:468,8,2', 'x1,30:200,100', 'x1,30:540,100', ')', ']']);
    expect(cellsAt(one, 100)).toEqual([[72, 128, 30], [200, 340, 30]]);
  });
});

// ---------------------------------------------------------------- gate 6

const DOCS = ['text', 'math', 'figures'] as const;
const runs = new Map<string, { a: RunResult; b: RunResult; source: string[] }>();

beforeAll(async () => {
  for (const d of DOCS) {
    const files = await secondPass(docFiles(d));
    const a = await runDoc(files, { mode: ORDINARY, sync: true });
    const b = await runDoc(files, { mode: PREVIEW, store: true, sync: true });
    runs.set(d, { a, b, source: (files['doc.tex'] as string).split('\n') });
  }
}, 300_000);

describe('6. sync', () => {
  it.each(DOCS)('%s: the records split at each page hook are those of the ordinary run\'s .synctex', (d) => {
    const { a, b } = runs.get(d)!;
    const whole = splitWholeSynctex(a.out('doc.synctex')!);
    expect(b.syncAtPage.length).toBe(whole.length);
    expect(b.syncAtPage).toEqual(whole);
    // The files themselves differ only in form references (`f` records name a form by object
    // number, and preview mode numbers objects differently once fonts are written early).
    const la = latin1(a.out('doc.synctex')!).split('\n'), lb = latin1(b.out('doc.synctex')!).split('\n');
    expect(lb.length).toBe(la.length);
    const differ = la.flatMap((l, i) => (l === lb[i] ? [] : [[l, lb[i]!]]));
    for (const [x, y] of differ) {
      expect(x).toMatch(/^f\d+:/);
      expect(y!.replace(/^f\d+/, '')).toBe(x!.replace(/^f\d+/, ''));
    }
  });

  it.each(DOCS)('%s: forward search then inverse search returns the line, for every line typeset as text', (d) => {
    const { b, source } = runs.get(d)!;
    const pages = b.syncAtPage;
    const file = '/p/doc.tex';
    let tried = 0, back = 0;
    const failures: string[] = [], skipped: number[] = [];
    for (let line = 1; line <= source.length; line++) {
      // The set: lines with at least one record that has an area (something one can click on).
      const clickable = pages.some((p) => {
        const ref = p.files.indexOf(file);
        for (let i = 0; i < p.records.length; i += RECORD) {
          if (p.records[i + 5] === ref && p.records[i + 6] === line && p.records[i + 2]! > 0 && p.records[i + 3]! + p.records[i + 4]! > 0) return true;
        }
        return false;
      });
      if (!clickable) continue;
      tried++;
      const hit = forwardSearch(pages, file, line)[0]!;
      const inv = inverseSearch(pages[hit.page]!, (hit.rect[0] + hit.rect[2]) / 2, (hit.rect[1] + hit.rect[3]) / 2);
      if (inv?.file === file && inv.line === line) back++;
      else if (d === 'figures') skipped.push(line);
      else failures.push(`${line} -> ${inv?.line}`);
    }
    console.log(`[gate 6] ${d}: ${back} of ${tried} lines come back${skipped.length ? `; not: ${skipped.join(', ')}` : ''}`);
    expect(failures).toEqual([]);
    expect(tried).toBeGreaterThan(d === 'figures' ? 10 : 15);
    if (d === 'figures') {
      // A TikZ picture is one box: its drawing commands' records coincide, so a click inside the
      // picture cannot tell \shade from \shade. Every line of the text around it comes back.
      for (const l of skipped) expect(source[l - 1]).toMatch(/^\s*\\(shade|fill|draw|node)\b/);
    }
  });
});
