// Memory instrumentation for measuring LuaLaTeX's peak (the measurement of 2026-12-17).
// Loaded with `node --import ./scripts/lua-memory/instrument.ts`; does nothing unless
// TEXFORGE_MEMLOG names a file, to which it appends one JSON object per line:
//
//   instance   a WebAssembly instance made (which engine, who made it: format, seed, session, export)
//   grow       an instance's memory grown (from, to), with the process's RSS and every live instance
//   collected  an instance's memory collected by V8 (FinalizationRegistry: an upper bound on when)
//   lua        Lua's heap (KiB, collectgarbage("count")) sampled inside a run, from the poll hook
//   take       a checkpoint taken: the store's live, cold and reserved bytes
//   tex        a terminal line starting "TFGC" (a document's own collectgarbage("count") marks)
//   sample     every 200 ms while the event loop is free: RSS, JS heap, external, array buffers
//   mark       the driver's own events (drive.ts)
//
// Nothing here changes what the engines compute, except that reading Lua's count from the poll hook
// calls into the instance (a pure read: tf_lua_gc op 2).
import fs from 'node:fs';
import { performance } from 'node:perf_hooks';

const file = process.env.TEXFORGE_MEMLOG;

type Log = (o: Record<string, unknown>) => void;
declare global {
  // eslint-disable-next-line no-var
  var __memlog: Log | undefined;
  // eslint-disable-next-line no-var
  var __memAlive: (() => { n: number; bytes: number; per: [number, string, number][] }) | undefined;
  // eslint-disable-next-line no-var
  var __memReads: (() => unknown) | undefined;
}

if (file) {
  const fd = fs.openSync(file, 'a');
  const t0 = performance.now();
  const require_ = (await import('node:module')).createRequire(import.meta.url);
const MiB = (b: number) => Math.round(b / 1048576);
  const log: Log = (o) => fs.writeSync(fd, JSON.stringify({ t: Math.round(performance.now() - t0), ...o }) + '\n');
  globalThis.__memlog = log;

  interface Tracked { id: number; label: string; kind: string; mem: WeakRef<WebAssembly.Memory> }
  const tracked = new Map<number, Tracked>();
  const idOf = new WeakMap<WebAssembly.Memory, number>();
  let nextId = 1;
  let pendingLabel = 'other';
  const registry = new FinalizationRegistry<number>((id) => {
    const t = tracked.get(id);
    tracked.delete(id);
    log({ ev: 'collected', id, label: t?.label, rss: MiB(process.memoryUsage.rss()) });
  });
  const alive = () => {
    const per: [number, string, number][] = [];
    let bytes = 0;
    for (const t of tracked.values()) {
      const m = t.mem.deref();
      if (!m) continue;
      per.push([t.id, t.label, MiB(m.buffer.byteLength)]);
      bytes += m.buffer.byteLength;
    }
    return { n: per.length, bytes: MiB(bytes), per };
  };
  globalThis.__memAlive = alive;
  const usage = () => {
    const u = process.memoryUsage();
    return { rss: MiB(u.rss), heap: MiB(u.heapUsed), ext: MiB(u.external), ab: MiB(u.arrayBuffers) };
  };

  const kindOf = (mod: WebAssembly.Module): string => {
    const names = new Set(WebAssembly.Module.exports(mod).map((e) => e.name));
    if (names.has('tf_lua_gc')) return 'luatex';
    if (names.has('tf_xdv_convert')) return 'xetex';
    if (names.has('tf_run')) return 'pdftex';
    return `wasm(${names.size} exports)`;
  };
  const track = (inst: WebAssembly.Instance, mod: WebAssembly.Module | null) => {
    const mem = Object.values(inst.exports).find((v) => v instanceof WebAssembly.Memory) as WebAssembly.Memory | undefined;
    if (!mem) return;
    const id = nextId++;
    const t: Tracked = { id, label: pendingLabel, kind: mod ? kindOf(mod) : '?', mem: new WeakRef(mem) };
    tracked.set(id, t);
    idOf.set(mem, id);
    registry.register(mem, id);
    log({ ev: 'instance', id, label: t.label, kind: t.kind, mib: MiB(mem.buffer.byteLength), ...usage(), alive: alive() });
  };

  const inst = WebAssembly.instantiate.bind(WebAssembly) as (s: unknown, i?: WebAssembly.Imports) => Promise<unknown>;
  (WebAssembly as { instantiate: unknown }).instantiate = async (src: unknown, imports?: WebAssembly.Imports) => {
    const r = await inst(src, imports);
    if (r instanceof WebAssembly.Instance) track(r, src instanceof WebAssembly.Module ? src : null);
    else {
      const x = r as { instance: WebAssembly.Instance; module: WebAssembly.Module };
      track(x.instance, x.module);
    }
    return r;
  };

  const grow = WebAssembly.Memory.prototype.grow;
  WebAssembly.Memory.prototype.grow = function (this: WebAssembly.Memory, delta: number) {
    const from = this.buffer.byteLength;
    const r = grow.call(this, delta);
    const id = idOf.get(this) ?? 0;
    log({ ev: 'grow', id, label: tracked.get(id)?.label, from: MiB(from), to: MiB(this.buffer.byteLength), rss: MiB(process.memoryUsage.rss()), alive: alive() });
    return r;
  };

  const labelFrom = (stack: string): string => {
    for (const [re, l] of [
      [/host\/format\.ts/, 'format'],
      [/host\/luatex-var\.ts/, 'seed'],
      [/session\/export\.ts/, 'export'],
      [/host\/xetex-var\.ts|xetex-seed/, 'xetex-seed'],
      [/oracle\/reference\.ts/, 'reference'],
      [/session\/session\.ts|conductor\//, 'session'],
    ] as const) if (re.test(stack)) return l;
    return 'other';
  };

  const { Engine } = await import('@texforge/engine-wasm');
  type AnyEngine = { kind: string; memory: WebAssembly.Memory; M: { _tf_lua_gc?: (op: number) => number }; state: string };
  const create = Engine.create.bind(Engine);
  (Engine as unknown as { create: unknown }).create = async (opts: Parameters<typeof Engine.create>[0]) => {
    pendingLabel = labelFrom(new Error().stack ?? '');
    const print = opts.print;
    const o = print
      ? {
          ...opts,
          print: (s: string) => {
            if (s.startsWith('TFGC')) log({ ev: 'tex', line: s, lua: null });
            print(s);
          },
        }
      : opts;
    const e = await create(o);
    return e;
  };

  // Lua's heap, read from the poll hook (also called from Lua's count hook during a long Lua call,
  // such as building a font's cache). A pure read; logged when it rises 5 % above the last logged
  // value or every second.
  const luaState = new WeakMap<object, { max: number; last: number; at: number; read: number }>();
  const readLua = (e: AnyEngine, where: string) => {
    if (e.kind !== 'luatex' || typeof e.M?._tf_lua_gc !== 'function') return;
    let s = luaState.get(e);
    const now = performance.now();
    if (!s) luaState.set(e, (s = { max: 0, last: 0, at: 0, read: 0 }));
    if (now - s.read < 10) return;
    s.read = now;
    const kib = e.M._tf_lua_gc(2);
    if (kib < 0) return;
    if (kib > s.max) s.max = kib;
    if (kib > s.last * 1.05 || now - s.at > 1000) {
      s.last = kib;
      s.at = now;
      log({ ev: 'lua', id: idOf.get(e.memory) ?? 0, where, kib, maxKib: s.max, mib: MiB(e.memory.buffer.byteLength), rss: MiB(process.memoryUsage.rss()) });
    }
  };
  const proto = Engine.prototype as unknown as Record<string, (...a: unknown[]) => unknown>;
  const poll = proto.hostPoll!;
  proto.hostPoll = function (this: AnyEngine, ...a: unknown[]) {
    readLua(this, 'poll');
    return poll.apply(this, a);
  };
  const run = proto.run!;
  proto.run = function (this: AnyEngine, ...a: unknown[]) {
    const r = run.apply(this, a);
    if (this.state === 'ready') readLua(this, 'yield');
    return r;
  };

  // Checkpoints: the store's bytes after each take (at most every 100 ms, or when they moved 8 MiB).
  const { PagedCheckpointStore } = await import('../../packages/core/src/checkpoint/store.ts');
  const sp = PagedCheckpointStore.prototype as unknown as Record<string, (...a: unknown[]) => unknown>;
  const take = sp.take!;
  let lastTake = { at: 0, live: 0, n: 0 };
  sp.take = function (this: { stats(): { bytesLive: number; bytesCold: number; bytesReserved: number; checkpoints?: number } }, ...a: unknown[]) {
    const r = take.apply(this, a);
    lastTake.n++;
    const s = this.stats();
    if (process.env.TEXFORGE_MEMLOG_TAKES) {
      // Every take: what it stored; for the first few, how well the whole memory compresses.
      const t = (this as unknown as { lastTake: { pages: number; changedPages: number; giant: boolean; comparedPages: number } | null }).lastTake;
      let z: number | undefined;
      if (lastTake.n <= 3) {
        const m = a[0] as Uint8Array;
        const zlib = require_('node:zlib') as typeof import('node:zlib');
        z = MiB(zlib.zstdCompressSync(Buffer.from(m.buffer, m.byteOffset, m.byteLength), { params: { [zlib.constants.ZSTD_c_compressionLevel]: 1 } }).length);
      }
      log({ ev: 'take1', n: lastTake.n, mem: MiB((a[0] as Uint8Array).byteLength), pages: t?.pages, changed: t?.changedPages, compared: t?.comparedPages, giant: t?.giant, live: MiB(s.bytesLive), cold: MiB(s.bytesCold), zstd1: z });
    }
    const now = performance.now();
    if (now - lastTake.at > 100 || Math.abs(s.bytesLive - lastTake.live) > 8 * 1048576) {
      lastTake = { at: now, live: s.bytesLive, n: lastTake.n };
      log({ ev: 'take', n: lastTake.n, mem: MiB((a[0] as Uint8Array).byteLength), live: MiB(s.bytesLive), cold: MiB(s.bytesCold), reserved: MiB(s.bytesReserved), rss: MiB(process.memoryUsage.rss()) });
    }
    return r;
  };

  // Files the VFS reads whole and keeps (CachedTree, one per EngineHost): totals by extension,
  // and each file of 4 MiB or more with its path.
  const { CachedTree } = await import('../../packages/core/src/vfs/layers.ts');
  const ct = CachedTree.prototype as unknown as Record<string, (...a: unknown[]) => unknown>;
  let fileOf = ct.file!;
  // A what-if (TEXFORGE_MEMLOG_SIMULATE), for estimating fixes, not a fix:
  //   lazy      a tree file's size comes from the disk's stat; its bytes are read only when used
  //             (a stat no longer reads the file)
  //   lazy-lru  the same, and a font file's bytes are kept only while among the last 8 used
  const simulate = process.env.TEXFORGE_MEMLOG_SIMULATE ?? '';
  const sim = { n: 0, bytes: 0 };
  if (simulate === 'lazy' || simulate === 'lazy-lru') {
    const { Content } = await import('../../packages/core/src/vfs/content.ts');
    const { xxh64Hex } = await import('../../packages/core/src/vfs/hash.ts');
    const FONT = /\.(otf|ttf|ttc|otc|pfb|pfa|afm|dfont)$/i;
    const lru: { drop(): void }[] = [];
    const maps = new WeakMap<object, Map<string, unknown>>();
    type Tree = { kind(rel: string): string | null; source: { stat(rel: string): { size: number } | null; read(rel: string): Uint8Array | null } };
    fileOf = function (this: Tree, rel: unknown) {
      let m = maps.get(this);
      if (!m) maps.set(this, (m = new Map()));
      const r = rel as string;
      if (m.has(r)) return m.get(r);
      let c: unknown = null;
      if (this.kind(r) === 'file') {
        const size = this.source.stat(r)?.size ?? 0;
        const src = this.source;
        let bytes: Uint8Array | null = null;
        let hash: string | undefined;
        const keepFew = simulate === 'lazy-lru' && FONT.test(r);
        const entry = { drop: () => void (bytes = null) };
        c = Object.assign(Object.create(Content.prototype), { version: new Content(new Uint8Array(0)).version });
        Object.defineProperties(c, {
          length: { get: () => size },
          bytes: {
            get: () => {
              if (!bytes) {
                bytes = src.read(r) ?? new Uint8Array(0);
                sim.n++;
                sim.bytes += bytes.length;
                if (keepFew) {
                  lru.push(entry);
                  if (lru.length > 8) lru.shift()!.drop();
                }
              }
              return bytes;
            },
          },
          hash: { get: () => (hash ??= xxh64Hex((c as { bytes: Uint8Array }).bytes)) },
        });
      }
      m.set(r, c);
      return c;
    };
    for (const name of ['forget', 'clear']) {
      const f = ct[name]!;
      ct[name] = function (this: object, ...a: unknown[]) {
        const m = maps.get(this);
        if (m) name === 'clear' ? m.clear() : m.delete(a[0] as string);
        return f.apply(this, a);
      };
    }
    log({ ev: 'mark', what: `simulating ${simulate}` });
  }
  const seen = new WeakMap<object, Set<string>>();
  const totals = new Map<string, { n: number; bytes: number }>();
  const byOp = new Map<string, { n: number; bytes: number }>();
  let readTotal = 0;
  // Which VFS operation the engine was in when a file was read whole: a stat (by reason), an open.
  let op = 'other';
  const opened = new Set<string>();
  const lenOf = new Map<string, number>();
  const { Vfs } = await import('../../packages/core/src/vfs/vfs.ts');
  const vp = Vfs.prototype as unknown as Record<string, (...a: unknown[]) => unknown>;
  // What the engine read of the trees' font files through its handles (bytes it asked for).
  const FONTISH = /^\/t\/.*\.(otf|ttf|ttc|otc|pfb|pfa|afm|dfont)$/i;
  const handlePath = new Map<number, string>();
  const engineFontReads = { calls: 0, bytes: 0 };
  {
    const rd = vp.read!;
    vp.read = function (this: unknown, ...a: unknown[]) {
      const n = rd.apply(this, a) as number;
      if (n > 0 && FONTISH.test(handlePath.get(a[0] as number) ?? '')) (engineFontReads.calls++, (engineFontReads.bytes += n));
      return n;
    };
  }
  for (const name of ['stat', 'open', 'readdir']) {
    const f = vp[name]!;
    vp[name] = function (this: unknown, ...a: unknown[]) {
      if (name === 'open' && typeof a[0] === 'string') opened.add(String(a[0]).replace(/^\/t\/\d+\//, ''));
      const outer = op;
      op = name === 'stat' ? `stat:${String(a[1])}` : name;
      try {
        const r = f.apply(this, a);
        if (name === 'open' && typeof r === 'number' && r >= 0) handlePath.set(r, String(a[0]));
        return r;
      } finally {
        op = outer;
      }
    };
  }
  ct.file = function (this: object, rel: unknown) {
    const c = fileOf.call(this, rel) as { length: number } | null;
    let s = seen.get(this);
    if (!s) seen.set(this, (s = new Set()));
    if (c && !s.has(rel as string)) {
      s.add(rel as string);
      const ext = /\.([A-Za-z0-9]+)$/.exec(rel as string)?.[1]?.toLowerCase() ?? '-';
      const x = totals.get(ext) ?? { n: 0, bytes: 0 };
      x.n++;
      x.bytes += c.length;
      totals.set(ext, x);
      const y = byOp.get(op) ?? { n: 0, bytes: 0 };
      y.n++;
      y.bytes += c.length;
      byOp.set(op, y);
      readTotal += c.length;
      lenOf.set(rel as string, c.length);
      if (c.length >= 4 * 1048576 || process.env.TEXFORGE_MEMLOG_READS === "all") log({ ev: 'bigread', path: rel, mib: MiB(c.length), totalMiB: MiB(readTotal), rss: MiB(process.memoryUsage.rss()) });
    }
    return c;
  };
  globalThis.__memReads = () => ({ totalMiB: MiB(readTotal), byExt: [...totals].sort((a, b) => b[1].bytes - a[1].bytes).slice(0, 8).map(([e, x]) => [e, x.n, MiB(x.bytes)]), byOp: [...byOp].map(([e, x]) => [e, x.n, MiB(x.bytes)]), simulated: simulate ? { mode: simulate, reads: sim.n, readMiB: MiB(sim.bytes) } : null, openedOfRead: (() => {
    let n = 0;
    let b = 0;
    for (const [r, l] of lenOf) if (opened.has(r)) (n++, (b += l));
    return [n, MiB(b)];
  })() });

  // Every file read from the disk through fs.readFileSync (the disks of the project, the trees
  // and outside), however many times a file is read.
  const disk = { n: 0, bytes: 0 };
  const rfs = fs.readFileSync;
  (fs as { readFileSync: unknown }).readFileSync = function (this: unknown, ...a: unknown[]) {
    const b = (rfs as (...x: unknown[]) => unknown).apply(this, a);
    if (b instanceof Uint8Array) (disk.n++, (disk.bytes += b.length));
    return b;
  };
  (await import('node:module')).syncBuiltinESMExports();
  const reads0 = globalThis.__memReads!;
  globalThis.__memReads = () => ({ ...(reads0() as object), disk: { reads: disk.n, MiB: MiB(disk.bytes) }, engineFontReads: { calls: engineFontReads.calls, MiB: MiB(engineFontReads.bytes) } });

  const timer = setInterval(() => log({ ev: 'sample', ...usage(), alive: alive() }), 200);
  timer.unref();
  process.on('exit', () => {
    const ru = process.resourceUsage();
    log({ ev: 'exit', maxRssMiB: Math.round(ru.maxRSS / 1024), ...usage(), alive: alive(), takes: lastTake.n, reads: globalThis.__memReads?.() });
  });
}
