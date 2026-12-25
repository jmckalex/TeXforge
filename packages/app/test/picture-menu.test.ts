/**
 * The picture window's own menu (main/picture-menu.ts, shared/picture-menu-api.ts,
 * picture/menu.ts): its menus and items on macOS and elsewhere; every one of the window's keys is
 * an item's, shown with the accelerator `pictureKey` reads (and not registered, so that one press
 * is one command); each item's enabled or checked state follows what the window says; the state
 * main takes is checked; and what a command does where the focus is (the keys as before the menu).
 */

import type { MenuItemConstructorOptions } from 'electron';
import { describe, expect, it } from 'vitest';

import { KEY_ACCELERATORS, menuId, pictureMenuTemplate, type PictureMenuOptions } from '../src/main/picture-menu.ts';
import { commandAction, menuState, type MenuFacts } from '../src/picture/menu.ts';
import { PICTURE_KEYS, pictureKey, type PictureKey } from '../src/shared/picture-api.ts';
import { checkMenuState, isPictureCommand, PICTURE_COMMANDS, PICTURE_MENU_KEYS, PICTURE_MENU_START, type PictureCommand, type PictureMenuState } from '../src/shared/picture-menu-api.ts';

function build(o: Partial<PictureMenuOptions> = {}) {
  const ran: string[] = [];
  const template = pictureMenuTemplate({
    state: PICTURE_MENU_START,
    mac: true,
    appName: 'TeXforge',
    run: (c) => ran.push(c),
    close: () => ran.push('close'),
    help: () => ran.push('help'),
    settings: () => ran.push('settings'),
    dev: false,
    ...o,
  });
  return { template, ran };
}

/** Every item of a template, depth first. */
function items(t: readonly MenuItemConstructorOptions[]): MenuItemConstructorOptions[] {
  return t.flatMap((x) => [x, ...(Array.isArray(x.submenu) ? items(x.submenu) : [])]);
}
const byId = (t: readonly MenuItemConstructorOptions[], id: string): MenuItemConstructorOptions | undefined => items(t).find((x) => x.id === id);

/** An Electron accelerator (`Shift+CmdOrCtrl+]`) as the input event `pictureKey` reads, on macOS. */
function inputOf(acc: string): { type: string; key: string; meta: boolean; control: boolean; alt: boolean; shift: boolean; code?: string } {
  const parts = acc.split('+');
  const key = parts.pop()!;
  const named: Record<string, string> = { Enter: 'Enter' };
  const codes: Record<string, string> = { ']': 'BracketRight', '[': 'BracketLeft' };
  return { type: 'keyDown', key: named[key] ?? key.toLowerCase(), meta: true, control: false, alt: false, shift: parts.includes('Shift'), ...(codes[key] ? { code: codes[key] } : {}) };
}

const click = (x: MenuItemConstructorOptions | undefined): void => (x?.click as unknown as () => void)();

describe('the picture window’s menu', () => {
  it('has File, Edit, Object, View, Window and Help (and the application’s menu first on macOS)', () => {
    const mac = build().template.map((m) => m.label ?? m.role);
    expect(mac).toEqual(['TeXforge', 'File', 'Edit', 'Object', 'View', 'windowMenu', 'Help']);
    const other = build({ mac: false }).template.map((m) => m.label ?? m.role);
    expect(other).toEqual(['File', 'Edit', 'Object', 'View', 'windowMenu', 'Help']);
    // off macOS: Quit in File, Settings… in Edit
    const o = build({ mac: false }).template;
    expect(items(o[0]!.submenu as MenuItemConstructorOptions[]).some((x) => x.role === 'quit')).toBe(true);
    expect(byId(o, 'picture:settings')).toBeDefined();
  });

  it('every one of the window’s keys is an item’s, shown with the accelerator pictureKey reads, not registered', () => {
    const { template } = build();
    for (const k of [...PICTURE_KEYS, 'close'] as Array<PictureKey | 'close'>) {
      const it = byId(template, menuId(k));
      expect(it, k).toBeDefined();
      expect(it!.accelerator, k).toBe(KEY_ACCELERATORS[k]);
      expect(it!.registerAccelerator, k).toBe(false);
      expect(pictureKey(inputOf(KEY_ACCELERATORS[k]), true), k).toBe(k);
    }
    // the other items' keys: the application's roles, and Select All (the page decides what it selects)
    const others = items(template).filter((x) => x.accelerator && x.registerAccelerator !== false);
    expect(others.map((x) => x.id ?? x.role).sort()).toEqual(['picture:select-all', 'picture:settings']);
    // Delete has none: ⌫ is the page's (a menu key without a modifier would take it from text fields)
    expect(byId(template, 'picture:delete')!.accelerator).toBeUndefined();
  });

  it('its items send their commands; Close, Help and Settings… are main’s', () => {
    const { template, ran } = build();
    for (const c of PICTURE_COMMANDS) {
      const it = byId(template, menuId(c));
      expect(it, c).toBeDefined();
      click(it);
    }
    expect(ran).toEqual([...PICTURE_COMMANDS]);
    ran.length = 0;
    click(byId(template, menuId('close')));
    click(byId(template, menuId('help')));
    click(byId(template, 'picture:settings'));
    expect(ran).toEqual(['close', 'help', 'settings']);
    expect(byId(template, menuId('make-style'))!.label).toBe('Make Style from Selection…');
    expect(byId(template, menuId('help'))!.label).toBe('TikZ Pictures Help');
  });

  it('each item’s enabled or checked state follows the window’s', () => {
    const off = build().template;
    for (const c of ['apply', 'revert', 'save-figure', 'undo', 'redo', 'duplicate', 'group', 'ungroup', 'forward', 'align-left', 'distribute-x', 'layer-back', 'clip-rectangle', 'clip-remove', 'make-style', 'make-repeat', 'unroll'] as PictureCommand[]) expect(byId(off, menuId(c))!.enabled, c).toBe(false);
    // what is always there: Apply and Close (it closes when there is nothing to apply), zoom
    for (const c of ['apply-close', 'zoom-in', 'zoom-out', 'zoom-fit', 'zoom-actual'] as PictureCommand[]) expect(byId(off, menuId(c))!.enabled, c).toBe(true);
    expect(byId(off, menuId('snap-grid'))!.checked).toBe(true);
    expect(byId(off, menuId('grid'))!.checked).toBe(false);
    const on: PictureMenuState = Object.fromEntries(PICTURE_MENU_KEYS.map((k) => [k, true])) as unknown as PictureMenuState;
    const t = build({ state: on }).template;
    for (const x of items(t)) if (x.id?.startsWith('picture:') && x.type !== 'checkbox' && x.enabled !== undefined) expect(x.enabled, x.id).toBe(true);
    for (const c of ['grid', 'snap-grid', 'snap-points', 'guides', 'hints', 'fold-inspector'] as PictureCommand[]) expect(byId(t, menuId(c))!.checked, c).toBe(true);
  });

  it('main takes a menu state of exactly its booleans, and commands from the list', () => {
    expect(checkMenuState(PICTURE_MENU_START)).toEqual(PICTURE_MENU_START);
    expect(checkMenuState({ ...PICTURE_MENU_START, apply: 'yes' })).toBeNull();
    expect(checkMenuState({ ...PICTURE_MENU_START, extra: true })).toBeNull();
    const { apply: _a, ...short } = PICTURE_MENU_START;
    expect(checkMenuState(short)).toBeNull();
    expect(checkMenuState(null)).toBeNull();
    expect(checkMenuState([])).toBeNull();
    for (const c of PICTURE_COMMANDS) expect(isPictureCommand(c)).toBe(true);
    for (const x of ['close', 'help', 'quit', '', 7, null, 'apply ']) expect(isPictureCommand(x)).toBe(false);
  });
});

describe('the page’s side', () => {
  const facts: MenuFacts = { dirty: false, gone: false, undo: false, redo: false, count: 0, scope: false, current: true, unclip: false, makeStyle: false, makeRepeat: false, unroll: false, grid: false, snapGrid: true, snapPoints: true, guides: true, hints: true, folded: false };
  it('the menu’s state from the window’s', () => {
    expect(menuState(facts)).toEqual({ ...PICTURE_MENU_START, figure: true });
    const s = menuState({ ...facts, dirty: true, count: 3, scope: true });
    expect([s.apply, s.revert, s.selection, s.one, s.align, s.distribute, s.scope]).toEqual([true, true, true, false, true, true, false]);
    // the picture gone: no Apply, no figure; the canvas behind the text: no Align
    const g = menuState({ ...facts, dirty: true, gone: true, count: 2, current: false });
    expect([g.apply, g.revert, g.figure, g.align]).toEqual([false, true, false, false]);
    expect(checkMenuState(s)).toEqual(s);
  });

  it('a command where the focus is: the keys as before the menu, the menu’s items on the selection', () => {
    // by key in the source pane: ⌘] ⌘[ indent, ⌘D ⌘G ⇧⌘G ⇧⌘] ⇧⌘[ leave it alone
    expect(commandAction('forward', true, 'source')).toBe('indent-more');
    expect(commandAction('backward', true, 'source')).toBe('indent-less');
    for (const c of ['duplicate', 'group', 'ungroup', 'front', 'back'] as PictureCommand[]) expect(commandAction(c, true, 'source'), c).toBeNull();
    for (const c of ['apply', 'apply-close', 'undo', 'redo', 'zoom-in', 'zoom-out', 'zoom-fit'] as PictureCommand[]) expect(commandAction(c, true, 'source'), c).toBe(c);
    // elsewhere, or from the menu: on the items
    for (const c of ['forward', 'backward', 'duplicate', 'group', 'ungroup', 'front', 'back'] as PictureCommand[]) {
      expect(commandAction(c, true, 'other'), c).toBe(c);
      expect(commandAction(c, true, 'field'), c).toBe(c);
      expect(commandAction(c, false, 'source'), c).toBe(c);
    }
    expect(commandAction('select-all', false, 'source')).toBe('source-select-all');
    expect(commandAction('select-all', false, 'field')).toBe('field-select-all');
    expect(commandAction('select-all', false, 'other')).toBe('select-all');
    expect(commandAction('delete', false, 'source')).toBe('source-delete');
    expect(commandAction('delete', false, 'field')).toBe('field-delete');
    expect(commandAction('delete', false, 'other')).toBe('delete');
  });
});
