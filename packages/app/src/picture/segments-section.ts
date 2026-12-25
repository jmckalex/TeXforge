/**
 * The Inspector's Segments section (docs/22 §8, "Segments, as built"): the selected path's segments
 * listed in order (segments-model.ts), each with Curve, Straighten and Split, Remove Point between
 * two segments, and Add Segment at the end. A button runs its action on the text as it is when it is
 * pressed (one edit, one Undo step, through the host); a disabled one says why in its tooltip.
 */
import type { Replacement } from '@texforge/tikz';
import { h } from './dom.ts';
import { section } from './fields.ts';
import { ACTION_DONE, segmentEdit, segmentsView, type ActionState, type SegmentAction, type SegmentsTarget, type SegmentsView } from './segments-model.ts';
import './segments.css';

export { segmentsKey } from './segments-model.ts';

/** What the section needs of the page. */
export interface SegmentsHost {
  /** The selected item when it is one editable statement, with the text, its match when current, the unit and the grid. */
  target(): SegmentsTarget | null;
  /** The edit made as one transaction (one Undo step), the selection kept, and the status line's words. */
  edit(reps: Replacement[], words: string): void;
  /** An action that could not be made: the status line's words, and the Inspector drawn again. */
  refuse(words: string): void;
}

/** The section's view of the selected item, or null when it is not a path of segments. */
export function segmentsOf(host: SegmentsHost): SegmentsView | null {
  const t = host.target();
  return t ? segmentsView(t) : null;
}

function run(host: SegmentsHost, action: SegmentAction, index: number): void {
  const t = host.target();
  if (!t) return;
  const e = segmentEdit(t, action, index);
  if ('why' in e) host.refuse(`Not done: ${e.why}`);
  else if (e.reps.length > 0) host.edit(e.reps, ACTION_DONE[action]);
}

function button(host: SegmentsHost, id: string, label: string, s: ActionState, action: SegmentAction, index: number): HTMLButtonElement {
  const b = h('button', { type: 'button', class: 'tp-btn small', title: s.title, 'data-testid': id }, label);
  if (!s.ok) b.disabled = true;
  b.addEventListener('click', () => run(host, action, index));
  return b;
}

/** The Segments section: a row per segment, a point row between two, Add Segment last. */
export function segmentsSection(v: SegmentsView, host: SegmentsHost): HTMLElement {
  const rows: HTMLElement[] = [];
  for (const r of v.rows) {
    const n = r.index + 1;
    const buttons: HTMLElement[] = [];
    if (r.curve) buttons.push(button(host, `picture-seg-curve-${n}`, 'Curve', r.curve, 'curve', r.index));
    if (r.straighten) buttons.push(button(host, `picture-seg-straighten-${n}`, 'Straighten', r.straighten, 'straighten', r.index));
    if (r.split) buttons.push(button(host, `picture-seg-split-${n}`, 'Split', r.split, 'split', r.index));
    rows.push(
      h(
        'div',
        { class: 'tp-segrow', 'data-testid': `picture-seg-${n}` },
        h('div', { class: 'tp-seghead' }, h('span', { class: 'tp-segn' }, String(n)), h('span', { class: 'tp-segends', title: r.ends }, r.ends), h('span', { class: 'tp-segkind', 'data-testid': `picture-seg-kind-${n}` }, r.kind)),
        ...(buttons.length ? [h('div', { class: 'tp-row' }, ...buttons)] : []),
        ...(r.why ? [h('p', { class: 'note' }, r.why)] : []),
      ),
    );
    if (r.point)
      rows.push(
        h(
          'div',
          { class: 'tp-segpoint', 'data-testid': `picture-seg-point-${n}` },
          h('span', { class: 'tp-segdot', 'aria-hidden': 'true' }),
          h('span', { class: 'tp-segends', title: r.point.words }, r.point.words),
          button(host, `picture-seg-remove-${n}`, 'Remove Point', r.point.remove, 'remove', r.index),
        ),
      );
  }
  if (v.more > 0) rows.push(h('p', { class: 'note' }, `${v.more} more ${v.more === 1 ? 'segment' : 'segments'}: change them in the source pane`));
  rows.push(h('div', { class: 'tp-row tp-segfoot' }, button(host, 'picture-seg-add', 'Add Segment', v.add, 'add', -1)));
  if (v.waiting) rows.push(h('p', { class: 'note' }, 'Curve, Split and the rest work from the picture as TeX drew it: they wait for it to catch up with the text.'));
  return section('Segments', rows, 'picture-segments');
}
