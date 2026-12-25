/**
 * The editor's toolbar (docs/11 §5a), in the manner of Clew's: groups with separators, a
 * dropdown for the rest of a group (sectioning, text, mathematics, environments, figures and
 * tables, references), the symbol palette's Σ, and at the right end the typeset side (Show Log,
 * with the number of errors, and Export PDF). Made from the command registry: a command with
 * `toolbar: { group, icon }` is a button, with `toolbar: { group, dropdown: true }` a row of its
 * group's dropdown. What does not fit goes into "more".
 *
 * Every control has a tooltip with its key, an accessible name, and is reachable from the
 * keyboard (Tab to the toolbar, arrows along it, Return or Space, ↓ opens a dropdown, Escape back
 * to the editor). A press never takes the focus from the editor, so typing goes on after a
 * click. Nothing on it appears and disappears within a keystroke's round trip (docs/08 §4): the
 * error count changes only once it has held (extras.ts).
 */

import type { Command, ToolbarGroup } from '../shared/commands/index.ts';
import { h } from './dom.ts';
import { gridPicker, menuList, type MenuRow, type Popover } from './popover.ts';
import { tableGallery, type GalleryOptions } from './table-gallery.ts';
import { diagramGallery } from './diagram-gallery.ts';
import type { DiagramTemplate } from '../shared/picture-api.ts';
import type { GalleryChoice } from '@texforge/editor';
import { layoutToolbar } from './toolbar-layout.ts';
import { icon } from './toolbar-icons.ts';

export interface ToolbarHost {
  commands: readonly Command[];
  /** Run a command; `keyboard`: it was chosen from the keyboard (focus moves accordingly). */
  run(id: string, keyboard: boolean): void;
  /** The key in force, for people (⌘B), or ''. */
  keyOf(id: string): string;
  titleOf(c: Command): string;
  enabled(c: Command): boolean;
  visible(c: Command): boolean;
  focusEditor(): void;
}

const LEFT: readonly ToolbarGroup[] = ['sectioning', 'text', 'math', 'lists', 'floats', 'references', 'tools'];
const DROPDOWN: Record<string, { icon: string; label: string }> = {
  sectioning: { icon: 'heading', label: 'Sectioning' },
  text: { icon: 'text', label: 'More text' },
  math: { icon: 'sqrt', label: 'More mathematics' },
  lists: { icon: 'environment', label: 'Lists and environments' },
  floats: { icon: 'caret', label: 'More figures and tables' },
  references: { icon: 'references', label: 'References and files' },
  tools: { icon: 'caret', label: 'More tools' },
};
/** Where a group's dropdown sits among its buttons (by `order`). */
const DROPDOWN_ORDER = 50;

interface Control {
  id: string;
  group: string;
  el: HTMLButtonElement;
  command?: Command;
  dropdown?: string;
  width: number;
}

export class Toolbar {
  readonly element: HTMLElement;
  readonly #host: ToolbarHost;
  readonly #popover: Popover;
  readonly #left: HTMLElement;
  readonly #right: HTMLElement;
  readonly #more: HTMLButtonElement;
  #controls: Control[] = [];
  #rightControls: Control[] = [];
  #overflow: string[] = [];
  #measured = false;
  #badge: HTMLElement | null = null;
  readonly #resize: ResizeObserver;

  constructor(host: ToolbarHost, popover: Popover) {
    this.#host = host;
    this.#popover = popover;
    this.#left = h('div', { class: 'tb-side' });
    this.#right = h('div', { class: 'tb-side tb-right' });
    this.#more = this.#button('tb-more', 'more', 'More', () => this.#openMore(false));
    this.#more.setAttribute('aria-haspopup', 'menu');
    this.#more.hidden = true;
    this.element = h('div', { class: 'tb', role: 'toolbar', 'aria-label': 'Insert and typeset', 'data-testid': 'toolbar' }, this.#left, this.#more, this.#right);
    this.element.addEventListener('keydown', (e) => this.#key(e));
    this.#build();
    this.#resize = new ResizeObserver(() => this.layout());
    this.#resize.observe(this.element);
  }

  /** Titles, keys, enabled states again (the keys or the project changed). */
  refresh(): void {
    for (const c of [...this.#controls, ...this.#rightControls]) {
      if (c.command) this.#describe(c.el, this.#host.titleOf(c.command), c.command.id, c.command.detail, !this.#host.enabled(c.command));
    }
  }

  /** The control that runs a command (for the table picker's anchor), if it is on the bar. */
  anchorFor(id: string): HTMLElement | null {
    const c = this.#controls.find((x) => x.command?.id === id) ?? this.#rightControls.find((x) => x.command?.id === id);
    if (!c || c.el.hidden || !this.element.isConnected || this.element.offsetParent === null) return null;
    return c.el;
  }

  /** The number of errors on Show Log (0 hides it). */
  setErrors(n: number): void {
    if (!this.#badge) return;
    this.#badge.textContent = n > 99 ? '99+' : String(n);
    this.#badge.hidden = n === 0;
    const log = this.#rightControls.find((c) => c.command?.id === 'typeset.show-log');
    if (log?.command) {
      const base = this.#host.titleOf(log.command);
      log.el.setAttribute('aria-label', n ? `${base}, ${n} error${n === 1 ? '' : 's'}` : base);
    }
  }

  dispose(): void {
    this.#resize.disconnect();
  }

  layout(): void {
    if (!this.element.isConnected || this.element.clientWidth === 0) return;
    if (!this.#measured) {
      for (const c of [...this.#controls, ...this.#rightControls]) {
        c.el.hidden = false;
        c.width = c.el.offsetWidth + 2;
      }
      this.#more.hidden = false;
      this.#measured = this.#controls.every((c) => c.width > 2);
    }
    const moreWidth = this.#more.offsetWidth + 2 || 30;
    const right = this.#rightControls.reduce((w, c) => w + c.width, 0);
    const l = layoutToolbar(this.#controls, right, this.element.clientWidth - 12, moreWidth, 9);
    for (const c of this.#controls) c.el.hidden = !l.shown.has(c.id);
    this.#overflow = l.overflow;
    this.#more.hidden = l.overflow.length === 0;
    // separators: before the first shown control of each group after the first
    let group: string | null = null;
    for (const c of this.#controls) {
      c.el.classList.remove('tb-sep');
      if (c.el.hidden) continue;
      if (group !== null && c.group !== group) c.el.classList.add('tb-sep');
      group = c.group;
    }
    this.#roving();
  }

  // ---------------------------------------------------------------- building

  #build(): void {
    const cmds = this.#host.commands.filter((c) => c.toolbar);
    const groups = [...LEFT, 'typeset' as const];
    for (const g of groups) {
      const inGroup = cmds.filter((c) => c.toolbar!.group === g);
      const buttons = inGroup.filter((c) => c.toolbar!.icon).map((c) => ({ order: c.toolbar!.order ?? 100, c }));
      const drop = inGroup.filter((c) => c.toolbar!.dropdown);
      const items: Array<{ order: number; c?: Command; dropdown?: string }> = [...buttons];
      if (drop.length) items.push({ order: DROPDOWN_ORDER, dropdown: g });
      items.sort((a, b) => a.order - b.order);
      for (const it of items) {
        let control: Control;
        if (it.c) {
          const c = it.c;
          const el = this.#button(`tb-${c.id}`, c.toolbar!.icon!, this.#host.titleOf(c), (keyboard) => this.#host.run(c.id, keyboard));
          this.#describe(el, this.#host.titleOf(c), c.id, c.detail, !this.#host.enabled(c));
          if (c.id === 'typeset.show-log') {
            this.#badge = h('span', { class: 'tb-badge', hidden: true, 'data-testid': 'log-badge', 'aria-hidden': 'true' });
            el.append(this.#badge);
          }
          control = { id: c.id, group: g, el, command: c, width: 0 };
        } else {
          const d = DROPDOWN[it.dropdown!]!;
          const el = this.#button(`tb-menu-${g}`, d.icon, d.label, (keyboard) => this.#openDropdown(g, el, keyboard));
          el.setAttribute('aria-haspopup', 'menu');
          el.setAttribute('aria-expanded', 'false');
          el.title = d.label;
          if (d.icon !== 'caret') el.append(icon('caret', 10));
          el.classList.add('tb-drop');
          control = { id: `menu:${g}`, group: g, el, dropdown: g, width: 0 };
        }
        if (g === 'typeset') {
          this.#rightControls.push(control);
          this.#right.append(control.el);
        } else {
          this.#controls.push(control);
          this.#left.append(control.el);
        }
      }
    }
    this.#roving();
  }

  #button(testid: string, iconName: string, label: string, run: (keyboard: boolean) => void): HTMLButtonElement {
    const b = h('button', { class: 'tb-btn', type: 'button', tabindex: -1, 'aria-label': label, 'data-testid': testid }, icon(iconName));
    b.addEventListener('pointerdown', (e) => e.preventDefault());
    let keyboard = false;
    b.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') keyboard = true;
    });
    b.addEventListener('click', () => {
      const k = keyboard;
      keyboard = false;
      if (!b.disabled) run(k);
    });
    return b;
  }

  #describe(el: HTMLButtonElement, title: string, id: string, detail: string | undefined, disabled: boolean): void {
    const key = this.#host.keyOf(id);
    el.title = `${title}${key ? ` (${key})` : ''}${detail ? `\n${detail}` : ''}`;
    if (!el.querySelector('.tb-badge') || el.getAttribute('aria-label') === null) el.setAttribute('aria-label', title);
    if (key) el.setAttribute('aria-keyshortcuts', key);
    else el.removeAttribute('aria-keyshortcuts');
    el.disabled = disabled;
  }

  #rows(group: string): MenuRow[] {
    return this.#host.commands
      .filter((c) => c.toolbar?.group === group && c.toolbar.dropdown && this.#host.visible(c))
      .sort((a, b) => (a.toolbar!.order ?? 100) - (b.toolbar!.order ?? 100))
      .map((c) => ({
        label: this.#host.titleOf(c),
        key: this.#host.keyOf(c.id),
        ...(c.detail ? { detail: c.detail } : {}),
        disabled: !this.#host.enabled(c),
        testid: `tb-row-${c.id}`,
        run: () => this.#host.run(c.id, false),
      }));
  }

  #openDropdown(group: string, anchor: HTMLElement, keyboard: boolean): void {
    if (this.#popover.anchor === anchor) {
      this.#popover.close(true);
      return;
    }
    const list = menuList(this.#rows(group), () => this.#popover.close(false));
    list.dataset['testid'] = `tb-dropdown-${group}`;
    this.#popover.open(anchor, list, { label: DROPDOWN[group]!.label, keyboard });
  }

  #openMore(keyboard: boolean): void {
    if (this.#popover.anchor === this.#more) {
      this.#popover.close(true);
      return;
    }
    const rows: MenuRow[] = [];
    for (const id of this.#overflow) {
      const c = this.#controls.find((x) => x.id === id)!;
      if (c.command) {
        const cmd = c.command;
        rows.push({ label: this.#host.titleOf(cmd), key: this.#host.keyOf(cmd.id), disabled: !this.#host.enabled(cmd), testid: `tb-row-${cmd.id}`, run: () => this.#host.run(cmd.id, keyboard) });
      } else rows.push(...this.#rows(c.dropdown!));
    }
    const list = menuList(rows, () => this.#popover.close(false));
    list.dataset['testid'] = 'tb-more-list';
    this.#popover.open(this.#more, list, { label: 'More', keyboard });
  }

  /** The table size picker, below the table button (or at the top of the editor). */
  pickSize(anchor: HTMLElement | null, keyboard: boolean, at: { x: number; y: number } | undefined, done: (size: { rows: number; cols: number } | null) => void): void {
    let chosen = false;
    const picker = gridPicker((rows, cols) => {
      chosen = true;
      this.#popover.close(false);
      done({ rows, cols });
    });
    this.#popover.open(anchor, picker, { label: 'Table size', keyboard: true, ...(at ? { at } : {}), onClose: () => (chosen ? undefined : done(null)) });
    void keyboard;
  }

  /** Insert → Table…'s gallery (table-gallery.ts), below the table button (or at the top of the editor). */
  pickTable(anchor: HTMLElement | null, at: { x: number; y: number } | undefined, o: GalleryOptions, done: (choice: GalleryChoice | null) => void): void {
    let chosen = false;
    const gallery = tableGallery(o, (choice) => {
      chosen = true;
      this.#popover.close(false);
      done(choice);
    });
    this.#popover.open(anchor, gallery, { label: 'Table', keyboard: true, ...(at ? { at } : {}), onClose: () => (chosen ? undefined : done(null)) });
  }

  /** Insert → Commutative Diagram…'s templates (diagram-gallery.ts), at the top of the editor. */
  pickDiagram(anchor: HTMLElement | null, at: { x: number; y: number } | undefined, done: (template: DiagramTemplate | null) => void): void {
    let chosen = false;
    const gallery = diagramGallery((template) => {
      chosen = true;
      this.#popover.close(false);
      done(template);
    });
    this.#popover.open(anchor, gallery, { label: 'Commutative diagram', keyboard: true, ...(at ? { at } : {}), onClose: () => (chosen ? undefined : done(null)) });
  }

  // ---------------------------------------------------------------- keyboard

  #visible(): HTMLButtonElement[] {
    return [...this.#controls.map((c) => c.el), this.#more, ...this.#rightControls.map((c) => c.el)].filter((b) => !b.hidden);
  }

  #roving(): void {
    const vis = this.#visible();
    if (!vis.some((b) => b.tabIndex === 0)) {
      for (const b of [...this.#controls.map((c) => c.el), this.#more, ...this.#rightControls.map((c) => c.el)]) b.tabIndex = -1;
      if (vis[0]) vis[0].tabIndex = 0;
    }
  }

  #key(e: KeyboardEvent): void {
    if (this.#popover.isOpen && this.#popover.element.contains(e.target as Node)) return;
    const vis = this.#visible();
    const i = vis.indexOf(e.target as HTMLButtonElement);
    if (i < 0) return;
    let next = -1;
    if (e.key === 'ArrowRight') next = (i + 1) % vis.length;
    else if (e.key === 'ArrowLeft') next = (i - 1 + vis.length) % vis.length;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = vis.length - 1;
    else if (e.key === 'ArrowDown' && vis[i]!.getAttribute('aria-haspopup')) {
      e.preventDefault();
      const c = this.#controls.find((x) => x.el === vis[i]);
      if (c?.dropdown) this.#openDropdown(c.dropdown, c.el, true);
      else if (vis[i] === this.#more) this.#openMore(true);
      return;
    } else if (e.key === 'Escape') {
      e.preventDefault();
      this.#host.focusEditor();
      return;
    }
    if (next >= 0) {
      e.preventDefault();
      for (const b of vis) b.tabIndex = -1;
      vis[next]!.tabIndex = 0;
      vis[next]!.focus();
    }
  }
}
