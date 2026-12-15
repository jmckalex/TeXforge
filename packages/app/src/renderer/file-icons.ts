// Which icon the side bar's file tree draws before a name.
//
// Derived from the owner's Clew, src/renderer/lib/file-icons.js
// (~/Source/Clew/Clew-app; Copyright © 2026 J. McKenzie Alexander <jmckalex@gmail.com>,
// free software under the GNU General Public License, version 3 or later), ported to
// TypeScript for TeXforge, which draws the same icons so that the two applications look like
// siblings (asked for by the owner, 2026-12-13: the side bar's file explorer uses Clew's file
// type icons). Added here: `isGeneratedFile`, for TeX's generated
// files, drawn dimmed.
//
// SPDX-License-Identifier: GPL-3.0-or-later

/**
 * The icons are Material Icon Theme's (MIT), vendored by scripts/vendor-file-icons.ts from
 * Clew into vendor/material-icons/; the table is its generated file-icons-data.ts. Pure: tests
 * in test/file-icons.test.ts.
 */

import { FILE_ICONS } from './file-icons-data.ts';

export type IconTheme = 'light' | 'dark';

/** Where bin/copy-file-icons.ts puts the icons in the renderer bundle, relative to the page. */
export const FILE_ICONS_URL = 'file-icons';

const LIGHT = new Set(FILE_ICONS.light);
const GENERATED = new Set(FILE_ICONS.generated);

/** What decides a file's icon: its whole name, else the longest extension the table knows. */
function fileIconKey(name: string | null | undefined): { by: 'name' | 'extension' | 'none'; key: string } {
  const lower = String(name ?? '').toLowerCase();
  if (Object.hasOwn(FILE_ICONS.fileNames, lower)) return { by: 'name', key: lower };
  const parts = lower.split('.');
  for (let i = 1; i < parts.length; i++) {
    const ext = parts.slice(i).join('.');
    if (Object.hasOwn(FILE_ICONS.extensions, ext)) return { by: 'extension', key: ext };
  }
  return { by: 'none', key: '' };
}

/**
 * The icon for a file called `name` (a name, not a path): the whole name if the table knows it
 * (`readme.md`, `makefile`, `.texforge.toml`), else the longest extension it knows
 * (`x.synctex.gz` is SyncTeX's before it is a zip), else the plain file. Case is ignored, as
 * the theme ignores it.
 */
export function fileIconName(name: string | null | undefined): string {
  const { by, key } = fileIconKey(name);
  if (by === 'name') return FILE_ICONS.fileNames[key]!;
  if (by === 'extension') return FILE_ICONS.extensions[key]!;
  return FILE_ICONS.file;
}

/**
 * Whether a file called `name` is one a TeX run writes (`.aux`, `.log`, `.synctex.gz`, …), by
 * the same rule as its icon: the extension that gave the icon is one of the table's `generated`.
 * The side bar draws those dimmed.
 */
export function isGeneratedFile(name: string | null | undefined): boolean {
  const { by, key } = fileIconKey(name);
  return by === 'extension' && GENERATED.has(key);
}

/**
 * The icon for a folder called `name`, open while its contents are shown: the one Material Icon
 * Theme gives that name (`src`, `test`, `figures`, …; case ignored), its open one the same name
 * and `-open`, as Clew and jmacs draw their trees, else the plain folder.
 */
export function folderIconName(name: string | null | undefined, open: boolean): string {
  const lower = String(name ?? '').toLowerCase();
  const icon = Object.hasOwn(FILE_ICONS.folderNames, lower) ? FILE_ICONS.folderNames[lower]! : null;
  if (!icon) return open ? FILE_ICONS.folderOpen : FILE_ICONS.folder;
  return open ? `${icon}-open` : icon;
}

/**
 * Where an icon's SVG is, relative to the page. On a light page an icon drawn for a dark one
 * takes its `_light` variant where the set has one; with no theme given, the ordinary one.
 */
export function fileIconUrl(icon: string, theme?: IconTheme): string {
  return `${FILE_ICONS_URL}/${icon}${theme === 'light' && LIGHT.has(icon) ? '_light' : ''}.svg`;
}
