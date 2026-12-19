/**
 * Renders the application icon: build-resources/icon.svg (64 px and up) and icon-small.svg (16 and
 * 32 px) with rsvg-convert, packed into build-resources/icon.icns with iconutil, plus a 1024 px
 * icon.png (for Linux and documents). macOS tools only; the outputs are committed, so other
 * machines need none of this unless the drawing changes.
 *
 *   node packages/app/packaging/make-icon.ts
 */

import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { inflateSync } from 'node:zlib';

import { buildResourcesDir } from './identity.ts';

/** iconutil's names, the pixel size of each, and which drawing it comes from. */
export const ICONSET: Array<{ name: string; px: number; small: boolean }> = [
  { name: 'icon_16x16.png', px: 16, small: true },
  { name: 'icon_16x16@2x.png', px: 32, small: true },
  { name: 'icon_32x32.png', px: 32, small: true },
  { name: 'icon_32x32@2x.png', px: 64, small: false },
  { name: 'icon_128x128.png', px: 128, small: false },
  { name: 'icon_128x128@2x.png', px: 256, small: false },
  { name: 'icon_256x256.png', px: 256, small: false },
  { name: 'icon_256x256@2x.png', px: 512, small: false },
  { name: 'icon_512x512.png', px: 512, small: false },
  { name: 'icon_512x512@2x.png', px: 1024, small: false },
];

export function makeIcon(): string {
  const work = mkdtempSync(path.join(os.tmpdir(), 'texforge-icon-'));
  try {
    const iconset = path.join(work, 'icon.iconset');
    execFileSync('mkdir', [iconset]);
    for (const { name, px, small } of ICONSET) {
      const svg = path.join(buildResourcesDir, small ? 'icon-small.svg' : 'icon.svg');
      execFileSync('rsvg-convert', ['--width', String(px), '--height', String(px), '--format', 'png', '--output', path.join(iconset, name), svg]);
    }
    const icns = path.join(buildResourcesDir, 'icon.icns');
    execFileSync('iconutil', ['--convert', 'icns', '--output', icns, iconset]);
    copyFileSync(path.join(iconset, 'icon_512x512@2x.png'), path.join(buildResourcesDir, 'icon.png'));
    return icns;
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

/**
 * The Windows icon, build-resources/icon.ico (the executable's, the installer's and its
 * shortcuts'): the sizes Explorer and the taskbar ask for, from the same drawings (the small one
 * up to 32 px). Each image up to 128 px is a 32-bit bitmap with its alpha, which every reader of
 * icons takes (NSIS's among them); 256 px is PNG, as Windows itself stores it.
 */
export const ICO_SIZES: Array<{ px: number; small: boolean; png: boolean }> = [
  { px: 16, small: true, png: false },
  { px: 24, small: true, png: false },
  { px: 32, small: true, png: false },
  { px: 48, small: false, png: false },
  { px: 64, small: false, png: false },
  { px: 128, small: false, png: false },
  { px: 256, small: false, png: true },
];

/** An 8-bit RGBA PNG, not interlaced (what rsvg-convert writes), as width, height and RGBA rows. */
export function decodePng(png: Buffer): { width: number; height: number; rgba: Buffer } {
  if (png.readUInt32BE(0) !== 0x89504e47) throw new Error('not a PNG');
  let at = 8;
  let width = 0;
  let height = 0;
  const idat: Buffer[] = [];
  while (at < png.length) {
    const len = png.readUInt32BE(at);
    const type = png.toString('latin1', at + 4, at + 8);
    const data = png.subarray(at + 8, at + 8 + len);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      if (data[8] !== 8 || data[9] !== 6 || data[12] !== 0) throw new Error('only 8-bit RGBA PNGs without interlacing');
    } else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
    at += 12 + len;
  }
  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * 4;
  const rgba = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)]!;
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    for (let x = 0; x < stride; x++) {
      const a = x >= 4 ? rgba[y * stride + x - 4]! : 0;
      const b = y > 0 ? rgba[(y - 1) * stride + x]! : 0;
      const c = x >= 4 && y > 0 ? rgba[(y - 1) * stride + x - 4]! : 0;
      let v = line[x]!;
      if (filter === 1) v += a;
      else if (filter === 2) v += b;
      else if (filter === 3) v += (a + b) >> 1;
      else if (filter === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a);
        const pb = Math.abs(p - b);
        const pc = Math.abs(p - c);
        v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      } else if (filter !== 0) throw new Error(`PNG filter ${filter}`);
      rgba[y * stride + x] = v & 0xff;
    }
  }
  return { width, height, rgba };
}

/** An icon image as a DIB: BITMAPINFOHEADER, BGRA rows bottom-up, an all-clear AND mask. */
export function dibOf(width: number, height: number, rgba: Buffer): Buffer {
  const header = Buffer.alloc(40);
  header.writeUInt32LE(40, 0);
  header.writeInt32LE(width, 4);
  header.writeInt32LE(height * 2, 8); // the colour image and the mask
  header.writeUInt16LE(1, 12);
  header.writeUInt16LE(32, 14);
  const pixels = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const from = (y * width + x) * 4;
      const to = ((height - 1 - y) * width + x) * 4;
      pixels[to] = rgba[from + 2]!;
      pixels[to + 1] = rgba[from + 1]!;
      pixels[to + 2] = rgba[from]!;
      pixels[to + 3] = rgba[from + 3]!;
    }
  }
  const maskRow = Math.ceil(width / 32) * 4;
  return Buffer.concat([header, pixels, Buffer.alloc(maskRow * height)]);
}

/** An ICO file of the given images (`data`: a DIB or a PNG). */
export function icoOf(images: Array<{ px: number; data: Buffer }>): Buffer {
  const head = Buffer.alloc(6 + 16 * images.length);
  head.writeUInt16LE(0, 0);
  head.writeUInt16LE(1, 2);
  head.writeUInt16LE(images.length, 4);
  let offset = head.length;
  images.forEach((im, i) => {
    const e = 6 + 16 * i;
    head[e] = im.px >= 256 ? 0 : im.px;
    head[e + 1] = im.px >= 256 ? 0 : im.px;
    head.writeUInt16LE(1, e + 4);
    head.writeUInt16LE(32, e + 6);
    head.writeUInt32LE(im.data.length, e + 8);
    head.writeUInt32LE(offset, e + 12);
    offset += im.data.length;
  });
  return Buffer.concat([head, ...images.map((im) => im.data)]);
}

export function makeIco(): string {
  const work = mkdtempSync(path.join(os.tmpdir(), 'texforge-ico-'));
  try {
    const images = ICO_SIZES.map(({ px, small, png }) => {
      const out = path.join(work, `${px}.png`);
      const svg = path.join(buildResourcesDir, small ? 'icon-small.svg' : 'icon.svg');
      execFileSync('rsvg-convert', ['--width', String(px), '--height', String(px), '--format', 'png', '--output', out, svg]);
      const bytes = readFileSync(out);
      if (png) return { px, data: bytes };
      const { width, height, rgba } = decodePng(bytes);
      return { px, data: dibOf(width, height, rgba) };
    });
    const ico = path.join(buildResourcesDir, 'icon.ico');
    writeFileSync(ico, icoOf(images));
    return ico;
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  if (process.argv.includes('--ico')) console.log(`wrote ${path.relative(process.cwd(), makeIco())}`);
  else console.log(`wrote ${path.relative(process.cwd(), makeIcon())}`);
}
