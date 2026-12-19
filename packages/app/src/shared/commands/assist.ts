/**
 * Editing assistance (docs/09 §7 "Assistance"; handover/editor-assist.md): Tidy Table, the
 * recentre, typewriter mode and soft wrap, spell checking. The editor's functions are in
 * packages/editor/src/assist/ (`ASSIST_EDITOR_COMMANDS`), main's in main/assist/
 * (`ASSIST_MAIN_COMMANDS`).
 *
 * Ctrl-L on a Mac is the recentre, Emacs's own key, taken on purpose from the reserved sets
 * (taken.ts): CodeMirror's select line there is released while the command has it. It shows on
 * the Keyboard Shortcuts page and can be rebound; off the Mac there is no default key.
 */

import type { Command } from './types.ts';

export const ASSIST_COMMANDS: Command[] = [
  {
    id: 'edit.tidy-table',
    title: 'Tidy Table',
    run: 'editor',
    key: { mac: 'Cmd-Alt-a' },
    menu: { menu: 'Edit', after: 'rewrap-file' },
    detail: 'Line up the & and \\\\ of the table, alignment, matrix or cases at the cursor (spaces only)',
  },
  {
    id: 'edit.keep-line-break',
    title: 'Keep Line Break',
    run: 'editor',
    menu: { menu: 'Edit', after: 'rewrap-file' },
    detail: 'Keep the line break at the end of the cursor’s line when rewrapping (it is marked ↵), or let it go again',
  },
  {
    id: 'edit.recenter',
    title: 'Centre Cursor Line',
    run: 'editor',
    key: { mac: 'Ctrl-l' },
    menu: { menu: 'View', group: 'typewriter', after: 'font-smaller' },
    detail: 'Scroll the cursor’s line to the middle of the editor (as Emacs’s Ctrl-L does)',
  },
  {
    id: 'view.typewriter',
    title: 'Typewriter Mode',
    run: 'main',
    menu: { menu: 'View', group: 'typewriter', after: 'font-smaller' },
    checked: 'editor.typewriter',
    project: false,
    detail: 'Keep the cursor’s line in the middle of the editor while typing',
  },
  {
    // no default key: the usual ones are taken (⌥⌘W closes all windows on a Mac; ⌥Z types Ω)
    id: 'view.soft-wrap',
    title: 'Soft Wrap',
    run: 'main',
    menu: { menu: 'View', group: 'typewriter', after: 'font-smaller' },
    checked: 'editor.softWrap',
    project: false,
    detail: 'Show long lines wrapped at the editor’s edge; the file’s text is not changed (hard wrap is what breaks lines in the file)',
  },
  {
    id: 'spelling.toggle',
    title: 'Check Spelling While Typing',
    run: 'main',
    menu: { menu: 'Edit', submenu: 'Spelling', group: 'spelling' },
    checked: 'editor.spellcheck',
    project: false,
    detail: 'Mark misspelt words in the running text (the system’s checker; off the Mac, turning it on downloads dictionaries once)',
  },
];
