/**
 * M9 measurements of tfluatex (not a test: run by hand, one at a time, on a quiet machine).
 *
 *   node --expose-gc packages/engine-wasm/test/luatex-measure.ts [lm|garamond|all|lm-long|garamond-long] [--quick]
 *
 * On the spike's two documents (spikeLuaDoc: Latin Modern, 40 sections; EB Garamond and
 * Garamond-Math, 20 sections), second pass, seeded cache tree:
 *
 *  - boot: Engine.create (module compiled once, then cached) and boot (format, Lua, first line);
 *  - time per page (between page yields) and the whole run;
 *  - memory size at boot and at the end;
 *  - memory touched per page: a checkpoint in packages/core's PagedCheckpointStore at the first
 *    quiescent point after each page, against the previous one; the 4 KiB pages stored anew,
 *    median, p90, max; four ways: no mitigation; a full Lua collection just before the preamble
 *    checkpoint (the line boundary after \begin{document}); no checkpoint while the collector is
 *    sweeping (run on in slices of 997 points until it is not); both;
 *  - checkpoint take and restore times in the store (restore into the same instance against the
 *    last checkpoint, and into a fresh instance), and that a fresh instance restored from the store
 *    to page k finishes with the bytes of the whole run;
 *  - the cost of the Lua count hook (patch 0003): the whole run in mode 0 (no hook) against mode
 *    LINES|CLOCK|DIAG (hook), best of three.
 */
import { PagedCheckpointStore } from '../../core/src/checkpoint/index.ts';
import type { CheckpointId } from '@texforge/protocol';
import type { EngineHostState } from '@texforge/protocol';
import type { DirFs, Engine } from '../src/index.ts';
import { TF_MODE_DEFAULT, TfEvent, TfMode } from '../src/index.ts';
import type { Files } from './helpers.ts';
import {
  GARAMOND_PREAMBLE,
  digestMap,
  ensureLuaVar,
  gcNow,
  luaArgs,
  newLuaEngine,
  newLuaFs,
  runLuaWhole,
  spikeLuaDoc,
  vAfter,
} from './luatex-helpers.ts';

const MiB = 2 ** 20;
const quick = process.argv.includes('--quick');
const which = process.argv[2] && !process.argv[2].startsWith('--') ? process.argv[2] : 'all';
const SWEEP = new Set([2, 3, 4, 5]);   // lstate.h: GCSswpallgc .. GCSswpend
const MAX_DEFER = 200_000n;

function pct(xs: number[], p: number): number {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))]!;
}
const med = (xs: number[]) => pct(xs, 50);
const f1 = (x: number) => x.toFixed(1);
const f2 = (x: number) => x.toFixed(2);

async function secondPass(nsec: number, preamble: string): Promise<Files> {
  const doc = { 'doc.tex': spikeLuaDoc(nsec, preamble) };
  const first = await runLuaWhole(doc, 0);
  const files: Files = { ...doc };
  for (const n of ['doc.aux', 'doc.toc', 'doc.out']) {
    const d = first.outputs.get(n);
    if (d) files[n] = d;
  }
  return files;
}

interface Point {
  page: number;
  id: CheckpointId;
  host: EngineHostState;
  fs: ReturnType<DirFs['mark']>;
  memoryBytes: number;
}

interface PageRun {
  pages: number;
  pageMs: number[];
  touched: number[];   // bytes of 4 KiB pages stored anew, per page checkpoint
  takeMs: number[];
  deferredPoints: number[];   // quiescent points run on to leave a sweep
  gcStatesAtPage: number[];
  bootBytes: number;
  endBytes: number;
  outputs: { p: Record<string, string>; v: Record<string, string> };
  store: PagedCheckpointStore;
  points: Point[];
  wholeMs: number;
  luaKiB: number[];
}

/** Run the job page by page, checkpointing into a store; `collect`, `avoidSweep`: the mitigations. */
async function pageRun(files: Files, opts: { collect: boolean; avoidSweep: boolean; keep: number[] }): Promise<PageRun> {
  const dfs = newLuaFs(files);
  const e = await newLuaEngine(dfs, { mode: TF_MODE_DEFAULT });
  e.boot(luaArgs());
  const bootBytes = e.memory.buffer.byteLength;
  const store = new PagedCheckpointStore();
  const begin = (files['doc.tex'] as string).split('\n').findIndex((l) => l.startsWith('\\begin{document}')) + 1;
  // To the first line boundary after \begin{document} (a line read inside an expansion has none): the preamble checkpoint.
  e.ctl.watch = 1;
  const t0 = performance.now();
  for (;;) {
    if (e.run(1 << 20) === 'end') throw new Error('no preamble boundary');
    e.ctl.event = 0;
    if (e.ctl.reason === 'line' && e.ctl.lineNumber > begin && dfs.pathOf(e.ctl.lineHandle) === '/p/doc.tex') break;
  }
  e.ctl.watch = 0;
  if (opts.collect) e.luaGc('collect');
  let last = store.take(new Uint8Array(e.memory.buffer), null);
  const r: PageRun = {
    pages: 0, pageMs: [], touched: [], takeMs: [], deferredPoints: [], gcStatesAtPage: [], bootBytes, endBytes: 0,
    outputs: { p: {}, v: {} }, store, points: [], wholeMs: 0, luaKiB: [],
  };
  let tPage = performance.now();
  for (;;) {
    const s = e.run(1 << 20);
    const ev = e.ctl.event;
    e.ctl.event = 0;
    if (s === 'end') break;
    if (!(ev & TfEvent.PAGE)) continue;
    const now = performance.now();
    r.pageMs.push(now - tPage);
    r.gcStatesAtPage.push(e.luaGc('state'));
    let deferred = 0;
    if (opts.avoidSweep) {
      const c0 = e.ctl.clock;
      // At most MAX_DEFER points: a sweep can last for many pages.
      while (SWEEP.has(e.luaGc('state')) && e.ctl.clock - c0 < MAX_DEFER) {
        if (e.run(997) === 'end') break;
        e.ctl.event = 0;
      }
      deferred = Number(e.ctl.clock - c0);
    }
    r.deferredPoints.push(deferred);
    r.luaKiB.push(e.luaGc('count'));
    const t1 = performance.now();
    const id = store.take(new Uint8Array(e.memory.buffer), last);
    r.takeMs.push(performance.now() - t1);
    r.touched.push(store.lastTake!.changedPages * 4096);
    r.pages = e.ctl.pages;
    if (opts.keep.includes(e.ctl.pages)) {
      store.retain(id);
      r.points.push({ page: e.ctl.pages, id, host: e.hostState(), fs: dfs.mark(), memoryBytes: e.memory.buffer.byteLength });
    }
    if (last !== null) store.release(last);
    last = id;
    tPage = performance.now();
  }
  r.wholeMs = performance.now() - t0;
  r.endBytes = e.memory.buffer.byteLength;
  if (e.finish() > 1) throw new Error('run failed');   // 1: warning_issued
  r.outputs = { p: digestMap(dfs.contents('/p')), v: digestMap(vAfter(dfs)) };
  return r;
}

/** Restore a stored checkpoint into a fresh instance (main never called) and finish. */
async function restoreFresh(files: Files, store: PagedCheckpointStore, pt: Point): Promise<{ ms: number; outputs: PageRun['outputs'] }> {
  const dfs = newLuaFs(files);
  dfs.rollback(pt.fs);
  const e: Engine = await newLuaEngine(dfs, { mode: TF_MODE_DEFAULT });
  const t0 = performance.now();
  e.ensureMemory(pt.memoryBytes);
  store.restore(pt.id, new Uint8Array(e.memory.buffer), null);
  dfs.rollback(pt.fs);
  e.setHostState(pt.host);
  const ms = performance.now() - t0;
  while (e.run(1 << 20) !== 'end') e.ctl.event = 0;
  if (e.finish() > 1) throw new Error('restored run failed');
  return { ms, outputs: { p: digestMap(dfs.contents('/p')), v: digestMap(vAfter(dfs)) } };
}

async function measure(name: string, files: Files, keep: number[]) {
  console.log(`\n=== ${name}`);
  // Boot.
  {
    const boots: number[] = [];
    const creates: number[] = [];
    for (let i = 0; i < 3; i++) {
      const dfs = newLuaFs(files);
      const t0 = performance.now();
      const e = await newLuaEngine(dfs);
      const t1 = performance.now();
      e.boot(luaArgs());
      const t2 = performance.now();
      creates.push(t1 - t0);
      boots.push(t2 - t1);
      gcNow();
    }
    console.log(`boot: Engine.create ${creates.map(f1).join(' / ')} ms (first compiles the module), boot ${boots.map(f1).join(' / ')} ms`);
  }
  // Count hook.
  if (!quick) {
    const t = (mode: number) => async () => {
      const t0 = performance.now();
      const r = await runLuaWhole(files, mode);
      if (r.status !== 0) throw new Error('run failed');
      gcNow();
      return performance.now() - t0;
    };
    const best = async (f: () => Promise<number>) => Math.min(await f(), await f(), await f());
    const m0 = await best(t(0));
    const m1 = await best(t(TfMode.LINES | TfMode.CLOCK | TfMode.DIAG));
    console.log(`whole run, best of 3: mode 0 (no count hook) ${f1(m0)} ms; LINES|CLOCK|DIAG (count hook) ${f1(m1)} ms (${f1((m1 / m0 - 1) * 100)} %)`);
  }
  const variants: [string, { collect: boolean; avoidSweep: boolean }][] = [
    ['no mitigation', { collect: false, avoidSweep: false }],
    ['full collection before the preamble checkpoint', { collect: true, avoidSweep: false }],
    ['no checkpoint mid-sweep', { collect: false, avoidSweep: true }],
    ['both', { collect: true, avoidSweep: true }],
  ];
  let ref: PageRun['outputs'] | undefined;
  for (const [vname, v] of variants) {
    const r = await pageRun(files, { ...v, keep });
    const same = ref === undefined || JSON.stringify(r.outputs) === JSON.stringify(ref);
    ref ??= r.outputs;
    const t = r.touched.map((b) => b / MiB);
    console.log(
      `${vname}: ${r.pages} pages in ${f1(r.wholeMs)} ms; touched per page median ${f2(med(t))} MiB, p90 ${f2(pct(t, 90))}, max ${f2(Math.max(...t))}; ` +
        `sum ${f1(t.reduce((a, b) => a + b, 0))} MiB; pages > 8 MiB: ${t.filter((x) => x > 8).length}; ` +
        `take median ${f2(med(r.takeMs))} ms, max ${f2(Math.max(...r.takeMs))}; outputs ${same ? 'identical to the first variant' : 'DIFFER'}`,
    );
    console.log(`  touched per page (MiB): ${t.map((x) => x.toFixed(1)).join(' ')}`);
    console.log(`  Lua heap at each page (MiB): ${r.luaKiB.map((k) => (k / 1024).toFixed(0)).join(' ')}`);
    if (v.avoidSweep) {
      const d = r.deferredPoints.filter((x) => x > 0);
      console.log(`  deferred ${d.length} of ${r.pages} page checkpoints, by ${d.length ? `${med(d)} points median, ${Math.max(...d)} max` : '-'}; ${d.filter((x) => x >= Number(MAX_DEFER)).length} gave up after ${MAX_DEFER} points`);
    }
    if (vname === 'no mitigation') {
      const ms = r.pageMs;
      console.log(`  time per page: median ${f1(med(ms))} ms, p90 ${f1(pct(ms, 90))}, max ${f1(Math.max(...ms))}; memory ${r.bootBytes / MiB} MiB at boot, ${r.endBytes / MiB} MiB at the end; Lua heap ${med(r.luaKiB) >> 10} MiB median, ${Math.max(...r.luaKiB) >> 10} max`);
    }
    console.log(`  collector state at each page: ${r.gcStatesAtPage.join('')}  (0 propagate, 1 atomic, 2-5 sweep, 6 callfin, 7 pause)`);
    if (vname === 'no mitigation') {
      // Restore from the store: into a fresh instance (full), and check the bytes.
      for (const pt of r.points) {
        const f = await restoreFresh(files, r.store, pt);
        console.log(`  restore page ${pt.page} into a fresh instance: ${f1(f.ms)} ms (${pt.memoryBytes / MiB} MiB), then finished: ${JSON.stringify(f.outputs) === JSON.stringify(r.outputs) ? 'same bytes as the whole run' : 'DIFFERENT BYTES'}`);
        gcNow();
      }
      // Restore into the same kind of instance against a near checkpoint (compare strategy).
      if (r.points.length >= 2) {
        const [a, b] = r.points as [Point, Point];
        const mem = new Uint8Array(new ArrayBuffer(Math.max(a.memoryBytes, b.memoryBytes)));
        r.store.restore(b.id, mem, null);
        const t0 = performance.now();
        const n = r.store.restore(a.id, mem, b.id);
        console.log(`  restore page ${a.page} over page ${b.page} (compare): ${f1(performance.now() - t0)} ms, ${f1(n / MiB)} MiB written`);
      }
      const st = r.store.stats();
      console.log(`  store: ${JSON.stringify({ checkpoints: st.checkpoints, bytesLive: st.bytesLive })}`);
    }
    gcNow();
  }
}

await ensureLuaVar();
if (which === 'lm' || which === 'all') await measure('LuaLaTeX, Latin Modern (spike document, 40 sections)', await secondPass(40, ''), [3, 30]);
gcNow();
if (which === 'lm-long') await measure('LuaLaTeX, Latin Modern (spike document, 200 sections)', await secondPass(200, ''), []);
if (which === 'garamond-long') await measure('LuaLaTeX, EB Garamond + Garamond-Math (spike document, 100 sections)', await secondPass(100, GARAMOND_PREAMBLE), []);
if (which === 'garamond' || which === 'all') await measure('LuaLaTeX, EB Garamond + Garamond-Math (spike document, 20 sections)', await secondPass(20, GARAMOND_PREAMBLE), [2, 20]);
