/**
 * The native menu items made from the command registry (docs/11 §5a): the whole Insert menu
 * (with Insert → Symbol, the symbol palette's table as submenus, so that the Help menu's search
 * finds a symbol by its command), and the registry's items at the end of File, Edit, View,
 * Typeset, Project and Help, or beside the menu.ts item an entry names (`menu.after`). menu.ts
 * asks for them while it builds the menu; nobody adds an item of the registry to menu.ts by hand.
 *
 * A registry item's accelerator is its key in force (default or the user's). Its click runs a
 * `run: 'main'` command here; any other goes to the window's renderer as `run-command`, saying
 * whether it came by the key (the renderer then does nothing unless the editor has the focus,
 * for commands scoped to the editor).
 */

import { BrowserWindow, type KeyboardEvent, type MenuItemConstructorOptions } from 'electron';

import type { DocFacts } from '../shared/commands-api.ts';
import { COMMANDS, platformOf, resolveKeys, settingFlag, titleOf, type Command, type MenuName } from '../shared/commands/index.ts';
import { automaticLabel, engineChecked, type DocEngine } from '../shared/engine-menu.ts';
import { SYMBOL_TABS, SYMBOLS } from '../shared/symbols.ts';
import { MAIN_COMMANDS, type MainCommandContext } from './commands.ts';
import type { UserSettingsStore } from './settings.ts';
import type { WindowManager, WindowRecord } from './windows.ts';

export interface RegistryMenuContext {
  windows: WindowManager;
  settings?: UserSettingsStore;
}

let mainContext: MainCommandContext | null = null;
const facts = new Map<number, DocFacts>();
/** Each window's preview flags that menu items show (`Command.checkedView`). */
type MenuView = Record<NonNullable<Command['checkedView']>, boolean>;
const views = new Map<number, MenuView>();
/** Each window's document and its engine, for Typeset → Engine (`Command.engine`). */
const engines = new Map<number, DocEngine>();
const listeners = new Set<() => void>();
let lastKeyProblems = '';

/** Main's command context (set once main has made the palette manager). */
export function setMainCommandContext(ctx: MainCommandContext): void {
  mainContext = ctx;
}

/** The size of the source text where Scale Text sets it (View → Scale Text to Editor Width), per window. */
const textSizes = new Map<number, number>();
export function setShownTextSize(record: WindowRecord, px: number | null): void {
  if (px === null) textSizes.delete(record.id);
  else textSizes.set(record.id, px);
}
export const shownTextSize = (record: WindowRecord | null): number | undefined => (record ? textSizes.get(record.id) : undefined);

/** menu.ts: build the menu again when what the registry's items show changes. */
export function onRegistryMenuChanged(fn: () => void): void {
  listeners.add(fn);
}

/** A window's document facts (packages): items with `showsWith` follow them. */
export function setMenuFacts(record: WindowRecord, f: DocFacts): void {
  const before = facts.get(record.id)?.packages.join(',') ?? '';
  facts.set(record.id, f);
  if (before !== f.packages.join(',')) for (const fn of listeners) fn();
}

/**
 * A window's preview flags, from what its renderer loads and saves as the project's view
 * (main/project-tools/index.ts): items with `checkedView` show them.
 */
export function setMenuView(record: WindowRecord, view: { horizontalLock?: boolean; spread?: string; thumbnails?: boolean }): void {
  const before = views.get(record.id);
  const spread = view.spread ?? (before?.firstAlone ? 'book' : before?.spread ? 'pairs' : 'single');
  const next: MenuView = {
    horizontalLock: view.horizontalLock ?? before?.horizontalLock ?? false,
    spread: spread !== 'single',
    firstAlone: spread === 'book',
    thumbnails: view.thumbnails ?? before?.thumbnails ?? false,
  };
  if (before && (Object.keys(next) as Array<keyof MenuView>).every((k) => next[k] === before[k])) return;
  views.set(record.id, next);
  for (const fn of listeners) fn();
}

/**
 * The document a window typesets and its engine, as its status bar shows them (renderer/shell.ts,
 * checked by main/commands-ipc.ts); null: none. Typeset → Engine shows it.
 */
export function setMenuEngine(record: WindowRecord, d: DocEngine | null): void {
  const before = engines.get(record.id);
  if (d) engines.set(record.id, d);
  else engines.delete(record.id);
  if (JSON.stringify(before ?? null) !== JSON.stringify(d)) for (const fn of listeners) fn();
}

/** The window's document for Typeset → Engine, as it last said. */
export function menuEngineOf(record: WindowRecord | null): DocEngine | undefined {
  return record ? engines.get(record.id) : undefined;
}

/** Build the menu again as it stands (a radio item chosen that changed nothing shows what applies). */
export function refreshRegistryMenu(): void {
  for (const fn of listeners) fn();
}

export function factsOf(record: WindowRecord | null): DocFacts | undefined {
  return record ? facts.get(record.id) : undefined;
}

/** Run a registry command for a window: in main, or sent to its renderer. */
export function runRegistryCommand(c: Command, record: WindowRecord | null, windows: WindowManager, viaKey: boolean): void {
  if (c.run === 'main') {
    const fn = MAIN_COMMANDS[c.id];
    if (fn && mainContext) void Promise.resolve(fn(mainContext, record)).catch((err) => console.error(err));
    return;
  }
  if (record) windows.send(record, 'run-command', { id: c.id, viaKey });
}

export interface RegistryMenu {
  /** The Insert menu. */
  insert: MenuItemConstructorOptions;
  /** The registry's items for the end of another menu (a separator first), or none. */
  items(menu: MenuName): MenuItemConstructorOptions[];
  /** The whole menu with the entries that name an item of it (`menu.after`) put beside that item. */
  place(template: MenuItemConstructorOptions[]): MenuItemConstructorOptions[];
}

export function registryMenu(ctx: RegistryMenuContext): RegistryMenu {
  const platform = platformOf(process.platform);
  const s = ctx.settings?.get();
  const keys = resolveKeys(s?.keys, platform);
  const problems = keys.problems.map((p) => p.reason).join('\n');
  if (problems && problems !== lastKeyProblems) console.warn(`texforge keys: ${problems}`);
  lastKeyProblems = problems;
  const focused = ctx.windows.focused();
  const hasProject = focused?.project != null;
  const packages = new Set(factsOf(focused)?.packages ?? []);
  const doc = menuEngineOf(focused);
  const recordOf = (win: Electron.BaseWindow | undefined): WindowRecord | null => {
    if (win instanceof BrowserWindow) {
      const r = ctx.windows.all().find((x) => x.win === win || x.win === win.getParentWindow());
      if (r) return r;
    }
    return ctx.windows.focused();
  };

  const item = (c: Command): MenuItemConstructorOptions => {
    const k = keys.byId.get(c.id);
    if (c.engine) {
      return {
        id: `cmd:${c.id}`,
        label: c.engine === 'automatic' ? automaticLabel(doc) : titleOf(c, s),
        ...(k && k.from !== 'menu' ? { accelerator: k.accelerator } : {}),
        enabled: hasProject && doc !== undefined,
        type: 'radio',
        checked: engineChecked(doc) === c.engine,
        click: (_item, win, event: KeyboardEvent) => runRegistryCommand(c, recordOf(win), ctx.windows, event?.triggeredByAccelerator === true),
      };
    }
    const checkbox = (c.checked !== undefined && !c.toggleTitles) || c.checkedView !== undefined;
    const checked = c.checkedView ? (focused ? views.get(focused.id)?.[c.checkedView] === true : false) : c.checked ? settingFlag(s, c.checked) : false;
    return {
      id: `cmd:${c.id}`,
      label: titleOf(c, s),
      ...(k && k.from !== 'menu' ? { accelerator: k.accelerator } : {}),
      enabled: c.project === false || hasProject,
      ...(c.showsWith ? { visible: packages.has(c.showsWith) } : {}),
      ...(checkbox ? { type: 'checkbox' as const, checked } : {}),
      click: (_item, win, event: KeyboardEvent) => runRegistryCommand(c, recordOf(win), ctx.windows, event?.triggeredByAccelerator === true),
    };
  };

  /** The submenus an entry is in, below its menu: `'BibTeX → New Entry'` is two. */
  const subPath = (c: Command): string[] => c.menu?.submenu?.split(' → ') ?? [];

  /**
   * Items gathered by group, groups in the order of first use, a separator between groups; at
   * `depth` submenus down, a submenu below (`subPath`) is a section of its own where its first item comes.
   */
  const listOf = (cs: readonly Command[], depth = 0): MenuItemConstructorOptions[] => {
    const groups = new Map<string | undefined, Array<Command | string>>();
    const subs = new Map<string, Command[]>();
    for (const c of cs) {
      const sub = subPath(c)[depth];
      const g = sub === undefined ? c.menu?.group : `\u0000${sub}`;
      if (!groups.has(g)) groups.set(g, []);
      if (sub === undefined) groups.get(g)!.push(c);
      else {
        if (!subs.has(sub)) {
          subs.set(sub, []);
          groups.get(g)!.push(sub);
        }
        subs.get(sub)!.push(c);
      }
    }
    const out: MenuItemConstructorOptions[] = [];
    for (const members of groups.values()) {
      if (out.length > 0) out.push({ type: 'separator' });
      out.push(...members.map((m) => (typeof m === 'string' ? { label: m, submenu: listOf(subs.get(m)!, depth + 1) } : item(m))));
    }
    return out;
  };

  const inMenu = (menu: MenuName): Command[] => COMMANDS.filter((c) => c.menu?.menu === menu && !c.menuItem && !c.menu.after);
  const placed = COMMANDS.filter((c) => c.menu?.after && !c.menuItem);

  const withSubmenus = (cs: Command[]): MenuItemConstructorOptions[] => {
    const out: MenuItemConstructorOptions[] = [];
    const subs = new Map<string, Command[]>();
    const plain: Command[] = [];
    for (const c of cs) {
      const sub = subPath(c)[0];
      if (!sub) {
        plain.push(c);
        continue;
      }
      if (!subs.has(sub)) {
        subs.set(sub, []);
        out.push({ label: sub, submenu: [] });
      }
      subs.get(sub)!.push(c);
    }
    for (const entry of out) entry.submenu = listOf(subs.get(entry.label as string)!, 1);
    if (plain.length) out.push({ type: 'separator' }, ...listOf(plain));
    return out;
  };

  const symbolMenu: MenuItemConstructorOptions = {
    label: 'Symbol',
    enabled: hasProject,
    submenu: SYMBOL_TABS.map((tab) => {
      const entries = SYMBOLS.filter((x) => x.tab === tab.id);
      const sub: MenuItemConstructorOptions[] = [];
      let group = '';
      for (const sym of entries) {
        if (sub.length > 0 && sym.group !== group) sub.push({ type: 'separator' });
        group = sym.group;
        sub.push({
          id: `symbol:${sym.id}`,
          label: sym.preview && sym.preview !== sym.label ? `${sym.preview}   ${sym.label}` : sym.label,
          click: (_i, win) => {
            const r = recordOf(win);
            if (r) ctx.windows.send(r, 'symbol', { id: sym.id });
          },
        });
      }
      return { label: tab.title, submenu: sub };
    }),
  };

  const insertItems = withSubmenus(inMenu('Insert'));
  // Insert → Mathematics gets the symbol submenus right after Math Symbols…
  insertItems.push({ type: 'separator' }, symbolMenu);

  return {
    insert: { id: 'menu-insert', label: 'Insert', submenu: insertItems },
    items(menu) {
      const cs = inMenu(menu);
      if (cs.length === 0) return [];
      return [{ type: 'separator' }, ...withSubmenus(cs)];
    },
    place(template) {
      const byAnchor = new Map<string, Command[]>();
      for (const c of placed) {
        const a = c.menu!.after!;
        if (!byAnchor.has(a)) byAnchor.set(a, []);
        byAnchor.get(a)!.push(c);
      }
      const walk = (list: MenuItemConstructorOptions[]): void => {
        for (let i = 0; i < list.length; i++) {
          const entry = list[i]!;
          if (Array.isArray(entry.submenu)) walk(entry.submenu);
          const cs = entry.id ? byAnchor.get(entry.id) : undefined;
          if (!cs) continue;
          byAnchor.delete(entry.id!);
          const block = placedBlock(cs);
          // a section of its own ends before the anchor's section goes on
          if (cs.at(-1)!.menu!.group !== undefined && i + 1 < list.length && list[i + 1]!.type !== 'separator') block.push({ type: 'separator' });
          list.splice(i + 1, 0, ...block);
          i += block.length;
        }
      };
      walk(template);
      // an item menu.ts does not make (here): at the end of the entry's menu, as without `after`
      for (const cs of byAnchor.values()) {
        const top = template.find((m) => m.label === cs[0]!.menu!.menu || (cs[0]!.menu!.menu === 'Insert' && m.id === 'menu-insert'));
        if (Array.isArray(top?.submenu)) top.submenu.push({ type: 'separator' }, ...listOf(cs));
      }
      return template;
    },
  };

  /** Entries placed after one item: its section first (no group), then each group's section. */
  function placedBlock(cs: readonly Command[]): MenuItemConstructorOptions[] {
    const out: MenuItemConstructorOptions[] = [];
    let group: string | undefined;
    for (const c of cs) {
      const g = c.menu!.group;
      if (g !== group) out.push({ type: 'separator' });
      group = g;
      out.push(item(c));
    }
    return out;
  }
}
