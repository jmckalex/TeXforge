/**
 * The table window's Borders control (docs/25 §3.8, "Borders, as built"): Word's presets on the
 * selection (Bottom, Top, Left, Right; No Border, All, Outside, Inside; Inside Horizontal and
 * Vertical; Thick Box, Top and Bottom, Top and Thick Bottom, Double Bottom), a line style (single,
 * double, thick, booktabs' rules), a colour, and a border painter that gives the edge clicked on
 * the typeset table the current style (⌥-click takes it away). Pointing at a preset draws the edges
 * it would set over the typeset table before anything is written. The writing is packages/tables
 * borders.ts: `\hline`, `\cline`, booktabs' rules, `|` in the spec, `\multicolumn{1}{|c|}{…}` for
 * part of a column, `\hhline` where crossings need it, `\Xhline`, `!{\vrule width …}`,
 * `\arrayrulecolor`; the packages it needs are added on Apply.
 */

import { bordersOf, presetEdges, setBorders, setEdges, type BorderMap, type BorderPreset, type BorderStyle, type CellRange, type Edge, type EditResult, type Grid } from '@texforge/tables';

import type { BorderPresetName } from '../shared/table-menu-api.ts';
import { h, s } from '../picture/dom.ts';
import { cellOf, cellRange, type Measured, type Table } from './model.ts';
import { COLOUR, colourList, fillColours } from './palette.ts';

export interface BordersHost {
  grid(): Grid | null;
  table(): Table | null;
  selection(): readonly CellRange[];
  /** The typeset table's boxes, when the typeset view shows the working copy's table; else null (no preview, no painter). */
  measured(): Measured | null;
  /** The overlay's group for previews. */
  preview: SVGGElement;
  edit(what: string, make: (g: Grid) => EditResult): boolean;
  /** Several edits as one step, each on the table its predecessor left. */
  chain(steps: ReadonlyArray<(g: Grid) => EditResult>): (g: Grid) => EditResult;
  say(text: string, tone: 'info' | 'warning' | 'error'): void;
  menuChanged(): void;
  paperPreamble(): string;
}

/** The presets' words and icons (the mockup's: docs/mockups/table-editor.html), in Word's order; null a separator. */
const PRESETS: ReadonlyArray<readonly [BorderPresetName, string, string, string] | null> = [
  // [preset, words, grey lines, black lines]
  ['bottom', 'Bottom Border', 'M2 2h12v12H2zM8 2v12M2 8h12', 'M2 14h12'],
  ['top', 'Top Border', 'M2 2h12v12H2zM8 2v12M2 8h12', 'M2 2h12'],
  ['left', 'Left Border', 'M2 2h12v12H2zM8 2v12M2 8h12', 'M2 2v12'],
  ['right', 'Right Border', 'M2 2h12v12H2zM8 2v12M2 8h12', 'M14 2v12'],
  null,
  ['none', 'No Border', 'M2 2h12v12H2zM8 2v12M2 8h12', ''],
  ['all', 'All Borders', '', 'M2 2h12v12H2zM8 2v12M2 8h12'],
  ['outside', 'Outside Borders', 'M8 2v12M2 8h12', 'M2 2h12v12H2z'],
  ['inside', 'Inside Borders', 'M2 2h12v12H2z', 'M8 2v12M2 8h12'],
  null,
  ['inside-h', 'Inside Horizontal Border', 'M2 2h12v12H2zM8 2v12', 'M2 8h12'],
  ['inside-v', 'Inside Vertical Border', 'M2 2h12v12H2zM2 8h12', 'M8 2v12'],
  null,
  ['thick-box', 'Thick Box Border', 'M8 2v12M2 8h12', 'M2.5 2.5h11v11h-11z'],
  ['top-bottom', 'Top and Bottom Border', 'M2 2h12v12H2zM8 2v12M2 8h12', 'M2 2h12M2 14h12'],
  ['top-thick-bottom', 'Top and Thick Bottom Border', 'M2 2h12v12H2zM8 2v12M2 8h12', 'M2 2h12M2 13.5h12'],
  ['double-bottom', 'Double Bottom Border', 'M2 2h12v10H2zM8 2v10M2 7h12', 'M2 12h12M2 14.5h12'],
];

const THICK = new Set<BorderPresetName>(['thick-box', 'top-thick-bottom']);

/** Line styles offered: the model's line and a thick line's width. */
const STYLES: ReadonlyArray<{ id: string; words: string; style: Omit<BorderStyle, 'colour'> }> = [
  { id: 'single', words: 'Single', style: { line: 'single' } },
  { id: 'double', words: 'Double', style: { line: 'double' } },
  { id: 'thick', words: 'Thick (1pt)', style: { line: 'thick', width: '1pt' } },
  { id: 'thicker', words: 'Thicker (1.5pt)', style: { line: 'thick', width: '1.5pt' } },
  { id: 'booktabs', words: 'Booktabs’ rules', style: { line: 'booktabs' } },
];


const SVG_NS = 'http://www.w3.org/2000/svg';
function presetIcon(grey: string, black: string, thick: boolean): SVGSVGElement {
  const g = document.createElementNS(SVG_NS, 'svg');
  g.setAttribute('viewBox', '0 0 16 16');
  g.setAttribute('class', 'tt-bi');
  g.setAttribute('aria-hidden', 'true');
  if (grey) g.append(s('path', { d: grey, class: 'g' }));
  if (black) g.append(s('path', { d: black, class: thick ? 'bb' : 'b' }));
  return g;
}

export class BordersControl {
  readonly element: HTMLElement;
  painter = false;
  readonly #host: BordersHost;
  readonly #main: HTMLButtonElement;
  readonly #mainIcon: HTMLSpanElement;
  readonly #caret: HTMLButtonElement;
  readonly #menu: HTMLElement;
  readonly #style: HTMLSelectElement;
  readonly #colour: HTMLInputElement;
  readonly #paint: HTMLButtonElement;
  readonly #note: HTMLElement;
  #last: BorderPresetName = 'bottom';

  constructor(host: BordersHost) {
    this.#host = host;
    this.#mainIcon = h('span', { class: 'tt-bicon' });
    this.#main = h('button', { class: 'tt-tb', title: 'Borders: the last preset on the selection', 'data-testid': 'table-borders' }, this.#mainIcon, h('span', {}, 'Borders'));
    this.#caret = h('button', { class: 'tt-tb caret', title: 'Borders', 'aria-haspopup': 'menu', 'data-testid': 'table-borders-menu' }, '▾');
    this.#style = h('select', { class: 'tt-tbsel', title: 'Line style', 'data-testid': 'table-border-style' }, ...STYLES.map((x) => h('option', { value: x.id }, x.words)));
    // the window's one colour list (palette.ts): the table's colours, the paper's, xcolor's
    this.#colour = h('input', { class: 'tt-colour', list: colourList().id, value: 'black', title: 'Line colour: a colour of xcolor or of the paper (gray!50 mixes)', spellcheck: 'false', 'data-testid': 'table-border-colour' });
    this.#paint = h('button', { class: 'tt-tb', title: 'Border Painter: click an edge of a cell to give it the line style (⌥-click takes it away; Esc stops)', 'aria-pressed': 'false', 'data-testid': 'table-border-painter' });
    this.#paint.append(presetIcon('', 'M3 13l6-6M8 3l5 5-3 3-5-5z', false));
    this.#note = h('div', { class: 'note', hidden: '' });
    this.#menu = h('div', { class: 'tt-menu tt-bmenu', hidden: '', role: 'menu', 'data-testid': 'table-borders-list' });
    for (const p of PRESETS) {
      if (p === null) {
        this.#menu.append(h('div', { class: 'sep' }));
        continue;
      }
      const it = h('div', { class: 'it', role: 'menuitem', 'data-preset': p[0] });
      it.append(presetIcon(p[2], p[3], THICK.has(p[0])), document.createTextNode(p[1]));
      this.#menu.append(it);
    }
    this.#menu.append(this.#note);
    this.element = h('span', { class: 'tt-borders' }, this.#main, this.#caret, this.#style, this.#colour, this.#paint);
    document.body.append(this.#menu);
    this.#setMainIcon();

    this.#main.addEventListener('click', () => this.preset(this.#last));
    this.#caret.addEventListener('click', () => this.#toggleMenu());
    this.#menu.addEventListener('pointerover', (e) => {
      const p = (e.target as HTMLElement).closest('[data-preset]')?.getAttribute('data-preset') as BorderPresetName | null;
      if (p) this.#previewPreset(p);
    });
    this.#menu.addEventListener('pointerleave', () => this.clearPreview());
    this.#menu.addEventListener('click', (e) => {
      const p = (e.target as HTMLElement).closest('[data-preset]')?.getAttribute('data-preset') as BorderPresetName | null;
      if (!p) return;
      this.#menu.hidden = true;
      this.clearPreview();
      this.preset(p);
    });
    document.addEventListener('pointerdown', (e) => {
      if (!this.#menu.hidden && !this.#menu.contains(e.target as Node) && e.target !== this.#caret) {
        this.#menu.hidden = true;
        this.clearPreview();
      }
    });
    this.#paint.addEventListener('click', () => this.setPainter(!this.painter));
    this.#colour.addEventListener('focus', () => fillColours(this.#host.paperPreamble(), this.#host.grid()));
  }

  /** The style chosen: line, width and colour (black: none said). */
  style(): BorderStyle {
    const x = STYLES.find((y) => y.id === this.#style.value)?.style ?? { line: 'single' as const };
    const c = this.#colour.value.trim();
    const colour = c === '' || c === 'black' ? null : COLOUR.test(c) ? c : null;
    return { ...x, colour };
  }

  /** A preset on the selection's ranges: one step. */
  preset(p: BorderPresetName): void {
    this.#last = p;
    this.#setMainIcon();
    const ranges = this.#host.selection();
    const style = this.style();
    if (this.#colour.value.trim() !== '' && this.#colour.value.trim() !== 'black' && !COLOUR.test(this.#colour.value.trim())) {
      this.#host.say(`“${this.#colour.value.trim()}” is not a colour name TeX can take here: black is used.`, 'warning');
    }
    const words = PRESETS.find((x) => x?.[0] === p)?.[1] ?? 'Borders';
    const notes: string[] = [];
    let against = false;
    // several ranges: one after another, each on the table the last left (one step)
    const steps = ranges.map((range) => (g: Grid): EditResult => {
      const out = setBorders(g, range, p as BorderPreset, style, this.#options());
      if (out.ok) {
        notes.push(...(out.notes ?? []));
        against ||= out.againstBooktabs === true;
      }
      return out;
    });
    const ok = this.#host.edit(words, steps.length === 1 ? steps[0]! : this.#host.chain(steps));
    if (ok) this.#after(notes, against);
  }

  #after(notes: readonly string[], against: boolean): void {
    const words = [...notes];
    if (against) words.push('This table uses booktabs’ rules, which are horizontal only: the vertical lines go against its style (Make It Publication Quality takes them out).');
    if (words.length) this.#host.say(words.join(' '), against ? 'warning' : 'info');
  }

  #options(): { booktabs: boolean } {
    const pre = this.#host.paperPreamble();
    return { booktabs: /\\usepackage\s*(?:\[[^\]]*\])?\s*\{[^}]*\bbooktabs\b/.test(pre) };
  }

  setPainter(on: boolean): void {
    this.painter = on;
    this.#paint.setAttribute('aria-pressed', String(on));
    document.body.classList.toggle('tt-painting', on);
    if (!on) this.clearPreview();
    else if (!this.#host.measured()) this.#host.say('The border painter works on the typeset table: show it (Typeset view) once its cells are confirmed by TeX.', 'info');
    this.#host.menuChanged();
  }

  /** The edge nearest a page point (PDF points): the side of the cell under it the point is closest to. */
  edgeAt(p: [number, number], m: Measured, g: Grid): Edge | null {
    const t = m.table;
    if (p[0] < t[0] - 4 || p[0] > t[2] + 4 || p[1] < t[1] - 4 || p[1] > t[3] + 4) return null;
    let row = m.rows.findIndex((b) => p[1] >= b[1] && p[1] <= b[3]);
    let col = m.columns.findIndex((c) => p[0] >= c[0] && p[0] <= c[2]);
    if (row < 0) row = p[1] < t[1] + 1 ? 0 : p[1] > t[3] - 1 ? m.rows.length - 1 : m.rows.findIndex((b) => p[1] < b[1]);
    if (col < 0) col = p[0] < t[0] + 1 ? 0 : p[0] > t[2] - 1 ? m.columns.length - 1 : m.columns.findIndex((c) => p[0] < c[0]);
    if (row < 0 || col < 0) return null;
    const c = cellOf(g, row, col);
    const r = c ? cellRange(c) : { top: row, left: col, bottom: row, right: col };
    const top = m.rows[r.top]![1];
    const bottom = m.rows[r.bottom]![3];
    const left = m.columns[r.left]![0];
    const right = m.columns[r.right]![2];
    const d = [
      { d: Math.abs(p[1] - top), e: { kind: 'h', boundary: r.top, col } as Edge },
      { d: Math.abs(p[1] - bottom), e: { kind: 'h', boundary: r.bottom + 1, col } as Edge },
      { d: Math.abs(p[0] - left), e: { kind: 'v', row, boundary: r.left } as Edge },
      { d: Math.abs(p[0] - right), e: { kind: 'v', row, boundary: r.right + 1 } as Edge },
    ].sort((a, b) => a.d - b.d);
    return d[0]!.e;
  }

  hoverAt(p: [number, number], m: Measured, g: Grid): void {
    const e = this.edgeAt(p, m, g);
    this.clearPreview();
    if (e) this.#drawEdges(m, [e], 'paint');
  }

  /** The painter's click: the edge given the style (⌥: taken away). */
  paintAt(p: [number, number], m: Measured, g: Grid, erase: boolean): void {
    const e = this.edgeAt(p, m, g);
    if (!e) return;
    let notes: string[] = [];
    let against = false;
    const ok = this.#host.edit(erase ? 'Erase Border' : 'Paint Border', (gg) => {
      const out = setEdges(gg, [e], erase ? null : this.style(), this.#options());
      if (out.ok) {
        notes = out.notes ?? [];
        against = out.againstBooktabs === true;
      }
      return out;
    });
    if (ok) this.#after(notes, against);
  }

  clearPreview(): void {
    this.#host.preview.replaceChildren();
  }

  #previewPreset(p: BorderPresetName): void {
    this.clearPreview();
    const g = this.#host.grid();
    const m = this.#host.measured();
    if (!g || !m) return;
    const style = this.style();
    for (const range of this.#host.selection()) {
      for (const grp of presetEdges(g, range, p as BorderPreset, style)) this.#drawEdges(m, grp.edges, grp.style === null ? 'remove' : grp.style.line === 'thick' ? 'thick' : grp.style.line === 'double' ? 'double' : 'single');
    }
  }

  #drawEdges(m: Measured, edges: readonly Edge[], kind: string): void {
    const rows = m.rows;
    const cols = m.columns;
    for (const e of edges) {
      let x1: number, x2: number, y1: number, y2: number;
      if (e.kind === 'h') {
        const c = cols[e.col];
        if (!c) continue;
        const y = e.boundary < rows.length ? rows[e.boundary]![1] : rows[rows.length - 1]![3];
        [x1, x2, y1, y2] = [c[0], c[2], y, y];
      } else {
        const r = rows[e.row];
        if (!r) continue;
        const x = e.boundary < cols.length ? cols[e.boundary]![0] : cols[cols.length - 1]![2];
        [x1, x2, y1, y2] = [x, x, r[1], r[3]];
      }
      this.#host.preview.append(s('line', { x1: String(x1), x2: String(x2), y1: String(y1), y2: String(y2), class: kind }));
    }
  }

  #toggleMenu(): void {
    if (!this.#menu.hidden) {
      this.#menu.hidden = true;
      this.clearPreview();
      return;
    }
    const g = this.#host.grid();
    const booktabs = !!g && /\\(?:toprule|midrule|bottomrule|cmidrule)\b/.test(g.table.text);
    this.#note.hidden = !booktabs;
    this.#note.textContent = booktabs ? 'This table uses booktabs, whose rules are horizontal only. Vertical borders are offered, but they go against its style: Make It Publication Quality takes them out.' : '';
    this.#menu.hidden = false;
    const r = this.#caret.getBoundingClientRect();
    this.#menu.style.left = `${Math.max(8, r.left - 120)}px`;
    this.#menu.style.top = `${r.bottom + 4}px`;
  }

  #setMainIcon(): void {
    const p = PRESETS.find((x) => x?.[0] === this.#last);
    this.#mainIcon.replaceChildren(p ? presetIcon(p[2], p[3], THICK.has(p[0])) : '');
  }

  /** Every edge's line, for the source grid's cell borders; null when the table's rules cannot be read. */
  map(g: Grid): BorderMap | null {
    try {
      return bordersOf(g);
    } catch {
      return null;
    }
  }

  render(): void {
    this.#main.disabled = this.#host.grid() === null;
    this.#caret.disabled = this.#host.grid() === null;
  }
}
