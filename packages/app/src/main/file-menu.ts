/**
 * The file list's context menu (docs/11 §5): native, built here and shown at the pointer, as the
 * spelling menu is (assist/spelling.ts). The window says what was clicked (an entry of the list,
 * or the list itself) and gets back what was chosen, which it then does: Rename is typed in the
 * list, the rest come back to main. Headless (the tests) no menu is shown: a seam picks an item by
 * its label.
 */

import { Menu, type BrowserWindow, type MenuItemConstructorOptions } from 'electron';

import type { FileAction, FileTarget } from '../shared/api.ts';

/** Test seam (headless): picks a menu item by its label, or null to close the menu. */
type FileMenuSeam = (request: { path: string; folder: boolean; items: string[] }) => string | null;
interface Seams {
  texforgeFileMenuSeam?: FileMenuSeam;
}

export interface FileMenuItem {
  label: string;
  action: FileAction;
  enabled: boolean;
  /** Shown beside the item (the list takes the key itself). */
  accelerator?: string;
}

/** What the window sent, checked for its shape; null if it is not one. */
export function fileTarget(raw: unknown): FileTarget | null {
  const t = raw as Partial<FileTarget> | null;
  if (typeof t !== 'object' || t === null || typeof t.path !== 'string' || t.path.length > 4096) return null;
  return { path: t.path, folder: t.path === '' || t.folder === true, editable: t.editable === true };
}

/** The file manager, as the system names it (as the editor's notice about a pasted image does). */
const revealLabel = (platform: string): string => (platform === 'darwin' ? 'Reveal in Finder' : platform === 'win32' ? 'Show in Explorer' : 'Show in Folder');

/** The items for an entry, or for the list (`path` ''): null stands for a separator. */
export function fileMenuItems(t: FileTarget, platform: string = process.platform): Array<FileMenuItem | null> {
  const create: FileMenuItem[] = [
    { label: 'New File…', action: 'new-file', enabled: true },
    { label: 'New Folder', action: 'new-folder', enabled: true },
  ];
  // any entry of the list can be shown, also one the editor does not open
  const reveal: FileMenuItem = { label: revealLabel(platform), action: 'reveal', enabled: true };
  if (t.path === '') return [...create, null, reveal];
  const change: FileMenuItem[] = [
    { label: 'Rename', action: 'rename', enabled: true },
    { label: 'Move to Trash', action: 'trash', enabled: true, accelerator: platform === 'darwin' ? 'Command+Backspace' : 'Delete' },
  ];
  return t.folder ? [...create, null, reveal, null, ...change] : [{ label: 'Open', action: 'open', enabled: t.editable }, reveal, null, ...change];
}

export async function fileMenu(win: BrowserWindow, headless: boolean, raw: unknown): Promise<FileAction | null> {
  const t = fileTarget(raw);
  if (!t) return null;
  const items = fileMenuItems(t);
  const real = items.filter((i): i is FileMenuItem => i !== null);
  if (headless) {
    const pick = (globalThis as Seams).texforgeFileMenuSeam?.({ path: t.path, folder: t.folder, items: real.map((i) => i.label) }) ?? null;
    return real.find((i) => i.label === pick && i.enabled)?.action ?? null;
  }
  return new Promise((resolve) => {
    let done = false;
    const finish = (a: FileAction | null): void => {
      if (done) return;
      done = true;
      resolve(a);
    };
    const template: MenuItemConstructorOptions[] = items.map((i) =>
      i === null
        ? { type: 'separator' }
        : { label: i.label, enabled: i.enabled, ...(i.accelerator ? { accelerator: i.accelerator, registerAccelerator: false } : {}), click: () => finish(i.action) },
    );
    // a chosen item's click comes after the menu closes: wait a moment before calling it closed
    Menu.buildFromTemplate(template).popup({ window: win, callback: () => setTimeout(() => finish(null), 200) });
  });
}
