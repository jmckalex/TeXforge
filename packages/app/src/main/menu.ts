/**
 * Native menus (docs/11 §5), with the platform's usual shortcuts. Commands that act on a
 * window's content (save, export, find, zoom, rewrap, forward search) are sent to its renderer;
 * opening folders and files, settings and trust are handled here, in main.
 *
 * The menu shows state (the theme, autosave, the focused project's wrap mode, recent projects),
 * so it is built again whenever that changes (`installMenu`).
 *
 * Shortcuts (Cmd on macOS, Ctrl elsewhere):
 *   Open Folder ⌘O · Open File ⇧⌘O · Save ⌘S · Save As… ⇧⌘S · Save All ⌥⌘S · Export PDF ⌥⌘E
 *   Close Window ⇧⌘W (Close Tab ⌘W, Next and Previous Tab ⇧⌘] ⇧⌘[ and Ctrl+Tab: the registry's)
 *   Find in Source ⌘F · Find in Preview ⌥⌘F · Rewrap Paragraph ⌥Q · Rewrap File ⇧⌥Q
 *   Show Cursor in Preview ⇧⌘J · Follow Cursor ⇧⌘Y · Typeset from Scratch ⇧⌘R
 *   Preview zoom ⌘= ⌘- ⌘0 (actual size) ⌘9 (fit width) ⌘8 (fit page) · Editor text ⌥⌘= ⌥⌘-
 *   Side bars ⌥⌘B (left) ⌥⇧⌘B (right) · Files ⇧⌘E · Outline ⇧⌘L · Problems ⇧⌘M · Focus editor ⌘1, preview ⌘2
 *   Settings ⌘, (the Settings window, settings-window.ts)
 */

import { app, BrowserWindow, Menu, type MenuItemConstructorOptions } from 'electron';

import type { AutosaveMode, MenuCommand, ThemeChoice, WrapMode } from '../shared/api.ts';
import { hasPanels, PANEL_TITLES, PANELS, panelSeen, PLACE_TITLES, PLACES } from '../shared/panels.ts';
import { THEMES_SECTION } from '../shared/settings-window-api.ts';
import type { CoreHost } from './core-host.ts';
import { onRegistryMenuChanged, registryMenu, shownTextSize, type RegistryMenu } from './registry-menu.ts';
import { onScriptMenuChanged, scriptMenuState } from './snippets.ts';
import type { UserSettingsStore } from './settings.ts';
import { openSettingsFile } from './settings-window.ts';
import { readOnlyShown } from './tex-files.ts';
import type { ThemeStore } from './themes/store.ts';
import type { WindowManager, WindowRecord } from './windows.ts';

export interface MenuContext {
  windows: WindowManager;
  core: CoreHost;
  dev: boolean;
  requestTrust: (record: WindowRecord, kind: 'programs') => Promise<boolean>;
  /** The user settings: the menu shows and changes some of them. Absent: those items are left out. */
  settings?: UserSettingsStore;
  /** Check for Updates… (updates.ts). Absent: the item is left out. */
  checkForUpdates?: (win: BrowserWindow | null) => void;
  /** Settings…: the Settings window (settings-window.ts), at a part of it if given. Absent: Settings… opens settings.json itself. */
  openSettings?: (section?: string) => void;
  /** The installed VS Code colour themes (main/themes/): View → Appearance lists them, and follows them. */
  themes?: Pick<ThemeStore, 'list' | 'get' | 'onChange'> | null;
  /** Project Settings… with the focus on one setting (Project → Wrap → Fill Column…). Absent: the item is left out. */
  openProjectSettings?: (record: WindowRecord, focus: string) => void;
  /**
   * A menu command chosen in a package documentation window (zoom, find; package-docs.ts): true
   * if that window took it. Absent: such windows get no menu commands.
   */
  docsCommand?: (win: Electron.BaseWindow | undefined, id: MenuCommand) => boolean;
  /**
   * The picture windows' own menus (picture-menu.ts, picture-window.ts): `focused` is the menu of
   * the picture window with the focus, the application menu while it has it (macOS; null when none
   * has, and always elsewhere); `onChange` tells when that changes; `restore` puts each picture
   * window's own menu bar back after the application menu is set (Windows and Linux, where Electron
   * sets it on every window). Absent: the project windows' menu only.
   */
  windowMenu?: { focused(): Menu | null; onChange(fn: () => void): void; restore(): void };
}

/** Build the menu, set it, and build it again whenever what it shows changes (a picture window's own while it has the focus). */
export function installMenu(ctx: MenuContext): void {
  let queued = false;
  const set = (): void => {
    queued = false;
    Menu.setApplicationMenu(ctx.windowMenu?.focused() ?? buildMenu(ctx));
    ctx.windowMenu?.restore();
  };
  const queue = (): void => {
    if (queued) return;
    queued = true;
    setTimeout(set, 0);
  };
  ctx.windows.onChanged(queue);
  onRegistryMenuChanged(queue);
  onScriptMenuChanged(queue);
  ctx.themes?.onChange(queue);
  ctx.windowMenu?.onChange(queue);
  set();
}

export function buildMenu(ctx: MenuContext): Menu {
  const mac = process.platform === 'darwin';
  const settings = ctx.settings;
  const s = settings?.get();
  /** The window a menu item was chosen in (else the focused one, else the first). */
  const recordOf = (win: Electron.BaseWindow | undefined): WindowRecord | null => {
    if (win instanceof BrowserWindow) return ctx.windows.all().find((r) => r.win === win) ?? null;
    return ctx.windows.focused();
  };
  const focused = ctx.windows.focused();
  const command = (id: MenuCommand, label: string, accelerator?: string, enabled = true): MenuItemConstructorOptions => ({
    id,
    label,
    enabled,
    ...(accelerator ? { accelerator } : {}),
    click: (_item, win) => {
      // a documentation window in front: its viewer zooms and finds (it is no project window)
      if (ctx.docsCommand?.(win ?? BrowserWindow.getFocusedWindow() ?? undefined, id)) return;
      const r = recordOf(win);
      if (r) ctx.windows.send(r, 'command', id);
    },
  });
  const hasProject = focused?.project != null;
  // View → Move Panel (docs/11 §5 "Panels"): each panel's place, chosen in the window's own way
  const movePanel: MenuItemConstructorOptions = {
    id: 'move-panel',
    label: 'Move Panel',
    submenu: [
      ...PANELS.map((panel) => ({
        id: `move-panel:${panel}`,
        label: PANEL_TITLES[panel],
        submenu: PLACES.map((place) => ({ ...command(`move-panel:${panel}:${place}`, PLACE_TITLES[place], undefined, hasProject), type: 'radio' as const, checked: s?.ui.panelPlaces[panel] === place })),
      })),
      { type: 'separator' },
      command('panels-back', 'Put All Panels Back', undefined, hasProject),
    ],
  };
  // the command registry's items (registry-menu.ts): the Insert menu, and the end of the others
  const reg = registryMenu(ctx);

  const radio = <T extends string>(id: string, label: string, value: T, current: T | undefined, apply: (v: T, win: Electron.BaseWindow | undefined) => void): MenuItemConstructorOptions => ({
    id,
    label,
    type: 'radio',
    checked: current === value,
    click: (_item, win) => apply(value, win),
  });
  const setTheme = (theme: ThemeChoice) =>
    void settings?.update((x) => {
      x.ui.theme = theme;
      x.ui.colorTheme = ''; // light, dark or the system's: TeXforge's own colours
    });
  // View → Appearance is one choice: the colour theme in use, if installed, else ui.theme
  const themes = ctx.themes?.list() ?? [];
  const colorTheme = themes.find((t) => t.id === s?.ui.colorTheme)?.id;
  const uiTheme = colorTheme === undefined ? s?.ui.theme : undefined;
  // its file is read when it is first used: one that cannot be is not chosen, and TeXforge says so
  const setColorTheme = (id: string, win: Electron.BaseWindow | undefined) => {
    if (ctx.themes?.get(id)) return void settings?.update((x) => (x.ui.colorTheme = id));
    setTimeout(() => {
      Menu.setApplicationMenu(buildMenu(ctx)); // the click has marked the item
      ctx.windowMenu?.restore();
    }, 0);
    void ctx.windows.showError(recordOf(win), 'TeXforge could not read this theme. Install it again.', themes.find((t) => t.id === id)?.name ?? '');
  };
  const setAutosave = (mode: AutosaveMode) => void settings?.update((x) => (x.editor.autosave = mode));
  // the wrap mode in force in the focused window: its project's [wrap] mode ("off" read as soft), else the user's
  const table = focused?.project?.wrap.table ?? {};
  const wrapNow: WrapMode | undefined = table.mode === 'off' ? 'soft' : table.mode === 'fill' || table.mode === 'sentence' || table.mode === 'soft' ? table.mode : s?.editor.wrap.mode;
  const setWrap = (mode: WrapMode, win: Electron.BaseWindow | undefined) => {
    const r = recordOf(win);
    if (r?.project) void ctx.windows.setWrapMode(r, mode);
  };
  // (with Scale Text on: from the size shown, and it goes off)
  const fontBy = (step: number, win: Electron.BaseWindow | undefined) => {
    const shown = shownTextSize(recordOf(win));
    void settings?.update((x) => {
      x.editor.fontSize = Math.min(32, Math.max(8, (x.editor.scaleText && shown !== undefined ? shown : x.editor.fontSize) + step));
      x.editor.scaleText = false;
    });
  };

  const openSettings = (store: UserSettingsStore): void => (ctx.openSettings ? ctx.openSettings() : void openSettingsFile(store));
  const recent = s?.recentProjects ?? [];
  // after About TeXforge: in the TeXforge menu on macOS, in the Help menu elsewhere
  const check = ctx.checkForUpdates;
  const updates: MenuItemConstructorOptions[] = check
    ? [{ id: 'check-updates', label: 'Check for Updates…', click: (_item, win) => check(win instanceof BrowserWindow ? win : null) }]
    : [];
  const template: MenuItemConstructorOptions[] = [];
  if (mac) {
    template.push({
      label: app.name,
      submenu: [
        { role: 'about' },
        ...updates,
        { type: 'separator' },
        ...(settings
          ? [
              {
                id: 'open-settings',
                label: 'Settings…',
                accelerator: 'Cmd+,',
                click: () => openSettings(settings),
              } satisfies MenuItemConstructorOptions,
              { type: 'separator' as const },
            ]
          : []),
        { role: 'services' },
        { type: 'separator' },
        { role: 'hide' },
        { role: 'hideOthers' },
        { role: 'unhide' },
        { type: 'separator' },
        { role: 'quit' },
      ],
    });
  }
  template.push(
    {
      label: 'File',
      submenu: [
        {
          id: 'new-file',
          label: 'New File…',
          accelerator: 'CmdOrCtrl+N',
          click: (_item, win) => void ctx.windows.newFile(recordOf(win)),
        },
        { id: 'new-window', label: 'New Window', accelerator: 'CmdOrCtrl+Shift+N', click: () => ctx.windows.create() },
        {
          id: 'open-folder',
          label: 'Open Folder…',
          accelerator: 'CmdOrCtrl+O',
          click: (_item, win) => void ctx.windows.pickFolder(recordOf(win)),
        },
        {
          id: 'open-file',
          label: 'Open File…',
          accelerator: 'CmdOrCtrl+Shift+O',
          click: (_item, win) => void ctx.windows.pickFile(recordOf(win)),
        },
        {
          id: 'open-recent',
          label: 'Open Recent',
          submenu: [
            ...recent.map((root, i) => ({
              id: `open-recent-${i}`,
              label: root.replace(app.getPath('home'), '~'),
              click: (_item: Electron.MenuItem, win: Electron.BaseWindow | undefined) => void ctx.windows.openFolder(root, recordOf(win)),
            })),
            ...(recent.length > 0 ? [{ type: 'separator' as const }] : []),
            {
              id: 'clear-recent',
              label: 'Clear Menu',
              enabled: recent.length > 0,
              click: () => void settings?.update((x) => (x.recentProjects = [])),
            },
          ],
        },
        { type: 'separator' },
        // a read-only tab on screen (a file of the TeX installation, tex-files.ts): nothing to save
        command('save', 'Save', 'CmdOrCtrl+S', hasProject && !readOnlyShown(focused)),
        // also for a read-only tab: an editable copy of it (save-as.ts)
        command('save-as', 'Save As…', 'CmdOrCtrl+Shift+S', hasProject),
        command('save-all', 'Save All', 'CmdOrCtrl+Alt+S', hasProject),
        {
          id: 'autosave',
          label: 'Save Automatically',
          submenu: [
            radio('autosave-off', 'Never', 'off', s?.editor.autosave, setAutosave),
            radio('autosave-delay', 'After a Pause in Typing', 'delay', s?.editor.autosave, setAutosave),
            radio('autosave-focus', 'When the Window Loses Focus', 'focus', s?.editor.autosave, setAutosave),
          ],
        },
        { type: 'separator' },
        command('export-pdf', 'Export PDF…', 'CmdOrCtrl+Alt+E', hasProject),
        ...reg.items('File'),
        { type: 'separator' },
        // ⌘W is File → Close Tab (the command registry's), which closes the window itself when one
        // tab or none is open; Close Window keeps a key of its own
        { id: 'close-window', role: 'close', label: 'Close Window', accelerator: 'CmdOrCtrl+Shift+W' },
        ...(mac ? [] : [{ role: 'quit' } as const]),
      ],
    },
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        // Paste and Match Style, Paste as Table and Paste as LaTeX stand after it (shared/commands/assist.ts)
        { id: 'paste', role: 'paste' },
        { role: 'selectAll' },
        { type: 'separator' },
        command('find-editor', 'Find in Source…', 'CmdOrCtrl+F', hasProject),
        command('find-preview', 'Find in Preview…', 'CmdOrCtrl+Alt+F', hasProject),
        { type: 'separator' },
        command('rewrap-paragraph', 'Rewrap Paragraph', 'Alt+Q', hasProject),
        command('rewrap-file', 'Rewrap File', 'Shift+Alt+Q', hasProject),
        ...reg.items('Edit'),
      ],
    },
    reg.insert,
    {
      label: 'View',
      submenu: [
        {
          id: 'appearance',
          label: 'Appearance',
          submenu: [
            radio('theme-system', 'Follow the System', 'system', uiTheme, setTheme),
            radio('theme-light', 'Light', 'light', uiTheme, setTheme),
            radio('theme-dark', 'Dark', 'dark', uiTheme, setTheme),
            // the installed colour themes, in the same radio group (no separator); & is a mnemonic off the Mac
            ...themes.map((t) => radio(`color-theme:${t.id}`, mac ? t.name : t.name.replace(/&/g, '&&'), t.id, colorTheme, setColorTheme)),
            { type: 'separator' as const },
            { id: 'install-theme', label: 'Install VS Code Theme…', enabled: ctx.openSettings !== undefined, click: () => ctx.openSettings?.(THEMES_SECTION) },
          ],
        },
        {
          id: 'preview-night',
          label: 'Night Preview',
          type: 'checkbox',
          checked: s?.ui.previewTheme === 'night',
          click: () => void settings?.update((x) => (x.ui.previewTheme = x.ui.previewTheme === 'night' ? 'paper' : 'night')),
        },
        { type: 'separator' },
        // the side bars (docs/11 §5 "Panels"): each greyed while it has no panel
        command('toggle-sidebar', 'Toggle Left Side Bar', 'CmdOrCtrl+Alt+B', !s || hasPanels(s.ui, 'left')),
        command('toggle-right-sidebar', 'Toggle Right Side Bar', mac ? 'Alt+Cmd+Shift+B' : undefined, !s || hasPanels(s.ui, 'right')),
        // the AI side bar (docs/27): ⌃⌘I is Insert → \item, so ⇧ with it
        {
          ...command('toggle-ai-bar', 'AI Side Bar', mac ? 'Ctrl+Cmd+Shift+I' : 'Ctrl+Alt+Shift+I', hasProject),
          type: 'checkbox',
          checked: hasProject && s !== undefined && panelSeen(s.ui, 'ai'),
        },
        command('show-files', 'Files', 'CmdOrCtrl+Shift+E'),
        command('show-outline', 'Outline', 'CmdOrCtrl+Shift+L'),
        command('show-problems', 'Problems', 'CmdOrCtrl+Shift+M'),
        movePanel,
        { type: 'separator' },
        command('focus-editor', 'Focus Editor', 'CmdOrCtrl+1'),
        command('focus-preview', 'Focus Preview', 'CmdOrCtrl+2'),
        command('swap-panes', 'Swap Editor and Preview'),
        { type: 'separator' },
        command('zoom-in', 'Zoom In', 'CmdOrCtrl+='),
        command('zoom-out', 'Zoom Out', 'CmdOrCtrl+-'),
        command('zoom-actual', 'Actual Size', 'CmdOrCtrl+0'),
        command('zoom-fit-width', 'Fit Width', 'CmdOrCtrl+9'),
        command('zoom-fit-page', 'Fit Page', 'CmdOrCtrl+8'),
        { type: 'separator' },
        // ⌘[ and ⌘] are shown, not registered: the preview takes them when it has the focus
        // (after a link is clicked), and the editor keeps them for indenting
        { ...command('go-back', 'Go Back', 'CmdOrCtrl+[', hasProject), registerAccelerator: false },
        { ...command('go-forward', 'Go Forward', 'CmdOrCtrl+]', hasProject), registerAccelerator: false },
        { type: 'separator' },
        { id: 'font-bigger', label: 'Bigger Source Text', accelerator: 'CmdOrCtrl+Alt+=', click: (_i, win) => fontBy(1, win) },
        { id: 'font-smaller', label: 'Smaller Source Text', accelerator: 'CmdOrCtrl+Alt+-', click: (_i, win) => fontBy(-1, win) },
        { type: 'separator' },
        { role: 'togglefullscreen' },
        ...reg.items('View'),
      ],
    },
    {
      label: 'Typeset',
      submenu: [
        command('forward-search', 'Show Cursor in Preview', 'CmdOrCtrl+Shift+J', hasProject),
        command('toggle-follow', 'Follow Cursor', 'CmdOrCtrl+Shift+Y', hasProject),
        { type: 'separator' },
        command('typeset-from-scratch', 'Typeset from Scratch', 'CmdOrCtrl+Shift+R', hasProject),
        ...reg.items('Typeset'),
      ],
    },
    {
      label: 'Project',
      submenu: [
        {
          // wrapping, one choice of hard or soft (docs/09 §4): written into the project's
          // .texforge.toml; checked, the mode in force (the project's, else the user's)
          id: 'wrap-mode',
          label: 'Wrap',
          enabled: hasProject,
          submenu: [
            radio('wrap-fill', 'Hard Wrap: Fill to the Column', 'fill', wrapNow, setWrap),
            radio('wrap-sentence', 'Hard Wrap: One Sentence per Line', 'sentence', wrapNow, setWrap),
            radio('wrap-soft', 'Soft Wrap', 'soft', wrapNow, setWrap),
            { type: 'separator' as const },
            ...(ctx.openProjectSettings
              ? [{
                  id: 'wrap-column',
                  label: 'Fill Column…',
                  click: (_item: Electron.MenuItem, win: Electron.BaseWindow | undefined) => {
                    const r = recordOf(win);
                    if (r?.project) ctx.openProjectSettings?.(r, 'wrap.column');
                  },
                }]
              : []),
            ...(settings
              ? [
                  {
                    // a user setting (settings.json editor.wrap.keepBreaks), for every project; hard wrap's only
                    id: 'wrap-keep-breaks',
                    label: 'Keep Typed Line Breaks',
                    type: 'checkbox' as const,
                    enabled: wrapNow !== 'soft',
                    checked: s?.editor.wrap.keepBreaks ?? true,
                    click: () => void settings.update((x) => (x.editor.wrap = { ...x.editor.wrap, keepBreaks: !(x.editor.wrap.keepBreaks ?? true) })),
                  },
                ]
              : []),
          ],
        },
        { type: 'separator' },
        // Programs outside the sandbox (biber, full shell escape): the project's state, and the
        // one switch (programs.ts). Allowing asks in main's own dialog; stopping does not ask.
        {
          id: 'programs-state',
          label: !hasProject ? 'Programs: no project' : focused?.project?.build.nativePrograms ? 'This project may run programs' : 'This project may not run programs',
          enabled: false,
        },
        {
          id: 'programs-allow',
          label: 'Allow Programs for This Project…',
          enabled: hasProject && !focused?.project?.build.nativePrograms,
          click: (_item, win) => {
            const r = recordOf(win);
            if (r) void ctx.requestTrust(r, 'programs');
          },
        },
        {
          id: 'programs-stop',
          label: 'Stop Allowing Programs for This Project',
          enabled: hasProject && focused?.project?.build.nativePrograms === true,
          click: (_item, win) => {
            const r = recordOf(win);
            if (r?.project?.build.nativePrograms) void ctx.windows.stopPrograms(r);
          },
        },
        { type: 'separator' },
        // Files outside the project it may read (outside.ts): the window lists them, each with Remove.
        command('outside-files', 'Files Outside the Project…', undefined, hasProject),
        ...reg.items('Project'),
      ],
    },
    { label: 'Scripts', submenu: scriptsMenu(ctx, reg, focused, recordOf) },
    { role: 'windowMenu' },
  );
  // macOS: a Help menu (with the system's search over every menu item) for the registry's Help items
  if (mac) template.push({ role: 'help', label: 'Help', submenu: reg.items('Help').slice(1) });
  if (ctx.dev) {
    template.push({
      label: 'Developer',
      submenu: [
        { role: 'reload' },
        { role: 'forceReload' },
        { role: 'toggleDevTools' },
        { type: 'separator' },
        {
          id: 'kill-core',
          label: 'Kill Core Process',
          click: () => {
            const pid = ctx.core.pid;
            if (pid) process.kill(pid, 'SIGKILL');
          },
        },
      ],
    });
  }
  if (!mac) {
    template.push({
      label: 'Help',
      submenu: [
        ...(settings ? [{ id: 'open-settings', label: 'Settings…', accelerator: 'Ctrl+,', click: () => openSettings(settings) }] : []),
        { role: 'about' as const },
        { label: `TeXforge ${app.getVersion()}`, enabled: false },
        ...updates,
        ...reg.items('Help'),
      ],
    });
  }
  return Menu.buildFromTemplate(reg.place(template));
}

const SOURCE_WORDS = { builtin: 'TeXforge’s own', user: 'yours', project: 'this project’s' } as const;

/**
 * The Scripts menu (docs/18 §7): the registry's items, the commands the focused window's snippet
 * files define (under their `menu` names), and the files in use, as that window last said
 * (main/snippets.ts). A command's key is the window's (its editor's keymap): shown here, not
 * registered, so that one key press is one run.
 */
function scriptsMenu(ctx: MenuContext, reg: RegistryMenu, focused: WindowRecord | null, recordOf: (win: Electron.BaseWindow | undefined) => WindowRecord | null): MenuItemConstructorOptions[] {
  const state = scriptMenuState(focused);
  const items = reg.items('Scripts');
  while (items[0]?.type === 'separator') items.shift();
  for (const it of items) {
    if (it.id === 'cmd:scripts.record-macro' && state?.recording) it.label = 'Stop Recording Macro';
    if ((it.id === 'cmd:scripts.replay-macro' || it.id === 'cmd:scripts.replay-macro-times' || it.id === 'cmd:scripts.replay-macro-lines' || it.id === 'cmd:scripts.save-macro') && !state?.hasMacro) it.enabled = false;
  }
  if (!state) return items;
  const run = (id: string) => (_item: Electron.MenuItem, win: Electron.BaseWindow | undefined) => {
    const r = recordOf(win);
    if (r) ctx.windows.send(r, 'run-command', { id, viaKey: false });
  };
  const commandItem = (c: (typeof state.commands)[number]): MenuItemConstructorOptions => ({
    id: `script:${c.id}`,
    label: c.title,
    ...(c.accelerator ? { accelerator: c.accelerator, registerAccelerator: false } : {}),
    click: run(c.id),
  });
  if (state.commands.length > 0) {
    items.push({ type: 'separator' });
    const subs = new Map<string, MenuItemConstructorOptions[]>();
    for (const c of state.commands) {
      if (!c.menu) continue;
      if (!subs.has(c.menu)) subs.set(c.menu, []);
      subs.get(c.menu)!.push(commandItem(c));
    }
    for (const [label, submenu] of subs) items.push({ label, submenu });
    items.push(...state.commands.filter((c) => !c.menu).map(commandItem));
  }
  items.push({ type: 'separator' }, { id: 'scripts-files', label: 'Snippet Files in Use', enabled: false });
  for (const f of state.files) {
    const counts = [`${f.snippets} snippet${f.snippets === 1 ? '' : 's'}`, f.code > 0 ? `${f.code} with code` : '', f.problems > 0 ? `${f.problems} problem${f.problems === 1 ? '' : 's'}` : ''].filter(Boolean).join(', ');
    items.push({ id: `scripts-file:${f.file}`, label: `${f.file} — ${SOURCE_WORDS[f.source]}, ${counts}`, enabled: false });
  }
  if (state.files.length === 0) items.push({ id: 'scripts-file:none', label: 'None', enabled: false });
  if (state.projectOff > 0) items.push({ id: 'scripts-file:off', label: `This project’s snippet files (${state.projectOff}) are switched off in Settings`, enabled: false });
  return items;
}
