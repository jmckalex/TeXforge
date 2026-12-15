/**
 * The window (docs/11 §5): side bar, a resizable split of editor and preview, notices, status
 * bar. The shell owns the session's life — it opens the project when a port to the core arrives,
 * and reopens it with every buffer's text when the core has been restarted, so the editor never
 * loses a character (PLAN.md §8.4) — saving and autosave, changes made on disk by other
 * programs, export, the menus' commands, and settings that apply at once. The panes are behind
 * `panes.ts`.
 *
 * Message order on the keystroke path: each session message goes to the preview first (its
 * clock starts there and a page reaches its raster worker within the call), then the editor,
 * then the shell's own bookkeeping.
 */

import type { ClientMessage, Diagnostic, EngineName, FileId, Reply, SessionMessage, Status, Structure, View } from '@texforge/protocol';
import type { CoreState, MenuCommand, ProjectInfo, RendererSettings, TexforgeApi } from '../shared/api.ts';
import { describeFormat } from '../shared/text-format.ts';
import { append, clear, h } from './dom.ts';
import { fileBytes } from './edits.ts';
import { HeldDiagnostics } from './held-diagnostics.ts';
import { Notices } from './notices.ts';
import { currentSection, effectiveWrap, headingText, type CursorHit } from './outline.ts';
import type { EditorPane, EditorPaneFactory, PreviewPane, PreviewPaneFactory } from './panes.ts';
import type { SessionLink } from './session-link.ts';
import { ShellExtras } from './extras.ts';
import { Sidebar } from './sidebar.ts';
import { StatusBar } from './statusbar.ts';
import { describeStatus, StatusPresenter, type StatusWords } from './status-words.ts';

export interface ShellFactories {
  editor: EditorPaneFactory;
  preview: PreviewPaneFactory;
}

const ENGINE_NAMES: Record<EngineName, string> = { pdflatex: 'pdfLaTeX', lualatex: 'LuaLaTeX', pdftex: 'pdfTeX', luatex: 'LuaTeX' };

/** Request ids the shell uses (forward search, export); the preview counts its own from 1. */
const FIRST_SHELL_ID = 1_000_000;
/** Follow requests for a moving cursor: at most one this often (ms), and one for where it rests. */
const FOLLOW_GAP_MS = 300;
/** A cursor move this soon (ms) after an inverse search put it there is not followed. */
const REVEAL_QUIET_MS = 1000;

const mac = typeof navigator !== 'undefined' && /Mac/i.test(navigator.platform);
const REVEAL_LABEL = mac ? 'Show in Finder' : /Win/i.test(typeof navigator !== 'undefined' ? navigator.platform : '') ? 'Show in Explorer' : 'Show in Folder';

export class Shell {
  readonly #api: TexforgeApi;
  readonly #link: SessionLink;
  readonly #factories: ShellFactories;
  #settings!: RendererSettings;
  #project: ProjectInfo | null = null;
  /** Resolves when the current project's first file is open (File → Open File waits for it). */
  #projectReady: Promise<void> = Promise.resolve();

  #app!: HTMLElement;
  #workspace!: HTMLElement;
  #column!: HTMLElement;
  #panes!: HTMLElement;
  #editorEl!: HTMLElement;
  #previewEl!: HTMLElement;
  #welcome!: HTMLElement;
  #sidebar!: Sidebar;
  #status!: StatusBar;
  #notices!: Notices;
  #presenter!: StatusPresenter;
  #editor!: EditorPane;
  /** The command registry's toolbar, Log panel, palettes and keys (extras.ts). */
  #extras: ShellExtras | null = null;
  #preview!: PreviewPane;

  #view: View = { type: 'view', pages: null, cursor: null, follow: true };
  /** Highest epoch seen; and the highest when the last change was sent (docs/03 §4). */
  #epoch = -1;
  #epochAtChange = -1;
  #lastStatus: Status | null = null;
  #dirty = false;
  #settingsTimer: ReturnType<typeof setTimeout> | null = null;
  #nextId = FIRST_SHELL_ID;
  #exports = new Map<number, { to: string; started: number }>();
  /** The session's diagnostics, and what is shown of them while a run is in progress (held-diagnostics.ts). */
  readonly #diagnostics = new HeldDiagnostics({ lineNow: (d) => (d.file && d.line !== undefined ? this.#editor.lineNow(d.file, d.line, d.version) : d.line) });
  #diagnosticsTimer: ReturnType<typeof setTimeout> | null = null;
  #diagnosticsEpoch = -1;
  #outline: Structure['outline'] = [];
  #cursor: { file: FileId; line: number } | null = null;
  /** Where the session last found the cursor on the pages (forward search). */
  #cursorHit: CursorHit | null = null;
  /** Forward requests the shell makes to follow the cursor for the outline: answered quietly. */
  #quietForward = new Set<number>();
  #quietTimer: ReturnType<typeof setTimeout> | null = null;
  /** Forward requests that follow a cursor move the user made (#followCursor): shown as the session's own follow. */
  #followForward = new Set<number>();
  #followTimer: ReturnType<typeof setTimeout> | null = null;
  #followSentAt = -Infinity;
  /** The cursor's line when it was last followed, or last rested (`file:line`). */
  #followLine: string | null = null;
  /** When the editor last revealed a place the preview pointed at (inverse search). */
  #revealedAt = -Infinity;
  /** The top of each outline heading on its page, found by its text (measured for the cursor's page when the cursor rests). */
  #headingTops: Array<number | null> = [];
  #topsTimer: ReturnType<typeof setTimeout> | null = null;
  /** Counts outlines that differ (in titles or pages) from the one before. */
  #outlineGen = 0;
  /** Page labels by index, for the outline ('iv', '12'). */
  #labels = new Map<number, string>();
  #autosaveTimer: ReturnType<typeof setTimeout> | null = null;
  #saving: Promise<boolean> | null = null;
  /** Why the last save of a file failed (for the status bar when a tab cannot close). */
  readonly #saveFailed = new Map<FileId, string>();
  /** The text the session has of each file whose tab was closed (it follows the disk for them: #closedChanged). */
  readonly #closedTexts = new Map<FileId, string>();
  #problemsTimer: ReturnType<typeof setTimeout> | null = null;
  /** The programs notice (#offerPrograms): what it says, and whether the user closed it. */
  #programsShown = '';
  #programsDismissed = false;
  /** Outside paths whose notice the user closed (shown again for a new path). */
  #outsideDismissed = new Set<string>();
  #outsideShown = '';

  constructor(api: TexforgeApi, link: SessionLink, factories: ShellFactories) {
    this.#api = api;
    this.#link = link;
    this.#factories = factories;
  }

  async start(root: HTMLElement): Promise<void> {
    this.#settings = await this.#api.settings.get();
    this.#build(root);

    this.#api.on('project', (info) => void this.#setProject(info));
    this.#api.on('command', (cmd) => void this.#command(cmd));
    this.#api.on('core-state', (s) => this.#coreState(s));
    this.#api.on('settings', (s) => this.#applySettings(s));
    this.#api.on('files-changed', (c) => void this.#filesChanged(c.paths, c.listing));
    this.#api.on('open-file', (file) => void this.#projectReady.then(() => this.#openFile(file)));
    this.#api.on('save-and-close', () => {
      void this.#save(null, false).then((ok) => {
        if (ok) this.#api.window.closeAfterSave();
      });
    });
    this.#link.on((e) => {
      if (e.kind === 'connected') this.#openSession(e.reason);
      else this.#receive(e.message);
    });
    // Autosave when the window loses focus (docs/09 §7), if that is the mode.
    window.addEventListener('blur', () => {
      if (this.#settings.editor.autosave === 'focus') void this.#autosave();
    });

    const project = await this.#api.project.current();
    if (project) await this.#setProject(project);
    else await this.#showWelcome();
  }

  // ---------------------------------------------------------------- layout

  #build(root: HTMLElement): void {
    this.#sidebar = new Sidebar({
      openFile: (file) => void this.#openFile(file),
      outline: (i) => void this.#outlineChosen(i),
      problem: (d) => void this.#problemChosen(d),
      lineOf: (d) => (d.file && d.line !== undefined ? this.#editor.lineNow(d.file, d.line, d.version) : d.line),
      tabChanged: (tab) => this.#saveSettings({ ui: { ...this.#settings.ui, sidebarTab: tab } }),
      problemExtra: (d) => this.#extras?.problemExtra(d) ?? null,
    });
    this.#sidebar.select(this.#settings.ui.sidebarTab, false);
    this.#status = new StatusBar();
    this.#notices = new Notices();
    this.#presenter = new StatusPresenter((w) => this.#showWords(w));
    this.#editorEl = h('section', { class: 'pane editor-pane', 'data-testid': 'editor-pane' });
    this.#previewEl = h('section', { class: 'pane preview-pane', 'data-testid': 'preview-pane' });
    const splitter = h('div', { class: 'splitter', role: 'separator', 'aria-orientation': 'vertical', 'aria-label': 'Resize', tabindex: 0, 'data-testid': 'splitter' });
    this.#panes = h('main', { class: 'panes' }, this.#editorEl, splitter, this.#previewEl);
    this.#column = h('div', { class: 'column' }, this.#notices.element, this.#panes);
    this.#welcome = h('div', { class: 'welcome', 'data-testid': 'welcome', hidden: true });
    this.#workspace = h('div', { class: 'workspace' }, this.#sidebar.element, this.#column, this.#welcome);
    this.#app = h('div', { class: 'app', 'data-testid': 'app' }, this.#workspace, this.#status.element);
    root.append(this.#app);
    this.#applyLayout();
    this.#wireSplitter(splitter);

    this.#editor = this.#factories.editor({
      send: (m) => {
        if (m.type === 'view') {
          this.#view = { ...this.#view, cursor: m.cursor };
          this.#send(this.#view);
        } else {
          this.#epochAtChange = this.#epoch;
          this.#status.attrs('phase', { 'data-phase': 'waiting' });
          this.#send(m);
        }
      },
      changed: () => this.#editorChanged(),
      notice: (n) => this.#notices.show(n),
      closeTab: (file) => void this.#closeTab(file),
      cursor: (file, line) => {
        this.#cursor = { file, line };
        // (where the cursor rests, typing included: moving on the same line is not followed)
        this.#followLine = `${file}:${line}`;
        this.#updateCurrentSection();
        this.#followCursorQuietly();
      },
      moved: (file, line) => this.#followCursor(file, line),
    });
    this.#preview = this.#factories.preview({
      send: (m) => {
        if (m.type === 'view') {
          this.#view = { ...this.#view, pages: m.pages, follow: m.follow };
          this.#send(this.#view);
        } else this.#send(m);
      },
      reveal: (file, line, column) => void this.#revealFromPreview(file, line, column),
      openExternal: (url) => void this.#openExternal(url),
      mapLine: (file, line, from, to) => this.#editor.mapLine(file, line, from, to),
    });
    this.#editor.mount(this.#editorEl);
    this.#preview.mount(this.#previewEl);
    this.#extras = new ShellExtras({
      api: this.#api,
      editor: this.#editor,
      editorEl: this.#editorEl,
      column: this.#column,
      notices: this.#notices,
      send: (m) => this.#send(m),
      project: () => this.#project,
      settings: () => this.#settings,
      reveal: (file, line) => void this.#reveal(file, line),
      closeTab: () => void this.#closeTabCommand(),
      cycleTab: (step) => this.#editor.cycle(step),
    });
    this.#applySettings(this.#settings);
    this.#status.set('core', '', '', { 'data-state': 'starting' });
  }

  #applyLayout(): void {
    const ui = this.#settings.ui;
    this.#sidebar.element.hidden = !ui.sidebar || this.#project === null;
    this.#panes.classList.toggle('swapped', ui.swapped);
    this.#editorEl.style.flexBasis = `${(ui.split * 100).toFixed(2)}%`;
    this.#app.classList.toggle('night', ui.previewTheme === 'night');
    // View → Appearance: the stylesheet's variables follow the root's data-theme (and main sets
    // nativeTheme for the native parts of the window).
    if (document.documentElement.dataset['theme'] !== ui.theme) {
      document.documentElement.dataset['theme'] = ui.theme;
      this.#sidebar.themeChanged();
    }
  }

  /** Settings apply at once (docs/11 §4): at start, from another window, or settings.json edited by hand. */
  #applySettings(s: RendererSettings): void {
    const before = this.#settings;
    this.#settings = s;
    this.#extras?.applySettings(s);
    this.#editor.setFontSize(s.editor.fontSize);
    this.#editor.setFontFamily(s.editor.fontFamily);
    this.#editor.setKeymap(s.editor.keymap);
    this.#editor.setUserWrap(s.editor.wrap);
    if (before.editor.autosave !== s.editor.autosave || before.editor.autosaveDelayMs !== s.editor.autosaveDelayMs) {
      if (this.#autosaveTimer) clearTimeout(this.#autosaveTimer);
      this.#autosaveTimer = null;
      if (s.editor.autosave === 'delay' && this.#dirty) this.#scheduleAutosave();
    }
    this.#sidebar.select(s.ui.sidebarTab, false);
    this.#applyLayout();
    this.#showWrap();
    this.#status.attrs('app', {
      'data-font-size': String(s.editor.fontSize),
      'data-keymap': s.editor.keymap,
      'data-autosave': s.editor.autosave,
      'data-theme': s.ui.theme,
    });
  }

  #showWrap(): void {
    if (!this.#project) return;
    const w = effectiveWrap(this.#project.wrap, this.#settings.editor.wrap);
    this.#status.set('wrap', `wrap: ${w.mode}${w.mode === 'fill' ? ` ${w.column}` : ''}`, 'Hard wrap (Project → Hard Wrap; the project’s .texforge.toml, else your settings)', { 'data-mode': w.mode, 'data-column': String(w.column) });
  }

  #wireSplitter(splitter: HTMLElement): void {
    let dragging = false;
    splitter.addEventListener('pointerdown', (ev) => {
      dragging = true;
      splitter.setPointerCapture(ev.pointerId);
      this.#app.classList.add('resizing');
    });
    splitter.addEventListener('pointermove', (ev) => {
      if (!dragging) return;
      const r = this.#panes.getBoundingClientRect();
      let f = (ev.clientX - r.left) / r.width;
      if (this.#settings.ui.swapped) f = 1 - f;
      this.#settings.ui.split = Math.min(0.85, Math.max(0.15, f));
      this.#applyLayout();
    });
    const end = (): void => {
      if (!dragging) return;
      dragging = false;
      this.#app.classList.remove('resizing');
      this.#saveSettings({ ui: this.#settings.ui });
    };
    splitter.addEventListener('pointerup', end);
    splitter.addEventListener('pointercancel', end);
    splitter.addEventListener('keydown', (ev) => {
      const step = ev.key === 'ArrowLeft' ? -0.02 : ev.key === 'ArrowRight' ? 0.02 : 0;
      if (!step) return;
      const dir = this.#settings.ui.swapped ? -1 : 1;
      this.#settings.ui.split = Math.min(0.85, Math.max(0.15, this.#settings.ui.split + step * dir));
      this.#applyLayout();
      this.#saveSettings({ ui: this.#settings.ui });
    });
  }

  #saveSettings(patch: Partial<RendererSettings>): void {
    this.#settings = { ...this.#settings, ...patch };
    if (this.#settingsTimer) clearTimeout(this.#settingsTimer);
    this.#settingsTimer = setTimeout(() => {
      this.#settingsTimer = null;
      void this.#api.settings.set({ ui: this.#settings.ui });
    }, 300);
  }

  async #showWelcome(): Promise<void> {
    this.#column.hidden = true;
    this.#sidebar.element.hidden = true;
    this.#welcome.hidden = false;
    clear(this.#welcome);
    const recent = await this.#api.project.recent();
    append(
      this.#welcome,
      h('h1', {}, 'TeXforge'),
      h('p', { class: 'muted' }, 'A project is a folder.'),
      h('button', { class: 'primary', 'data-testid': 'open-folder', onclick: () => void this.#api.project.openDialog() }, 'Open Folder…'),
      recent.length
        ? h(
            'div',
            { class: 'recent' },
            h('h2', {}, 'Recent'),
            h('ul', {}, ...recent.map((r) => h('li', {}, h('button', { class: 'sb-link', 'data-testid': 'recent-project', title: r, onclick: () => void this.#api.project.openRecent(r) }, r)))),
          )
        : null,
    );
    this.#status.set('phase', '');
  }

  // ---------------------------------------------------------------- project and session

  async #setProject(info: ProjectInfo): Promise<void> {
    const before = this.#project;
    const same = before?.root === info.root;
    this.#project = info;
    this.#extras?.projectChanged(info.root);
    document.title = `${info.name} — TeXforge`;
    this.#welcome.hidden = true;
    this.#column.hidden = false;
    this.#applyLayout();
    this.#sidebar.setAppProblems(info.warnings);
    this.#status.set('engine', ENGINE_NAMES[info.engine], `${ENGINE_NAMES[info.engine]} (from ${info.engineSource === 'toml' ? '.texforge.toml' : info.engineSource === 'magic' ? 'a % !TeX program line' : 'the default'}); shell escape ${info.build.shellEscape}`, { 'data-engine': info.engine });
    this.#showWrap();
    if (info.build.nativePrograms) this.#notices.close('programs');
    if (!same) {
      this.#programsDismissed = false;
      this.#outsideDismissed.clear();
      if (before) {
        this.#diagnostics.reset();
        this.#showDiagnostics(-1);
      }
    }
    this.#offerOutside();
    if (same) {
      // Settings changed (.texforge.toml edited, a trust grant). Wrap settings reach the editor
      // through its own `project` listener; a new main file, engine or build settings need a
      // fresh session, on a fresh port, so that epochs keep increasing (session-link.ts).
      const restart = before!.main !== info.main || before!.engine !== info.engine || JSON.stringify(before!.build) !== JSON.stringify(info.build);
      if (restart) this.#api.core.connect();
      return;
    }
    this.#projectReady = (async () => {
      const files = await this.#api.project.files();
      this.#sidebar.setFiles(files, info.main);
      if (info.main) {
        this.#notices.close('no-main');
        await this.#openFile(info.main);
      } else {
        this.#notices.show({
          id: 'no-main',
          tone: 'warning',
          text: 'TeXforge could not tell which file is the document, so nothing is typeset yet.',
          detail: 'Set main = "yourfile.tex" under [project] in .texforge.toml, or add a \\documentclass line to it.',
        });
      }
    })();
    await this.#projectReady;
    this.#api.core.connect();
  }

  /** A port to the core arrived: open the session, then hand it every edited buffer. */
  #openSession(reason: 'connect' | 'restart'): void {
    const p = this.#project;
    if (!p || !p.main || !this.#link.connected) return;
    this.#send({ type: 'open', root: p.root, main: p.main, engine: p.engine, settings: p.build });
    // The session reads unedited files from disk (as version 0). Buffers that have been changed
    // since they were read go whole, at their current version.
    const changes = this.#editor
      .buffers()
      .filter((b) => b.version > 0)
      .map((b) => ({ file: b.file, version: b.version, text: fileBytes(b.text, b.format) }));
    if (changes.length > 0) {
      this.#epochAtChange = this.#epoch;
      this.#send({ type: 'files', changes });
    }
    this.#view = { ...this.#view, follow: this.#preview.follow };
    if (this.#view.cursor || this.#view.pages) this.#send(this.#view);
    if (reason === 'restart') this.#status.set('message', 'The typesetter restarted; your text is safe', '', { 'data-reopened': String(Date.now()) });
  }

  #send(m: ClientMessage): void {
    this.#link.send(m);
  }

  #receive(m: SessionMessage): void {
    if ('epoch' in m && m.epoch > this.#epoch) this.#epoch = m.epoch;
    if (m.type === 'forward' && this.#quietForward.delete(m.id)) {
      // the shell's own question, for the outline: the preview is not moved
      this.#forwardHit(m.hits[0]);
      return;
    }
    // The answer to a cursor move's follow request: the preview shows it as the session's own
    // follow (only while it follows, marked only as a jump).
    if (m.type === 'forward' && this.#followForward.delete(m.id)) m = { ...m, id: 0 };
    if (this.#extras) {
      // the logs (resources below zero) are the Log panel's, not the preview's
      const kept = this.#extras.receive(m);
      if (kept === null) return;
      m = kept;
    }
    this.#preview.receive(m);
    // Diagnostics reach the editor as the shell shows them (#showDiagnostics), not as they come.
    if (m.type !== 'diagnostics') this.#editor.receive(m);
    switch (m.type) {
      case 'status':
        if (this.#diagnostics.status(m)) this.#showDiagnostics(m.epoch);
        this.#diagnosticsDue();
        this.#onStatus(m);
        break;
      case 'diagnostics':
        this.#diagnosticsEpoch = m.epoch;
        if (this.#diagnostics.receive(m)) this.#showDiagnostics(m.epoch);
        this.#diagnosticsDue();
        this.#offerPrograms(m.items);
        break;
      case 'structure':
        if (m.outline.length !== this.#outline.length || m.outline.some((o, i) => o.page !== this.#outline[i]!.page || o.title !== this.#outline[i]!.title)) {
          this.#headingTops = [];
          this.#outlineGen++;
        }
        this.#outline = m.outline;
        this.#sidebar.setOutline(m.outline, (p) => this.#labels.get(p) ?? String(p + 1));
        this.#updateCurrentSection();
        break;
      case 'page':
        this.#labels.set(m.index, m.label);
        break;
      case 'inverse':
        if (m.file) void this.#revealFromPreview(m.file, m.line, m.column);
        break;
      case 'forward':
        this.#forwardHit(m.hits[0]);
        break;
      case 'export':
        this.#exported(m);
        break;
    }
  }

  /**
   * Show the diagnostics as they are to be shown now: in the editor (markers, underlines) and in
   * Problems, from one list, which keeps through a run what the session's rollback leaves out
   * (held-diagnostics.ts).
   */
  /** A new warning waits a moment before it is shown (held-diagnostics.ts): show it when it is due. */
  #diagnosticsDue(): void {
    if (this.#diagnosticsTimer) clearTimeout(this.#diagnosticsTimer);
    this.#diagnosticsTimer = null;
    const due = this.#diagnostics.nextDue;
    if (due === null) return;
    this.#diagnosticsTimer = setTimeout(() => {
      this.#diagnosticsTimer = null;
      if (this.#diagnostics.tick()) this.#showDiagnostics(this.#diagnosticsEpoch);
      this.#diagnosticsDue();
    }, due + 5);
  }

  #showDiagnostics(epoch: number): void {
    const items = [...this.#diagnostics.shown];
    this.#editor.receive({ type: 'diagnostics', epoch, from: 0, items });
    this.#sidebar.setSessionProblems(items, true);
    this.#extras?.problemsShown(items);
    this.#offerOutside();
  }

  #onStatus(m: Status): void {
    // A `settled` older than our last change describes a world that no longer exists.
    if (m.phase === 'settled' && m.epoch <= this.#epochAtChange) return;
    this.#lastStatus = m;
    this.#status.attrs('phase', { 'data-phase': m.phase, 'data-epoch': String(this.#epoch) });
    if (m.ms?.keystrokeToPage !== undefined) this.#status.attrs('phase', { 'data-ms': String(m.ms.keystrokeToPage) });
    this.#presenter.update(describeStatus(m, this.#project?.engine));
    this.#firstMinute(m);
  }

  #showWords(w: StatusWords): void {
    const ms = this.#lastStatus?.ms?.keystrokeToPage;
    const title = [w.title, ms !== undefined ? `keystroke to first page ${ms} ms` : ''].filter(Boolean).join(' · ');
    this.#status.set('phase', w.text, title, { 'data-tone': w.tone, 'data-shown': w.phase });
    this.#status.set('pages', w.pages);
  }

  /**
   * What a writer meets in the first minute (docs/01 §4, the brief's item 7): no TeX on the
   * machine, an engine the preview does not have, a format that cannot be built. Said plainly,
   * in a notice, with the session's own words underneath.
   */
  #firstMinute(m: Status): void {
    if (m.phase !== 'failed') {
      if (m.phase === 'settled' || m.phase === 'typesetting') this.#notices.close('session-failed');
      return;
    }
    const detail = m.detail ?? '';
    // the session's own explanation: the error it sent with the failure (diagnostics come first)
    const said = this.#diagnostics.session.find((d) => d.severity === 'error' && !d.file)?.message ?? detail;
    const engine = this.#project?.engine;
    let text: string | null = null;
    let more = said;
    if (/no TeX distribution/i.test(detail)) {
      text = 'TeXforge needs a TeX installation to typeset, and found none on this computer.';
      more = `Install TeX Live (on a Mac, MacTeX) from tug.org/texlive, then open the project again. (${said})`;
    } else if (detail === 'no engine') {
      text = 'The typesetting engine is missing from this copy of TeXforge.';
    } else if (engine && / is not available\b/.test(detail)) {
      // the session refuses the engine (as built: plain LuaTeX), and says why in a diagnostic
      text = `This project asks for ${ENGINE_NAMES[engine]}${this.#project?.engineSource === 'toml' ? ' (in .texforge.toml)' : this.#project?.engineSource === 'magic' ? ' (in a % !TeX program line)' : ''}, and live preview with ${ENGINE_NAMES[engine]} is not connected yet.`;
    } else if (/format .* failed/i.test(detail) || /internal error/i.test(detail)) {
      text = 'The typesetter could not start on this project.';
    }
    if (text) this.#notices.show({ id: 'session-failed', tone: 'error', text, detail: more, sticky: true });
  }

  /**
   * The session refused to start a program outside the sandbox (biber, full shell escape) and
   * said so with a diagnostic carrying `needs: 'native-programs'` (docs/03). One quiet notice
   * that stays, not a modal and not once per keystroke: what wanted to run, and a button that
   * asks main to ask the user. Main keeps the grant; the window then gets new build settings
   * and the session is reopened with them (#setProject).
   */
  #offerPrograms(items: readonly Diagnostic[]): void {
    const d = items.find((x) => x.needs === 'native-programs');
    if (!d || !this.#project || this.#project.build.nativePrograms || this.#programsDismissed) return;
    const text = `This project wants to run a program on your computer: ${d.message}`;
    if (this.#programsShown === text && this.#notices.has('programs')) return;
    this.#programsShown = text;
    this.#notices.show({
      id: 'programs',
      tone: 'warning',
      text,
      detail: 'TeXforge runs programs outside its sandbox only for projects you allow.',
      actions: [
        {
          label: 'Allow for This Project…',
          testId: 'programs-allow',
          closes: false,
          run: () => {
            void this.#api.project.requestTrust('programs').then((ok) => {
              if (ok) this.#notices.close('programs');
            });
          },
        },
      ],
      onClose: () => {
        this.#programsDismissed = true;
      },
    });
  }

  /**
   * Files outside the project (docs/03), when the user's setting `outsideFiles` is `ask` (the
   * project's `build.outside` is a list, not 'any'): the session reported paths it did not let
   * the document read (`needs: 'outside-file'`). One notice, not modal, naming each with its own
   * Allow This File and, where main offers it, Allow Its Folder…; main asks in its own dialog,
   * keeps the grant and re-opens the project, whose new `build.outside` then covers the path.
   */
  #offerOutside(): void {
    const p = this.#project;
    const allowed = p && Array.isArray(p.build.outside) ? p.build.outside : [];
    const covered = (x: string): boolean => allowed.some((a) => x === a || x.startsWith(a.endsWith('/') ? a : `${a}/`));
    const paths = !p || p.build.outside === 'any' ? [] : [...new Set(this.#diagnostics.shown.flatMap((d) => (d.needs === 'outside-file' && d.path ? [d.path] : [])))].filter((x) => !covered(x) && !this.#outsideDismissed.has(x));
    const key = paths.join('\n');
    if (key === this.#outsideShown && (paths.length === 0 || this.#notices.has('outside'))) return;
    this.#outsideShown = key;
    if (paths.length === 0) {
      this.#notices.close('outside');
      return;
    }
    void Promise.all(paths.map((x) => this.#api.project.outsideOptions(x).catch(() => ({ path: x, folder: null, caution: null })))).then((options) => {
      if (this.#outsideShown !== key) return;
      const split = (x: string): { name: string; dir: string } => ({ name: x.slice(x.lastIndexOf('/') + 1), dir: x.slice(0, x.lastIndexOf('/')) || '/' });
      const one = paths.length === 1 ? split(paths[0]!) : null;
      this.#notices.show({
        id: 'outside',
        tone: 'warning',
        text: one ? `This document reads ${one.name} in ${one.dir}, outside the project folder.` : `This document reads ${paths.length} files outside the project folder.`,
        detail: 'Your settings let a project read outside its folder only what you allow (outsideFiles: "ask").',
        rows: options.map((o) => ({
          text: o.path,
          path: o.path,
          actions: [
            { label: 'Allow This File', testId: 'outside-allow-file', closes: false, run: () => void this.#api.project.allowOutside(o.path, 'file') },
            ...(o.folder ? [{ label: 'Allow Its Folder…', testId: 'outside-allow-folder', closes: false, run: () => void this.#api.project.allowOutside(o.path, 'folder') }] : []),
          ],
        })),
        onClose: () => {
          for (const x of paths) this.#outsideDismissed.add(x);
        },
      });
    });
  }

  /** Project → Files Outside the Project…: what this project may read outside its folder, each with Remove. */
  async #showOutsideList(): Promise<void> {
    if (!this.#project) return;
    const list = await this.#api.project.outsideList();
    const any = this.#project.build.outside === 'any';
    const text = any
      ? `This project may read any file outside its folder: your settings say outsideFiles: "allow".${list.length ? ' Kept for "ask":' : ''}`
      : list.length
        ? `This project may read ${list.length === 1 ? 'this' : 'these'} outside its folder:`
        : 'This project may read nothing outside its folder.';
    this.#notices.show({
      id: 'outside-list',
      tone: 'info',
      text,
      rows: list.map((g) => ({
        text: `${g.path}${g.kind === 'folder' ? ' (the folder and everything in it)' : ''}`,
        path: g.path,
        actions: [{ label: 'Remove', testId: 'outside-remove', closes: false, run: () => void this.#api.project.removeOutside(g.path).then(() => this.#showOutsideList()) }],
      })),
    });
  }

  #coreState(s: CoreState): void {
    if (s.state === 'down') {
      this.#link.lost(s.generation);
      this.#status.set('core', 'Typesetter restarting…', `the core process exited (code ${s.code}); restarting${s.restartInMs ? ` in ${s.restartInMs} ms` : ''}`, { 'data-state': 'down' });
      this.#status.attrs('phase', { 'data-phase': 'waiting' });
    } else if (s.state === 'starting') {
      this.#status.set('core', '', '', { 'data-state': 'starting' });
    } else {
      this.#status.set('core', '', `pid ${s.pid ?? '?'}, generation ${s.generation}`, { 'data-state': 'up', 'data-generation': String(s.generation) });
    }
  }

  // ---------------------------------------------------------------- outline and problems

  #updateCurrentSection(): void {
    this.#sidebar.setCurrentOutline(currentSection(this.#outline, this.#cursor, this.#cursorHit, this.#headingTops));
  }

  /** The outline has no source lines: where the cursor is on the pages tells its section. */
  #outlineByPage(): boolean {
    return this.#outline.length > 0 && !this.#outline.some((o) => o.file !== undefined && o.line !== undefined);
  }

  /**
   * The cursor rested: if the outline has headings by page only, ask the session where the
   * cursor is (a forward search whose answer moves nothing), so that the current section
   * follows the cursor and not only the typing.
   */
  #followCursorQuietly(): void {
    if (!this.#outlineByPage()) return;
    // While typing the session says where the cursor is (forward id 0) and this never fires.
    if (this.#quietTimer) clearTimeout(this.#quietTimer);
    this.#quietTimer = setTimeout(() => {
      this.#quietTimer = null;
      const c = this.#editor.cursorPosition();
      if (!c || !this.#link.connected) return;
      const id = this.#nextId++;
      this.#quietForward.add(id);
      if (this.#quietForward.size > 16) this.#quietForward.delete(this.#quietForward.values().next().value!);
      this.#send({ type: 'forward', file: c.file, offset: c.offset, id });
    }, 400);
  }

  /**
   * Following a cursor move (docs/08 §6). The session follows the cursor by itself only when the
   * cursor's page is delivered again after an edit, so after a click or a jump in the source the
   * preview would stay where it was until the first key's pages arrive. So, with Follow on, a
   * cursor move that came with no edit (a click, the arrow keys, Go to Line, the outline, a
   * problem, the Log panel; the editor's `moved`) to another line is followed by a forward
   * request at once, ahead of the editor's `view` with the new cursor (sent 150 ms after the
   * move); while the cursor keeps moving, at most one every FOLLOW_GAP_MS and one more for where
   * it rests. Not for a cursor moved by an edit (typing, a refill, undo: the session's own follow
   * covers it), not right after an inverse search (the preview is there already). The reply is
   * shown as the session's follow: the preview scrolls only if the place is outside the middle of
   * its viewport, marks it once as a jump, and leaves alone a preview the user is scrolling.
   */
  #followCursor(file: FileId, line: number): void {
    const key = `${file}:${line}`;
    const previous = this.#followLine;
    this.#followLine = key;
    if (key === previous || !this.#preview.follow) return;
    if (performance.now() - this.#revealedAt < REVEAL_QUIET_MS) return;
    if (this.#followTimer) clearTimeout(this.#followTimer);
    const wait = this.#followSentAt + FOLLOW_GAP_MS - performance.now();
    if (wait <= 0) this.#sendFollow();
    else this.#followTimer = setTimeout(() => this.#sendFollow(), wait);
  }

  #sendFollow(): void {
    this.#followTimer = null;
    const c = this.#editor.cursorPosition();
    if (!c || !this.#link.connected || !this.#preview.follow) return;
    const id = this.#nextId++;
    this.#followForward.add(id);
    if (this.#followForward.size > 16) this.#followForward.delete(this.#followForward.values().next().value!);
    this.#followSentAt = performance.now();
    this.#send({ type: 'forward', file: c.file, offset: c.offset, id });
  }

  #forwardHit(hit: { page: number; rect: [number, number, number, number] } | undefined): void {
    if (!hit) return;
    if (this.#quietTimer) {
      clearTimeout(this.#quietTimer);
      this.#quietTimer = null;
    }
    this.#cursorHit = { page: hit.page, top: this.#preview.hitTop(hit.page, hit.rect) };
    this.#updateCurrentSection();
    if (!this.#outlineByPage()) return;
    // Headings on the cursor's page are told apart by where they are on it: measured once the
    // hits stop coming (not per keystroke; the text of the page is extracted for it).
    if (this.#topsTimer) clearTimeout(this.#topsTimer);
    this.#topsTimer = setTimeout(() => {
      this.#topsTimer = null;
      this.#measureTops(hit.page);
    }, 300);
  }

  #measureTops(page: number): void {
    const outline = this.#outline;
    const gen = this.#outlineGen;
    const on = outline.flatMap((o, i) => (o.page === page ? [i] : []));
    if (on.length === 0) return;
    void this.#preview
      .headingTops(on.map((i) => {
        const { full, bare } = headingText(outline[i]!.title);
        return { page, titles: bare && bare !== full ? [full, bare] : [full] };
      }))
      .then((tops) => {
        if (this.#outlineGen !== gen) return;
        on.forEach((i, k) => {
          this.#headingTops[i] = tops[k] ?? null;
        });
        this.#updateCurrentSection();
      });
  }

  async #outlineChosen(i: number): Promise<void> {
    const o = this.#outline[i];
    if (!o) return;
    if (o.file && o.line) {
      await this.#reveal(o.file, o.line);
      return;
    }
    // The session gave no source line: go to the page, find the heading on it, and ask the
    // session where that is (inverse search), which reveals it in the editor.
    this.#preview.goToPage(o.page);
    const { full, bare } = headingText(o.title);
    if (!(await this.#preview.locate(o.page, full)) && bare !== full && bare) await this.#preview.locate(o.page, bare);
  }

  async #problemChosen(d: Diagnostic): Promise<void> {
    if (d.file && d.line) {
      if (await this.#openFile(d.file)) this.#editor.reveal(d.file, d.line, 1, d.version);
    } else if (d.page !== undefined) this.#preview.goToPage(d.page);
  }

  // ---------------------------------------------------------------- files

  async #openFile(file: FileId): Promise<boolean> {
    if (this.#editor.show(file)) return true;
    try {
      this.#editor.open(await this.#api.fs.read(file));
      this.#closedTexts.delete(file);
      return true;
    } catch (err) {
      this.#status.set('message', `Cannot open ${file}: ${errorText(err)}`);
      return false;
    }
  }

  /**
   * Close a file's tab. Unsaved changes are saved first, by the ordinary save; if that fails the
   * tab stays and the status bar says why. The session keeps the file as it has it.
   */
  async #closeTab(file: FileId): Promise<boolean> {
    const before = this.#editor.buffers().find((b) => b.file === file);
    if (!before) return false;
    if (before.dirty) {
      const ok = await this.#save([file], false);
      const why = ok ? 'it changed while it was being saved' : (this.#saveFailed.get(file) ?? 'it could not be saved');
      if (!ok || this.#editor.buffers().find((b) => b.file === file)?.dirty) {
        this.#status.set('message', `${file} was not closed: ${why}`, '', { 'data-close-refused': file });
        return false;
      }
    }
    const text = this.#editor.buffers().find((b) => b.file === file)?.text;
    if (!this.#editor.close(file)) return false;
    if (text !== undefined) this.#closedTexts.set(file, text);
    return true;
  }

  /** File → Close Tab (⌘W): the tab on screen; with one tab or none, the window, as ⌘W always did. */
  async #closeTabCommand(): Promise<void> {
    const active = this.#editor.active;
    if (this.#editor.tabs().length <= 1 || active === null) this.#api.window.close();
    else await this.#closeTab(active);
  }

  async #reveal(file: FileId, line: number, column?: number): Promise<void> {
    if (await this.#openFile(file)) this.#editor.reveal(file, line, column);
  }

  /** A place the preview pointed at (inverse search): the preview is there already, so the cursor's move there is not followed. */
  async #revealFromPreview(file: FileId, line: number, column?: number): Promise<void> {
    this.#revealedAt = performance.now();
    await this.#reveal(file, line, column);
    this.#revealedAt = performance.now();
  }

  #editorChanged(): void {
    const buffers = this.#editor.buffers();
    const dirty = buffers.some((b) => b.dirty);
    if (dirty !== this.#dirty) {
      this.#dirty = dirty;
      this.#api.window.setDirty(dirty);
    }
    if (dirty && this.#settings.editor.autosave === 'delay') this.#scheduleAutosave();
    const active = buffers.find((b) => b.file === this.#editor.active);
    this.#sidebar.setActive(active?.file ?? null);
    if (active) {
      const f = describeFormat(active.format);
      this.#status.set('format', `${f.encoding} · ${f.eol}`);
    } else this.#status.set('format', '');
    // Problem lines follow the text as it is edited; redrawn when the typing pauses.
    if (this.#problemsTimer) clearTimeout(this.#problemsTimer);
    this.#problemsTimer = setTimeout(() => this.#sidebar.refreshProblems(), 300);
  }

  #scheduleAutosave(): void {
    if (this.#autosaveTimer) clearTimeout(this.#autosaveTimer);
    this.#autosaveTimer = setTimeout(() => {
      this.#autosaveTimer = null;
      void this.#autosave();
    }, this.#settings.editor.autosaveDelayMs);
  }

  /** Autosave: every modified buffer, never over a file changed on disk (that is offered instead). */
  async #autosave(): Promise<void> {
    if (!this.#dirty || this.#settings.editor.autosave === 'off') return;
    await this.#save(null, true);
  }

  /**
   * Save the given files (null: every modified buffer). True if everything was saved. A file
   * changed on disk since it was read is not overwritten: the user is asked in a notice (and an
   * autosave just leaves it, the notice stays).
   */
  async #save(files: FileId[] | null, auto: boolean): Promise<boolean> {
    while (this.#saving) await this.#saving;
    const run = (async () => {
      let ok = true;
      for (const b of this.#editor.buffers()) {
        if (!b.dirty || (files && !files.includes(b.file))) continue;
        const text = b.text;
        const result = await this.#api.fs.write(b.file, text, b.format, b.stamp);
        if (result.ok) {
          this.#saveFailed.delete(b.file);
          this.#editor.markSaved(b.file, text, result.stamp);
          this.#status.set('message', auto ? `saved ${b.file} automatically` : `saved ${b.file}`, '', { 'data-saved': String(Date.now()) });
        } else if (result.reason === 'conflict') {
          ok = false;
          this.#saveFailed.set(b.file, 'it changed on disk, so it was not saved');
          void this.#offerDisk(b.file, 'save');
        } else {
          ok = false;
          this.#saveFailed.set(b.file, `it was not saved (${result.message})`);
          this.#notices.show({ id: `save:${b.file}`, tone: 'error', text: `${b.file} was not saved.`, detail: result.message });
        }
      }
      return ok;
    })();
    this.#saving = run;
    try {
      return await run;
    } finally {
      this.#saving = null;
    }
  }

  /**
   * Files changed on disk by another program (main's watcher). A clean buffer follows the disk;
   * a modified one is offered the choice; either way the session hears of it (docs/03 §2: a
   * change on disk to an open file is the client's to resolve and then report).
   */
  async #filesChanged(paths: FileId[], listing: boolean): Promise<void> {
    if (listing && this.#project) this.#sidebar.setFiles(await this.#api.project.files(), this.#project.main);
    const open = new Map(this.#editor.buffers().map((b) => [b.file, b]));
    for (const file of paths) {
      const b = open.get(file);
      if (!b) {
        await this.#closedChanged(file);
        continue;
      }
      const read = await this.#api.fs.read(file).catch(() => null);
      if (!read) {
        this.#notices.show({ id: `disk:${file}`, tone: 'warning', text: `${file} was deleted or moved on disk.`, detail: 'Your text is still here; saving writes it back.' });
        continue;
      }
      const now = this.#editor.buffers().find((x) => x.file === file);
      if (!now) continue;
      if (read.text === now.text) {
        // Same text (our own save, or the same change made elsewhere): only the stamp is new.
        this.#editor.markSaved(file, read.text, read.stamp);
        continue;
      }
      if (!now.dirty) {
        this.#editor.reload(read);
        this.#status.set('message', `${file} changed on disk and was reloaded`, '', { 'data-reloaded': file });
      } else void this.#offerDisk(file, 'watch');
    }
  }

  /**
   * A file whose tab was closed changed on disk. The session has the editor's text of it (it
   * does not watch a file the client has sent), so it gets the disk's, whole, at a new version,
   * as it would have through the open buffer.
   */
  async #closedChanged(file: FileId): Promise<void> {
    const had = this.#closedTexts.get(file);
    if (had === undefined) return;
    const read = await this.#api.fs.read(file).catch(() => null);
    if (this.#editor.buffers().some((b) => b.file === file)) {
      this.#closedTexts.delete(file);
      return;
    }
    if (!read || read.text === had) return;
    this.#closedTexts.set(file, read.text);
    const version = this.#editor.baseVersion(file) + 1;
    this.#editor.setBaseVersion(file, version);
    this.#epochAtChange = this.#epoch;
    this.#send({ type: 'files', changes: [{ file, version, text: fileBytes(read.text, read.format) }] });
  }

  /** The buffer and the disk disagree and the buffer has unsaved changes: ask, in a notice. */
  async #offerDisk(file: FileId, why: 'save' | 'watch'): Promise<void> {
    const read = await this.#api.fs.read(file).catch(() => null);
    this.#notices.show({
      id: `disk:${file}`,
      tone: 'warning',
      text: `${file} was changed on disk${why === 'save' ? ', so it was not saved' : ' while you were editing it'}.`,
      detail: 'Keep your version (saving will overwrite the file), or load the version on disk (your changes can be undone).',
      sticky: true,
      actions: [
        {
          label: 'Keep Mine',
          testId: 'disk-keep',
          run: () => {
            if (read) this.#editor.keep(file, read.stamp);
          },
        },
        {
          label: 'Load from Disk',
          testId: 'disk-load',
          run: () => {
            if (read) this.#editor.reload(read);
          },
        },
      ],
    });
  }

  // ---------------------------------------------------------------- links, export

  async #openExternal(url: string): Promise<void> {
    const result = await this.#api.shell.openExternal(url);
    this.#status.set('message', result === 'opened' ? `opened ${url}` : result === 'copied' ? 'address copied' : result === 'refused' ? `this link cannot be opened: ${url}` : '', '', { 'data-link': result });
  }

  async #export(): Promise<void> {
    if (!this.#project?.main) return;
    const to = await this.#api.project.exportDialog();
    if (!to) return;
    const id = this.#nextId++;
    this.#exports.set(id, { to, started: Date.now() });
    this.#notices.show({ id: 'export', tone: 'info', text: `Exporting ${basename(to)}…`, detail: 'A clean build with the engine in its ordinary mode; the preview carries on.', sticky: true });
    this.#send({ type: 'export', to, engine: 'wasm', id });
  }

  #exported(m: Extract<Reply, { type: 'export' }>): void {
    const job = this.#exports.get(m.id);
    if (!job) return;
    this.#exports.delete(m.id);
    const secs = ((Date.now() - job.started) / 1000).toFixed(1);
    const path = m.path ?? job.to;
    if (m.ok) {
      this.#notices.show({
        id: 'export',
        tone: 'info',
        text: `Exported ${basename(path)}`,
        detail: `in ${secs} s`,
        timeoutMs: 30_000,
        actions: [{ label: REVEAL_LABEL, testId: 'export-reveal', run: () => void this.#api.shell.reveal(path) }],
      });
    } else {
      const why = m.diagnostics.filter((d) => d.severity === 'error').map((d) => `${d.message}${d.file ? ` (${d.file}${d.line ? `:${d.line}` : ''})` : ''}`);
      this.#notices.show({ id: 'export', tone: 'error', text: `${basename(job.to)} was not exported.`, detail: why.slice(0, 3).join('; ') || 'The session gave no reason.' });
    }
  }

  // ---------------------------------------------------------------- commands

  async #command(cmd: MenuCommand): Promise<void> {
    switch (cmd) {
      case 'save':
        if (this.#editor.active) await this.#save([this.#editor.active], false);
        break;
      case 'save-all':
        await this.#save(null, false);
        break;
      case 'export-pdf':
        await this.#export();
        break;
      case 'typeset-from-scratch':
        this.#send({ type: 'clear-cache' });
        this.#status.set('message', 'typesetting from scratch');
        break;
      case 'toggle-sidebar':
        this.#saveSettings({ ui: { ...this.#settings.ui, sidebar: !this.#settings.ui.sidebar } });
        this.#applyLayout();
        break;
      case 'swap-panes':
        this.#saveSettings({ ui: { ...this.#settings.ui, swapped: !this.#settings.ui.swapped } });
        this.#applyLayout();
        break;
      case 'show-files':
      case 'show-outline':
      case 'show-problems': {
        const tab = cmd === 'show-files' ? 'files' : cmd === 'show-outline' ? 'outline' : 'problems';
        if (!this.#settings.ui.sidebar) this.#saveSettings({ ui: { ...this.#settings.ui, sidebar: true } });
        this.#sidebar.select(tab, true);
        this.#applyLayout();
        break;
      }
      case 'focus-editor':
        this.#editor.focus();
        break;
      case 'focus-preview':
        this.#preview.focus();
        break;
      case 'find-editor':
        this.#editor.command('find');
        break;
      case 'find-preview':
        this.#preview.command('find');
        break;
      case 'rewrap-paragraph':
        this.#editor.command('rewrap-paragraph');
        break;
      case 'rewrap-file':
        this.#editor.command('rewrap-file');
        break;
      case 'outside-files':
        await this.#showOutsideList();
        break;
      case 'forward-search': {
        const c = this.#editor.cursorPosition();
        if (c) this.#send({ type: 'forward', file: c.file, offset: c.offset, id: this.#nextId++ });
        break;
      }
      case 'toggle-follow':
        this.#preview.command('toggle-follow');
        break;
      case 'zoom-in':
      case 'zoom-out':
      case 'zoom-actual':
      case 'zoom-fit-width':
      case 'zoom-fit-page':
        this.#preview.command(cmd);
        break;
    }
  }
}

function basename(p: string): string {
  return p.split(/[\\/]/).pop() ?? p;
}

function errorText(err: unknown): string {
  return (err as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
}
