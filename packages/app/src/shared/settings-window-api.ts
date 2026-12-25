/**
 * The two settings windows (docs/11 §4): Settings… (TeXforge → Settings…, the user's own
 * settings.json; main/settings-window.ts) and Project Settings… (Project → Project Settings…, the
 * project's `.texforge.toml`; main/project-settings-window.ts). Each window has its own preload
 * (`window.settingsWindow`, `window.projectSettings`) and its own channels, which main answers
 * only for that window's page.
 *
 * Main makes the form (`FormModel`) from the settings' own description and validation; the page
 * draws it and hands back one value at a time, which main checks the way it checks the file, then
 * writes. A change applies at once; a value main refuses is not written, and its message is shown
 * beside the control.
 */

import type { AiBackendId, AiKind, AiModel, AiState, AiToolsChoice } from './ai-api.ts';
import type { AiAddKind } from './ai-backends.ts';
import type { AiEffort } from './ai-effort.ts';

/** A piece of a setting's help text: words, `code`, a menu path, or a link into the help. */
export type HelpPiece = { t: 'text'; text: string } | { t: 'code'; text: string } | { t: 'menu'; text: string } | { t: 'link'; text: string; anchor: string };

/**
 * A button beside a line: one of main's own commands for the project, run in main exactly as its
 * menu item runs it. Allow Programs… asks the user in main's own question (programs.ts); only
 * that answer grants anything. Stop Allowing Programs only takes a permission back.
 */
export const PROJECT_ACTIONS = ['allow-programs', 'stop-programs', 'forget-assistant'] as const;
export type ProjectAction = (typeof PROJECT_ACTIONS)[number];
/** The Settings window's buttons: Saved Typesetting's Clear (the core removes every saved session). */
export const SETTINGS_ACTIONS = ['clear-saved-typesetting'] as const;
export type SettingsAction = (typeof SETTINGS_ACTIONS)[number];
export interface FormAction {
  id: ProjectAction | SettingsAction;
  label: string;
}

export interface Choice {
  value: string;
  label: string;
}

export type FormControl =
  | { kind: 'toggle' }
  /** The page hands back what was typed, as text; main reads the number. */
  | { kind: 'number'; min?: number; max?: number; step: number; integer: boolean; placeholder?: string }
  | { kind: 'choice'; choices: Choice[] }
  | { kind: 'text'; maxLength?: number; placeholder?: string }
  /** Words separated by commas; the page hands back the text. */
  | { kind: 'list'; placeholder?: string };

export interface FormField {
  /** The setting's path (`editor.fontSize`, `wrap.column`): what `set` names. */
  id: string;
  label: string;
  help: HelpPiece[];
  /** What values it takes, in words (a number's range), shown beside the control. */
  hint?: string;
  control: FormControl;
  /** As the control shows it: a boolean, a number, a string (a choice's value, `''` when unset), a list as text. */
  value: boolean | number | string;
  /** What is wrong with the value in the file, if anything (it is ignored until mended). */
  problem?: string;
  /** What the value does not do yet, and why (full shell escape without the permission). */
  notice?: string;
  /** A button beside the notice. */
  action?: FormAction;
}

export interface FormSection {
  id: string;
  title: string;
  fields: FormField[];
  /** Lines shown, not changed here (the project's permissions). */
  notes?: Array<{ id: string; label: string; text: string; help: HelpPiece[]; action?: FormAction }>;
}

export interface FormModel {
  sections: FormSection[];
}

export type SetResult = { ok: true } | { ok: false; message: string };

// ---------------------------------------------------------------- Settings…

export interface SettingsWindowState {
  model: FormModel;
  /** ⌘ or Ctrl, for the page's keys. */
  mac: boolean;
  /** The section shown when the window was last open, while the app runs (none: the first). */
  section?: string;
  /** The section the window was opened at (View → Appearance → Install VS Code Theme…): the keyboard goes into it. */
  asked?: string;
}

// ---------------------------------------------------------------- the Themes part (VS Code colour themes)

/** The Settings window's part for colour themes, beside Window (where Appearance is). */
export const THEMES_SECTION = 'themes';
/** The longest search of the Marketplace, and the longest ID, a page may hand main. */
export const THEME_TEXT_MAX = 200;

/** An installed colour theme, as the part lists it. */
export interface ThemeRow {
  id: string;
  name: string;
  kind: 'light' | 'dark';
  /** Where it came from. */
  source: string;
}

export interface ThemesState {
  /** Sorted by name. */
  installed: ThemeRow[];
  /** The ID of the theme in use; '' for TeXforge's own colours. */
  inUse: string;
  /** Why no theme can be installed or used, in words (the themes could not be loaded). */
  unavailable?: string;
}

/** A colour theme extension a search of the VS Code Marketplace found. Its words are the Marketplace's: shown as text. */
export interface ThemeFound {
  extensionId: string;
  name: string;
  publisher: string;
  installs: number;
}

export type ThemeSearchResult = { ok: true; found: ThemeFound[] } | { ok: false; message: string };
/** What came of installing, using or removing a theme; `message` says it, when there is something to say. */
export type ThemeResult = { ok: true; message?: string } | { ok: false; message: string };

// ---------------------------------------------------------------- the AI Side Bar part (docs/27-ai-side-bar.md)

/** The Settings window's part for the AI side bar, after Themes. */
export const AI_SECTION = 'ai';
/** The longest key a page may hand main; an address and a model's name have limits of their own. */
export const AI_KEY_MAX = 4096;

/** A setting of the side bar that the part changes and that is no entry's: `ai.<field>` of settings.json. */
export const AI_PART_FIELDS = ['backend', 'tools', 'apa7Switch'] as const;
export type AiPartField = (typeof AI_PART_FIELDS)[number];
/** What the part changes of one entry of `ai.backends`: its switch and words, and the model and effort chosen for it. */
export const AI_ENTRY_FIELDS = ['on', 'name', 'address', 'path', 'model', 'effort'] as const;
export type AiEntryField = (typeof AI_ENTRY_FIELDS)[number];

/** An entry of the list of backends as the part shows it, on or off. No key. */
export interface AiPartEntry {
  id: AiBackendId;
  kind: AiKind;
  omlx: boolean;
  on: boolean;
  /** The user's own name for it; '' for one worked out. */
  name: string;
  /** What it is called (shared/ai-backends.ts entryName). */
  title: string;
  address: string;
  /** Claude Code's program; '' where TeXforge looks for it. */
  path: string;
  /** The model and the effort chosen for it; '' for none. */
  model: string;
  effort: AiEffort | '';
  /** Where its text goes: 'On this Mac', a host name or 'Anthropic, through Claude Code'; '' while it has no server. */
  where: string;
  /** The server whose key it sends; '' for none (oMLX keeps its own, Claude Code has none). */
  server: string;
  /** Whether a key is saved for `server`. */
  keySaved: boolean;
}

/** What the part shows: the side bar's settings, and what main reads beside them. No key. */
export interface AiPartState {
  entries: AiPartEntry[];
  /** Who answers; '' for nobody. */
  backend: AiBackendId;
  tools: AiToolsChoice;
  /** Whether the side bar shows its APA 7th switch. */
  apa7Switch: boolean;
  /** oMLX's address on this Mac, from oMLX's own settings; null when it is not set up. */
  omlxAddress: string | null;
  /** Claude Code's models as the side bar's menu has them, with their versions once it has told them. */
  claudeModels: AiModel[];
}

/** A change made: what is set now, and the ID of an entry added; or why it was not. */
export type AiSetResult = { ok: true; state: AiPartState; added?: AiBackendId } | { ok: false; message: string };

export interface SettingsWindowApi {
  state(): Promise<SettingsWindowState>;
  set(id: string, value: unknown): Promise<SetResult>;
  /** Open settings.json in the program the system uses for JSON. */
  openFile(): void;
  /** Open the help at a section or heading. */
  openHelp(anchor: string): void;
  /** Run one of `SETTINGS_ACTIONS`; done when it is (the form comes again). */
  action(id: string): Promise<void>;
  /** The section shown now, for main to show again when the window next opens (not saved). */
  section(id: string): void;
  close(): void;
  /** The settings changed (here, in a menu, or in the file by hand): the form again. */
  onModel(listener: (model: FormModel) => void): void;
  /** The window, open already, was asked to show a section (`asked`). */
  onShow(listener: (section: string) => void): void;
  /** The installed colour themes and the one in use. */
  themes(): Promise<ThemesState>;
  /** Search the VS Code Marketplace. Main asks it: the page never touches the network. */
  searchThemes(query: string): Promise<ThemeSearchResult>;
  /** Install an extension's colour themes from the Marketplace, and use the first. */
  installTheme(extensionId: string): Promise<ThemeResult>;
  /** Install from a .vsix, .json or .jsonc file the user chooses in main's dialog, and use the first. */
  installThemeFile(): Promise<ThemeResult>;
  /** Use an installed theme; '' for TeXforge's own colours. */
  useTheme(id: string): Promise<ThemeResult>;
  removeTheme(id: string): Promise<ThemeResult>;
  /** The themes, or the one in use, changed. */
  onThemes(listener: (state: ThemesState) => void): void;
  /** A file was chosen in the dialog of `installThemeFile`, and is being installed. */
  onThemeFileChosen(listener: () => void): void;
  /** The AI side bar's settings, with what main reads beside them. Nothing is sent and nothing started. */
  ai(): Promise<AiPartState>;
  /** Change one of the AI side bar's settings, checked in main as settings.json is. */
  setAi(field: AiPartField, value: string | boolean): Promise<AiSetResult>;
  /** Change a field of the entry `id` of the list of backends, checked in main as settings.json is. */
  setAiEntry(id: AiBackendId, field: AiEntryField, value: string | boolean): Promise<AiSetResult>;
  /** Add an entry to the list, as the button Add does: the result's `added` is its ID. */
  addAi(kind: AiAddKind): Promise<AiSetResult>;
  /** Remove an entry after main's question; the list stays as it was if the user cancels. */
  removeAi(id: AiBackendId): Promise<AiSetResult>;
  /** Save the key of the entry `id`, whose server is `server`; '' removes it. */
  setAiKey(id: AiBackendId, server: string, key: string): Promise<AiSetResult>;
  /** Check: ask the entry's server for its models, or whether Claude Code is installed and signed in. */
  checkAi(id: AiBackendId): Promise<AiState>;
  /** Copy the command the last check of Claude Code gave; false if it gave none. */
  copyAiCommand(): Promise<boolean>;
  /** The AI side bar's settings, or what main reads beside them, changed. */
  onAi(listener: (state: AiPartState) => void): void;
}

export const SETTINGS_INVOKE = {
  state: 'settings-window:state',
  set: 'settings-window:set',
  action: 'settings-window:action',
  themes: 'settings-window:themes',
  searchThemes: 'settings-window:search-themes',
  installTheme: 'settings-window:install-theme',
  installThemeFile: 'settings-window:install-theme-file',
  useTheme: 'settings-window:use-theme',
  removeTheme: 'settings-window:remove-theme',
  ai: 'settings-window:ai',
  setAi: 'settings-window:set-ai',
  setAiEntry: 'settings-window:set-ai-entry',
  addAi: 'settings-window:add-ai',
  removeAi: 'settings-window:remove-ai',
  setAiKey: 'settings-window:set-ai-key',
  checkAi: 'settings-window:check-ai',
  copyAiCommand: 'settings-window:copy-ai-command',
} as const;
export const SETTINGS_SEND = { openFile: 'settings-window:open-file', openHelp: 'settings-window:open-help', section: 'settings-window:section', close: 'settings-window:close' } as const;
export const SETTINGS_EVENT = { model: 'settings-window:model', show: 'settings-window:show', themes: 'settings-window:themes-changed', themeFile: 'settings-window:theme-file-chosen', ai: 'settings-window:ai-changed' } as const;
export const SETTINGS_PAGE = 'settings.html';

// ---------------------------------------------------------------- Project Settings…

export interface ProjectSettingsState {
  model: FormModel;
  /** The project folder's name, for the title. */
  name: string;
  /** Whether `.texforge.toml` exists (Open .texforge.toml opens it in the project window). */
  fileExists: boolean;
  /** The file cannot be read as TOML: shown, and nothing can be changed until it is mended. */
  fileProblem?: string;
  mac: boolean;
  /** A setting to give the keyboard focus to, once (Project → Wrap → Fill Column…: `wrap.column`); its section is shown. */
  focus?: string;
  /** The section shown when a Project Settings window was last open, while the app runs (none: the first). */
  section?: string;
}

export interface ProjectSettingsApi {
  state(): Promise<ProjectSettingsState>;
  set(id: string, value: unknown): Promise<SetResult>;
  /** Open `.texforge.toml` in the project window's editor. */
  openFile(): void;
  openHelp(anchor: string): void;
  /** Run one of `PROJECT_ACTIONS` for the window's project; done when its question is answered. */
  action(id: string): Promise<void>;
  /** The section shown now, for main to show again when a Project Settings window next opens (not saved). */
  section(id: string): void;
  close(): void;
  onState(listener: (state: ProjectSettingsState) => void): void;
}

export const PROJECT_SETTINGS_INVOKE = { state: 'project-settings:state', set: 'project-settings:set', action: 'project-settings:action' } as const;
export const PROJECT_SETTINGS_SEND = { openFile: 'project-settings:open-file', openHelp: 'project-settings:open-help', section: 'project-settings:section', close: 'project-settings:close' } as const;
export const PROJECT_SETTINGS_EVENT = { state: 'project-settings:state-changed' } as const;
export const PROJECT_SETTINGS_PAGE = 'project-settings.html';

/** The longest value a page may hand main (a font list, a list of environments). */
export const SETTING_VALUE_MAX = 2000;

/** A section's id as a page hands it back (`section`): main keeps nothing else. */
export const isSectionId = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9_-]{1,40}$/.test(v);
