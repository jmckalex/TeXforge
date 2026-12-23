/**
 * The AI side bar's place in the window (docs/24-ai-side-bar.md): made at its first opening, right
 * of the column, with an edge that changes its width as the left side bar's does; and what it needs
 * of the window (the tools' host, what the model is told, the model in use), made from the few
 * things the shell hands over (shell.ts). A window that never opens it has no bar at all.
 */

import type { Diagnostic, FileId } from '@texforge/protocol';
import type { TexEditorPane } from '@texforge/editor';
import type { EditorState } from '@codemirror/state';
import type { AiBackendId, AiContext, AiToolCall, AiToolResult } from '../../shared/ai-api.ts';
import { AI_BAR_WIDTH, type AiSettings, type FileEntry, type FileRead, type RendererSettings, type TexforgeApi } from '../../shared/api.ts';
import { h } from '../dom.ts';
import { readContext } from './context.ts';
import { AiSideBar, type AiSideBarDeps } from './side-bar.ts';
import { runTool, type ToolHost } from './tools.ts';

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
  lineNow(file: FileId, line: number, version: number | undefined): number;
  applyEdit(file: FileId, changes: ReadonlyArray<{ from: number; to: number; insert: string; expect: string; ahead?: true }>, fills?: string): { fromLine: number; toLine: number; version?: number } | null;
  holdPlace(name: string): { file: FileId; from: number; to: number } | null;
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
  workspace: HTMLElement;
  app: HTMLElement;
  /** The settings in force now. */
  settings(): RendererSettings;
  /** `ui` settings changed here: applied at once, and saved unless more of a drag is coming. */
  setUi(patch: Partial<RendererSettings['ui']>, save: boolean): void;
  /** The model chosen here: in force at once, and saved. */
  setAi(patch: Pick<AiSettings, 'backend'> & Partial<Pick<AiSettings, 'model' | 'claudeModel'>>): void;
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
  #edge: HTMLElement | null = null;
  /** Whether the window is up and its first typesetting has been asked for. */
  #ready = false;
  /** Whether the bar was last seen shown with Claude Code answering. */
  #claude = false;

  constructor(win: AiWindow) {
    this.#win = win;
  }

  /** Shown when the settings say so and a project is open: made at its first showing. */
  layout(): void {
    const ui = this.#win.settings().ui;
    const open = ui.aiBar && this.#win.project() !== null;
    if (open && !this.#bar) this.#make();
    if (!this.#bar || !this.#edge) return;
    this.#bar.element.hidden = !open;
    this.#edge.hidden = !open;
    this.#bar.element.style.flexBasis = `${ui.aiBarWidth ?? AI_BAR_WIDTH.default}px`;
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
   * Each time the bar comes to be shown with Claude Code, its button is to name the model with its
   * version, without the menu: main asks the program for its models, once while the app runs.
   */
  #lookForModels(): void {
    const claude = this.#ready && this.#bar !== null && !this.#bar.element.hidden && this.#win.settings().ai.backend === 'claude-code';
    if (claude && !this.#claude) this.#win.api.ai.look();
    this.#claude = claude;
  }

  /** Another project is open in the window. */
  projectChanged(): void {
    this.#bar?.projectChanged();
  }

  #make(): void {
    this.#bar = new AiSideBar(this.#deps());
    this.#edge = h('div', { class: 'sidebar-edge ai-edge', role: 'separator', 'aria-orientation': 'vertical', 'aria-label': 'AI side bar width', tabindex: 0, 'data-testid': 'ai-edge' });
    this.#win.workspace.append(this.#edge, this.#bar.element);
    this.#wireEdge(this.#edge, this.#bar.element);
  }

  /** As the left side bar's edge (shell.ts), with the bar on its right: ← makes it wider. */
  #wireEdge(edge: HTMLElement, bar: HTMLElement): void {
    const { workspace, app } = this.#win;
    const clamp = (w: number): number => {
      // never more than half the window, so that the panes keep their room
      const most = Math.max(AI_BAR_WIDTH.min, Math.min(AI_BAR_WIDTH.max, workspace.clientWidth / 2));
      return Math.round(Math.min(most, Math.max(AI_BAR_WIDTH.min, w)));
    };
    const set = (w: number, save: boolean): void => this.#win.setUi({ aiBarWidth: clamp(w) }, save);
    let dragging = false;
    edge.addEventListener('pointerdown', (ev) => {
      if (ev.button !== 0) return;
      dragging = true;
      edge.setPointerCapture(ev.pointerId);
      app.classList.add('resizing');
    });
    edge.addEventListener('pointermove', (ev) => {
      if (dragging) set(bar.getBoundingClientRect().right - ev.clientX, false);
    });
    const end = (): void => {
      if (!dragging) return;
      dragging = false;
      app.classList.remove('resizing');
      this.#win.setUi({}, true);
    };
    edge.addEventListener('pointerup', end);
    edge.addEventListener('pointercancel', end);
    edge.addEventListener('dblclick', () => set(AI_BAR_WIDTH.default, true));
    edge.addEventListener('keydown', (ev) => {
      const step = ev.key === 'ArrowLeft' ? 10 : ev.key === 'ArrowRight' ? -10 : 0;
      if (!step) return;
      ev.preventDefault();
      set(bar.getBoundingClientRect().width + step, true);
    });
  }

  // -------------------------------------------------------------- what the bar asks the window

  #deps(): AiSideBarDeps {
    const win = this.#win;
    const { api, editor } = win;
    return {
      ai: api.ai,
      onEvent: (fn) => api.on('ai', fn),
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
      hold: (turn) => void editor.holdPlace(turn),
      run: (call, turn, stopped) => this.#run(call, turn, stopped),
      // by the version of the text the lines are of: what was typed above since moves them
      reveal: (file, fromLine, _toLine, version) => win.reveal(file, fromLine, version),
      choice: () => {
        const { backend, model, claudeModel, claudeModels, where } = win.settings().ai;
        if (backend === 'claude-code') return { backend, model: claudeModel, label: claudeModels.find((m) => m.id === claudeModel)?.label ?? claudeModel, where: 'Anthropic, through Claude Code' };
        return { backend, model, label: model, where };
      },
      claudeModels: () => win.settings().ai.claudeModels,
      choose: ({ backend, model }: { backend: AiBackendId; model: string }) => win.setAi({ backend, ...(backend === 'claude-code' ? { claudeModel: model } : { model }) }),
      apa7: () => win.apa7(),
      setApa7: (on) => win.setApa7(on),
      copy: (text) => void copyText(text),
      openSettings: () => api.ai.openSettings(),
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

  /** A tool call of the model, carried out here; nothing is edited once `stopped`. */
  #run(call: AiToolCall, turn: string, stopped: () => boolean): Promise<AiToolResult> {
    const win = this.#win;
    const { api, editor } = win;
    const host: ToolHost = {
      files: () => win.files(),
      // with the changes not saved yet, for an open file
      text: async (file) => editor.textOf(file) ?? (await api.fs.read(file).then((r) => r.text, () => null)),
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
      editor: {
        applyEdit: (file, changes, fills) => (stopped() ? null : editor.applyEdit(file, changes, fills)),
        heldPlace: (name) => editor.heldPlace(name),
        busyWith: (file) => editor.busyWith(file),
      },
      openFiles: () => editor.tabs(),
      diagnostics: () =>
        win
          .problems()
          .filter((d) => !editor.held(d))
          .map((d) => (d.file && d.line !== undefined ? { ...d, line: editor.lineNow(d.file, d.line, d.version) } : d)),
      stopped,
    };
    return runTool(host, call, turn);
  }
}
