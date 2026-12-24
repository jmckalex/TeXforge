/**
 * Plot mode's Inspector (docs/26 §5.3): the panels of the axis selected, each change an edit of
 * packages/tikz axisedit.ts made on the source pane's text as one Undo step (plot-mode.ts `chain`
 * reads the axis again between the steps of one change).
 *
 * - **Axis**: limits (empty: pgfplots computes them; the computed value shown in grey), labels and
 *   title, log or linear per axis, the grid, ticks (automatic, every d, or at a list), stacked bars.
 * - **Plots**: the axis's plots in order, chosen by a click (or a click on one of its points); add,
 *   remove, move up or down (with a warning when plots drawn from the cycle list change style).
 */

import {
  addPlot,
  axisOption,
  DASHES,
  deletePoint,
  fileTable,
  insertPoint,
  LEGEND_POSITIONS,
  MARKS,
  movePlot,
  plotStyleOf,
  readAxis,
  removeLegendEntry,
  removePlot,
  setAxisOption,
  setDomain,
  setExpression,
  setGrid,
  setLegendEntry,
  setLegendPos,
  setMode,
  setPlotStyle,
  setPoint,
  setSamples,
  setStacked,
  setTableCell,
  setTickDistance,
  setTicks,
  WIDTHS,
  type AxisMatch,
  type AxisText,
  type NewPlot,
  type PlotField,
  type PlotText,
  type Replacement,
} from '@texforge/tikz';

import { colourChooser } from './colour-chooser.ts';
import { h } from './dom.ts';
import { checkField, numberField, section, selectField, textField } from './fields.ts';
import { axisFields, chain, DEFAULT_VIEW, legendEntryOf, plotLabel, rangeOf, short, sourceWords, tableView, tableWhy, type AxisFields, type AxisSel, type TableView, type TickChoice } from './plot-mode.ts';
import { PAGE, type PlotHost } from './plot-view.ts';

/** What the panels keep while the axis stays selected. */
export interface PanelState {
  /** A groupplot's panel shown. */
  panel: number;
  /** The plot chosen (its index among the axis's plots), or none. */
  plot: number | null;
  /** The data table's page. */
  page: number;
  /** The data table's cell to focus when the panels are drawn again (after Return in a cell). */
  focus: { row: number; col: number } | null;
  /** A tick choice made before its value was typed, per axis. */
  tickKinds: Record<number, TickChoice['kind']>;
}

export interface PanelContext {
  text: string;
  sel: AxisSel;
  state: PanelState;
  run: AxisMatch | null;
  host: PlotHost;
  redraw(): void;
}

type Step = (t: string, axis: AxisText) => Replacement[] | null;

const AX = ['x', 'y'] as const;

/** The panels of plot mode, in order. */
export function axisPanels(c: PanelContext): Node[] {
  const axis = c.sel.texts[c.state.panel];
  if (!axis) return [];
  const out: Node[] = [h('p', { class: 'tp-ihead' }, h('b', {}, axis.env === 'axis' ? 'Axis' : `Axis (${axis.env})`), h('span', { class: 'tp-detail' }, 'plot mode: Esc leaves it'))];
  if (c.sel.texts.length > 1)
    out.push(
      h(
        'div',
        { class: 'tp-kv' },
        h('label', {}, 'Panel'),
        selectField({ id: 'plot-panel', value: String(c.state.panel), options: c.sel.texts.map((_, i) => [String(i), `${i + 1} of ${c.sel.texts.length}`] as const), title: 'The groupplot’s panel the canvas and the Inspector show' }, (v) => {
          Object.assign(c.state, { panel: Number(v), plot: null, page: 0 });
          c.redraw();
        }),
      ),
    );
  if (!c.run) out.push(h('p', { class: 'note' }, c.sel.current ? 'The run did not report this axis: its fields are the text’s.' : 'Typesetting…'));
  else if (!c.run.mapped) out.push(h('p', { class: 'note' }, `A ${axis.env}: its options can be edited, but its points are not placed on the canvas (its map is not affine).`));
  out.push(axisSection(c, axis));
  out.push(plotsSection(c, axis));
  const plot = c.state.plot === null ? undefined : axis.plots[c.state.plot];
  if (plot) out.push(plotSection(c, axis, c.state.plot!), dataSection(c, axis, c.state.plot!));
  out.push(legendSection(c, axis));
  return out;
}

/** Make a change of the axis: its steps in turn; said when it cannot be made. */
export function edit(c: PanelContext, steps: readonly Step[], fail: string): boolean {
  const r = chain(c.host.doc(), c.sel.item.span, c.state.panel, steps);
  if (!r) {
    c.host.status(`Not changed: ${fail}`);
    c.redraw();
    return false;
  }
  if (r.reps.length > 0) c.host.commit(r.reps, 'input.plot');
  return true;
}

const NUMBER = /^[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?$/;

// ---------------------------------------------------------------- the axis

function axisSection(c: PanelContext, axis: AxisText): HTMLElement {
  const f = axisFields(c.text, axis, c.run);
  const rows: Array<readonly [string, HTMLElement] | HTMLElement> = [];
  for (const a of [0, 1] as const) {
    const n = AX[a];
    const l = f.limits[a]!;
    const limit = (end: 'min' | 'max'): HTMLElement => {
      const written = end === 'min' ? l.min : l.max;
      const drawn = end === 'min' ? l.drawnMin : l.drawnMax;
      const raw = axisOption(c.text, axis, `${n}${end}`);
      return textField(
        {
          id: `plot-${n}${end}`,
          value: raw ?? (written !== null ? String(written) : ''),
          placeholder: drawn !== null ? short(drawn) : 'auto',
          disabled: !!l.why,
          title: l.why ?? `${n}${end}: empty for the limit pgfplots computes${drawn !== null ? ` (drawn at ${short(drawn)})` : ''}`,
        },
        (v) => {
          const t = v.trim();
          if (t !== '' && !NUMBER.test(t)) {
            c.host.status(`${n}${end} is a number, or empty for the computed limit`);
            c.redraw();
            return;
          }
          edit(c, [(x, ax) => setAxisOption(x, ax, `${n}${end}`, t === '' ? null : t)], 'the limit cannot be written here');
        },
      );
    };
    rows.push([`${n.toUpperCase()} limits`, h('div', { class: 'tp-field plot-pair' }, limit('min'), h('span', { class: 'tp-unit' }, 'to'), limit('max'))]);
  }
  for (const [key, label] of [['xlabel', 'X label'], ['ylabel', 'Y label'], ['title', 'Title']] as const)
    rows.push([
      label,
      textField({ id: `plot-${key}`, value: f.labels[key], placeholder: 'none', wide: true, title: `The axis’s ${key === 'title' ? 'title' : `${key[0]} label`}, as TeX: $n$ for maths` }, (v) =>
        edit(c, [(x, ax) => setAxisOption(x, ax, key, v.trim() === '' ? null : v.trim())], 'the label cannot be written here'),
      ),
    ]);
  for (const a of [0, 1] as const)
    rows.push([
      `${AX[a].toUpperCase()} scale`,
      selectField({ id: `plot-${AX[a]}mode`, value: f.modes[a]!, options: [['linear', 'linear'], ['log', 'logarithmic']], title: `${AX[a]}mode: the environment is never renamed; the key goes when the environment says the same` }, (v) =>
        edit(c, [(x, ax) => setMode(x, ax, a, v as 'log' | 'linear')], 'the scale cannot be written here'),
      ),
    ]);
  rows.push([
    'Grid',
    selectField({ id: 'plot-grid', value: f.grid, options: [['none', 'none'], ['major', 'major'], ['minor', 'minor'], ['both', 'major and minor']], title: 'grid=: the lines at the ticks' }, (v) => edit(c, [(x, ax) => setGrid(x, ax, v as 'none')], 'the grid cannot be written here')),
  ]);
  for (const a of [0, 1] as const) rows.push([`${AX[a].toUpperCase()} ticks`, tickControl(c, f.ticks[a]!, a)]);
  if (f.stackable) rows.push(['', checkField({ id: 'plot-stacked', checked: f.stacked, label: 'stacked bars', title: 'ybar ↔ ybar stacked (xbar alike), or stack plots' }, (v) => edit(c, [(x, ax) => setStacked(x, ax, v)], 'the bars’ stacking is written in a way the editor does not change'))]);
  if (f.three) rows.push(...threeRows(c, f));
  return section('Axis', rows, 'plot-axis');
}

/** A 3d axis's rows (docs/26 P6): Z limits, Z label, the view's azimuth and elevation. */
function threeRows(c: PanelContext, f: AxisFields): Array<readonly [string, HTMLElement] | HTMLElement> {
  const z = f.z!;
  const v = f.view!;
  const limit = (end: 'min' | 'max'): HTMLElement => {
    const drawn = end === 'min' ? z.drawnMin : z.drawnMax;
    return textField({ id: `plot-z${end}`, value: (end === 'min' ? z.min : z.max) ?? '', placeholder: drawn !== null ? short(drawn) : 'auto', title: `z${end}: empty for the limit pgfplots computes` }, (x) => {
      const t = x.trim();
      if (t !== '' && !NUMBER.test(t)) {
        c.host.status(`z${end} is a number, or empty for the computed limit`);
        c.redraw();
        return;
      }
      edit(c, [(s, ax) => setAxisOption(s, ax, `z${end}`, t === '' ? null : t)], 'the limit cannot be written here');
    });
  };
  const angle = (which: 'az' | 'el'): HTMLElement =>
    textField(
      { id: `plot-view-${which}`, value: v[which], placeholder: DEFAULT_VIEW[which], disabled: !!v.why, title: v.why ?? (which === 'az' ? 'The azimuth: degrees round the z axis (pgfplots’ default 25)' : 'The elevation: degrees above the x–y plane (pgfplots’ default 30)') },
      (x) => {
        const t = x.trim();
        if (t !== '' && !NUMBER.test(t)) {
          c.host.status('An angle is a number of degrees');
          c.redraw();
          return;
        }
        const az = which === 'az' ? t : v.az;
        const el = which === 'el' ? t : v.el;
        // both empty: pgfplots' own view; one empty: its default written beside the other
        const value = az === '' && el === '' ? null : `{${az || DEFAULT_VIEW.az}}{${el || DEFAULT_VIEW.el}}`;
        edit(c, [(s, ax) => setAxisOption(s, ax, 'view', value)], 'the view cannot be written here');
      },
    );
  return [
    ['Z limits', h('div', { class: 'tp-field plot-pair' }, limit('min'), h('span', { class: 'tp-unit' }, 'to'), limit('max'))],
    ['Z label', textField({ id: 'plot-zlabel', value: z.label, placeholder: 'none', wide: true, title: 'The axis’s z label, as TeX: $n$ for maths' }, (x) => edit(c, [(s, ax) => setAxisOption(s, ax, 'zlabel', x.trim() === '' ? null : x.trim())], 'the label cannot be written here'))],
    ['View', h('div', { class: 'tp-field plot-pair' }, angle('az'), h('span', { class: 'tp-unit' }, '° round,'), angle('el'), h('span', { class: 'tp-unit' }, '° up'))],
    h('p', { class: 'note' }, 'A 3d axis: its points have no depth on the page, so they are typed in the Data table, not dragged.'),
  ];
}

/** Ticks: automatic, every d, or at a list of values. */
function tickControl(c: PanelContext, t: TickChoice, a: 0 | 1): HTMLElement {
  const kind = c.state.tickKinds[a] ?? t.kind;
  const value = t.kind === 'auto' ? '' : t.value;
  const n = AX[a];
  const write = (k: TickChoice['kind'], v: string): void => {
    const s = v.trim();
    if (k === 'auto') {
      delete c.state.tickKinds[a];
      edit(c, [(x, ax) => setTickDistance(x, ax, a, null), (x, ax) => setTicks(x, ax, a, null)], 'the ticks cannot be written here');
      return;
    }
    if (k === 'every') {
      const d = Number(s);
      if (s === '' || !(d > 0)) {
        c.state.tickKinds[a] = k;
        c.host.status(`Type the step between ${n} ticks`);
        return;
      }
      delete c.state.tickKinds[a];
      edit(c, [(x, ax) => setTickDistance(x, ax, a, d)], 'the ticks cannot be written here');
      return;
    }
    const values = s
      .replace(/^\{|\}$/g, '')
      .split(',')
      .map((x) => x.trim())
      .filter((x) => x !== '');
    if (values.length === 0 || !values.every((x) => NUMBER.test(x))) {
      c.state.tickKinds[a] = k;
      c.host.status(`Type the ${n} ticks’ values, with commas between`);
      return;
    }
    delete c.state.tickKinds[a];
    edit(c, [(x, ax) => setTickDistance(x, ax, a, null), (x, ax) => setTicks(x, ax, a, values.map(Number))], 'the ticks cannot be written here');
  };
  const input = textField({ id: `plot-${n}ticks`, value, placeholder: kind === 'every' ? 'step' : kind === 'at' ? '0, 1, 2' : '', disabled: kind === 'auto', title: kind === 'every' ? `${n}tick distance` : `${n}tick={…}` }, (v) => write(kind, v));
  const select = selectField({ id: `plot-${n}ticks-kind`, value: kind, options: [['auto', 'automatic'], ['every', 'every'], ['at', 'at']], title: `Where the ${n} ticks are: pgfplots’ choice, every so far, or at the values listed` }, (k) => {
    const v = (input.querySelector('input') as HTMLInputElement).value;
    write(k as TickChoice['kind'], k === 'auto' ? '' : v);
    if (k !== 'auto' && c.state.tickKinds[a] === k) c.redraw();
  });
  return h('div', { class: 'tp-field plot-ticks' }, select, input);
}

// ---------------------------------------------------------------- the plots

function plotsSection(c: PanelContext, axis: AxisText): HTMLElement {
  const list = h('ul', { class: 'plot-list', 'data-testid': 'plot-list', role: 'listbox', 'aria-label': 'Plots of the axis' });
  axis.plots.forEach((_, i) => {
    const pm = c.run?.plots[i];
    const li = h('li', { 'data-plot-row': String(i), role: 'option', 'data-testid': `plot-row-${i}` }, h('span', { class: 'plot-num' }, String(i + 1)), h('span', { class: 'tp-label' }, plotLabel(c.text, axis, i)));
    const why = pm ? (pm.drag === 'none' ? pm.why : null) : null;
    if (why) li.append(h('span', { class: 'tp-detail', title: why }, 'fixed'));
    else if (pm && pm.drag !== 'none') li.append(h('span', { class: 'tp-detail' }, pm.drag === 'xy' ? 'drag its points' : `drag along ${pm.drag}`));
    li.title = why ? `Its points do not move: ${why}` : '';
    if (c.state.plot === i) {
      li.classList.add('sel');
      li.setAttribute('aria-selected', 'true');
    }
    li.addEventListener('click', () => {
      c.state.plot = c.state.plot === i ? null : i;
      c.state.page = 0;
      c.redraw();
    });
    list.append(li);
  });
  const rows: Array<readonly [string, HTMLElement] | HTMLElement> = [];
  if (axis.loops) rows.push(h('p', { class: 'note' }, 'Plots made by a loop or a macro: each is shown; the axis’s own fields still edit it.'));
  rows.push(list);
  if (axis.plots.length === 0) rows.push(h('p', { class: 'note' }, 'No plots yet.'));
  const at = c.state.plot;
  const n = axis.plots.length;
  const kind = h('select', { 'data-testid': 'plot-add-kind', title: 'What the new plot draws' }, h('option', { value: 'coordinates' }, 'points'), h('option', { value: 'expression' }, 'a function'), h('option', { value: 'table' }, 'a table'));
  const legend = h('input', { type: 'text', class: 'tp-text', placeholder: 'legend entry', spellcheck: 'false', 'data-testid': 'plot-add-legend', title: 'The new plot’s legend entry (empty: none)' });
  rows.push(
    h(
      'div',
      { class: 'plot-buttons' },
      kind,
      legend,
      button('plot-add', 'Add', 'A new plot after the last, in the next style of the cycle list', () => addNew(c, kind.value as NewPlot['kind'], legend.value.trim()), true),
    ),
    h(
      'div',
      { class: 'plot-buttons' },
      button('plot-remove', 'Remove', 'The chosen plot and its legend entry', () => remove(c, at!), at !== null && !axis.loops),
      button('plot-up', 'Move Up', 'Earlier in the axis (and the legend)', () => move(c, at!, at! - 1), at !== null && at > 0 && !axis.loops),
      button('plot-down', 'Move Down', 'Later in the axis (and the legend)', () => move(c, at!, at! + 1), at !== null && at < n - 1 && !axis.loops),
    ),
  );
  return section('Plots', rows, 'plot-plots');
}

function button(id: string, label: string, title: string, run: () => void, enabled: boolean): HTMLButtonElement {
  const b = h('button', { type: 'button', class: 'tp-btn small', title, 'data-testid': id }, label);
  if (!enabled) b.disabled = true;
  b.addEventListener('click', run);
  return b;
}

/** A plot added after the last: first points across the range drawn, a function, or a small table. */
function addNew(c: PanelContext, kind: NewPlot['kind'], legend: string): void {
  const [x0, x1] = rangeOf(c.run?.cap ?? null, 0);
  const [y0, y1] = rangeOf(c.run?.cap ?? null, 1);
  const r = (v: number): number => Number(v.toPrecision(3));
  const xs = [0.2, 0.5, 0.8].map((f) => r(x0 + f * (x1 - x0)));
  const ys = [0.3, 0.6, 0.45].map((f) => r(y0 + f * (y1 - y0)));
  const p: NewPlot =
    kind === 'expression'
      ? { kind, expr: 'x', domain: [r(x0), r(x1)] }
      : kind === 'table'
        ? { kind, header: ['x', 'y'], rows: xs.map((x, i) => [String(x), String(ys[i])]) }
        : { kind, points: xs.map((x, i) => [x, ys[i]!]) };
  const count = c.sel.texts[c.state.panel]!.plots.length;
  if (edit(c, [(t, ax) => addPlot(t, ax, p, legend ? { legend } : {})], 'the plot cannot be added here')) {
    c.state.plot = count;
    c.state.page = 0;
  }
}

function remove(c: PanelContext, i: number): void {
  if (edit(c, [(t, ax) => removePlot(t, ax, i)], 'the plot cannot be removed (its legend entries are in a list that would shift)')) c.state.plot = null;
}

/** A plot moved; when plots drawn from the cycle list change style, asked first. */
function move(c: PanelContext, from: number, to: number): void {
  const doc = c.host.doc();
  const axis = readAxis(doc, c.sel.item.span)?.[c.state.panel];
  const m = axis ? movePlot(doc, axis, from, to) : null;
  if (!m) {
    c.host.status('Not changed: the plot cannot be moved here');
    return;
  }
  const go = (): void => {
    c.host.hideNotice();
    if (edit(c, [(t, ax) => movePlot(t, ax, from, to)?.reps ?? null], 'the plot cannot be moved here')) c.state.plot = to;
  };
  if (m.restyled.length === 0) return go();
  const which = m.restyled.map((i) => i + 1).join(', ');
  c.host.notice(`Plots ${which} draw their colours and marks from the axis’s cycle list: moving changes their style.`, 'warning', [
    { label: 'Move Anyway', run: go, id: 'plot-move-anyway' },
    { label: 'Cancel', run: () => c.host.hideNotice(), id: 'plot-move-cancel' },
  ]);
}

// ---------------------------------------------------------------- the plot chosen

const FIELD_WORDS: Record<PlotField, string> = { color: 'Colour', mark: 'Mark', line: 'Line', width: 'Width', smooth: 'Smooth', onlyMarks: 'Only marks', barWidth: 'Bar width', fill: 'Fill' };

function plotSection(c: PanelContext, axis: AxisText, i: number): HTMLElement {
  const plot = axis.plots[i]!;
  const st = plotStyleOf(c.text, plot);
  const set = (field: PlotField, v: string | boolean | null): void => {
    edit(c, [(t, ax) => setPlotStyle(t, ax, ax.plots[i]!, field, v)], `the plot’s ${FIELD_WORDS[field].toLowerCase()} is written in a way the editor does not change`);
  };
  const cycle = 'from the cycle list';
  const rows: Array<readonly [string, HTMLElement] | HTMLElement> = [h('p', { class: 'note' }, `Plot ${i + 1}: ${sourceWords(c.text, plot)}${plot.options ? '' : '; drawn in the cycle list’s style'}`)];
  const colour = (field: 'color' | 'fill'): HTMLElement => {
    const palette = c.host.palette?.();
    return h(
      'div',
      { class: 'tp-field' },
      colourChooser({
        id: `plot-style-${field}`,
        value: st[field] ?? null,
        blank: field === 'color' ? 'cycle list' : 'none',
        label: field === 'color' ? 'The plot’s colour' : 'The plot’s fill',
        ...(palette ? { palette } : {}),
        set: (v) => set(field, v),
      }),
    );
  };
  rows.push([FIELD_WORDS.color, colour('color')]);
  const choice = (field: 'mark' | 'line' | 'width', list: readonly string[]): HTMLElement => {
    const v = st[field] ?? '';
    const opts: Array<readonly [string, string]> = [['', cycle], ...list.map((x) => [x, x] as const)];
    if (v && !list.includes(v)) opts.push([v, v]);
    return selectField({ id: `plot-style-${field}`, value: v, options: opts }, (x) => set(field, x === '' ? null : x));
  };
  rows.push([FIELD_WORDS.mark, choice('mark', MARKS)], [FIELD_WORDS.line, choice('line', DASHES)], [FIELD_WORDS.width, choice('width', WIDTHS)]);
  rows.push(
    h(
      'div',
      { class: 'plot-buttons' },
      checkField({ id: 'plot-style-smooth', checked: st.smooth === 'smooth', label: 'smooth' }, (v) => set('smooth', v)),
      checkField({ id: 'plot-style-onlyMarks', checked: st.onlyMarks !== null, label: 'only marks' }, (v) => set('onlyMarks', v)),
    ),
  );
  const bars = /\b[xy]bar\b/.test(c.text.slice(axis.begin.from, axis.end.to));
  if (bars) {
    rows.push([
      FIELD_WORDS.barWidth,
      textField({ id: 'plot-style-barWidth', value: st.barWidth ?? axisOption(c.text, axis, 'bar width') ?? '', placeholder: '10pt', title: 'A length: 8pt, 0.4cm; written where the axis or the plot says it' }, (v) => set('barWidth', v.trim() === '' ? null : v.trim())),
    ]);
    rows.push([FIELD_WORDS.fill, colour('fill')]);
  }
  const src = plot.source;
  if (src.kind === 'expression') {
    const axisOpts = axis.options ? c.text.slice(axis.options.span.from, axis.options.span.to) : '';
    rows.push([
      'Function',
      textField({ id: 'plot-expr', value: c.text.slice(src.inner.from, src.inner.to), wide: true, title: 'The expression, in x (pgfmath: x^2, sin(deg(x)), exp(-x))' }, (v) => {
        if (v.trim() === '') return;
        edit(c, [(t, ax) => setExpression(t, ax.plots[i]!, v.trim())], 'the expression cannot be written here');
      }),
    ]);
    const dom = /domain\s*=\s*\{?\s*([^:,}]+):([^,}\]]+)/.exec(c.text.slice(plot.span.from, plot.span.to)) ?? /domain\s*=\s*\{?\s*([^:,}]+):([^,}\]]+)/.exec(axisOpts);
    const lo = dom ? Number(dom[1]) : null;
    const hi = dom ? Number(dom[2]) : null;
    const domain = (end: 0 | 1): HTMLElement =>
      numberField({ id: `plot-domain-${end ? 'max' : 'min'}`, value: (end ? hi : lo) ?? null, placeholder: end ? '5' : '-5', title: 'The domain: where the function is sampled (pgfplots’ default −5 to 5)' }, (v) => {
        const a = end ? (lo ?? -5) : v;
        const b = end ? v : (hi ?? 5);
        edit(c, [(t, ax) => setDomain(t, ax, ax.plots[i]!, a, b)], 'the domain’s start is before its end');
      });
    rows.push(['Domain', h('div', { class: 'tp-field plot-pair' }, domain(0), h('span', { class: 'tp-unit' }, 'to'), domain(1))]);
    const sm = /samples\s*=\s*(\d+)/.exec(c.text.slice(plot.span.from, plot.span.to)) ?? /samples\s*=\s*(\d+)/.exec(axisOpts);
    rows.push(['Samples', numberField({ id: 'plot-samples', value: sm ? Number(sm[1]) : null, step: '1', min: '2', placeholder: '25', title: 'How many points the function is sampled at (pgfplots’ default 25)' }, (v) => edit(c, [(t, ax) => setSamples(t, ax, ax.plots[i]!, v)], 'samples is a whole number from 2'))]);
  }
  return section('Plot', rows, 'plot-plot');
}

// ---------------------------------------------------------------- the data table

/** A plot's table as the Data section shows it: its file's when it is read from one the window has (docs/26 P5). */
function dataTable(c: PanelContext, plot: PlotText): { v: TableView | null; file: string | null; note: string | null } {
  const file = plot.source.kind === 'table' ? plot.source.file : null;
  if (!file) return { v: tableView(c.text, plot), file: null, note: null };
  const text = c.host.fileText(file);
  const fp = text === null ? null : fileTable(c.text, plot, text);
  if (!fp || fp.source.kind !== 'table' || !fp.source.inline) {
    const why = c.host.fileWhy(file);
    return { v: null, file, note: why ? `Its data are in ${file}: ${why}.` : `Its data are in ${file}: reading it…` };
  }
  const v = tableView(text!, fp);
  const t = fp.source.inline;
  if (v && !v.why && (t.cols[0] === null || t.cols[1] === null)) v.why = 'a column is computed (x expr, y expr) or not found in the file';
  return { v, file, note: `From ${file}: an edit here changes the file when the picture is applied (one Undo with the picture in the main window).` };
}

/** A change of a plot's data: its file's text when the table is read from a file the window has, else the axis's (`edit`). */
function editData(c: PanelContext, i: number, step: (t: string, plot: PlotText) => Replacement[] | null, fail: string): boolean {
  const plot = c.sel.texts[c.state.panel]?.plots[i];
  const file = plot?.source.kind === 'table' ? plot.source.file : null;
  if (!plot || !file) return edit(c, [(x, ax) => step(x, ax.plots[i]!)], fail);
  const text = c.host.fileText(file);
  const fp = text === null ? null : fileTable(c.host.doc(), plot, text);
  const reps = fp ? step(text!, fp) : null;
  if (!reps) {
    c.host.status(`Not changed: ${fail}`);
    c.redraw();
    return false;
  }
  if (reps.length > 0) c.host.commit([], 'input.plot', [{ name: file, reps }]);
  return true;
}

function dataSection(c: PanelContext, axis: AxisText, i: number): HTMLElement {
  const plot = axis.plots[i]!;
  const { v, file, note } = dataTable(c, plot);
  if (!v) return section('Data', [h('p', { class: 'note', 'data-testid': 'plot-data-note' }, note ?? tableWhy(plot))], 'plot-data');
  const rows: Array<readonly [string, HTMLElement] | HTMLElement> = [];
  if (file && note) rows.push(h('p', { class: 'note', 'data-testid': 'plot-data-note' }, note));
  if (v.why) rows.push(h('p', { class: 'why' }, `Not edited here: ${v.why}`));
  const pages = Math.max(1, Math.ceil(v.rows.length / PAGE));
  const page = Math.min(c.state.page, pages - 1);
  const first = page * PAGE;
  const table = h('table', { class: 'plot-table', 'data-testid': 'plot-table' });
  const head = h('tr', {}, h('th', {}, '#'));
  v.header.forEach((name, k) => head.append(h('th', { class: v.cols.includes(k) ? 'xy' : '', title: v.cols[0] === k ? 'x' : v.cols[1] === k ? 'y' : '' }, name)));
  head.append(h('th', {}, ''));
  table.append(head);
  const editable = !v.why;
  const set = (row: number, col: number, value: string): void => {
    const t = value.trim();
    c.state.focus = { row, col };
    const ok =
      v.kind === 'table'
        ? editData(c, i, (x, p) => setTableCell(x, p, row, col, t), 'a cell holds no blanks and no separator, and is not empty')
        : NUMBER.test(t)
          ? edit(c, [(x, ax) => setPoint(x, ax.plots[i]!, row, Array.from({ length: col + 1 }, (_, k) => (k === col ? Number(t) : null)))], 'the point is not written as numbers')
          : (c.host.status('A coordinate is a number'), false);
    if (!ok) c.state.focus = null;
  };
  v.rows.slice(first, first + PAGE).forEach((cells, k) => {
    const row = first + k;
    const tr = h('tr', { 'data-row': String(row) }, h('td', { class: 'n' }, String(row + 1)));
    cells.forEach((cell, col) => {
      const input = h('input', { type: 'text', value: cell, spellcheck: 'false', 'data-testid': `plot-cell-${row}-${col}`, 'data-cell-row': String(row), 'data-cell-col': String(col) });
      if (!editable) input.disabled = true;
      let last = cell;
      const take = (): void => {
        if (input.value === last) return;
        last = input.value;
        set(row, col, input.value);
      };
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          if (input.value === last) {
            // Return on an unchanged cell: the cell below
            const next = table.querySelector<HTMLInputElement>(`input[data-cell-row="${row + 1}"][data-cell-col="${col}"]`);
            next?.focus();
            next?.select();
            return;
          }
          take();
        }
      });
      input.addEventListener('change', take);
      input.addEventListener('focus', () => tr.classList.add('on'));
      input.addEventListener('blur', () => tr.classList.remove('on'));
      tr.append(h('td', {}, input));
    });
    const act = h('td', { class: 'act' });
    if (editable) {
      act.append(
        button(`plot-row-insert-${row}`, '+', 'A row after this one (its values between this row’s and the next’s)', () => insertRow(c, i, row + 1, v), true),
        button(`plot-row-delete-${row}`, '−', 'Delete this row', () => editData(c, i, (x, p) => deletePoint(x, p, row), 'the row cannot be deleted here'), v.rows.length > 1),
      );
    }
    tr.append(act);
    table.append(tr);
  });
  rows.push(h('div', { class: 'plot-table-box' }, table));
  if (pages > 1) {
    rows.push(
      h(
        'div',
        { class: 'plot-pages' },
        button('plot-page-prev', '‹', 'The rows before', () => ((c.state.page = page - 1), c.redraw()), page > 0),
        h('span', {}, `rows ${first + 1}–${Math.min(v.rows.length, first + PAGE)} of ${v.rows.length}`),
        button('plot-page-next', '›', 'The rows after', () => ((c.state.page = page + 1), c.redraw()), page < pages - 1),
      ),
    );
  }
  if (editable) rows.push(h('div', { class: 'plot-buttons' }, button('plot-row-add', 'Add Row', 'A row after the last (its x one step on)', () => insertRow(c, i, v.rows.length, v), true)));
  // focus back where Return left it (the panels are drawn again after each edit)
  const f = c.state.focus;
  if (f) {
    c.state.focus = null;
    queueMicrotask(() => {
      const el = table.querySelector<HTMLInputElement>(`input[data-cell-row="${f.row}"][data-cell-col="${f.col}"]`);
      el?.focus();
      el?.select();
    });
  }
  return section('Data', rows, 'plot-data');
}

/** A row inserted before row `at`: between its neighbours' values (after the last: one step on). */
function insertRow(c: PanelContext, i: number, at: number, v: TableView): void {
  const rows = v.rows;
  const xy = (r: readonly string[] | undefined): [number, number] | null => {
    if (!r) return null;
    const [cx, cy] = [v.cols[0], v.cols[1]];
    const x = Number(cx == null ? NaN : r[cx]);
    const y = Number(cy == null ? NaN : r[cy]);
    return Number.isFinite(x) && Number.isFinite(y) ? [x, y] : null;
  };
  const a = xy(rows[at - 1]);
  const b = xy(rows[at]);
  const before = xy(rows[at - 2]);
  const values: [number, number] = a && b ? [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2] : a ? [a[0] + (before ? a[0] - before[0] : 1), a[1]] : b ? [b[0] - 1, b[1]] : [0, 0];
  const r = (x: number): number => Number(x.toPrecision(6));
  if (editData(c, i, (x, p) => insertPoint(x, p, at, [r(values[0]), r(values[1])]), 'a row cannot be added here')) c.state.focus = { row: at, col: v.cols[1] ?? 1 };
}

// ---------------------------------------------------------------- the legend

/**
 * A legend entry's grip: dragged up or down the entries, it moves the plot (and its entry) there,
 * as Move Up and Move Down do (`move`: asked first when plots drawn from the cycle list change style).
 */
function legendGrip(c: PanelContext, axis: AxisText, i: number, lines: readonly HTMLElement[]): HTMLElement {
  const grip = h('span', { class: 'plot-grip', 'data-testid': `plot-legend-grip-${i}`, title: axis.loops ? 'Plots made by a loop are not moved' : 'Drag up or down to move the plot and its entry' }, '⠿');
  if (axis.loops || axis.plots.length < 2) {
    grip.classList.add('off');
    return grip;
  }
  grip.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    grip.setPointerCapture(e.pointerId);
    let target = i;
    const show = (): void =>
      lines.forEach((l, k) => {
        l.classList.toggle('drop-before', k === target && target < i);
        l.classList.toggle('drop-after', k === target && target > i);
        l.classList.toggle('dragging', k === i);
      });
    const moved = (ev: PointerEvent): void => {
      const k = lines.findIndex((l) => ev.clientY < l.getBoundingClientRect().bottom);
      target = k < 0 ? lines.length - 1 : k;
      show();
    };
    const done = (ev: PointerEvent): void => {
      grip.removeEventListener('pointermove', moved);
      grip.removeEventListener('pointerup', done);
      grip.removeEventListener('pointercancel', done);
      lines.forEach((l) => l.classList.remove('drop-before', 'drop-after', 'dragging'));
      if (ev.type === 'pointerup' && target !== i) move(c, i, target);
    };
    grip.addEventListener('pointermove', moved);
    grip.addEventListener('pointerup', done);
    grip.addEventListener('pointercancel', done);
    show();
  });
  return grip;
}

function legendSection(c: PanelContext, axis: AxisText): HTMLElement {
  const f = axisFields(c.text, axis, c.run);
  const rows: Array<readonly [string, HTMLElement] | HTMLElement> = [];
  const lines: HTMLElement[] = [];
  axis.plots.forEach((_, i) => {
    const e = legendEntryOf(c.text, axis, i);
    const field = textField({ id: `plot-legend-${i}`, value: e ?? '', placeholder: 'no entry', wide: true, title: `Plot ${i + 1}’s legend entry, as TeX; empty removes it` }, (v) => {
      const t = v.trim();
      if (t === '') edit(c, [(x, ax) => removeLegendEntry(x, ax, i)], 'only the last entry of a legend list can go (the others would label other plots)');
      else edit(c, [(x, ax) => setLegendEntry(x, ax, i, t)], 'the plots before it have no entries (an entry now would label one of them)');
    });
    const line = h('div', { class: 'plot-legend-line', 'data-legend-row': String(i) }, legendGrip(c, axis, i, lines), field);
    lines.push(line);
    rows.push([`${i + 1}`, line]);
  });
  if (axis.plots.length === 0) rows.push(h('p', { class: 'note' }, 'No plots: no legend.'));
  const opts: Array<readonly [string, string]> = [['', 'pgfplots’ default (north east)'], ...LEGEND_POSITIONS.map((p) => [p, p] as const)];
  if (f.legendPos && !LEGEND_POSITIONS.includes(f.legendPos)) opts.push([f.legendPos, f.legendPos]);
  rows.push([
    'Position',
    selectField({ id: 'plot-legend-pos', value: f.legendPos ?? '', options: opts, disabled: f.legendPlaced, title: f.legendPlaced ? 'The legend is placed by legend style={at=…}: edit it in the source pane' : 'legend pos=' }, (v) =>
      edit(c, [(x, ax) => setLegendPos(x, ax, v === '' ? null : v)], 'the legend is placed by legend style={at=…}'),
    ),
  ]);
  return section('Legend', rows, 'plot-legend');
}
