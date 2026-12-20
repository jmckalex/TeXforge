/**
 * What a user waits through at launch, in the real application (handover/cold-start.md): hidden
 * window, real core, real session, real viewer. For one launch it finds, on one clock (epoch ms:
 * `performance.timeOrigin + performance.now()` of each process, `process.getCreationTime()` of
 * main):
 *
 *   main      the main process created
 *   window    the window's navigation started (its `performance.timeOrigin`)
 *   paint     the window's first contentful paint
 *   editor    the editor shows the project's text (polled every 10 ms)
 *   open      the core received the window's `open`               (TEXFORGE_TRACE, core/trace.ts)
 *   page      the core sent the first page                         (TEXFORGE_TRACE)
 *   drawn     the first page in view is covered by its bitmaps     (polled every 10 ms)
 *
 * and the session's status lines in between (what the first open waited for).
 *
 *   node packages/app/test/measure/startup.ts <doc> <cold|warm> [runs=1]
 *
 * <doc>: none (no project), hello (pdfLaTeX), article, lua (Latin Modern under LuaLaTeX),
 * fontspec (LuaLaTeX, EB Garamond), xelatex (corpus/article-xelatex), dvi (corpus/pstricks).
 * cold: an empty data folder each run; warm: the data folder of the last run of this <doc> kept
 * (a first, unmeasured launch fills it if it is empty). STARTUP_DIR (default
 * `<tmpdir>/texforge-startup`) holds the data folders, the projects and the traces. Extra
 * environment for the app: STARTUP_ENV='{"NAME":"value"}'. STARTUP_OPEN_AFTER=<ms>: launch with no
 * project and open it that long after the main process started (a first launch, then a project). STARTUP_APP: another build of the app (a
 * directory with package.json and out/, inside the repository). The app must be built.
 */

import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';

import { _electron as electron } from 'playwright-core';

import { APP_DIR, REPO, alive, sleep, strays } from '../smoke/harness.ts';

const electronPath = createRequire(import.meta.url)('electron') as string;
const which = process.argv[2] ?? 'hello';
const mode = (process.argv[3] ?? 'cold') as 'cold' | 'warm';
const runs = Number(process.argv[4] ?? 1);
const root = process.env.STARTUP_DIR ?? path.join(os.tmpdir(), 'texforge-startup');
const APP = process.env.STARTUP_APP ? path.resolve(process.env.STARTUP_APP) : APP_DIR;
/** Open the project this long after launch, through File → Open Folder… (a first launch, then the first project). */
const openAfter = Number(process.env.STARTUP_OPEN_AFTER ?? 0);
const extraEnv = process.env.STARTUP_ENV ? (JSON.parse(process.env.STARTUP_ENV) as Record<string, string>) : {};

const LUA = '% !TeX program = lualatex\n\\documentclass{article}\n\\begin{document}\nHello from Lua\\TeX, in Latin Modern.\n\\end{document}\n';

async function project(dir: string): Promise<string | null> {
  if (which === 'none') return null;
  await rm(dir, { recursive: true, force: true });
  await mkdir(dir, { recursive: true });
  const corpus: Record<string, string> = { hello: 'hello', article: 'article', fontspec: 'fontspec', xelatex: 'article-xelatex', dvi: 'pstricks' };
  if (which === 'lua') await writeFile(path.join(dir, 'main.tex'), LUA);
  else if (corpus[which]) await cp(path.join(REPO, 'corpus', corpus[which]!), dir, { recursive: true });
  else throw new Error(`unknown document ${which}`);
  return dir;
}

interface Trace {
  d: 'recv' | 'send';
  at: number;
  type: string;
  phase?: string;
  detail?: string;
  index?: number;
}

interface Result {
  main: number;
  window: number;
  paint: number | null;
  editor: number | null;
  open: number | null;
  page: number | null;
  drawn: number | null;
  /** STARTUP_OPEN_AFTER: when File → Open Folder… was chosen. */
  clicked?: number;
  statuses: Array<{ at: number; text: string }>;
}

async function once(userData: string, proj: string | null, trace: string): Promise<Result> {
  await rm(trace, { force: true });
  const app = await electron.launch({
    executablePath: electronPath,
    args: proj && !openAfter ? [APP, proj] : [APP],
    cwd: APP_DIR,
    env: { ...process.env, TEXFORGE_HEADLESS: '1', TEXFORGE_HEADLESS_DIALOGS: '1', TEXFORGE_USER_DATA: userData, TEXFORGE_TRACE: trace, ...extraEnv },
    timeout: 60_000,
  });
  const mainPid = app.process().pid;
  try {
    const main = await app.evaluate(() => process.getCreationTime() ?? 0);
    const page = await app.firstWindow();
    const r: Result = { main, window: 0, paint: null, editor: null, open: null, page: null, drawn: null, statuses: [] };
    if (openAfter > 0 && proj) {
      await sleep(Math.max(0, main + openAfter - Date.now()));
      await app.evaluate((_e, dir) => {
        const g = globalThis as unknown as Record<string, unknown>;
        g.texforgePathSeam = () => dir;
        g.texforgePromptSeam = (_p: string, o: { cancelId: number }) => o.cancelId;
      }, proj);
      r.clicked = Date.now();
      await app.evaluate(({ Menu, BrowserWindow }) => {
        const item = Menu.getApplicationMenu()?.getMenuItemById('open-folder');
        item?.click(undefined, BrowserWindow.getAllWindows()[0], undefined);
      });
    }
    const end = Date.now() + 240_000;
    for (;;) {
      const s = await page
        .evaluate(() => {
          const t = performance.timeOrigin + performance.now();
          const fcp = performance.getEntriesByType('paint').find((e) => e.name === 'first-contentful-paint');
          const deep = (sel: string): Element | null => {
            const walk = (r: Document | ShadowRoot): Element | null => {
              const hit = r.querySelector(sel);
              if (hit) return hit;
              for (const el of r.querySelectorAll('*')) if (el.shadowRoot) {
                const x = walk(el.shadowRoot);
                if (x) return x;
              }
              return null;
            };
            return walk(document);
          };
          const ed = deep('[data-testid="editor-text"]');
          const welcome = document.querySelector('.column.welcoming');
          let drawn = false;
          try {
            const viewer = (document.querySelector('[data-testid="viewer"]') as unknown as { texforgeViewer?: { controller: { visibleRange(): { first: number } | null; visibleCoverage(i: number): { covered: boolean } | null } } } | null)?.texforgeViewer?.controller;
            const vis = viewer?.visibleRange();
            drawn = !!vis && viewer!.visibleCoverage(vis.first)?.covered === true;
          } catch {
            drawn = false;
          }
          return { t, origin: performance.timeOrigin, fcp: fcp ? performance.timeOrigin + fcp.startTime : null, editor: !!ed && (ed.textContent ?? '').length > 0, welcome: !!welcome, drawn };
        })
        .catch(() => null);
      if (s) {
        r.window = s.origin;
        if (s.fcp !== null) r.paint ??= s.fcp;
        if ((s.editor || (which === 'none' && s.welcome)) && r.editor === null) r.editor = s.t;
        if (s.drawn && r.drawn === null) r.drawn = s.t;
        if (r.editor !== null && (which === 'none' || (r.drawn !== null && sentPage(trace)))) break;
      }
      if (Date.now() > end) break;
      await sleep(10);
    }
    await sleep(300); // the trace is written every 200 ms
    const lines = existsSync(trace) ? (await readFile(trace, 'utf8')).split('\n').filter(Boolean).map((l) => JSON.parse(l) as Trace) : [];
    r.open = lines.find((l) => l.d === 'recv' && l.type === 'open')?.at ?? null;
    r.page = lines.find((l) => l.d === 'send' && l.type === 'page')?.at ?? null;
    r.statuses = lines.filter((l) => l.d === 'send' && l.type === 'status' && (l.detail || l.phase)).map((l) => ({ at: l.at, text: `${l.phase}${l.detail ? `: ${l.detail}` : ''}` }));
    return r;
  } finally {
    const closing = app.close().catch(() => undefined);
    await Promise.race([closing, sleep(10_000)]);
    for (const pid of [mainPid, ...strays(userData)]) if (pid !== undefined && alive(pid)) process.kill(pid, 'SIGKILL');
  }
}

/** The core has sent a page (the trace is written every 200 ms): a drawn page may be the last session's. */
function sentPage(trace: string): boolean {
  try {
    return readFileSync(trace, 'utf8').includes('"type":"page"');
  } catch {
    return false;
  }
}

const f = (x: number | null, from: number): string => (x === null ? '—' : `${Math.round(x - from)}`);

async function main(): Promise<void> {
  const userData = path.join(root, `data-${which}`);
  const proj = await project(path.join(root, `project-${which}`));
  const trace = path.join(root, `trace-${which}.jsonl`);
  if (mode === 'warm' && !existsSync(path.join(userData, 'texmf-var'))) {
    console.log('(filling the data folder: one launch, not measured)');
    await once(userData, proj, trace);
  }
  const load = (): string => os.loadavg().map((x) => x.toFixed(1)).join(' ');
  console.log(`${which} ${mode}: ms from the main process's creation (load ${load()})`);
  console.log('run  window  paint  editor  open  page  drawn');
  for (let i = 0; i < runs; i++) {
    if (mode === 'cold') await rm(userData, { recursive: true, force: true });
    const r = await once(userData, proj, trace);
    console.log(`${String(i + 1).padStart(3)}  ${f(r.window, r.main).padStart(6)}  ${f(r.paint, r.main).padStart(5)}  ${f(r.editor, r.main).padStart(6)}  ${f(r.open, r.main).padStart(4)}  ${f(r.page, r.main).padStart(4)}  ${f(r.drawn, r.main).padStart(5)}   (load ${load()})`);
    if (r.clicked) console.log(`       opened at ${f(r.clicked, r.main)}: first page ${f(r.page, r.clicked)} ms after`);
    if (process.env.STARTUP_STATUS === '1' || runs === 1) for (const s of r.statuses) console.log(`       ${f(s.at, r.main).padStart(6)}  ${s.text}`);
  }
}

await main();
