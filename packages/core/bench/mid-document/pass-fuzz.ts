// Fuzzed scripts with keys put into rerun passes (docs/05 §6), under the master oracle.
//
//   node packages/core/bench/mid-document/pass-fuzz.ts DIR MAIN [--seed 1] [--scripts 4]
//        [--edits 50] [--per-point 0.02] [--every 4]
//
// The fuzzer's scripts, unchanged but for their waits: every `every`-th change waits just over
// PASS_DELAY_MS (plus 0 to 300 ms), so that it lands in the pass that the pause started, if the
// run before it wanted one. The engine runs at `per-point` ms a quiescent point on the virtual
// clock (slower than the cost model's, so that passes last long enough to be landed in). Every
// step and every settle is checked against a clean run; a failure prints the script's seed.
import path from 'node:path';
import { PASS_DELAY_MS } from '../../src/conductor/conductor.ts';
import { DEFAULT_COSTS } from '../../src/conductor/clock.ts';
import { fuzzScript } from '../../src/conductor/oracle/fuzz.ts';
import { replay } from '../../src/conductor/oracle/replay.ts';
import { isChange, projectFiles, projectVariants } from '../../src/conductor/oracle/script.ts';

const argv = process.argv.slice(2);
const [dir, main] = argv.filter((a, i) => !a.startsWith('--') && !argv[i - 1]?.startsWith('--'));
const num = (k: string, d: number) => {
  const i = argv.indexOf(`--${k}`);
  return i >= 0 ? Number(argv[i + 1]) : d;
};
if (!dir || !main) {
  console.error('usage: pass-fuzz.ts DIR MAIN [--seed 1] [--scripts 4] [--edits 50] [--per-point 0.02] [--every 4]');
  process.exit(2);
}
const root = path.resolve(dir);
const files = projectFiles({ project: root, main, events: [] });
const variants = projectVariants(root);
const seed0 = num('seed', 1);
const every = num('every', 4);
let failed = 0;
let abandoned = 0;
let changes = 0;
for (let k = 0; k < num('scripts', 4); k++) {
  const seed = seed0 + k;
  const s = fuzzScript({ seed, files, main, edits: num('edits', 50), variants });
  s.project = root;
  let n = 0;
  let r = seed;
  const rnd = () => ((r = (Math.imul(r, 1103515245) + 12345) >>> 0) / 4294967296);
  for (const e of s.events) if (isChange(e) && ++n % every === 0) e.wait = PASS_DELAY_MS + Math.floor(rnd() * 300);
  const t0 = Date.now();
  const res = await replay(s, '.', { pollLimit: 5000, loopLimit: 2_000_000, costs: { ...DEFAULT_COSTS, perPoint: num('per-point', 0.02) } });
  changes += n;
  abandoned += res.counts.passesAbandoned as number;
  if (res.failures.length > 0) failed++;
  console.log(`seed ${seed}: ${n} changes, passes ${res.counts.passes}, speculated ${res.counts.speculations}, abandoned ${res.counts.passesAbandoned}, ${((Date.now() - t0) / 1000).toFixed(1)} s, ${res.failures.length ? `FAIL ${JSON.stringify(res.failures[0])}` : 'ok'}`);
}
console.log(`${changes} changes, ${abandoned} passes abandoned, ${failed ? `${failed} scripts FAILED` : 'no failure'}`);
process.exit(failed ? 1 : 0);
