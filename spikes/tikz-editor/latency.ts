// Spike 3: what a picture costs to typeset, with TeXforge's pdfTeX. For each picture of the
// made-up paper, medians of 9 runs:
//   cold      a new engine: boot, the preamble, the body before the picture, the picture
//   picture   the picture alone, capture macros on: from the slice that opened its capture file
//             to its page (what an edit costs once a checkpoint sits just before the picture,
//             the restore of 5 to 16 ms apart; docs/15 §4)
//   plain     the whole paper to its end without the capture macros, and with them: what the
//             instrumentation costs
//
//   MPTIKZ_DIR=<built mp-tikz-wasm> node --no-warnings spikes/tikz-editor/latency.ts
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parsePicture } from './parse.ts';
import { reflow } from './match.ts';
import { picturesOf, typeset } from './run.ts';

const here = path.dirname(new URL(import.meta.url).pathname);
const paper = fs.readFileSync(path.join(here, 'pictures/paper.tex'), 'utf8');
const pics = picturesOf(paper);
const median = (a: number[]): number => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)]!;
const RUNS = 9;

console.log(`load average ${os.loadavg().map((x) => x.toFixed(1)).join(' ')}; ${RUNS} runs each, medians, ms`);
console.log('picture  statements  capture records  cold (boot + to the page)  picture alone');
for (let n = 1; n <= pics.length; n++) {
  const at = pics[n - 1]!;
  const text = paper.slice(at.from, at.to);
  const job = reflow(text, parsePicture(text));
  const cold: number[] = [];
  const alone: number[] = [];
  let records = 0;
  for (let i = 0; i < RUNS; i++) {
    const r = await typeset(paper, at, { replace: job.text, slice: 128 });
    cold.push(r.ms.boot + r.ms.toPicture);
    alone.push(r.ms.picture);
    records = r.capture.length;
  }
  console.log(`${String(n).padEnd(8)} ${String(text.split(';').length - 1).padEnd(11)} ${String(records).padEnd(16)} ${median(cold).toFixed(0).padEnd(26)} ${median(alone).toFixed(1)}`);
}
const whole = async (plain: boolean): Promise<number> => {
  const t: number[] = [];
  for (let i = 0; i < RUNS; i++) t.push((await typeset(paper, pics[1]!, { toEnd: true, plain })).ms.total);
  return median(t);
};
const a = await whole(true);
const b = await whole(false);
console.log(`the whole paper to its end: ${a.toFixed(0)} without the capture macros, ${b.toFixed(0)} with them (picture 2 captured and shipped)`);
