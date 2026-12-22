/** The side bar (docs/11 §5): the project's files, the outline, the problems list, and the project tools' Search and Notes panels. */

import type { Diagnostic, FileId, Structure } from '@texforge/protocol';
import type { FileEntry, FileOpResult, FileTarget, SidebarTab } from '../shared/api.ts';
import { checkName, movedPath, stemLength } from '../shared/file-names.ts';
import { clear, h } from './dom.ts';
import type { IconTheme } from './file-icons.ts';
import { fileIconName, fileIconUrl, folderIconName, isGeneratedFile } from './file-icons.ts';
import { ancestorFolders, treeRows, type TreeRow } from './file-tree.ts';
import { BibOutlineView } from './bib-outline.ts';
import type { BibOutlineRow } from './bib-outline-order.ts';

const mac = typeof navigator !== 'undefined' && /Mac/i.test(navigator.platform);

export interface SidebarActions {
  openFile(file: FileId): void;
  /** The file list's context menu, on an entry or on the list itself (`path` ''). */
  fileMenu?(target: FileTarget): void;
  /** Rename an entry to `name` (checked already): done, with its new path, or why not (null: say nothing). */
  rename?(path: FileId, name: string): Promise<FileOpResult>;
  /** Move an entry to the Trash (⌘⌫ on it). */
  trash?(target: FileTarget): void;
  /** An outline entry was chosen (its index in the last `setOutline`). */
  outline(index: number): void;
  /** An entry of the `.bib` file's Outline was chosen. */
  bibEntry?(row: BibOutlineRow): void;
  /** A problem was chosen. */
  problem(d: Diagnostic): void;
  /** The line a diagnostic is at now (its line mapped through the edits made since), for display. */
  lineOf?(d: Diagnostic): number | undefined;
  tabChanged(tab: SidebarTab): void;
  /** More for a problem's row (extras.ts: Show in Log, the context, TeX's help, what to try). */
  problemExtra?(d: Diagnostic): HTMLElement | null;
  /** A folder of the file list was opened or closed (the window's view is kept: session-view.ts). */
  foldersChanged?(): void;
}

const EDITABLE = new Set(['tex', 'bib', 'text']);

/** An entry whose name is being typed (Rename, or a new folder's). */
interface Renaming {
  path: FileId;
  folder: boolean;
  input: HTMLInputElement;
  error: string | null;
  busy: boolean;
}

export class Sidebar {
  readonly element: HTMLElement;
  readonly #actions: SidebarActions;
  readonly #tabs = new Map<SidebarTab, HTMLButtonElement>();
  readonly #panels = new Map<SidebarTab, HTMLElement>();
  #tab: SidebarTab = 'files';
  #main: FileId | null = null;
  #active: FileId | null = null;
  #files: FileEntry[] = [];
  /** Every folder of the project (main's listing), so that an empty one is shown. */
  #folders: FileId[] = [];
  #renaming: Renaming | null = null;
  /** The list is being drawn again: the name being typed is moved, not left. */
  #drawing = false;
  #appProblems: Diagnostic[] = [];
  #sessionProblems: Diagnostic[] = [];
  /** A `.bib` file's own checks, by file. */
  #fileProblems = new Map<string, Diagnostic[]>();
  /** ChkTeX's warnings by file (editor lint/watch.ts): a group of their own after TeX's problems. */
  #lintProblems = new Map<string, Diagnostic[]>();
  /** The ChkTeX group folded (a click on its heading). */
  #lintFolded = false;
  #outlineRows: HTMLElement[] = [];
  #currentOutline = -1;
  /** The document's headings, and in their place while a `.bib` file is on screen, its entries. */
  readonly #texOutline: HTMLElement;
  readonly #bibOutline: BibOutlineView;
  #bibShown = false;
  /** The file tree's open folders, by path. */
  readonly #expanded = new Set<string>();
  /** The page follows the system's appearance (styles.css); icons have light variants. */
  readonly #dark = matchMedia('(prefers-color-scheme: dark)');

  constructor(actions: SidebarActions) {
    this.#actions = actions;
    this.#dark.addEventListener('change', () => this.#renderFiles());
    const tabBar = h('div', { class: 'sb-tabs', role: 'tablist' });
    const body = h('div', { class: 'sb-body' });
    for (const [tab, label] of [
      ['files', 'Files'],
      ['outline', 'Outline'],
      ['problems', 'Problems'],
      // Find in Project fills this panel itself (renderer/project-tools/find-panel.ts)
      ['search', 'Search'],
      // and the Notes panel this one (renderer/project-tools/notes-panel.ts)
      ['notes', 'Notes'],
    ] as const) {
      const button = h('button', { class: 'sb-tab', role: 'tab', 'data-testid': `sidebar-tab-${tab}`, onclick: () => this.select(tab, true) }, label);
      this.#tabs.set(tab, button);
      tabBar.append(button);
      const panel = h('div', { class: 'sb-panel', role: 'tabpanel', 'data-testid': `sidebar-${tab}` });
      this.#panels.set(tab, panel);
      body.append(panel);
    }
    this.#texOutline = h('div', { class: 'sb-outline-tex' });
    this.#bibOutline = new BibOutlineView((row) => this.#actions.bibEntry?.(row));
    this.#bibOutline.element.hidden = true;
    this.#panels.get('outline')!.append(this.#texOutline, this.#bibOutline.element);
    this.element = h('aside', { class: 'sidebar', 'data-testid': 'sidebar' }, tabBar, body);
    this.select('files', false);
    this.#renderProblems();
    this.#wireFiles(this.#panels.get('files')!);
  }

  select(tab: SidebarTab, byUser: boolean): void {
    this.#tab = tab;
    for (const [t, b] of this.#tabs) b.setAttribute('aria-selected', String(t === tab));
    for (const [t, p] of this.#panels) p.hidden = t !== tab;
    if (byUser) this.#actions.tabChanged(tab);
  }

  get tab(): SidebarTab {
    return this.#tab;
  }

  /** The document the window typesets, marked in the list (it changes with the tab shown). */
  setMain(main: FileId | null): void {
    if (main === this.#main) return;
    this.#main = main;
    this.#renderFiles();
  }

  setFiles(files: FileEntry[], main: FileId | null, folders: FileId[] = []): void {
    this.#files = files;
    this.#folders = folders;
    this.#main = main;
    this.#renderFiles();
  }

  /** The file list's open folders. */
  openFolders(): string[] {
    return [...this.#expanded].sort();
  }

  /** Open these folders of the file list (as the project was left). */
  openFoldersAgain(folders: readonly string[]): void {
    for (const f of folders) this.#expanded.add(f);
    this.#renderFiles();
  }

  setActive(file: FileId | null): void {
    if (file === this.#active) return;
    this.#active = file;
    // The file being edited is never hidden in a closed folder.
    if (file) for (const folder of ancestorFolders(file)) this.#expanded.add(folder);
    this.#renderFiles();
  }

  setOutline(outline: Structure['outline'], labels: (page: number) => string = (p) => String(p + 1)): void {
    // drawn again with each structure message: the list stays where the user scrolled it
    const panel = this.#panels.get('outline')!;
    const scroll = panel.scrollTop;
    this.#drawOutline(this.#texOutline, outline, labels);
    if (panel.scrollTop !== scroll) panel.scrollTop = scroll;
  }

  /**
   * The entries of the `.bib` file on screen, shown in the Outline in place of the document's
   * headings; null when the file on screen is not a `.bib` (the headings come back).
   */
  setBibOutline(rows: BibOutlineRow[] | null): void {
    const show = rows !== null;
    if (rows) this.#bibOutline.set(rows);
    if (show === this.#bibShown) return;
    this.#bibShown = show;
    this.#bibOutline.element.hidden = !show;
    this.#texOutline.hidden = show;
    this.#panels.get('outline')!.classList.toggle('sb-outline-bib', show);
  }

  /** The cursor is on this line of the `.bib` file shown: its entry is marked in the Outline. */
  setBibCurrentLine(line: number): void {
    if (this.#bibShown) this.#bibOutline.setCurrentLine(line);
  }

  #drawOutline(panel: HTMLElement, outline: Structure['outline'], labels: (page: number) => string): void {
    clear(panel);
    this.#outlineRows = [];
    this.#currentOutline = -1;
    if (outline.length === 0) {
      panel.append(h('p', { class: 'muted' }, 'No headings yet.'));
      return;
    }
    const minLevel = Math.min(...outline.map((o) => o.level));
    const list = h('ul', { class: 'sb-list' });
    outline.forEach((o, i) => {
      const row = h(
        'li',
        { class: 'sb-item', 'data-level': o.level - minLevel, 'data-testid': 'outline-entry', 'data-index': i },
        h('button', { class: 'sb-link', title: o.elsewhere?.tree && o.elsewhere.line ? `${o.elsewhere.path.slice(o.elsewhere.path.lastIndexOf('/') + 1)}:${o.elsewhere.line}` : o.file && o.line ? `${o.file}:${o.line}` : '', onclick: () => this.#actions.outline(i) }, o.title || '(untitled)', h('span', { class: 'muted' }, ` p. ${labels(o.page)}`)),
      );
      this.#outlineRows.push(row);
      list.append(row);
    });
    panel.append(list);
  }

  /** View → Appearance changed: the file icons have light and dark forms. */
  themeChanged(): void {
    this.#renderFiles();
  }

  /** Mark the section the cursor is in (-1: none). */
  setCurrentOutline(index: number): void {
    if (index === this.#currentOutline) return;
    this.#outlineRows[this.#currentOutline]?.classList.remove('current');
    this.#outlineRows[this.#currentOutline]?.removeAttribute('aria-current');
    this.#currentOutline = index;
    const row = this.#outlineRows[index];
    if (!row) return;
    row.classList.add('current');
    row.setAttribute('aria-current', 'true');
    if (this.#tab === 'outline') row.scrollIntoView({ block: 'nearest' });
  }

  get currentOutline(): number {
    return this.#currentOutline;
  }

  /** The Problems list again (lines are mapped through edits as the user types). */
  refreshProblems(): void {
    this.#renderProblems();
  }

  /** Problems found by the app itself (project settings, main file). */
  setAppProblems(warnings: string[]): void {
    this.#appProblems = warnings.map((message) => ({ severity: 'warning', kind: 'internal', message }));
    this.#renderProblems();
  }

  /** The problems a `.bib` file's own checks found (editor bib/watch.ts), all of them; empty: none. */
  setFileProblems(file: string, items: Diagnostic[]): void {
    if (items.length === 0 && !this.#fileProblems.has(file)) return;
    if (items.length === 0) this.#fileProblems.delete(file);
    else this.#fileProblems.set(file, items);
    this.#renderProblems();
  }

  /** ChkTeX's warnings on a TeX file (editor lint/watch.ts), all of them; empty: none. */
  setLintProblems(file: string, items: Diagnostic[]): void {
    if (items.length === 0 && !this.#lintProblems.has(file)) return;
    if (items.length === 0) this.#lintProblems.delete(file);
    else this.#lintProblems.set(file, items);
    this.#renderProblems();
  }

  /** Diagnostics from the session. */
  setSessionProblems(items: Diagnostic[], replaceAll: boolean): void {
    this.#sessionProblems = replaceAll ? items : [...this.#sessionProblems, ...items];
    this.#renderProblems();
  }

  get problemCount(): number {
    let n = this.#appProblems.length + this.#sessionProblems.length;
    for (const l of this.#fileProblems.values()) n += l.length;
    for (const l of this.#lintProblems.values()) n += l.length;
    return n;
  }

  #renderFiles(): void {
    const panel = this.#panels.get('files')!;
    // The name being typed survives the list being drawn again, with its focus and selection.
    const r = this.#renaming;
    const typing = r !== null && document.activeElement === r.input;
    const selection = r ? ([r.input.selectionStart, r.input.selectionEnd] as const) : null;
    // So does the keyboard on an entry (Return and ⌘⌫ act on it): its row is made anew.
    const focused = document.activeElement instanceof HTMLElement && panel.contains(document.activeElement) ? document.activeElement.dataset['path'] : undefined;
    this.#drawing = true;
    try {
      this.#drawFiles(panel);
    } finally {
      this.#drawing = false;
    }
    if (r && typing && r.input.isConnected) {
      r.input.focus();
      if (selection && selection[0] !== null && selection[1] !== null) r.input.setSelectionRange(selection[0], selection[1]);
    } else if (focused !== undefined && !typing) {
      panel.querySelector<HTMLElement>(`.sb-entry[data-path="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
    }
  }

  #drawFiles(panel: HTMLElement): void {
    clear(panel);
    // As Clew does: the light variant of an icon on a light page, the ordinary one on a dark.
    const chosen = document.documentElement.dataset['theme'];
    const theme: IconTheme = chosen === 'dark' || (chosen !== 'light' && this.#dark.matches) ? 'dark' : 'light';
    const list = h('ul', { class: 'sb-list sb-tree' });
    // Symbolic links: a linked file, and a linked folder, get a small mark (files.ts `link`, `via`).
    const linkedFolders = new Set(this.#files.flatMap((f) => (f.via ? [f.via] : [])));
    const linkMark = (): HTMLElement => h('span', { class: 'sb-link-mark', 'data-testid': 'link-mark', title: 'a symbolic link', 'aria-label': 'symbolic link' }, '↗');
    for (const row of treeRows(this.#files, this.#expanded, this.#folders)) {
      if (this.#renaming?.path === row.path) {
        list.append(this.#renameRow(row, theme));
        continue;
      }
      let button: HTMLButtonElement;
      if (row.type === 'folder') {
        button = h(
          'button',
          {
            class: 'sb-link sb-entry folder',
            'data-testid': 'folder-entry',
            'data-path': row.path,
            'aria-expanded': String(row.open),
            title: row.path,
            onclick: () => this.#toggleFolder(row.path),
          },
          h('span', { class: 'sb-chevron' }),
          this.#rowIcon(row, theme),
          h('span', { class: 'sb-name' }, row.name),
          linkedFolders.has(row.path) ? linkMark() : null,
        );
      } else {
        const f = row.entry;
        const editable = EDITABLE.has(f.kind);
        // not `disabled`: a file the editor does not open can still be renamed or trashed
        button = h(
          'button',
          {
            class: 'sb-link sb-entry',
            'data-testid': 'file-entry',
            'data-path': f.path,
            'aria-disabled': editable ? undefined : 'true',
            title: editable ? f.path : `${f.path} (not editable here)`,
            onclick: editable ? () => this.#actions.openFile(f.path) : undefined,
          },
          h('span', { class: 'sb-chevron' }),
          this.#rowIcon(row, theme),
          h('span', { class: 'sb-name' }, row.name),
          f.link ? linkMark() : null,
          f.path === this.#main ? h('span', { class: 'badge' }, 'main') : null,
        );
      }
      button.style.setProperty('--tree-depth', String(row.depth));
      list.append(h('li', { class: `sb-item${row.path === this.#active ? ' active' : ''}` }, button));
    }
    panel.append(list.childElementCount ? list : h('p', { class: 'muted' }, 'No files.'));
  }

  // ---------------------------------------------------------------- managing files

  /**
   * The file list's keys and context menu: Return on an entry renames it, ⌘⌫ (Delete elsewhere)
   * moves it to the Trash, a right click asks main for the menu (file-menu.ts), on an entry or,
   * below them, on the list (the project's top folder).
   */
  #wireFiles(panel: HTMLElement): void {
    panel.addEventListener('keydown', (e) => {
      const entry = (e.target as HTMLElement | null)?.closest<HTMLElement>('.sb-entry[data-path]');
      if (!entry || e.target instanceof HTMLInputElement) return;
      const target = this.#targetOf(entry);
      const trashKey = mac ? e.key === 'Backspace' && e.metaKey && !e.ctrlKey && !e.altKey : e.key === 'Delete' && !e.metaKey && !e.ctrlKey && !e.altKey;
      if (e.key === 'Enter' && !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey && this.#actions.rename) {
        e.preventDefault();
        this.startRename(target.path);
      } else if (trashKey && !e.shiftKey && this.#actions.trash) {
        e.preventDefault();
        this.#actions.trash(target);
      }
    });
    panel.addEventListener('contextmenu', (e) => {
      if (!this.#actions.fileMenu || e.target instanceof HTMLInputElement) return;
      e.preventDefault();
      const entry = (e.target as HTMLElement | null)?.closest<HTMLElement>('.sb-entry[data-path]');
      if (!entry) return this.#actions.fileMenu({ path: '', folder: true, editable: false });
      // marked while its menu is open, as Finder rings the item
      entry.classList.add('menu-target');
      entry.focus();
      this.#actions.fileMenu(this.#targetOf(entry));
    });
  }

  #targetOf(entry: HTMLElement): FileTarget {
    const path = entry.dataset['path'] ?? '';
    const folder = entry.dataset['testid'] === 'folder-entry';
    return { path, folder, editable: !folder && entry.getAttribute('aria-disabled') !== 'true' };
  }

  /** The file list's context menu has closed: the entry is no longer marked. */
  menuClosed(): void {
    for (const el of this.#panels.get('files')!.querySelectorAll('.menu-target')) el.classList.remove('menu-target');
  }

  /** The keyboard on an entry of the list (opening the folders above it). */
  focusEntry(path: FileId): void {
    if (ancestorFolders(path).some((f) => !this.#expanded.has(f))) {
      for (const f of ancestorFolders(path)) this.#expanded.add(f);
      this.#renderFiles();
    }
    this.#panels.get('files')!.querySelector<HTMLElement>(`.sb-entry[data-path="${CSS.escape(path)}"]`)?.focus();
  }

  /** The entry at this place of the list now (after one was moved to the Trash: the next one, as Finder does). */
  focusRow(index: number): void {
    const rows = [...this.#panels.get('files')!.querySelectorAll<HTMLElement>('.sb-entry[data-path]')];
    rows[Math.min(index, rows.length - 1)]?.focus();
  }

  /** Where an entry is among the rows shown (-1: not shown). */
  rowOf(path: FileId): number {
    return [...this.#panels.get('files')!.querySelectorAll<HTMLElement>('.sb-entry[data-path]')].findIndex((el) => el.dataset['path'] === path);
  }

  /**
   * Type a new name for an entry, in its row (as Finder and VS Code do): the name without its
   * extension is selected; Return renames, Esc leaves it as it was; so does a click elsewhere,
   * which renames as Return does.
   */
  startRename(path: FileId): void {
    if (!this.#actions.rename) return;
    if (this.#renaming && this.#renaming.path !== path) this.#endRename(false);
    const folder = !this.#files.some((f) => f.path === path);
    const name = path.slice(path.lastIndexOf('/') + 1);
    const input = h('input', { class: 'sb-rename', type: 'text', value: name, spellcheck: 'false', autocomplete: 'off', 'aria-label': `New name for ${name}`, 'data-testid': 'rename-input', 'data-path': path });
    const r: Renaming = { path, folder, input, error: null, busy: false };
    input.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') {
        e.preventDefault();
        void this.#commitRename(r);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        this.#endRename(true);
      }
    });
    input.addEventListener('input', () => {
      if (r.error === null) return;
      r.error = null;
      input.closest('li')?.querySelector('.sb-rename-error')?.remove();
    });
    // a click elsewhere in the window renames; leaving the window (another app) does not
    input.addEventListener('blur', () => {
      if (!this.#drawing && this.#renaming === r && document.hasFocus()) void this.#commitRename(r);
    });
    this.#renaming = r;
    for (const f of ancestorFolders(path)) this.#expanded.add(f);
    this.#renderFiles();
    input.focus();
    input.setSelectionRange(0, stemLength(name, folder));
  }

  /** The path whose name is being typed, if any. */
  get renaming(): FileId | null {
    return this.#renaming?.path ?? null;
  }

  async #commitRename(r: Renaming): Promise<void> {
    if (r.busy || this.#renaming !== r) return;
    const old = r.path.slice(r.path.lastIndexOf('/') + 1);
    const typed = r.input.value;
    if (typed.trim() === old) return this.#endRename(true);
    const check = checkName(typed, { folder: r.folder, platform: mac ? 'darwin' : /Win/i.test(navigator.platform) ? 'win32' : 'linux' });
    let error: string | null;
    let moved: FileId | null = null;
    if (!check.ok) error = check.message;
    else {
      r.busy = true;
      r.input.readOnly = true;
      const result = await this.#actions.rename!(r.path, check.name).catch((err: unknown) => ({ ok: false as const, message: (err as Error).message }));
      r.busy = false;
      r.input.readOnly = false;
      if (result.ok) moved = result.path;
      error = result.ok ? null : (result.message ?? 'It was not renamed.');
    }
    if (this.#renaming !== r) return;
    // a click elsewhere renamed it: the keyboard stays where that click put it
    const active = document.activeElement;
    const ours = active === null || active === document.body || this.#panels.get('files')!.contains(active);
    if (moved !== null) {
      // open folders keep open under the new name
      for (const f of [...this.#expanded]) {
        const now = movedPath(f, r.path, moved);
        if (now !== null) {
          this.#expanded.delete(f);
          this.#expanded.add(now);
        }
      }
      this.#renaming = null;
      this.#renderFiles();
      if (ours) this.focusEntry(moved);
      return;
    }
    r.error = error;
    this.#renderFiles();
    if (ours) r.input.focus();
  }

  /** Stop typing a name, leaving the entry as it is; `focus`: the keyboard goes back to its row. */
  #endRename(focus: boolean): void {
    const r = this.#renaming;
    if (!r) return;
    this.#renaming = null;
    this.#renderFiles();
    if (focus) this.focusEntry(r.path);
  }

  #renameRow(row: TreeRow, theme: IconTheme): HTMLElement {
    const r = this.#renaming!;
    const folder = row.type === 'folder';
    const line = h(
      'div',
      { class: `sb-link sb-entry renaming${folder ? ' folder' : ''}`, 'aria-expanded': folder ? String(row.open) : undefined },
      h('span', { class: 'sb-chevron' }),
      this.#rowIcon(row, theme),
      r.input,
    );
    const li = h('li', { class: 'sb-item' }, line);
    li.style.setProperty('--tree-depth', String(row.depth));
    if (r.error !== null) li.append(h('div', { class: 'sb-rename-error', role: 'alert', 'data-testid': 'rename-error' }, r.error));
    return li;
  }

  /** A row's icon: a folder's by its own name, open or closed; a file's by its name, dimmed if TeX and its tools make it. */
  #rowIcon(row: TreeRow, theme: IconTheme): HTMLElement {
    return row.type === 'folder' ? this.#icon(folderIconName(row.name, row.open), theme, false) : this.#icon(fileIconName(row.name), theme, isGeneratedFile(row.name));
  }

  /** A file's or a folder's icon (file-icons.ts), as Clew's explorer draws it. */
  #icon(icon: string, theme: IconTheme, quiet: boolean): HTMLImageElement {
    const img = h('img', { class: quiet ? 'sb-icon quiet' : 'sb-icon', alt: '', draggable: 'false', 'data-icon': icon, src: fileIconUrl(icon, theme) });
    // A build that has not copied the icons gets an empty slot, never a broken image.
    img.addEventListener('error', () => (img.style.visibility = 'hidden'), { once: true });
    return img;
  }

  #toggleFolder(folder: string): void {
    if (!this.#expanded.delete(folder)) this.#expanded.add(folder);
    this.#renderFiles();
    this.#actions.foldersChanged?.();
    // The row was drawn anew: keep the keyboard on it.
    this.#panels.get('files')!.querySelector<HTMLElement>(`[data-testid="folder-entry"][data-path="${CSS.escape(folder)}"]`)?.focus();
  }

  #renderProblems(): void {
    const panel = this.#panels.get('problems')!;
    // drawn again as lines move and diagnostics come: the list stays where the user scrolled it
    const scroll = panel.scrollTop;
    this.#drawProblems(panel);
    if (panel.scrollTop !== scroll) panel.scrollTop = scroll;
  }

  #drawProblems(panel: HTMLElement): void {
    clear(panel);
    const all = [...this.#appProblems, ...this.#sessionProblems, ...[...this.#fileProblems.values()].flat()];
    const lint = [...this.#lintProblems.values()].flat();
    // the tab counts TeX's problems (and the app's, and a .bib file's); ChkTeX's hints are counted in their group
    const tab = this.#tabs.get('problems')!;
    tab.textContent = all.length ? `Problems (${all.length})` : 'Problems';
    if (all.length === 0 && lint.length === 0) {
      panel.append(h('p', { class: 'muted' }, 'No problems.'));
      return;
    }
    if (all.length > 0) {
      const list = h('ul', { class: 'sb-list' });
      for (const d of all) list.append(this.#problemRow(d));
      panel.append(list);
    }
    if (lint.length > 0) {
      const folded = this.#lintFolded;
      const heading = h(
        'button',
        {
          class: 'sb-problem-group',
          type: 'button',
          'data-testid': 'lint-group',
          'aria-expanded': folded ? 'false' : 'true',
          title: folded ? 'Show ChkTeX’s hints' : 'Hide ChkTeX’s hints',
          onclick: () => {
            this.#lintFolded = !this.#lintFolded;
            this.#renderProblems();
          },
        },
        `${folded ? '▸' : '▾'} ChkTeX (${lint.length})`,
      );
      panel.append(heading);
      if (!folded) {
        const list = h('ul', { class: 'sb-list sb-lint', 'data-testid': 'lint-problems' });
        for (const d of lint) list.append(this.#problemRow(d));
        panel.append(list);
      }
    }
  }

  #problemRow(d: Diagnostic): HTMLElement {
    const line = d.line === undefined ? undefined : (this.#actions.lineOf?.(d) ?? d.line);
    // in a file of the TeX installation (a package's .sty): its name, opened read-only on a click
    const tree = !d.file && d.treeFile ? d.treeFile : null;
    const where = d.file ? `${d.file}${line ? `:${line}` : ''}` : tree ? `${tree.slice(tree.lastIndexOf('/') + 1)}${line ? `:${line}` : ''}` : '';
    // The whole message, wrapped, never cut off; selectable (a path in it can be copied); the
    // full text with its help as the tooltip. A click goes there, unless it made a selection.
    const full = [d.message, d.path && !d.message.includes(d.path) ? d.path : '', where, d.help ?? ''].filter(Boolean).join('\n');
    return h(
      'li',
      {
        class: `sb-item problem ${d.severity}${d.kind === 'lint' ? ' lint' : ''}`,
        'data-testid': 'problem',
        'data-file': d.file ?? '',
        'data-line': line ?? '',
        ...(tree ? { 'data-tree-file': tree } : {}),
        title: full,
        onclick: () => {
          if (window.getSelection()?.toString()) return;
          this.#actions.problem(d);
        },
      },
      h('span', { class: 'sev', 'aria-hidden': 'true' }, d.severity === 'error' ? '✕' : d.severity === 'warning' ? '!' : 'i'),
      h('span', { class: 'problem-message', 'data-testid': 'problem-message' }, d.message),
      d.path && !d.message.includes(d.path) ? h('span', { class: 'problem-path', 'data-testid': 'problem-path' }, d.path) : null,
      where ? h('button', { class: 'problem-where muted', 'data-testid': 'problem-where', title: tree ? `Open ${tree} of the TeX installation, read-only` : `Go to ${where}` }, where) : null,
      this.#actions.problemExtra?.(d) ?? null,
    );
  }
}
