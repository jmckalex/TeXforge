/**
 * Editing assistance (docs/09 §7, "Assistance"): completion of labels, citations, environments
 * and files; spell checking; images by drag and paste; Ctrl-L and typewriter mode; Tidy Table.
 *
 * `assistExtensions` is what every editor state gets whatever its host (completion with the
 * project's data when there is some, typewriter mode's machinery). Ctrl-L, the recentre on a
 * Mac, is the registry's key for `edit.recenter` (the app's shared/commands/assist.ts and
 * taken.ts), which also releases CodeMirror's select line there;
 * `EditorAssist` is the pane's part: the project index, the platform's spell checker and main's
 * file work through `window.texforge`, the settings, the window's notices.
 */

import { Compartment, Facet, type Extension, type StateEffect } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import type { CompletionData } from '../completion.ts';
import { tidyTableCommand } from './commands.ts';
import { assistCompletion, type AssistData } from './completion.ts';
import { imageHandlers, type ImageHost, type ImageNotice } from './images.ts';
import { ProjectIndex, type IndexApi, type OpenBuffer } from './project-index.ts';
import { forgetVerdicts, markedWords, spellcheckOn, spelling, type SpellChecker, type SpellChoice } from './spelling.ts';
import { recenter, typewriter, typewriterCompartment, typewriterExtension } from './typewriter.ts';

export { recenter } from './typewriter.ts';
export { tidyTableCommand, tidyTableSpec } from './commands.ts';
export type { AssistData } from './completion.ts';

/** Where a command's message goes (Tidy Table's reason for leaving a table alone). */
export const assistNotifier = Facet.define<(n: ImageNotice) => void, ((n: ImageNotice) => void) | null>({ combine: (v) => v[0] ?? null });

export interface AssistOptions {
  data?: AssistData;
  typewriter?: boolean;
}

/** The extensions every editor state gets (setup.ts). */
export function assistExtensions(completion: CompletionData, o: AssistOptions = {}): Extension {
  return [assistCompletion(completion, o.data), typewriterExtension(o.typewriter ?? false)];
}

/** The registry's editor commands of this module (packages/editor/src/commands.ts spreads it in). */
export const ASSIST_EDITOR_COMMANDS: Record<string, (view: EditorView) => boolean> = {
  'edit.recenter': recenter,
  'edit.tidy-table': (view) =>
    tidyTableCommand(view, (message, ok) => {
      view.state.facet(assistNotifier)?.({ id: 'assist-tidy', tone: ok ? 'info' : 'warning', text: ok ? message : `Tidy Table: ${message}`, timeoutMs: ok ? 4000 : 8000 });
    }),
};

// ---------------------------------------------------------------- the pane's part

/** The parts of `window.texforge` assistance uses (shared/assist-api.ts in the app), structurally. */
export interface AssistApi extends IndexApi {
  settings?: { get(): Promise<{ editor: { spellcheck?: boolean; typewriter?: boolean } }> };
  assist?: IndexApi['assist'] & {
    describeDrop(paths: string[]): Promise<Array<{ path: string; ref: string | null; reason?: string }>>;
    saveImage(bytes: Uint8Array, options: { type: string; folder: string | null }): Promise<{ file: string; ref: string } | { error: string }>;
    reveal(file: string): Promise<boolean>;
    pathForFile(file: File): string;
    platform?: string;
  };
  spelling?: {
    misspelt(words: string[]): boolean[];
    suggestions(word: string): string[];
    menu(request: { word: string; suggestions: string[] }): Promise<SpellChoice | null>;
  };
}

export interface AssistHost {
  /** Every open file's document now. */
  buffers(): Iterable<OpenBuffer>;
  /** Apply an effect to every open file's state (the pane's reconfigure). */
  reconfigure(effect: StateEffect<unknown>): void;
  /** The window's notices (the shell's strip), when the host has them. */
  notify?(n: ImageNotice): void;
}

const spellCompartment = new Compartment();

/** What the e2e test reads from the editor (on the content element as `texforgeAssist`). */
export interface AssistProbe {
  marked(): Array<{ from: number; to: number; word: string }>;
  spellcheck(): boolean;
  typewriter(): boolean;
  /** Where the cursor's row is in the pane: 0 top, 0.5 middle, 1 bottom. */
  cursorPlace(): number;
  bibs(): Promise<{ count: number; problems: string[] }>;
  /** Window coordinates of a document position (for a drop there), or null. */
  coords(pos: number): { x: number; y: number } | null;
  /** The scroller's scroll position. */
  scrollTop(): number;
  /** Scroll a position to the middle of the pane (without moving the cursor). */
  show(pos: number): void;
}

export class EditorAssist {
  readonly index: ProjectIndex;
  readonly #api: AssistApi | undefined;
  readonly #host: AssistHost;
  #spell = false;
  #typewriter = false;
  #unsubscribe: Array<() => void> = [];
  #view: EditorView | null = null;
  readonly #checker: SpellChecker | null;
  readonly #images: ImageHost | null;

  constructor(api: AssistApi | undefined, host: AssistHost) {
    this.#api = api;
    this.#host = host;
    this.index = new ProjectIndex(api ?? {}, () => host.buffers());
    const sp = api?.spelling;
    this.#checker = sp ? { misspelt: (w) => sp.misspelt([...w]), suggestions: (w) => sp.suggestions(w), menu: (r) => sp.menu(r) } : null;
    const a = api?.assist;
    this.#images = a
      ? {
          pathForFile: (f) => a.pathForFile(f),
          describe: (paths) => a.describeDrop(paths),
          save: async (bytes, type) => a.saveImage(bytes, { type, folder: await this.index.graphicsPath() }),
          reveal: (file) => void a.reveal(file),
          notify: (n) => this.#host.notify?.(n),
          revealLabel: a.platform === 'darwin' ? 'Reveal in Finder' : a.platform === 'win32' ? 'Show in Explorer' : 'Show in Folder',
        }
      : null;
    void this.#loadSettings();
  }

  /** Completion's view of the project. */
  data(): AssistData {
    return { labels: () => this.index.labels(), bibs: this.index, environments: () => this.index.environments() };
  }

  /** What the pane adds to every state besides `assistExtensions` (which setup.ts adds). */
  extensions(): Extension {
    return [
      spelling(this.#checker),
      spellCompartment.of(spellcheckOn.of(this.#spell)),
      imageHandlers(() => this.#images),
      assistNotifier.of((n) => this.#host.notify?.(n)),
    ];
  }

  typewriterOn(): boolean {
    return this.#typewriter;
  }

  setTypewriter(on: boolean): void {
    if (on === this.#typewriter) return;
    this.#typewriter = on;
    this.#host.reconfigure(typewriterCompartment.reconfigure(typewriter(on)));
  }

  setSpellcheck(on: boolean): void {
    if (on === this.#spell) return;
    this.#spell = on;
    if (on) forgetVerdicts();
    this.#host.reconfigure(spellCompartment.reconfigure(spellcheckOn.of(on)));
  }

  mount(view: EditorView): void {
    this.#view = view;
    const probe: AssistProbe = {
      marked: () => (this.#view ? markedWords(this.#view.state) : []),
      spellcheck: () => this.#spell,
      typewriter: () => this.#typewriter,
      cursorPlace: () => {
        const v = this.#view;
        if (!v) return -1;
        // the cursor's row: a soft-wrapped line has several (its whole block only when not drawn)
        const c = v.coordsAtPos(v.state.selection.main.head);
        if (c) return ((c.top + c.bottom) / 2 - v.scrollDOM.getBoundingClientRect().top) / v.scrollDOM.clientHeight;
        const block = v.lineBlockAt(v.state.selection.main.head);
        const top = v.documentTop + block.top - v.scrollDOM.getBoundingClientRect().top;
        return (top + block.height / 2) / v.scrollDOM.clientHeight;
      },
      coords: (pos) => {
        const c = this.#view?.coordsAtPos(pos);
        return c ? { x: c.left + 1, y: (c.top + c.bottom) / 2 } : null;
      },
      scrollTop: () => this.#view?.scrollDOM.scrollTop ?? 0,
      show: (pos) => this.#view?.dispatch({ effects: EditorView.scrollIntoView(pos, { y: 'center' }) }),
      bibs: async () => {
        await this.index.refresh();
        return { count: this.index.current().reduce((n, b) => n + b.count, 0), problems: this.index.problems().map((p) => `${p.name}: ${p.status}${p.message ? ` (${p.message})` : ''}`) };
      },
    };
    (view.contentDOM as HTMLElement & { texforgeAssist?: AssistProbe }).texforgeAssist = probe;
    // read the project ahead of the first completion
    setTimeout(() => this.index.warm(), 1500);
  }

  dispose(): void {
    for (const u of this.#unsubscribe) u();
    this.index.dispose();
    this.#view = null;
  }

  async #loadSettings(): Promise<void> {
    const api = this.#api;
    if (!api) return;
    const apply = (s: { editor: { spellcheck?: boolean; typewriter?: boolean } } | null): void => {
      if (!s) return;
      this.setSpellcheck(s.editor.spellcheck === true);
      this.setTypewriter(s.editor.typewriter === true);
    };
    const off = api.on?.('settings', ((s: { editor: { spellcheck?: boolean; typewriter?: boolean } }) => apply(s)) as (payload: unknown) => void);
    if (off) this.#unsubscribe.push(off);
    apply(await api.settings?.get().catch(() => null) ?? null);
  }
}
