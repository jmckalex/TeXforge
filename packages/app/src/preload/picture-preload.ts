/**
 * A picture window's preload (sandboxed, context-isolated; main/picture-window.ts, docs/22 §3.2):
 * `window.picture`, the small API of shared/picture-api.ts, and the port to the picture session,
 * which main hands over and this posts to the page (a MessagePort cannot cross the context
 * bridge). The page can send Apply with its text, base, libraries, the layers' preamble lines, the
 * named styles' intents and new colours for the preamble, a new picture's figure and its data
 * files' texts (main checks them); Save as Figure File… with a name; ask for a data file a plot
 * names (the project window reads it); whether it has edits not applied and what its own menu shows
 * (booleans); and close. It hears its menu's commands (names from a fixed list). It names no file
 * path, window or session. Bundled to out/picture-preload.cjs; it may require only 'electron'.
 */

import { contextBridge, ipcRenderer } from 'electron';

import { CORE_PORT_MESSAGE, EVENT, type CorePortMessage } from '../shared/api.ts';
import { PICTURE_WINDOW_EVENT, PICTURE_WINDOW_INVOKE, PICTURE_WINDOW_SEND, type PictureWindowApi } from '../shared/picture-api.ts';
import { isPictureCommand } from '../shared/picture-menu-api.ts';

ipcRenderer.on(EVENT.corePort, (event, info: Omit<CorePortMessage, 'type'>) => {
  const message: CorePortMessage = { type: CORE_PORT_MESSAGE, generation: info.generation, core: info.core, reason: info.reason, slot: 0 };
  window.postMessage(message, window.location.origin, event.ports);
});

const text = (v: unknown): string => (typeof v === 'string' ? v : '');
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

const api: PictureWindowApi = {
  state: () => ipcRenderer.invoke(PICTURE_WINDOW_INVOKE.state),
  ready: () => ipcRenderer.invoke(PICTURE_WINDOW_INVOKE.ready),
  apply: (t, base, extra) =>
    ipcRenderer.invoke(
      PICTURE_WINDOW_INVOKE.apply,
      text(t),
      text(base),
      extra ? { libraries: extra.libraries, preamble: extra.preamble, wrap: extra.wrap, styles: list(extra.styles), colours: list(extra.colours), ...(extra.files ? { files: extra.files } : {}) } : null,
    ),
  saveFigure: (name, t, base, libraries, preamble, more) =>
    ipcRenderer.invoke(PICTURE_WINDOW_INVOKE.figure, text(name), text(t), text(base), list(libraries), list(preamble), { styles: list(more?.styles), colours: list(more?.colours) }),
  readData: (path) => ipcRenderer.invoke(PICTURE_WINDOW_INVOKE.readData, text(path)),
  pending: (pending) => ipcRenderer.send(PICTURE_WINDOW_SEND.pending, pending === true),
  close: () => ipcRenderer.send(PICTURE_WINDOW_SEND.close),
  onApplyAndClose: (listener) => {
    ipcRenderer.on(PICTURE_WINDOW_EVENT.applyAndClose, () => listener());
  },
  menuState: (state) => ipcRenderer.send(PICTURE_WINDOW_SEND.menu, state),
  onCommand: (listener) => {
    ipcRenderer.on(PICTURE_WINDOW_EVENT.command, (_e, command: unknown, byKey: unknown) => {
      if (isPictureCommand(command)) listener(command, byKey === true);
    });
  },
};

contextBridge.exposeInMainWorld('picture', api);
