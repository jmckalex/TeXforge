/**
 * The word count (handover/project-tools.md; rules in docs/11 §5): the status bar shows the
 * document's words (the main file and everything it inputs), and the selection's when there is
 * one; a click opens a table by section with the cursor's section marked, captions and notes in
 * columns of their own.
 *
 * Counted as `texcount -merge` counts by default, in the tools worker, after typing pauses; the
 * number is replaced in place (it never disappears and comes back). Files the document includes
 * are taken from the editor's buffers when open (unsaved text counts), else read once from disk
 * and read again when they change there.
 *
 * Inputs outside the project (a full path, `../`, a link out) are counted as the documents read
 * them: by default; with the user's `outsideFiles: ask` only under the project's grants. Main
 * reads them (`projectTools.readInput`) and applies the rule; one it refuses is not counted, and
 * the table says so. Never a question.
 */

import type { FileRead } from '@texforge/editor';

import type { ProjectInfo, TexforgeApi } from '../../shared/api.ts';
import type { ReadInputReply } from '../../shared/project-tools-api.ts';
import { graphicsFileKind } from '../../shared/graphics.ts';
import { leavesProject, sectionAt, words, type CountResult, type Counts } from '../../shared/word-count.ts';
import type { ToolsEditor } from './editor-access.ts';
import type { ToolsClient } from './tools-client.ts';

const COUNT_DELAY_MS = 600;
const SELECTION_DELAY_MS = 150;
const MAX_ROUNDS = 8;

type Refusal = Extract<ReadInputReply, { kind: 'refused' }>['reason'];

const WHY: Record<Refusal, string> = {
  outside: 'outside the project, and your setting “outsideFiles” is “ask” with no grant for them',
  'not-text': 'outside the project and not TeX source by their names',
  'too-large': 'larger than 8 MB',
};

const fmt = new Intl.NumberFormat('en-GB');
const n = (v: number): string => fmt.format(v);

export interface WordCountHost {
  api: TexforgeApi;
  client: ToolsClient;
  editor(): ToolsEditor | null;
  project(): ProjectInfo | null;
  /** Show a heading: open its file if needed. */
  reveal(file: string, line: number): void;
}

export class WordCount {
  readonly element: HTMLButtonElement;
  readonly #host: WordCountHost;
  #result: CountResult | null = null;
  #selection: Counts | null = null;
  #cursor: { file: string; line: number } | null = null;
  /** Texts of files not open in the editor (null: not there). */
  readonly #disk = new Map<string, string | null>();
  /** Of those, the ones main would not read, and why (the outside rule). */
  readonly #refused = new Map<string, Refusal>();
  #countTimer: ReturnType<typeof setTimeout> | null = null;
  #selTimer: ReturnType<typeof setTimeout> | null = null;
  #seq = 0;
  #selSeq = 0;
  #popup: HTMLDivElement | null = null;
  /** For tests and the handover: the last count's time in the worker. */
  lastMs = 0;

  constructor(host: WordCountHost) {
    this.#host = host;
    this.element = document.createElement('button');
    this.element.type = 'button';
    this.element.className = 'sf sf-wordcount tf-wc-status';
    this.element.dataset.testid = 'status-wordcount';
    this.element.hidden = true;
    this.element.title = 'Words, counted as texcount counts them; click for the count by section';
    this.element.addEventListener('click', () => this.toggleTable());
  }

  get result(): CountResult | null {
    return this.#result;
  }

  /** Something the count depends on changed: count again once typing pauses. */
  schedule(delay = COUNT_DELAY_MS): void {
    if (this.#countTimer) clearTimeout(this.#countTimer);
    this.#countTimer = setTimeout(() => {
      this.#countTimer = null;
      void this.#count();
    }, delay);
  }

  /** Files changed on disk (null: forget everything read). */
  diskChanged(paths: readonly string[] | null): void {
    if (paths === null) this.#disk.clear();
    else for (const p of paths) this.#disk.delete(p);
    // files outside the project are not watched: read again with any change, as the rule may have changed too
    for (const f of [...this.#disk.keys()]) if (paths === null || leavesProject(f) || this.#refused.has(f)) this.#disk.delete(f);
    this.schedule(200);
  }

  /** The selection changed (`text` is what is selected, '' for none). */
  selectionChanged(text: string): void {
    if (this.#selTimer) clearTimeout(this.#selTimer);
    if (text.trim() === '') {
      if (this.#selection) {
        this.#selection = null;
        this.#selSeq++;
        this.#show();
      }
      return;
    }
    this.#selTimer = setTimeout(() => {
      this.#selTimer = null;
      const mine = ++this.#selSeq;
      void this.#host.client.fragment(text).then(
        (c) => {
          if (mine !== this.#selSeq) return;
          this.#selection = c;
          this.#show();
        },
        () => undefined,
      );
    }, SELECTION_DELAY_MS);
  }

  cursorAt(file: string, line: number): void {
    this.#cursor = { file, line };
    if (this.#popup) this.#markCurrent();
  }

  /** Count now and wait for it (Tools → Word Count, the tests). */
  async countNow(): Promise<CountResult | null> {
    if (this.#countTimer) clearTimeout(this.#countTimer);
    this.#countTimer = null;
    await this.#count();
    return this.#result;
  }

  toggleTable(): void {
    if (this.#popup) this.closeTable();
    else void this.openTable();
  }

  async openTable(): Promise<void> {
    if (!this.#result) await this.countNow();
    this.closeTable();
    this.#popup = this.#table();
    document.body.append(this.#popup);
    this.#place();
    this.#popup.querySelector<HTMLElement>('.tf-wc-close')?.focus();
  }

  closeTable(): void {
    this.#popup?.remove();
    this.#popup = null;
  }

  reset(): void {
    this.#disk.clear();
    this.#refused.clear();
    this.#result = null;
    this.#selection = null;
    this.closeTable();
    this.#show();
    this.schedule(50);
  }

  // ---------------------------------------------------------------- counting

  async #count(): Promise<void> {
    const editor = this.#host.editor();
    const project = this.#host.project();
    const main = project?.main ?? editor?.active ?? null;
    if (!editor || !main) {
      this.#result = null;
      this.#show();
      return;
    }
    if (graphicsFileKind(main)) {
      // a graphics file shown (docs/21): MetaPost or PostScript is not prose, and no count is shown
      this.#seq++;
      this.#result = null;
      this.#selection = null;
      this.closeTable();
      this.element.hidden = true;
      return;
    }
    const mine = ++this.#seq;
    const open = new Map(editor.buffers().map((b) => [b.file, b]));
    const textOf = async (file: string): Promise<string | null> => {
      const b = open.get(file);
      if (b) return b.text;
      if (!this.#disk.has(file)) this.#disk.set(file, await this.#read(file));
      return this.#disk.get(file) ?? null;
    };
    const mainText = await textOf(main);
    if (mainText === null || mine !== this.#seq) return;
    const files: Record<string, string | null> = {};
    for (const [f, b] of open) files[f] = b.text;
    for (const [f, t] of this.#disk) if (!(f in files)) files[f] = t;
    for (let round = 0; round < MAX_ROUNDS; round++) {
      let answer: Awaited<ReturnType<ToolsClient['count']>>;
      try {
        answer = await this.#host.client.count(main, mainText, files);
      } catch {
        if (this.#host.client.failure) this.#show();
        return;
      }
      if (mine !== this.#seq) return;
      const wanted = answer.wanted.filter((f) => !(f in files));
      if (wanted.length === 0 || round === MAX_ROUNDS - 1) {
        this.#result = answer.result;
        this.lastMs = answer.ms;
        this.#show();
        if (this.#popup) this.#refreshTable();
        return;
      }
      for (const f of wanted) files[f] = await textOf(f);
      if (mine !== this.#seq) return;
    }
  }

  /**
   * A file's text as the tools see it (the Notes panel reads through here too): the editor's
   * buffer if it is open, else the disk's, read once and kept until it changes there; null if
   * it is not there or main would not read it.
   */
  async textOf(file: string): Promise<string | null> {
    const open = this.#host.editor()?.textOf(file);
    if (open != null) return open;
    if (!this.#disk.has(file)) this.#disk.set(file, await this.#read(file));
    return this.#disk.get(file) ?? null;
  }

  /** The texts read from disk so far (null: not there), files open in the editor among them or not. */
  diskTexts(): ReadonlyMap<string, string | null> {
    return this.#disk;
  }

  /** A file's text from disk, or null: in the project through `fs.read`, else through main under the outside rule. */
  async #read(file: string): Promise<string | null> {
    this.#refused.delete(file);
    if (!leavesProject(file)) {
      const read = await this.#host.api.fs.read(file).catch((): FileRead | null => null);
      if (read) return read.text.length < 8_000_000 ? read.text : null;
    }
    // a full path, `../`, or a link out that `fs.read` would not follow (or simply not there)
    const reply = await this.#host.api.projectTools.readInput(file).catch((): ReadInputReply => ({ kind: 'missing' }));
    if (reply.kind === 'text') return reply.text;
    if (reply.kind === 'refused') this.#refused.set(file, reply.reason);
    return null;
  }

  /** Why an include of the count was not read, if main refused it (`x.tex` or, for `\input{x}`, `x`). */
  #refusal(name: string): Refusal | null {
    return this.#refused.get(name) ?? (name.endsWith('.tex') ? this.#refused.get(name.slice(0, -4)) : undefined) ?? null;
  }

  /** The count's inputs not counted because main refused them. */
  uncounted(r: CountResult | null = this.#result): Array<{ name: string; why: Refusal }> {
    return (r?.missing ?? []).flatMap((name) => {
      const why = this.#refusal(name);
      return why ? [{ name, why }] : [];
    });
  }

  // ---------------------------------------------------------------- the status bar

  #show(): void {
    const r = this.#result;
    const el = this.element;
    const failure = this.#host.client.failure;
    if (failure) {
      // the tools worker could not be started (tools-client.ts): said, not hidden
      el.textContent = 'No word count';
      el.title = failure;
      el.dataset.failure = 'worker';
      el.hidden = false;
      return;
    }
    if (!r) {
      // kept as it was while a count is under way; hidden only without a document
      if (!this.#host.project() && !this.#host.editor()?.active) el.hidden = true;
      return;
    }
    const total = words(r.total);
    const s = this.#selection;
    const text = s ? `${n(words(s))} of ${n(total)} words` : `${n(total)} word${total === 1 ? '' : 's'}`;
    if (el.textContent !== text) el.textContent = text;
    el.dataset.words = String(total);
    el.dataset.selected = s ? String(words(s)) : '';
    el.dataset.captions = String(r.total.captions);
    el.dataset.notes = String(r.total.notes);
    el.dataset.uncounted = String(this.uncounted(r).length);
    el.hidden = false;
  }

  // ---------------------------------------------------------------- the table

  #table(): HTMLDivElement {
    const box = document.createElement('div');
    box.className = 'tf-wc-popup';
    box.dataset.testid = 'wordcount-table';
    box.setAttribute('role', 'dialog');
    box.setAttribute('aria-label', 'Word count');
    box.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        this.closeTable();
        this.#host.editor()?.focus();
      }
    });
    this.#fill(box);
    return box;
  }

  #refreshTable(): void {
    const box = this.#popup;
    if (!box) return;
    const scroll = box.querySelector('.tf-wc-scroll')?.scrollTop ?? 0;
    box.replaceChildren();
    this.#fill(box);
    const s = box.querySelector('.tf-wc-scroll');
    if (s) s.scrollTop = scroll;
  }

  #fill(box: HTMLDivElement): void {
    const r = this.#result;
    const head = document.createElement('div');
    head.className = 'tf-wc-head';
    const title = document.createElement('strong');
    title.textContent = 'Word Count';
    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'tf-wc-close';
    close.textContent = '×';
    close.title = 'Close';
    close.addEventListener('click', () => this.closeTable());
    head.append(title, close);
    box.append(head);
    if (!r) {
      const p = document.createElement('p');
      p.textContent = 'No document to count.';
      box.append(p);
      return;
    }
    const scroll = document.createElement('div');
    scroll.className = 'tf-wc-scroll';
    const table = document.createElement('table');
    const thead = table.createTHead().insertRow();
    for (const [t, tip] of [
      ['Section', ''],
      ['Words', 'Running text and headings'],
      ['Captions', 'Words in captions (counted separately)'],
      ['Notes', 'Words in footnotes, margin notes and \\thanks (counted separately)'],
    ] as const) {
      const th = document.createElement('th');
      th.textContent = t;
      if (tip) th.title = tip;
      thead.append(th);
    }
    const body = table.createTBody();
    r.sections.forEach((s, i) => {
      if (i === 0 && words(s.counts) + s.counts.captions + s.counts.notes === 0) return; // nothing before the first heading
      const row = body.insertRow();
      row.dataset.testid = 'wordcount-row';
      row.dataset.index = String(i);
      const name = row.insertCell();
      const label = i === 0 ? '(before the first heading)' : s.title || '(untitled)';
      name.textContent = label;
      name.style.paddingLeft = `${6 + Math.max(0, s.level - 1) * 10}px`;
      if (i > 0) {
        name.classList.add('tf-wc-link');
        name.title = `${s.file}, line ${s.line}`;
        name.addEventListener('click', () => this.#host.reveal(s.file, s.line));
      }
      for (const v of [words(s.counts), s.counts.captions, s.counts.notes]) {
        const c = row.insertCell();
        c.className = 'tf-wc-num';
        c.textContent = n(v);
      }
    });
    const foot = table.createTFoot().insertRow();
    foot.dataset.testid = 'wordcount-total';
    const t0 = foot.insertCell();
    t0.textContent = 'Document';
    for (const v of [words(r.total), r.total.captions, r.total.notes]) {
      const c = foot.insertCell();
      c.className = 'tf-wc-num';
      c.textContent = n(v);
    }
    scroll.append(table);
    box.append(scroll);
    const note = document.createElement('p');
    note.className = 'tf-wc-note';
    const notFound = r.missing.filter((m) => this.#refusal(m) === null);
    const missing = notFound.length > 0 ? ` Not found: ${notFound.slice(0, 3).join(', ')}${notFound.length > 3 ? '…' : ''}.` : '';
    note.textContent = `Counted as texcount counts by default: words of text and headings; captions and notes apart; math, commands and their options not counted. ${r.files.length} file${r.files.length === 1 ? '' : 's'} included.${missing}`;
    box.append(note);
    const uncounted = this.uncounted(r);
    if (uncounted.length > 0) {
      const un = document.createElement('p');
      un.className = 'tf-wc-note tf-wc-uncounted';
      un.dataset.testid = 'wordcount-uncounted';
      const parts = (Object.keys(WHY) as Refusal[]).flatMap((why) => {
        const names = uncounted.filter((u) => u.why === why).map((u) => u.name);
        return names.length > 0 ? [`${names.slice(0, 3).join(', ')}${names.length > 3 ? '…' : ''} (${WHY[why]})`] : [];
      });
      un.textContent = `Some inputs were not counted: ${parts.join('; ')}.`;
      box.append(un);
    }
    if (this.#selection) {
      const sel = document.createElement('p');
      sel.className = 'tf-wc-note';
      sel.dataset.testid = 'wordcount-selection';
      sel.textContent = `Selection: ${n(words(this.#selection))} words (${n(this.#selection.captions)} in captions, ${n(this.#selection.notes)} in notes).`;
      box.append(sel);
    }
    this.#markCurrent(box);
  }

  #markCurrent(box: HTMLElement | null = this.#popup): void {
    const r = this.#result;
    if (!box || !r) return;
    const c = this.#cursor;
    const current = c ? sectionAt(r, c.file, c.line) : -1;
    for (const row of box.querySelectorAll<HTMLTableRowElement>('[data-testid=wordcount-row]')) {
      const on = Number(row.dataset.index) === current;
      row.classList.toggle('current', on);
      if (on) row.setAttribute('aria-current', 'true');
      else row.removeAttribute('aria-current');
    }
  }

  #place(): void {
    const box = this.#popup;
    if (!box) return;
    const r = this.element.getBoundingClientRect();
    const w = Math.min(420, window.innerWidth - 20);
    box.style.width = `${w}px`;
    box.style.left = `${Math.max(10, Math.min(r.left, window.innerWidth - w - 10))}px`;
    box.style.bottom = `${Math.max(10, window.innerHeight - r.top + 6)}px`;
  }
}
