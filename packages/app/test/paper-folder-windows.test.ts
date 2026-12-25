// A table's and a picture's window of a paper (core/session-factory.ts), also of one in a subfolder
// of the opened folder, which is typeset from that folder (core session/paper-folder.ts): the window
// names the files as the client does, and so does everything it is told. The windows are switched
// off (shared/features.ts); their sessions work.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import type { ClientMessage, SessionContext, SessionHost } from '@texforge/protocol';
import { afterAll, describe, expect, it } from 'vitest';

process.env.TEXFORGE_WARM_UP = '0';
process.env.TEXFORGE_PREPARE = '0';
process.env.TEXFORGE_SAVED_TYPESETTING = '0';
const { pictureFactory, sessionFactory, tableFactory } = await import('../src/core/session-factory.ts');

const scratch = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tf-windows-')));
afterAll(() => fs.rmSync(scratch, { recursive: true, force: true }));

const PAPER = String.raw`\documentclass{article}
\usepackage{tikz}
\begin{document}
\begin{tabular}{lr}
Name & Alpha \\
x & 1.5 \\
\end{tabular}

\begin{tikzpicture}
\draw (0,0) -- (1,1);
\end{tikzpicture}
\end{document}
`;

type Told = { type: string; phase?: string; file?: string; outcome?: string; state?: string; diagnostics?: unknown; items?: unknown };

function host(make: (context: SessionContext) => SessionHost) {
  const told: Told[] = [];
  const session = make({ emit: (m) => void told.push(m as unknown as Told), cacheDir: path.join(scratch, 'cache') });
  const until = async (what: (m: Told) => boolean): Promise<Told> => {
    for (let i = 0; i < 1200; i++) {
      const found = told.find(what);
      if (found) return found;
      await new Promise((done) => setTimeout(done, 100));
    }
    throw new Error(`not told: ${JSON.stringify(told.filter((m) => m.type !== 'resources' && m.type !== 'page')).slice(-2000)}`);
  };
  return { session, told, until, send: (m: object) => session.receive(m as unknown as ClientMessage) };
}

/** The range of the environment `env` in the paper (UTF-8 bytes; the papers are ASCII). */
function range(env: string, paper = PAPER): { from: number; to: number; text: string } {
  const from = paper.indexOf(`\\begin{${env}}`);
  const to = paper.indexOf(`\\end{${env}}`) + `\\end{${env}}`.length;
  return { from, to, text: paper.slice(from, to) };
}

/** A picture that reads a file of the opened folder, shared by its papers. */
const SHARING = String.raw`\documentclass{article}
\usepackage{tikz}
\begin{document}
\begin{tikzpicture}
\input{../../shared/shapes}
\end{tikzpicture}
\end{document}
`;

describe('a table’s and a picture’s window', () => {
  it.each(['main.tex', 'papers/été/main.tex'])('work on %s, named as the client names it', async (main) => {
    const top = fs.mkdtempSync(path.join(scratch, 'top-'));
    fs.mkdirSync(path.dirname(path.join(top, main)), { recursive: true });
    fs.writeFileSync(path.join(top, main), PAPER);
    const paper = host(sessionFactory);
    paper.send({ type: 'open', root: top, main, engine: 'pdflatex', settings: { shellEscape: 'off', bibliography: 'off', date: { fixed: 1_700_000_000 }, outside: 'any' } });
    paper.send({ type: 'files', changes: [{ file: main, version: 1, text: new TextEncoder().encode(PAPER) }] });
    const windows: SessionHost[] = [];
    try {
      await paper.until((m) => m.type === 'status' && m.phase === 'settled');

      const table = host(tableFactory(paper.session));
      windows.push(table.session);
      const t = range('tabular');
      table.send({ type: 'table-open', file: main, version: 1, from: t.from, to: t.to });
      table.send({ type: 'table-text', id: 1, text: t.text, table: { from: 0, to: t.text.length, env: 'tabular' } });
      expect(await table.until((m) => m.type === 'table-link' || (m.type === 'status' && m.phase === 'failed'))).toMatchObject({ type: 'table-link', state: 'open', file: main });
      expect(await table.until((m) => m.type === 'table')).toMatchObject({ outcome: 'ok' });

      const picture = host(pictureFactory(paper.session));
      windows.push(picture.session);
      const p = range('tikzpicture');
      picture.send({ type: 'picture-open', file: main, version: 1, from: p.from, to: p.to });
      expect(await picture.until((m) => m.type === 'picture-link' || (m.type === 'status' && m.phase === 'failed'))).toMatchObject({ type: 'picture-link', state: 'open', file: main });
      expect(await picture.until((m) => m.type === 'picture')).toMatchObject({ outcome: 'ok' });
    } finally {
      for (const w of windows) await w.dispose();
      await paper.session.dispose();
    }
  }, 300_000);

  it('name an error in a shared file as the client names that file', async () => {
    const top = fs.mkdtempSync(path.join(scratch, 'top-'));
    const main = 'papers/été/main.tex';
    fs.mkdirSync(path.dirname(path.join(top, main)), { recursive: true });
    fs.mkdirSync(path.join(top, 'shared'));
    fs.writeFileSync(path.join(top, main), SHARING);
    fs.writeFileSync(path.join(top, 'shared/shapes.tex'), '\\draw (0,0) -- (1,1);\n\\pasdefini\n');
    const paper = host(sessionFactory);
    paper.send({ type: 'open', root: top, main, engine: 'pdflatex', settings: { shellEscape: 'off', bibliography: 'off', date: { fixed: 1_700_000_000 }, outside: 'any' } });
    paper.send({ type: 'files', changes: [{ file: main, version: 1, text: new TextEncoder().encode(SHARING) }] });
    const windows: SessionHost[] = [];
    try {
      await paper.until((m) => m.type === 'status' && m.phase === 'settled');
      const picture = host(pictureFactory(paper.session));
      windows.push(picture.session);
      const p = range('tikzpicture', SHARING);
      picture.send({ type: 'picture-open', file: main, version: 1, from: p.from, to: p.to });
      expect(await picture.until((m) => m.type === 'picture-link' || (m.type === 'status' && m.phase === 'failed'))).toMatchObject({ type: 'picture-link', state: 'open', file: main });
      const made = await picture.until((m) => m.type === 'picture');
      expect(made.diagnostics).toContainEqual(expect.objectContaining({ severity: 'error', file: 'shared/shapes.tex', line: 2 }));
    } finally {
      for (const w of windows) await w.dispose();
      await paper.session.dispose();
    }
  }, 300_000);
});
