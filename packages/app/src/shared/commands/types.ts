/**
 * The command registry's entry (docs/11 §5a; handover/ui-insert.md "Adding a command"). One
 * entry per command; the native menus, the toolbar, the key bindings, the command palette, the
 * Keyboard Shortcuts page and the shortcut table in the docs are all made from the entries.
 *
 * Data only (main builds menus from it, so nothing here may import the editor or the DOM): what
 * a command does is a handler found by its id in the process that runs it (`run`).
 */

import type { EngineMenuChoice } from '../engine-menu.ts';
import type { KeySpec } from '../keys.ts';

export type MenuName = 'File' | 'Edit' | 'View' | 'Insert' | 'Typeset' | 'Project' | 'Scripts' | 'Help';

export interface MenuPlace {
  menu: MenuName;
  /**
   * A submenu of that menu (`'Text'` in Insert → Text), made when its first item names it; one
   * inside it as a path (`'BibTeX → New Entry'`), a section of its own where its first item comes.
   */
  submenu?: string;
  /** Items with different groups are separated by a line; groups keep the order of first use. */
  group?: string;
  /**
   * The id of an item menu.ts makes, to stand beside it rather than at the end of the menu (Find
   * in Project after Find in Preview…). Without `group` the entry joins that item's section;
   * with one it starts a section of its own just after it. Entries naming the same item keep
   * registry order.
   */
  after?: string;
}

/** The toolbar's groups, left to right (the right end holds the typeset side). */
export type ToolbarGroup = 'sectioning' | 'text' | 'math' | 'lists' | 'floats' | 'references' | 'tools' | 'typeset';

export interface ToolbarPlace {
  group: ToolbarGroup;
  /** A button with this icon (renderer/toolbar-icons.ts) … */
  icon?: string;
  /** … or a row inside that group's dropdown (the group's dropdown is made when one names it). */
  dropdown?: true;
  /** Lower comes first within the group. Default 100. */
  order?: number;
}

/**
 * A construct the source editor inserts (packages/editor/src/insert.ts). Fields are `${1}`,
 * `${1:placeholder}` and `${0}` (where the cursor ends); a tab character is one indentation
 * unit of the project's settings; `\n` starts a line at the insertion's indentation.
 */
export interface InsertSpec {
  template: string;
  /** The field the selection goes into (wrapped, not replaced). Default 1. */
  wrap?: number;
  /** On lines of its own (environments, displays): a selection covering lines is taken whole. */
  block?: true;
  /** At the start of a line (sectioning, `\item`): a line break is added before it if needed. */
  line?: true;
  /** Selected lines become one `\item` each (itemize, enumerate, description); `\item` lines go where the wrapper puts them (`itemIndent`: at the list's level, or one unit in). */
  items?: true;
  /** The document should load this package; when it does not, the app offers the line. */
  package?: string;
  /** Open completion in the first field afterwards (labels after `\ref{`, keys after `\cite{`). */
  complete?: true;
}

/** Where a command runs: see "Adding a command" in handover/ui-insert.md. */
export type Run =
  /** The generic insertion of `insert` into the source editor: no handler to write. */
  | 'insert'
  /** A function of the editor view, in `EDITOR_COMMANDS` (packages/editor/src/commands.ts). */
  | 'editor'
  /** A function of the window's renderer, in `WINDOW_COMMANDS` (renderer/commands/handlers.ts). */
  | 'window'
  /** A function in main, in `MAIN_COMMANDS` (main/commands.ts). */
  | 'main';

export interface Command {
  /** `area.name`, stable: it is the key in settings.json's `"keys"`. */
  id: string;
  /** Menu label and palette title. Ends in `…` when the command asks something first. */
  title: string;
  run: Run;
  /** For `run: 'insert'`. */
  insert?: InsertSpec;
  /** Default key (CodeMirror notation; `Mod` is ⌘ on a Mac, Ctrl elsewhere). */
  key?: KeySpec;
  menu?: MenuPlace;
  toolbar?: ToolbarPlace;
  /** Short help: the tooltip's second line and the palette's detail. */
  detail?: string;
  /**
   * `editor`: only while the source editor has the focus (a key pressed in a search field does
   * nothing). `window`: whenever the project window is in front. Default: `editor` for insert
   * and editor commands, `window` for the others.
   */
  scope?: 'editor' | 'window';
  /** Needs an open project (default true): greyed out in menus and the palette otherwise. */
  project?: boolean;
  /** Shown only when the document loads this package (`\citep` with natbib). */
  showsWith?: string;
  /** A boolean in the renderer settings (`ui.toolbar`): the menu item is a checkbox showing it. */
  checked?: string;
  /**
   * A flag of the focused window's preview, which main hears of (main/registry-menu.ts,
   * `setMenuView`): the menu item is a checkbox showing it. For state kept per project, not in
   * the settings.
   */
  checkedView?: 'horizontalLock' | 'spread' | 'firstAlone' | 'thumbnails';
  /** With `checked`: the label is the first while the setting is true, the second while false (no checkbox). */
  toggleTitles?: [string, string];
  /**
   * The command is an item menu.ts already has (its `MenuCommand` id, `'export-pdf'`): it is not
   * added to the menus again, and its key is that item's (`MENU_KEYS`), shown but not rebindable.
   * For toolbar buttons and palette rows that do what an existing menu item does.
   */
  menuItem?: string;
  /**
   * Typeset → Engine (shared/engine-menu.ts): the engine this item gives the window's document
   * (`'automatic'`: no entry of its own). The menu item is a radio item showing the document's, and
   * *Automatic*'s label says what it gives (main/registry-menu.ts `setMenuEngine`).
   */
  engine?: EngineMenuChoice;
  /** Left out of the command palette (default: listed). */
  palette?: false;
}
