/**
 * The parts of the help made from the code at build time, so that they cannot drift from it
 * (src/help/build.ts puts them where a section says `@generated(name)`):
 *
 *   shortcuts   every menu item with a key (main/menu.ts's, from `MENU_KEYS`) and every command
 *               of the registry (shared/commands), by menu, with its key on each platform
 *   settings    every entry of settings.json, its values and its default (`defaultUserSettings`),
 *               described in settings-doc.ts (a test checks the two against each other)
 *   settings-internal   the entries TeXforge keeps for itself
 *
 * and `menuKeys`, the key of a menu path, which follows each `[[Menu → Item]]` in the text.
 */

import { COMMANDS, resolveKeys, type Command } from '../shared/commands/index.ts';
import { display, FIXED_KEYS, MENU_KEYS, parseKey, type Platform } from '../shared/keys.ts';
import { defaultUserSettings } from '../main/settings.ts';
import { escapeHtml, inline, kbd, type MarkdownContext } from './markdown.ts';
import { SETTINGS_DOC } from './settings-doc.ts';

type Keys = { mac?: string; other?: string };
const PLATFORMS: readonly Platform[] = ['mac', 'other'];

/** A registry command's menu path with this title. */
const pathOf = (c: Command, title: string): string => [c.menu!.menu, c.menu!.submenu, title].filter(Boolean).join(' → ');

/** `MENU_KEYS` entries that are not items of the app's menus as a user meets them. */
const notInHelp = (what: string): boolean => /^Developer →/.test(what) || what === 'Quit';

/** Menu path → its key on each platform: the registry's keys in force by default, then menu.ts's. */
export function menuKeys(): Map<string, Keys> {
  const map = new Map<string, Keys>();
  const add = (path: string, platform: Platform, key: string): void => {
    const e = map.get(path) ?? {};
    if (!e[platform]) e[platform] = key;
    map.set(path, e);
  };
  for (const platform of PLATFORMS) {
    const keys = resolveKeys(undefined, platform);
    for (const c of COMMANDS) {
      if (!c.menu || c.menuItem) continue;
      const k = keys.byId.get(c.id);
      if (k) for (const title of c.toggleTitles ?? [c.title]) add(pathOf(c, title), platform, k.display);
    }
    for (const r of MENU_KEYS) {
      if ((r.platform && r.platform !== platform) || notInHelp(r.what)) continue;
      const chord = parseKey(r.key, platform);
      if (chord) add(r.what.replace(/\s*\(.*\)$/, ''), platform, display(chord, platform));
    }
  }
  return map;
}

function keyCell(k: Keys | undefined): string {
  return k && (k.mac || k.other) ? kbd(k) : '<span class="none">—</span>';
}

const MENU_ORDER = ['TeXforge', 'File', 'Edit', 'Insert', 'View', 'Typeset', 'Project', 'Scripts', 'Window', 'Help'] as const;

/** The shortcut reference: one table per menu. */
export function shortcutsHtml(): string {
  type Row = { item: string; keys?: Keys; changeable: boolean };
  const byMenu = new Map<string, Row[]>(MENU_ORDER.map((m) => [m, []]));
  const seen = new Set<string>();
  const fixed = new Map(FIXED_KEYS.map((f) => [f.command, f]));

  // the registry's commands, all of them (a command without a key can be given one)
  const resolved = PLATFORMS.map((p) => resolveKeys(undefined, p));
  for (const c of COMMANDS) {
    if (!c.menu || c.menuItem) continue;
    const keys: Keys = {};
    const f = fixed.get(c.id);
    resolved.forEach((r, i) => {
      const p = PLATFORMS[i]!;
      const own = r.byId.get(c.id)?.display;
      // a second, fixed key beside the command's own (Ctrl+Tab)
      const chord = f ? parseKey(f.key, p) : null;
      const second = chord ? display(chord, p) : undefined;
      const both = [own, second].filter(Boolean).join(' or ');
      if (both) keys[p] = both;
    });
    const path = pathOf(c, c.toggleTitles?.[0] ?? c.title);
    seen.add(path);
    byMenu.get(c.menu.menu)!.push({ item: path.split(' → ').slice(1).join(' → '), keys, changeable: true });
  }
  // menu.ts's own items with a key (not changeable)
  for (const r of MENU_KEYS) {
    if (notInHelp(r.what) || FIXED_KEYS.some((f) => f.key === r.key)) continue;
    const path = r.what.replace(/\s*\(.*\)$/, '');
    if (seen.has(path)) continue;
    const menu = path.split(' → ')[0]!;
    const rows = byMenu.get(menu);
    if (!rows) continue;
    const existing = rows.find((x) => x.item === path.split(' → ').slice(1).join(' → '));
    const keys: Keys = existing?.keys ?? {};
    for (const p of PLATFORMS) {
      if (r.platform && r.platform !== p) continue;
      const ch = parseKey(r.key, p);
      if (ch && !keys[p]) keys[p] = display(ch, p);
    }
    if (existing) existing.keys = keys;
    else rows.push({ item: path.split(' → ').slice(1).join(' → '), keys, changeable: false });
  }

  const out: string[] = [];
  for (const [menu, rows] of byMenu) {
    if (rows.length === 0) continue;
    // menu.ts's items first, in menu order, then the registry's in registry order
    const sorted = [...rows.filter((r) => !r.changeable), ...rows.filter((r) => r.changeable)];
    out.push(`<h3 class="generated">${escapeHtml(menu)}</h3>`);
    out.push('<div class="table"><table class="shortcuts"><thead><tr><th>Item</th><th>Key</th><th>Can be changed</th></tr></thead><tbody>');
    for (const r of sorted) {
      const data = r.changeable ? '' : ' data-fixed=""';
      out.push(`<tr${data}><td>${escapeHtml(r.item)}</td><td>${keyCell(r.keys)}</td><td>${r.changeable ? 'yes' : 'no'}</td></tr>`);
    }
    out.push('</tbody></table></div>');
  }
  return out.join('\n');
}

/** A value of the defaults at a dotted path. */
export function valueAt(obj: unknown, path: string): unknown {
  let v: unknown = obj;
  for (const part of path.split('.')) v = v && typeof v === 'object' ? (v as Record<string, unknown>)[part] : undefined;
  return v;
}

function defaultCell(path: string): string {
  const v = valueAt(defaultUserSettings(), path);
  if (v === undefined) return '<span class="none">—</span>';
  if (path === 'editor.spellcheck') return '<code>true</code> on a Mac, <code>false</code> elsewhere';
  if (path === 'ai.backends') return 'Claude Code, on; oMLX, off';
  // an object with spaces after its commas, so that it wraps in its column
  const json = typeof v === 'object' ? JSON.stringify(v).replaceAll(',', ', ') : JSON.stringify(v);
  return `<code>${escapeHtml(json)}</code>`;
}

/** The settings reference (settings.json). */
export function settingsHtml(ctx: MarkdownContext, internal: boolean): string {
  const rows = SETTINGS_DOC.filter((d) => (d.internal === true) === internal);
  const head = internal ? '<tr><th>Entry</th><th>What TeXforge keeps there</th></tr>' : '<tr><th>Setting</th><th>Values</th><th>Default</th><th>What it does</th></tr>';
  const body = rows.map((d) =>
    internal
      ? `<tr><td><code>${escapeHtml(d.path)}</code></td><td>${inline(d.what, ctx)}</td></tr>`
      : `<tr id="setting-${d.path.replace(/\./g, '-')}"><td><code>${escapeHtml(d.path)}</code></td><td>${inline(d.values, ctx)}</td><td>${defaultCell(d.path)}</td><td>${inline(d.what, ctx)}</td></tr>`,
  );
  return `<div class="table"><table class="settings"><thead>${head}</thead><tbody>${body.join('')}</tbody></table></div>`;
}

/** What `@generated(name)` in a section becomes. */
export function generated(name: string, ctx: MarkdownContext): string {
  switch (name) {
    case 'shortcuts':
      return shortcutsHtml();
    case 'settings':
      return settingsHtml(ctx, false);
    case 'settings-internal':
      return settingsHtml(ctx, true);
    default:
      throw new Error(`help: no generated part named ${name}`);
  }
}
