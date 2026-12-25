// The picture session's data files (docs/26 stage P5, `picture-text`'s `files`) with pdfLaTeX: a
// pgfplots axis reading a table from data.csv is typeset from the window's text of the file once
// the window sends one (the file on disk unchanged), keeps it for later candidates, and typesets a
// file that does not exist on disk (Insert → Plot…'s CSV before Apply).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { PictureLink, PictureResult, SessionMessage } from '@texforge/protocol';
import { markPicture, matchAxes, parsePicture } from '@texforge/tikz';
import { PictureSession } from '../../src/picture/session.ts';
import { openSession } from './session-driver.ts';
import type { Opened } from './session-driver.ts';

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'tf-picture-files-'));
afterAll(() => fs.rmSync(scratch, { recursive: true, force: true }));

const PIC = '\\begin{tikzpicture}\n\\begin{axis}\n  \\addplot table[col sep=comma] {data.csv};\n\\end{axis}\n\\end{tikzpicture}';
const PAPER = `\\documentclass{article}\n\\usepackage{pgfplots}\n\\pgfplotsset{compat=1.18}\n\\begin{document}\n${PIC}\n\\end{document}\n`;
const CSV = 'x,y\n0,1\n1,3\n2,2\n';

interface Pic {
  session: PictureSession;
  messages: Array<SessionMessage | PictureResult | PictureLink>;
  drive(waits?: boolean): Promise<void>;
  results(): PictureResult[];
  links(): PictureLink[];
}

/** A session opened as a picture window opens one: on the range, from `from` to `to`. */
function openPicture(parent: Opened, from: number, to: number): Pic {
  const messages: Pic['messages'] = [];
  const session = new PictureSession({ emit: (m) => void messages.push(m), cacheDir: scratch }, parent.session, { autoRun: false, pauseMs: 200 });
  session.receive({ type: 'picture-open', file: 'main.tex', version: 1, from, to });
  const drive = async (waits = true) => {
    for (let i = 0; i < 1_000_000; i++) {
      if (i % 50 === 49) await new Promise((r) => setImmediate(r));
      const s = await session.step();
      if (s.busy) continue;
      if (s.wakeAt !== undefined && waits) {
        await new Promise((r) => setTimeout(r, Math.max(0, s.wakeAt! - parent.session.clock.now())));
        continue;
      }
      return;
    }
  };
  return {
    session,
    messages,
    drive,
    results: () => messages.filter((m): m is PictureResult => m.type === 'picture'),
    links: () => messages.filter((m): m is PictureLink => m.type === 'picture-link'),
  };
}

async function project(name: string, text = PAPER): Promise<string> {
  const dir = path.join(scratch, name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'main.tex'), text);
  return dir;
}

const errors = (r: PictureResult) => r.diagnostics.filter((d) => d.severity === 'error');

/** The axis's points as the run drew them, the table read from `csv`. */
function points(text: string, r: PictureResult, csv: string): Array<[number, number] | null> {
  const pic = parsePicture(text);
  const m = matchAxes(pic, markPicture(pic), r.capture!, (f) => (f === 'data.csv' ? csv : null));
  return m[0]!.plots[0]!.points.map((p) => (p.canvas ? [Math.round(p.canvas[0] * 10) / 10, Math.round(p.canvas[1] * 10) / 10] : null));
}

describe('picture session: data files', () => {
  it('typesets the window’s text of a data file, keeps it, and typesets a file not on disk', async () => {
    const dir = await project('files');
    fs.writeFileSync(path.join(dir, 'data.csv'), CSV);
    const parent = await openSession(dir, { cacheDir: scratch });
    try {
      const from = PAPER.indexOf(PIC);
      const p = openPicture(parent, from, from + PIC.length);
      await p.drive();
      const first = p.results().at(-1)!;
      expect(errors(first)).toEqual([]);
      const before = points(PIC, first, CSV);
      expect(before.every((x) => x !== null)).toBe(true);
      // the window's text: y of the second row 3 → 1; the same picture text, a new id
      const edited = CSV.replace('1,3', '1,1');
      p.session.receive({ type: 'picture-text', id: 1, text: PIC, files: [{ file: 'data.csv', text: edited }] });
      await p.drive();
      const second = p.results().at(-1)!;
      expect(second.id).toBe(1);
      expect(errors(second)).toEqual([]);
      // the points drawn where the edited table puts them (the axis rescales; the third and fourth keep their order)
      const after = points(PIC, second, edited);
      expect(after.every((x) => x !== null)).toBe(true);
      expect(after[1]![1]).toBeLessThan(after[2]![1]);
      expect(before[1]![1]).toBeGreaterThan(before[2]![1]);
      expect(fs.readFileSync(path.join(dir, 'data.csv'), 'utf8')).toBe(CSV);
      // a later candidate without files: the window's text stays
      const two = PIC.replace('\\addplot table', '\\addplot+[only marks] table');
      p.session.receive({ type: 'picture-text', id: 2, text: two });
      await p.drive();
      expect(points(two, p.results().at(-1)!, edited)[1]![1]).toBeLessThan(points(two, p.results().at(-1)!, edited)[2]![1]);
      // a file that is not on disk
      const fresh = PIC.replace('data.csv', 'new.csv');
      p.session.receive({ type: 'picture-text', id: 3, text: fresh, files: [{ file: 'new.csv', text: 'x,y\n0,0\n5,5\n' }] });
      await p.drive();
      const third = p.results().at(-1)!;
      expect(third.id).toBe(3);
      expect(errors(third)).toEqual([]);
      expect(third.outcome).toBe('ok');
      expect(fs.existsSync(path.join(dir, 'new.csv'))).toBe(false);
      p.session.dispose();
    } finally {
      parent.session.dispose();
    }
  }, 300_000);
});
