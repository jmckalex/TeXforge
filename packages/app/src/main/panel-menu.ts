/**
 * The menu of a panel's tab (docs/11 §5 "Panels"): native, built here and shown at the pointer, as
 * the file list's is (file-menu.ts). The window says which panel's tab was clicked and where it
 * is, and gets back the place chosen, or Put All Panels Back; it moves the panel itself. Headless
 * (the tests) no menu is shown: a seam picks an item by its label.
 */

import { Menu, type BrowserWindow, type MenuItemConstructorOptions } from 'electron';

import type { PanelMenuChoice, PanelMenuTarget } from '../shared/api.ts';
import { PANELS, PLACE_TITLES, PLACES, type Place } from '../shared/panels.ts';

/** Test seam (headless): picks a menu item by its label, or null to close the menu. */
type PanelMenuSeam = (request: { panel: string; items: string[]; greyed: string[] }) => string | null;
interface Seams {
  texforgePanelMenuSeam?: PanelMenuSeam;
}

export interface PanelMenuItem {
  label: string;
  choice: PanelMenuChoice;
  enabled: boolean;
}

/** What the window sent, checked for its shape; null if it is not one. */
export function panelTarget(raw: unknown): PanelMenuTarget | null {
  const t = raw as Partial<PanelMenuTarget> | null;
  if (typeof t !== 'object' || t === null || !PANELS.includes(t.panel!) || !PLACES.includes(t.place!)) return null;
  return { panel: t.panel!, place: t.place! };
}

/** The items for a tab in `place`, which is greyed; null stands for a separator. */
export function panelMenuItems(place: Place): Array<PanelMenuItem | null> {
  return [
    ...PLACES.map((p): PanelMenuItem => ({ label: `Move to ${PLACE_TITLES[p]}`, choice: p, enabled: p !== place })),
    null,
    { label: 'Put All Panels Back', choice: 'back', enabled: true },
  ];
}

export async function panelMenu(win: BrowserWindow, headless: boolean, raw: unknown): Promise<PanelMenuChoice | null> {
  const t = panelTarget(raw);
  if (!t) return null;
  const items = panelMenuItems(t.place);
  const real = items.filter((i): i is PanelMenuItem => i !== null);
  if (headless) {
    const pick = (globalThis as Seams).texforgePanelMenuSeam?.({ panel: t.panel, items: real.map((i) => i.label), greyed: real.filter((i) => !i.enabled).map((i) => i.label) }) ?? null;
    return real.find((i) => i.label === pick && i.enabled)?.choice ?? null;
  }
  return new Promise((resolve) => {
    let done = false;
    const finish = (c: PanelMenuChoice | null): void => {
      if (done) return;
      done = true;
      resolve(c);
    };
    const template: MenuItemConstructorOptions[] = items.map((i) => (i === null ? { type: 'separator' } : { label: i.label, enabled: i.enabled, click: () => finish(i.choice) }));
    // a chosen item's click comes after the menu closes: wait a moment before calling it closed
    Menu.buildFromTemplate(template).popup({ window: win, callback: () => setTimeout(() => finish(null), 200) });
  });
}
