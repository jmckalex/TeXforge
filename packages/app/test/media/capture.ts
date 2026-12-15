/**
 * Screenshots for the web page, from the real application (hidden window, 1440×900 CSS pixels,
 * device scale factor 2).
 *
 *   node packages/app/test/media/capture.ts <work-dir> <task>
 *
 * <work-dir> holds the user data (the format cache survives between tasks), the copies of the
 * projects and the raw images (<work-dir>/raw). Tasks:
 *
 *   probe     the article opened; window size, device pixel ratio, what the window says
 *   window    a multi-file book (corpus/includeonly, full.tex as main): the whole window; the
 *             Files tab in light and in dark
 *   wrap      the article's introduction after Rewrap File, in fill mode and in sentence mode
 *   stale     a screencast at full resolution while a sentence is typed into the abstract, two
 *             pages side by side, to find frames where later pages carry the unconfirmed mark
 *   trust     corpus/biblatex-biber, not allowed to run biber: the notice that asks
 */

import { cp, mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { MediaApp, REPO, sleep, waitUntil } from './lib.ts';

const [work, task] = [path.resolve(process.argv[2] ?? ''), process.argv[3] ?? 'probe'];
if (!process.argv[2]) throw new Error('usage: capture.ts <work-dir> <task>');
const userData = path.join(work, 'user-data');
const out = path.join(work, 'raw');
await mkdir(out, { recursive: true });

const settings = (editor: Record<string, unknown> = {}, ui: Record<string, unknown> = {}): Record<string, unknown> => ({
  editor: { autosave: 'off', wrap: { mode: 'off', column: 80 }, fontSize: 13, ...editor },
  ui: { sidebar: true, sidebarTab: 'files', split: 0.5, swapped: false, previewTheme: 'paper', theme: 'light', ...ui },
});

/** A fresh copy of a corpus document under <work>/projects/<name>, without its test manifest. */
async function project(corpus: string, name: string): Promise<string> {
  const dir = path.join(work, 'projects', name);
  await rm(dir, { recursive: true, force: true });
  await cp(path.join(REPO, corpus), dir, { recursive: true });
  await rm(path.join(dir, 'manifest.json'), { force: true });
  return dir;
}

async function shot(m: MediaApp, name: string, clip?: { x: number; y: number; width: number; height: number }): Promise<void> {
  await m.page.screenshot({ path: path.join(out, name), ...(clip ? { clip } : {}) });
  console.log(`wrote ${name}`);
}

async function run(): Promise<void> {
  if (task === 'probe') {
    const dir = await project('corpus/article', 'article');
    const m = await MediaApp.launch({ userData, settings: settings() });
    try {
      await m.openFolder(dir);
      await m.settled('first typeset');
      const info = await m.page.evaluate(() => ({
        dpr: window.devicePixelRatio,
        inner: [window.innerWidth, window.innerHeight],
        text: document.body.innerText.slice(0, 400),
      }));
      console.log(JSON.stringify(info));
      await shot(m, 'probe.png');
    } finally {
      await m.close();
    }
    return;
  }

  if (task === 'window') {
    const dir = await project('corpus/includeonly', 'bees');
    await writeFile(path.join(dir, '.texforge.toml'), '[project]\nmain = "full.tex"\n\n[wrap]\nmode = "fill"\ncolumn = 72\n');
    const m = await MediaApp.launch({ userData, settings: settings({ fontSize: 12 }, { split: 0.54 }) });
    try {
      await m.openFolder(dir);
      await m.settled('first typeset', 300_000);
      const p = m.page;
      // A chapter open in the editor, its page in the preview.
      if (!(await p.locator('[data-testid="file-entry"][data-path="chapters/hive.tex"]').isVisible())) await p.locator('[data-testid="folder-entry"][data-path="chapters"]').click();
      await p.locator('[data-testid="file-entry"][data-path="chapters/hive.tex"]').click();
      await waitUntil('chapter shown', async () => (await p.locator('[data-testid="editor-tab"][aria-selected="true"]').getAttribute('data-file')) === 'chapters/hive.tex');
      await m.menu('zoom-fit-width');
      await m.cursor(12, 1);
      await m.menu('forward-search');
      await sleep(1500);
      await m.settled('settled');
      // the chapter's first page at the top of the preview
      const pv = (await p.getByTestId('preview-pane').boundingBox())!;
      await p.mouse.move(pv.x + pv.width / 2, pv.y + pv.height / 2);
      await p.mouse.wheel(0, Number(process.env.WINDOW_SCROLL ?? 290));
      await sleep(800);
      await p.mouse.move(1439, 450);
      await sleep(300);
      await shot(m, 'window.png');
      const sb = (await p.getByTestId('sidebar').boundingBox())!;
      await shot(m, 'explorer-light.png', { x: sb.x, y: sb.y, width: sb.width, height: 400 });
      await m.menu('theme-dark');
      await sleep(1200);
      await shot(m, 'explorer-dark.png', { x: sb.x, y: sb.y, width: sb.width, height: 400 });
      await shot(m, 'window-dark.png');
    } finally {
      await m.close();
    }
    return;
  }

  if (task === 'wrap') {
    const dir = await project('corpus/article', 'article');
    const m = await MediaApp.launch({ userData, settings: settings({ fontSize: 13 }, { sidebar: false, split: 0.418 }) });
    try {
      const p = m.page;
      for (const mode of ['fill', 'sentence'] as const) {
        await writeFile(path.join(dir, '.texforge.toml'), `[wrap]\nmode = "${mode}"\ncolumn = 64\n`);
        if (mode === 'fill') await m.openFolder(dir);
        await waitUntil(`wrap ${mode}`, async () => (await p.getByTestId('editor-text').evaluate((el) => (el as unknown as { texforgeEditor: { wrap(): { mode: string } } }).texforgeEditor.wrap().mode)) === mode, 30_000);
        await m.settled('typeset');
        await m.cursor(27, 1);
        await m.menu('rewrap-file');
        await sleep(800);
        await m.cursorAfter('\\section{Introduction}');
        // the introduction at the top of the editor
        await p.getByTestId('editor-text').evaluate((el) => {
          const ed = (el as unknown as { texforgeEditor: { text(): string } }).texforgeEditor;
          const line = ed.text().slice(0, ed.text().indexOf('\\section{Introduction}')).split('\n').length;
          const scroller = el.closest('.cm-scroller') as HTMLElement;
          const lineEl = [...el.querySelectorAll('.cm-line')][0] as HTMLElement;
          const h = lineEl.getBoundingClientRect().height;
          scroller.scrollTop = (line - 2) * h;
        });
        await sleep(600);
        await p.mouse.move(1439, 899);
        const ed = (await p.getByTestId('editor-pane').boundingBox())!;
        await shot(m, `wrap-${mode}.png`, { x: ed.x, y: ed.y, width: Math.min(600, ed.width), height: 600 });
        console.log(`editor pane ${JSON.stringify(ed)}`);
        // back to the text as it was, for the next mode
        await m.page.keyboard.press('Meta+z');
        await sleep(300);
        await m.menu('save');
      }
    } finally {
      await m.close();
    }
    return;
  }

  if (task === 'stale') {
    const dir = await project('corpus/article', 'article');
    const frames = path.join(work, 'stale');
    await rm(frames, { recursive: true, force: true });
    await mkdir(frames, { recursive: true });
    const m = await MediaApp.launch({ userData, settings: settings({ wrap: { mode: 'fill', column: 78 } }, { sidebar: false, split: 0.4 }) });
    try {
      const p = m.page;
      await m.openFolder(dir);
      await m.settled('first typeset');
      const follow = await p.getByRole('button', { name: 'Follow', exact: true }).getAttribute('aria-pressed');
      if (follow === 'true') await m.menu('toggle-follow');
      await p.getByRole('button', { name: 'Two-up', exact: true }).click();
      await m.menu('zoom-fit-width');
      await sleep(800);
      await m.cursorAfter('right before it is\n  finished.');
      await p.mouse.move(1439, 899);
      await m.settled('ready');
      const cdp = await m.app.context().newCDPSession(p);
      const list: Array<{ file: string; t: number }> = [];
      let n = 0;
      let writing = Promise.resolve();
      cdp.on('Page.screencastFrame', (f: { data: string; sessionId: number; metadata: { timestamp?: number } }) => {
        void cdp.send('Page.screencastFrameAck', { sessionId: f.sessionId }).catch(() => undefined);
        const file = `${String(n++).padStart(5, '0')}.jpg`;
        list.push({ file, t: f.metadata.timestamp ?? 0 });
        const bytes = Buffer.from(f.data, 'base64');
        writing = writing.then(() => writeFile(path.join(frames, file), bytes));
      });
      await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 100, maxWidth: 2880, maxHeight: 1800, everyNthFrame: 1 });
      for (const ch of ' Its examples are typeset as you read them.') {
        await p.keyboard.press(ch === ' ' ? 'Space' : ch);
        await sleep(140);
      }
      await m.settled('after', 30_000);
      await sleep(500);
      await cdp.send('Page.stopScreencast');
      await writing;
      const pane = (await p.getByTestId('preview-pane').boundingBox())!;
      await writeFile(path.join(frames, 'frames.json'), JSON.stringify({ pane, frames: list }));
      console.log(`stale: ${list.length} frames; preview pane ${JSON.stringify(pane)}`);
    } finally {
      await m.close();
    }
    return;
  }

  if (task === 'trust') {
    const dir = await project('corpus/biblatex-biber', 'biber-paper');
    const m = await MediaApp.launch({ userData, settings: settings({}, { split: 0.5 }) });
    try {
      const p = m.page;
      await m.openFolder(dir);
      await waitUntil('the notice', async () => (await p.getByTestId('programs-allow').count()) > 0, 120_000);
      await sleep(1500);
      await p.mouse.move(1439, 899);
      await shot(m, 'trust-window.png');
      const notice = p.getByTestId('notice').first();
      console.log(`notice: ${await notice.innerText()}`);
      const b = (await notice.boundingBox())!;
      await shot(m, 'trust-notice.png', { x: Math.max(0, b.x - 16), y: Math.max(0, b.y - 16), width: Math.min(1440 - Math.max(0, b.x - 16), b.width + 32), height: b.height + 32 });
    } finally {
      await m.close();
    }
    return;
  }

  throw new Error(`unknown task ${task}`);
}

await run();
