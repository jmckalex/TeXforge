// Errors in beamer frames at their real line (src/conductor/frame-lines.ts; docs/22 §8 "Context
// menus, gutter mark and beamer lines, as built"), on made-up papers with an error on each of
// known lines, typeset by pdfLaTeX:
//
// - the paper's session with `frameLines` (the application's): a frame that is not fragile (TeX
//   reports every error at its \end{frame}) and a fragile one (TeX reports lines of main.vrb);
//   without the option, TeX's lines as a clean run gives them (what the oracle compares);
// - the picture session, on a picture of each frame: the errors at the candidate's lines.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { Diagnostic, PdfObject, PictureResult, SessionMessage } from '@texforge/protocol';
import { PictureSession } from '../../src/picture/session.ts';
import { openSession } from './session-driver.ts';
import type { Opened } from './session-driver.ts';

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'tf-beamer-lines-'));
afterAll(() => fs.rmSync(scratch, { recursive: true, force: true }));

// Each error's line is marked `% L<n>`, n the line it is on (checked below).
const PAPER = String.raw`\documentclass{beamer}
\usepackage{tikz}
\begin{document}
\begin{frame}{A frame}
  \begin{tikzpicture}
    \draw (0,0) rectangle (4,2);
    \draw (0,0) -- \foo (1,1); % L7
    \draw[nokey] (0,0) -- (1,1); % L8
    \draw (0,0) -- (1,{foo(2)}); % L9
    \draw (zz) -- (1,1); % L10
    \draw (0,0) -- (1,1)
    \draw (0,0) -- (2,2); % L12
    \node at (1,1) {\unknownmacro}; % L13
    \draw (0,0) -- (1cmx,1); % L14
  \end{tikzpicture}
  After the picture \bar. % L16
\end{frame}
\begin{frame}[fragile]{A fragile frame}
  \verb|verbatim| text.
  \begin{tikzpicture}
    \draw (0,0) rectangle (3,1.5);
    \draw[green] (0,0) -- \baz (3,1.5); % L22
    \draw[nokey] (0,0) -- (1,1); % L23
  \end{tikzpicture}
  Then \qux. % L25
\end{frame}
\begin{frame}[t]
  \begin{tikzpicture}
    \draw (0,0) -- \foo (1,1); % L29
    \draw<2> (0,0) -- (1,1);
    \draw (0,0) -- \foo (2,2); % L31
  \end{tikzpicture}
\end{frame}
\end{document}
`;
const lines = PAPER.split('\n');
const marked = lines.flatMap((l, i) => (/% L(\d+)$/.exec(l) ? [i + 1] : []));

function project(name: string): string {
  const dir = path.join(scratch, name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'main.tex'), PAPER);
  return dir;
}

const errorsOf = (s: Opened): Diagnostic[] => {
  const last = s.messages.filter((m): m is Extract<SessionMessage, { type: 'diagnostics' }> => m.type === 'diagnostics').at(-1);
  return (last?.items ?? []).filter((d) => d.severity === 'error' && d.kind !== 'tool');
};
const show = (ds: readonly Diagnostic[]) => ds.map((d) => `${d.file ?? ''}:${d.line ?? ''} ${d.message.split('\n')[0]!.slice(0, 70)}`).join('\n');

describe('beamer errors in the paper’s session', () => {
  it('the paper marks its lines', () => {
    expect(marked).toEqual([7, 8, 9, 10, 12, 13, 14, 16, 22, 23, 25, 29, 31]);
  });

  it('without frameLines: TeX’s lines (\\end{frame}, main.vrb), as a clean run', async () => {
    const s = await openSession(project('raw'), { cacheDir: scratch });
    const ds = errorsOf(s);
    expect(ds.length).toBeGreaterThan(0);
    expect(ds.every((d) => (d.file === 'main.tex' && (d.line === 17 || d.line === 33)) || d.file === 'main.vrb'), show(ds)).toBe(true);
  }, 300_000);

  it('with frameLines: each at its line (or the frame’s first picture, never \\end{frame})', async () => {
    const s = await openSession(project('placed'), { cacheDir: scratch, options: { conductor: { frameLines: true } } });
    const ds = errorsOf(s);
    // measured: every error at its line but two. A missing semicolon names nothing to look for: at
    // the frame's first picture, with a note. An undefined control sequence used twice in a frame:
    // LaTeX shows only its name, so both at the first (the picture session raises the context and
    // places each).
    expect(ds.map((d) => [d.file, d.line, d.message.slice(0, 28)]), show(ds)).toEqual([
      ['main.tex', 7, 'Undefined control sequence'],
      ['main.tex', 8, "Package pgfkeys Error: I do "],
      ['main.tex', 9, 'Package PGF Math Error: Unkn'],
      ['main.tex', 9, 'Package PGF Math Error: Unkn'],
      ['main.tex', 10, 'Package pgf Error: No shape '],
      ['main.tex', 10, 'Package pgf Error: No shape '],
      ['main.tex', 5, 'Package tikz Error: Giving u'],
      ['main.tex', 13, 'Undefined control sequence'],
      ['main.tex', 14, 'Package PGF Math Error: Unkn'],
      ['main.tex', 14, 'Package PGF Math Error: Unkn'],
      ['main.tex', 16, 'Package amsmath Error: \\bar '],
      ['main.tex', 22, 'Undefined control sequence'],
      ['main.tex', 23, "Package pgfkeys Error: I do "],
      ['main.tex', 25, 'Undefined control sequence'],
      // the third frame's two slides: each error once per slide
      ['main.tex', 29, 'Undefined control sequence'],
      ['main.tex', 29, 'Undefined control sequence'],
      ['main.tex', 29, 'Undefined control sequence'],
      ['main.tex', 29, 'Undefined control sequence'],
    ]);
    expect(ds[6]!.help).toMatch(/TeX gave line 17, the frame's \\end\{frame\}.*shown at the frame's first picture/s);
    expect(ds[0]!.help).toMatch(/TeX gave line 17/);
    expect(ds[11]!.help).toMatch(/TeX gave line 5 of main\.vrb/);
  }, 300_000);
});

describe('beamer errors in the picture session', () => {
  async function picture(parent: Opened, at: number): Promise<PictureResult> {
    const messages: Array<{ type: string }> = [];
    const shared = new Map<number, PdfObject>();
    const session = new PictureSession(
      {
        emit: (m) => {
          messages.push(m as { type: string });
          if (m.type === 'resources') for (const x of m.objects) shared.set(x.num, x);
        },
        cacheDir: scratch,
      },
      parent.session,
      { autoRun: false },
    );
    session.receive({ type: 'picture-open', file: 'main.tex', version: 1, at });
    for (let i = 0; i < 1_000_000; i++) {
      if (i % 50 === 49) await new Promise((r) => setImmediate(r));
      const st = await session.step();
      if (st.busy) continue;
      if (st.wakeAt !== undefined) {
        await new Promise((r) => setTimeout(r, Math.max(0, st.wakeAt! - parent.session.clock.now())));
        continue;
      }
      break;
    }
    session.dispose();
    return messages.filter((m): m is PictureResult => m.type === 'picture').at(-1)!;
  }

  it('a frame that is not fragile, and a fragile one: the errors at the candidate’s lines', async () => {
    const parent = await openSession(project('pictures'), { cacheDir: scratch });
    const found: Record<number, Array<number | undefined>> = {};
    for (const [first, lastLine] of [
      [5, 15],
      [20, 24],
      [28, 32],
    ] as const) {
      const at = PAPER.indexOf('\\begin{tikzpicture}', lines.slice(0, first - 1).join('\n').length);
      const r = await picture(parent, at);
      const ds = r.diagnostics.filter((d) => d.severity === 'error' && d.at === 'picture');
      // in the candidate: no file, its lines
      expect(ds.every((d) => d.file === undefined)).toBe(true);
      found[first] = [...new Set(ds.map((d) => d.line))];
      expect(found[first]).toEqual(marked.filter((l) => l >= first && l <= lastLine).map((l) => l - first + 1));
    }
    // every one at its line: the first picture's seven, the fragile frame's two, and the third frame's \foo twice (slide 1)
    expect(found).toEqual({ 5: [3, 4, 5, 6, 8, 9, 10], 20: [3, 4], 28: [2, 4] });
  }, 600_000);
});
