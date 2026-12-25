/**
 * The Snippets page (docs/18 §3, Scripts → Edit Snippets…): in the window, like Keyboard
 * Shortcuts.
 *
 * - **Files**: TeXforge's own file (to read), the user's and the project's (to edit), with colours
 *   and problems marked as typed; Save writes through main (only into the two snippet folders).
 *   Beside it, **Try It**: text typed as if in a document, in a chosen context (text,
 *   mathematics, an environment, the preamble), with what expands, and why not when nothing does.
 * - **All Snippets**: every snippet in force, by context, searchable, with where it comes from.
 */

import { history, historyKeymap, defaultKeymap, indentWithTab } from '@codemirror/commands';
import { indentUnit } from '@codemirror/language';
import { EditorSelection, EditorState, type Extension } from '@codemirror/state';
import { EditorView, drawSelection, highlightActiveLine, keymap, lineNumbers } from '@codemirror/view';
import { describeCondition, explainAt, findMatches, followAppearance, latex, previewOf, snippetConfig, snippetDiagnostics, snippetFileEditing, snippetSpec, type ScriptHost } from '@texforge/editor';
import { SnippetLibrary, type LibraryFile, type Snippet } from '@texforge/editor/snippets';

import type { SnippetFileText, SnippetSource } from '../../shared/scripts-api.ts';
import { SNIPPET_FILE_NAME } from '../../shared/scripts-api.ts';
import { h } from '../dom.ts';
import { deepActive } from '../popover.ts';

export interface SnippetsPageHost {
  /** The files read now (TeXforge's own, the user's, the project's). */
  files(): readonly SnippetFileText[];
  /** The library as the window uses it (for All Snippets). */
  library(): SnippetLibrary;
  hasProject(): boolean;
  userDir(): string;
  /** Save a file; the message when it was not saved. */
  save(source: 'user' | 'project', name: string, text: string, expect: string | null): Promise<string | null>;
  scripts(): ScriptHost | null;
  /** Ask for a file name. */
  askName(title: string, label: string, initial: string): Promise<string | null>;
}

interface Open {
  source: SnippetSource;
  name: string;
  file: string;
  /** The text as read (what main must still find there to save over it); null for a new file. */
  original: string | null;
}

const SOURCE_TITLES: Record<SnippetSource, string> = { builtin: 'TeXforge’s own', user: 'Yours', project: 'This project’s' };

const CONTEXTS: ReadonlyArray<{ id: string; label: string; wrap: (typed: string, env: string) => string }> = [
  { id: 'text', label: 'Text', wrap: (t) => `\\begin{document}\n${t}|\n\\end{document}` },
  { id: 'inline', label: 'Inline mathematics', wrap: (t) => `\\begin{document}\n$${t}|$\n\\end{document}` },
  { id: 'display', label: 'Displayed mathematics', wrap: (t) => `\\begin{document}\n\\[\n${t}|\n\\]\n\\end{document}` },
  { id: 'env', label: 'In an environment…', wrap: (t, env) => `\\begin{document}\n\\begin{${env || 'itemize'}}\n${t}|\n\\end{${env || 'itemize'}}\n\\end{document}` },
  { id: 'preamble', label: 'The preamble', wrap: (t) => `\\documentclass{article}\n${t}|\n\\begin{document}\n\\end{document}` },
];

/** The page's editor in the app's colours, light or dark (as the main editor's, editor/src/setup.ts). */
const PAGE_THEME = EditorView.theme({
  '&': { height: '100%', backgroundColor: 'var(--bg-pane)', color: 'var(--fg)' },
  '&.cm-focused': { outline: 'none' },
  '.cm-scroller': { fontFamily: 'var(--mono)', fontSize: '12.5px', lineHeight: '1.5' },
  '.cm-gutters': { backgroundColor: 'var(--ed-gutter, var(--bg-pane))', color: 'var(--ed-line-number, var(--muted))', borderRight: '1px solid var(--line)' },
  '.cm-activeLine': { backgroundColor: 'var(--ed-active-line, color-mix(in srgb, var(--accent) 6%, transparent))', outline: '1px solid var(--ed-active-line-border, transparent)', outlineOffset: '-1px' },
  '.cm-activeLineGutter': { backgroundColor: 'var(--ed-active-line, color-mix(in srgb, var(--accent) 10%, transparent))', color: 'var(--ed-line-number-active, var(--muted))' },
  '.cm-content': { caretColor: 'var(--ed-cursor, var(--fg))' },
  '.cm-cursor': { borderLeftColor: 'var(--ed-cursor, var(--fg))' },
  '.cm-tooltip': { backgroundColor: 'var(--ed-tooltip, var(--bg-pane))', color: 'var(--ed-tooltip-fg, var(--fg))', border: '1px solid var(--ed-tooltip-border, var(--line))', borderRadius: '5px' },
});

export class SnippetsPage {
  readonly element: HTMLElement;
  readonly #host: SnippetsPageHost;
  readonly #fileList: HTMLElement;
  readonly #editorBox: HTMLElement;
  readonly #status: HTMLElement;
  readonly #problems: HTMLElement;
  readonly #save: HTMLButtonElement;
  readonly #tryInput: HTMLInputElement;
  readonly #tryContext: HTMLSelectElement;
  readonly #tryEnv: HTMLInputElement;
  readonly #tryResult: HTMLElement;
  readonly #filesTab: HTMLElement;
  readonly #allTab: HTMLElement;
  readonly #allFilter: HTMLInputElement;
  readonly #allList: HTMLElement;
  readonly #tabs: HTMLButtonElement[];
  #view: EditorView | null = null;
  #open: Open | null = null;
  /** Unsaved texts by file, kept while moving between files. */
  readonly #drafts = new Map<string, string>();
  #returnFocus: HTMLElement | null = null;
  #tryTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(host: SnippetsPageHost) {
    this.#host = host;
    this.#fileList = h('nav', { class: 'sn-files', 'aria-label': 'Snippet files', 'data-testid': 'snippets-files' });
    this.#editorBox = h('div', { class: 'sn-editor', 'data-testid': 'snippets-editor' });
    this.#status = h('span', { class: 'sn-status', 'data-testid': 'snippets-status' });
    this.#save = h('button', { class: 'ks-button', type: 'button', 'data-testid': 'snippets-save' }, 'Save');
    this.#save.addEventListener('click', () => void this.save());
    this.#problems = h('ul', { class: 'sn-problems', 'data-testid': 'snippets-problems' });
    this.#tryInput = h('input', { class: 'ks-filter sn-try-input', type: 'text', spellcheck: 'false', placeholder: 'Type a trigger: xhat, //, beg', 'aria-label': 'Text typed', 'data-testid': 'snippets-try-input' });
    this.#tryContext = h('select', { class: 'sn-select', 'aria-label': 'Where', 'data-testid': 'snippets-try-context' }, ...CONTEXTS.map((c) => h('option', { value: c.id }, c.label)));
    this.#tryEnv = h('input', { class: 'ks-filter sn-try-env', type: 'text', spellcheck: 'false', placeholder: 'itemize', 'aria-label': 'Environment', hidden: true });
    this.#tryResult = h('pre', { class: 'sn-try-result', 'data-testid': 'snippets-try-result' });
    for (const el of [this.#tryInput, this.#tryEnv]) el.addEventListener('input', () => this.#trySoon());
    this.#tryContext.addEventListener('change', () => {
      this.#tryEnv.hidden = this.#tryContext.value !== 'env';
      this.#trySoon();
    });
    const tryIt = h(
      'section',
      { class: 'sn-try', 'aria-label': 'Try it' },
      h('h2', {}, 'Try It'),
      h('p', { class: 'ks-help' }, 'Typed as if in a document, a character at a time; then Tab.'),
      h('div', { class: 'sn-try-row' }, this.#tryContext, this.#tryEnv),
      this.#tryInput,
      this.#tryResult,
    );
    this.#filesTab = h(
      'div',
      { class: 'sn-tab sn-files-tab' },
      this.#fileList,
      h('div', { class: 'sn-main' }, h('div', { class: 'sn-bar' }, this.#status, this.#save), this.#editorBox, this.#problems),
      tryIt,
    );
    this.#allFilter = h('input', { class: 'ks-filter', type: 'search', placeholder: 'Find a snippet', 'aria-label': 'Find a snippet', spellcheck: 'false', 'data-testid': 'snippets-all-filter' });
    this.#allFilter.addEventListener('input', () => this.#renderAll());
    this.#allList = h('div', { class: 'sn-all', role: 'table', 'data-testid': 'snippets-all' });
    this.#allTab = h('div', { class: 'sn-tab sn-all-tab', hidden: true }, h('div', { class: 'sn-bar' }, this.#allFilter), this.#allList);
    const tab = (label: string, which: 'files' | 'all') => {
      const b = h('button', { class: 'sn-tab-button', type: 'button', role: 'tab', 'data-testid': `snippets-tab-${which}` }, label);
      b.addEventListener('click', () => this.showTab(which));
      return b;
    };
    this.#tabs = [tab('Files', 'files'), tab('All Snippets', 'all')];
    const done = h('button', { class: 'ks-button', type: 'button', 'data-testid': 'snippets-close' }, 'Done');
    done.addEventListener('click', () => this.close());
    const box = h(
      'div',
      { class: 'ks-box sn-box', role: 'dialog', 'aria-label': 'Snippets and Scripts', 'aria-modal': 'true', 'data-testid': 'snippets-box' },
      h('header', { class: 'ks-head' }, h('h1', {}, 'Snippets and Scripts'), h('div', { class: 'sn-tabs', role: 'tablist' }, ...this.#tabs), done),
      this.#filesTab,
      this.#allTab,
    );
    this.element = h('div', { class: 'ks-overlay sn-overlay', hidden: true, 'data-testid': 'snippets-page' }, box);
    this.element.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !e.defaultPrevented) {
        e.preventDefault();
        this.close();
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        void this.save();
      }
    });
  }

  get open(): boolean {
    return !this.element.hidden;
  }

  /** Show the page, on a file (and a line), or on the first file of the user's. */
  show(o: { source?: SnippetSource; name?: string; line?: number; append?: string; tab?: 'files' | 'all' } = {}): void {
    if (this.element.hidden) {
      this.#returnFocus = deepActive();
      this.element.hidden = false;
    }
    this.refresh();
    this.showTab(o.tab ?? 'files');
    if (o.tab === 'all') return;
    const files = this.#host.files();
    const target =
      (o.source && o.name ? files.find((f) => f.source === o.source && f.name === o.name) : null) ??
      (o.source && o.name ? { source: o.source, name: o.name, file: o.source === 'project' ? `.texforge/snippets/${o.name}` : o.name, text: '' } : null) ??
      files.find((f) => f.source === 'user') ??
      files[0];
    if (target) this.#openFile(target, files.some((f) => f === target) ? target.text : null);
    if (o.append && this.#view && this.#open?.source !== 'builtin') {
      const doc = this.#view.state.doc;
      const sep = doc.length === 0 || doc.sliceString(doc.length - 1) === '\n' ? (doc.length ? '\n' : '') : '\n\n';
      const at = doc.length + sep.length;
      this.#view.dispatch({ changes: { from: doc.length, insert: sep + o.append }, selection: EditorSelection.cursor(at), scrollIntoView: true });
      this.#select(o.append, at);
    } else if (o.line && this.#view) {
      const l = this.#view.state.doc.line(Math.min(o.line, this.#view.state.doc.lines));
      this.#view.dispatch({ selection: EditorSelection.cursor(l.from), effects: EditorView.scrollIntoView(l.from, { y: 'center' }) });
    }
    this.#view?.focus();
  }

  /** In an appended block, select the word to change first (a trigger `new`, a command's id). */
  #select(block: string, at: number): void {
    const m = /^(?:snippet|command) (\S+)/m.exec(block);
    if (!m || !this.#view) return;
    const from = at + m.index + m[0].length - m[1]!.length;
    this.#view.dispatch({ selection: EditorSelection.range(from, from + m[1]!.length) });
  }

  close(): void {
    if (this.element.hidden) return;
    this.#keepDraft();
    this.element.hidden = true;
    const back = this.#returnFocus;
    this.#returnFocus = null;
    if (back?.isConnected) back.focus();
  }

  showTab(which: 'files' | 'all'): void {
    this.#filesTab.hidden = which !== 'files';
    this.#allTab.hidden = which !== 'all';
    this.#tabs.forEach((b, i) => b.setAttribute('aria-selected', String((i === 0) === (which === 'files'))));
    if (which === 'all') {
      this.#renderAll();
      this.#allFilter.focus();
    }
  }

  /** The files were read again (a save, a change on disk): the list, and the open file if it is unchanged here. */
  refresh(): void {
    if (this.element.hidden) return;
    this.#renderFiles();
    const o = this.#open;
    if (o && this.#view) {
      const now = this.#host.files().find((f) => f.source === o.source && f.name === o.name);
      const text = this.#view.state.doc.toString();
      // unchanged here: follow the disk
      if (now && text === (o.original ?? '') && now.text !== text) {
        this.#view.dispatch({ changes: { from: 0, to: this.#view.state.doc.length, insert: now.text } });
        o.original = now.text;
      } else if (now && o.original === null) o.original = now.text === text ? now.text : o.original;
      this.#updateStatus();
    }
    if (!this.#allTab.hidden) this.#renderAll();
  }

  #renderFiles(): void {
    const files = this.#host.files();
    const groups: SnippetSource[] = ['builtin', 'user', 'project'];
    const out: HTMLElement[] = [];
    for (const g of groups) {
      if (g === 'project' && !this.#host.hasProject()) continue;
      out.push(h('h2', {}, SOURCE_TITLES[g]));
      for (const f of files.filter((x) => x.source === g)) {
        const b = h('button', { class: `sn-file${this.#open?.source === f.source && this.#open.name === f.name ? ' active' : ''}`, type: 'button', title: f.file, 'data-testid': `snippets-file-${f.source}-${f.name}` }, f.name);
        b.addEventListener('click', () => {
          this.#keepDraft();
          this.#openFile(f, f.text);
          this.#renderFiles();
        });
        out.push(b);
      }
      if (g !== 'builtin') {
        const add = h('button', { class: 'sn-file sn-new', type: 'button', 'data-testid': `snippets-new-${g}` }, 'New File…');
        add.addEventListener('click', () => void this.#newFile(g));
        out.push(add);
      }
    }
    this.#fileList.replaceChildren(...out);
  }

  async #newFile(source: 'user' | 'project'): Promise<void> {
    const name = await this.#host.askName('New Snippet File', 'File name', 'my.snippets');
    if (!name) return;
    const full = name.endsWith('.snippets') ? name : `${name}.snippets`;
    if (!SNIPPET_FILE_NAME.test(full)) {
      this.#status.textContent = `“${full}” is not a name for a snippet file (letters, digits, spaces, . - _ +; ending in .snippets).`;
      return;
    }
    this.#keepDraft();
    this.#openFile({ source, name: full, file: source === 'project' ? `.texforge/snippets/${full}` : full, text: '' }, null);
    this.#renderFiles();
  }

  #keepDraft(): void {
    const o = this.#open;
    if (!o || !this.#view) return;
    const text = this.#view.state.doc.toString();
    if (text !== (o.original ?? '')) this.#drafts.set(`${o.source}:${o.name}`, text);
    else this.#drafts.delete(`${o.source}:${o.name}`);
  }

  #openFile(f: SnippetFileText, original: string | null): void {
    this.#open = { source: f.source, name: f.name, file: f.file, original };
    const text = this.#drafts.get(`${f.source}:${f.name}`) ?? f.text;
    const readOnly = f.source === 'builtin';
    const ext: Extension[] = [
      // first: dark when the window is, as the main editor (the file's colours for dark, the dark
      // selection), and a colour theme's colours over CodeMirror's own
      followAppearance(),
      lineNumbers(),
      history(),
      drawSelection(),
      highlightActiveLine(),
      indentUnit.of('\t'),
      EditorState.tabSize.of(4),
      keymap.of([indentWithTab, ...defaultKeymap, ...historyKeymap]),
      EditorState.readOnly.of(readOnly),
      EditorView.editable.of(!readOnly),
      snippetFileEditing(() => f.file, () => f.source),
      EditorView.updateListener.of((u) => {
        if (!u.docChanged) return;
        this.#updateStatus();
        this.#trySoon();
      }),
      PAGE_THEME,
    ];
    const state = EditorState.create({ doc: text, extensions: ext });
    if (this.#view) this.#view.setState(state);
    else {
      // CodeMirror's style sheets: in a document a <style> element, which the page's CSP refuses;
      // in a shadow root adopted sheets, which it allows (as the main editor, editor/src/pane.ts)
      const host = h('div', { class: 'sn-editor-host' });
      this.#editorBox.append(host);
      const shadow = host.attachShadow({ mode: 'open' });
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(':host { display: flex; flex-direction: column; height: 100%; }');
      shadow.adoptedStyleSheets = [sheet];
      this.#view = new EditorView({ state, parent: shadow, root: shadow });
      this.#view.contentDOM.dataset['testid'] = 'snippets-text';
    }
    this.#updateStatus();
    this.#trySoon();
  }

  #updateStatus(): void {
    const o = this.#open;
    if (!o || !this.#view) return;
    const text = this.#view.state.doc.toString();
    const dirty = o.source !== 'builtin' && text !== (o.original ?? '');
    const where = o.source === 'builtin' ? 'TeXforge’s own, to read: copy what you want into a file of yours' : o.source === 'user' ? 'in your snippets folder' : 'in the project’s .texforge/snippets';
    this.#status.textContent = `${o.name}${dirty ? ' (not saved)' : ''} — ${where}`;
    this.#status.title = o.source === 'user' ? this.#host.userDir() : '';
    this.#save.disabled = !dirty;
    const problems = snippetDiagnostics(text, o.file, o.source);
    this.#problems.replaceChildren(
      ...problems.map((p) => {
        const line = this.#view!.state.doc.lineAt(p.from).number;
        const li = h('li', { class: `sn-problem ${p.severity}`, 'data-testid': 'snippets-problem' }, `Line ${line}: ${p.message}`);
        li.addEventListener('click', () => {
          this.#view?.dispatch({ selection: EditorSelection.cursor(p.from), scrollIntoView: true });
          this.#view?.focus();
        });
        return li;
      }),
    );
  }

  /** Save the open file (main writes it; the window reads the files again). */
  async save(): Promise<boolean> {
    const o = this.#open;
    if (!o || !this.#view || o.source === 'builtin') return false;
    const text = this.#view.state.doc.toString();
    const message = await this.#host.save(o.source, o.name, text, o.original);
    if (message) {
      this.#status.textContent = message;
      return false;
    }
    o.original = text;
    this.#drafts.delete(`${o.source}:${o.name}`);
    this.#updateStatus();
    this.#renderFiles();
    return true;
  }

  // ---------------------------------------------------------------- Try It

  #trySoon(): void {
    if (this.#tryTimer) clearTimeout(this.#tryTimer);
    this.#tryTimer = setTimeout(() => void this.#try(), 150);
  }

  /** The library with the open file as it is in the editor (saved or not). */
  #libraryNow(): SnippetLibrary {
    const o = this.#open;
    const files: LibraryFile[] = this.#host.files().map((f) => ({ source: f.source, file: f.file, text: f.text }));
    if (o && this.#view) {
      const i = files.findIndex((f) => f.source === o.source && f.file === o.file);
      const now = { source: o.source, file: o.file, text: this.#view.state.doc.toString() };
      if (i >= 0) files[i] = now;
      else files.push(now);
    }
    return new SnippetLibrary(files);
  }

  async #try(): Promise<void> {
    const typed = this.#tryInput.value;
    if (!typed) {
      this.#tryResult.textContent = '';
      return;
    }
    const ctx = CONTEXTS.find((c) => c.id === this.#tryContext.value) ?? CONTEXTS[0]!;
    const wrapped = ctx.wrap('', this.#tryEnv.value.trim());
    const at = wrapped.indexOf('|');
    const library = this.#libraryNow();
    const scripts = this.#host.scripts();
    let state = EditorState.create({
      doc: wrapped.replace('|', ''),
      selection: EditorSelection.cursor(at),
      extensions: [latex(), indentUnit.of('  '), EditorState.allowMultipleSelections.of(true), snippetConfig.of({ library, enabled: true, auto: true, scripts })],
    });
    const start = at;
    const expanded: string[] = [];
    const expand = async (auto: boolean): Promise<boolean> => {
      const m = findMatches(state, auto)[0];
      if (!m) return false;
      let code: string[] | undefined;
      if (m.snippet.code) {
        if (!scripts) return false;
        const r = await scripts.snippetCode({ snippet: m.snippet, globals: library.globalsOf(m.snippet), captures: m.captures, state, from: m.from, to: state.selection.main.head });
        if (!r.ok) {
          if (r.error) expanded.push(`(${r.error})`);
          return false;
        }
        code = r.code;
      }
      state = state.update(snippetSpec(state, m.snippet, { from: m.from, to: state.selection.main.head, captures: m.captures, code })).state;
      expanded.push(`“${m.snippet.trigger}” ${m.snippet.auto ? 'as typed' : 'with Tab'} (${m.snippet.file}, line ${m.snippet.line})`);
      return true;
    };
    for (const ch of typed) {
      state = state.update(state.replaceSelection(ch), { userEvent: 'input.type' }).state;
      await expand(true);
    }
    const before = state;
    const tabbed = await expand(false);
    const endAt = state.doc.length - (wrapped.length - 1 - at);
    const result = state.doc.sliceString(start, Math.max(start, endAt));
    const lines = [`Gives:\n${result}`];
    if (expanded.length) lines.push(`\nExpanded: ${expanded.join('; ')}`);
    if (!tabbed) {
      const trace = explainAt(before);
      const misses = trace.rows.filter((r) => r.verdict === 'no').slice(0, 6);
      if (misses.length) lines.push(`\nAt the end, not expanding:\n${misses.map((r) => `  “${r.snippet.trigger}” (${r.snippet.file}, line ${r.snippet.line}): ${r.reasons.join('; ')}`).join('\n')}`);
      if (!expanded.length && !misses.length) lines.push('\nNo snippet’s trigger is there.');
    }
    if (this.#tryInput.value === typed) this.#tryResult.textContent = lines.join('\n');
  }

  // ---------------------------------------------------------------- All Snippets

  #renderAll(): void {
    const q = this.#allFilter.value.trim().toLowerCase();
    const lib = this.#host.library();
    const groups = new Map<string, Snippet[]>();
    for (const s of lib.snippets) {
      const where = s.context ? describeCondition(s.context) : 'anywhere';
      const hay = `${s.trigger} ${s.description} ${where} ${s.file}`.toLowerCase();
      if (q && !q.split(/\s+/).every((w) => hay.includes(w))) continue;
      if (!groups.has(where)) groups.set(where, []);
      groups.get(where)!.push(s);
    }
    const rows: HTMLElement[] = [];
    const ordered = [...groups].sort((a, b) => (a[0] === 'anywhere' ? -1 : b[0] === 'anywhere' ? 1 : a[0].localeCompare(b[0])));
    for (const [where, ss] of ordered) {
      rows.push(h('div', { class: 'ks-section sn-group', role: 'row' }, h('span', { role: 'columnheader' }, `In ${where}`)));
      for (const s of ss.sort((a, b) => a.trigger.localeCompare(b.trigger))) {
        const how = [s.regex ? 'pattern' : '', s.visual ? 'with a selection' : s.auto ? 'as typed' : 'Tab', s.code ? 'code' : ''].filter(Boolean).join(', ');
        const row = h(
          'div',
          { class: 'sn-row', role: 'row', title: previewOf(s), 'data-testid': 'snippets-all-row' },
          h('code', { class: 'sn-trigger', role: 'cell' }, s.trigger || '(none)'),
          h('span', { class: 'sn-desc', role: 'cell' }, s.description),
          h('span', { class: 'sn-how', role: 'cell' }, how),
          h('span', { class: 'sn-from', role: 'cell' }, `${SOURCE_TITLES[s.source]} · ${s.file}:${s.line}`),
        );
        row.addEventListener('click', () => {
          const f = this.#host.files().find((x) => x.source === s.source && x.file === s.file);
          if (f) this.show({ source: f.source, name: f.name, line: s.line });
        });
        rows.push(row);
      }
    }
    this.#allList.replaceChildren(...(rows.length ? rows : [h('p', { class: 'ks-help' }, 'No snippet matches.')]));
  }
}
