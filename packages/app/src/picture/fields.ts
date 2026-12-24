/**
 * The Inspector's small controls (docs/22 §5): a number, a line of text, a check box, a list, and
 * a section that folds (the Inspector of a path is long: its sections fold, and remember it). Each
 * says what was chosen through its callback; the page makes the edit.
 */
import { h } from './dom.ts';

/** A number: Return or leaving it sets it (unchanged or not a number: nothing). */
export function numberField(o: { id: string; value: number | null; step?: string; min?: string; max?: string; placeholder?: string; title?: string; unit?: string; disabled?: boolean }, set: (v: number) => void): HTMLElement {
  const input = h('input', { type: 'number', class: 'tp-num', 'data-testid': o.id, step: o.step ?? 'any', value: o.value === null ? '' : String(o.value) });
  if (o.min !== undefined) input.min = o.min;
  if (o.max !== undefined) input.max = o.max;
  if (o.placeholder) input.placeholder = o.placeholder;
  if (o.title) input.title = o.title;
  if (o.disabled) input.disabled = true;
  // Return sets it, and the 'change' that follows (on leaving it, or when the Inspector is drawn again) must not set it twice
  let last = o.value;
  const take = (): void => {
    const v = Number(input.value);
    if (input.value.trim() === '' || !Number.isFinite(v) || v === last) return;
    last = v;
    set(v);
  };
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      take();
    }
  });
  input.addEventListener('change', take);
  const box = h('div', { class: 'tp-field' }, input);
  if (o.unit) box.append(h('span', { class: 'tp-unit' }, o.unit));
  return box;
}

/** A line of text: Return or leaving it sets it (unchanged: nothing). */
export function textField(o: { id: string; value: string; placeholder?: string; title?: string; disabled?: boolean; wide?: boolean }, set: (v: string) => void): HTMLElement {
  const input = h('input', { type: 'text', class: `tp-text${o.wide ? ' wide' : ''}`, 'data-testid': o.id, value: o.value, spellcheck: 'false' });
  if (o.placeholder) input.placeholder = o.placeholder;
  if (o.title) input.title = o.title;
  if (o.disabled) input.disabled = true;
  let last = o.value;
  const take = (): void => {
    if (input.value === last) return;
    last = input.value;
    set(input.value);
  };
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      take();
    }
  });
  input.addEventListener('change', take);
  return h('div', { class: 'tp-field' }, input);
}

/** A check box with its words. */
export function checkField(o: { id: string; checked: boolean; label: string; title?: string; disabled?: boolean }, set: (v: boolean) => void): HTMLElement {
  const input = h('input', { type: 'checkbox', 'data-testid': o.id });
  input.checked = o.checked;
  if (o.disabled) input.disabled = true;
  input.addEventListener('change', () => set(input.checked));
  const label = h('label', { class: 'tp-check' }, input, o.label);
  if (o.title) label.title = o.title;
  return h('div', { class: 'tp-field' }, label);
}

/** A list of choices. */
export function selectField(o: { id: string; value: string; options: ReadonlyArray<readonly [string, string]>; title?: string; disabled?: boolean }, set: (v: string) => void): HTMLElement {
  const select = h('select', { 'data-testid': o.id });
  for (const [v, label] of o.options) select.append(h('option', { value: v }, label));
  select.value = o.value;
  if (o.title) select.title = o.title;
  if (o.disabled) select.disabled = true;
  select.addEventListener('change', () => set(select.value));
  return h('div', { class: 'tp-field' }, select);
}

/** Sections folded by the user, by name (for the window's life). */
const folded = new Set<string>();

/** A section of the Inspector that folds: its head, and label–control rows. */
export function section(name: string, rows: ReadonlyArray<readonly [string, HTMLElement] | HTMLElement>, id?: string): HTMLElement {
  const d = h('details', { class: 'tp-section', 'data-section': name });
  if (id) d.dataset['testid'] = id;
  if (!folded.has(name)) d.open = true;
  d.addEventListener('toggle', () => (d.open ? folded.delete(name) : folded.add(name)));
  const kv = h('div', { class: 'tp-kv' });
  for (const r of rows) {
    if (r instanceof HTMLElement) kv.append(h('span', { class: 'tp-span' }, r));
    else kv.append(h('label', {}, r[0]), r[1]);
  }
  d.append(h('summary', {}, name), kv);
  return d;
}
