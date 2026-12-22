/**
 * What the project tools use of the editor pane (packages/editor's TexEditorPane has it all):
 * the buffers' text, edits as one undo step with a user event of their own, effects for the
 * change marks, the tools' compartment, and the versions of files edited while closed.
 */

import type { EditorState, Extension, TransactionSpec } from '@codemirror/state';
import type { FileRead, TexEditorPane } from '@texforge/editor';

export interface ToolsEditor {
  readonly active: string | null;
  buffers(): Array<{ file: string; text: string; dirty: boolean; version: number }>;
  textOf(file: string): string | null;
  /** Edits of one buffer as one undo step (`userEvent`: replace.project, so the hard wrap leaves them alone). */
  replaceIn(file: string, changes: ReadonlyArray<{ from: number; to: number; insert: string }>, userEvent: string): boolean;
  /** Text into an open buffer, on screen or not: one undo step of it. False if it is not open. */
  insertInto(file: string, from: number, insert: string): boolean;
  /** Cite keys at the cursor of the file on screen (into the citation it is in, or as `\command{…}`). */
  cite(keys: readonly string[], command: string): boolean;
  /** Effects or a selection for a buffer (no changes). */
  dispatchTo(file: string, spec: TransactionSpec): boolean;
  setTools(ext: Extension): void;
  setBaseVersion(file: string, version: number): void;
  baseVersion(file: string): number;
  reload(file: FileRead): void;
  focus(): void;
  /** The file on screen's state (Rename Label or Citation Key… starts from the key there; Make Key from the entry). */
  readonly view: { readonly state: EditorState } | null;
  /** The bibliographies the project's documents name, as written (completion's index). */
  bibliographyNames(): Promise<string[]>;
}

// TexEditorPane must keep providing it
const _paneHasIt = (p: TexEditorPane): ToolsEditor => p;
void _paneHasIt;

export function toolsEditor(pane: unknown): ToolsEditor | null {
  const p = pane as Partial<ToolsEditor> | null;
  return p && typeof p.replaceIn === 'function' && typeof p.setTools === 'function' && typeof p.dispatchTo === 'function' ? (p as ToolsEditor) : null;
}
