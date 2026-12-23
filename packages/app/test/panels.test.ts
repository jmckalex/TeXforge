// The side bars' six panels and four places (shared/panels.ts, docs/11 §5 "Panels"): what a move, a
// showing and a closing change in `ui`, which side bars and places are seen, and how settings.json
// is read and written with them: today's file, a wrong value, and what is kept.

import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { applyRendererPatch, defaultUserSettings, sanitizeUserSettings, UserSettingsStore } from '../src/main/settings.ts';
import {
  choosePanel,
  DEFAULT_PLACES,
  frontAt,
  hasPanels,
  movePanel,
  panelsAt,
  panelSeen,
  PANELS,
  PLACES,
  PANEL_TITLES,
  PLACE_TITLES,
  placeName,
  placeWords,
  putPanelsBack,
  rowsShare,
  showPanel,
  sideSeen,
  sideWidth,
  sideWidthLimits,
  toggleAi,
  toggleSide,
  type PanelUi,
  type Place,
} from '../src/shared/panels.ts';

/** `ui` as TeXforge ships it, with `over` on top. */
const ui = (over: Partial<PanelUi> = {}): PanelUi & { sidebarWidth?: number; aiBarWidth: number } => ({ ...defaultUserSettings().ui, ...over });
/** `u` after a change. */
const after = <T extends PanelUi>(u: T, change: Partial<PanelUi>): T => ({ ...u, ...change });
/** Each panel's place, with some moved. */
const places = (moved: Partial<Record<(typeof PANELS)[number], Place>> = {}): PanelUi['panelPlaces'] => ({ ...DEFAULT_PLACES, ...moved });
/** What each place shows: its panels, the one in front with a star. */
const view = (u: PanelUi): Record<string, string> =>
  Object.fromEntries(PLACES.map((p) => [p, panelsAt(u, p).map((x) => (x === frontAt(u, p) ? `${x}*` : x)).join(' ')]));

describe('six panels, four places', () => {
  it('has the panels in their fixed order, and names for the panels and the places', () => {
    expect(PANELS).toEqual(['files', 'outline', 'problems', 'search', 'notes', 'ai']);
    expect(PANELS.map((p) => PANEL_TITLES[p])).toEqual(['Files', 'Outline', 'Problems', 'Search', 'Notes', 'AI']);
    expect(PLACES.map((p) => PLACE_TITLES[p])).toEqual(['Left Side Bar, Top', 'Left Side Bar, Bottom', 'Right Side Bar, Top', 'Right Side Bar, Bottom']);
    expect(placeWords('right-top')).toBe('right side bar, top');
    expect(placeName('left-bottom')).toBe('Left side bar, bottom');
  });

  it('is at first where everything is today: five panels left top, AI right top, shown when it is on', () => {
    const u = ui();
    expect(u.panelPlaces).toEqual({ files: 'left-top', outline: 'left-top', problems: 'left-top', search: 'left-top', notes: 'left-top', ai: 'right-top' });
    expect(view(u)).toEqual({ 'left-top': 'files* outline problems search notes', 'left-bottom': '', 'right-top': '', 'right-bottom': '' });
    expect([hasPanels(u, 'left'), hasPanels(u, 'right'), sideSeen(u, 'left'), sideSeen(u, 'right')]).toEqual([true, false, true, false]);
    const on = after(u, { aiBar: true });
    expect(view(on)['right-top']).toBe('ai*');
    expect([sideSeen(on, 'right'), panelSeen(on, 'ai'), panelSeen(on, 'files'), panelSeen(on, 'outline')]).toEqual([true, true, true, false]);
  });
});

describe('choosing and showing', () => {
  it('brings a panel to the front of its place alone; the left top’s front is ui.sidebarTab', () => {
    const u = ui();
    expect(choosePanel(u, 'outline')).toEqual({ sidebarTab: 'outline' });
    expect(view(after(u, choosePanel(u, 'outline')))['left-top']).toBe('files outline* problems search notes');
    const b = ui({ panelPlaces: places({ search: 'left-bottom', notes: 'left-bottom' }) });
    expect(view(b)).toMatchObject({ 'left-top': 'files* outline problems', 'left-bottom': 'search* notes' });
    const c = after(b, choosePanel(b, 'notes'));
    expect(view(c)).toMatchObject({ 'left-top': 'files* outline problems', 'left-bottom': 'search notes*' });
    expect(c.sidebarTab).toBe('files');
  });

  it('opens the side bar where the panel is now, on the left or the right', () => {
    const u = ui({ sidebar: false, panelPlaces: places({ search: 'right-bottom' }), rightSidebar: false });
    const s = after(u, showPanel(u, 'search'));
    expect([s.rightSidebar, s.sidebar, panelSeen(s, 'search')]).toEqual([true, false, true]);
    const f = after(u, showPanel(u, 'files'));
    expect([f.sidebar, f.rightSidebar, panelSeen(f, 'files')]).toEqual([true, false, true]);
  });

  it('switches AI on to show it', () => {
    const u = ui({ rightSidebar: false });
    const s = after(u, showPanel(u, 'ai'));
    expect([s.aiBar, s.rightSidebar, s.aiInFront, panelSeen(s, 'ai')]).toEqual([true, true, true, true]);
  });
});

describe('moving', () => {
  it('puts the panel in its new place, in front, and opens that side bar', () => {
    const u = ui({ rightSidebar: false });
    const m = after(u, movePanel(u, 'outline', 'right-top'));
    expect(m.panelPlaces).toEqual(places({ outline: 'right-top' }));
    expect(view(m)).toMatchObject({ 'left-top': 'files* problems search notes', 'right-top': 'outline*' });
    expect([m.rightSidebar, sideSeen(m, 'right'), panelSeen(m, 'outline'), panelSeen(m, 'files')]).toEqual([true, true, true, true]);
    // to a hidden left side bar, from the right
    const h = ui({ sidebar: false, panelPlaces: places({ notes: 'right-top' }) });
    const back = after(h, movePanel(h, 'notes', 'left-bottom'));
    expect([back.sidebar, panelSeen(back, 'notes'), view(back)['left-bottom']]).toEqual([true, true, 'notes*']);
  });

  it('writes all six places each time', () => {
    const change = movePanel(ui(), 'files', 'left-bottom');
    expect(Object.keys(change.panelPlaces!).sort()).toEqual([...PANELS].sort());
  });

  it('leaves the place a panel was in front in with another of its panels', () => {
    const u = ui({ sidebarTab: 'problems' });
    const m = after(u, movePanel(u, 'problems', 'left-bottom'));
    expect(view(m)).toMatchObject({ 'left-top': 'files* outline search notes', 'left-bottom': 'problems*' });
    // and the panel moved back is in front again
    expect(view(after(m, movePanel(m, 'problems', 'left-top')))['left-top']).toBe('files outline problems* search notes');
  });

  it('changes nothing for the place where the panel is', () => {
    expect(movePanel(ui(), 'files', 'left-top')).toEqual({});
    expect(movePanel(ui({ aiBar: true }), 'ai', 'right-top')).toEqual({});
  });

  it('switches AI on when AI is moved while it is off, also to where it was', () => {
    const u = ui();
    const m = after(u, movePanel(u, 'ai', 'left-bottom'));
    expect([m.aiBar, m.aiInFront, panelSeen(m, 'ai'), view(m)['left-bottom']]).toEqual([true, true, true, 'ai*']);
    const same = after(u, movePanel(u, 'ai', 'right-top'));
    expect([same.aiBar, panelSeen(same, 'ai')]).toEqual([true, true]);
  });

  it('puts a panel moved into AI’s place in front of it, and AI moved into a place in front of its panels', () => {
    const u = ui({ aiBar: true });
    const m = after(u, movePanel(u, 'notes', 'right-top'));
    expect(view(m)['right-top']).toBe('notes* ai');
    const t = after(u, movePanel(u, 'ai', 'left-top'));
    expect(view(t)['left-top']).toBe('files outline problems search notes ai*');
    expect(hasPanels(t, 'right')).toBe(false);
  });
});

describe('AI, on and off (View → AI Side Bar)', () => {
  it('switches it on and to the front when it cannot be seen, and off when it can', () => {
    const off = ui();
    const on = after(off, toggleAi(off));
    expect([on.aiBar, panelSeen(on, 'ai')]).toEqual([true, true]);
    const again = after(on, toggleAi(on));
    expect([again.aiBar, panelSeen(again, 'ai'), hasPanels(again, 'right'), sideSeen(again, 'right')]).toEqual([false, false, false, false]);
  });

  it('brings it to the front when it is behind another tab', () => {
    const u = ui({ aiBar: true, aiInFront: false, panelPlaces: places({ notes: 'right-top' }) });
    expect(panelSeen(u, 'ai')).toBe(false);
    const s = after(u, toggleAi(u));
    expect([s.aiBar, view(s)['right-top']]).toEqual([true, 'notes ai*']);
  });

  it('opens its side bar when that is hidden', () => {
    const u = ui({ aiBar: true, rightSidebar: false });
    expect(panelSeen(u, 'ai')).toBe(false);
    const s = after(u, toggleAi(u));
    expect([s.aiBar, s.rightSidebar, panelSeen(s, 'ai')]).toEqual([true, true, true]);
  });

  it('gives its place back to the panel that was in front there, wherever AI is', () => {
    for (const [place, front] of [['left-top', 'outline'], ['left-bottom', 'notes']] as const) {
      const u = ui({
        panelPlaces: places({ search: 'left-bottom', notes: 'left-bottom' }),
        sidebarTab: 'outline',
        frontPanels: { 'left-bottom': 'notes' },
      });
      const moved = after(u, movePanel(u, 'ai', place));
      expect(frontAt(moved, place), place).toBe('ai');
      const closed = after(moved, toggleAi(moved));
      expect(closed.aiBar, place).toBe(false);
      expect(frontAt(closed, place), place).toBe(front);
      // and AI comes back where it is, in front
      const reopened = after(closed, toggleAi(closed));
      expect(frontAt(reopened, place), place).toBe('ai');
    }
  });

  it('closes a side bar that is empty then', () => {
    const u = ui({ aiBar: true, panelPlaces: places({ files: 'right-top', outline: 'right-top', problems: 'right-top', search: 'right-top', notes: 'right-top', ai: 'left-top' }) });
    expect(sideSeen(u, 'left')).toBe(true);
    const gone = after(u, toggleAi(u));
    expect([gone.aiBar, hasPanels(gone, 'left'), sideSeen(gone, 'left')]).toEqual([false, false, false]);
  });
});

describe('the side bars', () => {
  it('toggle each on their own, and not a side bar without a panel', () => {
    const u = ui({ aiBar: true });
    expect(toggleSide(u, 'left')).toEqual({ sidebar: false });
    expect(toggleSide(u, 'right')).toEqual({ rightSidebar: false });
    expect(toggleSide(after(u, toggleSide(u, 'right')), 'right')).toEqual({ rightSidebar: true });
    expect(toggleSide(ui(), 'right')).toEqual({});
  });

  it('put all panels back where they were at first, opening the side bars they go to', () => {
    expect(putPanelsBack(ui())).toEqual({});
    const u = ui({ sidebar: false, aiBar: true, rightSidebar: false, panelPlaces: places({ files: 'right-bottom', ai: 'left-top', notes: 'left-bottom' }) });
    const back = after(u, putPanelsBack(u));
    expect(back.panelPlaces).toEqual(DEFAULT_PLACES);
    expect([back.sidebar, back.rightSidebar, back.aiBar]).toEqual([true, true, true]);
    // AI stays off if it was
    const off = ui({ panelPlaces: places({ ai: 'left-bottom' }) });
    expect(after(off, putPanelsBack(off)).aiBar).toBe(false);
  });

  it('show a side bar with AI at least as wide as the AI side bar’s smallest width; the saved width stays', () => {
    const left = { ...ui({ aiBar: true, panelPlaces: places({ ai: 'left-bottom' }) }), sidebarWidth: 180 };
    expect(sideWidth(left, 'left')).toBe(240);
    expect(left.sidebarWidth).toBe(180);
    expect(sideWidth({ ...left, sidebarWidth: 300 }, 'left')).toBe(300);
    expect(sideWidth({ ...left, aiBar: false }, 'left')).toBe(180);
    expect(sideWidth({ ...ui(), sidebarWidth: undefined }, 'left')).toBe(230);
    expect(sideWidth({ ...ui(), aiBarWidth: 500 }, 'right')).toBe(500);
    expect(sideWidthLimits(left, 'left')).toEqual({ min: 240, max: 600, default: 230 });
    expect(sideWidthLimits(ui(), 'left')).toEqual({ min: 150, max: 600, default: 230 });
    expect(sideWidthLimits(ui(), 'right')).toEqual({ min: 240, max: 700, default: 340 });
  });

  it('keeps both places of a side bar at 100 px at least, and shares a lower one', () => {
    expect(rowsShare(0.5, 600)).toBe(0.5);
    expect(rowsShare(0.01, 500)).toBe(0.2);
    expect(rowsShare(0.99, 500)).toBe(0.8);
    expect(rowsShare(0.001, 5000)).toBe(0.05);
    // too low for two places of 100 px: there is nothing to choose, the saved share stays
    expect(rowsShare(0.3, 190)).toBeNull();
  });
});

describe('settings.json', () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'tf-panels-'));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });
  const file = (): string => path.join(dir, 'settings.json');
  const read = async (): Promise<{ ui: Record<string, unknown> }> => JSON.parse(await readFile(file(), 'utf8'));
  /** A settings.json as the version before wrote it. */
  const TODAY = {
    version: 1,
    ui: { sidebar: false, sidebarTab: 'outline', split: 0.4, sidebarWidth: 280, aiBar: true, aiBarWidth: 400, swapped: false, previewTheme: 'paper', theme: 'system', colorTheme: '', toolbar: true, gitMarks: true },
  };

  it('reads a file of today without loss: its panels where they were, the rest the defaults', async () => {
    await writeFile(file(), JSON.stringify(TODAY));
    const s = await UserSettingsStore.load(dir);
    expect(s.loadProblems).toEqual([]);
    expect(s.get().ui).toMatchObject(TODAY.ui);
    expect(s.get().ui).toMatchObject({ rightSidebar: true, panelPlaces: DEFAULT_PLACES, frontPanels: {}, aiInFront: true, sidebarSplit: 0.5, rightSidebarSplit: 0.5 });
    expect(await s.complete()).toBe(true);
    expect((await read()).ui).toMatchObject({ ...TODAY.ui, panelPlaces: DEFAULT_PLACES, rightSidebar: true });
  });

  it('reports a wrong value typed by hand as the others, and takes the default for it', () => {
    const bad = sanitizeUserSettings({
      ui: { rightSidebar: 'no', panelPlaces: { files: 'middle', notes: 'right-top', extra: 1 }, frontPanels: { 'right-top': 'ai', 'left-bottom': 'notes' }, aiInFront: 1, sidebarSplit: 2, rightSidebarSplit: '0.5' },
    });
    expect(bad.problems).toEqual(['ui.rightSidebar', 'ui.panelPlaces.files', 'ui.frontPanels.right-top', 'ui.aiInFront', 'ui.sidebarSplit', 'ui.rightSidebarSplit']);
    expect(bad.settings.ui).toMatchObject({ rightSidebar: true, panelPlaces: places({ notes: 'right-top' }), frontPanels: { 'left-bottom': 'notes' }, aiInFront: true, sidebarSplit: 0.5, rightSidebarSplit: 0.5 });
    expect(sanitizeUserSettings({ ui: { panelPlaces: 'left', frontPanels: [] } }).problems).toEqual(['ui.panelPlaces', 'ui.frontPanels']);
  });

  it('writes the arrangement, keeping entries of the places it does not know', async () => {
    await writeFile(file(), JSON.stringify({ version: 1, ui: { panelPlaces: { later: 'left-top' }, frontPanels: {} } }));
    const s = await UserSettingsStore.load(dir);
    await s.update((x) => {
      x.ui.panelPlaces = movePanel(x.ui, 'outline', 'right-bottom').panelPlaces!;
      x.ui.frontPanels = { 'right-bottom': 'outline' };
    });
    expect((await read()).ui).toMatchObject({ panelPlaces: { ...places({ outline: 'right-bottom' }), later: 'left-top' }, frontPanels: { 'right-bottom': 'outline' } });
    const again = await UserSettingsStore.load(dir);
    expect(again.loadProblems).toEqual([]);
    expect(again.get().ui.panelPlaces.outline).toBe('right-bottom');
  });

  it('takes a window’s change of one place, leaving the others', () => {
    const s = defaultUserSettings();
    s.ui.panelPlaces = places({ files: 'right-top' });
    expect(applyRendererPatch(s, { ui: { panelPlaces: { notes: 'left-bottom' } } })).toEqual([]);
    expect(s.ui.panelPlaces).toEqual(places({ files: 'right-top', notes: 'left-bottom' }));
  });

  // two changes in quick succession (moves, the divider's arrow keys): the watcher reads the file
  // while the second is still to be written
  it('does not take back a change for the file of the one before it', async () => {
    const s = await UserSettingsStore.load(dir);
    const seen: number[] = [];
    s.onChange((x) => seen.push(x.ui.sidebarSplit));
    await s.update((x) => void (x.ui.sidebarSplit = 0.3));
    const first = s.update((x) => void (x.ui.sidebarSplit = 0.4));
    const reloaded = s.reload(); // the watcher's, after the first write
    const second = s.update((x) => void (x.ui.sidebarSplit = 0.6));
    expect(await reloaded).toBe(false);
    await Promise.all([first, second]);
    expect(s.get().ui.sidebarSplit).toBe(0.6);
    expect(seen).toEqual([0.3, 0.4, 0.6]);
    expect((await read()).ui['sidebarSplit']).toBe(0.6);
  });
});
