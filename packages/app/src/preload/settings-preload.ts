/**
 * The Settings window's preload (sandboxed, context-isolated): `window.settingsWindow`, the small
 * API of shared/settings-window-api.ts, and nothing else. The page can name a setting and a value;
 * main checks both (main/settings-window.ts). Bundled to out/settings-preload.cjs; it may require
 * only 'electron'.
 */

import { contextBridge, ipcRenderer } from 'electron';

import { SETTING_VALUE_MAX, SETTINGS_EVENT, SETTINGS_INVOKE, SETTINGS_SEND, type FormModel, type SettingsWindowApi } from '../shared/settings-window-api.ts';

const word = (v: unknown, max: number): string => (typeof v === 'string' ? v.slice(0, max) : '');
const value = (v: unknown): unknown => (typeof v === 'boolean' || typeof v === 'number' ? v : word(v, SETTING_VALUE_MAX + 1));

const api: SettingsWindowApi = {
  state: () => ipcRenderer.invoke(SETTINGS_INVOKE.state),
  set: (id, v) => ipcRenderer.invoke(SETTINGS_INVOKE.set, word(id, 100), value(v)),
  openFile: () => ipcRenderer.send(SETTINGS_SEND.openFile),
  openHelp: (anchor) => ipcRenderer.send(SETTINGS_SEND.openHelp, word(anchor, 80)),
  close: () => ipcRenderer.send(SETTINGS_SEND.close),
  onModel: (listener) => {
    ipcRenderer.on(SETTINGS_EVENT.model, (_e, m: FormModel) => listener(m));
  },
};

contextBridge.exposeInMainWorld('settingsWindow', api);
