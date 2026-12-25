/**
 * The TikZ picture editor's chapter of the help (src/help/content/06NN-tikz-*.md) against the code:
 * every key it names in a table or in its prose is one the picture window takes (shared/picture-api.ts
 * `pictureKey`), a tool's key (picture/draw.ts `TOOLS`) or the main window's key for a menu item it
 * names; the key tables list every one of the window's keys and tools; its menu paths name items
 * of the menus, Edit Picture's with its key; and its table of the picture window's own menu
 * (main/picture-menu.ts, not the application menu that `[[…]]` paths name) gives each menu's items
 * in order, with their keys, and each Object submenu's. (help.test.ts checks every section's menu
 * paths and links; this checks what is particular to the picture window.)
 */

import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';

import { describe, expect, test } from 'vitest';

import type { MenuItemConstructorOptions } from 'electron';

import { buildHelp, CONTENT_DIR } from '../src/help/build.ts';
import { menuKeys } from '../src/help/tables.ts';
import { pictureMenuTemplate } from '../src/main/picture-menu.ts';
import { TOOLS } from '../src/picture/draw.ts';
import { PICTURE_KEYS, pictureKey, type PictureKey } from '../src/shared/picture-api.ts';
import { PICTURE_MENU_START } from '../src/shared/picture-menu-api.ts';
import { TIKZ_EDITOR } from '../src/shared/features.ts';

// While the TikZ editor is held back (shared/features.ts) the chapter is not in the help and Edit Picture
// is not in the menus: what is checked against them waits; what is checked against the window's code runs.
const withEditor = { skip: !TIKZ_EDITOR };

const isTikz = (f: string): boolean => /^\d+-tikz-[a-z0-9-]+\.md$/.test(f);

async function tikzFiles(): Promise<Array<{ file: string; text: string }>> {
  const files = (await readdir(CONTENT_DIR)).filter(isTikz).sort();
  return Promise.all(files.map(async (file) => ({ file, text: (await readFile(path.join(CONTENT_DIR, file), 'utf8')).replace(/<!--[\s\S]*?-->/g, '') })));
}

/** The rows of the table under a `## heading {#id}` (cells trimmed, `\|` as `|`, the header and rule left out). */
function tableUnder(text: string, id: string): string[][] {
  const at = text.indexOf(`{#${id}}`);
  expect(at, `a section {#${id}}`).toBeGreaterThan(0);
  const lines = text.slice(at).split('\n').slice(1);
  const start = lines.findIndex((l) => l.startsWith('|'));
  const rows: string[][] = [];
  for (const l of lines.slice(start)) {
    if (!l.startsWith('|')) break;
    rows.push(
      l
        .replace(/^\||\|$/g, '')
        .split(/(?<!\\)\|/)
        .map((c) => c.trim().replace(/\\\|/g, '|')),
    );
  }
  return rows.slice(2);
}

/** A Mac key as the help writes it (⇧⌘], ⌘Return, ⌘−) as the event `pictureKey` reads. */
function event(key: string): { type: string; key: string; meta: boolean; control: boolean; alt: boolean; shift: boolean } | null {
  const m = /^((?:[⌃⌥⇧])*)⌘(.+)$/.exec(key);
  if (!m) return null;
  const mods = m[1]!;
  const named: Record<string, string> = { Return: 'Enter', '−': '-' };
  return { type: 'keyDown', key: named[m[2]!] ?? m[2]!.toLowerCase(), meta: true, control: mods.includes('⌃'), alt: mods.includes('⌥'), shift: mods.includes('⇧') };
}

/** The picture window's menu on macOS, as a user meets it (no developer tools). */
const pictureMenu = (): MenuItemConstructorOptions[] =>
  pictureMenuTemplate({ state: PICTURE_MENU_START, mac: true, appName: 'TeXforge', run: () => {}, close: () => {}, help: () => {}, settings: () => {}, dev: false });

/** The labels the roles in the window's menus show on macOS. */
const ROLE_LABELS: Record<string, string> = { cut: 'Cut', copy: 'Copy', paste: 'Paste', togglefullscreen: 'Enter Full Screen' };

/** An Electron accelerator (`Shift+CmdOrCtrl+]`) as the help writes it on a Mac (⇧⌘]). */
function macKey(acc: string): string {
  const parts = acc.split('+');
  const key = parts.pop()!;
  const named: Record<string, string> = { Enter: 'Return', '-': '−', '': '+' };
  return `${parts.includes('Shift') ? '⇧' : ''}⌘${named[key] ?? key}`;
}

/** A submenu's items as the help writes them: `**Label** (key)`, separators and hidden roles left out. */
function menuWords(sub: readonly MenuItemConstructorOptions[]): string[] {
  return sub
    .filter((x) => x.type !== 'separator')
    .map((x) => {
      const label = x.label ?? ROLE_LABELS[String(x.role)];
      expect(label, `a label for ${JSON.stringify(x)}`).toBeTruthy();
      return x.accelerator ? `${label} (${macKey(String(x.accelerator))})` : label!;
    });
}

/** What each of the window's keys does, as the key table's second column begins. */
const ACTION_WORDS: Record<PictureKey | 'close', RegExp> = {
  apply: /^Apply$/,
  'apply-close': /^Apply and close/,
  close: /^Close the window/,
  undo: /^Undo/,
  redo: /^Redo/,
  'zoom-in': /^Zoom in/,
  'zoom-out': /^Zoom out/,
  'zoom-fit': /^Fit the picture/,
  duplicate: /^Duplicate/,
  group: /^Group/,
  ungroup: /^Ungroup/,
  forward: /^Forward/,
  backward: /^Backward/,
  front: /^To Front/,
  back: /^To Back/,
};

describe('the TikZ chapter of the help', () => {
  test('the window’s key table lists each of its keys, each doing what pictureKey says', async () => {
    const keys = (await tikzFiles()).find((f) => f.file.endsWith('-tikz-keys.md'))!;
    const rows = tableUnder(keys.text, 'tikz-keys-window');
    const seen = new Set<string>();
    for (const [cell, does] of rows) {
      for (const k of cell!.split(/\s+or\s+/)) {
        const e = event(k);
        expect(e, `${k} is a ⌘ key`).not.toBeNull();
        const action = pictureKey(e!, true);
        expect(action, `${k} is the picture window’s`).not.toBeNull();
        expect(does, `${k}: ${action}`).toMatch(ACTION_WORDS[action!]);
        seen.add(action!);
      }
    }
    expect([...seen].sort()).toEqual([...PICTURE_KEYS, 'close'].sort());
  });

  test('the tool tables give each tool its key and its name, as the palette has them', async () => {
    const files = await tikzFiles();
    const want = TOOLS.map((t) => [t.key.toUpperCase(), t.name]);
    const keys = files.find((f) => f.file.endsWith('-tikz-keys.md'))!;
    expect(tableUnder(keys.text, 'tikz-keys-tools').map(([k, name]) => [k, name])).toEqual(want);
    const tools = files.find((f) => f.file.endsWith('-tikz-tools.md'))!;
    expect(tableUnder(tools.text, 'tikz-tool-table').map(([name, k]) => [k, name])).toEqual(want);
  });

  test.skipIf(withEditor.skip)('every ⌘ key the chapter names is the window’s, an item’s of its menu, or a menu item’s it names', async () => {
    const menu = menuKeys();
    const all = (t: readonly MenuItemConstructorOptions[]): MenuItemConstructorOptions[] => t.flatMap((x) => [x, ...(Array.isArray(x.submenu) ? all(x.submenu) : [])]);
    const named = new Set<string>(all(pictureMenu()).flatMap((x) => (x.accelerator ? [macKey(String(x.accelerator))] : [])));
    for (const { text } of await tikzFiles()) {
      for (const m of text.matchAll(/\[\[([^\]]+)\]\]/g)) {
        const k = menu.get(m[1]!.trim())?.mac;
        if (k) named.add(k);
      }
    }
    for (const { file, text } of await tikzFiles()) {
      for (const m of text.matchAll(/(?<![⌃⌥⇧⌘])[⌃⌥⇧]*⌘(?:Return|[A-Z0-9]|[=+−\-[\]]|(?=[\s,.;:)]))/g)) {
        const k = m[0];
        if (k === '⌘' || named.has(k)) continue;
        const e = event(k);
        expect(e && pictureKey(e, true), `${file}: ${k} is not a key of the picture window or of a menu item the chapter names`).not.toBeNull();
      }
    }
  });

  test('the table of the window’s menu gives each menu’s items in order with their keys, and each Object submenu’s', async () => {
    const page = (await tikzFiles()).find((f) => f.file.endsWith('-tikz-window.md'))!;
    const rows = tableUnder(page.text, 'tikz-menu');
    const menus = pictureMenu().filter((m) => m.label !== 'TeXforge');
    expect(rows.map(([name]) => name)).toEqual(menus.map((m) => m.label ?? (m.role === 'windowMenu' ? 'Window' : String(m.role))));
    const words = (cell: string): string[] => [...cell.matchAll(/\*\*([^*]+)\*\*(?: \(([^)]+)\))?/g)].map((m) => (m[2] ? `${m[1]} (${m[2]})` : m[1]!));
    for (const [i, m] of menus.entries()) {
      if (!Array.isArray(m.submenu)) continue;
      expect(words(rows[i]![1]!), `the ${m.label} menu`).toEqual(menuWords(m.submenu));
    }
    // the Object menu's submenus, in the bullet that names them: "**Order:** Forward (⌘]), Backward (⌘[), …"
    const object = menus.find((m) => m.label === 'Object')!.submenu as MenuItemConstructorOptions[];
    const at = page.text.indexOf('{#tikz-menu}');
    const bullet = page.text.slice(at).split('\n').find((l) => l.includes('**Order:**'))!;
    expect(bullet, 'a bullet with the Object submenus').toBeTruthy();
    for (const sub of object.filter((x) => Array.isArray(x.submenu))) {
      const m = new RegExp(`\\*\\*${sub.label}:\\*\\* ([^*]+?)\\.(?: \\*\\*|$)`).exec(bullet);
      expect(m, `the ${sub.label} submenu in the bullet`).not.toBeNull();
      expect(m![1]!.split(', '), `the ${sub.label} submenu`).toEqual(menuWords(sub.submenu as MenuItemConstructorOptions[]));
    }
  });

  test.skipIf(withEditor.skip)('Edit Picture and Insert → Picture… are named with their menu paths, Edit Picture with ⌥⌘O', async () => {
    const help = await buildHelp();
    const tikz = new Set(help.sections.filter((s) => isTikz(s.file)).flatMap((s) => [...s.html.matchAll(/data-path="([^"]+)"/g)].map((m) => m[1]!)));
    expect(tikz).toContain('Edit → Edit Picture');
    expect(tikz).toContain('Insert → Figures and Tables → Picture…');
    expect(menuKeys().get('Edit → Edit Picture')?.mac).toBe('⌥⌘O');
    const keys = help.sections.find((s) => s.id === 'tikz-keys')!;
    expect(keys.html).toMatch(/data-path="Edit → Edit Picture">Edit → Edit Picture<\/span><span class="key"> \(<kbd data-mac="⌥⌘O"/);
  });

  test.skipIf(withEditor.skip)('no pending text reaches the built help', async () => {
    const help = await buildHelp();
    for (const s of help.sections.filter((x) => isTikz(x.file))) expect(s.html, s.file).not.toMatch(/pending:/);
  });
});
