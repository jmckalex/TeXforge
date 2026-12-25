// The picture session (core picture/, docs/22 §3.3) over a TeX session of a made-up paper, with
// pdfLaTeX, LuaLaTeX and XeLaTeX: the picture typeset in the paper; an edit of the candidate
// restored from the checkpoint before the picture gives the page (and the capture) that a whole
// run of the edited paper gives; errors keep the last good page; the main window's changes are
// followed (before the picture after a pause, in it at once, after it not at all, the picture
// deleted); three sessions at once; closing lets everything go.
//
// LuaLaTeX holds the LuaTeX test lock. XeLaTeX is skipped without its engine.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { EngineName, Page, PdfObject, PictureLink, PictureResult, SessionMessage } from '@texforge/protocol';
import type { PdfObjectsOutput } from '../../src/objects/index.ts';
import { enginePreviews } from '../../src/host/engines.ts';
import { defaultResources } from '../../src/host/resources.ts';
import { PictureSession } from '../../src/picture/session.ts';
import type { PictureSessionOptions } from '../../src/picture/session.ts';
import { LUA_LOCK_WAIT_MS, lockLuaTests, unlockLuaTests } from '../../../engine-wasm/test/luatex-helpers.ts';
import { bundleDoc, openSession, pixmap, same } from './session-driver.ts';
import type { Opened } from './session-driver.ts';

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'tf-picture-'));
afterAll(() => fs.rmSync(scratch, { recursive: true, force: true }));
const engineDir = defaultResources().engineDir;
const haveXe = fs.existsSync(path.join(engineDir, 'tfxetex.wasm')) && enginePreviews(engineDir, 'xetex');

export const PAPER = String.raw`\documentclass{article}
\usepackage{tikz}
\usetikzlibrary{positioning}
\begin{document}
\section{One}\label{sec:one}
Some text before the pictures.
\newcommand{\lbl}{A}
\tikzset{box/.style={draw, fill=blue!10}}
\begin{center}
\begin{tikzpicture}
  \node[box] (a) {\lbl};
  \node[box, right=of a] (b) {Section~\ref{sec:one}};
  \draw[->] (a) -- (b);
\end{tikzpicture}
\end{center}
Text between.
\begin{tikzpicture}
  \draw[thick] (0,0) rectangle (2,1);
  \fill[red, opacity=0.5] (1,0.5) circle (0.4);
\end{tikzpicture}
Text after.
\newpage
More text.
\begin{tikzpicture}\draw (0,0) -- (1,1);\end{tikzpicture}
\end{document}
`;

/** The n-th picture's range (from 1). */
function picture(text: string, n: number): { from: number; to: number; text: string } {
  let at = -1;
  for (let k = 0; k < n; k++) at = text.indexOf('\\begin{tikzpicture}', at + 1);
  const to = text.indexOf('\\end{tikzpicture}', at) + '\\end{tikzpicture}'.length;
  return { from: at, to, text: text.slice(at, to) };
}

interface Pic {
  session: PictureSession;
  messages: Array<SessionMessage | PictureResult | PictureLink>;
  shared: Map<number, PdfObject>;
  /** Step until idle; with `waits`, also through timed waits. */
  drive(waits?: boolean): Promise<void>;
  results(): PictureResult[];
  pages(): Page[];
}

function openPicture(parent: Opened, n: number, o: PictureSessionOptions = {}): Pic {
  const messages: Pic['messages'] = [];
  const shared = new Map<number, PdfObject>();
  const session = new PictureSession(
    {
      emit: (m) => {
        messages.push(m);
        if (m.type === 'resources') for (const x of m.objects) shared.set(x.num, x);
      },
      cacheDir: scratch,
    },
    parent.session,
    { autoRun: false, ...o },
  );
  const at = picture(PAPER, n).from + 3;
  session.receive({ type: 'picture-open', file: 'main.tex', version: 1, at });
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
  const results = () => messages.filter((m): m is PictureResult => m.type === 'picture');
  const pages = () => messages.filter((m): m is Page => m.type === 'page');
  return { session, messages, shared, drive, results, pages };
}

function render(p: Pic, page: Page): Uint8ClampedArray {
  return pixmap(bundleDoc(page.output as PdfObjectsOutput, p.shared), 0);
}

/** The paper with picture `n` replaced. */
const edited = (n: number, text: string): string => {
  const r = picture(PAPER, n);
  return PAPER.slice(0, r.from) + text + PAPER.slice(r.to);
};

async function project(name: string, text = PAPER): Promise<string> {
  const dir = path.join(scratch, name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'main.tex'), text);
  return dir;
}

async function exactness(engine: EngineName): Promise<void> {
  const parent = await openSession(await project(`exact-${engine}`), { cacheDir: scratch, engine });
  try {
    const p = openPicture(parent, 1);
    await p.drive();
    const first = p.results().at(-1)!;
    expect(first.outcome).toBe('ok');
    expect(first.capture!.length).toBeGreaterThan(1000);
    // stage 1's capture file, format 1, its last record PAGE (docs/22 §1.3)
    expect(new TextDecoder().decode(first.capture!)).toMatch(/^TFCAP 1 [^]*\nPAGE\n?$/);
    expect(p.session.checkpoints).toContain('line');
    expect(p.pages()).toHaveLength(1);
    expect(p.pages()[0]!.index).toBe(0);
    expect(p.pages()[0]!.provisional).toBeUndefined();

    // An edit of the candidate: from the checkpoint before the picture.
    const candidate = picture(PAPER, 1).text.replace('{\\lbl}', '{\\lbl\\ and more}').replace('\\draw[->]', '\\draw[->, thick]');
    p.session.receive({ type: 'picture-text', id: 1, text: candidate });
    await p.drive();
    const r = p.results().at(-1)!;
    expect(r.id).toBe(1);
    expect(r.outcome).toBe('ok');
    expect(r.ms.from).toBe('line');
    expect(r.capture).not.toEqual(first.capture);
    const restored = render(p, p.pages().at(-1)!);

    // The same text in the paper, typeset by a fresh picture session from boot (not from the paper's checkpoint: picture-open.test.ts).
    const whole = await openSession(await project(`whole-${engine}`, edited(1, candidate)), { cacheDir: scratch, engine });
    try {
      const q = openPicture(whole, 1, { fork: false });
      await q.drive();
      const w = q.results().at(-1)!;
      expect(w.outcome).toBe('ok');
      expect(w.ms.from).toBe('none');
      expect(Buffer.from(w.capture!).equals(Buffer.from(r.capture!))).toBe(true);
      expect(w.box).toEqual(r.box);
      expect(same(render(q, q.pages().at(-1)!), restored)).toBe(true);
      q.session.dispose();
    } finally {
      whole.session.dispose();
    }

    // An error in the picture: no page, the last good one stale; then the fix.
    const broken = candidate.replace('\\draw[->, thick]', '\\node {\\undefinedmacro};\n  \\draw[->, thick]');
    p.session.receive({ type: 'picture-text', id: 2, text: broken });
    await p.drive();
    const e = p.results().at(-1)!;
    expect(e.outcome).toBe('error');
    expect(e.capture).toBeNull();
    expect(p.messages.at(-3)).toMatchObject({ type: 'invalidated', from: 0 });
    const err = e.diagnostics.find((d) => d.severity === 'error' && d.at === 'picture')!;
    expect(err.message).toMatch(/Undefined control sequence/);
    expect(err.line).toBe(broken.split('\n').findIndex((l) => l.includes('undefinedmacro')) + 1);
    expect(err.file).toBeUndefined();
    const pagesBefore = p.pages().length;
    p.session.receive({ type: 'picture-text', id: 3, text: candidate });
    await p.drive();
    expect(p.results().at(-1)!.outcome).toBe('ok');
    expect(p.pages().length).toBe(pagesBefore + 1);
    expect(same(render(p, p.pages().at(-1)!), restored)).toBe(true);
    p.session.dispose();
    expect(p.session.host).toBeNull();
  } finally {
    parent.session.dispose();
  }
}

describe('picture session', () => {
  it('pdfLaTeX: an edit restored from before the picture gives the page of a whole run; errors', async () => {
    await exactness('pdflatex');
  }, 300_000);

  it('LuaLaTeX: the same', async () => {
    await lockLuaTests();
    try {
      await exactness('lualatex');
    } finally {
      unlockLuaTests();
    }
  }, 600_000 + LUA_LOCK_WAIT_MS);

  it.skipIf(!haveXe)('XeLaTeX: the same', async () => {
    await exactness('xelatex');
  }, 600_000);

  it('follows the main window: before the picture after a pause, in it at once, after it not at all; the picture deleted', async () => {
    const parent = await openSession(await project('follow'), { cacheDir: scratch });
    try {
      const p = openPicture(parent, 1, { pauseMs: 300 });
      await p.drive();
      expect(p.results()).toHaveLength(1);
      const a = render(p, p.pages().at(-1)!);

      // After the picture: nothing to do.
      const after = PAPER.indexOf('Text after.');
      parent.edit('main.tex', after, after + 4, 'Words');
      await p.drive();
      expect(p.results()).toHaveLength(1);

      // Before it (a macro the picture uses): not at once; after the pause, from before the change.
      const at = parent.text('main.tex').indexOf('\\newcommand{\\lbl}{A}') + '\\newcommand{\\lbl}{'.length;
      parent.edit('main.tex', at, at + 1, 'BBB');
      const s = await p.session.step();
      expect(s.busy).toBe(false);
      expect(s.wakeAt).toBeGreaterThan(parent.session.clock.now());
      await p.drive();
      const r = p.results().at(-1)!;
      expect(p.results()).toHaveLength(2);
      expect(r.id).toBe(0);
      expect(r.ms.from).toBe('preamble');
      expect(same(render(p, p.pages().at(-1)!), a)).toBe(false);
      expect(p.session.checkpoints.at(-1)).toBe('line');

      // In it, the session following the paper's text: told, and typeset at once.
      const inPic = parent.text('main.tex').indexOf('\\draw[->]');
      parent.edit('main.tex', inPic + 8, inPic + 8, ', thick');
      expect(p.messages.at(-1)).toMatchObject({ type: 'picture-link', state: 'changed' });
      expect((p.messages.at(-1) as PictureLink).text).toContain('\\draw[->, thick]');
      await p.drive(false);
      expect(p.results()).toHaveLength(3);
      expect(p.results().at(-1)!.ms.from).toBe('line');

      // With a candidate: the paper's change in it is told, and the candidate is what is typeset.
      const candidate = (p.messages.filter((m): m is PictureLink => m.type === 'picture-link').at(-1)!).text.replace('right=of a', 'below=of a');
      p.session.receive({ type: 'picture-text', id: 5, text: candidate });
      await p.drive(false);
      const c = p.results().at(-1)!;
      expect(c.id).toBe(5);
      const inPic2 = parent.text('main.tex').indexOf('Section~');
      parent.edit('main.tex', inPic2, inPic2, 'The ');
      expect(p.messages.at(-1)).toMatchObject({ type: 'picture-link', state: 'changed' });
      await p.drive(false);
      expect(p.results().at(-1)).toBe(c);

      // The picture deleted with the text around it: gone, and nothing more is typeset.
      const t = parent.text('main.tex');
      const from = t.indexOf('\\begin{center}');
      const to = t.indexOf('\\end{center}') + '\\end{center}'.length;
      parent.edit('main.tex', from, to, '');
      expect(p.messages.at(-1)).toMatchObject({ type: 'picture-link', state: 'gone' });
      const n = p.results().length;
      p.session.receive({ type: 'picture-text', id: 6, text: candidate + ' ' });
      await p.drive();
      expect(p.results()).toHaveLength(n);
      p.session.dispose();
    } finally {
      parent.session.dispose();
    }
  }, 300_000);

  it('opened again on another picture: the candidate goes, the new picture is typeset from before it', async () => {
    const parent = await openSession(await project('again'), { cacheDir: scratch });
    try {
      const p = openPicture(parent, 1);
      await p.drive();
      p.session.receive({ type: 'picture-text', id: 4, text: picture(PAPER, 1).text.replace('{\\lbl}', '{changed}') });
      await p.drive();
      const q = openPicture(parent, 3);
      await q.drive();
      p.session.receive({ type: 'picture-open', file: 'main.tex', version: 1, at: picture(PAPER, 3).from + 2 });
      await p.drive();
      const r = p.results().at(-1)!;
      expect(r.id).toBe(0);
      expect(r.outcome).toBe('ok');
      expect(r.box).toEqual(q.results().at(-1)!.box);
      expect(Buffer.from(r.capture!).equals(Buffer.from(q.results().at(-1)!.capture!))).toBe(true);
      expect(p.messages.filter((m) => m.type === 'picture-link').at(-1)).toMatchObject({ state: 'open', from: picture(PAPER, 3).from });
      // ids go on from the last
      p.session.receive({ type: 'picture-text', id: 2, text: 'stale' });
      await p.drive();
      expect(p.results().at(-1)).toBe(r);
      p.session.dispose();
      q.session.dispose();
    } finally {
      parent.session.dispose();
    }
  }, 300_000);

  it('a new picture: an empty place typeset with the candidate, its libraries loaded; filled by its Apply, the link is the picture', async () => {
    const parent = await openSession(await project('new'), { cacheDir: scratch });
    try {
      const messages: Array<SessionMessage | PictureResult | PictureLink> = [];
      const session = new PictureSession({ emit: (m) => void messages.push(m), cacheDir: scratch }, parent.session, { autoRun: false });
      // the main window's buffer at version 1 (an edit after the place)
      const more = PAPER.indexOf('More text.');
      parent.edit('main.tex', more, more + 4, 'Much');
      const at = PAPER.indexOf('Text between.');
      session.receive({ type: 'picture-open', file: 'main.tex', version: 1, from: at, to: at });
      const drive = async () => {
        for (let s = await session.step(); s.busy || s.wakeAt !== undefined; s = await session.step()) if (!s.busy) await new Promise((r) => setTimeout(r, 20));
      };
      await drive();
      expect(messages.filter((m) => m.type === 'picture')).toHaveLength(0);
      expect(messages.find((m) => m.type === 'picture-link')).toMatchObject({ state: 'open', from: at, to: at, text: '' });
      // arrows.meta and patterns: not in the paper's preamble
      const text = '\\begin{tikzpicture}\n  \\draw[-Stealth] (0,0) -- (2,1);\n  \\fill[pattern=dots] (0,0) rectangle (1,1);\n\\end{tikzpicture}';
      session.receive({ type: 'picture-text', id: 1, text });
      await drive();
      const r = messages.filter((m): m is PictureResult => m.type === 'picture').at(-1)!;
      expect(r.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
      expect(r.outcome).toBe('ok');
      expect(new TextDecoder().decode(r.capture!)).toMatch(/\nPAGE\n?$/);
      // the Apply: the picture in a figure, inserted exactly at the place
      const block = `\\begin{figure}[htbp]\n\t\\centering\n\t${text.replace(/\n/g, '\n\t')}\n\t\\caption{New}\n\\end{figure}\n`;
      parent.edit('main.tex', at, at, block);
      const l = messages.filter((m): m is PictureLink => m.type === 'picture-link').at(-1)!;
      expect(l.state).toBe('changed');
      expect(l.text).toBe(text.replace(/\n/g, '\n\t'));
      expect(parent.text('main.tex').slice(l.from, l.to)).toBe(l.text);
      session.dispose();
    } finally {
      parent.session.dispose();
    }
  }, 300_000);

  it('a new diagram in a paper without tikz-cd (plain, and with babel’s French and German): typeset with tikz-cd loaded at \\begin{document}; filled by its Apply in a display', async () => {
    const papers = {
      plain: '\\documentclass{article}\n\\begin{document}\nText before.\n\nText after.\n\\end{document}\n',
      french: '\\documentclass{article}\n\\usepackage[T1]{fontenc}\n\\usepackage[french]{babel}\n\\begin{document}\nAvant : oui ; non !\n\nAprès.\n\\end{document}\n',
      german: '\\documentclass{article}\n\\usepackage[ngerman]{babel}\n\\begin{document}\nDavor "a.\n\nDanach.\n\\end{document}\n',
    };
    const text = '\\begin{tikzcd}\n  A \\arrow[r, "f"] \\arrow[d, "g"\'] & B \\arrow[d, "h"] \\\\\n  C \\arrow[r, "k"\'] & D\n\\end{tikzcd}';
    for (const [name, paper] of Object.entries(papers)) {
      const parent = await openSession(await project(`cd-${name}`, paper), { cacheDir: scratch });
      try {
        const messages: Array<SessionMessage | PictureResult | PictureLink> = [];
        const session = new PictureSession({ emit: (m) => void messages.push(m), cacheDir: scratch }, parent.session, { autoRun: false });
        const at = paper.indexOf('\n\n') + 1;
        session.receive({ type: 'picture-open', file: 'main.tex', version: 1, from: at, to: at });
        const drive = async () => {
          for (let s = await session.step(); s.busy || s.wakeAt !== undefined; s = await session.step()) if (!s.busy) await new Promise((r) => setTimeout(r, 20));
        };
        await drive();
        session.receive({ type: 'picture-text', id: 1, text });
        await drive();
        const r = messages.filter((m): m is PictureResult => m.type === 'picture').at(-1)!;
        expect(r.diagnostics.filter((d) => d.severity === 'error'), name).toEqual([]);
        expect(r.outcome, name).toBe('ok');
        const cap = new TextDecoder().decode(r.capture!);
        // the grid, four cells, four arrows: tikz-cd read with its quotes as quotes
        expect(cap, name).toMatch(/\nG [^\n]*\|2 2 /);
        expect(cap.match(/\nC /g), name).toHaveLength(4);
        expect(cap.match(/\nA /g), name).toHaveLength(4);
        expect(cap, name).not.toMatch(/UNSUPPORTED/);
        if (name === 'plain') {
          // a pullback's corner: amssymb loaded with tikz-cd
          const pullback = '\\begin{tikzcd}\n  P \\arrow[r] \\arrow[d] \\arrow[dr, phantom, "\\lrcorner", very near start] & B \\arrow[d] \\\\\n  A \\arrow[r] & C\n\\end{tikzcd}';
          session.receive({ type: 'picture-text', id: 2, text: pullback });
          await drive();
          const p = messages.filter((m): m is PictureResult => m.type === 'picture').at(-1)!;
          expect(p.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
          expect(p.outcome).toBe('ok');
          expect(new TextDecoder().decode(p.capture!).match(/\nA /g)).toHaveLength(5);
          session.receive({ type: 'picture-text', id: 3, text });
          await drive();
        }
        // the Apply: in a display, exactly at the place; the link is the diagram
        const block = `\\[\n${text}\n\\]\n`;
        parent.edit('main.tex', at, at, block);
        const l = messages.filter((m): m is PictureLink => m.type === 'picture-link').at(-1)!;
        expect(l.state, name).toBe('changed');
        expect(l.text, name).toBe(text);
        session.dispose();
      } finally {
        parent.session.dispose();
      }
    }
  }, 600_000);

  it('three sessions at once on one paper, each an instance of its own; closing lets them go', async () => {
    const parent = await openSession(await project('three'), { cacheDir: scratch });
    try {
      const ps = [1, 2, 3].map((n) => openPicture(parent, n));
      // stepped in turn, as one thread runs them
      for (let busy = true; busy; ) {
        busy = false;
        for (const p of ps) if ((await p.session.step()).busy) busy = true;
      }
      for (const p of ps) await p.drive();
      const boxes = ps.map((p) => p.results().at(-1)!.box);
      for (const p of ps) expect(p.results().at(-1)!.outcome).toBe('ok');
      expect(new Set(boxes.map((b) => JSON.stringify(b))).size).toBe(3);
      const hosts = ps.map((p) => p.session.host!);
      expect(new Set(hosts).size).toBe(3);
      for (const p of ps) expect(p.session.memory().engine).toBeGreaterThan(0);
      for (const p of ps) p.session.dispose();
      for (const p of ps) expect(p.session.memory()).toEqual({ engine: 0, checkpoints: 0 });
      for (const h of hosts) {
        expect(h.status).toBe('none');
        expect(h.engine).toBeNull();
        expect(h.store.ids()).toHaveLength(0);
      }
      // the paper's session goes on as before
      expect(parent.session.host?.status).not.toBe('none');
    } finally {
      parent.session.dispose();
    }
  }, 300_000);
});
