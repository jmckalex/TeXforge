/**
 * The Inspector's Styles section and the Make Style from Selection… panel (docs/22 §8, "Named
 * styles UI and the window's menu, as built"); the logic is styles-model.ts's, the edits the
 * page's (`StylesHost.edit`, one transaction of the source pane each, with the preamble's part as
 * the window's work).
 *
 * - Each named style the selection can take: a box (on every selected item, on some, or none:
 *   ticking, a half-ticked box too, puts it on each; unticking takes it off), its swatch (stroke and fill), its name and
 *   where it is defined. One that cannot be put on an item is greyed, its box off, with why. A style
 *   that takes arguments and has no default asks for them in a line below it, not in a dialog.
 *   `every …` styles are listed apart: TikZ applies them by itself.
 * - After a style goes on, the items' own keys it now sets too are offered to be dropped.
 * - Edit opens the style's own fields (the style panel's controls) under it: they change its
 *   definition where it is, the picture's text or the paper's preamble (held until Apply).
 * - Make Style from Selection… asks a name (checked as it is typed), the keys (the first item's
 *   style keys, ticked when every selected item has them) and where: the picture or the preamble.
 */

import type { Item, NamedStyle, Palette, Picture } from '@texforge/tikz';

import { h } from './dom.ts';
import type { PreambleWork } from './preamble-work.ts';
import { FIELD_LABEL, fieldControl, shadingControl, type ColourChoices } from './style-panel.ts';
import {
  appliedStates,
  applyNamed,
  argsToAsk,
  coveredTexts,
  dropCovered,
  editStyleField,
  editStyleShading,
  makeFromSelection,
  makeKeys,
  makeNameProblem,
  removeNamed,
  STYLE_FIELDS,
  styleShading,
  styleValues,
  stylesFor,
  swatchOf,
  whereWords,
  type WindowEdit,
} from './styles-model.ts';

export interface StylesHost {
  pic(): Picture;
  /** The selected items that take options (statements the panel edits, scopes). */
  items(): Item[];
  /** The selection, as the structure list's indices (what is kept across edits). */
  selection(): readonly number[];
  /** The paper's preamble with the window's work made. */
  preamble(): string;
  /** Whether the paper's preamble was read (Make Style can write there). */
  hasPreamble(): boolean;
  colours(): ReadonlySet<string>;
  palette(): Palette;
  choices(): ColourChoices;
  work(): PreambleWork;
  edit(e: WindowEdit, event: string): void;
  status(words: string): void;
  redraw(): void;
}

/** The style asking for its arguments, the style being edited, the style whose covered keys are offered, Make Style's panel. */
let argsFor: string | null = null;
let editing: string | null = null;
let offer: string | null = null;
let making: { name: string; keys: Array<{ key: string; ticked: boolean }>; where: 'picture' | 'preamble' } | null = null;
let shownSelection = '';

/** What the section shows, for the Inspector's "draw again" key (the section's own state, the styles, their states). */
export function stylesKey(host: StylesHost): string {
  const sel = host.selection().join(',');
  if (sel !== shownSelection) {
    shownSelection = sel;
    argsFor = null;
    offer = null;
    making = null;
  }
  const pic = host.pic();
  const items = host.items();
  const styles = stylesFor(pic, host.preamble(), items, host.colours());
  const states = appliedStates(pic, items, styles);
  const covered = offer ? styles.find((s) => s.name === offer) : undefined;
  return JSON.stringify([
    argsFor,
    editing,
    offer,
    covered ? coveredTexts(pic, items, covered, host.colours()) : null,
    making && [making.where, making.keys.length],
    styles.map((s) => [s.name, s.keys, s.where, s.applicable, s.editable, s.why, s.shading, states.get(s.name)]),
    host.work(),
    host.palette().colours.length,
  ]);
}

/** Make Style from Selection… (the Object menu's, the section's button): its panel at the top of the Inspector. */
export function startMakeStyle(host: StylesHost, proposed: string): boolean {
  const keys = makeKeys(host.pic(), host.items());
  if (keys.length === 0) {
    host.status('Make Style needs a selected item with style keys of its own (a colour, a width, …)');
    return false;
  }
  making = { name: proposed, keys, where: 'picture' };
  host.redraw();
  return true;
}

export const isMaking = (): boolean => making !== null;

function swatch(s: NamedStyle, palette: Palette): HTMLElement {
  const c = swatchOf(s, palette);
  const el = h('span', { class: `tp-style-sw${c.stroke || c.fill ? '' : ' empty'}`, 'aria-hidden': 'true' });
  if (c.stroke) el.style.borderColor = c.stroke;
  if (c.fill) el.style.background = c.fill;
  return el;
}

function button(id: string, label: string, run: () => void, title = '', enabled = true): HTMLButtonElement {
  const b = h('button', { type: 'button', class: 'tp-btn small', 'data-testid': id, ...(title ? { title } : {}) }, label);
  if (!enabled) b.disabled = true;
  b.addEventListener('click', run);
  return b;
}

/** Put a style on the selection (with its arguments), then offer the keys it covers. */
function applyStyle(host: StylesHost, s: NamedStyle, value?: string | string[]): void {
  const r = applyNamed(host.pic(), host.items(), s, value);
  if ('error' in r) {
    host.status(`Not applied: ${r.error}`);
    return;
  }
  argsFor = null;
  offer = s.name;
  host.edit({ reps: r.reps, work: null }, 'input.style.apply');
  if (r.skipped.length > 0) host.status(`${r.skipped.length === 1 ? 'One selected item takes' : `${r.skipped.length} selected items take`} no options: “${s.name}” is not on ${r.skipped.length === 1 ? 'it' : 'them'}`);
}

function styleRow(host: StylesHost, s: NamedStyle, state: 'on' | 'off' | 'some' | null, enabled: boolean, whyOff: string | undefined): HTMLElement[] {
  const out: HTMLElement[] = [];
  const box = h('input', { type: 'checkbox', 'data-testid': `picture-style-${s.name}`, 'aria-label': s.name });
  if (state === null) box.hidden = true;
  box.checked = state === 'on';
  box.indeterminate = state === 'some';
  const usable = enabled && s.applicable && !s.automatic;
  if (!usable) box.disabled = true;
  box.addEventListener('change', () => {
    if (state === 'on' || (state === 'some' && !box.checked)) {
      offer = null;
      host.edit({ reps: removeNamed(host.pic(), host.items(), s.name), work: null }, 'input.style.remove');
    } else if (argsToAsk(s) > 0) {
      argsFor = s.name;
      host.redraw();
    } else applyStyle(host, s);
  });
  const name = h('span', { class: 'name', title: s.keys ? `${s.name}: ${s.keys}` : s.name }, s.name + (s.args > 0 ? (s.default !== null ? ` (=${s.default})` : '=…') : ''));
  const edit = button(`picture-style-edit-${s.name}`, editing === s.name ? 'Done' : 'Edit', () => {
    editing = editing === s.name ? null : s.name;
    host.redraw();
  }, s.editable ? `Change “${s.name}” where it is defined (${whereWords(s)})` : (s.why ?? 'Its keys cannot be edited here'), s.editable);
  edit.classList.add('tp-style-edit');
  const row = h('div', { class: `tp-style${usable || s.automatic ? '' : ' off'}`, 'data-style': s.name }, box, swatch(s, host.palette()), name, h('span', { class: 'where' }, whereWords(s), ' ', edit));
  const why = !s.applicable ? s.why : whyOff;
  if (why && !usable) row.title = why;
  out.push(row);
  if (argsFor === s.name) out.push(argsLine(host, s));
  if (editing === s.name) out.push(styleEditor(host, s));
  return out;
}

/** The arguments a style takes, asked in a line under it. */
function argsLine(host: StylesHost, s: NamedStyle): HTMLElement {
  const n = argsToAsk(s);
  const inputs = Array.from({ length: n }, (_, i) => h('input', { type: 'text', class: 'tp-text short', spellcheck: 'false', 'data-testid': `picture-style-arg-${i + 1}`, placeholder: `#${i + 1}`, 'aria-label': `Argument ${i + 1}` }));
  const go = (): void => {
    const vals = inputs.map((x) => x.value.trim());
    applyStyle(host, s, n === 1 ? vals[0]! : vals);
  };
  for (const i of inputs)
    i.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        go();
      } else if (e.key === 'Escape') {
        argsFor = null;
        host.redraw();
      }
    });
  queueMicrotask(() => inputs[0]?.focus());
  return h(
    'div',
    { class: 'tp-style-more', 'data-testid': 'picture-style-args' },
    h('span', { class: 'note' }, s.pattern !== null ? `“${s.name}” takes ${s.pattern}:` : `“${s.name}” takes ${n === 1 ? 'an argument' : `${n} arguments`}:`),
    h('div', { class: 'tp-row' }, ...inputs, button('picture-style-args-apply', 'Apply', go), button('picture-style-args-cancel', 'Cancel', () => {
      argsFor = null;
      host.redraw();
    })),
  );
}

/** A style's own fields, changing its definition where it is. */
function styleEditor(host: StylesHost, s: NamedStyle): HTMLElement {
  const values = styleValues(s);
  const kv = h('div', { class: 'tp-kv' });
  const run = (e: WindowEdit | { error: string }, what: string): void => {
    if ('error' in e) {
      host.status(`Not changed: ${e.error}`);
      host.redraw();
      return;
    }
    host.edit(e, 'input.style.define');
    if (e.work) host.status(`“${s.name}” changed in the preamble’s copy: Apply puts it into the main file’s preamble`);
    else host.status(`${what} of “${s.name}” changed`);
  };
  for (const f of STYLE_FIELDS)
    kv.append(
      h('label', {}, FIELD_LABEL[f]),
      fieldControl(f, values.get(f) ?? null, s.editable, s.why, (v) => run(editStyleField(host.pic(), host.preamble(), host.work(), s, f, v, host.colours()), FIELD_LABEL[f]), host.choices()),
    );
  kv.append(
    h('label', {}, 'Shading'),
    shadingControl(styleShading(s), s.editable, s.why, values.has('fill'), (c) => run(editStyleShading(host.pic(), host.preamble(), host.work(), s, c.shading, c.replaceFill), 'The shading'), host.choices()),
  );
  const where =
    s.where === 'preamble'
      ? 'Defined in the paper’s preamble: the picture shows the change now, and Apply makes it in the main file’s preamble, in the same Undo step as the picture.'
      : s.where === 'scope'
        ? 'Defined in a scope’s options: the change is in the source pane.'
        : 'Defined in the picture’s options: the change is in the source pane.';
  return h('div', { class: 'tp-style-more', 'data-testid': 'picture-style-editor' }, h('span', { class: 'note' }, `“${s.name}”: ${s.keys || 'no keys'}`), kv, h('span', { class: 'note' }, where));
}

/** The Styles section for the selection (every style the picture can use, to edit, when nothing is selected). */
export function stylesSection(host: StylesHost): HTMLElement {
  const pic = host.pic();
  const items = host.items();
  const selected = host.selection().length > 0;
  const styles = stylesFor(pic, host.preamble(), items, host.colours());
  const states = appliedStates(pic, items, styles);
  const own = styles.filter((s) => !s.automatic);
  const auto = styles.filter((s) => s.automatic);
  const whyOff = selected && items.length === 0 ? 'Nothing selected takes options' : undefined;
  const list = h('div', { class: 'tp-styles', 'data-testid': 'picture-styles' });
  for (const s of own) list.append(...styleRow(host, s, selected ? (states.get(s.name) ?? 'off') : null, selected && items.length > 0, whyOff));
  const out = h('div', { class: 'tp-styles-section' }, h('p', { class: 'tp-ahead' }, 'Styles'));
  if (own.length === 0) out.append(h('p', { class: 'note' }, 'The picture can use no named styles yet.'));
  else out.append(list);
  if (offer) {
    const s = styles.find((x) => x.name === offer);
    const keys = s ? coveredTexts(pic, items, s, host.colours()) : [];
    if (s && keys.length > 0)
      out.append(
        h(
          'div',
          { class: 'tp-style-more', 'data-testid': 'picture-style-offer' },
          h('span', { class: 'note' }, `“${s.name}” sets what ${keys.length === 1 ? 'the item’s own key' : 'the items’ own keys'} ${keys.join(', ')} set${keys.length === 1 ? 's' : ''} too.`),
          h(
            'div',
            { class: 'tp-row' },
            button('picture-style-drop', keys.length === 1 ? 'Drop It' : 'Drop Them', () => {
              offer = null;
              host.edit({ reps: dropCovered(host.pic(), host.items(), s, host.colours()), work: null }, 'input.style.drop');
            }, 'Take them out, so that the style decides'),
            button('picture-style-keep', 'Keep', () => {
              offer = null;
              host.redraw();
            }, 'Leave them: the item’s own keys win over the style'),
          ),
        ),
      );
  }
  if (auto.length > 0) {
    const a = h('div', { class: 'tp-styles', 'data-testid': 'picture-styles-automatic' });
    for (const s of auto) a.append(...styleRow(host, s, null, false, undefined));
    out.append(h('p', { class: 'note' }, 'Applied by TikZ by itself:'), a);
  }
  if (selected) out.append(h('div', { class: 'tp-row' }, button('picture-make-style', 'Make Style from Selection…', () => void startMakeStyle(host, ''), 'A named style from the selected items’ style keys', makeKeys(pic, items).length > 0)));
  return out;
}

/** Make Style from Selection…'s panel, while it is open. */
export function makePanel(host: StylesHost, propose: () => string): HTMLElement | null {
  if (!making) return null;
  const m = making;
  if (m.name === '') m.name = propose();
  const name = h('input', { type: 'text', class: 'tp-text', value: m.name, spellcheck: 'false', 'data-testid': 'picture-make-name', 'aria-label': 'The style’s name' });
  const problem = h('span', { class: 'problem', 'data-testid': 'picture-make-problem' });
  const ok = button('picture-make-ok', 'Make Style', () => make());
  const check = (): void => {
    m.name = name.value;
    const p = makeNameProblem(host.pic(), host.preamble(), name.value.trim(), host.colours()) ?? (m.keys.some((k) => k.ticked) ? null : 'tick at least one key');
    problem.textContent = p ?? '';
    ok.disabled = p !== null;
  };
  name.addEventListener('input', check);
  name.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !ok.disabled) {
      e.preventDefault();
      make();
    } else if (e.key === 'Escape') close();
  });
  const keys = h('div', { class: 'tp-keys' });
  for (const k of m.keys) {
    const box = h('input', { type: 'checkbox', 'data-testid': 'picture-make-key', 'data-key': k.key });
    box.checked = k.ticked;
    box.addEventListener('change', () => {
      k.ticked = box.checked;
      check();
    });
    keys.append(h('label', { class: 'tp-check' }, box, k.key));
  }
  const radio = (where: 'picture' | 'preamble', label: string, title: string, enabled: boolean): HTMLElement => {
    const r = h('input', { type: 'radio', name: 'tp-make-where', 'data-testid': `picture-make-where-${where}` });
    r.checked = m.where === where;
    if (!enabled) r.disabled = true;
    r.addEventListener('change', () => r.checked && (m.where = where));
    return h('label', { class: 'tp-check', title }, r, label);
  };
  const make = (): void => {
    const r = makeFromSelection(host.pic(), host.items(), { name: name.value.trim(), keys: m.keys.filter((k) => k.ticked).map((k) => k.key), where: m.where, preamble: host.preamble(), colours: host.colours(), work: host.work() });
    if ('error' in r) {
      problem.textContent = r.error;
      return;
    }
    making = null;
    host.edit(r, 'input.style.make');
    host.status(`Made “${name.value.trim()}”${m.where === 'preamble' ? ' in the preamble’s copy: Apply puts it into the main file’s preamble' : ' in the picture’s options'}${r.skipped > 0 ? `; ${r.skipped === 1 ? 'one selected item lacks' : `${r.skipped} selected items lack`} some of its keys and ${r.skipped === 1 ? 'is' : 'are'} left as ${r.skipped === 1 ? 'it was' : 'they were'}` : ''}`);
  };
  const close = (): void => {
    making = null;
    host.redraw();
  };
  const panel = h(
    'div',
    { class: 'tp-make', 'data-testid': 'picture-make-panel' },
    h('p', { class: 'tp-ihead' }, h('b', {}, 'Make Style from Selection'), h('span', { class: 'tp-detail' }, 'the keys, by a name, on each item that has them')),
    h('div', { class: 'tp-row' }, h('label', {}, 'Name'), name),
    problem,
    keys,
    h(
      'div',
      { class: 'tp-row' },
      radio('picture', 'In the picture', 'In the picture’s options: only this picture can use it', true),
      radio('preamble', 'In the preamble', host.hasPreamble() ? 'In the paper’s preamble (\\tikzset): every picture of the paper can use it; Apply writes it there' : 'The paper’s preamble was not read', host.hasPreamble()),
    ),
    h('div', { class: 'tp-row' }, ok, button('picture-make-cancel', 'Cancel', close)),
  );
  check();
  queueMicrotask(() => {
    name.focus();
    name.select();
  });
  return panel;
}
