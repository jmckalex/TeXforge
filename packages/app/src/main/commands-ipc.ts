/**
 * Main's side of `window.texforge.commands` (shared/commands-api.ts): running a registry
 * command that lives in main, the native menu's items for the command palette, the file
 * pickers of Insert, Save Log As…, and the document facts the menus and the symbol palette
 * follow. Every request is checked to come from a project window's own page (as in ipc.ts).
 */

import { writeFile } from 'node:fs/promises';
import path from 'node:path';

import { app, ipcMain, Menu, type IpcMainEvent, type IpcMainInvokeEvent, type MenuItem } from 'electron';

import { COMMANDS_INVOKE, COMMANDS_SEND, SAVE_LOG_MAX, type DocFacts, type MenuItemInfo, type PickPurpose } from '../shared/commands-api.ts';
import { commandById, platformOf } from '../shared/commands/index.ts';
import { docEngineOf } from '../shared/engine-menu.ts';
import { displayKey } from '../shared/keys.ts';
import type { PaletteManager } from './palette.ts';
import type { BibPanelManager } from './bib-panel.ts';
import { pickOpen, pickSave } from './prompt.ts';
import { runRegistryCommand, setMenuEngine, setMenuFacts } from './registry-menu.ts';
import type { WindowManager, WindowRecord } from './windows.ts';

export interface CommandIpcContext {
  windows: WindowManager;
  palette: PaletteManager;
  bibPanel: BibPanelManager;
}

/** An Electron accelerator (`CmdOrCtrl+Shift+N`) as a person reads it (⇧⌘N). */
function acceleratorText(accel: string | undefined): string {
  if (!accel) return '';
  const parts = accel.split(/\+(?!$)/);
  const last = (parts.pop() ?? '').toLowerCase();
  const map: Record<string, string> = { cmdorctrl: 'Mod', commandorcontrol: 'Mod', cmd: 'Cmd', command: 'Cmd', ctrl: 'Ctrl', control: 'Ctrl', alt: 'Alt', option: 'Alt', shift: 'Shift', super: 'Meta' };
  const named: Record<string, string> = { up: 'ArrowUp', down: 'ArrowDown', left: 'ArrowLeft', right: 'ArrowRight', return: 'Enter', esc: 'Escape', escape: 'Escape', plus: '=' };
  const key = [...parts.map((p) => map[p.toLowerCase()] ?? p), named[last] ?? (last.length > 1 ? last[0]!.toUpperCase() + last.slice(1) : last)].join('-');
  return displayKey(key, platformOf(process.platform));
}

/** The application menu's items that are not the registry's, flattened, with how to find each again. */
export function menuItemsOf(menu: Electron.Menu | null): MenuItemInfo[] {
  const out: MenuItemInfo[] = [];
  const walk = (items: MenuItem[], ref: number[], trail: string[]): void => {
    items.forEach((it, i) => {
      if (it.type === 'separator' || !it.visible) return;
      // the registry's own and the snippet files' commands: the palette lists them itself
      if (it.id?.startsWith('cmd:') || it.id?.startsWith('symbol:') || it.id?.startsWith('script') || it.id === 'menu-insert') return;
      // the system's own menus: nothing a person would type the name of
      if (it.role === 'services') return;
      const label = it.label.replace(/&/g, '');
      if (it.submenu) {
        walk(it.submenu.items, [...ref, i], [...trail, label]);
        return;
      }
      if (!label) return;
      out.push({ ref: [...ref, i], path: trail, label, key: acceleratorText(it.accelerator as string | undefined), enabled: it.enabled });
    });
  };
  if (menu) walk(menu.items, [], []);
  return out;
}

function itemAt(menu: Electron.Menu | null, ref: unknown): MenuItem | null {
  if (!menu || !Array.isArray(ref) || ref.length === 0 || ref.length > 6) return null;
  let items = menu.items;
  let it: MenuItem | undefined;
  for (const i of ref) {
    if (typeof i !== 'number' || !Number.isInteger(i)) return null;
    it = items[i];
    if (!it) return null;
    if (it.submenu) items = it.submenu.items;
  }
  return it ?? null;
}

const PACKAGE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

export function registerCommandIpc(ctx: CommandIpcContext): void {
  const { windows } = ctx;
  const sender = (event: IpcMainInvokeEvent | IpcMainEvent): WindowRecord => {
    const record = windows.fromSender(event.sender, event.senderFrame?.url);
    if (!record) throw new Error('refused: the request did not come from a TeXforge window');
    return record;
  };
  const handle = (channel: string, fn: (record: WindowRecord, ...args: unknown[]) => unknown): void => {
    ipcMain.handle(channel, async (event, ...args: unknown[]) => fn(sender(event), ...args));
  };

  handle(COMMANDS_INVOKE.run, (record, id) => {
    const c = typeof id === 'string' ? commandById(id) : undefined;
    if (!c || c.run !== 'main') throw new Error(`refused: ${String(id).slice(0, 80)} is not a command main runs`);
    if (c.project !== false && !record.project) return false;
    runRegistryCommand(c, record, windows, false);
    return true;
  });

  handle(COMMANDS_INVOKE.menuItems, () => menuItemsOf(Menu.getApplicationMenu()));

  handle(COMMANDS_INVOKE.runMenuItem, (record, ref, label) => {
    const it = itemAt(Menu.getApplicationMenu(), ref);
    if (!it || it.submenu || it.type === 'separator' || typeof label !== 'string' || it.label.replace(/&/g, '') !== label || !it.enabled) return false;
    if (it.id?.startsWith('cmd:') || it.id?.startsWith('symbol:')) return false;
    (it.click as unknown as (e: unknown, w: unknown, c: unknown) => void)(undefined, record.win, record.win.webContents);
    return true;
  });

  handle(COMMANDS_INVOKE.menuCommand, (record, id) => {
    if (typeof id !== 'string' || id.startsWith('cmd:') || id.startsWith('symbol:')) return false;
    const it = Menu.getApplicationMenu()?.getMenuItemById(id);
    if (!it || !it.enabled || it.submenu) return false;
    (it.click as unknown as (e: unknown, w: unknown, c: unknown) => void)(undefined, record.win, record.win.webContents);
    return true;
  });

  handle(COMMANDS_INVOKE.pickFile, async (record, purpose) => {
    if (purpose !== 'graphics' && purpose !== 'input' && purpose !== 'include' && purpose !== 'code') throw new Error('refused: unknown file purpose');
    const p = purpose as PickPurpose;
    const filters =
      p === 'graphics'
        ? [{ name: 'Graphics', extensions: ['pdf', 'png', 'jpg', 'jpeg', 'eps', 'svg', 'mps'] }, { name: 'All files', extensions: ['*'] }]
        : p === 'code'
          ? [{ name: 'All files', extensions: ['*'] }]
          : [{ name: 'TeX files', extensions: ['tex', 'ltx', 'sty', 'cls'] }, { name: 'All files', extensions: ['*'] }];
    const title = p === 'graphics' ? 'Insert Graphics' : p === 'input' ? 'Insert \\input' : p === 'code' ? 'Insert a File of Code' : 'Insert \\include';
    return pickOpen(windows.headless, 'insert-file', record.win, {
      title,
      buttonLabel: 'Insert',
      properties: ['openFile'],
      filters,
      ...(record.project ? { defaultPath: record.project.root } : {}),
    });
  });

  handle(COMMANDS_INVOKE.saveLog, async (record, name, text) => {
    if (typeof text !== 'string' || text.length > SAVE_LOG_MAX) throw new Error('refused: not a log text');
    const base = typeof name === 'string' ? path.basename(name).replace(/[^\w .()-]/g, '_').slice(0, 120) || 'texforge.log' : 'texforge.log';
    const to = await pickSave(windows.headless, 'save-log', record.win, {
      title: 'Save Log As',
      defaultPath: path.join(record.project?.root ?? app.getPath('documents'), base),
    });
    if (!to) return false;
    await writeFile(to, text, 'utf8');
    return true;
  });

  ipcMain.on(COMMANDS_SEND.docFacts, (event, raw: unknown) => {
    let record: WindowRecord;
    try {
      record = sender(event);
    } catch {
      return;
    }
    const packages = raw && typeof raw === 'object' && Array.isArray((raw as DocFacts).packages) ? (raw as DocFacts).packages : [];
    const facts: DocFacts = { packages: packages.filter((p): p is string => typeof p === 'string' && PACKAGE.test(p)).slice(0, 300) };
    setMenuFacts(record, facts);
    ctx.palette.setFacts(record, facts);
    ctx.bibPanel.setFacts(record, facts);
  });

  // Typeset → Engine shows what the window typesets (labels and a check mark only; what a choice
  // writes is for main's own record of the window's document)
  ipcMain.on(COMMANDS_SEND.docEngine, (event, raw: unknown) => {
    let record: WindowRecord;
    try {
      record = sender(event);
    } catch {
      return;
    }
    setMenuEngine(record, record.project ? docEngineOf(raw) : null);
  });
}
