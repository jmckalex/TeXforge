/**
 * TikZ's figures against TeX Live 2025 (docs/19 §9.4): the made-up document typeset natively with
 * `-shell-escape` (twice, the dates fixed) and by TeXforge in wait mode, saving its figures. The
 * same figure files; `.md5` and `.dpth` byte for byte; each figure, and each page, drawn by MuPDF
 * and compared pixel for pixel (the figure PDFs themselves need not be byte-identical: producer,
 * IDs). Then one picture edited in both: the same figures' files change in either.
 *
 * Skipped without /usr/local/texlive/2025.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as mupdf from 'mupdf';
import { afterAll, describe, expect, it } from 'vitest';
import type { EngineName } from '@texforge/protocol';
import type { PdfObjectsOutput } from '../../src/objects/index.ts';
import { bundleDoc, NOW, openSession, pixmap, same } from './session-driver.ts';
import type { Opened } from './session-driver.ts';
import { DOC } from './tikz-doc.ts';

const BIN = '/usr/local/texlive/2025/bin/universal-darwin';
const native = fs.existsSync(path.join(BIN, 'pdflatex'));
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'tf-tikz-native-'));
afterAll(() => fs.rmSync(scratch, { recursive: true, force: true }));
const cacheDir = path.join(scratch, 'cache');
const NATIVE_VAR = path.join(scratch, 'texmf-var');

let dirs = 0;
function folder(): string {
  const dir = path.join(scratch, `p${++dirs}`);
  fs.mkdirSync(path.join(dir, 'figures'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'main.tex'), DOC);
  return dir;
}

/** Twice, as a person would: the figures on the first run, the cross-references on the second. */
function nativeBuild(dir: string, engine: EngineName): void {
  for (let i = 0; i < 2; i++) {
    try {
      execFileSync(path.join(BIN, engine), ['-shell-escape', '-interaction=nonstopmode', 'main.tex'], {
        cwd: dir,
        env: { ...process.env, SOURCE_DATE_EPOCH: String(NOW), FORCE_SOURCE_DATE: '1', TZ: 'UTC', TEXMFVAR: NATIVE_VAR },
        stdio: 'pipe',
        timeout: 600_000,
      });
    } catch (e) {
      const log = path.join(dir, 'main.log');
      throw new Error(`${engine} failed in ${dir}\n${fs.existsSync(log) ? fs.readFileSync(log, 'latin1').split('\n').slice(-30).join('\n') : ''}\n${String(e)}`);
    }
  }
}

/** The figure files (no logs), name → bytes. */
function figures(dir: string): Map<string, Uint8Array> {
  const out = new Map<string, Uint8Array>();
  for (const f of fs.readdirSync(path.join(dir, 'figures')).sort()) if (!f.endsWith('.log')) out.set(f, new Uint8Array(fs.readFileSync(path.join(dir, 'figures', f))));
  return out;
}

function drawn(pdf: Uint8Array, i = 0): Uint8ClampedArray {
  const doc = mupdf.Document.openDocument(pdf, 'application/pdf');
  const px = pixmap(doc, i);
  doc.destroy();
  return px;
}

function expectSameFigures(nat: Map<string, Uint8Array>, mine: Map<string, Uint8Array>, what: string): void {
  expect([...mine.keys()], `${what}: the files`).toEqual([...nat.keys()]);
  for (const [f, b] of nat) {
    if (f.endsWith('.pdf')) expect(same(drawn(mine.get(f)!), drawn(b)), `${what}: ${f} drawn`).toBe(true);
    else expect(Buffer.from(mine.get(f)!).equals(Buffer.from(b)), `${what}: ${f} bytes`).toBe(true);
  }
}

function expectSamePages(o: Opened, pdf: Uint8Array, what: string): void {
  const doc = mupdf.Document.openDocument(pdf, 'application/pdf');
  const bundles = o.client.currentBundles();
  expect(bundles.length, `${what}: pages`).toBe(doc.countPages());
  for (const [i, b] of bundles.entries()) {
    const bd = bundleDoc(b.output as PdfObjectsOutput, o.shared);
    expect(same(pixmap(doc, i), pixmap(bd, 0)), `${what}: page ${i + 1}`).toBe(true);
    bd.destroy();
  }
  doc.destroy();
}

function changed(before: Map<string, Uint8Array>, after: Map<string, Uint8Array>): string[] {
  return [...after.keys()].filter((f) => !before.has(f) || !Buffer.from(before.get(f)!).equals(Buffer.from(after.get(f)!))).sort();
}

describe.skipIf(!native).each<EngineName>(['pdflatex', 'lualatex', 'xelatex'])('TikZ figures against TeX Live 2025 with %s', (engine) => {
  it('the same figures and pages; an edited picture changes the same files', { timeout: 900_000 }, async () => {
    const nat = folder();
    const mine = folder();
    nativeBuild(nat, engine);
    const o = await openSession(mine, { cacheDir, engine, settings: { shellEscape: 'restricted', figures: 'write' }, options: { figureMode: 'wait' } });
    try {
      expect(o.client.phase).toBe('settled');
      expect(o.client.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
      const n0 = figures(nat);
      const m0 = figures(mine);
      expectSameFigures(n0, m0, 'first');
      expectSamePages(o, new Uint8Array(fs.readFileSync(path.join(nat, 'main.pdf'))), 'first');

      // One picture edited in both.
      const t = fs.readFileSync(path.join(nat, 'main.tex'), 'latin1');
      const at = t.indexOf('circle (1cm)');
      fs.writeFileSync(path.join(nat, 'main.tex'), t.slice(0, at + 8) + '1.5cm' + t.slice(at + 11));
      nativeBuild(nat, engine);
      o.edit('main.tex', at + 8, at + 11, '1.5cm');
      await o.quiet();
      expect(o.client.phase).toBe('settled');
      const n1 = figures(nat);
      const m1 = figures(mine);
      expect(changed(m0, m1)).toEqual(changed(n0, n1));
      expect(changed(m0, m1).every((f) => f.startsWith('circle.'))).toBe(true);
      expectSameFigures(n1, m1, 'edited');
      expectSamePages(o, new Uint8Array(fs.readFileSync(path.join(nat, 'main.pdf'))), 'edited');
    } finally {
      o.session.dispose();
    }
  });
});
