/**
 * The window's API for the command registry and what hangs off it (docs/11 §5a, §11): running
 * a command that lives in main, the native menu's items for the command palette, file pickers
 * for Insert, Save Log As…, the document facts main needs for its menus and the symbol palette.
 * `window.texforge.commands` (preload.ts); main's side is main/commands-ipc.ts (`sessionFacts`:
 * main/report.ts).
 */

import type { DocEngine } from './engine-menu.ts';
import type { SessionFacts } from './report.ts';

/** A native menu item, for the command palette. `ref` finds it again (indices from the menu bar). */
export interface MenuItemInfo {
  ref: number[];
  path: string[];
  label: string;
  /** The key, for people (⌘S). */
  key: string;
  enabled: boolean;
}

/** What the window's document is, as far as menus and the symbol palette need it. */
export interface DocFacts {
  /** Packages the main file loads (and those they imply). */
  packages: string[];
}

export type PickPurpose = 'graphics' | 'input' | 'include' | 'code';

export interface CommandsApi {
  /** Run a registry command whose `run` is `'main'` (any other id is refused). */
  run(id: string): Promise<boolean>;
  /** The native menu's items (not the registry's own), for the command palette. */
  menuItems(): Promise<MenuItemInfo[]>;
  /** Choose a native menu item as if clicked; refused unless `label` is still the item's. */
  runMenuItem(ref: number[], label: string): Promise<boolean>;
  /** Choose the menu.ts item with this id as if clicked (`'export-pdf'`); false if none or disabled. */
  menuCommand(id: string): Promise<boolean>;
  /** The open dialog for Insert → Figure, Graphics, \input, \include: an absolute path, or null. */
  pickFile(purpose: PickPurpose): Promise<string | null>;
  /** Save Log As…: asks where, then writes `text` there. False if cancelled or failed. */
  saveLog(suggestedName: string, text: string): Promise<boolean>;
  /** Tell main what the document loads (the Insert menu's \citep, the symbol palette's notes). */
  docFacts(facts: DocFacts): void;
  /** Tell main the document typeset and its engine, as the status bar shows them (Typeset → Engine); null: none. */
  docEngine(engine: DocEngine | null): void;
  /** Answer main's `session-facts-wanted` (Help → Report a Problem…; shared/report.ts `SessionFacts`). */
  sessionFacts(nonce: string, facts: SessionFacts | null): void;
}

export const COMMANDS_INVOKE = {
  run: 'commands:run',
  menuItems: 'commands:menu-items',
  runMenuItem: 'commands:run-menu-item',
  menuCommand: 'commands:menu-command',
  pickFile: 'commands:pick-file',
  saveLog: 'commands:save-log',
} as const;

export const COMMANDS_SEND = {
  docFacts: 'commands:doc-facts',
  docEngine: 'commands:doc-engine',
  sessionFacts: 'commands:session-facts',
} as const;

/** The largest log text Save Log As… writes (a cut log is under 1 MiB; four logs together, with room). */
export const SAVE_LOG_MAX = 8 * 1024 * 1024;
