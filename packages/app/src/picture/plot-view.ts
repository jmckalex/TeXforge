/**
 * Plot mode on the page (docs/26 §5): a pgfplots axis selected in the picture window shows its
 * frame's edges and its data points as handles, and the Inspector shows its panels (plot-panels.ts)
 * in place of a TikZ item's. The model is plot-mode.ts; main.ts hosts this through `PlotHost`
 * (its drag machinery, its one transaction per change, its candidate sent one run at a time).
 *
 * - **An edge** dragged sets that limit (the value under the pointer; ⇧: both limits move, a pan),
 *   snapped to the axis's ticks unless ⌥ or snapping is off.
 * - **A data point** dragged moves in data coordinates along the plot's drag axes. When the axis
 *   computes a limit, the drawn limits are written into the candidate for the drag's length, so the
 *   frame stays still; on release the point's edit alone is made, the axis rescales once, and the
 *   window offers to keep those limits (docs/26 §9, decision 2).
 * - A point that does not move (a stacked bar, a histogram, a point not drawn where the axis puts
 *   it) is drawn hollow, and says why.
 */

import './plot.css';

import type { AxisMatch, Item, ItemMatch, Palette, Picture, Pt, Replacement } from '@texforge/tikz';

import { s } from './dom.ts';
import { itemsOf, type Typeset } from './model.ts';
import { axisPanels, type PanelState } from './plot-panels.ts';
import { axisSelection, dragEdge, dragPoint, edgeHandles, holdLimits, pointHandles, short, type AxisSel, type EdgeHandle, type PointHandle } from './plot-mode.ts';

/** What main.ts gives plot mode. */
export interface PlotHost {
  doc(): string;
  parsed(): Picture;
  typeset(): Typeset | null;
  matches(): ReadonlyMap<unknown, ItemMatch>;
  /** The selected item's place in the list when it is the only one selected; else null. */
  selectedIndex(): number | null;
  /** Canvas pt per screen pixel. */
  px(): number;
  /** Snapping is on for this event (the canvas bar's grid snapping, and ⌥ not held). */
  snapping(e: { altKey: boolean }): boolean;
  /** Replacements on the source pane's text (and on data files' texts, `files`): one Undo step there, the axis kept selected. */
  commit(reps: Replacement[], event: string, files?: readonly FileEdit[]): void;
  /** A data file's text as the window has it, by the name the picture writes (null: not read). */
  fileText(name: string): string | null;
  /** Why a data file the picture names is not read (outside the project, …); null when it is. */
  fileWhy(name: string): string | null;
  /** The data files' texts as the window has them now (compared with the typeset's `data`: the canvas shows them). */
  data(): unknown;
  status(words: string): void;
  /** The document's colours, for the colour choosers. */
  palette?(): Palette;
  notice(text: string, tone: 'info' | 'warning' | 'error', actions: Array<{ label: string; run: () => void; id: string }>): void;
  hideNotice(): void;
  /** A candidate to typeset while dragging (`files`: data files' texts with the drag's edit, by name). */
  sendCandidate(text: string, files?: ReadonlyArray<{ name: string; text: string }>): void;
  /** Draw the Inspector again (its key changed). */
  redrawInspector(): void;
  /** Draw the canvas's handles and the Inspector again (another groupplot panel chosen). */
  render(): void;
  /** Start a drag of the canvas's (main.ts's pointer capture, Escape, the commit on release). */
  startDrag(e: PointerEvent, at: Pt, state: PlotDrag): void;
}

/** Replacements on a data file's text (docs/26 P5), by the name the picture writes. */
export interface FileEdit {
  name: string;
  reps: Replacement[];
}

/** A drag plot mode started. */
export type PlotDrag =
  | { kind: 'edge'; h: EdgeHandle; run: AxisMatch; span: { from: number; to: number }; panel: number }
  | { kind: 'point'; h: PointHandle; run: AxisMatch; span: { from: number; to: number }; panel: number; hold: boolean };

export class PlotView {
  readonly #host: PlotHost;
  /** The selection read last, and what it was read from. */
  #memo: { text: string; typeset: Typeset | null; index: number | null; parsed: Picture; data: unknown; sel: AxisSel | null } | null = null;
  /** The axis the panels' state belongs to (its item's start and the index), to forget it when another is selected. */
  #ident = '';
  readonly #state: PanelState = { panel: 0, plot: null, page: 0, focus: null, tickKinds: {} };
  #edges: EdgeHandle[] = [];
  #points: PointHandle[] = [];
  /** After a drag that held computed limits: what keeping them writes (the frame as the drag began). */
  #held: { run: AxisMatch; span: { from: number; to: number }; panel: number } | null = null;

  constructor(host: PlotHost) {
    this.#host = host;
  }

  /** The axis selected, read from the source pane's text, with the run's matches. */
  sel(): AxisSel | null {
    const h = this.#host;
    const text = h.doc();
    const typeset = h.typeset();
    const index = h.selectedIndex();
    const parsed = h.parsed();
    const data = h.data();
    const m = this.#memo;
    if (m && m.text === text && m.typeset === typeset && m.index === index && m.parsed === parsed && m.data === data) return m.sel;
    const item: Item | undefined = index === null ? undefined : itemsOf(parsed)[index]?.item;
    const sel = axisSelection(text, item, typeset, h.matches(), data);
    const ident = sel ? `${index}:${sel.item.span.from}` : '';
    if (ident !== this.#ident) {
      this.#ident = ident;
      Object.assign(this.#state, { panel: 0, plot: null, page: 0, focus: null, tickKinds: {} });
    }
    if (sel && this.#state.panel >= sel.texts.length) this.#state.panel = 0;
    this.#memo = { text, typeset, index, parsed, data, sel };
    return sel;
  }

  /** Plot mode is on: one axis is selected. */
  active(): boolean {
    return this.sel() !== null;
  }

  /** The panel shown (a groupplot's) and its run. */
  #run(sel: AxisSel): AxisMatch | null {
    return sel.runs[this.#state.panel] ?? null;
  }

  // ---------------------------------------------------------------- the canvas

  /** The axis's handles over the canvas (only while it shows the source pane's text). */
  drawHands(into: SVGGElement, u: number): void {
    this.#edges = [];
    this.#points = [];
    const sel = this.sel();
    if (!sel || !sel.current) return;
    const run = this.#run(sel);
    const axis = sel.texts[this.#state.panel];
    const text = this.#host.doc();
    // a groupplot's other panels: a click in one chooses it (docs/26 P6)
    sel.runs.forEach((r, k) => {
      const ax = sel.texts[k];
      if (k === this.#state.panel || !r || !ax || !r.mapped) return;
      const e = edgeHandles(text, ax, r);
      if (e.length !== 4) return;
      const [l, rr] = [e[0]!, e[1]!];
      const el = s('path', { class: 'plot-panel-hit', d: `M${l.from[0]} ${l.from[1]}L${rr.from[0]} ${rr.from[1]}L${rr.to[0]} ${rr.to[1]}L${l.to[0]} ${l.to[1]}Z`, 'data-plot': 'panel', 'data-plot-panel': String(k) });
      title(el, `Panel ${k + 1} of ${sel.texts.length}: click to edit it`);
      into.append(el);
    });
    if (!run || !axis || !run.mapped) return;
    this.#edges = edgeHandles(text, axis, run);
    if (this.#edges.length === 4) {
      const [l, r] = [this.#edges[0]!, this.#edges[1]!];
      into.append(s('path', { class: 'plot-frame', d: `M${l.from[0]} ${l.from[1]}L${r.from[0]} ${r.from[1]}L${r.to[0]} ${r.to[1]}L${l.to[0]} ${l.to[1]}Z` }));
    }
    this.#edges.forEach((e, i) => {
      const r = 3.5 * u;
      const horizontal = Math.abs(e.to[0] - e.from[0]) > Math.abs(e.to[1] - e.from[1]);
      const el = s('rect', { x: String(e.at[0] - (horizontal ? 2 * r : r)), y: String(e.at[1] - (horizontal ? r : 2 * r)), width: String(horizontal ? 4 * r : 2 * r), height: String(horizontal ? 2 * r : 4 * r), rx: String(r * 0.6), class: `h plot-edge ${horizontal ? 'ns' : 'ew'}${e.why ? ' fixed' : ''}`, 'data-plot': 'edge', 'data-plot-edge': String(i) });
      title(el, e.why ? `Fixed: ${e.why}` : `${['x', 'y'][e.axis]}${e.end}: drag the edge to set it (⇧: move both limits; ⌥: no snapping)`);
      into.append(el);
    });
    this.#points = pointHandles(run);
    this.#points.forEach((p, i) => {
      const r = 3.2 * u;
      const on = this.#state.plot === p.plot;
      const el = s('circle', { cx: String(p.at[0]), cy: String(p.at[1]), r: String(r), class: `h plot-point${p.drag === 'none' ? ' fixed' : ''}${on ? ' on' : ''}`, 'data-plot': 'point', 'data-plot-point': String(i) });
      const where = `(${p.data.map((v) => (v === null ? '?' : short(v))).join(', ')})`;
      title(el, p.why ? `Plot ${p.plot + 1}, point ${p.index + 1} ${where}: fixed, ${p.why}` : `Plot ${p.plot + 1}, point ${p.index + 1} ${where}: drag it${p.drag === 'y' ? ' up or down' : p.drag === 'x' ? ' left or right' : ''} (⌥: no snapping)`);
      into.append(el);
    });
  }

  /** A pointer down on one of plot mode's handles: its drag begun (true), or nothing of plot mode's (false). */
  pointerDown(e: PointerEvent, at: Pt): boolean {
    const t = e.target as Element;
    const el = t.closest('[data-plot]');
    if (!el) return false;
    e.stopPropagation();
    e.preventDefault();
    const sel = this.sel();
    const other = el.getAttribute('data-plot-panel');
    if (sel && other !== null && Number(other) < sel.texts.length) {
      Object.assign(this.#state, { panel: Number(other), plot: null, page: 0, focus: null });
      this.#host.status(`Panel ${Number(other) + 1} of ${sel.texts.length}`);
      this.#host.render();
      this.#host.redrawInspector();
      return true;
    }
    const run = sel ? this.#run(sel) : null;
    if (!sel || !run || !sel.current) return true;
    const span = { ...sel.item.span };
    const panel = this.#state.panel;
    const edge = el.getAttribute('data-plot-edge');
    if (edge !== null) {
      const h = this.#edges[Number(edge)];
      if (!h) return true;
      if (h.why) {
        this.#host.status(h.why);
        return true;
      }
      this.#host.hideNotice();
      this.#held = null;
      this.#host.startDrag(e, at, { kind: 'edge', h, run, span, panel });
      return true;
    }
    const point = el.getAttribute('data-plot-point');
    if (point !== null) {
      const h = this.#points[Number(point)];
      if (!h) return true;
      // the point's plot is chosen: its panels show
      if (this.#state.plot !== h.plot) {
        this.#state.plot = h.plot;
        this.#state.page = Math.floor(h.index / PAGE);
        this.#host.redrawInspector();
        for (const c of (el.parentNode as Element).querySelectorAll('.plot-point')) c.classList.toggle('on', this.#points[Number(c.getAttribute('data-plot-point'))]?.plot === h.plot);
      }
      if (h.why) {
        this.#host.status(`Plot ${h.plot + 1}: ${h.why}`);
        // a fixed point (a stacked bar, a histogram's): its row in the Data table, to type it there
        const src = run.plots[h.plot]?.data?.plot.source ?? run.plots[h.plot]?.plot.source;
        const col = src?.kind === 'table' ? (src.inline?.cols[1] ?? null) : src?.kind === 'coordinates' ? 1 : null;
        if (col !== null) {
          Object.assign(this.#state, { focus: { row: h.index, col }, page: Math.floor(h.index / PAGE) });
          this.#host.redrawInspector();
        }
        return true;
      }
      this.#host.hideNotice();
      this.#held = null;
      const axis = sel.texts[panel]!;
      const hold = holdLimits(this.#host.doc(), span, panel, run.cap!) !== null && axis.plots.length > 0;
      this.#host.startDrag(e, at, { kind: 'point', h, run, span, panel, hold });
      return true;
    }
    return true;
  }

  /**
   * The pointer moved in a drag of plot mode's: what it writes (on the text as the drag began), the
   * overlay drawn at once, the candidate sent. The replacements the release commits, or null.
   */
  move(d: PlotDrag, text: string, at: Pt, e: PointerEvent, into: SVGGElement): { reps: Replacement[] | null; files?: FileEdit[] } {
    const h = this.#host;
    const o = { snap: h.snapping(e), tolPt: 6 * h.px() };
    into.replaceChildren();
    if (d.kind === 'edge') {
      const r = dragEdge(text, d, d.run, d.h, at, { ...o, pan: e.shiftKey });
      into.append(s('line', { class: 'prov plot-edge-line', x1: String(r.edge[0][0]), y1: String(r.edge[0][1]), x2: String(r.edge[1][0]), y2: String(r.edge[1][1]) }));
      h.status(r.words);
      if (r.reps && r.reps.length) h.sendCandidate(applyAll(text, r.reps));
      return { reps: r.reps };
    }
    const r = dragPoint(text, d, d.run, d.h, at, { ...o, hold: d.hold, files: (n) => h.fileText(n) });
    if (r.at) {
      // the plot's line through the point where it goes, and the point
      const pm = d.run.plots[d.h.plot];
      const pts = (pm?.points ?? []).filter((p) => p.canvas).map((p) => (p.index === d.h.index ? r.at! : p.canvas!));
      if (pts.length > 1 && d.h.drag === 'xy') into.append(s('path', { class: 'prov', d: pts.map((p, i) => `${i ? 'L' : 'M'}${p[0]} ${p[1]}`).join('') }));
      const u = h.px();
      into.append(s('circle', { class: 'h plot-point on', cx: String(r.at[0]), cy: String(r.at[1]), r: String(3.2 * u) }));
    }
    h.status(r.reps ? `Plot ${d.h.plot + 1}, point ${d.h.index + 1}: ${r.words}${r.file ? ` in ${r.file.name}` : ''}${d.hold ? ' (the limits held while dragging)' : ''}` : r.words);
    if (r.candidate) h.sendCandidate(r.candidate, r.file ? [{ name: r.file.name, text: r.file.text }] : undefined);
    return r.file ? { reps: r.reps, files: [{ name: r.file.name, reps: r.file.reps }] } : { reps: r.reps };
  }

  /** A drag of plot mode's ended with its edit made (or not): after a point's drag that held limits, the offer to keep them. */
  dropped(d: PlotDrag, made: boolean): void {
    if (!made || d.kind !== 'point' || !d.hold) return;
    this.#held = { run: d.run, span: d.span, panel: d.panel };
    this.#host.notice('The axis computes its limits: they were held while you dragged, and now follow the data again.', 'info', [
      { label: 'Keep These Limits', run: () => this.keepLimits(), id: 'plot-keep-limits' },
      { label: 'OK', run: () => this.#host.hideNotice(), id: 'plot-limits-ok' },
    ]);
  }

  /** Write the limits the axis was drawn with before the last point's drag (the user keeps them). */
  keepLimits(): void {
    const h = this.#held;
    this.#held = null;
    this.#host.hideNotice();
    if (!h || !h.run.cap) return;
    const sel = this.sel();
    const span = sel ? sel.item.span : h.span;
    const r = holdLimits(this.#host.doc(), span, h.panel, h.run.cap);
    if (!r || r.reps.length === 0) return;
    this.#host.commit(r.reps, 'input.plot');
    this.#host.status('The limits are written in the axis’s options');
  }

  // ---------------------------------------------------------------- the Inspector

  /** What the Inspector shows in plot mode, for its key (it is drawn again only when this changes). */
  key(): string {
    const sel = this.sel();
    if (!sel) return '';
    const text = this.#host.doc();
    const run = this.#run(sel);
    const cap = run?.cap;
    const plot = this.#state.plot === null ? undefined : sel.texts[this.#state.panel]?.plots[this.#state.plot];
    const file = plot?.source.kind === 'table' ? plot.source.file : null;
    return JSON.stringify([text.slice(sel.item.span.from, sel.item.span.to), file ? [file, this.#host.fileText(file)?.length ?? null, this.#host.fileWhy(file), this.#dataKey()] : null, sel.current, cap ? cap.scales.map((x) => [x.min, x.max]) : null, run?.plots.map((p) => [p.drag, p.why]), this.#state.panel, this.#state.plot, this.#state.page]);
  }

  #dataSeen: unknown = null;
  #dataN = 0;
  /** A number for the data files' texts now (it changes when they do). */
  #dataKey(): number {
    const d = this.#host.data();
    if (d !== this.#dataSeen) {
      this.#dataSeen = d;
      this.#dataN++;
    }
    return this.#dataN;
  }

  /** The Inspector's sections in plot mode. */
  panels(): Node[] {
    const sel = this.sel();
    if (!sel) return [];
    const h = this.#host;
    return axisPanels({
      text: h.doc(),
      sel,
      state: this.#state,
      run: this.#run(sel),
      host: h,
      redraw: () => h.redrawInspector(),
    });
  }

  /** For the tests: plot mode's state, read only. */
  probe(client: (p: Pt) => { x: number; y: number } | null): unknown {
    const sel = this.sel();
    if (!sel) return null;
    const run = this.#run(sel);
    return {
      env: sel.texts[this.#state.panel]?.env ?? null,
      panels: sel.texts.length,
      panel: this.#state.panel,
      plot: this.#state.plot,
      current: sel.current,
      mapped: !!run?.mapped,
      limits: run?.cap ? run.cap.scales.slice(0, 2).map((x) => ({ mode: x.mode, min: x.min, max: x.max })) : null,
      plots: run?.plots.map((p) => ({ drag: p.drag, why: p.why, confirmed: p.confirmed, points: p.points.length })) ?? null,
      edges: this.#edges.map((e) => ({ axis: e.axis, end: e.end, why: e.why, client: client(e.at) })),
      points: this.#points.map((p) => ({ plot: p.plot, index: p.index, drag: p.drag, why: p.why, data: p.data, client: client(p.at) })),
    };
  }
}

/** Rows of the data table shown at once (a long table pages). */
export const PAGE = 50;

function title(el: SVGElement, words: string): void {
  const t = s('title');
  t.textContent = words;
  el.append(t);
}

function applyAll(text: string, reps: readonly Replacement[]): string {
  let out = text;
  for (const r of [...reps].sort((a, b) => b.from - a.from)) out = out.slice(0, r.from) + r.insert + out.slice(r.to);
  return out;
}
