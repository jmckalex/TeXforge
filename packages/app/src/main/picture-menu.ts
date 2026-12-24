/**
 * A picture window's own menu (docs/22 §3.1, §8 "Named styles UI and the window's menu, as
 * built"; shared/picture-menu-api.ts): File, Edit, Object, View, Window and Help, built from what
 * the window says about itself (`PictureMenuState`). On macOS it is the application menu while a
 * picture window has the focus (picture-window.ts swaps it through menu.ts); on Windows and Linux
 * it is the window's own menu bar. Each item sends its command to the window's page; Close, the
 * Help item and the application's own items (roles) main does itself.
 *
 * The window's keys (shared/picture-api.ts `pictureKey`) are the items' keys: main reads them in
 * the window's `before-input-event`, before the page, wherever the focus is in the window, and runs
 * the item's command. Those accelerators are shown here but not registered, so that one key press
 * is one command. Cut, Copy, Paste and Select All keep their own keys (Select All acts on the
 * field with the focus, else selects every item).
 *
 * Pure: the template only (tests read it without Electron).
 */

import type { MenuItemConstructorOptions } from 'electron';

import type { PictureKey } from '../shared/picture-api.ts';
import type { PictureCommand, PictureMenuState } from '../shared/picture-menu-api.ts';

/** Each of the window's keys (`pictureKey`'s) as its menu item shows it. */
export const KEY_ACCELERATORS: Readonly<Record<PictureKey | 'close', string>> = {
  apply: 'CmdOrCtrl+S',
  'apply-close': 'CmdOrCtrl+Enter',
  close: 'CmdOrCtrl+W',
  undo: 'CmdOrCtrl+Z',
  redo: 'Shift+CmdOrCtrl+Z',
  'zoom-in': 'CmdOrCtrl+=',
  'zoom-out': 'CmdOrCtrl+-',
  'zoom-fit': 'CmdOrCtrl+0',
  duplicate: 'CmdOrCtrl+D',
  group: 'CmdOrCtrl+G',
  ungroup: 'Shift+CmdOrCtrl+G',
  forward: 'CmdOrCtrl+]',
  backward: 'CmdOrCtrl+[',
  front: 'Shift+CmdOrCtrl+]',
  back: 'Shift+CmdOrCtrl+[',
};

export interface PictureMenuOptions {
  state: PictureMenuState;
  mac: boolean;
  /** The application's name (the first menu's title on macOS). */
  appName: string;
  /** An item for the page. */
  run: (command: PictureCommand) => void;
  /** File → Close. */
  close: () => void;
  /** Help → TikZ Pictures: the help's TikZ chapter. */
  help: () => void;
  /** Settings… (the Settings window), when there is one. */
  settings?: () => void;
  /** View → Toggle Developer Tools (development builds). */
  dev: boolean;
}

/** The item ids: `picture:<command>` (tests and menu.ts look them up). */
export const menuId = (c: PictureCommand | 'close' | 'help'): string => `picture:${c}`;

/** The window's menu as a template. */
export function pictureMenuTemplate(o: PictureMenuOptions): MenuItemConstructorOptions[] {
  const st = o.state;
  const item = (c: PictureCommand, label: string, enabled = true): MenuItemConstructorOptions => ({
    id: menuId(c),
    label,
    enabled,
    // the window's keys: read by main before the page (picture-window.ts), shown here only
    ...(c in KEY_ACCELERATORS ? { accelerator: KEY_ACCELERATORS[c as PictureKey], registerAccelerator: false } : {}),
    click: () => o.run(c),
  });
  const check = (c: PictureCommand, label: string, checked: boolean): MenuItemConstructorOptions => ({ id: menuId(c), label, type: 'checkbox', checked, click: () => o.run(c) });
  const sep: MenuItemConstructorOptions = { type: 'separator' };
  const template: MenuItemConstructorOptions[] = [];
  const settings: MenuItemConstructorOptions[] = o.settings ? [{ id: 'picture:settings', label: 'Settings…', accelerator: o.mac ? 'Cmd+,' : 'Ctrl+,', click: () => o.settings?.() }] : [];
  if (o.mac) {
    template.push({
      label: o.appName,
      submenu: [{ role: 'about' }, sep, ...settings, ...(settings.length ? [sep] : []), { role: 'services' }, sep, { role: 'hide' }, { role: 'hideOthers' }, { role: 'unhide' }, sep, { role: 'quit' }],
    });
  }
  template.push(
    {
      label: 'File',
      submenu: [
        item('apply', 'Apply', st.apply),
        // with nothing to apply it closes, as its key does
        item('apply-close', 'Apply and Close'),
        item('revert', 'Revert', st.revert),
        sep,
        item('save-figure', 'Save as Figure File…', st.figure),
        sep,
        { id: menuId('close'), label: 'Close', accelerator: KEY_ACCELERATORS.close, registerAccelerator: false, click: () => o.close() },
        ...(o.mac ? [] : [sep, { role: 'quit' } as const]),
      ],
    },
    {
      label: 'Edit',
      submenu: [
        item('undo', 'Undo', st.undo),
        item('redo', 'Redo', st.redo),
        sep,
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        // the selected items, or the text selected in a field (⌫ is the page's own key: no accelerator,
        // which on macOS would take ⌫ from every text field)
        { id: menuId('delete'), label: 'Delete', click: () => o.run('delete') },
        { id: menuId('select-all'), label: 'Select All', accelerator: 'CmdOrCtrl+A', click: () => o.run('select-all') },
        sep,
        item('duplicate', 'Duplicate', st.selection),
        ...(o.mac ? [] : [sep, ...settings]),
      ],
    },
    {
      label: 'Object',
      submenu: [
        item('group', 'Group', st.selection),
        item('ungroup', 'Ungroup', st.scope),
        sep,
        {
          id: 'picture:order',
          label: 'Order',
          submenu: [item('forward', 'Forward', st.one), item('backward', 'Backward', st.one), item('front', 'To Front', st.one), item('back', 'To Back', st.one)],
        },
        {
          id: 'picture:align',
          label: 'Align',
          submenu: [
            item('align-left', 'Left Edges', st.align),
            item('align-hcenter', 'Centres Across', st.align),
            item('align-right', 'Right Edges', st.align),
            sep,
            item('align-top', 'Top Edges', st.align),
            item('align-vcenter', 'Centres Down', st.align),
            item('align-bottom', 'Bottom Edges', st.align),
            sep,
            item('distribute-x', 'Distribute Across', st.distribute),
            item('distribute-y', 'Distribute Down', st.distribute),
          ],
        },
        { id: 'picture:layers', label: 'Layers', submenu: [item('layer-back', 'Send to Back Layer', st.one), item('layer-front', 'Bring to Front Layer', st.one)] },
        { id: 'picture:clip', label: 'Clip', submenu: [item('clip-rectangle', 'To a Rectangle', st.selection), item('clip-ellipse', 'To an Ellipse', st.selection), sep, item('clip-remove', 'Remove Clip', st.unclip)] },
        sep,
        item('make-style', 'Make Style from Selection…', st.makeStyle),
        sep,
        item('make-repeat', 'Make Repeat', st.makeRepeat),
        item('unroll', 'Unroll', st.unroll),
      ],
    },
    {
      label: 'View',
      submenu: [
        item('zoom-in', 'Zoom In'),
        item('zoom-out', 'Zoom Out'),
        item('zoom-fit', 'Fit the Picture'),
        item('zoom-actual', 'Actual Size'),
        sep,
        check('grid', 'Grid', st.grid),
        check('snap-grid', 'Snap to Grid', st.snapGrid),
        check('snap-points', 'Snap to Points', st.snapPoints),
        check('guides', 'Smart Guides', st.guides),
        sep,
        check('hints', 'Hints', st.hints),
        check('fold-inspector', 'Fold the Inspector', st.folded),
        sep,
        { role: 'togglefullscreen' },
        ...(o.dev ? [{ role: 'toggleDevTools' } as const] : []),
      ],
    },
    { role: 'windowMenu' },
    { role: 'help', label: 'Help', submenu: [{ id: menuId('help'), label: 'TikZ Pictures Help', click: () => o.help() }] },
  );
  return template;
}
