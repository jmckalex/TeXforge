/**
 * Electron main process (docs/02 §1, docs/11 §2–3): windows, menus, dialogs; starts the core;
 * owns nothing live. Bundled to out/main.cjs.
 */

import { statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { app, safeStorage, session, type Session } from 'electron';

import { APP_ORIGIN } from '../shared/api.ts';
import { AI_SECTION } from '../shared/settings-window-api.ts';
import { createKeyStore } from './ai/key-store.ts';
import { readOmlx } from './ai/omlx.ts';
import { registerAi } from './ai/service.ts';
import { handleAppScheme, registerAppScheme } from './app-protocol.ts';
import { CoreHost } from './core-host.ts';
import { holdQuit } from './quit-hold.ts';
import { savedTypesettingControl, savedTypesettingDir, savedTypesettingSize } from './saved-typesetting.ts';
import { sessionBudget } from './session-memory.ts';
import { registerIpc, requestTrust } from './ipc.ts';
import { foldersFromArgv, readLaunch } from './launch.ts';
import { installMenu } from './menu.ts';
import { registerCommandIpc } from './commands-ipc.ts';
import { registerProjectTools } from './project-tools/index.ts';
import { registerRename } from './rename.ts';
import { registerBibFetch } from './bib-fetch.ts';
import { registerSnippets } from './snippets.ts';
import { applySpellcheck, registerAssist, spellDownloadAllowed } from './assist/index.ts';
import { chktexDir } from './assist/chktex-service.ts';
import { registerBibTools } from './bib-tools.ts';
import { HelpWindow } from './help.ts';
import { PackageDocsManager } from './package-docs.ts';
import { PictureWindows } from './picture-window.ts';
import { TableWindows } from './table-window.ts';
import { TexFilesManager } from './tex-files.ts';
import { PaletteManager } from './palette.ts';
import { BibPanelManager } from './bib-panel.ts';
import { ReportWindow } from './report.ts';
import { SettingsWindow } from './settings-window.ts';
import { ProjectSettingsManager } from './project-settings-window.ts';
import { setMainCommandContext } from './registry-menu.ts';
import { lockResources } from './packaged-resources.ts';
import { refuseDebugging, refuseUnsandboxed, UNSANDBOXED_REFUSAL } from './release-guard.ts';
import { editsLinkedBibs, UserSettingsStore } from './settings.ts';
import { registerUpdates } from './updates.ts';
import { WindowManager } from './windows.ts';
import { engineScanner } from './engine-scan.ts';
import { memorySwitches } from './chromium-switches.ts';
import { coreDataDir } from './data-dir.ts';
import { windowIcon } from './linux-icon.ts';
import { isMcpLaunch, startMcpMode } from './mcp-mode.ts';
import { AssistantGrants } from './assistant/grants.ts';
import { AssistantServer } from './assistant/server.ts';
import { openRequestOf } from './open-request.ts';
import { applyColorThemes } from './themes/apply.ts';
import { createMarketplace } from './themes/marketplace.ts';
import { ThemeStore } from './themes/store.ts';

// A release build exposes no debugging endpoint: --remote-debugging-port/-pipe quit it at once (release-guard.ts).
if (app.isPackaged && refuseDebugging((s) => app.commandLine.hasSwitch(s), process.execPath)) process.exit(1);
// Windows and Linux: nor does it run without Chromium's sandbox (release-guard.ts).
if (app.isPackaged && refuseUnsandboxed((s) => app.commandLine.hasSwitch(s))) {
  console.error(`texforge: ${UNSANDBOXED_REFUSAL}`);
  process.exit(1);
}
// Packaged: the core's engine, tools and data come from Contents/Resources/tex only (no override).
if (app.isPackaged) lockResources(process.env, process.resourcesPath);
const launch = readLaunch(process.argv, process.env, app.isPackaged);
if (launch.userData) app.setPath('userData', launch.userData);
// Before the app is ready, so that the GPU process starts with them (chromium-switches.ts).
for (const [name, value] of memorySwitches(process.env)) app.commandLine.appendSwitch(name, value);
// Headless: no Dock icon and no activation, from the first moment.
if (launch.headless && process.platform === 'darwin') app.setActivationPolicy('accessory');
registerAppScheme();

let windows: WindowManager | null = null;
let core: CoreHost | null = null;
let assistant: AssistantServer | null = null;
/** How long quitting waits for the core's sessions to save their typesetting. */
const CORE_FLUSH_MS = 5000;
/** How long quitting waits for settings.json to be written. */
const SETTINGS_WRITE_MS = 2000;

/** The renderer may load nothing from the network or the disk: everything comes from texforge://. */
function lockDown(ses: Session): void {
  ses.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  ses.setPermissionCheckHandler(() => false);
  ses.webRequest.onBeforeRequest(
    { urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*', 'ftp://*/*', 'file://*/*'] },
    // the one exception: off the Mac, with spelling on, Chromium's Hunspell dictionaries (main/assist/spelling.ts)
    (details, callback) => callback({ cancel: !spellDownloadAllowed(details.url) }),
  );
}

app.on('web-contents-created', (_event, contents) => {
  contents.on('will-navigate', (e) => e.preventDefault());
  contents.on('will-redirect', (e) => e.preventDefault());
  contents.on('will-attach-webview', (e) => e.preventDefault());
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
});

if (isMcpLaunch(process.env)) {
  // Contents/Resources/bin/texforge-mcp: the MCP server for an AI assistant, no window (mcp-mode.ts, docs/23)
  startMcpMode(launch.userData);
} else if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', (_event, argv, cwd) => {
    if (!windows) return;
    // a file of a project at a line: an AI assistant's open_in_app (open-request.ts)
    const asked = openRequestOf(argv);
    if (asked) {
      void windows.openFile(asked.file, null, { line: asked.line, root: asked.root });
      return;
    }
    const folders = foldersFromArgv(argv, app.isPackaged, cwd);
    if (folders.length === 0) {
      const w = windows.all()[0];
      if (w && !launch.headless) w.win.show();
      return;
    }
    for (const f of folders) void windows.openFolder(f, null);
  });

  app.on('before-quit', () => windows?.setQuitting(true));
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin' || launch.headless) app.quit();
  });
  // Quitting: the core closes every session first, each saving its typesetting (a moment at most:
  // core-host.ts `flush`), then stops.
  let coreFlushed = false;
  holdQuit(app, {
    busy: () => core !== null && core.pid !== undefined && !coreFlushed,
    idle: () => (core ? core.flush(CORE_FLUSH_MS) : Promise.resolve()).finally(() => (coreFlushed = true)),
    maxMs: CORE_FLUSH_MS + 500,
  });
  app.on('quit', () => {
    // an AI assistant's socket goes with the app (assistant/server.ts)
    assistant?.stop();
    core?.stop();
  });
  // macOS: a .tex file or a folder opened with TeXforge (Finder, the Dock, `open -a`) opens its
  // project, the folder itself or the one holding the file; queued until the windows exist.
  const opened: string[] = [];
  app.on('open-file', (event, file) => {
    event.preventDefault();
    const folder = statSync(file, { throwIfNoEntry: false })?.isDirectory() ? file : path.dirname(file);
    if (windows) void windows.openFolder(folder, null);
    else opened.push(folder);
  });

  void app.whenReady().then(async () => {
    // Off the Mac, no spelling dictionary until spelling is turned on (assist/spelling.ts): before
    // any window, and before the settings are read, so that a first start asks Google for nothing.
    applySpellcheck(session.defaultSession, false);
    lockDown(session.defaultSession);
    handleAppScheme(path.join(__dirname, 'renderer'));

    const userData = app.getPath('userData');
    // the core's data: userData on a Mac; off it, the platform's local data folder (data-dir.ts)
    const dataDir = coreDataDir({ platform: process.platform, userData, userDataGiven: launch.userData !== null, env: process.env, home: os.homedir() });
    // the per-user tree the session reads, for what a preamble's packages need (engine-scan.ts)
    engineScanner.configure({ dataDir });
    const settings = await UserSettingsStore.load(userData);
    // A quit waits for a write of the settings: what is being typed in Settings… is handed over as
    // its window closes, and the process would end before settings.json is written.
    holdQuit(app, { busy: () => settings.isWriting(), idle: () => settings.writesEnded(), maxMs: SETTINGS_WRITE_MS });
    for (const p of settings.loadProblems) console.warn(`texforge settings: ${p}`);

    // VS Code colour themes (main/themes/): those installed are in themes/ beside settings.json, and
    // the one in use goes into every window: set up before the first window, whose light or dark it decides
    const marketplace = createMarketplace({ version: app.getVersion(), headless: launch.headless });
    const themes = await ThemeStore.load(path.join(path.dirname(settings.file), 'themes'), marketplace).catch((err: Error) => {
      console.warn(`texforge themes: ${err.message}`);
      return null;
    });
    applyColorThemes({ settings, themes });

    const coreHost = new CoreHost({
      modulePath: path.join(__dirname, 'core.cjs'),
      dataDir,
      broadcast: (state) => windows?.broadcast('core-state', state),
      log: (line) => console.log(`texforge: ${line}`),
      budget: sessionBudget(os.totalmem()),
      savedTypesetting: () => savedTypesettingControl(settings.get()),
    });
    core = coreHost;
    settings.onChange(() => coreHost.savedTypesettingChanged());
    const wm = new WindowManager({
      preload: path.join(__dirname, 'preload.cjs'),
      headless: launch.headless,
      settings,
      core: coreHost,
      devTools: !app.isPackaged,
      themes,
    });
    windows = wm;
    wm.onQuitRequest(() => app.quit());

    const trust = (record: Parameters<typeof requestTrust>[2], kind: Parameters<typeof requestTrust>[3]) =>
      requestTrust(wm, settings, record, kind);
    let helpWindow: HelpWindow | null = null;
    registerIpc({ windows: wm, settings, core: coreHost, requestTrust: trust, openHelp: (anchor) => helpWindow?.open(anchor) });
    // An AI assistant connected to a project's window (docs/23 §8): a user-only socket (a named pipe on
    // Windows) and a key in the data folder, while the setting is on. The AI side bar works through it too.
    const assistantGrants = new AssistantGrants(path.dirname(settings.file));
    const assistantServer = new AssistantServer({ windows: wm, settings, grants: assistantGrants, dataDir, userData, headless: launch.headless, log: (line) => console.log(`texforge: ${line}`) });
    assistant = assistantServer;
    // tests (e2e:mcp-live): where the socket and the endpoint file are, whether it listens, and a
    // ticket for the AI side bar's server of the window with a project (docs/23 §9)
    if (launch.headless) (globalThis as { texforgeAssistant?: unknown }).texforgeAssistant = { socket: assistantServer.socketPath, endpointFile: assistantServer.endpointFile, status: () => assistantServer.status, ticket: (root: string) => assistantServer.ticketFor(wm.all().find((r) => r.project?.root === root)!) };
    // the AI side bar (docs/27-ai-side-bar.md): the models' side; server keys, encrypted, beside settings.json
    const keys = createKeyStore({ file: path.join(path.dirname(settings.file), 'ai-keys.json'), headless: launch.headless, safeStorage });
    const ai = registerAi({ windows: wm, settings, keys, version: app.getVersion(), assistant: assistantServer, openSettings: (part) => settingsWindow.open(part ?? AI_SECTION), modelsChanged: () => settingsWindow.aiChanged() });
    // editing assistance: bibliographies for completion, dropped and pasted images, spelling (handover/editor-assist.md)
    const assist = registerAssist({
      windows: wm, settings, headless: launch.headless, workerFile: path.join(__dirname, 'bib-worker.cjs'), dataDir,
      // the lint: ChkTeX in its worker thread (assist/chktex-service.ts)
      chktex: { dir: chktexDir(app.isPackaged, process.resourcesPath, process.env, __dirname), workerFile: path.join(__dirname, 'chktex-worker.cjs') },
    });
    // Project → Extract Cited References…: the cited entries' .bib, read like the panel's (bib-tools.ts)
    registerBibTools({ windows: wm, bibs: assist.bibs, headless: launch.headless });
    // the command registry's main side: the symbol palette, the bibliography panel, main's commands, their IPC (docs/11 §5a–b)
    const palette = new PaletteManager({ windows: wm, settings, preload: path.join(__dirname, 'palette-preload.cjs'), devTools: !app.isPackaged });
    const bibPanel = new BibPanelManager({ windows: wm, settings, preload: path.join(__dirname, 'bib-panel-preload.cjs'), devTools: !app.isPackaged, source: assist.panel });
    // Help → TeXforge Help: the help's own window (help.ts; the page is made by src/help/build.ts)
    const help = new HelpWindow({ headless: launch.headless, devTools: !app.isPackaged, version: app.getVersion() });
    helpWindow = help;
    // Help → Report a Problem…: the facts for a bug report, which the user sends (report.ts)
    // Help → Package Documentation…: manuals from the TeX installation, each in a window of its own (package-docs.ts)
    const docs = new PackageDocsManager({ windows: wm, preload: path.join(__dirname, 'docs-preload.cjs'), pagesWorker: path.join(__dirname, 'docs-worker.cjs'), headless: launch.headless, devTools: !app.isPackaged });
    // Edit → Edit Picture: a TikZ picture in a window of its own, typeset in the paper (picture-window.ts, docs/22 §3)
    // its own menu: Help → TikZ Pictures Help, TeXforge → Settings… (picture-menu.ts)
    const pictures = new PictureWindows({
      windows: wm,
      core: coreHost,
      preload: path.join(__dirname, 'picture-preload.cjs'),
      headless: launch.headless,
      devTools: !app.isPackaged,
      openHelp: (anchor) => help.open(anchor),
      openSettings: () => settingsWindow.open(),
    });
    // tests (e2e:picture): the picture windows open and their sessions in the core
    if (launch.headless) (globalThis as { texforgePictures?: unknown }).texforgePictures = { windows: () => pictures.all().length, sessions: () => coreHost.pictureSessions, forwarded: () => pictures.forwarded };
    // Edit → Table → Edit Table: a table in a window of its own, typeset in the paper (table-window.ts, docs/25 §5)
    const tables = new TableWindows({
      windows: wm,
      core: coreHost,
      preload: path.join(__dirname, 'table-preload.cjs'),
      headless: launch.headless,
      devTools: !app.isPackaged,
      openHelp: (anchor) => help.open(anchor),
      openSettings: () => settingsWindow.open(),
    });
    // tests (e2e:table-window): the table windows open and their sessions in the core
    if (launch.headless) (globalThis as { texforgeTables?: unknown }).texforgeTables = { windows: () => tables.all().length, sessions: () => coreHost.tableSessions, forwarded: () => tables.forwarded };
    // files of the TeX installation for the editor's read-only tabs (docs/11 §5h)
    new TexFilesManager({ windows: wm });
    const report = new ReportWindow({ windows: wm, core: coreHost, preload: path.join(__dirname, 'report-preload.cjs'), headless: launch.headless, devTools: !app.isPackaged, version: app.getVersion() });
    // TeXforge → Settings… and Project → Project Settings…: the settings as forms (settings-window.ts, project-settings-window.ts)
    const settingsWindow = new SettingsWindow({
      settings,
      preload: path.join(__dirname, 'settings-preload.cjs'),
      headless: launch.headless,
      devTools: !app.isPackaged,
      help,
      savedTypesetting: { size: () => savedTypesettingSize(savedTypesettingDir(dataDir)), clear: () => coreHost.clearSavedTypesetting() },
      themes: { store: themes, marketplace },
      ai: { state: ai.state, hasKey: (address) => keys.has(address), setKey: (address, key) => (keys.set(address, key), ai.keyChanged(address)), omlx: () => readOmlx(), look: ai.look },
      assistant: { words: () => assistantServer.words(), onChange: (f) => assistantServer.onStatus(f) },
    });
    const projectSettings = new ProjectSettingsManager({
      windows: wm, settings, preload: path.join(__dirname, 'project-settings-preload.cjs'), devTools: !app.isPackaged, help, requestTrust: trust,
      // the project's answer about assistants: shown, and forgotten on request (never given here)
      assistant: {
        answer: (root) => assistantGrants.answer(root),
        forget: (root) => {
          assistantGrants.forget(root);
          assistantServer.disconnect(null, 'withdrawn', root);
        },
        onChange: (f) => assistantGrants.onChange(f),
      },
    });
    setMainCommandContext({ windows: wm, settings, palette, bibPanel, help, report, docs, projectSettings });
    registerCommandIpc({ windows: wm, palette, bibPanel });
    // Find in Project, change marks from git, the preview's view per project (handover/project-tools.md)
    // The last session's pages are a cache: with the core's data (data-dir.ts), out of Windows' roaming profile.
    registerProjectTools({ windows: wm, settings, dir: path.dirname(settings.file), dataDir, workerFile: path.join(__dirname, 'project-search-worker.cjs') });
    // Edit → Rename Label or Citation Key…: bibliographies outside the project, read and (asked first) changed (rename.ts)
    registerRename({ windows: wm, bibs: assist.bibs, headless: launch.headless, editsLinkedBibs: () => editsLinkedBibs(settings.get()) });
    // Add Entry from DOI or arXiv…: the ID alone, to doi.org or arXiv, from a session of its own (bib-fetch.ts)
    registerBibFetch({ windows: wm, version: app.getVersion(), headless: launch.headless });
    // snippet files, TeXforge's own, the user's and the project's, watched; the Scripts menu (docs/18)
    registerSnippets({ windows: wm, userDir: path.join(path.dirname(settings.file), 'snippets'), builtinFile: path.join(__dirname, 'snippets', 'latex.snippets'), headless: launch.headless });
    // About TeXforge (the app menu): version, licence, and where the notices are (docs/11 §6).
    const notices = app.isPackaged ? process.resourcesPath : 'the repository';
    const credits = `Free software under the GNU AGPL, version 3 or later (LICENSE). Third-party components and their licences: NOTICES and LICENSES.chromium.html, in ${notices}.`;
    app.setAboutPanelOptions({
      applicationName: 'TeXforge',
      applicationVersion: app.getVersion(),
      credits,
      // Help → About on Linux: its panel shows no credits, so the same words go in its copyright line
      // (Windows' message box shows the credits; macOS's panel as ever), and it shows GTK's
      // missing-image icon unless given a file (linux-icon.ts)
      ...(process.platform === 'linux' ? { copyright: credits, ...(windowIcon().icon ? { iconPath: windowIcon().icon } : {}) } : {}),
    });
    // Check for Updates… and the automatic check (updates.ts): GitHub's latest release, nothing else
    const updates = registerUpdates({ windows: wm, settings, dir: userData, version: app.getVersion(), headless: launch.headless, automatic: app.isPackaged });
    installMenu({ windows: wm, core: coreHost, dev: !app.isPackaged, requestTrust: trust, settings, checkForUpdates: (win) => void updates.checkNow(win), openSettings: (section) => settingsWindow.open(section), openProjectSettings: (r, focus) => void projectSettings.open(r, focus), docsCommand: (win, id) => docs.command(win, id), themes, windowMenu: {
        focused: () => pictures.focusedMenu() ?? tables.focusedMenu(),
        onChange: (fn) => {
          pictures.onMenuChange(fn);
          tables.onMenuChange(fn);
        },
        restore: () => {
          pictures.restoreMenus();
          tables.restoreMenus();
        },
      } });

    coreHost.start();
    void assistantServer.start();
    if (launch.folders.length > 0) {
      for (const f of launch.folders) await wm.openFolder(f, null);
    }
    for (const f of opened.splice(0)) await wm.openFolder(f, null);
    const asked = openRequestOf(process.argv);
    if (asked) await wm.openFile(asked.file, null, { line: asked.line, root: asked.root });
    if (wm.all().length === 0) wm.create();

    app.on('activate', () => {
      if (wm.all().length === 0) wm.create();
    });
    console.log(`texforge: ready (${APP_ORIGIN}, user data ${userData}${launch.headless ? ', headless' : ''})`);
  });
}
