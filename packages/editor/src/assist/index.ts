/**
 * Editing assistance (docs/09 §7, "Assistance"): completion of labels, citations, environments
 * and files; spell checking; images by drag and paste; tables pasted from a spreadsheet; formatted
 * text pasted as LaTeX; Ctrl-L and typewriter mode; Tidy Table.
 *
 * `assistExtensions` is what every editor state gets whatever its host (completion with the
 * project's data when there is some, typewriter mode's machinery). Ctrl-L, the recentre on a
 * Mac, is the registry's key for `edit.recenter` (the app's shared/commands/assist.ts and
 * taken.ts), which also releases CodeMirror's select line there;
 * `EditorAssist` is the pane's part: the project index, the platform's spell checker and main's
 * file work through `window.texforge`, the settings, the window's notices.
 */

import type { LintReply, LintRequest } from '../lint/chktex.ts';
import { Compartment, Facet, type Extension, type StateEffect } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import type { CompletionData } from '../completion.ts';
import { tidyTableCommand } from './commands.ts';
import { assistCompletion, type AssistData } from './completion.ts';
import { imageHandlers, type ImageHost, type ImageNotice } from './images.ts';
import { pasteLatexCommand, richPasting, type RichHost } from './paste-rich.ts';
import { pastePlainCommand, pasteTableCommand, tablePasting, type PackageAdded } from './paste-table.ts';
import { ProjectIndex, type IndexApi, type OpenBuffer } from './project-index.ts';
import { forgetVerdicts, markedWords, spellcheckOn, spelling, type SpellChecker, type SpellChoice } from './spelling.ts';
import { recenter, typewriter, typewriterCompartment, typewriterExtension } from './typewriter.ts';
import { insertGalleryTable, runTableCommand, tableTabKeys, type GalleryChoice, type TableCommand } from './table-edit.ts';
import type { Names } from '@texforge/protocol';
import { BibProject, bibProjectHost } from '../bib/project.ts';
import { parseFieldOrder } from '../bib/tidy.ts';

export { recenter } from './typewriter.ts';
export { tidyTableCommand, tidyTableSpec } from './commands.ts';
export { documentLanguage, galleryTable, insertGalleryTable, landing, packagePlan, pasteIntoCells, runTableCommand, TABLE_COMMAND_TITLES, TABLE_EDIT_EVENT, tableCommandSpec, tableHere, tableTab, tableTabKeys } from './table-edit.ts';
export type { GalleryChoice, TableCommand, TableCommandResult, TableHere } from './table-edit.ts';
export type { PackageAdded } from './paste-table.ts';
export { setTableEditing } from './table-host.ts';
export type { AssistData } from './completion.ts';

/** Where a command's message goes (Tidy Table's reason for leaving a table alone). */
export const assistNotifier = Facet.define<(n: ImageNotice) => void, ((n: ImageNotice) => void) | null>({ combine: (v) => v[0] ?? null });

export interface AssistOptions {
  data?: AssistData;
  typewriter?: boolean;
}

/** The extensions every editor state gets (setup.ts). */
export function assistExtensions(completion: CompletionData, o: AssistOptions = {}): Extension {
  return [assistCompletion(completion, o.data), typewriterExtension(o.typewriter ?? false), tableTabKeys()];
}

/** A table command's message or reason, in the window's notices. */
const tableReporter =
  (view: EditorView) =>
  (text: string, tone: 'info' | 'warning'): void =>
    view.state.facet(assistNotifier)?.({ id: 'assist-table-edit', tone, text, timeoutMs: tone === 'info' ? 6000 : 9000 });

/** The Table submenu's commands (table-edit.ts) by registry id; Paragraph Column asks for its width first (a window command). */
const TABLE_COMMANDS: TableCommand[] = [
  'insert-row-above', 'insert-row-below', 'insert-column-left', 'insert-column-right', 'delete-row', 'delete-column',
  'move-row-up', 'move-row-down', 'move-column-left', 'move-column-right', 'align-left', 'align-center', 'align-right',
  'merge-right', 'merge-down', 'split-cell', 'sort-ascending', 'sort-descending', 'transpose', 'publication',
];

/** A table command with its argument (Paragraph Column's width), for the pane. */
export function tableCommand(view: EditorView, cmd: TableCommand, arg?: string): boolean {
  return runTableCommand(view, cmd, tableReporter(view), arg);
}

/** Insert → Table…'s table at the cursor, its packages in the same undo step (the pane). */
export function insertTable(view: EditorView, choice: GalleryChoice): boolean {
  return insertGalleryTable(view, choice, tableReporter(view));
}

/** The registry's editor commands of this module (packages/editor/src/commands.ts spreads it in). */
export const ASSIST_EDITOR_COMMANDS: Record<string, (view: EditorView) => boolean> = {
  'edit.recenter': recenter,
  'edit.tidy-table': (view) =>
    tidyTableCommand(view, (message, ok) => {
      view.state.facet(assistNotifier)?.({ id: 'assist-tidy', tone: ok ? 'info' : 'warning', text: ok ? message : `Tidy Table: ${message}`, timeoutMs: ok ? 4000 : 8000 });
    }),
  // the Table submenu (table-edit.ts)
  ...Object.fromEntries(TABLE_COMMANDS.map((c) => [`table.${c}`, (view: EditorView) => tableCommand(view, c)])),
  // tables from a spreadsheet (paste-table.ts): main reads the clipboard
  'edit.paste-table': pasteTableCommand,
  'insert.table-from-clipboard': pasteTableCommand,
  'edit.paste-plain': pastePlainCommand,
  // formatted text as LaTeX (paste-rich.ts)
  'edit.paste-latex': pasteLatexCommand,
};

// ---------------------------------------------------------------- the pane's part

/** The parts of `window.texforge` assistance uses (shared/assist-api.ts in the app), structurally. */
export interface AssistApi extends IndexApi {
  settings?: { get(): Promise<{ editor: AssistSettings; bib?: BibSettings }> };
  assist?: IndexApi['assist'] & {
    describeDrop(paths: string[]): Promise<Array<{ path: string; ref: string | null; reason?: string }>>;
    saveImage(bytes: Uint8Array, options: { type: string; folder: string | null }): Promise<{ file: string; ref: string } | { error: string }>;
    reveal(file: string): Promise<boolean>;
    pathForFile(file: File): string;
    platform?: string;
    /** The clipboard's text and HTML (Paste as Table, Paste as LaTeX, Paste and Match Style). */
    clipboard?(): Promise<{ text: string; html: string }>;
    /** ChkTeX on a file's text, in main (lint/watch.ts; main/assist/chktex-service.ts). */
    lint?(request: LintRequest): Promise<LintReply>;
  };
  spelling?: {
    misspelt(words: string[]): boolean[];
    suggestions(word: string): string[];
    menu(request: { word: string; suggestions: string[] }): Promise<SpellChoice | null>;
  };
}

/** The settings assistance reads itself (`editor.*` of settings.json). */
interface AssistSettings {
  spellcheck?: boolean;
  typewriter?: boolean;
  /** A table pasted from a spreadsheet becomes LaTeX (paste-table.ts); absent: on. */
  pasteTables?: boolean;
  /** Formatted text pasted (Word, Google Docs, Pages, a web page) becomes LaTeX (paste-rich.ts); absent: on. */
  pasteRichText?: boolean;
}

/** The `bib.*` settings (bib/write.ts): Tidy's field order, pasted entries laid out, the key patterns. */
interface BibSettings {
  fieldOrder?: string;
  layOutPastes?: boolean;
  keyPattern?: string;
  keyPatternTwoAuthors?: string;
  keyPatternManyAuthors?: string;
}

export interface AssistHost {
  /** Every open file's document now. */
  buffers(): Iterable<OpenBuffer>;
  /** The file on screen. */
  file?(): string | null;
  /** The document's main file, when the window knows it. */
  main?(): string | null;
  /** Add `\usepackage{pkg}` to the main file (open or not): what was done. */
  addPackage?(pkg: string): Promise<PackageAdded>;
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
  /** Paste converts tables by itself (`editor.pasteTables`). */
  pasteTables(): boolean;
  /** Paste converts formatted text by itself (`editor.pasteRichText`). */
  pasteRichText(): boolean;
  /** Where the cursor's row is in the pane: 0 top, 0.5 middle, 1 bottom. */
  cursorPlace(): number;
  bibs(): Promise<{ count: number; problems: string[] }>;
  /** Window coordinates of a document position (for a drop there), or null. */
  coords(pos: number): { x: number; y: number } | null;
  /** The scroller's scroll position. */
  scrollTop(): number;
  /** Scroll a position to the middle of the pane (without moving the cursor). */
  show(pos: number): void;
  /** The names the engine defined after the preamble, as completion has them; null before the first list. */
  engineNames(): Array<{ name: string; kind: string; origin: string; args?: string }> | null;
}

export class EditorAssist {
  readonly index: ProjectIndex;
  /** The project's `.bib` files, for writing in one (bib/project.ts). */
  readonly bib: BibProject;
  readonly #api: AssistApi | undefined;
  readonly #host: AssistHost;
  #spell = false;
  #typewriter = false;
  #pasteTables = true;
  #pasteRichText = true;
  #unsubscribe: Array<() => void> = [];
  #view: EditorView | null = null;
  readonly #checker: SpellChecker | null;
  readonly #images: ImageHost | null;
  /** Paste as Table's host and Paste as LaTeX's. */
  readonly #tables: RichHost;

  constructor(api: AssistApi | undefined, host: AssistHost) {
    this.#api = api;
    this.#host = host;
    this.index = new ProjectIndex(api ?? {}, () => host.buffers());
    this.bib = new BibProject({
      api: api ?? {},
      buffers: () => host.buffers(),
      packages: async () => (await this.index.environments()).packages,
      named: () => this.index.current(),
      file: () => host.file?.() ?? null,
    });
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
    const bufferOf = (file: string | null): string | null => {
      if (file === null) return null;
      for (const b of host.buffers()) if (b.file === file) return b.doc.toString();
      return null;
    };
    this.#tables = {
      auto: () => this.#pasteTables,
      richAuto: () => this.#pasteRichText,
      file: () => host.file?.() ?? null,
      main: () => host.main?.() ?? null,
      defined: (name) => (this.#names ? this.#names.names.some((n) => n.name === name && n.kind === 'command') : null),
      mainText: () => {
        const main = host.main?.() ?? null;
        return main !== null && main !== (host.file?.() ?? null) ? bufferOf(main) : null;
      },
      labelTaken: (label) => {
        const file = host.file?.() ?? null;
        for (const b of host.buffers()) if (b.file !== file && b.doc.toString().includes(`\\label{${label}}`)) return true;
        return false;
      },
      ...(host.addPackage ? { addPackage: (pkg: string) => host.addPackage!(pkg) } : {}),
      ...(a?.clipboard ? { clipboard: () => a.clipboard!() } : {}),
      notify: (n) => this.#host.notify?.(n),
    };
    void this.#loadSettings();
  }

  /** The names the engine defined after the preamble (the session's `names` message); null before, or none. */
  #names: Names | null = null;

  /** The session's newest list of defined names (an empty one: none, completion's own lists). */
  setNames(m: Names): void {
    this.#names = m.names.length > 0 ? m : null;
  }

  get names(): Names | null {
    return this.#names;
  }

  /** Completion's view of the project. */
  data(): AssistData {
    return {
      labels: () => this.index.labels(),
      bibs: this.index,
      environments: () => this.index.environments(),
      commands: () => this.index.commands(),
      engine: () => this.#names,
    };
  }

  /** What the pane adds to every state besides `assistExtensions` (which setup.ts adds). */
  extensions(): Extension {
    return [
      spelling(this.#checker),
      spellCompartment.of(spellcheckOn.of(this.#spell)),
      imageHandlers(() => this.#images),
      tablePasting(() => (this.#api ? this.#tables : null)),
      // after Paste as Table's handler, which takes a table alone
      richPasting(() => (this.#api ? this.#tables : null)),
      assistNotifier.of((n) => this.#host.notify?.(n)),
      bibProjectHost.of(this.bib),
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
      pasteTables: () => this.#pasteTables,
      pasteRichText: () => this.#pasteRichText,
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
      engineNames: () => this.#names?.names.map((n) => ({ name: n.name, kind: n.kind, origin: n.origin, ...(n.args !== undefined ? { args: n.args } : {}) })) ?? null,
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
    const apply = (s: { editor: AssistSettings; bib?: BibSettings } | null): void => {
      if (!s) return;
      this.bib.fieldOrder = parseFieldOrder(s.bib?.fieldOrder);
      this.bib.layOutPastes = s.bib?.layOutPastes !== false;
      this.bib.keyPatterns = s.bib ? { keyPattern: s.bib.keyPattern, keyPatternTwoAuthors: s.bib.keyPatternTwoAuthors, keyPatternManyAuthors: s.bib.keyPatternManyAuthors } : undefined;
      this.setSpellcheck(s.editor.spellcheck === true);
      this.setTypewriter(s.editor.typewriter === true);
      this.#pasteTables = s.editor.pasteTables !== false;
      this.#pasteRichText = s.editor.pasteRichText !== false;
    };
    const off = api.on?.('settings', ((s: { editor: AssistSettings }) => apply(s)) as (payload: unknown) => void);
    if (off) this.#unsubscribe.push(off);
    apply(await api.settings?.get().catch(() => null) ?? null);
  }
}
