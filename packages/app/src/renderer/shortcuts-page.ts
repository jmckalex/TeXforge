/**
 * The Keyboard Shortcuts page (docs/11 §5a; Help → Keyboard Shortcuts, and beside Settings…):
 * every command of the registry with its key, a control that records a new chord, Reset for one
 * and for all. A chord another command, the app's menus, CodeMirror's keymaps, macOS or the
 * Emacs-style Ctrl keys use is refused with the reason. Recording a chord does not run the
 * command bound to it: while recording, every key goes to the recorder alone. It writes
 * settings.json's `"keys"`, and the new key takes effect at once (menus, tooltips, palette).
 */

import { refusal, resolveKeys, titleOf, type Command, type ResolvedKeys } from '../shared/commands/index.ts';
import { chordFromEvent, chordId, cmKey, display, needsModifier, type Platform } from '../shared/keys.ts';
import { h } from './dom.ts';
import { deepActive } from './popover.ts';

export interface ShortcutsHost {
  commands: readonly Command[];
  platform: Platform;
  /** The user's `keys` now. */
  overrides(): Record<string, string | null>;
  keys(): ResolvedKeys;
  /** Write the whole `keys` setting. */
  save(keys: Record<string, string | null>): Promise<void>;
  /** While true, the app's keys run nothing (the recorder has them). */
  recording(on: boolean): void;
  settings(): unknown;
}

export class ShortcutsPage {
  readonly element: HTMLElement;
  readonly #host: ShortcutsHost;
  readonly #list: HTMLElement;
  readonly #problems: HTMLElement;
  readonly #filter: HTMLInputElement;
  #returnFocus: HTMLElement | null = null;
  #recording: { id: string; button: HTMLButtonElement } | null = null;
  #message = new Map<string, string>();
  readonly #capture = (e: KeyboardEvent): void => this.#record(e);

  constructor(host: ShortcutsHost) {
    this.#host = host;
    this.#filter = h('input', { class: 'ks-filter', type: 'search', placeholder: 'Find a command', 'aria-label': 'Find a command', 'data-testid': 'shortcuts-filter', spellcheck: 'false' });
    this.#filter.addEventListener('input', () => this.render());
    const resetAll = h('button', { class: 'ks-button', type: 'button', 'data-testid': 'shortcuts-reset-all' }, 'Reset All');
    resetAll.addEventListener('click', () => void this.#host.save({}));
    const close = h('button', { class: 'ks-button', type: 'button', 'data-testid': 'shortcuts-close' }, 'Done');
    close.addEventListener('click', () => this.close());
    this.#problems = h('div', { class: 'ks-problems', role: 'alert', 'data-testid': 'shortcuts-problems' });
    this.#list = h('div', { class: 'ks-list', role: 'table', 'aria-label': 'Commands and their keys', 'data-testid': 'shortcuts-list' });
    const box = h(
      'div',
      { class: 'ks-box', role: 'dialog', 'aria-label': 'Keyboard Shortcuts', 'aria-modal': 'true' },
      h('header', { class: 'ks-head' }, h('h1', {}, 'Keyboard Shortcuts'), this.#filter, resetAll, close),
      h('p', { class: 'ks-help' }, 'Click a key to record a new one; Backspace removes it, Escape keeps the old one. Saved in settings.json under "keys".'),
      this.#problems,
      this.#list,
    );
    this.element = h('div', { class: 'ks-overlay', hidden: true, 'data-testid': 'shortcuts-page' }, box);
    this.element.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !this.#recording) {
        e.preventDefault();
        this.close();
      }
    });
  }

  get open(): boolean {
    return !this.element.hidden;
  }

  show(): void {
    if (!this.open) this.#returnFocus = deepActive();
    this.element.hidden = false;
    this.render();
    this.#filter.focus();
  }

  close(): void {
    this.#stop();
    this.element.hidden = true;
    const back = this.#returnFocus;
    this.#returnFocus = null;
    if (back?.isConnected) back.focus();
  }

  /** Again from the keys in force (after a save, or settings.json edited by hand). */
  render(): void {
    if (!this.open) return;
    const keys = this.#host.keys();
    const overrides = this.#host.overrides();
    const problems = keys.problems.filter((p) => !this.#message.has(p.id));
    this.#problems.replaceChildren(...problems.map((p) => h('p', {}, p.reason)));
    this.#problems.hidden = problems.length === 0;
    const q = this.#filter.value.trim().toLowerCase();
    const rows: HTMLElement[] = [];
    let section = '';
    for (const c of this.#host.commands) {
      const title = titleOf(c, this.#host.settings());
      const where = c.menu ? [c.menu.menu, c.menu.submenu].filter(Boolean).join(' → ') : 'Toolbar';
      if (q && !`${title} ${where} ${c.id}`.toLowerCase().includes(q)) continue;
      if (where !== section) {
        section = where;
        rows.push(h('div', { class: 'ks-section', role: 'row' }, h('span', { role: 'columnheader' }, where)));
      }
      const bound = keys.byId.get(c.id);
      const fixed = c.menuItem !== undefined;
      const keyButton = h(
        'button',
        {
          class: `ks-key${bound ? '' : ' none'}`,
          type: 'button',
          disabled: fixed,
          'aria-label': `${title}: ${bound ? bound.display : 'no key'}${fixed ? ' (set by the menu)' : '. Press to record a new key'}`,
          'data-testid': `shortcut-key-${c.id}`,
        },
        bound ? bound.display : '—',
      );
      keyButton.addEventListener('click', () => this.#start(c.id, keyButton));
      const reset = h('button', { class: 'ks-reset', type: 'button', disabled: !(c.id in overrides), 'data-testid': `shortcut-reset-${c.id}`, 'aria-label': `Reset ${title}` }, 'Reset');
      reset.addEventListener('click', () => {
        const next = { ...this.#host.overrides() };
        delete next[c.id];
        this.#message.delete(c.id);
        void this.#host.save(next);
      });
      const msg = this.#message.get(c.id);
      rows.push(
        h(
          'div',
          { class: 'ks-row', role: 'row', 'data-id': c.id },
          h('span', { class: 'ks-title', role: 'cell' }, title, bound?.from === 'user' ? h('span', { class: 'ks-changed' }, ' (changed)') : null),
          h('span', { role: 'cell' }, keyButton),
          h('span', { role: 'cell' }, fixed ? h('span', { class: 'ks-fixed' }, 'menu') : reset),
          msg ? h('span', { class: 'ks-message', role: 'alert', 'data-testid': `shortcut-message-${c.id}` }, msg) : null,
        ),
      );
    }
    this.#list.replaceChildren(...rows);
  }

  #start(id: string, button: HTMLButtonElement): void {
    this.#stop();
    this.#recording = { id, button };
    button.classList.add('recording');
    button.textContent = 'Press a key…';
    this.#host.recording(true);
    window.addEventListener('keydown', this.#capture, true);
    window.addEventListener('keyup', this.#swallow, true);
    button.addEventListener('blur', this.#onBlur);
  }

  readonly #swallow = (e: KeyboardEvent): void => {
    e.preventDefault();
    e.stopPropagation();
  };

  readonly #onBlur = (): void => {
    if (this.#recording) {
      this.#stop();
      this.render();
    }
  };

  #stop(): void {
    if (!this.#recording) return;
    this.#recording.button.removeEventListener('blur', this.#onBlur);
    this.#recording = null;
    window.removeEventListener('keydown', this.#capture, true);
    window.removeEventListener('keyup', this.#swallow, true);
    // the key's own keyup comes after: let the app's keys work again only then
    setTimeout(() => this.#host.recording(false), 0);
  }

  #record(e: KeyboardEvent): void {
    const rec = this.#recording;
    if (!rec) return;
    // every key is the recorder's: nothing else sees it, and no command runs
    e.preventDefault();
    e.stopPropagation();
    if (['Shift', 'Control', 'Alt', 'Meta', 'CapsLock', 'Fn'].includes(e.key)) return;
    const id = rec.id;
    if (e.key === 'Escape' && !e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
      this.#message.delete(id);
      this.#stop();
      this.render();
      return;
    }
    const chord = chordFromEvent(e);
    if ((e.key === 'Backspace' || e.key === 'Delete') && !e.altKey && !e.ctrlKey && !e.metaKey) {
      this.#message.set(id, 'No key now.');
      this.#stop();
      void this.#host.save({ ...this.#host.overrides(), [id]: null });
      return;
    }
    if (!chord) return;
    const platform = this.#host.platform;
    const key = cmKey(chord, platform);
    let why = needsModifier(chord) ? `${display(chord, platform)} needs ⌘, Ctrl or ⌥ with it` : refusal(key, platform, id);
    if (!why) {
      const holder = this.#host.keys().byChord.get(chordId(chord));
      if (holder && holder !== id) {
        const other = this.#host.commands.find((c) => c.id === holder);
        why = `${display(chord, platform)} is already ${other ? titleOf(other, this.#host.settings()) : holder}’s key`;
      }
    }
    this.#stop();
    if (why) {
      this.#message.set(id, `Refused: ${why}.`);
      this.render();
      return;
    }
    const next = { ...this.#host.overrides(), [id]: key };
    // check the whole set as the app will (a swap, for instance, is fine)
    const check = resolveKeys(next, platform).problems.find((p) => p.id === id);
    if (check) {
      this.#message.set(id, `Refused: ${check.reason}.`);
      this.render();
      return;
    }
    this.#message.delete(id);
    void this.#host.save(next);
  }
}
