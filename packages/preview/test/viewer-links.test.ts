/**
 * Links: pdfTeX's stray rectangles for a link cut by a page break (links.ts, `strayLinkRects`),
 * on rectangles measured from pdflatex's output and on a PDF pdflatex makes here.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { splitPdf } from '../src/assemble/split.ts';
import { pageGeometry } from '../src/viewer/geometry.ts';
import { pageLinks, strayLinkRects } from '../src/viewer/links.ts';

type Rect = [number, number, number, number];
const at = (rects: Rect[], key = 'cite'): Array<{ rect: Rect; key: string }> => rects.map((rect) => ({ rect, key }));
/** `n` whole-width lines of a 345.7 pt column, from `top` down, `pitch` apart, each `h` high. */
const lines = (n: number, top: number, pitch: number, h: number, x0 = 132.8, x1 = 478.5): Rect[] =>
  Array.from({ length: n }, (_, i) => [x0, top - i * pitch - h, x1, top - i * pitch] as Rect);

describe('stray link rectangles', () => {
  // natbib's \citet* cut by the page break in a footnote (pdflatex, TeX Live 2025, article)
  it('the page after: the head line and every main-text line are left out, the rest of the footnote kept', () => {
    const head: Rect = [132.8, 691.1, 478.5, 693.1];
    const main = lines(32, 665.1, 11.955, 10.8);
    const end: Rect = [132.8, 266.1, 212.6, 276.1];
    const year: Rect = [216.1, 266.1, 235.0, 276.1]; // the year: a link of its own to the same place
    const stray = strayLinkRects(at([head, ...main, end, year]));
    expect([...stray].sort((a, b) => a - b)).toEqual(Array.from({ length: 33 }, (_, i) => i));
  });

  it('the page it starts on: the foot line is left out', () => {
    const start: Rect = [366.5, 123.0, 478.5, 133.3];
    const foot: Rect = [132.8, 88.4, 478.5, 96.8];
    expect([...strayLinkRects(at([start, foot]))]).toEqual([1]);
  });

  it('a link across lines of one paragraph, single or double spaced, is kept whole', () => {
    const single: Rect[] = [[300, 500, 478.5, 510.8], ...lines(2, 498.8, 12, 10.8), [132.8, 464.8, 250, 474.8]];
    expect(strayLinkRects(at(single)).size).toBe(0);
    const double: Rect[] = [[300, 500, 478.5, 510.8], ...lines(1, 486.8, 24, 10.8), [132.8, 452.8, 250, 462.8]];
    expect(strayLinkRects(at(double)).size).toBe(0);
  });

  it('a link from the foot of one column to the top of the next is kept whole', () => {
    const rects: Rect[] = [[200, 120, 300, 130.8], ...lines(1, 118.8, 12, 10.8, 72, 300), [320, 680, 400, 690.8]];
    expect(strayLinkRects(at(rects)).size).toBe(0);
  });

  it('another link to the same place on a stray line stays, and so do links elsewhere', () => {
    const head: Rect = [132.8, 691.1, 478.5, 693.1];
    const main = lines(10, 665.1, 11.955, 10.8);
    const other: Rect = [250, main[4]![1] + 1, 300, main[4]![3] - 1]; // \cite again, in the main text
    const end: Rect = [132.8, 266.1, 212.6, 276.1];
    const elsewhere: Rect = [150, 400, 200, 410]; // a link to somewhere else
    const all = [...at([head, ...main.slice(0, 5), other, ...main.slice(5), end]), { rect: elsewhere, key: 'url' }];
    const stray = strayLinkRects(all);
    expect(stray.size).toBe(11);
    expect(stray.has(6)).toBe(false); // the other \cite
    expect(stray.has(12)).toBe(false); // the end of the cut link
    expect(stray.has(13)).toBe(false);
  });

  it('nothing to hold on to (no start or end shorter than its line): everything kept', () => {
    expect(strayLinkRects(at([...lines(2, 600, 12, 10.8), ...lines(2, 300, 12, 10.8)])).size).toBe(0);
  });
});

const PDFLATEX = ['/Library/TeX/texbin/pdflatex', '/usr/local/texlive/2025/bin/universal-darwin/pdflatex'].find((p) => existsSync(p));

describe('a link cut by a page break in a footnote, as pdflatex writes it', () => {
  it.skipIf(!PDFLATEX)('covers only the footnote on both pages', () => {
    const dir = mkdtempSync(join(tmpdir(), 'tf-links-'));
    try {
      const filler = 'Lorem ipsum dolor sit amet, consectetur adipiscing elit, sed do eiusmod tempor incididunt ut labore et dolore magna aliqua. ';
      const tex = [
        '\\pdfcompresslevel=0 \\pdfobjcompresslevel=0',
        '\\documentclass{article}\\usepackage{hyperref}\\flushbottom',
        '\\begin{document}',
        `${filler.repeat(26)}A note.\\footnote{\\hyperlink{there}{${filler.repeat(12)}}}`,
        filler.repeat(30),
        '',
        '\\hypertarget{there}{There.}',
        '\\end{document}',
      ].join('\n');
      writeFileSync(join(dir, 'cut.tex'), tex);
      execFileSync(PDFLATEX!, ['-interaction=batchmode', 'cut.tex'], { cwd: dir, stdio: 'ignore', timeout: 120_000 });
      const { pages } = splitPdf(new Uint8Array(readFileSync(join(dir, 'cut.pdf'))));
      const cut = pages.map((p) => {
        const g = pageGeometry(p);
        return { height: g.height, rects: pageLinks(p, g).filter((l) => l.target.kind === 'named' && l.target.name === 'there').map((l) => l.rect) };
      });
      // display points, y down: each page's rectangles one run of lines, in the footnote at the
      // foot (pdfTeX also wrote the foot line of page 1, and the head line and the 36 lines of
      // main text of page 2: 49 there, 13 of them the footnote's)
      for (const [i, page] of cut.slice(0, 2).entries()) {
        expect(page.rects.length, `page ${i + 1}`).toBeGreaterThan(0);
        expect(page.rects.length, `page ${i + 1}`).toBeLessThan(20);
        for (let k = 1; k < page.rects.length; k++) expect(page.rects[k]![1] - page.rects[k - 1]![3], `page ${i + 1}, line ${k}`).toBeLessThan(2);
        for (const r of page.rects) expect(r[1], `page ${i + 1}`).toBeGreaterThan(page.height * 0.6);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
