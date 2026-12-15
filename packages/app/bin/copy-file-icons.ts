/**
 * The side bar's file icons into the renderer bundle: vendor/material-icons/ (written by
 * scripts/vendor-file-icons.ts) → out/renderer/file-icons/, where src/renderer/file-icons.ts
 * asks for them, served by the app scheme under the page's `img-src 'self'`. The set's LICENSE
 * goes with them. Called from bin/build.ts's copyStatic.
 */

import { copyFile, mkdir, readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const iconSourceDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../vendor/material-icons');

/** Copy the icons into `rendererOut/file-icons/`; returns how many files were copied. */
export async function copyFileIcons(rendererOut: string, from: string = iconSourceDir): Promise<number> {
  const to = path.join(rendererOut, 'file-icons');
  await mkdir(to, { recursive: true });
  const names = (await readdir(from)).filter((n) => n.endsWith('.svg') || n === 'LICENSE');
  if (!names.includes('LICENSE')) throw new Error(`${from} has no LICENSE`);
  await Promise.all(names.map((n) => copyFile(path.join(from, n), path.join(to, n))));
  return names.length;
}
