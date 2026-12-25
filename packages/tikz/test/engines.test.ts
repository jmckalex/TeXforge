// The capture macros in LuaLaTeX and XeLaTeX (docs/22 §1.3, Engines), through the core's Session as
// the picture session will run them: for each picture of the spikes' paper the capture is made and
// closed by PAGE, the engine is named in its head, the check finds what pdfLaTeX's run found (the
// same items editable and shown, as many points and nodes), the paper's pages are those of a run
// without the macros, pixel for pixel, and the picture's own page has the size of its box. The same
// for tikz-cd diagrams (docs/24 §7): one of each tikzcd paper, with the one in gather* and the one
// with a macro's arrow, read as pdfLaTeX reads them (the grid, cells, arrows tied, editable, shown).
// Skipped without the engine. The LuaTeX tests run one at a time (lockLuaTests).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type * as mupdf from 'mupdf';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { EngineName } from '@texforge/protocol';
import { defaultResources } from '../../core/src/host/resources.ts';
import { enginePreviews } from '../../core/src/host/engines.ts';
import type { PdfObjectsOutput } from '../../core/src/objects/index.ts';
import { bundleDoc, openSession, pixmap, same } from '../../core/test/integration/session-driver.ts';
import type { Opened } from '../../core/test/integration/session-driver.ts';
import { LUA_LOCK_WAIT_MS, lockLuaTests, unlockLuaTests } from '../../engine-wasm/test/luatex-helpers.ts';
import { CAPTURE_MACROS, markPicture, matchDiagram, matchPicture, parsePicture, picturesIn, prelude, readCapture, readDiagram } from '../src/index.ts';
import type { DiagramMatch, PictureMatch } from '../src/index.ts';
import { available, CORPUS, MACROS, typesetPicture } from './typeset.ts';

const engineDir = defaultResources().engineDir;
const has = (wasm: string): boolean => fs.existsSync(path.join(engineDir, wasm));
const paper = fs.readFileSync(path.join(CORPUS, 'spike-paper.tex'), 'utf8');
const pictures = picturesIn(paper);
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'tf-tikz-engines-'));
afterAll(() => fs.rmSync(scratch, { recursive: true, force: true }));

let dirs = 0;
/** A project folder holding `main.tex` (and the macro file), opened in a session and run to its end. */
async function run(engine: EngineName, main: string): Promise<Opened> {
  const dir = path.join(scratch, `p${++dirs}`);
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, 'main.tex'), main);
  fs.writeFileSync(path.join(dir, CAPTURE_MACROS), MACROS);
  return openSession(dir, { cacheDir: path.join(scratch, 'cache'), engine });
}
const docs = (o: Opened): mupdf.Document[] => o.client.currentBundles().map((b) => bundleDoc(b.output as PdfObjectsOutput, o.shared));
const counts = (m: PictureMatch): string =>
  `${m.mode} ${m.items.map((i) => i.status[0]).join('')} points ${m.items.reduce((k, i) => k + i.vertices.length, 0)} nodes ${m.items.reduce((k, i) => k + i.nodeMatches.length, 0)}`;
const cdCounts = (m: DiagramMatch): string =>
  `${m.mode} grid ${m.grid?.rows}x${m.grid?.columns} cells ${m.cells.filter((c) => c.node).length}/${m.cells.length} ran ${m.ran.length} arrows ${m.arrows.map((a) => `${a.status[0]}${a.labels[0]}`).join(' ')}`;
/** Diagrams of the tikzcd papers: the first of each, the one in gather* (forms 9), the one with a macro's arrow (shown 2). */
const DIAGRAMS: Array<[string, number]> = [
  ['tikzcd-absolute.tex', 1], ['tikzcd-arrows.tex', 1], ['tikzcd-basics.tex', 1], ['tikzcd-forms.tex', 1], ['tikzcd-forms.tex', 9],
  ['tikzcd-labels.tex', 1], ['tikzcd-layout.tex', 1], ['tikzcd-shown.tex', 2], ['tikzcd-twocells.tex', 1],
];

function engineSuite(engine: EngineName, kind: 'luatex' | 'xetex', ok: boolean): void {
  describe.skipIf(!ok)(`the capture in ${engine}`, () => {
    if (kind === 'luatex') {
      beforeAll(() => lockLuaTests(), LUA_LOCK_WAIT_MS);
      afterAll(() => unlockLuaTests());
    }
    it("each picture of the spikes' paper: read as pdfLaTeX reads it; the pages unchanged", { timeout: 1_200_000 }, async () => {
      const plain = await run(engine, paper);
      const base = docs(plain);
      plain.session.dispose();
      expect(base.length).toBeGreaterThan(0);
      for (const [i, f] of pictures.entries()) {
        const pic = parsePicture(paper.slice(f.from, f.to));
        const marked = markPicture(pic);
        const o = await run(engine, prelude() + paper.slice(0, f.from) + marked.text + paper.slice(f.to));
        const bytes = o.session.host!.vfs.overlayFile('/p/main.tfcap');
        const pages = docs(o);
        o.session.dispose();
        expect(bytes, `picture ${i + 1}: a capture`).not.toBeNull();
        const cap = readCapture(bytes!);
        expect([cap.version, cap.engine, cap.unsupported, cap.close, cap.truncated], `picture ${i + 1}`).toEqual([1, kind, [], 'page', false]);
        // what pdfLaTeX's run makes of the same picture
        const pdf = await typesetPicture(paper, f);
        expect(counts(matchPicture(pic, marked, cap)), `picture ${i + 1}`).toBe(counts(matchPicture(pdf.pic, pdf.marked, readCapture(pdf.capture))));
        // the paper's pages, and one more of the box's size (pt → bp)
        expect(pages.length, `picture ${i + 1}: pages`).toBe(base.length + 1);
        const size = (d: mupdf.Document): number[] => d.loadPage(0).getBounds().map((x) => Math.round(x * 100) / 100);
        const want = [0, 0, (cap.box!.wd * 72) / 72.27, ((cap.box!.ht + cap.box!.dp) * 72) / 72.27].map((x) => Math.round(x * 100) / 100);
        const k = pages.findIndex((d) => size(d).every((x, j) => Math.abs(x - want[j]!) <= 0.02));
        expect(k, `picture ${i + 1}: a page ${want.join(' ')} (the pages: ${pages.map((d) => size(d).join(' ')).join('; ')})`).toBeGreaterThanOrEqual(0);
        const rest = pages.filter((_, j) => j !== k);
        rest.forEach((d, j) => expect(same(pixmap(d, 0), pixmap(base[j]!, 0)), `picture ${i + 1}: page ${j + 1} as without the macros`).toBe(true));
      }
    });

    it('tikz-cd diagrams: read as pdfLaTeX reads them; the pages unchanged', { timeout: 1_200_000 }, async () => {
      const bases = new Map<string, mupdf.Document[]>();
      for (const [name, n] of DIAGRAMS) {
        const text = fs.readFileSync(path.join(CORPUS, name), 'utf8');
        const f = picturesIn(text)[n - 1]!;
        const at = `${name} ${n}`;
        if (!bases.has(name)) {
          const plain = await run(engine, text);
          bases.set(name, docs(plain));
          plain.session.dispose();
        }
        const base = bases.get(name)!;
        const marked = markPicture(parsePicture(text.slice(f.from, f.to)));
        const o = await run(engine, prelude() + text.slice(0, f.from) + marked.text + text.slice(f.to));
        const bytes = o.session.host!.vfs.overlayFile('/p/main.tfcap');
        const pages = docs(o);
        o.session.dispose();
        expect(bytes, `${at}: a capture`).not.toBeNull();
        const cap = readCapture(bytes!);
        expect([cap.version, cap.engine, cap.unsupported, cap.cdUnsupported, cap.close, cap.truncated], at).toEqual([1, kind, [], [], 'page', false]);
        const pdf = await typesetPicture(text, f);
        const d = readDiagram(text.slice(f.from, f.to));
        expect(cdCounts(matchDiagram(d, cap)), at).toBe(cdCounts(matchDiagram(d, readCapture(pdf.capture))));
        expect(pages.length, `${at}: pages`).toBe(base.length + 1);
        const size = (x: mupdf.Document): number[] => x.loadPage(0).getBounds().map((v) => Math.round(v * 100) / 100);
        const want = [0, 0, (cap.box!.wd * 72) / 72.27, ((cap.box!.ht + cap.box!.dp) * 72) / 72.27].map((v) => Math.round(v * 100) / 100);
        const k = pages.findIndex((x) => size(x).every((v, j) => Math.abs(v - want[j]!) <= 0.02));
        expect(k, `${at}: a page ${want.join(' ')}`).toBeGreaterThanOrEqual(0);
        pages.filter((_, j) => j !== k).forEach((x, j) => expect(same(pixmap(x, 0), pixmap(base[j]!, 0)), `${at}: page ${j + 1} as without the macros`).toBe(true));
      }
    });
  });
}

engineSuite('lualatex', 'luatex', available() && (has('tfluatex.wasm') || has('tfluahbtex.wasm')));
engineSuite('xelatex', 'xetex', available() && has('tfxetex.wasm') && enginePreviews(engineDir, 'xetex'));
