/**
 * The picture window's colour chooser (docs/22 §5): one control wherever the window asks for a
 * colour (the Inspector's stroke, fill and pattern colour, a shading's colours, a named style's,
 * a tikz-cd cell's or arrow's, a plot's). A well shows the colour and its xcolor name; clicking it
 * opens a popover with the blank choice (none, TikZ's default, the cycle list's…), the document's
 * own colours, xcolor's short palette, a field for any xcolor colour (a name or a mix such as
 * `blue!30` or `red!50!black`, with the document's names to choose from) and, where the window can
 * define one, Other Colour… (the system's colour panel: a new colour under a free name, which
 * Apply defines in the preamble). The chooser only says what was chosen: the page makes the edit.
 *
 * The popover is the platform's (`popover="auto"`: a click outside or Escape closes it), in the
 * top layer, so the Inspector's scrolling does not clip it, and placed under its well by CSS
 * anchor positioning (above it when there is no room below).
 */

import { isColour, type DocColour, type Palette } from '@texforge/tikz';

import { h } from './dom.ts';

/** The short palette (xcolor's names), and a light mix of each. */
export const SWATCHES = ['black', 'gray', 'white', 'red', 'orange', 'yellow', 'green', 'teal', 'cyan', 'blue', 'violet', 'magenta', 'red!30', 'orange!30', 'yellow!40', 'green!30', 'blue!30', 'violet!30'];

const RGB: Record<string, [number, number, number]> = {
  black: [0, 0, 0], darkgray: [64, 64, 64], gray: [128, 128, 128], lightgray: [191, 191, 191], white: [255, 255, 255], red: [255, 0, 0], orange: [255, 128, 0], brown: [191, 128, 64],
  yellow: [255, 255, 0], olive: [128, 128, 0], lime: [191, 255, 0], green: [0, 255, 0], teal: [0, 128, 128], cyan: [0, 255, 255], blue: [0, 0, 255], violet: [128, 0, 128], purple: [191, 0, 64], magenta: [255, 0, 255], pink: [255, 191, 191],
};

/** A CSS colour for an xcolor expression of base colours (`blue!30`, `red!50!black`), or null for a colour of the document's own. */
export function cssColour(x: string): string | null {
  const parts = x.split('!');
  let c = RGB[parts[0]!];
  if (!c) return null;
  for (let i = 1; i < parts.length; i += 2) {
    const p = Number(parts[i]) / 100;
    const other = parts[i + 1] === undefined ? RGB['white']! : RGB[parts[i + 1]!];
    if (!other || !(p >= 0 && p <= 1)) return null;
    c = [0, 1, 2].map((k) => Math.round(p * c![k]! + (1 - p) * other[k]!)) as [number, number, number];
  }
  return `rgb(${c[0]}, ${c[1]}, ${c[2]})`;
}

/** The document's own colours (its preamble's and the picture's), in the palette's order. */
export const ownColours = (p: Palette): DocColour[] => p.colours.filter((c) => c.source === 'preamble' || c.source === 'picture');

/** Every name a chooser's field suggests, in the palette's order, without those TikZ cannot draw with. */
export const suggestedColours = (p: Palette): string[] => p.colours.filter((c) => !c.cannotDraw).map((c) => c.name);

/** A CSS colour for an expression: the palette's (the document's own names), else xcolor's base names. */
export function swatchColour(x: string, p?: Palette): string | null {
  const own = p?.colours.find((c) => c.name === x);
  if (own?.hex) return own.hex;
  return cssColour(x);
}

export interface ColourChooserOptions {
  /** The well's test id; the popover's parts are `<id>-pop`, `<id>-text`, `<id>-other`, `<id>-pick`. */
  id: string;
  /** The colour as written (an xcolor expression), or null for the blank choice. */
  value: string | null;
  /** What the blank choice is called, on the well and in the popover: `none`, `default (black)`, `cycle list`. */
  blank: string;
  /** What the colour is, for the popover's name and the well's tooltip: `Fill colour`, `The shading’s top colour`. */
  label: string;
  /** The document's colours: its own as swatches, and every name for the field. */
  palette?: Palette;
  /** Names for the field when there is no palette. */
  names?: readonly string[];
  /** Other Colour…: a new colour of the document's for `hex`; its name, or null when it cannot be made (the window says why). */
  define?: (hex: string) => string | null;
  disabled?: boolean;
  set(value: string | null): void;
}

let chooserCount = 0;

/** A colour's well and its popover. */
export function colourChooser(o: ColourChooserOptions): HTMLElement {
  const n = ++chooserCount;
  const box = h('span', { class: 'tp-cc' });
  const css = o.value ? swatchColour(o.value, o.palette) : null;
  const sw = h('span', { class: `tp-cc-sw${o.value === null ? ' none' : css ? '' : ' unknown'}` });
  if (css) sw.style.background = css;
  const name = h('span', { class: `tp-cc-name${o.value === null ? ' blank' : ''}` }, o.value ?? o.blank);
  const well = h('button', { type: 'button', class: 'tp-cc-well', 'data-testid': o.id, 'data-value': o.value ?? '', 'aria-haspopup': 'dialog', title: `${o.label}: ${o.value ?? o.blank}` }, sw, name);
  const pop = h('div', { popover: 'auto', class: 'tp-cc-pop', role: 'dialog', 'aria-label': o.label, 'data-testid': `${o.id}-pop` });
  well.style.setProperty('anchor-name', `--tp-cc-${n}`);
  pop.style.setProperty('position-anchor', `--tp-cc-${n}`);
  (well as HTMLButtonElement).popoverTargetElement = pop;
  if (o.disabled) well.setAttribute('disabled', '');

  const choose = (v: string | null): void => {
    pop.hidePopover();
    if (v !== o.value) o.set(v);
  };
  const swatch = (v: string | null, title: string, extra = ''): HTMLButtonElement => {
    const b = h('button', { type: 'button', class: `tp-sw${extra}${v === o.value ? ' on' : ''}`, title, 'aria-label': title, 'data-value': v ?? '' }) as HTMLButtonElement;
    const c = v === null ? null : swatchColour(v, o.palette);
    if (c) b.style.background = c;
    b.addEventListener('click', () => choose(v));
    return b;
  };

  // the blank choice, as a swatch with its words
  const blankRow = h('button', { type: 'button', class: `tp-cc-blank${o.value === null ? ' on' : ''}`, 'data-value': '' }, h('span', { class: 'tp-sw none' }), o.blank);
  blankRow.addEventListener('click', () => choose(null));
  pop.append(blankRow);
  // the document's own colours (one TikZ cannot draw with is shown, struck through, and not offered)
  const own = o.palette ? ownColours(o.palette) : [];
  if (own.length > 0) {
    const grid = h('div', { class: 'tp-cc-grid own', role: 'group', 'aria-label': 'The document’s colours' });
    for (const c of own) {
      const b = swatch(c.name, c.cannotDraw ? `${c.name}: ${c.cannotDraw}` : `${c.name} (the document’s)`, ` own${c.cannotDraw ? ' cannot' : ''}`);
      if (c.cannotDraw) b.disabled = true;
      grid.append(b);
    }
    pop.append(h('div', { class: 'tp-cc-head' }, 'This document'), grid);
  }
  const grid = h('div', { class: 'tp-cc-grid', role: 'group', 'aria-label': 'xcolor’s colours' });
  for (const c of SWATCHES) grid.append(swatch(c, c));
  pop.append(grid);

  // any xcolor colour, typed: a name or a mix, the document's names to choose from
  const text = h('input', { type: 'text', class: 'tp-cc-text', value: o.value ?? '', placeholder: 'blue!30, red!50!black', spellcheck: 'false', 'data-testid': `${o.id}-text`, title: 'Any xcolor colour: a name, or a mix like blue!30 or red!50!black; Return sets it' }) as HTMLInputElement;
  const names = o.palette ? suggestedColours(o.palette) : (o.names ?? []);
  if (names.length > 0) {
    const list = h('datalist', { id: `tp-cc-names-${n}` });
    for (const x of names) list.append(h('option', { value: x }));
    text.setAttribute('list', list.id);
    pop.append(list);
  }
  text.addEventListener('input', () => text.classList.remove('bad'));
  text.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    const v = text.value.trim();
    if (v === '') choose(null);
    else if (isColour(v)) choose(v);
    else text.classList.add('bad');
  });
  pop.append(h('div', { class: 'tp-cc-row' }, text));

  // Other Colour…: the system's panel, a new colour of the document's
  if (o.define) {
    const define = o.define;
    const pick = h('input', { type: 'color', class: 'tp-cc-pick', tabindex: '-1', 'aria-hidden': 'true', 'data-testid': `${o.id}-pick`, value: css && /^#[0-9a-f]{6}$/i.test(css) ? css : '#3366cc' }) as HTMLInputElement;
    const other = h('button', { type: 'button', class: 'tp-btn small', 'data-testid': `${o.id}-other`, title: 'A colour of your own: Apply defines it in the preamble (\\definecolor) under a free name' }, 'Other Colour…');
    other.addEventListener('click', () => pick.click());
    pick.addEventListener('change', () => {
      const v = define(pick.value);
      if (v !== null) choose(v);
    });
    pop.append(h('div', { class: 'tp-cc-row' }, other, pick));
  }

  // opened: the chosen swatch (or the first) has the focus, unless it is in the popover already
  // (the event comes a moment after the opening); closed: the field shows the colour again
  pop.addEventListener('toggle', (e) => {
    if ((e as ToggleEvent).newState !== 'open') {
      text.value = o.value ?? '';
      text.classList.remove('bad');
      return;
    }
    if (pop.contains(document.activeElement)) return;
    const on = pop.querySelector<HTMLButtonElement>('button.on:not(:disabled)') ?? pop.querySelector<HTMLButtonElement>('button:not(:disabled)');
    on?.focus();
  });
  // the arrow keys move the focus in the grids
  pop.addEventListener('keydown', (e) => {
    const b = e.target as HTMLElement;
    const g = b.closest('.tp-cc-grid');
    if (!g || !(b instanceof HTMLButtonElement)) return;
    const all = [...g.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')];
    const cols = 9;
    const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -cols, ArrowDown: cols }[e.key];
    if (step === undefined) return;
    e.preventDefault();
    all[Math.max(0, Math.min(all.length - 1, all.indexOf(b) + step))]?.focus();
  });
  box.append(well, pop);
  return box;
}
