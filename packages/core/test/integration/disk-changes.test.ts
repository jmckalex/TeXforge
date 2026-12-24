// Project files another program changes on disk, not sent by the client (protocol `disk`,
// docs/03 §2): the session reads again those the document read and typesets from the first page
// that read them. A `.bib` rewritten by rename reruns BibTeX; a chapter edited elsewhere and a
// picture replaced change their pages and not the ones before (a picture from the checkpoint before
// its first use, which with checkpoints spaced by engine time may be pages before); a file the
// document looked for and did not find is read when it comes; a deleted chapter is reported
// missing; a file the document never read, or one the client has sent, changes nothing; a burst
// of notices is one change. A made-up paper; skipped without a TeX Live (latexmk on the PATH), as
// the other session tests with BibTeX are.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import type { SessionMessage } from '@texforge/protocol';
import type { ConductorOptions } from '../../src/conductor/conductor.ts';
import type { HostCheckpoint } from '../../src/host/engine-host.ts';
import type { Entry } from '../../src/journal/entries.ts';
import { afterAll, describe, expect, it, vi } from 'vitest';
import type { PdfObjectsOutput } from '../../src/objects/index.ts';
import type { Invalidation } from '../../src/vfs/vfs.ts';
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

// Engine time between the first page and the chapter, as e2e:watch's paper has, so that a
// checkpoint comes after the first page with the default spacing (50 ms of engine time, docs/06
// §3; this is about 200 ms on an Apple M4 Max, and a loaded machine takes more checkpoints).
const WORK = '\\count255=0 \\loop\\advance\\count255 by 1 \\ifnum\\count255<600000 \\repeat\n';

let dirs = 0;
function project(main = MAIN): string {
  const dir = path.join(scratch, `p${++dirs}`);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'main.tex'), main);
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
async function opened(dir: string, conductor: Omit<ConductorOptions, 'host' | 'emit'> = { pageSpacingMs: 0 }): Promise<Opened> {
  const o = await openSession(dir, { cacheDir, options: { watchOutside: false, conductor } });
  expect(o.client.phase, JSON.stringify(o.client.diagnostics)).toBe('settled');
  expect(texts(o)).toHaveLength(4);
  return o;
}

/** The journal's entries about the picture: lookups, stats, opens and reads of its bytes. */
function figureEntries(o: Opened): Entry[] {
  return o.session.host!.vfs.journal.entries.filter((e) => ('path' in e && e.path === '/p/fig.png') || ('file' in e && e.file === 'proj:/p/fig.png'));
}

/**
 * The picture replaced on disk: the invalidation the change made, the checkpoint the run was
 * restored to (the first restore after it), the first page invalidated and the pages sent.
 */
async function replaceFigure(o: Opened, dir: string, bytes: Uint8Array) {
  const host = o.session.host!;
  const outside = vi.spyOn(host, 'outsideChanged');
  const restore = vi.spyOn(host, 'restore');
  const mark = o.messages.length;
  try {
    saveByRename(path.join(dir, 'fig.png'), bytes);
    expect(o.session.diskChanged(['fig.png.tmp', 'fig.png'])).toBe(1);
    o.client.sentChange();
    await o.quiet();
    expect(o.client.phase).toBe('settled');
    const sent = o.messages.slice(mark).filter((m): m is Extract<SessionMessage, { type: 'page' }> => m.type === 'page');
    return { inv: outside.mock.results[0]!.value as Invalidation, restored: restore.mock.calls[0]![0] as HostCheckpoint, from: firstInvalid(o, mark), sent: sent.map((m) => m.index) };
  } finally {
    outside.mockRestore();
    restore.mockRestore();
  }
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

  it('a picture replaced: invalidated at its first use, on its page; typeset again from the checkpoint before that page', { timeout: 300_000 }, async () => {
    const dir = project();
    const o = await opened(dir);
    try {
      const host = o.session.host!;
      const red = pixels(o, 2);
      // Nothing before the figure's page looks at the picture: no lookup, stat or read of it
      // before page 2 (from 0) has shipped. The first use of its bytes is pdfTeX's whole read.
      const fig = figureEntries(o);
      const shipped = host.pages.map((p) => p.clock);
      expect(Math.min(...fig.map((e) => e.clock))).toBeGreaterThan(shipped[1]!);
      expect(Math.min(...fig.map((e) => e.clock))).toBeLessThan(shipped[2]!);
      const read = fig.find((e) => e.kind === 'whole')!;
      const cps = [...o.session.conductor!.checkpoints];

      // Bytes of the same length: the lookups and the stat answer as before, the read does not.
      const blue = png([30, 60, 220]);
      expect(blue.length).toBe(fs.statSync(path.join(dir, 'fig.png')).size);
      const r = await replaceFigure(o, dir, blue);
      expect(r.inv).toEqual({ journalIndex: read.index, cause: expect.stringMatching(/^read of \/p\/fig\.png at byte \d+$/) });
      // the latest checkpoint at or before that entry: with one after every page, after page 1
      expect(r.restored).toBe(cps.findLast((c) => c.journalIndex <= read.index));
      expect(r.restored.pages).toBe(2);
      expect(r.from).toBe(2);
      expect(r.sent).toEqual([2, 3]);
      const blueShown = pixels(o, 2);
      expect(same(red, blueShown)).toBe(false);

      // Another length: the lookup's stat on the figure's page answers differently, earlier than
      // the read but on the same page, after the same checkpoint.
      const green = png([40, 160, 40], 40, 30);
      expect(green.length).not.toBe(blue.length);
      const g = await replaceFigure(o, dir, green);
      const entry = host.vfs.journal.entries[g.inv!.journalIndex]!;
      expect(figureEntries(o).map((e) => e.index)).toContain(entry.index);
      expect(entry.kind).toBe('stat');
      expect(entry.clock).toBeGreaterThan(shipped[1]!);
      expect(g.restored.pages).toBe(2);
      expect(g.from).toBe(2);
      expect(same(blueShown, pixels(o, 2))).toBe(false);
    } finally {
      o.session.dispose();
    }
  });

  // e2e:watch's failure (handover, "Known bug, older than 0.7.4"): the picture's page and the
  // first page sent again. The journal is as above; what differs is the checkpoints. Page
  // checkpoints are spaced by 50 ms of engine time (docs/06 §3) and this paper's whole body takes
  // a few, so the latest checkpoint before the picture's first use is the preamble's: the run is
  // typeset again from `\begin{document}`, exactly, and the first page goes out again (the same
  // bytes; the window's de-duplication makes it a marker).
  it('a picture replaced in a paper whose pages share one checkpoint: from the preamble checkpoint, the first page sent again', { timeout: 300_000 }, async () => {
    const dir = project();
    // no page or time checkpoint in a body this short, whatever the machine's load
    const o = await opened(dir, { pageSpacingMs: 60_000, timeSpacingMs: 60_000 });
    try {
      const read = figureEntries(o).find((e) => e.kind === 'whole')!;
      const cps = [...o.session.conductor!.checkpoints];
      expect(cps.filter((c) => c.kind === 'page' || c.kind === 'time')).toEqual([]);
      const r = await replaceFigure(o, dir, png([30, 60, 220]));
      expect(r.inv!.journalIndex).toBe(read.index);
      expect(r.restored).toBe(cps.findLast((c) => c.journalIndex <= read.index));
      expect(r.restored.kind).toBe('preamble');
      expect(r.from).toBe(0);
      expect(r.sent).toEqual([0, 1, 2, 3]);
    } finally {
      o.session.dispose();
    }
  });

  it('with the default spacing and engine time past the first page (e2e:watch\'s paper): a checkpoint after it, the first page kept', { timeout: 300_000 }, async () => {
    const dir = project(MAIN.replace('\\newpage\n\\input{chapter}', `\\newpage\n${WORK}\\input{chapter}`));
    const o = await opened(dir, {});
    try {
      const read = figureEntries(o).find((e) => e.kind === 'whole')!;
      const r = await replaceFigure(o, dir, png([30, 60, 220]));
      expect(r.inv!.journalIndex).toBe(read.index);
      expect(r.restored.pages).toBeGreaterThanOrEqual(1);
      expect(r.from).toBeGreaterThanOrEqual(1);
      expect(r.sent).toContain(2);
      expect(r.sent).not.toContain(0);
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
