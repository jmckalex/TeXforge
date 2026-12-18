/**
 * Keys that a registry command takes on purpose from one of the reserved sets of
 * `shared/keys.ts`, each with its reason. Everything else in those sets stays off limits.
 *
 * - The collision test (packages/app/test/commands.test.ts), settings.json's `"keys"` and the
 *   Keyboard Shortcuts page let the named command, and only it, have the key.
 * - A key taken from CodeMirror is removed from the editor's keymap while the command has it
 *   (`CommandRunner.applyKeys` → the editor pane's `setCommandKeys(bindings, released)`), so the
 *   CodeMirror command is really gone rather than shadowed by precedence. If the user gives the
 *   command another key, CodeMirror's binding comes back.
 *
 * Data only, no imports: shared/keys.ts reads it.
 */

export interface TakenKey {
  /** In CodeMirror's notation, as the reserved set writes it. */
  key: string;
  platform?: 'mac' | 'other';
  /** The reserved set it is taken from. */
  from: 'codemirror' | 'macos' | 'emacs' | 'menu';
  /** The registry command that may have it. */
  command: string;
  why: string;
}

export const TAKEN_KEYS: readonly TakenKey[] = [
  {
    key: 'Mod-/',
    from: 'codemirror',
    command: 'edit.toggle-comment',
    why: 'the same key for the same command: CodeMirror’s comment toggle, now an item of the Edit menu that can be rebound',
  },
  {
    key: 'Cmd-w',
    platform: 'mac',
    from: 'macos',
    command: 'file.close-tab',
    why: 'with tabs, ⌘W closes the tab, as in every tabbed Mac program; with one tab or none it still closes the window, and File → Close Window has ⇧⌘W',
  },
  {
    key: 'Mod-i',
    platform: 'mac',
    from: 'codemirror',
    command: 'insert.italic',
    why: '⌘B and ⌘I are what every writer’s hands expect; CodeMirror’s select parent syntax is hardly missed when writing LaTeX',
  },
  {
    key: 'Cmd-e',
    platform: 'mac',
    from: 'macos',
    command: 'insert.emph',
    why: '\\emph is the commonest markup of all; Use Selection for Find is a Cocoa menu convention that TeXforge’s menus do not have',
  },
  {
    key: 'Ctrl-l',
    platform: 'mac',
    from: 'emacs',
    command: 'edit.recenter',
    why: 'it is Emacs’s Ctrl-L itself (recentre), which the owner uses',
  },
  {
    key: 'Ctrl-l',
    platform: 'mac',
    from: 'codemirror',
    command: 'edit.recenter',
    why: 'CodeMirror puts select line on Ctrl-L on a Mac, where the owner’s Ctrl-L is Emacs’s recentre',
  },
];
