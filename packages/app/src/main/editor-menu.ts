/**
 * The editor's context menu (docs/11 §5): native, built here and shown at the pointer, as the file
 * list's (file-menu.ts) and the spelling menu (assist/spelling.ts) are. The window says what the
 * right click was on (editor/src/context-menu.ts: a package or class name, a label, a citation
 * key, a TikZ picture) and gets back what was chosen, which it does itself: the documentation through
 * `docs:open` (package-docs.ts), the package's file through `tex-files:open` in a read-only tab
 * (tex-files.ts, as File → Open TeX Installation File…), Rename through Edit → Rename Label or
 * Citation Key…'s own function, Edit Picture as Edit → Edit Picture does it (docs/22 §3.1). Cut,
 * Copy and Paste are the menu's roles.
 *
 * The preview's context menu (`previewMenu`) has Edit Picture only, for a picture under the
 * pointer (renderer/shell.ts finds it through SyncTeX): the window sends the pictures' line
 * numbers, which only label the items.
 *
 * Only a name comes in: checked for its shape (a package name as texdist reads one; a key short,
 * one line, no control characters), shown in an item's label, never used as a path. Headless (the
 * tests) no menu is shown: a seam picks an item by its label.
 */

import { Menu, type BrowserWindow, type MenuItemConstructorOptions } from 'electron';

import { PACKAGE_NAME } from '@texforge/texdist';

import { packageFileOf, type EditorMenuChoice, type EditorMenuTarget } from '../shared/api.ts';

/** Test seam (headless): picks a menu item by its label, or null to close the menu. */
type EditorMenuSeam = (request: { kind: EditorMenuTarget['kind'] | 'preview'; key: string; items: string[] }) => string | null;
interface Seams {
  texforgeEditorMenuSeam?: EditorMenuSeam;
}

/** The longest key taken (a label or citation key is a few dozen characters). */
const MAX_KEY = 200;
/** How much of a key an item's label shows. */
const SHOWN = 60;

/** What the window sent, checked; null if it is not a target. */
export function editorMenuTarget(raw: unknown): EditorMenuTarget | null {
  const t = raw as Partial<EditorMenuTarget> | null;
  if (typeof t !== 'object' || t === null || typeof t.key !== 'string') return null;
  const table = t.table === true ? { table: true as const } : {};
  if (t.kind === 'table') return t.key === '' ? { kind: 'table', key: '' } : null;
  if (t.kind === 'picture') return t.key === '' ? { kind: 'picture', key: '', ...table } : null;
  const picture = { ...(t.picture === true ? { picture: true as const } : {}), ...table };
  if (t.kind === 'package' || t.kind === 'class') return PACKAGE_NAME.test(t.key) ? { kind: t.kind, key: t.key, ...picture } : null;
  if (t.kind !== 'label' && t.kind !== 'cite') return null;
  if (t.key.length === 0 || t.key.length > MAX_KEY || /[\p{Cc}\u2028\u2029]/u.test(t.key)) return null;
  return { kind: t.kind, key: t.key, ...picture };
}

/** The item of a click in a picture. */
export const EDIT_PICTURE = 'Edit Picture';
/** The item of a click in a table. */
export const EDIT_TABLE = 'Edit Table';

/** The menu's own items for a target (Cut, Copy and Paste follow, after a separator). */
export function editorMenuItems(t: EditorMenuTarget, platform: string = process.platform): Array<{ label: string; choice: EditorMenuChoice }> {
  // Edit Picture first, for a click in a picture (alone, or before what was clicked in it)
  const picture: Array<{ label: string; choice: EditorMenuChoice }> = t.kind === 'picture' || t.picture ? [{ label: EDIT_PICTURE, choice: 'picture' }] : [];
  const table: Array<{ label: string; choice: EditorMenuChoice }> = t.kind === 'table' || t.table ? [{ label: EDIT_TABLE, choice: 'table' }] : [];
  return [...picture, ...table, ...keyItems(t, platform)];
}

function keyItems(t: EditorMenuTarget, platform: string): Array<{ label: string; choice: EditorMenuChoice }> {
  let shown = t.key.length > SHOWN ? `${t.key.slice(0, SHOWN - 1)}…` : t.key;
  // an ampersand marks the access key in a label on Windows and Linux
  if (platform !== 'darwin') shown = shown.replace(/&/g, '&&');
  switch (t.kind) {
    case 'picture':
    case 'table':
      return [];
    case 'package':
    case 'class':
      return [
        { label: `Show Documentation for ‘${shown}’`, choice: 'docs' },
        { label: `Open ‘${packageFileOf({ kind: t.kind, key: shown })}’ (Read-Only)`, choice: 'source' },
      ];
    case 'label':
      return [{ label: `Rename Label ‘${shown}’…`, choice: 'rename' }];
    case 'cite':
      return [{ label: `Rename Citation Key ‘${shown}’…`, choice: 'rename' }];
  }
}

export async function editorMenu(win: BrowserWindow, headless: boolean, raw: unknown): Promise<EditorMenuChoice | null> {
  const t = editorMenuTarget(raw);
  if (!t) return null;
  const items = editorMenuItems(t);
  if (headless) {
    const pick = (globalThis as Seams).texforgeEditorMenuSeam?.({ kind: t.kind, key: t.key, items: [...items.map((i) => i.label), 'Cut', 'Copy', 'Paste'] }) ?? null;
    return items.find((i) => i.label === pick)?.choice ?? null;
  }
  return new Promise((resolve) => {
    let done = false;
    const finish = (c: EditorMenuChoice | null): void => {
      if (done) return;
      done = true;
      resolve(c);
    };
    const template: MenuItemConstructorOptions[] = [
      ...items.flatMap((i, n): MenuItemConstructorOptions[] => [
        { label: i.label, click: () => finish(i.choice) },
        // Edit Picture apart from what was clicked in the picture
        ...((i.choice === 'picture' || i.choice === 'table') && n < items.length - 1 && items[n + 1]?.choice !== 'table' ? [{ type: 'separator' as const }] : []),
      ]),
      { type: 'separator' },
      { role: 'cut' },
      { role: 'copy' },
      { role: 'paste' },
    ];
    // a chosen item's click comes after the menu closes: wait a moment before calling it closed
    Menu.buildFromTemplate(template).popup({ window: win, callback: () => setTimeout(() => finish(null), 200) });
  });
}

/** The most pictures the preview's menu lists (a beamer frame's). */
const PREVIEW_PICTURES = 8;

/** What the window sent for the preview's menu, checked: the pictures' line numbers (1 to 8 of them); else null. */
export function previewMenuLines(raw: unknown): number[] | null {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > PREVIEW_PICTURES) return null;
  return raw.every((n) => Number.isInteger(n) && n >= 1 && n <= 10_000_000) ? (raw as number[]) : null;
}

/** The preview's menu items: Edit Picture, or Edit Picture at Line N for each of several. */
export function previewMenuItems(lines: readonly number[]): string[] {
  return lines.length === 1 ? [EDIT_PICTURE] : lines.map((n) => `${EDIT_PICTURE} at Line ${n}`);
}

/** The preview's context menu on a picture: the index of the picture chosen, or null. */
export async function previewMenu(win: BrowserWindow, headless: boolean, raw: unknown): Promise<number | null> {
  const lines = previewMenuLines(raw);
  if (!lines) return null;
  const items = previewMenuItems(lines);
  if (headless) {
    const pick = (globalThis as Seams).texforgeEditorMenuSeam?.({ kind: 'preview', key: '', items }) ?? null;
    const at = pick === null ? -1 : items.indexOf(pick);
    return at >= 0 ? at : null;
  }
  return new Promise((resolve) => {
    let done = false;
    const finish = (c: number | null): void => {
      if (done) return;
      done = true;
      resolve(c);
    };
    const template: MenuItemConstructorOptions[] = items.map((label, i) => ({ label, click: () => finish(i) }));
    Menu.buildFromTemplate(template).popup({ window: win, callback: () => setTimeout(() => finish(null), 200) });
  });
}
