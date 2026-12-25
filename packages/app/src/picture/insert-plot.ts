/**
 * Insert → Plot…'s gallery in the picture window (docs/26 §6): a new picture's window opened by
 * Insert → Plot… starts with a line plot and shows this over the canvas. A kind is chosen; data
 * pasted from a spreadsheet (tab- or comma-separated, a header row or not) are read as they are
 * typed; Insert puts the picture in the source pane (its first edit, as a new picture's empty
 * environment is) and selects its axis, so plot mode is on. More rows than an inline table takes
 * go into `data/<name>.csv`: a new file the window keeps (and typesets) until Apply writes it, so
 * nothing is written for a picture never applied (docs/26 P4, P5).
 */

import { h } from './dom.ts';
import { dataCsv, INLINE_ROWS, PLOT_KINDS, plotPicture, readPasted, type PastedData, type PlotKind } from './plot-templates.ts';

export interface InsertPlotHost {
  /** The picture's text put in the source pane, its axis selected. */
  insert(text: string): void;
  /** `data/<name>.csv` kept for the picture, to be written at Apply (a name no file has); its name as the picture writes it, or why not. */
  newData(name: string, csv: string): Promise<{ ok: true; file: string } | { ok: false; reason: string }>;
  /** The paper's file name, for a data file's default name. */
  paperName(): string;
}

/** The gallery: shown at once; gone after Insert or Cancel. */
export function showInsertPlot(into: HTMLElement, host: InsertPlotHost): HTMLElement {
  let kind: PlotKind = 'line';
  let data: PastedData | null = null;
  const kinds = h('div', { class: 'tp-plot-kinds', role: 'radiogroup', 'aria-label': 'Kind of plot' });
  for (const k of PLOT_KINDS) {
    const b = h('button', { type: 'button', class: `tp-btn${k.kind === kind ? ' on' : ''}`, title: k.title, role: 'radio', 'aria-checked': String(k.kind === kind), 'data-testid': `plot-kind-${k.kind}`, 'data-kind': k.kind }, k.label);
    b.addEventListener('click', () => {
      kind = k.kind;
      for (const x of kinds.querySelectorAll('button')) {
        const on = x.getAttribute('data-kind') === kind;
        x.classList.toggle('on', on);
        x.setAttribute('aria-checked', String(on));
      }
    });
    kinds.append(b);
  }
  const paste = h('textarea', { class: 'tp-plot-paste', rows: '7', spellcheck: 'false', placeholder: 'Paste rows from a spreadsheet here (optional): the first column is x, each column after it a plot', 'data-testid': 'plot-paste' });
  const said = h('p', { class: 'note', 'data-testid': 'plot-paste-said' }, 'Without data: the kind’s example.');
  const nameInput = h('input', { type: 'text', class: 'tp-text', spellcheck: 'false', 'data-testid': 'plot-data-name', value: `${host.paperName()}-data` });
  const nameRow = h('label', { class: 'tp-plot-name', hidden: '' }, 'File: data/', nameInput, '.csv');
  const error = h('p', { class: 'why', hidden: '' });
  const read = (): void => {
    error.hidden = true;
    const t = paste.value;
    if (t.trim() === '') {
      data = null;
      said.textContent = 'Without data: the kind’s example.';
      nameRow.hidden = true;
      return;
    }
    const r = readPasted(t);
    if (!r.ok) {
      data = null;
      said.textContent = r.why;
      nameRow.hidden = true;
      return;
    }
    data = r.data;
    const n = data.rows.length;
    const plots = data.ys.map((i) => data!.words[i]).join(', ');
    said.textContent = `${n} row${n === 1 ? '' : 's'}; x: ${data.words[0]}${data.symbolic ? ' (names)' : ''}; plotted: ${plots}${n > INLINE_ROWS ? `. More than ${INLINE_ROWS} rows: they go into a CSV file, written when the picture is applied.` : '.'}`;
    nameRow.hidden = n <= INLINE_ROWS;
  };
  paste.addEventListener('input', read);
  const insert = h('button', { type: 'button', class: 'tp-btn primary', 'data-testid': 'plot-insert' }, 'Insert');
  const cancel = h('button', { type: 'button', class: 'tp-btn', 'data-testid': 'plot-cancel', title: 'The example line plot stays' }, 'Cancel');
  const box = h(
    'div',
    { class: 'tp-plot-dialog', role: 'dialog', 'aria-label': 'Insert Plot', 'data-testid': 'plot-dialog' },
    h('h3', {}, 'Insert Plot'),
    kinds,
    paste,
    said,
    nameRow,
    error,
    h('div', { class: 'tp-row tp-plot-actions' }, cancel, insert),
  );
  const close = (): void => box.remove();
  cancel.addEventListener('click', close);
  insert.addEventListener('click', () => {
    void (async () => {
      let file: string | null = null;
      if (data && data.rows.length > INLINE_ROWS) {
        const name = nameInput.value.trim().replace(/\.csv$/i, '');
        insert.disabled = true;
        const r = await host.newData(name, dataCsv(data));
        insert.disabled = false;
        if (!r.ok) {
          error.textContent = r.reason;
          error.hidden = false;
          return;
        }
        file = r.file;
      }
      host.insert(plotPicture(kind, data, file));
      close();
    })();
  });
  box.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      close();
    }
  });
  into.append(box);
  queueMicrotask(() => (kinds.querySelector('button') as HTMLButtonElement | null)?.focus());
  return box;
}
