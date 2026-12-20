/**
 * Linux: TeXforge's icon for its windows and for Help → About (handover/win-linux.md). A desktop
 * finds the .deb's hicolor icons through the desktop entry, but a window's own icon (X11's
 * _NET_WM_ICON) and GTK's About dialog take a file, and without one they showed GTK's
 * missing-image and generic-window icons. A packaged build has `resources/icon.png`
 * (packaging/package-other.ts); development has the drawing in build-resources. Elsewhere: none
 * (a Mac's bundle and Windows' executable carry their icons).
 */

import { existsSync } from 'node:fs';
import path from 'node:path';

import { app } from 'electron';

/** The PNG a packaged Linux build ships in its resources folder. */
export const LINUX_ICON_FILE = 'icon.png';

/** The icon file for windows and the About panel on Linux, or null (another platform, or none found). */
export function linuxIconPath(o: { platform: NodeJS.Platform; packaged: boolean; resourcesPath: string; mainDir: string; exists?: (p: string) => boolean }): string | null {
  if (o.platform !== 'linux') return null;
  // packaged: resources/icon.png; development: out/ is beside build-resources/
  const file = o.packaged ? path.join(o.resourcesPath, LINUX_ICON_FILE) : path.join(o.mainDir, '..', 'build-resources', 'icon.png');
  return (o.exists ?? existsSync)(file) ? file : null;
}

let icon: string | null | undefined;

/** `{ icon }` for a BrowserWindow's options on Linux; `{}` elsewhere. */
export function windowIcon(): { icon?: string } {
  if (icon === undefined) {
    icon = linuxIconPath({ platform: process.platform, packaged: app.isPackaged, resourcesPath: process.resourcesPath, mainDir: __dirname });
  }
  return icon ? { icon } : {};
}
