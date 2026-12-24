// Plot mode in LuaLaTeX and XeLaTeX (docs/26 §5, stage P3): each axis of the pgfplots corpus,
// typeset alone after its paper's preamble through the core's Session (as the picture session runs
// it), is matched as pdfLaTeX's run matches it: the same axes, the same plots draggable along the
// same directions (or fixed for the same reasons), as many points, each drawn where pdfLaTeX draws
// it, and the same limits. Skipped without the engine. The LuaTeX tests run one at a time.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { EngineName } from '@texforge/protocol';
import { defaultResources } from '../../core/src/host/resources.ts';
import { enginePreviews } from '../../core/src/host/engines.ts';
import { openSession } from '../../core/test/integration/session-driver.ts';
import { LUA_LOCK_WAIT_MS, lockLuaTests, unlockLuaTests } from '../../engine-wasm/test/luatex-helpers.ts';
import { CAPTURE_MACROS, markPicture, matchAxes, parsePicture, picturesIn, prelude, readCapture } from '../src/index.ts';
import type { AxisMatch } from '../src/index.ts';
import { folderFiles, typesetAxisPicture } from './axis-run.ts';
import { available, CORPUS, MACROS } from './typeset.ts';

const engineDir = defaultResources().engineDir;
const has = (wasm: string): boolean => fs.existsSync(path.join(engineDir, wasm));
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'tf-axis-engines-'));
afterAll(() => fs.rmSync(scratch, { recursive: true, force: true }));

interface Case {
  name: string;
  paper: string;
  at: { from: number; to: number };
  files: Record<string, string>;
}

/** Each axis picture of the corpus, alone after its paper's preamble (a run takes one axis, not the paper's eight). */
function cases(): Case[] {
  const out: Case[] = [];
  const add = (file: string, files: Record<string, string>): void => {
    const text = fs.readFileSync(file, 'utf8');
    const begin = text.indexOf('\\begin{document}');
    const head = text.slice(0, begin) + '\\begin{document}\n';
    picturesIn(text).forEach((f, i) => {
      const pic = text.slice(f.from, f.to);
      if (!/\\begin\{(?:axis|semilog[xy]axis|loglogaxis|groupplot)\}/.test(pic)) return;
      const paper = `${head}${pic}\n\\end{document}\n`;
      out.push({ name: `${path.basename(file)} #${i + 1}`, paper, at: { from: head.length, to: head.length + pic.length }, files });
    });
  };
  for (const f of ['pgfplots-lines', 'pgfplots-scatter', 'pgfplots-bars', 'pgfplots-log', 'pgfplots-more']) add(path.join(CORPUS, `${f}.tex`), {});
  const dir = path.join(CORPUS, 'pgfplots-files');
  add(path.join(dir, 'paper.tex'), folderFiles(dir, 'paper.tex'));
  return out;
}

let dirs = 0;
async function captureIn(engine: EngineName, c: Case): Promise<{ matches: AxisMatch[]; engine: string | null }> {
  const dir = path.join(scratch, `p${++dirs}`);
  fs.mkdirSync(dir);
  const pic = parsePicture(c.paper.slice(c.at.from, c.at.to));
  const marked = markPicture(pic);
  fs.writeFileSync(path.join(dir, 'main.tex'), prelude() + c.paper.slice(0, c.at.from) + marked.text + c.paper.slice(c.at.to));
  fs.writeFileSync(path.join(dir, CAPTURE_MACROS), MACROS);
  for (const [name, body] of Object.entries(c.files)) fs.writeFileSync(path.join(dir, name), body);
  const o = await openSession(dir, { cacheDir: path.join(scratch, 'cache'), engine });
  try {
    const bytes = o.session.host!.vfs.overlayFile('/p/main.tfcap');
    expect(bytes, `${c.name}: a capture`).not.toBeNull();
    return { matches: matchAxes(pic, marked, bytes!), engine: readCapture(bytes!).engine };
  } finally {
    o.session.dispose();
  }
}

/** What plot mode makes of a run: each axis's plots, their drag and why, their points (canvas to 0.1 pt), the limits. */
function shape(ms: AxisMatch[]): unknown {
  const r = (v: number | null | undefined, k = 10): number | null => (v == null ? null : Math.round(v * k) / k);
  return ms.map((m) => ({
    mapped: m.mapped,
    plotsWhy: m.plotsWhy,
    limits: m.cap ? m.cap.scales.slice(0, 2).map((s) => [s.mode, r(s.min, 1000), r(s.max, 1000)]) : null,
    plots: m.plots.map((p) => ({ drag: p.drag, why: p.why, confirmed: p.confirmed, points: p.points.map((q) => (q.canvas ? [r(q.canvas[0]), r(q.canvas[1])] : null)) })),
  }));
}

const all = available() ? cases() : [];
const pdf = new Map<string, unknown>();

/** pdfLaTeX's shape of each case, made once. */
async function pdfShape(c: Case): Promise<unknown> {
  if (!pdf.has(c.name)) {
    const r = await typesetAxisPicture(c.paper, c.at, { files: c.files });
    expect(r.errors, c.name).toEqual([]);
    pdf.set(c.name, shape(matchAxes(r.pic, r.marked, r.capture)));
  }
  return pdf.get(c.name);
}

function engineSuite(engine: EngineName, kind: 'luatex' | 'xetex', ok: boolean): void {
  describe.skipIf(!ok)(`plot mode in ${engine}`, () => {
    if (kind === 'luatex') {
      beforeAll(() => lockLuaTests(), LUA_LOCK_WAIT_MS);
      afterAll(() => unlockLuaTests());
    }
    it('each axis of the pgfplots corpus: matched as pdfLaTeX’s run matches it', { timeout: 1_800_000 }, async () => {
      expect(all.length).toBeGreaterThan(25);
      for (const c of all) {
        const want = await pdfShape(c);
        const got = await captureIn(engine, c);
        expect(got.engine, c.name).toBe(kind);
        expect(shape(got.matches), c.name).toEqual(want);
      }
    });
  });
}

engineSuite('lualatex', 'luatex', available() && (has('tfluatex.wasm') || has('tfluahbtex.wasm')));
engineSuite('xelatex', 'xetex', available() && has('tfxetex.wasm') && enginePreviews(engineDir, 'xetex'));
