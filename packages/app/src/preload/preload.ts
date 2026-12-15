/**
 * Preload (sandboxed, context-isolated): exposes `window.texforge`, the narrow API of
 * shared/api.ts, and hands the port to the core to the page. Nothing else from Electron or Node
 * reaches the page. Bundled to out/preload.cjs; a sandboxed preload may require only 'electron'.
 */

import { contextBridge, ipcRenderer } from 'electron';

import {
  CORE_PORT_MESSAGE,
  EVENT,
  INVOKE,
  SEND,
  type AppEvents,
  type CorePortMessage,
  type TexforgeApi,
} from '../shared/api.ts';
import { COMMANDS_INVOKE, COMMANDS_SEND } from '../shared/commands-api.ts';
import { PROJECT_TOOLS_INVOKE } from '../shared/project-tools-api.ts';
import { assistApi, spellingApi } from './assist-preload.ts';

type Listener = (payload: unknown) => void;
const listeners = new Map<string, Set<Listener>>();
/** Events whose last payload is replayed to a listener that subscribes late. */
const STICKY = new Set<string>(['core-state']);
const lastPayload = new Map<string, unknown>();

ipcRenderer.on(EVENT.app, (_event, name: string, payload: unknown) => {
  if (STICKY.has(name)) lastPayload.set(name, payload);
  for (const l of listeners.get(name) ?? []) {
    try {
      l(payload);
    } catch (err) {
      console.error(err);
    }
  }
});

// A MessagePort cannot cross the context bridge; it is posted to the page's own window, which
// is how Electron documents handing a port to a context-isolated page.
ipcRenderer.on(EVENT.corePort, (event, info: Omit<CorePortMessage, 'type'>) => {
  const message: CorePortMessage = { type: CORE_PORT_MESSAGE, generation: info.generation, core: info.core, reason: info.reason };
  window.postMessage(message, window.location.origin, event.ports);
});

const api: TexforgeApi = {
  project: {
    current: () => ipcRenderer.invoke(INVOKE.projectCurrent),
    openDialog: () => ipcRenderer.invoke(INVOKE.projectOpenDialog),
    openRecent: (root) => ipcRenderer.invoke(INVOKE.projectOpenRecent, root),
    recent: () => ipcRenderer.invoke(INVOKE.projectRecent),
    files: () => ipcRenderer.invoke(INVOKE.projectFiles),
    requestTrust: (kind) => ipcRenderer.invoke(INVOKE.projectRequestTrust, kind),
    outsideOptions: (p) => ipcRenderer.invoke(INVOKE.projectOutsideOptions, p),
    allowOutside: (p, scope) => ipcRenderer.invoke(INVOKE.projectAllowOutside, p, scope),
    outsideList: () => ipcRenderer.invoke(INVOKE.projectOutsideList),
    removeOutside: (p) => ipcRenderer.invoke(INVOKE.projectRemoveOutside, p),
    setWrapMode: (mode) => ipcRenderer.invoke(INVOKE.projectSetWrapMode, mode),
    exportDialog: () => ipcRenderer.invoke(INVOKE.projectExportDialog),
  },
  shell: {
    openExternal: (url) => ipcRenderer.invoke(INVOKE.shellOpenExternal, url),
    reveal: (path) => ipcRenderer.invoke(INVOKE.shellReveal, path),
  },
  fs: {
    read: (path) => ipcRenderer.invoke(INVOKE.fsRead, path),
    write: (path, text, format, expect) => ipcRenderer.invoke(INVOKE.fsWrite, path, text, format, expect),
  },
  settings: {
    get: () => ipcRenderer.invoke(INVOKE.settingsGet),
    set: (patch) => ipcRenderer.invoke(INVOKE.settingsSet, patch),
  },
  core: {
    connect: () => ipcRenderer.send(SEND.coreConnect),
  },
  window: {
    setDirty: (dirty) => ipcRenderer.send(SEND.windowSetDirty, dirty === true),
    closeAfterSave: () => ipcRenderer.send(SEND.windowCloseAfterSave),
    close: () => ipcRenderer.send(SEND.windowClose),
  },
  commands: {
    run: (id) => ipcRenderer.invoke(COMMANDS_INVOKE.run, id),
    menuItems: () => ipcRenderer.invoke(COMMANDS_INVOKE.menuItems),
    runMenuItem: (ref, label) => ipcRenderer.invoke(COMMANDS_INVOKE.runMenuItem, ref, label),
    menuCommand: (id) => ipcRenderer.invoke(COMMANDS_INVOKE.menuCommand, id),
    pickFile: (purpose) => ipcRenderer.invoke(COMMANDS_INVOKE.pickFile, purpose),
    saveLog: (name, text) => ipcRenderer.invoke(COMMANDS_INVOKE.saveLog, name, text),
    docFacts: (facts) => ipcRenderer.send(COMMANDS_SEND.docFacts, facts),
  },
  projectTools: {
    search: (request) => ipcRenderer.invoke(PROJECT_TOOLS_INVOKE.search, request),
    cancelSearch: () => ipcRenderer.invoke(PROJECT_TOOLS_INVOKE.cancelSearch),
    replace: (request) => ipcRenderer.invoke(PROJECT_TOOLS_INVOKE.replace, request),
    undoReplace: (path) => ipcRenderer.invoke(PROJECT_TOOLS_INVOKE.undoReplace, path),
    gitHead: (path, known) => ipcRenderer.invoke(PROJECT_TOOLS_INVOKE.gitHead, path, known),
    viewState: () => ipcRenderer.invoke(PROJECT_TOOLS_INVOKE.viewState),
    setViewState: (patch) => ipcRenderer.invoke(PROJECT_TOOLS_INVOKE.setViewState, patch),
    readInput: (name) => ipcRenderer.invoke(PROJECT_TOOLS_INVOKE.readInput, name),
  },
  assist: assistApi,
  spelling: spellingApi,
  on<K extends keyof AppEvents>(event: K, listener: (payload: AppEvents[K]) => void): () => void {
    const set = listeners.get(event) ?? new Set<Listener>();
    listeners.set(event, set);
    const l = listener as Listener;
    set.add(l);
    if (lastPayload.has(event)) {
      const payload = lastPayload.get(event);
      queueMicrotask(() => set.has(l) && l(payload));
    }
    return () => {
      set.delete(l);
    };
  },
};

contextBridge.exposeInMainWorld('texforge', api);
