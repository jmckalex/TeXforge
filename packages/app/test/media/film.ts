/**
 * The film for the web page: someone typing in the real application, at a human pace, while the
 * page follows. Hidden window, 1440×900 CSS pixels at a device scale factor of 2.
 *
 *   node packages/app/test/media/film.ts <work-dir> [--no-capture]
 *
 * Frames come from Chromium's own screencast (CDP Page.startScreencast): a frame is sent when the
 * window's compositor produces one, with the time it was produced (metadata.timestamp). They are
 * written as they arrive to <work-dir>/film/NNNNN.jpg, with frames.json listing each file and its
 * timestamp, so that the film can be assembled in real time from those times, neither sped up nor
 * slowed down.
 *
 * The script also records, for every key it types, the keydown time and the time the preview
 * presented the next new page bitmap (the viewer's own metrics), so that the latency seen in the
 * film can be compared with a run without the screencast (--no-capture).
 *
 * What is shown: the preview at Fit Width with the top of page 2, then zoomed in on the
 * introduction's second paragraph (FILM_ZOOM_IN steps), so that the typesetting can be read while
 * words are typed into its first sentence; then a new paragraph after it and a displayed equation
 * in two lines, the Schrödinger equation for charged particles in an electromagnetic field. The
 * align environment and the two fractions come from the editor's own commands by their keys
 * (Align, Fraction), \mathbf from the completion list (Ctrl-Space), \partial is pasted (⌘V, the
 * system clipboard); the rest is typed key by key. In the sentence before the equation and in a
 * new paragraph after it, an inline TikZ node (`remember picture`) with its formula typed into
 * it, and then an arrow from the first to the second in an overlay picture: TikZ's code is
 * pasted, the formulas typed. The copy of the article loads amsmath and tikz. Follow is off, so
 * the view stays where the script put it. The clipboard's earlier contents are put back at the
 * end.
 *
 * Environment, for trying layouts: FILM_PROBE=1 (stop before typing, after probe-wide.png and
 * probe-zoomed.png), FILM_FAST=1 (type without pauses: a dry run of what the editor ends up
 * holding, written to editor.txt), FILM_SCROLL (preview at Fit Width, CSS px), FILM_ESCROLL
 * (editor, CSS px), FILM_ZOOM_IN (steps), FILM_DX and FILM_DY (preview after zooming, CSS px),
 * FILM_WRAP (default fill).
 */

import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { MediaApp, REPO, sleep } from './lib.ts';

/** Electron's clipboard in the main process, as this version has it: the web's asynchronous one. */
type ElectronClipboard = {
  readText(): Promise<string>;
  writeText(t: string): Promise<void>;
  read(): Promise<unknown[]>;
  write(items: unknown[]): Promise<void>;
};

const work = path.resolve(process.argv[2] ?? '');
if (!process.argv[2]) throw new Error('usage: film.ts <work-dir> [--no-capture]');
const capture = !process.argv.includes('--no-capture');
const userData = path.join(work, 'user-data');
const filmDir = path.join(work, capture ? 'film' : 'film-nocapture');
await rm(filmDir, { recursive: true, force: true });
await mkdir(filmDir, { recursive: true });

const dir = path.join(work, 'projects', 'article');
await rm(dir, { recursive: true, force: true });
await cp(path.join(REPO, 'corpus/article'), dir, { recursive: true });
await rm(path.join(dir, 'manifest.json'), { force: true });
{
  const main = path.join(dir, 'main.tex');
  const text = await readFile(main, 'utf8');
  await writeFile(main, text.replace('\\documentclass[11pt]{article}\n', '\\documentclass[11pt]{article}\n\\usepackage{amsmath}\n\\usepackage{tikz}\n'));
}

// A seeded pseudo-random pace: 90–230 ms between characters, longer after a space or a full
// stop, and now and then a short pause, as a person types.
let seed = 7;
const rand = (): number => {
  seed = (seed * 1103515245 + 12345) % 2147483648;
  return seed / 2147483648;
};
const fast = !!process.env.FILM_FAST;
const gapAfter = (ch: string): number => {
  if (fast) return 4;
  let ms = 80 + rand() * 110;
  if (ch === ' ') ms += rand() * 60;
  if (ch === ',' || ch === '.') ms += 150 + rand() * 200;
  if (rand() < 0.04) ms += 300 + rand() * 300;
  return ms;
};

const m = await MediaApp.launch({
  userData,
  settings: {
    // wrapChoice: hard wrap chosen already, so that its first-use question does not come up
    editor: { autosave: 'off', wrap: { mode: process.env.FILM_WRAP ?? 'fill', column: 78 }, wrapChoice: 'hard', fontSize: 13 },
    ui: { sidebar: false, sidebarTab: 'files', split: 0.5, swapped: false, previewTheme: 'paper', theme: 'light' },
  },
});
const p = m.page;
// What is pasted goes through the system clipboard (Electron's, in the main process), as ⌘V
// takes it; what was there before is put back at the end, unless something else has been
// copied meanwhile.
await m.app.evaluate(async (electron) => {
  const clipboard = electron.clipboard as unknown as ElectronClipboard;
  const g = globalThis as unknown as { __heldClipboard?: { items: unknown[] | null; text: string } };
  g.__heldClipboard = { items: await clipboard.read().catch(() => null), text: await clipboard.readText().catch(() => '') };
});
let lastPasted: string | null = null;
const restoreClipboard = async (): Promise<void> => {
  if (lastPasted === null) return;
  await m.app
    .evaluate(async (electron, last) => {
      const clipboard = electron.clipboard as unknown as ElectronClipboard;
      const h = (globalThis as unknown as { __heldClipboard?: { items: unknown[] | null; text: string } }).__heldClipboard;
      if (!h || (await clipboard.readText()) !== last) return;
      if (h.items) {
        try {
          await clipboard.write(h.items);
          return;
        } catch {
          // as text, below
        }
      }
      await clipboard.writeText(h.text);
    }, lastPasted)
    .catch(() => undefined);
};
const frames: Array<{ file: string; t: number }> = [];
/** When each part began (ms), and how each editor command was reached (its key, or its menu item). */
const marks: Record<string, number> = {};
const via: Record<string, string> = {};
/** How many rows down each completed command was in its list. */
const picks: Record<string, number> = {};
/** What was pasted, in order. */
const pasted: string[] = [];
let writing = Promise.resolve();
try {
  await m.openFolder(dir);
  await m.settled('first typeset');
  // The preview: Follow off, at Fit Width, the top of page 2 in view.
  const follow = await p.getByRole('button', { name: 'Follow', exact: true }).getAttribute('aria-pressed');
  if (follow === 'true' && !process.env.FILM_FOLLOW) await m.menu('toggle-follow');
  await m.menu('zoom-fit-width');
  await sleep(500);
  const box = (await p.getByTestId('preview-pane').boundingBox())!;
  await p.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await p.mouse.wheel(0, Number(process.env.FILM_SCROLL ?? 930));
  await sleep(800);
  // The editor: lines from the abstract to section 2 in view; the cursor at the end of the
  // introduction's first paragraph.
  const ebox = (await p.getByTestId('editor-pane').boundingBox())!;
  await p.mouse.move(ebox.x + ebox.width / 2, ebox.y + ebox.height / 2);
  await p.mouse.wheel(0, Number(process.env.FILM_ESCROLL ?? 360));
  await sleep(300);
  await m.cursorAfter('For most of the history of printing');
  // the mouse out of the way, over the grey margin beside the pages
  await p.mouse.move(box.x + box.width - 20, box.y + box.height / 2);
  await p.evaluate(() => {
    const w = window as unknown as { __keys: Array<{ at: number; key: string }>; __allMetrics: unknown[] };
    w.__keys = [];
    document.addEventListener('keydown', (e) => w.__keys.push({ at: performance.timeOrigin + e.timeStamp, key: e.key }), true);
    const host = [...document.querySelectorAll('*')].find((e) => (e as unknown as { texforgeViewer?: unknown }).texforgeViewer) as unknown as { texforgeViewer: { metrics: unknown[] } };
    const all: unknown[] = [];
    w.__allMetrics = all;
    const push = host.texforgeViewer.metrics.push.bind(host.texforgeViewer.metrics);
    host.texforgeViewer.metrics.push = (...xs: unknown[]) => {
      all.push(...xs);
      return push(...xs);
    };
  });
  await m.settled('ready');
  await sleep(800);
  await p.screenshot({ path: path.join(filmDir, 'first.png') });
  if (process.env.FILM_PROBE) await p.screenshot({ path: path.join(filmDir, 'probe-wide.png') });

  const cdp = await m.app.context().newCDPSession(p);
  let n = 0;
  if (capture) {
    cdp.on('Page.screencastFrame', (f: { data: string; sessionId: number; metadata: { timestamp?: number } }) => {
      void cdp.send('Page.screencastFrameAck', { sessionId: f.sessionId }).catch(() => undefined);
      const file = `${String(n++).padStart(5, '0')}.jpg`;
      frames.push({ file, t: f.metadata.timestamp ?? Date.now() / 1000 });
      const bytes = Buffer.from(f.data, 'base64');
      writing = writing.then(() => writeFile(path.join(filmDir, file), bytes));
    });
    await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 92, maxWidth: 1440, maxHeight: 900, everyNthFrame: 1 });
  }
  const t0 = Date.now() / 1000;
  await sleep(2000);

  const type = async (text: string): Promise<void> => {
    for (const ch of text) {
      if (ch === '\n') await p.keyboard.press('Enter');
      else if (ch === ' ') await p.keyboard.press('Space');
      else await p.keyboard.type(ch);
      await sleep(gapAfter(ch));
    }
  };
  // 1. Zoom in on the paragraph, a step at a time, then bring it into the middle of the pane.
  for (let i = 0; i < Number(process.env.FILM_ZOOM_IN ?? 3); i++) {
    await m.menu('zoom-in');
    await sleep(fast ? 50 : 420);
  }
  {
    const dx = Number(process.env.FILM_DX ?? 0);
    const dy = Number(process.env.FILM_DY ?? 0);
    await p.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    for (let i = 1; i <= 8; i++) {
      await p.mouse.wheel(dx / 8, dy / 8);
      await sleep(fast ? 5 : 40);
    }
    await p.mouse.move(box.x + box.width - 20, box.y + box.height - 20);
  }
  await sleep(fast ? 300 : 1200);
  if (process.env.FILM_PROBE) {
    await p.screenshot({ path: path.join(filmDir, 'probe-zoomed.png') });
    if (capture) await cdp.send('Page.stopScreencast');
    await m.close();
    process.exit(0);
  }
  // 2. Words in the middle of the paragraph's first sentence: every line after them is broken
  // again at every key.
  marks.paragraph = Date.now();
  await type(', from Gutenberg to the Linotype,');
  await sleep(fast ? 300 : 1500);
  // 3. A new paragraph after it, and a displayed equation.
  const text = (): Promise<string> =>
    p.getByTestId('editor-text').evaluate((el) => (el as unknown as { texforgeEditor: { text(): string } }).texforgeEditor.text());
  const key = async (k: string): Promise<void> => {
    await p.keyboard.press(k);
    await sleep(gapAfter('x'));
  };
  /** One of the editor's commands by its key; by its menu item if the hidden window does not take the key. */
  const command = async (keys: string, id: string): Promise<void> => {
    const before = await text();
    await p.keyboard.press(keys);
    await sleep(40);
    if ((await text()) === before) {
      via[id] = 'menu';
      // the registry's commands are in the menu as cmd:<id>
      await m.menu(`cmd:${id}`);
    } else via[id] = 'key';
    await sleep(gapAfter('x'));
  };
  /**
   * Text pasted as plain text: put on the system clipboard (Electron's, nothing but text/plain,
   * so that pasting formatted text as LaTeX has nothing to convert), then ⌘V; Edit → Paste if
   * the hidden window does not take the key. A pause before it, as a person reaching for it.
   */
  const paste = async (t: string): Promise<void> => {
    await sleep(fast ? 50 : 500);
    // writeText leaves nothing on the clipboard but the text
    await m.app.evaluate((electron, s) => (electron.clipboard as unknown as ElectronClipboard).writeText(s), t);
    lastPasted = t;
    const before = await text();
    await p.keyboard.press('Meta+v');
    await sleep(40);
    if ((await text()) === before) {
      via.paste = 'menu';
      await m.menu('paste');
    } else via.paste ??= 'key';
    await sleep(40);
    const after = await text();
    if (after.length - before.length !== t.length) console.log(`paste: ${after.length - before.length} characters for ${t.length}: ${t}`);
    pasted.push(t);
    await sleep(fast ? 50 : 500);
  };
  /** A fraction: the Fraction command, the numerator, Tab, the denominator, and a step out of it. */
  const frac = async (num: string, den: string): Promise<void> => {
    await command('Control+Meta+Slash', 'insert.fraction');
    await type(num);
    await key('Tab');
    await type(den);
    await key('ArrowRight');
  };
  /** A command by completion: its first letters, Ctrl-Space, down to its row, Return. */
  const complete = async (prefix: string, label: string): Promise<void> => {
    await type(prefix);
    await p.keyboard.press('Control+Space');
    const list = p.locator('.cm-tooltip-autocomplete');
    await list.waitFor({ state: 'visible', timeout: 5000 });
    const rows = await list.locator('li').allTextContents();
    const at = rows.findIndex((r) => r.startsWith(label) && !/[a-zA-Z]/.test(r.charAt(label.length)));
    if (at < 0) throw new Error(`completion: no ${label} among ${rows.slice(0, 20).join(' ')}`);
    picks[label] = at;
    await sleep(fast ? 140 : 260); // the list takes no key in its first 75 ms
    for (let i = 0; i < at; i++) {
      await p.keyboard.press('ArrowDown');
      await sleep(fast ? 30 : 120);
    }
    await p.keyboard.press('Enter');
    await sleep(gapAfter('x'));
  };
  /** A bold letter: \mathb, the completion's \mathbf (which brings both braces), the letter, a step out. */
  const bold = async (letter: string): Promise<void> => {
    await complete('\\mathb', '\\mathbf');
    await type(letter);
    await key('ArrowRight');
  };
  /** Escape, if the completion list is open, so that the next arrow key or Return is the editor's. */
  const closeList = async (): Promise<void> => {
    if (await p.locator('.cm-tooltip-autocomplete').isVisible()) await key('Escape');
  };
  /** `n` presses of `k`. */
  const keys = async (k: string, n: number): Promise<void> => {
    for (let i = 0; i < n; i++) await key(k);
  };
  // TikZ: what would pass through states TeX cannot set if typed (a bracket or brace not yet
  // closed, half an option name, a path without its end) is pasted whole, and what TeX can set at
  // every key, the mathematics in each node, is typed. A node is pasted with its formula empty
  // and the cursor is taken into it. Each node's formula is pasted as `$ $` and its space taken
  // out at the end: a backslash is never typed just before a `$` (`\$` is a dollar sign, and the
  // formula would not end), and the editor closes a brace typed before a space but not one before
  // a `$`. In the second node the bars come first and \psi between them, and the square's braces
  // before the `^`, so that a `^` is never last in the formula.
  const nodeA = '\\tikz[remember picture, baseline=(a.base)] \\node[circle, draw=blue!60!black, fill=blue!10, inner sep=1pt] (a) {$ $};';
  const nodeB = '\\tikz[remember picture, baseline=(b.base)] \\node[rounded corners, draw=orange!70!black, fill=orange!15, inner sep=2pt] (b) {$ $};';
  await m.cursorAfter('added since.');
  await sleep(fast ? 100 : 700);
  marks.sentence = Date.now();
  await type('\n\nThe Schrödinger equation for the wave function ');
  marks.nodeA = Date.now();
  await paste(nodeA);
  await keys('ArrowLeft', 4); // between `$` and the space
  await type('\\psi');
  await key('Delete'); // the space
  await keys('ArrowRight', 3); // past `$};`
  await type(' of charged particles in an electromagnetic field:');
  await sleep(fast ? 100 : 700);
  marks.equation = Date.now();
  // \begin{align}, a line "left &= right" with the cursor on its left, \end{align}
  await command('Control+Meta+a', 'insert.align');
  await sleep(fast ? 100 : 800);
  // What is typed, and how, was chosen so that TeX can set every state on the way (each state
  // was tried with pdfLaTeX first; scratch model, not in the repository): no command is begun
  // just inside a closing brace (a lone backslash there hides the brace, and TeX gives the whole
  // equation up); \mathbf comes from the completion list with both its braces; the two bars of
  // the distance are typed before what goes between them; and a new line is put before a
  // character already typed, so that no line of the environment is ever blank. \partial is
  // pasted, not typed: typed, it is \par and then \part on the way, and for a key the page shows
  // what a sectioning command makes of the rest (right, but it looks like a fault).
  /** A new line before `ch`: the character, a step back, Return, a step forward. */
  const breakBefore = async (ch: string): Promise<void> => {
    await type(ch);
    await key('ArrowLeft');
    await key('Enter');
    await key('ArrowRight');
  };
  await type('i\\hbar');
  await paste('\\partial');
  await type('_t\\psi');
  // to the end of the line, after "&= " (End scrolls, as on a Mac)
  await key('Meta+ArrowRight');
  await type('\\sum_{k=1}^{N} ');
  await frac('1', '2m_k');
  await breakBefore('(');
  await type('-i\\hbar\\nabla_k - q_k');
  await bold('A');
  await type('(');
  await bold('r');
  await type('_k,t))^2\\psi \\notag \\\\');
  await breakBefore('&');
  await type('\\quad + \\sum_{k=1}^{N} q_k\\phi(');
  await bold('r');
  await type('_k,t)\\psi');
  await breakBefore('+');
  await type(' \\sum_{j<k} ');
  await command('Control+Meta+Slash', 'insert.fraction');
  await type('q_j q_k');
  await key('Tab');
  await type('4||');
  await key('ArrowLeft');
  await key('ArrowLeft');
  await type('\\pi\\epsilon_0');
  await key('ArrowRight');
  await bold('r');
  await type('_j-');
  await bold('r');
  await type('_k');
  await key('ArrowRight');
  await key('ArrowRight');
  await type('\\psi');
  marks.equationTyped = Date.now();
  // 4. A paragraph after the equation with the second node, then the arrow from the first node
  // to the second. `remember picture` places it from where each picture was on the page in the
  // previous pass (\pgfsyspdfmark lines in the .aux): a picture that was not there yet is taken
  // to be at the page's corner, so an arrow pasted whole would be drawn, for one pass, from
  // somewhere else. So the overlay picture is pasted empty first, the passes that follow put its
  // place in the .aux (no key until the page is settled), and the arrow is pasted into it.
  await closeList();
  await key('ArrowDown'); // to \end{align}
  await key('Meta+ArrowRight');
  await sleep(fast ? 100 : 700);
  marks.after = Date.now();
  await type("\n\nThe joint probability density of the particles' positions is ");
  marks.nodeB = Date.now();
  await paste(nodeB);
  await keys('ArrowLeft', 4); // between `$` and the space
  await type('||');
  await key('ArrowLeft');
  await type('\\psi');
  await key('ArrowRight');
  await type('{'); // and its partner
  await key('ArrowLeft');
  await type('^');
  await key('ArrowRight');
  await type('2');
  await key('ArrowRight');
  await key('Delete'); // the space
  await keys('ArrowRight', 3); // past `$};`
  await type('.');
  await closeList();
  await key('Enter');
  marks.arrow = Date.now();
  await paste('\\tikz[remember picture, overlay]{}');
  await m.settled('the overlay picture in the .aux', 30_000);
  await sleep(fast ? 100 : 900);
  await key('ArrowLeft'); // between the braces
  await paste('\\draw[->, >=stealth, thick, black!70] (a) to[bend left=50] (b);');
  marks.typed = Date.now();
  await m.settled('after the arrow', 30_000);
  await sleep(fast ? 500 : 3000);
  if (fast) await writeFile(path.join(filmDir, 'editor.txt'), await p.getByTestId('editor-text').evaluate((el) => (el as unknown as { texforgeEditor: { text(): string } }).texforgeEditor.text()));
  const t1 = Date.now() / 1000;
  if (capture) await cdp.send('Page.stopScreencast');
  await writing;
  await p.screenshot({ path: path.join(filmDir, 'last.png') });

  const timing = await p.evaluate(() => {
    const w = window as unknown as { __keys: Array<{ at: number; key: string }>; __allMetrics: Array<{ arrivedAt: number; frameAt?: number; swappedAt?: number; index?: number }> };
    return { keys: w.__keys, metrics: w.__allMetrics.map((x) => ({ arrivedAt: x.arrivedAt, frameAt: x.frameAt, swappedAt: x.swappedAt, index: x.index })) };
  });
  // For each key that is not a space (a space typed at the end of a line changes nothing TeX
  // prints, so no page follows it): the first page that arrived after it and the frame that
  // presented it.
  const lat: number[] = [];
  for (const k of timing.keys) {
    if (k.key === ' ') continue;
    const next = timing.metrics.find((x) => x.arrivedAt > k.at && x.frameAt !== undefined);
    if (next && next.frameAt! - k.at < 1000) lat.push(next.frameAt! - k.at);
  }
  lat.sort((a, b) => a - b);
  const pct = (q: number): number => Math.round((lat[Math.min(lat.length - 1, Math.ceil(q * lat.length) - 1)] ?? NaN) * 10) / 10;
  // The page's figures: the words typed into the paragraph (every key but a space), and the keys
  // of the equation that change the page (a page arrives before the next key).
  const part = (from: number, to: number, changing: boolean): { n: number; p50: number; p95: number } => {
    const ks = timing.keys.filter((k) => k.at >= from && k.at < to);
    const xs: number[] = [];
    ks.forEach((k, i) => {
      if (k.key === ' ') return;
      const next = timing.metrics.find((x) => x.arrivedAt > k.at && x.frameAt !== undefined);
      if (!next || next.frameAt! - k.at >= 1000) return;
      if (changing && ks[i + 1] && next.arrivedAt > ks[i + 1]!.at) return;
      xs.push(next.frameAt! - k.at);
    });
    xs.sort((x, y) => x - y);
    const q = (f: number): number => Math.round((xs[Math.min(xs.length - 1, Math.ceil(f * xs.length) - 1)] ?? NaN) * 10) / 10;
    return { n: xs.length, p50: q(0.5), p95: q(0.95) };
  };
  const prose = part(marks.paragraph!, marks.sentence!, false);
  const equation = part(marks.equation!, marks.equationTyped!, true);
  const summary = { capture, keys: timing.keys.length, measured: lat.length, p50: pct(0.5), p95: pct(0.95), worst: Math.round((lat.at(-1) ?? NaN) * 10) / 10, prose, equation, wallSeconds: Math.round((t1 - t0) * 10) / 10, frames: frames.length };
  console.log(JSON.stringify(summary));
  await writeFile(path.join(filmDir, 'frames.json'), JSON.stringify({ start: t0, end: t1, frames, summary, timing, marks, via, picks }));
} finally {
  await restoreClipboard();
  await m.close();
}
