/**
 * The diagram mode's Inspector controls (docs/24 §4.3; stages C3 to C5): for each field of
 * `inspectorOf` the mode can edit, a control in its place, and the buttons of what is selected. A
 * control is made only where the model offers the edit (a model function that answers null for it
 * is not offered: the field stays read only). Each control asks the mode to run one edit of
 * diagram-edit.ts: one Undo step.
 */

import {
  arrowBend,
  arrowParts,
  arrowShift,
  diagramCell,
  diagramSeparation,
  HEADS,
  LABEL_POSITIONS,
  labelPosition,
  LINES,
  SEPARATIONS,
  setDiagramGap,
  TAILS,
  WIDTHS,
  type Diagram,
  type Palette,
} from '@texforge/tikz';
import { colourChooser } from './colour-chooser.ts';
import { h } from './dom.ts';
import { checkField, numberField, selectField, textField } from './fields.ts';
import { arrowKeys, labelWords, type CdSelection, type DiagramView } from './diagram-model.ts';
import * as E from './diagram-edit.ts';

export interface InspectorActions {
  /** Run one edit (`grid`: held to the next run, taken back if it draws another graph). */
  run(make: (d: Diagram, c: E.EditContext) => E.EditOutcome, o?: { grid?: boolean }): void;
  /** The paper's and the picture's colour names, for the colour choosers' fields. */
  colours(): readonly string[];
  /** The document's colours, for the colour choosers' swatches. */
  palette?(): Palette;
  /** Open the field on the canvas for a new label of the arrow. */
  newLabel(index: number): void;
}

export interface InspectorControls {
  /** Controls by `inspectorOf`'s field id. */
  controls: Map<string, HTMLElement>;
  /** Rows after the sections (buttons, a new label's field). */
  after: HTMLElement[];
}

const button = (id: string, label: string, title: string, run: () => void): HTMLButtonElement => {
  const b = h('button', { type: 'button', class: 'tp-btn small', title, 'data-testid': id }, label);
  b.addEventListener('click', run);
  return b;
};
const row = (...xs: HTMLElement[]): HTMLElement => h('div', { class: 'tp-row cd-actions' }, ...xs);

/** A colour's chooser, with the paper's colours to choose from (an xcolor mix, `red!50`, typed in it). */
function colourField(id: string, value: string, blank: string, label: string, act: InspectorActions, set: (v: string | null) => void): HTMLElement {
  const palette = act.palette?.();
  return h('div', { class: 'tp-field' }, colourChooser({ id, value: value || null, blank, label, ...(palette ? { palette } : { names: act.colours() }), set }));
}

/** The controls for what is selected; none for a shown arrow or a diagram shown as a whole. */
export function inspectorControls(d: Diagram | null, v: DiagramView, sel: CdSelection | null, act: InspectorActions): InspectorControls {
  const controls = new Map<string, HTMLElement>();
  const after: HTMLElement[] = [];
  if (!d || v.mode === 'block') return { controls, after };
  const text = d.text;
  if (!sel) {
    for (const axis of ['row', 'column'] as const) {
      const s = diagramSeparation(d, axis, v.em);
      const f = textField(
        { id: `diagram-${axis}-sep-field`, value: s.written ? s.text : '', placeholder: 'normal', title: `tikz-cd’s word (${Object.keys(SEPARATIONS[axis]).join(', ')}) or a length; empty: the default. Dragging the line between two headings sets it too.` },
        (x) => act.run((dd) => E.separation(dd, axis, x.trim() || null)),
      );
      const list = h('datalist', { id: `diagram-${axis}-sep-words` });
      for (const w of Object.keys(SEPARATIONS[axis])) list.append(h('option', { value: w }));
      f.querySelector('input')!.setAttribute('list', list.id);
      f.append(list);
      controls.set(`diagram-${axis}-sep`, f);
    }
    const cramped = (d.options?.list ?? []).some((o) => o.key === 'cramped');
    controls.set('diagram-cramped', checkField({ id: 'diagram-cramped-field', checked: cramped, label: 'Cramped', title: 'Less space round the cells’ text (tikz-cd’s cramped)' }, (on) => act.run((dd) => E.option(dd, 'cramped', on ? true : null))));
    return { controls, after };
  }
  if (sel.kind === 'row' || sel.kind === 'column') {
    const axis = sel.kind;
    const n = axis === 'row' ? sel.row : sel.column;
    const count = axis === 'row' ? d.rows.length : d.columns;
    // a row's extra space is below it (`\\[…]`), a column's before it (`&[…]` on the first row)
    const k = axis === 'row' ? n : n - 1;
    if (k >= 1 && setDiagramGap(d, axis, k, '1em') !== null) {
      const cur = axis === 'row' ? d.rows[n - 1]?.gap : null;
      const sep = axis === 'column' ? d.rows[0]?.cells[n - 2]?.next : null;
      const written = cur ? text.slice(cur.from, cur.to) : sep ? (/\[([^\]]*)\]$/.exec(text.slice(sep.from, sep.to))?.[0] ?? '') : '';
      controls.set(
        'diagram-extra-space',
        textField({ id: 'diagram-extra-space-field', value: written.replace(/^\[|\]$/g, ''), placeholder: 'none', title: axis === 'row' ? 'Extra space below this row (\\\\[1ex]); empty: none' : 'Extra space before this column (&[1em] on the first row); empty: none' }, (x) =>
          act.run((dd) => E.gap(dd, axis, k, x.trim() || null)),
        ),
      );
    }
    const name = axis === 'row' ? 'row' : 'column';
    const parts = [button(`diagram-insert-before`, axis === 'row' ? 'Insert Above' : 'Insert Left', `An empty ${name} before ${name} ${n}; arrows across it are lengthened`, () => act.run((dd) => E.insertLine(dd, axis, n), { grid: true }))];
    if (n < count) parts.push(button(`diagram-insert-after`, axis === 'row' ? 'Insert Below' : 'Insert Right', `An empty ${name} after ${name} ${n}`, () => act.run((dd) => E.insertLine(dd, axis, n + 1), { grid: true })));
    if (count > 1) parts.push(button(`diagram-remove-line`, 'Remove', `${axis === 'row' ? 'Row' : 'Column'} ${n} removed, with the arrows that start or end in it`, () => act.run((dd, c) => E.removeLine(dd, axis, n, c), { grid: true })));
    after.push(row(...parts));
    return { controls, after };
  }
  if (sel.kind === 'cell') {
    const p = { row: sel.row, column: sel.column };
    const c = diagramCell(d, p.row, p.column);
    if (!c?.mixed) {
      const own = c && !c.empty ? text.slice(c.text.from, c.text.to) : '';
      controls.set('diagram-cell-text', textField({ id: 'diagram-cell-text-field', value: own, placeholder: 'empty', title: 'The cell’s TeX (math unless the diagram says otherwise); Return sets it. Double-click the cell or type with it selected to edit it on the canvas.' }, (x) => act.run((dd) => E.cellText(dd, p, x))));
    }
    if (c && !c.empty) {
      const opts = c.prefix?.options?.list ?? [];
      const colour = opts.map((o) => ((o.key === 'text' || o.key === 'color') && o.value ? text.slice(o.value.from, o.value.to).trim() : '')).find((x) => x) ?? '';
      controls.set('diagram-cell-colour', colourField('diagram-cell-colour-field', colour, 'none', 'The cell’s colour', act, (x) => act.run((dd) => E.cellColour(dd, p, x, act.colours()))));
      after.push(row(button('diagram-cell-clear', 'Empty the Cell', 'Its text taken out, with the arrows that start or end at it', () => act.run((dd, cc) => E.clearCell(dd, p, cc), { grid: true }))));
    }
    return { controls, after };
  }
  const i = sel.index;
  const a = d.arrows[i];
  const av = v.arrows[i];
  if (!a || av?.status === 'shown') return { controls, after };
  const parts = arrowParts(d, a);
  if (parts) {
    const groups = [
      ['head', 'diagram-arrow-head', 'arrow (the default)', HEADS],
      ['tail', 'diagram-arrow-tail', 'none', TAILS],
      ['line', 'diagram-arrow-line', 'solid', LINES],
    ] as const;
    for (const [g, id, none, keys] of groups)
      controls.set(
        id,
        selectField({ id: `${id}-field`, value: parts[g] ?? '', options: [['', none], ...keys.map((k) => [k, k] as const)], title: g === 'line' ? 'The line: dashed, dotted, squiggly (Apply adds decorations.pathmorphing), double (Rightarrow), equal, no head (dash), none (phantom)' : `The arrow’s ${g}` }, (x) =>
          act.run((dd) => E.part(dd, i, g, x || null)),
        ),
      );
  }
  const sh = arrowShift(d, a);
  if (!sh || 'steps' in sh)
    controls.set('diagram-arrow-shift', numberField({ id: 'diagram-arrow-shift-field', value: sh ? sh.steps : 0, step: '1', unit: 'steps', title: 'Steps of tikz-cd’s shift (0.56ex): left positive, right negative; 0: none. Drag the diamond at the arrow’s middle across it too.' }, (x) => act.run((dd) => E.shift(dd, i, x))));
  controls.set('diagram-arrow-bend', numberField({ id: 'diagram-arrow-bend-field', value: arrowBend(d, a) ?? 0, step: '5', unit: '°', title: 'The bend in degrees: left positive, right negative; 0: straight. Shift-drag the diamond at its middle too.' }, (x) => act.run((dd) => E.bend(dd, i, x))));
  const keys = arrowKeys(text, a);
  controls.set('diagram-arrow-crossing', checkField({ id: 'diagram-arrow-crossing-field', checked: keys.crossingOver, label: 'Crossing over', title: 'A gap in the arrows it crosses; it is drawn after them' }, (on) => act.run((dd, c) => E.crossing(dd, i, on, c))));
  controls.set('diagram-arrow-colour', colourField('diagram-arrow-colour-field', keys.colour, 'the text’s', 'The arrow’s colour', act, (x) => act.run((dd) => E.arrowColour(dd, i, x, act.colours()))));
  if (!WIDTHS.includes(keys.width))
    controls.set('diagram-arrow-width', textField({ id: 'diagram-arrow-width-field', value: keys.width, placeholder: 'the default', title: 'line width= a length (0.8pt); empty: the default' }, (x) => act.run((dd) => E.arrowKey(dd, i, 'line width', x.trim() || null))));
  if (av?.labels !== 'shown')
    a.labels.forEach((l, k) => {
      const w = labelWords(text, a, l);
      const raw = text.slice(l.text.from, l.text.to);
      const shownText = l.form === 'quotes' && /^\{.*\}$/s.test(raw) ? raw.slice(1, -1) : raw;
      const pos = labelPosition(d, a, k);
      const word = pos?.text && pos.text in LABEL_POSITIONS ? pos.text : pos?.text ? 'other' : 'midway';
      const positions: Array<readonly [string, string]> = Object.keys(LABEL_POSITIONS).map((x) => [x, x === 'midway' ? 'midway (the default)' : x] as const);
      if (word === 'other') positions.push(['other', pos!.text!]);
      controls.set(
        `diagram-arrow-label-${k}`,
        h(
          'div',
          { class: 'cd-label-controls' },
          textField({ id: `diagram-label-text-${k}`, value: shownText, title: 'The label’s TeX; the editor braces a text with a comma or a quote. Double-click the label on the canvas to edit it there.' }, (x) => act.run((dd) => E.labelText(dd, i, k, x))),
          selectField({ id: `diagram-label-side-${k}`, value: w.on ? 'on' : w.side, options: [['left', 'on its left'], ['right', 'on its right'], ['on', 'on the arrow']], title: 'Seen along the arrow; on the arrow: description' }, (x) => act.run((dd) => E.labelSide(dd, i, k, x as 'left' | 'right' | 'on'))),
          selectField({ id: `diagram-label-pos-${k}`, value: word, options: positions, title: 'Where along the arrow; drag the label along it on the canvas too' }, (x) => {
            if (x !== 'other') act.run((dd) => E.labelPos(dd, i, k, x === 'midway' ? null : x));
          }),
          button(`diagram-label-remove-${k}`, 'Remove', 'The label taken out', () => act.run((dd) => E.labelRemove(dd, i, k))),
        ),
      );
    });
  after.push(
    row(
      button('diagram-label-add', 'Add Label', 'A label on the arrow, typed at once on the canvas (L)', () => act.newLabel(i)),
      button('diagram-arrow-reverse', 'Reverse', 'Its ends exchanged; each label stays on its side of the line', () => act.run((dd, c) => E.reverse(dd, i, c), { grid: true })),
      button('diagram-arrow-remove', 'Remove', 'The arrow taken out (Delete)', () => act.run((dd) => E.removeOne(dd, i), { grid: true })),
    ),
  );
  return { controls, after };
}
