/**
 * The soak (work package "app beta", item 9): at least 2,000 keystrokes through the real editor
 * and the real session, in the real application (hidden window), at a writer's speed, on a copy of
 * corpus/includeonly made whole (the first keystroke comments out its \includeonly line):
 *
 *   prose typed a character at a time, with typos deleted and retyped; a paragraph pasted;
 *   \section{…}\label{…} added and \ref'd from another place; a brace left open (the error shows)
 *   and closed again; a closing brace deleted and put back; switches between the four files;
 *   pauses in which the session settles.
 *
 * Every 5 s it samples the memory of each process. It passes when nothing crashed (the app, the
 * window, the core: same pids throughout), the session settled within 60 s of every pause, the
 * final pages (drawn by the preview's rasteriser from the messages the window received) are
 * pixel-identical to those of a fresh session run from scratch on the saved files, and memory
 * stays bounded (no process grows by more than 25 % over the second half). It writes the edits
 * as sent, in the corpus edit-script format (corpus/lib/edit-script.ts), to
 * packages/app/test/scripts/soak-includeonly.json, after checking that they apply to the base
 * files and give the saved files.
 *
 *   node packages/app/test/measure/soak.ts [keys=2000] [seed=1]
 *
 * The app must be built. TEXFORGE_E2E_FORMATS, if set, names a format cache to start from.
 */

import { createHash } from 'node:crypto';
import { cp, mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import type { Page as SessionPage, PdfObject, SessionMessage } from '@texforge/protocol';
import { createSession } from '@texforge/core';
import { MupdfRasteriser } from '../../../preview/src/raster/rasteriser.ts';
import { applyScript, baseHashes, checkScript, SCRIPT_FORMAT, type EditScript, type ScriptChange, type Step } from '../../../../corpus/lib/edit-script.ts';
import { App, APP_DIR, REPO, sleep, waitUntil } from '../smoke/harness.ts';

const KEYS = Number(process.argv[2] ?? 2000);
const SEED = Number(process.argv[3] ?? 1);
const SCALE = 1;

/** mulberry32: the same keystrokes on every machine for a seed. */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const WORDS = 'the hive keeps its warmth through winter as the bees cluster around the queen and shiver their flight muscles while the outer layer insulates those inside and the keeper leaves enough honey for the colony to last until spring when the first pollen arrives and brood rearing begins again in earnest'.split(' ');
const PARAGRAPH =
  'A pasted paragraph: swarming is how a colony reproduces. When the hive grows crowded, the workers raise new queens, and the old queen leaves with about half of the workers to find a new home. The swarm hangs from a branch for a few hours or days while scouts look for a cavity of the right size, and dances on the surface of the cluster tell the others where each scout has been. When enough scouts agree, the whole swarm takes off together.';

interface Sample {
  at: number;
  keys: number;
  mb: Record<string, number>;
}

async function main(): Promise<void> {
  const random = rng(SEED);
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(random() * xs.length)]!;
  const between = (lo: number, hi: number): number => lo + Math.floor(random() * (hi - lo + 1));

  const tmp = await realpath(await mkdtemp(path.join(os.tmpdir(), 'texforge-soak-')));
  const userData = path.join(tmp, 'user-data');
  const project = path.join(tmp, 'includeonly');
  await cp(path.join(REPO, 'corpus/includeonly'), project, { recursive: true });
  const base = new Map<string, Uint8Array>();
  for (const f of await listFiles(project)) base.set(f, new Uint8Array(await readFile(path.join(project, f))));

  const app = await App.launch({ userData, mitm: false, warmFormats: true, settings: { editor: { wrap: { mode: 'off', column: 80 } } } });
  const p = app.page;
  const electronPid = app.app.process().pid!;
  let crashed: string | null = null;
  p.on('crash', () => (crashed ??= 'the window crashed'));
  app.app.process().on('exit', (code) => (crashed ??= `the app exited (${code})`));
  const sent: Array<{ at: number; changes: ScriptChange[] }> = [];
  const samples: Sample[] = [];
  let keys = 0;
  let maxSettle = 0;
  const stuck: string[] = [];
  const ops: Array<{ at: number; op: string }> = [];

  const call = <R>(body: string, arg?: unknown): Promise<R> =>
    p.getByTestId('editor-text').evaluate(new Function('el', 'arg', `const ed = el.texforgeEditor; ${body}`) as (el: Element, arg: unknown) => R, arg);
  const phase = (): Promise<string | null> => p.getByTestId('status-phase').getAttribute('data-phase');
  const settled = async (what: string): Promise<void> => {
    const t0 = Date.now();
    try {
      await waitUntil(what, async () => (await phase()) === 'settled', 60_000);
    } catch {
      stuck.push(`${what}: still ${await phase()} after 60 s`);
    }
    maxSettle = Math.max(maxSettle, Date.now() - t0);
  };
  const corePid = async (): Promise<number[]> => app.corePidsNow();

  const drain = async (): Promise<void> => {
    const batch = await p.evaluate(() => {
      const tf = (window as unknown as { __tf: { files: unknown[]; log: unknown[] } }).__tf;
      const out = tf.files.splice(0);
      tf.log.length = 0; // the soak reads the status bar, not the log: keep the window's memory its own
      return out;
    });
    sent.push(...(batch as typeof sent));
  };
  let sampling = true;
  const sampler = (async () => {
    while (sampling) {
      try {
        const ms = await app.metrics();
        const mb: Record<string, number> = {};
        for (const m of ms) {
          const kind = m.name === 'TeXforge Core' ? 'core' : m.type === 'Browser' ? 'main' : m.type === 'Tab' ? 'window' : m.type === 'GPU' ? 'gpu' : m.type === 'Utility' ? `utility:${m.name ?? '?'}` : m.type;
          mb[kind] = Math.round(((mb[kind] ?? 0) + m.workingSetKB / 1024) * 10) / 10;
        }
        samples.push({ at: Date.now(), keys, mb });
        await drain();
      } catch {
        /* the app is closing */
      }
      await sleep(5000);
    }
  })();

  const type = async (s: string): Promise<void> => {
    for (const ch of s) {
      if (ch === '\n') await p.keyboard.press('Enter');
      else await p.keyboard.type(ch);
      keys++;
      await sleep(between(90, 260));
    }
  };
  const backspace = async (n: number): Promise<void> => {
    for (let i = 0; i < n; i++) {
      await p.keyboard.press('Backspace');
      keys++;
      await sleep(between(70, 160));
    }
  };
  const prose = async (): Promise<number[]> => {
    const t: string = await call('return ed.text();');
    const lines = t.split('\n');
    const idx: number[] = [];
    lines.forEach((l, i) => {
      if (/^[A-Z][a-z]+[ ,][^\\%]{30,}$/.test(l)) idx.push(i + 1);
    });
    return idx;
  };
  const toEndOf = async (line: number): Promise<void> => {
    await call('ed.select(ed.pos(arg, 1)); ed.select(ed.pos(arg, 1) + ed.text().split("\\n")[arg - 1].length);', line);
  };
  const files = ['main.tex', 'chapters/colony.tex', 'chapters/hive.tex', 'chapters/year.tex'];
  const show = async (file: string): Promise<void> => {
    if (!(await p.locator(`[data-testid="file-entry"][data-path="${file}"]`).isVisible())) {
      await app.clickMenu('show-files');
      if (!(await p.locator(`[data-testid="file-entry"][data-path="${file}"]`).isVisible())) await p.locator('[data-testid="folder-entry"][data-path="chapters"]').click();
    }
    await p.locator(`[data-testid="file-entry"][data-path="${file}"]`).click();
    await waitUntil(`${file} shown`, async () => (await call<string>('return ed.file();')) === file);
    await p.getByTestId('editor-text').focus();
  };

  try {
    await app.path('open-folder', project);
    await app.clickMenu('open-folder');
    await waitUntil('editor', async () => (await p.locator('[data-testid="editor-tab"][aria-selected="true"]').count()) > 0, 120_000);
    await settled('first typeset');
    const pids = { electron: electronPid, core: await corePid() };

    // The whole book: comment out \includeonly.
    await show('main.tex');
    const t0: string = await call('return ed.text();');
    const inc = t0.split('\n').findIndex((l) => l.startsWith('\\includeonly')) + 1;
    await call('ed.select(ed.pos(arg, 1));', inc);
    await type('%');
    await settled('the whole book');

    const labels: string[] = [];
    let current = 'main.tex';
    let n = 0;
    while (keys < KEYS) {
      if (crashed) break;
      const r = random();
      if (r < 0.1) {
        // switch files
        current = pick(files.filter((f) => f !== current));
        ops.push({ at: Date.now(), op: `switch to ${current}` });
        await show(current);
        continue;
      }
      const lines = await prose();
      if (lines.length === 0) {
        current = pick(files.filter((f) => f !== current));
        await show(current);
        continue;
      }
      const line = pick(lines);
      await toEndOf(line);
      if (r < 0.55) {
        // prose, with a typo deleted and retyped now and then
        ops.push({ at: Date.now(), op: `prose in ${current}:${line}` });
        const words = Array.from({ length: between(5, 14) }, () => pick(WORDS));
        await type(' ' + words.join(' ') + '.');
        if (random() < 0.4) {
          const k = between(3, 12);
          await backspace(k);
          await type(pick(WORDS) + '.');
        }
      } else if (r < 0.62) {
        ops.push({ at: Date.now(), op: `paste a paragraph in ${current}:${line}` });
        await p.keyboard.insertText('\n\n' + PARAGRAPH);
        keys++;
        await sleep(400);
      } else if (r < 0.72) {
        // a new section with a label, and a reference to one
        const name = `soak-${++n}`;
        ops.push({ at: Date.now(), op: `section ${name} in ${current}:${line}` });
        await type(`\n\n\\section{Soak ${n}}\\label{sec:${name}}\n`);
        labels.push(name);
        const lines2 = await prose();
        if (lines2.length > 0) {
          await toEndOf(pick(lines2));
          await type(` (see Section~\\ref{sec:${pick(labels)}})`);
        }
      } else if (r < 0.8) {
        // a brace left open: the error shows, then it is closed
        ops.push({ at: Date.now(), op: `open brace in ${current}:${line}` });
        await type(' \\textbf{bold words');
        await sleep(1500);
        await type('}');
      } else if (r < 0.86) {
        // a closing brace deleted and put back
        const t: string = await call('return ed.text();');
        const at = t.indexOf('}', between(0, Math.max(0, t.length - 1)));
        if (at > 0) {
          ops.push({ at: Date.now(), op: `delete a closing brace in ${current}` });
          await call('ed.select(arg);', at + 1);
          await backspace(1);
          await sleep(1500);
          await type('}');
        }
      } else {
        // a pause: the session settles
        ops.push({ at: Date.now(), op: 'pause' });
        await sleep(between(1000, 3000));
        await settled(`pause after ${keys} keys`);
      }
      if ((await corePid()).join() !== pids.core.join()) crashed ??= `the core was restarted (pids ${pids.core} → ${await corePid()})`;
    }
    await settled('the end');
    // save everything, then compare
    await app.clickMenu('save-all');
    await waitUntil('saved', async () => !(await call<boolean>('return ed.dirty();')), 10_000).catch(() => undefined);
    await sleep(500);
    await drain();
    sampling = false;
    await sampler;

    // The final pages as the window has them.
    const appPages = await p.evaluate(() => {
      const tf = (window as unknown as { __tf: { lastPage: Record<number, SessionPageLike> } }).__tf;
      const v = ([...document.querySelectorAll('*')].find((e) => (e as unknown as { texforgeViewer?: unknown }).texforgeViewer) as unknown as { texforgeViewer: { controller: { model: { count: number; store: { resolve(n: number, e: number): { num: number; bytes: Uint8Array } | undefined } } } } }).texforgeViewer;
      const b64 = (b: Uint8Array): string => {
        let s = '';
        for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
        return btoa(s);
      };
      const count = v.controller.model.count;
      const out: Array<{ page: unknown; resources: Array<{ num: number; b64: string }> }> = [];
      for (let i = 0; i < count; i++) {
        const m = tf.lastPage[i];
        if (!m) continue;
        const o = m.output;
        const resources = (o.needs ?? []).flatMap((n) => {
          const r = v.controller.model.store.resolve(n, m.epoch);
          return r ? [{ num: r.num, b64: b64(r.bytes) }] : [];
        });
        out.push({ page: { ...m, output: { ...o, own: o.own.map((x) => ({ num: x.num, b64: b64(x.bytes) })) } }, resources });
      }
      return { count, pages: out };
      interface SessionPageLike {
        epoch: number;
        output: { own: Array<{ num: number; bytes: Uint8Array }>; needs?: number[] };
      }
    });

    // The saved files equal what the editor sent, and the edit script reproduces them.
    const saved = new Map<string, Uint8Array>();
    for (const f of await listFiles(project)) saved.set(f, new Uint8Array(await readFile(path.join(project, f))));
    const script = toScript(base, sent);
    const problems = checkScript(base, script);
    const replayed = applyScript(base, script);
    const differs = [...saved.keys()].filter((f) => !same(saved.get(f), replayed.get(f)));
    const scriptFile = path.join(APP_DIR, 'test/scripts/soak-includeonly.json');
    await mkdir(path.dirname(scriptFile), { recursive: true });
    await writeFile(scriptFile, JSON.stringify(script) + '\n');

    // A fresh session from scratch on the saved files.
    const clean = await cleanBuild(project);
    const hashApp = drawAll(appPages.pages.map((x) => ({ page: decodePage(x.page), resources: x.resources.map((r) => ({ num: r.num, bytes: fromB64(r.b64) })) })));
    const hashClean = drawAll(clean.pages.map((page) => ({ page, resources: clean.resources(page) })));
    const wrongPages = hashApp.flatMap((h, i) => (h !== hashClean[i] ? [i] : []));

    // memory: start (after the first typeset), peak, end, growth over the second half
    const kinds = [...new Set(samples.flatMap((s) => Object.keys(s.mb)))];
    const memory: Record<string, { start: number; mid: number; peak: number; end: number; secondHalfGrowth: number }> = {};
    const mid = samples[Math.floor(samples.length / 2)];
    for (const k of kinds) {
      const xs = samples.map((s) => s.mb[k]).filter((x): x is number => x !== undefined);
      if (xs.length === 0) continue;
      const m = mid?.mb[k] ?? xs[0]!;
      const tail = xs.slice(-3);
      const end = tail.reduce((a, b) => a + b, 0) / tail.length;
      memory[k] = { start: xs[0]!, mid: m, peak: Math.max(...xs), end: Math.round(end * 10) / 10, secondHalfGrowth: Math.round(((end - m) / m) * 1000) / 10 };
    }
    const unbounded = Object.entries(memory).filter(([, v]) => v.secondHalfGrowth > 25).map(([k]) => k);
    const minutes = Math.round(((samples.at(-1)?.at ?? Date.now()) - (samples[0]?.at ?? Date.now())) / 600) / 100;

    const report = {
      keys,
      seed: SEED,
      minutes,
      steps: script.steps.length,
      ops: countOps(ops),
      crashed,
      stuck,
      maxSettleMs: maxSettle,
      pages: { app: appPages.count, clean: clean.pages.length, wrong: wrongPages },
      script: { file: path.relative(REPO, scriptFile), problems, differsFromSaved: differs },
      memoryMB: memory,
      unbounded,
      pass: !crashed && stuck.length === 0 && appPages.count === clean.pages.length && wrongPages.length === 0 && problems.length === 0 && differs.length === 0 && unbounded.length === 0,
    };
    console.log(JSON.stringify(report, null, 1));
    if (!report.pass) process.exitCode = 1;
  } finally {
    sampling = false;
    await app.close();
    await rm(tmp, { recursive: true, force: true });
  }
}

interface Probe {
  text(): string;
  file(): string;
  select(a: number, b?: number): void;
  pos(line: number, col: number): number;
  dirty(file?: string): boolean;
}

async function listFiles(dir: string, sub = ''): Promise<string[]> {
  const out: string[] = [];
  for (const e of await readdir(path.join(dir, sub), { withFileTypes: true })) {
    const rel = sub ? `${sub}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...(await listFiles(dir, rel)));
    else if (e.isFile()) out.push(rel);
  }
  return out.sort();
}

const same = (a: Uint8Array | undefined, b: Uint8Array | undefined): boolean => !!a && !!b && a.length === b.length && a.every((x, i) => x === b[i]);

function toScript(base: Map<string, Uint8Array>, sent: Array<{ at: number; changes: ScriptChange[] }>): EditScript {
  const steps: Step[] = [];
  let last = sent[0]?.at ?? 0;
  for (const s of sent) {
    const changes = s.changes.map((c) => {
      const out: ScriptChange = { file: c.file, version: c.version };
      if (c.deleted) out.deleted = true;
      else if (c.text !== undefined) out.text = c.text;
      else out.edits = c.edits ?? [];
      return out;
    });
    steps.push({ delay: Math.max(0, Math.round(s.at - last)), changes });
    last = s.at;
  }
  return { format: SCRIPT_FORMAT, version: 1, kind: 'recorded', seed: SEED, document: 'includeonly', options: { keys: KEYS, recordedBy: 'packages/app/test/measure/soak.ts' }, base: baseHashes(base), steps };
}

function countOps(ops: Array<{ op: string }>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const { op } of ops) {
    const k = op.replace(/ (in|to) .*$/, '').replace(/ soak-\d+/, '').replace(/ after \d+ keys/, '');
    out[k] = (out[k] ?? 0) + 1;
  }
  return out;
}

const fromB64 = (s: string): Uint8Array => new Uint8Array(Buffer.from(s, 'base64'));

function decodePage(p: unknown): SessionPage {
  const m = p as SessionPage & { output: { own: Array<{ num: number; b64: string }> } };
  return { ...m, output: { ...m.output, own: m.output.own.map((o) => ({ num: o.num, bytes: fromB64(o.b64) })) } } as SessionPage;
}

/** Pixel hashes of pages drawn by the preview's rasteriser, each with the shared objects it needs. */
function drawAll(pages: Array<{ page: SessionPage; resources: PdfObject[] }>): string[] {
  const out: string[] = [];
  for (const { page, resources } of pages) {
    const r = new MupdfRasteriser({ strategy: 'live' });
    r.setResources(page.epoch, resources);
    r.setPage(page.index, page);
    const bm = r.renderNow(page.index, r.bounds(page.index, SCALE), SCALE);
    out.push(createHash('sha256').update(bm.pixels).digest('hex').slice(0, 16));
    r.dispose();
  }
  return out;
}

/** A session from scratch on the project's files: its final pages, and the shared objects each needs. */
async function cleanBuild(root: string): Promise<{ pages: SessionPage[]; resources: (p: SessionPage) => PdfObject[] }> {
  const cacheDir = await mkdtemp(path.join(os.tmpdir(), 'texforge-soak-clean-'));
  const objects = new Map<number, Array<{ epoch: number; o: PdfObject }>>();
  const pages = new Map<number, SessionPage>();
  let total = 0;
  const keepAlive = setInterval(() => {}, 1000);
  try {
    await new Promise<void>((resolve, reject) => {
      const s = createSession({
        cacheDir,
        emit: (m: SessionMessage) => {
          if (m.type === 'resources') for (const o of m.objects) objects.set(o.num, [...(objects.get(o.num) ?? []), { epoch: m.epoch, o }]);
          if (m.type === 'page') pages.set(m.index, m);
          if (m.type === 'invalidated' && m.total !== undefined) total = m.total;
          if (m.type === 'status' && m.phase === 'settled') {
            total = m.total ?? total;
            resolve();
          }
          if (m.type === 'status' && m.phase === 'failed') reject(new Error(`clean build failed: ${m.detail ?? ''}`));
        },
      } as never) as { receive(m: unknown): void };
      s.receive({ type: 'open', root, main: 'main.tex', engine: 'pdflatex', settings: { shellEscape: 'off', bibliography: 'auto', date: 'today', nativePrograms: false } });
    });
  } finally {
    clearInterval(keepAlive);
  }
  await rm(cacheDir, { recursive: true, force: true }).catch(() => undefined);
  const list = [...pages.values()].filter((p) => p.index < total).sort((a, b) => a.index - b.index);
  const resources = (p: SessionPage): PdfObject[] => {
    if (p.output.kind !== 'pdf-objects') return [];
    return p.output.needs.flatMap((n) => {
      const vs = (objects.get(n) ?? []).filter((v) => v.epoch <= p.epoch);
      const v = vs.at(-1);
      return v ? [v.o] : [];
    });
  };
  return { pages: list, resources };
}

await main();
