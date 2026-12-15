/**
 * Measurements for handover/engine-wasm.md. Run: node packages/engine-wasm/bench/measure.ts
 *
 * Times are the median of `REPS` runs, in milliseconds, on whatever machine runs this.
 */
import os from 'node:os';
import { execSync } from 'node:child_process';
import {
  type Files,
  checkpoint,
  fixture,
  latexArgs,
  newEngine,
  newFs,
  restore,
  runOursSliced,
  runOursWhole,
  runStock,
  spikeDoc,
  withGeneration,
} from '../test/helpers.ts';

const REPS = 5;
const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]!;
async function time(f: () => Promise<unknown> | unknown): Promise<number> {
  const ts: number[] = [];
  for (let i = 0; i < REPS; i++) {
    const t = performance.now();
    await f();
    ts.push(performance.now() - t);
  }
  return median(ts);
}
const ms = (x: number) => x.toFixed(1);

let cpu = os.cpus()[0]?.model ?? '?';
try {
  cpu = execSync('sysctl -n machdep.cpu.brand_string', { encoding: 'utf8' }).trim();
} catch {
  /* not macOS */
}
console.log(`# ${new Date().toISOString().slice(0, 10)}, ${cpu}, ${os.cpus().length} cores, Node ${process.version}\n`);

const docs: Record<string, Files> = {
  hello: { 'doc.tex': fixture('hello.tex') },
  article: await withGeneration({ 'doc.tex': fixture('article.tex') }),
  'spike (67 pages)': await withGeneration({ 'doc.tex': spikeDoc(40) }),
};

console.log('## Whole runs (create + boot + run + finish)\n');
console.log('| Document | QPs | stock tex.wasm | ours, mode 0 | ours, sliced 2048 | ours, countdown 7 |');
console.log('| --- | --- | --- | --- | --- | --- |');
for (const [name, f] of Object.entries(docs)) {
  const qps = (await runOursSliced(f, 1 << 20)).clock;
  const a = await time(() => runStock(f));
  const b = await time(() => runOursWhole(f, 0));
  const c = await time(() => runOursSliced(f, 2048));
  const d = await time(() => runOursSliced(f, 7));
  console.log(`| ${name} | ${qps} | ${ms(a)} | ${ms(b)} | ${ms(c)} | ${ms(d)} |`);
}

console.log('\n## Parts\n');
{
  const f = docs['spike (67 pages)']!;
  const create = await time(async () => newEngine(newFs(f)));
  const boot = await time(async () => {
    const e = await newEngine(newFs(f));
    e.boot(latexArgs());
  });
  console.log(`- Engine.create (instantiate, mount TFFS): ${ms(create)} ms`);
  console.log(`- boot (LaTeX format, first line), including create: ${ms(boot)} ms`);

  const hello = docs.hello!;
  const whole = await time(() => runOursSliced(hello, 1 << 20));
  const r1 = await runOursSliced(hello, 1);
  const one = await time(() => runOursSliced(hello, 1));
  console.log(`- cost of a yield and re-entry: ${(((one - whole) / r1.slices) * 1000).toFixed(2)} µs (hello, countdown 1: ${r1.slices} slices)`);

  const dfs = newFs(f);
  const e = await newEngine(dfs);
  e.boot(latexArgs());
  for (let p = 0; p < 30; ) {
    const r = e.run(1 << 20);
    if (e.ctl.event) p = e.ctl.pages;
    e.ctl.event = 0;
    if (r === 'end') break;
  }
  const bytes = e.memory.buffer.byteLength;
  const snap = await time(() => checkpoint(e, dfs));
  const cp = checkpoint(e, dfs);
  const rest = await time(() => restore(e, dfs, cp));
  console.log(`- linear memory after page 30: ${(bytes / 2 ** 20).toFixed(0)} MiB; full copy out: ${ms(snap)} ms; restore (copy in, host state, VFS mark): ${ms(rest)} ms`);
}

console.log('\n## Line boundaries (watch on)\n');
console.log('| Document | lines read from /p | lines with a boundary | watch on, whole run |');
console.log('| --- | --- | --- | --- |');
for (const name of ['article', 'spike (67 pages)']) {
  const f = docs[name]!;
  const dfs = newFs(f);
  const e = await newEngine(dfs);
  e.boot(latexArgs());
  e.ctl.watch = 1;
  const seen = new Set<string>();
  for (;;) {
    const r = e.run(1 << 20);
    e.ctl.event = 0;
    if (r === 'end') break;
    if (e.ctl.reason === 'line') seen.add(`${dfs.pathOf(e.ctl.lineHandle)}:${e.ctl.lineNumber}`);
  }
  e.finish();
  const read = dfs.lines.filter((l) => l.path === '/p/doc.tex');
  // A boundary before line n exists for n = 2 .. (lines read); line 1 is read when the file opens.
  const possible = read.length - 1;
  const found = [...seen].filter((s) => s.startsWith('/p/doc.tex:')).length;
  const t = await time(async () => {
    const d2 = newFs(f);
    const e2 = await newEngine(d2);
    e2.boot(latexArgs());
    e2.ctl.watch = 1;
    while (e2.run(1 << 20) !== 'end') e2.ctl.event = 0;
    e2.finish();
  });
  console.log(`| ${name} | ${read.length} | ${found} of ${possible} | ${ms(t)} ms |`);
}

console.log('\n## Poll\n');
{
  let last = 0;
  const gaps: number[] = [];
  let start = Infinity;
  const dfs = newFs({ 'doc.tex': fixture('loop.tex') });
  const e = await newEngine(dfs, {
    events: {
      poll: () => {
        const now = performance.now();
        if (last && now > start) gaps.push(now - last);
        last = now;
        return now - start > 1000 ? 'abort' : 'continue';
      },
    },
  });
  e.boot(latexArgs());
  start = performance.now();
  try {
    while (e.run(1 << 20) !== 'end') e.ctl.event = 0;
  } catch {
    /* aborted */
  }
  const over = performance.now() - start - 1000;
  gaps.sort((a, b) => a - b);
  console.log(`- \\def\\a{\\a}\\a, poll interval 4096 expansions: ${gaps.length} polls in 1 s; gap median ${(gaps[gaps.length >> 1]! * 1000).toFixed(0)} µs, max ${ms(gaps.at(-1)!)} ms; abort ${ms(over)} ms after the limit`);
}
