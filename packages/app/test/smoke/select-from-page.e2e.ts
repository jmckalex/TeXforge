/**
 * Command (Control off the Mac) and drag on the typeset page selects the same words in the editor
 * (help 07-preview, "Page to source, and back"; docs/08 §6), in the real app, headless, with real
 * typesetting and real mouse events:
 *
 *   a word, half a word, three lines, backwards; the editor unchanged until the release, then with
 *   the keyboard; from inside a citation, begun on its link, to the end of a sentence; over a page
 *   break, the page scrolling; Escape; a file that was not open, with Follow Cursor on; a drag
 *   without the modifier; a click with it, as before; a text edited and not typeset again yet; a
 *   zoomed page; a drag that begins in the reference list, which does what a click there does.
 *
 *   npm run e2e:select -w @texforge/app
 */

import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';

import type { Page } from 'playwright-core';
import { App, sleep, waitUntil } from './harness.ts';

const MODIFIER = process.platform === 'darwin' ? 'Meta' : 'Control';

const INTRO = 'Ovens are the first tool of the trade for most young bakers, and a scale is the second.\n';

const WALK = [
  'This long paragraph goes over a page break, so that a drag across it has to scroll the preview.',
  'The morning brings headlines at breakfast, when somebody reads them out while the kettle boils.',
  'At noon a friend forwards a story, and it travels further than anyone had expected it would go.',
  'In the afternoon a teacher asks where it came from, which is a question worth keeping in mind.',
  'By evening the family argues about it over dinner, and each of them remembers another version.',
  'At night the youngest one looks it up again, alone, and finds that the picture was far older.',
  'Weeks later nobody remembers the story itself, only that somebody at the table had been wrong.',
  'Months later the same picture returns with a new caption, and the whole walk begins once more.',
].join(' ');

const MAIN = String.raw`\documentclass{article}
\usepackage[round]{natbib}
\usepackage{hyperref}
\usepackage{pdflscape}
\usepackage{multicol}
\newenvironment{finding}{\textbf{Key finding:} }{}
\begin{document}

\section{Introduction}
\input{sections/intro}

Village apprentices learn their craft from their aunts and their uncles \citep{kim2019}. The rise was
small, \textit{M} = 3.42, $p < .001$, in the \textit{Journal of Rye Bread} published last year.
They told us that a feel for dough grows at home, long before anyone teaches it at school.\footnote{The flour came from two kinds of grain.}

\vspace{0.7\textheight}

${WALK}

\begin{finding}
Crust was darker among loaves than among rolls.
\end{finding}

\bibliographystyle{plainnat}
\bibliography{refs}
\begin{landscape}
The wide page is turned on its side, and its words run along it like any others.
\end{landscape}
\begin{multicols}{2}
Two columns share this paragraph, so a reader goes down the left one before the right one.
The miller counts the sacks of rye in the morning, weighs the wheat at noon, and writes both
in a blue ledger by the door. In the evening the baker reads it, sets the dough to rise
overnight, and leaves a note about the salt for whoever comes first.
\end{multicols}
\end{document}
`;

const BIB = `@article{kim2019,
  author = {Kim, Jisu},
  title = {Kitchen talk and the habits of reading},
  journal = {Journal of Examples},
  year = {2019},
  volume = {3},
  pages = {1--12},
}
`;

let tmp = '';
let project = '';
let a: App | null = null;
let p: Page;

const compose = (body: string): ((...x: unknown[]) => unknown) => new Function('el', 'x', body) as (...x: unknown[]) => unknown;
const viewer = <T>(body: string, arg?: unknown): Promise<T> =>
  p.getByTestId('viewer').evaluate(compose(`const v = el.texforgeViewer; return (async () => { ${body} })();`) as (el: Element, x: unknown) => T, arg) as Promise<T>;
interface Probe {
  file(): string | null;
  text(): string;
  select(anchor: number, head?: number): void;
  selection(): { anchor: number; head: number };
  tabs(): string[];
}
const editor = <T>(fn: (ed: Probe, x: never) => T, arg?: unknown): Promise<T> =>
  p.getByTestId('editor-text').evaluate(compose(`return (${fn.toString()})(el.texforgeEditor, x);`) as (el: Element, x: unknown) => T, arg) as Promise<T>;

// ---------------------------------------------------------------- places on the page

/** A character of a page's text. */
interface Spot {
  page: number;
  line: number;
  char: number;
}

const pageLines = (i: number): Promise<string[]> => viewer<string[]>('return ((await v.controller.textOf(x)) ?? []).map((l) => l.text);', i);

/** Where `what` is in the pages' text (the `nth` time, from 0): its first and last characters. */
async function find(what: string, nth = 0): Promise<[Spot, Spot]> {
  const count = await viewer<number>('return v.controller.model.count;');
  let seen = 0;
  for (let page = 0; page < count; page++) {
    const lines = await pageLines(page);
    for (let line = 0; line < lines.length; line++) {
      for (let at = lines[line]!.indexOf(what); at >= 0; at = lines[line]!.indexOf(what, at + 1)) {
        if (seen++ === nth) return [{ page, line, char: at }, { page, line, char: at + what.length - 1 }];
      }
    }
  }
  throw new Error(`“${what}” is not on the pages`);
}

/** The point of the window `across` (0 to 1) a character. */
const point = (s: Spot, across: number): Promise<{ x: number; y: number }> =>
  viewer(
    `const l = (await v.controller.textOf(x.page))[x.line]; const q = l.quads; const o = 8 * x.char;
     const left = Math.min(q[o], q[o + 4]), right = Math.max(q[o + 2], q[o + 6]), top = Math.min(q[o + 1], q[o + 3]), bottom = Math.max(q[o + 5], q[o + 7]);
     const b = v.controller.layout.box(x.page), z = v.controller.layout.zoom, r = v.view.content.getBoundingClientRect();
     return { x: r.left + b.x + (left + (right - left) * x.across) * z, y: r.top + b.y + ((top + bottom) / 2) * z };`,
    { ...s, across },
  );

/**
 * Scrolls the preview so that a character is near the top of the pane, and waits until it stays
 * there (the preview may still be following the cursor, which would move the page under the press).
 */
async function show(s: Spot, above = 120): Promise<void> {
  await waitUntil(
    'the page in place',
    async () => {
      const set = await viewer<number>(
        `const l = (await v.controller.textOf(x.page))[x.line]; const z = v.controller.layout.zoom;
         v.view.scroller.scrollTop = Math.max(0, v.controller.layout.box(x.page).y + l.quads[8 * x.char + 1] * z - x.above);
         return v.view.scroller.scrollTop;`,
        { ...s, above },
      );
      await still();
      return (await scrollTop()) === set;
    },
    30_000,
  );
}

const scrollTop = (): Promise<number> => viewer<number>('return v.view.scroller.scrollTop;');

interface DragOptions {
  /** Without the modifier. */
  plain?: boolean;
  /** Before the button is released. */
  during?: () => Promise<void>;
}

/** A drag from the middle of one character to the middle of another, with the modifier held. */
async function drag(from: Spot, to: Spot, o: DragOptions = {}): Promise<void> {
  const forward = from.page < to.page || (from.page === to.page && (from.line < to.line || (from.line === to.line && from.char <= to.char)));
  const start = await point(from, forward ? 0.3 : 0.7);
  if (!o.plain) await p.keyboard.down(MODIFIER);
  await p.mouse.move(start.x, start.y);
  await p.mouse.down();
  const end = await point(to, forward ? 0.7 : 0.3);
  await p.mouse.move(end.x, end.y, { steps: 6 });
  if (o.during) await o.during();
  await p.mouse.up();
  if (!o.plain) await p.keyboard.up(MODIFIER);
}

async function click(s: Spot): Promise<void> {
  const at = await point(s, 0.5);
  await p.keyboard.down(MODIFIER);
  await p.mouse.click(at.x, at.y);
  await p.keyboard.up(MODIFIER);
}

/** The `inverse` requests the window has sent since `from` (what a click on a page asks). */
async function inversesSince(from: number): Promise<Array<{ page: number; x: number; y: number }>> {
  return (await a!.log(from)).filter((r) => r.dir === 'out' && r.type === 'inverse').map((r) => r.m as unknown as { page: number; x: number; y: number });
}

// ---------------------------------------------------------------- the editor

interface Selected {
  file: string | null;
  text: string;
  anchor: number;
  head: number;
}

const selected = (): Promise<Selected> =>
  editor((ed) => {
    const { anchor, head } = ed.selection();
    return { file: ed.file(), text: ed.text().slice(Math.min(anchor, head), Math.max(anchor, head)), anchor, head };
  });

async function expectSelected(file: string, text: string, backward = false): Promise<Selected> {
  let now: Selected | null = null;
  await waitUntil(`“${text}” selected`, async () => {
    now = await selected();
    return now.file === file && now.text === text;
  }, 8000).catch(() => undefined);
  assert.deepEqual({ file: now!.file, text: now!.text, backward: now!.head < now!.anchor }, { file, text, backward });
  return now!;
}

/** Waits until the preview has not scrolled for a while (Follow Cursor after a move). */
async function still(): Promise<void> {
  let top = await scrollTop();
  for (let same = 0; same < 6; ) {
    await sleep(120);
    const now = await scrollTop();
    same = now === top ? same + 1 : 0;
    top = now;
  }
}

/** The cursor back at the start of the file on screen, and the preview done following it. */
const reset = async (): Promise<void> => {
  await p.getByTestId('editor-text').click();
  await editor((ed) => ed.select(0));
  await still();
};

/** What the status bar says. */
const said = (): Promise<string> => p.evaluate(() => document.querySelector('[data-testid="status-message"]')?.textContent ?? '');

const focused = (): Promise<string | null> => p.evaluate(() => document.activeElement?.shadowRoot?.activeElement?.getAttribute('data-testid') ?? null);

// ---------------------------------------------------------------- the run

before(async () => {
  tmp = await realpath(await mkdtemp(path.join(os.tmpdir(), 'texforge-select-')));
  project = path.join(tmp, 'paper');
  await mkdir(path.join(project, 'sections'), { recursive: true });
  await mkdir(path.join(tmp, 'home'));
  await writeFile(path.join(project, 'main.tex'), MAIN);
  await writeFile(path.join(project, 'sections', 'intro.tex'), INTRO);
  await writeFile(path.join(project, 'refs.bib'), BIB);
  a = await App.launch({
    userData: path.join(tmp, 'user-data'),
    warmFormats: true,
    env: { HOME: path.join(tmp, 'home') },
    args: ['--use-mock-keychain'],
    settings: { editor: { autosave: 'off', wrap: { mode: 'off', column: 80 } }, ui: { theme: 'light' }, savedTypesetting: { enabled: false } },
  });
  p = a.page;
  await a.path('open-folder', project);
  await a.clickMenu('open-folder');
  // the pages, one of them turned, and the reference list, the bibliography run included
  await waitUntil('typeset', async () => {
    const n = await viewer<number>('return v.controller.model.count;').catch(() => 0);
    if (n < 4) return false;
    const all = await Promise.all(Array.from({ length: n }, async (_, i) => (await pageLines(i)).join(' ')));
    return all.some((t) => t.includes('Kitchen talk')) && all[0]!.includes('(Kim, 2019)') && all.some((t) => t.includes('turned on its side')) && all[n - 1]!.includes('ledger');
  }, 240_000);
  await sleep(1500);
  // Follow Cursor off but in its own test: a late reply to a cursor move would scroll the page
  // between aiming at it and pressing
  await viewer('v.controller.setFollow(false);');
});

after(async () => {
  await a?.close();
  if (tmp) await rm(tmp, { recursive: true, force: true });
});

test('a word, half a word, three lines and backwards; the editor learns nothing before the release', async () => {
  await reset();
  const [first, last] = await find('uncles');
  await show(first);
  const before = await selected();
  await drag(first, last, {
    during: async () => {
      await sleep(300);
      assert.deepEqual(await selected(), before, 'the editor is as it was while the button is down');
    },
  });
  await expectSelected('main.tex', 'uncles');
  assert.equal(await focused(), 'editor-text', 'the editor has the keyboard');
  const marks = p.getByTestId('viewer-mark-select');
  assert.ok(await marks.count(), 'the highlight stays on the page');
  const spot = await point(first, 0.5);
  await p.mouse.click(spot.x, spot.y);
  assert.equal(await marks.count(), 0, 'until the next press on a page');

  const [h0] = await find('apprentices');
  await drag({ ...h0, char: h0.char + 1 }, { ...h0, char: h0.char + 6 });
  await expectSelected('main.tex', 'pprent');

  const [t0] = await find('craft');
  const [, t1] = await find('grows');
  await drag(t0, t1);
  await expectSelected('main.tex', MAIN.slice(MAIN.indexOf('craft'), MAIN.indexOf('grows') + 'grows'.length));

  const [b0, b1] = await find('aunts');
  await drag(b1, b0);
  const back = await expectSelected('main.tex', 'aunts', true);
  assert.equal(back.head, MAIN.indexOf('aunts'), 'the cursor is where the drag ended');

  // begun in the margin beside a line: from the line's first character
  const [g0, g1] = await find('grows');
  const words = (await pageLines(g0.page))[g0.line]!.slice(0, 12);
  const start = await point({ ...g0, char: 0 }, 0);
  const end = await point(g1, 0.7);
  await p.keyboard.down(MODIFIER);
  await p.mouse.move(start.x - 25, start.y);
  await p.mouse.down();
  await p.mouse.move(end.x, end.y, { steps: 6 });
  await p.mouse.up();
  await p.keyboard.up(MODIFIER);
  await expectSelected('main.tex', MAIN.slice(MAIN.indexOf(words), MAIN.indexOf('grows') + 'grows'.length));
});

test('from inside a citation, begun on its link, to the end of a sentence', async () => {
  await reset();
  const [c0] = await find('2019)');
  const [, e1] = await find('last year.');
  await show(c0);
  const top = await scrollTop();
  await drag(c0, e1);
  await expectSelected('main.tex', MAIN.slice(MAIN.indexOf('\\citep'), MAIN.indexOf('last year.') + 'last year.'.length));
  await sleep(500);
  assert.equal(await scrollTop(), top, 'the link is not followed');
});

test('over a page break, the preview scrolling past its lower edge', async () => {
  await reset();
  const count = await viewer<number>('return v.controller.model.count;');
  assert.ok(count >= 2, 'two pages');
  // a word of the walk on each page
  const page0 = (await pageLines(0)).join('\n');
  const page1 = (await pageLines(1)).join('\n');
  const onPage = (text: string, page: string): boolean => page.includes(text) && WALK.indexOf(text) === WALK.lastIndexOf(text);
  const from = ['headlines at', 'forwards a', 'teacher asks', 'paragraph goes'].find((w) => onPage(w, page0));
  const to = ['same picture returns', 'nobody remembers', 'looks it up', 'family argues'].find((w) => onPage(w, page1));
  assert.ok(from && to, `the paragraph breaks over the page (${from}, ${to}):\n${page0}\n----\n${page1}`);
  const [s0] = await find(from);
  const [, s1] = await find(to);
  await show(s0, 80);
  const top = await scrollTop();
  const start = await point(s0, 0.3);
  await p.keyboard.down(MODIFIER);
  await p.mouse.move(start.x, start.y);
  await p.mouse.down();
  // past the lower edge until the target is in view, then onto it
  const box = await p.getByTestId('viewer-scroll').boundingBox();
  assert.ok(box);
  await p.mouse.move(start.x, box.y + box.height + 40, { steps: 4 });
  await waitUntil('the page scrolled to the target', async () => (await point(s1, 0.7)).y < box.y + box.height - 40, 30_000);
  // back inside the pane, where the pages stop scrolling, then onto the target where it now is
  await p.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await still();
  const end = await point(s1, 0.7);
  await p.mouse.move(end.x, end.y, { steps: 4 });
  await sleep(100);
  await p.mouse.up();
  await p.keyboard.up(MODIFIER);
  await expectSelected('main.tex', MAIN.slice(MAIN.indexOf(from), MAIN.indexOf(to) + to.length));
  assert.ok((await scrollTop()) > top, 'the preview scrolled');
});

test('Escape ends the drag and changes nothing', async () => {
  await reset();
  const [w0, w1] = await find('uncles');
  await show(w0);
  const before = await selected();
  await drag(w0, w1, {
    during: async () => {
      await sleep(100);
      assert.ok(await p.getByTestId('viewer-mark-select').count(), 'highlighted on the page');
      await p.keyboard.press('Escape');
      await sleep(100);
      assert.equal(await p.getByTestId('viewer-mark-select').count(), 0, 'the highlight is gone');
    },
  });
  await sleep(600);
  assert.deepEqual(await selected(), before);
  assert.equal(await focused(), 'editor-text', 'the keyboard is where it was');
});

test('pages typeset anew during the drag: it ends without a change', async () => {
  await reset();
  const [w0, w1] = await find('uncles');
  await show(w0);
  const marks = p.getByTestId('viewer-mark-select');
  let typed: Selected | null = null;
  await drag(w0, w1, {
    during: async () => {
      await sleep(100);
      assert.ok(await marks.count(), 'highlighted on the page');
      // (a word typed while the button is still down: its page is drawn anew)
      await p.keyboard.up(MODIFIER);
      await p.getByTestId('editor-text').focus();
      await editor((ed, n) => ed.select(n), MAIN.indexOf('Village'));
      await p.keyboard.type('Freshly ');
      await waitUntil('the highlight gone', async () => (await marks.count()) === 0, 60_000);
      typed = await selected();
    },
  });
  await sleep(600);
  assert.deepEqual(await selected(), typed, 'the release changed nothing');
  for (let i = 0; i < 5 && (await editor((ed) => ed.text())) !== MAIN; i++) await p.keyboard.press(`${MODIFIER}+z`);
  assert.equal(await editor((ed) => ed.text()), MAIN);
  await waitUntil('the pages as they were', async () => !(await pageLines(0)).join(' ').includes('Freshly'), 60_000);
  await sleep(1000);
});

test('a file that was not open is opened; Follow Cursor leaves the page where it is', async () => {
  await reset();
  assert.deepEqual(await editor((ed) => ed.tabs()), ['main.tex']);
  await viewer('v.controller.setFollow(true);');
  assert.equal(await viewer<boolean>('return v.controller.follow;'), true, 'Follow is on');
  const [i0] = await find('first tool');
  const [, i1] = await find('young bakers');
  await show(i0, 200);
  const top = await scrollTop();
  await drag(i0, i1);
  await expectSelected('sections/intro.tex', INTRO.slice(INTRO.indexOf('first tool'), INTRO.indexOf('young bakers') + 'young bakers'.length));
  assert.deepEqual(await editor((ed) => ed.tabs()), ['main.tex', 'sections/intro.tex']);
  await sleep(1500);
  assert.equal(await scrollTop(), top, 'the page stays where it is');
  await viewer('v.controller.setFollow(false);');
});

test('a drag into another file selects in the first, and the status bar names the other', async () => {
  await reset();
  const [i0] = await find('first tool');
  const [, i1] = await find('apprentices');
  await show(i0, 200);
  await drag(i0, i1);
  await expectSelected('sections/intro.tex', INTRO.slice(INTRO.indexOf('first tool'), INTRO.indexOf('.') + 1));
  assert.equal(await said(), 'Selected in sections/intro.tex only: the highlight goes on into main.tex.');
  // what was said of one drag does not stay for the next
  const [, t1] = await find('first tool');
  await show(i0, 200);
  await drag(i0, t1);
  await expectSelected('sections/intro.tex', 'first tool');
  assert.equal(await said(), '');
});

test('words a macro makes: whole lines, and the status bar says so', async () => {
  await reset();
  const [k0] = await find('Key finding');
  const [, k1] = await find('than among');
  await show(k0, 200);
  await drag(k0, k1);
  await waitUntil('whole lines', async () => (await selected()).text.includes('Crust was darker among loaves'), 8000).catch(() => undefined);
  const { text, anchor, head } = await selected();
  const [from, to] = [Math.min(anchor, head), Math.max(anchor, head)];
  assert.ok(text.includes('Crust was darker among loaves') && MAIN[from - 1] === '\n' && MAIN[to] === '\n', `whole lines: “${text}”, ${await said()}`);
  assert.equal(await said(), 'Whole lines selected: the words were not found in the source.');
});

test('into a footnote whose place is earlier in the source: the part where the drag began', async () => {
  await reset();
  const [w0] = await find('paragraph goes');
  const [, w1] = await find('two kinds');
  await show(w0, 100);
  await drag(w0, w1);
  await waitUntil('the body’s words', async () => (await selected()).text.startsWith('paragraph goes'), 8000);
  const now = await selected();
  assert.ok(WALK.includes(now.text) && now.head > now.anchor, `selected “${now.text}”`);
  assert.equal(await said(), 'Part of the highlight selected: the rest is elsewhere in the source.');
});

test('one end inside a footnote and the other not: the status bar says so', async () => {
  await reset();
  const [s0] = await find('school');
  const [, s1] = await find('two kinds');
  await show(s0, 80);
  const start = await point(s0, 0.3);
  await p.keyboard.down(MODIFIER);
  await p.mouse.move(start.x, start.y);
  await p.mouse.down();
  // the footnote is at the page's foot: past the lower edge until it is in view, then onto it
  const box = await p.getByTestId('viewer-scroll').boundingBox();
  assert.ok(box);
  await p.mouse.move(start.x, box.y + box.height + 40, { steps: 4 });
  await waitUntil('the footnote in view', async () => (await point(s1, 0.7)).y < box.y + box.height - 40, 30_000);
  await p.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await still();
  const end = await point(s1, 0.7);
  await p.mouse.move(end.x, end.y, { steps: 4 });
  await sleep(100);
  await p.mouse.up();
  await p.keyboard.up(MODIFIER);
  await expectSelected('main.tex', 'school.\\footnote{The flour came from two kinds');
  assert.equal(await said(), 'One end is inside a footnote: typing here would take it apart.');
});

test('a drag without the modifier changes nothing in the editor and is left to the browser', async () => {
  await reset();
  const [w0] = await find('feel');
  const [, w1] = await find('at home');
  await show(w0);
  const before = await selected();
  // (the browser's own selection does not extend under these synthetic events in a hidden window,
  // with or without this feature: what is checked is that nothing takes it away)
  await p.evaluate(() => {
    const seen: string[] = [];
    (window as unknown as { __seen: string[] }).__seen = seen;
    for (const type of ['mousedown', 'selectstart'])
      window.addEventListener(type, (e) => seen.push(`${type}${e.defaultPrevented ? ' cancelled' : ''}`), { once: true });
  });
  const mark = await a!.logLength();
  await drag(w0, w1, { plain: true });
  await sleep(600);
  assert.deepEqual(await selected(), before);
  assert.deepEqual(await p.evaluate(() => (window as unknown as { __seen: string[] }).__seen), ['mousedown', 'selectstart']);
  assert.deepEqual(await inversesSince(mark), []);
  assert.equal(await p.getByTestId('viewer-mark-select').count(), 0);
});

test('a click with the modifier goes to the line, as before', async () => {
  await reset();
  const [w0] = await find('teaches');
  await show(w0);
  await click(w0);
  await waitUntil('the line', async () => (await selected()).head === MAIN.indexOf('They told us'), 8000);
  const now = await selected();
  assert.equal(now.anchor, now.head, 'a cursor, not a selection');
});

// (before the other tests of edits not typeset: what they delete and undo is gone for the history)
test('the dragged word typed once more just before it, not typeset yet: the words of the page, and nothing said', async () => {
  await reset();
  await a!.hold(['files']);
  try {
    const at = MAIN.indexOf('feel for dough');
    await editor((ed, n) => ed.select(n), at);
    await p.keyboard.type('feel ');
    const [w0] = await find('feel');
    const [, w1] = await find('dough');
    await show(w0);
    await drag(w0, w1);
    const now = await expectSelected('main.tex', 'feel for dough');
    assert.equal(now.anchor, at + 'feel '.length);
    assert.equal(await said(), '');
  } finally {
    for (let i = 0; i < 6 && (await editor((ed) => ed.text())) !== MAIN; i++) await p.keyboard.press(`${MODIFIER}+z`);
    await sleep(1500);
    await a!.hold([]);
  }
  assert.equal(await editor((ed) => ed.text()), MAIN);
});

test('a text edited and not typeset yet: the words are found as they are now', async () => {
  await reset();
  await a!.hold(['files']);
  try {
    const at = MAIN.indexOf('\\section{Introduction}');
    await editor((ed, n) => ed.select(n), at);
    await p.keyboard.type('A new first paragraph, typed after the pages were made.\n\nAnd a second one.\n\n');
    const [w0, w1] = await find('Journal of Rye Bread');
    await show(w0);
    await drag(w0, w1);
    await expectSelected('main.tex', 'Journal of Rye Bread');
    // (the same words at their place, further down: nothing to say)
    assert.equal(await said(), '');
  } finally {
    await p.keyboard.press(`${MODIFIER}+z`);
    for (let i = 0; i < 5 && (await editor((ed) => ed.text())) !== MAIN; i++) await p.keyboard.press(`${MODIFIER}+z`);
    // the harness drops a held message when it arrives, not when it is sent: all must have arrived,
    // or the typesetter gets the undoing of text it never had
    await sleep(1500);
    await a!.hold([]);
  }
  assert.equal(await editor((ed) => ed.text()), MAIN);
});

test('words rewritten since the page was typeset, and found elsewhere: the status bar says so', async () => {
  await reset();
  await a!.hold(['files']);
  const sentence = 'They told us that a feel for dough grows at home, long before anyone teaches it at school.';
  try {
    const at = MAIN.indexOf(sentence);
    await editor((ed, r) => ed.select((r as unknown as [number, number])[0], (r as unknown as [number, number])[1]), [at, at + sentence.length]);
    await p.keyboard.type('Something else stands here now.');
    await editor((ed, n) => ed.select(n), MAIN.indexOf('\\section{Introduction}'));
    await p.keyboard.type(`${sentence}\n\n`);
    const [w0, w1] = await find('feel for dough');
    await show(w0);
    await drag(w0, w1);
    const now = await expectSelected('main.tex', 'feel for dough');
    assert.ok(now.head < at, 'the sentence written out further up');
    assert.equal(await said(), 'Changed since the page was typeset: the selection may be at another place.');
  } finally {
    for (let i = 0; i < 8 && (await editor((ed) => ed.text())) !== MAIN; i++) await p.keyboard.press(`${MODIFIER}+z`);
    await sleep(1500);
    await a!.hold([]);
  }
  assert.equal(await editor((ed) => ed.text()), MAIN);
});

test('a zoomed page', async () => {
  await reset();
  for (let i = 0; i < 3; i++) await a!.clickMenu('zoom-in');
  await sleep(1000);
  const [w0, w1] = await find('school');
  await show(w0, 100);
  await viewer('const s = v.view.scroller; const box = v.controller.layout.box(x); s.scrollLeft = Math.max(0, box.x);', w0.page);
  await sleep(300);
  await drag(w0, w1);
  await expectSelected('main.tex', 'school');
  await a!.clickMenu('zoom-fit-width');
  await sleep(500);
});

test('two pages side by side, from the left one into the right one', async () => {
  await reset();
  await viewer(`v.controller.setSpread('pairs');`);
  try {
    await sleep(800);
    const [w0] = await find('paragraph goes');
    const [, w1] = await find('begins once');
    await show(w0, 100);
    await drag(w0, w1);
    await expectSelected('main.tex', MAIN.slice(MAIN.indexOf('paragraph goes'), MAIN.indexOf('begins once') + 'begins once'.length));
  } finally {
    await viewer(`v.controller.setSpread('single');`);
    await sleep(500);
  }
});

test('a turned page: as where a click goes', async () => {
  const [w0] = await find('turned on');
  const [, w1] = await find('its side');
  await reset();
  await show(w0, 300);
  await click(w0);
  await sleep(1000);
  const clicked = await selected();
  await reset();
  await show(w0, 300);
  await drag(w0, w1);
  await sleep(1000);
  const dragged = await selected();
  assert.ok(dragged.text === 'turned on its side' || (dragged.anchor === clicked.anchor && dragged.head === clicked.head), `selected “${dragged.text}” at ${dragged.head}, a click: ${clicked.head}; ${await said()}`);
  console.log(`turned page: selected “${dragged.text}” (a click: line of offset ${clicked.head}), words “turned on its side”: ${dragged.text === 'turned on its side'}`);
});

test('two columns: from the left one down into the right one', async () => {
  await reset();
  const [w0] = await find('Two columns');
  const [, w1] = await find('overnight');
  await show(w0, 200);
  assert.ok((await point(w1, 0.5)).x > (await point(w0, 0.5)).x + 100, 'the words are in two columns');
  await drag(w0, w1);
  await expectSelected('main.tex', MAIN.slice(MAIN.indexOf('Two columns'), MAIN.indexOf('overnight') + 'overnight'.length));
});

test('a drag that begins in the reference list does what a click there does', async () => {
  const [r0] = await find('Kitchen talk');
  const [, r1] = await find('habits');
  await reset();
  await show(r0, 200);
  let mark = await a!.logLength();
  await click(r0);
  await sleep(1000);
  const clicked = await selected();
  const [asked] = await inversesSince(mark);
  assert.ok(asked, 'a click there asks for its source');
  await reset();
  await show(r0, 200);
  mark = await a!.logLength();
  await drag(r0, r1);
  await sleep(1000);
  const dragged = await inversesSince(mark);
  assert.equal(dragged.length, 1, 'the drag asks once');
  assert.equal(dragged[0]!.page, asked.page);
  assert.ok(Math.abs(dragged[0]!.x - asked.x) < 4 && Math.abs(dragged[0]!.y - asked.y) < 2, `the same place (${JSON.stringify(dragged[0])}, ${JSON.stringify(asked)})`);
  assert.deepEqual(await selected(), clicked, 'what the click does, nothing selected');
  assert.equal(await p.getByTestId('viewer-mark-select').count(), 0, 'no highlight of what was not selected');
  // one that begins in the body and ends there takes the body's words
  await reset();
  const [b0] = await find('walk begins');
  await show(b0, 60);
  await drag(b0, r1);
  const now = await selected();
  assert.ok(now.text.startsWith('walk begins once more.'), `selected “${now.text}”`);
});

/**
 * Pictures of the window after a drag, to be looked at: only with TEXFORGE_SELECT_PICTURES naming a
 * folder; TEXFORGE_SELECT_PICTURES_THEME, a theme file, adds the same in that theme.
 */
const PICTURES = process.env.TEXFORGE_SELECT_PICTURES ?? '';

test('pictures of the page and the editor after a drag', { skip: PICTURES ? false : 'TEXFORGE_SELECT_PICTURES names no folder' }, async () => {
  await mkdir(PICTURES, { recursive: true });
  // (Playwright pins pages to light; null lets them follow the application)
  await p.emulateMedia({ colorScheme: null });
  const shoot = async (name: string): Promise<void> => {
    await sleep(900);
    await p.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    await writeFile(path.join(PICTURES, `${name}.png`), await p.screenshot({ scale: 'device', animations: 'disabled' }));
  };
  const shots = async (look: string): Promise<void> => {
    const [w0] = await find('craft');
    const [, w1] = await find('3.42');
    await reset();
    await show(w0, 200);
    await drag(w0, w1);
    await shoot(`${look}-words`);
    const [f0] = await find('paragraph goes');
    const [, f1] = await find('two kinds');
    await reset();
    await show(f0, 100);
    await drag(f0, f1);
    await shoot(`${look}-part`);
  };
  await shots('light');

  const theme = process.env.TEXFORGE_SELECT_PICTURES_THEME;
  if (!theme) return;
  await a!.clickMenu('open-settings');
  await waitUntil('the settings window', () => a!.app.windows().some((w) => w.url().includes('settings.html')), 15_000);
  const settings = a!.app.windows().find((w) => w.url().includes('settings.html'))!;
  await settings.locator('#root[data-ready]').waitFor({ state: 'attached' });
  await settings.getByTestId('section-tab-themes').click();
  await a!.path('open-file', path.resolve(theme));
  await settings.getByTestId('theme-install-file').click();
  await waitUntil('the theme installed', async () => (await settings.getByTestId('theme-report').innerText()).startsWith('Installed'), 15_000);
  await settings.close();
  await sleep(1500);
  await shots('theme');
});
