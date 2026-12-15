/**
 * Functions in main for the command registry's `run: 'main'` entries (shared/commands/;
 * handover/ui-insert.md "Adding a command"). The key is the command's id. Main calls them from
 * the native menu, and from a window's `commands.run(id)` (command palette, toolbar) once it has
 * checked that the id is a registry command with `run: 'main'`.
 *
 * To add yours: add an entry here (or spread a record from your own module).
 */

import { ASSIST_MAIN_COMMANDS } from './assist/commands.ts';
import type { PaletteManager } from './palette.ts';
import type { UserSettingsStore } from './settings.ts';
import type { WindowManager, WindowRecord } from './windows.ts';

export interface MainCommandContext {
  windows: WindowManager;
  settings: UserSettingsStore;
  palette: PaletteManager;
}

export type MainCommandFn = (ctx: MainCommandContext, record: WindowRecord | null) => void | Promise<void>;

export const MAIN_COMMANDS: Record<string, MainCommandFn> = {
  'insert.symbols': (ctx, record) => {
    if (record) ctx.palette.toggle(record);
  },
  'view.toolbar': async (ctx) => {
    await ctx.settings.update((x) => {
      x.ui.toolbar = x.ui.toolbar === false;
    });
  },
  ...ASSIST_MAIN_COMMANDS,
};
