/**
 * The editor's tab strip (docs/11 §3): one tab per open buffer, in the order the files were
 * opened, in the pane's header. A tab shows the file's base name (with as much of its folder
 * as tells it from another open file of the same name), a dot while the buffer has unsaved
 * changes, and a close button; its tooltip is the file's path. The pane owns the buffers; the
 * strip only draws them and reports what the user chose.
 *
 * Mouse: a click shows the file (the source text keeps the focus); a middle click or the close
 * button closes it. Keyboard (WAI-ARIA tabs, automatic activation): the active tab is the one
 * Tab stop; ←/→, Home and End move along the strip and show the file; Enter goes to the text;
 * Delete closes the tab.
 */

import type { FileId } from '@texforge/protocol';

export interface TabInfo {
  file: FileId;
  dirty: boolean;
  /**
   * A read-only tab (a file of the TeX installation, pane.ts `openReadOnly`): marked with a lock,
   * labelled `label`, its tooltip `title`; never dirty.
   */
  readOnly?: { label: string; title: string };
}

export interface TabStripHost {
  show(file: FileId): void;
  close(file: FileId): void;
  focusEditor(): void;
}

export interface TabLabel {
  /** The base name. */
  name: string;
  /** The end of the folder path that tells it from other open files of the same name ('' if none needed), with its trailing '/'. */
  dir: string;
}

/**
 * The tabs' labels: the base name, and for files sharing one, the fewest trailing folders that
 * make every label of the group different (`a/intro.tex`, `b/intro.tex`; `intro.tex` and
 * `chapters/intro.tex`).
 */
export function tabLabels(files: readonly string[]): TabLabel[] {
  const parts = files.map((f) => f.split('/'));
  const names = parts.map((p) => p[p.length - 1] ?? '');
  const suffix = (p: string[], k: number): string => p.slice(Math.max(0, p.length - k)).join('/');
  return parts.map((p, i) => {
    const name = names[i]!;
    const others = parts.filter((_, j) => j !== i && names[j] === name);
    if (others.length === 0) return { name, dir: '' };
    let k = 2;
    while (k < p.length && others.some((o) => suffix(o, k) === suffix(p, k))) k++;
    const dir = p.slice(Math.max(0, p.length - k), p.length - 1).join('/');
    return { name, dir: dir ? `${dir}/` : '' };
  });
}

/** The tab to show when `file`'s closes: the next one, else the one before, else none. */
export function neighbourOf(files: readonly string[], file: string): string | null {
  const i = files.indexOf(file);
  if (i < 0) return files[0] ?? null;
  return files[i + 1] ?? files[i - 1] ?? null;
}

/** The tab `step` places along from `file`, wrapping round (next/previous tab). */
export function stepFrom(files: readonly string[], file: string | null, step: number): string | null {
  if (files.length === 0) return null;
  const i = file === null ? -1 : files.indexOf(file);
  if (i < 0) return files[step < 0 ? files.length - 1 : 0]!;
  return files[(((i + step) % files.length) + files.length) % files.length]!;
}

export class TabStrip {
  readonly element: HTMLElement;
  readonly #doc: Document;
  readonly #host: TabStripHost;
  readonly #empty: HTMLElement;
  #tabs = new Map<FileId, HTMLElement>();
  #key = '';
  #active: FileId | null = null;
  #ids = 0;

  constructor(doc: Document, host: TabStripHost) {
    this.#doc = doc;
    this.#host = host;
    const el = doc.createElement('div');
    el.className = 'ed-tabs';
    el.setAttribute('role', 'tablist');
    el.setAttribute('aria-label', 'Open files');
    el.dataset['testid'] = 'editor-tabs';
    this.#empty = doc.createElement('span');
    this.#empty.className = 'ed-tabs-empty';
    this.#empty.textContent = 'No file open';
    el.append(this.#empty);
    this.element = el;
    el.addEventListener('mousedown', (e) => this.#mousedown(e));
    el.addEventListener('click', (e) => {
      const close = (e.target as Element).closest('.ed-tab-close');
      const tab = this.#tabOf(e.target);
      if (close && tab && e.button === 0) this.#host.close(tab);
    });
    el.addEventListener('auxclick', (e) => {
      const tab = this.#tabOf(e.target);
      if (tab && e.button === 1) {
        e.preventDefault();
        this.#host.close(tab);
      }
    });
    el.addEventListener('keydown', (e) => this.#keydown(e));
    // a mouse wheel scrolls the strip sideways
    el.addEventListener(
      'wheel',
      (e) => {
        if (Math.abs(e.deltaY) > Math.abs(e.deltaX) && el.scrollWidth > el.clientWidth) {
          el.scrollLeft += e.deltaY;
          e.preventDefault();
        }
      },
      { passive: false },
    );
    el.addEventListener('scroll', () => this.#edges(), { passive: true });
  }

  /** Draw the tabs (cheap when only the dirty marks or the active tab changed). */
  render(tabs: readonly TabInfo[], active: FileId | null): void {
    // a read-only tab's label is its own; the others tell each other apart by their folders
    const own = tabs.filter((t) => !t.readOnly).map((t) => t.file);
    const ownLabels = tabLabels(own);
    const labels = tabs.map((t): TabLabel => (t.readOnly ? { name: t.readOnly.label, dir: '' } : ownLabels[own.indexOf(t.file)]!));
    const key = tabs.map((t, i) => `${t.file}\u0000${labels[i]!.dir}\u0000${t.readOnly ? 'ro' : ''}`).join('\u0001');
    const focused = this.element.contains(this.#doc.activeElement);
    if (key !== this.#key) {
      this.#key = key;
      const old = this.#tabs;
      this.#tabs = new Map();
      tabs.forEach((t, i) => this.#tabs.set(t.file, this.#make(t.file, labels[i]!, old.get(t.file), t.readOnly !== undefined)));
      for (const [f, t] of old) if (!this.#tabs.has(f)) t.remove();
      this.element.replaceChildren(...this.#tabs.values(), this.#empty);
    }
    this.#empty.hidden = tabs.length > 0;
    for (const t of tabs) {
      const el = this.#tabs.get(t.file)!;
      const on = t.file === active;
      el.setAttribute('aria-selected', String(on));
      el.tabIndex = on || (active === null && t === tabs[0]) ? 0 : -1;
      el.dataset['dirty'] = String(t.dirty);
      if (t.readOnly) {
        el.title = t.readOnly.title;
        el.setAttribute('aria-label', `${el.dataset['label']}, read-only`);
        continue;
      }
      el.title = t.dirty ? `${t.file} (unsaved changes)` : t.file;
      el.setAttribute('aria-label', `${el.dataset['label']}${t.dirty ? ', unsaved changes' : ''}`);
    }
    const moved = active !== this.#active;
    this.#active = active;
    if (moved && active !== null) this.#reveal(active);
    // a tab closed from the keyboard: the focus goes to the tab shown in its place
    if (focused && !this.element.contains(this.#doc.activeElement) && active !== null) this.#tabs.get(active)?.focus();
    this.#edges();
  }

  /** The tab element's id, for the panel's `aria-labelledby`. */
  idOf(file: FileId | null): string | null {
    return file === null ? null : (this.#tabs.get(file)?.id ?? null);
  }

  #make(file: FileId, label: TabLabel, reuse: HTMLElement | undefined, readOnly: boolean): HTMLElement {
    const doc = this.#doc;
    const tab = reuse ?? doc.createElement('div');
    tab.className = 'ed-tab';
    tab.setAttribute('role', 'tab');
    tab.dataset['testid'] = 'editor-tab';
    tab.dataset['file'] = file;
    tab.dataset['label'] = `${label.dir}${label.name}`;
    tab.dataset['readOnly'] = String(readOnly);
    if (!tab.id) tab.id = `ed-tab-${++this.#ids}`;
    const text = doc.createElement('span');
    text.className = 'ed-tab-label';
    if (readOnly) {
      // a lock before the name (drawn by the style sheet; the tab's label says "read-only")
      const lock = doc.createElement('span');
      lock.className = 'ed-tab-lock';
      lock.setAttribute('aria-hidden', 'true');
      text.append(lock);
    }
    if (label.dir) {
      const dir = doc.createElement('span');
      dir.className = 'ed-tab-dir';
      dir.textContent = label.dir;
      text.append(dir);
    }
    text.append(label.name);
    const close = doc.createElement('span');
    close.className = 'ed-tab-close';
    close.dataset['testid'] = 'editor-tab-close';
    close.title = 'Close';
    // the close button is the mouse's; the keyboard closes a tab with Delete (or ⌘W)
    close.setAttribute('aria-hidden', 'true');
    tab.replaceChildren(text, close);
    return tab;
  }

  #tabOf(target: EventTarget | null): FileId | null {
    const tab = target instanceof Element ? target.closest<HTMLElement>('.ed-tab') : null;
    return tab?.dataset['file'] ?? null;
  }

  #mousedown(e: MouseEvent): void {
    const tab = this.#tabOf(e.target);
    if (!tab) return;
    // the text keeps the focus (no focus ring on a clicked tab), and no autoscroll on a middle click
    e.preventDefault();
    if (e.button !== 0 || (e.target as Element).closest('.ed-tab-close')) return;
    this.#host.show(tab);
    this.#host.focusEditor();
  }

  #keydown(e: KeyboardEvent): void {
    const tab = this.#tabOf(e.target);
    if (!tab || e.metaKey || e.ctrlKey || e.altKey) return;
    const files = [...this.#tabs.keys()];
    const i = files.indexOf(tab);
    let to: FileId | null = null;
    if (e.key === 'ArrowRight') to = stepFrom(files, tab, 1);
    else if (e.key === 'ArrowLeft') to = stepFrom(files, tab, -1);
    else if (e.key === 'Home') to = files[0] ?? null;
    else if (e.key === 'End') to = files[files.length - 1] ?? null;
    else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      this.#host.show(tab);
      this.#host.focusEditor();
      return;
    } else if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault();
      // (the focus stays in the strip, on the tab shown next: render)
      this.#host.close(tab);
      return;
    }
    if (to === null || i < 0) return;
    e.preventDefault();
    this.#host.show(to);
    this.#tabs.get(to)?.focus();
  }

  /** Scroll the strip so that the tab is wholly in view. */
  #reveal(file: FileId): void {
    const el = this.#tabs.get(file);
    const strip = this.element;
    if (!el) return;
    const left = el.offsetLeft; // (the strip is the tabs' offset parent)
    const right = left + el.offsetWidth;
    if (left < strip.scrollLeft) strip.scrollLeft = left - 8;
    else if (right > strip.scrollLeft + strip.clientWidth) strip.scrollLeft = right - strip.clientWidth + 8;
  }

  /** Mark the ends that have tabs scrolled out of view past them (a fade, in the style sheet). */
  #edges(): void {
    const s = this.element;
    const over = s.scrollWidth > s.clientWidth + 1;
    s.dataset['moreLeft'] = String(over && s.scrollLeft > 1);
    s.dataset['moreRight'] = String(over && s.scrollLeft + s.clientWidth < s.scrollWidth - 1);
  }
}
