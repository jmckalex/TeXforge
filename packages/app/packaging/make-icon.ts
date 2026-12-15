/**
 * Renders the application icon: build-resources/icon.svg (64 px and up) and icon-small.svg (16 and
 * 32 px) with rsvg-convert, packed into build-resources/icon.icns with iconutil, plus a 1024 px
 * icon.png (for Linux and documents). macOS tools only; the outputs are committed, so other
 * machines need none of this unless the drawing changes.
 *
 *   node packages/app/packaging/make-icon.ts
 */

import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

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

if (import.meta.url === `file://${process.argv[1]}`) {
  console.log(`wrote ${path.relative(process.cwd(), makeIcon())}`);
}
