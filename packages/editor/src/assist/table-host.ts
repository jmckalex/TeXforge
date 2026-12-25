/**
 * What the pane gives the table features (paste-table.ts, table-edit.ts): the file on screen, the
 * main file, adding a package to it, the clipboard, the window's notices. Its own module so that
 * both can read it without importing each other.
 */

import { Facet } from '@codemirror/state';
import type { ImageNotice } from './images.ts';
import type { ClipboardData } from './table-read.ts';

export type PackageAdded = { added: string; file: string } | { loaded: true } | { error: string };

/** What the pane gives the paste handler and the commands. */
export interface TableHost {
  /** Paste converts tables by itself (`editor.pasteTables`). */
  auto(): boolean;
  /** The file on screen (only LaTeX sources get tables). */
  file(): string | null;
  /** The document's main file, when the window knows it. */
  main(): string | null;
  /** Add `\usepackage{pkg}` to the main file, another file than the one on screen: what was done. */
  addPackage?(pkg: string): Promise<PackageAdded>;
  /** The clipboard's text and HTML (main reads them), for Paste as Table and Paste and Match Style. */
  clipboard?(): Promise<ClipboardData>;
  notify(n: ImageNotice): void;
}

/**
 * The table editor in the source, on or off: Tab between a table's cells (table-edit.ts
 * `tableTabKeys`), a paste into cells (paste-table.ts) and Edit Table on a right click
 * (context-menu.ts `contextTableAt`). On in this library and its tests; the app sets it from its
 * feature switch (app shared/features.ts `TABLE_EDITOR`) before it makes its editor. Off, Tab and
 * a paste in a table do what they did before the table editor.
 */
let tableEditingOn = true;
export function setTableEditing(on: boolean): void {
  tableEditingOn = on;
}
export function tableEditing(): boolean {
  return tableEditingOn;
}

/** The host of the state's view: the pane's (assist/index.ts); none in tests. */
export const tableHost = Facet.define<() => TableHost | null, (() => TableHost | null) | null>({ combine: (v) => v[0] ?? null });
