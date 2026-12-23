/**
 * Draws a settings form (shared/settings-window-api.ts `FormModel`) for the Settings and Project
 * Settings windows: a section per group, a row per setting with its label, help and control (a
 * switch, a number with its range, a popup of choices, a text field), and the lines a project
 * window shows but does not change (some with a button that runs one of main's own commands, such
 * as Allow Programs…, which asks the user in main's question). A change is handed to main at once (a switch, a choice) or
 * when the typing stops or the field is left (text, numbers); a value main refuses stays in the
 * field, marked, with main's reason beside it, and is not saved. A new form from main (the file
 * changed, a menu changed a setting) updates the controls in place, leaving alone a field being
 * typed in.
 *
 * With a side bar (`FormOptions.sidebar`) the form shows one section at a time: the side bar lists
 * the sections' titles as a vertical tab list (Up and Down, Home and End move through it), and the
 * section chosen is the only one shown, from its top. A section holding a refused value or a value
 * the file has wrong has its title marked, so that nothing wrong hides in a section not shown.
 */

import type { FormAction, FormField, FormModel, FormSection, HelpPiece, SetResult } from '../shared/settings-window-api.ts';
import { chooseSection, sectionMarks, sectionOf, stepSection, withExtraSections } from './sections.ts';

export interface FormHost {
  set(id: string, value: unknown): Promise<SetResult>;
  openHelp(anchor: string): void;
  /** Run a button's command (FormAction); the form comes again from main when it is done. */
  action?(id: string): Promise<void>;
}

/** A section of the page's own beside the form's, with a side bar (the Themes part). */
export interface ExtraSection {
  id: string;
  title: string;
  /** The form's section it comes after. */
  after: string;
  /** Its content, made once: kept as it is while the form is drawn again. */
  content: HTMLElement;
}

export interface FormOptions {
  /** One section at a time, chosen in this element: filled with a tab for each section's title. */
  sidebar?: HTMLElement;
  /** The section shown changed (to `id`): main remembers it while the app runs. */
  onSection?(id: string): void;
  extra?: ExtraSection[];
}

export interface RenderOptions {
  disabled?: boolean;
  /** With a side bar: the section to show if none is shown yet (the one shown when the window was last open). */
  section?: string | undefined;
}

type Attrs = Record<string, string | number | boolean | undefined | ((ev: Event) => void)>;
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Attrs = {}, ...children: Array<Node | string | null | false | undefined>): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === false) continue;
    if (typeof v === 'function') el.addEventListener(k.replace(/^on/, '').toLowerCase(), v as EventListener);
    else if (k === 'class') el.className = String(v);
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of children) if (c !== null && c !== false && c !== undefined) el.append(c);
  return el;
}

const domId = (prefix: string, id: string): string => `${prefix}-${id.replace(/[^A-Za-z0-9_-]/g, '-')}`;
const TYPING_MS = 600;

type Control = HTMLInputElement | HTMLSelectElement;

interface Row {
  field: FormField;
  control: Control;
  error: HTMLElement;
  /** What the control shows as the setting's value (as main last gave it, or as last saved). */
  saved: string;
  timer: ReturnType<typeof setTimeout> | null;
  /** The field holds text main refused, or text not yet handed over. */
  pending: boolean;
  /** The value handed to main and not yet answered: what main will hold, ahead of `saved`. */
  sent: string | null;
}

/** The control's value as the page hands it to main. */
function current(row: Row): unknown {
  const c = row.control;
  if (c instanceof HTMLInputElement && c.type === 'checkbox') return c.checked;
  return c.value;
}

const shown = (field: FormField): string => (typeof field.value === 'boolean' ? String(field.value) : String(field.value));

/** A shape of the form: sections, fields and their choices; a form of the same shape is updated in place. */
const shapeOf = (m: FormModel): string =>
  JSON.stringify(m.sections.map((s) => [s.id, s.title, s.fields.map((f) => [f.id, f.control, f.notice, f.action]), (s.notes ?? []).map((n) => [n.id, n.action])]));

export class SettingsForm {
  readonly #root: HTMLElement;
  readonly #host: FormHost;
  readonly #options: FormOptions;
  readonly #rows = new Map<string, Row>();
  /** With a side bar: each section's tab and the section itself, by the section's id. */
  readonly #tabs = new Map<string, HTMLElement>();
  readonly #panels = new Map<string, HTMLElement>();
  #model: FormModel = { sections: [] };
  #selected: string | null = null;
  /** The section last handed to `onSection`. */
  #reported: string | null = null;
  #shape = '';
  #disabled = false;

  constructor(root: HTMLElement, host: FormHost, options: FormOptions = {}) {
    this.#root = root;
    this.#host = host;
    this.#options = options;
    const bar = options.sidebar;
    if (bar) {
      bar.setAttribute('role', 'tablist');
      bar.setAttribute('aria-orientation', 'vertical');
      bar.setAttribute('aria-label', 'Sections');
      bar.addEventListener('keydown', (e) => {
        if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || this.#selected === null) return;
        const next = stepSection([...this.#tabs.keys()], this.#selected, e.key);
        if (next === null) return;
        e.preventDefault();
        this.show(next);
        this.#tabs.get(next)?.focus();
      });
      root.setAttribute('data-tabbed', '');
    }
  }

  /** Draw the form, or bring the one drawn up to date. */
  render(model: FormModel, options: RenderOptions = {}): void {
    const disabled = options.disabled === true;
    const shape = shapeOf(model);
    this.#model = model;
    if (shape !== this.#shape || disabled !== this.#disabled) {
      const active = document.activeElement as HTMLElement | null;
      const focused = active?.dataset?.setting;
      const onTab = active !== null && this.#options.sidebar?.contains(active) === true;
      const inExtra = active !== null && this.#options.extra?.some((x) => x.content.contains(active)) === true;
      this.#build(model, disabled, options.section);
      this.#shape = shape;
      this.#disabled = disabled;
      if (focused) (this.#rows.get(focused)?.control as HTMLElement | undefined)?.focus();
      else if (inExtra) active.focus({ preventScroll: true });
      else if (onTab && this.#selected !== null) this.#tabs.get(this.#selected)?.focus();
      return;
    }
    for (const s of model.sections) {
      for (const f of s.fields) {
        const row = this.#rows.get(f.id);
        if (row) this.#update(row, f);
      }
      for (const n of s.notes ?? []) {
        const el = this.#root.querySelector<HTMLElement>(`[data-note="${CSS.escape(n.id)}"] .note-text`);
        if (el) el.textContent = n.text;
      }
    }
    this.#mark();
  }

  /** The control of the setting `id`, if the form has it. */
  control(id: string): HTMLElement | null {
    return (this.#rows.get(id)?.control as HTMLElement | undefined) ?? null;
  }

  /** The control of the setting `id`, its section shown first (with a side bar). */
  reveal(id: string): HTMLElement | null {
    const section = sectionOf(this.#model, id);
    if (section !== null && section !== this.#selected) this.show(section);
    return this.control(id);
  }

  /** Where the keyboard starts: the side bar's chosen tab, or else the first control. */
  entry(): HTMLElement | null {
    if (this.#selected !== null && this.#tabs.has(this.#selected)) return this.#tabs.get(this.#selected)!;
    return this.#rows.values().next().value?.control ?? null;
  }

  /** The section shown (with a side bar), or null. */
  section(): string | null {
    return this.#selected;
  }

  /** With a side bar: show the section `id` and only it, from its top when it was not shown. */
  show(id: string): void {
    if (!this.#panels.has(id)) return;
    const changed = id !== this.#selected;
    this.#selected = id;
    for (const [k, tab] of this.#tabs) {
      const on = k === id;
      tab.setAttribute('aria-selected', String(on));
      tab.tabIndex = on ? 0 : -1;
      this.#panels.get(k)!.hidden = !on;
    }
    if (changed) this.#root.scrollTop = 0;
    if (id !== this.#reported) {
      this.#reported = id;
      this.#options.onSection?.(id);
    }
  }

  #build(model: FormModel, disabled: boolean, remembered?: string): void {
    for (const r of this.#rows.values()) if (r.timer) clearTimeout(r.timer);
    this.#rows.clear();
    this.#tabs.clear();
    this.#panels.clear();
    const bar = this.#options.sidebar;
    const sections = withExtraSections(model.sections, bar ? (this.#options.extra ?? []) : []);
    this.#root.replaceChildren(...sections.map((s) => ('content' in s ? this.#extra(s) : this.#section(s, disabled))));
    if (!bar) return;
    bar.replaceChildren(...sections.map((s) => this.#tab(s)));
    const choice = chooseSection({ sections: sections.map((s) => ({ id: s.id, title: s.title, fields: [] })) }, { current: this.#selected, remembered });
    if (choice !== null) this.show(choice);
    this.#mark();
  }

  /** A section of the page's own: its title and its content, as a panel like the others. */
  #extra(x: ExtraSection): HTMLElement {
    const section = h('section', { role: 'tabpanel', id: domId('panel', x.id), 'aria-labelledby': domId('tab', x.id), 'data-section': x.id, hidden: true }, h('h2', { id: domId('section', x.id) }, x.title), x.content);
    this.#panels.set(x.id, section);
    return section;
  }

  /** A section's title in the side bar: a tab that shows the section. */
  #tab(s: Pick<FormSection, 'id' | 'title'>): HTMLElement {
    const tab = h(
      'button',
      {
        type: 'button',
        role: 'tab',
        id: domId('tab', s.id),
        'aria-controls': domId('panel', s.id),
        'aria-selected': 'false',
        tabindex: -1,
        'data-testid': `section-tab-${s.id}`,
        onclick: () => this.show(s.id),
      },
      h('span', { class: 'tab-title' }, s.title),
      h('span', { class: 'mark', 'aria-hidden': 'true' }),
      h('span', { class: 'visually-hidden mark-text' }),
    );
    this.#tabs.set(s.id, tab);
    return tab;
  }

  /** Mark the titles of the sections holding a refused value, or a value the file has wrong. */
  #mark(): void {
    if (this.#tabs.size === 0) return;
    const refused = new Set([...this.#rows.values()].filter((r) => !r.error.hidden).map((r) => r.field.id));
    const marks = sectionMarks(this.#model, refused);
    for (const [id, tab] of this.#tabs) {
      const mark = marks.get(id);
      if (mark) tab.dataset.mark = mark;
      else delete tab.dataset.mark;
      const text = tab.querySelector('.mark-text');
      if (text) text.textContent = mark === 'error' ? ', a value not saved' : mark === 'problem' ? ', a value to mend' : '';
    }
  }

  #section(s: FormSection, disabled: boolean): HTMLElement {
    const title = domId('section', s.id);
    const tabbed = this.#options.sidebar !== undefined;
    const section = h(
      'section',
      tabbed ? { role: 'tabpanel', id: domId('panel', s.id), 'aria-labelledby': domId('tab', s.id), 'data-section': s.id, hidden: true } : { 'aria-labelledby': title, 'data-section': s.id },
      h('h2', { id: title }, s.title),
      h(
        'div',
        { class: 'group' },
        ...s.fields.map((f) => this.#row(f, disabled)),
        ...(s.notes ?? []).map((n) =>
          h(
            'div',
            { class: 'row note', 'data-note': n.id, 'data-testid': `note-${n.id}` },
            h('div', { class: 'text' }, h('span', { class: 'label', id: domId('note', n.id) }, n.label), h('p', { class: 'note-text', 'aria-labelledby': domId('note', n.id) }, n.text), this.#help(n.help, domId('note-help', n.id))),
            n.action ? h('div', { class: 'control' }, this.#button(n.action, n.id, disabled)) : null,
          ),
        ),
      ),
    );
    if (tabbed) this.#panels.set(s.id, section);
    return section;
  }

  #help(pieces: HelpPiece[], id: string): HTMLElement {
    return h(
      'p',
      { class: 'help', id },
      ...pieces.map((p) => {
        switch (p.t) {
          case 'text':
            return p.text;
          case 'code':
            return h('code', {}, p.text);
          case 'menu':
            return h('span', { class: 'menu' }, p.text);
          case 'link':
            // a link rather than a button: inline, so that it wraps with the words around it
            return h(
              'a',
              {
                href: `#${p.anchor}`,
                class: 'link',
                'data-anchor': p.anchor,
                onclick: (e: Event) => {
                  e.preventDefault();
                  this.#host.openHelp(p.anchor);
                },
              },
              p.text,
            );
        }
      }),
    );
  }

  #row(f: FormField, disabled: boolean): HTMLElement {
    const id = domId('f', f.id);
    const helpId = domId('help', f.id);
    const errorId = domId('error', f.id);
    const problemId = domId('problem', f.id);
    const noticeId = domId('notice', f.id);
    const described = [helpId, f.problem ? problemId : null, f.notice ? noticeId : null, errorId].filter(Boolean).join(' ');
    const common: Attrs = { id, 'data-setting': f.id, 'data-testid': `setting-${f.id}`, 'aria-describedby': described, disabled };
    let control: Control;
    const c = f.control;
    switch (c.kind) {
      case 'toggle':
        control = h('input', { ...common, type: 'checkbox', role: 'switch', class: 'switch' });
        break;
      case 'choice':
        control = h('select', common, ...c.choices.map((x) => h('option', { value: x.value }, x.label)));
        break;
      case 'number':
        control = h('input', {
          ...common,
          type: 'number',
          inputmode: c.integer ? 'numeric' : 'decimal',
          step: c.step,
          min: c.min,
          max: c.max,
          placeholder: c.placeholder,
          class: 'number',
        });
        break;
      case 'text':
      case 'list':
        control = h('input', { ...common, type: 'text', autocomplete: 'off', spellcheck: 'false', placeholder: c.placeholder, class: 'wide' });
        break;
    }
    const error = h('p', { class: 'error', id: errorId, role: 'alert', 'data-testid': `error-${f.id}`, hidden: true });
    const row: Row = { field: f, control, error, saved: '', timer: null, pending: false, sent: null };
    this.#rows.set(f.id, row);
    this.#show(row, f);
    if (control instanceof HTMLInputElement && (control.type === 'text' || control.type === 'number')) {
      control.addEventListener('input', () => {
        row.pending = true;
        if (row.timer) clearTimeout(row.timer);
        row.timer = setTimeout(() => void this.#commit(row), TYPING_MS);
      });
      control.addEventListener('keydown', (e) => {
        // Escape gives back the saved value
        if (e.key === 'Escape' && row.pending) {
          e.preventDefault();
          if (row.timer) clearTimeout(row.timer);
          row.pending = false;
          this.#show(row, row.field);
          this.#error(row, null);
        }
      });
    }
    control.addEventListener('change', () => void this.#commit(row));
    const hint = f.hint ? h('span', { class: 'hint' }, f.hint) : null;
    return h(
      'div',
      { class: `row ${c.kind}`, 'data-row': f.id },
      h(
        'div',
        { class: 'text' },
        h('label', { for: id }, f.label),
        this.#help(f.help, helpId),
        f.problem ? h('p', { class: 'problem', id: problemId }, f.problem) : null,
        f.notice
          ? h('div', { class: 'notice' }, h('p', { id: noticeId, 'data-testid': `notice-${f.id}` }, f.notice), f.action ? this.#button(f.action, f.id, disabled) : null)
          : null,
        error,
      ),
      h('div', { class: 'control' }, control, hint),
    );
  }

  /** A button that runs `a` in main; `row` names the line it belongs to (`action-<row>`). */
  #button(a: FormAction, row: string, disabled: boolean): HTMLButtonElement {
    const b: HTMLButtonElement = h(
      'button',
      {
        type: 'button',
        class: 'action',
        'data-action': a.id,
        'data-testid': `action-${row}`,
        disabled: disabled || !this.#host.action,
        onclick: () => {
          b.disabled = true;
          void (this.#host.action?.(a.id) ?? Promise.resolve()).finally(() => {
            if (b.isConnected) b.disabled = false;
          });
        },
      },
      a.label,
    );
    return b;
  }

  /** Show `f`'s value in the row's control. */
  #show(row: Row, f: FormField): void {
    row.field = f;
    row.saved = shown(f);
    const c = row.control;
    if (c instanceof HTMLInputElement && c.type === 'checkbox') c.checked = f.value === true;
    else c.value = f.control.kind === 'number' && f.value === '' ? '' : String(f.value);
  }

  #update(row: Row, f: FormField): void {
    // a field being typed in, or holding a refused value, keeps what is in it
    if (row.pending && (document.activeElement === row.control || !row.error.hidden)) {
      row.field = f;
      row.saved = shown(f);
      return;
    }
    if (row.timer) clearTimeout(row.timer);
    row.pending = false;
    this.#show(row, f);
    this.#error(row, null);
  }

  #error(row: Row, message: string | null): void {
    row.error.textContent = message ?? '';
    row.error.hidden = message === null;
    if (message === null) row.control.removeAttribute('aria-invalid');
    else row.control.setAttribute('aria-invalid', 'true');
    row.control.closest('.row')?.toggleAttribute('data-invalid', message !== null);
    this.#mark();
  }

  async #commit(row: Row): Promise<void> {
    if (row.timer) clearTimeout(row.timer);
    row.timer = null;
    const value = current(row);
    // unchanged from what main holds, or will once the value handed over is written (main writes
    // them in turn): a field emptied while its value is still being written is handed over too
    if (String(value) === (row.sent ?? row.saved) && row.error.hidden) {
      row.pending = false;
      return;
    }
    row.sent = String(value);
    const r = await this.#host.set(row.field.id, value);
    if (row.sent === String(value)) row.sent = null;
    // typed on since: that is handed over in its turn
    if (String(current(row)) !== String(value)) return;
    if (r.ok) {
      row.pending = false;
      row.saved = String(value);
      this.#error(row, null);
    } else {
      row.pending = true;
      this.#error(row, r.message);
    }
  }
}

/** ⌘W (Ctrl+W off the Mac) closes the window, not a tab of the project window behind it. */
export function closeOnCommandW(close: () => void): void {
  document.addEventListener('keydown', (e) => {
    const mac = document.documentElement.dataset.platform !== 'other';
    const mod = mac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
    if (mod && !e.altKey && !e.shiftKey && e.code === 'KeyW') {
      e.preventDefault();
      close();
    }
  });
}
