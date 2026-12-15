// Checkpoint store benchmark (docs/13 M3 gate: 128 MiB, ~1.7 MiB dirty: take <= 8 ms, full restore <= 12 ms).
//
//   node packages/core/bench/checkpoint.bench.ts [rounds=21] [--big]
//
// 1. dense: a 128 MiB image with every byte random (no zero pages: the worst case for comparing and
//    copying), mutated per round as one page of pdfTeX typesetting (bench/synthetic.ts, docs/15 §4).
// 2. pdftex: the spike's real memory after pages 1..24 (bench/build/pdftex/, made by pdftex-dump.mjs).
// 3. --big: a dense 448 MiB image, LuaTeX's size.
// Every timing is repeated; best and median are printed. The machine is shared, so medians move.
import fs from 'node:fs';
import os from 'node:os';
import zlib from 'node:zlib';
import { PagedCheckpointStore } from '../src/checkpoint/index.ts';
import { denseImage, fmt, MiB, PAGE, timeIt, typesetOnePage } from './synthetic.ts';
import type { Timing } from './synthetic.ts';

const ROUNDS = Number(process.argv.find((a) => /^\d+$/.test(a)) ?? 21);
const BIG = process.argv.includes('--big');
const kib = (b: number): string => `${(b / 1024).toFixed(0)} KiB`;
const line = (label: string, t: Timing, extra = ''): void => console.log(`  ${label.padEnd(44)} ${fmt(t)}${extra}`);

console.log(`checkpoint store benchmark — ${new Date().toISOString()}`);
console.log(`${os.cpus()[0]?.model}, ${os.cpus().length} cores, ${(os.totalmem() / 2 ** 30).toFixed(0)} GiB, node ${process.version}, load ${os.loadavg().map((l) => l.toFixed(1)).join(' ')}`);

function denseSection(bytes: number, label: string): void {
  console.log(`\n== ${label}: ${bytes / MiB} MiB, every byte random; ${ROUNDS} rounds of one typeset page each`);
  const store = new PagedCheckpointStore();
  const mem = denseImage(bytes, 3);
  let t0 = performance.now();
  let base = store.take(mem, null);
  console.log(`  first take, no base (allocates and copies everything): ${(performance.now() - t0).toFixed(1)} ms`);
  const ids = [base];
  let seed = 100;

  // take by comparison
  const changed: number[] = [];
  const s0 = store.stats();
  const tTake = timeIt(ROUNDS, () => { base = store.take(mem, base); ids.push(base); changed.push(store.lastTake!.changedPages); },
    () => { typesetOnePage(mem, seed++); });
  const s1 = store.stats();
  line('take, by comparison', tTake, `   [${(changed.reduce((a, b) => a + b, 0) / changed.length * PAGE / MiB).toFixed(2)} MiB changed per take]`);
  console.log(`  ${'stored per take, raw'.padEnd(44)} ${kib((s1.bytesLive - s0.bytesLive) / ROUNDS)} (pages and leaves)`);

  // take with a hint (the M13 card table): only flagged pages are compared
  let cards: Uint8Array = new Uint8Array(0);
  const tHint = timeIt(ROUNDS, () => { base = store.take(mem, base, { cards }); ids.push(base); },
    () => { cards = typesetOnePage(mem, seed++).cards; });
  line('take, with a DirtyHint', tHint);

  // full restore: alternate between an old and the newest checkpoint
  const latest = base;
  const first = ids[1]!;
  let k = 0;
  const tFull = timeIt(ROUNDS, () => { store.restoreUsing('full', k++ % 2 === 0 ? first : latest, mem, null); });
  line('restore, full copy', tFull);
  store.restore(latest, mem, null);

  // differential restores of the checkpoint just taken from, after one page of typesetting
  const tCmp = timeIt(ROUNDS, () => { store.restoreUsing('compare', latest, mem, latest); }, () => { typesetOnePage(mem, seed++); });
  line('restore, by comparison (current known)', tCmp, `   [${kib(store.lastRestore!.bytesWritten)} written]`);
  const tHintR = timeIt(ROUNDS, () => { store.restoreUsing('hint', latest, mem, latest, { cards }); }, () => { cards = typesetOnePage(mem, seed++).cards; });
  line('restore, with a DirtyHint (current known)', tHintR, `   [${kib(store.lastRestore!.bytesWritten)} written]`);
  // differential, to a checkpoint ten takes back
  const back = ids[ids.length - 11]!;
  const tBack = timeIt(ROUNDS, () => { store.restoreUsing('hint', back, mem, latest, { cards }); store.restoreUsing('full', latest, mem, null); },
    () => { cards = typesetOnePage(mem, seed++).cards; });
  const tFullOnly = timeIt(ROUNDS, () => { store.restoreUsing('full', latest, mem, null); });
  console.log(`  ${'restore ten takes back, with a DirtyHint'.padEnd(44)} ~${(tBack.median - tFullOnly.median).toFixed(2)} ms (median, net of a full restore)`);

  // cold storage
  const sBefore = store.stats();
  t0 = performance.now();
  const frozen = store.freezeIdle({ keepRecent: 0 });
  const tFreeze = performance.now() - t0;
  const sAfter = store.stats();
  console.log(`  freezeIdle: ${frozen} made cold in ${tFreeze.toFixed(0)} ms (${(tFreeze / frozen).toFixed(1)} ms each); cold ${kib(sAfter.bytesCold / Math.max(1, frozen))} per checkpoint; live ${(sBefore.bytesLive / MiB).toFixed(0)} -> ${(sAfter.bytesLive / MiB).toFixed(0)} MiB`);
  const worst = ids.map((id) => store.info(id)).sort((a, b) => b.chain - a.chain)[0]!;
  const tCold = timeIt(Math.min(ROUNDS, 9), () => { store.restore(worst.id, mem, null); }, () => { store.freezeIdle({ keepRecent: 0 }); });
  line(`restore of a cold one, chain of ${worst.chain} (thaw + full)`, tCold);
  t0 = performance.now();
  const ser = store.serialize(latest);
  console.log(`  serialize: ${(ser.length / MiB).toFixed(1)} MiB in ${(performance.now() - t0).toFixed(0)} ms (random bytes do not compress)`);
  console.log(`  store: ${JSON.stringify(store.stats())}`);
}

function pdftexSection(): void {
  const dir = new URL('./build/pdftex/', import.meta.url);
  if (!fs.existsSync(dir)) { console.log('\n(pdftex: no images; run node packages/core/bench/pdftex-dump.mjs)'); return; }
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.bin.zst')).sort();
  const images = files.map((f) => zlib.zstdDecompressSync(fs.readFileSync(new URL(f, dir))));
  console.log(`\n== pdftex: ${images.length} images of ${images[0]!.length / MiB} MiB, memory after pages 1..${images.length} of the spike's document`);
  const store = new PagedCheckpointStore();
  const mem = new Uint8Array(images[0]!.length);
  mem.set(images[0]!);
  let base = store.take(mem, null);
  const ids = [base];
  const s0 = store.stats();
  console.log(`  first take: ${(s0.bytesLive / MiB).toFixed(1)} MiB live (${s0.pagesLive} nonzero pages of ${mem.length / PAGE})`);
  // takes along the chain, by comparison; the image is copied in untimed
  const changed: number[] = [];
  let i = 1;
  const tTake = timeIt(images.length - 1, () => { base = store.take(mem, base); ids.push(base); changed.push(store.lastTake!.changedPages); },
    () => { mem.set(images[i++]!); });
  const s1 = store.stats();
  const med = [...changed].sort((a, b) => a - b)[changed.length >> 1]!;
  line('take, by comparison', tTake, `   [median ${(med * PAGE / MiB).toFixed(2)} MiB changed]`);
  console.log(`  ${'stored per take, raw'.padEnd(44)} ${kib((s1.bytesLive - s0.bytesLive) / (images.length - 1))}`);
  // the same chain with exact hints (what write tracking would give), in a second store
  {
    const st = new PagedCheckpointStore();
    const m2 = Uint8Array.from(images[0]!);
    let b = st.take(m2, null);
    let j = 1;
    let cards = new Uint8Array(0);
    const tH = timeIt(images.length - 1, () => { b = st.take(m2, b, { cards }); }, () => {
      const next = images[j++]!;
      cards = new Uint8Array(m2.length / PAGE);
      const a = Buffer.from(m2.buffer);
      for (let o = 0; o < m2.length; o += PAGE) if (a.compare(next, o, o + PAGE, o, o + PAGE) !== 0) cards[o / PAGE] = 1;
      m2.set(next);
    });
    line('take, with an exact DirtyHint', tH);
  }
  let k = 0;
  const tFull = timeIt(ROUNDS, () => { store.restoreUsing('full', ids[k++ % ids.length]!, mem, null); });
  line('restore, full copy (pages 1..24 in turn)', tFull);
  // (untimed) every checkpoint restores to exactly the image it was taken from
  for (let j = 0; j < ids.length; j++) {
    mem.fill(0xee);
    store.restore(ids[j]!, mem, null);
    if (Buffer.compare(mem, images[j]!) !== 0) throw new Error(`pdftex: checkpoint of page ${j + 1} restores wrongly`);
  }
  console.log(`  ${'(all 24 restores checked byte for byte)'.padEnd(44)}`);
  const latest = ids[ids.length - 1]!;
  const prev = ids[ids.length - 2]!;
  store.restore(latest, mem, null);
  const tCmp = timeIt(ROUNDS, () => { store.restoreUsing('compare', latest, mem, latest); }, () => { mem.set(images[images.length - 2]!); });
  line('restore, by comparison (one page back)', tCmp, `   [${kib(store.lastRestore!.bytesWritten)} written]`);
  // differential with the table only: instance at `latest`, target one page back, no writes since
  const tHint = timeIt(ROUNDS, () => { store.restoreUsing('hint', prev, mem, latest, { cards: new Uint8Array(mem.length / PAGE) }); store.restoreUsing('hint', latest, mem, prev, { cards: new Uint8Array(mem.length / PAGE) }); });
  console.log(`  ${'restore, DirtyHint, one page back and forth'.padEnd(44)} best ${(tHint.best / 2).toFixed(2)} ms, median ${(tHint.median / 2).toFixed(2)} ms per restore   [${kib(store.lastRestore!.bytesWritten)} written]`);
  // cold storage on real data
  const sBefore = store.stats();
  const t0 = performance.now();
  const frozen = store.freezeIdle({ keepRecent: 0 });
  const tFreeze = performance.now() - t0;
  const sAfter = store.stats();
  console.log(`  freezeIdle: ${frozen} made cold in ${tFreeze.toFixed(0)} ms (${(tFreeze / frozen).toFixed(1)} ms each); cold ${kib(sAfter.bytesCold / frozen)} per checkpoint (docs/15: ~139 KiB); live ${(sBefore.bytesLive / MiB).toFixed(1)} -> ${(sAfter.bytesLive / MiB).toFixed(1)} MiB`);
  const coldSizes = ids.map((id) => store.info(id)).filter((x) => x.cold).map((x) => x.coldBytes).sort((a, b) => a - b);
  console.log(`  ${'cold size per checkpoint'.padEnd(44)} median ${kib(coldSizes[coldSizes.length >> 1]!)}, min ${kib(coldSizes[0]!)}, max ${kib(coldSizes[coldSizes.length - 1]!)}`);
  const worst = ids.map((id) => store.info(id)).sort((a, b) => b.chain - a.chain)[0]!;
  const tCold = timeIt(9, () => { store.restore(worst.id, mem, null); }, () => { store.freezeIdle({ keepRecent: 0 }); });
  line(`restore of a cold one, chain of ${worst.chain} (thaw + full)`, tCold);
  const t1 = performance.now();
  const ser = store.serialize(latest);
  const tSer = performance.now() - t1;
  const t2 = performance.now();
  const back = new PagedCheckpointStore().deserialize(ser);
  console.log(`  serialize: ${(ser.length / MiB).toFixed(2)} MiB in ${tSer.toFixed(0)} ms; deserialize ${(performance.now() - t2).toFixed(0)} ms (id ${back})`);
  console.log(`  store: ${JSON.stringify(store.stats())}`);
}

denseSection(128 * MiB, 'dense');
pdftexSection();
if (BIG) denseSection(448 * MiB, 'dense, LuaTeX size');
