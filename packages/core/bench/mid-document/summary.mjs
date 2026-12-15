// One line per keys.ts result: the first changed page (harness clock, from the change message to
// the first Page whose bytes differ from the client's copy), the conductor's split, traffic.
//
//   node packages/core/bench/mid-document/summary.mjs OUT label...
import fs from 'node:fs';
const [dir, ...labels] = process.argv.slice(2);
const q = (xs, p) => {
  const s = xs.filter((x) => typeof x === 'number' && Number.isFinite(x)).sort((a, b) => a - b);
  return s.length ? s[Math.min(s.length - 1, Math.floor(s.length * p))] : NaN;
};
const f = (x, d = 1) => (Number.isFinite(x) ? x.toFixed(d) : '-');
for (const label of labels.length ? labels : fs.readdirSync(dir).filter((x) => x.endsWith('.json')).map((x) => x.slice(0, -5)).sort()) {
  const r = JSON.parse(fs.readFileSync(`${dir}/${label}.json`, 'utf8'));
  if (!r.rows) continue;
  const t = r.timings.filter((x) => !x.abandoned);
  const rows = r.rows;
  const n = rows.length || 1;
  const fc = rows.map((x) => x.firstChanged);
  const sum = (k) => rows.reduce((a, x) => a + x[k], 0) / n;
  const pagesPerKey = rows.reduce((a, x) => a + x.pagesSent.length, 0) / n;
  console.log(
    `${label.padEnd(12)} ${String(r.pages).padStart(3)}p | changed p50 ${f(q(fc, 0.5))} p95 ${f(q(fc, 0.95))} max ${f(q(fc, 1))} (n ${fc.filter((x) => x !== null).length}/${rows.length})` +
      ` | restore ${f(q(t.map((x) => x.restore), 0.5))} replay ${f(q(t.map((x) => x.replay), 0.5))} (p95 ${f(q(t.map((x) => x.replay), 0.95))}, max ${f(q(t.map((x) => x.replay), 1))}) toPage ${f(q(t.map((x) => x.toPage), 0.5))}` +
      ` | pages/key ${f(pagesPerKey)} same ${f(sum('identical'))} | KB/key ${f(sum('pageBytes') / 1024, 0)} + sync ${f(sum('syncBytes') / 1024, 0)}` +
      ` | engine ms/key ${f((r.totals.sliceMs ?? 0) / n, 0)} | settle ${f(r.settle.ms, 0)} inv ${r.settle.invalidated.join(',')}` +
      ` | loop max ${f(r.loop?.max)} late p95 ${f(r.late?.p95)} | store ${f(r.store.bytesLive / 1048576, 0)} MB, ${r.checkpoints} cps, evicted ${(r.counts.after.evicted ?? 0) - (r.counts.before.evicted ?? 0)}`,
  );
}
