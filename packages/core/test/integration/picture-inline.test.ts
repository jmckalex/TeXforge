// The picture session (core picture/, docs/22 §3.3) on an inline `\tikz` of a made-up paper, and
// on layers the paper does not declare yet, with pdfLaTeX: a session opened on the range of an
// inline picture in a paragraph (as a picture window opens it, from Edit Picture) typesets it and
// captures its items; an edit elsewhere in the paper keeps the link (an edit in the picture is told
// with the picture's new text); a working copy on `\begin{pgfonlayer}{background}` typesets before
// the paper declares the layer (packages/tikz `layersLine`, at `\begin{document}`), and a
// decoration's library is loaded as the other libraries are.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { PictureLink, PictureResult, SessionMessage } from '@texforge/protocol';
import { markPicture, matchPicture, parsePicture, readCapture } from '@texforge/tikz';
import { PictureSession } from '../../src/picture/session.ts';
import { openSession } from './session-driver.ts';
import type { Opened } from './session-driver.ts';

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'tf-picture-inline-'));
afterAll(() => fs.rmSync(scratch, { recursive: true, force: true }));

const INLINE = '\\tikz[baseline=-0.5ex]{\\draw[red] (0,0) circle (1ex); \\node[right] at (1ex,0) {x};}';
const PAPER = String.raw`\documentclass{article}
\usepackage{tikz}
\begin{document}
\section{One}
Some text before the picture, and a mark \tikz \fill (0,0) circle (2pt); in it.

A paragraph with ` + INLINE + String.raw` in the middle of its line, and more text after it.

\begin{tikzpicture}
  \draw (0,0) rectangle (2,1);
  \node at (1,0.5) {box};
\end{tikzpicture}

Text after.
\end{document}
`;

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

/** The capture's items tied to the picture's statements (as the window ties them). */
function items(text: string, r: PictureResult) {
  const pic = parsePicture(text);
  return matchPicture(pic, markPicture(pic), readCapture(r.capture!)).items;
}

describe('picture session: an inline \\tikz, layers', () => {
  it('typesets an inline \\tikz in a paragraph, captures its items, and keeps the link through edits elsewhere', async () => {
    const parent = await openSession(await project('inline'), { cacheDir: scratch });
    try {
      // the main window's buffer at version 1 (an edit after the picture), the version the session is opened at
      const tail = PAPER.indexOf('Text after.');
      parent.edit('main.tex', tail, tail + 4, 'Some');
      const from = PAPER.indexOf(INLINE);
      const p = openPicture(parent, from, from + INLINE.length);
      await p.drive();
      expect(p.links()[0]).toMatchObject({ state: 'open', from, to: from + INLINE.length, text: INLINE });
      const first = p.results().at(-1)!;
      expect(errors(first)).toEqual([]);
      expect(first.outcome).toBe('ok');
      expect(new TextDecoder().decode(first.capture!)).toMatch(/^TFCAP 1 [^]*\nPAGE\n?$/);
      const m = items(INLINE, first);
      expect(m).toHaveLength(2);
      for (const x of m) expect(x.status).toBe('editable');

      // A candidate: one statement more, typeset from before the picture.
      const candidate = `${INLINE.slice(0, -1)} \\draw (0,0) -- (2ex,1ex);}`;
      expect(parsePicture(candidate).inline?.form).toBe('group');
      p.session.receive({ type: 'picture-text', id: 1, text: candidate });
      await p.drive();
      const c = p.results().at(-1)!;
      expect(c.id).toBe(1);
      expect(errors(c)).toEqual([]);
      expect(items(candidate, c)).toHaveLength(3);

      // An edit before the picture, and one after it: the link stays, moved, and the picture is typeset again.
      const before = parent.text('main.tex').indexOf('Some text before');
      parent.edit('main.tex', before, before + 4, 'Much more');
      const after = parent.text('main.tex').indexOf('Some after.');
      parent.edit('main.tex', after, after + 4, 'Words');
      await p.drive();
      expect(p.links().some((l) => l.state === 'gone')).toBe(false);
      expect(p.results().at(-1)!.outcome).toBe('ok');
      expect(p.results().at(-1)!.id).toBe(1);

      // An edit in the picture: told with its new text, at its new place.
      const now = parent.text('main.tex');
      const red = now.indexOf('\\draw[red]') + '\\draw['.length;
      parent.edit('main.tex', red, red + 3, 'blue');
      const l = p.links().at(-1)!;
      expect(l.state).toBe('changed');
      expect(l.text).toBe(INLINE.replace('red', 'blue'));
      expect(parent.text('main.tex').slice(l.from, l.to)).toBe(l.text);
      p.session.dispose();
    } finally {
      parent.session.dispose();
    }
  }, 300_000);

  it('typesets a working copy on a layer the paper does not declare yet, and a decoration whose library it does not load', async () => {
    const parent = await openSession(await project('layers'), { cacheDir: scratch });
    try {
      const pic = '\\begin{tikzpicture}\n  \\draw (0,0) rectangle (2,1);\n  \\node at (1,0.5) {box};\n\\end{tikzpicture}';
      const from = PAPER.indexOf(pic);
      const p = openPicture(parent, from, from + pic.length);
      await p.drive();
      expect(p.results().at(-1)!.outcome).toBe('ok');
      const candidate = pic.replace(
        '  \\draw (0,0) rectangle (2,1);\n',
        '  \\begin{pgfonlayer}{background}\n    \\fill[yellow] (0,0) rectangle (2,1);\n  \\end{pgfonlayer}\n  \\draw[decorate, decoration={zigzag, amplitude=1pt}] (0,0) -- (2,0);\n  \\begin{pgfonlayer}{foreground}\n    \\draw (0,1) -- (2,1);\n  \\end{pgfonlayer}\n',
      );
      p.session.receive({ type: 'picture-text', id: 1, text: candidate });
      await p.drive();
      const r = p.results().at(-1)!;
      expect(r.id).toBe(1);
      expect(errors(r)).toEqual([]);
      expect(r.outcome).toBe('ok');
      const m = items(candidate, r).filter((x) => x.item.kind === 'statement');
      expect(m).toHaveLength(4);
      for (const x of m) expect(x.status).toBe('editable');
      p.session.dispose();
    } finally {
      parent.session.dispose();
    }
  }, 300_000);
});
