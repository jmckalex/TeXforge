// What checkpoints cost in memory (handover/perf-mid-document.md, P1):
//
//   node packages/core/bench/mid-document/memory.ts --root DIR [--main main.tex] [--file F]
//     [--at 0.5] [--lines 12] [--engine E]
//
// Opens the project and reports, per checkpoint kind, how many the conductor holds and the bytes
// each holds of its own (the store's `info`: pages it does not share with its parent, or their
// compressed size when cold), with the store's live and cold totals. Then inserts a block of prose
// at a paragraph start near `at` (page breaks and labels move, so a rerun pass follows), samples
// the store every 5 ms until settled, and reports its peak: during a pass the checkpoints of the
// timeline it made way for are kept beside its own (docs/05 §6).
import fs from 'node:fs';
import path from 'node:path';
import { args, openProject, paragraphStart, sleep } from './open.ts';

const { opt } = args();
const root = opt('root', '');
const main = opt('main', 'main.tex');
const file = opt('file', main);
const engine = opt('engine', 'pdflatex') as 'pdflatex' | 'lualatex';
const MiB = 1024 * 1024;

const opened = await openProject({ root, main, engine, emit: () => {} });
const c = opened.session.conductor!;
const h = opened.session.host!;
const report = (label: string) => {
  const by = new Map<string, { n: number; own: number }>();
  for (const cp of c.checkpoints) {
    const x = by.get(cp.kind) ?? { n: 0, own: 0 };
    const i = h.store.info(cp.id);
    x.n++;
    x.own += i.cold ? i.coldBytes : i.ownBytes;
    by.set(cp.kind, x);
  }
  const st = h.store.stats();
  console.log(
    `${label}: store ${(st.bytesLive / MiB).toFixed(1)} MiB live, ${(st.bytesCold / MiB).toFixed(1)} MiB cold, ${st.checkpoints} checkpoints; ` +
      [...by].map(([k, x]) => `${k} ${x.n} (${(x.own / MiB).toFixed(1)} MiB own)`).join(', '),
  );
};
report('open');

const text = fs.readFileSync(path.join(root, file), 'utf8');
let offset = paragraphStart(text, Number(opt('at', '0.5')));
opened.session.receive({ type: 'view', pages: null, cursor: { file, offset }, follow: true });
await sleep(1500);
await opened.settled(-1);
report('settled, cursor prepared');
const words = 'the result follows from the lemma above by a direct argument that we omit here because it is routine and long'.split(' ');
let block = '';
for (let i = 0; i < Number(opt('lines', '12')); i++) block += words.map((_, k) => words[(k + i) % words.length]).join(' ') + '\n';
block += '\n';
const e0 = opened.phase().epoch;
const base = h.store.stats();
let peak = base.bytesLive + base.bytesCold;
let peakCps = base.checkpoints;
const ins = new TextEncoder().encode(block);
opened.session.receive({ type: 'files', changes: [{ file, version: 2, edits: [{ from: offset, to: offset, insert: ins }] }] });
offset += ins.length - 1;
opened.session.receive({ type: 'view', pages: null, cursor: { file, offset }, follow: true });
const t0 = performance.now();
for (;;) {
  const st = h.store.stats();
  if (st.bytesLive + st.bytesCold > peak) {
    peak = st.bytesLive + st.bytesCold;
    peakCps = st.checkpoints;
  }
  const p = opened.phase();
  if ((p.phase === 'settled' || p.phase === 'failed') && p.epoch > e0 && c.quiet) break;
  if (performance.now() - t0 > 600_000) break;
  await sleep(5);
}
report('after the edit and its passes');
console.log(
  `peak while the edit and its passes ran: ${(peak / MiB).toFixed(1)} MiB (${peakCps} checkpoints); before the edit ${((base.bytesLive + base.bytesCold) / MiB).toFixed(1)} MiB (${base.checkpoints}); passes ${c.counts.passes}`,
);
opened.session.dispose();
process.exit(0);
