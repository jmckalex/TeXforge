/**
 * Editing assistance (docs/09 §7 "Assistance"; handover/editor-assist.md): the
 * recentre, typewriter mode, spell checking, tables from a spreadsheet (Paste as Table, Paste and
 * Match Style, Insert → Figures and Tables → Table from Clipboard) and formatted text as LaTeX
 * (Paste as LaTeX). The editor's functions are in
 * packages/editor/src/assist/ (`ASSIST_EDITOR_COMMANDS`), main's in main/assist/
 * (`ASSIST_MAIN_COMMANDS`).
 *
 * Ctrl-L on a Mac is the recentre, Emacs's own key, taken on purpose from the reserved sets
 * (taken.ts): CodeMirror's select line there is released while the command has it. It shows on
 * the Keyboard Shortcuts page and can be rebound; off the Mac there is no default key.
 *
 * Paste and Match Style has ⌥⇧⌘V, the Mac's own key for it, and Ctrl+Shift+V elsewhere, the
 * browsers' key for pasting text alone. The paste commands stand after Edit → Paste; main reads
 * the clipboard for them (an ordinary paste's event carries it to the editor itself). Paste as
 * LaTeX has no key: an ordinary paste converts formatted text by itself.
 */

import { TABLE_EDITOR } from '../features.ts';
import { TIDY_TABLE } from './table.ts';
import type { Command } from './types.ts';

export const ASSIST_COMMANDS: Command[] = [
  {
    id: 'edit.paste-plain',
    title: 'Paste and Match Style',
    run: 'editor',
    key: { mac: 'Alt-Shift-Cmd-v', other: 'Ctrl-Shift-v' },
    menu: { menu: 'Edit', after: 'paste' },
    detail: 'Paste the clipboard’s text as it is: cells from a spreadsheet stay text, never a table, and formatted text loses its formatting',
  },
  {
    id: 'edit.paste-table',
    title: 'Paste as Table',
    run: 'editor',
    menu: { menu: 'Edit', after: 'paste' },
    detail: 'Paste cells from a spreadsheet, or tab- or comma-separated text, as a booktabs table (inside a tabular, as its rows)',
  },
  {
    id: 'edit.paste-latex',
    title: 'Paste as LaTeX',
    run: 'editor',
    menu: { menu: 'Edit', after: 'paste' },
    detail: 'Paste text from Word, Google Docs, Pages or a web page as LaTeX: emphasis, footnotes, lists, links, quotes and dashes, special characters escaped',
  },
  {
    // Paste as Table again, where tables are inserted; the palette lists it once, as Paste as Table
    id: 'insert.table-from-clipboard',
    title: 'Table from Clipboard',
    run: 'editor',
    menu: { menu: 'Insert', submenu: 'Figures and Tables', group: 'tables' },
    palette: false,
    detail: 'The clipboard’s cells, or its tab- or comma-separated text, as a booktabs table (Edit → Paste as Table)',
  },
  // Tidy Table: in Edit → Table (table.ts), or here, after Rewrap File, while the table editor is off
  ...(TABLE_EDITOR ? [] : [{ ...TIDY_TABLE, menu: { menu: 'Edit' as const, after: 'rewrap-file' } }]),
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
    id: 'view.wrap-to-window',
    title: 'Wrap to Window Width',
    run: 'main',
    key: 'Alt-z',
    menu: { menu: 'View', group: 'typewriter', after: 'font-smaller' },
    checked: 'editor.wrapToWindow',
    project: false,
    detail: 'Break soft-wrapped rows at the editor’s edge, not at the fill column, and hide the ruler',
  },
  {
    id: 'view.fit-editor',
    title: 'Fit Editor to Fill Column',
    run: 'window',
    menu: { menu: 'View', group: 'typewriter', after: 'font-smaller' },
    project: false,
    detail: 'Move the divider so that the fill column stands at the editor’s right edge',
  },
  {
    id: 'view.scale-text',
    title: 'Scale Text to Editor Width',
    run: 'main',
    menu: { menu: 'View', group: 'typewriter', after: 'font-smaller' },
    checked: 'editor.scaleText',
    project: false,
    detail: 'Let the size of the text follow the editor’s width, with the fill column at its edge',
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
    id: 'spelling.toggle',
    title: 'Check Spelling While Typing',
    run: 'main',
    menu: { menu: 'Edit', submenu: 'Spelling', group: 'spelling' },
    checked: 'editor.spellcheck',
    project: false,
    detail: 'Mark misspelt words in the running text (the system’s checker; off the Mac, turning it on downloads dictionaries once)',
  },
];
