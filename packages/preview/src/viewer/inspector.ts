/**
 * The session inspector: a panel, hidden until asked for (the toolbar's ⓘ), listing the pages the
 * viewer holds (epoch, staleness, size, bytes, source versions) and the session's messages. For
 * developers; it is also what the shell's smoke test reads (`preview-page`, `preview-log-entry`),
 * in the same words as the placeholder it replaced.
 *
 * Open, it is kept up to date message by message. Hidden, it touches no DOM while messages come
 * (it did 360-3,000 DOM changes a key; handover/perf-app.md): it keeps the last LOG_LIMIT lines as
 * text and which rows changed, and brings the DOM up to date once the messages have paused for
 * QUIET_MS, or at once when it is opened. While it has news not yet shown it carries
 * `data-pending` (tests that read the hidden panel wait for that to go).
 */
import type { Page, SessionMessage } from '@texforge/protocol';
import type { DocumentModel } from './model.ts';

const LOG_LIMIT = 200;
/** Hidden: the DOM is brought up to date once no message has come for this long (ms). */
const QUIET_MS = 300;

function outputBytes(p: Page): number {
  const o = p.output;
  return o.kind === 'pdf-objects' ? o.own.reduce((n, x) => n + x.bytes.length, 0) : o.kind === 'pdf-file' ? o.bytes.length : o.svg.length;
}

function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string> = {}, ...children: Array<Node | string>): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  e.append(...children);
  return e;
}

export class Inspector {
  readonly element: HTMLDivElement;
  readonly #pages: HTMLOListElement;
  readonly #log: HTMLUListElement;
  readonly #rows = new Map<number, HTMLLIElement>();
  readonly #model: DocumentModel;
  /** Log lines not yet in the DOM (the newest LOG_LIMIT), and rows to bring up to date. */
  #lines: Array<[kind: string, text: string]> = [];
  readonly #dirtyRows = new Set<number>();
  #allRows = false;
  #lastAt = 0;
  #timer: ReturnType<typeof setTimeout> | null = null;

  constructor(model: DocumentModel) {
    this.#model = model;
    this.#pages = h('ol', { 'data-testid': 'preview-pages' });
    this.#log = h('ul', { 'data-testid': 'preview-log' });
    this.element = h('div', { class: 'tfv-inspector', 'data-testid': 'viewer-inspector' }, h('h3', {}, 'Pages'), this.#pages, h('h3', {}, 'Messages'), this.#log);
    this.element.hidden = true;
  }

  get open(): boolean {
    return !this.element.hidden;
  }

  toggle(open = this.element.hidden): void {
    this.element.hidden = !open;
    if (open) this.#flush();
  }

  /** After the model has taken the message. */
  receive(m: SessionMessage): void {
    this.#take(m);
    if (this.open) this.#flush();
    else this.#later();
  }

  /** Hidden: bring the DOM up to date once the messages pause. */
  #later(): void {
    this.#lastAt = performance.now();
    if (this.#timer) return;
    this.element.dataset.pending = 'true';
    const check = (): void => {
      const wait = this.#lastAt + QUIET_MS - performance.now();
      if (wait > 0) this.#timer = setTimeout(check, wait);
      else this.#flush();
    };
    this.#timer = setTimeout(check, QUIET_MS);
  }

  #flush(): void {
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = null;
    if (this.#lines.length > 0) {
      const items = this.#lines.slice(-LOG_LIMIT).map(([kind, text]) => h('li', { 'data-testid': 'preview-log-entry', 'data-kind': kind }, h('b', {}, kind), ' ', text));
      this.#lines = [];
      this.#log.append(...items);
      while (this.#log.childElementCount > LOG_LIMIT) this.#log.firstElementChild!.remove();
    }
    if (this.#allRows) this.#rowsFrom(0);
    else for (const i of this.#dirtyRows) this.#row(i);
    this.#allRows = false;
    this.#dirtyRows.clear();
    if (this.element.dataset.pending) delete this.element.dataset.pending;
  }

  #take(m: SessionMessage): void {
    switch (m.type) {
      case 'invalidated':
        this.#line(m.type, `epoch ${m.epoch}: pages from ${m.from + 1} stale${m.total !== undefined ? `, ${m.total} in all` : ''}`);
        this.#allRows = true;
        break;
      case 'page':
        this.#line(m.type, `page ${m.label} (index ${m.index}), epoch ${m.epoch}, ${m.output.kind}${m.provisional ? ', provisional' : ''}`);
        this.#dirtyRows.add(m.index);
        break;
      case 'status':
        this.#line(
          m.type,
          `${m.phase}, epoch ${m.epoch}, ${m.current}${m.total !== undefined ? `/${m.total}` : ''} pages` +
            (m.detail ? ` — ${m.detail}` : '') +
            (m.ms?.keystrokeToPage !== undefined ? ` — first page ${m.ms.keystrokeToPage} ms` : ''),
        );
        this.#allRows = true;
        break;
      case 'diagnostics':
        this.#line(m.type, `epoch ${m.epoch}: ${m.items.length} item${m.items.length === 1 ? '' : 's'}`);
        break;
      case 'structure':
        this.#line(m.type, `${m.outline.length} headings, ${m.labels.length} labels, ${m.inputs.length} inputs`);
        break;
      case 'resources':
        this.#line(m.type, `epoch ${m.epoch}: ${m.objects.length} objects`);
        break;
      case 'sync':
        this.#line(m.type, `page index ${m.index}: ${m.records.length / 8} records`);
        break;
      case 'forward':
      case 'inverse':
      case 'export':
        this.#line('reply', `${m.type} #${m.id}`);
        break;
      default:
        this.#line(String((m as { type: string }).type), '');
    }
  }

  #line(kind: string, text: string): void {
    this.#lines.push([kind, text]);
    if (this.#lines.length > 2 * LOG_LIMIT) this.#lines.splice(0, this.#lines.length - LOG_LIMIT);
  }

  /** Rows for every page held (staleness changes; pages that arrived while hidden), and none for pages no longer held. */
  #rowsFrom(from: number): void {
    for (const [i, row] of this.#rows) {
      if (!this.#model.page(i)) {
        row.remove();
        this.#rows.delete(i);
      } else if (i >= from) this.#row(i);
    }
    for (const i of this.#dirtyRows) if (!this.#rows.has(i)) this.#row(i);
  }

  #row(index: number): void {
    const p = this.#model.page(index);
    let row = this.#rows.get(index);
    if (!p) {
      row?.remove();
      this.#rows.delete(index);
      return;
    }
    const stale = this.#model.isStale(index);
    const versions = Object.entries(p.page.versions).map(([f, v]) => `${f}@${v}`).join(' ');
    const g = p.geometry;
    const text = `p. ${p.page.label} · epoch ${p.epoch} · v${p.version} · ${Math.round(g.width)}×${Math.round(g.height)} pt · ${outputBytes(p.page)} B · ${versions}${stale ? ' stale' : ''}${p.error ? ` error: ${p.error}` : ''}`;
    if (!row) {
      row = h('li', { 'data-testid': 'preview-page', 'data-index': String(index) });
      // keep rows in index order
      let next: HTMLLIElement | null = null;
      for (const [i, r] of this.#rows) if (i > index && (!next || Number(next.dataset.index) > i)) next = r;
      this.#pages.insertBefore(row, next);
      this.#rows.set(index, row);
    }
    if (row.textContent !== text) row.textContent = text;
    row.dataset.epoch = String(p.epoch);
    row.dataset.stale = String(stale);
    row.className = stale ? 'stale' : '';
  }
}
