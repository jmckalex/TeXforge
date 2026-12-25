// The menus of the side bars (docs/11 §5 "Panels"): View → Toggle Left and Right Side Bar, AI Side
// Bar's check mark, View → Move Panel with a radio item for each place, and the menu of a panel's
// tab (main/panel-menu.ts), with the place where the panel is greyed.

import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import type { MenuItemConstructorOptions } from 'electron';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const sent: Array<[string, unknown]> = [];

vi.mock('electron', () => ({
  app: { name: 'TeXforge', isPackaged: false, getPath: () => '/home/u', getVersion: () => '0.0.0' },
  BrowserWindow: class {
    static getFocusedWindow(): null {
      return null;
    }
  },
  Menu: {
    buildFromTemplate: (template: MenuItemConstructorOptions[]) => ({ template }),
    setApplicationMenu: () => undefined,
  },
  ipcMain: { handle: () => undefined, on: () => undefined },
  dialog: {},
  nativeTheme: {},
  shell: {},
}));

const { buildMenu } = await import('../src/main/menu.ts');
const { UserSettingsStore } = await import('../src/main/settings.ts');
const { panelMenu, panelMenuItems, panelTarget } = await import('../src/main/panel-menu.ts');

type Settings = Awaited<ReturnType<typeof UserSettingsStore.load>>;
type Item = MenuItemConstructorOptions;

let dir: string;
let settings: Settings;
beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'tf-panel-menu-'));
  settings = await UserSettingsStore.load(dir);
  sent.length = 0;
});
afterEach(async () => {
  delete (globalThis as { texforgePanelMenuSeam?: unknown }).texforgePanelMenuSeam;
  await settings.update(() => undefined);
  await rm(dir, { recursive: true, force: true });
});

/** View's items as built, in a window with a project (or without one). */
function view(project = true): Item[] {
  const record = { id: 1, win: {}, project: project ? { root: '/p', main: 'main.tex', wrap: { table: {} }, build: { nativePrograms: false } } : null };
  const windows = { all: () => [record], focused: () => record, onChanged: () => undefined, send: (_r: unknown, event: string, payload: unknown) => sent.push([event, payload]) };
  const menu = buildMenu({ windows, core: { pid: undefined }, dev: false, requestTrust: async () => false, settings } as never) as unknown as { template: Item[] };
  return menu.template.find((m) => m.label === 'View')!.submenu as Item[];
}
const item = (items: Item[], id: string): Item => items.find((i) => i.id === id)!;
const sub = (i: Item): Item[] => i.submenu as Item[];
const click = (i: Item): void => i.click!(undefined as never, undefined, undefined as never);
const labels = (items: Item[]): string[] => items.map((i) => (i.type === 'separator' ? '—' : i.label!));
const PLACES = ['Left Side Bar, Top', 'Left Side Bar, Bottom', 'Right Side Bar, Top', 'Right Side Bar, Bottom'];
const checkedPlace = (items: Item[], panel: string): string[] => sub(item(sub(item(items, 'move-panel')), `move-panel:${panel}`)).filter((i) => i.checked).map((i) => i.label!);

describe('View', () => {
  it('toggles each side bar, the right one with Shift, each greyed while it has no panel', async () => {
    let v = view();
    const toggles = v.filter((i) => i.id === 'toggle-sidebar' || i.id === 'toggle-right-sidebar' || i.id === 'cmd:view.toolbar');
    // Toolbar follows the two
    expect(toggles.map((i) => i.id)).toEqual(['toggle-sidebar', 'toggle-right-sidebar', 'cmd:view.toolbar']);
    expect(toggles.slice(0, 2).map((i) => [i.label, i.accelerator, i.enabled])).toEqual([
      ['Toggle Left Side Bar', 'CmdOrCtrl+Alt+B', true],
      ['Toggle Right Side Bar', process.platform === 'darwin' ? 'Alt+Cmd+Shift+B' : undefined, false],
    ]);
    expect(v.indexOf(item(v, 'toggle-right-sidebar'))).toBe(v.indexOf(item(v, 'toggle-sidebar')) + 1);
    await settings.update((x) => (x.ui.aiBar = true));
    v = view();
    expect([item(v, 'toggle-sidebar').enabled, item(v, 'toggle-right-sidebar').enabled]).toEqual([true, true]);
    click(item(v, 'toggle-right-sidebar'));
    click(item(v, 'toggle-sidebar'));
    expect(sent).toEqual([['command', 'toggle-right-sidebar'], ['command', 'toggle-sidebar']]);
  });

  it('marks AI Side Bar while AI is in front in a side bar that is shown', async () => {
    const checked = (): boolean | undefined => item(view(), 'toggle-ai-bar').checked;
    expect(checked()).toBe(false);
    await settings.update((x) => (x.ui.aiBar = true));
    expect(checked()).toBe(true);
    await settings.update((x) => (x.ui.rightSidebar = false));
    expect(checked()).toBe(false);
    await settings.update((x) => {
      x.ui.rightSidebar = true;
      x.ui.panelPlaces = { ...x.ui.panelPlaces, ai: 'left-top' };
      x.ui.aiInFront = false;
    });
    expect(checked()).toBe(false);
    await settings.update((x) => (x.ui.aiInFront = true));
    expect(checked()).toBe(true);
    expect(item(view(false), 'toggle-ai-bar').checked).toBe(false);
  });

  it('has Move Panel with a radio item for each place of each panel, and Put All Panels Back', async () => {
    let v = view();
    expect(labels(v).slice(labels(v).indexOf('Problems'), labels(v).indexOf('Problems') + 4)).toEqual(['Problems', 'Notes', 'Move Panel', '—']);
    const move = sub(item(v, 'move-panel'));
    expect(labels(move)).toEqual(['Files', 'Outline', 'Problems', 'Search', 'Notes', 'AI', '—', 'Put All Panels Back']);
    for (const panel of move.slice(0, 6)) {
      expect(labels(sub(panel))).toEqual(PLACES);
      expect(sub(panel).map((i) => i.type)).toEqual(['radio', 'radio', 'radio', 'radio']);
      expect(sub(panel).every((i) => i.enabled)).toBe(true);
    }
    expect(checkedPlace(v, 'files')).toEqual(['Left Side Bar, Top']);
    expect(checkedPlace(v, 'ai')).toEqual(['Right Side Bar, Top']);
    await settings.update((x) => (x.ui.panelPlaces = { ...x.ui.panelPlaces, outline: 'right-bottom' }));
    v = view();
    expect(checkedPlace(v, 'outline')).toEqual(['Right Side Bar, Bottom']);
    click(sub(item(sub(item(v, 'move-panel')), 'move-panel:notes'))[1]!);
    click(item(sub(item(v, 'move-panel')), 'panels-back'));
    expect(sent).toEqual([['command', 'move-panel:notes:left-bottom'], ['command', 'panels-back']]);
  });

  it('greys what moves a panel in a window without a project', () => {
    const move = sub(item(view(false), 'move-panel'));
    expect(sub(move[0]!).every((i) => i.enabled === false)).toBe(true);
    expect(item(move, 'panels-back').enabled).toBe(false);
  });
});

describe('the menu of a panel’s tab', () => {
  it('offers the four places, the panel’s own greyed, then Put All Panels Back', () => {
    const items = panelMenuItems('left-bottom');
    expect(items.map((i) => (i === null ? '—' : `${i.label}${i.enabled ? '' : ' (greyed)'}`))).toEqual([
      'Move to Left Side Bar, Top',
      'Move to Left Side Bar, Bottom (greyed)',
      'Move to Right Side Bar, Top',
      'Move to Right Side Bar, Bottom',
      '—',
      'Put All Panels Back',
    ]);
  });

  it('takes only a panel and a place from a window', () => {
    expect(panelTarget({ panel: 'ai', place: 'right-top', more: 1 })).toEqual({ panel: 'ai', place: 'right-top' });
    for (const bad of [null, 'ai', {}, { panel: 'ai' }, { panel: 'log', place: 'left-top' }, { panel: 'files', place: 'middle' }]) expect(panelTarget(bad), JSON.stringify(bad)).toBeNull();
  });

  it('gives back the place chosen, or back, and nothing for a greyed item', async () => {
    const asked: unknown[] = [];
    let pick = 'Move to Right Side Bar, Bottom';
    (globalThis as { texforgePanelMenuSeam?: unknown }).texforgePanelMenuSeam = (request: unknown) => {
      asked.push(request);
      return pick;
    };
    const choose = (): Promise<unknown> => panelMenu({} as never, true, { panel: 'outline', place: 'left-top' });
    expect(await choose()).toBe('right-bottom');
    expect(asked[0]).toEqual({
      panel: 'outline',
      items: ['Move to Left Side Bar, Top', 'Move to Left Side Bar, Bottom', 'Move to Right Side Bar, Top', 'Move to Right Side Bar, Bottom', 'Put All Panels Back'],
      greyed: ['Move to Left Side Bar, Top'],
    });
    pick = 'Move to Left Side Bar, Top';
    expect(await choose()).toBeNull();
    pick = 'Put All Panels Back';
    expect(await choose()).toBe('back');
    expect(await panelMenu({} as never, true, { panel: 'outline' })).toBeNull();
  });
});
