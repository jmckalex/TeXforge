// The picture session (core picture/, docs/22 §8 "Named styles UI and the window's menu") with a
// candidate's preamble styles and colours, with pdfLaTeX: a style the paper does not define yet and
// a colour it does not have are defined at `\begin{document}` (packages/tikz `stylesLine`,
// `coloursLine`), so the working copy typesets before Apply; without them TeX stops at the key; a
// preamble style changed by an intent is typeset as changed.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { PictureResult, SessionMessage } from '@texforge/protocol';
import { PictureSession } from '../../src/picture/session.ts';
import { openSession } from './session-driver.ts';

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'tf-picture-styles-'));
afterAll(() => fs.rmSync(scratch, { recursive: true, force: true }));

const PICTURE = '\\begin{tikzpicture}\n  \\node[box] at (0,0) {A};\n\\end{tikzpicture}';
const PAPER = String.raw`\documentclass{article}
\usepackage{tikz}
\tikzset{box/.style={draw=blue,
  thick}}
\begin{document}
Some text.

` + PICTURE + `

Text after.
\end{document}
`;

describe('picture session: preamble styles and colours before Apply', () => {
  it('a new style and a new colour typeset with the candidate; without them TeX stops', async () => {
    const dir = path.join(scratch, 'styles');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'main.tex'), PAPER);
    const parent = await openSession(dir, { cacheDir: scratch });
    try {
      const tail = PAPER.indexOf('Text after.');
      parent.edit('main.tex', tail, tail + 4, 'Some');
      const from = PAPER.indexOf(PICTURE);
      const messages: Array<SessionMessage | PictureResult> = [];
      const session = new PictureSession({ emit: (m) => void messages.push(m as SessionMessage | PictureResult), cacheDir: scratch }, parent.session, { autoRun: false, pauseMs: 200 });
      session.receive({ type: 'picture-open', file: 'main.tex', version: 1, from, to: from + PICTURE.length });
      const drive = async (): Promise<void> => {
        for (let i = 0; i < 1_000_000; i++) {
          if (i % 50 === 49) await new Promise((r) => setImmediate(r));
          const s = await session.step();
          if (s.busy) continue;
          if (s.wakeAt !== undefined) {
            await new Promise((r) => setTimeout(r, Math.max(0, s.wakeAt! - parent.session.clock.now())));
            continue;
          }
          return;
        }
      };
      const last = (): PictureResult => messages.filter((m): m is PictureResult => m.type === 'picture').at(-1)!;
      const errors = (r: PictureResult) => r.diagnostics.filter((d) => d.severity === 'error');
      await drive();
      expect(last().outcome).toBe('ok');

      const candidate = PICTURE.replace('\\node[box]', '\\node[box, warm, fill=sea]');
      // without the preamble: TeX does not know warm, nor sea
      session.receive({ type: 'picture-text', id: 1, text: candidate });
      await drive();
      expect(last().id).toBe(1);
      expect(errors(last()).length).toBeGreaterThan(0);

      // with them: defined at \begin{document}, typeset without an error
      session.receive({ type: 'picture-text', id: 2, text: candidate, preamble: { styles: [{ kind: 'define', name: 'warm', keys: ['text=red'] }, { kind: 'set', name: 'box', field: 'width', value: 'ultra thick' }], colours: [{ name: 'sea', hex: '#2e8b57' }] } });
      await drive();
      expect(last().id).toBe(2);
      expect(errors(last())).toEqual([]);
      expect(last().outcome).toBe('ok');
      session.dispose();
    } finally {
      parent.session.dispose();
    }
  }, 300_000);
});
