// Aggregate a .cpuprofile (node --cpu-prof): self time by function, and inclusive time of the
// functions whose names contain one of the given words.
//
//   node packages/core/bench/mid-document/profile.mjs FILE.cpuprofile [word,word,...]
import fs from 'node:fs';
const p = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const want = (process.argv[3] ?? '').split(',').filter(Boolean);
const byId = new Map(p.nodes.map((n) => [n.id, n]));
const parent = new Map();
for (const n of p.nodes) for (const c of n.children ?? []) parent.set(c, n.id);
const dt = new Map();
for (let i = 0; i < p.samples.length; i++) dt.set(p.samples[i], (dt.get(p.samples[i]) ?? 0) + (p.timeDeltas[i] ?? 0) / 1000);
const name = (n) => `${n.callFrame.functionName || '(anon)'} ${n.callFrame.url.split('/').slice(-2).join('/')}:${n.callFrame.lineNumber + 1}`;
const self = new Map();
const incl = new Map();
let total = 0;
for (const [id, ms] of dt) {
  const n = byId.get(id);
  total += ms;
  const k = name(n);
  self.set(k, (self.get(k) ?? 0) + ms);
  // inclusive: walk up, count each distinct function once per sample stack
  const seen = new Set();
  for (let cur = id; cur !== undefined; cur = parent.get(cur)) {
    const kk = name(byId.get(cur));
    if (seen.has(kk)) continue;
    seen.add(kk);
    incl.set(kk, (incl.get(kk) ?? 0) + ms);
  }
}
console.log('total sampled ms', total.toFixed(0));
console.log('-- self');
for (const [k, v] of [...self].sort((a, b) => b[1] - a[1]).slice(0, 25)) console.log(v.toFixed(0).padStart(7), k);
console.log('-- inclusive');
for (const [k, v] of [...incl].sort((a, b) => b[1] - a[1]).filter(([k]) => want.length === 0 || want.some((w) => k.includes(w))).slice(0, 40)) console.log(v.toFixed(0).padStart(7), k);
