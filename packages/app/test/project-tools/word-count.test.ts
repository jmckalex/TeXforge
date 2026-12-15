/**
 * The word counter (src/shared/word-count.ts) against texcount's rules, and against texcount
 * itself on the documents under corpus/ when it is installed (`/Library/TeX/texbin/texcount`,
 * or `texcount` on the PATH): a test tool here; the app never runs it.
 *
 * texcount is run with `-merge` (included files counted in place, as the app does) and `-utf8`.
 * Its "words outside text" are the app's captions plus notes. Known differences are listed in
 * KNOWN with the reason; there are none at present.
 */

import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { countFragment, countWords, resolveInclude, sectionAt, words } from '../../src/shared/word-count.ts';

const REPO = path.resolve(import.meta.dirname, '../../../..');

const TEXCOUNT = ((): string | null => {
  for (const c of ['/Library/TeX/texbin/texcount', '/usr/bin/texcount', '/usr/local/bin/texcount']) if (existsSync(c)) return c;
  try {
    execFileSync('texcount', ['-v'], { stdio: 'ignore' });
    return 'texcount';
  } catch {
    return null;
  }
})();

/** Documents whose counts differ from texcount's, and why. */
const KNOWN: Record<string, string> = {};

const count = (tex: string, files: Record<string, string> = {}) =>
  countWords('main.tex', tex, { read: (n) => files[n] ?? null, resolve: resolveInclude });

describe('word count rules (texcount defaults)', () => {
  it('counts running text and headings; not commands, math, comments or the preamble', () => {
    const r = count(String.raw`\documentclass{article}
\usepackage{amsmath}
\title{A Short Title}
\author{Somebody Else}
\begin{document}
\maketitle
\section{First Part}\label{sec:one}
Some text here, with \emph{emphasis} and a reference~\ref{sec:one}. % not this comment
The formula $a + b = c$ is not words, nor is
\[ x^2 \text{nor this} \]
\begin{tabular}{ll} a & b \end{tabular}
Don't split well-known e.g. words; 3.14 is one.
\end{document}
Nothing after the end.`);
    // text: Some text here with emphasis and a reference (8) The formula is not words nor is (7)
    //       Don't split well-known e.g words 3.14 is one (8)
    expect(r.total.text).toBe(23);
    // headers: A Short Title (3, the title is counted in the preamble) + First Part (2)
    expect(r.total.headers).toBe(5);
    expect(r.total.headings).toBe(2);
    expect(r.total.inlineMath).toBe(1);
    expect(r.total.displayMath).toBe(1);
    expect(words(r.total)).toBe(28);
  });

  it('counts captions and footnotes apart', () => {
    const r = count(String.raw`Text one two.\footnote{A note of five words.}
\begin{figure}\centering\includegraphics{x.pdf}\caption{Three caption words}\label{f}\end{figure}
\marginpar{margin}`);
    expect(r.total.text).toBe(3);
    expect(r.total.notes).toBe(6);
    expect(r.total.captions).toBe(3);
    expect(r.total.floats).toBe(1);
  });

  it('follows \\input and \\include (not inside a float, as texcount), and keeps an included file’s environments to itself', () => {
    const r = count(String.raw`\begin{document}
\section{Intro}
\input{chapters/a}
After the input.
\include{b}
\begin{figure}\input{fig}\end{figure}
Still counted.
\end{document}`, {
      'chapters/a.tex': 'Alpha beta gamma.\n\\subsection{Sub}\nMore words here.',
      'b.tex': '\\section{Bee}\nBee words.',
      'fig.tex': '\\caption{In a float}',
    });
    expect(r.files).toEqual(['main.tex', 'chapters/a.tex', 'b.tex']);
    expect(r.total.text).toBe(3 + 3 + 3 + 2 + 2);
    expect(r.total.captions).toBe(0);
    expect(r.sections.map((s) => [s.title, s.file, s.line, s.counts.text])).toEqual([
      ['', 'main.tex', 1, 0],
      ['Intro', 'main.tex', 2, 3],
      ['Sub', 'chapters/a.tex', 2, 3 + 3],
      ['Bee', 'b.tex', 1, 2 + 2],
    ]);
    // the cursor in a.tex before its subsection is in Intro; in main.tex after \include, in Bee
    expect(sectionAt(r, 'chapters/a.tex', 1)).toBe(1);
    expect(sectionAt(r, 'chapters/a.tex', 3)).toBe(2);
    expect(sectionAt(r, 'b.tex', 2)).toBe(3);
    expect(sectionAt(r, 'nowhere.tex', 1)).toBe(-1);
  });

  it('reports includes it could not read, and does not loop', () => {
    const r = count('\\input{missing}\\input{self}', { 'self.tex': 'One \\input{self} two' });
    expect(r.missing).toEqual(['missing.tex']);
    expect(r.total.text).toBe(2);
  });

  it('counts a selection as running text', () => {
    expect(countFragment('three plain words')).toMatchObject({ text: 3 });
    expect(countFragment('\\textbf{bold} and $math$ \\cite{key} done')).toMatchObject({ text: 3, inlineMath: 1 });
    expect(countFragment('')).toMatchObject({ text: 0 });
  });

  it('ignores %TC:ignore regions and verbatim', () => {
    expect(count('a b\n%TC:ignore\nc d e\n%TC:endignore\nf\n\\begin{verbatim}\ng h\n\\end{verbatim}\n\\verb|i j| k').total.text).toBe(4);
  });

  it('counts a 300-page book quickly', () => {
    const dir = path.join(REPO, 'corpus/.cache/book-300');
    if (!existsSync(path.join(dir, 'book.tex'))) return;
    const read = (n: string): string | null => (existsSync(path.join(dir, n)) ? readFileSync(path.join(dir, n), 'utf8') : null);
    countWords('book.tex', read('book.tex')!, { read, resolve: resolveInclude }); // warm up
    const t0 = performance.now();
    const r = countWords('book.tex', read('book.tex')!, { read, resolve: resolveInclude });
    const ms = performance.now() - t0;
    expect(r.files.length).toBe(13);
    expect(words(r.total)).toBeGreaterThan(50_000);
    expect(ms).toBeLessThan(500);
  });
});

/** The corpus documents whose main file is present (book-300 is generated into corpus/.cache). */
function corpusDocs(): Array<{ name: string; dir: string; main: string }> {
  const out: Array<{ name: string; dir: string; main: string }> = [];
  for (const d of readdirSync(path.join(REPO, 'corpus'))) {
    const manifest = path.join(REPO, 'corpus', d, 'manifest.json');
    if (!existsSync(manifest)) continue;
    const main = (JSON.parse(readFileSync(manifest, 'utf8')) as { main: string }).main;
    for (const dir of [path.join(REPO, 'corpus', d), path.join(REPO, 'corpus/.cache', d)]) {
      if (existsSync(path.join(dir, main))) {
        out.push({ name: d, dir, main });
        break;
      }
    }
  }
  return out;
}

describe.skipIf(TEXCOUNT === null)('word count against texcount on corpus/', () => {
  for (const doc of corpusDocs()) {
    it(`${doc.name}/${doc.main}`, () => {
      const read = (n: string): string | null => {
        const p = path.join(doc.dir, n);
        // the editor's text: '\n' line ends (shared/text-format.ts)
        return existsSync(p) && !n.endsWith('/') ? readFileSync(p, 'utf8').replace(/\r\n?/g, '\n') : null;
      };
      const r = countWords(doc.main, read(doc.main)!, { read, resolve: resolveInclude });
      let out: string;
      try {
        out = execFileSync(TEXCOUNT!, ['-merge', '-utf8', '-nosub', doc.main], { cwd: doc.dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
      } catch (err) {
        out = (err as { stdout?: string }).stdout ?? '';
      }
      const g = (re: RegExp): number => Number(re.exec(out)?.[1] ?? NaN);
      const theirs = {
        text: g(/Words in text: (\d+)/),
        headers: g(/Words in headers: (\d+)/),
        outside: g(/Words outside text \(captions, etc\.\): (\d+)/),
        headings: g(/Number of headers: (\d+)/),
        floats: g(/Number of floats\/tables\/figures: (\d+)/),
        inlineMath: g(/Number of math inlines: (\d+)/),
        displayMath: g(/Number of math displayed: (\d+)/),
      };
      const ours = {
        text: r.total.text,
        headers: r.total.headers,
        outside: r.total.captions + r.total.notes,
        headings: r.total.headings,
        floats: r.total.floats,
        inlineMath: r.total.inlineMath,
        displayMath: r.total.displayMath,
      };
      if (KNOWN[doc.name]) expect(ours, KNOWN[doc.name]).not.toEqual(theirs);
      else expect(ours).toEqual(theirs);
    });
  }
});
