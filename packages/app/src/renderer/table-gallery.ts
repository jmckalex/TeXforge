/**
 * Insert → Table…'s gallery (docs/25 §4.3, stage 2): the table's style, its size dragged out on a
 * grid, and whether it sits in a `table` float with its caption above (the default: docs/25
 * decision 5) or below. A style whose packages the TeX tree lacks is shown but cannot be chosen,
 * with the reason beside it. The table itself is written by packages/tables `newTable` (through
 * the editor's `insertTable`, which adds the packages in the same undo step).
 */

import type { GalleryChoice } from '@texforge/editor';

import { h } from './dom.ts';
import { gridPicker } from './popover.ts';

export type GalleryStyle = GalleryChoice['style'];

/** The styles, in the gallery's order, with the packages each needs (xcolor's `table` option loads colortbl). */
export const GALLERY_STYLES: ReadonlyArray<{ style: GalleryStyle; label: string; detail: string; packages: readonly string[] }> = [
  { style: 'booktabs', label: 'Booktabs', detail: 'Rules above, below and under the header (booktabs)', packages: ['booktabs'] },
  { style: 'plain', label: 'Plain', detail: 'No rules, no packages', packages: [] },
  { style: 'striped', label: 'Striped', detail: 'Rows shaded in turn (xcolor’s table option)', packages: ['booktabs', 'xcolor', 'colortbl'] },
  { style: 'numeric', label: 'Numbers', detail: 'Number columns lined up on the decimal point (siunitx’s S)', packages: ['booktabs', 'siunitx'] },
  { style: 'long', label: 'Long', detail: 'Breaks across pages, its header repeated (longtable)', packages: ['booktabs', 'longtable'] },
];

/** Every package a style may need: what the window asks main about. */
export const GALLERY_PACKAGES: readonly string[] = [...new Set(GALLERY_STYLES.flatMap((s) => s.packages))];

export interface GalleryOptions {
  /** In a float to start with (Insert → Table…: yes; Insert → Tabular…: no). */
  float: boolean;
  /** Why a style cannot be chosen (its packages missing), by style; when main answers later, a promise (every style offered until then). */
  unavailable: ReadonlyMap<GalleryStyle, string> | Promise<ReadonlyMap<GalleryStyle, string>>;
}

/** The last choices, for the next time (the window's life). */
let last: { style: GalleryStyle; caption: 'above' | 'below' } = { style: 'booktabs', caption: 'above' };

/** Why a style cannot be had: its packages neither installed nor loaded by the document. */
export function unavailableStyles(installed: readonly string[] | null, loaded: readonly string[]): Map<GalleryStyle, string> {
  const out = new Map<GalleryStyle, string>();
  if (installed === null) return out;
  const have = new Set([...installed, ...loaded]);
  for (const s of GALLERY_STYLES) {
    const missing = s.packages.filter((p) => !have.has(p));
    if (missing.length) out.set(s.style, `${missing.join(' and ')} ${missing.length > 1 ? 'are' : 'is'} not in the TeX installation`);
  }
  return out;
}

/** The gallery: `onPick` gets the choice when a size is chosen (a click, a drag's release, Enter). */
export function tableGallery(o: GalleryOptions, onPick: (choice: GalleryChoice) => void): HTMLElement {
  let unavailable: ReadonlyMap<GalleryStyle, string> = o.unavailable instanceof Promise ? new Map() : o.unavailable;
  let style: GalleryStyle = last.style;
  let caption = last.caption;
  let picked = false;

  const floatBox = h('input', { type: 'checkbox', 'data-testid': 'gallery-float' }) as HTMLInputElement;
  floatBox.checked = o.float;
  const captionBoxes = (['above', 'below'] as const).map((where) => {
    const input = h('input', { type: 'radio', name: 'tb-gallery-caption', value: where, 'data-testid': `gallery-caption-${where}` }) as HTMLInputElement;
    input.checked = where === caption;
    input.addEventListener('change', () => {
      if (input.checked) caption = where;
    });
    return { where, input, label: h('label', { class: 'tb-gallery-option' }, input, where === 'above' ? 'Caption above' : 'Caption below') };
  });
  const note = h('div', { class: 'tb-gallery-note', 'aria-live': 'polite', 'data-testid': 'gallery-note' });

  const styleInputs = GALLERY_STYLES.map((s) => {
    const input = h('input', { type: 'radio', name: 'tb-gallery-style', value: s.style, 'data-testid': `gallery-style-${s.style}` }) as HTMLInputElement;
    input.addEventListener('change', () => {
      if (!input.checked) return;
      style = s.style;
      sync();
    });
    const label = h('label', { class: 'tb-gallery-style' }, input, s.label);
    return { s, input, label };
  });

  /** The styles that cannot be had greyed, with their reason; the choice moved off one of them. */
  const applyUnavailable = (): void => {
    if (unavailable.has(style)) style = GALLERY_STYLES.find((x) => !unavailable.has(x.style))?.style ?? 'plain';
    for (const x of styleInputs) {
      const why = unavailable.get(x.s.style);
      x.input.disabled = why !== undefined;
      x.input.checked = x.s.style === style;
      x.label.title = why ? `${x.s.detail}: ${why}` : x.s.detail;
      if (why) x.label.setAttribute('aria-disabled', 'true');
      else x.label.removeAttribute('aria-disabled');
    }
  };

  /** The float's options follow the style: a longtable is no float, its caption at its head. */
  const sync = (): void => {
    const long = style === 'long';
    floatBox.disabled = long;
    for (const c of captionBoxes) c.input.disabled = long || !floatBox.checked;
    const s = GALLERY_STYLES.find((x) => x.style === style)!;
    const off = styleInputs.filter((x) => unavailable.has(x.s.style)).map((x) => `${x.s.label}: ${unavailable.get(x.s.style)}.`);
    note.textContent = [s.detail + (long ? '; its caption goes at its head' : ''), ...off].join(' ');
  };
  floatBox.addEventListener('change', sync);

  const pick = (rows: number, columns: number): void => {
    if (picked) return;
    picked = true;
    last = { style, caption };
    onPick({ style, rows, columns, float: style !== 'long' && floatBox.checked, caption });
  };
  const grid = gridPicker(pick);
  // a size dragged out: pressed on one cell, let go on another
  let pressed = false;
  grid.addEventListener('pointerdown', () => (pressed = true));
  grid.addEventListener('pointerup', (e) => {
    if (!pressed) return;
    pressed = false;
    const cell = (e.target as HTMLElement).closest<HTMLElement>('.tb-grid-cell');
    const m = /^grid-(\d+)-(\d+)$/.exec(cell?.dataset['testid'] ?? '');
    if (m) pick(Number(m[1]), Number(m[2]));
  });

  const wrap = h(
    'div',
    { class: 'tb-gallery', 'data-testid': 'table-gallery' },
    h('div', { class: 'tb-gallery-styles', role: 'radiogroup', 'aria-label': 'Style' }, ...styleInputs.map((x) => x.label)),
    grid,
    h('div', { class: 'tb-gallery-options' }, h('label', { class: 'tb-gallery-option' }, floatBox, 'In a table float, with caption and label'), h('div', { class: 'tb-gallery-captions' }, ...captionBoxes.map((c) => c.label))),
    note,
  );
  // Enter in an option: the size shown
  wrap.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || !(e.target instanceof HTMLInputElement)) return;
    e.preventDefault();
    const m = /^(\d+) × (\d+)$/.exec(grid.querySelector('.tb-grid-caption')?.textContent ?? '');
    if (m) pick(Number(m[1]), Number(m[2]));
  });
  applyUnavailable();
  sync();
  if (o.unavailable instanceof Promise) {
    void o.unavailable.then((u) => {
      if (picked) return;
      unavailable = u;
      applyUnavailable();
      sync();
    });
  }
  return wrap;
}
