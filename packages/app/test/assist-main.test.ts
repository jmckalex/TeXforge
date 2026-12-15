/**
 * Main's side of editing assistance (src/main/assist/): a pasted image is written only when it is
 * a PNG with a well-formed header (main decodes no image), and only `.bib` files are read for
 * citations, whatever name the window sends.
 */

import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { crc32 } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { BibService, type BibContext } from '../src/main/assist/bib-service.ts';
import { pngProblem, savePastedImage } from '../src/main/assist/images.ts';

// a 1×1 PNG
const PNG = new Uint8Array(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64'));

/** The PNG with its IHDR changed and the checksum made right again. */
function withHeader(change: (ihdr: DataView) => void): Uint8Array {
  const b = PNG.slice();
  const v = new DataView(b.buffer);
  change(new DataView(b.buffer, 16, 13));
  v.setUint32(29, crc32(b.subarray(12, 29)) >>> 0);
  return b;
}

let dir = '';
beforeEach(async () => {
  dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'texforge-assist-main-')));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('a pasted image', () => {
  it('a PNG is written as it is, under a dated name in figures/', async () => {
    expect(pngProblem(PNG)).toBeNull();
    const r = await savePastedImage(dir, 'main.tex', PNG, {});
    expect('file' in r && r.file).toMatch(/^figures\/pasted-\d{4}-\d\d-\d\d-\d{6}\.png$/);
    if (!('file' in r)) return;
    expect(new Uint8Array(await readFile(path.join(dir, r.file)))).toEqual(PNG);
  });

  it('anything else is refused, with a reason, and nothing is written', async () => {
    const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, ...new Array(60).fill(0)]);
    const badCrc = PNG.slice();
    badCrc[19] = 2; // width 2, checksum not updated
    const notIhdr = PNG.slice();
    notIhdr.set([0x74, 0x45, 0x58, 0x74], 12); // 'tEXt'
    const cases: Array<[Uint8Array, RegExp]> = [
      [jpeg, /not a PNG image/],
      [PNG.slice(0, 20), /not a PNG image/],
      [notIhdr, /first chunk is not IHDR/],
      [badCrc, /checksum/],
      [withHeader((h) => h.setUint32(0, 0)), /0 × 1 pixels/],
      [withHeader((h) => { h.setUint32(0, 100000); h.setUint32(4, 100000); }), /100000 × 100000 pixels/],
      [withHeader((h) => h.setUint8(8, 3)), /header is invalid/], // bit depth 3
      [withHeader((h) => h.setUint8(10, 1)), /header is invalid/], // compression method 1
    ];
    for (const [bytes, reason] of cases) {
      expect(pngProblem(bytes), String(reason)).toMatch(reason);
      const r = await savePastedImage(dir, 'main.tex', bytes, {});
      expect('error' in r && r.error).toMatch(/only PNG images are saved/);
    }
    expect(existsSync(path.join(dir, 'figures'))).toBe(false);
  });

  it('the size limit holds', async () => {
    const big = new Uint8Array(64 * 1024 * 1024 + 1);
    big.set(PNG);
    const r = await savePastedImage(dir, 'main.tex', big, {});
    expect('error' in r && r.error).toMatch(/larger than 64 MB/);
  });
});

describe('bibliographies', () => {
  const ctx = (): BibContext => ({ root: dir, main: 'main.tex', outside: 'any', covers: () => false });

  it('only files ending in .bib are read: a name without it gets .bib added, never read as it is', async () => {
    await writeFile(path.join(dir, 'refs.bib'), '@book{k, title={T}, year=2000}\n');
    await writeFile(path.join(dir, 'data'), '@book{secret, title={S}}\n');
    await writeFile(path.join(dir, 'notes.txt'), '@book{secret, title={S}}\n');
    await mkdir(path.join(dir, 'sub'));
    await symlink(path.join(dir, 'notes.txt'), path.join(dir, 'sub', 'evil.bib'));
    const s = new BibService({ workerFile: null, notify: () => undefined });
    try {
      expect(await s.resolve(ctx(), 'refs')).toMatchObject({ path: path.join(dir, 'refs.bib') });
      await writeFile(path.join(dir, 'Upper.BIB'), '@book{u, title={U}}\n');
      expect(await s.resolve(ctx(), 'Upper.BIB')).toMatchObject({ path: path.join(dir, 'Upper.BIB') });
      for (const name of ['data', 'notes.txt', path.join(dir, 'notes.txt'), path.join(dir, 'data')]) {
        expect(await s.resolve(ctx(), name), name).toMatchObject({ status: 'missing' });
      }
      // a link named .bib to a file that is not one
      expect(await s.resolve(ctx(), 'sub/evil')).toMatchObject({ status: 'refused' });
      const out = await s.load(1, ctx(), ['data', 'notes.txt', 'sub/evil.bib', 'refs'], {});
      expect(out.map((r) => r.status)).toEqual(['missing', 'missing', 'refused', 'ok']);
      expect(s.timings.map((t) => path.basename(t.path))).toEqual(['refs.bib']);
      expect(await readdir(dir)).toContain('data');
    } finally {
      s.dispose();
    }
  });
});
