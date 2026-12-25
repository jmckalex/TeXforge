/**
 * The picture window's style panel (docs/22 §5): a control for each field of packages/tikz
 * style.ts, for the selected statement or for the next shape drawn. Colours by the colour chooser
 * (colour-chooser.ts: a well, and a popover with the document's colours, xcolor's palette, any
 * xcolor colour typed, and Other Colour…); lists for widths, dashes, tips, corners, shapes,
 * patterns and an edge's route; a slider for opacity; a shading as its kind, its colours and its
 * angle. The panel only says what was chosen: the page makes the edit.
 *
 * With the document's colours (`ColourChoices`, colours.ts `documentColours`), a chooser offers
 * them first: the document's own colours as swatches before xcolor's, and every name in the list
 * its field suggests, in the palette's order (the document's own, the name sets its xcolor options
 * load, then xcolor's base names). A colour TikZ cannot draw with (an hsb one) is marked and not
 * offered. A custom pick (Other Colour…) is a new colour under a free name, which Apply defines in
 * the preamble.
 */

import { ALIGNS, ALL_ARROWS, CORNERS, DASHES, EDGE_ROUTES, isColour, PATTERNS, SHAPES, WIDTHS, type Palette, type Shading, type StyleField } from '@texforge/tikz';

import { colourChooser } from './colour-chooser.ts';
import { h } from './dom.ts';

export { cssColour, ownColours, suggestedColours, SWATCHES } from './colour-chooser.ts';

export type PanelField = StyleField | 'route';

export const FIELD_LABEL: Record<PanelField, string> = {
  color: 'Stroke',
  width: 'Width',
  dash: 'Dash',
  arrows: 'Tips',
  fill: 'Fill',
  pattern: 'Pattern',
  patternColor: 'Pattern colour',
  opacity: 'Opacity',
  corners: 'Corners',
  shape: 'Shape',
  sides: 'Sides',
  innerSep: 'Inner sep',
  minSize: 'Min. size',
  textWidth: 'Text width',
  align: 'Align',
  route: 'Route',
};

const CHOICES: Partial<Record<PanelField, { list: readonly string[]; blank: string }>> = {
  width: { list: WIDTHS, blank: 'default' },
  dash: { list: DASHES.filter((d) => d !== 'solid'), blank: 'solid' },
  arrows: { list: ALL_ARROWS, blank: 'none' },
  corners: { list: CORNERS, blank: 'sharp' },
  shape: { list: SHAPES.filter((x) => x !== 'rectangle'), blank: 'rectangle' },
  pattern: { list: PATTERNS, blank: 'none' },
  align: { list: ALIGNS, blank: 'none' },
  route: { list: EDGE_ROUTES.filter((r) => r !== '--'), blank: '-- (straight)' },
};

const disable = (el: HTMLElement, off: boolean): void => {
  for (const c of [el, ...el.querySelectorAll('button, select, input')]) if (off && c instanceof HTMLElement && c !== el) c.setAttribute('disabled', '');
};

/** The document's colours for a colour picker, and what a custom pick does. */
export interface ColourChoices {
  palette: Palette;
  /** A colour picked in the well: `name` (offered: `proposed`) defined as `hex` on Apply, and set. */
  define?: (name: string, hex: string) => string | null;
  proposed?: string;
}

/** A colour field's chooser: its blank choice is TikZ's default for a stroke or a pattern's colour, none for a fill. */
function colourControl(field: PanelField, value: string | null, set: (v: string | null) => void, choices?: ColourChoices): HTMLElement {
  const box = h('div', { class: 'tp-field' });
  const define = choices?.define;
  box.append(
    colourChooser({
      id: `picture-colour-${field}`,
      value,
      blank: field === 'fill' ? 'none' : 'default',
      label: field === 'patternColor' ? 'Pattern colour' : `${FIELD_LABEL[field]} colour`,
      ...(choices ? { palette: choices.palette } : {}),
      ...(define ? { define: (hex: string) => define(choices!.proposed ?? 'colour1', hex) } : {}),
      set,
    }),
  );
  return box;
}

/**
 * A field's control (`set` with the new value, null for TikZ's default); colour fields offer
 * `colours` when given. `inherited`: what is in force when the item sets nothing of its own (a
 * text width or an align from a style, the picture or a scope), shown in the empty field.
 */
export function fieldControl(field: PanelField, value: string | null, editable: boolean, why: string | undefined, set: (v: string | null) => void, colours?: ColourChoices, inherited?: { value: string; from: string } | null): HTMLElement {
  const from = inherited ? `${inherited.value}, from ${inherited.from}` : null;
  let box: HTMLElement;
  if (field === 'color' || field === 'fill' || field === 'patternColor') box = colourControl(field, value, set, colours);
  else if (field === 'opacity') {
    box = h('div', { class: 'tp-field' });
    const v = value === null ? 1 : Number(value);
    const range = h('input', { type: 'range', min: '0', max: '1', step: '0.05', value: String(Number.isFinite(v) ? v : 1) });
    const out = h('output', {}, Number.isFinite(v) ? String(v) : (value ?? '1'));
    if (!Number.isFinite(v)) range.setAttribute('disabled', '');
    range.addEventListener('input', () => (out.textContent = range.value));
    range.addEventListener('change', () => set(range.value));
    box.append(range, out);
  } else if (field === 'sides' || field === 'innerSep' || field === 'minSize' || field === 'textWidth') {
    box = h('div', { class: 'tp-field' });
    const input =
      field === 'sides'
        ? h('input', { type: 'number', min: '3', max: '30', step: '1', value: value ?? '', placeholder: '5', 'data-testid': `picture-field-${field}` })
        : field === 'textWidth'
          ? h('input', { type: 'text', value: value ?? '', placeholder: from ?? 'none', spellcheck: 'false', 'data-testid': `picture-field-${field}`, title: `The width TeX breaks the text’s lines at: a length such as 3cm; empty for none${from ? ` of its own (in force: ${from})` : ''}` })
          : h('input', { type: 'text', value: value ?? '', placeholder: field === 'innerSep' ? '0.3333em' : '1cm', spellcheck: 'false', 'data-testid': `picture-field-${field}`, title: 'A length: 3pt, 2mm, 1em; empty for TikZ’s default' });
    input.addEventListener('change', () => set(input.value.trim() || null));
    box.append(input);
  } else {
    box = h('div', { class: 'tp-field' });
    const c = CHOICES[field]!;
    const select = h('select', { 'data-testid': `picture-field-${field}` });
    select.append(h('option', { value: '' }, from ? `${c.blank} (${from})` : c.blank));
    if (field === 'align') select.title = `How the lines of its text line up; with no text width, \\\\ breaks lines only with one${from ? ` (in force: ${from})` : ''}`;
    for (const x of c.list) select.append(h('option', { value: x }, x));
    if (value !== null && !c.list.includes(value) && value !== '') select.append(h('option', { value, disabled: '' }, value));
    select.value = value ?? '';
    select.addEventListener('change', () => set(select.value || null));
    box.append(select);
  }
  box.dataset['field'] = field;
  if (why) box.title = why;
  disable(box, !editable);
  return box;
}

export interface ShadingChoice {
  shading: Shading | null;
  /** Set in place of the fill (chosen by the user). */
  replaceFill: boolean;
}

/**
 * A shading: none, top to bottom, left to right, or a ball; its colours (and a middle one); its
 * angle; and whether it goes in place of a plain fill.
 */
export function shadingControl(value: Shading | null, editable: boolean, why: string | undefined, hasFill: boolean, set: (c: ShadingChoice) => void, colours?: ColourChoices): HTMLElement {
  const box = h('div', { class: 'tp-field tp-shading', 'data-field': 'shading' });
  const kind = h('select', { 'data-testid': 'picture-shading' });
  for (const [v, label] of [['', 'none'], ['vertical', 'top to bottom'], ['horizontal', 'left to right'], ['ball', 'ball']] as const) kind.append(h('option', { value: v }, label));
  kind.value = value?.kind ?? '';
  // the colours as chosen (the defaults until a shading is set)
  const chosen = { from: value?.from ?? 'white', to: value?.to ?? 'blue!30', middle: value?.middle ?? null };
  const angle = h('input', { type: 'number', class: 'tp-angle', step: '15', value: value?.angle ?? '', placeholder: '0°', title: 'The shading’s angle, in degrees', 'data-testid': 'picture-shading-angle' });
  const replace = h('input', { type: 'checkbox', 'data-testid': 'picture-shading-replace' });
  const send = (): void => {
    const k = kind.value as Shading['kind'] | '';
    if (k === '') {
      set({ shading: null, replaceFill: false });
      return;
    }
    const s: Shading = { kind: k, from: chosen.from, to: chosen.to, middle: chosen.middle, angle: angle.value.trim() === '' ? null : angle.value.trim() };
    if (![s.from, s.to, s.middle].every((x) => x == null || isColour(x))) return;
    set({ shading: s, replaceFill: replace.checked });
  };
  const where = (side: 'from' | 'to'): string => (value?.kind === 'horizontal' ? (side === 'from' ? 'left' : 'right') : value?.kind === 'ball' ? 'colour' : side === 'from' ? 'top' : 'bottom');
  const chooser = (part: 'from' | 'to' | 'middle', label: string, blank: string, dflt: string | null): HTMLElement =>
    colourChooser({
      id: `picture-shading-${part}`,
      value: chosen[part],
      blank,
      label: `The shading’s ${label}`,
      ...(colours ? { palette: colours.palette } : {}),
      set: (v) => {
        chosen[part] = (v ?? dflt) as string;
        send();
      },
    });
  const from = chooser('from', `${where('from')} colour`, 'white', 'white');
  const middle = chooser('middle', 'middle colour', 'no middle', null);
  const to = chooser('to', `${where('to')} colour`, 'blue!30', 'blue!30');
  const replaceLabel = h('label', { class: 'tp-check', title: 'The shading takes the fill’s place; otherwise the fill stays in the source beside it' }, replace, 'in place of the fill');
  if (!hasFill) replaceLabel.hidden = true;
  const ball = (kind.value || value?.kind) === 'ball';
  middle.hidden = to.hidden = ball || kind.value === '';
  from.hidden = angle.hidden = kind.value === '';
  for (const el of [kind, angle]) el.addEventListener('change', send);
  box.append(kind, from, middle, to, angle, replaceLabel);
  if (why) box.title = why;
  disable(box, !editable);
  return box;
}
