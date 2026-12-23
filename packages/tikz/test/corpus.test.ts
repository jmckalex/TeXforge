// The corpus of made-up pictures (corpus/tikz-pictures, docs/22 §7), each paper through the reading
// as the picture session will do it, with TeXforge's pdfTeX and the built-in tree:
//
// - the parser is lossless: printing each picture's tree gives its text, byte for byte;
// - the capture macros change nothing: the paper's pages with them are its pages without them
//   (font resource names apart: pdfTeX names a font shared between sizes after the first size
//   used, and the picture's page may come first), with the picture's own page added;
// - marks change nothing: the picture's page with marks is the page without them;
// - the report (which items are editable, which shown and why) is the paper's golden file,
//   `<paper>.report`, so that a change to the parser or to pgf shows as a difference. A tikz-cd
//   diagram (docs/24 stage C1) is read by cd.ts and checked against the A, G and C records: its
//   report gives its cells and arrows, which are editable and why the rest are shown. Over the
//   tikzcd papers, the counts are the design's (docs/24 §7): every cell's base on its row's and
//   column's origin, a plain arrow's path from cell centre to cell centre.
//
// TIKZ_GOLDEN=write rewrites the golden files.
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { diagramPlace, foundBlock, formatReport, matchAxes, matchDiagram, matchPicture, parsePicture, picturesIn, print, readCapture, readDiagram, reportDiagram, reportPicture } from '../src/index.ts';
import type { DiagramMatch, PictureReport } from '../src/index.ts';
import { available, CORPUS, pageContents, typesetPicture } from './typeset.ts';

const papers = fs.readdirSync(CORPUS).filter((f) => f.endsWith('.tex')).sort();
const fonts = (c: string): string => c.replace(/\/F\d+ /g, '/F ');
const same = (a: Uint8Array | null, b: Uint8Array | null): boolean => !!a && !!b && Buffer.compare(Buffer.from(a), Buffer.from(b)) === 0;

// the diagrams of the tikzcd papers, counted as docs/24 §7 counted them
const cdPapers = papers.filter((p) => p.startsWith('tikzcd-'));
const cd = { papers: 0, diagrams: 0, blocks: 0, cells: 0, arrows: 0, ran: 0, tied: 0, editable: 0, labels: 0, plain: 0, centred: 0, bases: 0, baseOff: 0 };
/** Keys that move an arrow off the line from centre to centre. */
const OFF_CENTRE = /^(shift left|shift right|shift|xshift|yshift|start anchor|end anchor|transform nodes|to path|controls|loop.*|bend left|bend right|in|out)$/;
const near = (a: readonly number[] | undefined, b: readonly number[] | undefined): boolean => !!a && !!b && Math.abs(a[0]! - b[0]!) < 0.02 && Math.abs(a[1]! - b[1]!) < 0.02;
function countDiagram(m: DiagramMatch, paper: string): void {
  if (!paper.startsWith('tikzcd-')) return;
  cd.diagrams++;
  if (m.mode === 'block') cd.blocks++;
  cd.cells += m.cells.length;
  cd.arrows += m.arrows.length;
  cd.ran += m.ran.length;
  const g = m.grid;
  for (const c of g?.cells ?? []) {
    cd.bases++;
    if (!near(c.anchors.base, [g!.x[c.column - 1]!, g!.y[c.row - 1]!])) cd.baseOff++;
  }
  const centre = (name: string): readonly number[] | undefined => g?.cells.find((c) => c.name === name)?.anchors.center;
  for (const a of m.arrows) {
    if (!a.statement) continue;
    cd.tied++;
    if (a.status === 'editable') cd.editable++;
    if (a.labels === 'editable') cd.labels++;
    const ends = [centre(a.statement.arrow!.start), centre(a.statement.arrow!.target)];
    // an end that is a label's name has no cell centre to compare with
    if ((a.arrow.options?.list ?? []).some((o) => OFF_CENTRE.test(o.key)) || !ends[0] || !ends[1]) continue;
    cd.plain++;
    const tokens = a.statement.tokens;
    if (near(tokens.find((k) => k.token === 't')?.canvas, ends[0]) && near(tokens[tokens.length - 1]?.canvas, ends[1])) cd.centred++;
  }
}

describe('the corpus: parse and print', () => {
  it('holds 60 to 300 pictures', () => {
    const n = papers.reduce((k, p) => k + picturesIn(fs.readFileSync(path.join(CORPUS, p), 'utf8')).length, 0);
    expect(n).toBeGreaterThanOrEqual(60);
    expect(n).toBeLessThanOrEqual(300);
  });
  for (const name of papers)
    it(`${name}: every picture prints back byte for byte`, () => {
      const paper = fs.readFileSync(path.join(CORPUS, name), 'utf8');
      for (const f of picturesIn(paper)) {
        const text = paper.slice(f.from, f.to);
        expect(print(parsePicture(text))).toBe(text);
        if (f.kind === 'diagram') expect(readDiagram(text), `the diagram at line ${f.line} is read`).not.toBeNull();
      }
    });
});

describe.skipIf(!available())('the corpus: typeset with the capture macros (pdfLaTeX)', () => {
  for (const name of papers)
    it(name, { timeout: 600_000 }, async () => {
      const paper = fs.readFileSync(path.join(CORPUS, name), 'utf8');
      const found = picturesIn(paper);
      const plain = await typesetPicture(paper, { from: 0, to: 0 }, { plain: true, toEnd: true, uncompressed: true });
      expect(plain.errors, `${name} as it is`).toEqual([]);
      const base = pageContents(plain.pdf!);
      const reports: PictureReport[] = [];
      for (const [i, f] of found.entries()) {
        const n = i + 1;
        const block = foundBlock(f, { inline: true, diagram: true });
        const diagram = f.kind === 'diagram';
        const place = diagram ? diagramPlace(paper, f.from) : undefined;
        if (block) {
          reports.push(diagram ? reportDiagram(n, f, paper.slice(f.from, f.to), null, { blockWhy: block, place }) : reportPicture(n, f, paper.slice(f.from, f.to), null, block));
          continue;
        }
        const run = await typesetPicture(paper, f, { toEnd: true, uncompressed: true });
        expect(run.errors, `picture ${n}`).toEqual([]);
        expect(run.page, `picture ${n}'s page`).not.toBeNull();
        const got = pageContents(run.pdf!);
        const rest = got.filter((_, k) => k !== run.pagesBefore);
        expect(got.length, `picture ${n}: the paper's pages and one more`).toBe(base.length + 1);
        rest.forEach((c, k) => expect(fonts(c) === fonts(base[k]!), `picture ${n}: page ${k + 1} as without the macros`).toBe(true));
        const unmarked = await typesetPicture(paper, f, { marks: false, uncompressed: true });
        const marksSame = same(run.page, unmarked.page);
        expect(marksSame, `picture ${n}: its page with marks is its page without`).toBe(true);
        const marksWhy = marksSame ? undefined : ({ code: 'marks', text: 'the page with marks differs from the page without' } as const);
        if (diagram) {
          // a diagram has \tfthis and no marks (docs/24 §2.2)
          expect(run.marked.marks, `picture ${n}: no marks in a diagram`).toEqual([]);
          const m = matchDiagram(readDiagram(run.pic.text), readCapture(run.capture));
          countDiagram(m, name);
          reports.push(reportDiagram(n, f, run.pic.text, m, { blockWhy: marksWhy, place }));
          continue;
        }
        const match = matchPicture(run.pic, run.marked, readCapture(run.capture));
        reports.push(reportPicture(n, f, run.pic.text, match, marksWhy, matchAxes(run.pic, run.marked, run.capture)));
      }
      const text = formatReport(reports, { items: true });
      const golden = path.join(CORPUS, name.replace(/\.tex$/, '.report'));
      if (process.env.TIKZ_GOLDEN === 'write') fs.writeFileSync(golden, text);
      expect(text).toBe(fs.readFileSync(golden, 'utf8'));
      if (name.startsWith('tikzcd-')) cd.papers++;
    });

  it("the tikzcd papers' diagrams: the design's counts", (ctx) => {
    // only when every tikzcd paper ran (a filtered run counts part of them)
    if (cd.papers < cdPapers.length) ctx.skip();
    // 72 diagrams, one in a definition; the one whose cells a command makes (\threeterms) is a block,
    // so its arrow is tied to none (the design's spike tied it, to the command's arrow: 332, 330).
    // Plain arrows between two cells: 279; with the 6 that end at a label's name, the spike's 286 less that one
    expect(cd).toEqual({ papers: 8, diagrams: 71, blocks: 1, cells: 306, arrows: 333, ran: 340, tied: 331, editable: 331, labels: 329, plain: 279, centred: 279, bases: 315, baseOff: 0 });
  });
});
