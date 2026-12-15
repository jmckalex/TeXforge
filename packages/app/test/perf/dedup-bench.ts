/**
 * What the sending half of the de-duplication (src/core/dedup.ts) costs: comparing the pages and
 * Syncs one key brings with the copies it holds (and copying those that changed), with the sizes measured in the window (handover/perf-app.md): the 74-page
 * article sends 56 pages (6.8 KB of page bytes at the median) and 56 Syncs (34 KB) a key; the
 * book 31 and 31 (8.3 KB, 34 KB); the PDF-figures document 86 and 86 (2.9 KB, 14 KB).
 *
 *   node packages/app/test/perf/dedup-bench.ts
 *
 * Prints µs per message and ms per key when every message is a re-send and when every one changed
 * (a copy kept of each); also the time to structured-clone the same messages, which is what each
 * one costs on the way out without the de-duplication.
 */

import type { Page, Sync } from '@texforge/protocol';
import { SendDedup } from '../../src/core/dedup.ts';

function bytes(n: number, seed: number): Uint8Array {
  const a = new Uint8Array(n);
  let x = seed | 1;
  for (let i = 0; i < n; i++) {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    a[i] = x & 0xff;
  }
  return a;
}

function messages(pages: number, pageBytes: number, syncBytes: number, epoch: number): Array<Page | Sync> {
  const out: Array<Page | Sync> = [];
  for (let i = 0; i < pages; i++) {
    out.push({
      type: 'page',
      index: i,
      epoch,
      label: String(i + 1),
      box: [0, 0, 612, 792],
      output: { kind: 'pdf-objects', page: 10 + i, parent: 2, own: [{ num: 10 + i, bytes: bytes(200, i) }, { num: 1000 + i, bytes: bytes(pageBytes - 200, i + 7) }], needs: [3, 4, 5, 6], inherited: '' },
      versions: { 'main.tex': epoch },
    });
    out.push({ type: 'sync', index: i, epoch, records: new Float32Array(bytes(syncBytes - (syncBytes % 4), i + 13).buffer), files: ['main.tex'] });
  }
  return out;
}

const cases = [
  { doc: 'article', pages: 56, pageBytes: 6843, syncBytes: 34188 },
  { doc: 'book', pages: 31, pageBytes: 8293, syncBytes: 34176 },
  { doc: 'figures', pages: 86, pageBytes: 2922, syncBytes: 13868 },
];

for (const c of cases) {
  const keys = 40;
  const dedup = new SendDedup();
  const batch = messages(c.pages, c.pageBytes, c.syncBytes, 1);
  for (const m of batch) dedup.outgoing(m); // warm
  dedup.stats.compareMs = 0;
  let cloneMs = 0;
  for (let k = 0; k < keys; k++) {
    for (const m of batch) {
      m.epoch = k + 2;
      dedup.outgoing(m);
    }
    const t0 = performance.now();
    for (const m of batch) structuredClone(m);
    cloneMs += performance.now() - t0;
  }
  const same = dedup.stats.compareMs;
  // every message changed: a different batch each key, each kept as a copy
  const changed = Array.from({ length: 4 }, (_, j) => messages(c.pages, c.pageBytes, c.syncBytes, 100 + j));
  for (const b of changed)
    for (const m of b) {
      const a = m.type === 'page' && m.output.kind === 'pdf-objects' ? m.output.own[1]!.bytes : new Uint8Array((m as Sync).records.buffer);
      a[0] = a[0]! ^ (1 + (m.epoch & 3));
    }
  dedup.stats.compareMs = 0;
  for (let k = 0; k < keys; k++) for (const m of changed[k % 4]!) dedup.outgoing(m);
  const diff = dedup.stats.compareMs;
  const n = keys * batch.length;
  console.log(
    `${c.doc.padEnd(8)} ${c.pages} pages + ${c.pages} Syncs a key: all re-sends ${(same / keys).toFixed(2)} ms a key (${((same / n) * 1000).toFixed(2)} µs a message), all changed ${(diff / keys).toFixed(2)} ms a key; ` +
      `structured clone of the same ${(cloneMs / keys).toFixed(2)} ms a key; ${(dedup.stats.heldBytes / 1e6).toFixed(1)} MB held`,
  );
}
