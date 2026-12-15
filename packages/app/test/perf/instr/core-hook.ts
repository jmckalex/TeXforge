/**
 * Measurement hook for the core process (handover/perf-app.md; bundled in front of src/core/main.ts
 * by test/perf/build.ts, never into the app).
 * With PERF_CORE_LOG=<file>, every message the core posts to a window is timed (postMessage
 * itself: serialisation and enqueue), sized (bytes of its byte arrays) and, off the send path,
 * hashed, to tell whether the window already holds exactly those bytes (the last Page or Sync
 * sent for that index; a shared object by number). Received client messages are logged too.
 * One JSON line per message, buffered and written every 250 ms. The conductor's own keystroke
 * timings (docs/07 §9: received, applied, restored, reached, shipped, posted) are written too, in
 * the same clock, once complete: the conductor is found by wrapping its public `filesChanged`.
 */
import { createHash } from 'node:crypto';
import { appendFileSync } from 'node:fs';

import { conductor } from '@texforge/core';
import { SendDedup } from '../../../src/core/dedup.ts';

const file = process.env.PERF_CORE_LOG;
const now = (): number => performance.timeOrigin + performance.now();

let lines: string[] = [];
let timer: ReturnType<typeof setTimeout> | null = null;
function flush(): void {
  timer = null;
  if (!file || lines.length === 0) return;
  const out = lines.join('\n') + '\n';
  lines = [];
  try {
    appendFileSync(file, out);
  } catch {
    /* never break the core */
  }
}
function push(e: Record<string, unknown>): void {
  lines.push(JSON.stringify(e));
  timer ??= setTimeout(flush, 250);
}

type Any = Record<string, any>;

interface Queued {
  c: number;
  seq: number;
  t0: number;
  t1: number;
  m: Any;
  /** Time the de-duplication took to decide on this message (ms), before it was posted. */
  dd: number;
}

// The de-duplication's own time (comparing, copying), charged to the message it posts first.
let dedupMs = 0;
{
  const proto = SendDedup.prototype as unknown as { outgoing(m: unknown): unknown };
  const outgoing = proto.outgoing;
  proto.outgoing = function (this: unknown, m: unknown) {
    const t0 = now();
    const r = outgoing.call(this, m);
    dedupMs += now() - t0;
    return r;
  };
}

function hashPage(m: Any): { h: string; bytes: number } {
  const h = createHash('sha1');
  let bytes = 0;
  const o = m.output ?? {};
  h.update(JSON.stringify([m.box, o.kind, o.page, o.parent, o.inherited, o.needs, o.pageInFile]));
  if (o.kind === 'pdf-objects') {
    for (const x of o.own ?? []) {
      h.update(String(x.num));
      h.update(x.bytes);
      bytes += x.bytes.byteLength;
    }
  } else if (o.kind === 'svg' && o.svg) {
    h.update(o.svg);
    bytes += o.svg.byteLength;
  } else if (o.kind === 'pdf-file' && o.bytes) {
    h.update(o.bytes);
    bytes += o.bytes.byteLength;
  }
  return { h: h.digest('hex').slice(0, 16), bytes };
}

function hashSync(m: Any): { h: string; bytes: number } {
  const h = createHash('sha1');
  const r = m.records as Float32Array;
  h.update(new Uint8Array(r.buffer, r.byteOffset, r.byteLength));
  h.update(JSON.stringify(m.files));
  return { h: h.digest('hex').slice(0, 16), bytes: r.byteLength + JSON.stringify(m.files).length };
}

if (file) {
  const pp = process.parentPort as unknown as { on(ev: string, fn: (e: Any) => void): unknown };
  const on = pp.on.bind(pp);
  pp.on = (ev: string, fn: (e: Any) => void) =>
    on(
      ev,
      ev === 'message'
        ? (e: Any) => {
            const port = e.ports?.[0];
            if (port && e.data?.type === 'connect') instrument(port, e.data.id as number);
            fn(e);
          }
        : fn,
    );
}

function instrument(port: Any, c: number): void {
  const post = port.postMessage.bind(port);
  let seq = 0;
  const lastPage = new Map<number, { h: string; prov: boolean }>();
  const lastSync = new Map<number, string>();
  const lastObj = new Map<number, string>();
  const lastOwn = new Map<number, unknown[]>();
  const lastRecords = new Map<number, unknown>();
  let queue: Queued[] = [];
  let scheduled = false;
  const work = (): void => {
    scheduled = false;
    const q = queue;
    queue = [];
    for (const { c, seq, t0, t1, m, dd } of q) {
      const e: Any = { c, seq, t0, t1, type: m.type };
      if (dd > 0) e.dd = dd;
      if ('epoch' in m) e.epoch = m.epoch;
      if (m.type === 'same-page' || m.type === 'same-sync') {
        // a de-duplicated link's marker (core/dedup.ts): the page or Sync the window holds already
        e.type = m.type === 'same-page' ? 'page' : 'sync';
        e.marker = true;
        e.index = m.index;
        e.bytes = 0;
        e.same = true;
        if (m.type === 'same-page') {
          e.prov = m.provisional === true;
          e.versions = m.versions;
          const was = lastPage.get(m.index);
          e.sameProv = was?.prov === e.prov;
          e.h = was?.h;
          if (was) lastPage.set(m.index, { h: was.h, prov: e.prov });
        } else e.h = lastSync.get(m.index);
      } else if (m.type === 'page') {
        const { h, bytes } = hashPage(m);
        const prov = m.provisional === true;
        const was = lastPage.get(m.index);
        e.index = m.index;
        e.prov = prov;
        e.bytes = bytes;
        e.kind = m.output?.kind;
        e.versions = m.versions;
        e.same = was?.h === h; // the window holds these bytes already
        e.sameProv = was?.h === h && was.prov === prov;
        e.h = h;
        // the same array objects as the last page of this index? (a reference check would then do)
        const prevOwn = lastOwn.get(m.index);
        const own = (m.output?.own ?? []).map((x: Any) => x.bytes);
        e.sameRef = prevOwn !== undefined && own.length > 0 && own.length === prevOwn.length && own.every((b: unknown, i: number) => b === prevOwn[i]);
        lastOwn.set(m.index, own);
        if (prov && m.output?.kind === 'pdf-objects') {
          // what the page refers to without carrying it: the object the engine has not written yet
          const o = m.output;
          const present = new Set<number>([o.parent, o.page, ...(o.needs ?? []), ...o.own.map((x: Any) => x.num)]);
          const dangling = new Map<number, string>();
          for (const x of o.own) {
            const all = Buffer.from(x.bytes.buffer, x.bytes.byteOffset, Math.min(x.bytes.byteLength, 8192)).toString('latin1');
            const text = all.split(/\bstream\r?\n/)[0]!; // the dictionary, not a content stream
            for (const mm of text.matchAll(/(?<![\d.])(\d+) 0 R(?![A-Za-z])/g)) {
              const n = Number(mm[1]);
              if (n > 0 && !present.has(n) && !dangling.has(n)) dangling.set(n, `obj ${x.num}: …${text.slice(Math.max(0, mm.index! - 60), mm.index! + mm[0].length).replace(/\s+/g, ' ')}`);
            }
          }
          e.dangling = [...dangling.entries()].slice(0, 4);
        }
        lastPage.set(m.index, { h, prov });
      } else if (m.type === 'sync') {
        const { h, bytes } = hashSync(m);
        e.index = m.index;
        e.bytes = bytes;
        e.same = lastSync.get(m.index) === h;
        e.sameRef = lastRecords.get(m.index) === m.records;
        lastRecords.set(m.index, m.records);
        lastSync.set(m.index, h);
      } else if (m.type === 'resources') {
        let bytes = 0;
        let same = 0;
        let sameBytes = 0;
        for (const o of m.objects ?? []) {
          const hh = createHash('sha1').update(o.bytes).digest('hex').slice(0, 16);
          bytes += o.bytes.byteLength;
          if (lastObj.get(o.num) === hh) {
            same++;
            sameBytes += o.bytes.byteLength;
          }
          lastObj.set(o.num, hh);
        }
        e.objects = m.objects?.length ?? 0;
        e.bytes = bytes;
        e.sameObjects = same;
        e.sameBytes = sameBytes;
      } else if (m.type === 'status') {
        e.phase = m.phase;
        e.current = m.current;
        e.total = m.total;
      } else if (m.type === 'invalidated') {
        e.from = m.from;
        e.total = m.total;
      } else if (m.type === 'diagnostics') {
        e.items = m.items?.length ?? 0;
      } else if (m.type === 'forward') {
        e.id = m.id;
        e.hits = (m.hits ?? []).slice(0, 3).map((h: Any) => [h.page, Math.round(h.rect?.[1] ?? -1)]);
      }
      push(e);
    }
  };
  port.postMessage = (m: Any, ...rest: unknown[]) => {
    const t0 = now();
    const r = post(m, ...rest);
    const t1 = now();
    queue.push({ c, seq: seq++, t0, t1, m, dd: dedupMs });
    dedupMs = 0;
    if (!scheduled) {
      scheduled = true;
      setImmediate(work);
    }
    return r;
  };
  port.on('message', (e: Any) => {
    const d = e.data as Any;
    push({ c, d: 'recv', at: now(), type: d?.type, ...(d?.type === 'files' ? { versions: d.changes?.map((x: Any) => [x.file, x.version]) } : {}) });
  });
}

// the conductor's own keystroke timings, once complete, in absolute ms
if (file) {
  const conductors = new Set<{ timings: Any[] }>();
  const proto = conductor.Conductor.prototype as unknown as { filesChanged(this: { timings: Any[] }, ...a: unknown[]): unknown };
  const filesChanged = proto.filesChanged;
  proto.filesChanged = function (this: { timings: Any[] }, ...a: unknown[]) {
    conductors.add(this);
    return filesChanged.apply(this, a);
  };
  const written = new WeakSet<object>();
  const O = performance.timeOrigin;
  const abs = (x: unknown) => (typeof x === 'number' ? O + x : undefined);
  setInterval(() => {
    const t = performance.now();
    for (const c of conductors) {
      for (const k of c.timings.slice(-500)) {
        if (written.has(k)) continue;
        if (k.posted === undefined && !k.abandoned && t - k.received <= 10_000) continue;
        written.add(k);
        push({ d: 'timing', seq: k.seq, received: abs(k.received), applied: abs(k.applied), restored: abs(k.restored), reached: abs(k.reached), shipped: abs(k.shipped), posted: abs(k.posted), restoreMs: k.restoreMs, rollback: k.rollback, cpKind: k.cpKind, cpClock: k.cpClock, editClock: k.editClock, points: k.points, engineMs: k.engineMs, abandoned: k.abandoned, held: k.held, page: k.page });
      }
    }
  }, 200).unref();
}

process.on('exit', flush);
