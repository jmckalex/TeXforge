/**
 * Functions in main for the command registry's `run: 'main'` entries (shared/commands/;
 * handover/ui-insert.md "Adding a command"). The key is the command's id. Main calls them from
 * the native menu, and from a window's `commands.run(id)` (command palette, toolbar) once it has
 * checked that the id is a registry command with `run: 'main'`.
 *
 * To add yours: add an entry here (or spread a record from your own module).
 */

import { ENGINE_CHOICES } from '../shared/engine-menu.ts';
import { engineCommandId } from '../shared/commands/typeset.ts';
import { ASSIST_MAIN_COMMANDS } from './assist/commands.ts';
import type { HelpWindow } from './help.ts';
import type { PackageDocsManager } from './package-docs.ts';
import type { PaletteManager } from './palette.ts';
import type { BibPanelManager } from './bib-panel.ts';
import type { ReportWindow } from './report.ts';
import type { ProjectSettingsManager } from './project-settings-window.ts';
import type { UserSettingsStore } from './settings.ts';
import type { WindowManager, WindowRecord } from './windows.ts';

export interface MainCommandContext {
  windows: WindowManager;
  settings: UserSettingsStore;
  palette: PaletteManager;
  bibPanel: BibPanelManager;
  /** Help → TeXforge Help (help.ts). */
  help: HelpWindow;
  /** Help → Report a Problem… (report.ts). */
  report: ReportWindow;
  /** Help → Package Documentation… (package-docs.ts). */
  docs: PackageDocsManager;
  /** Project → Project Settings… (project-settings-window.ts). */
  projectSettings: ProjectSettingsManager;
}

export type MainCommandFn = (ctx: MainCommandContext, record: WindowRecord | null) => void | Promise<void>;

export const MAIN_COMMANDS: Record<string, MainCommandFn> = {
  'insert.symbols': (ctx, record) => {
    if (record) ctx.palette.toggle(record);
  },
  'insert.bibliography': (ctx, record) => {
    if (record) ctx.bibPanel.toggle(record);
  },
  'help.open': (ctx) => {
    ctx.help.open();
  },
  'help.report-problem': (ctx, record) => {
    ctx.report.open(record);
  },
  'help.package-docs': (ctx) => {
    ctx.docs.openPicker();
  },
  'project.settings': (ctx, record) => {
    if (record) ctx.projectSettings.open(record);
  },
  'view.toolbar': async (ctx) => {
    await ctx.settings.update((x) => {
      x.ui.toolbar = x.ui.toolbar === false;
    });
  },
  // Typeset → Engine: the window's document's own entry in [engines], written or taken out
  ...Object.fromEntries(
    ENGINE_CHOICES.map((e): [string, MainCommandFn] => [
      engineCommandId(e),
      async (ctx, record) => {
        if (record) await ctx.projectSettings.setDocumentEngine(record, e);
      },
    ]),
  ),
  ...ASSIST_MAIN_COMMANDS,
};
