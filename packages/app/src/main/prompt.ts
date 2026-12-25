/**
 * Every question main asks the user, and every file dialog, goes through here.
 *
 * With a window on screen they are native dialogs. Headless (TEXFORGE_HEADLESS=1, the tests) no
 * dialog is ever shown, not even one attached to a hidden window: a question is answered by the
 * test seam if a test has installed one, otherwise by its cancel button; a file dialog by the
 * path seam, otherwise it is cancelled. The seams are plain functions on the main process's
 * global object, set by a test through Playwright's `app.evaluate`; the renderer cannot reach
 * them (it has no access to main's globals, only to the IPC handlers in ipc.ts).
 */

import { dialog, type BrowserWindow, type OpenDialogOptions, type SaveDialogOptions } from 'electron';

export type PromptPurpose = 'close' | 'message' | 'link' | 'trust-programs' | 'trust-outside' | 'update' | 'trash' | 'rename-outside' | 'picture-close' | 'table-close' | 'assistant' | 'ai-remove';

export interface PromptOptions {
  type: 'none' | 'info' | 'error' | 'question' | 'warning';
  message: string;
  detail?: string;
  buttons: string[];
  defaultId: number;
  cancelId: number;
}

/** The test seam for questions: returns the index of the button "pressed". */
export type PromptSeam = (purpose: PromptPurpose, options: PromptOptions) => number | Promise<number>;
/** The test seam for file dialogs: returns the chosen path, or null for cancel. */
export type PathSeam = (purpose: 'open-folder' | 'open-file' | 'new-file' | 'save-as' | 'export' | 'insert-file' | 'save-log' | 'import-snippets' | 'extract-bib' | 'import-table' | 'export-table', options: OpenDialogOptions | SaveDialogOptions) => string | null | Promise<string | null>;

interface Seams {
  texforgePromptSeam?: PromptSeam;
  texforgePathSeam?: PathSeam;
}

/** Ask a question; the index of the button chosen. */
export async function ask(headless: boolean, purpose: PromptPurpose, win: BrowserWindow | null, options: PromptOptions): Promise<number> {
  if (headless) {
    const seam = (globalThis as Seams).texforgePromptSeam;
    if (!seam) return options.cancelId;
    const answer = await seam(purpose, options);
    return Number.isInteger(answer) && answer >= 0 && answer < options.buttons.length ? answer : options.cancelId;
  }
  const { response } = win && !win.isDestroyed() ? await dialog.showMessageBox(win, options) : await dialog.showMessageBox(options);
  return response;
}

/** An open dialog for one file or folder; its path, or null. */
export async function pickOpen(headless: boolean, purpose: 'open-folder' | 'open-file' | 'insert-file' | 'import-snippets' | 'import-table', win: BrowserWindow | null, options: OpenDialogOptions): Promise<string | null> {
  if (headless) return (await (globalThis as Seams).texforgePathSeam?.(purpose, options)) ?? null;
  const result = win && !win.isDestroyed() ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options);
  return result.canceled ? null : (result.filePaths[0] ?? null);
}

/** A save dialog; the path, or null. */
export async function pickSave(headless: boolean, purpose: 'new-file' | 'save-as' | 'export' | 'save-log' | 'extract-bib' | 'export-table', win: BrowserWindow | null, options: SaveDialogOptions): Promise<string | null> {
  if (headless) return (await (globalThis as Seams).texforgePathSeam?.(purpose, options)) ?? null;
  const result = win && !win.isDestroyed() ? await dialog.showSaveDialog(win, options) : await dialog.showSaveDialog(options);
  return result.canceled || !result.filePath ? null : result.filePath;
}
