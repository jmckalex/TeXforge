/**
 * The Inspector's Labels section (docs/22 §8, "Labels on paths, as built"): for a selected path
 * statement, each segment in the structure list's words with Add Label, and under it each label on
 * it: its text, its place along the segment, its side, sloped, its text colour and a fill behind it,
 * and Delete. Each control is one edit of packages/tikz pathnodes.ts through the page's `edit` (one
 * transaction, one Undo step); what would break TeX is refused with the reason in the status line.
 * labels-model.ts has the logic; this module draws it.
 *
 * The Inspector is drawn again whenever its key changes, a typeset result arriving included: a
 * label's text field that has the focus then keeps it, its text as typed and its selection, in the
 * new section (the old field's change is not taken twice). The focus is given in a microtask, to
 * the field with the test id then (one edit can draw the Inspector twice in a task).
 */

import {
  addPathLabel, pathLabelTextProblem, removePathLabel, setPathLabelColour, setPathLabelPlace, setPathLabelSide, setPathLabelSloped, setPathLabelText, type ItemMatch, type LabelSide, type NodeSpec, type Picture,
  type Pt, type Replacement, type Statement,
} from '@texforge/tikz';

import { colourChooser } from './colour-chooser.ts';
import { h } from './dom.ts';
import { checkField, numberField, section, selectField } from './fields.ts';
import { AT_POINT, AT_POS, labelOfSpec, labelsKey as keyOf, placeChoices, placeNeeded, posProblem, segmentsView, sideChoices } from './labels-model.ts';
import type { ColourChoices } from './style-panel.ts';

export interface LabelsHost {
  text(): string;
  pic(): Picture;
  /** The colour choosers' colours, and what Other Colour… does. */
  choices(): ColourChoices;
  /** Replacements of the source pane's text: one transaction, one Undo step; the page draws again. */
  edit(reps: Replacement[], event: string): void;
  status(words: string): void;
}

/** The label chosen on the canvas (a click on it), by its statement's start and its index. */
let chosen: { at: number; index: number } | null = null;
/** The label whose text field takes the focus when the section is drawn next (Add Label). */
let focusNext: { at: number; index: number } | null = null;

/** A label clicked on the canvas (its node), or none: shown in the section. */
export function chooseLabel(text: string, pic: Picture, st: Statement | null, spec: NodeSpec | null): void {
  const index = st && spec ? labelOfSpec(text, pic, st, spec) : null;
  chosen = st && index !== null ? { at: st.span.from, index } : null;
}

/** The section's part of the Inspector's key. */
export function labelsKey(host: LabelsHost, st: Statement): string {
  const c = chosen && chosen.at === st.span.from ? chosen.index : null;
  return `${keyOf(host.text(), host.pic(), st)}|${c}`;
}

const TEXT_ID = 'picture-label-text-';
/** Past this many segments, only those with labels are listed, and one Add Label takes the segment from a list. */
const COMPACT = 4;

/** The section, or null for a statement with no segments. */
export function labelsSection(host: LabelsHost, st: Statement): HTMLElement | null {
  const text = host.text();
  const pic = host.pic();
  const segs = segmentsView(text, pic, st);
  if (segs.length === 0) return null;
  // a label's text field of this statement with the focus, carried into the new section
  const active = document.activeElement;
  const carry =
    active instanceof HTMLInputElement && active.dataset['testid']?.startsWith(TEXT_ID) && active.dataset['at'] === String(st.span.from)
      ? { id: active.dataset['testid'], value: active.value, start: active.selectionStart, end: active.selectionEnd, typed: active.dataset['typed'] === '1' }
      : null;
  if (carry && active instanceof HTMLInputElement) active.dataset['gone'] = '1';
  const pick = focusNext && focusNext.at === st.span.from ? focusNext.index : null;
  focusNext = null;
  const sel = chosen && chosen.at === st.span.from ? chosen.index : null;

  const run = (reps: Replacement[] | null | { why: string }, what: string, why: string): void => {
    if (reps === null || !Array.isArray(reps)) {
      host.status(`Not ${what}: ${reps && 'why' in reps ? reps.why : why}`);
      return;
    }
    if (reps.length === 0) return;
    host.edit(reps, 'input.label');
  };
  const choices = host.choices();
  const colour = (id: string, value: string | null, blank: string, label: string, set: (v: string | null) => void): HTMLElement => {
    const box = h('div', { class: 'tp-field' });
    const define = choices.define;
    box.append(colourChooser({ id, value, blank, label, palette: choices.palette, ...(define ? { define: (hex: string) => define(choices.proposed ?? 'colour1', hex) } : {}), set }));
    return box;
  };

  const addOn = (segment: number): void => {
    const r = addPathLabel(host.text(), host.pic(), st, segment);
    if (!r) return;
    focusNext = { at: st.span.from, index: r.index };
    host.edit(r.reps, 'input.label');
  };
  // a path of many segments (a polygon, a pen's curve): only those with labels listed, one Add Label for the rest
  const compact = segs.length > COMPACT;
  const rows: HTMLElement[] = [];
  for (const s of segs) {
    if (compact && s.labels.length === 0) continue;
    const add = h('button', { type: 'button', class: 'tp-btn small', 'data-testid': `picture-label-add-${s.index}`, title: 'A new label midway on this segment, left of the way it goes: node[auto] {label}' }, 'Add Label');
    add.addEventListener('click', () => addOn(s.index));
    rows.push(h('div', { class: 'tp-lab-seg', 'data-testid': `picture-label-segment-${s.index}` }, h('span', { class: 'tp-lab-words', title: `${s.segment.kind === 'edge' ? 'An edge' : 'A segment'} of the path` }, s.words), add));
    for (const l of s.labels) {
      const i = l.index;
      const need = placeNeeded(l);
      const kv = h('div', { class: 'tp-kv' });
      const row = (label: string, control: HTMLElement): void => void kv.append(h('label', {}, label), control);

      // text: Return or leaving it sets it; Esc puts back what is written
      const input = h('input', { type: 'text', class: 'tp-text wide', 'data-testid': `${TEXT_ID}${i}`, 'data-at': String(st.span.from), value: l.text, spellcheck: 'false', placeholder: 'Text', title: 'The label’s text, as TeX reads it: $f$ for math' });
      let last = l.text;
      const take = (): void => {
        if (input.dataset['gone'] === '1' || input.value === last) return;
        const problem = pathLabelTextProblem(input.value);
        if (problem) {
          host.status(`Not changed: ${problem}`);
          return;
        }
        last = input.value;
        delete input.dataset['typed'];
        run(setPathLabelText(host.text(), host.pic(), st, i, input.value), 'changed', 'the label is not where it was');
      };
      input.addEventListener('input', () => (input.dataset['typed'] = '1'));
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          take();
        } else if (e.key === 'Escape') {
          e.preventDefault();
          input.value = last;
          delete input.dataset['typed'];
        }
      });
      input.addEventListener('change', take);
      row('Text', h('div', { class: 'tp-field' }, input));

      const place = placeChoices(l);
      const pos = numberField({ id: `picture-label-pos-${i}`, value: l.pos === null ? null : Number(l.pos.toFixed(3)), step: '0.05', min: '0', max: '1', placeholder: 'pos', title: 'Its place along the segment: 0 at its start, 1 at its end (pos=…)' }, (v) => {
        const problem = posProblem(v);
        if (problem) host.status(`Not moved: ${problem}`);
        else run(setPathLabelPlace(host.text(), host.pic(), st, i, v), 'moved', 'the label is not where it was');
      });
      const placeList = selectField({ id: `picture-label-place-${i}`, value: place.value, options: place.options, title: l.inside ? 'Where along the segment: midway unless it says' : 'Where it is: at the point it follows, or along the segment that leads there' }, (v) => {
        if (v === AT_POS) return;
        run(setPathLabelPlace(host.text(), host.pic(), st, i, v === AT_POINT ? null : v), 'moved', 'the label is not where it was');
      });
      row('Place', h('div', { class: 'tp-field' }, placeList, pos));

      const side = sideChoices(l);
      const sideList = selectField({ id: `picture-label-side-${i}`, value: side.value, options: side.options, title: 'Which side of the segment: auto is on the left of the way it goes, swapped on the right' }, (v) => {
        if (v === '') return;
        run(setPathLabelSide(host.text(), host.pic(), st, i, v as LabelSide), 'changed', 'the label is not where it was');
      });
      if (need) for (const o of sideList.querySelectorAll('option')) if (o.value === 'auto' || o.value === 'swap') ((o.disabled = true), (o.title = need));
      for (const o of sideList.querySelectorAll('option')) if (o.value === '') o.disabled = true;
      row('Side', sideList);

      const sloped = checkField({ id: `picture-label-sloped-${i}`, checked: l.sloped, label: 'turned along the segment', title: need ?? 'Its text along the segment (sloped)', disabled: !!need && !l.sloped }, (v) => run(setPathLabelSloped(host.text(), host.pic(), st, i, v), 'changed', 'the label is not where it was'));
      row('Sloped', sloped);

      row('Text colour', colour(`picture-label-colour-${i}`, l.textColour, 'default', 'The label’s text colour', (v) => run(setPathLabelColour(host.text(), host.pic(), st, i, 'text', v), 'changed', 'that colour cannot be written as a key')));
      row('Fill', colour(`picture-label-fill-${i}`, l.fill, 'none', 'The fill behind the label', (v) => run(setPathLabelColour(host.text(), host.pic(), st, i, 'fill', v), 'changed', 'that colour cannot be written as a key')));

      const del = h('button', { type: 'button', class: 'tp-btn small', 'data-testid': `picture-label-delete-${i}`, title: 'Take this label out of the path' }, 'Delete');
      del.addEventListener('click', () => {
        if (chosen && chosen.at === st.span.from) chosen = null;
        run(removePathLabel(host.text(), host.pic(), st, i), 'deleted', 'the label is not where it was');
      });
      const head = h('div', { class: 'tp-lab-head' }, h('span', { class: 'tp-lab-name' }, `Label ${i + 1}`), h('span', { class: 'tp-detail' }, l.inside ? 'on the segment' : 'after its end'), del);
      const box = h('div', { class: `tp-label${sel === i ? ' sel' : ''}`, 'data-testid': `picture-label-${i}` }, head, kv);
      rows.push(box);
      if (sel === i) queueMicrotask(() => box.scrollIntoView({ block: 'nearest' }));
      // by its test id: the page may draw the section again before the microtask runs (one edit, two renders)
      if (pick === i)
        queueMicrotask(() => {
          const el = document.querySelector<HTMLInputElement>(`[data-testid="${TEXT_ID}${i}"]`);
          el?.focus();
          el?.select();
        });
    }
  }
  if (compact) {
    const list = h('select', { 'data-testid': 'picture-label-segment-list', title: 'The segment a new label goes on' });
    for (const s of segs) list.append(h('option', { value: String(s.index) }, s.words));
    const add = h('button', { type: 'button', class: 'tp-btn small', 'data-testid': 'picture-label-add', title: 'A new label midway on the chosen segment, left of the way it goes: node[auto] {label}' }, 'Add Label');
    add.addEventListener('click', () => addOn(Number(list.value)));
    rows.push(h('div', { class: 'tp-lab-seg', 'data-testid': 'picture-label-new' }, h('span', {}, 'New label on'), h('div', { class: 'tp-field' }, list), add));
  }
  if (carry)
    queueMicrotask(() => {
      const el = document.querySelector<HTMLInputElement>(`[data-testid="${carry.id}"]`);
      if (!el) return;
      if (carry.typed) {
        el.value = carry.value;
        el.dataset['typed'] = '1';
      }
      el.focus();
      if (carry.start !== null && carry.end !== null) el.setSelectionRange(carry.start, carry.end);
    });
  return section('Labels', rows, 'picture-labels');
}

/** For the tests: the selected statement's labels as the section has them, and where TeX put each (canvas pt). */
export function labelsProbe(host: LabelsHost, st: Statement, m: ItemMatch | null): Array<{ text: string; segment: string; place: string; side: string; sloped: boolean; colour: string | null; fill: string | null; centre: Pt | null; chosen: boolean }> {
  const c = chosen && chosen.at === st.span.from ? chosen.index : null;
  return segmentsView(host.text(), host.pic(), st).flatMap((s) =>
    s.labels.map((l) => ({
      text: l.text,
      segment: s.words,
      place: l.placeKey ?? (l.inside ? 'midway' : 'at its point'),
      side: l.side ?? l.sideText,
      sloped: l.sloped,
      colour: l.textColour,
      fill: l.fill,
      centre: m && m.nodeMatches[l.node]?.spec.span.from === l.spec.span.from ? (m.nodeMatches[l.node]!.cap.anchors['center'] ?? null) : null,
      chosen: c === l.index,
    })),
  );
}
