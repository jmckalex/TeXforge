/**
 * The Log panel (docs/11 §5c), under the editor and the preview: the engine's log of the last
 * run, the bibliography and index tools' logs, each in a tab of its own, and the terminal
 * transcript; a stopped run's log and terminal stay until another run stops. Errors and warnings
 * coloured; filters (errors, warnings, bad boxes, all); search; copy; Save Log As…; positions
 * (`l.123`, `./chapter.tex:45`) go to the source. A cut log says so plainly.
 *
 * It shows what log-source.ts has, and keeps showing the previous text until the new one has
 * come (nothing blinks).
 *
 * Show in Log (`showAt`) goes to its line only in the text the index lists now (`current`), not
 * in an earlier text still shown, and centres it in the body once the body has its size: at once
 * if it has it, and again whenever its size changes while the panel settles (AIM_MS, a
 * ResizeObserver), unless the user has scrolled since.
 */

import type { FileId } from '@texforge/protocol';
import { h } from './dom.ts';
import { parseLog, passes, type LogFilter, type LogLine } from './log-parse.ts';
import type { LogEntry, LogSource } from './log-source.ts';
import { icon } from './toolbar-icons.ts';

export interface LogPanelHost {
  source: LogSource;
  projectRoot(): string | undefined;
  /** The folder of the document typeset, from the root ('' for the root): the log names files from it. */
  folder?(): string;
  reveal(file: FileId, line: number): void;
  saveLog(name: string, text: string): Promise<boolean>;
  copy(text: string): Promise<void>;
  /** The panel was shown or hidden (the shell lays out again). */
  changed(open: boolean): void;
  focusEditor(): void;
}

/** How long after Show in Log's line was reached a change of the body's size centres it again. */
const AIM_MS = 1500;

const FILTERS: Array<{ id: LogFilter; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'errors', label: 'Errors' },
  { id: 'warnings', label: 'Warnings' },
  { id: 'boxes', label: 'Bad boxes' },
];

function tabTitle(e: LogEntry): string {
  if (e.kind === 'terminal') return e.failed ? 'Terminal (stopped run)' : 'Terminal';
  if (e.kind === 'tool') return `${e.name}${e.tool ? ` (${e.tool === 'bibtex' ? 'BibTeX' : e.tool === 'biber' ? 'biber' : e.tool === 'citeproc' ? 'CSL' : 'makeindex'})` : ''}`;
  return e.failed ? `${e.name.replace(/^failed: /, '')} (stopped run)` : e.name;
}

/** Tab order: the engine log, the tools, the terminal; the stopped run's after. */
function ordered(logs: readonly LogEntry[]): LogEntry[] {
  const rank = (e: LogEntry): number => (e.failed ? 10 : 0) + (e.kind === 'engine' ? 0 : e.kind === 'tool' ? 1 : 2);
  return [...logs].sort((a, b) => rank(a) - rank(b) || b.num - a.num);
}

export class LogPanel {
  readonly element: HTMLElement;
  readonly #host: LogPanelHost;
  readonly #tabs: HTMLElement;
  readonly #body: HTMLElement;
  readonly #notice: HTMLElement;
  readonly #search: HTMLInputElement;
  readonly #filters: HTMLElement;
  #open = false;
  #current: number | null = null;
  #filter: LogFilter = 'all';
  #query = '';
  /** What is on screen: the log, its text (identity), the filter and the query. */
  #shown: { num: number; text: string; filter: LogFilter; query: string } | null = null;
  #parsed: { text: string; lines: LogLine[] } | null = null;
  #pendingLine: number | null = null;
  /** The line Show in Log went to, centred again when the body's size changes (until `until`). */
  #aim: { row: HTMLElement; until: number } | null = null;

  constructor(host: LogPanelHost) {
    this.#host = host;
    this.#tabs = h('div', { class: 'log-tabs', role: 'tablist', 'aria-label': 'Logs' });
    this.#filters = h('div', { class: 'log-filters', role: 'radiogroup', 'aria-label': 'Show' });
    for (const f of FILTERS) {
      const b = h('button', { class: 'log-filter', type: 'button', role: 'radio', 'aria-checked': f.id === 'all' ? 'true' : 'false', 'data-filter': f.id, 'data-testid': `log-filter-${f.id}` }, f.label);
      b.addEventListener('click', () => {
        this.#filter = f.id;
        for (const x of this.#filters.children) x.setAttribute('aria-checked', String((x as HTMLElement).dataset['filter'] === f.id));
        this.#render();
      });
      this.#filters.append(b);
    }
    this.#search = h('input', { class: 'log-search', type: 'search', placeholder: 'Search the log', 'aria-label': 'Search the log', 'data-testid': 'log-search', spellcheck: 'false' });
    this.#search.addEventListener('input', () => {
      this.#query = this.#search.value;
      this.#render();
    });
    this.#search.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        if (this.#search.value) {
          this.#search.value = '';
          this.#query = '';
          this.#render();
        } else this.#host.focusEditor();
      }
    });
    const copy = h('button', { class: 'log-action', type: 'button', 'data-testid': 'log-copy' }, 'Copy');
    copy.addEventListener('click', () => void this.#copy());
    const save = h('button', { class: 'log-action', type: 'button', 'data-testid': 'log-save' }, 'Save Log As…');
    save.addEventListener('click', () => void this.#save());
    const close = h('button', { class: 'log-action log-close', type: 'button', 'aria-label': 'Close the Log panel', title: 'Close', 'data-testid': 'log-close' }, icon('close', 12));
    close.addEventListener('click', () => this.toggle(false));
    this.#notice = h('div', { class: 'log-notice', hidden: true, 'data-testid': 'log-notice' });
    this.#body = h('div', { class: 'log-body', role: 'log', tabindex: 0, 'aria-label': 'Log text', 'data-testid': 'log-body' });
    // the user's own scrolling ends the aim; a change of size (the panel laid out, the window
    // resized, the header wrapped) centres the line again
    for (const type of ['wheel', 'pointerdown', 'keydown'] as const) this.#body.addEventListener(type, () => (this.#aim = null), { passive: true });
    new ResizeObserver(() => this.#centre()).observe(this.#body);
    this.element = h(
      'section',
      { class: 'log-panel', hidden: true, 'aria-label': 'Log', 'data-testid': 'log-panel' },
      h('header', { class: 'log-head' }, this.#tabs, h('span', { class: 'spacer' }), this.#filters, this.#search, copy, save, close),
      this.#notice,
      this.#body,
    );
    host.source.onChange(() => this.#update());
  }

  get open(): boolean {
    return this.#open;
  }

  toggle(open = !this.#open): void {
    if (open === this.#open) return;
    this.#open = open;
    this.element.hidden = !open;
    if (open) {
      this.#host.source.refresh();
      this.#update();
    } else {
      this.#pendingLine = null;
      this.#aim = null;
      if (this.#current !== null) this.#host.source.unwant(this.#current);
    }
    this.#host.changed(open);
    if (!open) this.#host.focusEditor();
  }

  /** Open at a log line (Problems → Show in Log): the log by its index name, the 1-based line. */
  showAt(logName: string, line: number): void {
    const e = this.#host.source.byName(logName);
    this.toggle(true);
    if (!e) return;
    this.#filter = 'all';
    for (const x of this.#filters.children) x.setAttribute('aria-checked', String((x as HTMLElement).dataset['filter'] === 'all'));
    this.#query = '';
    this.#search.value = '';
    this.#select(e.num);
    this.#pendingLine = line;
    this.#render();
  }

  #select(num: number): void {
    if (this.#current !== null && this.#current !== num) this.#host.source.unwant(this.#current);
    this.#current = num;
    this.#host.source.want(num);
    for (const t of this.#tabs.children) t.setAttribute('aria-selected', String(Number((t as HTMLElement).dataset['num']) === num));
  }

  #update(): void {
    if (!this.#open) return;
    const index = this.#host.source.index;
    const logs = ordered(index?.logs ?? []);
    // tabs: changed only when the set of logs changes
    const key = logs.map((l) => `${l.num}:${tabTitle(l)}`).join('|');
    if (this.#tabs.dataset['key'] !== key) {
      this.#tabs.dataset['key'] = key;
      this.#tabs.replaceChildren(
        ...logs.map((l) => {
          const t = h('button', { class: 'log-tab', type: 'button', role: 'tab', 'aria-selected': 'false', 'data-num': String(l.num), 'data-testid': `log-tab-${l.kind}${l.failed ? '-failed' : ''}` }, tabTitle(l));
          t.addEventListener('click', () => {
            this.#pendingLine = null;
            this.#aim = null;
            this.#select(l.num);
            this.#render();
          });
          return t;
        }),
      );
    }
    if (this.#current === null || !logs.some((l) => l.num === this.#current)) {
      const first = logs[0];
      if (first) this.#select(first.num);
    } else this.#select(this.#current);
    this.#render();
  }

  #render(): void {
    if (!this.#open) return;
    const num = this.#current;
    const entry = num !== null ? this.#host.source.entry(num) : null;
    const text = num !== null ? this.#host.source.text(num) : null;
    if (num === null || text === null) {
      if (!this.#shown) {
        this.#body.replaceChildren(h('p', { class: 'log-empty' }, this.#host.source.index ? 'Reading the log…' : 'No log yet: it appears after the first run.'));
      }
      return;
    }
    // the cut notice, plainly
    if (entry?.cut) {
      this.#notice.hidden = false;
      this.#notice.textContent = `This log is ${(entry.size / 1048576).toFixed(1)} MB: shown are its first 256 KB and its last 768 KB; a line in the middle says how much was left out.`;
    } else this.#notice.hidden = true;
    // Show in Log's line is a line of the text the index lists now: an earlier one, still shown
    // until that has come, has other lines
    const aiming = this.#pendingLine !== null && this.#host.source.current(num) === text;
    const same = this.#shown && this.#shown.num === num && this.#shown.text === text && this.#shown.filter === this.#filter && this.#shown.query === this.#query;
    if (same && !aiming) return;
    if (!this.#parsed || this.#parsed.text !== text) this.#parsed = { text, lines: parseLog(text, this.#host.projectRoot(), this.#host.folder?.()) };
    const atBottom = this.#body.scrollTop + this.#body.clientHeight >= this.#body.scrollHeight - 4;
    const keepTop = this.#shown?.num === num ? this.#body.scrollTop : null;
    const q = this.#query.toLowerCase();
    const frag = document.createDocumentFragment();
    let target: HTMLElement | null = null;
    this.#parsed.lines.forEach((l, i) => {
      if (!passes(l.kind, this.#filter)) return;
      if (q && !l.text.toLowerCase().includes(q)) return;
      const row = h('div', { class: `log-line ${l.kind}`, 'data-line': String(i + 1) });
      if (q) {
        let rest = l.text;
        let at = rest.toLowerCase().indexOf(q);
        while (at >= 0) {
          row.append(rest.slice(0, at), h('mark', {}, rest.slice(at, at + q.length)));
          rest = rest.slice(at + q.length);
          at = rest.toLowerCase().indexOf(q);
        }
        row.append(rest);
      } else row.textContent = l.text || ' ';
      if (l.link) {
        const link = l.link;
        const a = h('button', { class: 'log-link', type: 'button', title: `Go to ${link.file}, line ${link.line}`, 'data-testid': 'log-link' }, `${link.file}:${link.line}`);
        a.addEventListener('click', () => this.#host.reveal(link.file, link.line));
        row.append(a);
      }
      if (aiming && this.#pendingLine === i + 1) target = row;
      frag.append(row);
    });
    this.#body.replaceChildren(frag);
    this.#shown = { num, text, filter: this.#filter, query: this.#query };
    if (aiming) this.#pendingLine = null;
    if (target) {
      const t = target as HTMLElement;
      t.classList.add('flash');
      this.#aim = { row: t, until: performance.now() + AIM_MS };
      this.#centre();
    } else if (keepTop !== null && !atBottom) this.#body.scrollTop = keepTop;
    else if (keepTop === null || atBottom) this.#body.scrollTop = entry?.kind === 'terminal' || atBottom ? this.#body.scrollHeight : 0;
    if (this.#body.childElementCount === 0) this.#body.append(h('p', { class: 'log-empty' }, q ? `Nothing in this log matches “${this.#query}”.` : 'Nothing of this kind in this log.'));
  }

  /**
   * Show in Log's line in the middle of the body, by scrolling the body alone (`scrollIntoView`
   * scrolls every ancestor too). Not before the body has its size: the ResizeObserver calls this
   * again when it has.
   */
  #centre(): void {
    const aim = this.#aim;
    if (!aim) return;
    if (!aim.row.isConnected || performance.now() > aim.until) {
      this.#aim = null;
      return;
    }
    const b = this.#body;
    if (b.clientHeight === 0) return;
    const br = b.getBoundingClientRect();
    const r = aim.row.getBoundingClientRect();
    b.scrollTop += r.top - br.top - b.clientTop - (b.clientHeight - r.height) / 2;
  }

  #visibleText(): string {
    return [...this.#body.querySelectorAll('.log-line')]
      .map((l) => [...l.childNodes].filter((n) => !(n instanceof HTMLButtonElement)).map((n) => n.textContent).join('').replace(/^ $/, ''))
      .join('\n');
  }

  async #copy(): Promise<void> {
    const num = this.#current;
    const all = this.#filter === 'all' && !this.#query && num !== null ? this.#host.source.text(num) : this.#visibleText();
    if (all) await this.#host.copy(all);
  }

  async #save(): Promise<void> {
    const num = this.#current;
    if (num === null) return;
    const text = this.#host.source.text(num);
    const e = this.#host.source.entry(num);
    if (text === null || !e) return;
    const name = e.kind === 'terminal' ? 'terminal.log' : e.name.replace(/^failed: /, '');
    await this.#host.saveLog(name, text);
  }
}
