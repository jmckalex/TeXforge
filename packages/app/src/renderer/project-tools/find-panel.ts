/**
 * Find in Project (handover/project-tools.md; docs/11 §5): the side bar's Search panel.
 *
 * The search runs in a worker thread of main (main/project-tools/search-worker.ts) over the
 * project's text files, with the editor's buffers given in place of the disk, so unsaved text is
 * what is searched; typing in the query waits for a pause and never costs the source editor a
 * keystroke. Results are grouped by file, each match in its line; with a replacement, each row
 * shows what it becomes (the preview).
 *
 * Replacing: in a file open in the editor, through the editor's document, as one undo step per
 * file (user event `replace.project`, which the hard wrap leaves alone: nothing is refilled); in
 * a file not open, by main, inside the project only (never a file whose real path is outside
 * it), with an Undo here for the last replacement. The session gets the new text either way.
 */

import type { FileChange } from '@texforge/protocol';
import { projectTools as edit } from '@texforge/editor';

import type { ProjectInfo, TexforgeApi } from '../../shared/api.ts';
import { replacementEdits, SEARCH_LIMITS, type ExpectedMatch, type FileResult, type Match, type SearchOptions, type SearchResponse } from '../../shared/project-search.ts';
import type { ReplaceReply } from '../../shared/project-tools-api.ts';
import type { ToolsEditor } from './editor-access.ts';

const SEARCH_DELAY_MS = 250;
/** Rows drawn at most (the count says how many there are). */
const MAX_ROWS = 1500;

export interface FindHost {
  api: TexforgeApi;
  editor(): ToolsEditor | null;
  project(): ProjectInfo | null;
  /** Open the file if needed and select [from, to) near `line` (1-based). */
  revealMatch(file: string, m: Match): void;
  /** A file not open was changed on disk by main: its new text for the session. */
  sendFiles(change: FileChange): void;
  /** Files changed on disk (the word count reads them again). */
  diskChanged(paths: string[]): void;
}

interface UndoBatch {
  paths: string[];
  label: string;
}

const MB = (b: number): string => `${Math.round(b / (1024 * 1024))} MB`;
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

export class FindPanel {
  readonly element: HTMLDivElement;
  readonly #host: FindHost;
  readonly #query: HTMLInputElement;
  readonly #replace: HTMLInputElement;
  readonly #regex: HTMLInputElement;
  readonly #case: HTMLInputElement;
  readonly #word: HTMLInputElement;
  readonly #summary: HTMLDivElement;
  readonly #note: HTMLDivElement;
  readonly #confirm: HTMLDivElement;
  readonly #undoBar: HTMLDivElement;
  readonly #results: HTMLDivElement;
  readonly #replaceAll: HTMLButtonElement;
  #timer: ReturnType<typeof setTimeout> | null = null;
  #seq = 0;
  #last: { options: SearchOptions; replace: string; response: SearchResponse } | null = null;
  #undo: UndoBatch | null = null;
  /** For tests: searches finished, and the time of the last (ms, in main's worker). */
  readonly stats = { searches: 0, lastMs: 0 };

  constructor(host: FindHost) {
    this.#host = host;
    this.#query = el('input', { type: 'search', class: 'tf-find-input', placeholder: 'Find in project', 'data-testid': 'find-query', 'aria-label': 'Find in project', spellcheck: 'false' });
    this.#replace = el('input', { type: 'text', class: 'tf-find-input', placeholder: 'Replace with', 'data-testid': 'find-replace', 'aria-label': 'Replace with', spellcheck: 'false' });
    const box = (testId: string, label: string, title: string): [HTMLLabelElement, HTMLInputElement] => {
      const input = el('input', { type: 'checkbox', 'data-testid': testId });
      const l = el('label', { class: 'tf-find-opt', title }, input, label);
      input.addEventListener('change', () => this.schedule(0));
      return [l, input];
    };
    const [regexL, regex] = box('find-regex', '.*', 'Regular expression (JavaScript syntax; $1 and $<name> in the replacement)');
    const [caseL, matchCase] = box('find-case', 'Aa', 'Match case');
    const [wordL, word] = box('find-word', 'W', 'Whole words only');
    this.#regex = regex;
    this.#case = matchCase;
    this.#word = word;
    this.#replaceAll = el('button', { type: 'button', class: 'tf-find-button', 'data-testid': 'find-replace-all', title: 'Replace every match shown, after a preview' }, 'Replace All…');
    this.#replaceAll.addEventListener('click', () => this.#confirmAll());
    this.#summary = el('div', { class: 'tf-find-summary', 'data-testid': 'find-summary', 'aria-live': 'polite' });
    this.#note = el('div', { class: 'tf-find-note', 'data-testid': 'find-note' });
    this.#note.hidden = true;
    this.#confirm = el('div', { class: 'tf-find-confirm', 'data-testid': 'find-confirm' });
    this.#confirm.hidden = true;
    this.#undoBar = el('div', { class: 'tf-find-undo', 'data-testid': 'find-undo-bar' });
    this.#undoBar.hidden = true;
    this.#results = el('div', { class: 'tf-find-results', 'data-testid': 'find-results', role: 'tree' });
    const limits = el(
      'p',
      { class: 'tf-find-limits' },
      `Searches the project’s text files (open files as they are in the editor). Not searched: build output, binary files, files over ${MB(SEARCH_LIMITS.maxFileBytes)}; at most ${SEARCH_LIMITS.maxFiles.toLocaleString('en-GB')} files and ${SEARCH_LIMITS.maxMatches.toLocaleString('en-GB')} matches.`,
    );
    this.element = el(
      'div',
      { class: 'tf-find', 'data-testid': 'find-panel' },
      el('div', { class: 'tf-find-fields' }, this.#query, this.#replace, el('div', { class: 'tf-find-row' }, regexL, caseL, wordL, el('span', { class: 'tf-find-spacer' }), this.#replaceAll)),
      this.#summary,
      this.#note,
      this.#confirm,
      this.#undoBar,
      this.#results,
      limits,
    );
    this.#query.addEventListener('input', () => this.schedule());
    this.#replace.addEventListener('input', () => this.schedule());
    for (const input of [this.#query, this.#replace]) {
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          this.schedule(0);
        } else if (e.key === 'Escape') {
          e.preventDefault();
          this.#host.editor()?.focus();
        }
      });
    }
    this.#show(null);
  }

  /** Put the cursor in the query (with `initial` as the query, if given) and search. */
  focus(initial?: string): void {
    if (initial !== undefined && initial !== '' && !initial.includes('\n') && initial.length <= 200) {
      this.#query.value = initial;
      this.schedule(0);
    }
    this.#query.focus();
    this.#query.select();
  }

  get options(): SearchOptions {
    return { query: this.#query.value, regex: this.#regex.checked, matchCase: this.#case.checked, wholeWord: this.#word.checked };
  }

  get lastResponse(): SearchResponse | null {
    return this.#last?.response ?? null;
  }

  /** Search again after `delay` (typing in the fields waits for a pause). */
  schedule(delay = SEARCH_DELAY_MS): void {
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = setTimeout(() => {
      this.#timer = null;
      void this.search();
    }, delay);
  }

  /** The project changed: clear the results. */
  reset(): void {
    this.#last = null;
    this.#undo = null;
    this.#undoBar.hidden = true;
    this.#confirm.hidden = true;
    this.#show(null);
    if (this.#query.value) this.schedule(0);
  }

  async search(): Promise<SearchResponse | null> {
    const options = this.options;
    const replace = this.#replace.value;
    const mine = ++this.#seq;
    this.#confirm.hidden = true;
    if (options.query === '' || !this.#host.project()) {
      this.#last = null;
      this.#show(null);
      return null;
    }
    const editor = this.#host.editor();
    const buffers = (editor?.buffers() ?? []).map((b) => ({ path: b.file, text: b.text }));
    void this.#host.api.projectTools.cancelSearch();
    this.#summary.dataset.state = 'searching';
    let response: SearchResponse;
    try {
      response = await this.#host.api.projectTools.search({ options, replace, buffers });
    } catch (err) {
      if (mine !== this.#seq) return null;
      response = { ok: false, error: (err as Error).message, files: [], searched: 0, skipped: { large: [], binary: 0, unreadable: 0 }, matches: 0, truncated: false, outsideRefs: [], readsOutside: false, ms: 0 };
    }
    if (mine !== this.#seq) return null;
    this.stats.searches++;
    this.stats.lastMs = response.ms;
    this.#last = { options, replace, response };
    this.#show(response);
    return response;
  }

  // ---------------------------------------------------------------- showing results

  #show(r: SearchResponse | null): void {
    this.#summary.dataset.state = 'idle';
    this.#results.replaceChildren();
    this.#note.hidden = true;
    if (!r) {
      this.#summary.textContent = this.#query.value === '' ? '' : this.#host.project() ? '' : 'No project open.';
      this.#summary.dataset.matches = '0';
      this.#replaceAll.disabled = true;
      return;
    }
    if (!r.ok && r.error) {
      this.#summary.textContent = r.error;
      this.#summary.dataset.state = 'error';
      this.#summary.dataset.matches = '0';
      this.#replaceAll.disabled = true;
      return;
    }
    const skipped: string[] = [];
    if (r.skipped.large.length > 0) skipped.push(`${plural(r.skipped.large.length, 'file')} over ${MB(SEARCH_LIMITS.maxFileBytes)}`);
    if (r.skipped.binary > 0) skipped.push(`${plural(r.skipped.binary, 'binary file')}`);
    if (r.skipped.unreadable > 0) skipped.push(`${plural(r.skipped.unreadable, 'unreadable file')}`);
    const files = r.files.filter((f) => f.matches.length > 0);
    this.#summary.textContent =
      (r.matches === 0 ? 'No matches' : `${plural(r.matches, 'match', 'matches')}${r.truncated ? '+' : ''} in ${plural(files.length, 'file')}`) +
      ` · ${plural(r.searched, 'file')} searched in ${Math.max(1, Math.round(r.ms))} ms` +
      (skipped.length > 0 ? ` · skipped: ${skipped.join(', ')}` : '') +
      (r.truncated ? ' · more matches than shown' : '');
    this.#summary.title = r.skipped.large.length > 0 ? `Over the size limit: ${r.skipped.large.slice(0, 10).join(', ')}` : '';
    this.#summary.dataset.matches = String(r.matches);
    this.#summary.dataset.files = String(files.length);
    this.#replaceAll.disabled = files.every((f) => f.outside) || r.matches === 0;

    const outsideFiles = files.filter((f) => f.outside);
    if (r.outsideRefs.length > 0 || outsideFiles.length > 0) {
      const parts: string[] = [];
      if (r.outsideRefs.length > 0) {
        const list = r.outsideRefs.slice(0, 3).join(', ') + (r.outsideRefs.length > 3 ? ', …' : '');
        parts.push(`This document reads ${plural(r.outsideRefs.length, 'file')} outside the project folder (${list}); ${r.outsideRefs.length === 1 ? 'it is' : 'they are'} not searched here.`);
      }
      if (outsideFiles.length > 0) parts.push(`${plural(outsideFiles.length, 'linked file')} with matches ${outsideFiles.length === 1 ? 'is' : 'are'} outside the project folder: shown, never changed.`);
      parts.push('Replace changes files inside the project only.');
      this.#note.textContent = parts.join(' ');
      this.#note.hidden = false;
    }

    let rows = 0;
    const frag = document.createDocumentFragment();
    for (const f of files) {
      if (rows >= MAX_ROWS) break;
      frag.append(this.#fileGroup(f, r, MAX_ROWS - rows));
      rows += f.matches.length;
    }
    if (rows > MAX_ROWS) frag.append(el('p', { class: 'tf-find-more' }, `${plural(r.matches - MAX_ROWS, 'more match', 'more matches')} not shown: narrow the search.`));
    this.#results.append(frag);
  }

  #fileGroup(f: FileResult, r: SearchResponse, room: number): HTMLElement {
    const open = this.#host.editor()?.textOf(f.path) != null;
    const group = el('div', { class: 'tf-find-file', 'data-testid': 'find-file', 'data-path': f.path, role: 'treeitem', 'aria-expanded': 'true' });
    const name = el('span', { class: 'tf-find-path', title: f.path }, f.path);
    const count = el('span', { class: 'tf-find-count' }, `${f.matches.length}${f.truncated ? '+' : ''}`);
    const head = el('div', { class: 'tf-find-file-head' }, el('button', { type: 'button', class: 'tf-find-toggle', 'aria-label': 'Fold' }, '▾'), name, count);
    if (f.outside) head.append(el('span', { class: 'tf-find-tag', title: 'Its real path is outside the project folder: never changed' }, 'outside'));
    else if (open) head.append(el('span', { class: 'tf-find-tag', title: 'Open in the editor: changed there (Undo undoes it)' }, 'open'));
    if (!f.outside) {
      const b = el('button', { type: 'button', class: 'tf-find-button small', 'data-testid': 'find-replace-file', title: 'Replace every match in this file' }, 'Replace in File');
      b.addEventListener('click', (e) => {
        e.stopPropagation();
        void this.#replaceFiles([f], `${f.path}`);
      });
      head.append(b);
    }
    const list = el('div', { class: 'tf-find-matches', role: 'group' });
    head.querySelector('.tf-find-toggle')!.addEventListener('click', () => {
      list.hidden = !list.hidden;
      group.setAttribute('aria-expanded', String(!list.hidden));
      head.querySelector('.tf-find-toggle')!.textContent = list.hidden ? '▸' : '▾';
    });
    const showReplacement = this.#last !== null && this.#last.replace !== '';
    f.matches.slice(0, room).forEach((m, i) => {
      const row = el('div', { class: 'tf-find-match', 'data-testid': 'find-match', 'data-index': String(i), role: 'treeitem', tabindex: '-1', title: `Line ${m.line}` });
      const line = el('span', { class: 'tf-find-line' }, String(m.line));
      const text = el('span', { class: 'tf-find-text' }, m.before);
      const hit = el(showReplacement ? 'del' : 'mark', { class: 'tf-find-hit' }, m.text);
      text.append(hit);
      if (showReplacement && m.replacement !== undefined) text.append(el('ins', { class: 'tf-find-ins', 'data-testid': 'find-preview' }, m.replacement));
      text.append(m.after);
      row.append(line, text);
      row.addEventListener('click', () => this.#host.revealMatch(f.path, m));
      row.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') this.#host.revealMatch(f.path, m);
      });
      if (!f.outside) {
        const one = el('button', { type: 'button', class: 'tf-find-one', 'data-testid': 'find-replace-one', title: 'Replace this match' }, 'Replace');
        one.addEventListener('click', (e) => {
          e.stopPropagation();
          void this.#replaceFiles([{ ...f, matches: [m], truncated: false }], `${f.path}:${m.line}`);
        });
        row.append(one);
      }
      list.append(row);
    });
    void r;
    group.append(head, list);
    return group;
  }

  // ---------------------------------------------------------------- replacing

  #confirmAll(): void {
    const last = this.#last;
    if (!last) return;
    const files = last.response.files.filter((f) => f.matches.length > 0 && !f.outside);
    if (files.length === 0) return;
    const editor = this.#host.editor();
    const count = files.reduce((s, f) => s + f.matches.length, 0);
    const openFiles = files.filter((f) => editor?.textOf(f.path) != null).length;
    const closed = files.length - openFiles;
    const outside = last.response.files.filter((f) => f.matches.length > 0 && f.outside).length;
    const what = last.replace === '' ? 'Delete' : 'Replace';
    const text =
      `${what} ${plural(count, 'match', 'matches')} in ${plural(files.length, 'file')}${last.replace === '' ? '' : ` with “${last.replace}”`}? ` +
      (openFiles > 0 ? `${plural(openFiles, 'open file')} changed in the editor (Undo there, one step per file). ` : '') +
      (closed > 0 ? `${plural(closed, 'file')} not open written now (Undo here). ` : '') +
      (outside > 0 ? `${plural(outside, 'file')} outside the project left alone. ` : '') +
      'The rows show each change.';
    const go = el('button', { type: 'button', class: 'tf-find-button primary', 'data-testid': 'find-confirm-go' }, `${what} All`);
    const cancel = el('button', { type: 'button', class: 'tf-find-button', 'data-testid': 'find-confirm-cancel' }, 'Cancel');
    go.addEventListener('click', () => {
      this.#confirm.hidden = true;
      void this.#replaceFiles(files, 'all');
    });
    cancel.addEventListener('click', () => {
      this.#confirm.hidden = true;
    });
    this.#confirm.replaceChildren(el('span', {}, text), el('div', { class: 'tf-find-row' }, go, cancel));
    this.#confirm.hidden = false;
    go.focus();
  }

  /** Replace the listed matches of these files (all of a file's if its list was cut short). */
  async #replaceFiles(files: FileResult[], label: string): Promise<{ replaced: number; missed: number; failed: string[] }> {
    const last = this.#last;
    if (!last) return { replaced: 0, missed: 0, failed: [] };
    const { options, replace } = last;
    const editor = this.#host.editor();
    let replaced = 0;
    let missed = 0;
    const failed: string[] = [];
    const written: string[] = [];
    for (const f of files) {
      if (f.outside) continue;
      const only: ExpectedMatch[] | undefined = f.truncated ? undefined : f.matches.map((m) => ({ from: m.from, to: m.to, text: m.text }));
      const text = editor?.textOf(f.path) ?? null;
      if (editor && text !== null) {
        // found on disk and opened since: the disk's offsets do not apply; the search runs again
        if (!f.buffer) {
          missed += f.matches.length;
          continue;
        }
        // open: through the editor's document, one undo step, nothing refilled
        const r = replacementEdits(text, options, replace, only);
        if ('error' in r) {
          failed.push(`${f.path}: ${r.error}`);
          continue;
        }
        missed += r.missed;
        if (r.edits.length > 0 && editor.replaceIn(f.path, r.edits, edit.REPLACE_EVENT)) replaced += r.edits.length;
        continue;
      }
      // not open: main writes it, inside the project only
      let reply: ReplaceReply;
      try {
        reply = await this.#host.api.projectTools.replace({ path: f.path, options, replace, ...(only ? { only } : {}) });
      } catch (err) {
        failed.push(`${f.path}: ${(err as Error).message}`);
        continue;
      }
      if (!reply.ok) {
        if (reply.reason !== 'nothing') failed.push(`${f.path}: ${reply.message}`);
        continue;
      }
      replaced += reply.count;
      missed += reply.missed;
      written.push(f.path);
      await this.#closedChanged(f.path, reply.bytes);
    }
    if (written.length > 0) {
      this.#undo = { paths: written, label };
      this.#host.diskChanged(written);
    }
    this.#showOutcome(replaced, missed, failed, written);
    await this.search();
    return { replaced, missed, failed };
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

  #showOutcome(replaced: number, missed: number, failed: string[], written: string[]): void {
    const parts: string[] = [];
    parts.push(replaced === 0 ? 'Nothing replaced.' : `Replaced ${plural(replaced, 'match', 'matches')}.`);
    if (missed > 0) parts.push(`${plural(missed, 'match', 'matches')} had changed since the search and ${missed === 1 ? 'was' : 'were'} left alone.`);
    if (failed.length > 0) parts.push(`Not changed: ${failed.slice(0, 3).join('; ')}${failed.length > 3 ? '; …' : ''}`);
    const bar = this.#undoBar;
    bar.replaceChildren(el('span', { 'data-testid': 'find-outcome' }, parts.join(' ')));
    if (written.length > 0) {
      const undo = el('button', { type: 'button', class: 'tf-find-button', 'data-testid': 'find-undo', title: `Put back ${written.join(', ')} as before (files that were not open)` }, `Undo in ${plural(written.length, 'closed file')}`);
      undo.addEventListener('click', () => void this.undoLast());
      bar.append(undo);
    }
    bar.dataset.replaced = String(replaced);
    bar.hidden = false;
  }

  /** Undo the last replacement in files that were not open. */
  async undoLast(): Promise<number> {
    const batch = this.#undo;
    if (!batch) return 0;
    this.#undo = null;
    let restored = 0;
    const failed: string[] = [];
    for (const path of batch.paths) {
      const r = await this.#host.api.projectTools.undoReplace(path).catch((err: Error) => ({ path, ok: false as const, message: err.message }));
      if (!r.ok) {
        failed.push(`${path}: ${r.message}`);
        continue;
      }
      restored++;
      await this.#closedChanged(path, r.bytes);
    }
    this.#host.diskChanged(batch.paths);
    this.#undoBar.replaceChildren(el('span', { 'data-testid': 'find-outcome' }, failed.length === 0 ? `Undone in ${plural(restored, 'file')}.` : `Undone in ${plural(restored, 'file')}; not undone: ${failed.join('; ')}`));
    this.#undoBar.hidden = false;
    await this.search();
    return restored;
  }
}
