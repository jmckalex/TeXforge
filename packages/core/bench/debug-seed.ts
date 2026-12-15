// Debug one fuzz seed: node packages/core/bench/debug-seed.ts <dir> <main> <seed> <edits> [events-to-keep]
import path from 'node:path';
import { fuzzScript } from '../src/conductor/oracle/fuzz.ts';
import { replay } from '../src/conductor/oracle/replay.ts';
import { projectFiles } from '../src/conductor/oracle/script.ts';
const [dir, main, seed, edits, keep] = process.argv.slice(2);
const files = projectFiles({ project: path.resolve(dir!), main: main!, events: [] });
const script = fuzzScript({ seed: Number(seed), files, main: main!, edits: Number(edits) });
if (keep) script.events = script.events.slice(0, Number(keep));
script.events.forEach((e, i) => console.log(i, JSON.stringify(e).slice(0, 160)));
const r = await replay(script, '.', {
  pollLimit: 5000, loopLimit: 2_000_000,
  log: (l) => console.log(l),
  onMessage: (m, at) => { if (m.type !== 'page') console.log(`   ${at.toFixed(1)} ${JSON.stringify(m).slice(0, 220)}`); else console.log(`   ${at.toFixed(1)} page ${m.index} e${m.epoch}`); },
});
console.log(JSON.stringify(r.failures, null, 1));
