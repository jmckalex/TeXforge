/**
 * Taking CodeMirror's own bindings out of the editor's keymap: the keys the app's command
 * registry takes on purpose (packages/app/src/shared/commands/taken.ts, e.g. ⌘I for Italic
 * instead of CodeMirror's select parent syntax). Removed, not shadowed: the binding is not in
 * the keymap at all while the registry command has its key.
 */

import type { KeyBinding } from '@codemirror/view';

const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform ?? '');

/** A key in CodeMirror's notation as one comparable string ('Mod-i' → 'meta-i' on a Mac). */
export function normalKey(key: string, mac = isMac): string {
  const parts = key.split(/-(?!$)/);
  const name = parts.pop()!;
  const mods = new Set<string>();
  for (const p of parts) {
    const m = p.toLowerCase();
    if (m === 'mod') mods.add(mac ? 'meta' : 'ctrl');
    else if (m === 'cmd' || m === 'meta' || m === 'm') mods.add('meta');
    else if (m === 'ctrl' || m === 'control' || m === 'c') mods.add('ctrl');
    else if (m === 'alt' || m === 'option' || m === 'a') mods.add('alt');
    else if (m === 'shift' || m === 's') mods.add('shift');
  }
  return [...[...mods].sort(), name.length === 1 ? name.toLowerCase() : name].join('-');
}

/** `bindings` without those whose key on this platform is one of `released`. */
export function withoutKeys(bindings: readonly KeyBinding[], released: readonly string[], mac = isMac): KeyBinding[] {
  if (released.length === 0) return [...bindings];
  const gone = new Set(released.map((k) => normalKey(k, mac)));
  return bindings.filter((b) => {
    const k = (mac ? b.mac : (b.win ?? b.linux)) ?? b.key;
    return !k || !gone.has(normalKey(k, mac));
  });
}
