// Stage 6's transformations on every picture of the corpus, against TeX (docs/22 §7, the round trip;
// as stage 1 moved one point of every editable statement): every editable path statement turned by
// 20° about its middle, then scaled by 1.2 about it; every node and matrix placed by its numbers
// turned and scaled about a point beside it (its own options, its `at` moved round the point); and
// every scope at the top of a picture shifted;
// in each new run the statement's own points (those its numbers place) are where the canvas
// transformation puts them, within 0.3 pt, through the frames the capture reports.
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { about, applyAffine, applyReplacements, dist, frameBefore, isNodeStatement, matchPicture, picturesIn, readCapture, rotateAbout, rotateNode, rotation, scaleAbout, scaleNodeAbout, scaling, shiftBy, translation } from '../src/index.ts';
import type { Affine, ItemMatch, Picture, PictureMatch, Pt, Replacement, Scope, Statement } from '../src/index.ts';
import { available, CORPUS, typesetPicture } from './typeset.ts';

interface Read {
  pic: Picture;
  match: PictureMatch;
}

async function read(src: string, at: { from: number; to: number }, text: string): Promise<Read> {
  const run = await typesetPicture(src, at, { replace: text });
  if (run.errors.length) throw new Error(`${run.errors.join('\n')}\n${text}`);
  return { pic: run.pic, match: matchPicture(run.pic, run.marked, readCapture(run.capture)) };
}

const own = (m: ItemMatch): Pt[] => m.vertices.filter((v) => v.draggable && v.coord.rel === '').map((v) => v.canvas);
const middle = (ps: Pt[]): Pt => [(Math.min(...ps.map((p) => p[0])) + Math.max(...ps.map((p) => p[0]))) / 2, (Math.min(...ps.map((p) => p[1])) + Math.max(...ps.map((p) => p[1]))) / 2];

describe.skipIf(!available())('stage 6 on the corpus (pdfLaTeX)', () => {
  it('turns, scales and shifts, each landing within 0.3 pt', { timeout: 1_200_000 }, async () => {
    let tried = 0;
    const misses: string[] = [];
    // node-like statements turned and scaled by their own options, matrices among them
    const nodeLike = { nodes: 0, matrices: 0 };
    for (const name of fs.readdirSync(CORPUS).filter((f) => f.endsWith('.tex')).sort()) {
      const src = fs.readFileSync(path.join(CORPUS, name), 'utf8');
      for (const [i, f] of picturesIn(src).entries()) {
        if (f.kind !== 'environment' || f.inDefinition) continue;
        const r = await read(src, f, src.slice(f.from, f.to));
        if (r.match.mode !== 'editable') continue;
        const text = r.pic.text;
        // turned, then scaled: each statement about its own middle
        for (const how of ['rotate', 'scale'] as const) {
          const reps: Replacement[] = [];
          const want = new Map<number, Affine>();
          r.match.items.forEach((m, k) => {
            const st = m.item;
            if (m.status !== 'editable' || st.kind !== 'statement' || st.command === 'coordinate') return;
            const pts = own(m);
            if (pts.length === 0) return;
            if (isNodeStatement(st)) {
              // a node or a matrix: its own options turn and scale it about where it is placed (TikZ's
              // node frame), so about another point its `at` moves round that point too
              const spec = st.ops[0];
              const at = m.vertices.find((v) => v.role === 'at' && v.node === spec && v.draggable && v.coord.rel === '');
              if (spec?.kind !== 'nodespec' || !at) return;
              const c: Pt = [at.canvas[0] + 12, at.canvas[1] - 7];
              const e = how === 'rotate' ? rotateNode(text, m, spec, 20, c) : scaleNodeAbout(text, m, spec, 1.2, c);
              if (!e || e.length === 0) return;
              reps.push(...e);
              want.set(k, how === 'rotate' ? about(rotation(20), c) : about(scaling(1.2), c));
              nodeLike[st.command === 'matrix' ? 'matrices' : 'nodes']++;
              return;
            }
            const frame = frameBefore(r.match, r.pic, st);
            if (!frame) return;
            const c = middle(pts);
            const e = how === 'rotate' ? rotateAbout(text, st as Statement, 20, c, frame) : scaleAbout(text, st as Statement, 1.2, 1.2, c, frame);
            if (!e || e.length === 0) return;
            reps.push(...e);
            want.set(k, how === 'rotate' ? about(rotation(20), c) : about(scaling(1.2), c));
          });
          if (want.size === 0) continue;
          const r2 = await read(src, f, applyReplacements(text, reps));
          for (const [k, m] of want) {
            tried++;
            const before = r.match.items[k]!.vertices.filter((v) => v.draggable && v.coord.rel === '');
            const after = r2.match.items[k]?.vertices.filter((v) => v.coord.rel === '') ?? [];
            const idx = r.match.items[k]!.vertices.filter((v) => v.coord.rel === '').map((v) => v.draggable);
            const now = after.filter((_, j) => idx[j]);
            if (now.length !== before.length) {
              misses.push(`${name} picture ${i + 1}, item ${k + 1} (${how}): ${now.length} points where ${before.length} were`);
              continue;
            }
            before.forEach((v, j) => {
              const d = dist(applyAffine(m, v.canvas), now[j]!.canvas);
              if (d >= 0.3) misses.push(`${name} picture ${i + 1}, item ${k + 1} (${how}), point ${j}: ${d.toFixed(2)} pt off`);
            });
          }
        }
        // every scope at the top shifted by (3, -2) pt: what it holds moves with it
        const tops = r.pic.items.filter((it): it is Scope => it.kind === 'scope' && it.env === 'scope');
        const reps: Replacement[] = [];
        for (const s of tops) {
          const frame = frameBefore(r.match, r.pic, s);
          const e = frame ? shiftBy(text, s, [3, -2], frame) : null;
          if (e) reps.push(...e);
        }
        if (reps.length === 0) continue;
        const r2 = await read(src, f, applyReplacements(text, reps));
        r.match.items.forEach((m, k) => {
          const inside = tops.some((s) => s.span.from <= m.item.span.from && m.item.span.to <= s.span.to);
          const d = inside ? translation(3, -2) : translation(0, 0);
          m.vertices.forEach((v, j) => {
            const now = r2.match.items[k]?.vertices[j];
            if (!now || !v.draggable) return;
            tried++;
            const off = dist(applyAffine(d, v.canvas), now.canvas);
            // a point that follows a node outside the scope stays; one inside moves
            if (off >= 0.3 && v.coord.form !== 'node' && v.coord.form !== 'anchor') misses.push(`${name} picture ${i + 1}, item ${k + 1} (shift), point ${j}: ${off.toFixed(2)} pt off`);
          });
        });
      }
    }
    expect(misses).toEqual([]);
    expect(tried).toBeGreaterThan(300);
    expect(nodeLike.nodes).toBeGreaterThan(20);
    expect(nodeLike.matrices).toBeGreaterThanOrEqual(4);
  });
});
