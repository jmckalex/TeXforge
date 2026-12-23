/**
 * Editing commands of the editor, given a menu item, a place in the command palette and a key
 * that can be changed: Go to Line…, Re-indent Lines and Toggle Comment. Their functions are in
 * packages/editor/src/commands.ts (`EDITOR_COMMANDS`). Edit Picture is the window's
 * (renderer/commands/handlers.ts).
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
    // Tab does this too (editor.tabReindents); no key of its own: a menu accelerator of Tab would
    // take Tab from fields, snippets and the Vim emulation
    id: 'edit.reindent-lines',
    title: 'Re-indent Lines',
    run: 'editor',
    menu: { menu: 'Edit', after: 'rewrap-file' },
    detail: 'Give the cursor’s line, or every line of the selection, the indentation hard wrap gives it, as AUCTeX’s Tab does',
  },
  {
    // Emacs's unfill; no default key. The whole file: Select All first (or, switching to soft
    // wrap, the notice's Unwrap button)
    id: 'edit.unwrap-paragraphs',
    title: 'Unwrap Paragraphs',
    run: 'editor',
    menu: { menu: 'Edit', after: 'rewrap-file' },
    detail: 'Join the lines of the paragraph at the cursor, or of each paragraph in the selection, into one line; breaks after a comment or \\\\, kept breaks, items and environments stay',
  },
  {
    id: 'edit.toggle-comment',
    title: 'Toggle Comment',
    run: 'editor',
    key: 'Mod-/',
    menu: { menu: 'Edit', group: 'comment', after: 'rewrap-file' },
    detail: 'Put % before the cursor’s line or every line of the selection, or take it away again',
  },
  {
    // the picture editor (docs/22 §3.1; renderer/picture-links.ts, main/picture-window.ts)
    id: 'edit.picture',
    title: 'Edit Picture',
    run: 'window',
    // ⌥⌘K is the snippets' Wrap Selection in a Command…
    key: 'Mod-Alt-o',
    menu: { menu: 'Edit', group: 'picture', after: 'rewrap-file' },
    detail: 'The TikZ picture around the cursor in a window of its own: typeset as in the paper, beside its source',
  },
];
