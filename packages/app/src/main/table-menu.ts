/**
 * A table window's own menu (docs/25 §5; shared/table-menu-api.ts): File, Edit, Table, View,
 * Window and Help, built from what the window says about itself (`TableMenuState`). On macOS it is
 * the application menu while a table window has the focus (table-window.ts swaps it through
 * menu.ts); on Windows and Linux it is the window's own menu bar. Each item sends its command to
 * the window's page; Close, the Help item and the application's own items (roles) main does itself.
 *
 * The window's keys (shared/table-api.ts `tableKey`) are the items' keys: main reads them in the
 * window's `before-input-event`, before the page, and runs the item's command; their accelerators
 * are shown here but not registered. Cut, Copy and Paste keep their roles (the page reads the
 * clipboard events: cells as TSV and HTML).
 *
 * Pure: the template only (tests read it without Electron).
 */

import type { MenuItemConstructorOptions } from 'electron';

import type { TableKey } from '../shared/table-api.ts';
import { CONVERT_SLUGS, envOfSlug, type BorderPresetName, type TableCommand, type TableMenuState } from '../shared/table-menu-api.ts';

/** Each of the window's keys as its menu item shows it. */
export const TABLE_KEY_ACCELERATORS: Readonly<Record<TableKey | 'close', string>> = {
  apply: 'CmdOrCtrl+S',
  'apply-close': 'CmdOrCtrl+Enter',
  close: 'CmdOrCtrl+W',
  undo: 'CmdOrCtrl+Z',
  redo: 'Shift+CmdOrCtrl+Z',
  'zoom-in': 'CmdOrCtrl+=',
  'zoom-out': 'CmdOrCtrl+-',
  'zoom-fit': 'CmdOrCtrl+0',
  'fill-down': 'CmdOrCtrl+D',
  'fill-right': 'CmdOrCtrl+R',
  find: 'CmdOrCtrl+F',
  replace: 'Alt+CmdOrCtrl+F',
  'view-typeset': 'CmdOrCtrl+1',
  'view-grid': 'CmdOrCtrl+2',
  'view-source': 'CmdOrCtrl+3',
};

/** The Borders presets' words (Word's), in the menu's order. */
export const BORDER_WORDS: ReadonlyArray<readonly [BorderPresetName, string] | null> = [
  ['bottom', 'Bottom Border'],
  ['top', 'Top Border'],
  ['left', 'Left Border'],
  ['right', 'Right Border'],
  null,
  ['none', 'No Border'],
  ['all', 'All Borders'],
  ['outside', 'Outside Borders'],
  ['inside', 'Inside Borders'],
  null,
  ['inside-h', 'Inside Horizontal Border'],
  ['inside-v', 'Inside Vertical Border'],
  null,
  ['thick-box', 'Thick Box Border'],
  ['top-bottom', 'Top and Bottom Border'],
  ['top-thick-bottom', 'Top and Thick Bottom Border'],
  ['double-bottom', 'Double Bottom Border'],
];

export interface TableMenuOptions {
  state: TableMenuState;
  mac: boolean;
  appName: string;
  run: (command: TableCommand) => void;
  close: () => void;
  /** Help → Table Window Help. */
  help: () => void;
  settings?: () => void;
  dev: boolean;
}

/** The item ids: `table:<command>`. */
export const tableMenuId = (c: TableCommand | 'close' | 'help'): string => `table:${c}`;

export function tableMenuTemplate(o: TableMenuOptions): MenuItemConstructorOptions[] {
  const st = o.state;
  const item = (c: TableCommand, label: string, enabled = true): MenuItemConstructorOptions => ({
    id: tableMenuId(c),
    label,
    enabled,
    ...(c in TABLE_KEY_ACCELERATORS ? { accelerator: TABLE_KEY_ACCELERATORS[c as TableKey], registerAccelerator: false } : {}),
    click: () => o.run(c),
  });
  const check = (c: TableCommand, label: string, checked: boolean, radio = false): MenuItemConstructorOptions => ({
    id: tableMenuId(c),
    label,
    type: radio ? 'radio' : 'checkbox',
    checked,
    ...(c in TABLE_KEY_ACCELERATORS ? { accelerator: TABLE_KEY_ACCELERATORS[c as TableKey], registerAccelerator: false } : {}),
    click: () => o.run(c),
  });
  const sep: MenuItemConstructorOptions = { type: 'separator' };
  const settings: MenuItemConstructorOptions[] = o.settings ? [{ id: 'table:settings', label: 'Settings…', accelerator: o.mac ? 'Cmd+,' : 'Ctrl+,', click: () => o.settings?.() }] : [];
  const template: MenuItemConstructorOptions[] = [];
  if (o.mac) {
    template.push({
      label: o.appName,
      submenu: [{ role: 'about' }, sep, ...settings, ...(settings.length ? [sep] : []), { role: 'services' }, sep, { role: 'hide' }, { role: 'hideOthers' }, { role: 'unhide' }, sep, { role: 'quit' }],
    });
  }
  const borders: MenuItemConstructorOptions[] = BORDER_WORDS.map((w) => (w === null ? sep : item(`border-${w[0]}`, w[1], st.cells)));
  template.push(
    {
      label: 'File',
      submenu: [
        item('apply', 'Apply', st.apply),
        item('apply-close', 'Apply and Close'),
        item('revert', 'Revert', st.revert),
        sep,
        {
          id: 'table:import',
          label: 'Import',
          submenu: [item('import-delimited', 'CSV or TSV…'), item('import-xlsx', 'Excel Workbook (.xlsx)…'), item('import-markdown', 'Markdown Table…'), item('import-html', 'HTML Table…')],
        },
        { id: 'table:export', label: 'Export', submenu: [item('export-csv', 'CSV…'), item('export-tsv', 'TSV…'), item('export-markdown', 'Markdown…')] },
        sep,
        { id: tableMenuId('close'), label: 'Close', accelerator: TABLE_KEY_ACCELERATORS.close, registerAccelerator: false, click: () => o.close() },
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
        // the cells' text (⌫ is the page's own key: no accelerator here)
        { id: tableMenuId('delete'), label: 'Clear Cells', enabled: st.cells, click: () => o.run('delete') },
        { id: tableMenuId('select-all'), label: 'Select All', accelerator: 'CmdOrCtrl+A', click: () => o.run('select-all') },
        sep,
        item('fill-down', 'Fill Down', st.cells),
        item('fill-right', 'Fill Right', st.cells),
        item('fill-series', 'Fill Series', st.cells),
        sep,
        item('find', 'Find…'),
        item('replace', 'Find and Replace…'),
        ...(o.mac ? [] : [sep, ...settings]),
      ],
    },
    {
      label: 'Table',
      submenu: [
        item('insert-row-above', 'Insert Row Above', st.structure),
        item('insert-row-below', 'Insert Row Below', st.structure),
        item('insert-column-left', 'Insert Column Left', st.structure),
        item('insert-column-right', 'Insert Column Right', st.structure),
        sep,
        item('delete-rows', 'Delete Rows', st.structure && st.cells),
        item('delete-columns', 'Delete Columns', st.structure && st.cells),
        sep,
        item('merge', 'Merge Cells', st.merge),
        item('split', 'Split Cell', st.split),
        sep,
        {
          id: 'table:format',
          label: 'Format',
          submenu: [
            check('bold', 'Bold', st.bold),
            check('italic', 'Italic', st.italic),
            check('smallcaps', 'Small Capitals', st.smallcaps),
            sep,
            check('turn', 'Turn Text Upward', st.turned),
            sep,
            item('cell-colour', 'Cell Colour…', st.cells),
          ],
        },
        item('caption', 'Caption and Label…', st.float),
        item('add-note', 'Add Note…', st.notes && st.cells),
        check('stripes', 'Stripe Rows', st.stripes),
        ...(st.long ? [check('repeat-head', 'Repeat Header on Each Page', st.head)] : []),
        sep,
        { id: 'table:align', label: 'Align', submenu: [item('align-left', 'Left', st.cells), item('align-center', 'Centre', st.cells), item('align-right', 'Right', st.cells)] },
        { id: 'table:borders', label: 'Borders', submenu: [...borders, sep, check('border-painter', 'Border Painter', st.painter)] },
        sep,
        item('sort', 'Sort…', st.structure),
        item('sort-ascending', 'Sort Ascending', st.structure && st.cells),
        item('sort-descending', 'Sort Descending', st.structure && st.cells),
        item('transpose', 'Transpose', st.structure),
        sep,
        item('publication', 'Make It Publication Quality', st.structure),
        sep,
        // stage 7: the table's layout (the toolbar's Layout popup says why an item is off)
        item('fit', 'Fit to Line…', st.structure),
        item('unfit', 'Unfit', st.fitted),
        check('landscape', 'Landscape', st.landscape),
        item('split-table', 'Split Table…', st.structure && !st.two),
        item('join-tables', 'Join Tables', st.two),
        {
          id: 'table:convert',
          label: 'Convert To',
          submenu: CONVERT_SLUGS.map((x) => item(`convert-${x}`, envOfSlug(x), st[`convert-${x}`])),
        },
      ],
    },
    {
      label: 'View',
      submenu: [
        check('view-typeset', 'Typeset', st.typeset, true),
        check('view-grid', 'Source Grid', st.grid, true),
        check('view-source', 'Source', st.source, true),
        sep,
        item('zoom-in', 'Zoom In'),
        item('zoom-out', 'Zoom Out'),
        item('zoom-fit', 'Fit the Table'),
        item('zoom-actual', 'Actual Size'),
        sep,
        check('inspector', 'Inspector', st.inspector),
        sep,
        { role: 'togglefullscreen' },
        ...(o.dev ? [{ role: 'toggleDevTools' } as const] : []),
      ],
    },
    { role: 'windowMenu' },
    { role: 'help', label: 'Help', submenu: [{ id: tableMenuId('help'), label: 'Table Window Help', click: () => o.help() }] },
  );
  return template;
}
