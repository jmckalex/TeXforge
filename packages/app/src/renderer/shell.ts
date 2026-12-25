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

import type { ClientMessage, Definition, Diagnostic, FileChange, FileId, Reply, SessionMessage, Status, Structure, View } from '@texforge/protocol';
import {
  packageFileOf,
  type AiSettings,
  type CoreState,
  type EditorMenuTarget,
  type FileEntry,
  type FileOpResult,
  type FileStamp,
  type FileTarget,
  type MainSource,
  type MenuCommand,
  type ProjectInfo,
  type RendererSettings,
  type RunSwitch,
  type SaveAsRequest,
  type TexforgeApi,
  type UpdateChoice,
  type UpdateDownloadState,
} from '../shared/api.ts';
import { isUnder, movedPath } from '../shared/file-names.ts';
import type { LastPages, PreviewPlace, SessionView } from '../shared/project-tools-api.ts';
import { mayFallBack, preambleKey, runNeedInLog, runNeedOf, type RunNeed } from '../shared/engine-fallback.ts';
import { automaticEngine, ENGINE_NAMES } from '../shared/engine-menu.ts';
import { sessionFactsOf } from '../shared/report.ts';
import { engineForFile, engineInfo, isTexSource, pathKey, resolveRoot, texFacts, wantsDeep, type TexFacts } from '../shared/standalone.ts';
import { decodeText, describeFormat, type TextFormat } from '../shared/text-format.ts';
import { requestFor, type TexFileAnswer } from '../shared/tex-files-api.ts';
import { TexFilePicker } from './tex-file-picker.ts';
import { append, clear, h } from './dom.ts';
import { documentApiOf, type DocumentApi } from './document-api.ts';
import { DocumentSessions } from './document-sessions.ts';
import { fileBytes } from './edits.ts';
import { HeldDiagnostics } from './held-diagnostics.ts';
import { keptPages, LastPagesKeeper, LastSessionMark, sameDocument } from './last-pages.ts';
import { Notices } from './notices.ts';
import { PictureLinks, type PictureEditor } from './picture-links.ts';
import { TableLinks, type TableEditor } from './table-links.ts';
import { currentProjectTools } from './project-tools/controller.ts';
import { AssistantLink, type AssistantEditor } from './assistant-link.ts';
import { currentSection, effectiveWrap, headingText, type CursorHit } from './outline.ts';
import type { PeekRequest } from '@texforge/preview/pane';
import { fileOfPageText, type PageText } from '@texforge/editor';
import type { EditorPane, EditorPaneFactory, PreviewPane, PreviewPaneFactory, ReferencePreviewAnswer, ReferencePreviewRequest } from './panes.ts';
import type { SessionLink } from './session-link.ts';
import { restoreView, SessionViewKeeper, type RestoreHost } from './session-view.ts';
import { ShellExtras } from './extras.ts';
import { firstError, PreviewProgress } from './preview-progress.ts';
import { GRAPHICS_DRAWN_BY, graphicsFileKind } from '../shared/graphics.ts';
import { Sidebar } from './sidebar.ts';
import { SideBars } from './side-bars.ts';
import { panelSeen, toggleAi, type PanelId, type Place } from '../shared/panels.ts';
import { sectionAbove } from './ai/context.ts';
import { AiDock, type AiEditor } from './ai/dock.ts';
import { StatusBar } from './statusbar.ts';
import { describeStatus, StatusPresenter, type StatusWords } from './status-words.ts';
import { downloadNotice, offerNotice, progressWords } from './update-notices.ts';
import { TABLE_EDITOR, TIKZ_EDITOR } from '../shared/features.ts';

export interface ShellFactories {
  editor: EditorPaneFactory;
  preview: PreviewPaneFactory;
}

type EngineFields = Pick<ProjectInfo, 'engine' | 'engineSource' | 'engineFound'>;
type WindowDocument = { main: FileId; mainSource: MainSource; facts: TexFacts | null } & EngineFields;

/** The engine a project or document is typeset with, and why; the optional fields only when set. */
function engineOf(x: EngineFields): EngineFields {
  return { engine: x.engine, engineSource: x.engineSource, ...(x.engineFound ? { engineFound: x.engineFound } : {}) };
}

/** A document of a project, as the window's maps of engines runs asked for key it. */
const runKey = (root: string, file: FileId): string => `${root}\n${file}`;

/** The switch main remembers for `file` from an earlier window (`ProjectInfo.runEngines`), paths compared as the disk does. */
function rememberedRun(info: ProjectInfo, file: FileId): RunSwitch | undefined {
  const k = pathKey(file);
  for (const [f, run] of Object.entries(info.runEngines ?? {})) if (pathKey(f) === k) return run;
  return undefined;
}

/** `keys` (of `runKey`) for documents under the entry `from` of `root`, as they are after it became `to`. */
function movedRunKeys<V>(entries: Iterable<[string, V]>, root: string, from: FileId, to: FileId): Array<[string, V]> {
  const out: Array<[string, V]> = [];
  for (const [k, v] of entries) {
    const file = k.startsWith(`${root}\n`) ? k.slice(root.length + 1) : null;
    const next = file === null ? null : movedPath(file, from, to);
    out.push([next === null ? k : runKey(root, next), v]);
  }
  return out;
}

/** Request ids the shell uses (forward search, export); the preview counts its own from 1. */
const FIRST_SHELL_ID = 1_000_000;
/** Follow requests for a moving cursor: at most one this often (ms), and one for where it rests. */
const FOLLOW_GAP_MS = 300;
/** A cursor move this soon (ms) after an inverse search put it there is not followed. */
const REVEAL_QUIET_MS = 1000;

/** The bytes a rename gives the session of files not open (#moved); past this, it reads them from disk. */
const MOVED_BYTES = 64 * 1024 * 1024;
/** How long a newly opened project's typesetting waits for its last session's pages to be read (last-pages.ts). */
const LAST_PAGES_WAIT_MS = 300;

const mac = typeof navigator !== 'undefined' && /Mac/i.test(navigator.platform);
const REVEAL_LABEL = mac ? 'Show in Finder' : /Win/i.test(typeof navigator !== 'undefined' ? navigator.platform : '') ? 'Show in Explorer' : 'Show in Folder';

export class Shell {
  readonly #api: TexforgeApi;
  /** A session for each document the window keeps; the shown one's talks to the panes. */
  readonly #sessions: DocumentSessions;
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
  /** The two side bars, where the panels are (side-bars.ts). */
  #sides!: SideBars;
  /** The AI side bar's panel (ai/dock.ts, docs/27), and the project's APA 7th switch (kept with the view). */
  #ai: AiDock | null = null;
  #apa7 = false;
  #status!: StatusBar;
  #notices!: Notices;
  #presenter!: StatusPresenter;
  /** What the preview says while it has no page (preview-progress.ts). */
  #progress!: PreviewProgress;
  #editor!: EditorPane;
  /** The command registry's toolbar, Log panel, palettes and keys (extras.ts). */
  #extras: ShellExtras | null = null;
  #pictures: PictureLinks | null = null;
  #tables: TableLinks | null = null;
  /** A connected AI assistant (assistant-link.ts, docs/23 §8). */
  #assistant: AssistantLink | null = null;
  #preview!: PreviewPane;

  #view: View = { type: 'view', pages: null, cursor: null, follow: true };
  /** Highest epoch seen; and the highest when the last change was sent (docs/03 §4). */
  #epoch = -1;
  #epochAtChange = -1;
  #lastStatus: Status | null = null;
  #dirty = false;
  /** Whether main was last told that a read-only tab is on screen (File → Save is disabled then). */
  #readOnlyTold = false;
  /** File → Open TeX Installation File…'s field (tex-file-picker.ts). */
  #texFilePicker: TexFilePicker | null = null;
  /** This window's saves of `ui` still on their way to main (#setUi). */
  #uiWrites = 0;
  /** `ui` changed here and not yet saved: an edge or a divider being dragged. */
  #uiUnsaved: Partial<RendererSettings['ui']> = {};
  /** This window's saves of the AI side bar's favorites still on their way to main (#setFavorites). */
  #favoriteWrites = 0;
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
  /** Forward searches for a reference's hover preview (#referencePreview), by id: answered here, never shown. */
  #peekForward = new Map<number, (hit: { page: number; rect: [number, number, number, number] } | null) => void>();
  /** `definition` requests for the editor's hover over a command (#definition), by id. */
  #definitions = new Map<number, (d: Definition | null) => void>();
  #quietTimer: ReturnType<typeof setTimeout> | null = null;
  /** Forward requests that follow a cursor move the user made (#followCursor): shown as the session's own follow. */
  #followForward = new Set<number>();
  #followTimer: ReturnType<typeof setTimeout> | null = null;
  #followSentAt = -Infinity;
  /** Where the cursor was when it was last followed, or last rested (`file:offset`). */
  #followAt: string | null = null;
  /** When the editor last revealed a place the preview pointed at (inverse search). */
  #revealedAt = -Infinity;
  /** What the status bar was last told of a drag over the pages. */
  #dragSaid = '';
  /** The top of each outline heading on its page, found by its text (measured for the cursor's page when the cursor rests). */
  #headingTops: Array<number | null> = [];
  #topsTimer: ReturnType<typeof setTimeout> | null = null;
  /** Counts outlines that differ (in titles or pages) from the one before. */
  #outlineGen = 0;
  /** Page labels by index, for the outline ('iv', '12'). */
  #labels = new Map<number, string>();
  #autosaveTimer: ReturnType<typeof setTimeout> | null = null;
  #saving: Promise<boolean> | null = null;
  /** File → Save As… is under way: no autosave meanwhile (it would write the tab's old file). */
  #savingAs = false;
  /** The encoding and line ends of each file of the TeX installation read for a read-only tab (Save As… writes its copy so). */
  readonly #readOnlyFormats = new Map<string, TextFormat>();
  /** Why the last save of a file failed (for the status bar when a tab cannot close). */
  readonly #saveFailed = new Map<FileId, string>();
  /** The text the session has of each file whose tab was closed (it follows the disk for them: #closedChanged). */
  readonly #closedTexts = new Map<FileId, string>();
  #problemsTimer: ReturnType<typeof setTimeout> | null = null;
  /** The `.bib` file whose entries the Outline shows (the file on screen), and the pause before it is read again. */
  #bibFile: FileId | null = null;
  #bibTimer: ReturnType<typeof setTimeout> | null = null;
  /** The project as main last sent it; `#project` is the same with the document the window typesets. */
  #fromMain: ProjectInfo | null = null;
  /**
   * The document the window typesets (docs/01 §4): main's choice when the project opens, then the
   * document of its own whose tab was last shown (#considerDocument). `facts`: what the window
   * read from it, for its engine when the project's settings change; null for main's choice.
   */
  #document: WindowDocument | null = null;
  /**
   * The document shown before a graphics file's tab (docs/21), to come back to with a tab that is
   * not one; undefined while no graphics file is shown.
   */
  #beforeGraphics: WindowDocument | null | undefined = undefined;
  /** The project files the document shown reads (its session's `structure`). */
  #inputs: FileId[] = [];
  /**
   * Engines a run asked for (#checkRun, shared/engine-fallback.ts), by project and document
   * (`runKey`): in place of the automatic choice of pdfTeX while the window lives, made here or
   * taken from main's memory of an earlier window (#afterRuns). Each document is switched once,
   * until the switch is forgotten.
   */
  readonly #runEngines = new Map<string, EngineFields>();
  /** The errors #checkRun last read for each document, so that the same ones are not read again (nor their log fetched). */
  readonly #runChecked = new Map<string, string>();
  /** Documents whose switch remembered by main this window has forgotten (main is told; its project may still carry it). */
  readonly #runForgotten = new Set<string>();
  /** The tab #considerDocument last looked at, and its timer for a file being edited into a document. */
  #consideredTab: FileId | null = null;
  /** The tab the status bar's wrap field was last shown for (none for a graphics file's). */
  #wrapShownFor: FileId | null = null;
  #documentTimer: ReturnType<typeof setTimeout> | null = null;
  readonly #documents: DocumentApi;
  /** The programs notice (#offerPrograms): what it says, and whether the user closed it. */
  #programsShown = '';
  #programsDismissed = false;
  /** The MiKTeX package offered (#offerMiktex), the one being installed, and those whose offer was closed. */
  #miktexShown = '';
  #miktexBusy: string | null = null;
  readonly #miktexDismissed = new Set<string>();
  /** Outside paths whose notice the user closed (shown again for a new path). */
  #outsideDismissed = new Set<string>();
  #outsideShown = '';
  /** The files the side bar lists (main's listing, as last asked for). */
  #listing: FileEntry[] = [];
  /** The window as it was left, kept per project (session-view.ts); kept only once it has been put back. */
  readonly #viewKeeper: SessionViewKeeper;
  #viewRestored = false;
  /** The preview's place as kept, until the preview has a place of its own to give. */
  #restoredPreview: PreviewPlace | null = null;
  /** The last session's pages: kept after a settled run, shown when the project is opened again (last-pages.ts). */
  readonly #pagesKeeper: LastPagesKeeper;
  readonly #lastSession = new LastSessionMark();

  constructor(api: TexforgeApi, links: (slot: number) => SessionLink, factories: ShellFactories) {
    this.#api = api;
    this.#documents = documentApiOf(api);
    this.#factories = factories;
    const made = new Map<number, SessionLink>();
    this.#sessions = new DocumentSessions({
      link: (slot) => {
        let l = made.get(slot);
        if (!l) made.set(slot, (l = links(slot)));
        return l;
      },
      connect: (slot) => this.#api.core.connect(slot),
      disconnect: (slot) => this.#api.core.disconnect(slot),
      deliver: (m) => this.#receive(m),
      buffers: () =>
        this.#editor
          .buffers()
          .filter((b) => b.version > 0)
          .map((b) => ({ file: b.file, version: b.version, text: fileBytes(b.text, b.format) })),
      buffer: (file) => {
        const b = this.#editor.buffers().find((x) => x.file === file);
        return b ? { version: b.version, text: fileBytes(b.text, b.format) } : null;
      },
      view: () => {
        this.#view = { ...this.#view, follow: this.#preview.follow };
        return this.#view.cursor || this.#view.pages ? this.#view : null;
      },
      changed: () => {
        this.#epochAtChange = this.#epoch;
      },
      switched: () => this.#documentSwitched(),
      shown: (slot) => this.#api.core.show(slot),
      restarted: () => this.#status.set('message', 'The typesetter restarted; your text is safe', '', { 'data-reopened': String(Date.now()) }),
      top: () => this.#view.pages?.first ?? null,
      goTo: (page) => this.#preview.goToPage(page),
    });
    this.#viewKeeper = new SessionViewKeeper({
      current: () => {
        const view = this.#currentView();
        return view && this.#project ? { root: this.#project.root, view } : null;
      },
      save: (root, view) => this.#api.projectTools.setSessionView(root, view),
    });
    this.#pagesKeeper = new LastPagesKeeper({
      snapshot: () => {
        const s = this.#sessions.snapshot();
        return s ? { root: s.doc.root, doc: { main: s.doc.main, engine: s.doc.engine, build: s.doc.build }, messages: s.messages } : null;
      },
      save: (root, pages) => this.#api.projectTools.saveLastPages(root, pages),
    });
  }

  async start(root: HTMLElement): Promise<void> {
    this.#settings = await this.#api.settings.get();
    this.#build(root);

    this.#api.on('project', (info) => void this.#projectFromMain(info));
    this.#api.on('command', (cmd) => void this.#command(cmd));
    this.#api.on('core-state', (s) => this.#coreState(s));
    this.#api.on('release-session', (slot) => this.#sessions.release(slot));
    // Edit → Edit Picture's windows: their Apply and their closing (picture-links.ts, docs/22 §3)
    this.#pictures = new PictureLinks({
      api: this.#api,
      editor: () => this.#editor as unknown as Partial<PictureEditor>,
      slot: () => this.#sessions.shownSlot,
      main: () => this.#project?.main ?? null,
      notice: (text, tone) => this.#notices.show({ id: 'picture', tone, text, timeoutMs: 8000 }),
      // the preview's right click on a picture: its file shown at the picture, as an inverse search shows a place
      reveal: (file, line, column) => this.#revealFromPreview(file, line, column),
    });
    // Edit → Table → Edit Table's windows: their Apply and their closing (table-links.ts, docs/25 §5)
    this.#tables = new TableLinks({
      api: this.#api,
      editor: () => this.#editor as unknown as Partial<TableEditor>,
      slot: () => this.#sessions.shownSlot,
      main: () => this.#project?.main ?? null,
      notice: (text, tone) => this.#notices.show({ id: 'table', tone, text, timeoutMs: 8000 }),
      addPackage: (pkg) => this.#extras?.addTablePackage(pkg) ?? Promise.resolve({ error: 'the window is not ready' }),
      renameLabel: (key, to) => currentProjectTools()?.rename.offer('label', key, to),
    });
    // An AI assistant connected through main (assistant-link.ts): the indicator, its reads and edits
    this.#assistant = new AssistantLink({
      api: this.#api,
      editor: () => this.#editor as unknown as Partial<AssistantEditor>,
      bar: this.#status.element,
      notice: (n) => this.#notices.show(n),
      closeNotice: (id) => this.#notices.close(id),
      snapshot: () => this.#sessions.snapshot(),
      diagnostics: () => this.#diagnostics.shown,
      send: (m) => this.#send(m),
      nextId: () => this.#nextId++,
      changeEpoch: () => this.#epochAtChange,
      readFile: (file) => this.#api.fs.read(file),
      sideBar: () => this.#ai?.own() ?? null,
    });
    this.#api.on('settings', (s) => this.#applySettings(s));
    // Claude Code has listed its models: their names with the versions; nothing else changes
    this.#api.on('claude-models', (models) => {
      const { ai } = this.#settings;
      this.#settings = { ...this.#settings, ai: { ...ai, backends: ai.backends.map((b) => (b.kind === 'claude-code' ? { ...b, models } : b)) } };
      this.#ai?.settingsChanged();
    });
    this.#api.on('files-changed', (c) => void this.#filesChanged(c.paths, c.listing));
    this.#api.on('open-file', (file) => void this.#projectReady.then(() => this.#openFile(file)));
    this.#api.on('reveal-file', ({ file, line }) => void this.#projectReady.then(() => this.#reveal(file, line)));
    // Help → Report a Problem… (main/report.ts): the document, its engine and the errors shown
    this.#api.on('session-facts-wanted', ({ nonce }) => this.#api.commands.sessionFacts(nonce, sessionFactsOf(this.#project, this.#diagnostics.shown, this.#lastStatus)));
    this.#api.on('update-available', (u) => this.#notices.show(offerNotice(u, this.#answerUpdate)));
    this.#api.on('update-download', (s) => this.#updateDownload(s));
    this.#api.on('save-and-close', () => {
      void this.#save(null, false).then((ok) => {
        if (ok) this.#api.window.closeAfterSave();
      });
    });
    // Autosave when the window loses focus (docs/09 §7), if that is the mode.
    window.addEventListener('blur', () => {
      if (this.#settings.editor.autosave === 'focus') void this.#autosave();
      this.#viewKeeper.flush();
    });
    // The window as it is left, and the pages a run settled on last, kept as it closes.
    window.addEventListener('beforeunload', () => {
      this.#viewKeeper.flush();
      this.#pagesKeeper.flush();
    });

    const project = await this.#api.project.current();
    if (project) await this.#projectFromMain(project);
    else await this.#showWelcome();
  }

  // ---------------------------------------------------------------- layout

  #build(root: HTMLElement): void {
    this.#sidebar = new Sidebar({
      openFile: (file) => void this.#openFile(file),
      outline: (i) => void this.#outlineChosen(i),
      bibEntry: (row) => void this.#reveal(this.#bibFile ?? '', row.line, row.column),
      problem: (d) => void this.#problemChosen(d),
      lineOf: (d) => (d.file && d.line !== undefined ? this.#editor.lineNow(d.file, d.line, d.version) : d.line),
      problemExtra: (d) => this.#extras?.problemExtra(d) ?? null,
      fileMenu: (t) => void this.#fileMenu(t),
      rename: (path, name) => this.#renameEntry(path, name),
      trash: (t) => void this.#trashEntry(t.path),
      foldersChanged: () => this.#viewKeeper.changed(),
    });
    this.#status = new StatusBar();
    this.#notices = new Notices();
    this.#presenter = new StatusPresenter((w) => this.#showWords(w));
    this.#progress = new PreviewProgress(
      {
        show: (view) => this.#preview?.progress?.(view),
        problems: () => void this.#command('show-problems'),
        log: () => this.#extras?.showLog(firstError(this.#diagnostics.shown)),
      },
      { hidden: () => document.hidden },
    );
    document.addEventListener('visibilitychange', () => this.#progress.visibility());
    this.#editorEl = h('section', { class: 'pane editor-pane', 'data-testid': 'editor-pane' });
    this.#previewEl = h('section', { class: 'pane preview-pane', 'data-testid': 'preview-pane' });
    const splitter = h('div', { class: 'splitter', role: 'separator', 'aria-orientation': 'vertical', 'aria-label': 'Resize', tabindex: 0, 'data-testid': 'splitter' });
    this.#panes = h('main', { class: 'panes' }, this.#editorEl, splitter, this.#previewEl);
    // the welcome screen takes the panes' place, under the same notices (an update offered while
    // only it is open: main/updates.ts), which stay when a project opens in the window
    this.#welcome = h('div', { class: 'welcome', 'data-testid': 'welcome', hidden: true });
    this.#column = h('div', { class: 'column' }, this.#notices.element, this.#panes, this.#welcome);
    this.#workspace = h('div', { class: 'workspace' }, this.#column);
    this.#app = h('div', { class: 'app', 'data-testid': 'app' }, this.#workspace, this.#status.element);
    this.#sides = new SideBars(
      {
        workspace: this.#workspace,
        app: this.#app,
        ui: () => this.#settings.ui,
        setUi: (patch, save) => this.#setUi(patch, save),
        hasProject: () => this.#project !== null,
        parts: (tab) => this.#sidebar.parts(tab),
        keeping: (change) => this.#sidebar.keeping(change),
        aiMoved: () => this.#ai?.closeMenu(),
        menu: (target) => this.#api.window.panelMenu(target).catch(() => null),
        say: (words) => this.#status.flash(words),
      },
      this.#column,
    );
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
        this.#viewKeeper.changed();
        this.#cursor = { file, line };
        if (file === this.#bibFile) this.#sidebar.setBibCurrentLine(line);
        // (where the cursor rests, typing included: the session follows an edit itself)
        this.#followAt = this.#cursorPlace() ?? `${file}:${line}`;
        this.#updateCurrentSection();
        this.#followCursorQuietly();
        this.#ai?.placeChanged();
      },
      moved: (file, line) => {
        this.#followCursor(file, line);
        this.#ai?.placeChanged();
      },
      heldChanged: () => this.#showDiagnostics(this.#diagnosticsEpoch),
      referencePreview: (r) => this.#referencePreview(r),
      definition: (name) => this.#definition(name),
      fixes: (d) => this.#extras?.fixActions(d) ?? [],
      // a table pasted into a file other than the main one: booktabs in the main file's preamble
      addPackage: async (pkg) => (this.#extras ? this.#extras.addPackage(pkg) : { error: 'the window is not ready' }),
      // a .bib file's own checks, listed with the session's problems; a "cited here" mark's place
      bibProblems: (file, items) => this.#sidebar.setFileProblems(file, items),
      // ChkTeX's warnings on a TeX file: listed apart from TeX's own
      lintProblems: (file, items) => this.#sidebar.setLintProblems(file, items),
      openAt: (file, line) => void this.#reveal(file, line),
      // a right click on \usepackage{…}, a label or a citation key: main's menu, then what was chosen
      contextMenu: (target, place) => void this.#contextMenu(target, place),
      // a click on an open picture's gutter mark: its window comes forward
      pictureMark: (id) => this.#pictures?.focus(id),
      tableMark: (id) => this.#tables?.focus(id),
      // a file of the TeX installation, read-only (the editor's own commands)
      openInstallationFile: (what, line) => void this.openInstallationFile(what, line),
    });
    this.#preview = this.#factories.preview({
      send: (m) => {
        if (m.type === 'view') {
          this.#view = { ...this.#view, pages: m.pages, follow: m.follow };
          this.#send(this.#view);
          this.#lastSession.view(m.pages);
          this.#viewKeeper.changed();
        } else this.#send(m);
      },
      reveal: (file, line, column) => this.#revealFromPreview(file, line, column),
      select: (page) => this.#selectFromPage(page),
      openExternal: (url) => void this.#openExternal(url),
      mapLine: (file, line, from, to) => this.#editor.mapLine(file, line, from, to),
      pagesShown: (state) => this.#progress.pages(state),
      // a right click on a page: Edit Picture for a picture there (picture-links.ts, through SyncTeX);
      // none while the TikZ editor is held back (shared/features.ts)
      contextMenu: (point) => {
        if (!TIKZ_EDITOR || !this.#pictures) return false;
        void this.#pictures.previewMenu(point);
        return true;
      },
    });
    this.#editor.mount(this.#editorEl);
    this.#preview.mount(this.#previewEl);
    this.#previewEl.append(this.#lastSession.element);
    this.#ai = this.#aiDock();
    // a scroll in either pane (no event crosses the editor's shadow root but these): the view is kept
    for (const type of ['wheel', 'pointerup', 'keyup'] as const) this.#panes.addEventListener(type, () => this.#viewKeeper.changed(), { passive: true, capture: true });
    this.#extras = new ShellExtras({
      api: this.#api,
      editor: this.#editor,
      editorEl: this.#editorEl,
      column: this.#column,
      notices: this.#notices,
      send: (m) => this.#send(m),
      project: () => this.#project,
      settings: () => this.#settings,
      reveal: (file, line, column) => this.#reveal(file, line, column),
      problemsChanged: () => this.#showDiagnostics(this.#diagnosticsEpoch),
      closeTab: () => void this.#closeTabCommand(),
      cycleTab: (step) => this.#editor.cycle(step),
      editPicture: () => void this.#pictures?.editAtCursor(),
      editTable: () => (TABLE_EDITOR ? void this.#tables?.editAtCursor() : undefined),
      newPicture: () => void this.#pictures?.newAtCursor(),
      newDiagram: (template) => void this.#pictures?.newAtCursor(template),
      newPlot: () => void this.#pictures?.newPlotAtCursor(),
      openTexFile: () => this.#texFilePicker?.show(),
      fitEditor: () => this.#fitEditor(),
    });
    this.#texFilePicker = new TexFilePicker({
      complete: (prefix) => this.#api.texFiles.complete(prefix),
      open: async (name) => {
        const r = await this.#readInstallationFile(name);
        if (!r.ok) return r.message;
        return this.#editor.openReadOnly?.({ key: r.path, name: r.name, shown: r.shown, text: r.text }) ? null : 'The editor cannot show it.';
      },
    });
    document.body.append(this.#texFilePicker.element);
    // a page loaded again in the same window (another project) starts with no read-only tab
    this.#api.texFiles.shown(false);
    this.#applySettings(this.#settings);
    this.#status.set('core', '', '', { 'data-state': 'starting' });
  }

  /** The AI side bar, made when it is first opened, and what it asks of the window. */
  #aiDock(): AiDock {
    return new AiDock({
      api: this.#api,
      editor: this.#editor as EditorPane & AiEditor,
      mount: this.#sides.aiPanel,
      settings: () => this.#settings,
      setAi: (patch) => this.#chooseModel(patch),
      setFavorites: (favorites) => this.#setFavorites(favorites),
      project: () => this.#project,
      files: () => this.#listing,
      mainFile: () => this.#mainMark(),
      section: (file, line) => sectionAbove(this.#outline, file, line),
      problems: () => this.#diagnostics.shown,
      opened: (file) => void this.#closedTexts.delete(file),
      reveal: (file, line, version) => void this.#reveal(file, line, 1, version),
      show: (file) => void this.#openFile(file),
      apa7: () => this.#apa7,
      setApa7: (on) => {
        this.#apa7 = on;
        this.#viewKeeper.changed();
      },
      withdraw: (turn) => this.#assistant?.withdraw(turn),
    });
  }

  /** The AI side bar's choice of model or effort: in force at once, and saved. */
  #chooseModel(ai: Pick<AiSettings, 'backend'> & Partial<Pick<AiSettings, 'models' | 'efforts'>>): void {
    const was = this.#settings.ai;
    this.#settings = { ...this.#settings, ai: { ...was, backend: ai.backend, models: { ...was.models, ...ai.models }, efforts: { ...was.efforts, ...ai.efforts } } };
    void this.#api.settings.set({ ai });
  }

  /**
   * The AI side bar's favorite models: in force at once, and saved. Until main has answered the
   * last of these writes, the window's list is the newest (`#applySettings`): a list that main sends
   * before then may be older, and the next star would save it again without the last one.
   */
  #setFavorites(favorites: AiSettings['favorites']): void {
    this.#settings = { ...this.#settings, ai: { ...this.#settings.ai, favorites } };
    this.#favoriteWrites++;
    const done = (s?: RendererSettings): void => {
      if (--this.#favoriteWrites > 0 || !s) return;
      this.#settings = { ...this.#settings, ai: { ...this.#settings.ai, favorites: s.ai.favorites } };
      this.#ai?.settingsChanged();
    };
    void this.#api.settings.set({ ai: { favorites } }).then(done, () => done());
  }

  /** View → AI Side Bar: switched on and shown, the cursor in its input; or off, when it is in front. */
  #toggleAiBar(): void {
    if (!this.#project) return;
    const inside = this.#ai?.hasFocus ?? false;
    this.#setUi(toggleAi(this.#settings.ui), true);
    if (panelSeen(this.#settings.ui, 'ai')) this.#ai?.focus();
    else if (inside) this.#editor.focus();
  }

  /**
   * A change of `ui` made in the window: applied at once, and saved unless more of a drag is coming.
   * Only what changed is sent, so that a change made elsewhere is not undone. (Saved at once: what
   * main sends before a delayed save would undo it.)
   */
  #setUi(patch: Partial<RendererSettings['ui']>, save: boolean): void {
    this.#settings.ui = { ...this.#settings.ui, ...patch };
    this.#uiUnsaved = { ...this.#uiUnsaved, ...patch };
    this.#applyLayout();
    const changed = this.#uiUnsaved;
    if (!save || Object.keys(changed).length === 0) return;
    this.#uiUnsaved = {};
    this.#uiWrites++;
    const done = (s?: RendererSettings): void => {
      if (--this.#uiWrites > 0 || !s) return;
      this.#settings = { ...this.#settings, ui: { ...s.ui, ...this.#uiUnsaved } };
      this.#applyLayout();
    };
    void this.#api.settings.set({ ui: changed }).then(done, () => done());
  }

  #applyLayout(): void {
    const ui = this.#settings.ui;
    this.#sides.layout();
    this.#ai?.layout();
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
    // (main's `ui` may be older than a change of this window's: one on its way, or a drag not yet saved;
    // and so may its favorites, while a write of them is on its way)
    this.#settings = { ...s, ui: this.#uiWrites > 0 ? before.ui : { ...s.ui, ...this.#uiUnsaved }, ai: this.#favoriteWrites > 0 ? { ...s.ai, favorites: before.ai.favorites } : s.ai };
    this.#extras?.applySettings(s);
    this.#editor.setFontSize(s.editor.fontSize);
    this.#editor.setFontFamily(s.editor.fontFamily);
    this.#editor.setKeymap(s.editor.keymap);
    this.#editor.setUserWrap(s.editor.wrap, s.editor.wrapChoice);
    this.#editor.setReferencePreviews(s.editor.referencePreviews !== false);
    this.#editor.setTabReindents(s.editor.tabReindents !== false);
    this.#editor.setWrapToWindow?.(s.editor.wrapToWindow === true);
    this.#editor.setScaleText?.(s.editor.scaleText === true);
    // switched on over a file that hard wrap breaks: say why nothing moves there
    const hard = s.editor.wrapToWindow && !before.editor.wrapToWindow ? this.#editor.hardWrapShown?.() : null;
    if (hard) this.#status.flash(`Hard wrap breaks the lines in the file ${hard.mode === 'sentence' ? 'after each sentence' : `at column ${hard.column}`}. Choose soft wrap in the editor’s header to let the text follow the window.`);
    this.#editor.setBibChecks?.(s.bib?.checks !== false, s.bib?.hints !== false);
    this.#editor.setLint?.(s.lint?.chktex !== false, s.lint?.warnings ?? '');
    if (before.editor.autosave !== s.editor.autosave || before.editor.autosaveDelayMs !== s.editor.autosaveDelayMs) {
      if (this.#autosaveTimer) clearTimeout(this.#autosaveTimer);
      this.#autosaveTimer = null;
      if (s.editor.autosave === 'delay' && this.#dirty) this.#scheduleAutosave();
    }
    this.#applyLayout();
    this.#ai?.settingsChanged();
    this.#showWrap();
    this.#status.attrs('app', {
      'data-font-size': String(s.editor.fontSize),
      'data-keymap': s.editor.keymap,
      'data-autosave': s.editor.autosave,
      'data-theme': s.ui.theme,
    });
  }

  /**
   * View → Fit Editor to Fill Column: the divider moves so that the column stands at the editor's
   * right edge, and the PDF gets the rest. The window grows where the PDF would have less than
   * it can have by hand (15% of the panes); with no PDF beside the editor, the window takes the width.
   */
  async #fitEditor(): Promise<void> {
    const first = this.#editor.fit?.();
    if (!first) return;
    const e = this.#settings.editor;
    // the two switches that would undo it (Wrap to Window Width only where there is soft wrap)
    const off = { ...(e.scaleText ? { scaleText: false } : {}), ...(e.wrapToWindow && first.soft ? { wrapToWindow: false } : {}) };
    if (Object.keys(off).length > 0) {
      await this.#api.settings.set({ editor: off });
      await frames(3);
    }
    const found = this.#editor.fit?.();
    if (!found) return;
    const need = this.#editorEl.getBoundingClientRect().width + found.delta;
    const panes = (): number => this.#panes.getBoundingClientRect().width;
    const beside = this.#previewEl.offsetWidth > 0;
    const change = beside ? Math.max(0, need / 0.85 - panes()) : need - panes();
    if (change !== 0) {
      await this.#api.window.changeWidth(change);
      await frames(3);
    }
    if (beside) this.#setUi({ split: Math.min(0.85, Math.max(0.15, need / panes())) }, true);
    await frames(2);
    if ((this.#editor.fit?.()?.delta ?? 0) > 4) this.#status.flash(`The window is too narrow for ${found.column} columns at this text size.`);
  }

  #showWrap(): void {
    if (!this.#project) return;
    // a graphics file is never wrapped (the editor pauses hard wrap there): no mode to name
    if (graphicsFileKind(this.#editor.active)) return this.#status.set('wrap', '');
    const w = effectiveWrap(this.#project.wrap, this.#settings.editor.wrap);
    const text = w.mode === 'soft' ? 'soft wrap' : w.mode === 'sentence' ? 'hard wrap: sentences' : `hard wrap: ${w.column}`;
    const from = w.project ? 'set by the project’s .texforge.toml' : 'your setting (Settings → Wrapping)';
    this.#status.set('wrap', text, `Wrapping: ${from}. Project → Wrap changes it for the project.`, { 'data-mode': w.mode, 'data-column': String(w.column) });
  }

  #wireSplitter(splitter: HTMLElement): void {
    let dragging = false;
    const split = (f: number): number => Math.min(0.85, Math.max(0.15, f));
    splitter.addEventListener('pointerdown', (ev) => {
      dragging = true;
      splitter.setPointerCapture(ev.pointerId);
      this.#app.classList.add('resizing');
    });
    splitter.addEventListener('pointermove', (ev) => {
      if (!dragging) return;
      const r = this.#panes.getBoundingClientRect();
      const f = (ev.clientX - r.left) / r.width;
      this.#setUi({ split: split(this.#settings.ui.swapped ? 1 - f : f) }, false);
    });
    const end = (): void => {
      if (!dragging) return;
      dragging = false;
      this.#app.classList.remove('resizing');
      this.#setUi({}, true);
    };
    splitter.addEventListener('pointerup', end);
    splitter.addEventListener('pointercancel', end);
    splitter.addEventListener('keydown', (ev) => {
      const step = ev.key === 'ArrowLeft' ? -0.02 : ev.key === 'ArrowRight' ? 0.02 : 0;
      if (!step) return;
      const dir = this.#settings.ui.swapped ? -1 : 1;
      this.#setUi({ split: split(this.#settings.ui.split + step * dir) }, true);
    });
  }

  async #showWelcome(): Promise<void> {
    // only the notices and the welcome show in the column (styles.css), not the panes nor the Log
    this.#column.classList.add('welcoming');
    this.#sides.hide();
    this.#ai?.layout();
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
    this.#api.commands.docEngine(null);
    this.#progress.document(undefined);
  }

  // ---------------------------------------------------------------- project and session

  /**
   * Main sent the project (opened, or its settings or grants changed). A new project starts with
   * main's document; the same one keeps the document the window shows, whose engine follows
   * `.texforge.toml` (its own `[engines]` entry, then `[project] engine`).
   */
  async #projectFromMain(info: ProjectInfo): Promise<void> {
    const same = this.#fromMain?.root === info.root;
    this.#fromMain = info;
    const d = this.#document;
    if (!same) this.#beforeGraphics = undefined;
    else if (d && graphicsFileKind(d.main)) {
      // a graphics file stays shown; its engine fields are the project's (they name no engine of its own)
      this.#document = { ...d, ...engineOf(info) };
      return this.#setProject(this.#shown(info));
    }
    const keep = same && d !== null && info.main !== null && d.main !== info.main && d.facts !== null;
    const file = keep ? d!.main : info.main;
    const e = keep ? engineInfo(engineForFile(d!.facts!, info.askedEngines, d!.main)) : engineOf(info);
    // a switch main remembers from an earlier window is judged by the document's preamble now
    // (#afterRuns), read only then; the window may have moved on meanwhile
    let preamble: string | null = null;
    if (file !== null && this.#runToJudge(info, file, e)) {
      const text = await this.#documentText(file);
      if (this.#fromMain !== info) return;
      if (this.#document !== d) return this.#projectFromMain(info);
      preamble = text === null ? null : preambleKey(text);
    }
    if (file === null) this.#document = null;
    else if (keep) this.#document = { main: d!.main, mainSource: d!.mainSource, facts: d!.facts, ...this.#afterRuns(info, d!.main, e, preamble) };
    else this.#document = { main: file, mainSource: info.mainSource, ...this.#afterRuns(info, file, e, preamble), facts: null };
    await this.#setProject(this.#shown(info));
  }

  /** The switch main remembers for the document, when this window has still to judge it (#afterRuns). */
  #runToJudge(info: ProjectInfo, file: FileId, e: EngineFields): RunSwitch | undefined {
    const key = runKey(info.root, file);
    if (!mayFallBack(e.engine, e.engineSource) || this.#runEngines.has(key) || this.#runForgotten.has(key)) return undefined;
    return rememberedRun(info, file);
  }

  /**
   * An automatic choice of pdfTeX gives way to the engine a run of the document asked for: one
   * this window switched to (#checkRun), or one main remembers from an earlier window, taken only
   * while the document's preamble is what it was then (`preamble`, its `preambleKey` now). A
   * switch is forgotten, here and in main, when the user names an engine for the document (its
   * `[engines]` entry, as Typeset → Engine writes it, `[project] engine`, a `% !TeX program` line)
   * or its preamble asks for one itself; and a remembered one when the preamble has changed, which
   * may no longer need it: the automatic choice is tried again, and a run that still needs the
   * engine switches again.
   */
  #afterRuns(info: ProjectInfo, file: FileId, e: EngineFields, preamble: string | null): EngineFields {
    const key = runKey(info.root, file);
    const kept = this.#runForgotten.has(key) ? undefined : rememberedRun(info, file);
    if (!mayFallBack(e.engine, e.engineSource)) {
      if (this.#runEngines.has(key) || kept) this.#forgetRun(info.root, file);
      return e;
    }
    const live = this.#runEngines.get(key);
    if (live) return live;
    if (!kept) return e;
    if (preamble !== kept.preamble) {
      this.#forgetRun(info.root, file);
      return e;
    }
    const fields: EngineFields = { engine: kept.engine, engineSource: 'run', engineFound: kept.found };
    this.#runEngines.set(key, fields);
    return fields;
  }

  /** Forget the document's switch, here and in main's memory. */
  #forgetRun(root: string, file: FileId): void {
    const key = runKey(root, file);
    this.#runEngines.delete(key);
    this.#runChecked.delete(key);
    this.#runForgotten.add(key);
    void this.#api.project.runEngine(file, null).catch(() => undefined);
  }

  /** Remember the switch #checkRun made, for the next window, with the document's preamble as it is now. */
  async #rememberRun(file: FileId, need: RunNeed): Promise<void> {
    const text = await this.#documentText(file);
    if (text === null) return;
    await this.#api.project.runEngine(file, { engine: need.engine, found: need.found, preamble: preambleKey(text) }).catch(() => undefined);
  }

  /** A document's text: its buffer's if it is open, else the disk's; null if it cannot be read. */
  async #documentText(file: FileId): Promise<string | null> {
    const open = this.#editor.buffers().find((b) => b.file === file);
    if (open) return open.text;
    return this.#api.fs.read(file).then((r) => r.text, () => null);
  }

  /** The facts with what the preamble's class and packages need, which main reads (`TexFacts.deep`). */
  async #withNeeds(file: FileId, facts: TexFacts): Promise<TexFacts> {
    if (!wantsDeep(facts)) return facts;
    try {
      return { ...facts, deep: await this.#api.project.engineNeeds(file, facts.loads) };
    } catch {
      return { ...facts, deep: null };
    }
  }

  /** Main's project with the document the window typesets as its main file and engine. */
  #shown(info: ProjectInfo): ProjectInfo {
    const d = this.#document;
    if (!d) return info;
    const { engineFound: _f, ...rest } = info;
    return { ...rest, main: d.main, mainSource: d.mainSource, ...engineOf(d) };
  }

  /**
   * The tab on screen changed, or its text did (then after a pause): if it is a document of its
   * own other than the one typeset, typeset it instead (docs/01 §4). A part of a document (a
   * chapter, macros, a .bib) leaves the document as it is, unless a `% !TeX root` line names
   * another document of the project.
   */
  #considerDocument(file: FileId | null): void {
    if (this.#documentTimer) clearTimeout(this.#documentTimer);
    this.#documentTimer = null;
    const tabChanged = file !== this.#consideredTab;
    this.#consideredTab = file;
    if (!file || !this.#fromMain || file === this.#document?.main) return;
    // a graphics file's tab: it is drawn, unless the drawing shown reads it (a font's `input chars`:
    // a part of it, as a chapter is of a document); another tab after one: the TeX document again (docs/21)
    if (graphicsFileKind(file)) {
      const part = this.#document && graphicsFileKind(this.#document.main) && this.#inputs.includes(file);
      if (tabChanged && !part) void this.#showGraphics(file);
      return;
    }
    if (tabChanged && this.#document && graphicsFileKind(this.#document.main)) void this.#leaveGraphics();
    if (!isTexSource(file)) return;
    const now = (): void => {
      const b = this.#editor.buffers().find((x) => x.file === file);
      if (b && this.#editor.active === file) void this.#chooseDocument(file, b.text);
    };
    if (tabChanged) now();
    else this.#documentTimer = setTimeout(now, 800);
  }

  /** Draw a graphics file in the preview, from its own session (document-sessions.ts), the TeX document kept. */
  async #showGraphics(file: FileId): Promise<void> {
    const info = this.#fromMain;
    if (!info) return;
    if (!this.#document || !graphicsFileKind(this.#document.main)) this.#beforeGraphics = this.#document;
    this.#document = { main: file, mainSource: 'opened', facts: null, ...engineOf(this.#document ?? info) };
    await this.#setProject(this.#shown(info));
  }

  /**
   * The file the file list marks "main": the TeX document, also while a graphics file is shown
   * (the one shown before it, else main's choice); never a graphics file, whose tab says what is
   * drawn. In a folder with no TeX document, none.
   */
  #mainMark(): FileId | null {
    const shown = this.#document?.main ?? null;
    if (shown && !graphicsFileKind(shown)) return shown;
    const doc = this.#beforeGraphics?.main ?? this.#fromMain?.main ?? null;
    return doc && !graphicsFileKind(doc) ? doc : null;
  }

  /** Back to the document shown before graphics files, when there is a TeX document to go back to. */
  async #leaveGraphics(): Promise<void> {
    const info = this.#fromMain;
    const back = this.#beforeGraphics;
    const main = back ? back.main : info?.main;
    if (!info || !main || graphicsFileKind(main)) return;
    this.#document = back ?? null;
    this.#beforeGraphics = undefined;
    await this.#projectFromMain(info);
  }

  async #chooseDocument(file: FileId, text: string): Promise<void> {
    const info = this.#fromMain;
    if (!info) return;
    let target = file;
    let facts = texFacts(text);
    if (facts.root !== null) {
      const root = resolveRoot(file, facts.root);
      if (root === null || !isTexSource(root)) return;
      if (root !== file) {
        if (root === this.#document?.main) return;
        target = root;
        const open = this.#editor.buffers().find((b) => b.file === root);
        let rootText = open?.text;
        if (rootText === undefined) {
          try {
            rootText = (await this.#api.fs.read(root)).text;
          } catch {
            return;
          }
        }
        facts = texFacts(rootText);
        if (facts.root !== null && resolveRoot(root, facts.root) !== root) return;
      }
    }
    if (facts.kind === 'part' || target === this.#document?.main || this.#fromMain !== info) return;
    const targetText = target === file ? text : null;
    facts = await this.#withNeeds(target, facts);
    if (target === this.#document?.main || this.#fromMain !== info) return;
    const e = engineForFile(facts, info.askedEngines, target);
    let preamble: string | null = null;
    if (this.#runToJudge(info, target, engineInfo(e))) {
      const t = targetText ?? (await this.#documentText(target));
      if (target === this.#document?.main || this.#fromMain !== info) return;
      preamble = t === null ? null : preambleKey(t);
    }
    this.#document = { main: target, mainSource: 'opened', facts, ...this.#afterRuns(info, target, engineInfo(e), preamble) };
    if (e.unsupported !== null) this.#status.set('message', `${target}: "% !TeX program = ${e.unsupported}" is not supported; using ${ENGINE_NAMES[e.engine]}`);
    void this.#api.project.showDocument(target).catch(() => undefined);
    await this.#setProject(this.#shown(info));
  }

  /**
   * Tell main what the status bar shows, for Typeset → Engine: the document, its engine and why,
   * and what *Automatic* would give it (shared/engine-menu.ts), which, when the engine is the
   * document's own entry, needs the document's facts.
   */
  async #tellEngine(info: ProjectInfo): Promise<void> {
    const file = info.main;
    // a graphics file has no engine to choose
    if (file === null || graphicsFileKind(file)) return this.#api.commands.docEngine(null);
    let automatic = automaticEngine(info, info.askedEngines, this.#document?.main === file ? this.#document.facts : null);
    if (automatic === null) {
      let text = this.#editor.buffers().find((b) => b.file === file)?.text;
      if (text === undefined) text = await this.#api.fs.read(file).then((r) => r.text, () => '');
      const facts = await this.#withNeeds(file, texFacts(text));
      if (this.#project !== info) return;
      automatic = automaticEngine(info, info.askedEngines, facts);
    }
    this.#api.commands.docEngine({ file, ...engineOf(info), automatic: automatic! });
  }

  async #setProject(info: ProjectInfo): Promise<void> {
    const before = this.#project;
    const same = before?.root === info.root;
    this.#project = info;
    this.#progress.document(info.main ? `${info.root}\n${info.main}` : null);
    this.#documents.show(info);
    this.#extras?.projectChanged(info.root);
    document.title = `${info.name} — TeXforge`;
    this.#welcome.hidden = true;
    this.#column.classList.remove('welcoming');
    this.#applyLayout();
    this.#sidebar.setAppProblems(info.warnings);
    const engineFrom = { 'toml-file': '.texforge.toml, for this file', toml: '.texforge.toml', magic: 'a % !TeX program line', plain: info.engineFound ? `plain TeX that uses ${info.engineFound}` : 'plain TeX: it ends with \\bye', context: 'ConTeXt: \\starttext and no \\documentclass', package: `${info.engineFound ?? 'a package'} in the preamble`, pstricks: `${info.engineFound ?? 'PSTricks'} in the preamble, which needs DVI and dvips`, run: `the last run: ${info.engineFound ?? 'a package'} needs it`, default: 'the default' }[info.engineSource];
    const graphics = graphicsFileKind(info.main);
    // a drawing has no words for a double click to select: it goes to the source (docs/21)
    this.#preview.setDoubleClickToSource?.(graphics !== null);
    if (graphics) this.#status.set('engine', GRAPHICS_DRAWN_BY[graphics], `${info.main}: drawn by ${GRAPHICS_DRAWN_BY[graphics]} (docs: Help → Graphics files)`, { 'data-engine': graphics, 'data-document': info.main ?? '' });
    else this.#status.set('engine', ENGINE_NAMES[info.engine], `${info.main ?? 'No document'}: ${ENGINE_NAMES[info.engine]} (from ${engineFrom}); shell escape ${info.build.shellEscape}`, { 'data-engine': info.engine, 'data-document': info.main ?? '' });
    this.#editor.setDocument?.(info.main);
    this.#editor.setTexLanguage?.(info.engine === 'context' ? 'context' : 'latex');
    void this.#tellEngine(info);
    this.#showWrap();
    if (info.build.nativePrograms) this.#notices.close('programs');
    if (!same) {
      this.#programsDismissed = false;
      this.#outsideDismissed.clear();
      if (before) {
        this.#diagnostics.reset();
        this.#showDiagnostics(-1);
        // another project: the AI side bar's conversation and switch are its own
        this.#apa7 = false;
        this.#ai?.projectChanged();
      }
    }
    if (info.wantsPrograms && (!same || before?.wantsPrograms !== info.wantsPrograms)) this.#askPrograms(`This project wants to run programs on your computer: ${info.wantsPrograms}`);
    this.#offerOutside();
    if (same) {
      // Settings changed (.texforge.toml edited, a trust grant), or the window typesets another
      // document. Wrap settings reach the editor through its own `project` listener; another
      // document is shown from its own session, kept or new, and other engine or build settings
      // need a new session (document-sessions.ts).
      if (before!.main !== info.main) {
        this.#sidebar.setMain(this.#mainMark());
        if (info.main) this.#notices.close('no-main');
      }
      this.#typeset();
      return;
    }
    this.#sessions.clear();
    this.#lastSession.clear();
    this.#viewKeeper.reset();
    this.#pagesKeeper.reset();
    this.#viewRestored = false;
    this.#restoredPreview = null;
    // The window as it was left in the project, and the pages its last session settled on
    // (session-view.ts, last-pages.ts), read while the file list is.
    const root = info.root;
    const kept = this.#api.projectTools.sessionView().catch(() => null);
    const pages = info.main ? this.#api.projectTools.lastPages().catch(() => null) : Promise.resolve(null);
    this.#projectReady = (async () => {
      await this.#refreshFiles();
      const view = await kept;
      if (this.#project?.root !== root) return;
      this.#restoredPreview = view?.preview ?? null;
      this.#apa7 = view?.ai?.style === 'apa7';
      this.#ai?.settingsChanged();
      const restored = await restoreView(view, this.#restoreHost(root));
      if (this.#project?.root !== root) return;
      this.#viewRestored = true;
      if (info.main) {
        this.#notices.close('no-main');
        if (!restored) await this.#openFile(info.main);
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
    // The last session's pages are shown only before the session says anything: waited for a
    // moment (they are usually read by now), shown when they come if it has said nothing yet.
    const preloaded = pages.then((p) => this.#preloadLastPages(root, p));
    await Promise.race([preloaded, new Promise((r) => setTimeout(r, LAST_PAGES_WAIT_MS))]);
    this.#typeset();
    // only now may the AI side bar start Claude Code for its models' names: the start is not slower
    this.#ai?.ready();
  }

  /** What the window needs to open the kept tabs again (session-view.ts `restoreView`). */
  #restoreHost(root: string): RestoreHost {
    return {
      read: (file) => this.#api.fs.read(file).catch(() => null),
      tabs: () => this.#editor.tabs(),
      open: (read) => {
        this.#editor.open(read, false);
        this.#closedTexts.delete(read.path);
      },
      setPlace: (file, place) => void this.#editor.setPlace?.(file, place),
      show: (file) => void this.#editor.show(file),
      openFolders: (folders) => this.#sidebar.openFoldersAgain(folders),
      current: () => this.#project?.root === root,
    };
  }

  /** The window as it is now, to be kept for the project (session-view.ts); null until it has been put back. */
  #currentView(): SessionView | null {
    if (!this.#project || !this.#viewRestored) return null;
    const tabs = this.#editor.places?.() ?? [];
    const preview = this.#preview.place?.() ?? this.#restoredPreview;
    const folders = this.#sidebar.openFolders();
    // which tabs have unsaved text: for an AI assistant's list_tabs (docs/23-mcp.md), which reads the disk
    const unsaved = this.#editor.buffers().filter((b) => b.dirty && tabs.some((t) => t.file === b.file)).map((b) => b.file);
    return { tabs, active: this.#editor.active, ...(preview ? { preview } : {}), ...(folders.length > 0 ? { folders } : {}), ...(unsaved.length > 0 ? { unsaved } : {}), ...(this.#apa7 ? { ai: { style: 'apa7' as const } } : {}) };
  }

  /**
   * Show the pages the project's last session settled on while it is typeset from the beginning
   * (last-pages.ts), if they were typeset as the document is now: the same main file, engine and
   * build settings.
   */
  #preloadLastPages(root: string, pages: LastPages | null): void {
    const p = this.#project;
    if (!pages || !p?.main || p.root !== root) return;
    if (!sameDocument(pages.doc, { main: p.main, engine: p.engine, build: p.build })) return;
    const messages = keptPages(pages.messages);
    const first = messages[0];
    if (!first || first.type !== 'invalidated' || !this.#sessions.preload(p.main, messages)) return;
    this.#lastSession.shown(first.total ?? 0, this.#sessions.floor);
  }

  /** Typeset the window's document: from its session, kept or new (document-sessions.ts). */
  #typeset(): void {
    const p = this.#project;
    if (p?.main) this.#sessions.show({ root: p.root, main: p.main, engine: p.engine, build: p.build });
  }

  /**
   * Another document is shown, from its own session: what the panes hold of the last one outside
   * the session's messages goes (the messages that follow clear the pages, outline and links).
   */
  #documentSwitched(): void {
    this.#assistant?.documentSwitched();
    this.#diagnostics.reset();
    this.#showDiagnostics(-1);
    this.#labels.clear();
    this.#lastStatus = null;
    this.#cursorHit = null;
    this.#headingTops = [];
    this.#outlineGen++;
    this.#notices.close('session-failed');
    this.#extras?.documentChanged();
    this.#progress.switched();
    this.#lastSession.clear();
    this.#inputs = [];
  }

  #send(m: ClientMessage): void {
    this.#sessions.send(m);
  }

  #receive(m: SessionMessage): void {
    if ('epoch' in m && m.epoch > this.#epoch) this.#epoch = m.epoch;
    // an assistant's own question (SyncTeX for it): answered there, the panes not moved
    if (this.#assistant?.receive(m)) return;
    if (m.type === 'definition') {
      // the editor's question (a hover over a command): answered there, nothing else to do
      this.#definitions.get(m.id)?.(m.definition);
      this.#definitions.delete(m.id);
      return;
    }
    const peek = m.type === 'forward' ? this.#peekForward.get(m.id) : undefined;
    if (peek && m.type === 'forward') {
      // the shell's own question, for a reference's hover preview: the preview is not moved
      this.#peekForward.delete(m.id);
      peek(m.hits[0] ?? null);
      return;
    }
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
    this.#lastSession.receive(m);
    // Diagnostics reach the editor as the shell shows them (#showDiagnostics), not as they come.
    if (m.type !== 'diagnostics') this.#editor.receive(m);
    switch (m.type) {
      case 'status':
        // the pages a run of the document as it is now settled on are kept (last-pages.ts)
        if (m.phase === 'settled' && m.epoch > this.#epochAtChange) this.#pagesKeeper.settled();
        if (this.#diagnostics.status(m)) this.#showDiagnostics(m.epoch);
        this.#diagnosticsDue();
        this.#onStatus(m);
        break;
      case 'diagnostics':
        this.#diagnosticsEpoch = m.epoch;
        if (this.#diagnostics.receive(m)) this.#showDiagnostics(m.epoch);
        this.#diagnosticsDue();
        this.#offerPrograms(m.items);
        this.#offerMiktex(m.items);
        break;
      case 'structure':
        this.#inputs = m.inputs;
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
        if (this.#diagnostics.progress(m)) this.#showDiagnostics(this.#diagnosticsEpoch);
        break;
      case 'invalidated':
      case 'sync':
        // How far the newest run has come: a diagnostic kept through it that it has passed goes.
        if (this.#diagnostics.progress(m)) this.#showDiagnostics(this.#diagnosticsEpoch);
        break;
      case 'inverse':
        // a place in a file of the TeX installation (a Metafont character made in TeX Live's
        // romanu.mf): that file, read-only, at the line; else (or when it cannot be opened) the
        // project's line that reads it, and the status bar says where the place is
        if (m.elsewhere?.tree && m.elsewhere.line) void this.#openElsewhere(m.elsewhere, m.file ? { file: m.file, line: m.line, column: m.column } : null);
        else {
          if (m.file) void this.#revealFromPreview(m.file, m.line, m.column);
          if (m.elsewhere) this.#placedElsewhere(m.elsewhere);
        }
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
   * A place in a file of the TeX trees (`tree`: its path in its tree), from the preview or the
   * Outline: that file in a read-only tab at the line. If it cannot be opened, the project's line
   * that reads it (`fallback`) and the status bar's words, as before.
   */
  async #openElsewhere(e: { path: string; line: number | null; tree: boolean }, fallback: { file: FileId; line: number; column?: number } | null): Promise<void> {
    this.#revealedAt = performance.now();
    if (await this.openInstallationFile(e.path, e.line ?? undefined, false)) return;
    if (fallback) await this.#revealFromPreview(fallback.file, fallback.line, fallback.column);
    this.#placedElsewhere(e);
  }

  /**
   * Open a file of the TeX installation in a read-only tab of the editor, at `line` (1-based):
   * `what` is a file name as kpsewhich takes it (`amsmath.sty`; `amsmath` tries .sty, .cls, .tex)
   * or its path in its tree (`tex/latex/amsmath/amsmath.sty`, as the session names a place).
   * Main reads it, only from the TeX trees (main/tex-files.ts). True if it is shown; otherwise the
   * status bar says why (unless `quiet`). For other code too (the editor's right-click menu goes
   * through `EditorHost.openInstallationFile`).
   */
  async openInstallationFile(what: string, line?: number, say = true): Promise<boolean> {
    const r = await this.#readInstallationFile(what);
    if (r.ok) this.#readOnlyFormats.set(r.path, r.format);
    if (r.ok && this.#editor.openReadOnly?.({ key: r.path, name: r.name, shown: r.shown, text: r.text }, line)) return true;
    if (say) this.#status.set('message', r.ok ? `${r.name} cannot be shown` : r.message, '', { 'data-tex-file-refused': what });
    return false;
  }

  async #readInstallationFile(what: string): Promise<TexFileAnswer> {
    try {
      return await this.#api.texFiles.open(requestFor(what));
    } catch (err) {
      return { ok: false, message: errorText(err) };
    }
  }

  /**
   * The preview pointed at a place in a file the editor does not open (a Metafont character made in
   * a file outside the project and the TeX trees, docs/21 §5; or one TeXforge could not read): the
   * status bar says where it is; the editor shows the project's line that reads that file, if any.
   */
  #placedElsewhere(e: { path: string; line: number | null; tree: boolean }): void {
    const name = e.path.slice(e.path.lastIndexOf('/') + 1);
    const whose = e.tree ? `the TeX installation’s ${e.path}` : `${e.path}, outside the project`;
    this.#status.set('message', `Made in ${name}${e.line ? `, line ${e.line}` : ''} (${whose}), which the editor does not open`, '', { 'data-elsewhere': `${e.path}:${e.line ?? ''}` });
  }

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

  /**
   * Show the diagnostics as they are to be shown now: in the editor (markers, underlines), in
   * Problems and in the error count, from one list, which keeps what the session's rollback
   * leaves out until the run has passed it (held-diagnostics.ts), less what the editor holds
   * while an insertion's fields are filled in (editor field-hold.ts; it calls `heldChanged` when
   * those are to be shown).
   */
  #showDiagnostics(epoch: number): void {
    const items = this.#diagnostics.shown.filter((d) => !this.#editor.held(d));
    // (the extras first: the error marks and the Problems rows ask them for each problem's fixes)
    this.#extras?.problemsShown(items);
    this.#editor.receive({ type: 'diagnostics', epoch, from: 0, items });
    this.#sidebar.setSessionProblems(items, true);
    this.#progress.errors(items);
    this.#offerOutside();
  }

  #onStatus(m: Status): void {
    // A `settled` older than our last change describes a world that no longer exists.
    if (m.phase === 'settled' && m.epoch <= this.#epochAtChange) return;
    this.#lastStatus = m;
    this.#status.attrs('phase', { 'data-phase': m.phase, 'data-epoch': String(this.#epoch) });
    if (m.ms?.keystrokeToPage !== undefined) this.#status.attrs('phase', { 'data-ms': String(m.ms.keystrokeToPage) });
    this.#presenter.update(describeStatus(m, this.#project?.engine));
    this.#progress.status(m, this.#project?.engine);
    this.#firstMinute(m);
    void this.#checkRun(m);
  }

  /**
   * A run of the document under pdfTeX, its engine chosen automatically, ended with a message
   * that it needs LuaTeX or XeTeX (shared/engine-fallback.ts: the run's errors, then its log):
   * typeset it with that engine instead, once, and say why. An engine named by `.texforge.toml`
   * or a `% !TeX program` line is never replaced.
   */
  async #checkRun(m: Status): Promise<void> {
    if (m.phase !== 'settled' && m.phase !== 'failed') return;
    const info = this.#project;
    const d = this.#document;
    if (!info || !d || info.main !== d.main || graphicsFileKind(d.main) || !mayFallBack(info.engine, info.engineSource)) return;
    const key = runKey(info.root, d.main);
    if (this.#runEngines.has(key)) return;
    const errors = this.#diagnostics.session.filter((x) => x.severity === 'error');
    const seen = `${m.phase}\n${errors.map((e) => `${e.file ?? ''}:${e.line ?? ''}:${e.message}`).join('\n')}`;
    if (errors.length === 0 || this.#runChecked.get(key) === seen) return;
    this.#runChecked.set(key, seen);
    let need = runNeedOf(errors);
    if (!need && (m.phase === 'failed' || errors.some((e) => e.message.startsWith('Undefined control sequence')))) {
      const log = await this.#extras?.engineLog(m.phase === 'failed');
      if (this.#project !== info || this.#document !== d) return;
      need = log ? runNeedInLog(log) : null;
    }
    if (!need || this.#runEngines.has(key)) return;
    const fields: EngineFields = { engine: need.engine, engineSource: 'run', engineFound: need.found };
    this.#runEngines.set(key, fields);
    this.#runForgotten.delete(key);
    this.#document = { ...d, ...fields };
    // remembered by main for the next window on the project, with the preamble it was asked for
    void this.#rememberRun(d.main, need);
    const now = ENGINE_NAMES[need.engine];
    this.#notices.show({
      id: 'engine-run',
      tone: 'info',
      text: `${d.main} needs ${now}: ${ENGINE_NAMES[info.engine]} stopped with “${need.said}” It is typeset with ${now} now.`,
      detail: 'Typeset → Engine sets an engine for this document.',
      timeoutMs: 30_000,
    });
    if (this.#fromMain) await this.#setProject(this.#shown(this.#fromMain));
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
    if (detail === 'no TeX Live') {
      // none installed: the session's words are the ones for this system (core noTexMessage)
      const d = this.#diagnostics.session.find((x) => x.severity === 'error' && !x.file);
      text = d?.message ?? 'TeXforge needs a TeX installation to typeset, and found none on this computer.';
      more = d?.help ?? '';
    } else if (/no TeX distribution/i.test(detail)) {
      text = 'TeXforge needs a TeX installation to typeset, and found none on this computer.';
      const install = mac
        ? 'Install TeX Live (on a Mac, MacTeX) from tug.org/texlive'
        : /Win/i.test(navigator.platform)
          ? 'Install MiKTeX (miktex.org/download) or TeX Live (tug.org/texlive)'
          : "Install TeX Live from your distribution's packages, or from tug.org/texlive";
      more = `${install}, then open the project again. (${said})`;
    } else if (detail === 'no engine') {
      text = 'The typesetting engine is missing from this copy of TeXforge.';
    } else if (engine && / is not available\b/.test(detail)) {
      // the session refuses the engine (one it does not run), and says why in a diagnostic
      const p = this.#project;
      const where = p?.engineSource === 'toml' || p?.engineSource === 'toml-file' ? ' (in .texforge.toml)' : p?.engineSource === 'magic' ? ' (in a % !TeX program line)' : '';
      text = `This project asks for ${ENGINE_NAMES[engine]}${where}, and live preview with ${ENGINE_NAMES[engine]} is not connected yet.`;
    } else if (/format .* failed/i.test(detail) || /internal error/i.test(detail)) {
      text = 'The typesetter could not start on this project.';
    }
    if (text) this.#notices.show({ id: 'session-failed', tone: 'error', text, ...(more ? { detail: more } : {}), sticky: true });
  }

  /**
   * The session refused to start a program outside the sandbox (biber, full shell escape) and
   * said so with a diagnostic carrying `needs: 'native-programs'` (docs/03). One quiet notice
   * that stays, not a modal and not once per keystroke: what wanted to run, and a button that
   * asks main to ask the user. Main keeps the grant; the window then gets new build settings
   * and the session is reopened with them (#setProject). A project whose `.texforge.toml` asks
   * for full shell escape gets the same notice on opening (ProjectInfo.wantsPrograms); a refusal
   * the session reports afterwards replaces its text with what actually wanted to run.
   */
  #offerPrograms(items: readonly Diagnostic[]): void {
    const d = items.find((x) => x.needs === 'native-programs');
    if (d) this.#askPrograms(`This project wants to run a program on your computer: ${d.message}`);
  }

  #askPrograms(text: string): void {
    if (!this.#project || this.#project.build.nativePrograms || this.#programsDismissed) return;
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
   * A run stopped on a file in a MiKTeX package that is not installed (`needs: 'miktex-package'`,
   * docs/10 §1b): one notice offering to install it. Nothing happens until the button is clicked;
   * then main runs MiKTeX's own package manager for the user's account (main/miktex-install.ts),
   * the notice shows that it works and then the outcome, and on success the session is opened
   * again, so that it finds the new files and typesets the document.
   */
  #offerMiktex(items: readonly Diagnostic[]): void {
    const pkg = items.find((x) => x.needs === 'miktex-package' && x.package)?.package;
    // a package name only (main checks it again): letters, digits, `.`, `_`, `-`
    if (!pkg || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(pkg) || this.#miktexBusy !== null || this.#miktexDismissed.has(pkg)) return;
    if (this.#miktexShown === pkg && this.#notices.has('miktex')) return;
    this.#miktexShown = pkg;
    this.#notices.show({
      id: 'miktex',
      tone: 'warning',
      text: `This document needs the MiKTeX package ${pkg}, which is not installed.`,
      detail: 'MiKTeX can install it for your account; no administrator rights are needed.',
      actions: [{ label: `Install ${pkg} with MiKTeX`, testId: 'miktex-install', closes: false, run: () => this.#installMiktex(pkg) }],
      onClose: () => {
        this.#miktexDismissed.add(pkg);
      },
    });
  }

  #installMiktex(pkg: string): void {
    if (this.#miktexBusy !== null) return;
    this.#miktexBusy = pkg;
    this.#notices.show({ id: 'miktex', tone: 'info', text: `Installing ${pkg} with MiKTeX…`, detail: 'MiKTeX fetches it from its package repository; this can take a minute.', sticky: true, progress: null });
    void this.#api.project
      .installMiktexPackage(pkg)
      .catch((e: unknown) => ({ ok: false, package: pkg, message: `MiKTeX did not install ${pkg}.`, detail: e instanceof Error ? e.message : String(e) }))
      .then((o) => {
        this.#miktexBusy = null;
        if (!o.ok) {
          this.#notices.show({ id: 'miktex', tone: 'error', text: o.message, ...(o.detail ? { detail: o.detail } : {}) });
          return;
        }
        this.#miktexShown = '';
        this.#notices.show({ id: 'miktex', tone: 'info', text: o.message, detail: 'The document is typeset again.', timeoutMs: 8000 });
        this.#notices.close('session-failed');
        this.#sessions.reopen();
      });
  }

  /** An update notice's button (renderer/update-notices.ts): main decides what it may do. */
  readonly #answerUpdate = (version: string, choice: UpdateChoice): void => void this.#api.updates.answer(version, choice);

  /** Download and Open's notice (main/updates.ts): progress moves in place, so Cancel stays under the pointer. */
  #updateDownload(s: UpdateDownloadState): void {
    if (s.phase === 'downloading' && s.total > 0 && this.#notices.has('update-download') && this.#notices.progress('update-download', s.received / s.total, progressWords(s.received, s.total))) return;
    const n = downloadNotice(s, this.#answerUpdate);
    if (n) this.#notices.show(n);
    else this.#notices.close('update-download');
    // the offer is answered once its download has begun
    if (s.phase !== 'gone') this.#notices.close('update');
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
    this.#progress.core(s);
    if (s.state === 'down') {
      this.#sessions.lost(s.generation);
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
   * A hover preview of a reference (editor ref-preview.ts): the preview cuts the target from its
   * page, found by its destination or the label's source lines; failing those, the session is asked
   * where the label is (a forward search whose answer moves nothing) and the preview cuts there.
   */
  async #referencePreview(r: ReferencePreviewRequest): Promise<ReferencePreviewAnswer> {
    const preview = this.#preview;
    if (!preview.peek) return { ok: false, reason: 'no-pages' };
    const s = r.source;
    const request: PeekRequest = {
      names: r.names,
      kind: r.what,
      zoom: r.zoom,
      maxWidth: r.maxWidth,
      maxHeight: r.maxHeight,
      ...(r.citeKey ? { citeKey: r.citeKey } : {}),
      ...(s ? { block: { file: s.file, from: s.from, to: s.to, line: s.line, ...(s.version !== undefined ? { version: s.version } : {}) } } : {}),
    };
    let a = await preview.peek(request);
    if (!a.ok && a.reason === 'not-found' && s && this.#sessions.connected) {
      const hit = await this.#forwardQuietly(s.file, s.offset);
      if (hit && preview === this.#preview) a = await preview.peek({ ...request, hit });
    }
    if (!a.ok) return a;
    return { ok: true, image: a.canvas, width: a.width, height: a.height, page: a.page, pageLabel: a.pageLabel, cut: a.cut, go: a.go };
  }

  /** What a command means after the preamble (the session's `definition` request); null after a while with no answer. */
  #definition(name: string): Promise<Definition | null> {
    const id = this.#nextId++;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        if (this.#definitions.delete(id)) resolve(null);
      }, 3000);
      this.#definitions.set(id, (d) => {
        clearTimeout(timer);
        resolve(d);
      });
      this.#send({ type: 'definition', name, id });
    });
  }

  /** Where the session puts a source position on the pages, asked without moving the preview; null after a while with no answer. */
  #forwardQuietly(file: FileId, offset: number): Promise<{ page: number; rect: [number, number, number, number] } | null> {
    const id = this.#nextId++;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        if (this.#peekForward.delete(id)) resolve(null);
      }, 3000);
      this.#peekForward.set(id, (hit) => {
        clearTimeout(timer);
        resolve(hit);
      });
      this.#send({ type: 'forward', file, offset, id });
    });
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
      if (!c || !this.#sessions.connected) return;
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
   * problem, the Log panel; the editor's `moved`) is followed by a forward request at once,
   * ahead of the editor's `view` with the new cursor (sent 150 ms after the move); while the
   * cursor keeps moving, at most one every FOLLOW_GAP_MS and one more for where it rests. A move
   * on the same line too (2026-12-18): the session's forward search takes the cursor's column,
   * and a soft-wrapped paragraph is one line set as many. Not for a cursor moved by an edit
   * (typing, a refill, undo: the session's own follow covers it), not right after an inverse
   * search (the preview is there already). The reply is shown as the session's follow: the
   * preview scrolls only if the place is outside the middle of its viewport, marks it if it is a
   * jump, and leaves alone a preview the user is scrolling.
   */
  #followCursor(file: FileId, line: number): void {
    const key = this.#cursorPlace() ?? `${file}:${line}`;
    const previous = this.#followAt;
    this.#followAt = key;
    if (key === previous || !this.#preview.follow) return;
    if (performance.now() - this.#revealedAt < REVEAL_QUIET_MS) return;
    if (this.#followTimer) clearTimeout(this.#followTimer);
    const wait = this.#followSentAt + FOLLOW_GAP_MS - performance.now();
    if (wait <= 0) this.#sendFollow();
    else this.#followTimer = setTimeout(() => this.#sendFollow(), wait);
  }

  /** The editor's cursor as `file:offset`, or null. */
  #cursorPlace(): string | null {
    const c = this.#editor.cursorPosition();
    return c ? `${c.file}:${c.offset}` : null;
  }

  #sendFollow(): void {
    this.#followTimer = null;
    const c = this.#editor.cursorPosition();
    if (!c || !this.#sessions.connected || !this.#preview.follow) return;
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
    if (o.elsewhere?.tree && o.elsewhere.line) {
      await this.#openElsewhere(o.elsewhere, o.file && o.line ? { file: o.file, line: o.line } : null);
      return;
    }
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
    } else if (d.treeFile) {
      // in a file of the TeX installation (a package's .sty): that file, read-only
      if (!(await this.openInstallationFile(d.treeFile, d.line)) && d.page !== undefined) this.#preview.goToPage(d.page);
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
    const readOnly = this.#editor.readOnlyShown?.() ?? null;
    // read-only tabs count as tabs; one has nothing to save
    const count = this.#editor.tabs().length + (this.#editor.readOnlyTabs?.().length ?? 0);
    if (count <= 1 || (active === null && readOnly === null)) this.#api.window.close();
    else if (readOnly) this.#editor.close(readOnly.key);
    else if (active !== null) await this.#closeTab(active);
  }

  // ---------------------------------------------------------------- the file list: rename, Trash, new

  /** The side bar's listing again (files and folders, from main). */
  async #refreshFiles(): Promise<void> {
    const project = this.#project;
    if (!project) return;
    const listing = await this.#api.project.listing();
    if (this.#project?.root !== project.root) return;
    this.#listing = listing.files;
    this.#sidebar.setFiles(listing.files, this.#mainMark(), listing.folders);
  }

  /** The file list's context menu: main shows it, natively, and says what was chosen. */
  async #fileMenu(t: FileTarget): Promise<void> {
    const action = await this.#api.project.fileMenu(t).catch(() => null);
    this.#sidebar.menuClosed();
    if (action === 'open' && t.path !== '') await this.#openFile(t.path);
    else if (action === 'reveal') {
      const shown = await this.#api.project.reveal(t.path).catch((err: unknown) => ({ ok: false as const, message: errorText(err) }));
      if (!shown.ok && shown.message) this.#status.set('message', shown.message);
    } else if (action === 'rename' && t.path !== '') this.#sidebar.startRename(t.path);
    else if (action === 'trash' && t.path !== '') await this.#trashEntry(t.path);
    else if (action === 'new-folder' && t.folder) await this.#newFolder(t.path);
    else if (action === 'new-file' && t.folder) {
      await this.#api.project.newFile(t.path);
      await this.#refreshFiles();
    }
  }

  /** New Folder: `untitled folder` is made, shown, and its name is offered for typing, as Finder does. */
  async #newFolder(parent: FileId | ''): Promise<void> {
    const result = await this.#api.project.newFolder(parent).catch((err: unknown) => ({ ok: false as const, message: errorText(err) }));
    if (!result.ok) {
      if (result.message) this.#status.set('message', `No folder was made: ${result.message}`);
      return;
    }
    await this.#refreshFiles();
    this.#sidebar.startRename(result.path);
  }

  /** Rename, typed in the file list: main renames, then the window follows (#moved). */
  async #renameEntry(from: FileId, name: string): Promise<FileOpResult> {
    const result = await this.#api.project.rename(from, name).catch((err: unknown) => ({ ok: false as const, message: errorText(err) }));
    if (result.ok && result.path !== from) await this.#moved(from, result.path);
    // renamed, but .texforge.toml could not follow: it is as it was, and still names the old path
    if (result.ok && result.note) this.#notices.show({ id: 'rename-toml', tone: 'warning', text: result.note.text, detail: result.note.detail });
    return result;
  }

  /**
   * An entry of the project was renamed (main has done it): the window follows. The document
   * typeset, if it moved, is typeset under its new name, from a new session (a session typesets
   * one main file; the old one goes). Open tabs keep their buffers, unsaved text and undo history
   * under the new names. The session is told that the old paths are gone and is given the files
   * under the new ones (open files' text from the editor, the others' bytes from disk), since it
   * keeps what it has read and may have looked for a new name before. Sources are not rewritten:
   * an `\input` of the old name now finds nothing, as on the command line.
   */
  async #moved(from: FileId, to: FileId): Promise<void> {
    const at = (f: FileId | null | undefined): FileId | null => (f ? movedPath(f, from, to) : null);
    const listed = this.#listing.filter((f) => isUnder(f.path, from)).map((f) => f.path);
    const info = this.#fromMain;
    const main = at(info?.main);
    if (info && main) this.#fromMain = { ...info, main };
    // engines runs asked for follow their documents (main moves what it remembers, and sends it with the next project)
    if (info) {
      for (const m of [this.#runEngines, this.#runChecked] as Array<Map<string, unknown>>) {
        const moved = movedRunKeys(m, info.root, from, to);
        m.clear();
        for (const [k, v] of moved) m.set(k, v);
      }
      const forgotten = movedRunKeys([...this.#runForgotten].map((k) => [k, null] as [string, null]), info.root, from, to);
      this.#runForgotten.clear();
      for (const [k] of forgotten) this.#runForgotten.add(k);
      const runs = this.#fromMain?.runEngines;
      if (this.#fromMain && runs) this.#fromMain = { ...this.#fromMain, runEngines: Object.fromEntries(Object.entries(runs).map(([f, r]) => [at(f) ?? f, r])) };
    }
    const d = this.#document;
    const shown = at(d?.main);
    if (d && shown) {
      this.#document = { ...d, main: shown };
      if (this.#fromMain) await this.#setProject(this.#shown(this.#fromMain));
    }
    this.#sessions.forget((m) => isUnder(m, from));
    this.#consideredTab = at(this.#consideredTab) ?? this.#consideredTab;
    for (const file of [...this.#saveFailed.keys()]) if (isUnder(file, from)) this.#saveFailed.delete(file);
    // open tabs follow (the editor tells the session)
    const open = new Set(this.#editor.buffers().map((b) => b.file));
    for (const file of open) {
      const next = at(file);
      if (next) this.#editor.rename(file, next);
    }
    // the files not open
    const changes: FileChange[] = [];
    let sent = 0;
    for (const file of listed) {
      if (open.has(file)) continue;
      const next = at(file)!;
      const gone = this.#editor.baseVersion(file) + 1;
      this.#editor.setBaseVersion(file, gone);
      changes.push({ file, version: gone, deleted: true });
      const had = this.#closedTexts.get(file);
      this.#closedTexts.delete(file);
      // past a few dozen MiB, the session reads the rest from disk when it needs them
      if (sent > MOVED_BYTES) continue;
      const bytes = await this.#api.fs.readBytes(next).catch(() => null);
      if (!bytes) continue;
      sent += bytes.length;
      const version = this.#editor.baseVersion(next) + 1;
      this.#editor.setBaseVersion(next, version);
      changes.push({ file: next, version, text: bytes });
      if (had !== undefined) this.#closedTexts.set(next, decodeText(bytes).text);
    }
    if (changes.length > 0) {
      this.#epochAtChange = this.#epoch;
      this.#send({ type: 'files', changes });
    }
    await this.#refreshFiles();
    this.#status.set('message', `renamed ${from} to ${to}`, '', { 'data-renamed': to });
  }

  /**
   * Move to Trash: main asks first if open files in it have unsaved changes, then trashes. Their
   * tabs close, unsaved text and all; the session is told the files are gone.
   */
  async #trashEntry(path: FileId): Promise<void> {
    const unsaved = this.#editor.buffers().filter((b) => b.dirty && isUnder(b.file, path)).map((b) => b.file);
    const row = this.#sidebar.rowOf(path);
    const result = await this.#api.project.trash(path, unsaved).catch((err: unknown) => ({ ok: false as const, message: errorText(err) }));
    if (!result.ok) {
      if (result.message) this.#status.set('message', `${path} was not moved to the Trash: ${result.message}`);
      return;
    }
    const gone = new Set(this.#listing.filter((f) => isUnder(f.path, path)).map((f) => f.path));
    for (const b of this.#editor.buffers()) {
      if (!isUnder(b.file, path)) continue;
      gone.add(b.file);
      this.#editor.close(b.file);
    }
    const changes: FileChange[] = [];
    for (const file of gone) {
      const version = this.#editor.baseVersion(file) + 1;
      this.#editor.setBaseVersion(file, version);
      changes.push({ file, version, deleted: true });
      this.#closedTexts.delete(file);
      this.#saveFailed.delete(file);
    }
    this.#sessions.forget((m) => isUnder(m, path));
    if (changes.length > 0) {
      this.#epochAtChange = this.#epoch;
      this.#send({ type: 'files', changes });
    }
    await this.#refreshFiles();
    if (row >= 0) this.#sidebar.focusRow(row);
    this.#status.set('message', `moved ${path} to the Trash`, '', { 'data-trashed': path });
  }

  async #reveal(file: FileId, line: number, column?: number, version?: number): Promise<void> {
    if (await this.#openFile(file)) this.#editor.reveal(file, line, column, version);
  }

  /** A place the preview pointed at (inverse search): the preview is there already, so the cursor's move there is not followed. */
  async #revealFromPreview(file: FileId, line: number, column?: number): Promise<void> {
    this.#revealedAt = performance.now();
    await this.#reveal(file, line, column);
    this.#revealedAt = performance.now();
  }

  /**
   * A drag over the pages with the modifier (docs/08 §6): the same words selected in the editor,
   * in the file where it began, the preview left where it is. False: the text there has no place of
   * its own in the project's files (the preview then does what a click there does).
   */
  async #selectFromPage(page: PageText): Promise<boolean> {
    // (what was said of the drag before is not about this one)
    this.#status.unflash(this.#dragSaid);
    const at = fileOfPageText(page);
    if (!at) return false;
    this.#revealedAt = performance.now();
    if (!(await this.#openFile(at.file))) return true; // the status bar says why not
    const found = this.#editor.selectFromPage?.(at.file, page) ?? null;
    this.#revealedAt = performance.now();
    if (!found) return false;
    const lines = found.kind === 'lines';
    const said: string[] = [];
    if (found.moved) said.push('Changed since the page was typeset: the selection may be at another place.');
    if (at.other) said.push(`${lines ? 'Whole lines' : 'Selected'} in ${at.file} only: the highlight goes on into ${at.other}.${lines ? ' The words were not found in the source.' : ''}`);
    else if (lines) said.push('Whole lines selected: the words were not found in the source.');
    else if (found.kind === 'part') said.push('Part of the highlight selected: the rest is elsewhere in the source.');
    if (found.kind === 'start') said.push('Only the lines where the drag began: the rest reaches far beyond the highlight.');
    if (found.cutsNote) said.unshift('One end is inside a footnote: typing here would take it apart.');
    if (said.length > 0) this.#status.flash((this.#dragSaid = said.join(' ')));
    return true;
  }

  #editorChanged(): void {
    this.#ai?.placeChanged();
    this.#assistant?.tabsChanged();
    const buffers = this.#editor.buffers();
    const dirty = buffers.some((b) => b.dirty);
    if (dirty !== this.#dirty) {
      this.#dirty = dirty;
      this.#api.window.setDirty(dirty);
    }
    if (dirty && this.#settings.editor.autosave === 'delay') this.#scheduleAutosave();
    this.#viewKeeper.changed();
    // a read-only tab on screen: main disables File → Save meanwhile
    const readOnly = (this.#editor.readOnlyShown?.() ?? null) !== null;
    if (readOnly !== this.#readOnlyTold) {
      this.#readOnlyTold = readOnly;
      this.#api.texFiles.shown(readOnly);
    }
    const active = buffers.find((b) => b.file === this.#editor.active);
    this.#sidebar.setActive(active?.file ?? null);
    // A tab shown by a switch reports no cursor until it moves: the Outline's current entry is
    // judged by the cursor in the file on screen, not by the last tab's (which put a PostScript
    // file's last page current, its headings being "before" the cursor in another file).
    const at = active && this.#cursor?.file !== active.file ? this.#editor.cursorPosition() : null;
    if (at) {
      this.#cursor = { file: at.file, line: at.line };
      this.#updateCurrentSection();
    }
    if ((active?.file ?? null) !== this.#wrapShownFor) {
      this.#wrapShownFor = active?.file ?? null;
      this.#showWrap();
    }
    this.#considerDocument(active?.file ?? null);
    if (active) {
      const f = describeFormat(active.format);
      this.#status.set('format', `${f.encoding} · ${f.eol}`);
    } else this.#status.set('format', '');
    // Problem lines follow the text as it is edited; redrawn when the typing pauses.
    if (this.#problemsTimer) clearTimeout(this.#problemsTimer);
    this.#problemsTimer = setTimeout(() => this.#sidebar.refreshProblems(), 300);
    // the Outline of a `.bib` file on screen follows its text when the typing pauses (at once on a switch)
    if (this.#bibTimer) clearTimeout(this.#bibTimer);
    const switched = (active?.file ?? null) !== this.#bibFile && (this.#bibFile !== null || /\.bib$/i.test(active?.file ?? ''));
    this.#bibTimer = setTimeout(() => this.#updateBibOutline(), switched ? 0 : 250);
  }

  #updateBibOutline(): void {
    this.#bibTimer = null;
    const outline = this.#editor.bibOutline?.() ?? null;
    this.#bibFile = outline?.file ?? null;
    this.#sidebar.setBibOutline(outline?.rows ?? null);
    const cursor = this.#cursor;
    if (outline && cursor && cursor.file === outline.file) this.#sidebar.setBibCurrentLine(cursor.line);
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
    if (!this.#dirty || this.#settings.editor.autosave === 'off' || this.#savingAs) return;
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
   * File → Save As…: the tab on screen to a new file, named in main's save panel (main/save-as.ts:
   * the path is main's, never the window's). The tab's own file stays as it is on disk: unsaved
   * changes go to the new file only, and nothing is autosaved meanwhile.
   *
   * A file of the project: the tab follows the new file, as after a rename (its text, undo
   * history and place among the tabs; a picture window's link with it), and so does the
   * typesetting if it was the document typeset (a session for the new file, under its own job
   * name). The session gets the old file back as it is on disk. `\input` lines that name the old
   * file are not changed. A read-only tab of the TeX installation is replaced by a tab of its
   * editable copy. A file outside the project: main opens it in its own project's window, and
   * this tab stays on the old file, its unsaved changes taken back (one Undo step) so that no
   * autosave writes them there.
   */
  async #saveAs(): Promise<void> {
    if (this.#savingAs) return;
    const ro = this.#editor.readOnlyShown?.() ?? null;
    const from = ro ? null : this.#editor.active;
    if (!ro && from === null) return;
    this.#savingAs = true;
    if (this.#autosaveTimer) clearTimeout(this.#autosaveTimer);
    this.#autosaveTimer = null;
    try {
      while (this.#saving) await this.#saving;
      const b = from === null ? undefined : this.#editor.buffers().find((x) => x.file === from);
      const text = ro ? (this.#editor.readOnlyText?.(ro.key) ?? null) : (b?.text ?? null);
      if (text === null) return;
      const name = ro ? ro.name : basename(from!);
      const request: SaveAsRequest = { file: from, key: ro?.key ?? null, name, text, format: ro ? (this.#readOnlyFormats.get(ro.key) ?? null) : b!.format, open: this.#editor.tabs() };
      const result = await this.#api.fs.saveAs(request).catch((err: unknown) => ({ ok: false as const, reason: 'io' as const, message: errorText(err) }));
      if (!result.ok) {
        // the tab's own file chosen: File → Save
        if (result.reason === 'same') {
          if (from !== null) await this.#save([from], false);
        } else if ('message' in result) {
          this.#notices.show({ id: 'save-as', tone: 'error', text: `${name} was not saved under a new name.`, detail: /[.!?]$/.test(result.message) ? result.message : `${result.message}.`, timeoutMs: 15_000 });
        }
        return;
      }
      if (result.where === 'outside') {
        if (from !== null) await this.#takeBackUnsaved(from);
        this.#status.set('message', `saved as ${result.path}, opened in its own window`, '', { 'data-saved-as': result.path });
        return;
      }
      if (ro) await this.#copyOpened(ro.key, result.path);
      else await this.#followSaveAs(from!, result.path, text, result.stamp);
      this.#status.set('message', `saved as ${result.path}`, '', { 'data-saved-as': result.path });
    } finally {
      this.#savingAs = false;
      if (this.#dirty && this.#settings.editor.autosave === 'delay') this.#scheduleAutosave();
    }
  }

  /**
   * Saved As a file of the project (main has written it): the tab follows it, and the document
   * typeset with it, if it was that tab's file, from a session of its own (under the new name, the
   * old document's session kept as any other's); the session gets the old file as it is on disk.
   */
  async #followSaveAs(from: FileId, to: FileId, text: string, stamp: FileStamp): Promise<void> {
    const old = await this.#api.fs.readBytes(from).catch(() => null);
    const d = this.#document;
    const graphics = graphicsFileKind(from) !== null;
    if (d?.main === from && this.#fromMain && (graphics ? graphicsFileKind(to) !== null : isTexSource(to))) {
      // the new document first, as a rename does (#moved): the tab's move then shows nothing new
      this.#consideredTab = to;
      if (graphics) await this.#showGraphics(to);
      else await this.#chooseDocument(to, text);
      // a main file that is not a document of its own by its text (its preamble in another file)
      if (this.#document?.main === from && this.#fromMain) {
        this.#document = { ...this.#document, main: to };
        void this.#api.project.showDocument(to).catch(() => undefined);
        await this.#setProject(this.#shown(this.#fromMain));
      }
    }
    if (this.#consideredTab === from) this.#consideredTab = to;
    this.#saveFailed.delete(from);
    // the tab follows (the editor tells the session the old name is gone and gives it the text under the new one)
    if (!this.#editor.rename(from, to)) {
      // its tab was closed meanwhile: the new file in a tab of its own
      await this.#openFile(to);
      await this.#refreshFiles();
      return;
    }
    this.#editor.markSaved(to, text, stamp);
    this.#closedTexts.delete(to);
    // the old file, as it is on disk, back for the session (which may read it: an \input of it)
    if (old) {
      const version = this.#editor.baseVersion(from) + 1;
      this.#editor.setBaseVersion(from, version);
      this.#closedTexts.set(from, decodeText(old).text);
      this.#epochAtChange = this.#epoch;
      this.#send({ type: 'files', changes: [{ file: from, version, text: old }] });
    }
    await this.#refreshFiles();
  }

  /** A read-only tab Saved As a file of the project: a tab of the copy, editable, in its place. */
  async #copyOpened(key: string, to: FileId): Promise<void> {
    // the session hears of the new file (a package found in the project before the installation's)
    if (this.#closedTexts.has(to)) await this.#closedChanged(to);
    else this.#send({ type: 'disk', files: [to] });
    if (await this.#openFile(to)) this.#editor.close(key);
    await this.#refreshFiles();
  }

  /** A tab Saved As a file outside the project keeps its file, back to its saved text (one Undo step). */
  async #takeBackUnsaved(file: FileId): Promise<void> {
    if (!this.#editor.buffers().find((b) => b.file === file)?.dirty) return;
    const read = await this.#api.fs.read(file).catch(() => null);
    if (read) this.#editor.reload(read);
  }

  /**
   * Files changed on disk by another program (main's watcher). A clean buffer follows the disk;
   * a modified one is offered the choice; either way the session hears of it (docs/03 §2: a
   * change on disk to an open file is the client's to resolve and then report). A file never
   * opened is the session's: it is told the names (`disk`), and reads again those the document
   * read, whatever they are (a `.bib`, a figure, a chapter).
   */
  async #filesChanged(paths: FileId[], listing: boolean): Promise<void> {
    const open = new Map(this.#editor.buffers().map((b) => [b.file, b]));
    const disk = paths.filter((f) => !open.has(f) && !this.#closedTexts.has(f));
    if (disk.length > 0) this.#send({ type: 'disk', files: disk });
    if (listing) await this.#refreshFiles();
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
    const main = this.#project?.main;
    if (!main) return;
    if (graphicsFileKind(main) === 'metafont') {
      this.#notices.show({ id: 'export', tone: 'info', text: `${basename(main)} is not exported`, detail: 'A Metafont file’s characters are shown in the preview only.', timeoutMs: 10_000 });
      return;
    }
    const to = await this.#api.project.exportDialog(main);
    if (!to) return;
    const id = this.#nextId++;
    this.#exports.set(id, { to, started: Date.now() });
    const graphics = graphicsFileKind(main);
    const detail = graphics === 'metapost' ? 'Each figure a page, made by MetaPost and Ghostscript.' : graphics === 'postscript' ? 'Every page, made by Ghostscript.' : 'A clean build with the engine in its ordinary mode; the preview carries on.';
    this.#notices.show({ id: 'export', tone: 'info', text: `Exporting ${basename(to)}…`, detail, sticky: true });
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

  /**
   * The editor's context menu (main/editor-menu.ts): the documentation of the package clicked, or
   * its file in a read-only tab; Rename for the key clicked (the cursor put on it, then F2's
   * command, so the same dialog); Edit Picture for a click in a picture (the cursor put there,
   * then Edit → Edit Picture's own function).
   */
  async #contextMenu(target: EditorMenuTarget, place: () => boolean): Promise<void> {
    const choice = await this.#api.window.editorMenu({ kind: target.kind, key: target.key, ...(target.picture ? { picture: true as const } : {}), ...(target.table ? { table: true as const } : {}) }).catch(() => null);
    const named = target.kind === 'package' || target.kind === 'class';
    if (choice === 'docs' && named) await this.#api.docs.open(target.key);
    else if (choice === 'source' && named) await this.openInstallationFile(packageFileOf(target));
    else if (choice === 'rename' && (target.kind === 'label' || target.kind === 'cite') && place()) await this.#extras?.runner.run('edit.rename-key', 'menu');
    else if (choice === 'picture' && (target.kind === 'picture' || target.picture) && place()) await this.#pictures?.editAtCursor();
    else if (choice === 'table' && (target.kind === 'table' || target.table) && place()) await this.#tables?.editAtCursor();
  }

  async #command(cmd: MenuCommand): Promise<void> {
    switch (cmd) {
      case 'save':
        if (this.#editor.active) await this.#save([this.#editor.active], false);
        break;
      case 'save-as':
        await this.#saveAs();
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
        this.#sides.toggle('left');
        break;
      case 'toggle-right-sidebar':
        this.#sides.toggle('right');
        break;
      case 'toggle-ai-bar':
        this.#toggleAiBar();
        break;
      case 'swap-panes':
        this.#setUi({ swapped: !this.#settings.ui.swapped }, true);
        break;
      case 'show-files':
      case 'show-outline':
      case 'show-problems':
        this.#sides.show(cmd === 'show-files' ? 'files' : cmd === 'show-outline' ? 'outline' : 'problems');
        break;
      case 'panels-back':
        this.#sides.putBack();
        break;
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
      case 'go-back':
      case 'go-forward':
        this.#preview.command(cmd);
        break;
      default:
        // View → Move Panel (`move-panel:<panel>:<place>`)
        if (cmd.startsWith('move-panel:')) {
          const [, panel, place] = cmd.split(':') as [string, PanelId, Place];
          this.#sides.move(panel, place);
        }
    }
  }
}

/** After this many painted frames (or 100 ms each, where none is painted): what was changed has been laid out. */
const frames = async (n: number): Promise<void> => {
  for (let i = 0; i < n; i++) {
    await new Promise<void>((done) => {
      requestAnimationFrame(() => done());
      setTimeout(done, 100);
    });
  }
};

function basename(p: string): string {
  return p.split(/[\\/]/).pop() ?? p;
}

function errorText(err: unknown): string {
  return (err as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
}
