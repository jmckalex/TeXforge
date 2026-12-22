/**
 * The Notes panel (docs/11 §5d "Notes"): the side bar's list of the notes an author left in the
 * document's files: comments tagged `TODO:`, `FIXME:`, … and note commands (`\todo{…}`,
 * `\missingfigure{…}`, the author's own), the rules in shared/notes.ts.
 *
 * The files are the main file and every file it brings in, found by the scan itself; their texts
 * are the editor's buffers (unsaved text counts) and, for files not open, the word count's reads
 * (word-count-view.ts `textOf`: read once, again when they change on disk, outside the project
 * under the outside rule). The scan runs in the tools worker after typing pauses; the list is
 * replaced in place. Which tags and commands: the user's settings (`notes.tags`,
 * `notes.commands`) and what the project's `[notes]` table adds.
 */

import type { NoteSettings, ProjectInfo } from '../../shared/api.ts';
import { noteOptions, type CollectedNotes, type Note, type NoteOptions } from '../../shared/notes.ts';
import type { ToolsEditor } from './editor-access.ts';
import type { ToolsClient } from './tools-client.ts';

const SCAN_DELAY_MS = 400;
const MAX_ROUNDS = 8;
/** Rows drawn at most (the summary says how many there are). */
const MAX_ROWS = 2000;

export interface NotesHost {
  client: ToolsClient;
  editor(): ToolsEditor | null;
  project(): ProjectInfo | null;
  settings(): NoteSettings | undefined;
  /** A file's text: the editor's buffer, else the disk's (WordCount `textOf`). */
  textOf(file: string): Promise<string | null>;
  /** The texts read from disk so far (WordCount `diskTexts`). */
  diskTexts(): ReadonlyMap<string, string | null>;
  /** Open the file if needed and select the note's tag or command. */
  reveal(file: string, at: { line: number; column: number; from: number; text: string }): void;
  /** How many notes there are (null: no document), for the side bar's tab. */
  counted(n: number | null): void;
}

const plural = (n: number, one: string, many = `${one}s`): string => `${n.toLocaleString('en-GB')} ${n === 1 ? one : many}`;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string> = {}, ...children: Array<Node | string>): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') e.className = v;
    else e.setAttribute(k, v);
  }
  e.append(...children);
  return e;
}

/** What the panel lists, in words, for its foot: "comments that begin with TODO: or XXX:, and the commands \todo or \fix". */
function described(o: NoteOptions): string {
  const join = (xs: string[]): string => (xs.length <= 1 ? (xs[0] ?? '') : `${xs.slice(0, -1).join(', ')} or ${xs.at(-1)}`);
  const parts: string[] = [];
  if (o.tags.length > 0) parts.push(`comments that begin with ${join(o.tags.map((t) => `${t}:`))}`);
  if (o.commands.length > 0) parts.push(`the commands ${join(o.commands.map((c) => `\\${c}`))}, in a comment too`);
  return parts.length > 0 ? parts.join(', and ') : 'nothing: no tags and no commands are named';
}

export class NotesPanel {
  readonly element: HTMLDivElement;
  readonly #host: NotesHost;
  readonly #filters: HTMLDivElement;
  readonly #summary: HTMLDivElement;
  readonly #results: HTMLDivElement;
  readonly #foot: HTMLParagraphElement;
  #result: CollectedNotes | null = null;
  #options: NoteOptions = noteOptions(undefined);
  /** The tag shown alone, or null for all. */
  #filter: string | null = null;
  #timer: ReturnType<typeof setTimeout> | null = null;
  #seq = 0;
  /** For tests: scans finished, and the time of the last (ms, in the worker). */
  readonly stats = { scans: 0, lastMs: 0 };

  constructor(host: NotesHost) {
    this.#host = host;
    this.#filters = el('div', { class: 'tf-notes-filters', role: 'toolbar', 'aria-label': 'Show the notes of one tag', 'data-testid': 'notes-filters' });
    this.#summary = el('div', { class: 'tf-find-summary', 'data-testid': 'notes-summary', 'aria-live': 'polite' });
    this.#results = el('div', { class: 'tf-find-results', 'data-testid': 'notes-results', role: 'tree', 'aria-label': 'Notes' });
    this.#foot = el('p', { class: 'tf-find-limits', 'data-testid': 'notes-foot' });
    this.element = el('div', { class: 'tf-find tf-notes', 'data-testid': 'notes-panel' }, this.#filters, this.#summary, this.#results, this.#foot);
    this.#results.addEventListener('keydown', (e) => this.#key(e));
    this.#show();
  }

  /** The notes of the last scan (all of them, whatever the filter shows). */
  get notes(): readonly Note[] {
    return this.#result?.notes ?? [];
  }

  /** The tag shown alone, or null. */
  get filter(): string | null {
    return this.#filter;
  }

  /** Show only the notes of `tag` (null: all). */
  setFilter(tag: string | null): void {
    this.#filter = tag;
    this.#show();
  }

  /** Something the notes depend on changed: scan again once typing pauses. */
  schedule(delay = SCAN_DELAY_MS): void {
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = setTimeout(() => {
      this.#timer = null;
      void this.#scan();
    }, delay);
  }

  /** Scan now and wait for it (the tests). */
  async scanNow(): Promise<readonly Note[]> {
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = null;
    await this.#scan();
    return this.notes;
  }

  /** Another project: nothing of the last one is shown. */
  reset(): void {
    this.#result = null;
    this.#filter = null;
    this.#show();
    this.schedule(50);
  }

  /** The keyboard on the list: the first row, else the first filter. */
  focus(): void {
    const first = this.#results.querySelector<HTMLElement>('[data-testid=note]') ?? this.#filters.querySelector<HTMLElement>('button');
    first?.focus();
  }

  // ---------------------------------------------------------------- scanning

  async #scan(): Promise<void> {
    const editor = this.#host.editor();
    const project = this.#host.project();
    const main = project?.main ?? editor?.active ?? null;
    const mine = ++this.#seq;
    this.#options = noteOptions(this.#host.settings(), project?.notes);
    if (!editor || !main) {
      this.#result = null;
      this.#show();
      return;
    }
    const files: Record<string, string | null> = {};
    for (const [f, t] of this.#host.diskTexts()) files[f] = t;
    for (const b of editor.buffers()) files[b.file] = b.text;
    if (!(main in files)) files[main] = await this.#host.textOf(main);
    if (mine !== this.#seq) return;
    for (let round = 0; round < MAX_ROUNDS; round++) {
      let answer: Awaited<ReturnType<ToolsClient['notes']>>;
      try {
        answer = await this.#host.client.notes(main, files, this.#options);
      } catch {
        if (mine === this.#seq && this.#host.client.failure) this.#show();
        return;
      }
      if (mine !== this.#seq) return;
      const wanted = answer.result.wanted.filter((f) => !(f in files));
      if (wanted.length === 0 || round === MAX_ROUNDS - 1) {
        this.#result = answer.result;
        this.stats.scans++;
        this.stats.lastMs = answer.ms;
        this.#show();
        return;
      }
      for (const f of wanted) files[f] = await this.#host.textOf(f);
      if (mine !== this.#seq) return;
    }
  }

  // ---------------------------------------------------------------- drawing

  #show(): void {
    const r = this.#result;
    const failure = this.#host.client.failure;
    this.#foot.textContent = `Lists ${described(this.#options)}, in the document’s files: the main file and everything it brings in, open files as they are in the editor. Settings → Notes chooses the tags and commands; a project’s .texforge.toml can add its own.`;
    if (failure) {
      this.#summary.textContent = 'The notes cannot be listed: the tools worker did not start.';
      this.#summary.title = failure;
      this.#summary.dataset.state = 'error';
      this.#filters.replaceChildren();
      this.#results.replaceChildren();
      this.#host.counted(null);
      return;
    }
    delete this.#summary.dataset.state;
    this.#summary.title = '';
    if (!r) {
      this.#summary.textContent = 'No document.';
      this.#summary.dataset.notes = '0';
      this.#filters.replaceChildren();
      this.#results.replaceChildren();
      this.#host.counted(null);
      return;
    }
    const all = r.notes;
    this.#host.counted(all.length);
    // the filters: All, then each tag and command with notes, in the settings' order
    const counts = new Map<string, number>();
    for (const n of all) counts.set(n.tag, (counts.get(n.tag) ?? 0) + 1);
    if (this.#filter !== null && !counts.has(this.#filter)) this.#filter = null;
    const order = [...this.#options.tags.map((t) => t.toUpperCase()), ...this.#options.commands.map((c) => `\\${c}`)];
    const tags = [...counts.keys()].sort((a, b) => order.indexOf(a) - order.indexOf(b));
    const focused = document.activeElement instanceof HTMLElement && this.element.contains(document.activeElement) ? document.activeElement : null;
    const focusedFilter = focused?.dataset['testid'] === 'notes-filter' ? (focused.dataset['tag'] ?? '') : null;
    const focusedRow = focused?.dataset['testid'] === 'note' ? [...this.#results.querySelectorAll('[data-testid=note]')].indexOf(focused) : -1;
    const chip = (tag: string | null, label: string, count: number): HTMLButtonElement => {
      const b = el(
        'button',
        { type: 'button', class: 'tf-notes-filter', 'data-testid': 'notes-filter', 'data-tag': tag ?? '', 'aria-pressed': String(this.#filter === tag), title: tag === null ? 'Every note' : `Only the notes ${tag.startsWith('\\') ? `written with ${tag}` : `tagged ${tag}`}` },
        label,
        el('span', { class: 'tf-notes-filter-count' }, String(count)),
      );
      b.addEventListener('click', () => this.setFilter(this.#filter === tag ? null : tag));
      return b;
    };
    this.#filters.replaceChildren(...(all.length === 0 ? [] : [chip(null, 'All', all.length), ...tags.map((t) => chip(t, t, counts.get(t)!))]));
    const shown = this.#filter === null ? all : all.filter((n) => n.tag === this.#filter);
    const files = new Set(shown.map((n) => n.file));
    this.#summary.dataset.notes = String(all.length);
    this.#summary.dataset.shown = String(shown.length);
    this.#summary.textContent =
      all.length === 0
        ? `No notes in ${plural(r.files.length, 'file')} of the document.`
        : this.#filter === null
          ? `${plural(all.length, 'note')} in ${plural(files.size, 'file')}`
          : `${plural(shown.length, 'note')} of ${all.length} (${this.#filter}) in ${plural(files.size, 'file')}`;
    // the rows, file by file in the order the document brings them in
    const frag = document.createDocumentFragment();
    let rows = 0;
    let group: HTMLElement | null = null;
    let list: HTMLElement | null = null;
    for (const n of shown) {
      if (rows >= MAX_ROWS) break;
      if (!group || group.dataset['path'] !== n.file) {
        const count = shown.filter((x) => x.file === n.file).length;
        ({ group, list } = this.#fileGroup(n.file, count));
        frag.append(group);
      }
      list!.append(this.#row(n));
      rows++;
    }
    if (shown.length > MAX_ROWS) frag.append(el('p', { class: 'tf-find-more' }, `${plural(shown.length - MAX_ROWS, 'more note')} not shown: choose a tag above.`));
    this.#results.replaceChildren(frag);
    // the keyboard stays where it was when the list is drawn again
    if (focusedFilter !== null) this.#filters.querySelector<HTMLElement>(`[data-tag="${CSS.escape(focusedFilter)}"]`)?.focus();
    else if (focusedRow >= 0) {
      const rowsNow = this.#results.querySelectorAll<HTMLElement>('[data-testid=note]');
      rowsNow[Math.min(focusedRow, rowsNow.length - 1)]?.focus();
    }
  }

  #fileGroup(file: string, count: number): { group: HTMLElement; list: HTMLElement } {
    const group = el('div', { class: 'tf-find-file', 'data-testid': 'notes-file', 'data-path': file, role: 'treeitem', 'aria-expanded': 'true' });
    const toggle = el('button', { type: 'button', class: 'tf-find-toggle', 'aria-label': 'Fold' }, '▾');
    const head = el('div', { class: 'tf-find-file-head' }, toggle, el('span', { class: 'tf-find-path', title: file }, file), el('span', { class: 'tf-find-count' }, String(count)));
    const list = el('div', { class: 'tf-find-matches', role: 'group' });
    toggle.addEventListener('click', () => {
      list.hidden = !list.hidden;
      group.setAttribute('aria-expanded', String(!list.hidden));
      toggle.textContent = list.hidden ? '▸' : '▾';
    });
    group.append(head, list);
    return { group, list };
  }

  #row(n: Note): HTMLElement {
    const where = `${n.file}:${n.line}`;
    const row = el(
      'div',
      {
        class: 'tf-find-match tf-notes-row',
        'data-testid': 'note',
        'data-tag': n.tag,
        'data-file': n.file,
        'data-line': String(n.line),
        role: 'treeitem',
        tabindex: '-1',
        title: `${where}${n.comment && n.kind === 'command' ? ' (in a comment)' : ''}\n${n.written}${n.text ? ` ${n.text}` : ''}`,
      },
      el('span', { class: 'tf-find-line' }, String(n.line)),
      el('span', { class: 'tf-notes-tag', 'data-kind': n.kind }, n.tag),
      el('span', { class: `tf-notes-text${n.text ? '' : ' empty'}`, 'data-testid': 'note-text' }, n.text || (n.kind === 'tag' ? '(no text)' : '')),
    );
    const go = (): void => this.#host.reveal(n.file, { line: n.line, column: n.column, from: n.from, text: n.written });
    row.addEventListener('click', go);
    row.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        go();
      }
    });
    return row;
  }

  /** ↑ and ↓ move between the rows, Home and End to the first and last. */
  #key(e: KeyboardEvent): void {
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key) || e.metaKey || e.ctrlKey || e.altKey) return;
    const rows = [...this.#results.querySelectorAll<HTMLElement>('[data-testid=note]')].filter((r) => r.offsetParent !== null);
    if (rows.length === 0) return;
    const at = rows.indexOf(document.activeElement as HTMLElement);
    const next = e.key === 'Home' ? 0 : e.key === 'End' ? rows.length - 1 : e.key === 'ArrowDown' ? Math.min(rows.length - 1, at + 1) : Math.max(0, at - 1);
    e.preventDefault();
    rows[next]?.focus();
  }
}
