/**
 * The picture windows (docs/22 §3; main/picture-window.ts, src/picture/): one TikZ picture of a
 * paper, typeset in the paper by a picture session of its own, beside its source.
 *
 * What crosses which boundary:
 * - A project window asks main to open a window for a picture its editor has linked (Edit →
 *   Edit Picture), naming the link, the file, its own session's slot and the picture's place, with
 *   the paper's preamble to read (its layers); main checks it and opens the window, or brings the
 *   picture's window forward.
 * - A picture window asks main for its port to the picture session (main makes it and tells the
 *   core which session is its parent and which file it may open), and sends Apply: its text and
 *   the base its edits were made against, the TikZ libraries it needs (from a fixed list), the
 *   layers' preamble lines (`\pgfdeclarelayer{…}`, `\pgfsetlayers{…}` of plain names, checked one
 *   by one) and, for a new picture, its figure; nothing else. Main hands them to the project
 *   window, whose editor makes the change; the answer comes back by nonce.
 * - Save as Figure File… sends a name, the text and the base: main checks the name and hands them
 *   to the project window, which writes `figures/<name>.tex` through its own project write path
 *   (inside the project, never over a file) and puts `\input{figures/<name>}` in the picture's place.
 * - The picture window talks to its session directly over the port (protocol picture.ts).
 */

import type { FileId } from '@texforge/protocol';
import type { NewColour, PreambleStyleIntent } from '@texforge/tikz';

import type { PictureCommand, PictureMenuState } from './picture-menu-api.ts';

export const PICTURE_PAGE = 'picture.html';

/** The longest text of a picture that crosses to main, in UTF-8 bytes (core's `PICTURE_TEXT_MAX`). */
export const PICTURE_TEXT_MAX = 1 << 20;

/** From a project window. */
export const PICTURE_INVOKE = {
  /** (PictureOpenRequest) → PictureOpened */
  open: 'picture:open',
} as const;
export const PICTURE_SEND = {
  /** (nonce, PictureApplyResult): the answer to an `picture-apply` event */
  applied: 'picture:applied',
  /** (link) bring the picture window of the editor's link forward (its gutter mark clicked) */
  focus: 'picture:focus',
} as const;

/** From a picture window. */
export const PICTURE_WINDOW_INVOKE = {
  /** () → PictureWindowState */
  state: 'picture-window:state',
  /** () → a port to the picture session arrives (the page listens for it first) */
  ready: 'picture-window:ready',
  /** (text, base, extra: PictureApplyExtra) → PictureApplyResult */
  apply: 'picture-window:apply',
  /** (name, text, base, libraries, preamble) → PictureApplyResult: Save as Figure File… */
  figure: 'picture-window:figure',
  /** (path as the picture writes it) → PictureDataRead: a pgfplots table's data file (docs/26 P5) */
  readData: 'picture-window:read-data',
} as const;
export const PICTURE_WINDOW_SEND = {
  /** (boolean) the window has edits not applied (Close asks) */
  pending: 'picture-window:pending',
  /** () close, the question answered (or nothing to ask) */
  close: 'picture-window:close',
  /** (PictureMenuState) what the window's own menu shows (picture-menu-api.ts) */
  menu: 'picture-window:menu',
} as const;

/** Main → a picture window. */
export const PICTURE_WINDOW_EVENT = {
  /** () Close was answered with Apply: apply, then close */
  applyAndClose: 'picture-window:apply-and-close',
  /** (command: PictureCommand, byKey: boolean) an item of the window's own menu, chosen or by its key (main/picture-menu.ts) */
  command: 'picture-window:command',
} as const;

/**
 * The picture window's keys, the keys of its own menu's items (main/picture-menu.ts): ⌘S, ⌘Return,
 * ⌘=, ⌘−, ⌘0, and ⌘Z, ⇧⌘Z (Undo and Redo in the source pane's history, wherever the focus is: a
 * drag on the canvas is undone so); ⌘D (Duplicate), ⌘G and ⇧⌘G (Group, Ungroup), ⌘] and ⌘[
 * (Forward, Backward), ⇧⌘] and ⇧⌘[ (to the Front, to the Back), which the page leaves to the source
 * pane when it has the focus; ⌘W (File → Close) main does itself. Main reads them before the page
 * (the window's menu takes its keys first, wherever the focus is in it).
 */
export type PictureKey = 'apply' | 'apply-close' | 'zoom-in' | 'zoom-out' | 'zoom-fit' | 'undo' | 'redo' | 'duplicate' | 'group' | 'ungroup' | 'forward' | 'backward' | 'front' | 'back';

export const PICTURE_KEYS: readonly PictureKey[] = ['apply', 'apply-close', 'zoom-in', 'zoom-out', 'zoom-fit', 'undo', 'redo', 'duplicate', 'group', 'ungroup', 'forward', 'backward', 'front', 'back'];

/** A key in a picture window that is the window's, not the menu's (Ctrl in place of ⌘ off the Mac). */
export function pictureKey(i: { type: string; key: string; meta: boolean; control: boolean; alt: boolean; shift: boolean; code?: string }, mac: boolean): PictureKey | 'close' | null {
  if (i.type !== 'keyDown' || i.alt || !(mac ? i.meta && !i.control : i.control && !i.meta)) return null;
  const k = i.key.toLowerCase();
  if (k === 's' && !i.shift) return 'apply';
  if (k === 'enter') return 'apply-close';
  if (k === 'w' && !i.shift) return 'close';
  if (k === '=' || k === '+') return 'zoom-in';
  if (k === '-' && !i.shift) return 'zoom-out';
  if (k === '0' && !i.shift) return 'zoom-fit';
  if (k === 'z') return i.shift ? 'redo' : 'undo';
  if (k === 'y' && !mac && !i.shift) return 'redo';
  if (k === 'd' && !i.shift) return 'duplicate';
  if (k === 'g') return i.shift ? 'ungroup' : 'group';
  if (k === ']' || k === '}' || i.code === 'BracketRight') return i.shift ? 'front' : 'forward';
  if (k === '[' || k === '{' || i.code === 'BracketLeft') return i.shift ? 'back' : 'backward';
  return null;
}

/** Insert → Commutative Diagram…'s templates (docs/24 §5; their texts are the picture window's, `diagram-templates.ts`): only a name crosses. */
export const DIAGRAM_TEMPLATES = ['square', 'triangle', 'pullback', 'exact-sequence', 'two-cell'] as const;
export type DiagramTemplate = (typeof DIAGRAM_TEMPLATES)[number];
export const isDiagramTemplate = (x: unknown): x is DiagramTemplate => typeof x === 'string' && (DIAGRAM_TEMPLATES as readonly string[]).includes(x);

/** A project window's request for a picture window (its editor's `pictureAtCursor`). */
export interface PictureOpenRequest {
  /** The editor's link. */
  link: number;
  file: FileId;
  /** The project window's session the picture's paper is typeset in (its shown document's). */
  slot: number;
  /** The version of `file` that session has, and the picture's range there, in bytes. */
  version: number;
  from: number;
  to: number;
  /** The picture's text, shown while the session starts ('' with `from` = `to`: a new picture's place, Insert → Picture…). */
  text: string;
  line: number;
  label: string | null;
  /**
   * The paper's preamble, to read (its layers, packages/tikz `layersOf`): the main file's text up to
   * `\begin{document}` (`paperPreamble`), '' without a main file.
   */
  preamble: string;
  /** A new diagram's template (Insert → Commutative Diagram…), only for a new picture's place; else absent. */
  template?: DiagramTemplate;
  /** A new picture from Insert → Plot… (an empty range only): the window starts with an axis and its gallery. */
  plot?: boolean;
}

export type PictureOpened = 'opened' | 'shown' | 'refused';

/** What a picture window is told about its picture. */
export interface PictureWindowState {
  file: FileId;
  line: number;
  label: string | null;
  text: string;
  version: number;
  from: number;
  to: number;
  mac: boolean;
  /** A new picture (Insert → Picture…): its place is empty until its first Apply. */
  fresh: boolean;
  /** The paper's preamble when the window was opened (PictureOpenRequest's). */
  preamble: string;
  /** A new diagram's template (PictureOpenRequest's), the working copy it starts with; null for any other picture. */
  template: DiagramTemplate | null;
  /** A new plot (Insert → Plot…): the window starts with an axis and shows its gallery. */
  plot: boolean;
}

export type PictureApplyResult = { ok: true } | { ok: false; reason: string };

/** A data file read for a picture window (`readData`): `text` null when there is no such file yet (a new one may be made). */
export type PictureDataRead = { ok: true; path: FileId; text: string | null; open: boolean } | { ok: false; reason: string };

/**
 * A data file an Apply changes or makes (docs/26 P5, P4): its project path, the text the window's
 * edits were made against (null: a new file, written at Apply), and its text now.
 */
export interface PictureDataFile {
  path: FileId;
  base: string | null;
  text: string;
}

/** The most data files one Apply changes. */
export const DATA_FILES_MAX = 8;

/** A data file's path as the editor writes one: a project path ending in a data extension. */
export function isDataPath(x: unknown): x is FileId {
  return isProjectPath(x) && /\.(?:csv|tsv|dat|txt|tab|data)$/i.test(x);
}

/** An Apply's data files, checked: each a data path, its texts data text (a base may be empty), no path twice; null to refuse them all. */
export function checkDataFiles(x: unknown): PictureDataFile[] | null {
  if (x === undefined || x === null) return [];
  if (!Array.isArray(x) || x.length > DATA_FILES_MAX) return null;
  const out: PictureDataFile[] = [];
  for (const f of x as unknown[]) {
    if (typeof f !== 'object' || f === null) return null;
    const r = f as Record<string, unknown>;
    if (!isDataPath(r.path) || !isDataText(r.text) || out.some((o) => o.path === r.path)) return null;
    if (r.base !== null && !(r.base === '' || isDataText(r.base))) return null;
    out.push({ path: r.path, base: r.base as string | null, text: r.text });
  }
  return out;
}

/** A project window's answer to a data file's read, checked (main passes on nothing else). */
export function checkDataRead(raw: unknown): PictureDataRead {
  const r = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>;
  if (r.ok === true && isDataPath(r.path) && (r.text === null || r.text === '' || isDataText(r.text)) && typeof r.open === 'boolean') return { ok: true, path: r.path, text: r.text as string | null, open: r.open };
  return { ok: false, reason: typeof r.reason === 'string' ? r.reason.slice(0, 300) : 'The data file could not be read.' };
}

/** A new picture's figure (Insert → Picture…). */
export interface PictureWrap {
  figure: boolean;
  caption: string;
  /** Without `fig:`. */
  label: string;
}

/**
 * What goes with an Apply besides the text: the TikZ libraries the picture needs, the layers'
 * preamble lines (packages/tikz `declareLayer`'s), a new picture's figure; the named styles'
 * intents and new colours for the preamble (packages/tikz preamble-edits.ts, checked by main with
 * `checkPreambleExtra`).
 */
export interface PictureApplyExtra {
  libraries: string[];
  preamble: string[];
  wrap: PictureWrap | null;
  styles?: PreambleStyleIntent[];
  colours?: NewColour[];
  /** Data files changed or made with the picture (docs/26 P5, P4), in the same Apply. */
  files?: PictureDataFile[];
}

/** The TikZ libraries an Apply may add (packages/tikz `TIKZ_LIBRARIES`, the same list; checked again where they are written). */
export const PICTURE_LIBRARIES: readonly string[] = ['arrows.meta', 'positioning', 'shapes.geometric', 'shapes.misc', 'patterns', 'calc', 'decorations.pathmorphing', 'decorations.pathreplacing'];

/** A list of libraries that may cross: names of `PICTURE_LIBRARIES`, each once. */
export function checkLibraries(x: unknown): string[] | null {
  if (x === undefined || x === null) return [];
  if (!Array.isArray(x) || x.length > PICTURE_LIBRARIES.length || !x.every((l) => typeof l === 'string' && PICTURE_LIBRARIES.includes(l))) return null;
  return [...new Set(x as string[])];
}

/** The most preamble lines an Apply may add. */
export const PREAMBLE_LINES_MAX = 8;
/** A layer's name in a preamble line, trimmed (packages/tikz `LAYER_NAME`, the same pattern). */
const LAYER_NAME = /^[A-Za-z][A-Za-z0-9 _-]{0,39}$/;

/** pgfplots libraries a preamble line may load (packages/tikz `PGFPLOTS_LIBRARIES`, the same list). */
export const PGFPLOTS_LIBRARIES: readonly string[] = ['groupplots', 'statistics', 'fillbetween', 'colorbrewer', 'dateplot', 'polar', 'ternary', 'smithchart', 'units'];

/** One preamble line, checked: exactly `\pgfdeclarelayer{NAME}` or `\pgfsetlayers{NAME,…}` naming main (at most 32), in canonical form; else null. */
function preambleLine(x: unknown): string | null {
  if (typeof x !== 'string') return null;
  // pgfplots (Insert → Plot…; packages/tikz `pgfplotsPreambleLine`): these exact lines, a library from the list
  if (x === '\\usepackage{pgfplots}' || x === '\\pgfplotsset{compat=1.18}') return x;
  const lib = /^\\usepgfplotslibrary\{([a-z]+)\}$/.exec(x);
  if (lib) return PGFPLOTS_LIBRARIES.includes(lib[1]!) ? x : null;
  const d = /^\\pgfdeclarelayer\{([^{}]*)\}$/.exec(x);
  if (d) {
    const n = d[1]!.trim();
    return LAYER_NAME.test(n) ? `\\pgfdeclarelayer{${n}}` : null;
  }
  const s = /^\\pgfsetlayers\{([^{}]*)\}$/.exec(x);
  if (!s) return null;
  const names = s[1]!.split(',').map((n) => n.trim());
  if (names.length > 32 || !names.every((n) => LAYER_NAME.test(n)) || !names.includes('main')) return null;
  return `\\pgfsetlayers{${names.join(',')}}`;
}

/**
 * The layers' preamble lines that may cross: at most `PREAMBLE_LINES_MAX`, each one of
 * `preambleLine`'s forms (anything else refuses them all); none when absent.
 */
export function checkPreambleLines(x: unknown): string[] | null {
  if (x === undefined || x === null) return [];
  if (!Array.isArray(x) || x.length > PREAMBLE_LINES_MAX) return null;
  const out: string[] = [];
  for (const l of x) {
    const line = preambleLine(l);
    if (line === null) return null;
    if (!out.includes(line)) out.push(line);
  }
  return out;
}

/**
 * An Apply's extra, checked: libraries from the list; the layers' preamble lines
 * (`checkPreambleLines`); a caption of one paragraph without braces that do not pair, a label of
 * plain characters.
 */
export function checkApplyExtra(x: unknown): PictureApplyExtra | null {
  if (x === undefined || x === null) return { libraries: [], preamble: [], wrap: null };
  if (typeof x !== 'object') return null;
  const r = x as Record<string, unknown>;
  const libraries = checkLibraries(r.libraries);
  if (!libraries) return null;
  const preamble = checkPreambleLines(r.preamble);
  if (!preamble) return null;
  const files = checkDataFiles(r.files);
  if (!files) return null;
  const more = files.length > 0 ? { files } : {};
  if (r.wrap === undefined || r.wrap === null) return { libraries, preamble, wrap: null, ...more };
  const w = r.wrap as Record<string, unknown>;
  if (typeof w !== 'object' || typeof w.figure !== 'boolean' || typeof w.caption !== 'string' || typeof w.label !== 'string') return null;
  if (w.caption.length > 500 || /[\0\n\r]/.test(w.caption) || !balanced(w.caption)) return null;
  if (!/^[A-Za-z0-9:_.-]{0,80}$/.test(w.label)) return null;
  return { libraries, preamble, wrap: { figure: w.figure, caption: w.caption, label: w.label }, ...more };
}

/** Braces that pair, outside control symbols; a backslash at the end (which would escape what follows the caption) refuses it (security review #12). */
const balanced = (s: string): boolean => {
  let depth = 0;
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '\\') {
      if (i === s.length - 1) return false;
      i++;
    } else if (s[i] === '{') depth++;
    else if (s[i] === '}' && --depth < 0) return false;
  }
  return depth === 0;
};

/** A figure file's name as Save as Figure File… takes one: letters, digits, `-`, `_`, `.`, no leading dot; `.tex` left off. */
export function checkFigureName(x: unknown): string | null {
  if (typeof x !== 'string') return null;
  const name = x.trim().replace(/\.tex$/i, '');
  return /^[A-Za-z0-9_-][A-Za-z0-9_.-]{0,79}$/.test(name) && !name.includes('..') ? name : null;
}

/** The most a data file a picture window writes or changes holds (UTF-16 units). */
export const DATA_TEXT_MAX = 4 << 20;

/** The most a data file a picture window reads to edit holds (a longer one is typeset, not edited: docs/26 P5). */
export const DATA_EDIT_MAX = 1 << 20;

/**
 * A pgfplots table's file name as the picture writes it (`\addplot table {data/a.csv}`), as a project
 * path: TeX opens it from the project folder. Why not, when it is outside the project (an absolute
 * path, `~`, `..`) or not a data file the editor edits.
 */
export function dataPathOf(written: string): { path: FileId } | { why: string } {
  let p = written.trim();
  while (p.startsWith('./')) p = p.slice(2);
  if (p.startsWith('/') || p.startsWith('~') || /^[A-Za-z]:/.test(p) || p.includes('\\') || p.split('/').some((s) => s === '..')) return { why: 'outside the project: typeset, not edited here' };
  if (!isDataPath(p)) return { why: 'not a data file the editor edits (.csv, .tsv, .dat, .txt, .tab, .data)' };
  return { path: p };
}

/** A data file's text as a picture window writes one: text without NUL, at most `DATA_TEXT_MAX`. */
export function isDataText(x: unknown): x is string {
  return typeof x === 'string' && x.length > 0 && x.length <= DATA_TEXT_MAX && !x.includes('\0');
}

/** A data file's name: a figure file's rules (`checkFigureName`), `.csv` left off. */
export function checkDataName(x: unknown): string | null {
  return typeof x === 'string' ? checkFigureName(x.trim().replace(/\.csv$/i, '')) : null;
}

/** `window.picture` in a picture window (preload/picture-preload.ts). */
export interface PictureWindowApi {
  state(): Promise<PictureWindowState>;
  ready(): Promise<void>;
  apply(text: string, base: string, extra?: PictureApplyExtra): Promise<PictureApplyResult>;
  /**
   * Save as Figure File…: `figures/<name>.tex` written with `text`, the picture replaced by
   * `\input{figures/<name>}`; the libraries and the layers' preamble lines added as Apply adds them.
   */
  saveFigure(name: string, text: string, base: string, libraries: string[], preamble?: string[], more?: { styles: PreambleStyleIntent[]; colours: NewColour[] }): Promise<PictureApplyResult>;
  /**
   * A data file a plot reads (`\addplot table {data.csv}`, the path as written, opened from the
   * project folder): its project path and text (the editor's if it is open), or why not.
   */
  readData(path: string): Promise<PictureDataRead>;
  pending(pending: boolean): void;
  close(): void;
  onApplyAndClose(listener: () => void): void;
  /** What the window's own menu shows (main builds it; picture-menu-api.ts). */
  menuState(state: PictureMenuState): void;
  /** The window's menu items, chosen, or by their keys (`byKey`). */
  onCommand(listener: (command: PictureCommand, byKey: boolean) => void): void;
}

const utf8 = new TextEncoder();
const whole = (x: unknown, min = 0): x is number => typeof x === 'number' && Number.isSafeInteger(x) && x >= min;

/** A project path as the session protocol has them: '/' separators, no '..', not absolute. */
export function isProjectPath(x: unknown): x is FileId {
  if (typeof x !== 'string' || x.length === 0 || x.length > 4096 || x.startsWith('/') || x.includes('\\') || x.includes('\0')) return false;
  return x.split('/').every((s) => s !== '' && s !== '.' && s !== '..');
}

/** A picture's text that may cross: a string of at most `PICTURE_TEXT_MAX` UTF-8 bytes, no NUL. */
export function isPictureText(x: unknown): x is string {
  if (typeof x !== 'string' || x.includes('\0')) return false;
  return x.length <= PICTURE_TEXT_MAX / 3 || (x.length <= PICTURE_TEXT_MAX && utf8.encode(x).length <= PICTURE_TEXT_MAX);
}

/** A project window's request, checked field by field; null when it does not pass. */
export function checkOpenRequest(x: unknown): PictureOpenRequest | null {
  if (typeof x !== 'object' || x === null) return null;
  const r = x as Record<string, unknown>;
  if (!whole(r.link, 1) || !isProjectPath(r.file) || !whole(r.slot) || r.slot > 64 || !whole(r.version) || !whole(r.from) || !whole(r.to) || r.to < r.from) return null;
  if (!isPictureText(r.text) || !whole(r.line, 1)) return null;
  // an empty range is a new picture's place, with no text
  if (r.to === r.from && r.text !== '') return null;
  if (r.label !== null && (typeof r.label !== 'string' || r.label.length > 200)) return null;
  if (!isPictureText(r.preamble)) return null;
  // a template only for a new picture's place, and only by a name of the list; a new plot likewise only for a new place
  if (r.template !== undefined && (!isDiagramTemplate(r.template) || r.to !== r.from)) return null;
  if (r.plot !== undefined && (typeof r.plot !== 'boolean' || (r.plot && r.to !== r.from))) return null;
  if (r.template !== undefined && r.plot) return null;
  return { link: r.link, file: r.file, slot: r.slot, version: r.version, from: r.from, to: r.to, text: r.text, line: r.line, label: r.label, preamble: r.preamble, ...(r.template !== undefined ? { template: r.template } : {}), ...(r.plot ? { plot: true } : {}) };
}

/**
 * A main file's preamble as a project window sends it (PictureOpenRequest's `preamble`): its text up
 * to `\begin{document}`, or all of it without one, cut to what passes `isPictureText`.
 */
export function paperPreamble(text: string): string {
  const end = text.search(/\\begin\s*\{document\}/);
  const pre = (end >= 0 ? text.slice(0, end) : text).replace(/\0/g, '');
  return pre.length <= PICTURE_TEXT_MAX / 3 ? pre : pre.slice(0, Math.floor(PICTURE_TEXT_MAX / 3));
}

/** The window's title: the picture's label, else its line, and its file. */
export function pictureTitle(s: { file: FileId; line: number; label: string | null }): string {
  return `Picture: ${s.label ?? `line ${s.line}`} — ${s.file}`;
}
