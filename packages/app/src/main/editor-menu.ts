/**
 * The editor's context menu (docs/11 §5): native, built here and shown at the pointer, as the file
 * list's (file-menu.ts) and the spelling menu (assist/spelling.ts) are. The window says what the
 * right click was on (editor/src/context-menu.ts: a package or class name, a label, a citation
 * key) and gets back what was chosen, which it does itself: the documentation through
 * `docs:open` (package-docs.ts), the package's file through `tex-files:open` in a read-only tab
 * (tex-files.ts, as File → Open TeX Installation File…), Rename through Edit → Rename Label or
 * Citation Key…'s own function. Cut, Copy and Paste are the menu's roles.
 *
 * Only a name comes in: checked for its shape (a package name as texdist reads one; a key short,
 * one line, no control characters), shown in an item's label, never used as a path. Headless (the
 * tests) no menu is shown: a seam picks an item by its label.
 */

import { Menu, type BrowserWindow, type MenuItemConstructorOptions } from 'electron';

import { PACKAGE_NAME } from '@texforge/texdist';

import { packageFileOf, type EditorMenuChoice, type EditorMenuTarget } from '../shared/api.ts';

/** Test seam (headless): picks a menu item by its label, or null to close the menu. */
type EditorMenuSeam = (request: { kind: EditorMenuTarget['kind']; key: string; items: string[] }) => string | null;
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
  if (t.kind === 'package' || t.kind === 'class') return PACKAGE_NAME.test(t.key) ? { kind: t.kind, key: t.key } : null;
  if (t.kind !== 'label' && t.kind !== 'cite') return null;
  if (t.key.length === 0 || t.key.length > MAX_KEY || /[\p{Cc}\u2028\u2029]/u.test(t.key)) return null;
  return { kind: t.kind, key: t.key };
}

/** The menu's own items for a target (Cut, Copy and Paste follow, after a separator). */
export function editorMenuItems(t: EditorMenuTarget, platform: string = process.platform): Array<{ label: string; choice: EditorMenuChoice }> {
  let shown = t.key.length > SHOWN ? `${t.key.slice(0, SHOWN - 1)}…` : t.key;
  // an ampersand marks the access key in a label on Windows and Linux
  if (platform !== 'darwin') shown = shown.replace(/&/g, '&&');
  switch (t.kind) {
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
      ...items.map((i): MenuItemConstructorOptions => ({ label: i.label, click: () => finish(i.choice) })),
      { type: 'separator' },
      { role: 'cut' },
      { role: 'copy' },
      { role: 'paste' },
    ];
    // a chosen item's click comes after the menu closes: wait a moment before calling it closed
    Menu.buildFromTemplate(template).popup({ window: win, callback: () => setTimeout(() => finish(null), 200) });
  });
}
