/**
 * The window as it was left, per project (help 11-projects, "Opening a project again"; docs/11
 * §5e): the editor's tabs in their order, each with its cursor, selection and the line at the
 * top of its view, the tab in front, where the preview was, and the file list's open folders.
 * Main keeps it beside the preview's view in `project-view.json` (main/project-tools/view-state.ts)
 * and, when the project is opened again, gives it back less the tabs of files that are gone or
 * no longer in the project; `restoreView` opens those tabs again (a file that cannot be read is
 * left out without a word). The preview's zoom, spread, strip and lock are the project tools'
 * (project-tools/controller.ts), which put its place back after them.
 *
 * Kept a moment after anything it holds changes (a tab, the cursor, a scroll, a folder), when the
 * window loses focus, and when it closes.
 */

import type { FileId } from '@texforge/protocol';

import type { FileRead } from '../shared/api.ts';
import type { SessionView, TabView } from '../shared/project-tools-api.ts';

/** A change is kept this long after the last one. */
export const KEEP_VIEW_MS = 600;

export interface RestoreHost {
  /** The file's text, or null if it cannot be read (gone, outside the project, not text). */
  read(file: FileId): Promise<FileRead | null>;
  /** The tabs open now. */
  tabs(): FileId[];
  /** Open a tab without showing it. */
  open(read: FileRead): void;
  setPlace(file: FileId, place: Omit<TabView, 'file'>): void;
  show(file: FileId): void;
  openFolders(folders: readonly string[]): void;
  /** False once the window has moved on (another project): nothing more is done. */
  current(): boolean;
}

/**
 * Open the kept tabs again, in their order, with their places, and show the one that was in
 * front (else the first opened). A tab whose file cannot be read is dropped quietly. True if a
 * tab was opened (then the caller need not open the main file).
 */
export async function restoreView(view: SessionView | null, host: RestoreHost): Promise<boolean> {
  if (!view) return false;
  if (view.folders?.length) host.openFolders(view.folders);
  if (view.tabs.length === 0) return false;
  const reads = await Promise.all(view.tabs.map((t) => host.read(t.file).catch(() => null)));
  if (!host.current()) return false;
  const opened: FileId[] = [];
  view.tabs.forEach((tab, i) => {
    const read = reads[i];
    if (!read || host.tabs().includes(tab.file)) return;
    host.open(read);
    const { file: _file, ...place } = tab;
    void _file;
    host.setPlace(tab.file, place);
    opened.push(tab.file);
  });
  if (opened.length === 0) return false;
  host.show(view.active !== null && host.tabs().includes(view.active) ? view.active : opened[0]!);
  return true;
}

export interface KeepHost {
  /** The view as it is now, with the project's root; null while there is nothing to keep (no project, or not restored yet). */
  current(): { root: string; view: SessionView } | null;
  save(root: string, view: SessionView): Promise<void>;
}

/** Keeps the view a moment after it changes, once per change, never the same twice. */
export class SessionViewKeeper {
  readonly #host: KeepHost;
  readonly #delay: number;
  #timer: ReturnType<typeof setTimeout> | null = null;
  #last = '';

  constructor(host: KeepHost, delay = KEEP_VIEW_MS) {
    this.#host = host;
    this.#delay = delay;
  }

  /** Something the view holds may have changed. */
  changed(): void {
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = setTimeout(() => this.flush(), this.#delay);
  }

  /** Keep it now, if it changed (the window loses focus or closes). */
  flush(): void {
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = null;
    const now = this.#host.current();
    if (!now) return;
    const json = JSON.stringify(now);
    if (json === this.#last) return;
    this.#last = json;
    void this.#host.save(now.root, now.view).catch(() => undefined);
  }

  /** Another project: nothing is waiting, and what was kept last is forgotten. */
  reset(): void {
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = null;
    this.#last = '';
  }
}
