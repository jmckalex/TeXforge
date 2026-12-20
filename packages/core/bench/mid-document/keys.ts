// Keystrokes in the middle of a long document (handover/perf-mid-document.md). One run:
//
//   node packages/core/bench/mid-document/keys.ts --root DIR [--main main.tex] [--file F]
//     [--at 0.5] [--mode steady|burst|jump] [--keys 60] [--jumpgap 150] [--forward]
//     [--engine pdflatex|lualatex] [--burst 6,35,900] [--label NAME] [--out FILE.json]
//     [--find TEXT]
//
// steady: one key every 150 ms at one place; burst: groups of keys at one place, by default six
// keys 35 ms apart with a group every 900 ms (--burst N,GAP,EVERY: N keys GAP ms apart, a group
// every EVERY ms; 10,30,1170 is ten keys at 30 ms and a pause of 0.9 s); jump: the cursor moves to a new place (a `view`), and one key follows `jumpgap` ms later.
// With --forward, a jump is told as the application tells it: a `forward` request for the place at
// once, and the `view` 150 ms later (unless a key has come first: its own view says where).
// --find types just after the first occurrence of TEXT instead of at a prose line near --at (a
// comment in the preamble, say: every key then runs again from the boot checkpoint).
// Every message is recorded with its time. Per key: the first page message and the first page
// whose bytes differ from what the client holds, pages, bytes and Sync sent (and how many are
// identical to the client's copy), the conductor's timings split (restore, replay, to the page's
// end), event-loop delay, GC pauses, checkpoint sizes, and the settle after the last key.
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { PerformanceObserver, monitorEventLoopDelay } from 'node:perf_hooks';
import type { SessionMessage } from '@texforge/protocol';
import type { KeystrokeTiming } from '../../src/conductor/timings.ts';
import { args, median, openProject, proseOffset, sleep } from './open.ts';

const { opt, flag } = args();
const root = opt('root', '');
const main = opt('main', 'main.tex');
const file = opt('file', main);
const at = Number(opt('at', '0.5'));
const mode = opt('mode', 'steady');
const keys = Number(opt('keys', '60'));
const engine = opt('engine', 'pdflatex') as 'pdflatex' | 'lualatex';
const out = opt('out', '');
const label = opt('label', `${path.basename(root)} ${file} ${at} ${mode}`);
const jumpGap = Number(opt('jumpgap', '150'));
const forwardFirst = flag('forward');
const [burstN, burstGap, burstEvery] = opt('burst', '6,35,900').split(',').map(Number) as [number, number, number];

// ------------------------------------------------------------------ messages, as the client sees them
interface Rec { t: number; type: string; index?: number; bytes: number; hash?: string; from?: number; objects?: number; provisional?: boolean; phase?: string; detail?: string }
const recs: Rec[] = [];
const hashOf = (parts: Uint8Array[], extra: string): string => {
  const h = createHash('sha1');
  for (const p of parts) h.update(p);
  h.update(extra);
  return h.digest('hex').slice(0, 16);
};
function record(m: SessionMessage): void {
  const t = performance.now();
  switch (m.type) {
    case 'page': {
      const o = m.output;
      let bytes = 0;
      let hash = '';
      if (o.kind === 'pdf-objects') {
        bytes = o.own.reduce((n, x) => n + x.bytes.length, 0) + o.inherited.length;
        hash = hashOf(o.own.map((x) => x.bytes), `${o.page} ${o.parent} ${o.needs.join(',')} ${o.inherited} ${m.box.join(',')} ${m.label}`);
      } else if (o.kind === 'pdf-file') {
        bytes = o.bytes.length;
        hash = hashOf([o.bytes], '');
      }
      recs.push({ t, type: 'page', index: m.index, bytes, hash, objects: o.kind === 'pdf-objects' ? o.own.length : 0, provisional: m.provisional === true });
      break;
    }
    case 'resources':
      recs.push({ t, type: 'resources', bytes: m.objects.reduce((n, x) => n + x.bytes.length, 0), objects: m.objects.length });
      break;
    case 'sync':
      recs.push({ t, type: 'sync', index: m.index, bytes: m.records.byteLength, hash: hashOf([new Uint8Array(m.records.buffer, m.records.byteOffset, m.records.byteLength)], m.files.join('|')) });
      break;
    case 'invalidated':
      recs.push({ t, type: 'invalidated', from: m.from, bytes: 0 });
      break;
    case 'status':
      recs.push({ t, type: 'status', phase: m.phase, ...(m.detail ? { detail: m.detail } : {}), bytes: 0 });
      break;
    case 'forward':
      recs.push({ t, type: 'forward', index: m.hits[0]?.page ?? -1, bytes: 0 });
      break;
    default:
      recs.push({ t, type: m.type, bytes: 0 });
  }
}

// ------------------------------------------------------------------ GC pauses
const gcs: Array<{ t: number; ms: number }> = [];
const obs = new PerformanceObserver((list) => {
  for (const e of list.getEntries()) gcs.push({ t: e.startTime, ms: e.duration });
});
obs.observe({ entryTypes: ['gc'] });

const opened = await openProject({ root, main, engine, emit: record });
const { session, settled } = opened;
const c = session.conductor!;
const host = session.host!;
const pages = host.pages.length;

// Typing position and the client's pages.
const text = fs.readFileSync(path.join(root, file), 'utf8');
const find = opt('find', '');
let offset = find ? Buffer.byteLength(text.slice(0, text.indexOf(find) + find.length)) : proseOffset(text, at);
if (find && !text.includes(find)) throw new Error(`no ${JSON.stringify(find)} in ${file}`);
const editLine = text.slice(0, offset).split('\n').length;
const lineCount = text.split('\n').length;
session.receive({ type: 'view', pages: null, cursor: { file, offset }, follow: true });
await sleep(400);
await session.idle();
const targetPage = (() => {
  const n = recs.length;
  session.receive({ type: 'forward', file, offset, id: 77 });
  return recs.slice(n).find((r) => r.type === 'forward')?.index ?? -1;
})();
const jumps: number[] = [];
if (mode === 'jump') for (let k = 0; k < keys; k++) jumps.push(proseOffset(text, 0.05 + (0.9 * k) / keys) + k);
const client = new Map<number, string>();
const clientSync = new Map<number, string>();
for (const r of recs) {
  if (r.type === 'page') client.set(r.index!, r.hash!);
  if (r.type === 'sync') clientSync.set(r.index!, r.hash!);
}

// Checkpoint sizes: pages stored anew by each take (the store's report), and its time.
const takes: Array<{ clock: number; changed: number; giant: boolean; ms: number }> = [];
{
  const store = host.store;
  const orig = store.take.bind(store);
  store.take = (...a: Parameters<typeof store.take>) => {
    const t1 = performance.now();
    const id = orig(...a);
    takes.push({ clock: host.clockNow, changed: store.lastTake?.changedPages ?? -1, giant: store.lastTake?.giant ?? false, ms: performance.now() - t1 });
    return id;
  };
}

const mem0 = process.memoryUsage();
const before = c.timings.length;
const totals0 = { ...host.totals };
const counts0 = JSON.parse(JSON.stringify(c.counts)) as typeof c.counts;
const recStart = recs.length;
const typed = 'the quick brown fox jumps over the lazy dog ';
let version = 0;
const keyTimes: number[] = [];
const late: number[] = [];
const typingStart = performance.now();
const loop = monitorEventLoopDelay({ resolution: 1 });
loop.enable();
const schedule = (k: number) => (mode === 'burst' ? Math.floor(k / burstN) * burstEvery + (k % burstN) * burstGap : mode === 'jump' ? k * (jumpGap + 700) + jumpGap : k * 150);
for (let k = 0; k < keys; k++) {
  if (mode === 'jump') {
    // A click elsewhere, then the key `jumpgap` ms later.
    const due0 = typingStart + k * (jumpGap + 700);
    while (performance.now() < due0) await sleep(Math.max(0, Math.min(5, due0 - performance.now())));
    offset = jumps[k]!;
    if (forwardFirst) {
      const place = offset;
      const key = k;
      session.receive({ type: 'forward', file, offset: place, id: 1000 + k });
      setTimeout(() => {
        if (keyTimes.length <= key) session.receive({ type: 'view', pages: null, cursor: { file, offset: place }, follow: true });
      }, 150);
    } else session.receive({ type: 'view', pages: null, cursor: { file, offset }, follow: true });
  }
  const due = typingStart + schedule(k);
  while (performance.now() < due) await sleep(Math.max(0, Math.min(5, due - performance.now())));
  const ins = new TextEncoder().encode(typed[k % typed.length]!);
  keyTimes.push(performance.now());
  late.push(performance.now() - due);
  session.receive({ type: 'files', changes: [{ file, version: ++version, edits: [{ from: offset, to: offset, insert: ins }] }] });
  offset += ins.length;
  session.receive({ type: 'view', pages: null, cursor: { file, offset }, follow: true });
}
const lastKey = performance.now();
loop.disable();
await sleep(150);
const settledOk = await settled(opened.phase().epoch - 1);
const settleMs = performance.now() - lastKey;
const mem1 = process.memoryUsage();

// ------------------------------------------------------------------ per key
const ts = c.timings.slice(before) as Array<KeystrokeTiming & { changed?: number }>;
const msgs = recs.slice(recStart);
interface KeyRow {
  k: number;
  firstPage: number | null;
  firstChanged: number | null;
  pagesSent: number[];
  identical: number;
  pageBytes: number;
  identicalBytes: number;
  resources: number;
  resourceBytes: number;
  syncBytes: number;
  syncIdentical: number;
  invalidated: number[];
  provisional: number;
  before: number;
  beforeIdentical: number;
  after: number;
  afterIdentical: number;
  lastPage: number | null;
}
const rows: KeyRow[] = [];
for (let k = 0; k < keyTimes.length; k++) {
  const a = keyTimes[k]!;
  const b = k + 1 < keyTimes.length ? keyTimes[k + 1]! : lastKey + 150;
  const row: KeyRow = { k, firstPage: null, firstChanged: null, pagesSent: [], identical: 0, pageBytes: 0, identicalBytes: 0, resources: 0, resourceBytes: 0, syncBytes: 0, syncIdentical: 0, invalidated: [], provisional: 0, before: 0, beforeIdentical: 0, after: 0, afterIdentical: 0, lastPage: null };
  for (const m of msgs) {
    if (m.t < a || m.t >= b) continue;
    if (m.type === 'page') {
      row.pagesSent.push(m.index!);
      row.pageBytes += m.bytes;
      if (m.provisional) row.provisional++;
      row.firstPage ??= m.t - a;
      row.lastPage = m.t - a;
      const same = client.get(m.index!) === m.hash;
      if (mode !== 'jump') {
        if (m.index! < targetPage) (row.before++, same && row.beforeIdentical++);
        else if (m.index! > targetPage) (row.after++, same && row.afterIdentical++);
      }
      if (same) {
        row.identical++;
        row.identicalBytes += m.bytes;
      } else row.firstChanged ??= m.t - a;
      client.set(m.index!, m.hash!);
    } else if (m.type === 'resources') {
      row.resources += m.objects!;
      row.resourceBytes += m.bytes;
    } else if (m.type === 'sync') {
      row.syncBytes += m.bytes;
      if (clientSync.get(m.index!) === m.hash) row.syncIdentical++;
      clientSync.set(m.index!, m.hash!);
    } else if (m.type === 'invalidated') row.invalidated.push(m.from!);
  }
  rows.push(row);
}
// Whether each key arrived while a rerun pass ran (the last status before it says so).
const statusRecs = recs.filter((m) => m.type === 'status');
const inPass = keyTimes.map((a) => {
  const s = statusRecs.filter((m) => m.t < a).at(-1);
  return s !== undefined && s.phase === 'settling' && /pass/.test(s.detail ?? '');
});
const after = msgs.filter((m) => m.t >= lastKey + 150);
const settle = {
  ms: settleMs,
  ok: settledOk,
  pages: after.filter((m) => m.type === 'page').map((m) => m.index!),
  identical: after.filter((m) => m.type === 'page' && client.get(m.index!) === m.hash).length,
  invalidated: after.filter((m) => m.type === 'invalidated').map((m) => m.from!),
  statuses: after.filter((m) => m.type === 'status').map((m) => `${m.phase}${m.detail ? `:${m.detail}` : ''}`),
};

// Checkpoint distance in lines: from the checkpoint restored to the edit, in the edited file.
const journal = host.vfs.journal.entries;
const key = `proj:/p/${file}`;
const starts: number[] = [0];
const tb = Buffer.from(text, 'utf8');
for (let i = 0; i < tb.length; i++) if (tb[i] === 10) starts.push(i + 1);
const lineOf = (s: number) => {
  let lo = 0, hi = starts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (starts[mid]! <= s) lo = mid;
    else hi = mid - 1;
  }
  return lo + 1;
};
const cpLine = (clock: number): number | null => {
  let j = journal.findIndex((e) => e.clock >= clock);
  if (j < 0) j = journal.length;
  for (let i = j - 1; i >= 0; i--) {
    const e = journal[i]!;
    if (e.kind === 'line' && e.file === key) return lineOf(e.s);
  }
  return null;
};
const timingRows = ts.map((t) => ({
  seq: t.seq,
  rollback: t.rollback,
  cpKind: t.cpKind ?? null,
  held: t.held,
  abandoned: t.abandoned,
  page: t.page ?? null,
  wait: t.applied !== undefined ? t.applied - t.received : null,
  restore: t.restoreMs,
  replay: t.reached !== undefined && t.restored !== undefined ? t.reached - t.restored : null,
  toPage: t.reached !== undefined && t.shipped !== undefined ? t.shipped - t.reached : null,
  send: t.posted !== undefined && t.shipped !== undefined ? t.posted - t.shipped : null,
  total: t.posted !== undefined ? t.posted - t.received : t.shipped !== undefined ? t.shipped - t.received : null,
  changed: t.changed !== undefined ? t.changed - t.received : null,
  cpPoints: t.cpClock !== undefined && t.editClock !== undefined ? t.editClock - t.cpClock : null,
  cpLines: t.cpClock !== undefined ? (() => { const l = cpLine(t.cpClock!); return l === null ? null : editLine - l; })() : null,
  points: t.points,
  engineMs: t.engineMs,
}));

const typingGcs = gcs.filter((g) => g.t >= typingStart && g.t <= lastKey + settleMs);
const sorted = (xs: number[]) => [...xs].sort((p, q) => p - q);
const summary = {
  label, root: path.basename(root), file, at, mode, keys, engine, pages, openMs: opened.openMs, editLine, lineCount, targetPage,
  settle,
  mem: { heapBefore: mem0.heapUsed, heapAfter: mem1.heapUsed, rss: mem1.rss, external: mem1.external, arrayBuffers: mem1.arrayBuffers },
  store: host.store.stats(),
  checkpoints: c.checkpoints.length,
  cpKinds: c.checkpoints.reduce((m: Record<string, number>, x) => ((m[x.kind] = (m[x.kind] ?? 0) + 1), m), {}),
  cpSpacing: c.checkpoints.map((x) => ({ kind: x.kind, clock: x.clock, pages: x.pages })),
  gc: { n: typingGcs.length, over10: typingGcs.filter((g) => g.ms > 10).length, max: Math.max(0, ...typingGcs.map((g) => g.ms)), total: typingGcs.reduce((n, g) => n + g.ms, 0) },
  totals: Object.fromEntries(Object.entries(host.totals).map(([k, v]) => [k, v - ((totals0 as Record<string, number>)[k] ?? 0)])),
  counts: { before: counts0, after: c.counts },
  loop: { max: loop.max / 1e6, p99: loop.percentile(99) / 1e6, p90: loop.percentile(90) / 1e6, mean: loop.mean / 1e6 },
  late: { max: Math.max(...late), p95: sorted(late)[Math.floor(late.length * 0.95)], p50: sorted(late)[Math.floor(late.length / 2)] },
  decisions: c.decisions.map((d) => ({ kind: d.kind, pass: d.pass, ...(d.kind === 'rerun' ? { cause: d.cause, changed: d.changed, journalIndex: d.journalIndex } : {}), tools: d.tools })),
  takes,
  timings: timingRows,
  rows,
  inPass,
  passesDuringTyping: statusRecs.filter((m) => m.t >= typingStart && m.t <= lastKey && m.phase === 'settling' && /pass/.test(m.detail ?? '')).length,
};
if (out) fs.writeFileSync(out, JSON.stringify(summary));
console.log(`${label}: ${pages} pages, line ${editLine}/${lineCount}; first changed page p50 ${median(rows.map((r) => r.firstChanged)).toFixed(1)} ms; pages/key p50 ${median(rows.map((r) => r.pagesSent.length))}; identical/key p50 ${median(rows.map((r) => r.identical))}; settle ${settleMs.toFixed(0)} ms`);
obs.disconnect();
session.dispose();
process.exit(0);
