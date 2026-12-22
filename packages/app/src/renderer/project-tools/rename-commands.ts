/**
 * The window function of Edit → Rename Label or Citation Key… (shared/commands/rename.ts), spread
 * into `WINDOW_COMMANDS` (renderer/commands/handlers.ts).
 */

import type { WindowCommandFn } from '../commands/handlers.ts';
import { currentProjectTools } from './controller.ts';
import { makeBibKey } from './make-key.ts';

export const renameKey: WindowCommandFn = (c) => currentProjectTools()?.rename.start((text) => c.ui.notice(text));

export const RENAME_WINDOW_COMMANDS: Record<string, WindowCommandFn> = {
  'edit.rename-key': renameKey,
  // Edit → BibTeX → Make Key: a cited key goes through the Rename dialog (make-key.ts)
  'bib.make-key': makeBibKey,
};
