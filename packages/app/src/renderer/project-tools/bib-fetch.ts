/**
 * Insert → References → Add Entry from DOI or arXiv… (docs/09 §7, "Bibliography files"): one
 * field for a DOI or an arXiv ID in any common form; Fetch asks main, which sends that ID alone to
 * doi.org or arXiv (main/bib-fetch.ts); the entry is shown exactly as it will be added, with its
 * key (`nash1950equilibrium`, or as the user's patterns say: Settings → Bibliography Files; clear
 * of every key in the project's `.bib` files) and the file's
 * own layout; Add puts it in.
 *
 * - In a `.bib` file: after the entry at the cursor, or at the end, one undo step of the buffer.
 * - In a `.tex` file: into the document's bibliography (a choice when it names several), opened
 *   in a tab and changed in its buffer, never on disk; then a citation at the cursor, with the
 *   command the document last used. A bibliography TeXforge does not edit (outside the project,
 *   missing, none named): the entry goes on the clipboard, and the notice says so.
 * - The same paper already in a `.bib` file (by DOI or arXiv ID): nothing is added; the dialog
 *   names its key and offers to cite it, or to go to it.
 * - An arXiv paper with a published version: Use Published Version fetches its DOI instead and
 *   keeps the arXiv fields.
 */

import './bib-fetch.css';

import {
  entryForFile,
  fetchedIds,
  fetchedKeyFields,
  findDuplicate,
  insertionFor,
  lookupRequest,
  makeKey,
  parseWorkId,
  scanBib,
  workIdText,
  type FetchedEntry,
  type FormatField,
  type KeyPatterns,
  type WorkId,
} from '@texforge/editor/bibfile';
import { BIB_FILE, TEX_SOURCE } from '@texforge/editor/key-sites';

import type { ProjectInfo, TexforgeApi } from '../../shared/api.ts';
import type { RenameBib } from '../../shared/rename-api.ts';
import { citeCommandBefore, idSearch, keyOfMatch, keySearch, lineColumn } from './bib-fetch-plan.ts';
import type { ToolsEditor } from './editor-access.ts';

export interface BibFetchHost {
  api: TexforgeApi;
  editor(): ToolsEditor | null;
  project(): ProjectInfo | null;
  /** Open a project file if need be and put the cursor there (1-based line and column). */
  reveal(file: string, line: number, column: number): void | Promise<void>;
  /** The user's patterns for keys (the `bib` settings). */
  keyPatterns?(): KeyPatterns | undefined;
}

type Phase = 'input' | 'fetching' | 'preview' | 'duplicate';

/** Where the entry may go. */
interface Target {
  /** The project path (inside), the full path (outside), or the name the document gives. */
  path: string;
  place: 'inside' | 'outside' | 'missing' | 'other';
  /** The file's text as it stands ('' when there is none). */
  text: string;
}

interface Duplicate {
  key: string;
  file: string;
  outside: boolean;
  from: number;
  line: number;
  column: number;
  /** The entry as written there. */
  text: string;
}

/** What one fetch found, and where things stood when it was made. */
interface Found {
  input: string;
  id: WorkId;
  host: string;
  entry: FetchedEntry;
  mode: 'bib' | 'tex';
  file: string;
  cursor: { anchor: number; head: number };
  targets: Target[];
  taken: Set<string>;
  duplicate: Duplicate | null;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string> = {}, ...children: Array<Node | string>): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') e.className = v;
    else e.setAttribute(k, v);
  }
  e.append(...children);
  return e;
}

/** Copy text: the async clipboard where allowed, else through a hidden field. */
async function copyText(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    return;
  } catch {
    // below
  }
  const ta = el('textarea', { class: 'offscreen', 'aria-hidden': 'true' });
  ta.value = text;
  document.body.append(ta);
  ta.select();
  document.execCommand('copy');
  ta.remove();
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

export class BibFetch {
  readonly element: HTMLDivElement;
  readonly #host: BibFetchHost;
  readonly #input: HTMLInputElement;
  readonly #fetch: HTMLButtonElement;
  readonly #hint: HTMLDivElement;
  readonly #message: HTMLDivElement;
  readonly #targetRow: HTMLLabelElement;
  readonly #target: HTMLSelectElement;
  readonly #preview: HTMLPreElement;
  readonly #note: HTMLDivElement;
  readonly #cancel: HTMLButtonElement;
  readonly #other: HTMLButtonElement;
  readonly #add: HTMLButtonElement;
  #phase: Phase = 'input';
  #found: Found | null = null;
  /** The entry as shown (and as Add puts it in). */
  #shown: { key: string; text: string } | null = null;
  #seq = 0;
  #notice: (text: string) => void = () => undefined;

  constructor(host: BibFetchHost) {
    this.#host = host;
    this.#input = el('input', {
      type: 'text',
      class: 'tf-rename-input',
      spellcheck: 'false',
      autocomplete: 'off',
      placeholder: '10.1073/pnas.36.1.48, arXiv:2101.01234, or an address with either',
      'data-testid': 'bib-fetch-input',
      'aria-label': 'DOI or arXiv ID',
    });
    this.#fetch = el('button', { type: 'button', class: 'tf-find-button', 'data-testid': 'bib-fetch-go' }, 'Fetch');
    this.#hint = el('div', { class: 'tf-bibfetch-hint', 'data-testid': 'bib-fetch-hint' });
    this.#message = el('div', { class: 'tf-rename-message', 'data-testid': 'bib-fetch-message', 'aria-live': 'polite' });
    this.#target = el('select', { class: 'tf-bibfetch-select', 'data-testid': 'bib-fetch-target' });
    this.#targetRow = el('label', { class: 'tf-bibfetch-target' }, 'Add to ', this.#target);
    this.#preview = el('pre', { class: 'tf-bibfetch-preview', 'data-testid': 'bib-fetch-preview', tabindex: '0', 'aria-label': 'The entry' });
    this.#note = el('div', { class: 'tf-bibfetch-note', 'data-testid': 'bib-fetch-note' });
    this.#cancel = el('button', { type: 'button', class: 'tf-find-button', 'data-testid': 'bib-fetch-cancel' }, 'Cancel');
    this.#other = el('button', { type: 'button', class: 'tf-find-button', 'data-testid': 'bib-fetch-other' });
    this.#add = el('button', { type: 'submit', class: 'tf-find-button primary', 'data-testid': 'bib-fetch-add' }, 'Add');
    const form = el(
      'form',
      { class: 'tf-rename-box tf-bibfetch-box', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Add Entry from DOI or arXiv' },
      el('h2', { class: 'tf-rename-title' }, 'Add Entry from DOI or arXiv'),
      el('div', { class: 'tf-rename-row' }, this.#input, this.#fetch),
      this.#hint,
      this.#message,
      this.#targetRow,
      this.#preview,
      this.#note,
      el('div', { class: 'tf-rename-buttons' }, this.#cancel, this.#other, this.#add),
    );
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      void this.#submit();
    });
    form.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        this.close();
      }
    });
    this.#input.addEventListener('input', () => this.#typed());
    this.#fetch.addEventListener('click', () => void this.#lookUp(this.#input.value));
    this.#cancel.addEventListener('click', () => this.close());
    this.#other.addEventListener('click', () => void this.#otherAction());
    this.#target.addEventListener('change', () => this.#showEntry());
    this.element = el('div', { class: 'tf-rename-overlay', 'data-testid': 'bib-fetch-dialog' }, form);
    this.element.hidden = true;
  }

  get isOpen(): boolean {
    return !this.element.hidden;
  }

  /** For tests: where the dialog is. */
  get state(): { phase: Phase; key: string | null; entry: string | null; duplicate: string | null; targets: string[] } {
    return { phase: this.#phase, key: this.#shown?.key ?? null, entry: this.#shown?.text ?? null, duplicate: this.#found?.duplicate?.key ?? null, targets: this.#found?.targets.map((t) => t.path) ?? [] };
  }

  /** Open the dialog over a `.bib` or `.tex` file; `notice` says why not, and what was done. */
  start(notice: (text: string) => void): void {
    this.#notice = notice;
    if (this.isOpen) {
      this.#input.focus();
      return;
    }
    const editor = this.#host.editor();
    const file = editor?.active ?? null;
    if (!editor || !file || !editor.view || !this.#host.project() || !(BIB_FILE.test(file) || TEX_SOURCE.test(file))) {
      notice('Open a .bib or .tex file of the project to add an entry from a DOI or an arXiv ID.');
      return;
    }
    this.#seq++;
    this.#found = null;
    this.#shown = null;
    // a DOI or arXiv ID selected in the text is the field's start
    const { state } = editor.view as unknown as { state: { doc: { toString(): string }; selection: { main: { from: number; to: number } } } };
    const sel = state.selection.main;
    const picked = sel.to > sel.from && sel.to - sel.from < 300 ? state.doc.toString().slice(sel.from, sel.to) : '';
    this.#input.value = picked && parseWorkId(picked) ? picked.trim() : '';
    this.#setPhase('input');
    this.element.hidden = false;
    this.#input.focus();
    this.#input.select();
  }

  close(): void {
    if (this.element.hidden) return;
    this.#seq++;
    this.element.hidden = true;
    this.#found = null;
    this.#shown = null;
    this.#preview.textContent = '';
    this.#host.editor()?.focus();
  }

  // ---------------------------------------------------------------- the phases

  #setPhase(phase: Phase, message = '', tone: 'error' | 'warning' | 'info' | '' = ''): void {
    this.#phase = phase;
    this.#message.textContent = message;
    this.#message.dataset.state = tone;
    this.#input.disabled = phase === 'fetching';
    this.#fetch.disabled = phase === 'fetching';
    const shows = phase === 'preview' || phase === 'duplicate';
    this.#preview.hidden = !shows;
    this.#note.hidden = !shows;
    this.#add.hidden = phase !== 'preview';
    this.#targetRow.hidden = !(phase === 'preview' && (this.#found?.targets.length ?? 0) > 1);
    if (!shows) {
      this.#preview.textContent = '';
      this.#note.textContent = '';
      this.#other.hidden = true;
    }
    this.#typedHint();
  }

  /** The hint under the field: what will be sent, and where. */
  #typedHint(): void {
    const id = parseWorkId(this.#input.value);
    this.#hint.dataset.state = id ? 'id' : '';
    if (!id) {
      this.#hint.textContent = this.#input.value.trim() === '' ? 'TeXforge sends only the DOI or arXiv ID, to doi.org or arxiv.org.' : 'Not a DOI or an arXiv ID yet.';
      return;
    }
    const { host } = lookupRequest(id);
    this.#hint.replaceChildren(id.kind === 'doi' ? 'DOI ' : 'arXiv ', el('code', {}, workIdText(id)), ` — only this is sent, to ${host}.`);
  }

  #typed(): void {
    if ((this.#phase === 'preview' || this.#phase === 'duplicate') && this.#input.value !== this.#found?.input) this.#setPhase('input');
    else this.#typedHint();
  }

  async #submit(): Promise<void> {
    if (this.#phase === 'fetching') return;
    if (this.#phase === 'preview' && this.#input.value === this.#found?.input) return this.#addEntry();
    if (this.#phase === 'duplicate' && this.#input.value === this.#found?.input) return this.#otherAction();
    return this.#lookUp(this.#input.value);
  }

  // ---------------------------------------------------------------- fetching

  async #lookUp(input: string, extra: readonly FormatField[] = []): Promise<void> {
    const id = parseWorkId(input);
    if (!id) {
      this.#setPhase('input', 'That is not a DOI or an arXiv ID. A DOI starts with 10. (10.1073/pnas.36.1.48); an arXiv ID looks like 2101.01234 or hep-th/9901001.', 'error');
      this.#input.focus();
      return;
    }
    const mine = ++this.#seq;
    const { host } = lookupRequest(id);
    this.#setPhase('fetching', `Asking ${host} for ${workIdText(id)}…`, 'info');
    const reply = await this.#host.api.bibFetch.fetch(input).catch((err: Error) => ({ ok: false as const, why: 'unexpected' as const, message: err.message }));
    if (mine !== this.#seq) return;
    if (!reply.ok) {
      this.#setPhase('input', reply.message, 'error');
      this.#input.focus();
      return;
    }
    const entry = extra.length > 0 ? withFields(reply.entry, extra) : reply.entry;
    const found = await this.#gather(input, reply.id, reply.host, entry).catch(() => null);
    if (mine !== this.#seq) return;
    if (!found) {
      this.#setPhase('input', 'The file on screen changed: try again.', 'error');
      return;
    }
    this.#found = found;
    this.#fillTargets();
    this.#setPhase(found.duplicate ? 'duplicate' : 'preview');
    this.#showEntry();
  }

  /** Where the entry may go, the keys it must not take, and the same paper if a `.bib` file has it. */
  async #gather(input: string, id: WorkId, host: string, entry: FetchedEntry): Promise<Found> {
    const editor = this.#host.editor();
    const file = editor?.active ?? null;
    if (!editor || !file || !editor.view) throw new Error('no file');
    const view = editor.view as unknown as { state: { selection: { main: { anchor: number; head: number } } } };
    const cursor = { anchor: view.state.selection.main.anchor, head: view.state.selection.main.head };
    const mode = BIB_FILE.test(file) ? 'bib' : 'tex';
    const buffers = editor.buffers().map((b) => ({ path: b.file, text: b.text }));
    // the bibliographies the documents name: outside ones read by main, for keys and duplicates
    const names = await editor.bibliographyNames().catch(() => [] as string[]);
    const named: RenameBib[] = names.length > 0 ? await this.#host.api.rename.bibliographies(names).catch(() => []) : [];
    const outside = new Map<string, string>();
    for (const b of named) if (b.status === 'outside') outside.set(b.path, b.text);

    const targets: Target[] = [];
    if (mode === 'bib') targets.push({ path: file, place: 'inside', text: editor.textOf(file) ?? '' });
    else {
      for (const b of named) {
        if (b.status === 'inside') targets.push({ path: b.path, place: 'inside', text: editor.textOf(b.path) ?? (await this.#host.api.fs.read(b.path).catch(() => null))?.text ?? '' });
        else if (b.status === 'outside') targets.push({ path: b.path, place: 'outside', text: b.text });
        else targets.push({ path: b.path ?? b.name, place: b.status === 'missing' ? 'missing' : 'other', text: '' });
      }
    }

    const textOf = async (path: string): Promise<string | null> => editor.textOf(path) ?? (await this.#host.api.fs.read(path).catch(() => null))?.text ?? null;
    const search = (options: ReturnType<typeof keySearch>) => this.#host.api.projectTools.search({ options, buffers }).catch(() => null);
    // keys like the new one, in the project's .bib files and those outside it
    const base = makeKey(fetchedKeyFields(entry), undefined, this.#host.keyPatterns?.());
    const taken = new Set<string>();
    const keys = await search(keySearch(base));
    for (const f of keys?.files ?? []) if (BIB_FILE.test(f.path)) for (const m of f.matches) taken.add(keyOfMatch(m.text) ?? '');
    for (const text of outside.values()) for (const e of scanBib(text).entries) if (e.key.toLowerCase().startsWith(base.toLowerCase())) taken.add(e.key);
    taken.delete('');

    // the same paper, by DOI or arXiv ID
    const ids = fetchedIds(entry);
    ids.add(id.kind === 'doi' ? `doi:${id.doi.toLowerCase()}` : `arxiv:${id.id.toLowerCase()}`);
    let duplicate: Duplicate | null = null;
    const look = (path: string, text: string, isOutside: boolean): boolean => {
      const e = findDuplicate(scanBib(text), ids);
      if (!e) return false;
      duplicate = { key: e.key, file: path, outside: isOutside, from: e.keyFrom, ...lineColumn(text, e.keyFrom), text: text.slice(e.from, e.to) };
      return true;
    };
    const query = idSearch(ids);
    const hits = query ? await search(query) : null;
    // the file on screen first
    const files = (hits?.files ?? []).filter((f) => BIB_FILE.test(f.path) && !f.outside).sort((a, b) => Number(b.path === file) - Number(a.path === file));
    for (const f of files) {
      const text = await textOf(f.path);
      if (text !== null && look(f.path, text, false)) break;
    }
    if (!duplicate) for (const [path, text] of outside) if (look(path, text, true)) break;
    return { input, id, host, entry, mode, file, cursor, targets, taken, duplicate };
  }

  #fillTargets(): void {
    const f = this.#found;
    this.#target.replaceChildren();
    if (!f) return;
    const label = (t: Target): string => (t.place === 'inside' ? t.path : t.place === 'outside' ? `${t.path} (outside the project)` : `${t.path} (not found)`);
    f.targets.forEach((t, i) => this.#target.append(el('option', { value: String(i) }, label(t))));
    const first = f.targets.findIndex((t) => t.place === 'inside');
    this.#target.value = String(Math.max(0, first));
  }

  #chosen(): Target | null {
    const f = this.#found;
    return f?.targets[Number(this.#target.value)] ?? f?.targets[0] ?? null;
  }

  /** The preview: the entry as it will be added to the chosen file, or the one already there. */
  #showEntry(): void {
    const f = this.#found;
    if (!f) return;
    const target = this.#chosen();
    const { key, text } = entryForFile(f.entry, target?.text ?? '', f.taken, this.#host.keyPatterns?.());
    this.#shown = { key, text };
    this.#preview.textContent = text;
    this.#other.hidden = true;
    const cite = `\\${citeCommandBefore(this.#host.editor()?.textOf(f.file) ?? '', f.cursor.head)}{${key}}`;
    if (f.duplicate) {
      const d = f.duplicate;
      this.#message.dataset.state = 'warning';
      this.#message.textContent = `${d.file} already has this paper, as ${d.key}: nothing is added.`;
      this.#note.textContent = f.mode === 'tex' ? `Cite It puts \\cite{${d.key}} at the cursor.` : `Go to It shows that entry.`;
      this.#preview.textContent = d.text;
      this.#other.textContent = f.mode === 'tex' ? 'Cite It' : 'Go to It';
      this.#other.hidden = false;
      this.#other.dataset.action = f.mode === 'tex' ? 'cite' : 'go';
      this.#other.focus();
      return;
    }
    let note: string;
    let button = 'Add';
    if (f.mode === 'bib') {
      const holder = scanBib(target?.text ?? '').entries.find((e) => e.from <= f.cursor.head && f.cursor.head <= e.to);
      note = holder ? `Goes after ${holder.key || 'the entry at the cursor'}.` : `Goes at the end of ${f.file}.`;
    } else if (!target) {
      note = `The document names no .bib file (\\bibliography or \\addbibresource), so Copy puts the entry on the clipboard, and ${cite} goes at the cursor.`;
      button = 'Copy and Cite';
    } else if (target.place === 'inside') {
      note = `Goes at the end of ${target.path}, opened in a tab (save it as usual); ${cite} goes at the cursor.`;
    } else {
      const why = target.place === 'outside' ? 'is outside the project folder, where TeXforge does not write' : 'is not there';
      note = `${target.path} ${why}: the entry goes on the clipboard for you to paste, and ${cite} at the cursor.`;
      button = 'Copy and Cite';
    }
    this.#note.textContent = note;
    this.#add.textContent = button;
    // an arXiv paper with a published version: offer that one
    if (f.id.kind === 'arxiv' && f.entry.doi) {
      this.#other.textContent = 'Use Published Version';
      this.#other.title = `Fetch the published version, DOI ${f.entry.doi}, from doi.org, keeping the arXiv fields`;
      this.#other.dataset.action = 'published';
      this.#other.hidden = false;
    }
    this.#add.focus();
  }

  async #otherAction(): Promise<void> {
    const f = this.#found;
    if (!f) return;
    const action = this.#other.dataset.action;
    if (action === 'published' && f.entry.doi) {
      const keep = f.entry.fields.filter((x) => x.name === 'eprint' || x.name === 'archiveprefix' || x.name === 'primaryclass');
      this.#input.value = f.entry.doi;
      return this.#lookUp(f.entry.doi, keep);
    }
    const d = f.duplicate;
    if (!d) return;
    const editor = this.#host.editor();
    this.close();
    if (action === 'cite') {
      editor?.dispatchTo(f.file, { selection: f.cursor });
      editor?.cite([d.key], citeCommandBefore(editor.textOf(f.file) ?? '', f.cursor.head));
    } else if (!d.outside) {
      await this.#host.reveal(d.file, d.line, d.column);
      editor?.dispatchTo(d.file, { selection: { anchor: d.from, head: d.from + d.key.length }, scrollIntoView: true });
    } else this.#notice(`${d.key} is in ${d.file}, outside the project.`);
  }

  // ---------------------------------------------------------------- adding

  async #addEntry(): Promise<void> {
    const f = this.#found;
    const editor = this.#host.editor();
    if (!f || !editor || !this.#shown) return;
    const target = this.#chosen();
    const notice = this.#notice;
    if (f.mode === 'bib') {
      const text = editor.textOf(f.file);
      if (text === null) return this.#setPhase('input', `${f.file} is no longer open.`, 'error');
      const head = editor.active === f.file && editor.view ? (editor.view as unknown as { state: { selection: { main: { head: number } } } }).state.selection.main.head : f.cursor.head;
      this.#insertInto(editor, f, f.file, text, head);
      this.close();
      return;
    }
    const command = citeCommandBefore(editor.textOf(f.file) ?? '', f.cursor.head);
    if (!target || target.place !== 'inside') {
      const { key, text } = this.#shown;
      await copyText(text + '\n');
      this.close();
      editor.dispatchTo(f.file, { selection: f.cursor });
      editor.cite([key], command);
      notice(!target ? `${key} is on the clipboard: the document names no .bib file to add it to. It is cited at the cursor.` : `${key} is on the clipboard, for you to paste into ${target.path}, which TeXforge does not change${target.place === 'outside' ? ' (it is outside the project folder)' : ''}. It is cited at the cursor.`);
      return;
    }
    // the bibliography in a tab, changed in its buffer; then back to the document for the citation
    const shown = this.#shown;
    this.close();
    await this.#host.reveal(target.path, 1, 1);
    for (let i = 0; i < 100 && editor.textOf(target.path) === null; i++) await sleep(30);
    const text = editor.textOf(target.path);
    if (text === null) {
      await copyText(shown.text + '\n');
      notice(`TeXforge could not open ${target.path}: ${shown.key} is on the clipboard instead.`);
      return;
    }
    const key = this.#insertInto(editor, f, target.path, text, null);
    const at = lineColumn(editor.textOf(f.file) ?? '', f.cursor.head);
    await this.#host.reveal(f.file, at.line, at.column);
    for (let i = 0; i < 100 && editor.active !== f.file; i++) await sleep(30);
    editor.dispatchTo(f.file, { selection: f.cursor });
    editor.cite([key], command);
    notice(`${key} is added to ${target.path} (not saved yet) and cited here.`);
  }

  /** The entry into a buffer, after the entry at `at` or at the end, as one undo step; its key selected. */
  #insertInto(editor: ToolsEditor, f: Found, file: string, text: string, at: number | null): string {
    const { key, layout, text: entryText } = entryForFile(f.entry, text, f.taken, this.#host.keyPatterns?.());
    const ins = insertionFor(text, at, entryText, layout);
    editor.insertInto(file, ins.from, ins.insert);
    const keyFrom = ins.entryFrom + entryText.indexOf('{') + 1;
    editor.dispatchTo(file, { selection: { anchor: keyFrom, head: keyFrom + key.length }, scrollIntoView: true });
    return key;
  }
}

/** A fetched entry with fields it lacks added (the arXiv fields kept on the published version). */
function withFields(e: FetchedEntry, extra: readonly FormatField[]): FetchedEntry {
  const add = extra.filter((x) => !e.fields.some((f) => f.name === x.name));
  return { ...e, fields: [...e.fields, ...add], arxiv: e.arxiv || (extra.find((x) => x.name === 'eprint')?.value ?? '') };
}
