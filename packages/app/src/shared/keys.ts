/**
 * Keys for the command registry (docs/11 §5a): one notation (CodeMirror's: `Mod-Shift-i`,
 * `Ctrl-Cmd-m`, `Mod-'`), turned into a canonical chord for comparison, an Electron accelerator
 * for the native menus, and the symbols a person reads (⇧⌘I, Ctrl+Shift+I).
 *
 * The keys nobody may take — the app's own menu items, CodeMirror's keymaps as the editor loads
 * them, macOS itself and the Emacs-style Ctrl keys of the macOS text system — are listed here,
 * with what holds each, so that a default, an override in settings.json and a chord recorded on
 * the Keyboard Shortcuts page are all refused with a reason. `test/keys.test.ts` checks the
 * lists against menu.ts and against the editor's live keymap.
 *
 * Shared by main (menus) and the renderer (key handling, tooltips, the shortcuts page): no DOM;
 * its one import is the data-only list of keys a command takes on purpose (commands/taken.ts).
 */

import { TAKEN_KEYS } from './commands/taken.ts';

export type Platform = 'mac' | 'other';

/** A default key: one for every platform (`Mod` is ⌘ on a Mac, Ctrl elsewhere), or one each. */
export type KeySpec = string | { mac?: string; other?: string };

export interface Chord {
  alt: boolean;
  ctrl: boolean;
  meta: boolean;
  shift: boolean;
  /** Lower-case letter, digit, unshifted punctuation, or a named key (`ArrowUp`, `Enter`, `F8`). */
  key: string;
}

/** Shifted punctuation on a US keyboard, as CodeMirror reports it, back to the key it is on. */
const SHIFTED: Record<string, string> = {
  '"': "'", '!': '1', '@': '2', '#': '3', $: '4', '%': '5', '^': '6', '&': '7', '*': '8', '(': '9', ')': '0',
  _: '-', '+': '=', '{': '[', '}': ']', '|': '\\', ':': ';', '<': ',', '>': '.', '?': '/', '~': '`',
};
const NAMED = new Set([
  'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Enter', 'Escape', 'Tab', 'Backspace', 'Delete', 'Space', 'Home', 'End', 'PageUp', 'PageDown', 'Insert',
  ...Array.from({ length: 24 }, (_, i) => `F${i + 1}`),
]);
const PUNCT = new Set(["'", '-', '=', '[', ']', '\\', ';', ',', '.', '/', '`']);

/** The platform's key for a spec, or null when it has none there. */
export function keyFor(spec: KeySpec | undefined, platform: Platform): string | null {
  if (spec == null) return null;
  if (typeof spec === 'string') return spec;
  return spec[platform] ?? null;
}

/** Parse a key in CodeMirror's notation. Null when it is not one this app can bind. */
export function parseKey(key: string, platform: Platform): Chord | null {
  if (typeof key !== 'string' || key.length === 0 || key.length > 40) return null;
  const parts = key.split(/-(?!$)/);
  let name = parts.pop() ?? '';
  const c: Chord = { alt: false, ctrl: false, meta: false, shift: false, key: '' };
  for (const p of parts) {
    const m = p.toLowerCase();
    if (m === 'alt' || m === 'a' || m === 'option') c.alt = true;
    else if (m === 'ctrl' || m === 'c' || m === 'control') c.ctrl = true;
    else if (m === 'shift' || m === 's') c.shift = true;
    else if (m === 'cmd' || m === 'meta' || m === 'm') c.meta = true;
    else if (m === 'mod') platform === 'mac' ? (c.meta = true) : (c.ctrl = true);
    else return null;
  }
  if (name === ' ') name = 'Space';
  if (name.length === 1) {
    if (/[A-Z]/.test(name)) {
      c.shift = true;
      name = name.toLowerCase();
    } else if (name in SHIFTED) {
      c.shift = true;
      name = SHIFTED[name] as string;
    }
    if (!/[a-z0-9]/.test(name) && !PUNCT.has(name)) return null;
  } else {
    const named = [...NAMED].find((n) => n.toLowerCase() === name.toLowerCase());
    if (!named) return null;
    name = named;
  }
  c.key = name;
  return c;
}

/** The canonical form: `Alt-Ctrl-Meta-Shift-key`, modifiers in that order. */
export function chordId(c: Chord): string {
  return `${c.alt ? 'Alt-' : ''}${c.ctrl ? 'Ctrl-' : ''}${c.meta ? 'Meta-' : ''}${c.shift ? 'Shift-' : ''}${c.key}`;
}

/** Canonical form of a key, or null when it does not parse. */
export function canonical(key: string, platform: Platform): string | null {
  const c = parseKey(key, platform);
  return c ? chordId(c) : null;
}

/** The key in CodeMirror's notation for this platform (what the editor's keymap is given). */
export function cmKey(c: Chord, platform: Platform): string {
  const mods: string[] = [];
  if (c.alt) mods.push('Alt');
  if (platform === 'mac') {
    if (c.ctrl) mods.push('Ctrl');
    if (c.meta) mods.push('Cmd');
  } else {
    if (c.ctrl) mods.push('Ctrl');
    if (c.meta) mods.push('Meta');
  }
  if (c.shift) mods.push('Shift');
  return [...mods, c.key === 'Space' ? 'Space' : c.key].join('-');
}

const ACCEL_KEY: Record<string, string> = {
  ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right', Enter: 'Return', Escape: 'Esc',
  "'": "'", '-': '-', '=': '=', '[': '[', ']': ']', '\\': '\\', ';': ';', ',': ',', '.': '.', '/': '/', '`': '`',
};

/** An Electron accelerator (`Ctrl+Cmd+M`, `CmdOrCtrl+Shift+I`) for the native menus. */
export function accelerator(c: Chord, platform: Platform): string {
  const mods: string[] = [];
  if (platform === 'mac') {
    if (c.ctrl) mods.push('Ctrl');
    if (c.alt) mods.push('Alt');
    if (c.shift) mods.push('Shift');
    if (c.meta) mods.push('Cmd');
  } else {
    if (c.ctrl) mods.push('Ctrl');
    if (c.alt) mods.push('Alt');
    if (c.shift) mods.push('Shift');
    if (c.meta) mods.push('Super');
  }
  const k = ACCEL_KEY[c.key] ?? (c.key.length === 1 ? c.key.toUpperCase() : c.key);
  return [...mods, k].join('+');
}

const MAC_KEY: Record<string, string> = {
  ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→', Enter: '↩', Escape: '⎋', Tab: '⇥', Backspace: '⌫', Delete: '⌦',
  Space: 'Space', Home: '↖', End: '↘', PageUp: '⇞', PageDown: '⇟',
};

/** The key as a person reads it: `⌃⌘M` on a Mac (Apple's order ⌃⌥⇧⌘), `Ctrl+Shift+M` elsewhere. */
export function display(c: Chord, platform: Platform): string {
  const k = c.key.length === 1 ? c.key.toUpperCase() : c.key;
  if (platform === 'mac') {
    return `${c.ctrl ? '⌃' : ''}${c.alt ? '⌥' : ''}${c.shift ? '⇧' : ''}${c.meta ? '⌘' : ''}${MAC_KEY[c.key] ?? k}`;
  }
  const mods = [c.ctrl && 'Ctrl', c.alt && 'Alt', c.shift && 'Shift', c.meta && 'Win'].filter(Boolean);
  return [...mods, k].join('+');
}

/** Display form of a key in CodeMirror notation (empty when it does not parse). */
export function displayKey(key: string | null | undefined, platform: Platform): string {
  if (!key) return '';
  const c = parseKey(key, platform);
  return c ? display(c, platform) : '';
}

/**
 * A chord from a keydown, by the physical key (`event.code`), so that ⌥ on a Mac (which types
 * å for ⌥A) and the layout's shifted characters still give the key that was pressed. Null for a
 * modifier on its own, or a key the app does not bind.
 */
export function chordFromEvent(e: { code: string; key: string; altKey: boolean; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean }): Chord | null {
  const code = e.code;
  let key: string | null = null;
  if (/^Key[A-Z]$/.test(code)) key = code.slice(3).toLowerCase();
  else if (/^Digit[0-9]$/.test(code)) key = code.slice(5);
  else if (/^F([1-9]|1[0-9]|2[0-4])$/.test(code)) key = code;
  else {
    const map: Record<string, string> = {
      Minus: '-', Equal: '=', BracketLeft: '[', BracketRight: ']', Backslash: '\\', Semicolon: ';', Quote: "'", Comma: ',', Period: '.', Slash: '/', Backquote: '`',
      ArrowUp: 'ArrowUp', ArrowDown: 'ArrowDown', ArrowLeft: 'ArrowLeft', ArrowRight: 'ArrowRight', Enter: 'Enter', NumpadEnter: 'Enter', Escape: 'Escape', Tab: 'Tab',
      Backspace: 'Backspace', Delete: 'Delete', Space: 'Space', Home: 'Home', End: 'End', PageUp: 'PageUp', PageDown: 'PageDown',
    };
    key = map[code] ?? null;
  }
  if (!key) return null;
  return { alt: e.altKey, ctrl: e.ctrlKey, meta: e.metaKey, shift: e.shiftKey, key };
}

// --------------------------------------------------------------------------------------------
// Keys that are not the registry's to give.

export type Holder = 'menu' | 'codemirror' | 'macos' | 'emacs';

export interface Reserved {
  key: string;
  holder: Holder;
  /** What holds it, in words: `File → Save`, `CodeMirror: delete line`, `macOS: Spotlight`. */
  what: string;
  platform?: Platform;
  /** For a menu.ts item sent to the renderer: its `MenuCommand` id. */
  id?: string;
}

/**
 * Second keys of two registry commands, fixed (not rebindable): Ctrl+Tab and Ctrl+Shift+Tab step
 * through the editor's tabs, as in every tabbed program, beside the commands' own keys (⇧⌘] and
 * ⇧⌘[ on a Mac). The window's key listener takes them (renderer/commands/runner.ts), wherever the
 * focus is; they are held in `MENU_KEYS`, so no other command may have them.
 */
export const FIXED_KEYS: readonly { key: string; command: string; what: string }[] = [
  { key: 'Ctrl-Tab', command: 'view.next-tab', what: 'View → Next Tab' },
  { key: 'Ctrl-Shift-Tab', command: 'view.previous-tab', what: 'View → Previous Tab' },
];

/**
 * The app's own menu items that are not registry commands (menu.ts), and the accelerators
 * Electron gives its roles. `test/keys.test.ts` reads menu.ts and fails when an accelerator
 * there is missing here.
 */
export const MENU_KEYS: readonly Reserved[] = ([
  ['Mod-n', 'File → New File…'], ['Mod-Shift-n', 'File → New Window'], ['Mod-o', 'File → Open Folder…'], ['Mod-Shift-o', 'File → Open File…'], ['Mod-s', 'File → Save', 'save'],
  ['Mod-Shift-s', 'File → Save As…', 'save-as'], ['Mod-Alt-s', 'File → Save All', 'save-all'], ['Mod-Alt-e', 'File → Export PDF…', 'export-pdf'], ['Mod-Shift-w', 'File → Close Window'],
  ['Mod-f', 'Edit → Find in Source…', 'find-editor'], ['Mod-Alt-f', 'Edit → Find in Preview…', 'find-preview'],
  ['Alt-q', 'Edit → Rewrap Paragraph', 'rewrap-paragraph'], ['Shift-Alt-q', 'Edit → Rewrap File', 'rewrap-file'],
  ['Mod-z', 'Edit → Undo'], ['Mod-Shift-z', 'Edit → Redo'], ['Mod-x', 'Edit → Cut'], ['Mod-c', 'Edit → Copy'], ['Mod-v', 'Edit → Paste'],
  ['Mod-a', 'Edit → Select All'], ['Mod-Alt-b', 'View → Toggle Left Side Bar', 'toggle-sidebar'], ['Mod-Shift-e', 'View → Files', 'show-files'],
  ['Mod-Shift-l', 'View → Outline', 'show-outline'], ['Mod-Shift-m', 'View → Problems', 'show-problems'], ['Mod-1', 'View → Focus Editor', 'focus-editor'],
  ['Mod-2', 'View → Focus Preview', 'focus-preview'], ['Mod-=', 'View → Zoom In', 'zoom-in'], ['Mod--', 'View → Zoom Out', 'zoom-out'],
  ['Mod-0', 'View → Actual Size', 'zoom-actual'], ['Mod-9', 'View → Fit Width', 'zoom-fit-width'], ['Mod-8', 'View → Fit Page', 'zoom-fit-page'],
  ['Mod-[', 'View → Go Back (in the preview)', 'go-back'], ['Mod-]', 'View → Go Forward (in the preview)', 'go-forward'], ['Mod-Alt-=', 'View → Bigger Source Text'],
  ['Mod-Alt--', 'View → Smaller Source Text'], ['Mod-Shift-j', 'Typeset → Show Cursor in Preview', 'forward-search'],
  ['Mod-Shift-y', 'Typeset → Follow Cursor', 'toggle-follow'], ['Mod-Shift-r', 'Typeset → Typeset from Scratch', 'typeset-from-scratch'],
  ['Mod-r', 'Developer → Reload'], ['Mod-Alt-i', 'Developer → Toggle Developer Tools'], ['Mod-q', 'Quit'],
] as Array<[string, string, string?]>).map(([key, what, id]): Reserved => ({ key, what, holder: 'menu', ...(id ? { id } : {}) }))
  .concat([
    { key: 'Cmd-,', what: 'TeXforge → Settings…', holder: 'menu', platform: 'mac' },
    { key: 'Ctrl-,', what: 'Help → Settings…', holder: 'menu', platform: 'other' },
    // on a Mac alone: elsewhere Ctrl-Alt-Shift-b is Insert → Cite from Bibliography…
    { key: 'Alt-Cmd-Shift-b', what: 'View → Toggle Right Side Bar', holder: 'menu', platform: 'mac', id: 'toggle-right-sidebar' },
    { key: 'Ctrl-Cmd-Shift-i', what: 'View → AI Side Bar', holder: 'menu', platform: 'mac', id: 'toggle-ai-bar' },
    { key: 'Ctrl-Alt-Shift-i', what: 'View → AI Side Bar', holder: 'menu', platform: 'other', id: 'toggle-ai-bar' },
    { key: 'Ctrl-Cmd-f', what: 'View → Enter Full Screen', holder: 'menu', platform: 'mac' },
    { key: 'F11', what: 'View → Full Screen', holder: 'menu', platform: 'other' },
    { key: 'Cmd-h', what: 'TeXforge → Hide TeXforge', holder: 'menu', platform: 'mac' },
    { key: 'Alt-Cmd-h', what: 'TeXforge → Hide Others', holder: 'menu', platform: 'mac' },
    { key: 'Cmd-m', what: 'Window → Minimize', holder: 'menu', platform: 'mac' },
    ...FIXED_KEYS.map((f): Reserved => ({ key: f.key, what: f.what, holder: 'menu' })),
  ]);

/**
 * CodeMirror's keymaps as the editor loads them (defaultKeymap with the Emacs-style Mac set,
 * history, search, completion, folding, close brackets, and the editor's own bindings in
 * setup.ts, latex.ts and wrap.ts). The test compares this with the live keymap facet.
 */
export const CODEMIRROR_KEYS: readonly Reserved[] = ([
  ['Alt-ArrowLeft', 'cursor syntax left', 'other'], ['Ctrl-ArrowLeft', 'cursor syntax left', 'mac'], ['Alt-ArrowRight', 'cursor syntax right', 'other'],
  ['Ctrl-ArrowRight', 'cursor syntax right', 'mac'], ['Alt-ArrowUp', 'move line up'], ['Shift-Alt-ArrowUp', 'copy line up'], ['Alt-ArrowDown', 'move line down'],
  ['Shift-Alt-ArrowDown', 'copy line down'], ['Mod-Alt-ArrowUp', 'add cursor above'], ['Mod-Alt-ArrowDown', 'add cursor below'], ['Escape', 'simplify selection'],
  ['Mod-Enter', 'insert blank line'], ['Alt-l', 'select line', 'other'], ['Ctrl-l', 'select line', 'mac'], ['Mod-i', 'select parent syntax'],
  ['Mod-[', 'indent less'], ['Mod-]', 'indent more'], ['Mod-Alt-\\', 'indent selection'], ['Shift-Mod-k', 'delete line'], ['Shift-Mod-\\', 'cursor to matching bracket'],
  ['Mod-/', 'toggle comment'], ['Shift-Alt-a', 'toggle block comment', 'other'], ['Ctrl-Shift-a', 'toggle block comment', 'mac'], ['Ctrl-m', 'tab focus mode', 'other'],
  ['Shift-Alt-m', 'tab focus mode', 'mac'], ['Mod-ArrowLeft', 'cursor group left', 'other'], ['Alt-ArrowLeft', 'cursor group left', 'mac'],
  ['Cmd-ArrowLeft', 'cursor line start', 'mac'], ['Mod-ArrowRight', 'cursor group right', 'other'], ['Alt-ArrowRight', 'cursor group right', 'mac'],
  ['Cmd-ArrowRight', 'cursor line end', 'mac'], ['Cmd-ArrowUp', 'cursor document start', 'mac'], ['Ctrl-ArrowUp', 'page up', 'mac'],
  ['Cmd-ArrowDown', 'cursor document end', 'mac'], ['Ctrl-ArrowDown', 'page down', 'mac'], ['Mod-Home', 'cursor document start'], ['Mod-End', 'cursor document end'],
  ['Mod-a', 'select all'], ['Mod-Backspace', 'delete group backward', 'other'], ['Alt-Backspace', 'delete group backward', 'mac'],
  ['Mod-Delete', 'delete group forward', 'other'], ['Alt-Delete', 'delete group forward', 'mac'], ['Cmd-Backspace', 'delete to line start', 'mac'],
  ['Cmd-Delete', 'delete to line end', 'mac'], ['Ctrl-Alt-h', 'delete group backward', 'mac'],
  ['Mod-z', 'undo'], ['Mod-y', 'redo'], ['Mod-Shift-z', 'redo'], ['Ctrl-Shift-z', 'redo', 'other'], ['Mod-u', 'undo selection'], ['Alt-u', 'redo selection', 'other'],
  ['Mod-Shift-u', 'redo selection', 'mac'], ['Mod-f', 'open search'], ['F3', 'find next'], ['Shift-F3', 'find previous'], ['Mod-g', 'find next'], ['Shift-Mod-g', 'find previous'],
  ['Mod-Shift-l', 'select all matches'], ['Mod-Alt-g', 'go to line'], ['Mod-d', 'select next occurrence'], ['Ctrl-Space', 'start completion'],
  ['Alt-`', 'start completion'], ['Alt-i', 'start completion'], ['Ctrl-Shift-[', 'fold', 'other'], ['Cmd-Alt-[', 'fold', 'mac'], ['Ctrl-Shift-]', 'unfold', 'other'],
  ['Cmd-Alt-]', 'unfold', 'mac'], ['Ctrl-Alt-[', 'fold all'], ['Ctrl-Alt-]', 'unfold all'], ['Mod-Shift-m', 'go to matching environment'],
  ['Mod-Alt-q', 'rewrap selection'], ['Alt-q', 'rewrap paragraph'], ['Shift-Alt-q', 'rewrap file'], ['Tab', 're-indent / next field'], ['Shift-Tab', 'indent less / previous field'],
  ['Enter', 'new line / next field'], ['Shift-Enter', 'new line'], ['Backspace', 'delete backward'], ['Delete', 'delete forward'],
] as Array<[string, string, Platform?]>).flatMap(([key, what, platform]) => {
  const r = { key, what: `CodeMirror: ${what}`, holder: 'codemirror' as const, ...(platform ? { platform } : {}) };
  // moving the cursor with Shift extends the selection: those chords are taken too
  return /(Arrow\w+|Home|End|PageUp|PageDown)$/.test(key) && !/Shift-/.test(key) ? [r, { ...r, key: `Shift-${key}`, what: `${r.what} (extending the selection)` }] : [r];
});

/** macOS's own shortcuts, which reach the system before any app sees them (or which it expects free). */
export const MACOS_KEYS: readonly Reserved[] = ([
  ['Cmd-Space', 'Spotlight'], ['Alt-Cmd-Space', 'Finder search'], ['Cmd-Tab', 'switch apps'], ['Cmd-`', 'next window of the app'], ['Shift-Cmd-`', 'previous window'],
  ['Shift-Cmd-3', 'screenshot'], ['Shift-Cmd-4', 'screenshot of a part'], ['Shift-Cmd-5', 'screenshot tools'], ['Shift-Cmd-6', 'Touch Bar screenshot'],
  ['Ctrl-Cmd-q', 'lock screen'], ['Shift-Cmd-q', 'log out'], ['Alt-Shift-Cmd-q', 'log out now'], ['Alt-Cmd-d', 'show or hide the Dock'], ['Alt-Cmd-Escape', 'force quit'],
  ['Shift-Cmd-/', 'search the Help menu'], ['Ctrl-Cmd-Space', 'emoji and symbols'], ['Ctrl-Cmd-d', 'look up'], ['Alt-Cmd-8', 'zoom'], ['Alt-Cmd-m', 'minimise all windows'],
  ['Alt-Cmd-w', 'close all windows'], ['Ctrl-ArrowLeft', 'previous space'], ['Ctrl-ArrowRight', 'next space'], ['Ctrl-ArrowUp', 'Mission Control'],
  ['Ctrl-ArrowDown', 'application windows'], ['Ctrl-Alt-Space', 'previous input source'], ['Cmd-F5', 'VoiceOver'], ['Alt-Cmd-F5', 'accessibility shortcuts'],
  ['Ctrl-F2', 'focus the menu bar'], ['Ctrl-F3', 'focus the Dock'], ['Cmd-q', 'quit'], ['Cmd-h', 'hide'], ['Cmd-m', 'minimise'], ['Cmd-w', 'close window'],
  ['Cmd-p', 'print'], ['Cmd-n', 'new document'], ['Shift-Cmd-s', 'save as'], ['Cmd-e', 'use selection for Find'], ['Cmd-j', 'jump to selection'],
  ['Cmd-t', 'show fonts / typeset'], ['Cmd-;', 'check spelling'], ['Shift-Cmd-;', 'spelling and grammar'], ['Shift-Cmd-a', 'select none'],
] as Array<[string, string]>).map(([key, what]) => ({ key, what: `macOS: ${what}`, holder: 'macos' as const, platform: 'mac' as const }));

/** The macOS text system's Emacs-style keys, which the owner uses: Ctrl and the letter, with or without Shift. */
export const EMACS_KEYS: readonly Reserved[] = 'aekpnfbdhtlovy'.split('').flatMap((l) => [
  { key: `Ctrl-${l}`, what: `Emacs-style Ctrl-${l.toUpperCase()}`, holder: 'emacs' as const, platform: 'mac' as const },
  { key: `Ctrl-Shift-${l}`, what: `Emacs-style Ctrl-${l.toUpperCase()} with Shift (extends the selection)`, holder: 'emacs' as const, platform: 'mac' as const },
]);

export const RESERVED: readonly Reserved[] = [...MENU_KEYS, ...CODEMIRROR_KEYS, ...MACOS_KEYS, ...EMACS_KEYS];

/**
 * What holds a chord on this platform, or null when it is free of all four sets. `forCommand`:
 * the command that wants it; a key that `TAKEN_KEYS` gives that command (from that set, on this
 * platform) is not held against it.
 */
export function reservedBy(chord: string, platform: Platform, forCommand?: string): Reserved | null {
  for (const r of RESERVED) {
    if (r.platform && r.platform !== platform) continue;
    if (canonical(r.key, platform) !== chord) continue;
    if (forCommand !== undefined && takenBy(chord, platform, r.holder) === forCommand) continue;
    return r;
  }
  return null;
}

/** The command `TAKEN_KEYS` gives this chord from the reserved set `holder`, or null. */
export function takenBy(chord: string, platform: Platform, holder: Holder): string | null {
  const t = TAKEN_KEYS.find((x) => x.from === holder && (!x.platform || x.platform === platform) && canonical(x.key, platform) === chord);
  return t ? t.command : null;
}

/**
 * The CodeMirror keys to take out of the editor's keymap now: those of `TAKEN_KEYS` whose
 * command has that very chord in force (`byChord`: canonical chord → command id).
 */
export function releasedKeys(platform: Platform, byChord: ReadonlyMap<string, string>): string[] {
  return TAKEN_KEYS.filter((t) => t.from === 'codemirror' && (!t.platform || t.platform === platform) && byChord.get(canonical(t.key, platform) ?? '') === t.command).map((t) => t.key);
}

/** Keys that never make a chord on their own (refused when recorded without a modifier). */
export function needsModifier(c: Chord): boolean {
  if (c.ctrl || c.meta || c.alt) return false;
  return !/^F\d+$/.test(c.key);
}
