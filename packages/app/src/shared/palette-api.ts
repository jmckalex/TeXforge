/**
 * The symbol palette window's API (docs/11 §5b): `window.palette` in palette.html, from its own
 * preload (preload/palette-preload.ts). The page can only name a table entry by its id; main
 * checks the id against the table and tells the project window what to insert. It can never
 * send text.
 */

export interface PaletteState {
  /** The interface's colours now. */
  dark: boolean;
  /** Packages the project window's document loads (and implies). */
  packages: string[];
  /** Ids used last, most recent first. */
  recent: string[];
  tab: string;
  /** Whether the project window has a document to insert into. */
  canInsert: boolean;
  /** ⌘ or Ctrl, for the hint lines. */
  mac: boolean;
}

export interface PaletteApi {
  state(): Promise<PaletteState>;
  /** Insert the entry `id` at the project window's cursor. */
  insert(id: string): void;
  /** Add the `\usepackage` line the entry `id` needs to the main file. */
  addPackage(id: string): void;
  setTab(tab: string): void;
  /**
   * The search field wants the keyboard (true) or is done with it (false). The palette window
   * never takes the focus otherwise, so typing goes on in the editor after a click.
   */
  searchFocus(on: boolean): void;
  close(): void;
  onState(listener: (s: PaletteState) => void): void;
}

export const PALETTE_INVOKE = { state: 'palette:state' } as const;
export const PALETTE_SEND = {
  insert: 'palette:insert',
  addPackage: 'palette:add-package',
  setTab: 'palette:set-tab',
  searchFocus: 'palette:search-focus',
  close: 'palette:close',
} as const;
export const PALETTE_EVENT = { state: 'palette:state-changed' } as const;
export const PALETTE_PAGE = 'palette.html';
