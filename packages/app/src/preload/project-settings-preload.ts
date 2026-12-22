/**
 * The Project Settings window's preload (sandboxed, context-isolated): `window.projectSettings`,
 * the small API of shared/settings-window-api.ts, and nothing else. The page can name a key of
 * `.texforge.toml` and a value, or one of main's project commands (Allow Programs…, which asks the
 * user); main checks all of them (main/project-settings-window.ts). Bundled to
 * out/project-settings-preload.cjs; it may require only 'electron'.
 */

import { contextBridge, ipcRenderer } from 'electron';

import { PROJECT_SETTINGS_EVENT, PROJECT_SETTINGS_INVOKE, PROJECT_SETTINGS_SEND, SETTING_VALUE_MAX, type ProjectSettingsApi, type ProjectSettingsState } from '../shared/settings-window-api.ts';

const word = (v: unknown, max: number): string => (typeof v === 'string' ? v.slice(0, max) : '');
const value = (v: unknown): unknown => (typeof v === 'number' ? v : word(v, SETTING_VALUE_MAX + 1));

const api: ProjectSettingsApi = {
  state: () => ipcRenderer.invoke(PROJECT_SETTINGS_INVOKE.state),
  set: (id, v) => ipcRenderer.invoke(PROJECT_SETTINGS_INVOKE.set, word(id, 100), value(v)),
  openFile: () => ipcRenderer.send(PROJECT_SETTINGS_SEND.openFile),
  openHelp: (anchor) => ipcRenderer.send(PROJECT_SETTINGS_SEND.openHelp, word(anchor, 80)),
  action: (id) => ipcRenderer.invoke(PROJECT_SETTINGS_INVOKE.action, word(id, 40)),
  section: (id) => ipcRenderer.send(PROJECT_SETTINGS_SEND.section, word(id, 40)),
  close: () => ipcRenderer.send(PROJECT_SETTINGS_SEND.close),
  onState: (listener) => {
    ipcRenderer.on(PROJECT_SETTINGS_EVENT.state, (_e, s: ProjectSettingsState) => listener(s));
  },
};

contextBridge.exposeInMainWorld('projectSettings', api);
