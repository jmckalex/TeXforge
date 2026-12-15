/**
 * One keystroke on one timeline, both processes (handover/perf-app.md), from run.ts's tl-* (or
 * any) scenarios: the core hook's message times and the conductor's own keystroke timings, the
 * probe's key, edit and window times.
 *   node test/perf/timeline.ts <doc> <scenario...>      (PERF_RUNS picks the runs directory) Times in ms from the key's keydown; medians over the keys whose edited
 * page was drawn by the keystroke path, split by whether the key landed in an edit pass
 * ('typesetting') or a rerun pass ('settling').
 */
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { analyse } from './analyze.ts';

type Any = Record<string, any>;
import { PERF_DIR } from './paths.ts';

const RUNS = path.join(PERF_DIR, process.env.PERF_RUNS ?? 'runs');
const [doc, ...scenarios] = process.argv.slice(2);
const pct = (xs: number[], p: number): number => {
  const s = xs.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  if (s.length === 0) return NaN;
  return s[Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1))]!;
};
const r1 = (x: number): number => Math.round(x * 10) / 10;

for (const sc of scenarios) {
  const d: Any = JSON.parse(await readFile(path.join(RUNS, doc!, `${sc}.json`), 'utf8'));
  const a = analyse(d);
  const perKey: Any[] = a.perKey ?? a.keys ?? [];
  const files: Any[] = d.out.filter((o: Any) => o.type === 'files');
  const recvs: Any[] = d.core.filter((e: Any) => e.d === 'recv' && e.type === 'files');
  const timings: Any[] = d.core.filter((e: Any) => e.d === 'timing');
  const sends: Any[] = d.core.filter((e: Any) => e.d === undefined && e.type === 'page').sort((x: Any, y: Any) => x.t0 - y.t0);
  // edits: one character, or a refill?
  const editKinds: Record<string, number> = {};
  let refillSpan: number[] = [];
  let refillBefore: number[] = [];
  let lastSingle: number | null = null;
  for (const f of files) {
    const e = (f.edits?.[0] ?? []) as Array<[number, number, string]>;
    if (!Array.isArray(e) || e.length === 0) continue;
    const from = Math.min(...e.map((x) => x[0]));
    const to = Math.max(...e.map((x) => x[1]));
    const ins = e.reduce((n, x) => n + x[2].length, 0);
    const single = e.length === 1 && (ins === 1 || to - from === 1) ;
    const k = single ? 'one character' : `${e.length} edits`;
    editKinds[k] = (editKinds[k] ?? 0) + 1;
    if (single) lastSingle = e[0]![0];
    else {
      refillSpan.push(to - from);
      if (lastSingle !== null) refillBefore.push(lastSingle - from);
    }
  }
  const rows: Any[] = [];
  for (const k of perKey) {
    if (k.editor === undefined || k.toCore === undefined) continue;
    const keyAt = k.at;
    const f = files.find((o) => o.at >= keyAt - 1);
    if (!f) continue;
    const [file, version] = f.changes[0];
    const recv = recvs.find((r) => r.at >= f.at - 1 && (r.versions ?? []).some((x: Any) => x[0] === file && x[1] >= version));
    if (!recv) continue;
    const t = timings.find((x) => x.received >= recv.at - 2 && x.received <= recv.at + 20);
    const firstChanged = sends.find((s) => s.t0 >= recv.at && s.same === false && (s.versions?.[file] ?? -1) >= version);
    const firstAny = sends.find((s) => s.t0 >= recv.at && (s.versions?.[file] ?? -1) >= version);
    const target = t?.page !== undefined ? sends.find((s) => s.t0 >= recv.at && s.index === t.page && (s.versions?.[file] ?? -1) >= version) : undefined;
    const rel = (x: number | undefined) => (x === undefined ? NaN : x - keyAt);
    const row: Any = {
      pass: k.pass,
      fallback: !!k.fallback,
      edits: (f.edits?.[0] ?? []).length,
      filesOut: k.editor,
      coreIn: k.editor + k.toCore,
      received: rel(t?.received),
      applied: rel(t?.applied),
      restored: rel(t?.restored),
      reached: rel(t?.reached),
      shipped: rel(t?.shipped),
      posted: rel(t?.posted),
      restoreMs: t?.restoreMs,
      rollback: t?.rollback,
      points: t?.points,
      engineMs: t?.engineMs,
      held: t?.held,
      abandoned: t?.abandoned,
      targetPage: t?.page,
      firstOut: rel(firstAny?.t0),
      firstOutIndex: firstAny?.index,
      firstChangedOut: rel(firstChanged?.t0),
      firstChangedIndex: firstChanged?.index,
      targetOut: rel(target?.t0),
      pixel: k.pixel,
      page: k.page,
      // the window's side, from the page that got on screen
      sessionToShown: k.session,
      hop: k.hop,
      dispatch: k.dispatch,
      toWorker: k.toWorker,
      workerQueue: k.workerQueue,
      load: k.load,
      draw: k.draw,
      bitmap: k.bitmap,
      back: k.back,
      swap: k.swap,
      frame: k.frame,
    };
    if (k.session !== undefined) row.shownOut = row.coreIn + k.session;
    rows.push(row);
  }
  const groups: Record<string, Any[]> = {};
  for (const r of rows) (groups[`${r.pass ?? '?'}${r.fallback ? ' (fallback)' : ''}`] ??= []).push(r);
  console.log(`\n=== ${doc} ${sc}: ${rows.length} keys; wrap ${JSON.stringify(d.wrap)}; edits ${JSON.stringify(editKinds)}; refill span p50 ${pct(refillSpan, 50)} chars, starts ${pct(refillBefore, 50)} chars before the cursor`);
  const fields = ['filesOut', 'coreIn', 'received', 'applied', 'restored', 'reached', 'firstOut', 'firstChangedOut', 'targetOut', 'shipped', 'posted', 'shownOut', 'pixel', 'restoreMs', 'engineMs', 'points', 'hop', 'dispatch', 'toWorker', 'workerQueue', 'load', 'draw', 'bitmap', 'back', 'swap', 'frame'];
  for (const [g, rs] of Object.entries(groups)) {
    const line = fields.map((fl) => `${fl}=${r1(pct(rs.map((r) => r[fl]), 50))}`).join(' ');
    const rb: Record<string, number> = {};
    for (const r of rs) rb[`${r.rollback}`] = (rb[`${r.rollback}`] ?? 0) + 1;
    const held = rs.filter((r) => r.held).length;
    const tgt: Record<string, number> = {};
    for (const r of rs) {
      const key = r.targetPage === r.firstChangedIndex ? 'target=firstChanged' : 'target≠firstChanged';
      tgt[key] = (tgt[key] ?? 0) + 1;
    }
    console.log(`  [${g}] n=${rs.length} rollback=${JSON.stringify(rb)} held=${held} ${JSON.stringify(tgt)} firstOutIdx p50=${pct(rs.map((r) => r.firstOutIndex), 50)} firstChangedIdx p50=${pct(rs.map((r) => r.firstChangedIndex), 50)} shown p50=${pct(rs.map((r) => r.page), 50)}`);
    console.log(`    p50: ${line}`);
    const p95 = ['pixel', 'shipped', 'shownOut', 'restoreMs'].map((fl) => `${fl}=${r1(pct(rs.map((r) => r[fl]), 95))}`).join(' ');
    console.log(`    p95: ${p95}`);
  }
}
