// Spike 4: a picture that TeX reads as part of a macro's argument (\resizebox here; a beamer
// frame is the common case). Line numbers then say nothing: every statement reports the line on
// which the argument ended. The host instead writes a mark, \tfmark{i}, before item i of the
// job's text (between statements, where TikZ runs any command), and matches by marks.
//
//   MPTIKZ_DIR=<built mp-tikz-wasm> node --no-warnings spikes/tikz-editor/argument.ts
import fs from 'node:fs';
import path from 'node:path';
import { flat, parsePicture } from './parse.ts';
import { picturesOf, typeset } from './run.ts';

const here = path.dirname(new URL(import.meta.url).pathname);
let paper = fs.readFileSync(path.join(here, 'pictures/paper.tex'), 'utf8');
paper = paper.replace('\\usepackage{tikz}', '\\usepackage{graphicx}\\usepackage{tikz}');
const at = picturesOf(paper)[0]!;
const text = paper.slice(at.from, at.to);
const pic = parsePicture(text);
const items = flat(pic.items).map((x) => x.item).filter((it) => it.kind !== 'scope');

const lines = (capture: string[]): { s: number[]; marks: string } => ({
  s: capture.filter((l) => l.startsWith('S ')).map((l) => Number(l.slice(2))),
  marks: capture.filter((l) => /^[MS] /.test(l)).map((l) => (l[0] === 'M' ? `M${l.slice(2)}` : 'S')).join(' '),
});

// the picture as written, inside \resizebox's argument (the run still marks it with \tfthis)
const wrap = (body: string): string => `\\resizebox{0.8\\linewidth}{!}{%\n${body}%\n}`;
const plain = await typeset(paper, at, { replace: wrap(text) });
const a = lines(plain.capture);
console.log(`in \\resizebox{…}{!}{…}: ${a.s.length} statements, all reported on line ${[...new Set(a.s)].join(', ')} (the argument's last line): lines cannot tell them apart`);

// the same with a mark before each item
let marked = '';
let last = 0;
items.forEach((it, i) => {
  marked += text.slice(last, it.span.from) + `\\tfmark{${i}}`;
  last = it.span.from;
});
marked += text.slice(last);
const run = await typeset(paper, at, { replace: wrap(marked) });
const b = lines(run.capture);
const want = items.map((_, i) => `M${i} S`).join(' ');
console.log(`with marks: ${b.marks}`);
console.log(b.marks === want ? `each of the ${items.length} items is followed by exactly its own statement: matched by marks` : 'NOT as expected');
const same = !!plain.page && !!run.page && Buffer.compare(Buffer.from(plain.page), Buffer.from(run.page)) === 0;
console.log(`the picture's page with marks is ${same ? 'identical to' : 'DIFFERENT from'} the one without (${run.page?.length} bytes); errors: ${run.errors.length}`);
process.exitCode = b.marks === want && same ? 0 : 1;
