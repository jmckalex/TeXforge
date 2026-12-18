/**
 * The Scripts menu's own commands (docs/18 §7): snippets at the cursor, why one did not expand,
 * keyboard macros, the Snippets page, importing. Their functions are in
 * renderer/scripts/commands.ts. The commands that snippet files define are not here: the window
 * adds them to its runner and tells main for the menu (shared/scripts-api.ts).
 */

import type { Command } from './types.ts';

const scripts = (group: string) => ({ menu: 'Scripts' as const, group });

export const SCRIPTS_COMMANDS: Command[] = [
  {
    id: 'scripts.snippets-here',
    title: 'Snippets Here…',
    run: 'window',
    scope: 'editor',
    key: 'Mod-Alt-j',
    menu: scripts('snippets'),
    detail: 'The snippets that can expand at the cursor, with what each gives',
  },
  {
    id: 'scripts.why',
    title: 'Why Didn’t It Expand?',
    run: 'window',
    scope: 'editor',
    menu: scripts('snippets'),
    detail: 'Each snippet whose trigger is before the cursor, with what it needs here and what was found',
  },
  {
    id: 'scripts.record-macro',
    title: 'Start Recording Macro',
    run: 'window',
    scope: 'window',
    key: 'Mod-Alt-r',
    menu: scripts('macro'),
    detail: 'Record what is typed in the editor, to replay it; the same key stops',
  },
  {
    id: 'scripts.replay-macro',
    title: 'Replay Macro',
    run: 'window',
    scope: 'editor',
    key: 'Mod-Alt-y',
    menu: scripts('macro'),
    detail: 'Do again what was recorded, as one step to undo',
  },
  {
    id: 'scripts.replay-macro-times',
    title: 'Replay Macro Several Times…',
    run: 'window',
    scope: 'editor',
    menu: scripts('macro'),
  },
  {
    id: 'scripts.replay-macro-lines',
    title: 'Replay Macro on Each Selected Line',
    run: 'window',
    scope: 'editor',
    menu: scripts('macro'),
    detail: 'With the cursor at the start of each line of the selection',
  },
  {
    id: 'scripts.save-macro',
    title: 'Save Macro as Command…',
    run: 'window',
    menu: scripts('macro'),
    detail: 'A command in your snippet file that does what was recorded; edit it there',
  },
  {
    id: 'scripts.edit',
    title: 'Edit Snippets…',
    run: 'window',
    project: false,
    menu: scripts('files'),
    detail: 'Your snippet files and the project’s, with their problems, a place to try a trigger, and every snippet in use',
  },
  {
    id: 'scripts.new-from-selection',
    title: 'New Snippet from Selection…',
    run: 'window',
    scope: 'editor',
    menu: scripts('files'),
    detail: 'The selected LaTeX as a snippet, with fields where text repeats',
  },
  {
    id: 'scripts.import',
    title: 'Import Snippets…',
    run: 'window',
    project: false,
    menu: scripts('files'),
    detail: 'Snippets of VS Code (JSON), UltiSnips or HyperSnips, into a snippet file of yours',
  },
  {
    id: 'scripts.open-folder',
    title: 'Open Snippets Folder',
    run: 'window',
    project: false,
    menu: scripts('files'),
  },
];
