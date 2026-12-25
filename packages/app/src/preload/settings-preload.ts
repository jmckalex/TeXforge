/**
 * The Settings window's preload (sandboxed, context-isolated): `window.settingsWindow`, the small
 * API of shared/settings-window-api.ts, and nothing else. The page can name a setting and a value,
 * one of the window's buttons (Clear, for saved typesetting), for colour themes the words of a
 * Marketplace search and the ID of an extension or theme, and for the AI side bar one of its
 * settings and a value, an entry of its list of backends by ID with a field and a value, one to add
 * or remove, a key to keep for an entry's server, and which entry to check; main checks them
 * (main/settings-window.ts). Bundled to out/settings-preload.cjs; it may require only 'electron'.
 */

import { contextBridge, ipcRenderer } from 'electron';

import {
  AI_KEY_MAX,
  SETTING_VALUE_MAX,
  SETTINGS_EVENT,
  SETTINGS_INVOKE,
  SETTINGS_SEND,
  THEME_TEXT_MAX,
  type AiPartState,
  type FormModel,
  type SettingsWindowApi,
  type ThemesState,
} from '../shared/settings-window-api.ts';

const word = (v: unknown, max: number): string => (typeof v === 'string' ? v.slice(0, max) : '');
const value = (v: unknown): unknown => (typeof v === 'boolean' || typeof v === 'number' ? v : word(v, SETTING_VALUE_MAX + 1));
// a theme's words for main to check: what is not a string stays none (never '', which would mean
// TeXforge's own colours), and one too long stays too long
const themeWord = (v: unknown): string | null => (typeof v === 'string' ? v.slice(0, THEME_TEXT_MAX + 1) : null);
// a key likewise: '' would remove the one saved
const keyWord = (v: unknown): string | null => (typeof v === 'string' ? v.slice(0, AI_KEY_MAX + 1) : null);

const api: SettingsWindowApi = {
  state: () => ipcRenderer.invoke(SETTINGS_INVOKE.state),
  set: (id, v) => ipcRenderer.invoke(SETTINGS_INVOKE.set, word(id, 100), value(v)),
  openFile: () => ipcRenderer.send(SETTINGS_SEND.openFile),
  openHelp: (anchor) => ipcRenderer.send(SETTINGS_SEND.openHelp, word(anchor, 80)),
  action: (id) => ipcRenderer.invoke(SETTINGS_INVOKE.action, word(id, 40)),
  section: (id) => ipcRenderer.send(SETTINGS_SEND.section, word(id, 40)),
  close: () => ipcRenderer.send(SETTINGS_SEND.close),
  onModel: (listener) => {
    ipcRenderer.on(SETTINGS_EVENT.model, (_e, m: FormModel) => listener(m));
  },
  onShow: (listener) => {
    ipcRenderer.on(SETTINGS_EVENT.show, (_e, section: string) => listener(section));
  },
  themes: () => ipcRenderer.invoke(SETTINGS_INVOKE.themes),
  searchThemes: (query) => ipcRenderer.invoke(SETTINGS_INVOKE.searchThemes, themeWord(query)),
  installTheme: (extensionId) => ipcRenderer.invoke(SETTINGS_INVOKE.installTheme, themeWord(extensionId)),
  installThemeFile: () => ipcRenderer.invoke(SETTINGS_INVOKE.installThemeFile),
  useTheme: (id) => ipcRenderer.invoke(SETTINGS_INVOKE.useTheme, themeWord(id)),
  removeTheme: (id) => ipcRenderer.invoke(SETTINGS_INVOKE.removeTheme, themeWord(id)),
  onThemes: (listener) => {
    ipcRenderer.on(SETTINGS_EVENT.themes, (_e, state: ThemesState) => listener(state));
  },
  onThemeFileChosen: (listener) => {
    ipcRenderer.on(SETTINGS_EVENT.themeFile, () => listener());
  },
  ai: () => ipcRenderer.invoke(SETTINGS_INVOKE.ai),
  setAi: (field, v) => ipcRenderer.invoke(SETTINGS_INVOKE.setAi, word(field, 20), value(v)),
  setAiEntry: (id, field, v) => ipcRenderer.invoke(SETTINGS_INVOKE.setAiEntry, word(id, 40), word(field, 20), value(v)),
  addAi: (kind) => ipcRenderer.invoke(SETTINGS_INVOKE.addAi, word(kind, 20)),
  removeAi: (id) => ipcRenderer.invoke(SETTINGS_INVOKE.removeAi, word(id, 40)),
  setAiKey: (id, server, key) => ipcRenderer.invoke(SETTINGS_INVOKE.setAiKey, word(id, 40), word(server, SETTING_VALUE_MAX), keyWord(key)),
  checkAi: (id) => ipcRenderer.invoke(SETTINGS_INVOKE.checkAi, word(id, 40)),
  copyAiCommand: () => ipcRenderer.invoke(SETTINGS_INVOKE.copyAiCommand),
  onAi: (listener) => {
    ipcRenderer.on(SETTINGS_EVENT.ai, (_e, state: AiPartState) => listener(state));
  },
};

contextBridge.exposeInMainWorld('settingsWindow', api);
