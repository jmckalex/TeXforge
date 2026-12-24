/**
 * The command registry and its keys (docs/11 §5a): every entry well formed whoever added it, no
 * two commands on one key, no default on a key the app's menus, CodeMirror's keymaps as the
 * editor loads them, macOS or the Emacs-style Ctrl keys hold; the reserved lists agree with
 * menu.ts and with the editor's live keymap; settings.json overrides are applied or refused
 * with a reason; every command has exactly one handler where it runs.
 */

import { readFileSync } from 'node:fs';
import { TABLE_EDITOR, TIKZ_EDITOR } from '../src/shared/features.ts';
import { TABLE_COMMANDS } from '../src/shared/commands/table.ts';
import path from 'node:path';

import { EditorState } from '@codemirror/state';
import { keymap } from '@codemirror/view';
import { defaultKeymap, selectParentSyntax } from '@codemirror/commands';
import { editorExtensions, normalKey, withoutKeys } from '@texforge/editor';
import { describe, expect, it } from 'vitest';

import { COMMANDS, commandById, refusal, resolveKeys, settingFlag, shortcutTable, TIKZ_EDITOR_COMMANDS } from '../src/shared/commands/index.ts';
import { MENU_KEYS_IN_WINDOW } from '../src/shared/commands/project-tools.ts';
import { TAKEN_KEYS } from '../src/shared/commands/taken.ts';
import { accelerator, canonical, chordFromEvent, CODEMIRROR_KEYS, display, keyFor, MENU_KEYS, parseKey, RESERVED, releasedKeys, reservedBy, type Platform } from '../src/shared/keys.ts';

const here = path.dirname(new URL(import.meta.url).pathname);
const PLATFORMS: Platform[] = ['mac', 'other'];

describe('registry entries', () => {
  it('have unique ids of the form area.name, titles, and a valid run', () => {
    const ids = new Set<string>();
    for (const c of COMMANDS) {
      expect(c.id, c.id).toMatch(/^[a-z]+(\.[a-z0-9-]+)+$/);
      expect(ids.has(c.id), `duplicate id ${c.id}`).toBe(false);
      ids.add(c.id);
      expect(c.title.length, c.id).toBeGreaterThan(0);
      expect(['insert', 'editor', 'window', 'main']).toContain(c.run);
      if (c.run === 'insert') expect(c.insert?.template, c.id).toBeTruthy();
      else expect(c.insert, `${c.id}: insert is for run: 'insert'`).toBeUndefined();
      if (c.toolbar) expect(Boolean(c.toolbar.icon) !== Boolean(c.toolbar.dropdown), `${c.id}: a toolbar place is an icon or a dropdown row`).toBe(true);
    }
    expect(commandById('insert.bold')?.title).toBe('Bold');
  });

  it('templates have well-formed fields', () => {
    for (const c of COMMANDS) {
      const t = c.insert?.template;
      if (!t) continue;
      const opened = (t.match(/\$\{/g) ?? []).length;
      const fields = [...t.matchAll(/\$\{(\d+)(?::((?:[^{}]|\{[^{}]*\})*))?\}/g)];
      expect(fields.length, `${c.id}: every \${ is a field`).toBe(opened);
      if (c.insert?.wrap) expect(fields.some((f) => Number(f[1]) === c.insert!.wrap), `${c.id}: wrap names a field`).toBe(true);
    }
  });
});

describe('default keys', () => {
  for (const platform of PLATFORMS) {
    it(`on ${platform}: parse, collide with nothing, and no two commands share one`, () => {
      const r = resolveKeys(undefined, platform);
      expect(r.problems).toEqual([]);
      const seen = new Map<string, string>();
      for (const c of COMMANDS) {
        if (c.menuItem) continue;
        const k = keyFor(c.key, platform);
        if (!k) continue;
        const chord = canonical(k, platform);
        expect(chord, `${c.id}: ${k}`).not.toBeNull();
        // (a reserved key may be taken only by the command it names as that behaviour: Ctrl-L, recentre)
        expect(reservedBy(chord!, platform, c.id), `${c.id}: ${k}`).toBeNull();
        expect(seen.get(chord!), `${c.id} and ${seen.get(chord!)} share ${k}`).toBeUndefined();
        seen.set(chord!, c.id);
      }
      expect(seen.size).toBeGreaterThan(25);
    });
  }

  it('the menu.ts accelerators are all in MENU_KEYS', () => {
    const src = readFileSync(path.join(here, '../src/main/menu.ts'), 'utf8');
    const accels = [...src.matchAll(/accelerator: '([^']+)'/g), ...src.matchAll(/command\('[^']+', '[^']*', '([^']+)'/g)].map((m) => m[1] as string);
    expect(accels.length).toBeGreaterThan(20);
    for (const a of accels) {
      for (const platform of PLATFORMS) {
        const parts = a.replace(/CmdOrCtrl/g, 'Mod').split(/\+(?!$)/);
        const last = (parts.pop() ?? '').toLowerCase();
        const key = [...parts, last].join('-');
        const chord = canonical(key, platform);
        expect(chord, a).not.toBeNull();
        const held = MENU_KEYS.some((m) => (!m.platform || m.platform === platform) && canonical(m.key, platform) === chord);
        const platformOnly = /^Cmd/.test(a) ? platform === 'mac' : /^Ctrl\+,/.test(a) ? platform === 'other' : true;
        if (platformOnly) expect(held, `${a} (${platform}) is not in MENU_KEYS`).toBe(true);
      }
    }
  });

  it("the editor's live keymap is all in CODEMIRROR_KEYS (registry bindings aside)", () => {
    const state = EditorState.create({
      extensions: editorExtensions({ wrap: {}, keymap: 'default', fontSize: 13, completion: { labels: [], citations: [], files: [] } as never }),
    });
    const listed = new Set(CODEMIRROR_KEYS.flatMap((r) => PLATFORMS.filter((p) => !r.platform || r.platform === p).map((p) => `${p}:${canonical(r.key, p)}`)));
    const missing: string[] = [];
    for (const group of state.facet(keymap)) {
      for (const b of group) {
        for (const platform of PLATFORMS) {
          const k = platform === 'mac' ? (b.mac ?? b.key) : (b.win ?? b.linux ?? b.key);
          if (!k || k.includes(' ')) continue;
          const variants = b.shift ? [k, `Shift-${k}`] : [k];
          for (const v of variants) {
            const chord = canonical(v, platform);
            if (!chord) continue;
            // plain typing keys, arrows and paging are the editor's own and never a command's
            if (/^(Shift-)?(Arrow\w+|Home|End|PageUp|PageDown|Enter|Backspace|Delete|Escape|Tab)$/.test(chord)) continue;
            if (!listed.has(`${platform}:${chord}`) && !reservedBy(chord, platform)) missing.push(`${platform} ${v}`);
          }
        }
      }
    }
    expect(missing).toEqual([]);
  });
});

describe('key notation', () => {
  it('turns CodeMirror notation into chords, accelerators and symbols', () => {
    const c = parseKey('Ctrl-Cmd-m', 'mac')!;
    expect(display(c, 'mac')).toBe('⌃⌘M');
    expect(accelerator(c, 'mac')).toBe('Ctrl+Cmd+M');
    expect(display(parseKey('Mod-Shift-i', 'other')!, 'other')).toBe('Ctrl+Shift+I');
    expect(accelerator(parseKey("Mod-Shift-'", 'mac')!, 'mac')).toBe("Shift+Cmd+'");
    expect(canonical('Mod-"', 'mac')).toBe(canonical("Mod-Shift-'", 'mac'));
    expect(canonical('Shift-Mod-K', 'mac')).toBe(canonical('Mod-Shift-k', 'mac'));
    expect(parseKey('Hyper-x', 'mac')).toBeNull();
    expect(chordFromEvent({ code: 'KeyB', key: '∫', altKey: true, ctrlKey: false, metaKey: true, shiftKey: false })).toEqual({ alt: true, ctrl: false, meta: true, shift: false, key: 'b' });
    expect(chordFromEvent({ code: 'ShiftLeft', key: 'Shift', altKey: false, ctrlKey: false, metaKey: false, shiftKey: true })).toBeNull();
  });
});

describe('overrides from settings.json', () => {
  it('apply a free key and unbind with null', () => {
    const r = resolveKeys({ 'insert.bold': 'Ctrl-Cmd-j', 'insert.italic': null }, 'mac');
    expect(r.problems).toEqual([]);
    expect(r.byId.get('insert.bold')?.display).toBe('⌃⌘J');
    expect(r.byId.get('insert.bold')?.from).toBe('user');
    expect(r.byId.has('insert.italic')).toBe(false);
  });

  it('refuse, with the reason, an unknown id, a non-key, a held key and another command’s key', () => {
    const r = resolveKeys({ 'insert.boldd': 'Mod-j', 'insert.emph': 'Mod-Hyper', 'insert.footnote': 'Mod-i', 'insert.typewriter': 'Ctrl-a', 'insert.underline': 'Mod-b', 'insert.url': 'x' }, 'mac');
    const why = Object.fromEntries(r.problems.map((p) => [p.id, p.reason]));
    expect(why['insert.boldd']).toMatch(/no command/);
    expect(why['insert.emph']).toMatch(/not a key/);
    expect(why['insert.footnote']).toMatch(/CodeMirror: select parent syntax/);
    expect(why['insert.typewriter']).toMatch(/Emacs-style Ctrl-A/);
    expect(why['insert.underline']).toMatch(/already Bold’s key/);
    expect(why['insert.url']).toMatch(/needs ⌘, Ctrl or ⌥/);
    // refused ones keep their defaults; Bold keeps ⌘B
    expect(r.byId.get('insert.emph')?.display).toBe('⌘E');
    expect(r.byId.get('insert.bold')?.display).toBe('⌘B');
    expect(r.byId.has('insert.underline')).toBe(false);
  });

  it('let two commands swap keys', () => {
    const r = resolveKeys({ 'insert.bold': 'Mod-Shift-i', 'insert.italic': 'Mod-b' }, 'mac');
    expect(r.problems).toEqual([]);
    expect(r.byId.get('insert.bold')?.display).toBe('⇧⌘I');
    expect(r.byId.get('insert.italic')?.display).toBe('⌘B');
  });

  it('refuses the menu’s keys and macOS’s', () => {
    expect(refusal('Mod-s', 'mac')).toMatch(/File → Save/);
    expect(refusal('Cmd-Space', 'mac')).toMatch(/Spotlight/);
    expect(refusal('Ctrl-Cmd-j', 'mac')).toBeNull();
    // Emacs's C-l is recentre: only TeXforge's recentre may have it
    expect(refusal('Ctrl-l', 'mac')).toMatch(/Emacs|CodeMirror/);
    expect(refusal('Ctrl-l', 'mac', 'edit.recenter')).toBeNull();
    expect(resolveKeys({ 'file.export-pdf': 'Ctrl-Cmd-j' }, 'mac').problems[0]?.reason).toMatch(/menu item/);
    expect(resolveKeys(undefined, 'mac').byId.get('file.export-pdf')?.display).toBe('⌥⌘E');
  });
});

describe('the shortcut table in the docs', () => {
  it('is the one the registry makes', () => {
    const doc = readFileSync(path.join(here, '../../../docs/11-app-shell.md'), 'utf8');
    const m = doc.match(/<!-- shortcuts:begin -->\n([\s\S]*?)\n<!-- shortcuts:end -->/);
    expect(m, 'docs/11 has the shortcut table between its markers (npm run shortcuts -w @texforge/app prints it)').not.toBeNull();
    expect(m![1]).toBe(shortcutTable('mac'));
  });
});

describe('wrapping is one choice (Project → Wrap), and Unwrap Paragraphs is in the Edit menu', () => {
  it('has no View → Soft Wrap switch any more', async () => {
    expect(commandById('view.soft-wrap')).toBeUndefined();
    const { MAIN_COMMANDS } = await import('../src/main/commands.ts');
    expect(MAIN_COMMANDS['view.soft-wrap']).toBeUndefined();
  });

  it('Unwrap Paragraphs: an editor command beside the rewrap commands, with no default key, allowed to scripts', async () => {
    const c = commandById('edit.unwrap-paragraphs')!;
    expect(c).toMatchObject({ title: 'Unwrap Paragraphs', run: 'editor', menu: { menu: 'Edit', after: 'rewrap-file' } });
    expect(c.key).toBeUndefined();
    for (const platform of PLATFORMS) expect(resolveKeys(undefined, platform).byId.has('edit.unwrap-paragraphs')).toBe(false);
    const reindent = commandById('edit.reindent-lines')!;
    expect(COMMANDS.indexOf(c), 'just after Re-indent Lines').toBe(COMMANDS.indexOf(reindent) + 1);
    const { EDITOR_COMMANDS } = await import('@texforge/editor');
    expect(typeof EDITOR_COMMANDS['edit.unwrap-paragraphs']).toBe('function');
    const { scriptMayRun } = await import('../src/shared/commands/script-allowed.ts');
    expect(scriptMayRun('edit.unwrap-paragraphs')).toBe(true);
  });
});

describe('a feature held back from the release (shared/features.ts)', () => {
  it('the TikZ editor: Edit Picture, with its key, and Insert → Picture…, Commutative Diagram… and Plot… only while it is on', () => {
    for (const id of TIKZ_EDITOR_COMMANDS) expect(commandById(id) !== undefined, id).toBe(TIKZ_EDITOR);
    for (const platform of PLATFORMS) expect(resolveKeys(undefined, platform).byId.has('edit.picture')).toBe(TIKZ_EDITOR);
    // the Insert menu's figures, as 0.8.0 had them while it is off
    const figures = COMMANDS.filter((c) => c.menu?.menu === 'Insert' && c.menu.group === 'figures').map((c) => c.id);
    expect(figures).toEqual(['insert.figure', 'insert.graphics', ...(TIKZ_EDITOR ? ['insert.picture', 'insert.diagram', 'insert.plot'] : [])]);
    expect(COMMANDS.some((c) => c.menu?.group === 'picture')).toBe(TIKZ_EDITOR);
  });
});

describe('every command can run', () => {
  it('has its function, and no function is without its command', async () => {
    const { EDITOR_COMMANDS } = await import('@texforge/editor');
    const { WINDOW_COMMANDS } = await import('../src/renderer/commands/handlers.ts');
    const { MAIN_COMMANDS } = await import('../src/main/commands.ts');
    const tables = { editor: EDITOR_COMMANDS, window: WINDOW_COMMANDS, main: MAIN_COMMANDS } as Record<string, Record<string, unknown>>;
    for (const c of COMMANDS) {
      if (c.run === 'insert') expect(c.insert, `${c.id} has a template`).toBeDefined();
      else expect(tables[c.run]![c.id], `${c.id} has its ${c.run} function`).toBeTypeOf('function');
    }
    // Edit → Table's functions stay while the table editor is held back, without their menu items, and so do
    // Edit Picture's and Insert → Picture…'s, Commutative Diagram…'s and Plot…'s while the TikZ editor is (shared/features.ts)
    const heldBack = new Set([...(TABLE_EDITOR ? [] : TABLE_COMMANDS.filter((c) => c.id !== 'edit.tidy-table').map((c) => c.id)), ...(TIKZ_EDITOR ? [] : TIKZ_EDITOR_COMMANDS)]);
    for (const [run, table] of Object.entries(tables)) {
      for (const id of Object.keys(table).filter((x) => !heldBack.has(x))) expect(commandById(id)?.run, `${run} function ${id} has a registry entry with run '${run}'`).toBe(run);
    }
  });

  it('names nothing that is not there: menu items, places beside them, settings, toolbar icons', async () => {
    const menuSrc = readFileSync(path.join(here, '../src/main/menu.ts'), 'utf8');
    const menuIds = new Set([...menuSrc.matchAll(/\bid: '([a-z0-9-]+)'|\bcommand\('([a-z0-9-]+)'/g)].map((m) => m[1] ?? m[2]));
    const { hasIcon } = await import('../src/renderer/toolbar-icons.ts');
    const { sanitizeUserSettings } = await import('../src/main/settings.ts');
    for (const c of COMMANDS) {
      if (c.menuItem) {
        expect(menuIds.has(c.menuItem), `${c.id}: menu.ts makes ${c.menuItem}`).toBe(true);
        expect(MENU_KEYS.some((r) => r.id === c.menuItem) || !c.key, `${c.id}: its key is in MENU_KEYS`).toBe(true);
        expect(c.menu, `${c.id}: a menu item of menu.ts is not placed again`).toBeUndefined();
      }
      if (c.menu?.after) {
        expect(menuIds.has(c.menu.after), `${c.id}: menu.ts makes ${c.menu.after}`).toBe(true);
        expect(c.menu.submenu, `${c.id}: placed beside an item, not in a submenu`).toBeUndefined();
        // in the menu the entry names (MENU_KEYS says where a keyed item is)
        const where = MENU_KEYS.find((r) => r.id === c.menu!.after)?.what;
        if (where) expect(where.startsWith(`${c.menu.menu} → `), `${c.id}: ${c.menu.after} is in ${c.menu.menu} (${where})`).toBe(true);
      }
      if (c.checked) {
        const patch: Record<string, unknown> = {};
        const parts = c.checked.split('.');
        parts.reduce<Record<string, unknown>>((o, p, i) => (o[p] = i === parts.length - 1 ? false : {}) as Record<string, unknown>, patch);
        const { settings, problems } = sanitizeUserSettings({ version: 1, ...patch });
        expect(problems, `${c.id}: ${c.checked} is a setting`).toEqual([]);
        expect(settingFlag(settings, c.checked), `${c.id}: ${c.checked} is kept`).toBe(false);
      }
      if (c.toolbar?.icon) expect(hasIcon(c.toolbar.icon), `${c.id}: icon ${c.toolbar.icon}`).toBe(true);
    }
  });
});

describe('keys over every entry, menu items included', () => {
  for (const platform of PLATFORMS) {
    it(`on ${platform}: no two commands have one chord in force, a menu item’s key included`, () => {
      const keys = resolveKeys(undefined, platform);
      const seen = new Map<string, string>();
      for (const [id, k] of keys.byId) {
        expect(seen.get(k.chord), `${id} and ${seen.get(k.chord)} share ${k.display}`).toBeUndefined();
        seen.set(k.chord, id);
      }
      for (const id of MENU_KEYS_IN_WINDOW) expect(keys.byId.get(id)?.from, `${id} has the menu’s key`).toBe('menu');
    });

    it(`on ${platform}: the menu keys the window takes wherever the focus is (MENU_KEYS_IN_WINDOW) are no registry or editor key`, () => {
      const keys = resolveKeys(undefined, platform);
      for (const id of MENU_KEYS_IN_WINDOW) {
        const c = commandById(id);
        expect(c?.menuItem, `${id}: a menu item of menu.ts`).toBeTruthy();
        expect(c?.run, id).toBe('window');
        const k = keys.byId.get(id)!;
        expect(keys.byChord.get(k.chord), `${id}: ${k.display} is not a registry key`).toBeUndefined();
        // the window would take it from the editor: CodeMirror must not want it
        const editor = CODEMIRROR_KEYS.find((r) => (!r.platform || r.platform === platform) && canonical(r.key, platform) === k.chord);
        expect(editor?.what, `${id}: ${k.display}`).toBeUndefined();
        // nor may a user give it to a command
        expect(refusal(MENU_KEYS.find((r) => r.id === c!.menuItem)!.key, platform, 'insert.bold'), `${id}: ${k.display} refused to others`).not.toBeNull();
      }
    });
  }
});

describe('keys taken on purpose (shared/commands/taken.ts)', () => {
  it('each names a registry command, a reason, and a key that its reserved set really holds; nothing else may take it', () => {
    for (const t of TAKEN_KEYS) {
      const where = `${t.command} ${t.key}`;
      expect(commandById(t.command), `${where}: a registry command`).toBeDefined();
      expect(t.why.length, `${where}: a reason`).toBeGreaterThan(20);
      for (const platform of PLATFORMS.filter((p) => !t.platform || t.platform === p)) {
        const chord = canonical(t.key, platform)!;
        expect(RESERVED.some((r) => r.holder === t.from && (!r.platform || r.platform === platform) && canonical(r.key, platform) === chord), `${where}: held by ${t.from} on ${platform}`).toBe(true);
        expect(refusal(t.key, platform, t.command), `${where}: the command may have it`).toBeNull();
        expect(refusal(t.key, platform, 'insert.bold'), `${where}: no other command may`).not.toBeNull();
        expect(refusal(t.key, platform), `${where}: nor settings.json for another`).not.toBeNull();
      }
    }
  });

  it('Italic is ⌘I and Emphasis ⌘E on a Mac; off the Mac Ctrl-E, and Italic keeps ⇧Ctrl-I (Ctrl-I is CodeMirror’s there)', () => {
    const mac = resolveKeys(undefined, 'mac');
    expect(mac.byId.get('insert.italic')?.display).toBe('⌘I');
    expect(mac.byId.get('insert.emph')?.display).toBe('⌘E');
    expect(mac.byId.get('insert.underline')).toBeUndefined();
    const other = resolveKeys(undefined, 'other');
    expect(other.byId.get('insert.italic')?.display).toBe('Ctrl+Shift+I');
    expect(other.byId.get('insert.emph')?.display).toBe('Ctrl+E');
  });

  it('a CodeMirror key taken is removed from the editor’s keymap while the command has it, and only then', () => {
    expect(releasedKeys('mac', resolveKeys(undefined, 'mac').byChord)).toContain('Mod-i');
    expect(releasedKeys('other', resolveKeys(undefined, 'other').byChord)).not.toContain('Mod-i');
    // Italic given another key: CodeMirror's binding comes back
    expect(releasedKeys('mac', resolveKeys({ 'insert.italic': 'Ctrl-Cmd-j' }, 'mac').byChord)).not.toContain('Mod-i');
    // removed, not shadowed: no binding of the key is left in the live keymap
    expect(withoutKeys(defaultKeymap, ['Mod-i'], true).some((b) => b.run === selectParentSyntax)).toBe(false);
    expect(withoutKeys(defaultKeymap, ['Mod-i'], true).length).toBe(defaultKeymap.length - 1);
    const live = (released: string[]): number => {
      const state = EditorState.create({ extensions: editorExtensions({ wrap: {}, keymap: 'default', fontSize: 13, completion: { labels: [], citations: [], files: [] } as never, released }) });
      let n = 0;
      for (const group of state.facet(keymap)) for (const b of group) if (b.key && normalKey(b.key) === normalKey('Mod-i')) n++;
      return n;
    };
    expect(live([])).toBe(1);
    expect(live(['Mod-i'])).toBe(0);
  });
});
