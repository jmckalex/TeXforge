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
 */

import type { FormAction, FormField, FormModel, FormSection, HelpPiece, SetResult } from '../shared/settings-window-api.ts';

export interface FormHost {
  set(id: string, value: unknown): Promise<SetResult>;
  openHelp(anchor: string): void;
  /** Run a button's command (FormAction); the form comes again from main when it is done. */
  action?(id: string): Promise<void>;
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
  readonly #rows = new Map<string, Row>();
  #shape = '';
  #disabled = false;

  constructor(root: HTMLElement, host: FormHost) {
    this.#root = root;
    this.#host = host;
  }

  /** Draw the form, or bring the one drawn up to date. */
  render(model: FormModel, options: { disabled?: boolean } = {}): void {
    const disabled = options.disabled === true;
    const shape = shapeOf(model);
    if (shape !== this.#shape || disabled !== this.#disabled) {
      const focused = (document.activeElement as HTMLElement | null)?.dataset?.setting;
      this.#build(model, disabled);
      this.#shape = shape;
      this.#disabled = disabled;
      if (focused) (this.#rows.get(focused)?.control as HTMLElement | undefined)?.focus();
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
  }

  /** The control of the setting `id`, if the form has it. */
  control(id: string): HTMLElement | null {
    return (this.#rows.get(id)?.control as HTMLElement | undefined) ?? null;
  }

  /** The first control, for the keyboard. */
  first(): HTMLElement | null {
    return this.#rows.values().next().value?.control ?? null;
  }

  #build(model: FormModel, disabled: boolean): void {
    for (const r of this.#rows.values()) if (r.timer) clearTimeout(r.timer);
    this.#rows.clear();
    this.#root.replaceChildren(...model.sections.map((s) => this.#section(s, disabled)));
  }

  #section(s: FormSection, disabled: boolean): HTMLElement {
    const title = domId('section', s.id);
    return h(
      'section',
      { 'aria-labelledby': title, 'data-section': s.id },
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
