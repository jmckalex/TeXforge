/**
 * Edit → Rename Label or Citation Key… (docs/11 §5, "Renaming a label or a citation key"): the
 * label, reference or citation key at the cursor, renamed in every file of the project, after a
 * preview of each change by file and line.
 *
 * Nothing here walks the project: Find in Project's search (main's worker, open buffers given as
 * they stand) finds the files where the key is written as a key (`keySearchPattern`), and the
 * key sites of each (`@texforge/editor/key-sites`, which the hover previews share) say which
 * matches are the key. The bibliographies the document names come from completion's index;
 * main says which are outside the project and reads those (shared/rename-api.ts).
 *
 * Changing is Find in Project's Replace: an open file through the editor, one undo step per file
 * (user event `replace.project`: hard wrap refills nothing); a file not open by main, inside the
 * project only, with an Undo here; the session gets the new text either way. A bibliography
 * outside the project (one other papers may share) is listed apart, unticked, and changed only if
 * the user ticks it; main then asks once more, naming the file, before it writes there.
 */

import { projectTools as edit } from '@texforge/editor';
import { BIB_FILE, keyProblem, keySearchPattern, keySiteAt, keySites, TEX_SOURCE, type KeyKind, type KeySite } from '@texforge/editor/key-sites';
import type { FileChange } from '@texforge/protocol';

import type { ProjectInfo, TexforgeApi } from '../../shared/api.ts';
import type { SearchOptions, SearchResponse } from '../../shared/project-search.ts';
import type { FileStampLike } from '../../shared/project-tools-api.ts';
import type { ToolsEditor } from './editor-access.ts';

export interface RenameHost {
  api: TexforgeApi;
  editor(): ToolsEditor | null;
  project(): ProjectInfo | null;
  /** A file not open was changed on disk by main: its new text for the session. */
  sendFiles(change: FileChange): void;
  /** Files changed on disk (the word count reads them again). */
  diskChanged(paths: string[]): void;
}

/** One place the key is written, as the preview shows it. */
interface Place {
  from: number;
  to: number;
  /** 1-based. */
  line: number;
  before: string;
  after: string;
  comment: boolean;
  role: KeySite['role'];
  where: string;
}

interface PlanFile {
  /** The project path, or the full path of a bibliography outside the project. */
  path: string;
  outside: boolean;
  bib: boolean;
  /** Open in the editor when found: its text as it stands, saved or not. */
  open: boolean;
  places: Place[];
  ticked: boolean;
  /** Outside only: the name the document gives it, and the stamp of the text read. */
  name?: string;
  stamp?: FileStampLike;
}

interface Plan {
  kind: KeyKind;
  key: string;
  files: PlanFile[];
  /** Why nothing may be renamed (the search failed, or found too much to be sure). */
  blocked: string | null;
  /** Things the user should know: files not searched, bibliographies not read. */
  notes: string[];
  /** The text of each bibliography outside the project, by path (for the new name's check). */
  outsideTexts: Map<string, string>;
}

interface Check {
  key: string;
  /** Refused: the reason (a bad character, or a name that exists). */
  error: string | null;
  warnings: string[];
}

interface UndoItem {
  path: string;
  outside: boolean;
}

const CHECK_DELAY_MS = 200;
const MAX_ROWS = 1500;

const plural = (n: number, one: string, many = `${one}s`): string => `${n.toLocaleString('en-GB')} ${n === 1 ? one : many}`;
const kindWord = (k: KeyKind): string => (k === 'label' ? 'label' : 'citation key');

function el<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string> = {}, ...children: Array<Node | string>): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') e.className = v;
    else e.setAttribute(k, v);
  }
  e.append(...children);
  return e;
}

/** Find in Project's options for the places of `key` (the pattern's lookarounds keep the match to the key itself). */
export function keySearch(key: string): SearchOptions {
  return { query: keySearchPattern(key), regex: true, matchCase: true, wholeWord: false };
}

/** The places of `key` in `text`, with their lines, for the preview. */
function placesIn(text: string, sites: readonly KeySite[]): Place[] {
  const out: Place[] = [];
  let line = 1;
  let lineStart = 0;
  let scanned = 0;
  for (const s of sites) {
    for (let nl = text.indexOf('\n', scanned); nl !== -1 && nl < s.from; nl = text.indexOf('\n', nl + 1)) {
      line++;
      lineStart = nl + 1;
      scanned = nl + 1;
    }
    let lineEnd = text.indexOf('\n', s.from);
    if (lineEnd < 0) lineEnd = text.length;
    const b0 = Math.max(lineStart, s.from - 60);
    const a1 = Math.min(lineEnd, s.to + 80);
    out.push({
      from: s.from,
      to: s.to,
      line,
      before: (b0 > lineStart ? '…' : '') + text.slice(b0, s.from).replace(/^\s+/, ''),
      after: text.slice(s.to, a1) + (a1 < lineEnd ? '…' : ''),
      comment: s.comment,
      role: s.role,
      where: s.where,
    });
  }
  return out;
}

const sitesOf = (text: string, file: string, kind: KeyKind, key: string): KeySite[] => keySites(text, file).filter((s) => s.kind === kind && s.key === key);

export class RenameKey {
  readonly element: HTMLDivElement;
  readonly #host: RenameHost;
  readonly #title: HTMLHeadingElement;
  readonly #from: HTMLElement;
  readonly #input: HTMLInputElement;
  readonly #message: HTMLDivElement;
  readonly #summary: HTMLDivElement;
  readonly #notes: HTMLDivElement;
  readonly #files: HTMLDivElement;
  readonly #outcome: HTMLDivElement;
  readonly #go: HTMLButtonElement;
  readonly #cancel: HTMLButtonElement;
  #plan: Plan | null = null;
  #check: Check | null = null;
  #timer: ReturnType<typeof setTimeout> | null = null;
  #seq = 0;
  #busy = false;
  #undo: UndoItem[] = [];

  constructor(host: RenameHost) {
    this.#host = host;
    this.#title = el('h2', { class: 'tf-rename-title' });
    this.#from = el('code', { class: 'tf-rename-old', 'data-testid': 'rename-old' });
    this.#input = el('input', { type: 'text', class: 'tf-rename-input', spellcheck: 'false', autocomplete: 'off', 'data-testid': 'rename-key-input', 'aria-label': 'New name' });
    this.#message = el('div', { class: 'tf-rename-message', 'data-testid': 'rename-message', 'aria-live': 'polite' });
    this.#summary = el('div', { class: 'tf-rename-summary', 'data-testid': 'rename-summary' });
    this.#notes = el('div', { class: 'tf-rename-notes', 'data-testid': 'rename-notes' });
    this.#files = el('div', { class: 'tf-rename-files', 'data-testid': 'rename-files' });
    this.#outcome = el('div', { class: 'tf-rename-outcome', 'data-testid': 'rename-outcome' });
    this.#outcome.hidden = true;
    this.#go = el('button', { type: 'submit', class: 'tf-find-button primary', 'data-testid': 'rename-go' }, 'Rename');
    this.#cancel = el('button', { type: 'button', class: 'tf-find-button', 'data-testid': 'rename-cancel' }, 'Cancel');
    this.#cancel.addEventListener('click', () => this.close());
    const form = el(
      'form',
      { class: 'tf-rename-box', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Rename' },
      this.#title,
      el('label', { class: 'tf-rename-row' }, this.#from, el('span', { class: 'tf-rename-arrow' }, '→'), this.#input),
      this.#message,
      this.#summary,
      this.#notes,
      this.#files,
      this.#outcome,
      el('div', { class: 'tf-rename-buttons' }, this.#cancel, this.#go),
    );
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      void this.apply();
    });
    form.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        this.close();
      }
    });
    this.#input.addEventListener('input', () => this.#schedule());
    this.element = el('div', { class: 'tf-rename-overlay', 'data-testid': 'rename-dialog' }, form);
    this.element.hidden = true;
  }

  get isOpen(): boolean {
    return !this.element.hidden;
  }

  /** For tests: what the dialog has found and checked. */
  get state(): { plan: Plan | null; check: Check | null; busy: boolean } {
    return { plan: this.#plan, check: this.#check, busy: this.#busy };
  }

  /**
   * Start from the key at the cursor of the file on screen; `notice` says why not, when there is
   * none there.
   */
  async start(notice: (text: string) => void): Promise<void> {
    if (this.isOpen) {
      this.#input.focus();
      return;
    }
    const editor = this.#host.editor();
    const file = editor?.active ?? null;
    const view = editor?.view ?? null;
    if (!editor || !file || !view || !this.#host.project()) {
      notice('Open a file and put the cursor on a label, a reference or a citation key to rename it.');
      return;
    }
    const text = view.state.doc.toString();
    const site = keySiteAt(text, view.state.selection.main.head, file);
    if (!site) {
      notice('Put the cursor on a \\label, a reference such as \\ref, a citation or a .bib entry’s key to rename it.');
      return;
    }
    this.#open(site.kind, site.key);
  }

  /**
   * Open the dialog for `key` with `to` in its field (Edit → BibTeX → Make Key, for a key that is
   * cited: the citations change with it, after the preview).
   */
  offer(kind: KeyKind, key: string, to: string): void {
    if (this.isOpen) return;
    this.#open(kind, key, to);
  }

  /** Open the dialog for this key (the tests and `start`), the field holding `to` (default: the key). */
  #open(kind: KeyKind, key: string, to = key): void {
    this.#seq++;
    this.#plan = null;
    this.#check = null;
    this.#undo = [];
    this.#busy = false;
    this.#title.textContent = kind === 'label' ? 'Rename Label' : 'Rename Citation Key';
    this.#from.textContent = key;
    this.#from.title = key;
    this.#input.value = to;
    this.#input.disabled = false;
    this.#message.textContent = '';
    this.#message.dataset.state = '';
    this.#summary.textContent = 'Finding every place it is written…';
    this.#summary.dataset.state = 'finding';
    this.#notes.replaceChildren();
    this.#files.replaceChildren();
    this.#outcome.hidden = true;
    this.#outcome.replaceChildren();
    this.#go.hidden = false;
    this.#go.disabled = true;
    this.#cancel.textContent = 'Cancel';
    this.element.hidden = false;
    this.#input.focus();
    this.#input.select();
    const mine = this.#seq;
    void this.#find(kind, key).then((plan) => {
      if (mine !== this.#seq) return;
      this.#plan = plan;
      this.#render();
      this.#schedule(0);
    });
  }

  close(): void {
    if (this.element.hidden) return;
    this.#seq++;
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = null;
    this.element.hidden = true;
    this.#files.replaceChildren();
    this.#host.editor()?.focus();
  }

  // ---------------------------------------------------------------- finding

  /** Every place `key` is written: the project's files (open ones as they stand), and the bibliographies outside it. */
  async #find(kind: KeyKind, key: string): Promise<Plan> {
    const plan: Plan = { kind, key, files: [], blocked: null, notes: [], outsideTexts: new Map() };
    const editor = this.#host.editor();
    const buffers = (editor?.buffers() ?? []).map((b) => ({ path: b.file, text: b.text }));
    let response: SearchResponse;
    try {
      response = await this.#host.api.projectTools.search({ options: keySearch(key), buffers });
    } catch (err) {
      plan.blocked = `The project could not be searched: ${(err as Error).message}`;
      return plan;
    }
    if (!response.ok) {
      plan.blocked = `The project could not be searched${response.error ? `: ${response.error}` : '.'}`;
      return plan;
    }
    if (response.truncated) plan.blocked = 'The search found more places than it can list, so not every file could be read: nothing can be renamed safely.';
    if (response.skipped.large.length > 0) plan.notes.push(`Not searched (over 2 MB): ${response.skipped.large.slice(0, 5).join(', ')}${response.skipped.large.length > 5 ? ', …' : ''}.`);
    const linked: string[] = [];
    for (const f of response.files) {
      if (f.matches.length === 0) continue;
      const bib = BIB_FILE.test(f.path);
      if (!bib && !TEX_SOURCE.test(f.path)) continue;
      if (f.outside) {
        // a link out of the project: a bibliography comes again below if the document names it
        if (!bib) linked.push(f.path);
        continue;
      }
      const open = editor?.textOf(f.path) ?? null;
      let text = open;
      if (text === null) text = (await this.#host.api.fs.read(f.path).catch(() => null))?.text ?? null;
      if (text === null) {
        plan.notes.push(`${f.path} could not be read.`);
        continue;
      }
      const sites = sitesOf(text, f.path, kind, key);
      if (sites.length === 0) continue;
      plan.files.push({ path: f.path, outside: false, bib, open: open !== null, places: placesIn(text, sites), ticked: true });
    }
    if (linked.length > 0) plan.notes.push(`Linked from outside the project, not changed: ${linked.slice(0, 5).join(', ')}${linked.length > 5 ? ', …' : ''}.`);
    if (kind === 'cite' && editor) {
      const names = await editor.bibliographyNames().catch(() => [] as string[]);
      const bibs = names.length > 0 ? await this.#host.api.rename.bibliographies(names).catch(() => []) : [];
      for (const b of bibs) {
        if (b.status === 'outside') {
          plan.outsideTexts.set(b.path, b.text);
          const sites = sitesOf(b.text, b.path, kind, key);
          if (sites.length > 0) plan.files.push({ path: b.path, outside: true, bib: true, open: false, places: placesIn(b.text, sites), ticked: false, name: b.name, stamp: b.stamp });
        } else if (b.status !== 'inside' && b.path && b.status !== 'missing') plan.notes.push(`${b.path}: ${b.message}.`);
      }
    }
    // the project's files first (the cursor's own first), then those outside
    const active = editor?.active;
    plan.files.sort((a, b) => Number(a.outside) - Number(b.outside) || Number(b.path === active) - Number(a.path === active));
    return plan;
  }

  // ---------------------------------------------------------------- the new name

  #schedule(delay = CHECK_DELAY_MS): void {
    if (this.#timer) clearTimeout(this.#timer);
    this.#check = null;
    this.#updateButton();
    this.#timer = setTimeout(() => {
      this.#timer = null;
      void this.#checkName();
    }, delay);
  }

  /** Is the name typed a valid key, and free? */
  async #checkName(): Promise<Check | null> {
    const plan = this.#plan;
    if (!plan) return null;
    const key = this.#input.value.trim();
    const mine = this.#seq;
    const check: Check = { key, error: null, warnings: [] };
    if (key === plan.key) check.error = `It is called “${key}” now: type the new name.`;
    else check.error = keyProblem(plan.kind, key);
    if (check.error === null) {
      const found = await this.#taken(plan, key);
      if (mine !== this.#seq || this.#input.value.trim() !== key) return null;
      if (found.defined.length > 0) check.error = `“${key}” is already a ${kindWord(plan.kind)}: ${found.defined.slice(0, 3).join('; ')}${found.defined.length > 3 ? '; …' : ''}. Choose another name.`;
      else {
        if (found.used.length > 0) check.warnings.push(`“${key}” is ${plan.kind === 'label' ? 'referred to' : 'cited'} already, with nothing of that name defined (${found.used.slice(0, 3).join('; ')}${found.used.length > 3 ? '; …' : ''}): after the rename those point here.`);
        if (found.commented.length > 0) check.warnings.push(`“${key}” is defined in a comment (${found.commented.slice(0, 2).join('; ')}).`);
      }
    }
    this.#check = check;
    this.#showCheck();
    return check;
  }

  /** Where the new name is written already: defined, defined in a comment, or used without a definition. */
  async #taken(plan: Plan, key: string): Promise<{ defined: string[]; commented: string[]; used: string[] }> {
    const out = { defined: [] as string[], commented: [] as string[], used: [] as string[] };
    const look = (file: string, text: string, shown: string): void => {
      for (const p of placesIn(text, sitesOf(text, file, plan.kind, key))) {
        const at = `${shown}, line ${p.line}`;
        if (p.role === 'definition') (p.comment ? out.commented : out.defined).push(at);
        else if (!p.comment) out.used.push(at);
      }
    };
    const editor = this.#host.editor();
    const buffers = (editor?.buffers() ?? []).map((b) => ({ path: b.file, text: b.text }));
    const r = await this.#host.api.projectTools.search({ options: keySearch(key), buffers }).catch(() => null);
    for (const f of r?.files ?? []) {
      if (f.matches.length === 0 || f.outside || (!BIB_FILE.test(f.path) && !TEX_SOURCE.test(f.path))) continue;
      const text = editor?.textOf(f.path) ?? (await this.#host.api.fs.read(f.path).catch(() => null))?.text ?? null;
      if (text !== null) look(f.path, text, f.path);
    }
    for (const [file, text] of plan.outsideTexts) look(file, text, file);
    // a used name only counts where nothing defines it
    if (out.defined.length > 0) out.used = [];
    return out;
  }

  // ---------------------------------------------------------------- showing

  #render(): void {
    const plan = this.#plan;
    if (!plan) return;
    this.#notes.replaceChildren(...plan.notes.map((n) => el('p', {}, n)));
    this.#notes.hidden = plan.notes.length === 0;
    if (plan.blocked) {
      this.#summary.textContent = plan.blocked;
      this.#summary.dataset.state = 'error';
      this.#files.replaceChildren();
      this.#updateButton();
      return;
    }
    const inside = plan.files.filter((f) => !f.outside);
    const outside = plan.files.filter((f) => f.outside);
    const frag = document.createDocumentFragment();
    let rows = 0;
    for (const f of inside) {
      frag.append(this.#fileGroup(f, MAX_ROWS - rows));
      rows += f.places.length;
    }
    if (outside.length > 0) {
      frag.append(
        el(
          'div',
          { class: 'tf-rename-apart', 'data-testid': 'rename-outside-head' },
          el('strong', {}, 'Outside the project'),
          ' — bibliographies other documents may share. Changed only if ticked (TeXforge asks once more before writing outside the project); documents elsewhere that cite the old key are not changed.',
        ),
      );
      for (const f of outside) {
        frag.append(this.#fileGroup(f, MAX_ROWS - rows));
        rows += f.places.length;
      }
    }
    this.#files.replaceChildren(frag);
    this.#updateSummary();
  }

  #fileGroup(f: PlanFile, room: number): HTMLElement {
    const group = el('div', { class: 'tf-rename-file', 'data-testid': 'rename-file', 'data-path': f.path, 'data-place': f.outside ? 'outside' : 'project' });
    const tick = el('input', { type: 'checkbox', 'data-testid': 'rename-tick', 'aria-label': `Change ${f.path}` });
    tick.checked = f.ticked;
    tick.addEventListener('change', () => {
      f.ticked = tick.checked;
      group.classList.toggle('unticked', !f.ticked);
      this.#updateSummary();
    });
    group.classList.toggle('unticked', !f.ticked);
    const head = el('label', { class: 'tf-rename-file-head' }, tick, el('span', { class: 'tf-rename-path', title: f.path }, f.path), el('span', { class: 'tf-find-count' }, String(f.places.length)));
    if (f.open) head.append(el('span', { class: 'tf-find-tag', title: 'Open in the editor: changed there, unsaved text included (Undo there takes it back)' }, 'open'));
    if (f.outside) head.append(el('span', { class: 'tf-find-tag', title: 'Outside the project folder' }, 'outside'));
    group.append(head);
    const list = el('div', { class: 'tf-rename-places' });
    const newKey = (): string => this.#check?.key ?? this.#input.value.trim();
    for (const p of f.places.slice(0, Math.max(0, room))) {
      const text = el('span', { class: 'tf-find-text' }, p.before, el('del', { class: 'tf-find-hit' }, this.#plan!.key), el('ins', { class: 'tf-find-ins tf-rename-new' }, newKey()), p.after);
      const row = el('div', { class: 'tf-rename-place', 'data-testid': 'rename-site', 'data-line': String(p.line), 'data-comment': String(p.comment), title: `Line ${p.line}` }, el('span', { class: 'tf-find-line' }, String(p.line)), text);
      const tags = el('span', { class: 'tf-rename-tags' }, el('span', { class: 'tf-find-tag' }, p.where.startsWith('@') || p.where.endsWith('=') || !/^[A-Za-z]+$/.test(p.where) ? p.where : `\\${p.where}`));
      if (p.comment) tags.append(el('span', { class: 'tf-find-tag tf-rename-comment', title: 'In a comment: renamed too' }, 'comment'));
      row.append(tags);
      list.append(row);
    }
    if (f.places.length > room) list.append(el('p', { class: 'tf-find-more' }, `${plural(f.places.length - Math.max(0, room), 'more place')} not shown.`));
    group.append(list);
    return group;
  }

  #updateSummary(): void {
    const plan = this.#plan;
    if (!plan || plan.blocked) return;
    const ticked = plan.files.filter((f) => f.ticked);
    const places = ticked.reduce((s, f) => s + f.places.length, 0);
    const comments = ticked.reduce((s, f) => s + f.places.filter((p) => p.comment).length, 0);
    if (plan.files.length === 0) this.#summary.textContent = `“${plan.key}” is written nowhere TeXforge can change.`;
    else
      this.#summary.textContent =
        `${plural(places, 'change')} in ${plural(ticked.length, 'file')}` +
        (comments > 0 ? `, ${comments} of them in comments (renamed too)` : '') +
        (ticked.length < plan.files.length ? ` · ${plural(plan.files.length - ticked.length, 'file')} left as ${plan.files.length - ticked.length === 1 ? 'it is' : 'they are'}` : '') +
        '.';
    this.#summary.dataset.state = 'ready';
    this.#summary.dataset.changes = String(places);
    this.#summary.dataset.files = String(ticked.length);
    this.#updateButton();
  }

  #showCheck(): void {
    const c = this.#check;
    if (!c) return;
    const words = c.error ?? c.warnings.join(' ');
    this.#message.textContent = words;
    this.#message.dataset.state = c.error ? 'error' : c.warnings.length > 0 ? 'warning' : 'ok';
    for (const ins of this.#files.querySelectorAll('.tf-rename-new')) ins.textContent = c.key;
    this.#updateButton();
  }

  #updateButton(): void {
    const plan = this.#plan;
    const c = this.#check;
    const ready = plan !== null && !plan.blocked && plan.files.some((f) => f.ticked) && c !== null && c.error === null && c.key === this.#input.value.trim();
    this.#go.disabled = !ready || this.#busy;
  }

  // ---------------------------------------------------------------- renaming

  /** Rename in every ticked file. */
  async apply(): Promise<{ changed: number; files: number; failed: string[] } | null> {
    const plan = this.#plan;
    if (this.#timer) {
      clearTimeout(this.#timer);
      this.#timer = null;
    }
    const check = this.#check?.key === this.#input.value.trim() ? this.#check : await this.#checkName();
    if (!plan || plan.blocked || !check || check.error !== null || this.#busy || this.#go.hidden) return null;
    this.#busy = true;
    this.#updateButton();
    this.#input.disabled = true;
    const editor = this.#host.editor();
    const from = plan.key;
    const to = check.key;
    let changed = 0;
    let files = 0;
    const failed: string[] = [];
    const written: string[] = [];
    const undo: UndoItem[] = [];
    for (const f of plan.files) {
      if (!f.ticked) continue;
      if (f.outside) {
        const reply = await this.#host.api.rename
          .writeBibliography({ name: f.name!, path: f.path, stamp: f.stamp!, from, to, places: f.places.map((p) => ({ from: p.from, to: p.to })) })
          .catch((err: Error) => ({ ok: false as const, path: f.path, reason: 'io' as const, message: err.message }));
        if (reply.ok) {
          changed += reply.count;
          files++;
          undo.push({ path: f.path, outside: true });
        } else if (reply.reason !== 'cancelled') failed.push(`${f.path}: ${reply.message}`);
        else failed.push(`${f.path}: not changed (you said no)`);
        continue;
      }
      const now = editor?.textOf(f.path) ?? null;
      if (editor && now !== null) {
        // open: what the buffer holds now, through the editor, one undo step
        const edits = sitesOf(now, f.path, plan.kind, from).map((s) => ({ from: s.from, to: s.to, insert: to }));
        if (edits.length > 0 && editor.replaceIn(f.path, edits, edit.REPLACE_EVENT)) {
          changed += edits.length;
          files++;
        }
        continue;
      }
      // not open: main writes it, inside the project only, each place checked to be still there
      const reply = await this.#host.api.projectTools
        .replace({ path: f.path, options: keySearch(from), replace: to.replace(/\$/g, '$$$$'), only: f.places.map((p) => ({ from: p.from, to: p.to, text: from })) })
        .catch((err: Error) => ({ path: f.path, ok: false as const, reason: 'io' as const, message: err.message }));
      if (!reply.ok) {
        failed.push(`${f.path}: ${reply.message}`);
        continue;
      }
      changed += reply.count;
      files++;
      if (reply.missed > 0) failed.push(`${f.path}: ${plural(reply.missed, 'place')} had changed since the search and ${reply.missed === 1 ? 'was' : 'were'} left alone`);
      written.push(f.path);
      undo.push({ path: f.path, outside: false });
      await this.#closedChanged(f.path, reply.bytes);
    }
    if (written.length > 0) this.#host.diskChanged(written);
    this.#busy = false;
    this.#undo = undo;
    this.#showOutcome(from, to, changed, files, failed);
    return { changed, files, failed };
  }

  /** A file not open was written by main: the session gets its new text (or the editor, if it was opened meanwhile). */
  async #closedChanged(path: string, bytes: Uint8Array): Promise<void> {
    const editor = this.#host.editor();
    if (!editor) return;
    if (editor.textOf(path) !== null) {
      const read = await this.#host.api.fs.read(path).catch(() => null);
      if (read) editor.reload(read);
      return;
    }
    const version = editor.baseVersion(path) + 1;
    editor.setBaseVersion(path, version);
    this.#host.sendFiles({ file: path, version, text: bytes });
  }

  #showOutcome(from: string, to: string, changed: number, files: number, failed: string[]): void {
    this.#go.hidden = true;
    this.#cancel.textContent = 'Done';
    const parts = [changed === 0 ? 'Nothing was renamed.' : `Renamed “${from}” to “${to}”: ${plural(changed, 'change')} in ${plural(files, 'file')}.`];
    if (changed > 0 && this.#plan?.files.some((f) => f.ticked && f.open)) parts.push('In files open in the editor, Edit → Undo there takes it back.');
    if (failed.length > 0) parts.push(`Not changed: ${failed.slice(0, 4).join('; ')}${failed.length > 4 ? '; …' : ''}.`);
    const words = el('span', { 'data-testid': 'rename-outcome-text' }, parts.join(' '));
    this.#outcome.replaceChildren(words);
    if (this.#undo.length > 0) {
      const b = el('button', { type: 'button', class: 'tf-find-button', 'data-testid': 'rename-undo', title: `Put back ${this.#undo.map((u) => u.path).join(', ')} as before` }, `Undo in ${plural(this.#undo.length, 'file')} not open`);
      b.addEventListener('click', () => void this.undo());
      this.#outcome.append(b);
    }
    this.#outcome.dataset.changed = String(changed);
    this.#outcome.hidden = false;
    this.#cancel.focus();
  }

  /** Undo the rename in the files that were not open (main wrote them). */
  async undo(): Promise<number> {
    const items = this.#undo;
    this.#undo = [];
    let restored = 0;
    const failed: string[] = [];
    const paths: string[] = [];
    for (const u of items) {
      if (u.outside) {
        const r = await this.#host.api.rename.undoBibliography(u.path).catch((err: Error) => ({ ok: false as const, path: u.path, message: err.message }));
        if (r.ok) restored++;
        else failed.push(`${u.path}: ${r.message}`);
        continue;
      }
      const r = await this.#host.api.projectTools.undoReplace(u.path).catch((err: Error) => ({ path: u.path, ok: false as const, message: err.message }));
      if (!r.ok) {
        failed.push(`${u.path}: ${r.message}`);
        continue;
      }
      restored++;
      paths.push(u.path);
      await this.#closedChanged(u.path, r.bytes);
    }
    if (paths.length > 0) this.#host.diskChanged(paths);
    this.#outcome.replaceChildren(el('span', { 'data-testid': 'rename-outcome-text' }, failed.length === 0 ? `Undone in ${plural(restored, 'file')}.` : `Undone in ${plural(restored, 'file')}; not undone: ${failed.join('; ')}.`));
    return restored;
  }
}
