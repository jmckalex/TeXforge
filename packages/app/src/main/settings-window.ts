/**
 * TeXforge → Settings… (Help → Settings… off the Mac): one window for the whole app, a form of the
 * user's settings (settings-form.ts) grouped by section, each with its help. A change applies at
 * once, as the macOS convention has it, with no OK button: main checks the value as it checks
 * settings.json when it is read, writes it through the store (settings.ts), and the store's
 * listeners do the rest, as for an edit of the file by hand (every window gets the new settings,
 * the menus are built again). A value that is not valid is not written; the window says why beside
 * the control. The form follows the settings whatever changes them: this window, a menu, or the
 * file edited by hand. Open settings.json opens the file itself, as Settings… once did. Saved
 * Typesetting's Clear asks the core to remove the saved sessions (core-host.ts), and the form comes
 * again with what is left.
 *
 * Its Themes part is for VS Code colour themes (main/themes/): the installed ones, a search of the
 * VS Code Marketplace (the page never touches the network: main asks), installing from there or
 * from a file chosen in main's dialog, using and removing. A theme installed is used at once, the
 * first of several. The part is told again whenever the store or the setting changes.
 *
 * Its AI Side Bar part (docs/27-ai-side-bar.md) sets `ai` of settings.json, but for the form,
 * which leaves it out: the list of backends (each added, changed or removed by its ID, removing
 * after a question), who answers, the side bar's tools and its APA 7th switch. Main reads beside
 * it, from files alone, where oMLX answers and whether a key is saved for each server; a key goes
 * to main to be kept and never comes back. Only Check asks a server or starts a program. The part
 * is told again whenever the settings change.
 *
 * Security (docs/11 §3): sandboxed and context-isolated, its own minimal preload
 * (preload/settings-preload.ts), served from texforge://app under the same CSP. Its IPC is answered
 * only for its own page; it can set only the settings the form shows and the AI side bar's, each
 * checked here, and the themes' and the side bar's calls check every argument.
 */

import { access } from 'node:fs/promises';

import { BrowserWindow, clipboard, ipcMain, nativeTheme, shell, type IpcMainEvent, type IpcMainInvokeEvent } from 'electron';

import type { AiBackendEntry, AiBackendId, AiState } from '../shared/ai-api.ts';
import { AI_BACKENDS_MAX, canAdd, entryName, newEntry, type AiAddKind } from '../shared/ai-backends.ts';
import { APP_ORIGIN } from '../shared/api.ts';
import {
  AI_KEY_MAX,
  AI_SECTION,
  isSectionId,
  SETTING_VALUE_MAX,
  SETTINGS_EVENT,
  SETTINGS_INVOKE,
  SETTINGS_PAGE,
  SETTINGS_SEND,
  THEME_TEXT_MAX,
  type AiPartState,
  type AiSetResult,
  type FormModel,
  type SetResult,
  type SettingsWindowState,
  type ThemeResult,
  type ThemeRow,
  type ThemeSearchResult,
  type ThemesState,
} from '../shared/settings-window-api.ts';
import { partEntries, removeEntry, serverAddress, setEntry, whatGoes } from './ai/backend-list.ts';
import { knownRows } from './ai/claude-models.ts';
import type { HelpWindow } from './help.ts';
import { ask, pickOpen } from './prompt.ts';
import { applySetting, checkAiEntry, checkAiSetting, checkSetting, settingsForm } from './settings-form.ts';
import type { UserSettingsStore } from './settings.ts';
import { extensionIdValid } from './themes/marketplace-rules.ts';
import type { Marketplace } from './themes/marketplace.ts';
import type { InstalledTheme, ThemeStore } from './themes/store.ts';
import { windowIcon } from './linux-icon.ts';

/** VS Code colour themes, as the window uses them. */
export interface SettingsWindowThemes {
  /** The installed themes; null when they could not be loaded (the Themes part says so). */
  store: Pick<ThemeStore, 'list' | 'get' | 'installExtension' | 'installFile' | 'remove' | 'onChange'> | null;
  marketplace: Pick<Marketplace, 'search'>;
}

/** The AI side bar (main.ts), as the window uses it. */
export interface SettingsWindowAi {
  /** What Check finds: asks the model server, or starts Claude Code. */
  state(backend: AiBackendId): Promise<AiState>;
  /** Whether a key is saved for a server's address. */
  hasKey(address: string): boolean;
  /** Save a key for a server's address; '' removes it. Throws a sentence for the user. */
  setKey(address: string, key: string): void;
  /** Where oMLX answers on this Mac; null if it is not set up. */
  omlx(): { address: string } | null;
  /** The part is shown, or a setting changed while it is: Claude Code's models, if it answers. */
  look(): void;
}

export interface SettingsWindowOptions {
  settings: UserSettingsStore;
  /** Saved typesetting: the room it takes now, and Clear (the core's). */
  savedTypesetting?: { size(): Promise<number>; clear(): Promise<void> };
  /** The connection to an AI assistant (main/assistant/server.ts): its state in words, and when it changes. */
  assistant?: { words(): string; onChange(f: () => void): void };
  /** Absolute path of out/settings-preload.cjs. */
  preload: string;
  headless: boolean;
  devTools: boolean;
  help: HelpWindow;
  /** Colour themes (main.ts). Absent: as if they could not be loaded. */
  themes?: SettingsWindowThemes;
  /** The AI side bar's part (main.ts). Absent: it can set the settings, but check and keep nothing. */
  ai?: SettingsWindowAi;
}

const NO_THEMES = 'TeXforge could not load its themes, so it cannot install or use one. Quit TeXforge and open it again.';
/** What the AI Side Bar part's button Add offers. */
const ADD_KINDS: readonly AiAddKind[] = ['claude-code', 'omlx', 'openai', 'claude'];
const NOT_INSTALLED: ThemeResult = { ok: false, message: 'That theme is not installed.' };
const UNREADABLE: ThemeResult = { ok: false, message: 'TeXforge could not read this theme. Install it again.' };

/** An error's sentence (the theme store's and the Marketplace's are written for the user), or `otherwise`. */
const sentence = (err: unknown, otherwise: string): string => (err instanceof Error && err.message ? err.message : otherwise);

/**
 * Open settings.json in the program the system uses for JSON files, writing it first if the
 * defaults have never been saved, or completing it if a later version added a setting.
 */
export async function openSettingsFile(settings: UserSettingsStore): Promise<void> {
  const exists = await access(settings.file).then(
    () => true,
    () => false,
  );
  if (!exists) await settings.update(() => undefined);
  else await settings.complete();
  const error = await shell.openPath(settings.file);
  if (error) shell.showItemInFolder(settings.file);
}

export class SettingsWindow {
  readonly #o: SettingsWindowOptions;
  #win: BrowserWindow | null = null;
  /** The section the page last showed: shown again when the window next opens, while the app runs. */
  #section: string | null = null;
  /** The section the window was opened at, for a page not loaded yet to show (`open`). */
  #asked: string | null = null;
  /** The command the last check of Claude Code gave, for Copy Command; '' for none. */
  #command = '';

  constructor(options: SettingsWindowOptions) {
    this.#o = options;
    const handle = (channel: string, fn: (...args: unknown[]) => unknown): void => {
      ipcMain.handle(channel, (event: IpcMainInvokeEvent, ...args: unknown[]) => {
        if (!this.#fromPage(event)) throw new Error('refused: not TeXforge’s settings window');
        return fn(...args);
      });
    };
    const on = (channel: string, fn: (...args: unknown[]) => void): void => {
      ipcMain.on(channel, (event: IpcMainEvent, ...args: unknown[]) => {
        if (this.#fromPage(event)) fn(...args);
      });
    };
    handle(SETTINGS_INVOKE.state, async (): Promise<SettingsWindowState> => {
      const model = await this.#model();
      const asked = this.#asked;
      this.#asked = null;
      const section = asked ?? this.#section;
      return { model, mac: process.platform === 'darwin', ...(section ? { section } : {}), ...(asked ? { asked } : {}) };
    });
    handle(SETTINGS_INVOKE.set, (id, value) => this.#set(id, value));
    handle(SETTINGS_INVOKE.action, async (id) => {
      if (id === 'clear-saved-typesetting' && this.#o.savedTypesetting) {
        await this.#o.savedTypesetting.clear();
        await this.#sendModel();
      }
    });
    on(SETTINGS_SEND.openFile, () => void openSettingsFile(this.#o.settings));
    on(SETTINGS_SEND.openHelp, (anchor) => {
      if (typeof anchor === 'string') this.#o.help.open(anchor);
    });
    on(SETTINGS_SEND.section, (id) => {
      if (isSectionId(id)) this.#section = id;
      this.#lookForModels();
    });
    on(SETTINGS_SEND.close, () => this.#win?.close());
    // the Themes part
    handle(SETTINGS_INVOKE.themes, () => this.#themes());
    handle(SETTINGS_INVOKE.searchThemes, (query) => this.#searchThemes(query));
    handle(SETTINGS_INVOKE.installTheme, (id) => this.#installTheme(id));
    handle(SETTINGS_INVOKE.installThemeFile, () => this.#installThemeFile());
    handle(SETTINGS_INVOKE.useTheme, (id) => this.#useTheme(id));
    handle(SETTINGS_INVOKE.removeTheme, (id) => this.#removeTheme(id));
    // the AI Side Bar part
    handle(SETTINGS_INVOKE.ai, () => this.#aiState());
    handle(SETTINGS_INVOKE.setAi, (field, value) => this.#setAi(field, value));
    handle(SETTINGS_INVOKE.setAiEntry, (id, field, value) => this.#setAiEntry(id, field, value));
    handle(SETTINGS_INVOKE.addAi, (kind) => this.#addAi(kind));
    handle(SETTINGS_INVOKE.removeAi, (id) => this.#removeAi(id));
    handle(SETTINGS_INVOKE.setAiKey, (id, server, key) => this.#setAiKey(id, server, key));
    handle(SETTINGS_INVOKE.checkAi, (id) => this.#checkAi(id));
    handle(SETTINGS_INVOKE.copyAiCommand, () => this.#copyCommand());
    // whatever changed the settings (this window, a menu, the file by hand), the form follows
    options.settings.onChange(() => {
      void this.#sendModel();
      this.#sendThemes();
      this.#sendAi();
      this.#lookForModels();
    });
    // a theme installed or removed: the part's list, and what Appearance says of the one in use
    options.themes?.store?.onChange(() => {
      void this.#sendModel();
      this.#sendThemes();
    });
    options.assistant?.onChange(() => void this.#sendModel());
  }

  /** The form, with what saved typesetting takes now. */
  async #model(): Promise<FormModel> {
    const size = this.#o.savedTypesetting ? await this.#o.savedTypesetting.size().catch(() => null) : null;
    const s = this.#o.settings.get();
    return settingsForm(s, { savedBytes: size, themeInUse: this.#installed(s.ui.colorTheme)?.name ?? null, ...(this.#o.assistant ? { assistant: this.#o.assistant.words() } : {}) });
  }

  async #sendModel(): Promise<void> {
    if (!this.window()) return;
    const model = await this.#model();
    const w = this.window();
    if (w) w.webContents.send(SETTINGS_EVENT.model, model);
  }

  /** The settings window, if open. */
  window(): BrowserWindow | null {
    return this.#win && !this.#win.isDestroyed() ? this.#win : null;
  }

  /** Open it, or bring it to the front; at a section if given (View → Appearance → Install VS Code Theme…). */
  open(section?: string): BrowserWindow {
    const existing = this.window();
    if (existing) {
      if (!this.#o.headless) {
        existing.show();
        existing.focus();
      }
      if (section) {
        this.#asked = section; // a page still loading is told with its state instead
        existing.webContents.send(SETTINGS_EVENT.show, section);
      }
      return existing;
    }
    this.#asked = section ?? null;
    const win = new BrowserWindow({
      ...windowIcon(), // Linux: TeXforge's icon (linux-icon.ts)
      // the side bar of sections and the widest section beside it (src/settings/settings.css)
      width: 800,
      height: 680,
      minWidth: 640,
      minHeight: 420,
      show: false,
      title: 'Settings',
      fullscreenable: false,
      maximizable: false,
      backgroundColor: nativeTheme.shouldUseDarkColors ? '#1e1f22' : '#f5f5f4',
      webPreferences: {
        preload: this.#o.preload,
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
        nodeIntegrationInWorker: false,
        nodeIntegrationInSubFrames: false,
        webSecurity: true,
        allowRunningInsecureContent: false,
        webviewTag: false,
        spellcheck: false,
        navigateOnDragDrop: false,
        safeDialogs: true,
        devTools: this.#o.devTools,
        backgroundThrottling: !this.#o.headless,
      },
    });
    this.#win = win;
    if (!this.#o.headless) win.once('ready-to-show', () => win.show());
    win.on('closed', () => {
      if (this.#win === win) this.#win = null;
    });
    void win.loadURL(`${APP_ORIGIN}/${SETTINGS_PAGE}`);
    return win;
  }

  async #set(id: unknown, value: unknown): Promise<SetResult> {
    if (typeof id !== 'string' || (typeof value === 'string' && value.length > SETTING_VALUE_MAX)) return { ok: false, message: 'This setting is not changed here.' };
    const checked = checkSetting(id, value);
    if (!checked.ok) return checked;
    await this.#o.settings.update((s) => applySetting(s, id, checked.value));
    return { ok: true };
  }

  // ---------------------------------------------------------------- the Themes part

  /** The installed theme `id`, if `id` is one. */
  #installed(id: unknown): InstalledTheme | null {
    if (typeof id !== 'string' || id === '' || id.length > THEME_TEXT_MAX) return null;
    return this.#o.themes?.store?.list().find((t) => t.id === id) ?? null;
  }

  #themes(): ThemesState {
    const store = this.#o.themes?.store;
    if (!store) return { installed: [], inUse: '', unavailable: NO_THEMES };
    const installed: ThemeRow[] = store.list().map(({ id, name, kind, source }) => ({ id, name, kind, source }));
    const chosen = this.#o.settings.get().ui.colorTheme;
    return { installed, inUse: installed.some((t) => t.id === chosen) ? chosen : '' };
  }

  #sendThemes(): void {
    this.window()?.webContents.send(SETTINGS_EVENT.themes, this.#themes());
  }

  /** Use the theme `id`; '' for TeXforge's own colours. */
  #choose(id: string): Promise<void> {
    return this.#o.settings.update((s) => (s.ui.colorTheme = id));
  }

  async #searchThemes(query: unknown): Promise<ThemeSearchResult> {
    if (typeof query !== 'string' || query.length > THEME_TEXT_MAX) return { ok: false, message: 'TeXforge cannot search for that.' };
    const words = query.trim();
    if (!words) return { ok: true, found: [] }; // nothing is sent for an empty search
    const marketplace = this.#o.themes?.marketplace;
    if (!marketplace) return { ok: false, message: NO_THEMES };
    try {
      const found = await marketplace.search(words);
      return { ok: true, found: found.map(({ extensionId, name, publisher, installs }) => ({ extensionId, name, publisher, installs })) };
    } catch (err) {
      return { ok: false, message: sentence(err, 'Could not reach the Marketplace.') };
    }
  }

  async #installTheme(extensionId: unknown): Promise<ThemeResult> {
    if (typeof extensionId !== 'string' || !extensionIdValid(extensionId)) return { ok: false, message: 'That is not the ID of an extension.' };
    return this.#install((store) => store.installExtension(extensionId));
  }

  /** Install from a file the user chooses here: the page names none. Cancelled: nothing is said. */
  #installThemeFile(): Promise<ThemeResult> {
    return this.#install(async (store) => {
      const file = await pickOpen(this.#o.headless, 'open-file', this.window(), {
        title: 'Install Colour Theme',
        buttonLabel: 'Install',
        properties: ['openFile'],
        filters: [{ name: 'VS Code colour themes', extensions: ['vsix', 'json', 'jsonc'] }],
      });
      if (file === null) return [];
      this.window()?.webContents.send(SETTINGS_EVENT.themeFile); // only now is anything installed
      return store.installFile(file);
    });
  }

  /** Install, and use the first theme installed. */
  async #install(install: (store: NonNullable<SettingsWindowThemes['store']>) => Promise<InstalledTheme[]>): Promise<ThemeResult> {
    const store = this.#o.themes?.store;
    if (!store) return { ok: false, message: NO_THEMES };
    try {
      const installed = await install(store);
      const first = installed[0];
      if (!first) return { ok: true };
      await this.#choose(first.id);
      return { ok: true, message: installed.length === 1 ? `Installed “${first.name}”.` : `Installed ${installed.length} themes; “${first.name}” is in use.` };
    } catch (err) {
      return { ok: false, message: sentence(err, 'Could not install that theme.') };
    }
  }

  async #useTheme(id: unknown): Promise<ThemeResult> {
    const store = this.#o.themes?.store;
    if (!store) return { ok: false, message: NO_THEMES };
    const theme = this.#installed(id);
    if (!theme && id !== '') return NOT_INSTALLED;
    // its file is read when it is first used: one that cannot be leaves the choice as it was
    if (theme && !store.get(theme.id)) return UNREADABLE;
    await this.#choose(theme?.id ?? '');
    return { ok: true };
  }

  /** Remove an installed theme; the one in use goes back to TeXforge's own colours. */
  async #removeTheme(id: unknown): Promise<ThemeResult> {
    const store = this.#o.themes?.store;
    if (!store) return { ok: false, message: NO_THEMES };
    const theme = this.#installed(id);
    if (!theme) return NOT_INSTALLED;
    try {
      await store.remove(theme.id);
      if (this.#o.settings.get().ui.colorTheme === theme.id) await this.#choose('');
      return { ok: true, message: `Removed “${theme.name}”.` };
    } catch (err) {
      return { ok: false, message: sentence(err, 'Could not remove that theme.') };
    }
  }

  // ---------------------------------------------------------------- the AI Side Bar part

  /** The side bar's settings, with what main reads beside them: files only, so nothing is sent. */
  #aiState(): AiPartState {
    const ai = this.#o.settings.get().ai;
    const omlxAddress = this.#o.ai?.omlx()?.address ?? null;
    const entries = partEntries(ai, omlxAddress, (server) => this.#o.ai?.hasKey(server) ?? false);
    return { entries, backend: ai.backend, tools: ai.tools, apa7Switch: ai.apa7Switch, omlxAddress, claudeModels: knownRows(ai.models['claude-code'] ?? '') };
  }

  /** The AI side bar's part may show something else than before (Claude Code has listed its models). */
  aiChanged(): void {
    this.#sendAi();
  }

  #sendAi(): void {
    const w = this.window();
    if (w) w.webContents.send(SETTINGS_EVENT.ai, this.#aiState());
  }

  /** The AI side bar's part is shown: its list names Claude Code's models with their versions. */
  #lookForModels(): void {
    if (this.window() && this.#section === AI_SECTION) this.#o.ai?.look();
  }

  #entry(id: unknown): AiBackendEntry | undefined {
    return this.#o.settings.get().ai.backends.find((b) => b.id === id);
  }

  async #setAi(field: unknown, value: unknown): Promise<AiSetResult> {
    const checked = checkAiSetting(field, value, this.#o.settings.get().ai);
    if (!checked.ok) return checked;
    await this.#o.settings.update((s) => applySetting(s, checked.id, checked.value));
    return { ok: true, state: this.#aiState() };
  }

  async #setAiEntry(id: unknown, field: unknown, value: unknown): Promise<AiSetResult> {
    const checked = checkAiEntry(this.#o.settings.get().ai, id, field, value);
    if (!checked.ok) return checked;
    await this.#o.settings.update((s) => setEntry(s.ai, checked.id, checked.field, checked.value));
    return { ok: true, state: this.#aiState() };
  }

  /** Add: the new entry is on, with nothing filled in. */
  async #addAi(kind: unknown): Promise<AiSetResult> {
    if (!(ADD_KINDS as readonly unknown[]).includes(kind)) return { ok: false, message: 'This setting is not changed here.' };
    const list = this.#o.settings.get().ai.backends;
    if (!canAdd(kind as AiAddKind, list)) return { ok: false, message: list.length >= AI_BACKENDS_MAX ? `The list holds at most ${AI_BACKENDS_MAX} backends.` : 'It is in the list already.' };
    const entry = newEntry(kind as AiAddKind, list);
    await this.#o.settings.update((s) => void (s.ai.backends = [...s.ai.backends, entry]));
    return { ok: true, state: this.#aiState(), added: entry.id };
  }

  /** Remove an entry, after a question that says what goes with it; Cancel is the default. */
  async #removeAi(id: unknown): Promise<AiSetResult> {
    const entry = this.#entry(id);
    if (!entry) return { ok: false, message: 'This backend is not in the list any more.' };
    const hasKey = (server: string): boolean => this.#o.ai?.hasKey(server) ?? false;
    const { key, favorites } = whatGoes(this.#o.settings.get().ai, entry.id, hasKey);
    const goes = ['the entry', ...(key ? [`the key saved for ${new URL(key).host}`] : []), ...(favorites ? [favorites === 1 ? 'its favorite model' : `its ${favorites} favorite models`] : [])];
    const answer = await ask(this.#o.headless, 'ai-remove', this.window(), {
      type: 'warning',
      message: `Remove ${entryName(entry)} from the list?`,
      detail: `This removes ${new Intl.ListFormat('en-US').format(goes)}.`,
      buttons: ['Remove', 'Cancel'],
      defaultId: 1,
      cancelId: 1,
    });
    if (answer !== 0) return { ok: true, state: this.#aiState() };
    // (the list may have changed while the question was asked)
    const server = whatGoes(this.#o.settings.get().ai, entry.id, hasKey).key;
    if (server) {
      try {
        this.#o.ai!.setKey(server, '');
      } catch (err) {
        return { ok: false, message: sentence(err, 'Could not remove the key.') };
      }
    }
    await this.#o.settings.update((s) => removeEntry(s.ai, entry.id));
    return { ok: true, state: this.#aiState() };
  }

  /** A key is kept only for an entry's server, which the page names as it shows it, and goes to no window again. */
  #setAiKey(id: unknown, server: unknown, key: unknown): AiSetResult {
    const ai = this.#o.ai;
    if (!ai) return { ok: false, message: 'TeXforge cannot keep a key here.' };
    const entry = this.#entry(id);
    const held = entry ? serverAddress(entry) : '';
    if (!held || server !== held) return { ok: false, message: 'That is not the server in the settings.' };
    const clean = typeof key === 'string' ? key.trim() : null;
    // it goes in a request's header: printable ASCII
    if (clean === null || clean.length > AI_KEY_MAX || !/^[\x20-\x7e]*$/.test(clean)) return { ok: false, message: `A key can have at most ${AI_KEY_MAX} characters, all of them plain printable ones.` };
    try {
      ai.setKey(held, clean);
    } catch (err) {
      return { ok: false, message: sentence(err, 'Could not save the key.') };
    }
    return { ok: true, state: this.#aiState() };
  }

  /** Check an entry, on or off. */
  async #checkAi(id: unknown): Promise<AiState> {
    const entry = this.#entry(id);
    const backend = typeof id === 'string' ? id : '';
    if (!entry) return { backend, ready: false, message: 'TeXforge cannot check that.' };
    const ai = this.#o.ai;
    if (!ai) return { backend, ready: false, message: 'TeXforge cannot check that here.' };
    let state: AiState;
    try {
      state = await ai.state(backend);
    } catch {
      state = { backend, ready: false, message: 'The check failed.' }; // an error's words could quote a request, the key in it
    }
    if (entry.kind === 'claude-code') this.#command = state.ready ? '' : (state.command ?? '');
    return state;
  }

  #copyCommand(): boolean {
    if (!this.#command) return false;
    clipboard.writeText(this.#command);
    return true;
  }

  #fromPage(event: IpcMainInvokeEvent | IpcMainEvent): boolean {
    const win = this.window();
    return win !== null && event.sender === win.webContents && event.senderFrame?.url === `${APP_ORIGIN}/${SETTINGS_PAGE}`;
  }
}
