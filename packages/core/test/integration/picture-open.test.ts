// Opening a picture session from its paper's checkpoint (core picture/fork.ts, docs/22 §8 "Stage
// 7, as built"), with pdfLaTeX, LuaLaTeX and XeLaTeX: the same capture, box and pixels as booting
// and typesetting the paper up to the picture (the session with `fork: false`), and as stage 2's
// job, whose first line defined \tfthis (`defineAtTop`); an edit after it restores the picture's own
// line checkpoint and gives what the booted session gives; the opening times both ways; each
// fallback taken when it should be (told to the debug log); a picture in another file; the paper
// parked at the cursor's checkpoints; a picture in an argument under an active colon; closing lets
// everything go and leaves the paper's store as it was.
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

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'tf-picture-open-'));
afterAll(() => fs.rmSync(scratch, { recursive: true, force: true }));
const engineDir = defaultResources().engineDir;
const haveXe = fs.existsSync(path.join(engineDir, 'tfxetex.wasm')) && enginePreviews(engineDir, 'xetex');

/** A made-up paper: a page of text before the pictures, the second on page 2, the third in a file of its own. */
const PAPER = String.raw`\documentclass{article}
\usepackage{tikz}
\usetikzlibrary{positioning}
\tikzset{box/.style={draw, fill=blue!10}}
\begin{document}
\section{One}\label{sec:one}
Some text before the pictures. \newcommand{\lbl}{A}
\begin{center}
\begin{tikzpicture}
  \node[box] (a) {\lbl};
  \node[box, right=of a] (b) {Section~\ref{sec:one}};
  \draw[->] (a) -- (b);
\end{tikzpicture}
\end{center}
Text between. \clearpage
More text on page 2, then \begin{tikzpicture}
  \draw[thick] (0,0) rectangle (2,1);
  \fill[red, opacity=0.5] (1,0.5) circle (0.4);
  \node[right] at (2,0.5) {$x^2$};
\end{tikzpicture} and after.
\input{fig}
\end{document}
`;
const FIG = String.raw`\begin{figure}[h]\centering
\begin{tikzpicture}
  \draw[blue, ->] (0,0) .. controls (1,1) and (2,-1) .. (3,0) node[above] {end};
\end{tikzpicture}
\caption{A curve.}
\end{figure}
`;

/** French: babel makes `:` active (pdfTeX), and the picture is read inside \resizebox's argument, its catcodes fixed there. */
const FRENCH = String.raw`\documentclass{article}
\usepackage[french]{babel}
\usepackage{tikz}
\usepackage{graphicx}
\begin{document}
Texte : avant ; la figure.\ifnum\catcode58=13 \else\errmessage{colon not active}\fi
\resizebox{0.5\linewidth}{!}{\begin{tikzpicture}
  \draw (0,0) -- (2,1) node[right] {a : b};
\end{tikzpicture}}
Après.
\end{document}
`;

interface Pic {
  session: PictureSession;
  messages: Array<SessionMessage | PictureResult | PictureLink>;
  shared: Map<number, PdfObject>;
  log: string[];
  drive(waits?: boolean): Promise<void>;
  results(): PictureResult[];
  pages(): Page[];
}

/** The n-th picture's range (from 1) in `text`. */
function picture(text: string, n: number): { from: number; to: number; text: string } {
  let at = -1;
  for (let k = 0; k < n; k++) at = text.indexOf('\\begin{tikzpicture}', at + 1);
  const to = text.indexOf('\\end{tikzpicture}', at) + '\\end{tikzpicture}'.length;
  return { from: at, to, text: text.slice(at, to) };
}

function openPicture(parent: Opened, file: string, text: string, n: number, o: PictureSessionOptions & { version?: number } = {}): Pic {
  const messages: Pic['messages'] = [];
  const shared = new Map<number, PdfObject>();
  const log: string[] = [];
  const session = new PictureSession(
    {
      emit: (m) => {
        messages.push(m);
        if (m.type === 'resources') for (const x of m.objects) shared.set(x.num, x);
      },
      cacheDir: scratch,
    },
    parent.session,
    { autoRun: false, log: (l) => log.push(l), ...o },
  );
  session.receive({ type: 'picture-open', file, version: o.version ?? 1, at: picture(text, n).from + 3 });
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
  return { session, messages, shared, log, drive, results, pages };
}

const render = (p: Pic): Uint8ClampedArray => pixmap(bundleDoc(p.pages().at(-1)!.output as PdfObjectsOutput, p.shared), 0);

async function project(name: string): Promise<string> {
  const dir = path.join(scratch, name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'main.tex'), PAPER);
  fs.writeFileSync(path.join(dir, 'fig.tex'), FIG);
  return dir;
}

/** Open, drive to the first result; ms from the open to it. */
async function opened(parent: Opened, file: string, text: string, n: number, o: PictureSessionOptions & { version?: number } = {}): Promise<{ p: Pic; ms: number; r: PictureResult }> {
  const t0 = performance.now();
  const p = openPicture(parent, file, text, n, o);
  await p.drive();
  const r = p.results().at(-1)!;
  return { p, ms: performance.now() - t0, r };
}

function sameResult(a: { p: Pic; r: PictureResult }, b: { p: Pic; r: PictureResult }): void {
  expect(a.r.outcome).toBe('ok');
  expect(b.r.outcome).toBe('ok');
  expect(Buffer.from(a.r.capture!).equals(Buffer.from(b.r.capture!))).toBe(true);
  expect(a.r.box).toEqual(b.r.box);
  expect(same(render(a.p), render(b.p))).toBe(true);
}

async function exact(engine: EngineName): Promise<void> {
  const parent = await openSession(await project(`exact-${engine}`), { cacheDir: scratch, engine });
  try {
    const store = parent.session.host!.store.ids();
    const times: string[] = [];
    for (const [file, text, n] of [['main.tex', PAPER, 1], ['main.tex', PAPER, 2], ['fig.tex', FIG, 1]] as const) {
      const fast = await opened(parent, file, text, n);
      const slow = await opened(parent, file, text, n, { fork: false });
      const top = await opened(parent, file, text, n, { defineAtTop: true });
      expect(fast.p.session.opening).toMatchObject({ from: 'paper' });
      expect(fast.p.log.join('\n')).toMatch(/opened from the paper's/);
      expect(slow.p.session.opening).toEqual({ from: 'boot', why: 'turned off' });
      expect(top.p.session.opening?.from).toBe('boot');
      expect(top.p.log.join('\n')).toMatch(/booted, not opened from the paper's checkpoint: the job's first line defines/);
      expect(fast.r.ms.from).not.toBe('boot');
      expect(slow.r.ms.from).toBe('none');
      sameResult(fast, slow);
      sameResult(fast, top);
      times.push(`${file} #${n}: from the paper ${fast.ms.toFixed(0)} ms (${fast.p.session.opening!.kind}, copied in ${fast.p.session.opening!.ms!.toFixed(1)} ms: ${JSON.stringify(fast.p.session.opening!.parts, (_, v) => (typeof v === 'number' ? Math.round(v * 10) / 10 : v))}), booted ${slow.ms.toFixed(0)} ms`);

      // An edit: from the picture's own line checkpoint, as in the booted session.
      const candidate = text.slice(picture(text, n).from, picture(text, n).to).replace('\\end{tikzpicture}', '\\draw[green] (0,0) circle (0.3);\n\\end{tikzpicture}');
      for (const x of [fast, slow]) {
        x.p.session.receive({ type: 'picture-text', id: 1, text: candidate });
        await x.p.drive();
        x.r = x.p.results().at(-1)!;
        expect(x.r.id).toBe(1);
        expect(x.r.ms.from).toBe('line');
      }
      sameResult(fast, slow);
      // Closing lets the instance and every checkpoint go.
      const m = fast.p.session.memory();
      expect(m.engine).toBeGreaterThan(0);
      expect(m.checkpoints).toBeGreaterThan(0);
      const h = fast.p.session.host!;
      for (const x of [fast, slow, top]) x.p.session.dispose();
      expect(fast.p.session.host).toBeNull();
      expect(fast.p.session.memory()).toEqual({ engine: 0, checkpoints: 0 });
      expect(h.engine).toBeNull();
      expect(h.store.ids()).toHaveLength(0);
    }
    console.log(`${engine}: ${times.join('; ')}`);
    // the paper's store is as it was: read, never changed
    expect(parent.session.host!.store.ids()).toEqual(store);
  } finally {
    parent.session.dispose();
  }
}

describe('picture session opened from the paper', () => {
  it('pdfLaTeX: the same capture, box and pixels as booting, and as the first line defining \\tfthis', async () => {
    await exact('pdflatex');
  }, 300_000);

  it('LuaLaTeX: the same', async () => {
    await lockLuaTests();
    try {
      await exact('lualatex');
    } finally {
      unlockLuaTests();
    }
  }, 600_000 + LUA_LOCK_WAIT_MS);

  it.skipIf(!haveXe)('XeLaTeX: the same', async () => {
    await exact('xelatex');
  }, 600_000);

  it('waits a moment for the paper to typeset a change, then boots; opens from it once it has', async () => {
    const parent = await openSession(await project('rest'), { cacheDir: scratch });
    try {
      const at = PAPER.indexOf('Text between.');
      parent.edit('main.tex', at, at, 'New words. ');
      const text = parent.text('main.tex');
      // The paper not stepped: after the wait (here none), booted.
      const a = await opened(parent, 'main.tex', text, 1, { forkWaitMs: 0 });
      expect(a.p.session.opening).toMatchObject({ from: 'boot', why: expect.stringMatching(/not at rest/) });
      expect(a.p.log.join('\n')).toMatch(/booted, not opened from the paper's checkpoint: the paper's session is not at rest/);
      await parent.quiet();
      const b = await opened(parent, 'main.tex', text, 1);
      expect(b.p.session.opening?.from).toBe('paper');
      sameResult(a, b);
      // A change typed just before the opening, the paper typesetting it meanwhile: from the paper, after it.
      const at2 = text.indexOf('More text');
      parent.edit('main.tex', at2, at2, 'Yet more. ');
      const c = openPicture(parent, 'main.tex', parent.text('main.tex'), 1, { version: 2 });
      await Promise.all([parent.quiet(), c.drive()]);
      expect(c.session.opening?.from).toBe('paper');
      expect(c.results().at(-1)!.outcome).toBe('ok');
      for (const x of [a.p, b.p, c]) x.session.dispose();
    } finally {
      parent.session.dispose();
    }
  }, 300_000);

  it('a change before the checkpoint it opened from: opened from the paper again after the pause, or booted while the paper typesets', async () => {
    const parent = await openSession(await project('again'), { cacheDir: scratch });
    try {
      // A change after the pictures first, so that the file has a version the picture is opened at (1).
      const end = PAPER.indexOf('\\end{document}');
      parent.edit('main.tex', end, end, ' ');
      await parent.quiet();
      const p = openPicture(parent, 'main.tex', parent.text('main.tex'), 1, { pauseMs: 100 });
      await p.drive();
      expect(p.session.opening?.from).toBe('paper');
      const first = p.session.host;
      // The box's style, in the preamble: before every checkpoint the session holds.
      let at = parent.text('main.tex').indexOf('blue!10');
      parent.edit('main.tex', at, at + 4, 'red');
      await parent.quiet();
      await p.drive();
      expect(p.session.host === first).toBe(false);
      expect(p.session.opening?.from).toBe('paper');
      const r = { p, r: p.results().at(-1)! };
      expect(r.r.id).toBe(0);
      const q = await opened(parent, 'main.tex', parent.text('main.tex'), 1, { fork: false, version: 2 });
      sameResult(r, q);
      q.p.session.dispose();
      // Again, the paper not stepped meanwhile: booted after the wait for it (300 ms).
      at = parent.text('main.tex').indexOf('red!10');
      parent.edit('main.tex', at, at + 3, 'green');
      await p.drive();
      expect(p.session.opening).toMatchObject({ from: 'boot', why: expect.stringMatching(/not at rest/) });
      expect(p.results().at(-1)!.outcome).toBe('ok');
      p.session.dispose();
    } finally {
      parent.session.dispose();
    }
  }, 300_000);

  it('a label the paper injected rather than typeset again: a clean checkpoint before it, and the same picture', async () => {
    const parent = await openSession(await project('aux'), { cacheDir: scratch });
    try {
      // A section before: sec:one becomes 2, which the first picture shows.
      const at = PAPER.indexOf('\\section{One}');
      parent.edit('main.tex', at, at, '\\section{Zero} ');
      await parent.quiet();
      const ph = parent.session.host!;
      const cps = parent.session.conductor!.checkpoints;
      const unclean = cps.filter((c) => !ph.clean(c));
      console.log(`aux: the paper's checkpoints ${cps.map((c) => `${c.kind}${ph.clean(c) ? '' : '*'}`).join(' ')} (* not clean)`);
      expect(unclean.length).toBeGreaterThan(0);
      const text = parent.text('main.tex');
      const a = await opened(parent, 'main.tex', text, 1);
      expect(a.p.session.opening?.from).toBe('paper');
      const from = cps.find((c) => c.clock === a.p.session.opening!.clock && c.kind === a.p.session.opening!.kind)!;
      expect(ph.clean(from)).toBe(true);
      const b = await opened(parent, 'main.tex', text, 1, { fork: false });
      sameResult(a, b);
      a.p.session.dispose();
      b.p.session.dispose();
    } finally {
      parent.session.dispose();
    }
  }, 300_000);

  it('the cursor in the picture, as when Edit Picture is chosen: from the checkpoint the paper prepared just before it', async () => {
    const parent = await openSession(await project('cursor'), { cacheDir: scratch });
    try {
      // The paper repositions for the cursor and parks there (docs/07 §3): its run is not finished.
      parent.view('main.tex', picture(PAPER, 2).from + 3, false);
      await parent.quiet();
      expect(parent.session.host!.status).toBe('ready');
      expect(parent.session.conductor!.persistable).toBe(false);
      const a = await opened(parent, 'main.tex', PAPER, 2);
      expect(a.p.session.opening).toMatchObject({ from: 'paper', kind: 'line' });
      const b = await opened(parent, 'main.tex', PAPER, 2, { fork: false });
      sameResult(a, b);
      console.log(`cursor: from the paper's line checkpoint ${a.ms.toFixed(0)} ms (copied in ${a.p.session.opening!.ms!.toFixed(1)}), booted ${b.ms.toFixed(0)} ms`);
      a.p.session.dispose();
      b.p.session.dispose();
    } finally {
      parent.session.dispose();
    }
  }, 300_000);

  it('a picture inside an argument, under an active colon (babel French): the same as stage 2, whose first line defined \\tfthis', async () => {
    const dir = path.join(scratch, 'french');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'main.tex'), FRENCH);
    const parent = await openSession(dir, { cacheDir: scratch });
    try {
      const end = Buffer.byteLength(FRENCH) - 1;
      parent.edit('main.tex', end, end, '\n');
      await parent.quiet();
      expect(parent.client.diagnostics).toEqual([]);
      const text = parent.text('main.tex');
      const a = await opened(parent, 'main.tex', text, 1);
      const b = await opened(parent, 'main.tex', text, 1, { defineAtTop: true });
      expect(a.p.session.opening?.from).toBe('paper');
      expect(new TextDecoder().decode(a.r.capture!)).not.toMatch(/UNSUPPORTED/);
      sameResult(a, b);
      a.p.session.dispose();
      b.p.session.dispose();
    } finally {
      parent.session.dispose();
    }
  }, 300_000);
});
