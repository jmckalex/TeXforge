/**
 * PNG for the MCP tools' pictures: an RGB image cropped to what is drawn on it, and encoded
 * (truecolour, 8 bits, no interlace; filter "up" on every row, which suits pages of text).
 */

import { crc32, deflateSync } from 'node:zlib';

/** Tightly packed RGB, `width * 3` bytes a row. */
export interface Rgb {
  width: number;
  height: number;
  data: Uint8Array;
}

const SIGNATURE = Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a);

function chunk(type: string, body: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + body.length);
  const v = new DataView(out.buffer);
  v.setUint32(0, body.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(body, 8);
  v.setUint32(8 + body.length, crc32(out.subarray(4, 8 + body.length)) >>> 0);
  return out;
}

export function encodePng(img: Rgb): Uint8Array {
  const { width, height, data } = img;
  if (width <= 0 || height <= 0 || data.length !== width * height * 3) throw new Error(`encodePng: a ${width}×${height} image needs ${width * height * 3} bytes, not ${data.length}`);
  const row = width * 3;
  const raw = new Uint8Array((row + 1) * height);
  for (let y = 0; y < height; y++) {
    const o = y * (row + 1);
    raw[o] = y === 0 ? 0 : 2; // none for the first row, then "up"
    const cur = y * row;
    if (y === 0) raw.set(data.subarray(0, row), o + 1);
    else for (let x = 0; x < row; x++) raw[o + 1 + x] = (data[cur + x]! - data[cur - row + x]!) & 0xff;
  }
  const ihdr = new Uint8Array(13);
  const v = new DataView(ihdr.buffer);
  v.setUint32(0, width);
  v.setUint32(4, height);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // truecolour
  const idat = deflateSync(raw, { level: 9 });
  const parts = [SIGNATURE, chunk('IHDR', ihdr), chunk('IDAT', idat), chunk('IEND', new Uint8Array(0))];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/** The smallest rectangle holding every pixel that is not (nearly) white, or null for a blank image. */
export function inkBox(img: Rgb, threshold = 250): { x: number; y: number; width: number; height: number } | null {
  const { width, height, data } = img;
  let x0 = width, y0 = height, x1 = -1, y1 = -1;
  for (let y = 0; y < height; y++) {
    let o = y * width * 3;
    for (let x = 0; x < width; x++, o += 3) {
      if (data[o]! < threshold || data[o + 1]! < threshold || data[o + 2]! < threshold) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
    }
  }
  return x1 < 0 ? null : { x: x0, y: y0, width: x1 - x0 + 1, height: y1 - y0 + 1 };
}

/** A part of the image, with `pad` white pixels around it where the image has room. */
export function crop(img: Rgb, box: { x: number; y: number; width: number; height: number }, pad = 0): Rgb {
  const x = Math.max(0, box.x - pad), y = Math.max(0, box.y - pad);
  const right = Math.min(img.width, box.x + box.width + pad), bottom = Math.min(img.height, box.y + box.height + pad);
  const width = right - x, height = bottom - y;
  const data = new Uint8Array(width * height * 3);
  for (let r = 0; r < height; r++) data.set(img.data.subarray(((y + r) * img.width + x) * 3, ((y + r) * img.width + x + width) * 3), r * width * 3);
  return { width, height, data };
}
