// pgf's resource dictionaries on the picture's page (tfcapture.tex, \tf@resources, and XeLaTeX's
// \tf@xbegin and \tf@xend): with each engine the picture's page draws its opacity (it names
// objects written before it, or with XeLaTeX on it); the paper's pages, a later picture's opacity
// included, are those of a run without the macros, pixel for pixel, and the run ends cleanly
// (LuaTeX stopped at the end when pgf's own objects were written early). Through the core's
// Session, as the picture session runs; skipped without the TeX tree or the engine.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { EngineName } from '@texforge/protocol';
import { defaultResources } from '../../core/src/host/resources.ts';
import { enginePreviews } from '../../core/src/host/engines.ts';
import type { PdfObjectsOutput } from '../../core/src/objects/index.ts';
import { bundleDoc, openSession, pixmap, same } from '../../core/test/integration/session-driver.ts';
import { LUA_LOCK_WAIT_MS, lockLuaTests, unlockLuaTests } from '../../engine-wasm/test/luatex-helpers.ts';
import { CAPTURE_MACROS, markPicture, parsePicture, picturesIn, prelude } from '../src/index.ts';
import { available, MACROS } from './typeset.ts';

const PAPER = String.raw`\documentclass{article}
\usepackage{tikz}
\begin{document}
Before.
\begin{tikzpicture}\fill[red, opacity=0.5] (0,0) rectangle (2,2);\end{tikzpicture}
\newpage
\begin{tikzpicture}\fill[blue, opacity=0.3] (0,0) rectangle (2,2);\end{tikzpicture}
\end{document}
`;

const engineDir = defaultResources().engineDir;
const has = (wasm: string): boolean => fs.existsSync(path.join(engineDir, wasm));
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'tf-tikz-resources-'));
afterAll(() => fs.rmSync(scratch, { recursive: true, force: true }));

async function pages(engine: EngineName, name: string, main: string): Promise<{ px: Uint8ClampedArray[]; sizes: number[][]; status: string }> {
  const dir = path.join(scratch, `${engine}-${name}`);
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, 'main.tex'), main);
  fs.writeFileSync(path.join(dir, CAPTURE_MACROS), MACROS);
  const o = await openSession(dir, { cacheDir: path.join(scratch, 'cache'), engine });
  const docs = o.client.currentBundles().map((b) => bundleDoc(b.output as PdfObjectsOutput, o.shared));
  const status = o.messages.filter((m) => m.type === 'status').at(-1);
  o.session.dispose();
  return { px: docs.map((d) => pixmap(d, 0)), sizes: docs.map((d) => d.loadPage(0).getBounds().map(Math.round)), status: status?.type === 'status' ? status.phase : '' };
}

function suite(engine: EngineName, ok: boolean, o: { lua?: boolean; opacity: boolean }): void {
  describe.skipIf(!ok)(`pgf's resources on the picture's page, ${engine}`, () => {
    if (o.lua) {
      beforeAll(() => lockLuaTests(), LUA_LOCK_WAIT_MS);
      afterAll(() => unlockLuaTests());
    }
    it(`${o.opacity ? 'the page draws its opacity; ' : ''}the paper is unchanged`, { timeout: 600_000 }, async () => {
      const f = picturesIn(PAPER)[0]!;
      const plain = await pages(engine, 'plain', PAPER);
      const marked = await pages(engine, 'marked', prelude() + PAPER.slice(0, f.from) + markPicture(parsePicture(PAPER.slice(f.from, f.to))).text + PAPER.slice(f.to));
      expect([plain.status, marked.status]).toEqual(['settled', 'settled']);
      expect(marked.px.length).toBe(plain.px.length + 1);
      // the picture's page (2 cm square, drawn at 2×): half red in its middle
      const [, , w] = marked.sizes[0]!;
      expect(w).toBe(57);
      const W = Math.round(w! * 2);
      const k = (Math.floor(W / 2) * W + Math.floor(W / 2)) * 3;
      expect([...marked.px[0]!.slice(k, k + 3)]).toEqual(o.opacity ? [255, 128, 128] : [255, 0, 0]);
      marked.px.slice(1).forEach((px, j) => expect(same(px, plain.px[j]!), `page ${j + 1}`).toBe(true));
    });
  });
}

suite('pdflatex', available(), { opacity: true });
suite('lualatex', available() && (has('tfluatex.wasm') || has('tfluahbtex.wasm')), { lua: true, opacity: true });
suite('xelatex', available() && has('tfxetex.wasm') && enginePreviews(engineDir, 'xetex'), { opacity: true });
