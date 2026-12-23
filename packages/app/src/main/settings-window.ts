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
 * Security (docs/11 §3): sandboxed and context-isolated, its own minimal preload
 * (preload/settings-preload.ts), served from texforge://app under the same CSP. Its IPC is answered
 * only for its own page; it can set only the settings the form shows, each checked here.
 */

import { access } from 'node:fs/promises';

import { BrowserWindow, ipcMain, nativeTheme, shell, type IpcMainEvent, type IpcMainInvokeEvent } from 'electron';

import { APP_ORIGIN } from '../shared/api.ts';
import { isSectionId, SETTING_VALUE_MAX, SETTINGS_EVENT, SETTINGS_INVOKE, SETTINGS_PAGE, SETTINGS_SEND, type FormModel, type SetResult, type SettingsWindowState } from '../shared/settings-window-api.ts';
import type { HelpWindow } from './help.ts';
import { applySetting, checkSetting, settingsForm } from './settings-form.ts';
import type { UserSettingsStore } from './settings.ts';
import { windowIcon } from './linux-icon.ts';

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
}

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
    handle(SETTINGS_INVOKE.state, async (): Promise<SettingsWindowState> => ({ model: await this.#model(), mac: process.platform === 'darwin', ...(this.#section ? { section: this.#section } : {}) }));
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
    });
    on(SETTINGS_SEND.close, () => this.#win?.close());
    // whatever changed the settings (this window, a menu, the file by hand), the form follows
    options.settings.onChange(() => void this.#sendModel());
    options.assistant?.onChange(() => void this.#sendModel());
  }

  /** The form, with what saved typesetting takes now. */
  async #model(): Promise<FormModel> {
    const size = this.#o.savedTypesetting ? await this.#o.savedTypesetting.size().catch(() => null) : null;
    return settingsForm(this.#o.settings.get(), { savedBytes: size, ...(this.#o.assistant ? { assistant: this.#o.assistant.words() } : {}) });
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

  /** Open it, or bring it to the front. */
  open(): BrowserWindow {
    const existing = this.window();
    if (existing) {
      if (!this.#o.headless) {
        existing.show();
        existing.focus();
      }
      return existing;
    }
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

  #fromPage(event: IpcMainInvokeEvent | IpcMainEvent): boolean {
    const win = this.window();
    return win !== null && event.sender === win.webContents && event.senderFrame?.url === `${APP_ORIGIN}/${SETTINGS_PAGE}`;
  }
}
