// Spike 2: the round trip. Each case reads a picture of the made-up paper (parse, typeset with
// TeXforge's pdfTeX, match), makes one edit the way the editor would (a canvas movement turned
// into the coordinate's own numbers through the frame the run reported; a text or an option
// replaced; a statement added), typesets the edited picture, and checks two things: the source
// changed only in the spans the edit names, and the new run puts the thing where the edit meant
// it, with everything the edit did not mean to move where it was.
//
//   MPTIKZ_DIR=<built mp-tikz-wasm> node --no-warnings spikes/tikz-editor/roundtrip.ts
import fs from 'node:fs';
import path from 'node:path';
import { parsePicture } from './parse.ts';
import type { Coord, Item, Picture } from './parse.ts';
import { fromCanvas, match, numbersFor, readCapture, reflow, toCanvas } from './match.ts';
import type { Frame, Matched, Pt, Vertex } from './match.ts';
import { picturesOf, typeset } from './run.ts';

const here = path.dirname(new URL(import.meta.url).pathname);
const paper = fs.readFileSync(path.join(here, 'pictures/paper.tex'), 'utf8');
const pics = picturesOf(paper);

interface Read {
  text: string;
  pic: Picture;
  matched: Matched[];
  ms: number;
}

async function read(n: number, text = paper.slice(pics[n - 1]!.from, pics[n - 1]!.to)): Promise<Read> {
  const at = pics[n - 1]!;
  const pic = parsePicture(text);
  const job = reflow(text, pic);
  const run = await typeset(paper, at, { replace: job.text });
  if (run.errors.length) throw new Error(run.errors.join('\n'));
  const matched = match(pic, job, readCapture(run.capture), paper.slice(0, at.from).split('\n').length);
  return { text, pic, matched, ms: run.ms.toPicture };
}

interface Edit {
  from: number;
  to: number;
  insert: string;
}

function apply(text: string, edits: Edit[]): string {
  let out = text;
  for (const e of [...edits].sort((a, b) => b.from - a.from)) out = out.slice(0, e.from) + e.insert + out.slice(e.to);
  return out;
}

/** A number as short as it can be at a step that moves less than 0.3 pt on the canvas. */
function fmt(v: number, ptPerUnit: number): string {
  let d = 0;
  while (d < 4 && Math.pow(10, -d) * ptPerUnit > 0.3) d++;
  const s = v.toFixed(d).replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '');
  return s === '-0' ? '0' : s;
}

const UNIT: Record<string, number> = { pt: 1, cm: 28.45274, mm: 2.845274, in: 72.27, bp: 1.00375 };
const len = (x: number, y: number): number => Math.hypot(x, y);

/** The edits that put an xy coordinate at `canvas`, keeping its form and its units. */
function moveTo(v: Vertex, canvas: Pt): Edit[] {
  const c = v.coord;
  const f: Frame = v.frame;
  const local = fromCanvas(f, canvas);
  const base = v.base ? fromCanvas(f, v.base) : ([0, 0] as Pt);
  const nums = numbersFor(f, c, [local[0] - base[0], local[1] - base[1]]);
  if (!nums || !c.nums) throw new Error('not a coordinate of plain numbers');
  const per = (i: 0 | 1): number => (c.nums![i].unit ? UNIT[c.nums![i].unit]! : i === 0 ? len(f[6]!, f[7]!) : len(f[8]!, f[9]!));
  return [0, 1].map((i) => ({ from: c.nums![i]!.span.from, to: c.nums![i]!.span.to, insert: fmt(nums[i]!, per(i as 0 | 1)) + c.nums![i]!.unit }));
}

const moved = (p: Pt, d: Pt): Pt => [p[0] + d[0], p[1] + d[1]];
const dist = (a: Pt, b: Pt): number => Math.hypot(a[0] - b[0], a[1] - b[1]);
const statement = (r: Read, starts: string): Matched => {
  const m = r.matched.find((x) => r.text.slice(x.item.span.from, x.item.span.to).startsWith(starts));
  if (!m) throw new Error(`no statement starting ${starts}`);
  return m;
};
const allVertices = (r: Read): Pt[] => r.matched.flatMap((m) => m.vertices.map((v) => v.canvas));
const centres = (r: Read): Record<string, Pt> => {
  const out: Record<string, Pt> = {};
  for (const m of r.matched) for (const n of m.nodes) if (n.spec.name) out[n.spec.name.text] = n.cap.anchors.center!;
  return out;
};

let failed = 0;
function report(name: string, before: string, edits: Edit[], checks: Array<[string, boolean]>, ms: number): void {
  const after = apply(before, edits);
  const changed = edits.reduce((n, e) => n + (e.to - e.from), 0);
  const added = edits.reduce((n, e) => n + e.insert.length, 0);
  console.log(`\n${name}`);
  const a = before.split('\n');
  const b = after.split('\n');
  // the lines that differ (the edits never add or remove a line except the insertion case)
  if (a.length === b.length) a.forEach((l, i) => l !== b[i] && console.log(`  - ${l.trim()}\n  + ${b[i]!.trim()}`));
  else b.forEach((l, i) => !a.includes(l) && console.log(`  + ${l.trim()}   (line ${i + 1}, a new line)`));
  console.log(`  source: ${edits.length} span(s), ${changed} character(s) replaced by ${added}; the other ${before.length - changed} unchanged`);
  for (const [what, ok] of checks) {
    console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${what}`);
    if (!ok) failed++;
  }
  console.log(`  typeset again in ${ms.toFixed(0)} ms (boot excluded; preamble and body before the picture included)`);
}

/** Every vertex but those at the indices given is where it was. */
const othersStill = (a: Read, b: Read, except: Pt[]): boolean => {
  const before = allVertices(a);
  const now = allVertices(b);
  return before.length === now.length && before.every((p, i) => except.some((e) => dist(e, p) < 0.01) || dist(p, now[i]!) < 0.01);
};

// A. a Bézier control point, dragged 10 pt right and 5 pt down
{
  const r = await read(1);
  const m = statement(r, '\\draw[blue, thick]');
  const v = m.vertices.find((x) => x.role === 'control')!;
  const target = moved(v.canvas, [10, -5]);
  const edits = moveTo(v, target);
  const r2 = await read(1, apply(r.text, edits));
  const v2 = statement(r2, '\\draw[blue, thick]').vertices.find((x) => x.role === 'control')!;
  report('A. picture 1: the curve\'s first control point, 10 pt right and 5 pt down', r.text, edits, [
    [`the control is at (${v2.canvas[0].toFixed(2)}, ${v2.canvas[1].toFixed(2)}), meant (${target[0].toFixed(2)}, ${target[1].toFixed(2)}): within the rounding step`, dist(v2.canvas, target) < 0.3],
    ['every other point of the picture is where it was', othersStill(r, r2, [v.canvas])],
  ], r2.ms);
}

// B. a node placed with `at`: what refers to it follows, by TeX
{
  const r = await read(1);
  const m = statement(r, '\\node[draw, ellipse');
  const n = m.nodes[0]!;
  const at = n.spec.at!;
  // the frame in force when TikZ came to the node
  const frame = m.cap[0]!.tokens[0]!.frame;
  const centre = n.cap.anchors.center!;
  const target = moved(centre, [20, 6]);
  const edits = moveTo({ coord: at, role: 'point', canvas: centre, frame, base: null, literal: true }, target);
  const r2 = await read(1, apply(r.text, edits));
  const c2 = statement(r2, '\\node[draw, ellipse').nodes[0]!.cap.anchors.center!;
  const arrow = statement(r, '\\draw[->] (lab.south)').vertices[0]!.canvas;
  const arrow2 = statement(r2, '\\draw[->] (lab.south)').vertices[0]!.canvas;
  report('B. picture 1: the node "lab", 20 pt right and 6 pt up', r.text, edits, [
    [`its centre is at (${c2[0].toFixed(2)}, ${c2[1].toFixed(2)}), meant (${target[0].toFixed(2)}, ${target[1].toFixed(2)})`, dist(c2, target) < 0.3],
    [`the arrow's start (lab.south) moved with it, by (${(arrow2[0] - arrow[0]).toFixed(2)}, ${(arrow2[1] - arrow[1]).toFixed(2)}): its source was not touched`, dist(moved(arrow, [c2[0] - centre[0], c2[1] - centre[1]]), arrow2) < 0.05],
    ['every other point is where it was', othersStill(r, r2, [arrow])],
  ], r2.ms);
}

// C. a point inside a shifted, rotated scope with x and y of 8 mm
{
  const r = await read(3);
  const m = statement(r, '\\draw[fill=soft]');
  const v = m.vertices[1]!;
  const target = moved(v.canvas, [12, 0]);
  const edits = moveTo(v, target);
  const r2 = await read(3, apply(r.text, edits));
  const v2 = statement(r2, '\\draw[fill=soft]').vertices[1]!;
  report('C. picture 3: the rectangle\'s corner in the scope [shift={(1,2)}, rotate=20], 12 pt to the right on the page', r.text, edits, [
    [`the corner is at (${v2.canvas[0].toFixed(2)}, ${v2.canvas[1].toFixed(2)}), meant (${target[0].toFixed(2)}, ${target[1].toFixed(2)})`, dist(v2.canvas, target) < 0.3],
    ['every other point is where it was', othersStill(r, r2, [v.canvas])],
  ], r2.ms);
}

// D. the apex of the triangle two scopes deep (… then xshift=3cm, scale=0.5)
{
  const r = await read(3);
  const m = statement(r, '\\draw (0,0) -- (2,0)');
  const v = m.vertices[2]!;
  const target = moved(v.canvas, [-4, 9]);
  const edits = moveTo(v, target);
  const r2 = await read(3, apply(r.text, edits));
  const v2 = statement(r2, '\\draw (0,0) -- (2,0)').vertices[2]!;
  report('D. picture 3: the triangle\'s apex, two scopes deep, 4 pt left and 9 pt up on the page', r.text, edits, [
    [`the apex is at (${v2.canvas[0].toFixed(2)}, ${v2.canvas[1].toFixed(2)}), meant (${target[0].toFixed(2)}, ${target[1].toFixed(2)})`, dist(v2.canvas, target) < 0.3],
    ['every other point is where it was', othersStill(r, r2, [v.canvas])],
  ], r2.ms);
}

// E. a relative point (++): it moves alone, so the point after it (+) is rewritten to stay
{
  const r = await read(1);
  const m = statement(r, '\\draw[->, thick]');
  const v = m.vertices[2]!; // ++(0,1.5)
  const next = m.vertices[3]!; // +(-0.5,0.5), counted from v
  const target = moved(v.canvas, [5, 5]);
  const edits = [...moveTo(v, target)];
  // what TeX will make of the rounded numbers is where the next point counts from
  const written = apply(r.text, edits);
  const r1 = await read(1, written);
  const v1 = statement(r1, '\\draw[->, thick]').vertices[2]!;
  const n1 = statement(r1, '\\draw[->, thick]').vertices[3]!;
  const keep = moveTo({ ...n1, base: v1.canvas }, next.canvas);
  // the two edits together, as offsets in the original text (the first changed no length before the second's place? map it)
  const shift = written.length - r.text.length;
  const both = [...edits, ...keep.map((e) => ({ from: e.from - shift, to: e.to - shift, insert: e.insert }))];
  const r2 = await read(1, apply(r.text, both));
  const v2 = statement(r2, '\\draw[->, thick]').vertices[2]!;
  const n2 = statement(r2, '\\draw[->, thick]').vertices[3]!;
  report('E. picture 1: the relative point ++(0,1.5), 5 pt right and 5 pt up, alone', r.text, both, [
    [`the point is at (${v2.canvas[0].toFixed(2)}, ${v2.canvas[1].toFixed(2)}), meant (${target[0].toFixed(2)}, ${target[1].toFixed(2)})`, dist(v2.canvas, target) < 0.3],
    [`the point after it, written relative to it, stayed at (${n2.canvas[0].toFixed(2)}, ${n2.canvas[1].toFixed(2)}) (was (${next.canvas[0].toFixed(2)}, ${next.canvas[1].toFixed(2)}))`, dist(n2.canvas, next.canvas) < 0.3],
    ['every other point is where it was', othersStill(r, r2, [v.canvas, next.canvas])],
  ], r2.ms);
}

// F. a node's text: TeX lays the rest out again (right=of keeps the gap, below=of follows)
{
  const r = await read(2);
  const m = statement(r, '\\node[state, right=of idle]');
  const t = m.nodes[0]!.spec.text!;
  const edits: Edit[] = [{ from: t.from, to: t.to, insert: 'busy $\\lambda_1+\\lambda_2$' }];
  const r2 = await read(2, apply(r.text, edits));
  const a = m.nodes[0]!.cap;
  const b = statement(r2, '\\node[state, right=of idle]').nodes[0]!.cap;
  const c = centres(r);
  const c2 = centres(r2);
  report('F. picture 2: the text of the node "busy"', r.text, edits, [
    [`its text box grew from ${a.text.wd.toFixed(1)} to ${b.text.wd.toFixed(1)} pt, typeset by TeX`, b.text.wd > a.text.wd + 10],
    [`its west anchor kept the gap to "idle" (x ${a.anchors.west![0].toFixed(2)} -> ${b.anchors.west![0].toFixed(2)})`, Math.abs(a.anchors.west![0] - b.anchors.west![0]) < 0.01],
    [`"done" (below=of busy) followed its centre (x ${c.done![0].toFixed(2)} -> ${c2.done![0].toFixed(2)}, busy at ${c2.busy![0].toFixed(2)})`, Math.abs(c2.done![0] - c2.busy![0]) < 0.01 && c2.done![0] > c.done![0] + 5],
    ['"idle" and "start" are where they were', dist(c.idle!, c2.idle!) < 0.01 && dist(c.start!, c2.start!) < 0.01],
  ], r2.ms);
}

// G. a node placed by the positioning library, dragged along its direction: the distance is written
{
  const r = await read(2);
  const m = statement(r, '\\node[state, right=of idle]');
  const o = m.nodes[0]!.spec.options!.list.find((x) => x.key === 'right')!;
  const idle = statement(r, '\\node[state] (idle)').nodes[0]!.cap;
  const busy = m.nodes[0]!.cap;
  const gap = busy.anchors.west![0] - idle.anchors.east![0];
  const want = gap + 15;
  const value = r.text.slice(o.value!.from, o.value!.to); // "of idle"
  const edits: Edit[] = [{ from: o.value!.from, to: o.value!.to, insert: `${fmt(want / UNIT.mm!, UNIT.mm!)}mm ${value}` }];
  const r2 = await read(2, apply(r.text, edits));
  const busy2 = statement(r2, '\\node[state, right=').nodes[0]!.cap;
  const gap2 = busy2.anchors.west![0] - idle.anchors.east![0];
  report('G. picture 2: the node "busy" (right=of idle), dragged 15 pt further right', r.text, edits, [
    [`the gap was ${gap.toFixed(2)} pt (the picture's node distance, 22 mm), is ${gap2.toFixed(2)} pt, meant ${want.toFixed(2)}`, Math.abs(gap2 - want) < 0.3],
    ['it is still placed relative to "idle": the key and its "of idle" were kept', apply(r.text, edits).includes('right=27.3mm of idle')],
  ], r2.ms);
}

// H. a new statement, written after the last one at the picture's indentation
{
  const r = await read(2);
  const last = r.matched[r.matched.length - 1]!.item as Item;
  const lineStart = r.text.lastIndexOf('\n', last.span.from) + 1;
  const indent = r.text.slice(lineStart, last.span.from);
  const edits: Edit[] = [{ from: last.span.to, to: last.span.to, insert: `\n${indent}\\draw[flow] (done) -- ++(1.5,0) node[right] {out};` }];
  const r2 = await read(2, apply(r.text, edits));
  const added = r2.matched[r2.matched.length - 1]!;
  report('H. picture 2: a new arrow from "done", drawn with the line tool', r.text, edits, [
    ['the picture has one more statement, read whole and confirmed by the run', r2.matched.length === r.matched.length + 1 && added.status === 'exact'],
    [`it starts at "done" and ends 1.5 to its right (${added.vertices[1]!.canvas[0].toFixed(2)}, ${added.vertices[1]!.canvas[1].toFixed(2)})`, Math.abs(added.vertices[1]!.canvas[0] - added.vertices[0]!.canvas[0] - 1.5 * UNIT.cm!) < 0.01],
    ['the nodes are where they were', Object.entries(centres(r)).every(([k, p]) => dist(p, centres(r2)[k]!) < 0.01)],
  ], r2.ms);
}

// I. a style: one option's value replaced, another added where the statement had no options
{
  const r = await read(1);
  const m = statement(r, '\\draw[blue, thick]');
  const op = m.item.kind === 'statement' && m.item.ops[0]!.kind === 'options' ? m.item.ops[0]!.options : null;
  const blue = op!.list.find((x) => x.key === 'blue')!;
  const bare = statement(r, '\\draw (30:1.2)');
  const edits: Edit[] = [
    { from: blue.span.from, to: blue.span.to, insert: 'ink!60' },
    { from: bare.item.span.from + '\\draw'.length, to: bare.item.span.from + '\\draw'.length, insert: '[dashed]' },
  ];
  const r2 = await read(1, apply(r.text, edits));
  report('I. picture 1: a colour changed in one statement, "dashed" given to another', r.text, edits, [
    ['both statements are still read whole and confirmed', statement(r2, '\\draw[ink!60, thick]').status === 'exact' && statement(r2, '\\draw[dashed] (30:1.2)').status === 'exact'],
    ['no point moved', othersStill(r, r2, [])],
  ], r2.ms);
}

console.log(failed === 0 ? '\nall checks passed' : `\n${failed} check(s) FAILED`);
process.exitCode = failed === 0 ? 0 : 1;
