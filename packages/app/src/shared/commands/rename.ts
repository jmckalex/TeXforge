/**
 * Edit → Rename Label or Citation Key… (docs/11 §5, "Renaming a label or a citation key"): the key
 * at the cursor renamed in every file of the project and the bibliographies the document names,
 * after a preview. Its function is in renderer/project-tools/rename-commands.ts.
 *
 * F2, as in most editors that rename what is at the cursor: free on every platform (no menu item,
 * CodeMirror binding, macOS shortcut or Emacs-style key has it; macOS's own is Ctrl-F2).
 */

import type { Command } from './types.ts';

export const RENAME_COMMANDS: Command[] = [
  {
    id: 'edit.rename-key',
    title: 'Rename Label or Citation Key…',
    run: 'window',
    key: 'F2',
    // after Find in Project, before Go to Line…
    menu: { menu: 'Edit', after: 'find-preview' },
    detail: 'Rename the label, reference or citation key at the cursor in every file of the project and in its .bib files, after a preview',
  },
];
