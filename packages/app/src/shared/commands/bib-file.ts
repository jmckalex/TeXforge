/**
 * Editing a `.bib` file (docs/09 §7, "Bibliography files"; editor bib/editor.ts). Folding: every
 * entry as one line (key, authors, year, title), and back. In the View menu, a section of their
 * own; no keys of their own (CodeMirror's fold keys work too: Ctrl-Alt-[ and Ctrl-Alt-]).
 *
 * Writing entries (editor bib/write.ts): New Entry (a submenu of the common types, then Other
 * Type…), Make Key, Tidy Entry, Tidy File and Sort Entries, in Edit → BibTeX; no keys of their
 * own. Each works in a `.bib` file and says so elsewhere. Make Key runs in the window
 * (renderer/project-tools/make-key.ts): a cited key goes through Rename.
 */

import { NEW_ENTRY_TYPES } from '@texforge/editor/bibfile';
import type { Command } from './types.ts';

/** Edit → BibTeX → New Entry: one item per common type (the editor's `NEW_ENTRY_TYPES`), titled as the file writes it. */
const NEW_ENTRY: Command[] = [
  ...NEW_ENTRY_TYPES.map(
    (t): Command => ({
      id: `bib.new-entry.${t}`,
      title: `@${t}`,
      run: 'editor',
      menu: { menu: 'Edit', submenu: 'BibTeX → New Entry', group: 'bib-new-types' },
      detail: `In a .bib file, a new @${t} entry after the one at the cursor: its key and required fields to fill in, Tab to each`,
    }),
  ),
  {
    id: 'bib.new-entry.other',
    title: 'Other Type…',
    run: 'editor',
    menu: { menu: 'Edit', submenu: 'BibTeX → New Entry', group: 'bib-new-other' },
    detail: 'In a .bib file, @ after the entry at the cursor, with every entry type offered',
  },
];

export const BIB_FILE_COMMANDS: Command[] = [
  {
    id: 'view.fold-entries',
    title: 'Fold All Entries',
    run: 'editor',
    menu: { menu: 'View', group: 'bib-folding', after: 'font-smaller' },
    detail: 'In a .bib file, show every entry as one line: its key, authors, year and title (click one to open it)',
  },
  {
    id: 'view.unfold-entries',
    title: 'Unfold All Entries',
    run: 'editor',
    menu: { menu: 'View', group: 'bib-folding', after: 'font-smaller' },
    detail: 'Open every folded entry of the .bib file again',
  },
  ...NEW_ENTRY,
  {
    id: 'bib.make-key',
    title: 'Make Key',
    run: 'window',
    menu: { menu: 'Edit', submenu: 'BibTeX', group: 'bib-entry' },
    detail: 'In a .bib file, give the entry at the cursor a key made from it (nash1950equilibrium); a key cited in the project is changed through Rename',
  },
  {
    id: 'bib.tidy-entry',
    title: 'Tidy Entry',
    run: 'editor',
    menu: { menu: 'Edit', submenu: 'BibTeX', group: 'bib-entry' },
    detail: 'In a .bib file, write the entry at the cursor again in the file’s layout and field order; values and comments are kept',
  },
  {
    id: 'bib.tidy-file',
    title: 'Tidy File',
    run: 'editor',
    menu: { menu: 'Edit', submenu: 'BibTeX', group: 'bib-entry' },
    detail: 'In a .bib file, write every entry again in the file’s layout and field order; values and comments are kept',
  },
  {
    id: 'bib.sort-key',
    title: 'Sort Entries by Key',
    run: 'editor',
    menu: { menu: 'Edit', submenu: 'BibTeX', group: 'bib-sort' },
    detail: 'In a .bib file, put the entries in order of their keys; @string and @preamble stay first, comments go with their entries',
  },
  {
    id: 'bib.sort-author',
    title: 'Sort Entries by Author and Year',
    run: 'editor',
    menu: { menu: 'Edit', submenu: 'BibTeX', group: 'bib-sort' },
    detail: 'In a .bib file, put the entries in order of first author, then year',
  },
  {
    id: 'bib.sort-year',
    title: 'Sort Entries by Year and Author',
    run: 'editor',
    menu: { menu: 'Edit', submenu: 'BibTeX', group: 'bib-sort' },
    detail: 'In a .bib file, put the entries in order of year, then first author',
  },
];
