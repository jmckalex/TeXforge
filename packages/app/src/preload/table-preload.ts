/**
 * A table window's preload (sandboxed, context-isolated; main/table-window.ts, docs/25 §5):
 * `window.table`, the small API of shared/table-api.ts, and the port to the table session, which
 * main hands over and this posts to the page (a MessagePort cannot cross the context bridge). The
 * page can send Apply with its text, base and the packages its edits need; ask for Import (main
 * shows the dialog and reads the file) and Export (main shows the dialog and writes the text);
 * say whether it has edits not applied, which view it shows and what its own menu shows
 * (booleans); ask the project window's Rename for its label (two keys); and close. It hears its menu's commands (names from a fixed list). It names no file
 * path, window or session. Bundled to out/table-preload.cjs; it may require only 'electron'.
 */

import { contextBridge, ipcRenderer } from 'electron';

import { CORE_PORT_MESSAGE, EVENT, type CorePortMessage } from '../shared/api.ts';
import { TABLE_WINDOW_EVENT, TABLE_WINDOW_INVOKE, TABLE_WINDOW_SEND, type TableWindowApi } from '../shared/table-api.ts';
import { isTableCommand } from '../shared/table-menu-api.ts';

ipcRenderer.on(EVENT.corePort, (event, info: Omit<CorePortMessage, 'type'>) => {
  const message: CorePortMessage = { type: CORE_PORT_MESSAGE, generation: info.generation, core: info.core, reason: info.reason, slot: 0 };
  window.postMessage(message, window.location.origin, event.ports);
});

const text = (v: unknown): string => (typeof v === 'string' ? v : '');
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

const api: TableWindowApi = {
  state: () => ipcRenderer.invoke(TABLE_WINDOW_INVOKE.state),
  ready: () => ipcRenderer.invoke(TABLE_WINDOW_INVOKE.ready),
  apply: (t, base, packages) => ipcRenderer.invoke(TABLE_WINDOW_INVOKE.apply, text(t), text(base), list(packages)),
  importFile: (kind) => ipcRenderer.invoke(TABLE_WINDOW_INVOKE.importFile, text(kind)),
  exportFile: (kind, t) => ipcRenderer.invoke(TABLE_WINDOW_INVOKE.exportFile, text(kind), text(t)),
  pending: (pending) => ipcRenderer.send(TABLE_WINDOW_SEND.pending, pending === true),
  close: () => ipcRenderer.send(TABLE_WINDOW_SEND.close),
  view: (view) => ipcRenderer.send(TABLE_WINDOW_SEND.view, text(view)),
  renameLabel: (key, to) => ipcRenderer.send(TABLE_WINDOW_SEND.renameLabel, text(key), text(to)),
  onApplyAndClose: (listener) => {
    ipcRenderer.on(TABLE_WINDOW_EVENT.applyAndClose, () => listener());
  },
  menuState: (state) => ipcRenderer.send(TABLE_WINDOW_SEND.menu, state),
  onCommand: (listener) => {
    ipcRenderer.on(TABLE_WINDOW_EVENT.command, (_e, command: unknown, byKey: unknown) => {
      if (isTableCommand(command)) listener(command, byKey === true);
    });
  },
};

contextBridge.exposeInMainWorld('table', api);
