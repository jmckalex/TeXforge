// Spike 1: read the pictures of the made-up paper. For each: parse it, typeset it with TeXforge's
// pdfTeX inside the paper (reflowed, with the capture macros), match the run to the parse, and
// say what is editable. Also: the reflowed picture's page against the picture as written.
//
//   MPTIKZ_DIR=<built mp-tikz-wasm> node --no-warnings spikes/tikz-editor/read.ts [picture] [--quiet]
import fs from 'node:fs';
import path from 'node:path';
import { parsePicture } from './parse.ts';
import { describe, match, readCapture, reflow } from './match.ts';
import { pageContents, picturesOf, typeset } from './run.ts';

const here = path.dirname(new URL(import.meta.url).pathname);
const paper = fs.readFileSync(path.join(here, 'pictures/paper.tex'), 'utf8');
const only = Number(process.argv[2]) || 0;
const quiet = process.argv.includes('--quiet');
const same = (a: Uint8Array | null, b: Uint8Array | null): boolean => !!a && !!b && Buffer.compare(Buffer.from(a), Buffer.from(b)) === 0;

const pics = picturesOf(paper);
for (let n = 1; n <= pics.length; n++) {
  if (only && n !== only) continue;
  const at = pics[n - 1]!;
  const text = paper.slice(at.from, at.to);
  const pic = parsePicture(text);
  const job = reflow(text, pic);
  const run = await typeset(paper, at, { replace: job.text });
  const asWritten = await typeset(paper, at);
  if (run.errors.length) console.log(run.errors.join('\n'));
  const cap = readCapture(run.capture);
  const matched = match(pic, job, cap, paper.slice(0, at.from).split('\n').length);
  const exact = matched.filter((m) => m.status === 'exact').length;
  const vertices = matched.flatMap((m) => m.vertices);
  console.log(`\n=== picture ${n}: ${matched.length} items, ${exact} read whole and confirmed, ${matched.length - exact} shown only`);
  console.log(`    points ${vertices.length}, draggable ${vertices.filter((v) => v.literal).length}; nodes matched ${matched.reduce((x, m) => x + m.nodes.length, 0)}; capture ${run.capture.length} records`);
  console.log(`    box ${cap.box.wd.toFixed(2)} x ${(cap.box.ht + cap.box.dp).toFixed(2)} pt; ${job.breaks.length} line break(s) added; page ${same(run.page, asWritten.page) ? 'identical to' : 'DIFFERS from'} the picture as written`);
  console.log(`    ms: boot ${run.ms.boot.toFixed(0)}, preamble and body to the picture's page ${run.ms.toPicture.toFixed(0)}`);
  if (!quiet) for (const m of matched) console.log(describe(text, m));
}

// The capture macros change nothing the paper typesets: its streams (page contents among them)
// are the same with them as without, with the picture's own page added (run to the end,
// uncompressed). Font resource names are left out of the comparison: pdfTeX names a font shared
// between sizes after the size used first, and the picture's page comes before the paper's.
if (!only) {
  const fonts = (c: string): string => c.replace(/\/F\d+ /g, '/F ');
  const plain = await typeset(paper, pics[0]!, { plain: true, toEnd: true, uncompressed: true });
  const base = pageContents(plain.pdf!);
  console.log('');
  for (let n = 1; n <= pics.length; n++) {
    const with_ = await typeset(paper, pics[n - 1]!, { toEnd: true, uncompressed: true });
    const got = pageContents(with_.pdf!);
    const rest = got.filter((_, i) => i !== with_.pagesBefore);
    const exact = got.length === base.length + 1 && rest.every((c, i) => c === base[i]);
    const ok = got.length === base.length + 1 && rest.every((c, i) => fonts(c) === fonts(base[i]!));
    // where the canvas origin is on the picture's page: the page's first `cm` (in bp) against the box the capture reported
    const cm = /^1 0 0 1 ([-\d.]+) ([-\d.]+) cm/.exec(got[with_.pagesBefore] ?? '');
    const box = readCapture(with_.capture).bbox;
    const bp = 72 / 72.27;
    const off = cm ? Math.max(Math.abs(Number(cm[1]) + box[0] * bp), Math.abs(Number(cm[2]) + box[1] * bp)) : NaN;
    console.log(`picture ${n}'s page puts the canvas origin at (${cm?.[1]}, ${cm?.[2]}) bp; the captured box says (${(-box[0] * bp).toFixed(3)}, ${(-box[1] * bp).toFixed(3)}): ${off < 0.002 ? 'aligned' : 'NOT ALIGNED'} (${off.toFixed(4)} bp apart)`);
    console.log(`capture on picture ${n}: the paper's ${base.length} streams are ${exact ? 'byte for byte the same as' : ok ? 'the same, but for font resource names, as' : 'DIFFERENT from'} those without it; the picture's page adds one of ${got[with_.pagesBefore]?.length ?? 0} bytes`);
  }
}
