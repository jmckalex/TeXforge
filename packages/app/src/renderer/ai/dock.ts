/**
 * The AI side bar's place in the window (docs/27-ai-side-bar.md): made at its first showing, in the
 * AI panel of the side bars (side-bars.ts, which moves it from place to place and gives it its
 * width); and what it needs of the window (what the model is told, the model in use, and what its
 * own rules for editing need, own-edits.ts), made from the few things the shell hands over
 * (shell.ts). A window that never shows it has no bar at all.
 */

import type { Diagnostic, FileId } from '@texforge/protocol';
import type { TexEditorPane } from '@texforge/editor';
import type { EditorState, TransactionSpec } from '@codemirror/state';
import type { AiBackendId, AiContext } from '../../shared/ai-api.ts';
import { sentTo } from '../../shared/ai-backends.ts';
import type { AiEffort } from '../../shared/ai-effort.ts';
import type { AiFavorite } from '../../shared/ai-favorites.ts';
import type { AiSettings, FileEntry, FileRead, RendererSettings, TexforgeApi } from '../../shared/api.ts';
import { panelSeen } from '../../shared/panels.ts';
import { h } from '../dom.ts';
import { readContext } from './context.ts';
import { insertPlace, type OwnHost, type OwnSide } from './own-edits.ts';
import { AiSideBar, type AiSideBarDeps } from './side-bar.ts';

/** What the side bar uses of the editor pane (packages/editor's TexEditorPane has it all). */
export interface AiEditor {
  /** The file on screen; null also while a read-only tab is shown. */
  readonly active: FileId | null;
  readonly view: { readonly state: EditorState } | null;
  tabs(): FileId[];
  textOf(file: FileId): string | null;
  open(file: FileRead, show?: boolean): void;
  focus(): void;
  held(d: Diagnostic): boolean;
  applyEdit(file: FileId, changes: ReadonlyArray<{ from: number; to: number; insert: string; expect: string; ahead?: true }>, fills?: string): { fromLine: number; toLine: number; version?: number } | null;
  applyOutside(file: FileId, spec: TransactionSpec, flash?: ReadonlyArray<{ from: number; to: number }>): boolean;
  outsideState(file: FileId): { version: number; dirty: boolean; lineNow(line: number, version: number): number | null } | null;
  holdPlace(name: string, end?: boolean): { file: FileId; from: number; to: number } | null;
  holdStretch(name: string, file: FileId, from: number, to: number): void;
  dropPlaces(names: readonly string[]): void;
  heldPlace(name: string): { file: FileId; from: number; to: number; selected: string; changedBy?: 'own' | 'user'; filled?: { from: number; to: number } } | null;
  busyWith(file: FileId): 'composing' | 'command' | null;
  undoOrRedo(step: 'undo' | 'redo'): boolean;
}

// TexEditorPane must keep providing it
const _paneHasIt = (p: TexEditorPane): AiEditor => p;
void _paneHasIt;

/** What the side bar needs of the window. */
export interface AiWindow {
  api: TexforgeApi;
  /** The editor pane itself: its methods use `this`. */
  editor: AiEditor;
  /** The AI panel of the side bars, where the bar goes (side-bars.ts). */
  mount: HTMLElement;
  /** The settings in force now. */
  settings(): RendererSettings;
  /** The model or the effort chosen here: in force at once, and saved. */
  setAi(patch: Pick<AiSettings, 'backend'> & Partial<Pick<AiSettings, 'models' | 'efforts'>>): void;
  /** The favorite models, changed by a star in the model menu: in force at once, and saved. */
  setFavorites(favorites: AiFavorite[]): void;
  /** The project shown, or null. */
  project(): { engine: string } | null;
  files(): readonly FileEntry[];
  mainFile(): FileId | null;
  /** The line of `file` on which the heading above its line `line` stands, or null. */
  section(file: FileId, line: number): number | null;
  /** The problems as the window shows them. */
  problems(): readonly Diagnostic[];
  /** A file opened in the background has a tab again. */
  opened(file: FileId): void;
  reveal(file: FileId, line: number, version?: number): void;
  /** Show a file, opening it if it has no tab; the keyboard stays where it is. */
  show(file: FileId): void;
  /** Take away an edit of the side bar's that waits for the user (assistant-link.ts); `turn`: only one of that answer. */
  withdraw(turn?: string): void;
  /** The project's APA 7th switch. */
  apa7(): boolean;
  setApa7(on: boolean): void;
}

/** Copy text: the async clipboard where allowed, else through a hidden field. */
async function copyText(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    return;
  } catch {
    // below
  }
  const ta = h('textarea', { class: 'offscreen', 'aria-hidden': 'true' });
  ta.value = text;
  document.body.append(ta);
  ta.select();
  document.execCommand('copy');
  ta.remove();
}

export class AiDock {
  readonly #win: AiWindow;
  #bar: AiSideBar | null = null;
  /** Whether the window is up and its first typesetting has been asked for. */
  #ready = false;
  /** Whether the bar was last seen shown with Claude Code answering. */
  #claude = false;

  constructor(win: AiWindow) {
    this.#win = win;
  }

  /** Shown when the settings say so and a project is open: made at its first showing. */
  layout(): void {
    const open = this.#win.settings().ui.aiBar && this.#win.project() !== null;
    if (open && !this.#bar) {
      this.#bar = new AiSideBar(this.#deps());
      this.#win.mount.append(this.#bar.element);
    }
    if (this.#bar) this.#bar.element.hidden = !open;
    this.#lookForModels();
  }

  /** The window is up, its first typesetting asked for: from now on the bar may start a program. */
  ready(): void {
    this.#ready = true;
    this.#lookForModels();
  }

  /** The cursor in the input, as when the bar is opened. */
  focus(): void {
    this.#bar?.focusInput();
  }

  /** The bar is moved or no longer seen: its model menu closes. */
  closeMenu(): void {
    this.#bar?.closeMenu();
  }

  /** Whether the keyboard is in the bar. */
  get hasFocus(): boolean {
    return this.#bar?.element.contains(document.activeElement) ?? false;
  }

  /** The cursor or the selection moved, or another file is on screen. */
  placeChanged(): void {
    this.#bar?.placeChanged();
  }

  /** The model, where the text goes, or the APA 7th switch changed. */
  settingsChanged(): void {
    this.#bar?.settingsChanged();
    this.#lookForModels();
  }

  /**
   * Each time the bar comes to be seen with Claude Code (its panel in front, in a side bar that is
   * shown), its button is to name the model with its version, without the menu: main asks the
   * program for its models, once while the app runs.
   */
  #lookForModels(): void {
    const { ui, ai } = this.#win.settings();
    const answers = ai.backends.some((b) => b.id === ai.backend && b.kind === 'claude-code');
    const claude = this.#ready && this.#bar !== null && !this.#bar.element.hidden && panelSeen(ui, 'ai') && answers;
    if (claude && !this.#claude) this.#win.api.ai.look();
    this.#claude = claude;
  }

  /** Another project is open in the window. */
  projectChanged(): void {
    this.#bar?.projectChanged();
  }

  /** The side bar's part in the requests of its own server (assistant-link.ts); null while there is no bar. */
  own(): OwnSide | null {
    const bar = this.#bar;
    return bar && { host: (turn) => this.#host(bar, turn), reviewing: (turn, file) => bar.reviewing(turn, file) };
  }

  // -------------------------------------------------------------- what the bar asks the window

  #deps(): AiSideBarDeps {
    const win = this.#win;
    const { api, editor } = win;
    return {
      ai: api.ai,
      onEvent: (fn) => api.on('ai', fn),
      onAccess: (fn) => api.on('ai-access', fn),
      place: () => {
        const { file, state } = this.#shown();
        if (!state) return { file: null, line: 1, selection: null };
        const { head, from, to } = state.selection.main;
        const line = state.doc.lineAt(head).number;
        if (from === to) return { file, line, selection: null };
        const fromLine = state.doc.lineAt(from).number;
        // a selection that ends with a line break does not take the line after it
        const toLine = state.doc.lineAt(state.sliceDoc(to - 1, to) === '\n' ? to - 1 : to).number;
        const words = fromLine === toLine ? state.sliceDoc(from, to).split(/\s+/).filter(Boolean).length : 0;
        return { file, line, selection: { fromLine, toLine, words } };
      },
      context: () => this.#context(),
      // what is selected, which replace_selection replaces, and its end, where insert_at_cursor goes
      hold: (turn) => {
        editor.holdPlace(turn);
        editor.holdPlace(insertPlace(turn), true);
      },
      withdraw: (turn) => win.withdraw(turn),
      // by the version of the text the lines are of: what was typed above since moves them
      reveal: (file, fromLine, _toLine, version) => win.reveal(file, fromLine, version),
      choice: () => {
        const { backend, backends, models, efforts } = win.settings().ai;
        const entry = backends.find((b) => b.id === backend);
        if (!entry) return { backend: '', kind: null, model: '', label: '', where: '' };
        const { id, kind, where } = entry;
        const model = models[id] ?? '';
        const row = entry.models.find((m) => m.id === model);
        return { backend: id, kind, model, label: row?.label ?? model, effort: efforts[id] ?? '', efforts: row?.efforts, where: sentTo(where) };
      },
      backends: () => win.settings().ai.backends,
      modelOf: (backend) => win.settings().ai.models[backend] ?? '',
      choose: ({ backend, model }: { backend: AiBackendId; model: string }) => win.setAi({ backend, models: { [backend]: model } }),
      chooseEffort: (effort) => {
        const { backend } = win.settings().ai;
        win.setAi({ backend, efforts: { [backend]: effort } as Record<AiBackendId, AiEffort> });
      },
      favorites: () => win.settings().ai.favorites,
      setFavorites: (favorites) => win.setFavorites(favorites),
      // hidden in Settings, the switch counts for nothing: the project keeps its choice
      apa7: () => win.settings().ai.apa7Switch && win.apa7(),
      setApa7: (on) => win.setApa7(on),
      apa7Shown: () => win.settings().ai.apa7Switch,
      copy: (text) => void copyText(text),
      openSettings: (part) => api.ai.openSettings(part),
      focusEditor: () => editor.focus(),
      showFile: (file) => {
        // (not if it was renamed or deleted since it was edited)
        if (editor.tabs().includes(file) || win.files().some((f) => f.path === file)) win.show(file);
      },
      history: (step) => void editor.undoOrRedo(step),
    };
  }

  /** The file on screen and its state; none while a read-only tab is shown. */
  #shown(): { file: FileId | null; state: EditorState | null } {
    const { editor } = this.#win;
    const file = editor.active;
    const state = file === null ? null : (editor.view?.state ?? null);
    return state ? { file, state } : { file: null, state: null };
  }

  #context(): AiContext {
    const { editor } = this.#win;
    const { file, state } = this.#shown();
    const { head, from, to } = state?.selection.main ?? { head: 0, from: 0, to: 0 };
    return readContext({
      file,
      text: state?.doc.toString() ?? '',
      head,
      from,
      to,
      section: file !== null && state ? this.#win.section(file, state.doc.lineAt(head).number) : null,
      openFiles: editor.tabs(),
      mainFile: this.#win.mainFile(),
      engine: this.#win.project()?.engine ?? '',
      errors: this.#win.problems().filter((d) => d.severity === 'error' && !editor.held(d)).length,
    });
  }

  /** What the side bar's own rules need of the window, for a request of the answer `turn`. */
  #host(bar: AiSideBar, turn: string): OwnHost {
    const win = this.#win;
    const { api, editor } = win;
    return {
      files: () => win.files(),
      openFiles: () => editor.tabs(),
      front: () => editor.active,
      // with the changes not saved yet, for an open file
      text: async (file) => editor.textOf(file) ?? (await api.fs.read(file).then((r) => r.text, () => null)),
      openText: (file) => editor.textOf(file),
      openQuietly: async (file) => {
        if (editor.tabs().includes(file)) return true;
        try {
          editor.open(await api.fs.read(file), false);
        } catch {
          return false;
        }
        win.opened(file);
        return true;
      },
      buffer: (file) => editor.outsideState(file),
      editor: {
        applyEdit: (file, changes, fills) => editor.applyEdit(file, changes, fills),
        heldPlace: (name) => editor.heldPlace(name),
        busyWith: (file) => editor.busyWith(file),
        holdStretch: (name, file, from, to) => editor.holdStretch(name, file, from, to),
        dropPlaces: (names) => editor.dropPlaces(names),
      },
      // as an edit of an assistant's is marked, and scrolled to where its file is on screen
      highlight: (file, ranges) => void editor.applyOutside(file, {}, ranges),
      stopped: () => !bar.runs(turn),
    };
  }
}
