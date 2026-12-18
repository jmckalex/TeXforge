/**
 * The editor pane of the shell (`packages/app`, `EditorPane` in src/renderer/panes.ts): one
 * CodeMirror view, one editor state per open file (swapped in with `setState`), and for each
 * file the buffer that tracks what the session has. Every transaction that changes a document
 * becomes one `files` message: the user's change and the wrap changes it caused travel
 * together, at the next version.
 *
 * The types here mirror the app's structurally (this package does not import the app); the
 * app's `panes-config.ts` checks them where it hands this pane to the shell.
 */

import { openSearchPanel } from '@codemirror/search';
import { forEachDiagnostic } from '@codemirror/lint';
import { isolateHistory } from '@codemirror/commands';
import { ChangeSet, Compartment, EditorSelection, EditorState, Prec, Text, Transaction, type Extension, type StateEffect, type TransactionSpec } from '@codemirror/state';
import { EditorView, keymap, type KeyBinding } from '@codemirror/view';
import type { FileChange, FileId, FilesChanged, SessionMessage, Structure, View } from '@texforge/protocol';
import { settingsFromWrapTable, type WrapSettings } from '@texforge/wrap';
import { FileBuffer } from './buffer.ts';
import { describeFormat, type TextFormat } from './bytes.ts';
import type { CompletionData } from './completion.ts';
import { DiagnosticStore, lintSpec } from './diagnostics.ts';
import {
  baseKeymap, baseKeymapCompartment, editorExtensions, fontTheme, keymapCompartment, keymapExtension, themeCompartment, wrapCompartment, wrapExtension, type KeymapName,
} from './setup.ts';
import { primeWrapIndex, repairSelection, rewrapFile, rewrapParagraph, wrapStatus } from './wrap.ts';
import { EDITOR_COMMANDS } from './commands.ts';
import { INSERT_EVENT, insertConstruct, type InsertSpec } from './insert.ts';
import { citeSpec } from './cite.ts';
import { EditorAssist, type AssistApi } from './assist/index.ts';
import { stepFrom, TabStrip, neighbourOf } from './tabs.ts';
import { insertSnippet, snippetConfig, type SnippetConfig } from './snippets/editor.ts';
import { SnippetLibrary, type Snippet } from './snippets/library.ts';

/** The app's command keys (registry commands scoped to the editor), above the default keymap. */
const commandKeysCompartment = new Compartment();
/** The project tools' extensions (change marks, the word count's listener), in every file's state. */
const toolsCompartment = new Compartment();
/** Snippets (docs/18): the library in force and its switches. */
const snippetsCompartment = new Compartment();

// ---------------------------------------------------------------- the shell's types, structurally

export interface FileStamp {
  mtimeMs: number;
  size: number;
}

export interface FileRead {
  path: FileId;
  text: string;
  format: TextFormat;
  stamp: FileStamp;
  roundTrips: boolean;
}

export interface BufferState {
  file: FileId;
  text: string;
  version: number;
  format: TextFormat;
  stamp: FileStamp | null;
  dirty: boolean;
}

export interface EditorHost {
  send(message: FilesChanged | View): void;
  changed(): void;
  /** The cursor rests at this line (1-based) of this file (after the same pause as `view`). */
  cursor?(file: FileId, line: number): void;
  /**
   * The cursor moved with no edit (a click, a key, Go to Line, a reveal): at once, with its new
   * line (1-based). A cursor moved by an edit (typing, a refill, undo) does not call it.
   */
  moved?(file: FileId, line: number): void;
  /**
   * The user closed a file's tab (its close button, a middle click, Delete on the tab): the shell
   * saves unsaved changes first, then calls `close`. Absent, the pane closes the tab at once.
   */
  closeTab?(file: FileId): void;
  /** Show a notice in the window's strip (editing assistance: a pasted image saved, Tidy Table's reason). */
  notice?(n: { id: string; tone: 'info' | 'warning' | 'error'; text: string; detail?: string; actions?: Array<{ label: string; run(): void; testId?: string }>; timeoutMs?: number }): void;
}

/** Commands the shell's menus send to the editor. */
export type EditorCommand = 'find' | 'rewrap-paragraph' | 'rewrap-file';

/** The user's defaults for hard wrap; each key the project's `[wrap]` table sets wins. */
export interface UserWrap {
  mode: WrapSettings['mode'];
  column: number;
  /** Return inside a paragraph makes a kept break (docs/09 §4.2); absent: on. */
  keepBreaks?: boolean;
}

/** The wrap settings a `UserWrap` stands for. */
function userWrapSettings(w: UserWrap): Partial<WrapSettings> {
  return { mode: w.mode, column: w.column, keepMarkedBreaks: w.keepBreaks ?? true };
}

/** The part of the preload API (`window.texforge`) the pane uses; all of it optional. */
export interface PaneApi {
  project?: {
    current(): Promise<ProjectLike | null>;
    files?(): Promise<Array<{ path: FileId }>>;
  };
  settings?: {
    get(): Promise<{ editor: { fontSize: number; keymap: KeymapName; fontFamily?: string; wrap?: UserWrap } }>;
  };
  on?(event: 'project', listener: (payload: ProjectLike) => void): () => void;
}

export interface ProjectLike {
  wrap: { mode: WrapSettings['mode']; column: number; table: Record<string, unknown> };
}

export type WrapOverride = 'project' | WrapSettings['mode'];

/** What the pane exposes on its content element as `texforgeEditor`, for the smoke test. */
export interface EditorProbe {
  file(): FileId | null;
  text(): string;
  select(anchor: number, head?: number): void;
  /** Offset of line `line` (1-based), column `column` (1-based). */
  pos(line: number, column?: number): number;
  cursor(): number;
  wrap(): { mode: string; column: number; active: boolean; reason?: string };
  setWrap(mode: WrapOverride): void;
  /** The cursor's 1-based line. */
  line(): number;
  /** Settings in force: font size and family, keymap. */
  config(): { fontSize: number; fontFamily: string; keymap: string };
  /** The 1-based lines that carry a diagnostic now (mapped through edits), by severity. */
  marked(): Array<{ line: number; severity: string; message: string }>;
  /** Whether the file's buffer differs from the text on disk. */
  dirty(file?: FileId): boolean;
  /** The open files, in the order of their tabs. */
  tabs(): FileId[];
}

// ---------------------------------------------------------------- the pane

interface Entry {
  state: EditorState;
  buffer: FileBuffer;
  saved: Text;
  stamp: FileStamp | null;
  /** Problems to show: mixed line ends; the text cannot be written. */
  note: string | null;
  /** Where the view was scrolled when another file was shown. */
  scroll?: StateEffect<unknown>;
}

export function createEditorPane(host: EditorHost, api?: PaneApi): TexEditorPane {
  return new TexEditorPane(host, api);
}

export class TexEditorPane {
  readonly #host: EditorHost;
  readonly #api: PaneApi | undefined;
  readonly #entries = new Map<FileId, Entry>();
  readonly #diagnostics = new DiagnosticStore();
  #structure: Structure | null = null;
  #files: { at: number; list: readonly string[] } | null = null;
  #active: FileId | null = null;
  #view: EditorView | null = null;
  #root: HTMLElement | null = null;
  #els: Record<'version' | 'problem' | 'wrap' | 'format', HTMLElement> | null = null;
  #tabs: TabStrip | null = null;
  #panel: HTMLElement | null = null;
  #modeSelect: HTMLSelectElement | null = null;
  #projectWrap: Partial<WrapSettings> = { keepMarkedBreaks: true };
  /** What the project's `[wrap]` table sets (only the keys it has). */
  #projectTable: Partial<WrapSettings> = {};
  #userWrap: UserWrap = { mode: 'fill', column: 80 };
  #override: WrapOverride = 'project';
  #keymap: KeymapName = 'default';
  #fontSize = 13;
  #fontFamily = '';
  #viewTimer: ReturnType<typeof setTimeout> | null = null;
  #inverse: { file: FileId; line: number; version: number } | null = null;
  #unsubscribe: Array<() => void> = [];
  #empty: EditorState;
  readonly #completion: CompletionData;
  /** Editing assistance (assist/): completion's project index, spelling, images, typewriter mode. */
  readonly #assist: EditorAssist;
  #commandKeys: Extension = [];
  /** CodeMirror keys the registry has taken (removed from the base keymap). */
  #released: readonly string[] = [];
  #tools: Extension = [];
  #snippets: SnippetConfig = { library: SnippetLibrary.empty(), enabled: true, auto: true };
  /** Versions the session already has of files not open yet (`setBaseVersion`). */
  readonly #baseVersions = new Map<FileId, number>();

  constructor(host: EditorHost, api?: PaneApi) {
    this.#host = host;
    this.#api = api;
    this.#completion = {
      labels: () => this.#structure?.labels ?? [],
      citations: () => this.#structure?.citations ?? [],
      files: () => this.#projectFiles(),
      current: () => this.#active,
    };
    this.#assist = new EditorAssist(api as AssistApi | undefined, {
      buffers: () => [...this.#entries].map(([file, e]) => ({ file, doc: file === this.#active && this.#view ? this.#view.state.doc : e.state.doc })),
      reconfigure: (effect) => this.#reconfigure(effect),
      notify: (n) => this.#host.notice?.(n),
    });
    this.#empty = EditorState.create({ doc: '', extensions: [EditorState.readOnly.of(true), EditorView.editable.of(false)] });
  }

  get active(): FileId | null {
    return this.#active;
  }

  mount(element: HTMLElement): void {
    const doc = element.ownerDocument;
    const span = (cls: string, testid: string, text = ''): HTMLElement => {
      const e = doc.createElement('span');
      e.className = cls;
      e.dataset['testid'] = testid;
      e.textContent = text;
      return e;
    };
    const tabs = new TabStrip(doc, {
      show: (file) => this.show(file),
      close: (file) => (this.#host.closeTab ? this.#host.closeTab(file) : this.close(file)),
      focusEditor: () => this.focus(),
    });
    const version = span('ed-version', 'editor-version');
    const problem = span('ed-problem', 'editor-problem');
    const wrap = span('ed-version ed-wrap', 'editor-wrap');
    const format = span('ed-format', 'editor-format');
    const select = doc.createElement('select');
    select.className = 'ed-wrap-mode';
    select.dataset['testid'] = 'editor-wrap-mode';
    select.title = 'Hard wrap for this session (the project sets it in .texforge.toml)';
    for (const [value, label] of [['project', 'wrap: project'], ['fill', 'wrap: fill'], ['sentence', 'wrap: sentence'], ['off', 'wrap: off']] as const) {
      const o = doc.createElement('option');
      o.value = value;
      o.textContent = label;
      select.append(o);
    }
    select.addEventListener('change', () => this.setWrapMode(select.value as WrapOverride));
    // the native select, drawn as the header's text (styles.css), with a chevron of its own
    const selectBox = doc.createElement('span');
    selectBox.className = 'ed-wrap-select';
    selectBox.append(select);
    const header = doc.createElement('div');
    header.className = 'pane-header ed-header';
    header.append(tabs.element, problem, version, wrap, selectBox, format);
    const root = doc.createElement('div');
    root.className = 'ed-root';
    root.append(header);
    element.append(root);
    this.#root = root;
    this.#els = { version, problem, wrap, format };
    this.#tabs = tabs;
    this.#modeSelect = select;
    // CodeMirror styles itself with style sheets it makes at run time. In a document it adds a
    // <style> element, which the app's CSP (style-src 'self') refuses; in a shadow root it
    // adopts constructed style sheets, which the CSP allows. So the view lives in one.
    const host = doc.createElement('div');
    host.className = 'ed-cm';
    host.setAttribute('role', 'tabpanel');
    this.#panel = host;
    root.append(host);
    const shadow = host.attachShadow({ mode: 'open' });
    const win = doc.defaultView;
    if (win && 'CSSStyleSheet' in win) {
      const sheet = new win.CSSStyleSheet();
      sheet.replaceSync(':host { display: flex; flex-direction: column; flex: 1 1 0; min-height: 0; }');
      shadow.adoptedStyleSheets = [sheet];
    }
    this.#view = new EditorView({
      state: this.#empty,
      parent: shadow,
      root: shadow,
      dispatchTransactions: (trs, view) => this.#dispatch(trs, view),
    });
    this.#view.contentDOM.dataset['testid'] = 'editor-text';
    this.#view.contentDOM.setAttribute('aria-label', 'Source text');
    (this.#view.contentDOM as HTMLElement & { texforgeEditor?: EditorProbe }).texforgeEditor = this.#probe();
    this.#assist.mount(this.#view);
    void this.#loadSettings();
  }

  /** Open a file and show it (`show: false`: open it without showing, to edit it). */
  open(read: FileRead, show = true): void {
    if (!this.#entries.has(read.path)) {
      const doc = Text.of(read.text.split('\n'));
      const state = EditorState.create({ doc, extensions: this.#extensions() });
      const buffer = new FileBuffer(read.path, state.doc, { ...read.format }, this.#baseVersions.get(read.path) ?? 0);
      const entry: Entry = {
        state,
        buffer,
        saved: state.doc,
        stamp: read.stamp,
        note: read.format.mixedEol ? `mixed line endings; saving writes ${describeFormat(read.format).eol.split(' ')[0]}` : null,
      };
      this.#entries.set(read.path, entry);
      if (!read.roundTrips) {
        // The session read the disk bytes; this buffer will save different ones. Send it whole.
        const fc = buffer.whole(state.doc);
        if (fc !== null) this.#sendFiles(fc);
      }
      // build the wrap index ahead of the first keystroke
      setTimeout(() => this.#prime(read.path), 0);
    }
    if (show) this.show(read.path);
  }

  show(file: FileId): boolean {
    const entry = this.#entries.get(file);
    if (!entry || !this.#view) return false;
    if (file === this.#active) {
      this.#render();
      this.#host.changed();
      return true;
    }
    this.#stash();
    if (this.#active !== null) {
      const prev = this.#entries.get(this.#active);
      if (prev) prev.scroll = this.#view.scrollSnapshot();
    }
    this.#active = file;
    this.#view.setState(entry.state);
    // each file keeps its own scroll position; a file shown for the first time starts at its cursor
    this.#view.dispatch({ effects: entry.scroll ?? EditorView.scrollIntoView(entry.state.selection.main.head, { y: 'nearest', x: 'nearest' }) });
    this.#render();
    this.#host.changed();
    return true;
  }

  /** The open files, in the order of their tabs (the order they were opened). */
  tabs(): FileId[] {
    return [...this.#entries.keys()];
  }

  /** Show the tab `step` places along from the active one, wrapping round. False with fewer than two. */
  cycle(step: number): boolean {
    if (this.#entries.size < 2) return false;
    const to = stepFrom(this.tabs(), this.#active, step);
    return to !== null && this.show(to);
  }

  /**
   * Close a file's tab: its buffer leaves the pane, unsaved changes and all (the shell saves them
   * first). The session is told nothing: it keeps the file as it has it, at the buffer's version,
   * and a file opened again continues from that version. The tab beside it is shown; with none
   * left, the pane's empty state.
   */
  close(file: FileId): boolean {
    const e = this.#entries.get(file);
    if (!e) return false;
    this.#stash();
    const next = file === this.#active ? neighbourOf(this.tabs(), file) : this.#active;
    this.#baseVersions.set(file, Math.max(e.buffer.version, this.#baseVersions.get(file) ?? 0));
    this.#entries.delete(file);
    if (this.#inverse?.file === file) this.#inverse = null;
    if (file === this.#active) {
      this.#active = null;
      if (next !== null && this.show(next)) return true;
      this.#view?.setState(this.#empty);
    }
    this.#render();
    this.#host.changed();
    return true;
  }

  /**
   * The file was renamed (or its folder was): its buffer goes on under the new name, with its
   * text, unsaved changes, cursor and undo history, in the same place among the tabs. The session
   * is told that the old name is gone and is given the text under the new one, whole, at the
   * version after any it has of that name. A text that cannot be written in the file's encoding
   * goes as the saved text, and the rest when it can be written, as for any edit.
   */
  rename(from: FileId, to: FileId): boolean {
    const e = this.#entries.get(from);
    if (!e || from === to || this.#entries.has(to)) return false;
    this.#stash();
    const gone = Math.max(e.buffer.version, this.#baseVersions.get(from) ?? 0) + 1;
    this.#baseVersions.set(from, gone);
    const base = this.#baseVersions.get(to) ?? 0;
    this.#baseVersions.delete(to);
    const doc = e.state.doc;
    const changes: FileChange[] = [{ file: from, version: gone, deleted: true }];
    let buffer = new FileBuffer(to, doc, { ...e.buffer.format }, base);
    const whole = buffer.whole(doc);
    if (whole) changes.push(whole);
    else {
      buffer = new FileBuffer(to, e.saved, { ...e.buffer.format }, base);
      const saved = buffer.whole(e.saved);
      if (saved) changes.push(saved);
      buffer.change(e.saved, ChangeSet.of([{ from: 0, to: e.saved.length, insert: doc }], e.saved.length), doc);
    }
    e.buffer = buffer;
    const order = [...this.#entries];
    this.#entries.clear();
    for (const [file, entry] of order) this.#entries.set(file === from ? to : file, entry);
    if (this.#active === from) this.#active = to;
    if (this.#inverse?.file === from) this.#inverse = null;
    this.#files = null;
    this.#host.send({ type: 'files', changes });
    this.#render();
    this.#host.changed();
    return true;
  }

  buffers(): BufferState[] {
    this.#stash();
    return [...this.#entries.values()].map((e) => {
      const doc = e.state.doc;
      return {
        file: e.buffer.file,
        get text(): string {
          return doc.toString();
        },
        version: e.buffer.version,
        format: { ...e.buffer.format },
        stamp: e.stamp,
        dirty: !doc.eq(e.saved),
      };
    });
  }

  markSaved(file: FileId, text: string, stamp: FileStamp): void {
    const e = this.#entries.get(file);
    if (!e) return;
    this.#stash();
    e.saved = e.state.doc.toString() === text ? e.state.doc : Text.of(text.split('\n'));
    e.stamp = stamp;
    if (e.buffer.format.mixedEol) {
      e.buffer.saved();
      e.note = null;
    }
    this.#render();
    this.#host.changed();
  }

  receive(m: SessionMessage): void {
    switch (m.type) {
      case 'diagnostics': {
        const files = this.#diagnostics.apply(m);
        for (const [file, e] of this.#entries) if (files === null || files.has(file)) this.#lint(file, e);
        break;
      }
      case 'structure':
        this.#structure = m;
        break;
      case 'inverse':
        this.#inverse = { file: m.file, line: m.line, version: m.version };
        break;
    }
  }

  /**
   * Show a source position. `version`: the version of the file `line` belongs to (a diagnostic,
   * an outline entry), mapped through the edits made since; absent, an inverse-search reply just
   * received for this line gives it, else the line is taken as it is now.
   */
  reveal(file: FileId, line: number, column = 1, version?: number): void {
    if (!this.show(file) || !this.#view) return;
    const e = this.#entries.get(file)!;
    const state = this.#view.state;
    let pos: number | null = null;
    const inv = this.#inverse;
    const from = version ?? (inv && inv.file === file && inv.line === line ? inv.version : undefined);
    if (from !== undefined) {
      const old = e.buffer.log.docAt(from);
      if (old !== null && line >= 1 && line <= old.lines) {
        const l = old.line(line);
        const at = Math.min(l.to, l.from + Math.max(0, column - 1));
        const mapped = e.buffer.log.mapPos(from, at, 1);
        if (mapped !== null) pos = e.buffer.pending ? e.buffer.pending.mapPos(mapped, 1) : mapped;
      }
    }
    if (pos === null) {
      const l = state.doc.line(Math.min(Math.max(1, line), state.doc.lines));
      pos = Math.min(l.to, l.from + Math.max(0, column - 1));
    }
    pos = Math.min(pos, state.doc.length);
    this.#view.dispatch({ selection: EditorSelection.cursor(pos), effects: EditorView.scrollIntoView(pos, { y: 'center' }) });
    this.#view.focus();
  }

  focus(): void {
    this.#view?.focus();
  }

  /**
   * The file changed on disk and the buffer is to follow it (it was clean, or the user chose the
   * disk's version). The text is replaced by one change, which goes to the session like any
   * other edit (at the next version), can be undone, and is not re-wrapped. The buffer is clean
   * afterwards, with the disk's stamp. A changed encoding or line ending is taken over, and the
   * session then gets the whole text.
   */
  reload(read: FileRead): void {
    const e = this.#entries.get(read.path);
    if (!e) return;
    this.#stash();
    const before = e.state.doc.toString();
    const after = read.text;
    const formatChanged = JSON.stringify(e.buffer.format) !== JSON.stringify(read.format);
    if (before !== after) {
      let p = 0;
      const max = Math.min(before.length, after.length);
      while (p < max && before.charCodeAt(p) === after.charCodeAt(p)) p++;
      let q = 0;
      while (q < max - p && before.charCodeAt(before.length - 1 - q) === after.charCodeAt(after.length - 1 - q)) q++;
      const spec: TransactionSpec = {
        changes: { from: p, to: before.length - q, insert: after.slice(p, after.length - q) },
        annotations: Transaction.userEvent.of('reload'),
      };
      if (formatChanged) e.buffer.format = { ...read.format };
      this.#apply(read.path, e, spec, formatChanged);
    } else if (formatChanged) {
      e.buffer.format = { ...read.format };
      const fc = e.buffer.whole(e.state.doc);
      if (fc !== null) this.#sendFiles(fc);
    }
    e.saved = e.state.doc;
    e.stamp = read.stamp;
    e.note = read.format.mixedEol ? `mixed line endings; saving writes ${describeFormat(read.format).eol.split(' ')[0]}` : null;
    this.#render();
    this.#host.changed();
  }

  /**
   * The user keeps the buffer although the file changed on disk: from now on the buffer was
   * "read" with the disk's stamp (so saving overwrites without asking again), and the session,
   * which may have read the disk, is given the buffer's whole text at the next version.
   */
  keep(file: FileId, stamp: FileStamp): void {
    const e = this.#entries.get(file);
    if (!e) return;
    this.#stash();
    e.stamp = stamp;
    const fc = e.buffer.whole(e.state.doc);
    if (fc !== null) this.#sendFiles(fc);
    this.#render();
    this.#host.changed();
  }

  /** The text last read or saved (to tell a change on disk from the app's own save). */
  savedText(file: FileId): string | null {
    return this.#entries.get(file)?.saved.toString() ?? null;
  }

  /**
   * Carry line `line` of version `from` of a file to version `to` (docs/03: the editor's own
   * change history is what makes positions on stale pages right). Lines of versions the history
   * no longer holds, or of files not open, are returned unchanged.
   */
  mapLine(file: FileId, line: number, from: number | undefined, to: number | undefined): number {
    if (from === undefined || to === undefined || from === to) return line;
    const e = this.#entries.get(file);
    if (!e) return line;
    const log = e.buffer.log;
    const a = log.docAt(from);
    const b = log.docAt(to);
    if (a === null || b === null || line < 1 || line > a.lines) return line;
    const now = log.mapPos(from, a.line(line).from, 1);
    const since = log.changesSince(to);
    if (now === null || since === null) return line;
    const at = since.invertedDesc.mapPos(now, 1);
    return b.lineAt(Math.min(Math.max(0, at), b.length)).number;
  }

  /** The line in the editor's text now of line `line` of version `version` (the Problems list). */
  lineNow(file: FileId, line: number, version: number | undefined): number {
    const e = this.#entries.get(file);
    if (!e || version === undefined) return line;
    this.#stash();
    const old = e.buffer.log.docAt(version);
    if (old === null || line < 1 || line > old.lines) return line;
    let pos = e.buffer.log.mapPos(version, old.line(line).from, 1);
    if (pos === null) return line;
    if (e.buffer.pending) pos = e.buffer.pending.mapPos(pos, 1);
    const doc = e.state.doc;
    return doc.lineAt(Math.min(pos, doc.length)).number;
  }

  /** Where the cursor is: the file, its byte offset in what the session has, and the line now. */
  cursorPosition(): { file: FileId; offset: number; line: number } | null {
    const e = this.#active === null ? undefined : this.#entries.get(this.#active);
    if (!e || !this.#view || this.#view.state === this.#empty) return null;
    const head = this.#view.state.selection.main.head;
    return { file: e.buffer.file, offset: e.buffer.offset(e.buffer.toSent(head)), line: this.#view.state.doc.lineAt(head).number };
  }

  /** A command from the menus. False if it did nothing (no file, wrap off). */
  command(name: EditorCommand): boolean {
    const view = this.#view;
    if (!view || view.state === this.#empty) return false;
    view.focus();
    if (name === 'find') return openSearchPanel(view);
    if (name === 'rewrap-paragraph') return rewrapParagraph(view);
    return rewrapFile(view);
  }

  // ---------------------------------------------------------------- the command registry (docs/11 §5a)

  /** Insert a construct at every cursor of the file on screen (insert.ts). False without one. */
  insert(spec: InsertSpec): boolean {
    const view = this.#view;
    if (!view || view.state === this.#empty) return false;
    view.focus();
    return insertConstruct(view, spec);
  }

  /**
   * Cite keys from the bibliography panel at the cursor of the file on screen (cite.ts): into the
   * citation the cursor is in, or as a new `\command{…}`. False without a file or a valid key.
   */
  cite(keys: readonly string[], command: string): boolean {
    const view = this.#view;
    if (!view || view.state === this.#empty) return false;
    const spec = citeSpec(view.state, keys, command);
    if (!spec) return false;
    view.focus();
    view.dispatch(spec);
    return true;
  }

  /**
   * Ask main again for the bibliographies the document names, even when the names are unchanged
   * (the bibliography panel learns from that call which files to show).
   */
  refreshBibliographies(): Promise<void> {
    return this.#assist.index.refresh(true) ?? Promise.resolve();
  }

  /** Run an `EDITOR_COMMANDS` function by its command id. False if it did nothing. */
  runCommand(id: string): boolean {
    const view = this.#view;
    const fn = EDITOR_COMMANDS[id];
    if (!view || view.state === this.#empty || !fn) return false;
    view.focus();
    return fn(view);
  }

  /**
   * Whether the source text has the keyboard focus within its window (registry keys scoped to
   * the editor need it). Not CodeMirror's `hasFocus`, which also asks whether the window is the
   * focused one: a menu accelerator reaches only the focused window anyway, and a hidden test
   * window is never focused.
   */
  hasFocus(): boolean {
    const view = this.#view;
    return !!view && (view.root as Document | ShadowRoot).activeElement === view.contentDOM;
  }

  /**
   * The registry's keys for commands scoped to the editor, in every open file's keymap; and the
   * CodeMirror keys the registry takes, which leave the base keymap (not merely shadowed).
   */
  setCommandKeys(bindings: readonly KeyBinding[], released: readonly string[] = []): void {
    this.#commandKeys = Prec.high(keymap.of([...bindings]));
    this.#reconfigure(commandKeysCompartment.reconfigure(this.#commandKeys));
    if (released.join('\n') !== this.#released.join('\n')) {
      this.#released = [...released];
      this.#reconfigure(baseKeymapCompartment.reconfigure(baseKeymap(this.#released)));
    }
  }

  /** The text of an open file (on screen or not), or null. */
  textOf(file: FileId): string | null {
    this.#stash();
    return this.#entries.get(file)?.state.doc.toString() ?? null;
  }

  /**
   * Insert text into an open file, on screen or not (a `\usepackage` line in the main file):
   * one undo step of that file, sent to the session like any edit. False if it is not open.
   */
  insertInto(file: FileId, from: number, insert: string): boolean {
    this.#stash();
    const e = this.#entries.get(file);
    if (!e) return false;
    const at = Math.min(from, e.state.doc.length);
    this.#apply(file, e, { changes: { from: at, insert }, userEvent: INSERT_EVENT, annotations: isolateHistory.of('full') });
    this.#render();
    this.#host.changed();
    return true;
  }

  // ---------------------------------------------------------------- snippets (docs/18)

  /** The snippets in force and their switches, in every open file (and every file opened later). */
  setSnippets(cfg: Partial<SnippetConfig>): void {
    this.#snippets = { ...this.#snippets, file: () => this.#active, ...cfg };
    this.#reconfigure(snippetsCompartment.reconfigure(snippetConfig.of(this.#snippets)));
  }

  get snippets(): SnippetConfig {
    return this.#snippets;
  }

  /** Insert a snippet at the selection of the file on screen (Insert Snippet…, a snippet's key). */
  insertSnippet(s: Snippet): boolean {
    const view = this.#view;
    if (!view || view.state === this.#empty) return false;
    view.focus();
    return insertSnippet(view, s);
  }

  /** What completion knows of the project (labels, citations), for scripts' `tf.labels`, `tf.citations`. */
  get completionData(): CompletionData {
    return this.#completion;
  }

  /** The editor view of the file on screen, for scripts' snapshots and edits; null without one. */
  get view(): EditorView | null {
    return this.#view && this.#view.state !== this.#empty ? this.#view : null;
  }

  // ---------------------------------------------------------------- project tools (handover/project-tools.md)

  /** The project tools' extensions, in every open file's state (and every file opened later). */
  setTools(ext: Extension): void {
    this.#tools = ext;
    this.#reconfigure(toolsCompartment.reconfigure(ext));
  }

  /**
   * Replace ranges of an open file, on screen or not (Find in Project's Replace): one undo step
   * of that file, sent to the session like any edit. `userEvent` is not typing, so the hard wrap
   * refills nothing. Ranges are ascending and do not overlap. False if the file is not open.
   */
  replaceIn(file: FileId, changes: ReadonlyArray<{ from: number; to: number; insert: string }>, userEvent: string): boolean {
    this.#stash();
    const e = this.#entries.get(file);
    if (!e) return false;
    const len = e.state.doc.length;
    if (changes.length === 0 || changes.some((c) => c.from < 0 || c.to > len || c.from > c.to)) return false;
    this.#apply(file, e, { changes: changes.map((c) => ({ ...c })), userEvent, annotations: isolateHistory.of('full') });
    this.#render();
    this.#host.changed();
    return true;
  }

  /** Apply a transaction without changes (effects: the change marks) to an open file's state. */
  dispatchTo(file: FileId, spec: TransactionSpec): boolean {
    this.#stash();
    const e = this.#entries.get(file);
    if (!e || spec.changes !== undefined) return false;
    this.#apply(file, e, spec);
    return true;
  }

  /**
   * The session has version `version` of a file that is not open (the app sent it a new text):
   * when the file is opened, its buffer continues from there, so the next edit is newer.
   */
  setBaseVersion(file: FileId, version: number): void {
    if (!this.#entries.has(file)) this.#baseVersions.set(file, Math.max(version, this.#baseVersions.get(file) ?? 0));
  }

  /** The version the session has of a file not open, as far as this pane knows (0: none sent). */
  baseVersion(file: FileId): number {
    return this.#entries.get(file)?.buffer.version ?? this.#baseVersions.get(file) ?? 0;
  }

  dispose(): void {
    if (this.#viewTimer) clearTimeout(this.#viewTimer);
    for (const u of this.#unsubscribe) u();
    this.#assist.dispose();
    this.#view?.destroy();
    this.#root?.remove();
    this.#view = null;
  }

  // ---------------------------------------------------------------- settings at run time

  /** Override the project's wrap mode for this session ('project' restores it). */
  setWrapMode(mode: WrapOverride): void {
    this.#override = mode;
    if (this.#modeSelect && this.#modeSelect.value !== mode) this.#modeSelect.value = mode;
    this.#reconfigure(wrapCompartment.reconfigure(wrapExtension(this.#wrapSettings())));
  }

  setProjectWrap(settings: Partial<WrapSettings>): void {
    this.#projectTable = settings;
    this.#projectWrap = { ...userWrapSettings(this.#userWrap), ...settings };
    this.#reconfigure(wrapCompartment.reconfigure(wrapExtension(this.#wrapSettings())));
  }

  /** The user's wrap defaults (settings.json); the project's `[wrap]` keys still win. */
  setUserWrap(wrap: UserWrap): void {
    if (wrap.mode === this.#userWrap.mode && wrap.column === this.#userWrap.column && (wrap.keepBreaks ?? true) === (this.#userWrap.keepBreaks ?? true)) return;
    this.#userWrap = { ...wrap };
    this.setProjectWrap(this.#projectTable);
  }

  setFontFamily(family: string): void {
    this.#fontFamily = family;
    this.#reconfigure(themeCompartment.reconfigure(fontTheme(this.#fontSize, family)));
  }

  setKeymap(name: KeymapName): void {
    this.#keymap = name;
    this.#reconfigure(keymapCompartment.reconfigure(keymapExtension(name)));
  }

  setFontSize(px: number): void {
    this.#fontSize = px;
    this.#reconfigure(themeCompartment.reconfigure(fontTheme(px, this.#fontFamily)));
  }

  // ---------------------------------------------------------------- internals

  #wrapSettings(): Partial<WrapSettings> {
    return this.#override === 'project' ? this.#projectWrap : { ...this.#projectWrap, mode: this.#override };
  }

  #extensions() {
    return [
      editorExtensions({
        wrap: this.#wrapSettings(), keymap: this.#keymap, fontSize: this.#fontSize, fontFamily: this.#fontFamily, completion: this.#completion, released: this.#released,
        assist: { data: this.#assist.data(), typewriter: this.#assist.typewriterOn() },
      }),
      this.#assist.extensions(),
      commandKeysCompartment.of(this.#commandKeys),
      toolsCompartment.of(this.#tools),
      snippetsCompartment.of(snippetConfig.of(this.#snippets)),
    ];
  }

  #reconfigure(effect: ReturnType<typeof wrapCompartment.reconfigure>): void {
    this.#stash();
    for (const [file, e] of this.#entries) {
      if (file === this.#active && this.#view) this.#view.dispatch({ effects: effect });
      else e.state = e.state.update({ effects: effect }).state;
    }
    this.#render();
  }

  /** Keep the active file's state from the view. */
  #stash(): void {
    if (this.#active === null || !this.#view) return;
    const e = this.#entries.get(this.#active);
    if (e && this.#view.state !== this.#empty) e.state = this.#view.state;
  }

  #dispatch(trs: readonly Transaction[], view: EditorView): void {
    view.update(trs);
    const e = this.#active === null ? undefined : this.#entries.get(this.#active);
    if (!e || view.state === this.#empty) return;
    const repair = repairSelection(view.state);
    if (repair !== null) view.update([view.state.update(repair)]);
    e.state = view.state;
    let changed = false;
    let moved = false;
    for (const tr of trs) {
      if (tr.selection) moved = true;
      if (!tr.docChanged) continue;
      changed = true;
      const fc = e.buffer.change(tr.startState.doc, tr.changes, tr.newDoc);
      if (fc !== null) this.#sendFiles(fc);
    }
    if (changed) {
      e.note = e.buffer.problem ?? (e.buffer.format.mixedEol ? e.note : null);
      this.#render();
      this.#host.changed();
    }
    if (changed || moved) this.#scheduleView();
    if (moved && !changed) this.#host.moved?.(e.buffer.file, view.state.doc.lineAt(view.state.selection.main.head).number);
  }

  #sendFiles(change: FileChange): void {
    this.#host.send({ type: 'files', changes: [change] });
  }

  /** Apply a transaction to a file's state, on screen or not, and send what changed. */
  #apply(file: FileId, e: Entry, spec: TransactionSpec, whole = false): void {
    if (file === this.#active && this.#view) {
      if (whole) {
        // the session gets the whole text below, not edits in a format it no longer has
        const tr = this.#view.state.update(spec);
        this.#view.update([tr]);
        e.state = this.#view.state;
        const fc = e.buffer.whole(e.state.doc);
        if (fc !== null) this.#sendFiles(fc);
      } else this.#view.dispatch(spec);
      return;
    }
    const tr = e.state.update(spec);
    e.state = tr.state;
    const fc = whole ? e.buffer.whole(tr.newDoc) : e.buffer.change(tr.startState.doc, tr.changes, tr.newDoc);
    if (fc !== null) this.#sendFiles(fc);
  }

  #scheduleView(): void {
    if (this.#viewTimer) return;
    this.#viewTimer = setTimeout(() => {
      this.#viewTimer = null;
      const e = this.#active === null ? undefined : this.#entries.get(this.#active);
      if (!e || !this.#view) return;
      const head = this.#view.state.selection.main.head;
      const offset = e.buffer.offset(e.buffer.toSent(head));
      this.#host.send({ type: 'view', pages: null, cursor: { file: e.buffer.file, offset }, follow: true });
      this.#host.cursor?.(e.buffer.file, this.#view.state.doc.lineAt(head).number);
      this.#renderWrap();
    }, 150);
  }

  #prime(file: FileId): void {
    const e = this.#entries.get(file);
    if (!e) return;
    this.#stash();
    const spec = primeWrapIndex(e.state);
    if (file === this.#active && this.#view) this.#view.dispatch(spec);
    else e.state = e.state.update(spec).state;
    if (file === this.#active) this.#renderWrap();
  }

  #lint(file: FileId, e: Entry): void {
    this.#stash();
    const spec = lintSpec(e.buffer, e.state, this.#diagnostics.forFile(file));
    if (file === this.#active && this.#view) this.#view.dispatch(spec);
    else e.state = e.state.update(spec).state;
  }

  async #projectFiles(): Promise<readonly string[]> {
    const now = Date.now();
    if (this.#files && now - this.#files.at < 5000) return this.#files.list;
    const list = (await this.#api?.project?.files?.().catch(() => []))?.map((f) => f.path) ?? [];
    this.#files = { at: now, list };
    return list;
  }

  async #loadSettings(): Promise<void> {
    const api = this.#api;
    if (!api) return;
    const project = (p: ProjectLike | null): void => {
      if (!p) return;
      this.#files = null;
      // Only what the project's table says; the user's defaults fill in the rest.
      this.setProjectWrap(settingsFromWrapTable(p.wrap.table ?? {}).settings);
    };
    if (api.on) this.#unsubscribe.push(api.on('project', project));
    try {
      const [p, s] = await Promise.all([api.project?.current() ?? null, api.settings?.get() ?? null]);
      if (s?.editor.wrap) this.#userWrap = { ...s.editor.wrap };
      project(p);
      if (s) {
        if (s.editor.keymap !== this.#keymap) this.setKeymap(s.editor.keymap);
        if (s.editor.fontSize !== this.#fontSize) this.setFontSize(s.editor.fontSize);
        if ((s.editor.fontFamily ?? '') !== this.#fontFamily) this.setFontFamily(s.editor.fontFamily ?? '');
      }
    } catch {
      // no project yet, or no settings: the defaults stand
    }
  }

  #render(): void {
    const els = this.#els;
    const e = this.#active === null ? undefined : this.#entries.get(this.#active);
    this.#renderTabs();
    if (!els) return;
    if (!e) {
      for (const el of Object.values(els)) {
        el.textContent = '';
        el.title = '';
      }
      return;
    }
    els.version.textContent = `v${e.buffer.version}`;
    const f = describeFormat(e.buffer.format);
    els.format.textContent = `${f.encoding} · ${f.eol}`;
    els.problem.textContent = e.buffer.problem ?? e.note ?? '';
    this.#renderWrap();
  }

  #renderTabs(): void {
    if (!this.#tabs) return;
    const live = this.#active !== null && this.#view && this.#view.state !== this.#empty ? this.#view.state : null;
    this.#tabs.render(
      [...this.#entries].map(([file, e]) => ({ file, dirty: !(file === this.#active && live ? live.doc : e.state.doc).eq(e.saved) })),
      this.#active,
    );
    const id = this.#tabs.idOf(this.#active);
    if (id) this.#panel?.setAttribute('aria-labelledby', id);
    else this.#panel?.removeAttribute('aria-labelledby');
  }

  #renderWrap(): void {
    const els = this.#els;
    if (!els || !this.#view || this.#view.state === this.#empty) return;
    const s = wrapStatus(this.#view.state);
    els.wrap.textContent = s.mode === 'off' ? 'no wrap' : s.active ? `${s.mode} ${s.column}` : `${s.mode} ${s.column} (paused)`;
    els.wrap.title = s.reason ? `Hard wrap is paused in this file: ${s.reason}` : '';
    els.wrap.dataset['mode'] = s.mode;
    els.wrap.dataset['active'] = String(s.active);
  }

  #probe(): EditorProbe {
    return {
      file: () => this.#active,
      text: () => this.#view?.state.doc.toString() ?? '',
      select: (anchor, head) => {
        this.#view?.dispatch({ selection: EditorSelection.single(anchor, head ?? anchor), scrollIntoView: true });
      },
      pos: (line, column = 1) => {
        const doc = this.#view!.state.doc;
        const l = doc.line(Math.min(Math.max(1, line), doc.lines));
        return Math.min(l.to, l.from + column - 1);
      },
      cursor: () => this.#view?.state.selection.main.head ?? 0,
      wrap: () => (this.#view && this.#view.state !== this.#empty ? wrapStatus(this.#view.state) : { mode: 'off', column: 0, active: false }),
      setWrap: (mode) => this.setWrapMode(mode),
      line: () => (this.#view ? this.#view.state.doc.lineAt(this.#view.state.selection.main.head).number : 0),
      config: () => ({ fontSize: this.#fontSize, fontFamily: this.#fontFamily, keymap: this.#keymap }),
      marked: () => {
        const v = this.#view;
        if (!v) return [];
        const out: Array<{ line: number; severity: string; message: string }> = [];
        forEachDiagnostic(v.state, (d, from) => out.push({ line: v.state.doc.lineAt(from).number, severity: d.severity, message: d.message }));
        return out;
      },
      dirty: (file) => {
        const e = this.#entries.get(file ?? this.#active ?? '');
        if (!e) return false;
        const doc = file === this.#active || file === undefined ? (this.#view?.state.doc ?? e.state.doc) : e.state.doc;
        return !doc.eq(e.saved);
      },
      tabs: () => this.tabs(),
    };
  }
}
