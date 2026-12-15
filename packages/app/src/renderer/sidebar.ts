/** The side bar (docs/11 §5): the project's files, the outline, the problems list. */

import type { Diagnostic, FileId, Structure } from '@texforge/protocol';
import type { FileEntry, SidebarTab } from '../shared/api.ts';
import { clear, h } from './dom.ts';
import type { IconTheme } from './file-icons.ts';
import { fileIconName, fileIconUrl, folderIconName, isGeneratedFile } from './file-icons.ts';
import { ancestorFolders, treeRows } from './file-tree.ts';

export interface SidebarActions {
  openFile(file: FileId): void;
  /** An outline entry was chosen (its index in the last `setOutline`). */
  outline(index: number): void;
  /** A problem was chosen. */
  problem(d: Diagnostic): void;
  /** The line a diagnostic is at now (its line mapped through the edits made since), for display. */
  lineOf?(d: Diagnostic): number | undefined;
  tabChanged(tab: SidebarTab): void;
  /** More for a problem's row (extras.ts: Show in Log, the context, TeX's help, what to try). */
  problemExtra?(d: Diagnostic): HTMLElement | null;
}

const EDITABLE = new Set(['tex', 'bib', 'text']);

export class Sidebar {
  readonly element: HTMLElement;
  readonly #actions: SidebarActions;
  readonly #tabs = new Map<SidebarTab, HTMLButtonElement>();
  readonly #panels = new Map<SidebarTab, HTMLElement>();
  #tab: SidebarTab = 'files';
  #main: FileId | null = null;
  #active: FileId | null = null;
  #files: FileEntry[] = [];
  #appProblems: Diagnostic[] = [];
  #sessionProblems: Diagnostic[] = [];
  #outlineRows: HTMLElement[] = [];
  #currentOutline = -1;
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
    ] as const) {
      const button = h('button', { class: 'sb-tab', role: 'tab', 'data-testid': `sidebar-tab-${tab}`, onclick: () => this.select(tab, true) }, label);
      this.#tabs.set(tab, button);
      tabBar.append(button);
      const panel = h('div', { class: 'sb-panel', role: 'tabpanel', 'data-testid': `sidebar-${tab}` });
      this.#panels.set(tab, panel);
      body.append(panel);
    }
    this.element = h('aside', { class: 'sidebar', 'data-testid': 'sidebar' }, tabBar, body);
    this.select('files', false);
    this.#renderProblems();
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

  setFiles(files: FileEntry[], main: FileId | null): void {
    this.#files = files;
    this.#main = main;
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
    this.#drawOutline(panel, outline, labels);
    if (panel.scrollTop !== scroll) panel.scrollTop = scroll;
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
        h('button', { class: 'sb-link', title: o.file && o.line ? `${o.file}:${o.line}` : '', onclick: () => this.#actions.outline(i) }, o.title || '(untitled)', h('span', { class: 'muted' }, ` p. ${labels(o.page)}`)),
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

  /** Diagnostics from the session. */
  setSessionProblems(items: Diagnostic[], replaceAll: boolean): void {
    this.#sessionProblems = replaceAll ? items : [...this.#sessionProblems, ...items];
    this.#renderProblems();
  }

  get problemCount(): number {
    return this.#appProblems.length + this.#sessionProblems.length;
  }

  #renderFiles(): void {
    const panel = this.#panels.get('files')!;
    clear(panel);
    // As Clew does: the light variant of an icon on a light page, the ordinary one on a dark.
    const chosen = document.documentElement.dataset['theme'];
    const theme: IconTheme = chosen === 'dark' || (chosen !== 'light' && this.#dark.matches) ? 'dark' : 'light';
    const list = h('ul', { class: 'sb-list sb-tree' });
    // Symbolic links: a linked file, and a linked folder, get a small mark (files.ts `link`, `via`).
    const linkedFolders = new Set(this.#files.flatMap((f) => (f.via ? [f.via] : [])));
    const linkMark = (): HTMLElement => h('span', { class: 'sb-link-mark', 'data-testid': 'link-mark', title: 'a symbolic link', 'aria-label': 'symbolic link' }, '↗');
    for (const row of treeRows(this.#files, this.#expanded)) {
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
          this.#icon(folderIconName(row.name, row.open), theme, false),
          h('span', { class: 'sb-name' }, row.name),
          linkedFolders.has(row.path) ? linkMark() : null,
        );
      } else {
        const f = row.entry;
        const editable = EDITABLE.has(f.kind);
        button = h(
          'button',
          {
            class: 'sb-link sb-entry',
            'data-testid': 'file-entry',
            'data-path': f.path,
            disabled: !editable,
            title: editable ? f.path : `${f.path} (not editable here)`,
            onclick: () => this.#actions.openFile(f.path),
          },
          h('span', { class: 'sb-chevron' }),
          this.#icon(fileIconName(row.name), theme, isGeneratedFile(row.name)),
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
    const all = [...this.#appProblems, ...this.#sessionProblems];
    const tab = this.#tabs.get('problems')!;
    tab.textContent = all.length ? `Problems (${all.length})` : 'Problems';
    if (all.length === 0) {
      panel.append(h('p', { class: 'muted' }, 'No problems.'));
      return;
    }
    const list = h('ul', { class: 'sb-list' });
    for (const d of all) {
      const line = d.line === undefined ? undefined : (this.#actions.lineOf?.(d) ?? d.line);
      const where = d.file ? `${d.file}${line ? `:${line}` : ''}` : '';
      // The whole message, wrapped, never cut off; selectable (a path in it can be copied); the
      // full text with its help as the tooltip. A click goes there, unless it made a selection.
      const full = [d.message, d.path && !d.message.includes(d.path) ? d.path : '', where, d.help ?? ''].filter(Boolean).join('\n');
      list.append(
        h(
          'li',
          {
            class: `sb-item problem ${d.severity}`,
            'data-testid': 'problem',
            'data-file': d.file ?? '',
            'data-line': line ?? '',
            title: full,
            onclick: () => {
              if (window.getSelection()?.toString()) return;
              this.#actions.problem(d);
            },
          },
          h('span', { class: 'sev', 'aria-hidden': 'true' }, d.severity === 'error' ? '✕' : d.severity === 'warning' ? '!' : 'i'),
          h('span', { class: 'problem-message', 'data-testid': 'problem-message' }, d.message),
          d.path && !d.message.includes(d.path) ? h('span', { class: 'problem-path', 'data-testid': 'problem-path' }, d.path) : null,
          where ? h('button', { class: 'problem-where muted', 'data-testid': 'problem-where', title: `Go to ${where}` }, where) : null,
          this.#actions.problemExtra?.(d) ?? null,
        ),
      );
    }
    panel.append(list);
  }
}
