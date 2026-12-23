/**
 * Edit → Table (docs/25 §4.1, stage 2): commands on the table at the cursor, each one step of
 * Undo, written in the table's own manner (packages/tables; editor assist/table-edit.ts). Tab and
 * ⇧Tab between cells are the editor's own keys inside a table, not entries here: a menu
 * accelerator would take Tab from every other place.
 *
 * Keys: only the moves have one (⌃⌘ and an arrow, on the Mac: free of macOS's, CodeMirror's and
 * Emacs's), like a line moved with ⌥↑.
 */

import type { Command } from './types.ts';

const at = (group: string) => ({ menu: 'Edit' as const, submenu: 'Table', group });

const editor = (id: string, title: string, group: string, detail: string, key?: Command['key']): Command => ({
  id: `table.${id}`,
  title,
  run: 'editor',
  menu: at(group),
  detail,
  ...(key ? { key } : {}),
});

/** Tidy Table (editor assist/tidy-table.ts): in Edit → Table, or in the Edit menu while the table editor is off (assist.ts). */
export const TIDY_TABLE: Command = {
  id: 'edit.tidy-table',
  title: 'Tidy Table',
  run: 'editor',
  key: { mac: 'Cmd-Alt-a' },
  detail: 'Line up the & and \\\\ of the table, alignment, matrix or cases at the cursor (spaces only)',
};

/** Edit → Table, in the registry only while the table editor is on (shared/features.ts, commands/index.ts). */
export const TABLE_COMMANDS: Command[] = [
  {
    // the table window (docs/25 §5; renderer/table-links.ts, main/table-window.ts); ⌥⌘T is View → Toolbar
    id: 'table.edit-window',
    title: 'Edit Table',
    run: 'window',
    key: 'Mod-Shift-Alt-t',
    menu: at('window'),
    detail: 'The table around the cursor in a window of its own: typeset as in the paper, edited cell by cell like a spreadsheet',
  },
  editor('insert-row-above', 'Insert Row Above', 'rows', 'A row above the cursor’s, in the table’s manner'),
  editor('insert-row-below', 'Insert Row Below', 'rows', 'A row below the cursor’s, in the table’s manner'),
  editor('delete-row', 'Delete Row', 'rows', 'Take out the cursor’s row (a rule under it stays)'),
  editor('move-row-up', 'Move Row Up', 'rows', 'Swap the cursor’s row with the one above (rules stay where they are)', { mac: 'Ctrl-Cmd-ArrowUp' }),
  editor('move-row-down', 'Move Row Down', 'rows', 'Swap the cursor’s row with the one below', { mac: 'Ctrl-Cmd-ArrowDown' }),
  editor('insert-column-left', 'Insert Column Left', 'columns', 'A column left of the cursor’s, in every row and in the column spec'),
  editor('insert-column-right', 'Insert Column Right', 'columns', 'A column right of the cursor’s, in every row and in the column spec'),
  editor('delete-column', 'Delete Column', 'columns', 'Take out the cursor’s column, from every row and from the column spec'),
  editor('move-column-left', 'Move Column Left', 'columns', 'Swap the cursor’s column with the one on its left, spec and rule ranges too', { mac: 'Ctrl-Cmd-ArrowLeft' }),
  editor('move-column-right', 'Move Column Right', 'columns', 'Swap the cursor’s column with the one on its right', { mac: 'Ctrl-Cmd-ArrowRight' }),
  editor('align-left', 'Align Column Left', 'align', 'The cursor’s column left-aligned: l, or a ragged-right paragraph column'),
  editor('align-center', 'Center Column', 'align', 'The cursor’s column centred: c, or a centred paragraph column'),
  editor('align-right', 'Align Column Right', 'align', 'The cursor’s column right-aligned: r, or a ragged-left paragraph column'),
  {
    id: 'table.align-paragraph',
    title: 'Paragraph Column…',
    run: 'window',
    menu: at('align'),
    detail: 'The cursor’s column as p{width}: its cells wrap at the width you give',
  },
  editor('merge-right', 'Merge Cell Right', 'cells', 'The cursor’s cell and the next one as one \\multicolumn'),
  editor('merge-down', 'Merge Cell Down', 'cells', 'The cursor’s cell and the one below as one \\multirow (the multirow package)'),
  editor('split-cell', 'Split Cell', 'cells', 'A merged cell back into its cells, its text in the first'),
  editor('sort-ascending', 'Sort Rows Ascending', 'sort', 'The rows in order of the cursor’s column: numbers as numbers, text in the document’s language; the header and the rules stay'),
  editor('sort-descending', 'Sort Rows Descending', 'sort', 'The rows in reverse order of the cursor’s column'),
  editor('transpose', 'Transpose', 'sort', 'Rows become columns and columns rows'),
  editor('publication', 'Make It Publication Quality', 'style', 'booktabs’ rules for \\hline and \\cline, no vertical rules, \\usepackage{booktabs} added'),
  { ...TIDY_TABLE, menu: at('style') },
];
