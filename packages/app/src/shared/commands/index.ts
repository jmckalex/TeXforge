/**
 * The command registry (docs/11 §5a). Every command of the app is one entry in one of the
 * arrays below; to add yours, see "Adding a command" in handover/ui-insert.md: write
 * `commands/<area>.ts` exporting a `Command[]`, and add it to `COMMANDS`.
 *
 * Also here: the keys in force, from each entry's default and the user's `"keys"` in
 * settings.json, with every refusal explained (`resolveKeys`).
 */

import { accelerator, canonical, chordId, display, keyFor, MENU_KEYS, needsModifier, parseKey, reservedBy, type Platform } from '../keys.ts';
import { APP_COMMANDS } from './app.ts';
import { ASSIST_COMMANDS } from './assist.ts';
import { BIB_FILE_COMMANDS } from './bib-file.ts';
import { BIBLIOGRAPHY_COMMANDS } from './bibliography.ts';
import { BIB_LOOKUP_COMMANDS } from './bib-lookup.ts';
import { EDIT_COMMANDS } from './edit.ts';
import { INSERT_COMMANDS } from './insert.ts';
import { PROJECT_COMMANDS } from './project.ts';
import { PROJECT_TOOLS_COMMANDS } from './project-tools.ts';
import { RENAME_COMMANDS } from './rename.ts';
import { SCRIPTS_COMMANDS } from './scripts.ts';
import { TABLE_COMMANDS } from './table.ts';
import { TABLE_EDITOR, TIKZ_EDITOR } from '../features.ts';
import { TYPESET_COMMANDS } from './typeset.ts';
import type { Command } from './types.ts';

export type { Command, InsertSpec, MenuName, MenuPlace, Run, ToolbarGroup, ToolbarPlace } from './types.ts';

/**
 * The TikZ picture editor's ways in through the registry (edit.ts, insert.ts): Edit → Edit Picture
 * and Insert → Picture…, Commutative Diagram… and Plot…. Left out of `COMMANDS` while the editor is
 * held back (shared/features.ts), so no menu item, key or palette entry runs them; their window
 * functions stay (renderer/commands/handlers.ts).
 */
export const TIKZ_EDITOR_COMMANDS: ReadonlySet<string> = new Set(['edit.picture', 'insert.picture', 'insert.diagram', 'insert.plot']);
const released = (c: Command): boolean => TIKZ_EDITOR || !TIKZ_EDITOR_COMMANDS.has(c.id);

/** Every command, in the order menus and the palette list them. Add your area's array here. */
export const COMMANDS: readonly Command[] = [
  // Insert → Figures and Tables → Picture…, Commutative Diagram… and Plot… while the TikZ editor is on
  ...INSERT_COMMANDS.filter(released),
  ...APP_COMMANDS,
  ...ASSIST_COMMANDS,
  // Edit → Table, after Edit → Spelling, while the table editor is on (shared/features.ts)
  ...(TABLE_EDITOR ? TABLE_COMMANDS : []),
  // folding in a .bib file: View, after the typewriter's section
  ...BIB_FILE_COMMANDS,
  // Insert → References, after Cite from Bibliography…
  ...BIB_LOOKUP_COMMANDS,
  ...PROJECT_TOOLS_COMMANDS,
  // after Find in Project in the Edit menu
  ...RENAME_COMMANDS,
  // after Find in Project: Go to Line… stands beside it in the Edit menu (Edit Picture while the TikZ editor is on)
  ...EDIT_COMMANDS.filter(released),
  // Typeset → Engine, a submenu before the log's items
  ...TYPESET_COMMANDS,
  // the bibliography for a submission, before Project Settings…
  ...BIBLIOGRAPHY_COMMANDS,
  // last in the Project menu
  ...PROJECT_COMMANDS,
  ...SCRIPTS_COMMANDS,
];

const BY_ID = new Map(COMMANDS.map((c) => [c.id, c]));

export function commandById(id: string): Command | undefined {
  return BY_ID.get(id);
}

export const platformOf = (p: string): Platform => (p === 'darwin' ? 'mac' : 'other');

/** The label for menus and the palette (a toggle's label follows its setting). */
export function titleOf(c: Command, settings?: unknown): string {
  if (c.toggleTitles && c.checked) return settingFlag(settings, c.checked) ? c.toggleTitles[0] : c.toggleTitles[1];
  return c.title;
}

/** A boolean at a dotted path of the renderer settings (`ui.toolbar`); absent counts as true. */
export function settingFlag(settings: unknown, path: string): boolean {
  let v: unknown = settings;
  for (const part of path.split('.')) v = v && typeof v === 'object' ? (v as Record<string, unknown>)[part] : undefined;
  return v !== false;
}

export interface BoundKey {
  /** CodeMirror notation for this platform (what the editor's keymap is given). */
  key: string;
  /** Canonical chord (`Ctrl-Meta-m`). */
  chord: string;
  /** For people: ⌃⌘M, Ctrl+Shift+M. */
  display: string;
  /** For Electron's menus. */
  accelerator: string;
  /** Where it came from. `menu`: the item menu.ts already has (not rebindable). */
  from: 'default' | 'user' | 'menu';
}

export interface KeyProblem {
  id: string;
  key?: string;
  /** In words, for a notice or the Keyboard Shortcuts page. */
  reason: string;
}

export interface ResolvedKeys {
  platform: Platform;
  byId: Map<string, BoundKey>;
  /** Canonical chord → command id. */
  byChord: Map<string, string>;
  problems: KeyProblem[];
}

/** The keys in force: defaults, then the user's overrides that pass. Nothing refused is applied. */
export function resolveKeys(overrides: Record<string, unknown> | undefined, platform: Platform, commands: readonly Command[] = COMMANDS): ResolvedKeys {
  const problems: KeyProblem[] = [];
  const byIdC = new Map(commands.map((c) => [c.id, c]));
  const defaults = new Map<string, string>();
  const eff = new Map<string, { key: string; from: 'default' | 'user' }>();
  for (const c of commands) {
    if (c.menuItem) continue;
    const k = keyFor(c.key, platform);
    if (!k) continue;
    const chord = canonical(k, platform);
    if (!chord) {
      problems.push({ id: c.id, key: k, reason: `${c.title}: its default key “${k}” is not a key` });
      continue;
    }
    const held = reservedBy(chord, platform, c.id);
    if (held) {
      problems.push({ id: c.id, key: k, reason: `${c.title}: its default key ${display(parseKey(k, platform)!, platform)} is ${held.what}’s` });
      continue;
    }
    defaults.set(c.id, k);
    eff.set(c.id, { key: k, from: 'default' });
  }

  const userIds: string[] = [];
  for (const [id, value] of Object.entries(overrides ?? {})) {
    const c = byIdC.get(id);
    if (!c) {
      problems.push({ id, reason: `settings.json “keys”: there is no command “${id}”` });
      continue;
    }
    if (c.menuItem) {
      problems.push({ id, reason: `${c.title}: its key is the menu item’s and cannot be changed here` });
      continue;
    }
    if (value === null || value === '' || value === 'none') {
      eff.delete(id);
      continue;
    }
    if (typeof value !== 'string') {
      problems.push({ id, reason: `${c.title}: the key must be text such as "Mod-Shift-b"` });
      continue;
    }
    const why = refusal(value, platform, id);
    if (why) {
      problems.push({ id, key: value, reason: `${c.title}: ${why}` });
      continue;
    }
    eff.set(id, { key: value, from: 'user' });
    userIds.push(id);
  }

  // Two commands on one chord: the user's assignment is refused (the other keeps its key).
  for (let round = 0; round < commands.length; round++) {
    const seen = new Map<string, string>();
    let changed = false;
    for (const c of commands) {
      const e = eff.get(c.id);
      if (!e) continue;
      const chord = canonical(e.key, platform)!;
      const other = seen.get(chord);
      if (other === undefined) {
        seen.set(chord, c.id);
        continue;
      }
      const loser = eff.get(c.id)?.from === 'user' ? c.id : eff.get(other)?.from === 'user' ? other : c.id;
      const winner = loser === c.id ? other : c.id;
      const lost = eff.get(loser)!;
      problems.push({
        id: loser,
        key: lost.key,
        reason: `${byIdC.get(loser)!.title}: ${display(parseKey(lost.key, platform)!, platform)} is already ${byIdC.get(winner)!.title}’s key`,
      });
      const def = defaults.get(loser);
      if (lost.from === 'user' && def) eff.set(loser, { key: def, from: 'default' });
      else eff.delete(loser);
      if (winner === c.id) seen.set(chord, c.id);
      changed = true;
    }
    if (!changed) break;
  }

  const byId = new Map<string, BoundKey>();
  const byChord = new Map<string, string>();
  for (const [id, e] of eff) {
    const chord = parseKey(e.key, platform)!;
    byId.set(id, { key: e.key, chord: chordId(chord), display: display(chord, platform), accelerator: accelerator(chord, platform), from: e.from });
    byChord.set(chordId(chord), id);
  }
  for (const c of commands) {
    if (!c.menuItem) continue;
    const m = MENU_KEYS.find((r) => r.id === c.menuItem && (!r.platform || r.platform === platform));
    const chord = m ? parseKey(m.key, platform) : null;
    if (chord) byId.set(c.id, { key: m!.key, chord: chordId(chord), display: display(chord, platform), accelerator: accelerator(chord, platform), from: 'menu' });
  }
  void userIds;
  return { platform, byId, byChord, problems };
}

/**
 * Why a key cannot be given to a command (ignoring the registry's own commands), or null. For
 * settings.json and the Keyboard Shortcuts page alike.
 */
export function refusal(key: string, platform: Platform, forCommand?: string): string | null {
  const chord = parseKey(key, platform);
  if (!chord) return `“${key}” is not a key TeXforge can read (write it as "Mod-Shift-b", "Ctrl-Cmd-m")`;
  if (needsModifier(chord)) return `${display(chord, platform)} needs ⌘, Ctrl or ⌥ with it (it types text)`;
  const held = reservedBy(chordId(chord), platform, forCommand);
  if (held) return `${display(chord, platform)} is taken by ${held.what}`;
  return null;
}

/** The shortcut table of docs/11 §5a (Markdown), made from the registry. */
export function shortcutTable(platform: Platform = 'mac'): string {
  const keys = resolveKeys(undefined, platform);
  const rows = ['| Command | Menu | Key |', '|---|---|---|'];
  for (const c of COMMANDS) {
    // a menu.ts item's own place, from its entry in MENU_KEYS ('File → Export PDF…' → 'File')
    const item = c.menuItem ? MENU_KEYS.find((r) => r.id === c.menuItem)?.what.split(' → ').slice(0, -1).join(' → ') : undefined;
    const where = c.menu ? [c.menu.menu, c.menu.submenu].filter(Boolean).join(' → ') : item || (c.toolbar ? 'toolbar' : '');
    const k = keys.byId.get(c.id);
    rows.push(`| ${titleOf(c).replace(/\\/g, '\\\\').replace(/\|/g, '\\|')} | ${where} | ${k ? k.display : ''} |`);
  }
  return rows.join('\n');
}
