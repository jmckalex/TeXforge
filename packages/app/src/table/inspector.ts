/**
 * The table window's Inspector (docs/25 §5.3): what the selection is, and the settings of its cell,
 * its columns, its rows and the table, each a field or button that calls an edit of
 * packages/tables (one step of Undo each). A setting whose edit has not landed in packages/tables
 * is not shown (no field that does nothing): a row's spacing, the table's placement, font size,
 * `\arraystretch` and `\tabcolsep` come with stage 7.
 *
 * - **Cell**: its address, its source text (a math cell said so: its text a formula), its span
 *   (Merge Cells over a range, Split Cell), its own alignment (`\multicolumn{1}{…}`, or the
 *   column's), its colour (`\cellcolor`), a header's look (turned, bold, small capitals, italic,
 *   a diagonal corner), a note (threeparttable), its borders.
 * - **Column**: its spec entry; alignment (left, centre, right, a paragraph column of a width); its
 *   colour (`>{\columncolor}`); its numbers: aligned on the decimal marker as siunitx's `S` or
 *   dcolumn's `D` (the document's package suggested), back to text, rounded to a number of places.
 * - **Row**: its section (head, body, foot), why it is shown and not edited; its colour
 *   (`\rowcolor`); its top and bottom borders.
 * - **Table**: its environment and size; the caption (its text, above or below, taken away) and the
 *   label (changed here, or renamed with its uses through the project's Rename); stripes
 *   (`\rowcolors`); a longtable's repeated head, continued foot and continued caption; the notes
 *   (threeparttable); booktabs or not (Make It Publication Quality); its computed rows (a total, a
 *   mean …: `recognizeComputed`), marked, with Update.
 */

import type { CellRange, CellRef, ColumnAlignment, ColumnMeasure, FoundTable, LayoutResult, PaperMetrics, Spacing, Unit, ColumnNumbers, ColumnType, ComputedColumn, ComputedRow, EditResult, Grid, HeaderStyle, NumbersEdit, NumbersResult, Place } from '@texforge/tables';
import {
  addNote,
  captionOf,
  cellAlignmentOf,
  cellColourOf,
  cellMath,
  cellText,
  columnColourOf,
  columnInfo,
  formatLength,
  parseLength,
  diagonalOf,
  headerCells,
  labelKeyProblem,
  labelRename,
  LONG_TABLES,
  longtableParts,
  mergeRange,
  moveCaption,
  NOTE_TABLES,
  notesOf,
  publicationStyle,
  removeCaption,
  removeDiagonal,
  removeFoot,
  removeNote,
  removeRepeatedHead,
  removeStripes,
  renumberNotes,
  rotateCells,
  rowColourOf,
  setCaption,
  setCellAlignments,
  setCellColour,
  setColumnColour,
  setColumnWidth,
  setSpacing,
  setXShares,
  setContinuedCaption,
  setContinuedFoot,
  setDiagonal,
  setLabel,
  setNoteText,
  setRepeatedHead,
  setRowColour,
  setStripes,
  spanText,
  splitMerged,
  stripesOf,
  styleCells,
  unrotateCells,
  unstyleCells,
  xShares,
} from '@texforge/tables';

import { h } from '../picture/dom.ts';
import type { BordersControl } from './borders-ui.ts';
import { cellOf, cellsIn, columnName, lookOf, type Table } from './model.ts';
import { colourList, colourOf, colourText, fillColours } from './palette.ts';

export interface InspectorHost {
  grid(): Grid | null;
  table(): Table | null;
  selection(): { active: { row: number; col: number }; ranges: readonly CellRange[] };
  edit(what: string, make: (g: Grid) => EditResult | NumbersEdit | NumbersResult): boolean;
  /** An edit of the whole working copy (the float round the table: caption, notes, stripes); its replacements are of `p.text`. */
  editPlace(what: string, make: (p: Place) => EditResult): boolean;
  /** The table and the text round it (packages/tables around.ts), or null. */
  place(): Place | null;
  /** The document's column types (`\newcolumntype`), for the edits that write a spec. */
  types(): ReadonlyMap<string, ColumnType>;
  say(text: string, tone: 'info' | 'warning' | 'error'): void;
  paperPreamble(): string;
  analyze(g: Grid, col: number): ColumnNumbers;
  convert(g: Grid, col: number, to: 'S' | 'D' | 'text'): NumbersEdit;
  round(g: Grid, col: number, places: number): NumbersResult;
  suggest(): { package: 'siunitx' | 'dcolumn'; why: string };
  computed(g: Grid): { rows: ComputedRow[]; columns: ComputedColumn[] };
  updateComputed(g: Grid, found: { rows: readonly ComputedRow[]; columns: readonly ComputedColumn[] }): EditResult;
  align(col: number, a: ColumnAlignment): void;
  setText(row: number, col: number, text: string): void;
  /** A label and its uses renamed through the project's Rename (the main window asks there). */
  renameLabel(key: string, to: string): void;
  /** An edit round the table (stage 7's `LayoutResult`: replacements of the whole working copy). */
  editLayout(what: string, make: (text: string, found: FoundTable, g: Grid) => LayoutResult): boolean;
  /** What stage 7's width edits are given: measured widths when the table is confirmed, the paper's metrics, the unit. */
  layoutOptions(g: Grid): { measures?: ColumnMeasure[]; metrics: PaperMetrics; unit: Unit };
  /** The table's \arraystretch and \tabcolsep (spacing.ts), or null. */
  spacing(): Spacing | null;
  /** The working copy. */
  doc(): string;
  borders: BordersControl;
}

type Tab = 'cell' | 'column' | 'row' | 'table';

const STYLES: ReadonlyArray<[HeaderStyle, string]> = [
  ['bold', 'Bold'],
  ['smallcaps', 'Small Caps'],
  ['italic', 'Italic'],
];

export class Inspector {
  readonly element: HTMLElement;
  readonly #host: InspectorHost;
  readonly #body: HTMLElement;
  #tab: Tab = 'cell';
  #key = '';

  constructor(host: InspectorHost) {
    this.#host = host;
    const tabs = h('div', { class: 'tt-tabs', role: 'tablist' });
    for (const [t, words] of [['cell', 'Cell'], ['column', 'Column'], ['row', 'Row'], ['table', 'Table']] as const) {
      const b = h('button', { role: 'tab', 'data-tab': t, 'data-testid': `table-tab-${t}`, 'aria-pressed': String(t === this.#tab) }, words);
      b.addEventListener('click', () => this.show(t));
      tabs.append(b);
    }
    this.#body = h('div', { class: 'tt-insp', 'data-testid': 'table-inspector-body' });
    this.element = h('div', { class: 'tt-inspector' }, tabs, this.#body);
  }

  /** A tab shown. */
  show(t: Tab): void {
    // a field of the tab shown before is left (drawn again, its text not committed)
    const a = document.activeElement;
    if (a instanceof HTMLElement && this.#body.contains(a)) a.blur();
    this.#tab = t;
    for (const x of this.element.querySelectorAll('.tt-tabs button')) x.setAttribute('aria-pressed', String(x.getAttribute('data-tab') === t));
    this.#key = '';
    this.render();
  }

  render(): void {
    const g = this.#host.grid();
    const sel = this.#host.selection();
    // drawn again only when what it shows changed (a field being typed in keeps its focus)
    const key = JSON.stringify([this.#tab, g?.table.text ?? null, this.#host.place()?.text.length ?? 0, sel]);
    if (key === this.#key) return;
    const active = document.activeElement;
    if (this.#body.contains(active) && (active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement)) return;
    this.#key = key;
    this.#body.replaceChildren();
    if (!g) {
      this.#body.append(h('div', { class: 'note' }, 'The table cannot be read: see the source.'));
      return;
    }
    if (this.#tab === 'cell') this.#cell(g, sel);
    else if (this.#tab === 'column') this.#column(g, sel);
    else if (this.#tab === 'row') this.#row(g, sel);
    else this.#table(g);
  }

  // ---------------------------------------------------------------- parts

  #kv(label: string, ...field: Array<Node | string>): HTMLElement {
    return h('div', { class: 'kv' }, h('label', {}, label), ...field);
  }

  #button(words: string, run: () => void, title = '', testid = '', pressed?: boolean): HTMLButtonElement {
    const b = h('button', { class: 'tt-btn small', ...(title ? { title } : {}), ...(testid ? { 'data-testid': testid } : {}), ...(pressed !== undefined ? { 'aria-pressed': String(pressed) } : {}) }, words);
    b.addEventListener('click', run);
    return b;
  }

  /** A text field that commits on Return (and, unless `enterOnly`, when it loses the focus changed). */
  #field(value: string, commit: (v: string) => void, o: { placeholder?: string; testid?: string; mono?: boolean; size?: number; list?: string; enterOnly?: boolean } = {}): HTMLInputElement {
    const f = h('input', {
      class: `${o.mono ? 'mono ' : ''}tt-ifield`,
      spellcheck: 'false',
      ...(o.placeholder ? { placeholder: o.placeholder } : {}),
      ...(o.testid ? { 'data-testid': o.testid } : {}),
      ...(o.size ? { size: String(o.size) } : {}),
      ...(o.list ? { list: o.list } : {}),
    });
    f.value = value;
    let last = value;
    const go = (): void => {
      if (f.value === last) return;
      last = f.value;
      commit(f.value);
    };
    f.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        go();
      } else if (e.key === 'Escape') {
        f.value = last;
        f.blur();
      }
    });
    if (!o.enterOnly) f.addEventListener('change', go);
    return f;
  }

  /** A colour field (the window's colour list) with its Clear; `set` takes a colour, or null to take it away. */
  #colour(now: string, set: (c: string | { model: string; spec: string } | null) => void, testid: string): HTMLElement {
    const f = this.#field(now, (v) => {
      if (v.trim() === '') {
        set(null);
        return;
      }
      const c = colourOf(v);
      if (c === null) {
        this.#host.say(`“${v.trim()}” is not a colour xcolor reads: a name (gray, a \\definecolor of the paper’s), a mix (gray!20) or [HTML]{D9E7F5}.`, 'warning');
        return;
      }
      set(c);
    }, { placeholder: 'none', testid, mono: true, size: 12, list: colourList().id });
    f.addEventListener('focus', () => fillColours(this.#host.paperPreamble(), this.#host.grid()));
    return h('span', { class: 'btns' }, f, now ? this.#button('None', () => set(null), 'Take the colour away') : '');
  }

  #rows(sel: ReturnType<InspectorHost['selection']>): number[] {
    const s = new Set<number>();
    for (const r of sel.ranges) for (let k = r.top; k <= r.bottom; k++) s.add(k);
    return [...s].sort((a, b) => a - b);
  }

  #cols(sel: ReturnType<InspectorHost['selection']>): number[] {
    const s = new Set<number>();
    for (const r of sel.ranges) for (let k = r.left; k <= r.right; k++) s.add(k);
    return [...s].sort((a, b) => a - b);
  }

  // ---------------------------------------------------------------- the cell

  #cell(g: Grid, sel: ReturnType<InspectorHost['selection']>): void {
    const { row, col } = sel.active;
    const c = cellOf(g, row, col);
    const r = sel.ranges[sel.ranges.length - 1]!;
    const n = (r.bottom - r.top + 1) * (r.right - r.left + 1);
    this.#body.append(h('div', { class: 'head' }, `${columnName(col)}${row + 1}`, n > 1 ? h('span', { class: 'tt-muted' }, ` in ${columnName(r.left)}${r.top + 1}:${columnName(r.right)}${r.bottom + 1}, ${r.bottom - r.top + 1} × ${r.right - r.left + 1}`) : ''));
    const shown = g.rows[row]?.shown;
    if (shown) {
      this.#body.append(h('div', { class: 'note' }, `This row is shown, not edited here: ${shown}.`));
      return;
    }
    const types = this.#host.types();
    const at = c ? { row: c.row, col: c.col } : { row, col };
    const text = h('textarea', { class: 'mono', rows: '3', spellcheck: 'false', 'data-testid': 'table-inspector-text' });
    text.value = c ? (cellText(g, c.row, c.col) ?? '') : '';
    const original = text.value;
    const commit = (): void => {
      if (text.value !== original) this.#host.setText(at.row, at.col, text.value);
    };
    text.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        commit();
      }
    });
    text.addEventListener('change', commit);
    this.#body.append(this.#kv('Text', text));
    let math: ReturnType<typeof cellMath> = null;
    try {
      math = c ? cellMath(g, c.row, c.col, types) : null;
    } catch {
      math = null;
    }
    if (math?.context === 'math') this.#body.append(h('div', { class: 'note' }, 'A math cell: its column (or the table) sets its text as a formula, without $…$.'));
    // the span
    const refs = cellsIn(g, sel.ranges);
    if (c && (c.colSpan > 1 || c.rowSpan > 1)) {
      const what = [c.colSpan > 1 ? `${c.colSpan} columns (\\multicolumn)` : '', c.rowSpan > 1 ? `${c.rowSpan} rows (\\multirow)` : ''].filter(Boolean).join(' and ');
      this.#body.append(this.#kv('Merged', h('span', {}, `across ${what}`)), h('div', { class: 'btns' }, this.#button('Split Cell', () => this.#host.edit('Split Cell', (gg) => splitMerged(gg, at.row, at.col)), 'The merged cell back into its cells, its text in the first', 'table-inspector-split')));
    } else if (n > 1) {
      this.#body.append(
        h(
          'div',
          { class: 'btns' },
          this.#button('Merge Cells', () => this.#host.edit('Merge Cells', (gg) => mergeRange(gg, r, { types })), 'One cell over the range: \\multicolumn across, \\multirow down, both for a block', 'table-inspector-merge'),
          r.bottom > r.top ? this.#button('Merge, Text at the Bottom', () => this.#host.edit('Merge Cells', (gg) => mergeRange(gg, r, { types, anchor: 'bottom' })), 'The text in the last row (\\multirow{-n}): colortbl paints each row over the one above, so a coloured table keeps it') : '',
        ),
      );
    }
    // its own alignment
    let own: ReturnType<typeof cellAlignmentOf> | null = null;
    try {
      own = c ? cellAlignmentOf(g, c.row, c.col) : null;
    } catch {
      own = null;
    }
    const alignCells = (a: 'l' | 'c' | 'r' | null): void => {
      this.#host.edit(a === null ? 'Column’s Alignment' : 'Align Cell', (gg) => setCellAlignments(gg, refs, a, { types }));
    };
    const ownA = own?.own ? own.align : null;
    this.#body.append(
      this.#kv(
        'Align',
        h(
          'span',
          { class: 'btns' },
          this.#button('Left', () => alignCells('l'), 'This cell left, its column as it is (\\multicolumn{1}{l}{…})', 'table-inspector-cell-left', ownA === 'l'),
          this.#button('Centre', () => alignCells('c'), 'This cell centred (\\multicolumn{1}{c}{…})', 'table-inspector-cell-centre', ownA === 'c'),
          this.#button('Right', () => alignCells('r'), 'This cell right (\\multicolumn{1}{r}{…})', 'table-inspector-cell-right', ownA === 'r'),
          this.#button('Column’s', () => alignCells(null), 'As its column aligns', 'table-inspector-cell-column', own !== null && !own.own),
        ),
      ),
    );
    // colour
    let colour = '';
    try {
      colour = c ? colourText(cellColourOf(g, c.row, c.col)?.colour) : '';
    } catch {
      colour = '';
    }
    this.#body.append(this.#kv('Colour', this.#colour(colour, (cc) => this.#host.edit(cc ? 'Cell Colour' : 'No Cell Colour', (gg) => setCellColour(gg, refs, cc)), 'table-inspector-cell-colour')));
    // a header's look
    this.#header(g, c, refs, types);
    // a note
    const p = this.#host.place();
    if (c && p && NOTE_TABLES.has(g.table.env)) {
      const note = this.#field('', (v) => {
        if (v.trim()) this.#host.editPlace('Add Note', (pp) => addNote(pp, c.row, c.col, v.trim()));
      }, { placeholder: 'a note under the table', testid: 'table-inspector-note', enterOnly: true });
      this.#body.append(this.#kv('Note', note, h('span', { class: 'tt-muted' }, 'Return: a marker here, the note under the table (threeparttable)')));
    }
    this.#body.append(
      h('hr'),
      this.#kv('Borders', h('span', { class: 'btns' }, this.#button('Outside', () => this.#host.borders.preset('outside')), this.#button('All', () => this.#host.borders.preset('all')), this.#button('None', () => this.#host.borders.preset('none')))),
    );
  }

  /** A header cell's look: turned, a font, a diagonal corner (packages/tables headers.ts). */
  #header(g: Grid, c: ReturnType<typeof cellOf>, refs: readonly CellRef[], types: ReadonlyMap<string, ColumnType>): void {
    if (!c) return;
    const s = g.table.text;
    const { turned, style } = lookOf(g, c.row, c.col);
    const diagonal = diagonalOf(s, c.text.from, c.text.to);
    const pre = this.#host.paperPreamble();
    this.#body.append(h('hr'), h('div', { class: 'sub' }, 'Header'));
    this.#body.append(
      this.#kv(
        'Look',
        h(
          'span',
          { class: 'btns' },
          ...STYLES.map(([st, words]) =>
            this.#button(words, () => (style === st ? this.#host.edit(`No ${words}`, (gg) => unstyleCells(gg, refs, st, { types })) : this.#host.edit(words, (gg) => styleCells(gg, refs, st, { types }))), style === st ? `Take ${words.toLowerCase()} away` : `${words}: the cells’ text`, `table-inspector-style-${st}`, style === st),
          ),
          this.#button(turned ? 'Upright' : 'Turn', () => (turned ? this.#host.edit('Upright', (gg) => unrotateCells(gg, refs, { types })) : this.#host.edit('Turn', (gg) => rotateCells(gg, refs, { types, preamble: pre }))), turned ? 'The text upright again' : 'The text turned to run upwards (\\rotatebox, or makecell’s \\rothead where the paper uses it)', 'table-inspector-turn', turned),
        ),
      ),
    );
    const all = this.#button('Whole Header Row', () => {
      const hc = headerCells(g);
      if (hc.length === 0) this.#host.say('The table has no header row to find (no rule under it, no row of names over numbers).', 'info');
      else this.#host.edit('Bold Header', (gg) => styleCells(gg, hc, 'bold', { types }));
    }, 'The header’s cells bold (the rows above the rule under the header)');
    this.#body.append(h('div', { class: 'btns' }, all));
    if (refs.length === 1) {
      const below = this.#field(diagonal?.below ?? '', () => undefined, { placeholder: 'row name', size: 10 });
      const above = this.#field(diagonal?.above ?? '', () => undefined, { placeholder: 'column name', size: 10 });
      const set = (): void => {
        if (!below.value.trim() && !above.value.trim()) return;
        this.#host.edit('Diagonal Corner', (gg) => setDiagonal(gg, c.row, c.col, below.value.trim(), above.value.trim(), { types, preamble: pre }));
      };
      for (const f of [below, above]) f.addEventListener('keydown', (e) => e.key === 'Enter' && set());
      this.#body.append(
        this.#kv('Corner', below, above),
        h('div', { class: 'btns' }, this.#button('Set Corner', set, 'A diagonal line across the cell, the row name below it and the column name above (diagbox)', 'table-inspector-diagonal'), diagonal ? this.#button('No Corner', () => this.#host.edit('No Diagonal Corner', (gg) => removeDiagonal(gg, c.row, c.col))) : ''),
      );
    }
  }

  // ---------------------------------------------------------------- the column

  #column(g: Grid, sel: ReturnType<InspectorHost['selection']>): void {
    const col = sel.active.col;
    const spec = g.table.columns[col];
    this.#body.append(h('div', { class: 'head' }, `Column ${columnName(col)}`, spec ? h('code', { class: 'tt-spec' }, ` ${g.table.text.slice(spec.entry.span.from, spec.entry.span.to)}`) : ''));
    if (g.uncounted || !spec) {
      this.#body.append(h('div', { class: 'note' }, 'The column spec cannot be counted (a macro in it): its columns are edited in the source.'));
      return;
    }
    const each = this.#cols(sel);
    const alignAll = (a: ColumnAlignment): void => {
      for (const k of each) this.#host.align(k, a);
    };
    this.#body.append(this.#kv('Alignment', h('span', { class: 'btns' }, this.#button('Left', () => alignAll('l'), 'l, or a ragged-right paragraph column'), this.#button('Centre', () => alignAll('c'), 'c, or a centred paragraph column'), this.#button('Right', () => alignAll('r'), 'r, or a ragged-left paragraph column'))));
    this.#width(g, col);
    let colour = '';
    try {
      colour = colourText(columnColourOf(g, col));
    } catch {
      colour = '';
    }
    this.#body.append(this.#kv('Colour', this.#colour(colour, (cc) => this.#host.edit(cc ? 'Column Colour' : 'No Column Colour', (gg) => setColumnColour(gg, each, cc)), 'table-inspector-column-colour')));
    // numbers
    let a: ColumnNumbers;
    try {
      a = this.#host.analyze(g, col);
    } catch {
      return;
    }
    this.#body.append(h('hr'));
    if (a.kind.kind === 'S' || a.kind.kind === 'D') {
      this.#body.append(
        this.#kv('Numbers', h('span', {}, a.kind.kind === 'S' ? 'aligned by siunitx (S)' : 'aligned by dcolumn (D)')),
        h('div', { class: 'btns' }, this.#button('As Text', () => this.#host.edit('Numbers as Text', (gg) => this.#host.convert(gg, col, 'text')), 'Back to an ordinary column, the numbers as written')),
      );
    } else if (a.numeric) {
      const s = this.#host.suggest();
      this.#body.append(
        this.#kv('Numbers', h('span', {}, `${a.numbers} in the body`)),
        h('div', { class: 'note' }, `Align them on the decimal marker: ${s.package === 'siunitx' ? 'siunitx’s S column' : 'dcolumn’s D column'} (${s.why}).`),
        h(
          'div',
          { class: 'btns' },
          this.#button('S (siunitx)', () => this.#host.edit('Align on the Decimal Marker', (gg) => this.#host.convert(gg, col, 'S')), 'An S column with the table-format the numbers need', 'table-inspector-to-s'),
          this.#button('D (dcolumn)', () => this.#host.edit('Align on the Decimal Marker', (gg) => this.#host.convert(gg, col, 'D')), 'A D column with the places the numbers need'),
        ),
      );
    } else {
      this.#body.append(this.#kv('Numbers', h('span', { class: 'tt-muted' }, a.numbers > 0 ? `${a.numbers} numbers among text` : 'none')));
    }
    if (a.numbers > 0) {
      const places = h('input', { type: 'number', min: '0', max: '8', value: '2', class: 'tt-num', 'data-testid': 'table-inspector-places' });
      this.#body.append(this.#kv('Round to', places, h('span', {}, 'places'), this.#button('Round', () => this.#host.edit('Round', (gg) => this.#host.round(gg, col, Math.max(0, Math.min(8, Number(places.value) || 0)))), '', 'table-inspector-round')));
    }
  }

  /** A column's width (stage 7 widths.ts): typed, or taken away; an X column's share of the X columns' width. */
  #width(g: Grid, col: number): void {
    let info: ReturnType<typeof columnInfo> = null;
    try {
      info = columnInfo(g.table, col);
    } catch {
      info = null;
    }
    if (!info) return;
    const o = this.#host.layoutOptions(g);
    const what = { simple: 'its cells’ width', para: 'a paragraph column', X: 'an X column: a share of the line', tabulary: 'tabulary’s, sized by its text', fixed: 'a fixed width (array’s w)', Q: 'tabularray’s Q', other: '' }[info.kind];
    const measure = o.measures?.find((m) => m.col === col);
    const now = measure ? formatLength(measure.paragraph ?? measure.content, o.unit, o.metrics) : null;
    const field = this.#field(info.width ?? '', (v) => {
      const w = v.trim();
      if (w === '') {
        if (info.width) this.#host.edit('No Column Width', (gg) => setColumnWidth(gg, col, null));
        return;
      }
      if (parseLength(w, o.metrics) === null) {
        this.#host.say(`Width: “${w}” is not a length TeX reads (3cm, 25mm, 0.3\\linewidth).`, 'warning');
        return;
      }
      this.#host.edit('Column Width', (gg) => setColumnWidth(gg, col, w));
    }, { placeholder: now ? `${now} as typeset` : '3cm', testid: 'table-inspector-width', mono: true, size: 12 });
    this.#body.append(this.#kv('Width', field, h('span', { class: 'tt-muted' }, `${what ? `${what}; ` : ''}Return sets it, empty takes it away. Or drag the column’s edge above the table.`)));
    if (info.kind === 'X') {
      let xs: ReturnType<typeof xShares> = [];
      try {
        xs = xShares(g);
      } catch {
        xs = [];
      }
      if (xs.length > 1) {
        const share = this.#field(String(info.share), (v) => {
          const n = Number(v.trim());
          if (!(n > 0)) {
            this.#host.say('Share: a number above 0 (1 is an equal share).', 'warning');
            return;
          }
          this.#host.edit('X Column Share', (gg) => setXShares(gg, xs.map((x) => (x.col === col ? n : x.share))));
        }, { testid: 'table-inspector-share', mono: true, size: 6 });
        this.#body.append(this.#kv('Share', share, h('span', { class: 'tt-muted' }, `of ${xs.length} X columns (\\hsize factors summing to ${xs.length})`)));
      }
    }
  }

  // ---------------------------------------------------------------- the row

  #row(g: Grid, sel: ReturnType<InspectorHost['selection']>): void {
    const row = sel.active.row;
    const gr = g.rows[row];
    if (!gr) return;
    const section = { body: 'body', firsthead: 'first head (longtable)', head: 'head (repeated on each page)', foot: 'foot (on each page)', lastfoot: 'last foot (longtable)', kill: '\\kill row (widths only)' }[gr.section];
    this.#body.append(h('div', { class: 'head' }, `Row ${row + 1}`, h('span', { class: 'tt-muted' }, ` ${section}`)));
    if (gr.shown) {
      this.#body.append(h('div', { class: 'note' }, `Shown, not edited: ${gr.shown}.`));
      return;
    }
    const rows = this.#rows(sel);
    let colour = '';
    try {
      colour = colourText(rowColourOf(g, row)?.colour);
    } catch {
      colour = '';
    }
    this.#body.append(
      this.#kv('Colour', this.#colour(colour, (cc) => this.#host.edit(cc ? 'Row Colour' : 'No Row Colour', (gg) => setRowColour(gg, rows, cc)), 'table-inspector-row-colour')),
      this.#kv('Borders', h('span', { class: 'btns' }, this.#button('Top', () => this.#host.borders.preset('top')), this.#button('Bottom', () => this.#host.borders.preset('bottom')), this.#button('Double Bottom', () => this.#host.borders.preset('double-bottom')), this.#button('None', () => this.#host.borders.preset('none')))),
    );
  }

  // ---------------------------------------------------------------- the table

  #table(g: Grid): void {
    const env = g.table.env || '(no environment)';
    this.#body.append(h('div', { class: 'head' }, h('code', {}, env), h('span', { class: 'tt-muted' }, ` ${g.rows.length} rows, ${g.columns} columns`)));
    const p = this.#host.place();
    if (p) this.#caption(p);
    if (p) this.#stripes(p);
    this.#spacing(g);
    if (LONG_TABLES.has(g.table.env)) this.#longtable(g);
    if (p && NOTE_TABLES.has(g.table.env)) this.#notes(p);
    this.#body.append(h('hr'));
    const booktabs = /\\(?:toprule|midrule|bottomrule|cmidrule)\b/.test(g.table.text);
    this.#body.append(this.#kv('Rules', h('span', {}, booktabs ? 'booktabs’ (\\toprule, \\midrule, \\bottomrule)' : 'LaTeX’s (\\hline, |)')));
    if (!booktabs) this.#body.append(h('div', { class: 'btns' }, this.#button('Make It Publication Quality', () => this.#host.edit('Make It Publication Quality', (gg) => publicationStyle(gg)), 'booktabs’ rules for \\hline and \\cline, no vertical rules', 'table-inspector-publication')));
    let found: { rows: ComputedRow[]; columns: ComputedColumn[] } | null = null;
    try {
      found = this.#host.computed(g);
    } catch {
      found = null;
    }
    if (found && (found.rows.length > 0 || found.columns.length > 0)) {
      this.#body.append(h('hr'), h('div', { class: 'sub' }, 'Computed'));
      for (const r of found.rows) this.#body.append(h('div', { class: 'note' }, `Row ${r.row + 1}: ${r.label} (${r.statistic})`));
      for (const c of found.columns) this.#body.append(h('div', { class: 'note' }, `Column ${columnName(c.col)}: ${c.label} (${c.statistic})`));
      this.#body.append(h('div', { class: 'btns' }, this.#button('Update', () => this.#host.edit('Update Computed Cells', (gg) => this.#host.updateComputed(gg, this.#host.computed(gg))), 'Compute the totals, means and the like again from the cells above them', 'table-inspector-update')));
    }
  }

  /** The caption and the label (packages/tables caption.ts). */
  #caption(p: Place): void {
    let info: ReturnType<typeof captionOf>;
    try {
      info = captionOf(p);
    } catch {
      return;
    }
    this.#body.append(h('hr'), h('div', { class: 'sub' }, 'Caption'));
    if (info.kind === 'none') {
      this.#body.append(h('div', { class: 'note' }, 'The table is in no float, so it has no caption here: put it in a table environment in the paper to give it one.'));
      return;
    }
    const text = info.caption ? spanText(p.text, info.caption.text) : '';
    this.#body.append(
      this.#kv('Text', this.#field(text, (v) => (v.trim() ? this.#host.editPlace(info.caption ? 'Caption' : 'Add Caption', (pp) => setCaption(pp, v.trim())) : undefined), { placeholder: 'a caption', testid: 'table-inspector-caption' })),
    );
    if (info.caption) {
      const side = info.position;
      this.#body.append(
        h(
          'div',
          { class: 'btns' },
          this.#button('Above', () => this.#host.editPlace('Caption Above', (pp) => moveCaption(pp, 'above')), 'The caption above the table, as most journals want it', 'table-inspector-caption-above', side === 'above'),
          this.#button('Below', () => this.#host.editPlace('Caption Below', (pp) => moveCaption(pp, 'below')), 'The caption below the table', 'table-inspector-caption-below', side === 'below'),
          this.#button('No Caption', () => this.#host.editPlace('No Caption', (pp) => removeCaption(pp))),
        ),
      );
    }
    const key = info.label?.key ?? '';
    const label = this.#field(key, (v) => {
      const to = v.trim();
      if (to === '' && key) {
        this.#host.editPlace('No Label', (pp) => setLabel(pp, null));
        return;
      }
      const why = labelKeyProblem(to);
      if (why) {
        this.#host.say(`Label: ${why}.`, 'warning');
        return;
      }
      this.#host.editPlace(key ? 'Label' : 'Add Label', (pp) => setLabel(pp, to));
    }, { placeholder: 'tab:name', testid: 'table-inspector-label', mono: true, size: 16, enterOnly: true });
    this.#body.append(this.#kv('Label', label));
    if (key) {
      const rename = this.#button('Rename Everywhere…', () => {
        const to = label.value.trim();
        if (to === key) {
          this.#host.say('Rename Everywhere: type the new key in the field, then choose it again.', 'info');
          return;
        }
        const r = labelRename(p, to);
        if ('why' in r) this.#host.say(`Rename Everywhere: ${r.why}.`, 'warning');
        else this.#host.renameLabel(r.key, r.to);
      }, 'The label and every \\ref to it in the project renamed, through the main window’s Rename (it lists them first)', 'table-inspector-label-rename');
      this.#body.append(h('div', { class: 'btns' }, rename, h('span', { class: 'tt-muted' }, 'Return changes this table’s label only')));
    }
  }

  /** \arraystretch and \tabcolsep round the table (stage 7 spacing.ts; tblr's stretch and colsep keys). */
  #spacing(g: Grid): void {
    const sp = this.#host.spacing();
    if (!sp) return;
    const stretchNow = sp.tblr ? sp.tblr.stretch : (sp.arraystretch?.value ?? null);
    const colsepNow = sp.tblr ? sp.tblr.colsep : (sp.tabcolsep?.value ?? null);
    const set = (what: string, key: 'arraystretch' | 'tabcolsep', v: string): void => {
      const value = v.trim() === '' ? null : v.trim();
      if (key === 'arraystretch' && value !== null && !/^\d*\.?\d+$/.test(value)) {
        this.#host.say('Row spacing: a factor such as 1.2 (1 is LaTeX’s own).', 'warning');
        return;
      }
      if (key === 'tabcolsep' && value !== null && parseLength(value) === null) {
        this.#host.say('Column padding: a length such as 4pt (6pt is LaTeX’s own).', 'warning');
        return;
      }
      this.#host.editLayout(value === null ? `No ${what}` : what, (d, f) => setSpacing(d, f, { [key]: value }));
    };
    this.#body.append(
      h('hr'),
      this.#kv('Row spacing', this.#field(stretchNow ?? '', (v) => set('Row Spacing', 'arraystretch', v), { placeholder: '1', testid: 'table-inspector-arraystretch', mono: true, size: 6 }), h('span', { class: 'tt-muted' }, g.tblr ? 'the stretch key' : '\\arraystretch, kept inside the table’s group')),
      this.#kv('Padding', this.#field(colsepNow ?? '', (v) => set('Column Padding', 'tabcolsep', v), { placeholder: '6pt', testid: 'table-inspector-tabcolsep', mono: true, size: 6 }), h('span', { class: 'tt-muted' }, g.tblr ? 'the colsep key' : '\\tabcolsep, each side of a column')),
    );
  }

  /** Stripes (`\rowcolors`, packages/tables colours.ts). */
  #stripes(p: Place): void {
    let st: ReturnType<typeof stripesOf> = null;
    try {
      st = stripesOf(p);
    } catch {
      st = null;
    }
    this.#body.append(h('hr'));
    const shade = st ? (st.odd || st.even) : 'gray!10';
    this.#body.append(
      this.#kv(
        'Stripes',
        this.#colour(st ? shade : '', (cc) => (cc ? this.#host.editPlace('Stripes', (pp) => setStripes(pp, { colour: colourText(cc) })) : this.#host.editPlace('No Stripes', (pp) => removeStripes(pp))), 'table-inspector-stripes'),
      ),
    );
    if (!st) this.#body.append(h('div', { class: 'btns' }, this.#button('Stripe the Body', () => this.#host.editPlace('Stripes', (pp) => setStripes(pp)), 'Every other body row shaded (\\rowcolors, xcolor with its table option)', 'table-inspector-stripes-on')));
  }

  /** A longtable's head, foot and continued caption (packages/tables longtable.ts). */
  #longtable(g: Grid): void {
    let parts: ReturnType<typeof longtableParts>;
    try {
      parts = longtableParts(g);
    } catch {
      return;
    }
    const head = parts.markers.some((m) => m.kind === 'endhead');
    const foot = parts.markers.some((m) => m.kind === 'endfoot');
    this.#body.append(h('hr'), h('div', { class: 'sub' }, 'Pages'));
    this.#body.append(
      h(
        'div',
        { class: 'btns' },
        head ? this.#button('Head on First Page Only', () => this.#host.edit('Head on the First Page Only', (gg) => removeRepeatedHead(gg)), 'The header rows on the first page only (no \\endhead)', 'table-inspector-head-off') : this.#button('Repeat the Head', () => this.#host.edit('Repeat the Head', (gg) => setRepeatedHead(gg)), 'The header rows at the top of every page, after “(continued)” (\\endfirsthead, \\endhead)', 'table-inspector-head-on'),
        foot ? this.#button('No Foot', () => this.#host.edit('No Foot', (gg) => removeFoot(gg)), 'No line at the foot of the pages') : this.#button('Continued Foot', () => this.#host.edit('Continued Foot', (gg) => setContinuedFoot(gg)), '“continued on the next page” at the foot of every page but the last (\\endfoot, \\endlastfoot)', 'table-inspector-foot-on'),
      ),
    );
    if (parts.captions.length > 0) {
      const cont = this.#field('', (v) => this.#host.edit('Continued Caption', (gg) => setContinuedCaption(gg, v.trim() || null)), { placeholder: '(continued)', size: 14 });
      this.#body.append(this.#kv('Continued', cont, h('span', { class: 'tt-muted' }, 'the caption on later pages')));
    }
  }

  /** The table's notes (threeparttable; packages/tables notes.ts). */
  #notes(p: Place): void {
    let notes: ReturnType<typeof notesOf>;
    try {
      notes = notesOf(p);
    } catch {
      return;
    }
    if (notes.notes.length === 0) return;
    this.#body.append(h('hr'), h('div', { class: 'sub' }, 'Notes'));
    for (const n of notes.notes) {
      const f = this.#field(spanText(p.text, n.text), (v) => this.#host.editPlace('Note', (pp) => setNoteText(pp, n.label, v)), { size: 18 });
      this.#body.append(this.#kv(n.label, f, this.#button('×', () => this.#host.editPlace('Remove Note', (pp) => removeNote(pp, n.label)), `Remove note ${n.label} and its markers`)));
    }
    if (notes.style !== 'other') this.#body.append(h('div', { class: 'btns' }, this.#button('Renumber', () => this.#host.editPlace('Renumber Notes', (pp) => renumberNotes(pp)), 'The notes lettered (or numbered) again in the order their markers are read')));
  }
}
