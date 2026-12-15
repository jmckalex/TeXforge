// Gate 2 of the integration (handover/integration.md): every page the session delivers during an
// editing script, drawn by packages/preview's rasteriser from the Page and Resources messages as
// the preview pane receives them, is pixel-identical to the same page of a clean ordinary build
// (no preview mode, the whole PDF drawn by mupdf) of the files and generated files it was typeset
// from. Provisional pages are drawn (they must draw) but compared only once final.
//
// The world of a page is taken when it is delivered: the session emits a page as the engine ships
// it, before any later change is applied, so the host's project overrides and generation then are
// those it was typeset from.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as mupdf from 'mupdf';
import type { FileChange, SessionMessage } from '@texforge/protocol';
import { afterAll, describe, expect, it } from 'vitest';
import { Session } from '../../src/session/session.ts';
import { Reference } from '../../src/conductor/oracle/reference.ts';
import { Prng } from '../../src/conductor/oracle/fuzz.ts';
import type { Generation } from '../../src/generation/generation.ts';
import { REPO_ROOT } from '../../src/host/tree.ts';
import { drawTile, pageTile } from '../../../preview/src/raster/draw.ts';
import { MupdfRasteriser } from '../../../preview/src/raster/rasteriser.ts';

mupdf.setLog({ warning: () => {}, error: () => {} });

const NOW = 1735732800;
const SCALE = 2;
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'tf-pixels-'));
process.env.TEXFORGE_DATA_DIR ??= path.join(scratch, 'data');
afterAll(() => fs.rmSync(scratch, { recursive: true, force: true }));

const sha = (px: Uint8ClampedArray) => createHash('sha256').update(px).digest('hex').slice(0, 16);

interface Drawn {
  world: string;
  index: number;
  epoch: number;
  hash: string;
}

interface World {
  changes: FileChange[];
  generation: Generation;
}

/**
 * Runs `script` (edits to `main`, each followed by up to `steps` session steps, or by quiet when
 * `steps` is undefined) and compares every final page delivered with the clean ordinary build.
 */
async function gate2(dir: string, main: string, script: Array<{ insert: string; at: string; steps?: number }>) {
  const r = new MupdfRasteriser({ strategy: 'live' });
  const worlds = new Map<string, World>();
  const drawn: Drawn[] = [];
  let provisional = 0;
  let session: Session;
  const worldNow = (): string => {
    const h = session.host!;
    const changes = h.projectChanges();
    const generation = h.vfs.generation;
    const key = `${generation.id}|${changes.map((c) => `${c.file}:${c.version}`).join(',')}`;
    if (!worlds.has(key)) worlds.set(key, { changes, generation });
    return key;
  };
  const emit = (m: SessionMessage) => {
    if (m.type === 'resources') r.setResources(m.epoch, m.objects);
    if (m.type !== 'page' || m.output.kind !== 'pdf-objects') return;
    r.setPage(m.index, m);
    const bm = r.renderNow(m.index, r.bounds(m.index, SCALE), SCALE);
    if (m.provisional) {
      provisional++;
      return;
    }
    drawn.push({ world: worldNow(), index: m.index, epoch: m.epoch, hash: sha(bm.pixels) });
  };
  session = new Session({ emit, cacheDir: scratch }, { autoRun: false });
  const quiet = async (limit = Infinity) => {
    for (let i = 0; i < limit; i++) {
      // Back to the event loop now and then: vitest's worker answers its RPC there.
      if (i % 100 === 99) await new Promise((res) => setImmediate(res));
      const s = await session.step();
      if (s.busy) continue;
      if (s.wakeAt !== undefined) {
        await new Promise((res) => setTimeout(res, Math.max(0, s.wakeAt! - session.clock.now())));
        continue;
      }
      return;
    }
  };
  session.receive({ type: 'open', root: dir, main, engine: 'pdflatex', settings: { shellEscape: 'off', bibliography: 'auto', date: { fixed: NOW } } });
  await quiet();
  let text = fs.readFileSync(path.join(dir, main));
  let version = 0;
  for (const e of script) {
    const at = text.indexOf(e.at);
    expect(at, e.at).toBeGreaterThanOrEqual(0);
    const insert = new TextEncoder().encode(e.insert);
    text = Buffer.concat([text.subarray(0, at), insert, text.subarray(at)]);
    session.receive({ type: 'files', changes: [{ file: main, version: ++version, edits: [{ from: at, to: at, insert }] }] });
    await quiet(e.steps);
  }
  await quiet();
  const ref = session.host!.options;

  // The clean ordinary builds, one per world.
  const expected = new Map<string, string[]>();
  for (const [key, w] of worlds) {
    const reference = new Reference({ project: ref.project, main, now: NOW, tree: ref.tree, preview: false });
    const host = await reference.use(w.changes, w.generation);
    reference.runToEnd();
    expect(host.status, key).toBe('finished');
    const pdf = host.vfs.overlayFile(`/p/${path.basename(main, '.tex')}.pdf`)!;
    const doc = mupdf.Document.openDocument(pdf.slice(), 'application/pdf');
    const hashes: string[] = [];
    for (let i = 0; i < doc.countPages(); i++) {
      const p = doc.loadPage(i);
      hashes.push(sha(drawTile(p, pageTile(p, SCALE), SCALE).pixels));
      p.destroy();
    }
    doc.destroy();
    reference.dispose();
    expected.set(key, hashes);
  }
  const wrong = drawn.filter((d) => expected.get(d.world)![d.index] !== d.hash);
  r.dispose();
  session.dispose();
  return { drawn, worlds: worlds.size, provisional, wrong, phase: session.conductor?.phase };
}

/** Keystrokes: a sentence typed a word at a time at `at`, each word followed by a few steps. */
function typing(at: string, sentence: string, rng: Prng): Array<{ insert: string; at: string; steps?: number }> {
  // Each word goes in before the anchor, so after the words before it.
  return sentence.split(' ').map((w) => ({ insert: w + ' ', at, steps: rng.int(0, 40) }));
}

describe('gate 2: delivered pages draw as the clean ordinary build', () => {
  it('corpus/article: typing, a new section, a moved label', { timeout: 600_000 }, async () => {
    const rng = new Prng(3);
    const script = [
      ...typing('Look at a page', 'Here the typing begins, a word at a time, with the pages following it.', rng),
      { insert: '\\section{An inserted section}\\label{sec:new}\nSee page~\\pageref{sec:new}. ', at: 'Look at a page' },
      ...typing('Look at a page', 'More words after the section, so that the lines move down the page.', rng),
      { insert: '\\newpage\n', at: 'Look at a page', steps: 5 },
    ];
    const g = await gate2(path.join(REPO_ROOT, 'corpus/article'), 'main.tex', script);
    console.log(`article: ${g.drawn.length} pages drawn in ${g.worlds} worlds, ${g.provisional} provisional`);
    expect(g.drawn.length).toBeGreaterThan(30);
    expect(g.wrong).toEqual([]);
  });

  it('TikZ transparency: provisional pages become final and draw as the clean build', { timeout: 600_000 }, async () => {
    const rng = new Prng(5);
    const dir = path.join(import.meta.dirname, 'docs/tikz-transparency');
    const g = await gate2(dir, 'main.tex', [
      ...typing('\\subsection', 'Typed before the first subsection. ', rng),
      { insert: '\\begin{tikzpicture}\\fill[blue,opacity=0.3] (0,0) circle (1);\\end{tikzpicture}\n', at: '\\subsection', steps: 20 },
    ]);
    console.log(`tikz: ${g.drawn.length} pages drawn in ${g.worlds} worlds, ${g.provisional} provisional`);
    expect(g.provisional).toBeGreaterThan(0);
    expect(g.wrong).toEqual([]);
  });

  it('corpus/natbib-bibtex: citations through BibTeX', { timeout: 600_000 }, async () => {
    const rng = new Prng(9);
    const dir = path.join(REPO_ROOT, 'corpus/natbib-bibtex');
    const text = fs.readFileSync(path.join(dir, 'main.tex'), 'utf8');
    const anchor = /\\section\{[^}]*\}/.exec(text.slice(text.indexOf('\\begin{document}')))![0];
    const g = await gate2(dir, 'main.tex', typing(anchor, 'Words typed before a section of the bibliography document.', rng));
    console.log(`natbib: ${g.drawn.length} pages drawn in ${g.worlds} worlds`);
    expect(g.wrong).toEqual([]);
  });
});
