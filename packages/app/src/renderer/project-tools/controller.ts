/**
 * The project tools in the window (handover/project-tools.md): Find in Project, the preview's
 * fit, spread and thumbnails remembered per project, change marks from git, the word count, the
 * Notes panel.
 *
 * A guest of the shell, as extras.ts is: it is made by the pane factories (panes-config.ts),
 * which hand it the editor pane, the preview pane and their hosts, and everything else comes
 * through the window API's events. One per window.
 */

import './project-tools.css';

import type { EditorHost } from '@texforge/editor';
import { projectTools as edit } from '@texforge/editor';
import type { PreviewPaneLike, PreviewViewApi, PreviewViewState } from '@texforge/preview/pane';
import { viewStateOf } from '@texforge/preview/pane';
import type { FileChange } from '@texforge/protocol';

import type { ProjectInfo, RendererSettings, TexforgeApi } from '../../shared/api.ts';
import { panelSeen, showPanel } from '../../shared/panels.ts';
import type { Match } from '../../shared/project-search.ts';
import type { PreviewPlace, PreviewZoom, ProjectViewState } from '../../shared/project-tools-api.ts';
import type { PreviewHost } from '../panes.ts';
import { toolsEditor, type ToolsEditor } from './editor-access.ts';
import { FindPanel } from './find-panel.ts';
import { GitMarks } from './git-marks.ts';
import { NotesPanel } from './notes-panel.ts';
import { RenameKey } from './rename.ts';
import { BibFetch } from './bib-fetch.ts';
import { ToolsClient } from './tools-client.ts';
import { WordCount } from './word-count-view.ts';

type Preview = PreviewPaneLike & PreviewViewApi;

const SAVE_VIEW_MS = 400;

export class ProjectTools {
  readonly api: TexforgeApi;
  readonly client: ToolsClient;
  readonly git: GitMarks;
  readonly words: WordCount;
  readonly find: FindPanel;
  readonly notes: NotesPanel;
  /** Edit → Rename Label or Citation Key… (rename.ts). */
  readonly rename: RenameKey;
  /** Insert → References → Add Entry from DOI or arXiv… (bib-fetch.ts). */
  readonly bibFetch: BibFetch;
  #editor: ToolsEditor | null = null;
  #editorHost: EditorHost | null = null;
  #preview: Preview | null = null;
  #previewHost: PreviewHost | null = null;
  #project: ProjectInfo | null = null;
  #settings: RendererSettings | null = null;
  #active: string | null = null;
  #applyingView = false;
  #viewTimer: ReturnType<typeof setTimeout> | null = null;
  #view: ProjectViewState = {};
  #mounted = false;

  constructor(api: TexforgeApi) {
    this.api = api;
    this.client = new ToolsClient();
    this.git = new GitMarks(api, this.client, () => this.#editor);
    this.words = new WordCount({
      api,
      client: this.client,
      editor: () => this.#editor,
      project: () => this.#project,
      reveal: (file, line) => this.#reveal(file, line, 1),
    });
    this.find = new FindPanel({
      api,
      editor: () => this.#editor,
      project: () => this.#project,
      revealMatch: (file, m) => this.revealMatch(file, m),
      sendFiles: (change) => this.#sendFiles(change),
      diskChanged: (paths) => this.words.diskChanged(paths),
    });
    this.notes = new NotesPanel({
      client: this.client,
      editor: () => this.#editor,
      project: () => this.#project,
      settings: () => this.#settings?.notes,
      textOf: (file) => this.words.textOf(file),
      diskTexts: () => this.words.diskTexts(),
      reveal: (file, at) => this.revealText(file, at),
      counted: (n) => this.#notesCounted(n),
    });
    this.rename = new RenameKey({
      api,
      editor: () => this.#editor,
      project: () => this.#project,
      sendFiles: (change) => this.#sendFiles(change),
      diskChanged: (paths) => this.words.diskChanged(paths),
    });
    this.bibFetch = new BibFetch({
      api,
      editor: () => this.#editor,
      project: () => this.#project,
      reveal: (file, line, column) => this.#reveal(file, line, column),
      keyPatterns: () => this.#settings?.bib,
    });
    api.on('project', (p) => this.#projectChanged(p));
    api.on('settings', (s) => this.#settingsChanged(s));
    api.on('files-changed', (c) => {
      this.words.diskChanged(c.listing && c.paths.length === 0 ? null : c.paths);
      this.notes.schedule(250);
      this.git.refresh();
    });
    void api.project.current().then((p) => {
      if (p) this.#projectChanged(p);
    });
    void api.settings.get().then((s) => this.#settingsChanged(s));
    // the shell builds its DOM before the panes; the panel and the status field go in once it is there
    queueMicrotask(() => this.#mount());
  }

  // ---------------------------------------------------------------- the panes (panes-config.ts)

  /** The editor's host, with the tools listening to what the editor tells the shell. */
  wrapEditorHost(host: EditorHost): EditorHost {
    this.#editorHost = host;
    return {
      send: (m) => host.send(m),
      changed: () => {
        host.changed();
        this.#editorChanged();
      },
      cursor: (file, line) => {
        host.cursor?.(file, line);
        this.words.cursorAt(file, line);
      },
      ...(host.moved ? { moved: (...a: Parameters<NonNullable<EditorHost['moved']>>) => host.moved!(...a) } : {}),
      ...(host.notice ? { notice: (n: Parameters<NonNullable<EditorHost['notice']>>[0]) => host.notice!(n) } : {}),
      ...(host.closeTab ? { closeTab: (file: string) => host.closeTab!(file) } : {}),
      ...(host.heldChanged ? { heldChanged: () => host.heldChanged!() } : {}),
      ...(host.referencePreview ? { referencePreview: (r: Parameters<NonNullable<EditorHost['referencePreview']>>[0]) => host.referencePreview!(r) } : {}),
      ...(host.definition ? { definition: (name: string) => host.definition!(name) } : {}),
      ...(host.fixes ? { fixes: (d: Parameters<NonNullable<EditorHost['fixes']>>[0]) => host.fixes!(d) } : {}),
      ...(host.addPackage ? { addPackage: (pkg: string) => host.addPackage!(pkg) } : {}),
      ...(host.bibProblems ? { bibProblems: (file: string, items: Parameters<NonNullable<EditorHost['bibProblems']>>[1]) => host.bibProblems!(file, items) } : {}),
      ...(host.lintProblems ? { lintProblems: (file: string, items: Parameters<NonNullable<EditorHost['lintProblems']>>[1]) => host.lintProblems!(file, items) } : {}),
      ...(host.openAt ? { openAt: (file: string, line: number) => host.openAt!(file, line) } : {}),
      ...(host.contextMenu ? { contextMenu: (...a: Parameters<NonNullable<EditorHost['contextMenu']>>) => host.contextMenu!(...a) } : {}),
      ...(host.pictureMark ? { pictureMark: (id: number) => host.pictureMark!(id) } : {}),
      ...(host.openInstallationFile ? { openInstallationFile: (what: string, line?: number) => host.openInstallationFile!(what, line) } : {}),
    };
  }

  attachEditor(pane: unknown): void {
    this.#editor = toolsEditor(pane);
    this.#applyTools();
  }

  attachPreview(pane: PreviewPaneLike, host: PreviewHost): void {
    const p = viewStateOf(pane);
    this.#previewHost = host;
    if (!p) return;
    this.#preview = pane as Preview;
    p.onViewChange((s) => this.#previewChanged(s));
    // a zoom changed just before the window closes (or TeXforge quits) is kept all the same
    window.addEventListener('beforeunload', () => {
      if (this.#viewTimer) this.#saveView();
    });
    if (this.#project) void this.#loadView();
  }

  get editor(): ToolsEditor | null {
    return this.#editor;
  }

  get preview(): Preview | null {
    return this.#preview;
  }

  get project(): ProjectInfo | null {
    return this.#project;
  }

  // ---------------------------------------------------------------- commands (commands.ts)

  /** Find in Project: show the Search panel, the selection (one line) as the query. */
  async openFind(): Promise<void> {
    this.#mount();
    const editor = this.#editor;
    let initial: string | undefined;
    if (editor?.active) {
      const sel = this.#selectionText;
      if (sel && !sel.includes('\n')) initial = sel;
    }
    await this.#showPanel('search');
    // the shell shows the panel when its settings arrive
    requestAnimationFrame(() => this.find.focus(initial));
  }

  /** View → Notes: show the Notes panel, the keyboard on its first note. */
  async openNotes(): Promise<void> {
    this.#mount();
    await this.#showPanel('notes');
    // the shell shows the panel when its settings arrive
    requestAnimationFrame(() => this.notes.focus());
  }

  /** A panel in front in its side bar, wherever it is, the side bar open (shared/panels.ts). */
  async #showPanel(panel: 'search' | 'notes'): Promise<void> {
    const s = this.#settings ?? (await this.api.settings.get());
    if (panelSeen(s.ui, panel)) return;
    this.#settingsChanged(await this.api.settings.set({ ui: showPanel(s.ui, panel) }));
  }

  async toggleGitMarks(): Promise<void> {
    const on = this.#settings?.ui.gitMarks !== false;
    const s = await this.api.settings.set({ ui: { gitMarks: !on } });
    this.#settingsChanged(s);
  }

  async showWordCount(): Promise<void> {
    await this.words.openTable();
  }

  /** Two-Page Spread: on (with or without the first page alone, as last chosen) or off. */
  toggleSpread(): void {
    const p = this.#preview;
    if (!p) return;
    const now = p.viewState().spread;
    p.command(now !== 'single' ? 'spread-single' : this.#view.firstAlone ? 'spread-book' : 'spread-pairs');
  }

  /** First Page Alone (odd pages on the right): turns the spread on with it, or off within it. */
  toggleFirstAlone(): void {
    const p = this.#preview;
    if (!p) return;
    const alone = p.viewState().spread !== 'book';
    this.#view.firstAlone = alone;
    p.command(alone ? 'spread-book' : 'spread-pairs');
  }

  toggleThumbnails(): void {
    this.#preview?.command('toggle-thumbnails');
  }

  toggleInspector(): void {
    this.#preview?.command('toggle-inspector');
  }

  toggleHorizontalLock(): void {
    this.#preview?.command('toggle-horizontal-lock');
  }

  previewCommand(name: 'zoom-fit-width' | 'zoom-fit-page' | 'zoom-actual'): void {
    this.#preview?.command(name);
  }

  /** Open the file if needed and select the match (found again near where it was, if the text moved). */
  revealMatch(file: string, m: Match): void {
    this.revealText(file, m);
  }

  /**
   * Open the file if needed and select `m.text` at `m.from` (line 1-based, column 0-based), or
   * the nearest occurrence of it if the text moved since.
   */
  revealText(file: string, m: { line: number; column: number; from: number; text: string }): void {
    const revealed = this.#reveal(file, m.line, m.column + 1);
    const select = (): boolean => {
      const editor = this.#editor;
      const text = editor?.textOf(file);
      if (!editor || text == null) return false;
      let from = m.from;
      if (text.slice(from, from + m.text.length) !== m.text) {
        // the nearest occurrence of the matched text
        const after = text.indexOf(m.text, Math.max(0, m.from - 2000));
        if (after < 0 || Math.abs(after - m.from) > 4000) return true;
        from = after;
      }
      editor.dispatchTo(file, { selection: { anchor: from, head: from + m.text.length }, scrollIntoView: true });
      return true;
    };
    // after the shell has put the cursor there (it opens the file first if need be), or it would take the selection away
    void Promise.resolve(revealed).then(() => {
      if (select()) return;
      // a file the shell could not open at once
      let tries = 0;
      const again = (): void => {
        if (select() || ++tries > 40) return;
        setTimeout(again, 50);
      };
      setTimeout(again, 50);
    });
  }

  // ---------------------------------------------------------------- internals

  #selectionText = '';

  #mount(): void {
    if (this.#mounted) return;
    const panel = document.querySelector<HTMLElement>('[data-testid=sidebar-search]');
    const bar = document.querySelector<HTMLElement>('[data-testid=statusbar]');
    const notes = document.querySelector<HTMLElement>('[data-testid=sidebar-notes]');
    if (!panel || !bar) return;
    this.#mounted = true;
    panel.append(this.find.element);
    if (notes) {
      notes.append(this.notes.element);
      Object.defineProperty(this.notes.element, 'texforgeTools', { value: this });
    }
    document.body.append(this.rename.element);
    document.body.append(this.bibFetch.element);
    // the end-to-end tests reach the tools through the panel (as `texforgeViewer` on the preview)
    Object.defineProperty(this.find.element, 'texforgeTools', { value: this });
    const before = bar.querySelector('[data-testid=status-wrap]');
    if (before) bar.insertBefore(this.words.element, before);
    else bar.append(this.words.element);
  }

  #reveal(file: string, line: number, column: number): void | Promise<void> {
    return this.#previewHost?.reveal(file, line, column);
  }

  #sendFiles(change: FileChange): void {
    this.#editorHost?.send({ type: 'files', changes: [change] });
  }

  #applyTools(): void {
    const editor = this.#editor;
    if (!editor) return;
    const marks = this.#settings?.ui.gitMarks !== false;
    editor.setTools([
      edit.toolsListener((u) => {
        if (u.docChanged) {
          this.git.textChanged();
          this.words.schedule();
          this.notes.schedule();
        }
        if (u.selectionSet || u.docChanged) {
          const sel = u.ranges.filter((r) => r.to > r.from);
          const text = sel.map((r) => u.text(r.from, r.to)).join('\n');
          this.#selectionText = text;
          this.words.selectionChanged(text);
          const active = this.#editor?.active;
          if (active) this.words.cursorAt(active, u.line);
        }
      }),
      marks ? edit.changeGutter() : [],
    ]);
  }

  #editorChanged(): void {
    this.#mount();
    const active = this.#editor?.active ?? null;
    if (active !== this.#active) {
      this.#active = active;
      this.git.activeChanged();
      this.#selectionText = '';
      this.words.selectionChanged('');
      this.words.schedule(100);
    }
  }

  #projectChanged(p: ProjectInfo): void {
    const before = this.#project;
    const same = this.#project?.root === p.root;
    const mainChanged = this.#project?.main !== p.main;
    // what the project may read outside its folder (the setting, a grant given or taken away)
    const outsideChanged = JSON.stringify(this.#project?.build?.outside ?? null) !== JSON.stringify(p.build?.outside ?? null);
    this.#project = p;
    this.#mount();
    const notesChanged = JSON.stringify(before?.notes ?? null) !== JSON.stringify(p.notes ?? null);
    if (!same) {
      this.git.reset();
      this.words.reset();
      this.find.reset();
      this.notes.reset();
      this.rename.close();
      this.bibFetch.close();
      this.#view = {};
      void this.#loadView();
    } else if (outsideChanged) {
      this.words.diskChanged(null);
      this.notes.schedule(250);
    } else if (mainChanged) {
      this.words.schedule(50);
      this.notes.schedule(50);
    } else if (notesChanged) this.notes.schedule(0);
  }

  #settingsChanged(s: RendererSettings): void {
    const before = this.#settings;
    this.#settings = s;
    const marks = s.ui.gitMarks !== false;
    if (!before || (before.ui.gitMarks !== false) !== marks) {
      this.git.setEnabled(marks);
      this.#applyTools();
      if (marks) this.git.refresh();
    }
    if (before && JSON.stringify(before.notes ?? null) !== JSON.stringify(s.notes ?? null)) this.notes.schedule(0);
  }

  /**
   * The side bar's Notes tab says how many there are in its tooltip (the panel says it too): five
   * tabs with two numbers in their labels do not fit the side bar's usual width.
   */
  #notesCounted(n: number | null): void {
    const tab = document.querySelector<HTMLElement>('[data-testid=sidebar-tab-notes]');
    if (!tab) return;
    tab.title = n === null ? 'Notes' : n === 0 ? 'Notes: none' : `Notes: ${n}`;
    tab.dataset.count = String(n ?? 0);
  }

  // ---------------------------------------------------------------- the preview's view, per project

  async #loadView(): Promise<void> {
    const p = this.#preview;
    if (!p || !this.#project) return;
    const root = this.#project.root;
    let saved: ProjectViewState = {};
    let place: PreviewPlace | undefined;
    try {
      const v = await this.api.projectTools.viewState();
      saved = v.project;
      place = v.place;
    } catch {
      return;
    }
    if (this.#project?.root !== root) return;
    this.#view = { ...saved };
    const patch: Partial<PreviewViewState> = {};
    if (saved.zoom) patch.zoom = saved.zoom.mode === 'scale' ? saved.zoom.scale : saved.zoom.mode;
    if (saved.spread) patch.spread = saved.spread;
    if (saved.thumbnails !== undefined) patch.thumbnails = saved.thumbnails;
    if (saved.horizontalLock !== undefined) patch.horizontalLock = saved.horizontalLock;
    this.#applyingView = true;
    try {
      p.setViewState(patch);
    } finally {
      this.#applyingView = false;
    }
    // Where the preview was when the project was last left (renderer/session-view.ts keeps it),
    // after the zoom: when its page arrives, if the user has not scrolled by then.
    if (place) p.restorePlace?.(place);
    // What the project did not keep stays as the pane had it; main took the defaults for the menu.
    const shown = p.viewState();
    if (shown.spread !== (saved.spread ?? 'single') || shown.thumbnails !== (saved.thumbnails ?? false) || shown.horizontalLock !== (saved.horizontalLock ?? false)) this.#previewChanged(shown);
  }

  #previewChanged(s: PreviewViewState): void {
    if (this.#applyingView || !this.#project) return;
    // a scale to 1/10000: the same page width to a fraction of a pixel when it comes back
    const zoom: PreviewZoom = typeof s.zoom === 'number' ? { mode: 'scale', scale: Math.round(s.zoom * 10000) / 10000 } : { mode: s.zoom };
    // the View menu shows the lock, the spread and the strip (main hears of them with the view):
    // told at once, not after a pause; only a zoom waits
    const v = this.#view;
    const now = (v.horizontalLock ?? false) !== s.horizontalLock || (v.spread ?? 'single') !== s.spread || (v.thumbnails ?? false) !== s.thumbnails;
    this.#view = { ...this.#view, zoom, spread: s.spread, thumbnails: s.thumbnails, horizontalLock: s.horizontalLock, ...(s.spread === 'book' ? { firstAlone: true } : s.spread === 'pairs' ? { firstAlone: false } : {}) };
    if (now) this.#saveView();
    else {
      if (this.#viewTimer) clearTimeout(this.#viewTimer);
      this.#viewTimer = setTimeout(() => this.#saveView(), SAVE_VIEW_MS);
    }
  }

  /** Keeps the view now (as the window closes: a zoom still waiting its moment). */
  #saveView(): void {
    if (this.#viewTimer) clearTimeout(this.#viewTimer);
    this.#viewTimer = null;
    void this.api.projectTools.setViewState({ project: this.#view }).catch(() => undefined);
  }
}

let instance: ProjectTools | null = null;

/** The window's project tools, made on first use. */
export function projectToolsOf(api: TexforgeApi): ProjectTools {
  instance ??= new ProjectTools(api);
  return instance;
}

/** The window's project tools if they were made (window commands, tests). */
export function currentProjectTools(): ProjectTools | null {
  return instance;
}
