// The picture session (core picture/session.ts) with a candidate that comes while a run is on its
// way: the step that delivers the run's result must not say there is nothing left to do, or the
// actor (actor/actor.ts: a kick between two steps is taken as seen by the next) goes idle with the
// newer candidate never typeset. The picture window's drags send a candidate as soon as the last
// one's result is in, so a lost one left the canvas waiting for good (e2e:picture, a plot point).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { PictureLink, PictureResult, SessionMessage } from '@texforge/protocol';
import { PictureSession } from '../../src/picture/session.ts';
import { openSession } from './session-driver.ts';

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'tf-picture-candidates-'));
afterAll(() => fs.rmSync(scratch, { recursive: true, force: true }));

const PICTURE = String.raw`\begin{tikzpicture}
  \draw (0,0) rectangle (2,1);
  \draw plot coordinates {(0,-3) (1,-2.5) (2,-3)};
\end{tikzpicture}`;
const PAPER = `\\documentclass{article}\n\\usepackage{tikz}\n\\begin{document}\nBefore.\n\n${PICTURE}\n\nAfter.\n\\end{document}\n`;

describe('picture session: a candidate during a run', () => {
  it('typesets the newest candidate after the run it came during, without another message', async () => {
    const dir = path.join(scratch, 'paper');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'main.tex'), PAPER);
    const parent = await openSession(dir, { cacheDir: scratch });
    try {
      const messages: Array<SessionMessage | PictureResult | PictureLink> = [];
      const session = new PictureSession({ emit: (m) => void messages.push(m), cacheDir: scratch }, parent.session, { autoRun: false, pauseMs: 200 });
      const results = (): PictureResult[] => messages.filter((m): m is PictureResult => m.type === 'picture');
      const from = PAPER.indexOf(PICTURE);
      session.receive({ type: 'picture-open', file: 'main.tex', version: 1, from, to: from + PICTURE.length });
      // as the actor steps: until a step says there is nothing to do (a wake-up time is waited for)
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
      await drive();
      expect(results().at(-1)?.outcome).toBe('ok');

      // a drag's candidates: the first starts a run; the second comes while it is on its way
      const moved = (y: string): string => PICTURE.replace('(1,-2.5)', `(1,${y})`);
      session.receive({ type: 'picture-text', id: 1, text: moved('-3') });
      expect((await session.step()).busy).toBe(true);
      expect(messages.some((m) => m.type === 'status' && m.phase === 'typesetting')).toBe(true);
      session.receive({ type: 'picture-text', id: 2, text: moved('-3.5') });
      await drive();
      // the newest candidate's result is out when the session goes idle
      const last = results().at(-1)!;
      expect(last.id).toBe(2);
      expect(last.outcome).toBe('ok');
      session.dispose();
    } finally {
      parent.session.dispose();
    }
  }, 120_000);

  it('follows the first edit of a paper not edited before the picture was opened', async () => {
    const dir = path.join(scratch, 'unedited');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'main.tex'), PAPER);
    const parent = await openSession(dir, { cacheDir: scratch });
    try {
      const messages: Array<SessionMessage | PictureResult | PictureLink> = [];
      const session = new PictureSession({ emit: (m) => void messages.push(m), cacheDir: scratch }, parent.session, { autoRun: false, pauseMs: 200 });
      const from = PAPER.indexOf(PICTURE);
      // as the window opens it: the editor's version, at least 1
      session.receive({ type: 'picture-open', file: 'main.tex', version: 1, from, to: from + PICTURE.length });
      for (let i = 0; i < 1_000_000; i++) {
        const s = await session.step();
        if (!s.busy && s.wakeAt === undefined) break;
        if (!s.busy) await new Promise((r) => setTimeout(r, 20));
      }
      expect(messages.some((m) => m.type === 'picture-link' && m.state === 'open')).toBe(true);
      // the main window's first edit, in the picture
      const at = PAPER.indexOf('rectangle (2,1)') + 'rectangle ('.length;
      parent.edit('main.tex', at, at + 1, '3');
      for (let i = 0; i < 200 && !messages.some((m) => m.type === 'picture-link' && m.state === 'changed'); i++) {
        await session.step();
        await new Promise((r) => setTimeout(r, 10));
      }
      const changed = messages.filter((m): m is PictureLink => m.type === 'picture-link' && m.state === 'changed').at(-1);
      expect(changed?.text).toBe(PICTURE.replace('rectangle (2,1)', 'rectangle (3,1)'));
      session.dispose();
    } finally {
      parent.session.dispose();
    }
  }, 120_000);
});
