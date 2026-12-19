/**
 * What `tf.run(commandId)` may run (docs/18 §8): an allow list, not a deny list. Only commands
 * that act on the editor, the view or the typesetting of the open project are on it. Never one
 * that changes a right (the programs grant, shell escape, a project's grants, trusting a
 * project), writes outside the buffers (Save, Export PDF…, Save As, Find in Project's replace in
 * closed files), publishes, opens a link or runs a program. A command added to the app is not on
 * the list until someone adds it here, with that rule in mind; test/scripts-allowed.test.ts
 * checks the list against the rule.
 *
 * Registry commands by id; the native menu's own items (menu.ts) as `menu:<id>`; the commands of
 * snippet files (`script.user.…`, `script.project.…`, `script.builtin.…`) run in the same
 * sandbox and are allowed.
 */

import { INSERT_COMMANDS } from './insert.ts';

/** Registry commands that only change the buffer on screen, move in it, or show something. */
const REGISTRY: readonly string[] = [
  // the editor
  'edit.tidy-table',
  'edit.keep-line-break',
  'edit.reindent-lines',
  'edit.unwrap-paragraphs',
  'edit.recenter',
  'edit.go-to-line',
  'edit.toggle-comment',
  // the window's view of the project
  'typeset.show-log',
  'typeset.next-problem',
  'typeset.previous-problem',
  'view.next-tab',
  'view.previous-tab',
  'view.fit-width',
  'view.fit-page',
  'view.actual-size',
  'view.horizontal-lock',
  'view.spread',
  'view.spread-first-alone',
  'view.thumbnails',
  'view.session-inspector',
  'tools.word-count',
  'scripts.snippets-here',
  'scripts.why',
  // Insert's dialogs only insert text (a path chosen in the open dialog is text in the buffer)
  'insert.environment',
  'insert.figure',
  'insert.graphics',
  'insert.table',
  'insert.tabular',
  'insert.input',
  'insert.include',
];

/** Items of the native menu (menu.ts `MenuCommand`) a script may choose. */
const MENU: readonly string[] = [
  'rewrap-paragraph',
  'rewrap-file',
  'typeset-from-scratch',
  'forward-search',
  'toggle-follow',
  'zoom-in',
  'zoom-out',
  'zoom-actual',
  'zoom-fit-width',
  'zoom-fit-page',
  'find-editor',
  'focus-editor',
  'focus-preview',
  'toggle-sidebar',
  'show-files',
  'show-outline',
  'show-problems',
];

/** The allow list: registry ids, and `menu:` ids. */
export const SCRIPT_COMMANDS: ReadonlySet<string> = new Set([
  ...REGISTRY,
  // Insert's plain templates: text into the buffer, nothing else
  ...INSERT_COMMANDS.filter((c) => c.run === 'insert').map((c) => c.id),
  ...MENU.map((m) => `menu:${m}`),
]);

/** A command of a snippet file (it runs in the same sandbox, under the same rules): `script.user.…` (library.ts). */
const SCRIPT_COMMAND_ID = /^script\.(user|project|builtin)\.[\w.-]{1,100}$/;

/** May a script run this command? */
export function scriptMayRun(id: string): boolean {
  return SCRIPT_COMMANDS.has(id) || SCRIPT_COMMAND_ID.test(id);
}
