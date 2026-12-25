/**
 * Running registry commands in the window (docs/11 §5a; handover/ui-insert.md "Adding a
 * command"): from keys (the editor's keymap for commands scoped to the editor, a window listener
 * for the others), from the native menu (`run-command`), the toolbar and the command palette.
 *
 * The scope rule: a command scoped to the editor acts on a key only while the source editor has
 * the focus (⌘B in a search field does nothing). Chosen with the mouse (menu, toolbar) or in the
 * palette, it gives the editor the focus back and acts. A menu item fired by its key just after
 * the editor's keymap ran the same command is the same keystroke, and is not run twice.
 */

import type { KeyBinding } from '@codemirror/view';
import type { GalleryChoice, InsertSpec, TableCommand, TexEditorPane } from '@texforge/editor';

import { COMMANDS, commandById, platformOf, resolveKeys, type Command, type ResolvedKeys } from '../../shared/commands/index.ts';
import { MENU_KEYS_IN_WINDOW } from '../../shared/commands/project-tools.ts';
import { canonical, chordFromEvent, chordId, FIXED_KEYS, releasedKeys } from '../../shared/keys.ts';
import type { EditorPane } from '../panes.ts';

/** What the runner needs of the editor pane beyond `EditorPane` (TexEditorPane has it). */
export interface RegistryEditor {
  insert(spec: InsertSpec): boolean;
  runCommand(id: string): boolean;
  hasFocus(): boolean;
  setCommandKeys(bindings: readonly KeyBinding[], released?: readonly string[]): void;
  textOf(file: string): string | null;
  insertInto(file: string, from: number, insert: string): boolean;
  /** The package or class named at the cursor (editor/src/package-docs.ts), or null. */
  packageAtCursor(): string | null;
  /** Keys from the bibliography panel, at the cursor (editor/src/cite.ts). */
  cite(keys: readonly string[], command: string): boolean;
  /** Ask main for the document's bibliographies again (the bibliography panel's file list). */
  refreshBibliographies(): Promise<void>;
  focus(): void;
  readonly active: string | null;
  /** An Edit → Table command with its argument (Paragraph Column's width). */
  tableCommand(cmd: TableCommand, arg?: string): boolean;
  /** Insert → Table…'s table at the cursor, its packages in the same undo step. */
  insertTable(choice: GalleryChoice): boolean;
}
// TexEditorPane must keep providing it
const _editorHasIt = (p: TexEditorPane): RegistryEditor => p;
void _editorHasIt;

export function registryEditor(pane: EditorPane): RegistryEditor | null {
  const p = pane as EditorPane & Partial<RegistryEditor>;
  return typeof p.insert === 'function' && typeof p.setCommandKeys === 'function' ? (p as unknown as RegistryEditor) : null;
}

export type Source = 'key' | 'menu' | 'menu-key' | 'toolbar' | 'toolbar-key' | 'palette';

export interface RunnerHost {
  editor: RegistryEditor | null;
  hasProject(): boolean;
  /** `run: 'insert'`: the insertion (with the package offer). */
  insert(c: Command, spec: InsertSpec): void;
  /** `run: 'window'`: the window's handler. False when there is none. */
  window(c: Command, source: Source): boolean | Promise<boolean>;
  /** `run: 'main'`. */
  main(id: string): Promise<boolean>;
}

export class CommandRunner {
  readonly #host: RunnerHost;
  readonly platform = platformOf(/Mac/i.test(navigator.platform) ? 'darwin' : navigator.platform);
  #keys: ResolvedKeys = resolveKeys(undefined, this.platform);
  #overrides: Record<string, unknown> | undefined = undefined;
  /** Commands of snippet files (docs/18 §7): not in the registry, run by the window's scripts. */
  #extra = new Map<string, Command>();
  #runExtra: ((id: string, source: Source) => Promise<boolean>) | null = null;
  #recording = false;
  /** Told of every command run (a macro being recorded keeps those not run by a key). */
  onRun: ((id: string, source: Source) => void) | null = null;
  /** The last command run from a key, and when (a menu accelerator for it right after is the same keystroke). */
  #lastKey: { id: string; at: number } | null = null;
  readonly #listeners = new Set<() => void>();

  constructor(host: RunnerHost) {
    this.#host = host;
    window.addEventListener('keydown', (e) => this.#windowKey(e));
  }

  get keys(): ResolvedKeys {
    return this.#keys;
  }

  /** The keys changed: from settings.json's `keys` (problems are returned for the caller to show). */
  applyKeys(overrides: Record<string, unknown> | undefined): ResolvedKeys {
    this.#overrides = overrides;
    this.#keys = resolveKeys(overrides, this.platform, this.commands);
    const bindings: KeyBinding[] = [];
    for (const [id, k] of this.#keys.byId) {
      const c = this.command(id);
      if (!c || k.from === 'menu' || scopeOf(c) !== 'editor') continue;
      bindings.push({ key: k.key, preventDefault: true, run: () => this.#fromKey(id) });
    }
    // CodeMirror keys a command takes on purpose (shared/commands/taken.ts) leave the editor's keymap
    this.#host.editor?.setCommandKeys(bindings, releasedKeys(this.platform, this.#keys.byChord));
    for (const fn of this.#listeners) fn();
    return this.#keys;
  }

  /** The registry's commands and those of snippet files. */
  get commands(): readonly Command[] {
    return this.#extra.size ? [...COMMANDS, ...this.#extra.values()] : COMMANDS;
  }

  command(id: string): Command | undefined {
    return commandById(id) ?? this.#extra.get(id);
  }

  /** The commands of the snippet files now (their keys are applied with the user's). */
  setExtraCommands(cs: readonly Command[], run: (id: string, source: Source) => Promise<boolean>): ResolvedKeys {
    this.#extra = new Map(cs.map((c) => [c.id, c]));
    this.#runExtra = run;
    return this.applyKeys(this.#overrides);
  }

  onKeysChanged(fn: () => void): void {
    this.#listeners.add(fn);
  }

  /** The Keyboard Shortcuts page is recording a chord: no key runs anything meanwhile. */
  set recording(on: boolean) {
    this.#recording = on;
  }

  get recording(): boolean {
    return this.#recording;
  }

  keyOf(id: string): string {
    return this.#keys.byId.get(id)?.display ?? '';
  }

  enabled(c: Command): boolean {
    return c.project === false || this.#host.hasProject();
  }

  /** Run a command. True if it did something. */
  async run(id: string, source: Source): Promise<boolean> {
    const c = this.command(id);
    if (!c) return false;
    if (this.#recording && (source === 'key' || source === 'menu-key')) return false;
    if (source === 'menu-key' && this.#lastKey?.id === id && performance.now() - this.#lastKey.at < 400) return false;
    if (!this.enabled(c)) return false;
    const editor = this.#host.editor;
    if (scopeOf(c) === 'editor') {
      if ((source === 'key' || source === 'menu-key') && !editor?.hasFocus()) return false;
      if (source !== 'key' && source !== 'menu-key') editor?.focus();
    }
    this.onRun?.(id, source);
    if (this.#extra.has(id)) return this.#runExtra?.(id, source) ?? false;
    if (c.run === 'insert') {
      if (!c.insert) return false;
      this.#host.insert(c, c.insert);
      return true;
    }
    if (c.run === 'editor') return editor?.runCommand(id) ?? false;
    if (c.run === 'main') return this.#host.main(id);
    return this.#host.window(c, source);
  }

  #fromKey(id: string): boolean {
    if (this.#recording) return true;
    this.#lastKey = { id, at: performance.now() };
    void this.run(id, 'key');
    return true;
  }

  /** Keys of commands scoped to the window, wherever the focus is in it. */
  #windowKey(e: KeyboardEvent): void {
    if (e.defaultPrevented || this.#recording) return;
    const chord = chordFromEvent(e);
    if (!chord || !(chord.meta || chord.ctrl || chord.alt || /^F\d/.test(chord.key))) return;
    // Option with a letter types on a Mac: while a syllable is composed the key is the input method's
    if (e.isComposing && chord.alt && !chord.ctrl && !chord.meta) return;
    const ch = chordId(chord);
    // Also the menu's key of View → Actual Size, Fit Width, Fit Page (⌘0, ⌘9, ⌘8): it acts here,
    // wherever the focus is, as the menu says (MENU_KEYS_IN_WINDOW; handover/project-tools.md).
    const id =
      this.#keys.byChord.get(ch) ??
      [...this.#keys.byId].find(([i, k]) => k.from === 'menu' && k.chord === ch && MENU_KEYS_IN_WINDOW.has(i))?.[0] ??
      // Ctrl+Tab and Ctrl+Shift+Tab: the tabs' fixed second keys
      FIXED_KEYS.find((f) => canonical(f.key, this.platform) === ch)?.command;
    if (!id) return;
    const c = this.command(id);
    if (!c || scopeOf(c) !== 'window') return;
    e.preventDefault();
    // a command with a check mark switches once for each press: a held key's repeats are taken,
    // so that nothing is typed, and do nothing (where it would end up is else chance)
    if (e.repeat && (c.checked !== undefined || c.checkedView !== undefined)) return;
    this.#lastKey = { id, at: performance.now() };
    void this.run(id, 'key');
  }
}

export function scopeOf(c: Command): 'editor' | 'window' {
  return c.scope ?? (c.run === 'insert' || c.run === 'editor' ? 'editor' : 'window');
}

export { COMMANDS };
