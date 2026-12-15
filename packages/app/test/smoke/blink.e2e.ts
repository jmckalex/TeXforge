/**
 * Nothing blinks while typing (docs/08 §4: nothing may appear and disappear within one
 * keystroke's round trip). In the real application against the real session, hidden window.
 *
 * For each document, text is typed key by key at a writer's pace (60–120 ms a key, about 5 s) at
 * three places, and every animation frame records every visible piece of state: the status bar's
 * fields, the side bar's tabs and rows (Problems, outline and its current section, files), the
 * editor's diagnostics (gutter markers, underlines), the preview's toolbar (page indicator,
 * buttons), each visible page (bitmap or not, error badge, marks, links), and the
 * notices. A value that goes A → B → A within 400 ms is a blink: each is a failure, named with
 * the element and its timings.
 *
 *   npm run e2e:blink -w @texforge/app            (BLINK_DOCS=article,errors to choose; BLINK_RUNS=3)
 */

import assert from 'node:assert/strict';
import { cp, mkdtemp, realpath, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';

import type { Page } from 'playwright-core';
import type { EditorProbe } from '@texforge/editor';
import { App, REPO, sleep, waitUntil } from './harness.ts';

interface Place {
  file: string;
  /** Text on the line to type at. */
  needle: string;
  /** Column (1-based) on that line; default 1. */
  column?: number;
}

interface Doc {
  name: string;
  /** Directory in corpus/. */
  dir: string;
  main: string;
  places: [Place, Place, Place];
  /** How long the first open may take (a format build). */
  openMs: number;
}

const DOCS: Doc[] = [
  {
    name: 'article',
    dir: 'article',
    main: 'main.tex',
    places: [
      { file: 'main.tex', needle: 'Look at a page of a well-made book' },
      { file: 'main.tex', needle: 'Done naively this would mean' },
      { file: 'main.tex', needle: 'Hyphenation has a cost in the algorithm' },
    ],
    openMs: 120_000,
  },
  {
    name: 'errors',
    dir: 'errors',
    main: 'main.tex',
    places: [
      { file: 'main.tex', needle: 'Half-typed \\TeX{} is usually wrong' },
      { file: 'main.tex', needle: 'They must also be closed in the order' },
      { file: 'main.tex', needle: 'Defining a command that already exists' },
    ],
    openMs: 120_000,
  },
  {
    name: 'tikz',
    dir: 'tikz',
    main: 'main.tex',
    places: [
      { file: 'main.tex', needle: 'A pendulum is the first non-linear system' },
      { file: 'main.tex', needle: 'A state of the pendulum is a pair' },
      { file: 'main.tex', needle: 'With a step of a twentieth' },
    ],
    openMs: 180_000,
  },
  {
    name: 'includeonly',
    dir: 'includeonly',
    main: 'main.tex',
    places: [
      { file: 'main.tex', needle: '\\title{Notes on Keeping Bees}', column: 8 },
      { file: 'chapters/hive.tex', needle: 'People kept bees for thousands' },
      { file: 'chapters/hive.tex', needle: 'The beekeeper adds boxes above' },
    ],
    openMs: 120_000,
  },
  {
    name: 'fontspec',
    dir: 'fontspec',
    main: 'main.tex',
    places: [
      { file: 'main.tex', needle: 'Old-style figures, which this document uses' },
      { file: 'main.tex', needle: 'Fractions are built by a feature too' },
      { file: 'main.tex', needle: 'Text and mathematics should look as if' },
    ],
    openMs: 240_000,
  },
];

const chosen = (process.env.BLINK_DOCS ?? DOCS.map((d) => d.name).join(',')).split(',');
const RUNS = Number(process.env.BLINK_RUNS ?? 1);
const WINDOW_MS = 400;
const TYPE_MS = 5000;

let tmp = '';
let a: App;
let firstOpened = false;
const results: string[] = [];

const compose = (body: string): ((...x: unknown[]) => unknown) => new Function('el', 'x', body) as (...x: unknown[]) => unknown;
const probe = <T>(p: Page, fn: (ed: EditorProbe, arg: never) => T, arg?: unknown): Promise<T> =>
  p.getByTestId('editor-text').evaluate(compose(`return (${fn.toString()})(el.texforgeEditor, x);`) as (el: Element, x: unknown) => T, arg) as Promise<T>;
const attr = (p: Page, testId: string, name: string): Promise<string | null> => p.getByTestId(testId).first().getAttribute(name);

async function settled(p: Page, what: string, timeout = 60_000): Promise<void> {
  await waitUntil(`${what}: settled`, async () => /^(settled|failed)$/.test((await attr(p, 'status-phase', 'data-phase')) ?? ''), timeout);
}

/** A pseudo-random sequence (the same each run): the delays between keys. */
function delays(seed: number): () => number {
  let x = seed >>> 0 || 1;
  return () => {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    return 60 + ((x >>> 0) % 61);
  };
}

const WORDS = 'the quick compositor sets each line by eye and judges whether another word will fit before the spaces open too far '.split(' ');

/**
 * The sampler, in the page: every animation frame, a snapshot of every visible piece of state;
 * each key's changes are logged with their times.
 */
function installSampler(): void {
  type Log = Record<string, Array<[number, string]>>;
  const w = window as unknown as { __blink?: { log: Log; frames: number; stop: boolean } };
  if (w.__blink) w.__blink.stop = true;
  const state = (w.__blink = { log: {} as Log, frames: 0, stop: false });
  const last = new Map<string, string>();
  const visible = (el: Element | null): boolean => {
    if (!el) return false;
    const h = el as HTMLElement;
    if (h.hidden || h.closest('[hidden]')) return false;
    const cs = getComputedStyle(h);
    return cs.display !== 'none' && cs.visibility === 'visible' && Number(cs.opacity) > 0.02;
  };
  const snapshot = (): Record<string, string> => {
    const s: Record<string, string> = {};
    // the status bar
    for (const el of document.querySelectorAll<HTMLElement>('[data-testid="statusbar"] > [data-testid^="status-"]')) {
      s[`status ${el.dataset.testid!.slice(7)}`] = el.hidden ? '∅' : (el.textContent ?? '');
    }
    // the side bar: tabs, Problems, outline, files
    for (const el of document.querySelectorAll<HTMLElement>('[data-testid^="sidebar-tab-"]')) s[`tab ${el.dataset.testid!.slice(12)}`] = el.textContent ?? '';
    const problems = [...document.querySelectorAll<HTMLElement>('[data-testid="problem"]')];
    s['problems: rows'] = String(problems.length);
    problems.forEach((el, i) => (s[`problem ${i}`] = el.textContent ?? ''));
    const outline = [...document.querySelectorAll<HTMLElement>('[data-testid="outline-entry"]')];
    s['outline: rows'] = String(outline.length);
    outline.forEach((el, i) => (s[`outline ${i}`] = el.textContent ?? ''));
    s['outline: current'] = String(outline.findIndex((el) => el.classList.contains('current')));
    document.querySelectorAll<HTMLButtonElement>('[data-testid="file-entry"], [data-testid="folder-entry"]').forEach((el, i) => {
      s[`files ${i}`] = `${el.textContent}${el.closest('li')?.classList.contains('active') ? ' [active]' : ''}${el.disabled ? ' [disabled]' : ''}`;
    });
    // the editor's diagnostics
    const ed = (document.querySelector('[data-testid="editor-text"]') as unknown as { texforgeEditor?: { marked(): Array<{ line: number; severity: string }> } } | null)?.texforgeEditor;
    if (ed) {
      const by: Record<string, number> = {};
      for (const m of ed.marked()) by[m.severity] = (by[m.severity] ?? 0) + 1;
      s['editor: diagnostics'] = JSON.stringify(by);
    }
    for (const sev of ['error', 'warning', 'info']) {
      s[`editor: gutter ${sev}`] = String(document.querySelectorAll(`.cm-lint-marker-${sev}`).length);
      s[`editor: underline ${sev}`] = String(document.querySelectorAll(`.cm-lintRange-${sev}`).length);
    }
    // the preview's toolbar
    s['preview: where'] = document.querySelector('.tfv-where')?.textContent ?? '∅';
    document.querySelectorAll<HTMLButtonElement>('.tfv-toolbar button').forEach((b, i) => {
      s[`preview: button ${i}`] = `${b.title || b.textContent}${b.disabled ? ' [disabled]' : ''}${b.getAttribute('aria-pressed') === 'true' ? ' [on]' : ''}`;
    });
    // each visible page
    const scroller = document.querySelector('[data-testid="viewer-scroll"]');
    const vp = scroller?.getBoundingClientRect();
    for (const p of document.querySelectorAll<HTMLElement>('[data-testid="viewer-page"]')) {
      const r = p.getBoundingClientRect();
      if (!vp || r.bottom <= vp.top || r.top >= vp.bottom || r.right <= vp.left || r.left >= vp.right) continue;
      const i = p.dataset.index;
      let covered = 0;
      for (const c of p.querySelectorAll<HTMLElement>('.tfv-layers canvas')) {
        const cr = c.getBoundingClientRect();
        covered += Math.max(0, Math.min(cr.right, r.right) - Math.max(cr.left, r.left)) * Math.max(0, Math.min(cr.bottom, r.bottom) - Math.max(cr.top, r.top));
      }
      const svg = p.querySelector('.tfv-svg');
      const frac = r.width * r.height > 0 ? covered / (r.width * r.height) : 0;
      s[`page ${i}: shows`] = svg ? 'svg' : frac > 0.98 ? 'bitmap' : frac > 0 ? 'part of a bitmap' : p.classList.contains('empty') ? 'placeholder' : 'blank';
      s[`page ${i}: error badge`] = p.querySelector('.tfv-badge') ? 'shown' : 'hidden';
      // a mark is the same mark if it is of the same kind at the same place (one at another place is another mark)
      s[`page ${i}: marks`] = [...p.querySelectorAll<HTMLElement>('.tfv-mark')].map((m) => `${[...m.classList].filter((c) => c.startsWith('tfv-mark-')).join('')}@${Math.round(m.offsetLeft / 10)},${Math.round(m.offsetTop / 10)}`).sort().join(',');
      s[`page ${i}: links`] = String(p.querySelectorAll('.tfv-link').length);
    }
    // notices
    s.notices = [...document.querySelectorAll<HTMLElement>('[data-testid="notice"]')].filter(visible).map((n) => n.dataset.id).join(',');
    return s;
  };
  const start = performance.now();
  const tick = (): void => {
    if (state.stop) return;
    state.frames++;
    const t = performance.now();
    const s = snapshot();
    for (const k of new Set([...Object.keys(s), ...last.keys()])) {
      const v = s[k] ?? '∅';
      if (last.get(k) === v) continue;
      // something that was not there when the sampling began was absent before
      const log = (state.log[k] ??= state.frames > 1 ? [[start, '∅']] : []);
      last.set(k, v);
      log.push([t, v]);
    }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

interface Blink {
  key: string;
  from: string;
  shown: string;
  at: number;
  ms: number;
}

/** Every A → B → A within the window: B appeared and A came back within WINDOW_MS. */
export function blinks(log: Record<string, Array<[number, string]>>, windowMs = WINDOW_MS): Blink[] {
  const out: Blink[] = [];
  for (const [key, changes] of Object.entries(log)) {
    for (let i = 1; i < changes.length; i++) {
      const [t, v] = changes[i]!;
      const prev = changes[i - 1]![1];
      for (let j = i + 1; j < changes.length && changes[j]![0] - t <= windowMs; j++) {
        if (changes[j]![1] === prev) {
          out.push({ key, from: prev, shown: v, at: Math.round(t), ms: Math.round(changes[j]![0] - t) });
          break;
        }
      }
    }
  }
  return out;
}

async function openDoc(d: Doc, run: number): Promise<Page> {
  const dir = path.join(tmp, `${d.name}-${run}`);
  await cp(path.join(REPO, 'corpus', d.dir), dir, { recursive: true });
  await a.path('open-folder', dir);
  let p: Page;
  if (!firstOpened) {
    firstOpened = true;
    await a.clickMenu('open-folder');
    p = a.page;
  } else {
    const [w] = await Promise.all([a.app.waitForEvent('window'), a.clickMenu('open-folder')]);
    p = w;
  }
  await p.getByTestId('app').waitFor({ state: 'attached' });
  await waitUntil(`${d.name}: ${d.main} in the editor`, async () => (await probe(p, (ed) => ed.file()).catch(() => null)) === d.main, d.openMs);
  await settled(p, `${d.name}: first open`, d.openMs);
  // the problems tab shown (its rows are what blinks most easily); the outline is in the DOM too
  return p;
}

async function closeDoc(p: Page): Promise<void> {
  if (p === a.page) return;
  // typed and not saved: Don't Save
  await a.answer('close', 2);
  const title = await p.title();
  await a.app.evaluate(({ BrowserWindow }, t) => BrowserWindow.getAllWindows().find((w) => w.getTitle() === t)?.close(), title);
  await waitUntil('closed', async () => !(await a.app.evaluate(({ BrowserWindow }, t) => BrowserWindow.getAllWindows().some((w) => w.getTitle() === t), title)), 10_000);
}

async function showFile(p: Page, file: string): Promise<void> {
  if ((await probe(p, (ed) => ed.file())) === file) return;
  const entry = p.locator(`[data-testid="file-entry"][data-path="${file}"]`);
  if (!(await entry.isVisible())) await p.getByTestId('sidebar-tab-files').click();
  if (!(await entry.isVisible())) {
    for (const folder of file.split('/').slice(0, -1).map((_, i, all) => all.slice(0, i + 1).join('/'))) {
      const f = p.locator(`[data-testid="folder-entry"][data-path="${folder}"]`);
      if ((await f.getAttribute('aria-expanded')) !== 'true') await f.click();
    }
  }
  await entry.click();
  await waitUntil(`${file} in the editor`, async () => (await probe(p, (ed) => ed.file())) === file);
}

async function typeSteadily(p: Page, place: Place, seed: number, find: string | null): Promise<number> {
  await showFile(p, place.file);
  const text = await probe(p, (ed) => ed.text());
  const lines = text.split('\n');
  const line = lines.findIndex((l) => l.includes(place.needle)) + 1;
  assert.ok(line > 0, `${place.file}: "${place.needle}" not found`);
  await p.getByTestId('editor-text').focus();
  await probe(p, (ed, [l, c]: [number, number]) => ed.select(ed.pos(l, c)), [line, place.column ?? 1]);
  await sleep(600); // the preview follows the cursor there: a jump, before the sampling starts
  await settled(p, 'before typing');
  await p.locator('body').evaluate(compose(`const c = [...document.querySelectorAll('*')].find((e) => e.texforgeViewer).texforgeViewer.controller; return x ? c.find(x) : c.findClear();`) as (el: Element, x: unknown) => unknown, find);
  await p.getByTestId('editor-text').focus();
  await p.evaluate(installSampler);
  const next = delays(seed);
  const end = Date.now() + TYPE_MS;
  let keys = 0;
  let w = seed % WORDS.length;
  while (Date.now() < end) {
    const word = `${WORDS[w++ % WORDS.length]} `;
    for (const ch of word) {
      await p.keyboard.type(ch);
      keys++;
      await sleep(next());
    }
  }
  await settled(p, 'after typing');
  await sleep(WINDOW_MS + 100);
  return keys;
}

before(async () => {
  tmp = await realpath(await mkdtemp(path.join(os.tmpdir(), 'texforge-blink-')));
  // the user's defaults, except autosave (a save is not what is measured here)
  a = await App.launch({ userData: path.join(tmp, 'user-data'), settings: { editor: { autosave: 'off' } }, warmFormats: true });
});

after(async () => {
  await a?.close().catch(() => undefined);
  if (tmp) await rm(tmp, { recursive: true, force: true });
  console.log(results.join('\n'));
});

for (const d of DOCS.filter((x) => chosen.includes(x.name))) {
  for (let run = 1; run <= RUNS; run++) {
    test(`${d.name}${RUNS > 1 ? ` (run ${run})` : ''}: nothing blinks while typing at the first page, in the middle${d.places[2].file !== d.main ? ', in an included file' : ', near the end'}`, async () => {
      const p = await openDoc(d, run);
      // the Problems tab in view: its rows are drawn in any case, but this is where they would be seen
      await p.getByTestId('sidebar-tab-problems').click();
      const failures: string[] = [];
      for (const [k, place] of d.places.entries()) {
        // in the middle, with the preview's find marks showing too
        const keys = await typeSteadily(p, place, 7 + k * 31 + run, k === 1 ? 'the' : null);
        const { log, frames } = await p.evaluate(() => {
          const b = (window as unknown as { __blink: { log: Record<string, Array<[number, string]>>; frames: number; stop: boolean } }).__blink;
          b.stop = true;
          return { log: b.log, frames: b.frames };
        });
        const found = blinks(log);
        const where = `${place.file}:"${place.needle.slice(0, 24)}"`;
        results.push(`${d.name} run ${run} at ${where}: ${keys} keys, ${frames} frames, ${Object.keys(log).length} things watched, ${found.length} blinks`);
        assert.ok(frames > 100, `${where}: sampled frames (${frames})`);
        if (process.env.BLINK_DEBUG && found.length > 0) {
          // the session's messages around each blink (the recorder's log is on the page's clock plus its origin)
          const msgs = await p.evaluate(() => {
            const tf = (window as unknown as { __tf: { log: Array<{ dir: string; at: number; type: string; m: Record<string, unknown> }> } }).__tf;
            return tf.log.filter((r) => r.dir === 'in' && /^(diagnostics|forward|status)$/.test(r.type)).map((r) => ({ at: r.at - performance.timeOrigin, type: r.type, m: r.m }));
          });
          for (const b of found.slice(0, 4)) {
            console.log(`-- ${b.key} at ${b.at} for ${b.ms} ms`);
            const near = msgs.filter((x) => x.at > b.at - 250 && x.at < b.at + b.ms + 50);
            const earlierHits = msgs.filter((x) => x.type === 'forward' && x.at <= b.at - 250).slice(-3);
            for (const r of [...earlierHits, ...near]) {
              const m = r.m as { epoch?: number; from?: number; phase?: string; items?: Array<{ file?: string; line?: number; version?: number; message: string; order?: number }>; hits?: unknown; id?: number };
              console.log(`   ${Math.round(r.at)} ${r.type} e${m.epoch ?? ''} ${r.type === 'diagnostics' ? `from ${m.from}: ${(m.items ?? []).map((d) => `${d.order}:${d.file}:${d.line}@${d.version} ${d.message.slice(0, 30)}`).join(' | ')}` : r.type === 'status' ? m.phase : `id ${m.id} ${JSON.stringify(m.hits)}`}`);
            }
          }
        }
        // one line per thing that blinked: how often, and its first two blinks
        const byKey = new Map<string, Blink[]>();
        for (const b of found) byKey.set(b.key, [...(byKey.get(b.key) ?? []), b]);
        for (const [key, list] of byKey) {
          const eg = list.slice(0, 2).map((b) => `${JSON.stringify(b.from.slice(0, 100))} → ${JSON.stringify(b.shown.slice(0, 100))} for ${b.ms} ms at ${b.at}`).join('; ');
          failures.push(`${where}: ${key}: ${list.length}× (${eg})`);
        }
      }
      await closeDoc(p);
      // said at once too (a long run's summary comes only at its end)
      if (failures.length > 0) console.log(`BLINKS ${d.name} run ${run}:\n${failures.join('\n')}`);
      assert.deepEqual(failures, [], `blinks:\n${failures.join('\n')}`);
    });
  }
}

test('a page that stays stale has no mark beside it (the bar in the gutter is gone)', async () => {
  // Until 2026-12-15 a bar stood in the gutter beside a page stale for more than a second, and
  // this test held it to the rule above (the audit had found it shown for 9–18 ms in
  // corpus/tikz). The bar was removed: the state is the status bar's to say. Here page
  // 1 is sent again marked provisional and left so for longer than the bar's old wait.
  const p = firstOpened ? a.page : await openDoc(DOCS[0]!, 0);
  await settled(p, 'before the stale page');
  // Page 1 on screen: after the audits above the preview is where the article was typed last,
  // and only pages near the view exist in the DOM.
  await p.getByTestId('viewer-scroll').evaluate((s) => s.scrollTo({ top: 0 }));
  const page1 = p.locator('[data-testid="viewer-page"][data-index="0"]');
  await page1.waitFor({ state: 'attached', timeout: 5000 });
  const again = (provisional: boolean): Promise<boolean> =>
    p.evaluate((pr) => {
      const tf = (window as unknown as { __tf: { lastPage: Record<number, Record<string, unknown>>; inject(m: unknown): void } }).__tf;
      if (!tf.lastPage[0]) return false;
      tf.inject({ ...tf.lastPage[0], provisional: pr });
      return true;
    }, provisional);
  assert.ok(await again(true), 'a page 1 was recorded');
  await page1.and(p.locator('[data-state="stale"]')).waitFor({ state: 'attached', timeout: 5000 });
  await sleep(1800);
  const beside = await page1.evaluate((page) => {
    const box = page.getBoundingClientRect();
    const out = document.querySelector('.tfv-stale') ? ['.tfv-stale'] : [];
    for (const c of page.querySelectorAll<HTMLElement>('*')) {
      const r = c.getBoundingClientRect();
      if (r.width === 0 || r.height === 0 || (r.left >= box.left - 1 && r.right <= box.right + 1)) continue;
      const cs = getComputedStyle(c);
      if (cs.display !== 'none' && cs.visibility === 'visible' && Number(cs.opacity) > 0.02) out.push(String(c.className));
    }
    return { state: (page as HTMLElement).dataset.state, out };
  });
  assert.equal(beside.state, 'stale', 'page 1 stayed stale');
  assert.deepEqual(beside.out, [], 'nothing is drawn beside a stale page');
  await again(false);
  results.push('a page stale for 1.8 s: nothing beside it');
  if (p !== a.page) await closeDoc(p);
});
