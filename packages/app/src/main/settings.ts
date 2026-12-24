/**
 * User settings: JSON in the platform's configuration directory (Electron's `userData`:
 * `~/Library/Application Support/TeXforge`, `%APPDATA%\TeXforge`, `~/.config/TeXforge`).
 * Editor preferences, interface state, tree choice, recent projects, window state, and
 * per-project trust. Trust lives here and never in the project's own `.texforge.toml`: a cloned
 * repository must not be able to grant itself the right to run programs (docs/10 §6).
 */

import { watch, type FSWatcher } from 'node:fs';
import { mkdir, readFile, rename } from 'node:fs/promises';
import path from 'node:path';

import type { FileId } from '@texforge/protocol';
import { DEFAULT_KEY_PATTERN, keyPatternProblem } from '@texforge/editor/bibfile';
import { parseWarningList } from '@texforge/editor/lint';
import type { AiBackendId, AiToolsChoice } from '../shared/ai-api.ts';
import { AI_EFFORTS, type AiEffort } from '../shared/ai-effort.ts';
import { readFavorites, type AiFavorite } from '../shared/ai-favorites.ts';
import { AI_BAR_WIDTH, SIDEBAR_WIDTH, type AiSettings, type BibSettings, type DeepPartial, type RendererSettings, type SidebarTab, type ThemeChoice } from '../shared/api.ts';
import { CITE_CHOICES } from '../shared/bib-panel-api.ts';
import type { ThemeKind } from '../shared/color-theme.ts';
import { DEFAULT_NOTE_COMMANDS, DEFAULT_NOTE_TAGS } from '../shared/notes.ts';
import { DEFAULT_PLACES, FRONT_PLACES, PANELS, PLACES, ROWS_SHARE } from '../shared/panels.ts';
import { checkAddress, placeOf } from './ai/address.ts';
import { knownRows } from './ai/claude-models.ts';
import { readOmlx } from './ai/omlx.ts';
import { atomicWrite } from './files.ts';

/**
 * Rights once kept in the user settings; none is now. Running programs is kept by main's grant
 * store (programs.ts), reading files outside the project by outside.ts, path by path. Older
 * `shellEscapeFull` and `absolutePaths` entries are dropped when read, so the user is asked again.
 */
export interface ProjectTrust {
  /** ISO date of the last grant. */
  grantedAt?: string;
}

/**
 * `bib.treatLinkedAsProject` (off by default; linked-bib.ts, docs/11 §3): a `.bib` file in the project
 * that is a symbolic link to a `.bib` file outside it counts as one of the project's own for the
 * .bib tools, whose writes then reach its target. A user setting only, read by main: a project
 * cannot set it, a document window's settings patch cannot (`mergeRenderer` leaves it out), and
 * it is not sent to the windows (`rendererView`).
 */
export interface UserBibSettings extends BibSettings {
  treatLinkedAsProject?: boolean;
}

export interface UserSettings extends Omit<RendererSettings, 'ai'> {
  version: 1;
  /**
   * The AI side bar (docs/27-ai-side-bar.md). A window's settings patch can change `backend`,
   * `model`, `claudeModel`, `claudeEffort` and `favorites` only: `omlx`, `address` and
   * `claudePath`, which say where the text goes and which program runs, change in the Settings
   * window or in the file (`mergeRenderer` leaves them out). The windows are given `where` in
   * their place (`rendererView`). No key is here: main keeps them (main/ai/key-store.ts), and
   * oMLX keeps its own (main/ai/omlx.ts).
   */
  ai: { backend: AiBackendId; omlx: boolean; address: string; model: string; claudeModel: string; claudeEffort: AiEffort | ''; claudePath: string; favorites: AiFavorite[]; tools: AiToolsChoice };
  /**
   * The windows' `ui`, with one setting that only main reads: `colorTheme`, the ID of the VS Code
   * colour theme in use (main/themes/), '' for none. While that theme is installed, its light or
   * dark stands for `theme` (`appearanceOf`). A window's settings patch cannot set it
   * (`mergeRenderer` leaves it out), and it is not sent to the windows (`rendererView`).
   */
  ui: RendererSettings['ui'] & { colorTheme: string };
  tree: { choice: 'auto' | 'texlive' | 'builtin' };
  window: { width: number; height: number; x?: number; y?: number; maximized: boolean };
  /** Project roots, most recent first. */
  recentProjects: string[];
  /**
   * Files outside a project's folder (docs/03 "Files outside the project"; the owner's decision
   * of 2026-12-13). `allow` (the default): a document reads any file by its full path or through a
   * symbolic link, as TeX does at the command line, and the app reads and saves files through
   * links in the project. `ask`: a project reads outside its folder only what the user allowed it,
   * path by path (outside.ts), and links that lead out are not followed. A user setting only:
   * nothing in a project can change it, and the renderer cannot either.
   */
  outsideFiles: 'allow' | 'ask';
  /** The `.bib` settings, with one that only main reads (`UserBibSettings`). */
  bib?: UserBibSettings;
  /**
   * TikZ's figures (`\tikzexternalize`, docs/19 §7): saved into the project folder beside the
   * document, as pdflatex would (true, the default), or kept in TeXforge's memory only. Either way
   * TeXforge makes them itself and never replaces a file it did not make. A user setting only: a
   * project cannot change it.
   */
  tikzFigures: boolean;
  /**
   * Saved typesetting (docs/06 §7, the core's persist/): each document's typesetting is kept in
   * the data folder when TeXforge is idle and when the document closes, and read back when it opens
   * again, so that its pages are live at once. `sizeLimitMB`: the room all documents' together may
   * take; the least recently used go first. Never in a project; only you can set it.
   */
  savedTypesetting: { enabled: boolean; sizeLimitMB: number };
  /**
   * Whether TeXforge asks GitHub, a little after it starts and then at most once a day, for its
   * latest release, and shows a notice when a newer one is out (main/updates.ts). Help → Check for
   * Updates… (the TeXforge menu on macOS) asks whatever this says.
   */
  checkForUpdates: boolean;
  /**
   * AI assistants (docs/23-mcp.md): `mcp` (on by default) lets them use TeXforge's MCP server at
   * all; off, the server offers no tools and opens no project, a server already running refuses
   * every call (mcp/enabled.ts), and the window does not listen, whatever `connect` says
   * (`assistantConnects`). `connect` (off by default) lets the MCP server connect to the window of
   * a project (§8, main/assistant/), through a socket only this account can reach, after the
   * project's own question; `reviewEdits` shows each edit as a suggestion to accept or reject
   * instead of making it at once. A user setting only: nothing in a project can change it, and
   * the renderer cannot either (not in `rendererView`).
   */
  assistant: { mcp: boolean; connect: boolean; reviewEdits: boolean };
  /** By project root (symbolic links resolved). */
  trust: Record<string, ProjectTrust>;
  /**
   * The main file the user chose when a project had several candidates, by project root: asked
   * once, then remembered (docs/01 §4). `.texforge.toml` and `% !TeX root` still come first.
   */
  projectMain: Record<string, FileId>;
  /** The symbol palette window (main/palette.ts): where it was, its tab, the symbols used last. */
  palette?: { x?: number; y?: number; width?: number; height?: number; tab?: string; recent?: string[] };
  /** The bibliography panel window (main/bib-panel.ts): where it was, the citation command chosen last. */
  bibPanel?: { x?: number; y?: number; width?: number; height?: number; command?: string };
}

export const SETTINGS_FILE = 'settings.json';
/** A colour theme's ID, characters at most: lower case, made of a-z 0-9 . _ - and /. */
export const COLOR_THEME_ID_MAX = 200;
/** Saved typesetting's room, MB: 2 GB by default. */
export const SAVED_TYPESETTING_MB = { min: 256, max: 102_400, default: 2048 } as const;
const MAX_RECENT = 12;
/** The Notes panel's lists of tags and of commands, characters at most. */
export const NOTE_LIST_MAX = 500;

export function defaultUserSettings(): UserSettings {
  return {
    version: 1,
    editor: {
      fontSize: 13, fontFamily: '', keymap: 'default', autosave: 'delay', autosaveDelayMs: 1000, wrap: { mode: 'fill', column: 80, keepBreaks: true, braceIndent: true, itemIndent: 'hanging' }, wrapToWindow: false, scaleText: false,
      // spelling: the system's checker on a Mac; elsewhere off until turned on (it downloads dictionaries)
      spellcheck: process.platform === 'darwin', typewriter: false,
      // the pointer on a \ref or a \cite shows its target, cut from the preview's page (before
      // tabReindents: the Settings window lists the settings in this order, Tab last in Editor)
      referencePreviews: true,
      // cells pasted from a spreadsheet become a booktabs table (Edit → Paste and Match Style pastes text)
      pasteTables: true,
      // text pasted from Word, Google Docs, Pages or a web page becomes LaTeX (Edit → Paste and Match Style pastes text)
      pasteRichText: true,
      // Tab re-indents the line to hard wrap's indentation, as AUCTeX's does
      tabReindents: true,
    },
    // gitMarks: the marks in the editor's gutter for lines changed since the last commit (View ▸ Show
    // Changes from Git). Listed here so that settings.json shows it and it can be turned off there.
    // panelPlaces and what follows it: where the side bars' panels are (shared/panels.ts).
    ui: {
      sidebar: true, sidebarTab: 'files', split: 0.5, sidebarWidth: SIDEBAR_WIDTH.default, aiBar: false, aiBarWidth: AI_BAR_WIDTH.default,
      rightSidebar: true, panelPlaces: { ...DEFAULT_PLACES }, frontPanels: {}, aiInFront: true, sidebarSplit: ROWS_SHARE.default, rightSidebarSplit: ROWS_SHARE.default,
      swapped: false, previewTheme: 'paper', theme: 'system', colorTheme: '', toolbar: true, gitMarks: true,
    },
    keys: {},
    // snippets.enabled: off until the user turns it on (Settings → Snippets and Scripts): text that
    // changes as it is typed surprises someone who does not know snippets
    snippets: { enabled: false, autoExpand: true, builtin: true, project: true },
    // the Notes panel: comments that begin with one of the tags, and these commands (shared/notes.ts)
    notes: { tags: DEFAULT_NOTE_TAGS.join(', '), commands: DEFAULT_NOTE_COMMANDS.join(', ') },
    // .bib files: mistakes marked as they are typed, with hints (capitals in titles, one-hyphen page
    // ranges); Tidy's field order (empty: the file's own); pasted entries laid out; the patterns
    // of new citation keys (bibfile makeKey; Google Scholar's form unless set); a link in the
    // project to a .bib file outside it left to the link rule (treatLinkedAsProject, main only)
    bib: { checks: true, hints: true, fieldOrder: '', layOutPastes: true, keyPattern: DEFAULT_KEY_PATTERN, keyPatternTwoAuthors: '', keyPatternManyAuthors: '', treatLinkedAsProject: false },
    // the lint: ChkTeX's warnings as hints, on (shared/api.ts LintSettings says why); its warnings as ChkTeX and the project's .chktexrc have them
    lint: { chktex: true, warnings: '' },
    // the AI side bar: no server is set up until the user names one or turns oMLX on
    ai: { backend: 'openai', omlx: false, address: '', model: '', claudeModel: '', claudeEffort: '', claudePath: '', favorites: [], tools: 'own' },
    tree: { choice: 'auto' },
    window: { width: 1280, height: 820, maximized: false },
    recentProjects: [],
    outsideFiles: 'allow',
    tikzFigures: true,
    savedTypesetting: { enabled: true, sizeLimitMB: SAVED_TYPESETTING_MB.default },
    checkForUpdates: true,
    assistant: { mcp: true, connect: false, reviewEdits: false },
    trust: {},
    projectMain: {},
  };
}

// ---------------------------------------------------------------- validation

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const oneOf = <T extends string>(v: unknown, values: readonly T[]): v is T => typeof v === 'string' && (values as readonly string[]).includes(v);
const num = (v: unknown, lo: number, hi: number): v is number => typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi;

const SIDEBAR_TABS: readonly SidebarTab[] = ['files', 'outline', 'problems', 'search', 'notes'];
const AI_BACKENDS: readonly AiBackendId[] = ['openai', 'claude-code'];

/** The windows' part as the settings hold it: `ai` without what rendererView() works out. */
type Held = Omit<RendererSettings, 'ai'> & { ai: Pick<AiSettings, 'backend' | 'model' | 'claudeModel' | 'claudeEffort' | 'favorites'> };

/**
 * Where the side bars' panels are (shared/panels.ts). `panelPlaces` and `frontPanels` are read
 * entry by entry, so that a patch may change one place and a wrong one is named; an object in
 * `dst` is replaced, not changed, as it may be a window's view of the settings.
 */
function mergePanels(dst: Held, u: Obj, problems: string[]): void {
  if (u.rightSidebar !== undefined) typeof u.rightSidebar === 'boolean' ? (dst.ui.rightSidebar = u.rightSidebar) : problems.push('ui.rightSidebar');
  const places = u.panelPlaces;
  if (places !== undefined && !isObj(places)) problems.push('ui.panelPlaces');
  if (isObj(places)) {
    for (const panel of PANELS) {
      const v = places[panel];
      if (v === undefined) continue;
      oneOf(v, PLACES) ? (dst.ui.panelPlaces = { ...dst.ui.panelPlaces, [panel]: v }) : problems.push(`ui.panelPlaces.${panel}`);
    }
  }
  const front = u.frontPanels;
  if (front !== undefined && !isObj(front)) problems.push('ui.frontPanels');
  if (isObj(front)) {
    for (const place of FRONT_PLACES) {
      const v = front[place];
      if (v === undefined) continue;
      oneOf(v, SIDEBAR_TABS) ? (dst.ui.frontPanels = { ...dst.ui.frontPanels, [place]: v }) : problems.push(`ui.frontPanels.${place}`);
    }
  }
  if (u.aiInFront !== undefined) typeof u.aiInFront === 'boolean' ? (dst.ui.aiInFront = u.aiInFront) : problems.push('ui.aiInFront');
  for (const key of ['sidebarSplit', 'rightSidebarSplit'] as const) {
    const v = u[key];
    if (v !== undefined) num(v, ROWS_SHARE.min, ROWS_SHARE.max) ? (dst.ui[key] = v) : problems.push(`ui.${key}`);
  }
}

/** Copy the valid fields of `src` onto `dst` (renderer-visible part). */
function mergeRenderer(dst: Held, src: unknown, problems: string[]): void {
  if (!isObj(src)) return;
  const e = src.editor;
  if (isObj(e)) {
    if (e.fontSize !== undefined) num(e.fontSize, 6, 72) ? (dst.editor.fontSize = e.fontSize) : problems.push('editor.fontSize');
    if (e.fontFamily !== undefined) fontFamily(e.fontFamily) ? (dst.editor.fontFamily = e.fontFamily.trim()) : problems.push('editor.fontFamily');
    if (e.keymap !== undefined) oneOf(e.keymap, ['default', 'emacs', 'vim'] as const) ? (dst.editor.keymap = e.keymap) : problems.push('editor.keymap');
    if (e.autosave !== undefined) {
      // Before the beta the setting was a boolean: true meant "after a delay".
      if (typeof e.autosave === 'boolean') dst.editor.autosave = e.autosave ? 'delay' : 'off';
      else oneOf(e.autosave, ['off', 'delay', 'focus'] as const) ? (dst.editor.autosave = e.autosave) : problems.push('editor.autosave');
    }
    if (e.autosaveDelayMs !== undefined) num(e.autosaveDelayMs, 100, 600_000) ? (dst.editor.autosaveDelayMs = Math.round(e.autosaveDelayMs)) : problems.push('editor.autosaveDelayMs');
    const w = e.wrap;
    if (w !== undefined && !isObj(w)) problems.push('editor.wrap');
    if (isObj(w)) {
      // "off", soft wrap's name before 0.7.2, is read as soft (the file is not rewritten for it)
      if (w.mode === 'off') dst.editor.wrap = { ...dst.editor.wrap, mode: 'soft' };
      else if (w.mode !== undefined) oneOf(w.mode, ['fill', 'sentence', 'soft'] as const) ? (dst.editor.wrap = { ...dst.editor.wrap, mode: w.mode }) : problems.push('editor.wrap.mode');
      if (w.column !== undefined) num(w.column, 10, 1000) && Number.isInteger(w.column) ? (dst.editor.wrap = { ...dst.editor.wrap, column: w.column }) : problems.push('editor.wrap.column');
      if (w.keepBreaks !== undefined) typeof w.keepBreaks === 'boolean' ? (dst.editor.wrap = { ...dst.editor.wrap, keepBreaks: w.keepBreaks }) : problems.push('editor.wrap.keepBreaks');
      if (w.braceIndent !== undefined) typeof w.braceIndent === 'boolean' ? (dst.editor.wrap = { ...dst.editor.wrap, braceIndent: w.braceIndent }) : problems.push('editor.wrap.braceIndent');
      if (w.itemIndent !== undefined) oneOf(w.itemIndent, ['nested', 'hanging'] as const) ? (dst.editor.wrap = { ...dst.editor.wrap, itemIndent: w.itemIndent }) : problems.push('editor.wrap.itemIndent');
    }
    if (e.spellcheck !== undefined) typeof e.spellcheck === 'boolean' ? (dst.editor.spellcheck = e.spellcheck) : problems.push('editor.spellcheck');
    if (e.typewriter !== undefined) typeof e.typewriter === 'boolean' ? (dst.editor.typewriter = e.typewriter) : problems.push('editor.typewriter');
    if (e.wrapToWindow !== undefined) typeof e.wrapToWindow === 'boolean' ? (dst.editor.wrapToWindow = e.wrapToWindow) : problems.push('editor.wrapToWindow');
    if (e.scaleText !== undefined) typeof e.scaleText === 'boolean' ? (dst.editor.scaleText = e.scaleText) : problems.push('editor.scaleText');
    // editor.softWrap, a switch before 0.7.2 (wrapping is now one choice, editor.wrap.mode): ignored
    if (e.wrapChoice !== undefined) oneOf(e.wrapChoice, ['hard', 'soft', 'set'] as const) ? (dst.editor.wrapChoice = e.wrapChoice) : problems.push('editor.wrapChoice');
    if (e.referencePreviews !== undefined) typeof e.referencePreviews === 'boolean' ? (dst.editor.referencePreviews = e.referencePreviews) : problems.push('editor.referencePreviews');
    if (e.pasteTables !== undefined) typeof e.pasteTables === 'boolean' ? (dst.editor.pasteTables = e.pasteTables) : problems.push('editor.pasteTables');
    if (e.pasteRichText !== undefined) typeof e.pasteRichText === 'boolean' ? (dst.editor.pasteRichText = e.pasteRichText) : problems.push('editor.pasteRichText');
    if (e.tabReindents !== undefined) typeof e.tabReindents === 'boolean' ? (dst.editor.tabReindents = e.tabReindents) : problems.push('editor.tabReindents');
  }
  const u = src.ui;
  if (isObj(u)) {
    if (u.sidebar !== undefined) typeof u.sidebar === 'boolean' ? (dst.ui.sidebar = u.sidebar) : problems.push('ui.sidebar');
    if (u.sidebarTab !== undefined) oneOf(u.sidebarTab, SIDEBAR_TABS) ? (dst.ui.sidebarTab = u.sidebarTab) : problems.push('ui.sidebarTab');
    if (u.split !== undefined) num(u.split, 0.15, 0.85) ? (dst.ui.split = u.split) : problems.push('ui.split');
    if (u.sidebarWidth !== undefined) num(u.sidebarWidth, SIDEBAR_WIDTH.min, SIDEBAR_WIDTH.max) ? (dst.ui.sidebarWidth = Math.round(u.sidebarWidth)) : problems.push('ui.sidebarWidth');
    if (u.aiBar !== undefined) typeof u.aiBar === 'boolean' ? (dst.ui.aiBar = u.aiBar) : problems.push('ui.aiBar');
    if (u.aiBarWidth !== undefined) num(u.aiBarWidth, AI_BAR_WIDTH.min, AI_BAR_WIDTH.max) ? (dst.ui.aiBarWidth = Math.round(u.aiBarWidth)) : problems.push('ui.aiBarWidth');
    mergePanels(dst, u, problems);
    if (u.swapped !== undefined) typeof u.swapped === 'boolean' ? (dst.ui.swapped = u.swapped) : problems.push('ui.swapped');
    if (u.previewTheme !== undefined) oneOf(u.previewTheme, ['paper', 'night'] as const) ? (dst.ui.previewTheme = u.previewTheme) : problems.push('ui.previewTheme');
    if (u.theme !== undefined) oneOf(u.theme, ['system', 'light', 'dark'] as const) ? (dst.ui.theme = u.theme) : problems.push('ui.theme');
    if (u.toolbar !== undefined) typeof u.toolbar === 'boolean' ? (dst.ui.toolbar = u.toolbar) : problems.push('ui.toolbar');
    if (u.gitMarks !== undefined) typeof u.gitMarks === 'boolean' ? (dst.ui.gitMarks = u.gitMarks) : problems.push('ui.gitMarks');
  }
  const sn = src.snippets;
  if (sn !== undefined && !isObj(sn)) problems.push('snippets');
  if (isObj(sn)) {
    for (const k of ['enabled', 'autoExpand', 'builtin', 'project'] as const) {
      if (sn[k] === undefined) continue;
      if (typeof sn[k] === 'boolean') dst.snippets = { ...dst.snippets, [k]: sn[k] };
      else problems.push(`snippets.${k}`);
    }
  }
  const no = src.notes;
  if (no !== undefined && !isObj(no)) problems.push('notes');
  if (isObj(no)) {
    for (const k of ['tags', 'commands'] as const) {
      if (no[k] === undefined) continue;
      if (noteList(no[k])) dst.notes = { ...(dst.notes ?? { tags: DEFAULT_NOTE_TAGS.join(', '), commands: DEFAULT_NOTE_COMMANDS.join(', ') }), [k]: no[k].trim() };
      else problems.push(`notes.${k}`);
    }
  }
  const bi = src.bib;
  if (bi !== undefined && !isObj(bi)) problems.push('bib');
  if (isObj(bi)) {
    for (const k of ['checks', 'hints'] as const) {
      if (bi[k] === undefined) continue;
      if (typeof bi[k] === 'boolean') dst.bib = { ...dst.bib, [k]: bi[k] };
      else problems.push(`bib.${k}`);
    }
    if (bi.fieldOrder !== undefined) fieldOrderList(bi.fieldOrder) ? (dst.bib = { ...(dst.bib ?? { fieldOrder: '', layOutPastes: true }), fieldOrder: bi.fieldOrder.trim() }) : problems.push('bib.fieldOrder');
    if (bi.layOutPastes !== undefined) typeof bi.layOutPastes === 'boolean' ? (dst.bib = { ...(dst.bib ?? { fieldOrder: '', layOutPastes: true }), layOutPastes: bi.layOutPastes }) : problems.push('bib.layOutPastes');
    for (const k of ['keyPattern', 'keyPatternTwoAuthors', 'keyPatternManyAuthors'] as const) {
      const v = bi[k];
      if (v === undefined) continue;
      if (typeof v === 'string' && keyPatternProblem(v.trim()) === null) dst.bib = { ...dst.bib, [k]: v.trim() };
      else problems.push(`bib.${k}`);
    }
  }
  const li = src.lint;
  if (li !== undefined && !isObj(li)) problems.push('lint');
  if (isObj(li)) {
    if (li.chktex !== undefined) typeof li.chktex === 'boolean' ? (dst.lint = { ...dst.lint, chktex: li.chktex }) : problems.push('lint.chktex');
    if (li.warnings !== undefined) typeof li.warnings === 'string' && li.warnings.length <= 300 && parseWarningList(li.warnings) !== null ? (dst.lint = { ...dst.lint, warnings: li.warnings.trim() }) : problems.push('lint.warnings');
  }
  // the AI side bar: who answers, and with which model; where the server is and which program runs
  // are main's (sanitizeUserSettings)
  const ai = src.ai;
  if (ai !== undefined && !isObj(ai)) problems.push('ai');
  if (isObj(ai)) {
    if (ai.backend !== undefined) oneOf(ai.backend, AI_BACKENDS) ? (dst.ai.backend = ai.backend) : problems.push('ai.backend');
    if (ai.model !== undefined) modelName(ai.model) ? (dst.ai.model = ai.model.trim()) : problems.push('ai.model');
    // one that begins with "-" would be read by Claude Code as an option of its own
    if (ai.claudeModel !== undefined) modelName(ai.claudeModel) && !ai.claudeModel.trim().startsWith('-') ? (dst.ai.claudeModel = ai.claudeModel.trim()) : problems.push('ai.claudeModel');
    if (ai.claudeEffort !== undefined) oneOf(ai.claudeEffort, ['', ...AI_EFFORTS] as const) ? (dst.ai.claudeEffort = ai.claudeEffort) : problems.push('ai.claudeEffort');
    // of a list with something wrong in it, the good entries are kept
    if (ai.favorites !== undefined) {
      const good = readFavorites(ai.favorites, favoriteFits);
      if (Array.isArray(ai.favorites)) dst.ai.favorites = good;
      if (!Array.isArray(ai.favorites) || good.length < ai.favorites.length) problems.push('ai.favorites');
    }
  }
  // The keys of registry commands (docs/11 §5a): replaced whole. Whether each is a key, and free,
  // the app says itself (shared/commands resolveKeys), naming the command.
  if (src.keys !== undefined) {
    if (!isObj(src.keys)) problems.push('keys');
    else {
      const keys: Record<string, string | null> = {};
      for (const [id, k] of Object.entries(src.keys)) {
        if (id.length <= 80 && (k === null || (typeof k === 'string' && k.length <= 60))) keys[id] = k;
        else problems.push(`keys[${JSON.stringify(id.slice(0, 80))}]`);
      }
      dst.keys = keys;
    }
  }
}

/** `bib.fieldOrder`: field names separated by commas or blanks, characters at most. */
export const FIELD_ORDER_MAX = 400;

function fieldOrderList(v: unknown): v is string {
  return typeof v === 'string' && v.length <= FIELD_ORDER_MAX && /^[\sA-Za-z0-9_:.+,;-]*$/.test(v);
}

/** The Notes panel's names: words separated by commas or blanks, a command's backslash allowed. */
function noteList(v: unknown): v is string {
  return typeof v === 'string' && v.length <= NOTE_LIST_MAX && !/[{}%]/.test(v);
}

/** A CSS font-family list, without anything that could end the declaration it goes into. */
function fontFamily(v: unknown): v is string {
  return typeof v === 'string' && v.length <= 200 && !/[;{}<>\\]/.test(v);
}

/** A model's name, a server's address and a program's path, in characters at most. */
export const AI_MODEL_MAX = 200;
export const AI_ADDRESS_MAX = 500;
export const AI_PATH_MAX = 1024;

/** A model's name: printable characters, at most AI_MODEL_MAX. */
function modelName(v: unknown): v is string {
  return typeof v === 'string' && v.length <= AI_MODEL_MAX && !/[\p{C}\p{Zl}\p{Zp}]/u.test(v);
}

/**
 * What a favorite has to be for its kind: a server's model needs a name; Claude Code's '' is its
 * own choice, and a name that begins with "-" would be read as an option, as for `ai.claudeModel`.
 */
function favoriteFits({ backend, model }: AiFavorite): boolean {
  if (!AI_BACKENDS.includes(backend)) return false;
  return backend === 'openai' ? model !== '' : !model.startsWith('-');
}

/** A server's address as it is kept: '' or what checkAddress() makes of it; null when refused. */
function aiAddress(v: unknown): string | null {
  if (typeof v !== 'string' || v.length > AI_ADDRESS_MAX) return null;
  if (v.trim() === '') return '';
  const checked = checkAddress(v);
  return checked.ok && checked.address.length <= AI_ADDRESS_MAX ? checked.address : null;
}

/** `ai.claudePath`: '' (TeXforge looks for the program) or a full path. */
function programPath(v: unknown): v is string {
  return typeof v === 'string' && v.length <= AI_PATH_MAX && !/\p{Cc}/u.test(v) && (v.trim() === '' || path.isAbsolute(v.trim()));
}

/** The characters of a colour theme's ID ('' is none). Whether it is installed is the theme store's to say. */
function colorThemeId(v: unknown): v is string {
  return typeof v === 'string' && v.length <= COLOR_THEME_ID_MAX && /^[a-z0-9._/-]*$/.test(v);
}

/** Defaults overlaid with every valid field of `raw`; invalid fields are named in `problems`. */
export function sanitizeUserSettings(raw: unknown): { settings: UserSettings; problems: string[] } {
  const s = defaultUserSettings();
  const problems: string[] = [];
  if (!isObj(raw)) return { settings: s, problems: raw === undefined ? [] : ['not an object'] };
  mergeRenderer(s, raw, problems);
  if (isObj(raw.tree) && raw.tree.choice !== undefined) {
    oneOf(raw.tree.choice, ['auto', 'texlive', 'builtin'] as const) ? (s.tree.choice = raw.tree.choice) : problems.push('tree.choice');
  }
  const w = raw.window;
  if (isObj(w)) {
    if (num(w.width, 400, 20000)) s.window.width = Math.round(w.width);
    if (num(w.height, 300, 20000)) s.window.height = Math.round(w.height);
    if (num(w.x, -20000, 20000)) s.window.x = Math.round(w.x);
    if (num(w.y, -20000, 20000)) s.window.y = Math.round(w.y);
    if (typeof w.maximized === 'boolean') s.window.maximized = w.maximized;
  }
  if (raw.outsideFiles !== undefined) {
    if (raw.outsideFiles === 'allow' || raw.outsideFiles === 'ask') s.outsideFiles = raw.outsideFiles;
    else problems.push('outsideFiles');
  }
  // main only: never from a document window's patch (mergeRenderer does not read it)
  const rb = raw.bib;
  if (isObj(rb) && rb.treatLinkedAsProject !== undefined) {
    typeof rb.treatLinkedAsProject === 'boolean' ? (s.bib = { ...s.bib, treatLinkedAsProject: rb.treatLinkedAsProject }) : problems.push('bib.treatLinkedAsProject');
  }
  const ru = raw.ui;
  if (isObj(ru) && ru.colorTheme !== undefined) colorThemeId(ru.colorTheme) ? (s.ui.colorTheme = ru.colorTheme) : problems.push('ui.colorTheme');
  // main only too: where the model server is (and so where the text goes), and which program runs
  const ra = raw.ai;
  if (isObj(ra)) {
    if (ra.omlx !== undefined) typeof ra.omlx === 'boolean' ? (s.ai.omlx = ra.omlx) : problems.push('ai.omlx');
    if (ra.address !== undefined) {
      const address = aiAddress(ra.address);
      if (address === null) problems.push('ai.address');
      else s.ai.address = address;
    }
    if (ra.claudePath !== undefined) programPath(ra.claudePath) ? (s.ai.claudePath = ra.claudePath.trim()) : problems.push('ai.claudePath');
    if (ra.tools !== undefined) oneOf(ra.tools, ['own', 'mcp'] as const) ? (s.ai.tools = ra.tools) : problems.push('ai.tools');
  }
  if (raw.tikzFigures !== undefined) typeof raw.tikzFigures === 'boolean' ? (s.tikzFigures = raw.tikzFigures) : problems.push('tikzFigures');
  if (raw.checkForUpdates !== undefined) typeof raw.checkForUpdates === 'boolean' ? (s.checkForUpdates = raw.checkForUpdates) : problems.push('checkForUpdates');
  // main only: never from a document window's patch (mergeRenderer does not read it)
  const as = raw.assistant;
  if (as !== undefined && !isObj(as)) problems.push('assistant');
  if (isObj(as)) {
    for (const k of ['mcp', 'connect', 'reviewEdits'] as const) {
      if (as[k] === undefined) continue;
      typeof as[k] === 'boolean' ? (s.assistant[k] = as[k]) : problems.push(`assistant.${k}`);
    }
  }
  const st = raw.savedTypesetting;
  if (st !== undefined && !isObj(st)) problems.push('savedTypesetting');
  if (isObj(st)) {
    if (st.enabled !== undefined) typeof st.enabled === 'boolean' ? (s.savedTypesetting.enabled = st.enabled) : problems.push('savedTypesetting.enabled');
    if (st.sizeLimitMB !== undefined) {
      num(st.sizeLimitMB, SAVED_TYPESETTING_MB.min, SAVED_TYPESETTING_MB.max) && Number.isInteger(st.sizeLimitMB) ? (s.savedTypesetting.sizeLimitMB = st.sizeLimitMB) : problems.push('savedTypesetting.sizeLimitMB');
    }
  }
  if (Array.isArray(raw.recentProjects)) {
    s.recentProjects = raw.recentProjects.filter((p): p is string => typeof p === 'string' && path.isAbsolute(p)).slice(0, MAX_RECENT);
  }
  if (isObj(raw.trust)) {
    for (const [root, t] of Object.entries(raw.trust)) {
      if (!path.isAbsolute(root) || !isObj(t)) {
        problems.push(`trust[${JSON.stringify(root)}]`);
        continue;
      }
      const entry: ProjectTrust = {};
      if (typeof t.grantedAt === 'string') entry.grantedAt = t.grantedAt;
      if (Object.keys(entry).length > 0) s.trust[root] = entry;
    }
  }
  if (isObj(raw.projectMain)) {
    for (const [root, main] of Object.entries(raw.projectMain)) {
      if (path.isAbsolute(root) && typeof main === 'string' && main.length > 0 && !path.isAbsolute(main) && !main.split('/').includes('..')) s.projectMain[root] = main;
      else problems.push(`projectMain[${JSON.stringify(root)}]`);
    }
  }
  const pal = raw.palette;
  if (isObj(pal)) {
    const p: NonNullable<UserSettings['palette']> = {};
    for (const k of ['x', 'y', 'width', 'height'] as const) if (num(pal[k], -20000, 20000)) p[k] = Math.round(pal[k] as number);
    if (typeof pal.tab === 'string' && /^[a-z]{1,20}$/.test(pal.tab)) p.tab = pal.tab;
    if (Array.isArray(pal.recent)) p.recent = pal.recent.filter((r): r is string => typeof r === 'string' && /^[a-z]+\.[A-Za-z0-9-]{1,80}$/.test(r)).slice(0, 24);
    s.palette = p;
  }
  const bp = raw.bibPanel;
  if (isObj(bp)) {
    const b: NonNullable<UserSettings['bibPanel']> = {};
    for (const k of ['x', 'y', 'width', 'height'] as const) if (num(bp[k], -20000, 20000)) b[k] = Math.round(bp[k] as number);
    if (typeof bp.command === 'string' && CITE_CHOICES.some((c) => c.command === bp.command)) b.command = bp.command;
    s.bibPanel = b;
  }
  return { settings: s, problems };
}

// ---------------------------------------------------------------- light or dark

/** The kind of an installed colour theme, by ID (main/themes/apply.ts, once the themes are loaded). */
let colorThemeKind: (id: string) => ThemeKind | null = () => null;

export function setColorThemeKinds(kind: (id: string) => ThemeKind | null): void {
  colorThemeKind = kind;
}

/** The kind of the colour theme in use; null when none is chosen, or the one chosen is not installed. */
function kindInUse(s: Readonly<UserSettings>): ThemeKind | null {
  return s.ui.colorTheme ? colorThemeKind(s.ui.colorTheme) : null;
}

/** Light, dark or the system's choice, for the windows: the colour theme's kind while one is in use, else `ui.theme`. */
export function appearanceOf(s: Readonly<UserSettings>): ThemeChoice {
  return kindInUse(s) ?? s.ui.theme;
}

// ---------------------------------------------------------------- the windows' part

/** Apply a patch from the renderer: only the renderer-visible fields, only valid values. */
export function applyRendererPatch(s: UserSettings, patch: DeepPartial<RendererSettings>): string[] {
  const problems: string[] = [];
  const theme = s.ui.theme;
  mergeRenderer(s, patch, problems);
  // While a colour theme is in use, a window has its kind as `ui.theme` (rendererView) and saves it
  // back with its other `ui` settings: it is not the user's choice, which stays.
  if (kindInUse(s) !== null) s.ui.theme = theme;
  return problems;
}

/** Whether the window listens for an assistant: MCP support on, and the window's connection allowed. */
export function assistantConnects(s: Readonly<UserSettings>): boolean {
  return s.assistant.mcp && s.assistant.connect;
}

/**
 * What a window is given: `ui.theme` is what it puts in `data-theme`, so the theme's kind while
 * one is in use. Of `ai`, what it may change, and `where` (oMLX's own file is read for it only
 * while its switch is on).
 */
export function rendererView(s: UserSettings, omlx: () => { address: string } | null = readOmlx): RendererSettings {
  const { colorTheme: _main, ...ui } = s.ui;
  return { editor: { ...s.editor, wrap: { ...s.editor.wrap } }, ui: { ...ui, theme: appearanceOf(s) }, keys: { ...(s.keys ?? {}) }, snippets: { ...s.snippets }, ...(s.notes ? { notes: { ...s.notes } } : {}), ...(s.bib ? { bib: bibView(s.bib) } : {}), ...(s.lint ? { lint: { ...s.lint } } : {}), ai: aiView(s.ai, omlx) };
}

/**
 * The windows' part of `ai`. `where` is the model server's place, whatever answers: 'On this Mac',
 * its host's name, or '' while none is set up (a window says itself where Claude Code sends).
 */
function aiView({ backend, omlx: useOmlx, address, model, claudeModel, claudeEffort, favorites }: UserSettings['ai'], omlx: () => { address: string } | null): AiSettings {
  return { backend, model, claudeModel, claudeEffort, favorites: favorites.map((f) => ({ ...f })), where: placeOf(useOmlx ? (omlx()?.address ?? '') : address), claudeModels: knownRows(claudeModel) };
}

/** The `.bib` settings a window may see: not `treatLinkedAsProject`, which only main reads. */
function bibView(b: UserBibSettings): BibSettings {
  const { treatLinkedAsProject: _main, ...rest } = b;
  return rest;
}

/** `bib.treatLinkedAsProject`: the .bib tools may treat a project's link to a `.bib` file outside it as the project's own. */
export function editsLinkedBibs(s: Readonly<UserSettings>): boolean {
  return s.bib?.treatLinkedAsProject === true;
}

/** Objects whose fields are read one by one: a field this version does not know is kept in them. */
const MERGED = new Set(['editor', 'editor.wrap', 'ui', 'ui.panelPlaces', 'ui.frontPanels', 'tree', 'notes', 'bib', 'lint', 'assistant', 'ai']);

/**
 * What the store writes: the settings over what the file held, so that entries this version does
 * not know (a later version's, or the user's own) are kept, in the file and in the objects read
 * field by field (`MERGED`), and so is the file's `version`. Maps (`keys`, `trust`, `projectMain`),
 * lists and the rest are the settings' own, replaced whole.
 */
export function settingsToWrite(raw: unknown, s: Readonly<UserSettings>): Record<string, unknown> {
  const merge = (held: unknown, known: Record<string, unknown>, at: string): Record<string, unknown> => {
    const out: Record<string, unknown> = isObj(held) ? { ...held } : {};
    for (const [k, v] of Object.entries(known)) {
      const p = at ? `${at}.${k}` : k;
      if (p === 'version' && isObj(held) && held.version !== undefined) continue;
      out[k] = MERGED.has(p) && isObj(v) ? merge(isObj(held) ? held[k] : undefined, v, p) : v;
    }
    return out;
  };
  const out = merge(raw, structuredClone(s) as unknown as Record<string, unknown>, '');
  // "off", soft wrap's name before 0.7.2, stays as written while the mode is still soft
  const held = isObj(raw) && isObj(raw.editor) && isObj(raw.editor.wrap) ? raw.editor.wrap.mode : undefined;
  if (held === 'off' && s.editor.wrap.mode === 'soft') ((out.editor as Record<string, unknown>).wrap as Record<string, unknown>).mode = 'off';
  return out;
}

// ---------------------------------------------------------------- the store

export class UserSettingsStore {
  readonly file: string;
  #settings: UserSettings;
  #writing: Promise<void> = Promise.resolve();
  /** Writes begun and not yet ended. */
  #writes = 0;
  /** What this store last wrote, so that its own writes are not taken for edits by hand. */
  #written = '';
  /** The file as last read or written: what the store keeps of it that it does not know. */
  #raw: Record<string, unknown> | null;
  #watcher: FSWatcher | null = null;
  #listeners = new Set<(s: Readonly<UserSettings>) => void>();
  /** Problems found when loading (invalid fields, a corrupt file set aside). */
  readonly loadProblems: string[];

  private constructor(file: string, settings: UserSettings, problems: string[], raw: unknown = null) {
    this.file = file;
    this.#settings = settings;
    this.loadProblems = problems;
    this.#raw = isObj(raw) ? raw : null;
  }

  /** Load from `dir/settings.json`. A file that is not JSON is set aside, not overwritten. */
  static async load(dir: string): Promise<UserSettingsStore> {
    const file = path.join(dir, SETTINGS_FILE);
    let text: string | null = null;
    try {
      text = await readFile(file, 'utf8');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    }
    if (text === null) return new UserSettingsStore(file, defaultUserSettings(), []);
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch {
      const aside = `${file}.corrupt-${new Date().toISOString().replace(/[:.]/g, '-')}`;
      await rename(file, aside).catch(() => undefined);
      return new UserSettingsStore(file, defaultUserSettings(), [`${SETTINGS_FILE} was not valid JSON; moved to ${path.basename(aside)}`]);
    }
    const { settings, problems } = sanitizeUserSettings(raw);
    return new UserSettingsStore(file, settings, problems.map((p) => `invalid setting ignored: ${p}`), raw);
  }

  get(): Readonly<UserSettings> {
    return this.#settings;
  }

  /**
   * Change the settings and write them (atomically; writes are serialised). A change of the wrap
   * mode made before the first-wrap question was asked makes the question needless
   * (`editor.wrapChoice = "set"`): the user has chosen.
   */
  update(change: (s: UserSettings) => void): Promise<void> {
    const mode = this.#settings.editor.wrap.mode;
    change(this.#settings);
    if (this.#settings.editor.wrap.mode !== mode && this.#settings.editor.wrapChoice === undefined) this.#settings.editor.wrapChoice = 'set';
    const whole = settingsToWrite(this.#raw, this.#settings);
    const snapshot = JSON.stringify(whole, null, 2) + '\n';
    this.#written = snapshot;
    this.#raw = whole;
    this.#writing = this.writesEnded().then(async () => {
      await mkdir(path.dirname(this.file), { recursive: true });
      await atomicWrite(this.file, new TextEncoder().encode(snapshot));
    });
    this.#writes++;
    const over = (): void => void this.#writes--;
    void this.#writing.then(over, over);
    this.#notify();
    return this.#writing;
  }

  /** Whether a write of the file is under way. */
  isWriting(): boolean {
    return this.#writes > 0;
  }

  /** Resolves when the last write has ended, well or not. */
  writesEnded(): Promise<void> {
    return this.#writing.catch(() => undefined);
  }

  /**
   * Write the file again if it lacks a setting this version has (one a later version added, such
   * as `ui.gitMarks`), so that Settings… shows every setting with its value. A file that holds
   * something the application could not read is left as it is, for its writer to mend; so is one
   * that cannot be read at all.
   */
  async complete(): Promise<boolean> {
    await this.writesEnded();
    let raw: unknown;
    try {
      raw = JSON.parse(await readFile(this.file, 'utf8'));
    } catch {
      return false;
    }
    if (!isObj(raw) || sanitizeUserSettings(raw).problems.length > 0) return false;
    const now = this.#settings as unknown as Record<string, unknown>;
    const lacks = (have: Record<string, unknown>, want: Record<string, unknown>, deep: boolean): boolean =>
      Object.keys(want).some((k) => !(k in have) || (deep && (k === 'editor' || k === 'ui' || k === 'ai') && isObj(have[k]) && isObj(want[k]) && lacks(have[k], want[k] as Record<string, unknown>, false)));
    if (!lacks(raw, now, true)) return false;
    await this.update(() => undefined);
    return true;
  }

  /** Called after every change: by this store, or by hand in the file (see `watch`). */
  onChange(listener: (s: Readonly<UserSettings>) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  #notify(): void {
    for (const l of this.#listeners) {
      try {
        l(this.#settings);
      } catch (err) {
        console.error(err);
      }
    }
  }

  /**
   * Follow edits made to the file by hand (docs/11 §4: the settings are a documented file, and a
   * change applies at once). The directory is watched, because a save by rename replaces the file.
   * Invalid fields are ignored as at load; a file that is not JSON is left alone (it may be half
   * written) and the settings stay as they were.
   */
  watch(): void {
    if (this.#watcher) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const dir = path.dirname(this.file);
    try {
      this.#watcher = watch(dir, { persistent: false }, (_event, name) => {
        if (name !== null && name !== SETTINGS_FILE) return;
        if (timer) clearTimeout(timer);
        timer = setTimeout(() => void this.reload(), 80);
      });
      this.#watcher.on('error', () => undefined);
    } catch {
      // No such directory yet: nothing to follow until the first write.
    }
  }

  /** Read the file again; true if the settings changed. */
  async reload(): Promise<boolean> {
    const writing = this.#writing;
    await writing.catch(() => undefined);
    let text: string;
    try {
      text = await readFile(this.file, 'utf8');
    } catch {
      return false;
    }
    // changed again meanwhile: what was read is older than what the store holds, and the write that
    // is under way is followed by the watcher's next call
    if (this.#writing !== writing || text === this.#written) return false;
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch {
      return false;
    }
    const { settings, problems } = sanitizeUserSettings(raw);
    for (const p of problems) console.warn(`texforge settings: invalid setting ignored: ${p}`);
    if (isObj(raw)) this.#raw = raw;
    if (JSON.stringify(settings) === JSON.stringify(this.#settings)) {
      this.#written = text;
      return false;
    }
    this.#settings = settings;
    this.#written = text;
    this.#notify();
    return true;
  }

  close(): void {
    this.#watcher?.close();
    this.#watcher = null;
  }

  mainFor(root: string): FileId | undefined {
    return this.#settings.projectMain[root];
  }

  rememberMain(root: string, main: FileId): Promise<void> {
    return this.update((s) => {
      s.projectMain[root] = main;
    });
  }

  addRecent(root: string): Promise<void> {
    return this.update((s) => {
      s.recentProjects = [root, ...s.recentProjects.filter((r) => r !== root)].slice(0, MAX_RECENT);
    });
  }
}
