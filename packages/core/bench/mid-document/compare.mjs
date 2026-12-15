// Before and after, side by side, from interleave.sh's output: the first changed page (harness
// clock) p50 / p95 / max per case, with the replay p95 and max for keys.ts results; for bursts, the
// first key of each group alone, and the passes that started while the keys came; for rerun.ts
// results, the first key typed during the pass and the next ones, to the target page and to the
// first changed page.
//
//   node packages/core/bench/mid-document/compare.mjs OUT
import fs from 'node:fs';
const dir = process.argv[2];
const q = (xs, p) => {
  const s = xs.filter((x) => typeof x === 'number' && Number.isFinite(x)).sort((a, b) => a - b);
  return s.length ? s[Math.min(s.length - 1, Math.floor(s.length * p))] : NaN;
};
const f = (x) => (Number.isFinite(x) ? (x >= 100 ? x.toFixed(0) : x.toFixed(1)) : '-');
const three = (xs) => `${f(q(xs, 0.5))} / ${f(q(xs, 0.95))} / ${f(q(xs, 1))}`;
const line = (r) => {
  if (r.firstChanged) {
    // Keys typed during the pass: to the target page (the conductor's timing; keys it merged have
    // none), and to the first page with other bytes (harness clock; under the old core that page
    // can be one of the replay's for an earlier key, so the target is the measure to read).
    const tg = r.keystrokes.slice(1).map((k) => f(k.total));
    const fc = r.firstChanged.map(f);
    return `pass key ${tg[0]} (changed ${fc[0]}), next ${tg.slice(1, 4).join(' ')} (changed ${fc.slice(1, 4).join(' ')}); pass ${(r.passes ?? []).map((x) => x.toFixed(0)).join(',')} ms; settle ${f(r.settleMs)}`;
  }
  const fc = r.rows.map((x) => x.firstChanged);
  const rp = r.timings.filter((x) => !x.abandoned).map((x) => x.replay);
  let s = `${three(fc)} | replay p95 ${f(q(rp, 0.95))} max ${f(q(rp, 1))}`;
  if (r.mode === 'burst' && r.inPass) {
    const n = r.label?.match(/b\d+/) ? 10 : 6;
    const firsts = fc.filter((_, i) => i % n === 0 && i > 0);
    s += ` | group's first key ${three(firsts)}; keys in a pass ${r.inPass.filter(Boolean).length}; passes while typing ${r.passesDuringTyping}`;
  }
  return s;
};
const labels = fs.readdirSync(`${dir}/after`).filter((x) => x.endsWith('.json')).map((x) => x.slice(0, -5));
for (const label of labels) {
  const read = (w) => {
    try {
      return JSON.parse(fs.readFileSync(`${dir}/${w}/${label}.json`, 'utf8'));
    } catch {
      return null;
    }
  };
  const b = read('before');
  const a = read('after');
  console.log(label);
  if (b) console.log(`  before ${line(b)}`);
  if (a) console.log(`  after  ${line(a)}`);
}
