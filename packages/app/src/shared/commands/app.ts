/**
 * Commands of the window rather than of the text: the command palette, the Keyboard Shortcuts
 * page, the toolbar, the Log panel and moving between problems, and the toolbar's Export PDF
 * (which is the File menu's item).
 */

import type { Command } from './types.ts';

export const APP_COMMANDS: Command[] = [
  {
    id: 'app.command-palette',
    title: 'Command Palette…',
    run: 'window',
    key: 'Mod-Shift-p',
    menu: { menu: 'Help', group: 'commands' },
    project: false,
    detail: 'Every command, by name',
  },
  {
    id: 'app.keyboard-shortcuts',
    title: 'Keyboard Shortcuts',
    run: 'window',
    menu: { menu: 'Help', group: 'commands' },
    project: false,
    detail: 'Every command and its key; change a key here',
  },
  {
    id: 'view.toolbar',
    title: 'Toolbar',
    run: 'main',
    key: 'Mod-Alt-t',
    menu: { menu: 'View', after: 'toggle-sidebar' },
    checked: 'ui.toolbar',
    toggleTitles: ['Hide Toolbar', 'Show Toolbar'],
    project: false,
  },
  {
    id: 'typeset.show-log',
    title: 'Show Log',
    run: 'window',
    key: 'Mod-Alt-l',
    menu: { menu: 'Typeset', group: 'log' },
    toolbar: { group: 'typeset', icon: 'log', order: 1 },
    detail: 'The engine’s log, the bibliography and index logs, and the terminal',
  },
  {
    id: 'typeset.next-problem',
    title: 'Next Problem',
    run: 'window',
    key: "Mod-'",
    menu: { menu: 'Typeset', group: 'log' },
    detail: 'The next error or warning after the cursor',
  },
  {
    id: 'typeset.previous-problem',
    title: 'Previous Problem',
    run: 'window',
    key: "Mod-Shift-'",
    menu: { menu: 'Typeset', group: 'log' },
  },
  {
    id: 'file.close-tab',
    title: 'Close Tab',
    run: 'window',
    key: 'Mod-w',
    menu: { menu: 'File', after: 'close-window' },
    project: false,
    detail: 'Saves the file first; with one tab or none, closes the window',
  },
  {
    id: 'view.next-tab',
    title: 'Next Tab',
    run: 'window',
    key: { mac: 'Mod-Shift-]', other: 'Ctrl-PageDown' },
    menu: { menu: 'View', after: 'focus-preview', group: 'tabs' },
    detail: 'The editor’s next open file (also Ctrl+Tab)',
  },
  {
    id: 'view.previous-tab',
    title: 'Previous Tab',
    run: 'window',
    key: { mac: 'Mod-Shift-[', other: 'Ctrl-PageUp' },
    menu: { menu: 'View', after: 'focus-preview', group: 'tabs' },
    detail: 'The editor’s previous open file (also Ctrl+Shift+Tab)',
  },
  {
    id: 'file.export-pdf',
    title: 'Export PDF…',
    run: 'window',
    menuItem: 'export-pdf',
    toolbar: { group: 'typeset', icon: 'export', order: 2 },
    palette: false,
  },
];
