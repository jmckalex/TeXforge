/**
 * What run.ts recorded, per scenario (handover/perf-app.md): key to pixel and its split between
 * the processes, messages and how many were identical, the controller's and the workers' work,
 * frames, long tasks, DOM mutations, memory.
 *   node test/perf/analyze.ts [doc ...]   prints a block per scenario, writes <runs>/summary.json
 */
import { readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { PERF_DIR } from './paths.ts';

const RUNS = path.join(PERF_DIR, process.env.PERF_RUNS ?? 'runs');
type Any = Record<string, any>;

const pct = (xs: number[], p: number): number => {
  const s = xs.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  if (s.length === 0) return NaN;
  return s[Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1))]!;
};
const sum = (xs: number[]): number => xs.reduce((a, b) => a + (Number.isFinite(b) ? b : 0), 0);
const r1 = (x: number): number => Math.round(x * 10) / 10;
const r2 = (x: number): number => Math.round(x * 100) / 100;
const stats = (xs: number[]) => ({ n: xs.filter(Number.isFinite).length, p50: r1(pct(xs, 50)), p95: r1(pct(xs, 95)), max: r1(pct(xs, 100)) });
const MB = (b: number): number => Math.round((b / 1e6) * 100) / 100;

export function analyse(d: Any): Any {
  const keys: Any[] = d.keys;
  const out: Any[] = d.out.filter((o: Any) => o.type === 'files');
  const corePort = d.coreIds[d.coreIds.length - 1];
  const msgs: Any[] = d.msgs.filter((m: Any) => m.port === corePort).sort((a: Any, b: Any) => a.seq - b.seq);
  const coreSend: Any[] = d.core.filter((e: Any) => e.d === undefined);
  const conn = Math.max(...coreSend.map((e: Any) => e.c));
  const bySeq = new Map<number, Any>();
  for (const e of coreSend) if (e.c === conn) bySeq.set(e.seq, e);
  const coreRecv: Any[] = d.core.filter((e: Any) => e.d === 'recv' && e.type === 'files');
  for (const m of msgs) m.core = bySeq.get(m.seq);
  const matched = msgs.filter((m) => m.core && m.core.type === m.type).length;

  // ctrl page records in order ↔ page messages in order (every message reaches the controller)
  const ctrlPages: Any[] = d.ctrl.filter((c: Any) => c.type === 'page');
  const msgPages = msgs.filter((m) => m.type === 'page');
  const ctrlByAt = new Map<string, Any>();
  ctrlPages.forEach((c, i) => {
    c.msg = msgPages[i];
    ctrlByAt.set(`${c.index}:${c.at}`, c);
  });
  const versionHash = new Map<string, string>();
  for (const c of ctrlPages) if (c.msg?.core?.h) versionHash.set(`${c.index}:${c.version}`, c.msg.core.h);

  // (page, viewer version) → the source versions it was first made from; frames, for the fallback below
  const srcOf = new Map<string, Record<string, number>>();
  for (const c of ctrlPages) if (!srcOf.has(`${c.index}:${c.version}`)) srcOf.set(`${c.index}:${c.version}`, c.versions ?? {});
  const frameTimes: number[] = d.frames;
  const nextFrame = (t: number): number => {
    let lo = 0;
    let hi = frameTimes.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (frameTimes[mid]! < t) lo = mid + 1;
      else hi = mid;
    }
    return frameTimes[lo] ?? NaN;
  };
  // ---- per key: key to glyph, key to pixel
  const perKey: Any[] = [];
  for (const k of keys) {
    const f = out.find((o) => o.at >= k.start - 1);
    const row: Any = { at: k.at, key: k.key, input: k.start - k.at, glyph: k.frame !== undefined ? k.frame - k.at : NaN };
    if (f) {
      const [file, version] = f.changes[0];
      row.editor = f.at - k.at;
      const recv = coreRecv.find((r) => r.at >= f.at - 1 && (r.versions ?? []).some((x: Any) => x[0] === file && x[1] >= version));
      if (recv) {
        row.toCore = recv.at - f.at;
        const st = coreSend.find((e: Any) => e.type === 'status' && e.t0 >= recv.at);
        row.pass = st?.phase;
      }
      // the first new raster on screen of a page made from this version or a later one
      let best: Any | null = null;
      for (const m of d.metrics as Any[]) {
        if (m.frameAt === undefined || m.arrivedAt < f.at) continue;
        const c = ctrlByAt.get(`${m.index}:${m.arrivedAt}`);
        const v = c?.versions?.[file];
        if (v === undefined || v < version) continue;
        if (!best || m.frameAt < best.frameAt) best = { ...m, c };
      }
      if (!best) {
        // drawn without a keystroke-path metric (a page barely on screen gets a whole-page drawing):
        // the first bitmap of a version made from this edit, and the frame after it
        let b0: Any | null = null;
        for (const b of d.bitmaps as Any[]) {
          if (!b.t || b.at < f.at) continue;
          const v = srcOf.get(`${b.index}:${b.version}`)?.[file];
          if (v === undefined || v < version) continue;
          if (!b0 || b.at < b0.at) b0 = b;
        }
        if (b0) {
          row.pixel = nextFrame(b0.at) - k.at;
          row.page = b0.index;
          row.fallback = true;
        }
      }
      if (best) {
        row.pixel = best.frameAt - k.at;
        row.page = best.index;
        const msg = best.c?.msg;
        const core = msg?.core;
        if (recv && core) row.session = core.t0 - recv.at;
        if (core && msg) {
          row.post = core.t1 - core.t0;
          row.hop = msg.at - core.t1;
          row.dispatch = best.arrivedAt - msg.at;
        }
        row.toWorker = best.postedAt - best.arrivedAt;
        const t = best.timings ?? {};
        row.workerQueue = t.startedAt - (t.arrivedAt ?? best.postedAt);
        row.load = t.loadedAt - t.startedAt;
        row.draw = t.drawnAt - t.loadedAt;
        row.bitmap = t.postedAt - t.drawnAt;
        row.back = best.gotAt - t.postedAt;
        row.swap = best.swappedAt - best.gotAt;
        row.frame = best.frameAt - best.swappedAt;
      }
    }
    perKey.push(row);
  }
  const nk = keys.length || 1;

  // ---- messages
  const byType = (t: string) => msgs.filter((m) => m.type === t);
  const pages = byType('page');
  const syncs = byType('sync');
  const res = byType('resources');
  const msgStats = (list: Any[]) => {
    const same = list.filter((m) => m.core?.same);
    return {
      perKey: r1(list.length / nk),
      samePct: list.length ? Math.round((100 * same.length) / list.length) : 0,
      MBperKey: MB(sum(list.map((m) => m.bytes)) / nk),
      sameMBperKey: MB(sum(same.map((m) => m.bytes)) / nk),
      hop: stats(list.filter((m) => m.core).map((m) => m.at - m.core.t1)),
      postMsPerKey: r1(sum(list.filter((m) => m.core).map((m) => m.core.t1 - m.core.t0)) / nk),
      deserMsPerKey: r1(sum(list.map((m) => m.deser)) / nk),
      handlerMsPerKey: r1(sum(list.map((m) => sum(m.h))) / nk),
    };
  };
  const provSame = pages.filter((m) => m.core && m.core.same && !m.core.sameProv).length;
  const resObj = res.map((m) => m.core).filter(Boolean);

  // ---- work
  const ctrlStats = (list: Any[]) => ({ n: list.length, msPerKey: r1(sum(list.map((c) => c.ms)) / nk), p95: r1(pct(list.map((c) => c.ms), 95)) });
  const prevVersion = new Map<number, number>();
  const ctrlChanged: Any[] = [];
  const ctrlSame: Any[] = [];
  for (const c of ctrlPages) {
    (prevVersion.get(c.index) === c.version ? ctrlSame : ctrlChanged).push(c);
    prevVersion.set(c.index, c.version);
  }
  const workers: Any[] = d.worker;
  const reqs = workers.flatMap((w) => (w.req ?? []).map((q: Any[]) => ({ at: w.at, index: q[0], version: q[1], scale: q[2], px: q[3], prio: q[4] })));
  const bitmaps: Any[] = d.bitmaps.filter((b: Any) => b.t);
  // a raster is redundant when what it draws is what the bitmap it replaces drew (same page, scale, size, content)
  const lastDrawn = new Map<string, { version: number; h?: string }>();
  let sameVersionAgain = 0;
  let sameContentAgain = 0;
  for (const b of bitmaps) {
    const key = `${b.index}:${b.scale}:${b.px}`;
    const h = versionHash.get(`${b.index}:${b.version}`);
    const last = lastDrawn.get(key);
    if (last && last.version === b.version) sameVersionAgain++;
    else if (last && h && last.h === h) sameContentAgain++;
    lastDrawn.set(key, { version: b.version, h });
  }
  // frames
  const frames: number[] = d.frames;
  const gaps = frames.slice(1).map((t, i) => t - frames[i]!);
  const med = pct(gaps, 50);
  let dropped = 0;
  for (const g of gaps) if (g > 1.5 * med) dropped += Math.round(g / med) - 1;
  const span = (d.end - d.start) / 1000;
  const loafs: Any[] = d.loafs.filter((l: Any) => l.ms >= 50);
  const scriptTotals = new Map<string, number>();
  for (const l of loafs) for (const s of l.scripts) scriptTotals.set(`${s.type}:${s.inv}:${s.src}`, (scriptTotals.get(`${s.type}:${s.inv}:${s.src}`) ?? 0) + s.ms);
  const topScripts = [...scriptTotals].sort((a, b) => b[1] - a[1]).slice(0, 6).map(([k, v]) => `${r1(v)} ms ${k}`);
  const memType = (list: Any[]) => {
    const o: Record<string, number> = {};
    for (const m of list) o[m.type + (m.name ? `:${m.name}` : '')] = (o[m.type + (m.name ? `:${m.name}` : '')] ?? 0) + Math.round(m.ws / 1024);
    return o;
  };
  const heap = (d.mem as Any[]).map((m) => m.used);
  const typed = perKey.filter((k) => k.key !== undefined);
  const pick = (f: string) => typed.map((k) => k[f] as number);
  return {
    doc: d.doc,
    name: d.name,
    cpu: d.cpu,
    env: d.env,
    keys: keys.length,
    matched: `${matched}/${msgs.length}`,
    keyToPixel: stats(pick('pixel')),
    keyToPixelByPass: Object.fromEntries(['typesetting', 'settling'].map((ph) => [ph, stats(typed.filter((k) => k.pass === ph).map((k) => k.pixel))])),
    pixelMissing: typed.filter((k) => !Number.isFinite(k.pixel)).length,
    pixelFromBitmap: typed.filter((k) => k.fallback).length,
    keyToGlyph: stats(pick('glyph')),
    inputDelay: stats(pick('input')),
    split: Object.fromEntries(['editor', 'toCore', 'session', 'post', 'hop', 'dispatch', 'toWorker', 'workerQueue', 'load', 'draw', 'bitmap', 'back', 'swap', 'frame'].map((f) => [f, r1(pct(pick(f), 50))])),
    split95: Object.fromEntries(['session', 'hop', 'dispatch', 'toWorker', 'workerQueue', 'load', 'draw', 'swap', 'frame'].map((f) => [f, r1(pct(pick(f), 95))])),
    pages: { ...msgStats(pages), provisionalThenSame: provSame },
    syncs: msgStats(syncs),
    resources: { perKey: r1(res.length / nk), objectsPerKey: r1(sum(resObj.map((e) => e.objects)) / nk), MBperKey: MB(sum(res.map((m) => m.bytes)) / nk), sameMBperKey: MB(sum(resObj.map((e) => e.sameBytes)) / nk), deserMsPerKey: r1(sum(res.map((m) => m.deser)) / nk), handlerMsPerKey: r1(sum(res.map((m) => sum(m.h))) / nk) },
    allMsgs: { perKey: r1(msgs.length / nk), dispatchMsPerKey: r1(sum(msgs.map((m) => m.deser + sum(m.h))) / nk) },
    // the link's de-duplication (core/dedup.ts): its time in the core (comparing, copying), and the markers it sent
    dedup: { msPerKey: r2(sum(coreSend.filter((e) => e.c === conn).map((e) => e.dd ?? 0)) / nk), markersPerKey: r1(msgs.filter((m) => m.marker).length / nk) },
    ctrl: { pageChanged: ctrlStats(ctrlChanged), pageSame: ctrlStats(ctrlSame), sync: ctrlStats(d.ctrl.filter((c: Any) => c.type === 'sync')), resources: ctrlStats(d.ctrl.filter((c: Any) => c.type === 'resources')), other: ctrlStats(d.ctrl.filter((c: Any) => !['page', 'sync', 'resources'].includes(c.type))) },
    toWorkers: {
      pagePostsPerKey: r1(workers.filter((w) => w.type === 'page').length / nk),
      pageMBperKey: MB(sum(workers.filter((w) => w.type === 'page').map((w) => w.bytes ?? 0)) / nk),
      resourcesMBperKey: MB(sum(workers.filter((w) => w.type === 'resources').map((w) => w.bytes ?? 0)) / nk),
      requestsPerKey: r1(reqs.length / nk),
      byPriority: Object.fromEntries([0, 1, 2, 3].map((pr) => [pr, { n: reqs.filter((q) => q.prio === pr).length, Mpx: r1(sum(reqs.filter((q) => q.prio === pr).map((q) => q.px)) / 1e6) }])),
    },
    rasters: {
      perKey: r1(bitmaps.length / nk),
      MpxPerKey: r1(sum(bitmaps.map((b) => b.px)) / 1e6 / nk),
      load: stats(bitmaps.map((b) => b.t.loadedAt - b.t.startedAt)),
      draw: stats(bitmaps.map((b) => b.t.drawnAt - b.t.loadedAt)),
      workerMsPerKey: r1(sum(bitmaps.map((b) => b.t.postedAt - b.t.startedAt)) / nk),
      mainMsPerBitmap: r1(pct(bitmaps.map((b) => b.ms), 50)),
      sameVersionAgain,
      sameContentAgain,
      dropped: sum(d.bitmaps.filter((b: Any) => b.dropped).map((b: Any) => b.dropped)),
    },
    frames: { medianMs: r1(med), dropped, droppedPerSec: r1(dropped / span), longestGap: r1(Math.max(...gaps)) },
    longtasks: { n: d.longtasks.length, totalMs: Math.round(sum(d.longtasks.map((l: Any) => l.ms))), max: Math.round(Math.max(0, ...d.longtasks.map((l: Any) => l.ms))) },
    loaf: { n: loafs.length, blockingMs: Math.round(sum(loafs.map((l) => l.block))), renderMs: Math.round(sum(loafs.map((l) => l.render))), top: topScripts },
    domMutationsPerKey: d.mut ? Object.fromEntries(Object.entries(d.mut).map(([k, v]) => [k, r1((v as number) / nk)])) : null,
    mainLag: { n: d.lag.length, max: Math.round(Math.max(0, ...d.lag.map((l: Any) => l[1]))) },
    memKB: { before: memType(d.memBefore), after: memType(d.memAfter) },
    heapMB: heap.length ? [MB(heap[0]), MB(heap[heap.length - 1])] : null,
    soak: d.soakMem ? d.soakMem.map((s: Any) => ({ keys: s.keys, heapMB: MB(s.heap), app: memType(s.app) })) : undefined,
    perKey,
  };
}

if (process.argv[1]?.endsWith('analyze.ts')) await cli();
async function cli(): Promise<void> {
const docs = process.argv.slice(2);
const all: Any[] = [];
for (const doc of docs.length ? docs : await readdir(RUNS)) {
  const dir = path.join(RUNS, doc);
  let files: string[] = [];
  try {
    files = (await readdir(dir)).filter((f) => f.endsWith('.json') && !f.startsWith('summary'));
  } catch {
    continue;
  }
  for (const f of files.sort()) {
    const d = JSON.parse(await readFile(path.join(dir, f), 'utf8'));
    const s = analyse(d);
    all.push(s);
    const { perKey, ...rest } = s;
    console.log(JSON.stringify(rest, null, 1).replace(/\n\s*/g, ' ').slice(0, 6000));
    console.log('');
  }
}
await writeFile(path.join(RUNS, 'summary.json'), JSON.stringify(all, null, 1));
}
