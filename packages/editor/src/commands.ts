/**
 * Functions of the editor view for the app's command registry (`run: 'editor'` entries in
 * packages/app/src/shared/commands/; handover/ui-insert.md "Adding a command"). The key is
 * the command's id; the function is a CodeMirror command (true when it did something).
 *
 * To add yours: export a record like this one from your own module and spread it in below.
 */

import type { EditorView } from '@codemirror/view';
import { closeEnvironment } from './insert.ts';
import { ASSIST_EDITOR_COMMANDS } from './assist/index.ts';

export type EditorCommandFn = (view: EditorView) => boolean;

export const EDITOR_COMMANDS: Record<string, EditorCommandFn> = {
  'insert.close-environment': closeEnvironment,
  ...ASSIST_EDITOR_COMMANDS,
};
