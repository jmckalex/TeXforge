// The round trip (docs/22 §1.4, spike 2): each case reads a picture of the spikes' paper, makes one
// edit with the package's edit functions, typesets the edited picture with pdfTeX, and checks that the
// source changed only where the edit says and that the new run puts the thing where the edit meant it,
// with every point the edit did not mean to move where it was. Then one draggable point of each
// editable statement of the corpus is moved by a few points, and the new run must put it there.
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  applyReplacements, dist, insertStatement, matchPicture, moveVertex, picturesIn, readCapture, replaceOption, setNodeText,
  setOption, setPlacementDistance, UNIT,
} from '../src/index.ts';
import type { ItemMatch, Picture, PictureMatch, Pt, Replacement, Statement } from '../src/index.ts';
import { available, CORPUS, typesetPicture } from './typeset.ts';

const paper = fs.readFileSync(path.join(CORPUS, 'spike-paper.tex'), 'utf8');
const pics = picturesIn(paper);

interface Read {
  text: string;
  pic: Picture;
  match: PictureMatch;
}

async function read(src: string, at: { from: number; to: number }, text = src.slice(at.from, at.to)): Promise<Read> {
  const run = await typesetPicture(src, at, { replace: text });
  if (run.errors.length) throw new Error(run.errors.join('\n'));
  return { text, pic: run.pic, match: matchPicture(run.pic, run.marked, readCapture(run.capture)) };
}
const readSpike = (n: number, text?: string): Promise<Read> => read(paper, pics[n - 1]!, text);

const moved = (p: Pt, d: Pt): Pt => [p[0] + d[0], p[1] + d[1]];
function statement(r: Read, starts: string): ItemMatch {
  const m = r.match.items.find((x) => r.text.slice(x.item.span.from, x.item.span.to).startsWith(starts));
  if (!m) throw new Error(`no statement starting ${starts}`);
  return m;
}
const allVertices = (r: Read): Pt[] => r.match.items.flatMap((m) => m.vertices.map((v) => v.canvas));
function centres(r: Read): Record<string, Pt> {
  const out: Record<string, Pt> = {};
  for (const m of r.match.items) for (const n of m.nodeMatches) if (n.spec.name) out[n.spec.name.text] = n.cap.anchors.center!;
  return out;
}
/** Every point but those listed is where it was. */
function othersStill(a: Read, b: Read, except: Pt[]): boolean {
  const before = allVertices(a);
  const now = allVertices(b);
  return before.length === now.length && before.every((p, i) => except.some((e) => dist(e, p) < 0.01) || dist(p, now[i]!) < 0.01);
}
/** The text outside the replacements is unchanged (each replacement is checked against the result). */
function onlyThere(before: string, reps: readonly Replacement[]): string {
  const after = applyReplacements(before, reps);
  const sorted = [...reps].sort((x, y) => x.from - y.from);
  let i = 0;
  let j = 0;
  for (const r of sorted) {
    expect(after.slice(j, j + (r.from - i))).toBe(before.slice(i, r.from));
    j += r.from - i;
    expect(after.slice(j, j + r.insert.length)).toBe(r.insert);
    j += r.insert.length;
    i = r.to;
  }
  expect(after.slice(j)).toBe(before.slice(i));
  return after;
}

describe.skipIf(!available())('the round trip (pdfLaTeX)', () => {
  it('A: a Bézier control point, 10 pt right and 5 pt down', async () => {
    const r = await readSpike(1);
    const m = statement(r, '\\draw[blue, thick]');
    const v = m.vertices.find((x) => x.role === 'control')!;
    const target = moved(v.canvas, [10, -5]);
    const reps = moveVertex(r.text, m, v, target)!;
    const r2 = await readSpike(1, onlyThere(r.text, reps));
    const v2 = statement(r2, '\\draw[blue, thick]').vertices.find((x) => x.role === 'control')!;
    expect(dist(v2.canvas, target)).toBeLessThan(0.3);
    expect(othersStill(r, r2, [v.canvas])).toBe(true);
  });

  it('B: a node placed with at, 20 pt right and 6 pt up; what names it follows', async () => {
    const r = await readSpike(1);
    const m = statement(r, '\\node[draw, ellipse');
    const v = m.vertices.find((x) => x.role === 'at')!;
    const centre = m.nodeMatches[0]!.cap.anchors.center!;
    const reps = moveVertex(r.text, m, v, moved(v.canvas, [20, 6]))!;
    const r2 = await readSpike(1, onlyThere(r.text, reps));
    const c2 = statement(r2, '\\node[draw, ellipse').nodeMatches[0]!.cap.anchors.center!;
    expect(dist(c2, moved(centre, [20, 6]))).toBeLessThan(0.3);
    const arrow = statement(r, '\\draw[->] (lab.south)').vertices[0]!.canvas;
    const arrow2 = statement(r2, '\\draw[->] (lab.south)').vertices[0]!.canvas;
    expect(dist(moved(arrow, [c2[0] - centre[0], c2[1] - centre[1]]), arrow2)).toBeLessThan(0.05);
    expect(othersStill(r, r2, [arrow, v.canvas])).toBe(true);
  });

  it('C: a corner in a shifted, rotated scope with x and y of 8 mm, 12 pt right on the page', async () => {
    const r = await readSpike(3);
    const m = statement(r, '\\draw[fill=soft]');
    const v = m.vertices[1]!;
    const target = moved(v.canvas, [12, 0]);
    const r2 = await readSpike(3, onlyThere(r.text, moveVertex(r.text, m, v, target)!));
    expect(dist(statement(r2, '\\draw[fill=soft]').vertices[1]!.canvas, target)).toBeLessThan(0.3);
    expect(othersStill(r, r2, [v.canvas])).toBe(true);
  });

  it('D: the apex of a triangle two scopes deep, 4 pt left and 9 pt up', async () => {
    const r = await readSpike(3);
    const m = statement(r, '\\draw (0,0) -- (2,0)');
    const v = m.vertices[2]!;
    const target = moved(v.canvas, [-4, 9]);
    const r2 = await readSpike(3, onlyThere(r.text, moveVertex(r.text, m, v, target)!));
    expect(dist(statement(r2, '\\draw (0,0) -- (2,0)').vertices[2]!.canvas, target)).toBeLessThan(0.3);
    expect(othersStill(r, r2, [v.canvas])).toBe(true);
  });

  it('E: a ++ point moved alone; the + point after it is rewritten to stay', async () => {
    const r = await readSpike(1);
    const m = statement(r, '\\draw[->, thick]');
    const v = m.vertices[2]!;
    const next = m.vertices[3]!;
    expect(v.coord.rel).toBe('++');
    expect(next.coord.rel).toBe('+');
    const target = moved(v.canvas, [5, 5]);
    const reps = moveVertex(r.text, m, v, target, { alone: true })!;
    const r2 = await readSpike(1, onlyThere(r.text, reps));
    const m2 = statement(r2, '\\draw[->, thick]');
    expect(dist(m2.vertices[2]!.canvas, target)).toBeLessThan(0.3);
    expect(dist(m2.vertices[3]!.canvas, next.canvas)).toBeLessThan(0.3);
    expect(othersStill(r, r2, [v.canvas, next.canvas])).toBe(true);
  });

  it("F: a node's text; TeX lays the rest out again", async () => {
    const r = await readSpike(2);
    const m = statement(r, '\\node[state, right=of idle]');
    const spec = m.nodeMatches[0]!.spec;
    const r2 = await readSpike(2, onlyThere(r.text, setNodeText(r.text, spec, 'busy $\\lambda_1+\\lambda_2$')));
    const a = m.nodeMatches[0]!.cap;
    const b = statement(r2, '\\node[state, right=of idle]').nodeMatches[0]!.cap;
    const c = centres(r);
    const c2 = centres(r2);
    expect(b.text.wd).toBeGreaterThan(a.text.wd + 10);
    expect(Math.abs(a.anchors.west![0] - b.anchors.west![0])).toBeLessThan(0.01);
    expect(Math.abs(c2.done![0] - c2.busy![0])).toBeLessThan(0.01);
    expect(c2.done![0]).toBeGreaterThan(c.done![0] + 5);
    expect(dist(c.idle!, c2.idle!)).toBeLessThan(0.01);
    expect(dist(c.start!, c2.start!)).toBeLessThan(0.01);
  });

  it('G: a node placed by right=of, 15 pt further: the distance is written', async () => {
    const r = await readSpike(2);
    const m = statement(r, '\\node[state, right=of idle]');
    const idle = statement(r, '\\node[state] (idle)').nodeMatches[0]!.cap;
    const busy = m.nodeMatches[0]!.cap;
    const want = busy.anchors.west![0] - idle.anchors.east![0] + 15;
    const reps = setPlacementDistance(r.text, m.nodeMatches[0]!.spec, want)!;
    const after = onlyThere(r.text, reps);
    expect(after).toMatch(/right=[\d.]+mm of idle/);
    const r2 = await readSpike(2, after);
    const busy2 = statement(r2, '\\node[state, right=').nodeMatches[0]!.cap;
    expect(Math.abs(busy2.anchors.west![0] - idle.anchors.east![0] - want)).toBeLessThan(0.3);
  });

  it('H: a new statement after the last one, at its indentation', async () => {
    const r = await readSpike(2);
    const reps = insertStatement(r.pic, '\\draw[flow] (done) -- ++(1.5,0) node[right] {out};');
    const r2 = await readSpike(2, onlyThere(r.text, reps));
    const added = r2.match.items[r2.match.items.length - 1]!;
    expect(r2.match.items.length).toBe(r.match.items.length + 1);
    expect(added.status).toBe('editable');
    expect(added.vertices[1]!.canvas[0] - added.vertices[0]!.canvas[0]).toBeCloseTo(1.5 * UNIT.cm!, 1);
    const c = centres(r);
    const c2 = centres(r2);
    expect(Object.entries(c).every(([k, p]) => dist(p, c2[k]!) < 0.01)).toBe(true);
  });

  it('I: one option replaced, another added where the statement had none', async () => {
    const r = await readSpike(1);
    const m = statement(r, '\\draw[blue, thick]');
    const st = m.item as Statement;
    const opts = st.ops[0]!.kind === 'options' ? st.ops[0]! : null;
    const blue = opts!.list.find((x) => x.key === 'blue')!;
    const bare = statement(r, '\\draw (30:1.2)').item as Statement;
    const reps = [...replaceOption(r.text, blue, 'ink!60'), ...setOption(r.text, bare, 'dashed', true)];
    const r2 = await readSpike(1, onlyThere(r.text, reps));
    expect(statement(r2, '\\draw[ink!60, thick]').status).toBe('editable');
    expect(statement(r2, '\\draw[dashed] (30:1.2)').status).toBe('editable');
    expect(othersStill(r, r2, [])).toBe(true);
  });

  it('every editable statement of the corpus: one draggable point, moved, lands where it was put', { timeout: 900_000 }, async () => {
    let tried = 0;
    const misses: string[] = [];
    for (const name of fs.readdirSync(CORPUS).filter((f) => f.endsWith('.tex')).sort()) {
      const src = fs.readFileSync(path.join(CORPUS, name), 'utf8');
      for (const [i, f] of picturesIn(src).entries()) {
        if (f.kind !== 'environment' || f.inDefinition) continue;
        const r = await read(src, f);
        if (r.match.mode !== 'editable') continue;
        // the first draggable point of each editable statement, all moved in one edit
        const targets: Array<{ stmt: number; vertex: number; to: Pt }> = [];
        const reps: Replacement[] = [];
        r.match.items.forEach((m, k) => {
          if (m.status !== 'editable') return;
          const j = m.vertices.findIndex((v) => v.draggable && v.role !== 'control');
          if (j < 0) return;
          const v = m.vertices[j]!;
          const to = moved(v.canvas, [3 + (k % 3), -2 + (k % 5)]);
          // a point that later relative points count from moves alone, so the shape stays put
          const e = moveVertex(r.text, m, v, to, { alone: true });
          if (!e) return;
          targets.push({ stmt: k, vertex: j, to });
          reps.push(...e);
        });
        if (!targets.length) continue;
        const r2 = await read(src, f, onlyThere(r.text, reps));
        for (const t of targets) {
          tried++;
          const was = r.match.items[t.stmt]!.vertices[t.vertex]!;
          const now = r2.match.items[t.stmt]?.vertices[t.vertex];
          // a relative point counts from a point that may have moved with a node moved in the same edit
          const want = was.base && now?.base ? moved(t.to, [now.base[0] - was.base[0], now.base[1] - was.base[1]]) : t.to;
          if (!now || dist(now.canvas, want) >= 0.3) misses.push(`${name} picture ${i + 1}, item ${t.stmt + 1}: ${now ? dist(now.canvas, want).toFixed(2) + ' pt off' : 'gone'}`);
        }
      }
    }
    expect(misses).toEqual([]);
    expect(tried).toBeGreaterThan(100);
  });
});
