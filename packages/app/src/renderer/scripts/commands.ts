/**
 * The window functions of the Scripts menu's commands (shared/commands/scripts.ts), spread into
 * `WINDOW_COMMANDS` (renderer/commands/handlers.ts). Each is a function of the window's
 * ScriptsController; without one they do nothing.
 */

import type { WindowCommandFn } from '../commands/handlers.ts';
import { currentScripts, type ScriptsController } from './controller.ts';

const withScripts =
  (f: (s: ScriptsController) => void | Promise<void>): WindowCommandFn =>
  () => {
    const s = currentScripts();
    return s ? f(s) : undefined;
  };

export const SCRIPTS_WINDOW_COMMANDS: Record<string, WindowCommandFn> = {
  'scripts.snippets-here': withScripts((s) => s.snippetsHere()),
  'scripts.why': withScripts((s) => s.why()),
  'scripts.record-macro': withScripts((s) => s.toggleRecording()),
  'scripts.replay-macro': withScripts((s) => s.replayMacro()),
  'scripts.replay-macro-times': withScripts((s) => s.replayMacroTimes()),
  'scripts.replay-macro-lines': withScripts((s) => s.replayMacroLines()),
  'scripts.save-macro': withScripts((s) => s.saveMacro()),
  'scripts.edit': withScripts((s) => s.edit()),
  'scripts.new-from-selection': withScripts((s) => s.newFromSelection()),
  'scripts.import': withScripts((s) => s.importFile()),
  'scripts.open-folder': withScripts((s) => s.openFolder()),
};
