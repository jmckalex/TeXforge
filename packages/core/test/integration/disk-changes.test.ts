// Project files another program changes on disk, not sent by the client (protocol `disk`,
// docs/03 §2): the session reads again those the document read and typesets from the first page
// that read them. A `.bib` rewritten by rename reruns BibTeX; a chapter edited elsewhere and a
// picture replaced change their pages and not the ones before; a file the document looked for
// and did not find is read when it comes; a deleted chapter is reported missing; a file the
// document never read, or one the client has sent, changes nothing; a burst of notices is one
// change. A made-up paper; skipped without a TeX Live (latexmk on the PATH), as the other
// session tests with BibTeX are.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import type { SessionMessage } from '@texforge/protocol';
import { afterAll, describe, expect, it, vi } from 'vitest';
import type { PdfObjectsOutput } from '../../src/objects/index.ts';
import { bundleDoc, openSession, pageText, pixmap, same, which } from './session-driver.ts';
import type { Opened } from './session-driver.ts';

const scratch = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tf-disk-changes-')));
process.env.TEXFORGE_DATA_DIR ??= path.join(scratch, 'data');
afterAll(() => fs.rmSync(scratch, { recursive: true, force: true }));
const cacheDir = path.join(scratch, 'cache');
const latexmk = which('latexmk');

/** A small RGB PNG of one colour (pdfTeX decodes it with libpng). */
function png(rgb: [number, number, number], width = 8, height = 6): Uint8Array {
  const crc = (b: Uint8Array) => {
    let c = ~0;
    for (const x of b) {
      c ^= x;
      for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
    }
    return ~c >>> 0;
  };
  const chunk = (type: string, data: Uint8Array) => {
    const out = Buffer.alloc(12 + data.length);
    out.writeUInt32BE(data.length, 0);
    out.write(type, 4, 'latin1');
    out.set(data, 8);
    out.writeUInt32BE(crc(out.subarray(4, 8 + data.length)), 8 + data.length);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(height, 4);
  head.set([8, 2, 0, 0, 0], 8);
  const rows = Buffer.alloc(height * (1 + 3 * width));
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) rows.set(rgb, y * (1 + 3 * width) + 1 + 3 * x);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', head), chunk('IDAT', zlib.deflateSync(rows)), chunk('IEND', new Uint8Array())]);
}

const bib = (title: string) => `@article{fermat1637,
  author  = {Pierre de Fermat},
  title   = {${title}},
  journal = {Arithmetica},
  year    = {1637}
}
`;

const MAIN = `\\documentclass{article}
\\usepackage{natbib}
\\usepackage{graphicx}
\\begin{document}
A first page, which reads nothing but itself.
\\newpage
\\input{chapter}
\\newpage
A figure: \\includegraphics[width=4cm]{fig.png}

\\InputIfFileExists{late}{}{Nothing late yet.}
\\newpage
As \\citet{fermat1637} wrote in the margin.
\\bibliographystyle{plainnat}
\\bibliography{refs}
\\end{document}
`;

let dirs = 0;
function project(): string {
  const dir = path.join(scratch, `p${++dirs}`);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'main.tex'), MAIN);
  fs.writeFileSync(path.join(dir, 'chapter.tex'), 'The chapter as it was first written.\n');
  fs.writeFileSync(path.join(dir, 'refs.bib'), bib('Observations on Diophantus'));
  fs.writeFileSync(path.join(dir, 'fig.png'), png([220, 40, 40]));
  fs.writeFileSync(path.join(dir, 'notes.txt'), 'not read by the document\n');
  return dir;
}

/** As a reference manager or most editors save: a temporary file renamed over the old one. */
function saveByRename(file: string, bytes: string | Uint8Array): void {
  fs.writeFileSync(`${file}.tmp`, bytes);
  fs.renameSync(`${file}.tmp`, file);
}

function texts(o: Opened): string[] {
  return o.client.currentBundles().map((b) => {
    const doc = bundleDoc(b.output as PdfObjectsOutput, o.shared);
    const t = pageText(doc, 0);
    doc.destroy();
    return t;
  });
}

function pixels(o: Opened, i: number): Uint8ClampedArray {
  const doc = bundleDoc(o.client.currentBundles()[i]!.output as PdfObjectsOutput, o.shared);
  const px = pixmap(doc, 0);
  doc.destroy();
  return px;
}

/** The first page invalidated by the messages since `mark`. */
function firstInvalid(o: Opened, mark: number): number {
  const inv = o.messages.slice(mark).filter((m): m is Extract<SessionMessage, { type: 'invalidated' }> => m.type === 'invalidated');
  return Math.min(...inv.map((m) => m.from));
}

const batches = (o: Opened) => o.session.conductor!.counts.batches;

// A checkpoint after every page: what is typeset again starts at the page that read the file,
// whatever the engine's speed (by default a page is not followed by one within 50 ms of engine time
// of the last, and these pages are quicker than that).
async function opened(dir: string): Promise<Opened> {
  const o = await openSession(dir, { cacheDir, options: { watchOutside: false, conductor: { pageSpacingMs: 0 } } });
  expect(o.client.phase, JSON.stringify(o.client.diagnostics)).toBe('settled');
  expect(texts(o)).toHaveLength(4);
  return o;
}

describe.skipIf(!latexmk)('project files changed on disk, not open in the editor', () => {
  it('a .bib rewritten by rename: BibTeX runs again and the citation changes', { timeout: 300_000 }, async () => {
    const dir = project();
    const o = await opened(dir);
    try {
      expect(texts(o)[3]).toMatch(/Observations on Diophantus/i);
      saveByRename(path.join(dir, 'refs.bib'), bib('A truly marvellous proof'));
      const before = batches(o);
      expect(o.session.diskChanged(['refs.bib.tmp', 'refs.bib'])).toBe(1);
      o.client.sentChange();
      await o.quiet();
      expect(o.client.phase).toBe('settled');
      expect(batches(o)).toBe(before + 1);
      expect(new TextDecoder().decode(o.session.host!.vfs.generation.get('/p/main.bbl')!.bytes)).toMatch(/A truly marvellous proof/);
      expect(texts(o)[3]).toMatch(/A truly marvellous proof/i);
      expect(texts(o)[3]).not.toMatch(/Diophantus/i);
    } finally {
      o.session.dispose();
    }
  });

  it('an \\input file edited elsewhere: its page changes, the page before is kept', { timeout: 300_000 }, async () => {
    const dir = project();
    const o = await opened(dir);
    try {
      const mark = o.messages.length;
      fs.writeFileSync(path.join(dir, 'chapter.tex'), 'The chapter as another editor left it.\n');
      expect(o.session.diskChanged(['chapter.tex'])).toBe(1);
      o.client.sentChange();
      await o.quiet();
      expect(o.client.phase).toBe('settled');
      expect(firstInvalid(o, mark)).toBe(1);
      expect(texts(o)[1]).toMatch(/as another editor left it/);
    } finally {
      o.session.dispose();
    }
  });

  it('a picture replaced: its page changes, the first page is kept', { timeout: 300_000 }, async () => {
    const dir = project();
    const o = await opened(dir);
    try {
      const red = pixels(o, 2);
      const mark = o.messages.length;
      saveByRename(path.join(dir, 'fig.png'), png([30, 60, 220]));
      expect(o.session.diskChanged(['fig.png'])).toBe(1);
      o.client.sentChange();
      await o.quiet();
      expect(o.client.phase).toBe('settled');
      // from the page that read it, or the checkpoint before it (pages this short are not each one)
      expect(firstInvalid(o, mark)).toBeGreaterThanOrEqual(1);
      expect(same(red, pixels(o, 2))).toBe(false);
    } finally {
      o.session.dispose();
    }
  });

  it('a file looked for and not found is read when it comes; a deleted chapter is reported missing', { timeout: 300_000 }, async () => {
    const dir = project();
    const o = await opened(dir);
    try {
      expect(texts(o)[2]).toMatch(/Nothing late yet/);
      fs.writeFileSync(path.join(dir, 'late.tex'), 'A paragraph that came late.\n');
      expect(o.session.diskChanged(['late.tex'])).toBe(1);
      o.client.sentChange();
      await o.quiet();
      expect(texts(o)[2]).toMatch(/A paragraph that came late/);

      fs.rmSync(path.join(dir, 'chapter.tex'));
      expect(o.session.diskChanged(['chapter.tex'])).toBe(1);
      o.client.sentChange();
      await o.quiet();
      expect(o.client.diagnostics.some((d) => d.severity === 'error' && /chapter\.tex/.test(d.message))).toBe(true);
    } finally {
      o.session.dispose();
    }
  });

  it('nothing for a file the document never read, the same bytes again, or a file the client has sent', { timeout: 300_000 }, async () => {
    const dir = project();
    const o = await opened(dir);
    try {
      const before = batches(o);
      fs.writeFileSync(path.join(dir, 'notes.txt'), 'changed, and still not read\n');
      fs.writeFileSync(path.join(dir, 'unrelated.pdf'), 'a new file no one asked for');
      saveByRename(path.join(dir, 'refs.bib'), bib('Observations on Diophantus'));
      expect(o.session.diskChanged(['notes.txt', 'unrelated.pdf', 'refs.bib', 'main.aux', 'main.log'])).toBe(0);
      // the editor sent the chapter: its buffer is the file, whatever the disk says
      const t = o.text('chapter.tex');
      o.edit('chapter.tex', t.indexOf('first'), t.indexOf('first') + 5, 'once');
      await o.quiet();
      const edited = batches(o);
      expect(edited).toBe(before + 1);
      fs.writeFileSync(path.join(dir, 'chapter.tex'), 'Saved over by someone else.\n');
      expect(o.session.diskChanged(['chapter.tex'])).toBe(0);
      await o.quiet();
      expect(batches(o)).toBe(edited);
      expect(texts(o)[1]).toMatch(/as it was once written/);
    } finally {
      o.session.dispose();
    }
  });

  it('a burst of notices (a script writing ten times) is gathered into one change', { timeout: 300_000 }, async () => {
    const dir = project();
    const o = await openSession(dir, { cacheDir, options: { watchOutside: false, diskGather: { quietMs: 150, waitMs: 3000 } } });
    try {
      expect(o.client.phase).toBe('settled');
      const looked = vi.spyOn(o.session, 'diskChanged');
      const before = batches(o);
      for (let i = 1; i <= 10; i++) {
        fs.writeFileSync(path.join(dir, 'chapter.tex'), `Version ${i} of the chapter.\n`);
        o.session.receive({ type: 'disk', files: ['chapter.tex', `figure-${i}.pdf`] });
        await new Promise((res) => setTimeout(res, 40));
      }
      await new Promise((res) => setTimeout(res, 400));
      expect(looked).toHaveBeenCalledTimes(1);
      expect(looked.mock.calls[0]![0]).toHaveLength(11);
      o.client.sentChange();
      await o.quiet();
      expect(batches(o)).toBe(before + 1);
      expect(texts(o)[1]).toMatch(/Version 10 of the chapter/);
    } finally {
      o.session.dispose();
    }
  });
});
