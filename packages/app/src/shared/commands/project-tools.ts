/**
 * The project tools' commands (handover/project-tools.md): Find in Project, the preview's fit,
 * horizontal lock, spread and thumbnails, change marks from git, the word count, the Notes panel. Their functions are in
 * renderer/project-tools/commands.ts.
 *
 * Fit Width, Fit Page and Actual Size are View menu items menu.ts already has (⌘9, ⌘8, ⌘0):
 * the entries name them (`menuItem`), so the palette lists them and the keys stay the menu's.
 */

import type { Command } from './types.ts';

/**
 * Menu items whose key (⌘0, ⌘9, ⌘8) the renderer's command runner also takes, wherever the focus
 * is in the window: the editor, the preview pane (which no longer has a zoom-mode key of its
 * own), the sidebar. The key is still the menu's (`MENU_KEYS`); setting a zoom mode twice is the
 * same as once, so a native accelerator that also fires does no harm. Not for other menu items
 * (Export PDF… twice would be two dialogs).
 */
export const MENU_KEYS_IN_WINDOW: ReadonlySet<string> = new Set(['view.fit-width', 'view.fit-page', 'view.actual-size']);

export const PROJECT_TOOLS_COMMANDS: Command[] = [
  {
    id: 'find.in-project',
    title: 'Find in Project',
    run: 'window',
    key: 'Mod-Shift-f',
    menu: { menu: 'Edit', after: 'find-preview' },
    detail: 'Search every text file of the project; replace in open and closed files',
  },
  {
    id: 'view.fit-width',
    title: 'Fit Width',
    run: 'window',
    menuItem: 'zoom-fit-width',
    detail: 'The preview’s pages as wide as the pane (kept as the pane resizes)',
  },
  {
    id: 'view.fit-page',
    title: 'Fit Page',
    run: 'window',
    menuItem: 'zoom-fit-page',
    detail: 'A whole page in the preview pane',
  },
  {
    id: 'view.actual-size',
    title: 'Actual Size',
    run: 'window',
    menuItem: 'zoom-actual',
    detail: 'The preview at 100 %',
  },
  {
    id: 'view.horizontal-lock',
    title: 'Lock Horizontal Scrolling',
    run: 'window',
    menu: { menu: 'View', group: 'preview-layout', after: 'zoom-fit-page' },
    checkedView: 'horizontalLock',
    detail: 'A zoomed page wider than the preview scrolls only up and down; the toolbar’s Lock ↔',
  },
  {
    id: 'view.spread',
    title: 'Two-Page Spread',
    run: 'window',
    menu: { menu: 'View', group: 'preview-layout', after: 'zoom-fit-page' },
    checkedView: 'spread',
    detail: 'Two pages side by side in the preview',
  },
  {
    id: 'view.spread-first-alone',
    title: 'Two-Page Spread, First Page Alone',
    run: 'window',
    menu: { menu: 'View', group: 'preview-layout', after: 'zoom-fit-page' },
    checkedView: 'firstAlone',
    detail: 'The first page alone on the right, then odd pages on the right, as a printed book',
  },
  {
    id: 'view.thumbnails',
    title: 'Page Thumbnails',
    run: 'window',
    key: 'Mod-Alt-p',
    menu: { menu: 'View', group: 'preview-layout', after: 'zoom-fit-page' },
    checkedView: 'thumbnails',
    detail: 'A strip of every page beside the preview; click one to go there',
  },
  {
    id: 'view.session-inspector',
    title: 'Session Inspector',
    run: 'window',
    menu: { menu: 'View', group: 'preview-layout', after: 'zoom-fit-page' },
    detail: 'Show or hide a panel for bug reports: the pages the preview holds, their versions, and the typesetter’s messages',
  },
  {
    id: 'view.notes',
    title: 'Notes',
    run: 'window',
    key: 'Mod-Shift-d',
    menu: { menu: 'View', after: 'show-problems' },
    detail: 'The side bar’s list of TODO comments and \\todo notes in the document’s files; click one to go there',
  },
  {
    id: 'view.git-marks',
    title: 'Show Changes from Git',
    run: 'window',
    menu: { menu: 'View', group: 'git', after: 'font-smaller' },
    checked: 'ui.gitMarks',
    detail: 'Marks in the gutter for lines added, changed or deleted since the last commit',
  },
  {
    id: 'tools.word-count',
    title: 'Word Count',
    run: 'window',
    menu: { menu: 'Project', group: 'word-count' },
    detail: 'Words of the document by section, as texcount counts them',
  },
];
