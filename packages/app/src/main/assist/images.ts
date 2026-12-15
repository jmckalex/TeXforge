/**
 * Images dropped on and pasted into the source (docs/09 §7 "Assistance"; shared/assist-api.ts).
 *
 * A dropped file is only read about, never copied: its reference is its path relative to the
 * main file's folder when it is in the project, its full path otherwise. A pasted image is
 * written as a new PNG inside the project, through the same path rules as every other write
 * (`resolveInside`: nothing outside the project, no write through a link that leads out), in the
 * first `\graphicspath` folder or in `figures` beside the main file, created on first use, under
 * a dated name that never replaces a file (exclusive create).
 */

import { mkdir, open, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { crc32 } from 'node:zlib';

import type { DropInfo, SavedImage } from '../../shared/assist-api.ts';
import { isWithin, PathRefused, resolveInside, toFileId } from '../paths.ts';

const IMAGE = /\.(png|jpe?g|pdf)$/i;
const MAX_PASTE = 64 * 1024 * 1024;

/** `\includegraphics` paths use `/`, on every system. */
const tex = (p: string): string => p.split(path.sep).join('/');

/** The main file's folder (absolute), or the root. */
function mainDir(root: string, main: string | null): string {
  return main ? path.join(root, path.dirname(main)) : root;
}

export async function describeDrop(root: string, main: string | null, raw: unknown): Promise<DropInfo[]> {
  const list = Array.isArray(raw) ? raw.filter((p): p is string => typeof p === 'string').slice(0, 32) : [];
  const out: DropInfo[] = [];
  for (const p of list) {
    if (p.length === 0 || p.length > 4096 || p.includes('\0') || !path.isAbsolute(p)) {
      out.push({ path: String(p), ref: null, reason: 'not a file path' });
      continue;
    }
    if (!IMAGE.test(p)) {
      out.push({ path: p, ref: null, reason: 'only PNG, JPEG and PDF files go into a figure' });
      continue;
    }
    try {
      const st = await stat(p);
      if (!st.isFile()) throw new Error('not a file');
    } catch {
      out.push({ path: p, ref: null, reason: 'the file cannot be read' });
      continue;
    }
    const lexical = path.resolve(p);
    const real = await realpath(lexical).catch(() => lexical);
    const dir = mainDir(root, main);
    const at = isWithin(root, lexical) ? lexical : isWithin(root, real) ? real : null;
    out.push({ path: p, ref: at ? tex(path.relative(dir, at)) || path.basename(at) : tex(lexical) });
  }
  return out;
}

/** `pasted-2026-12-13-211530.png`, and `-2`, `-3` … if that exists. */
export function datedName(now = new Date(), k = 1): string {
  const pad = (n: number): string => String(n).padStart(2, '0');
  const stamp = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  return `pasted-${stamp}${k > 1 ? `-${k}` : ''}.png`;
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
/** The largest side, and the most pixels, of a pasted image (a screenshot of a 16K screen fits). */
const MAX_SIDE = 32768;
const MAX_PIXELS = 16384 * 16384;
/** Bit depths allowed for each PNG colour type (PNG spec, 11.2.2). */
const DEPTHS: Record<number, number[]> = { 0: [1, 2, 4, 8, 16], 2: [8, 16], 3: [1, 2, 4, 8], 4: [8, 16], 6: [8, 16] };

/**
 * Why these bytes are not a PNG main will write, or null. Main never decodes an image (no image
 * decoder runs in the privileged process on bytes the window sends): the window converts any
 * other format to PNG itself, and main checks only the signature and that the first chunk is a
 * well-formed IHDR (length, CRC, sane dimensions, a valid depth and colour type), then writes
 * the bytes as they are.
 */
export function pngProblem(b: Uint8Array): string | null {
  if (b.length < 8 + 25 || PNG_SIGNATURE.some((x, i) => b[i] !== x)) return 'not a PNG image';
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const type = String.fromCharCode(b[12]!, b[13]!, b[14]!, b[15]!);
  if (view.getUint32(8) !== 13 || type !== 'IHDR') return 'not a well-formed PNG image (its first chunk is not IHDR)';
  if (crc32(b.subarray(12, 12 + 4 + 13)) >>> 0 !== view.getUint32(12 + 4 + 13)) return 'not a well-formed PNG image (the IHDR checksum is wrong)';
  const width = view.getUint32(16);
  const height = view.getUint32(20);
  if (width === 0 || height === 0 || width > MAX_SIDE || height > MAX_SIDE || width * height > MAX_PIXELS) return `a PNG image of ${width} × ${height} pixels is not saved`;
  const depth = b[24]!;
  const colour = b[25]!;
  if (!(DEPTHS[colour] ?? []).includes(depth) || b[26] !== 0 || b[27] !== 0 || (b[28] !== 0 && b[28] !== 1)) return 'not a well-formed PNG image (its header is invalid)';
  return null;
}

export async function savePastedImage(root: string, main: string | null, bytes: unknown, options: unknown): Promise<SavedImage | { error: string }> {
  if (!(bytes instanceof Uint8Array) || bytes.length === 0) return { error: 'no image data' };
  if (bytes.length > MAX_PASTE) return { error: `the image is larger than ${MAX_PASTE / 1048576} MB` };
  const problem = pngProblem(bytes);
  if (problem !== null) return { error: `${problem}; only PNG images are saved` };
  const png: Uint8Array = bytes;
  // the folder: the first \graphicspath entry (relative to the main file's folder), else figures/
  const folder = (options as { folder?: unknown } | null)?.folder;
  const mainRel = main ? path.posix.dirname(main) : '.';
  let rel: string;
  if (typeof folder === 'string' && folder.trim() !== '' && !path.isAbsolute(folder) && !folder.includes('\0')) {
    rel = path.posix.normalize(path.posix.join(mainRel, folder.trim().replace(/\\/g, '/')));
  } else rel = path.posix.join(mainRel, 'figures');
  rel = rel.replace(/\/+$/, '');
  try {
    if (rel === '.' || rel === '') throw new PathRefused('invalid', rel, 'the project folder itself');
    if (rel.split('/').includes('..')) throw new PathRefused('escapes', rel);
    const dir = await resolveInside(root, rel, { allowMissing: true, links: 'confine' });
    await mkdir(dir, { recursive: true });
    // the folder must still be inside once made (nothing raced a link into its place)
    const made = await realpath(dir);
    if (!isWithin(root, made)) throw new PathRefused('symlink', rel, 'the folder leads outside the project');
    const now = new Date();
    for (let k = 1; k < 100; k++) {
      const name = datedName(now, k);
      const target = path.join(made, name);
      try {
        const fh = await open(target, 'wx', 0o644);
        try {
          await fh.writeFile(png);
        } finally {
          await fh.close();
        }
        const file = toFileId(root, target);
        return { file, ref: tex(path.relative(mainDir(root, main), target)) };
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
      }
    }
    return { error: 'no free file name' };
  } catch (err) {
    return { error: err instanceof PathRefused ? `${rel}: ${err.message}` : (err as Error).message };
  }
}
