/**
 * Editing commands CodeMirror already has, given a menu item, a place in the command palette and a
 * key that can be changed: Go to Line… and Toggle Comment. Their functions are in
 * packages/editor/src/commands.ts (`EDITOR_COMMANDS`).
 *
 * ⌘/ is CodeMirror's own key for the comment toggle, taken on purpose (taken.ts): the editor's
 * binding is released while the command has it, so the one key runs one command. Go to Line gets
 * ⌘L, as in TeXShop, Xcode and TextMate; CodeMirror's ⌥⌘G stays as well.
 */

import type { Command } from './types.ts';

export const EDIT_COMMANDS: Command[] = [
  {
    id: 'edit.go-to-line',
    title: 'Go to Line…',
    run: 'editor',
    key: 'Mod-l',
    menu: { menu: 'Edit', after: 'find-preview' },
    detail: 'Move the cursor to a line: 120, or 120:8 for a column, +10 or -10 from here, 50% of the way down',
  },
  {
    id: 'edit.toggle-comment',
    title: 'Toggle Comment',
    run: 'editor',
    key: 'Mod-/',
    menu: { menu: 'Edit', group: 'comment', after: 'rewrap-file' },
    detail: 'Put % before the cursor’s line or every line of the selection, or take it away again',
  },
];
