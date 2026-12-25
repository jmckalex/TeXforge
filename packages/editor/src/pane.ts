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
import { isolateHistory, redo, undo } from '@codemirror/commands';
import { lineChanges, LinkedUndo } from './linked-undo.ts';
import { ChangeSet, Compartment, EditorSelection, EditorState, Prec, Text, Transaction, type ChangeDesc, type Extension, type SelectionRange, type StateEffect, type TransactionSpec } from '@codemirror/state';
import { EditorView, keymap, type KeyBinding } from '@codemirror/view';
import type { Definition, Diagnostic, FileChange, FileId, FilesChanged, SessionMessage, Structure, View } from '@texforge/protocol';
import { settingsFromWrapTable, unwrap, type UnwrapResult, type WrapSettings } from '@texforge/wrap';
import { FileBuffer } from './buffer.ts';
import { describeFormat, type TextFormat } from './bytes.ts';
import type { CompletionData } from './completion.ts';
import { DiagnosticStore, lintSpec, type DiagnosticAction } from './diagnostics.ts';
import { FieldHolds } from './field-hold.ts';
import { findSince, type Found, type PageText, type Since } from './from-page.ts';
import { offsetOf, placeOf, topLine, type TabPlace } from './places.ts';
import {
  baseKeymap, baseKeymapCompartment, editorExtensions, fontTheme, keymapCompartment, keymapExtension, languageCompartment, languageOfFile, readOnlyExtensions, texLanguage, themeCompartment, wrapCompartment, wrapExtension, wrapToWindowCompartment, scaleTextCompartment,
  type EditorLanguage, type KeymapName,
} from './setup.ts';
import {
  hardWrapBroke, primeWrapIndex, repairSelection, rewrapFile, rewrapParagraph, setWrapMark, unwrapAt, unwrapDocument, unwrapReport, wrapMarkField,
  wrapSettings as wrapSettingsFacet, wrapStatus, wrapToWindow,
} from './wrap.ts';
import { headerChoices, headerTitle, questionText, softSwitchText, unwrapOutcome, WRAP_HELP_ANCHOR, type WrapSource } from './wrap-choice.ts';
import { fitDelta, keepingPlace, scaleText, textScaled, unscale } from './column-width.ts';
import { EDITOR_COMMANDS } from './commands.ts';
import { INSERT_EVENT, insertConstruct, type InsertSpec } from './insert.ts';
import { editorContextMenu, type ContextTarget } from './context-menu.ts';
import { packageAtPos } from './package-docs.ts';
import { citeSpec } from './cite.ts';
import { EditorAssist, insertTable, packagePlan, tableCommand, type AssistApi, type GalleryChoice, type PackageAdded, type TableCommand } from './assist/index.ts';
import { stepFrom, TabStrip, neighbourOf } from './tabs.ts';
import { insertSnippet, snippetConfig, type SnippetConfig } from './snippets/editor.ts';
import { SnippetLibrary, type Snippet } from './snippets/library.ts';
import { inOneStep } from './snippets/one-step.ts';
import { labelBlock, labelOffset, referencePreviewCompartment, referencePreviews, referencePreviewSource, type ReferenceAt, type ReferencePreview } from './ref-preview.ts';
import { commandDefinitionSource, commandHovers } from './assist/engine-names.ts';
import { detailsOf, rowOf, type PackedBib } from './assist/bib.ts';
import { bibScanOf, bibSummariesOf, isBibState } from './bib/editor.ts';
import { BIB_FILE } from './key-sites.ts';
import { citationsOf, citedMarks } from './bib/marks.ts';
import { BibWatch } from './bib/watch.ts';
import { LINTED_FILE, LintWatch } from './lint/watch.ts';
import { AI_EVENT, AI_PLACES, AI_TINT_MS, aiAhead, aiEditStart, aiFills, aiLines, aiPlaceIn, aiSupport, dropAiPlace, holdAiPlace, keepAiEdit, tintAiLines, untintAiLines, type AiPlace } from './ai-place.ts';
import type { LintWarning } from './lint/chktex.ts';
import type { BibProblem } from './bib/check.ts';
import type { QuickFix } from './fixes/plan.ts';
import { pictureAt, preambleEdits } from '@texforge/tikz';
import type { NewColour, PreambleStyleIntent } from '@texforge/tikz';
import { addTableLink, removeTableLink, setTablePending, tableApplySpec, tableLinkAt, tableLinkOf, tableMarkClick, tableToLink } from './table-link.ts';
import { addPictureLink, PICTURE_APPLY_EVENT, pictureApplySpec, pictureLabel, pictureLinkAt, pictureMarkClick, pictureToLink, removePictureLink, setPicturePending, type PictureWrap } from './picture-link.ts';
import { clearFlash, flashOutside, outsideEditSpec, suggestOutside, type Suggestion } from './outside-edit.ts';

/** How long an outside edit stays highlighted (ms). */
const FLASH_MS = 2500;
const asArray = <T>(x: T | readonly T[] | undefined): T[] => (x === undefined ? [] : Array.isArray(x) ? [...(x as T[])] : [x as T]);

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
  /**
   * Show a notice in the window's strip (editing assistance: a pasted image saved, Tidy Table's
   * reason; wrapping's question and offers). An action closes the notice unless `closes` is false;
   * `onClose`: the user closed it with its close button.
   */
  notice?(n: {
    id: string; tone: 'info' | 'warning' | 'error'; text: string; detail?: string;
    actions?: Array<{ label: string; run(): void; closes?: boolean; testId?: string }>; timeoutMs?: number; onClose?: () => void;
  }): void;
  /**
   * Diagnostics held while an insertion's fields were filled in are to be shown now (its fields
   * ended with one unfilled; field-hold.ts): show the diagnostics again, asking `held` of each.
   */
  heldChanged?(): void;
  /**
   * A picture of a reference's target cut from the preview's page, for the hover preview over a
   * `\ref` or a `\cite` (ref-preview.ts); or why there is none. Absent: previews say what the
   * editor alone knows (a `.bib` entry, a label that is nowhere).
   */
  referencePreview?(request: ReferencePreviewRequest): Promise<ReferencePreviewAnswer>;
  /**
   * What a command (`vect` for `\vect`) means after the preamble, for the hover over it
   * (assist/engine-names.ts): the session's `definition` request. Null: not defined, or not known.
   */
  definition?(name: string): Promise<Definition | null>;
  /**
   * The fixes to offer in a diagnostic's error mark (the quick fixes, docs/09 §7 "Quick fixes"):
   * buttons in its tooltip. Absent or empty: none. Asked whenever the marks are drawn.
   */
  fixes?(d: Diagnostic): readonly DiagnosticAction[];
  /**
   * Add `\usepackage{pkg}` to the document's main file, open or not, as an edit of that file (one
   * undo step there), for a table pasted into another file (assist/paste-table.ts): what was done.
   * Absent: the notice says the line is needed.
   */
  addPackage?(pkg: string): Promise<PackageAdded>;
  /**
   * The problems the checks of an open `.bib` file found (bib/watch.ts), for the Problems list:
   * all of them each time; empty when the file closes. Absent: they are only marked in the text.
   */
  bibProblems?(file: FileId, items: Diagnostic[]): void;
  /**
   * ChkTeX's warnings for a TeX file (lint/watch.ts), for Problems' group of its own: all of them
   * each time; empty when the file closes or the lint is off. Absent: they are only marked.
   */
  lintProblems?(file: FileId, items: Diagnostic[]): void;
  /** Open a project file at a line (1-based): a "cited here" mark's place. Absent: the marks list places without going there. */
  openAt?(file: FileId, line: number): void;
  /**
   * A right click on a package or class name (`\usepackage{siunitx}`), a label or a citation key,
   * or in a TikZ picture (context-menu.ts): the shell asks main for the native menu (the
   * documentation, the package's file read-only, Rename, Edit Picture) and does what is chosen;
   * `place` first puts the cursor on the clicked key or in the picture (false: the text changed).
   * Absent: the click is the browser's.
   */
  contextMenu?(target: ContextTarget, place: () => boolean): void;
  /**
   * A click on an open picture's gutter mark (picture-link.ts): bring the picture window of link
   * `id` (`PictureAtCursor.id`) forward. Absent: the mark only shows.
   */
  pictureMark?(id: number): void;
  /** A click on an open table's gutter mark (table-link.ts): bring the table window of link `id` forward. */
  tableMark?(id: number): void;
  /**
   * Open a file of the TeX installation in a read-only tab, at `line` (1-based): `what` is a file
   * name as kpsewhich takes it (`amsmath.sty`, `article`) or its path in its tree
   * (`tex/latex/amsmath/amsmath.sty`). For the editor's own commands (a right click on a package
   * name); the shell asks main for the file and calls `openReadOnly`. Absent: nothing to offer.
   */
  openInstallationFile?(what: string, line?: number): void;
}

/** A file for a read-only tab (`openReadOnly`): a file of the TeX installation, as main read it. */
export interface ReadOnlyFile {
  /** The tab's key: the file's real path (never a project file's name, which is relative). */
  key: string;
  /** Its name (`romanu.mf`): the tab's label and its language. */
  name: string;
  /** Where it is, for people (`TeX Live: fonts/source/public/cm/romanu.mf`). */
  shown: string;
  text: string;
}

/** What the editor asks the shell for a hover preview of a reference (`EditorHost.referencePreview`). */
export interface ReferencePreviewRequest {
  kind: 'ref' | 'cite';
  key: string;
  /** Destination names to try, in order: the label's hyperref anchor (`equation.2.3`), `cite.<key>`. */
  names: string[];
  /** A citation's key: biblatex's destinations (`cite.0@<key>`) and the citation-style-language package's (`cite0.<key>`) are found by it too. */
  citeKey?: string;
  /**
   * Where the label is in the sources: the lines (1-based) of the environment around it or its
   * heading, its own line, of `version` of the file (absent: as on disk), and its byte offset in
   * what the session has (for a forward search).
   */
  source?: { file: FileId; from: number; to: number; line: number; version?: number; offset: number };
  /** What the target is: an environment's or a heading's name, a hyperref anchor's kind, `cite`. */
  what: string;
  /** CSS pixels a point wanted; the most CSS pixels the picture may take. */
  zoom: number;
  maxWidth: number;
  maxHeight: number;
}

export type ReferencePreviewAnswer =
  | { ok: true; image: HTMLElement; width: number; height: number; page: number; pageLabel: string; cut: boolean; go(): void }
  | { ok: false; reason: 'no-pages' | 'not-found' };

/** Commands the shell's menus send to the editor. */
export type EditorCommand = 'find' | 'rewrap-paragraph' | 'rewrap-file';

/** An entry of a `.bib` file as the side bar's Outline shows it (`bibOutline`). */
export interface BibOutlineRow {
  key: string;
  type: string;
  authors: string;
  /** Every author's and editor's surname (the filter searches them). */
  people: string;
  year: string;
  title: string;
  /** The entry's first line, the key's column there (1-based), and its last line. */
  line: number;
  column: number;
  endLine: number;
  /** The document cites it (the "cited here" marks, bib/marks.ts). */
  cited?: boolean;
}

/** The user's wrapping defaults (`editor.wrap`); each key the project's `[wrap]` table sets wins. */
export interface UserWrap {
  mode: WrapSettings['mode'];
  column: number;
  /** Return inside a paragraph makes a kept break (docs/09 §4.2); absent: on. */
  keepBreaks?: boolean;
  /** Brace indentation (docs/09 §4.1); absent: on. */
  braceIndent?: boolean;
  /** Where `\item` lines go; absent: `hanging` (AUCTeX's). */
  itemIndent?: WrapSettings['itemIndent'];
}

/** The wrap settings a `UserWrap` stands for. */
function userWrapSettings(w: UserWrap): Partial<WrapSettings> {
  return { mode: w.mode, column: w.column, keepMarkedBreaks: w.keepBreaks ?? true, braceIndent: w.braceIndent ?? true, itemIndent: w.itemIndent ?? 'hanging' };
}

/** Whether two `UserWrap`s stand for the same settings. */
function sameUserWrap(a: UserWrap, b: UserWrap): boolean {
  const x = userWrapSettings(a);
  const y = userWrapSettings(b);
  return x.mode === y.mode && x.column === y.column && x.keepMarkedBreaks === y.keepMarkedBreaks && x.braceIndent === y.braceIndent && x.itemIndent === y.itemIndent;
}

/** The part of the preload API (`window.texforge`) the pane uses; all of it optional. */
export interface PaneApi {
  project?: {
    current(): Promise<ProjectLike | null>;
    files?(): Promise<Array<{ path: FileId }>>;
  };
  settings?: {
    get(): Promise<{ editor: { fontSize: number; keymap: KeymapName; fontFamily?: string; wrap?: UserWrap; wrapChoice?: WrapChoice; tabReindents?: boolean; referencePreviews?: boolean } }>;
    /** Change the user's settings (the first-wrap question's answer, Switch to Soft Wrap). */
    set?(patch: { editor: { wrap?: { mode: WrapSettings['mode'] }; wrapChoice?: WrapChoice } }): Promise<unknown>;
  };
  /** Open the help at a section (a notice's About Wrapping); say what size Scale Text shows (Larger and Smaller go on from it). */
  window?: { openHelp?(anchor: string): void; shownTextSize?(px: number | null): void };
  on?(event: 'project', listener: (payload: ProjectLike) => void): () => void;
  /** A project file's text (a label's source, for a reference's preview, when its file is not open). */
  fs?: { read(path: string): Promise<{ text: string }> };
}

export interface ProjectLike {
  wrap: { mode: WrapSettings['mode']; column: number; table: Record<string, unknown> };
  /** The document the window typesets (its preamble gets a pasted table's `\usepackage`). */
  main?: FileId | null;
}

export type WrapOverride = 'project' | WrapSettings['mode'];

/** What became of the first-wrap question (`editor.wrapChoice`): answered, or not needed (`set`: the user chose a mode another way). */
export type WrapChoice = 'hard' | 'soft' | 'set';

/** What the pane exposes on its content element as `texforgeEditor`, for the smoke test. */
export interface EditorProbe {
  file(): FileId | null;
  /** The read-only tab on screen (a file of the TeX installation): its key and where it is; null if none. */
  readOnly(): { key: string; shown: string } | null;
  text(): string;
  select(anchor: number, head?: number): void;
  /** Offset of line `line` (1-based), column `column` (1-based). */
  pos(line: number, column?: number): number;
  cursor(): number;
  wrap(): { mode: string; column: number; active: boolean; reason?: string };
  setWrap(mode: WrapOverride): void;
  /** The cursor's 1-based line. */
  line(): number;
  /** Settings in force: font size and family, keymap, Tab, reference previews. */
  config(): { fontSize: number; fontFamily: string; keymap: string; tabReindents: boolean; referencePreviews: boolean };
  /** The line the first-wrap question marks (1-based), or null. */
  wrapMark(): number | null;
  /** Where a position is on the screen (client pixels, the middle of the character after it), scrolled into view; null if not drawn. */
  coords(pos: number): Promise<{ x: number; y: number } | null>;
  /** The 1-based lines that carry a diagnostic now (mapped through edits), by severity. */
  marked(): Array<{ line: number; severity: string; message: string }>;
  /** Whether the file's buffer differs from the text on disk. */
  dirty(file?: FileId): boolean;
  /** The open files, in the order of their tabs. */
  tabs(): FileId[];
  /** The selection on screen: its anchor and head offsets. */
  selection(): { anchor: number; head: number };
  /** Each open file's place (cursor, selection, the line at the top of its view), in tab order. */
  places(): Array<{ file: FileId } & TabPlace>;
  /** The lint of the file shown: whether its last check is of the text now, and the checks' times (ms: main's, and the round trip). */
  lint(): { current: boolean; timings: Array<{ ms: number; total: number }> };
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
  /** The line at the top of the view when another file was shown, or as a kept place gave it (`setPlace`). */
  top?: { line: number; offset: number };
  /** A kept place's top line, to scroll to when the file is next shown (in place of `scroll`). */
  pendingTop?: { line: number; offset: number };
  /** Diagnostics held while an insertion's fields are filled in (field-hold.ts). */
  holds: FieldHolds;
}

/** The picture at the cursor, linked for a picture window (`pictureAtCursor`). */
export interface PictureAtCursor {
  /** The link's number in this pane. */
  id: number;
  file: FileId;
  /** The picture's text, from `\begin{tikzpicture}` to the end of its `\end` (an inline picture's from `\tikz` to its end). */
  text: string;
  /** The line of its `\begin` (or `\tikz`; 1-based). */
  line: number;
  /** A `\label` in it or just after it (the figure's), for the window's title. */
  label: string | null;
  /** The version of the file the session has, and the picture's range there in bytes. */
  version: number;
  bytes: { from: number; to: number };
  /** It was linked already: its window is open. */
  existing: boolean;
}

/** The table at the cursor, linked for a table window (`tableAtCursor`): as a picture's (`PictureAtCursor`). */
export type TableAtCursor = PictureAtCursor;

/** A read-only tab: a file of the TeX installation, never part of the project, never sent anywhere. */
interface ReadOnlyEntry {
  state: EditorState;
  name: string;
  shown: string;
  scroll?: StateEffect<unknown>;
}

/**
 * A range of the user's selection through an edit of the side bar's (`applyEdit`). CodeMirror
 * leaves a cursor in front of what is put in at it; behind goes one marked `ahead`, and one at
 * the empty `place` being filled, as if the text had been typed there. A selection that takes in
 * all of the range being filled takes in all of the new text, what is added at its ends too.
 */
function carried(r: SelectionRange, changes: ChangeDesc, ahead: ReadonlySet<number>, place: AiPlace | null): SelectionRange {
  if (r.empty) return ahead.has(r.from) || (place && place.from === r.from && place.to === r.from) ? EditorSelection.cursor(changes.mapPos(r.from, 1)) : r.map(changes);
  if (!place || place.from === place.to || r.from > place.from || r.to < place.to) return r.map(changes);
  const [from, to] = [changes.mapPos(r.from, -1), changes.mapPos(r.to, 1)];
  return r.anchor < r.head ? EditorSelection.range(from, to) : EditorSelection.range(to, from);
}

export function createEditorPane(host: EditorHost, api?: PaneApi): TexEditorPane {
  return new TexEditorPane(host, api);
}

export class TexEditorPane {
  readonly #host: EditorHost;
  readonly #api: PaneApi | undefined;
  readonly #entries = new Map<FileId, Entry>();
  /** Picture windows' links (picture-link.ts): the file each is in. */
  readonly #pictureFiles = new Map<number, FileId>();
  /** Table windows' links (table-link.ts): the file each is in. */
  readonly #tableFiles = new Map<number, FileId>();
  #tableIds = 0;
  /** A picture's Apply across the paper and its data files: one Undo in all of them (linked-undo.ts). */
  readonly #linked = new LinkedUndo();
  /** Outside edits' highlights, cleared after a moment (`applyOutside`). */
  readonly #flashTimers = new Map<FileId, ReturnType<typeof setTimeout>>();
  #pictureIds = 0;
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
  /** The mode last put in force, to tell a switch to soft wrap. */
  #mode: WrapSettings['mode'] = 'fill';
  /** The first-wrap question's outcome (`editor.wrapChoice`); undefined: not asked. */
  #wrapChoice: WrapChoice | undefined = undefined;
  /** The settings are loaded: a change of mode from now on is the user's (and may be offered an unwrap). */
  #wrapReady = false;
  /** The first-wrap question was shown in this window (it is not shown twice, answered or not). */
  #asked = false;
  #keymap: KeymapName = 'default';
  #fontSize = 13;
  #fontFamily = '';
  /** Hover previews of references (`editor.referencePreviews`; ref-preview.ts). */
  #referencePreviews = true;
  /** The language of the project's TeX files: LaTeX's, or ConTeXt's when the document is typeset with ConTeXt. */
  #texLanguage: 'latex' | 'context' = 'latex';
  #tabReindents = true;
  #wrapToWindow = false;
  #scaleText = false;
  /** The size Scale Text shows, as the app was told it (Larger and Smaller go on from it). */
  #textSize: number | null = null;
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
  /** The document the window typesets, as the project last said. */
  #main: FileId | null = null;
  /** The checks and "cited here" marks of `.bib` files (bib/watch.ts). */
  readonly #bib: BibWatch;
  /** ChkTeX's warnings on the TeX file shown (lint/watch.ts). */
  readonly #lintWatch: LintWatch;
  /**
   * Read-only tabs (files of the TeX installation, `openReadOnly`), by key. They are none of the
   * project's buffers: `active`, `tabs()`, `buffers()` and everything that edits, saves, sends,
   * lints or searches never see them.
   */
  readonly #readOnly = new Map<string, ReadOnlyEntry>();
  /** The read-only tab on screen (then `#active` is null), or null. */
  #roShown: string | null = null;
  /** Every tab's key in the order of the strip (project files and read-only tabs, as opened). */
  #order: string[] = [];
  #roEl: HTMLElement | null = null;
  #wrapBox: HTMLElement | null = null;
  /** The names of the places held for the AI side bar, oldest first (ai-place.ts). */
  #aiPlaces: string[] = [];
  /** Numbers the tints of the side bar's edits, and the timers that take them away. */
  #aiTints = 0;
  readonly #aiTimers = new Set<ReturnType<typeof setTimeout>>();

  constructor(host: EditorHost, api?: PaneApi) {
    this.#host = host;
    this.#api = api;
    this.#completion = {
      labels: () => this.#structure?.labels ?? [],
      citations: () => this.#structure?.citations ?? [],
      files: () => this.#projectFiles(),
      current: () => this.#active,
      // file names are written from the folder of the document typeset
      folder: () => this.#main?.slice(0, Math.max(0, this.#main.lastIndexOf('/'))) ?? '',
    };
    this.#assist = new EditorAssist(api as AssistApi | undefined, {
      buffers: () => [...this.#entries].map(([file, e]) => ({ file, doc: file === this.#active && this.#view ? this.#view.state.doc : e.state.doc })),
      reconfigure: (effect) => this.#reconfigure(effect),
      notify: (n) => this.#host.notice?.(n),
      file: () => this.#active,
      main: () => this.#main,
      ...(host.addPackage ? { addPackage: (pkg: string) => host.addPackage!(pkg) } : {}),
    });
    this.#empty = EditorState.create({ doc: '', extensions: [EditorState.readOnly.of(true), EditorView.editable.of(false)] });
    this.#bib = new BibWatch(
      {
        files: () => {
          this.#stash();
          return [...this.#entries].filter(([file]) => BIB_FILE.test(file)).map(([file, e]) => ({ file, state: e.state }));
        },
        redraw: (file) => {
          const e = this.#entries.get(file);
          if (e) this.#lint(file, e);
        },
        effect: (file, effect) => {
          const e = this.#entries.get(file);
          if (!e) return;
          this.#stash();
          if (file === this.#active && this.#view) this.#view.dispatch({ effects: effect });
          else e.state = e.state.update({ effects: effect }).state;
        },
        problems: (file, items) => this.#host.bibProblems?.(file, items),
        citationsChanged: () => this.#host.changed(),
      },
      this.#assist.index,
    );
    const lint = (api as AssistApi | undefined)?.assist?.lint;
    this.#lintWatch = new LintWatch({
      shown: () => {
        this.#stash();
        const file = this.#active;
        const e = file === null ? undefined : this.#entries.get(file);
        return file !== null && e ? { file, state: e.state } : null;
      },
      state: (file) => {
        this.#stash();
        return this.#entries.get(file)?.state ?? null;
      },
      check: lint ? (request) => lint(request) : null,
      redraw: (file) => {
        const e = this.#entries.get(file);
        if (e) this.#lint(file, e);
      },
      problems: (file, items) => this.#host.lintProblems?.(file, items),
    });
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
      // a read-only tab has nothing to save: it closes at once
      close: (file) => (this.#host.closeTab && !this.#readOnly.has(file) ? this.#host.closeTab(file) : this.close(file)),
      focusEditor: () => this.focus(),
    });
    // the buffer's version (edits sent to the session), not shown: the smoke test reads it
    const version = span('ed-version', 'editor-version');
    version.hidden = true;
    const problem = span('ed-problem', 'editor-problem');
    const wrap = span('ed-version ed-wrap', 'editor-wrap');
    const format = span('ed-format', 'editor-format');
    // a read-only tab on screen: says so, and where the file is
    const ro = span('ed-readonly', 'editor-readonly');
    ro.hidden = true;
    // wrapping: the mode in force and where it comes from; its options are written by #renderWrap
    const select = doc.createElement('select');
    select.className = 'ed-wrap-mode';
    select.dataset['testid'] = 'editor-wrap-mode';
    select.setAttribute('aria-label', 'Wrapping');
    this.#modeSelect = select;
    this.#fillWrapSelect();
    select.addEventListener('change', () => this.setWrapMode(select.value as WrapOverride));
    // the native select, drawn as the header's text (styles.css), with a chevron of its own
    const selectBox = doc.createElement('span');
    selectBox.className = 'ed-wrap-select';
    selectBox.append(select);
    const header = doc.createElement('div');
    header.className = 'pane-header ed-header';
    header.append(tabs.element, ro, problem, version, wrap, selectBox, format);
    this.#roEl = ro;
    this.#wrapBox = selectBox;
    const root = doc.createElement('div');
    root.className = 'ed-root';
    root.append(header);
    element.append(root);
    this.#root = root;
    this.#els = { version, problem, wrap, format };
    this.#tabs = tabs;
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
      const state = EditorState.create({ doc, extensions: this.#extensions(read.path) });
      const buffer = new FileBuffer(read.path, state.doc, { ...read.format }, this.#baseVersions.get(read.path) ?? 0);
      const entry: Entry = {
        state,
        buffer,
        saved: state.doc,
        stamp: read.stamp,
        note: read.format.mixedEol ? `mixed line endings; saving writes ${describeFormat(read.format).eol.split(' ')[0]}` : null,
        holds: new FieldHolds(),
      };
      this.#entries.set(read.path, entry);
      this.#order = [...this.#order.filter((k) => k !== read.path), read.path];
      if (BIB_FILE.test(read.path)) {
        entry.state = entry.state.update({ effects: this.#bib.citationsEffect() }).state;
        this.#bib.changed();
      }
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
    if (this.#readOnly.has(file)) return this.#showReadOnly(file);
    const entry = this.#entries.get(file);
    if (!entry || !this.#view) return false;
    if (file === this.#active) {
      this.#render();
      this.#host.changed();
      return true;
    }
    this.#stash();
    this.#leaveShown();
    this.#active = file;
    this.#view.setState(entry.state);
    if (BIB_FILE.test(file)) this.#bib.shown();
    else if (LINTED_FILE.test(file)) this.#lintWatch.shown();
    // each file keeps its own scroll position; a file shown for the first time starts at its
    // cursor, or where a kept place had its view (setPlace)
    const pending = entry.pendingTop;
    entry.pendingTop = undefined;
    this.#view.dispatch({ effects: pending ? this.#scrollToTop(entry.state.doc, pending) : (entry.scroll ?? EditorView.scrollIntoView(entry.state.selection.main.head, { y: 'nearest', x: 'nearest' })) });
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
    const order = this.#stripOrder();
    if (order.length < 2) return false;
    const to = stepFrom(order, this.#roShown ?? this.#active, step);
    return to !== null && this.show(to);
  }

  /**
   * Close a file's tab: its buffer leaves the pane, unsaved changes and all (the shell saves them
   * first). The session is told nothing: it keeps the file as it has it, at the buffer's version,
   * and a file opened again continues from that version. The tab beside it is shown; with none
   * left, the pane's empty state.
   */
  close(file: FileId): boolean {
    if (this.#readOnly.has(file)) return this.#closeReadOnly(file);
    const e = this.#entries.get(file);
    if (!e) return false;
    this.#stash();
    const next = file === this.#active ? neighbourOf(this.#stripOrder(), file) : this.#active;
    this.#baseVersions.set(file, Math.max(e.buffer.version, this.#baseVersions.get(file) ?? 0));
    this.#entries.delete(file);
    this.#order = this.#order.filter((k) => k !== file);
    this.#bib.forget(file);
    this.#lintWatch.forget(file);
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
    // the new name's versions start afresh
    e.holds.clear();
    const order = [...this.#entries];
    this.#entries.clear();
    for (const [file, entry] of order) this.#entries.set(file === from ? to : file, entry);
    this.#order = this.#order.map((k) => (k === from ? to : k));
    if (this.#active === from) this.#active = to;
    for (const [id, f] of this.#pictureFiles) if (f === from) this.#pictureFiles.set(id, to);
    for (const [id, f] of this.#tableFiles) if (f === from) this.#tableFiles.set(id, to);
    if (this.#inverse?.file === from) this.#inverse = null;
    this.#bib.forget(from);
    this.#lintWatch.forget(from);
    if (BIB_FILE.test(to)) this.#bib.changed();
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
      case 'names':
        this.#assist.setNames(m);
        this.#definitions.clear();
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
    if (pos === null && from !== undefined) {
      // a version the log has forgotten, but made by an edit of the side bar's, which kept its place
      const kept = aiEditStart(state, from, line);
      if (kept !== null) pos = kept + Math.max(0, column - 1);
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
   * Select in a file that is open the source of what a drag over the typeset pages highlighted
   * (from-page.ts): the words, carried through what was typed since the pages were typeset, or
   * found in the text as it is now, or whole lines when they are not found there. The cursor where
   * the drag ended, brought into view, and the keyboard here. What to say of it: how it was found,
   * whether one end is inside a footnote, and whether it is another place than the page shows.
   * Null: the drag began on text that has no place of its own in this file, and nothing is selected.
   */
  selectFromPage(file: FileId, page: PageText): { kind: Found['kind']; cutsNote: boolean; moved: boolean } | null {
    if (!this.show(file) || !this.#view) return null;
    const doc = this.#view.state.doc;
    const at = findSince(doc.toString(), page, file, (line, version) => this.lineNow(file, line, version), this.#since(file, doc, page));
    if (!at) return null;
    const { found, moved } = at;
    const range = page.backward ? EditorSelection.range(found.to, found.from) : EditorSelection.range(found.from, found.to);
    this.#view.dispatch({ selection: EditorSelection.create([range]), effects: EditorView.scrollIntoView(range, { y: 'center' }) });
    this.#view.focus();
    return { kind: found.kind, cutsNote: found.cutsNote === true, moved };
  }

  /** What was edited since the highlighted pages were typeset; null: nothing, or the history no longer says. */
  #since(file: FileId, doc: Text, page: PageText): Since | null {
    const e = this.#entries.get(file);
    const versions = page.places.filter((p) => p.file === file && p.line > 0 && p.to > page.from && p.from < page.to).map((p) => p.version);
    const version = versions[0];
    if (!e || version === undefined) return null;
    this.#stash();
    const { log, pending } = e.buffer;
    const then = log.docAt(version);
    if (!then || then.eq(doc)) return null;
    return {
      then: then.toString(),
      lineThen: (line, v) => this.mapLine(file, line, v, version),
      carry: (pos, side) => {
        const sent = log.mapPos(version, pos, side);
        return sent !== null && pending ? pending.mapPos(sent, side) : sent;
      },
      whole: versions.every((v) => v === version),
    };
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

  /**
   * Whether a diagnostic is held, not to be shown now: it was reported for text an insertion's
   * fields were being filled in, on its lines (field-hold.ts). One that asks for something never is.
   */
  held(d: Diagnostic): boolean {
    if (d.needs || d.file === undefined || d.line === undefined || d.version === undefined) return false;
    const e = this.#entries.get(d.file);
    if (!e || !e.holds.covers(d.version)) return false;
    this.#stash();
    const line = this.lineNow(d.file, d.line, d.version);
    const lineTo = d.lineTo !== undefined && d.lineTo > d.line ? this.lineNow(d.file, d.lineTo, d.version) : line;
    return e.holds.holds(e.state.doc, line, Math.max(line, lineTo), d.version);
  }

  /**
   * Each open file's place, in the order of the tabs: its cursor and selection, and the line at
   * the top of its view (the file on screen as it is now, the others as they were left), for
   * opening the project again as it was left (app renderer/session-view.ts).
   */
  places(): Array<{ file: FileId } & TabPlace> {
    this.#stash();
    return [...this.#entries].map(([file, e]) => {
      const doc = e.state.doc;
      const sel = e.state.selection.main;
      const top = file === this.#active ? this.#topNow() : (e.pendingTop ?? e.top);
      return { file, anchor: placeOf(doc, sel.anchor), head: placeOf(doc, sel.head), ...(top ? { top } : {}) };
    });
  }

  /**
   * Put back a file's cursor, selection and the line at the top of its view, as `places` gave
   * them in an earlier session; each is brought inside the text as it is now (places.ts). The
   * move is not the user's: nothing follows it (no `moved`, no view message). False if the file is
   * not open.
   */
  setPlace(file: FileId, place: TabPlace): boolean {
    const e = this.#entries.get(file);
    if (!e) return false;
    this.#stash();
    const doc = e.state.doc;
    const selection = EditorSelection.single(offsetOf(doc, place.anchor), offsetOf(doc, place.head));
    e.state = e.state.update({ selection }).state;
    const top = place.top ? topLine(doc, place.top) : undefined;
    if (file === this.#active && this.#view) {
      this.#view.setState(e.state);
      this.#view.dispatch({ effects: top ? this.#scrollToTop(doc, top) : EditorView.scrollIntoView(selection.main.head, { y: 'center' }) });
    } else {
      e.scroll = undefined;
      e.top = top;
      e.pendingTop = top;
    }
    return true;
  }

  /** The line at the top of the view on screen, and how far below that line's top the view's top edge is (pixels). */
  #topNow(): { line: number; offset: number } | undefined {
    const view = this.#view;
    if (!view || view.state === this.#empty) return undefined;
    const h = view.scrollDOM.getBoundingClientRect().top - view.documentTop;
    if (!Number.isFinite(h)) return undefined;
    const block = view.lineBlockAtHeight(Math.max(0, h));
    return { line: view.state.doc.lineAt(block.from).number, offset: Math.round(Math.max(0, h - block.top)) };
  }

  /** Scroll so that the kept top line is at the top of the view, as far above it as it was. */
  #scrollToTop(doc: Text, top: { line: number; offset: number }): StateEffect<unknown> {
    const t = topLine(doc, top);
    return EditorView.scrollIntoView(doc.line(t.line).from, { y: 'start', yMargin: -t.offset });
  }

  /** Where the cursor is: the file, its byte offset in what the session has, and the line now. */
  cursorPosition(): { file: FileId; offset: number; line: number } | null {
    const e = this.#active === null ? undefined : this.#entries.get(this.#active);
    if (!e || !this.#view || this.#view.state === this.#empty) return null;
    const head = this.#view.state.selection.main.head;
    return { file: e.buffer.file, offset: e.buffer.offset(e.buffer.toSent(head)), line: this.#view.state.doc.lineAt(head).number };
  }

  /**
   * The entries of the `.bib` file on screen, for the side bar's Outline: key, type, short
   * authors, year, title, its lines and the key's column; null when the file on screen is not a
   * `.bib`. Read from the scan kept for the text (bib/editor.ts), so asking again is cheap.
   */
  bibOutline(): { file: FileId; rows: BibOutlineRow[] } | null {
    const view = this.#view;
    const file = this.#active;
    if (!view || !file || view.state === this.#empty || !isBibState(view.state)) return null;
    const doc = view.state.doc;
    const entries = bibScanOf(view.state).entries;
    const cited = citationsOf(view.state);
    const rows = bibSummariesOf(view.state).map((s, i): BibOutlineRow => {
      const line = doc.lineAt(s.from);
      const keyFrom = entries[i]!.keyFrom;
      return {
        key: s.key, type: s.type, authors: s.authors, people: s.people, year: s.year, title: s.title, line: line.number, column: keyFrom - line.from + 1, endLine: doc.lineAt(s.to).number,
        ...(cited.byKey.has(s.key) ? { cited: true } : {}),
      };
    });
    return { file, rows };
  }

  /** A command from the menus. False if it did nothing (no file, wrap off). */
  command(name: EditorCommand): boolean {
    const view = this.#view;
    if (!view || view.state === this.#empty) return false;
    // a read-only tab: Find only (nothing there is rewrapped)
    if (this.#roShown !== null && name !== 'find') return false;
    view.focus();
    if (name === 'find') return openSearchPanel(view);
    if (name === 'rewrap-paragraph') return rewrapParagraph(view);
    return rewrapFile(view);
  }

  // ---------------------------------------------------------------- the command registry (docs/11 §5a)

  /** Insert a construct at every cursor of the file on screen (insert.ts). False without one. */
  insert(spec: InsertSpec): boolean {
    const view = this.#view;
    if (!view || view.state === this.#empty || this.#roShown !== null) return false;
    view.focus();
    return insertConstruct(view, spec);
  }

  /** A Table submenu command with its argument (Paragraph Column's width; assist/table-edit.ts). */
  tableCommand(cmd: TableCommand, arg?: string): boolean {
    const view = this.#view;
    if (!view || view.state === this.#empty || this.#roShown !== null) return false;
    view.focus();
    return tableCommand(view, cmd, arg);
  }

  /** Insert → Table…'s table at the cursor, the packages it needs in the same undo step (assist/table-edit.ts). */
  insertTable(choice: GalleryChoice): boolean {
    const view = this.#view;
    if (!view || view.state === this.#empty || this.#roShown !== null) return false;
    view.focus();
    return insertTable(view, choice);
  }

  // ---------------------------------------------------------------- picture windows (docs/22 §3.1, §2.4)

  /**
   * The `tikzpicture` or inline `\tikz` around the cursor of the file on screen, linked for a
   * picture window (picture-link.ts `pictureToLink`): its range is tinted and mapped through every
   * change until `dropPicture`. A picture already linked gives its link again (its window is
   * brought forward). Or why there is none to edit.
   */
  pictureAtCursor(): PictureAtCursor | { error: string } {
    this.#stash();
    const file = this.#active;
    const e = file === null ? undefined : this.#entries.get(file);
    if (file === null || !e) return { error: 'Open the file with the picture first.' };
    const state = e.state;
    const pos = state.selection.main.head;
    const linked = pictureLinkAt(state, pos);
    let range: { id: number; from: number; to: number };
    if (linked) range = linked;
    else {
      const found = pictureToLink(state.doc.toString(), pos);
      if ('error' in found) return found;
      range = { id: ++this.#pictureIds, from: found.from, to: found.to };
      this.#apply(file, e, { effects: addPictureLink.of(range) });
      this.#pictureFiles.set(range.id, file);
    }
    const now = this.#entries.get(file)!;
    const doc = now.state.doc;
    const text = doc.sliceString(range.from, range.to);
    const label = pictureLabel(doc.sliceString(range.from, Math.min(doc.length, range.to + 600)), 0, range.to - range.from);
    const b = now.buffer;
    return {
      id: range.id,
      file,
      text,
      line: doc.lineAt(range.from).number,
      label,
      version: b.version,
      bytes: { from: b.offset(b.toSent(range.from)), to: b.offset(b.toSent(range.to)) },
      existing: linked !== null,
    };
  }

  /**
   * Insert → Picture…: an empty link at the cursor of the file on screen, a new picture's place, for
   * a picture window that starts with an empty picture; its Apply puts the picture there
   * (`pictureApplySpec`). Or why the picture cannot go there.
   */
  newPictureAtCursor(): PictureAtCursor | { error: string } {
    this.#stash();
    const file = this.#active;
    const e = file === null ? undefined : this.#entries.get(file);
    if (file === null || !e) return { error: 'Open the file to put the picture in first.' };
    const pos = e.state.selection.main.head;
    const doc = e.state.doc.toString();
    const linked = pictureLinkAt(e.state, pos);
    if (linked && linked.from === linked.to) return this.#atCursor(file, linked, true);
    if (linked || pictureAt(doc, pos)) return { error: 'The cursor is in a picture already: Edit Picture edits it.' };
    if (doc.indexOf('\\begin{document}', pos) >= 0) return { error: 'The cursor is in the preamble: put it where the picture goes in the document.' };
    const range = { id: ++this.#pictureIds, from: pos, to: pos };
    this.#apply(file, e, { effects: addPictureLink.of(range) });
    this.#pictureFiles.set(range.id, file);
    return this.#atCursor(file, range, false);
  }

  #atCursor(file: FileId, range: { id: number; from: number; to: number }, existing: boolean): PictureAtCursor {
    const now = this.#entries.get(file)!;
    const b = now.buffer;
    return {
      id: range.id,
      file,
      text: '',
      line: now.state.doc.lineAt(range.from).number,
      label: null,
      version: b.version,
      bytes: { from: b.offset(b.toSent(range.from)), to: b.offset(b.toSent(range.to)) },
      existing,
    };
  }

  /**
   * A picture window's Apply: the link's range replaced by `text` as one Undo step, if it still
   * holds `base` (the text the window's edits were made against). What happened, in words when not.
   * `more.libraries`: TikZ libraries the picture needs, and `more.preamble`: the layers' preamble
   * lines, added to the preamble in the same Undo step when `more.main` (the project's main file) is
   * the picture's file and does not have them yet (packages/tikz `preambleChanges`); in another
   * file, `addTikzLibraries` and `addPreambleLines`. `more.styles` and `more.colours`: named styles'
   * intents and new colours (packages/tikz `preambleEdits`), made in the same step when the picture is
   * in the main file; one that cannot be made refuses the Apply, in words. In another file,
   * `addPreambleEdits`. `more.packages`: a new diagram's `\usepackage{tikz-cd}` (packages/tikz
   * `PICTURE_PACKAGES`), the same way (`addPicturePackages` in another file). `more.wrap`: a new
   * picture's figure. When the picture is in the main file, what was added (`libraries`, `preamble`,
   * `packages`: the lines); else none.
   */
  applyPicture(
    id: number,
    base: string,
    text: string,
    more: { libraries?: readonly string[]; preamble?: readonly string[]; styles?: readonly PreambleStyleIntent[]; colours?: readonly NewColour[]; packages?: readonly string[]; main?: FileId | null; wrap?: PictureWrap | null; files?: ReadonlyArray<{ file: FileId; base: string; text: string }> } = {},
  ): { ok: true; libraries?: string[]; preamble?: string[]; packages?: string[] } | { ok: false; reason: string } {
    this.#stash();
    const file = this.#pictureFiles.get(id);
    const e = file === undefined ? undefined : this.#entries.get(file);
    if (file === undefined || !e) return { ok: false, reason: 'The picture’s file is no longer open in the main window. Open it again, then Apply.' };
    // data files (docs/26 P5): each open, holding what the window's edits were made against
    for (const f of more.files ?? []) {
      const fe = this.#entries.get(f.file);
      if (!fe || f.file === file) return { ok: false, reason: `${f.file} is not open in the main window.` };
      if (fe.state.doc.toString() !== f.base) return { ok: false, reason: `${f.file} has changed since the picture window read it.` };
    }
    const inMain = more.main === file;
    const pre = inMain ? preambleEdits(e.state.doc.toString(), { libraries: more.libraries ?? [], lines: more.preamble ?? [], styles: more.styles ?? [], colours: more.colours ?? [], packages: more.packages ?? [] }) : null;
    if (pre && 'error' in pre) return { ok: false, reason: `Not applied: ${pre.error}.` };
    // only data files changed: the paper is left as it is (its picture still there, as `base`)
    if (base === text && !more.wrap && !pre?.changes.length && more.files && more.files.length > 0) {
      const at = pictureApplySpec(e.state, id, base, text);
      if (!at.ok) return { ok: false, reason: at.reason === 'gone' ? 'The picture is no longer in the paper.' : 'The paper’s text of the picture has changed since this window last had it.' };
      this.#applyFiles(new Map(), more.files);
      return pre ? { ok: true, libraries: pre.libraries, preamble: pre.lines } : { ok: true };
    }
    const r = pictureApplySpec(e.state, id, base, text, { changes: pre?.changes ?? [], wrap: more.wrap ?? null });
    if (!r.ok) {
      const reason = {
        changed: 'The paper’s text of the picture has changed since this window last had it.',
        gone: 'The picture is no longer in the paper.',
        ambiguous: 'The picture’s text is in the paper more than once; Apply cannot tell which.',
      }[r.reason];
      return { ok: false, reason };
    }
    this.applyOutside(file, r.spec);
    if (more.files && more.files.length > 0) this.#applyFiles(new Map([[file, e.state]]), more.files);
    return pre ? { ok: true, libraries: pre.libraries, preamble: pre.lines, packages: pre.packages } : { ok: true };
  }

  /**
   * `\usetikzlibrary{…}` for those of `libraries` an open file's preamble does not load, as an
   * outside edit of its own (one Undo step in that file). The libraries added; null when the file
   * is not open.
   */
  addTikzLibraries(file: FileId, libraries: readonly string[]): string[] | null {
    const r = this.#addToPreamble(file, { libraries });
    return r && !('error' in r) ? r.libraries : null;
  }

  /**
   * The layers' preamble lines (`\pgfdeclarelayer{…}`, `\pgfsetlayers{…}`; packages/tikz
   * `preambleLinesChange`) an open file's preamble does not have, as an outside edit of its own (one
   * Undo step in that file). The lines added; null when the file is not open.
   */
  addPreambleLines(file: FileId, lines: readonly string[]): string[] | null {
    const r = this.#addToPreamble(file, { lines });
    return r && !('error' in r) ? r.lines : null;
  }

  /**
   * Libraries, the layers' lines, named styles' intents and new colours (packages/tikz
   * `preambleEdits`) in an open file's preamble, as an outside edit of its own (one Undo step in that
   * file): what was added; an error in words when an intent cannot be made (nothing is changed);
   * null when the file is not open.
   */
  addPreambleEdits(file: FileId, edits: { libraries?: readonly string[]; lines?: readonly string[]; styles?: readonly PreambleStyleIntent[]; colours?: readonly NewColour[] }): { libraries: string[]; lines: string[]; styles: string[]; colours: string[] } | { error: string } | null {
    return this.#addToPreamble(file, edits);
  }

  /**
   * A new diagram's `\usepackage{tikz-cd}` (and TikZ's babel library with babel) when an open
   * file's preamble lacks it, as an outside edit of its own. The lines added; null when the file is
   * not open.
   */
  addPicturePackages(file: FileId, packages: readonly string[]): string[] | null {
    const r = this.#addToPreamble(file, { packages });
    return r && !('error' in r) ? r.packages : null;
  }

  #addToPreamble(
    file: FileId,
    edits: { libraries?: readonly string[]; lines?: readonly string[]; styles?: readonly PreambleStyleIntent[]; colours?: readonly NewColour[]; packages?: readonly string[] },
  ): { libraries: string[]; lines: string[]; styles: string[]; colours: string[]; packages: string[] } | { error: string } | null {
    this.#stash();
    const e = this.#entries.get(file);
    if (!e) return null;
    const none = { libraries: [], lines: [], styles: [], colours: [], packages: [] };
    const pre = preambleEdits(e.state.doc.toString(), edits);
    if ('error' in pre) return pre;
    if (pre.changes.length === 0) return none;
    const out = outsideEditSpec(e.state, pre.changes, PICTURE_APPLY_EVENT);
    if (!out.ok) return none;
    this.applyOutside(file, out.spec);
    return { libraries: pre.libraries, lines: pre.lines, styles: pre.styles, colours: pre.colours, packages: pre.packages };
  }

  // ---------------------------------------------------------------- outside edits (outside-edit.ts; docs/23 §8)

  /**
   * An open file as an outside edit sees it (on screen or not): its state now, its version, whether
   * it has unsaved changes, and a line of an earlier version carried to now (null when that
   * version is no longer in its history). Null when the file is not open.
   */
  outsideState(file: FileId): { state: EditorState; version: number; dirty: boolean; lineNow(line: number, version: number): number | null } | null {
    this.#stash();
    const e = this.#entries.get(file);
    if (!e) return null;
    const log = e.buffer.log;
    return {
      state: e.state,
      version: e.buffer.version,
      dirty: !e.state.doc.eq(e.saved),
      lineNow: (line, version) => {
        if (version === e.buffer.version) return line;
        const old = log.docAt(version);
        if (old === null || line < 1 || line > old.lines) return null;
        let pos = log.mapPos(version, old.line(line).from, 1);
        if (pos === null) return null;
        if (e.buffer.pending) pos = e.buffer.pending.mapPos(pos, 1);
        const doc = this.#entries.get(file)!.state.doc;
        return doc.lineAt(Math.min(pos, doc.length)).number;
      },
    };
  }

  /**
   * Make an outside edit (`outsideEditSpec`'s transaction) in an open file, on screen or not: one
   * Undo step, sent to the session like any edit. `flash`: ranges of the new text to highlight for
   * a moment, scrolled into view when the file is on screen. False if the file is not open.
   */
  applyOutside(file: FileId, spec: TransactionSpec, flash?: ReadonlyArray<{ from: number; to: number }>): boolean {
    this.#stash();
    const e = this.#entries.get(file);
    if (!e) return false;
    const marks: StateEffect<unknown>[] = [];
    if (flash && flash.length > 0) {
      marks.push(flashOutside.of(flash));
      if (file === this.#active && this.#view) marks.push(EditorView.scrollIntoView(flash[0]!.from, { y: 'nearest', yMargin: 40 }));
    }
    this.#apply(file, e, marks.length > 0 ? { ...spec, effects: [...asArray(spec.effects), ...marks] } : spec);
    if (flash && flash.length > 0) {
      clearTimeout(this.#flashTimers.get(file));
      this.#flashTimers.set(file, setTimeout(() => {
        this.#flashTimers.delete(file);
        this.#stash();
        const now = this.#entries.get(file);
        if (now) this.#apply(file, now, { effects: clearFlash.of(null) });
      }, FLASH_MS));
    }
    this.#render();
    this.#host.changed();
    return true;
  }

  /** Show a suggestion in an open file (null: none), and that file, scrolled to it; `quietly`: the file on screen stays. False if the file is not open. */
  suggest(file: FileId, s: Suggestion | null, quietly = false): boolean {
    this.#stash();
    const e = this.#entries.get(file);
    if (!e) return false;
    if (s && file !== this.#active && !quietly) this.show(file);
    const now = this.#entries.get(file)!;
    const scroll = s && file === this.#active && this.#view && s.changes[0] ? [EditorView.scrollIntoView(s.changes[0].from, { y: 'nearest', yMargin: 40 })] : [];
    this.#apply(file, now, { effects: [suggestOutside.of(s), ...scroll] });
    return true;
  }

  /** The byte offset, in the text the session has, of the start of a line of an open file (SyncTeX's forward search); null if not open. */
  offsetOfLine(file: FileId, line: number): number | null {
    this.#stash();
    const e = this.#entries.get(file);
    if (!e) return null;
    const doc = e.state.doc;
    const pos = doc.line(Math.min(Math.max(1, line), doc.lines)).from;
    return e.buffer.offset(e.buffer.toSent(pos));
  }

  /**
   * A picture window's unapplied state changed (its working copy differs from the paper's text, or
   * no longer does): the link's gutter mark shows it. Nothing when the link is not open.
   */
  setPicturePending(id: number, pending: boolean): void {
    this.#stash();
    const file = this.#pictureFiles.get(id);
    const e = file === undefined ? undefined : this.#entries.get(file);
    if (file !== undefined && e) this.#apply(file, e, { effects: setPicturePending.of({ id, pending }) });
  }

  /** The picture window closed: its link goes, and its tint and gutter mark. */
  dropPicture(id: number): void {
    this.#stash();
    const file = this.#pictureFiles.get(id);
    this.#pictureFiles.delete(id);
    const e = file === undefined ? undefined : this.#entries.get(file);
    if (file !== undefined && e) this.#apply(file, e, { effects: removePictureLink.of(id) });
  }

  // ---------------------------------------------------------------- table windows (docs/25 §5.1)

  /**
   * The table around the cursor of the file on screen, linked for a table window (table-link.ts
   * `tableToLink`): the float holding it alone, else its environment; tinted and mapped through
   * every change until `dropTable`. A table already linked gives its link again. Or why there is none.
   */
  tableAtCursor(): TableAtCursor | { error: string } {
    this.#stash();
    const file = this.#active;
    const e = file === null ? undefined : this.#entries.get(file);
    if (file === null || !e) return { error: 'Open the file with the table first.' };
    const pos = e.state.selection.main.head;
    const linked = tableLinkAt(e.state, pos);
    let range: { id: number; from: number; to: number };
    let label: string | null = null;
    if (linked) range = linked;
    else {
      const found = tableToLink(e.state.doc.toString(), pos);
      if ('error' in found) return found;
      range = { id: ++this.#tableIds, from: found.from, to: found.to };
      label = found.label;
      this.#apply(file, e, { effects: addTableLink.of(range) });
      this.#tableFiles.set(range.id, file);
    }
    const now = this.#entries.get(file)!;
    const doc = now.state.doc;
    const b = now.buffer;
    if (linked) {
      const again = tableToLink(doc.toString(), range.from + 1);
      label = 'error' in again ? null : again.label;
    }
    return {
      id: range.id,
      file,
      text: doc.sliceString(range.from, range.to),
      line: doc.lineAt(range.from).number,
      label,
      version: b.version,
      bytes: { from: b.offset(b.toSent(range.from)), to: b.offset(b.toSent(range.to)) },
      existing: linked !== null,
    };
  }

  /**
   * A table window's Apply: the link's range replaced by `text` as one Undo step, if it still holds
   * `base`; with `packages` (packages/tables `EditResult.packages`) added to the preamble in the same
   * step when the table is in `main`, the project's main file (assist/table-edit.ts `packagePlan`).
   * The packages not added there (`missing`) are the caller's to add to the main file.
   */
  applyTable(id: number, base: string, text: string, more: { packages?: readonly string[]; main?: FileId | null } = {}): { ok: true; added: string[]; missing: string[]; notes: string[] } | { ok: false; reason: string } {
    this.#stash();
    const file = this.#tableFiles.get(id);
    const e = file === undefined ? undefined : this.#entries.get(file);
    if (file === undefined || !e) return { ok: false, reason: 'The table’s file is no longer open in the main window. Open it again, then Apply.' };
    const packages = more.packages ?? [];
    const inMain = more.main === file || (more.main == null && /^[ \t]*\\documentclass\b/m.test(e.state.doc.toString()));
    const link = tableLinkOf(e.state, id);
    const plan = inMain && packages.length > 0 ? packagePlan(e.state, packages, link?.from ?? e.state.doc.length) : null;
    const changes = (plan?.changes ?? []).map((c) => {
      const x = c as { from: number; to?: number; insert?: string };
      return { from: x.from, to: x.to ?? x.from, insert: String(x.insert ?? '') };
    });
    const r = tableApplySpec(e.state, id, base, text, changes);
    if (!r.ok) {
      const reason = {
        changed: 'The paper’s text of the table has changed since this window last had it.',
        gone: 'The table is no longer in the paper.',
        ambiguous: 'The table’s text is in the paper more than once; Apply cannot tell which.',
      }[r.reason];
      return { ok: false, reason };
    }
    this.applyOutside(file, r.spec);
    return { ok: true, added: plan?.added ?? [], missing: plan ? plan.missing : inMain ? [] : [...packages], notes: plan?.notes ?? [] };
  }

  /** A table window's unapplied state changed: the link's gutter mark shows it. */
  setTablePending(id: number, pending: boolean): void {
    this.#stash();
    const file = this.#tableFiles.get(id);
    const e = file === undefined ? undefined : this.#entries.get(file);
    if (file !== undefined && e) this.#apply(file, e, { effects: setTablePending.of({ id, pending }) });
  }

  /** The table window closed: its link goes, and its tint and gutter mark. */
  dropTable(id: number): void {
    this.#stash();
    const file = this.#tableFiles.get(id);
    this.#tableFiles.delete(id);
    const e = file === undefined ? undefined : this.#entries.get(file);
    if (file !== undefined && e) this.#apply(file, e, { effects: removeTableLink.of(id) });
  }

  /** The package or class name at the cursor of the file on screen (`\usepackage{siunitx}`; package-docs.ts), or null. */
  packageAtCursor(): string | null {
    const view = this.#view;
    if (!view || view.state === this.#empty) return null;
    return packageAtPos(view.state, view.state.selection.main.head)?.name ?? null;
  }

  /**
   * Cite keys from the bibliography panel at the cursor of the file on screen (cite.ts): into the
   * citation the cursor is in, or as a new `\command{…}`. False without a file or a valid key.
   */
  cite(keys: readonly string[], command: string): boolean {
    const view = this.#view;
    if (!view || view.state === this.#empty || this.#roShown !== null) return false;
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

  /**
   * The bibliographies the project's documents name (`\bibliography{a,b}`, `\addbibresource`), as
   * written, from completion's index of the project (open files as they stand). For Rename Label
   * or Citation Key…, which changes the keys in them.
   */
  async bibliographyNames(): Promise<string[]> {
    const scans = await this.#assist.index.scans().catch(() => []);
    return [...new Set(scans.flatMap((s) => s.bibliographies))];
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
      this.#reconfigure(baseKeymapCompartment.reconfigure(baseKeymap(this.#released, this.#tabReindents)));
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

  // ---------------------------------------------------------------- the AI side bar (docs/27-ai-side-bar.md, ai-place.ts)

  /**
   * The side bar's changes of an open file, on screen or not: one undo step of that file, sent to
   * the session like any edit, with a user event that is not typing (the hard wrap refills
   * nothing). `expect` is the text at each change's from..to now; the changes ascend and are
   * apart. A cursor at an insertion marked `ahead` goes behind it: it stood in front of what
   * follows there. `fills` names the held place whose range the changes replace
   * (insert_at_cursor): it is left empty behind the new text, a cursor of the user's at that
   * empty place goes behind it, and a selection around it takes in all of it. The lines of each
   * new text are tinted for a while. The first and the last of them, and the version of the text
   * they are lines of (for `reveal`; none while the text cannot be sent); null if the file is not
   * open, a change's text is not there, or a group of steps is open in it (a macro's, a script's),
   * which the change would join.
   */
  applyEdit(file: FileId, changes: ReadonlyArray<{ from: number; to: number; insert: string; expect: string; ahead?: true }>, fills?: string): { fromLine: number; toLine: number; version?: number } | null {
    this.#stash();
    const e = this.#entries.get(file);
    if (!e || inOneStep(e.state) || changes.length === 0) return null;
    let end = 0;
    for (const { from, to, expect } of changes) {
      if (from < end || from > to || to > e.state.doc.length || e.state.doc.sliceString(from, to) !== expect) return null;
      end = to;
    }
    // the editor's line ends, so that each new text is as long as it says
    const made = changes.map(({ from, to, insert }) => ({ from, to, insert: insert.replace(/\r\n?/g, '\n') }));
    // where each new text stands once all are made
    let shift = 0;
    const now = made.map(({ from, to, insert }) => {
      const at = { from: from + shift, to: from + shift + insert.length };
      shift += insert.length - (to - from);
      return at;
    });
    const tint = ++this.#aiTints;
    const ahead = new Set(changes.filter((c) => c.ahead).map((c) => c.from));
    const moved = e.state.changes(made);
    const place = fills === undefined ? null : aiPlaceIn(e.state, fills);
    const { ranges, mainIndex } = e.state.selection;
    this.#apply(file, e, {
      changes: made,
      selection: EditorSelection.create(ranges.map((r) => carried(r, moved, ahead, place)), mainIndex),
      effects: now.map((at) => tintAiLines.of({ id: tint, ...at })),
      annotations: [Transaction.userEvent.of(AI_EVENT), aiAhead.of(ahead), ...(fills === undefined ? [] : [aiFills.of(fills)]), isolateHistory.of('full')],
    });
    const doc = e.state.doc;
    // (clamped: another extension of the state may add its own changes to a transaction)
    const linesOf = ({ from, to }: { from: number; to: number }): { fromLine: number; toLine: number } => aiLines(doc, Math.min(from, doc.length), Math.min(to, doc.length));
    const lines = { fromLine: linesOf(now[0]!).fromLine, toLine: linesOf(now[now.length - 1]!).toLine };
    const version = e.buffer.pending === null ? e.buffer.version : undefined;
    // Show's: the version log forgets versions, this place does not
    if (version !== undefined) this.dispatchTo(file, { effects: keepAiEdit.of({ version, line: lines.fromLine, at: doc.line(lines.fromLine).from }) });
    const timer = setTimeout(() => {
      this.#aiTimers.delete(timer);
      // the tab the file is in now (it may have been renamed; a closed one is gone)
      for (const [now, entry] of this.#entries) if (entry === e) this.dispatchTo(now, { effects: untintAiLines.of(tint) });
    }, AI_TINT_MS);
    this.#aiTimers.add(timer);
    this.#render();
    this.#host.changed();
    return { ...lines, ...(version === undefined ? {} : { version }) };
  }

  /**
   * Remember the selection of the file on screen under `name`, or with `end` the cursor at its end
   * (where insert_at_cursor puts its text); edits of that file carry it along, while another is on
   * screen too. The newest places are kept (`AI_PLACES`). Null with no project file on screen.
   */
  holdPlace(name: string, end = false): { file: FileId; from: number; to: number } | null {
    this.#stash();
    const file = this.#active;
    const e = file === null ? undefined : this.#entries.get(file);
    if (file === null || !e) return null;
    const { to } = e.state.selection.main;
    const from = end ? to : e.state.selection.main.from;
    this.#aiPlaces = [...this.#aiPlaces.filter((n) => n !== name), name];
    const old = this.#aiPlaces.splice(0, Math.max(0, this.#aiPlaces.length - AI_PLACES));
    // the oldest go, and a name is held in one file only
    for (const [other, entry] of this.#entries) {
      const gone = (entry === e ? old : [...old, name]).filter((n) => aiPlaceIn(entry.state, n) !== null);
      if (gone.length > 0) this.dispatchTo(other, { effects: gone.map((n) => dropAiPlace.of(n)) });
    }
    this.dispatchTo(file, { effects: holdAiPlace.of({ name, from, to }) });
    return { file, from, to };
  }

  /**
   * Hold from..to of an open file under `name`, on screen or not, until `dropPlaces`: what an edit
   * of the side bar's that waits for the user is about. Not one of the newest places.
   */
  holdStretch(name: string, file: FileId, from: number, to: number): void {
    this.#stash();
    if (this.#entries.has(file)) this.dispatchTo(file, { effects: holdAiPlace.of({ name, from, to }) });
  }

  dropPlaces(names: readonly string[]): void {
    this.#stash();
    for (const [file, e] of this.#entries) {
      const held = names.filter((n) => aiPlaceIn(e.state, n) !== null);
      if (held.length > 0) this.dispatchTo(file, { effects: held.map((n) => dropAiPlace.of(n)) });
    }
  }

  /** Where a held place is now, what was selected there ('' for a cursor) and who changed that since; null if its file was closed (or newer places have taken its turn). */
  heldPlace(name: string): ({ file: FileId } & AiPlace) | null {
    this.#stash();
    for (const [file, e] of this.#entries) {
      const at = aiPlaceIn(e.state, name);
      if (at) return { file, ...at };
    }
    return null;
  }

  /**
   * What keeps the side bar from changing a file now: an input method composing in it, on screen
   * (a change of its line would break the syllable), or a group of steps held open (a macro's, a
   * script's: a change would join its undo step). Null if nothing does.
   */
  busyWith(file: FileId): 'composing' | 'command' | null {
    const shown = file === this.#active ? this.#view : null;
    if (shown?.compositionStarted) return 'composing';
    const state = shown?.state ?? this.#entries.get(file)?.state;
    return state && inOneStep(state) ? 'command' : null;
  }

  /** ⌘Z or ⇧⌘Z passed on from elsewhere in the window (the side bar): as with the keyboard in the editor. */
  undoOrRedo(step: 'undo' | 'redo'): boolean {
    const view = this.view;
    return view !== null && (step === 'undo' ? undo : redo)(view);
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
    for (const t of this.#aiTimers) clearTimeout(t);
    this.#aiTimers.clear();
    for (const u of this.#unsubscribe) u();
    this.#assist.dispose();
    this.#bib.dispose();
    this.#lintWatch.dispose();
    this.#view?.destroy();
    this.#root?.remove();
    this.#view = null;
  }

  // ---------------------------------------------------------------- settings at run time

  /** Choose the wrap mode for this session, over the project's and the user's ('project' restores theirs). */
  setWrapMode(mode: WrapOverride): void {
    this.#override = mode;
    this.#applyWrap();
  }

  setProjectWrap(settings: Partial<WrapSettings>): void {
    this.#projectTable = settings;
    this.#projectWrap = { ...userWrapSettings(this.#userWrap), ...settings };
    this.#applyWrap();
  }

  /**
   * The user's wrap defaults (settings.json; the project's `[wrap]` keys still win), and what
   * became of the first-wrap question (`editor.wrapChoice`).
   */
  setUserWrap(wrap: UserWrap, choice?: WrapChoice): void {
    this.#wrapChoice = choice ?? this.#wrapChoice;
    if (sameUserWrap(wrap, this.#userWrap)) return;
    this.#userWrap = { ...wrap };
    this.setProjectWrap(this.#projectTable);
  }

  /** Unwrap the paragraph the first-wrap question marked (after Switch to Soft Wrap); false if there is no mark. */
  unwrapMarked(): boolean {
    const view = this.#view;
    const at = view && view.state !== this.#empty ? view.state.field(wrapMarkField, false) : null;
    if (!view || at === null || at === undefined) return false;
    unwrapAt(at)(view);
    this.#clearWrapMark();
    return true;
  }

  setFontFamily(family: string): void {
    this.#fontFamily = family;
    this.#reconfigure(themeCompartment.reconfigure(fontTheme(this.#fontSize, family)), true);
  }

  setKeymap(name: KeymapName): void {
    this.#keymap = name;
    this.#reconfigure(keymapCompartment.reconfigure(keymapExtension(name)), true);
  }

  setFontSize(px: number): void {
    this.#fontSize = px;
    this.#reconfigure(themeCompartment.reconfigure(fontTheme(px, this.#fontFamily)), true);
  }

  /** Hover previews of references (`editor.referencePreviews`), in every open file and every file opened later. */
  setReferencePreviews(on: boolean): void {
    if (on === this.#referencePreviews) return;
    this.#referencePreviews = on;
    this.#reconfigure(referencePreviewCompartment.reconfigure([referencePreviews(on), commandHovers(on)]));
  }

  /** Soft-wrapped rows at the editor's edge, not at the fill column (`editor.wrapToWindow`), in every open file and every file opened later. */
  setWrapToWindow(on: boolean): void {
    if (on === this.#wrapToWindow) return;
    this.#wrapToWindow = on;
    this.#rebreak(() => this.#reconfigure(wrapToWindowCompartment.reconfigure(wrapToWindow.of(on))));
    this.#fillWrapSelect();
  }

  /** The text's size follows the editor's width (`editor.scaleText`; column-width.ts `textFit`), or is the settings' again. */
  setScaleText(on: boolean): void {
    if (on === this.#scaleText) return;
    this.#scaleText = on;
    this.#rebreak(() => {
      this.#reconfigure(scaleTextCompartment.reconfigure(scaleText.of(on)));
      if (!on && this.#view) unscale(this.#view);
    });
    if (!on) this.#api?.window?.shownTextSize?.((this.#textSize = null));
  }

  /** Change where the rows break: the place on screen is kept, and a tab behind keeps its first line. */
  #rebreak(change: () => void): void {
    for (const e of this.#entries.values()) {
      const at = (e.scroll?.value as { range?: { head: number } } | undefined)?.range?.head;
      if (at !== undefined) e.scroll = EditorView.scrollIntoView(at, { y: 'start' });
    }
    if (this.#view && this.#view.state !== this.#empty) keepingPlace(this.#view, change);
    else change();
  }

  /** Where hard wrap breaks the lines of the file on screen: its mode and column; else null. */
  hardWrapShown(): { mode: WrapSettings['mode']; column: number } | null {
    if (!this.#view || this.#view.state === this.#empty || this.#roShown !== null) return null;
    const s = wrapStatus(this.#view.state);
    return s.mode !== 'soft' && s.active ? { mode: s.mode, column: s.column } : null;
  }

  /** For Fit Editor: how many px the editor lacks (below 0: has to spare) with the fill column at its edge; null with no file on screen. */
  fit(): { delta: number; column: number; soft: boolean } | null {
    if (!this.#view || this.#view.state === this.#empty || this.#roShown !== null) return null;
    const s = this.#view.state.facet(wrapSettingsFacet);
    return { delta: fitDelta(this.#view), column: s.column, soft: s.mode === 'soft' };
  }

  /** Tab re-indents the line as AUCTeX's does (`editor.tabReindents`), or indents by a unit; in every open file and every file opened later. */
  setTabReindents(on: boolean): void {
    if (on === this.#tabReindents) return;
    this.#tabReindents = on;
    this.#reconfigure(baseKeymapCompartment.reconfigure(baseKeymap(this.#released, on)));
  }

  /** The document the window typesets (the shell, at a change of tab: the project's event does not tell it). */
  setDocument(main: FileId | null): void {
    this.#main = main;
  }

  /**
   * The document is typeset with ConTeXt (`context`) or a TeX engine (`latex`): its TeX files are
   * coloured, folded and completed as that language, in every open file and every file opened later.
   * A ConTeXt file (`.mkxl`, `.mkiv`, `.mkvi`) is ConTeXt's whatever the document.
   */
  setTexLanguage(language: 'latex' | 'context'): void {
    if (language === this.#texLanguage) return;
    this.#texLanguage = language;
    this.#stash();
    for (const [file, e] of this.#entries) {
      const lang = this.#languageOf(file);
      if (lang !== 'latex' && lang !== 'context') continue;
      const effect = languageCompartment.reconfigure(texLanguage(lang));
      if (file === this.#active && this.#view) this.#view.dispatch({ effects: effect });
      else e.state = e.state.update({ effects: effect }).state;
    }
    this.#render();
  }

  /** A file's language by its name; a TeX file's follows the document (setTexLanguage). */
  #languageOf(file: FileId): EditorLanguage {
    const language = languageOfFile(file);
    return language === 'latex' ? this.#texLanguage : language;
  }

  /** The checks of `.bib` files (`bib.checks`) and their hints (`bib.hints`). */
  setBibChecks(on: boolean, hints: boolean): void {
    this.#bib.configure(on, hints);
  }

  /** The fixes of a `.bib` file's problem listed in Problems (bib/watch.ts), against the text now; empty when it is gone. */
  bibFixes(d: Diagnostic): QuickFix[] {
    const f = this.#bib.fixesFor(d);
    if (!f) return [];
    return f.fixes.map((x) => ({ id: x.id, title: x.title, kind: 'edit', file: f.file, changes: x.changes, ...(x.cursor !== undefined ? { select: { anchor: x.cursor, head: x.cursor } } : {}) }));
  }

  /** Apply a fix of a `.bib` file's problem from its mark: computed again against the text now, one undo step. */
  #applyBibFix(file: FileId, problem: BibProblem, id: string): void {
    const e = this.#entries.get(file);
    const now = e ? this.#bib.current(file, problem) : null;
    const fix = now?.fixes.find((f) => f.id === id);
    if (!e || !fix) {
      this.#host.notice?.({ id: 'bib-fix', tone: 'warning', text: 'That fix no longer applies: the text has changed.', timeoutMs: 4000 });
      return;
    }
    this.#apply(file, e, { changes: fix.changes, ...(fix.cursor !== undefined ? { selection: EditorSelection.cursor(fix.cursor) } : {}), userEvent: 'input.fix', annotations: isolateHistory.of('full'), scrollIntoView: true });
    if (file === this.#active) this.#view?.focus();
  }

  /** The lint (`lint.chktex`) and what else decides its warnings (`key`: `lint.warnings`; a change checks again). */
  setLint(on: boolean, key = ''): void {
    this.#lintWatch.configure(on, key);
  }

  /** The fix of a ChkTeX warning listed in Problems (lint/watch.ts), against the text now; empty when it has none or is gone. */
  lintFixes(d: Diagnostic): QuickFix[] {
    const f = this.#lintWatch.fixFor(d);
    return f ? [{ id: f.fix.id, title: f.fix.title, kind: 'edit', file: f.file, changes: f.fix.changes }] : [];
  }

  /** Apply the fix of a ChkTeX warning from its mark (at [from, to) now): worked out again from the text, one undo step. */
  #applyLintFix(file: FileId, warning: LintWarning, from: number, to: number): void {
    const e = this.#entries.get(file);
    const fix = e ? this.#lintWatch.fixNow(file, warning, from, to) : null;
    if (!e || !fix) {
      this.#host.notice?.({ id: 'lint-fix', tone: 'warning', text: 'That fix no longer applies: the text has changed.', timeoutMs: 4000 });
      return;
    }
    this.#apply(file, e, { changes: fix.changes, userEvent: 'input.fix', annotations: isolateHistory.of('full'), scrollIntoView: true });
    if (file === this.#active) this.#view?.focus();
  }

  // ---------------------------------------------------------------- internals

  #wrapSettings(): Partial<WrapSettings> {
    return this.#override === 'project' ? this.#projectWrap : { ...this.#projectWrap, mode: this.#override };
  }

  /** Where the mode in force comes from. */
  #wrapSource(): WrapSource {
    return this.#override !== 'project' ? 'session' : this.#projectTable.mode !== undefined ? 'project' : 'user';
  }

  /** Put the wrap settings in force in every open file; on a switch to soft wrap, offer to unwrap the file shown. */
  #applyWrap(): void {
    const before = this.#mode;
    this.#reconfigure(wrapCompartment.reconfigure(wrapExtension(this.#wrapSettings())));
    this.#mode = this.#wrapSettings().mode ?? 'fill';
    this.#fillWrapSelect();
    if (this.#mode !== 'soft' || before === 'soft' || !this.#wrapReady) return;
    this.#offerUnwrap();
  }

  /** The header's menu: the mode as set and this session's choices, with the choice in force selected. */
  #fillWrapSelect(): void {
    const select = this.#modeSelect;
    if (!select) return;
    const doc = select.ownerDocument;
    const column = this.#wrapSettings().column ?? 80;
    const setMode = this.#projectWrap.mode ?? 'fill';
    const groups = new Map<string, HTMLOptGroupElement>();
    for (const c of headerChoices(setMode, column, this.#projectTable.mode !== undefined, this.#wrapToWindow)) {
      let g = groups.get(c.group);
      if (!g) groups.set(c.group, (g = doc.createElement('optgroup'))).get(c.group)!.label = c.group;
      const o = doc.createElement('option');
      o.value = c.value;
      o.textContent = c.label;
      g!.append(o);
    }
    select.replaceChildren(...groups.values());
    select.value = this.#override;
    select.title = headerTitle(this.#mode, column, this.#wrapSource(), this.#wrapToWindow);
  }

  /** Open the help at its section on wrapping. */
  #wrapHelp(): { label: string; run(): void; closes: false; testId: string } {
    return { label: 'About Wrapping', run: () => this.#api?.window?.openHelp?.(WRAP_HELP_ANCHOR), closes: false, testId: 'wrap-about' };
  }

  #clearWrapMark(): void {
    const view = this.#view;
    if (view && view.state !== this.#empty && view.state.field(wrapMarkField, false) !== null) view.dispatch({ effects: setWrapMark.of(null) });
    for (const e of this.#entries.values()) {
      if (e.state.field(wrapMarkField, false)) e.state = e.state.update({ effects: setWrapMark.of(null) }).state;
    }
  }

  /**
   * Hard wrap began a new line in typed text (`hardWrapBroke`; at: where that line starts): the
   * first time, ask whether the user wants hard wrap or soft. Only while the user's own setting
   * decides (no project mode, no session choice), its mode is the default fill, and the question
   * was never answered or made needless (`editor.wrapChoice`); once in a window.
   */
  #maybeAsk(at: number): TransactionSpec | null {
    if (!this.#wrapReady || this.#asked || this.#wrapChoice !== undefined || this.#wrapSource() !== 'user' || this.#userWrap.mode !== 'fill') return null;
    if (!this.#host.notice || !this.#api?.settings?.set) return null;
    this.#asked = true;
    const column = this.#wrapSettings().column ?? 80;
    const words = questionText(column);
    const answer = (choice: 'hard' | 'soft'): void => {
      this.#wrapChoice = choice;
      if (choice === 'hard') this.#clearWrapMark();
      void this.#api?.settings?.set?.(choice === 'soft' ? { editor: { wrap: { mode: 'soft' }, wrapChoice: 'soft' } } : { editor: { wrapChoice: 'hard' } });
    };
    this.#host.notice({
      id: 'wrap-question', tone: 'info', ...words,
      actions: [
        { label: 'Keep Hard Wrap', run: () => answer('hard'), testId: 'wrap-keep-hard' },
        { label: 'Switch to Soft Wrap', run: () => answer('soft'), testId: 'wrap-switch-soft' },
        this.#wrapHelp(),
      ],
      // closed unanswered: not asked again in this window, asked again in the next
      onClose: () => this.#clearWrapMark(),
    });
    return { effects: setWrapMark.of(at) };
  }

  /**
   * Soft wrap came into force (the user's setting, the project's, the header's menu): offer to
   * unwrap the file shown, and the paragraph the first-wrap question marked. Never without asking;
   * nothing when the file has no line to join.
   */
  #offerUnwrap(): void {
    const view = this.#view;
    const file = this.#active;
    if (!view || view.state === this.#empty || file === null || !this.#host.notice) return;
    const lines = unwrap(view.state.doc.toString(), null, view.state.facet(wrapSettingsFacet)).joined;
    if (lines === 0) {
      this.#clearWrapMark();
      return;
    }
    const marked = view.state.field(wrapMarkField, false) ?? null;
    const name = file.slice(file.lastIndexOf('/') + 1);
    const done = (): void => this.#clearWrapMark();
    this.#host.notice({
      id: 'wrap-soft', tone: 'info', ...softSwitchText(lines),
      actions: [
        ...(marked !== null ? [{ label: 'Unwrap That Paragraph', run: () => void this.unwrapMarked(), testId: 'wrap-unwrap-marked' }] : []),
        {
          label: `Unwrap ${name}`, testId: 'wrap-unwrap-file',
          run: () => {
            done();
            if (this.#active === file && this.#view) unwrapDocument(this.#view);
          },
        },
        { label: 'Leave As It Is', run: done, testId: 'wrap-leave' },
      ],
      onClose: done,
    });
  }

  /** What Unwrap Paragraphs did, told: and with hard wrap on, that typing will break the lines again, with a way to soft wrap. */
  #unwrapped(r: UnwrapResult): void {
    if (!this.#host.notice) return;
    const hard = this.#mode !== 'soft';
    const o = unwrapOutcome(r, hard);
    const source = this.#wrapSource();
    const done = r.changes.length > 0 && !r.refused;
    const actions: Array<{ label: string; run(): void; closes?: boolean; testId?: string }> = [];
    if (done && hard) {
      if (source === 'user' && this.#api?.settings?.set) {
        actions.push({ label: 'Switch to Soft Wrap', run: () => void this.#api?.settings?.set?.({ editor: { wrap: { mode: 'soft' } } }), testId: 'unwrap-switch-soft' });
      } else {
        actions.push({ label: 'Soft Wrap for This Session', run: () => this.setWrapMode('soft'), testId: 'unwrap-session-soft' });
      }
      actions.push(this.#wrapHelp());
    }
    this.#host.notice({ id: 'wrap-unwrap', ...o, actions, ...(actions.length === 0 ? { timeoutMs: o.tone === 'info' ? 5000 : 12000 } : {}) });
  }

  #extensions(file: FileId) {
    return [
      editorExtensions({
        wrap: this.#wrapSettings(), keymap: this.#keymap, fontSize: this.#fontSize, fontFamily: this.#fontFamily, completion: this.#completion, released: this.#released,
        tabReindents: this.#tabReindents,
        language: this.#languageOf(file),
        referencePreviews: this.#referencePreviews,
        assist: { data: this.#assist.data(), typewriter: this.#assist.typewriterOn() },
        wrapToWindow: this.#wrapToWindow,
        scaleText: this.#scaleText,
      }),
      textScaled.of((px) => {
        if (px !== this.#textSize) this.#api?.window?.shownTextSize?.((this.#textSize = px));
      }),
      this.#assist.extensions(),
      referencePreviewSource.of((ref) => this.#referencePreview(ref)),
      commandDefinitionSource.of((name) => this.#definition(name)),
      unwrapReport.of((r) => this.#unwrapped(r)),
      commandKeysCompartment.of(this.#commandKeys),
      toolsCompartment.of(this.#tools),
      snippetsCompartment.of(snippetConfig.of(this.#snippets)),
      // the AI side bar's held places and the tint of its edits
      aiSupport(),
      BIB_FILE.test(file) ? citedMarks((f, line) => this.#host.openAt?.(f, line)) : [],
      this.#host.contextMenu ? editorContextMenu(() => this.#active, (target, place) => this.#host.contextMenu?.(target, place)) : [],
      pictureMarkClick.of((id) => this.#host.pictureMark?.(id)),
      tableMarkClick.of((id) => this.#host.tableMark?.(id)),
    ];
  }

  /** A compartment changed in every file's state (`readOnly`: in the read-only tabs' too: the font, the keymap). */
  #reconfigure(effect: ReturnType<typeof wrapCompartment.reconfigure>, readOnly = false): void {
    this.#stash();
    for (const [file, e] of this.#entries) {
      if (file === this.#active && this.#view) this.#view.dispatch({ effects: effect });
      else e.state = e.state.update({ effects: effect }).state;
    }
    if (readOnly) {
      for (const [key, ro] of this.#readOnly) {
        if (key === this.#roShown && this.#view) this.#view.dispatch({ effects: effect });
        else ro.state = ro.state.update({ effects: effect }).state;
      }
    }
    this.#render();
  }

  /** Keep the state on screen (the active file's, or the read-only tab's) from the view. */
  #stash(): void {
    if (!this.#view || this.#view.state === this.#empty) return;
    if (this.#roShown !== null) {
      const ro = this.#readOnly.get(this.#roShown);
      if (ro) ro.state = this.#view.state;
      return;
    }
    if (this.#active === null) return;
    const e = this.#entries.get(this.#active);
    if (e) e.state = this.#view.state;
  }

  /** The tab on screen is about to be replaced: keep where its view was. */
  #leaveShown(): void {
    const view = this.#view;
    if (!view) return;
    if (this.#roShown !== null) {
      const ro = this.#readOnly.get(this.#roShown);
      if (ro) ro.scroll = view.scrollSnapshot();
      this.#roShown = null;
      return;
    }
    if (this.#active !== null) {
      const prev = this.#entries.get(this.#active);
      if (prev) {
        prev.scroll = view.scrollSnapshot();
        prev.top = this.#topNow();
      }
    }
  }

  /** Every tab in the strip's order: the project's files and the read-only tabs, as they were opened. */
  #stripOrder(): string[] {
    const out = this.#order.filter((k) => this.#entries.has(k) || this.#readOnly.has(k));
    for (const k of this.#entries.keys()) if (!out.includes(k)) out.push(k);
    return out;
  }

  // ---------------------------------------------------------------- read-only tabs (docs/11 §5h)

  /**
   * Open a file of the TeX installation in a read-only tab and show it, at `line` (1-based) if
   * given; a tab already open for its key is shown (its text as first read). The text can be
   * selected, copied, searched and folded, never changed: nothing of it is sent to the session,
   * saved, linted, wrapped or searched with the project, and it never becomes the document.
   */
  openReadOnly(file: ReadOnlyFile, line?: number): boolean {
    if (!this.#view) return false;
    if (!this.#readOnly.has(file.key)) {
      const state = EditorState.create({
        doc: Text.of(file.text.split('\n')),
        extensions: [
          readOnlyExtensions({ language: languageOfFile(file.name), keymap: this.#keymap, fontSize: this.#fontSize, fontFamily: this.#fontFamily, released: this.#released }),
          commandKeysCompartment.of(this.#commandKeys),
        ],
      });
      this.#readOnly.set(file.key, { state, name: file.name, shown: file.shown });
      this.#order = [...this.#order.filter((k) => k !== file.key), file.key];
    }
    if (!this.#showReadOnly(file.key)) return false;
    if (line !== undefined && line >= 1) {
      const doc = this.#view.state.doc;
      const pos = doc.line(Math.min(Math.floor(line), doc.lines)).from;
      this.#view.dispatch({ selection: EditorSelection.cursor(pos), effects: EditorView.scrollIntoView(pos, { y: 'center' }) });
    }
    this.#view.focus();
    return true;
  }

  /** The read-only tab on screen: its key, name and where it is; null when a project file (or nothing) is shown. */
  readOnlyShown(): { key: string; name: string; shown: string } | null {
    const key = this.#roShown;
    const ro = key === null ? undefined : this.#readOnly.get(key);
    return key !== null && ro ? { key, name: ro.name, shown: ro.shown } : null;
  }

  /** A read-only tab's text, as it was read (File → Save As… makes an editable copy of it); null if no tab has `key`. */
  readOnlyText(key: string): string | null {
    return this.#readOnly.get(key)?.state.doc.toString() ?? null;
  }

  /** The read-only tabs' keys, in the strip's order. */
  readOnlyTabs(): string[] {
    return this.#stripOrder().filter((k) => this.#readOnly.has(k));
  }

  #showReadOnly(key: string): boolean {
    const ro = this.#readOnly.get(key);
    const view = this.#view;
    if (!ro || !view) return false;
    if (this.#roShown === key) {
      this.#render();
      this.#host.changed();
      return true;
    }
    this.#stash();
    this.#leaveShown();
    this.#active = null;
    this.#roShown = key;
    view.setState(ro.state);
    view.dispatch({ effects: ro.scroll ?? EditorView.scrollIntoView(ro.state.selection.main.head, { y: 'nearest', x: 'nearest' }) });
    this.#render();
    this.#host.changed();
    return true;
  }

  #closeReadOnly(key: string): boolean {
    this.#stash();
    const shown = this.#roShown === key;
    const next = shown ? neighbourOf(this.#stripOrder(), key) : null;
    this.#readOnly.delete(key);
    this.#order = this.#order.filter((k) => k !== key);
    if (shown) {
      this.#roShown = null;
      if (next !== null && this.show(next)) return true;
      this.#view?.setState(this.#empty);
    }
    this.#render();
    this.#host.changed();
    return true;
  }

  #dispatch(trs: readonly Transaction[], view: EditorView): void {
    view.update(trs);
    const e = this.#active === null ? undefined : this.#entries.get(this.#active);
    if (!e || view.state === this.#empty) return;
    const repair = repairSelection(view.state);
    if (repair !== null) view.update([view.state.update(repair)]);
    // hard wrap began a line in typed text: where it starts now, for the first-wrap question
    let broke: number | null = null;
    for (const tr of trs) {
      if (broke !== null && tr.docChanged) broke = tr.changes.mapPos(broke, 1);
      broke = tr.annotation(hardWrapBroke) ?? broke;
    }
    const mark = broke === null ? null : this.#maybeAsk(Math.min(broke, view.state.doc.length));
    if (mark) view.update([view.state.update(mark)]);
    e.state = view.state;
    let changed = false;
    let moved = false;
    let released = false;
    for (const tr of trs) {
      if (tr.selection) moved = true;
      if (tr.docChanged) {
        changed = true;
        this.#lintWatch.changed(e.buffer.file, tr.startState.doc, tr.changes, tr.newDoc);
        const fc = e.buffer.change(tr.startState.doc, tr.changes, tr.newDoc);
        if (fc !== null) this.#sendFiles(fc);
      }
      if (e.holds.update(tr.docChanged ? tr.changes : null, tr.state, e.buffer.version)) released = true;
    }
    if (repair !== null && e.holds.update(null, view.state, e.buffer.version)) released = true;
    if (released) this.#host.heldChanged?.();
    this.#followLinked(e.buffer.file, trs, view.state);
    if (changed) {
      if (BIB_FILE.test(e.buffer.file)) this.#bib.changed();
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
  /**
   * A picture's data files changed (docs/26 P5): each file's changed lines, one step of its own
   * history, linked with the others' (and the paper's, in `states`) as one Undo.
   */
  #applyFiles(states: Map<FileId, EditorState>, files: ReadonlyArray<{ file: FileId; base: string; text: string }>): void {
    for (const f of files) {
      const fe = this.#entries.get(f.file);
      if (!fe) continue;
      const changes = lineChanges(f.base, f.text);
      if (changes.length === 0) continue;
      this.#apply(f.file, fe, { changes, userEvent: 'input.picture', annotations: isolateHistory.of('full') });
      states.set(f.file, fe.state);
    }
    this.#linked.record(states);
    this.#render();
    this.#host.changed();
  }

  /** An undo or redo of a change linked across files (a picture's Apply with its data files): the same step in the others. */
  #followLinked(file: FileId, trs: readonly Transaction[], state: EditorState): void {
    const f = this.#linked.follow(file, trs, state, (x) => (x === file ? null : (this.#entries.get(x)?.state ?? null)));
    if (!f || f.files.length === 0) return;
    for (const x of f.files) {
      const e = this.#entries.get(x);
      if (!e) continue;
      (f.kind === 'undo' ? undo : redo)({ state: e.state, dispatch: (tr) => this.#applyTr(x, e, tr) });
    }
    this.#render();
    this.#host.changed();
  }

  /** A transaction made elsewhere (an undo of a file not on screen), into that file's state, as `#apply` does. */
  #applyTr(file: FileId, e: Entry, tr: Transaction): void {
    e.state = tr.state;
    if (tr.docChanged) this.#lintWatch.changed(file, tr.startState.doc, tr.changes, tr.newDoc);
    const fc = e.buffer.change(tr.startState.doc, tr.changes, tr.newDoc);
    if (fc !== null) this.#sendFiles(fc);
    if (e.holds.update(tr.changes, tr.state, e.buffer.version)) this.#host.heldChanged?.();
    if (tr.docChanged && BIB_FILE.test(file)) this.#bib.changed();
  }

  #apply(file: FileId, e: Entry, spec: TransactionSpec, whole = false): void {
    if (file === this.#active && this.#view) {
      if (whole) {
        // the session gets the whole text below, not edits in a format it no longer has
        const tr = this.#view.state.update(spec);
        this.#view.update([tr]);
        e.state = this.#view.state;
        if (tr.docChanged) this.#lintWatch.changed(file, tr.startState.doc, tr.changes, tr.newDoc);
        const fc = e.buffer.whole(e.state.doc);
        if (fc !== null) this.#sendFiles(fc);
        if (e.holds.update(tr.changes, tr.state, e.buffer.version)) this.#host.heldChanged?.();
      } else this.#view.dispatch(spec);
      return;
    }
    const tr = e.state.update(spec);
    e.state = tr.state;
    if (tr.docChanged) this.#lintWatch.changed(file, tr.startState.doc, tr.changes, tr.newDoc);
    const fc = whole ? e.buffer.whole(tr.newDoc) : e.buffer.change(tr.startState.doc, tr.changes, tr.newDoc);
    if (fc !== null) this.#sendFiles(fc);
    if (e.holds.update(tr.changes, tr.state, e.buffer.version)) this.#host.heldChanged?.();
    if (tr.docChanged && BIB_FILE.test(file)) this.#bib.changed();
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
    // a .bib file's own checks (bib/watch.ts), each with its fixes, drawn with the session's
    // and a TeX file's lint (lint/watch.ts): ChkTeX's warnings as hints, each with its fix
    const extra = BIB_FILE.test(file)
      ? this.#bib.lint(file, e.state).map((m) => ({ ...m.lint, ...(m.problem.fixes.length > 0 ? { actions: m.problem.fixes.map((f) => ({ name: f.title, apply: () => this.#applyBibFix(file, m.problem, f.id) })) } : {}) }))
      : LINTED_FILE.test(file)
        ? this.#lintWatch.lint(file, e.state, (f, w, from, to) => this.#applyLintFix(f, w, from, to))
        : [];
    const spec = lintSpec(e.buffer, e.state, this.#diagnostics.forFile(file), this.#host.fixes ? (d) => this.#host.fixes!(d) : undefined, extra);
    if (file === this.#active && this.#view) this.#view.dispatch(spec);
    else e.state = e.state.update(spec).state;
  }

  // ---------------------------------------------------------------- reference previews (ref-preview.ts)

  /**
   * What a hover over a reference shows: its target cut from the preview's page (the shell finds it
   * by the label's hyperref destination, its source lines or a forward search), a citation's
   * `.bib` entry as text when the bibliography is not typeset, or one line saying why there is
   * nothing.
   */
  /** Definitions asked for since the last list of names, by name (the session's answers). */
  readonly #definitions = new Map<string, Promise<Definition | null>>();

  /** What a command means, for the hover over it: asked of the session once per list of names; null without one. */
  #definition(name: string): Promise<Definition | null> {
    const ask = this.#host.definition?.bind(this.#host);
    if (!ask || !this.#assist.names) return Promise.resolve(null);
    let d = this.#definitions.get(name);
    if (!d) {
      d = ask(name).catch(() => null);
      this.#definitions.set(name, d);
    }
    return d;
  }

  async #referencePreview(ref: ReferenceAt): Promise<ReferencePreview | null> {
    const ask = this.#host.referencePreview?.bind(this.#host);
    // the source text's size: about the size of the document's own text beside it
    const size = { zoom: Math.min(2.4, Math.max(1, this.#fontSize / 10)), maxWidth: 560, maxHeight: 320 };
    if (ref.kind === 'ref') {
      const label = this.#structure?.labels.find((l) => l.key === ref.key);
      const site = (await this.#assist.index.scans().catch(() => [])).flatMap((f) => f.labels).find((l) => l.key === ref.key);
      if (!label && !site) return { kind: 'message', text: `No \\label{${ref.key}} in the project` };
      const source = site ? await this.#labelSource(site.file, ref.key, site.line) : null;
      const what = source?.kind || label?.kind || site?.kind || '';
      if (!ask) return { kind: 'message', text: 'Not typeset yet' };
      const a = await ask({ kind: 'ref', key: ref.key, names: label?.anchor ? [label.anchor] : [], what, ...size, ...(source ? { source: source.source } : {}) });
      if (a.ok) return { kind: 'picture', image: a.image, caption: captionOf(label?.kind || what, label?.text, a.pageLabel), cut: a.cut, go: a.go };
      return { kind: 'message', text: 'Not typeset yet' };
    }
    const cited = this.#structure?.citations.find((c) => c.key === ref.key);
    const caption = (page: string): string => `${cited?.label ? `[${cited.label}] · ` : ''}page ${page}`;
    let a = ask ? await ask({ kind: 'cite', key: ref.key, names: [`cite.${ref.key}`], citeKey: ref.key, what: 'cite', ...size }) : null;
    if (a?.ok) return { kind: 'picture', image: a.image, caption: caption(a.pageLabel), cut: a.cut, go: a.go };
    // no destination (no hyperref): the `.bib` entry as text
    let entry = entryOf(this.#assist.index.current(), ref.key);
    if (!entry) {
      await this.#assist.index.refresh();
      entry = entryOf(this.#assist.index.current(), ref.key);
    }
    if (entry) return { kind: 'entry', ...entry };
    // no `.bib` either: a thebibliography written by hand, its `\bibitem` found on the page by its lines' records
    const item = ask && cited ? await this.#bibitemSource(ref.key) : null;
    if (ask && item) {
      a = await ask({ kind: 'ref', key: ref.key, names: [], what: 'bibitem', ...size, source: item });
      if (a.ok) return { kind: 'picture', image: a.image, caption: caption(a.pageLabel), cut: a.cut, go: a.go };
    }
    // in the bibliography, but nowhere to be found on the pages
    if (cited?.label) return { kind: 'message', text: `Cited as [${cited.label}]` };
    return { kind: 'message', text: a?.ok === false && a.reason === 'no-pages' ? 'Not typeset yet' : `No entry for ${ref.key} in the bibliography` };
  }

  /** The block a label belongs to (ref-preview.ts `labelBlock`), and its byte offset in what the session has. */
  async #labelSource(file: FileId, key: string, line: number): Promise<{ kind: string; source: NonNullable<ReferencePreviewRequest['source']> } | null> {
    const text = await this.#textOf(file);
    if (text === null) return null;
    const at = labelOffset(text, key, line);
    if (at < 0) return null;
    const b = labelBlock(text, at);
    return { kind: b.kind, source: { file, from: b.from, to: b.to, line: b.line, ...this.#placeOf(file, text, at) } };
  }

  /** A citation's `\bibitem` in a source the document reads (by the last structure's inputs): its lines, up to the next entry. */
  async #bibitemSource(key: string): Promise<NonNullable<ReferencePreviewRequest['source']> | null> {
    const files = (this.#structure?.inputs ?? []).filter((f) => /\.(tex|ltx|bbl)$/i.test(f)).slice(0, 40);
    const re = new RegExp(`\\\\bibitem\\s*(?:\\[[^\\]]*\\])?\\s*\\{\\s*${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\}`);
    for (const file of files) {
      const text = await this.#textOf(file);
      const m = text === null ? null : re.exec(text);
      if (!text || !m) continue;
      const lineOf = (pos: number): number => text.slice(0, pos).split('\n').length;
      const next = /\\bibitem\b|\\end\s*\{thebibliography\}/g;
      next.lastIndex = m.index + m[0].length;
      const end = next.exec(text);
      const line = lineOf(m.index);
      // up to the line before the next entry's (when that starts its line)
      const ownLine = end !== null && /^\s*$/.test(text.slice(text.lastIndexOf('\n', end.index - 1) + 1, end.index));
      const to = end ? Math.max(line, lineOf(end.index) - (ownLine ? 1 : 0)) : line;
      return { file, from: line, to, line, ...this.#placeOf(file, text, m.index) };
    }
    return null;
  }

  /** A file's text: an open file's as in the editor; another's as on disk; null if unreadable. */
  async #textOf(file: FileId): Promise<string | null> {
    const e = this.#entries.get(file);
    if (e) return (file === this.#active && this.#view ? this.#view.state.doc : e.state.doc).toString();
    return (await this.#api?.fs?.read(file).catch(() => null))?.text ?? null;
  }

  /** A position's byte offset in what the session has (an open file's sent text; another, as on disk), and the version of its lines. */
  #placeOf(file: FileId, text: string, at: number): { offset: number; version?: number } {
    const e = this.#entries.get(file);
    if (e) return { offset: e.buffer.offset(e.buffer.toSent(at)), version: e.buffer.version };
    return { offset: new TextEncoder().encode(text.slice(0, at)).length };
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
      this.#main = p.main ?? null;
      // Only what the project's table says; the user's defaults fill in the rest.
      this.setProjectWrap(settingsFromWrapTable(p.wrap.table ?? {}).settings);
    };
    if (api.on) this.#unsubscribe.push(api.on('project', project));
    try {
      const [p, s] = await Promise.all([api.project?.current() ?? null, api.settings?.get() ?? null]);
      if (s?.editor.wrap) this.#userWrap = { ...s.editor.wrap };
      this.#wrapChoice = s?.editor.wrapChoice ?? this.#wrapChoice;
      project(p);
      if (s) {
        if (s.editor.keymap !== this.#keymap) this.setKeymap(s.editor.keymap);
        if (s.editor.fontSize !== this.#fontSize) this.setFontSize(s.editor.fontSize);
        if ((s.editor.fontFamily ?? '') !== this.#fontFamily) this.setFontFamily(s.editor.fontFamily ?? '');
        this.setReferencePreviews(s.editor.referencePreviews !== false);
        this.setTabReindents(s.editor.tabReindents !== false);
      }
    } catch {
      // no project yet, or no settings: the defaults stand
    }
    this.#wrapReady = true;
  }

  #render(): void {
    const els = this.#els;
    const e = this.#active === null ? undefined : this.#entries.get(this.#active);
    this.#renderTabs();
    if (!els) return;
    const ro = this.#roShown === null ? undefined : this.#readOnly.get(this.#roShown);
    if (this.#roEl) {
      this.#roEl.hidden = !ro;
      this.#roEl.textContent = ro ? `Read-only · ${ro.shown}` : '';
      this.#roEl.title = ro ? `${ro.shown}\nA file of the TeX installation, shown read-only: it is not part of the project and cannot be changed here.` : '';
    }
    if (this.#wrapBox) this.#wrapBox.hidden = !!ro;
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
      this.#stripOrder().map((file) => {
        const ro = this.#readOnly.get(file);
        if (ro) return { file, dirty: false, readOnly: { label: ro.name, title: `${ro.shown} (read-only)` } };
        const e = this.#entries.get(file)!;
        return { file, dirty: !(file === this.#active && live ? live.doc : e.state.doc).eq(e.saved) };
      }),
      this.#roShown ?? this.#active,
    );
    const id = this.#tabs.idOf(this.#roShown ?? this.#active);
    if (id) this.#panel?.setAttribute('aria-labelledby', id);
    else this.#panel?.removeAttribute('aria-labelledby');
  }

  #renderWrap(): void {
    const els = this.#els;
    if (!els || !this.#view || this.#view.state === this.#empty || this.#roShown !== null) return;
    const s = wrapStatus(this.#view.state);
    // the menu beside it says the mode; this says only that hard wrap is paused in this file
    // (a `.bib` file is never wrapped: its state says soft, the mode chosen may be hard)
    const paused = (s.mode !== 'soft' || (s.reason !== undefined && this.#mode !== 'soft')) && !s.active;
    els.wrap.textContent = paused ? 'paused' : '';
    els.wrap.title = s.reason ? `Hard wrap is paused in this file: ${s.reason}. Long lines are shown on several rows.` : '';
    els.wrap.dataset['mode'] = s.mode;
    els.wrap.dataset['column'] = String(s.column);
    els.wrap.dataset['active'] = String(s.active);
  }

  #probe(): EditorProbe {
    return {
      file: () => this.#active,
      readOnly: () => {
        const r = this.readOnlyShown();
        return r ? { key: r.key, shown: r.shown } : null;
      },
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
      wrap: () => (this.#view && this.#view.state !== this.#empty && this.#roShown === null ? wrapStatus(this.#view.state) : { mode: 'soft', column: 0, active: false }),
      setWrap: (mode) => this.setWrapMode(mode),
      line: () => (this.#view ? this.#view.state.doc.lineAt(this.#view.state.selection.main.head).number : 0),
      config: () => ({ fontSize: this.#fontSize, fontFamily: this.#fontFamily, keymap: this.#keymap, tabReindents: this.#tabReindents, referencePreviews: this.#referencePreviews }),
      wrapMark: () => {
        const at = this.#view && this.#view.state !== this.#empty ? this.#view.state.field(wrapMarkField, false) : null;
        return at === null || at === undefined ? null : this.#view!.state.doc.lineAt(at).number;
      },
      coords: async (pos) => {
        const v = this.#view;
        if (!v) return null;
        v.dispatch({ effects: EditorView.scrollIntoView(pos, { y: 'center' }) });
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        const a = v.coordsAtPos(pos, 1);
        const b = v.coordsAtPos(Math.min(pos + 1, v.state.doc.length), -1);
        if (!a) return null;
        return { x: b && b.top === a.top ? (a.left + b.right) / 2 : a.left + 2, y: (a.top + a.bottom) / 2 };
      },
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
      selection: () => {
        const r = this.#view?.state.selection.main;
        return { anchor: r?.anchor ?? 0, head: r?.head ?? 0 };
      },
      places: () => this.places(),
      lint: () => ({ current: this.#active !== null && this.#lintWatch.current(this.#active), timings: this.#lintWatch.timings.map((t) => ({ ms: t.ms, total: t.total })) }),
    };
  }
}

/** What a hover preview says under a picture: `Equation (2) · page 3`, `Figure 1 · page 2`, `page 4`. */
function captionOf(kind: string, number: string | undefined, page: string): string {
  const k = kind.replace(/\*$/, '');
  const word: Record<string, string> = { equation: 'Equation', align: 'Equation', gather: 'Equation', multline: 'Equation', AMS: 'Equation', figure: 'Figure', table: 'Table', subfigure: 'Figure', subtable: 'Table', part: 'Part', chapter: 'Chapter', section: 'Section', subsection: 'Section', subsubsection: 'Section', paragraph: 'Paragraph', Item: 'Item', item: 'Item', Hfootnote: 'Footnote', lstlisting: 'Listing', listing: 'Listing', algorithm: 'Algorithm' };
  const name = word[k] ?? (/^[a-z]+$/i.test(k) && k !== 'page' ? k[0]!.toUpperCase() + k.slice(1) : '');
  const equation = name === 'Equation';
  const what = number ? (name ? `${name} ${equation ? `(${number})` : number}` : number) : name;
  return what ? `${what} · page ${page}` : `page ${page}`;
}

/** A citation's entry in the bibliographies as text: who and when, the title, where it appeared. */
function entryOf(bibs: readonly PackedBib[], key: string): { head: string; title: string; detail: string } | null {
  for (const p of bibs) {
    let at = p.display.indexOf(`${key}\x01`);
    while (at >= 0) {
      // an entry's start: the key is the first field
      let lo = 0;
      let hi = p.count - 1;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (p.dStarts[mid]! <= at) lo = mid;
        else hi = mid - 1;
      }
      if (p.dStarts[lo] === at) {
        const row = rowOf(p, lo);
        const more = detailsOf(p, lo);
        const who = more.names || row.authors;
        return { head: [who, row.year ? `(${row.year})` : ''].filter(Boolean).join(' '), title: row.title, detail: [more.container, more.details].filter(Boolean).join(', ') };
      }
      at = p.display.indexOf(`${key}\x01`, at + 1);
    }
  }
  return null;
}
