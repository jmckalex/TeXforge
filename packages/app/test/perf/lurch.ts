/**
 * Does the view stay where the follow puts it while typing (handover/perf-app.md, "The
 * PDF-figures document")? From run.ts's `lurch` scenario, which starts with the view on the
 * cursor's line (a forward search) and types 60 keys there: how much of the time the view is
 * within 150 px of that position, the median distance above it, then key to pixel.
 *   node test/perf/lurch.ts <doc> [runs-subdir...]   (each subdir of $TEXFORGE_PERF_DIR holding <doc>/lurch.json)
 */

import { readFile } from 'node:fs/promises';
import path from 'node:path';

import { analyse } from './analyze.ts';
import { PERF_DIR } from './paths.ts';

type Any = Record<string, any>;

const [doc, ...dirs] = process.argv.slice(2);
for (const dir of dirs.length ? dirs : ['runs']) {
  const d: Any = JSON.parse(await readFile(path.join(PERF_DIR, dir, doc!, 'lurch.json'), 'utf8'));
  const target: number = d.top0;
  const keys: Any[] = d.keys;
  const t0: number = keys[0]!.at;
  const t1: number = keys[keys.length - 1]!.at + 150;
  // time spent at each distance from the target (the scroll position holds until the next event)
  const segs: Array<[ms: number, above: number]> = [];
  let top = target;
  let at = t0;
  for (const [t, y] of (d.scr ?? []) as Array<[number, number]>) {
    if (t < t0) {
      top = y;
      continue;
    }
    if (t > t1) break;
    segs.push([t - at, target - top]);
    top = y;
    at = t;
  }
  segs.push([t1 - at, target - top]);
  const total = segs.reduce((n, s) => n + s[0], 0);
  const near = segs.filter((s) => Math.abs(s[1]) <= 150).reduce((n, s) => n + s[0], 0);
  segs.sort((a, b) => a[1] - b[1]);
  let acc = 0;
  let median = 0;
  for (const s of segs) {
    acc += s[0];
    if (acc >= total / 2) {
      median = s[1];
      break;
    }
  }
  const a = analyse(d);
  console.log(
    `${dir} (drop: ${d.drop || 'none'}): ${keys.length} keys, ${d.dropped ?? 0} messages kept from the viewer; ` +
      `view within 150 px of the follow's position ${Math.round((100 * near) / total)}% of the time, median ${Math.round(median)} px above it; ` +
      `key to pixel p50/p95 ${Math.round(a.keyToPixel.p50)}/${Math.round(a.keyToPixel.p95)} ms (${a.pixelFromBitmap} keys drawn only by whole-page drawings)`,
  );
}
