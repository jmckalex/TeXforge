/**
 * The command registry's side of the window (docs/11 §5a–c): the toolbar at the top of the
 * editor, the Log panel under the panes, the command palette, the Keyboard Shortcuts page, the
 * symbol palette's insertions, the Problems rows' explanations, Next and Previous Problem, the
 * `\usepackage` offers. The shell makes one and hands it every session message first
 * (`receive`) and the problems as it shows them (`problemsShown`); everything else comes through
 * the window API's events. The shell stays the owner of the window; this is a guest in it.
 */

import './extras.css';

import type { Diagnostic, FileId, Request, SessionMessage } from '@texforge/protocol';
import type { DiagnosticAction, FileRead, InsertSpec } from '@texforge/editor';
import type { QuickFix } from '@texforge/editor/fixes';
import { usepackageChange } from '@texforge/editor';
import { SCRIPT_COMMAND_ID } from '@texforge/editor/snippets';

import type { ProjectInfo, RendererSettings, TexforgeApi } from '../shared/api.ts';
import type { DiagramTemplate } from '../shared/picture-api.ts';
import { COMMANDS, settingFlag, titleOf, type Command } from '../shared/commands/index.ts';
import { symbolById } from '../shared/symbols.ts';
import { explain } from '../shared/tex-errors.ts';
import { BibTools } from './bib-tools.ts';
import { CommandPalette, type PaletteEntry } from './command-palette.ts';
import { WINDOW_COMMANDS, type CommandContext } from './commands/handlers.ts';
import { CommandRunner, registryEditor, type RegistryEditor, type Source } from './commands/runner.ts';
import { documentPackages, hasPackage } from './document-facts.ts';
import { h } from './dom.ts';
import { contextAt } from './log-parse.ts';
import { LogPanel } from './log-panel.ts';
import { LogSource } from './log-source.ts';
import type { Notices } from './notices.ts';
import type { EditorPane, PackageAdded } from './panes.ts';
import { Popover, menuList } from './popover.ts';
import { QuickFixes } from './quick-fixes.ts';
import { ScriptsController } from './scripts/controller.ts';
import { ShortcutsPage } from './shortcuts-page.ts';
import { Toolbar } from './toolbar.ts';

export interface ExtrasHost {
  api: TexforgeApi;
  editor: EditorPane;
  /** The editor pane's element: the toolbar goes at its top. */
  editorEl: HTMLElement;
  /** The column of notices and panes: the Log panel goes at its bottom. */
  column: HTMLElement;
  notices: Notices;
  send(m: Request): void;
  project(): ProjectInfo | null;
  settings(): RendererSettings;
  /** Open the file if needed and put the cursor at the line (and column, 1-based). */
  reveal(file: FileId, line: number, column?: number): void | Promise<void>;
  /** Show the problems again (their fixes changed). */
  problemsChanged(): void;
  /** File → Close Tab: the tab on screen (saved first), or with one tab or none the window. */
  closeTab(): void;
  /** Show the next (1) or previous (-1) tab. False with fewer than two. */
  cycleTab(step: number): boolean;
  /** Edit → Edit Picture: the picture at the cursor in its window (picture-links.ts). */
  editPicture?(): void;
  /** Edit → Table → Edit Table: the table at the cursor in its window (table-links.ts). */
  editTable?(): void;
  newPicture?(): void;
  newDiagram?(template: DiagramTemplate): void;
  newPlot?(): void;
  /** File → Open TeX Installation File…: its field. */
  openTexFile(): void;
  /** View → Fit Editor to Fill Column (shell.ts). */
  fitEditor(): Promise<void>;
}

/** How long a new error count must hold before the toolbar shows it (no blinking, docs/08 §4). */
const BADGE_HOLD_MS = 800;

export class ShellExtras {
  readonly #host: ExtrasHost;
  readonly #editor: RegistryEditor | null;
  readonly runner: CommandRunner;
  readonly #popover = new Popover();
  readonly toolbar: Toolbar;
  readonly logs: LogSource;
  readonly logPanel: LogPanel;
  readonly #palette: CommandPalette;
  readonly #shortcuts: ShortcutsPage;
  readonly #prompt: NamePrompt;
  /** Snippets and scripts (docs/18). */
  readonly scripts: ScriptsController;
  /** The bibliography for a submission: Extract Cited References…, Inline Bibliography (docs/11 §5f). */
  readonly bibTools: BibTools;
  #problems: readonly Diagnostic[] = [];
  #badge = 0;
  #badgeTimer: ReturnType<typeof setTimeout> | null = null;
  #packages: string[] = [];
  #factsTimer: ReturnType<typeof setTimeout> | null = null;
  #mainText: { file: string; text: string } | null = null;
  #keyProblems = '';
  /** The root of the project last told by `projectChanged`. */
  #root: string | null = null;
  readonly #expanded = new Set<string>();
  /** One-click fixes (docs/09 §7 "Quick fixes"). */
  readonly fixes: QuickFixes;

  constructor(host: ExtrasHost) {
    this.#host = host;
    this.#editor = registryEditor(host.editor);
    this.fixes = new QuickFixes({
      api: host.api,
      editor: host.editor,
      project: () => host.project(),
      packages: () => this.#packages,
      addPackage: async (pkg, options) => {
        await this.#addPackage(pkg, options);
      },
      reveal: async (file, line, column) => {
        await host.reveal(file, line, column);
      },
      notice: (text, tone = 'info') => host.notices.show({ id: 'command', tone, text, timeoutMs: 6000 }),
      changed: () => host.problemsChanged(),
    });
    this.runner = new CommandRunner({
      editor: this.#editor,
      hasProject: () => host.project() !== null,
      insert: (_c, spec) => this.insert(spec),
      window: (c, source) => this.#window(c, source),
      main: (id) => host.api.commands.run(id),
    });
    this.toolbar = new Toolbar(
      {
        commands: COMMANDS,
        run: (id, keyboard) => void this.runner.run(id, keyboard ? 'toolbar-key' : 'toolbar'),
        keyOf: (id) => this.runner.keyOf(id),
        titleOf: (c) => titleOf(c, host.settings()),
        enabled: (c) => this.runner.enabled(c),
        visible: (c) => this.#visible(c),
        focusEditor: () => this.#editor?.focus(),
      },
      this.#popover,
    );
    host.editorEl.prepend(this.toolbar.element);
    this.logs = new LogSource((m) => host.send(m));
    this.bibTools = new BibTools({ api: host.api, editor: host.editor, notices: host.notices, send: (m) => host.send(m), project: () => host.project(), reveal: (file, line) => host.reveal(file, line) });
    this.logPanel = new LogPanel({
      source: this.logs,
      projectRoot: () => host.project()?.root,
      folder: () => {
        const main = host.project()?.main ?? '';
        return main.slice(0, Math.max(0, main.lastIndexOf('/')));
      },
      reveal: (file, line) => host.reveal(file, line),
      saveLog: (name, text) => host.api.commands.saveLog(name, text),
      copy: (text) => copyText(text),
      changed: () => this.toolbar.layout(),
      focusEditor: () => this.#editor?.focus(),
    });
    host.column.append(this.logPanel.element);
    this.#palette = new CommandPalette({
      registry: () => this.#paletteEntries(),
      menuItems: () => host.api.commands.menuItems(),
      runMenuItem: (m) => void host.api.commands.runMenuItem(m.ref, m.label),
    });
    this.#shortcuts = new ShortcutsPage({
      commands: COMMANDS,
      platform: this.runner.platform,
      overrides: () => ({ ...(host.settings().keys ?? {}) }),
      keys: () => this.runner.keys,
      save: async (keys) => {
        await host.api.settings.set({ keys } as never);
      },
      recording: (on) => (this.runner.recording = on),
      settings: () => host.settings(),
    });
    this.#prompt = new NamePrompt();
    document.body.append(this.#popover.element, this.#palette.element, this.#shortcuts.element, this.#prompt.element);

    host.api.on('run-command', ({ id, viaKey }) => void this.runner.run(id, viaKey ? 'menu-key' : 'menu'));
    host.api.on('symbol', (s) => this.#symbol(s.id, s.addPackage === true));
    // the bibliography panel (main/bib-panel.ts): cite its keys; tell main the names again when it asks
    host.api.on('cite', (c) => {
      if (Array.isArray(c?.keys) && typeof c.command === 'string') this.#editor?.cite(c.keys, c.command);
    });
    host.api.on('bib-names-wanted', () => void this.#editor?.refreshBibliographies());
    this.scripts = new ScriptsController({
      api: host.api,
      editor: host.editor,
      notices: host.notices,
      runner: this.runner,
      settings: () => host.settings(),
      project: () => host.project(),
      packages: () => this.#packages,
      askName: (title, label, suggestions) => this.#prompt.ask(title, label, suggestions),
      addPackage: async (name, options) => {
        await this.#addPackage(name, options);
      },
    });
    this.applySettings(host.settings());
  }

  /**
   * The window's project is this one now. The shell says so once it has taken the project: for
   * main's `project` event, and for the project a window starts with (Open Recent, a file opened
   * from the Finder, a second window), for which no event comes. Until 0.1.0-beta.4 this listened
   * to the event itself, so in such a window every command that needs a project stayed disabled
   * in the toolbar until a setting changed.
   */
  projectChanged(root: string): void {
    if (root !== this.#root) {
      this.#root = root;
      this.logs.reset();
      this.bibTools.projectChanged();
      this.#mainText = null;
      this.#packages = [];
      this.scripts.projectChanged();
      this.fixes.projectChanged();
    }
    this.toolbar.refresh();
    this.#factsSoon(0);
  }

  /** The window shows another document, from its own session: its logs, its packages. */
  documentChanged(): void {
    this.logs.reset();
    if (this.logPanel.open) this.logs.refresh();
    this.#mainText = null;
    this.#packages = [];
    this.toolbar.refresh();
    this.#factsSoon(0);
  }

  /** The settings changed: the toolbar's visibility and the keys. */
  applySettings(s: RendererSettings): void {
    const shown = settingFlag(s, 'ui.toolbar');
    if (this.toolbar.element.hidden === shown) {
      this.toolbar.element.hidden = !shown;
      if (shown) this.toolbar.layout();
    }
    this.scripts?.applySettings(s);
    const keys = this.runner.applyKeys(s.keys);
    // the keys of snippet files' commands are the scripts' notice (scripts/controller.ts)
    const own = keys.problems.filter((p) => !SCRIPT_COMMAND_ID.test(p.id));
    const problems = own.map((p) => p.reason).join('\n');
    if (problems !== this.#keyProblems) {
      this.#keyProblems = problems;
      if (problems) {
        this.#host.notices.show({
          id: 'keys',
          tone: 'warning',
          text: `Some keys in settings.json were not applied: ${own.map((p) => p.reason).join('; ')}.`,
          actions: [{ label: 'Keyboard Shortcuts…', run: () => this.#shortcuts.show() }],
        });
      } else this.#host.notices.close('keys');
    }
    this.toolbar.refresh();
    this.#shortcuts.render();
  }

  /** Every session message, before the panes: the logs are taken out of `resources`. */
  receive(m: SessionMessage): SessionMessage | null {
    this.bibTools.receive(m);
    if (m.type === 'resources') {
      // below zero: the bibliography's files (object -6), then the logs
      const rest = this.bibTools.take(m);
      return rest && this.logs.take(rest);
    }
    if (m.type === 'names') this.fixes.namesReceived(m);
    if (m.type === 'status') {
      this.logs.status(m);
      if (m.phase === 'settled' || m.phase === 'failed') this.#factsSoon(400);
    }
    return m;
  }

  /** The problems as the shell shows them now (before the editor and Problems draw them). */
  problemsShown(items: readonly Diagnostic[]): void {
    this.#problems = items;
    this.fixes.problemsShown(items);
    const errors = items.filter((d) => d.severity === 'error').length;
    if (errors === this.#badge) {
      if (this.#badgeTimer) clearTimeout(this.#badgeTimer);
      this.#badgeTimer = null;
      return;
    }
    if (this.#badgeTimer) clearTimeout(this.#badgeTimer);
    this.#badgeTimer = setTimeout(() => {
      this.#badgeTimer = null;
      this.#badge = errors;
      this.toolbar.setErrors(errors);
    }, BADGE_HOLD_MS);
  }

  /**
   * A Problems row's extra: Show in Log (Show Log on a fatal row); a disclosure with what to try,
   * TeX's help and the log's context. What it shows depends on the problem alone, never on whether
   * this run's log index has arrived yet: the rows are drawn again on every run, and a button that
   * waited for the index would blink (e2e:blink). Without a place, Show in Log opens the engine log.
   */
  /**
   * The engine's log of the run that just ended (the stopped run's when `failed`), from the index
   * the session sends after it (log-source.ts asks for one on every settled or failed status);
   * null when it has not come within `timeoutMs`.
   */
  engineLog(failed: boolean, timeoutMs = 8000): Promise<string | null> {
    const before = this.logs.index;
    return new Promise((resolve) => {
      let wanted: number | null = null;
      let done = false;
      const finish = (text: string | null): void => {
        if (done) return;
        done = true;
        stop();
        clearTimeout(timer);
        if (wanted !== null) this.logs.unwant(wanted);
        resolve(text);
      };
      const check = (): void => {
        const index = this.logs.index;
        if (!index || index === before) return;
        const e = (failed ? index.logs.find((l) => l.failed && l.kind === 'engine') : undefined) ?? index.logs.find((l) => l.kind === 'engine' && !l.failed);
        if (!e) return finish(null);
        if (wanted !== e.num) {
          if (wanted !== null) this.logs.unwant(wanted);
          wanted = e.num;
          this.logs.want(e.num);
        }
        const text = this.logs.current(e.num);
        if (text !== null) finish(text);
      };
      const stop = this.logs.onChange(check);
      const timer = setTimeout(() => finish(null), timeoutMs);
      check();
    });
  }

  /**
   * The Log panel, at the place of `d` in its log if the index has one; else the engine's log of
   * the run that stopped (or the last run's); else the panel as it is.
   */
  showLog(d: Diagnostic | null): void {
    const p = d ? this.logs.placeOf(d.order) : null;
    if (p) this.logPanel.showAt(p.log, p.line);
    else {
      const failed = this.logs.index?.logs.find((l) => l.failed && l.kind === 'engine') ?? this.logs.index?.logs.find((l) => l.kind === 'engine');
      if (failed) this.logPanel.showAt(failed.name, 1);
      else this.logPanel.toggle(true);
    }
  }

  problemExtra(d: Diagnostic): HTMLElement | null {
    // a .bib file's own check, or ChkTeX's: its fixes, and nothing from a run's log
    if (d.kind === 'bib' || d.kind === 'lint') {
      const buttons = this.#fixButtons(d);
      if (buttons.length === 0) return null;
      const box = h('div', { class: 'problem-more', 'data-testid': 'problem-more' }, h('div', { class: 'problem-buttons' }, ...buttons));
      box.addEventListener('click', (e) => e.stopPropagation());
      return box;
    }
    const exp = explain(d.message);
    const key = `${d.severity}|${d.message}|${d.file ?? ''}|${d.line ?? ''}`;
    const open = this.#expanded.has(key);
    const box = h('div', { class: 'problem-more', 'data-testid': 'problem-more' });
    const toggle = h('button', { class: 'problem-toggle', type: 'button', 'aria-expanded': open ? 'true' : 'false', 'data-testid': 'problem-toggle', title: open ? 'Less' : 'More about this problem' }, open ? '▾ Less' : '▸ More');
    const showLog = h('button', { class: 'problem-log', type: 'button', 'data-testid': 'problem-show-log' }, d.fatal ? 'Show Log' : 'Show in Log');
    showLog.addEventListener('click', (e) => {
      e.stopPropagation();
      this.showLog(d);
    });
    const details = h('div', { class: 'problem-details', hidden: !open, 'data-testid': 'problem-details' });
    const fill = (): void => {
      details.replaceChildren();
      if (exp) {
        details.append(h('p', { class: 'problem-meaning', 'data-testid': 'problem-meaning' }, exp.meaning), h('p', { class: 'problem-try', 'data-testid': 'problem-try' }, exp.tryThis));
      }
      const p = this.logs.placeOf(d.order);
      if (p) {
        const entry = this.logs.byName(p.log);
        const text = entry ? this.logs.text(entry.num) : null;
        if (entry && text === null) {
          this.logs.want(entry.num);
          const stop = this.logs.onChange(() => {
            if (this.logs.text(entry.num) !== null) {
              stop();
              if (!details.hidden) fill();
            }
          });
        }
        if (text) details.append(h('pre', { class: 'problem-context', 'data-testid': 'problem-context' }, contextAt(text, p.line).join('\n')));
      }
      if (d.help) details.append(h('pre', { class: 'problem-help', 'data-testid': 'problem-help' }, d.help));
      // the end of the terminal when the engine stopped: here, not in the editor's hover
      if (d.terminal) details.append(h('pre', { class: 'problem-help problem-terminal', 'data-testid': 'problem-terminal' }, d.terminal));
    };
    if (open) fill();
    toggle.addEventListener('click', (e) => {
      e.stopPropagation();
      const now = details.hidden;
      details.hidden = !now;
      toggle.setAttribute('aria-expanded', String(now));
      toggle.textContent = now ? '▾ Less' : '▸ More';
      if (now) {
        this.#expanded.add(key);
        fill();
      } else this.#expanded.delete(key);
    });
    box.addEventListener('click', (e) => e.stopPropagation());
    box.append(h('div', { class: 'problem-buttons' }, ...this.#fixButtons(d), exp || d.help || d.terminal ? toggle : null, showLog), details);
    return box;
  }

  /** A Problems row's fixes: the first as a button, and the others in a menu (More Fixes…). */
  #fixButtons(d: Diagnostic): HTMLElement[] {
    const fixes = this.fixes.fixesFor(d);
    if (fixes.length === 0) return [];
    const first = fixes[0]!;
    const button = h('button', { class: 'problem-fix', type: 'button', 'data-testid': 'problem-fix', 'data-fix': first.id, title: fixDetail(first) }, first.title);
    button.addEventListener('click', (e) => {
      e.stopPropagation();
      void this.fixes.apply(d, first.id);
    });
    if (fixes.length === 1) return [button];
    const more = h('button', { class: 'problem-fix-more', type: 'button', 'aria-haspopup': 'menu', 'aria-expanded': 'false', 'data-testid': 'problem-fix-more' }, 'More Fixes…');
    more.addEventListener('click', (e) => {
      e.stopPropagation();
      this.#fixMenu(d, fixes, more, e.detail === 0);
    });
    return [button, more];
  }

  /** The fixes of a problem as a menu, at `anchor` or at a point. */
  #fixMenu(d: Diagnostic, fixes: readonly QuickFix[], anchor: HTMLElement | null, keyboard: boolean, at?: { x: number; y: number }): void {
    const rows = fixes.map((f) => ({ label: f.title, detail: fixDetail(f), testid: `fix-${f.id}`, run: () => void this.fixes.apply(d, f.id) }));
    this.#popover.open(anchor, menuList(rows, () => this.#popover.close(false)), { label: 'Fixes', keyboard, ...(at ? { at } : {}) });
  }

  /** The fixes of a diagnostic as the error mark's tooltip shows them (editor/src/diagnostics.ts). */
  fixActions(d: Diagnostic): DiagnosticAction[] {
    return this.fixes.fixesFor(d).map((f) => ({ name: f.title, run: () => void this.fixes.apply(d, f.id) }));
  }

  /**
   * Apply Fix: the fixes of an error on the cursor's line (only there, so that what is fixed is
   * what the cursor is at). One fix is applied at once; several are a menu at the cursor.
   */
  #applyFix(): void {
    const editor = this.#host.editor;
    const at = editor.cursorPosition();
    if (!at) return;
    const here = this.#problems.filter((d) => d.severity === 'error' && d.file === at.file && d.line !== undefined && editor.lineNow(d.file, d.line, d.version) === at.line);
    for (const d of here) {
      const fixes = this.fixes.fixesFor(d);
      if (fixes.length === 0) continue;
      if (fixes.length === 1) {
        void this.fixes.apply(d, fixes[0]!.id);
        return;
      }
      this.#fixMenu(d, fixes, null, true, this.#caretPoint());
      return;
    }
    this.#host.notices.show({ id: 'command', tone: 'info', text: here.length > 0 ? 'TeXforge has no fix for this problem.' : 'No problem with a fix on this line.', timeoutMs: 4000 });
  }

  /** Where the cursor is on screen (a menu opens under it), or the editor's corner. */
  #caretPoint(): { x: number; y: number } {
    const view = (this.#host.editor as unknown as { view?: { state: { selection: { main: { head: number } } }; coordsAtPos(p: number): { left: number; bottom: number } | null } | null }).view;
    const c = view ? view.coordsAtPos(view.state.selection.main.head) : null;
    if (c) return { x: c.left, y: c.bottom + 4 };
    const r = this.#host.editorEl.getBoundingClientRect();
    return { x: r.left + 40, y: r.top + 40 };
  }

  /** Insert a construct, and offer the package it needs when the document does not load it. */
  insert(spec: InsertSpec): void {
    if (!this.#editor) return;
    if (!this.#editor.insert(spec)) return;
    const pkg = spec.package;
    if (pkg && this.#mainText && !hasPackage(this.#packages, pkg)) this.#offerPackage(pkg);
  }

  // ---------------------------------------------------------------- internals

  #visible(c: Command): boolean {
    return !c.showsWith || this.#packages.includes(c.showsWith);
  }

  #context(source: Source): CommandContext | null {
    const editor = this.#editor;
    if (!editor) return null;
    return {
      api: this.#host.api,
      editor,
      project: () => this.#host.project(),
      insert: (spec) => this.insert(spec),
      packages: () => this.#packages,
      source,
      ui: {
        toggleLog: () => this.logPanel.toggle(),
        commandPalette: () => void this.#palette.show(),
        shortcuts: () => this.#shortcuts.show(),
        pickSize: (id) =>
          new Promise((resolve) => {
            const anchor = this.toolbar.anchorFor(id);
            const r = this.#host.editorEl.getBoundingClientRect();
            this.toolbar.pickSize(anchor, source !== 'toolbar', anchor ? undefined : { x: r.left + 40, y: r.top + 40 }, resolve);
          }),
        pickTable: (id, o) =>
          new Promise((resolve) => {
            const anchor = this.toolbar.anchorFor(id);
            const r = this.#host.editorEl.getBoundingClientRect();
            this.toolbar.pickTable(anchor, anchor ? undefined : { x: r.left + 40, y: r.top + 40 }, o, resolve);
          }),
        askName: (title, label, suggestions) => this.#prompt.ask(title, label, suggestions),
        nextProblem: (dir) => this.#nextProblem(dir),
        applyFix: () => this.#applyFix(),
        closeTab: () => this.#host.closeTab(),
        cycleTab: (step) => this.#host.cycleTab(step),
        menuItem: (id) => void this.#host.api.commands.menuCommand(id),
        openTexFile: () => this.#host.openTexFile(),
        fitEditor: () => this.#host.fitEditor(),
        notice: (text, tone = 'info') => this.#host.notices.show({ id: 'command', tone, text, timeoutMs: 6000 }),
        editPicture: () => this.#host.editPicture?.(),
        editTable: () => this.#host.editTable?.(),
        newPicture: () => this.#host.newPicture?.(),
        newDiagram: (template) => this.#host.newDiagram?.(template),
        pickDiagram: (id) =>
          new Promise((resolve) => {
            const anchor = this.toolbar.anchorFor(id);
            const r = this.#host.editorEl.getBoundingClientRect();
            this.toolbar.pickDiagram(anchor, anchor ? undefined : { x: r.left + 40, y: r.top + 40 }, resolve);
          }),
        newPlot: () => this.#host.newPlot?.(),
      },
    };
  }

  async #window(c: Command, source: Source): Promise<boolean> {
    const fn = WINDOW_COMMANDS[c.id];
    const ctx = this.#context(source);
    if (!fn || !ctx) return false;
    await fn(ctx);
    return true;
  }

  #paletteEntries(): PaletteEntry[] {
    const s = this.#host.settings();
    return this.runner.commands.filter((c) => c.palette !== false && this.#visible(c)).map((c) => ({
      key: c.id,
      title: titleOf(c, s),
      path: c.menu ? [c.menu.menu, c.menu.submenu].filter(Boolean).join(' → ') : 'Toolbar',
      shortcut: this.runner.keyOf(c.id),
      enabled: this.runner.enabled(c),
      run: () => void this.runner.run(c.id, 'palette'),
    }));
  }

  #symbol(id: string, addPackage: boolean): void {
    const sym = symbolById(id);
    if (!sym) return;
    if (addPackage) {
      if (sym.package) void this.#addPackage(sym.package);
      return;
    }
    this.#editor?.focus();
    this.#editor?.insert({ template: sym.latex });
  }

  #offerPackage(pkg: string): void {
    this.#host.notices.show({
      id: `package-${pkg}`,
      tone: 'info',
      text: `This needs the ${pkg} package, which the document does not load.`,
      actions: [{ label: `Add \\usepackage{${pkg}}`, run: () => void this.#addPackage(pkg) }],
      timeoutMs: 20000,
    });
  }

  /**
   * Add `\usepackage{pkg}` to the main file's preamble for the editor (a pasted table's booktabs,
   * editor assist/paste-table.ts), which says what was done in its own notice.
   */
  addPackage(pkg: string): Promise<PackageAdded> {
    return this.#addPackage(pkg, '', true);
  }

  /**
   * A package a table window's Apply needs, in the main file (the table in another file): xcolor
   * with its table option; `tblr-<name>`, tabularray's library (`\UseTblrLibrary{<name>}`).
   */
  addTablePackage(pkg: string): Promise<PackageAdded> {
    const lib = /^tblr-([a-z]{1,40})$/.exec(pkg);
    if (lib) return this.#addTblrLibrary(lib[1]!);
    return this.#addPackage(pkg, pkg === 'xcolor' ? 'table' : '', true);
  }

  /** `\UseTblrLibrary{name}` in the main file's preamble, after its last \usepackage (tabularray's among them), as an edit of that file. */
  async #addTblrLibrary(name: string): Promise<PackageAdded> {
    const main = this.#host.project()?.main;
    const editor = this.#editor;
    if (!main || !editor) return { error: 'the project has no main file' };
    const text = editor.textOf(main);
    if (text === null) return { error: `${main} is not open` };
    const pre = text.slice(0, Math.max(0, text.search(/\\begin\s*\{document\}/)) || text.length);
    if (new RegExp(`^[^%\\n]*\\\\UseTblrLibrary\\s*\\{[^}]*\\b${name}\\b`, 'm').test(pre)) return { loaded: true };
    const change = usepackageChange(text, 'tabularray');
    if (!change) return { error: `${main} has no \\documentclass line to put it after` };
    const line = `\\UseTblrLibrary{${name}}`;
    editor.insertInto(main, change.from, `\n${line}`);
    this.#factsSoon(0);
    return { added: line, file: main };
  }

  /** Add `\usepackage[options]{pkg}` to the main file's preamble, as an edit of that file (undoable there). */
  async #addPackage(pkg: string, options = '', quiet = false): Promise<PackageAdded> {
    // a script's `tf.ensurePackage` gives these: a package's name, options on one line
    if (!/^[A-Za-z0-9@_.+-]{1,80}$/.test(pkg) || !/^[^\n{}\\]{0,200}$/.test(options)) throw new Error(`“${pkg}” is not a package name with options TeXforge can add`);
    const main = this.#host.project()?.main;
    const editor = this.#editor;
    if (!main || !editor) return { error: 'the project has no main file' };
    let text = editor.textOf(main);
    if (text === null) {
      const read = (await this.#host.api.fs.read(main)) as FileRead;
      const pane = this.#host.editor as EditorPane & { open(r: FileRead, show?: boolean): void };
      pane.open(read, false);
      text = editor.textOf(main);
    }
    if (text === null) return { error: `${main} could not be read` };
    if (documentPackages(text).includes(pkg)) return { loaded: true };
    const change = usepackageChange(text, pkg);
    if (!change) {
      if (!quiet) this.#host.notices.show({ id: `package-${pkg}`, tone: 'warning', text: `${main} has no \\documentclass line to put \\usepackage{${pkg}} after.`, timeoutMs: 8000 });
      return { error: `${main} has no \\documentclass line to put it after` };
    }
    const line = options.trim() ? `\\usepackage[${options.trim()}]{${pkg}}` : `\\usepackage{${pkg}}`;
    editor.insertInto(main, change.from, `\n${line}`);
    if (!quiet) this.#host.notices.show({ id: `package-${pkg}`, tone: 'info', text: `Added ${line} to ${main}.`, timeoutMs: 5000 });
    this.#factsSoon(0);
    return { added: line, file: main };
  }

  #factsSoon(ms: number): void {
    if (this.#factsTimer) clearTimeout(this.#factsTimer);
    this.#factsTimer = setTimeout(() => void this.#refreshFacts(), ms);
  }

  async #refreshFacts(): Promise<void> {
    this.#factsTimer = null;
    const main = this.#host.project()?.main;
    if (!main) return;
    let text = this.#editor?.textOf(main) ?? null;
    if (text === null) {
      if (this.#mainText?.file === main) text = this.#mainText.text;
      else {
        try {
          text = ((await this.#host.api.fs.read(main)) as FileRead).text;
        } catch {
          return;
        }
      }
    }
    this.#mainText = { file: main, text };
    const packages = documentPackages(text);
    if (packages.join(',') === this.#packages.join(',')) return;
    this.#packages = packages;
    this.#host.api.commands.docFacts({ packages });
  }

  /** Next / Previous Problem: the problem after (before) the cursor, by file and line, around the end. */
  #nextProblem(dir: 1 | -1): void {
    const editor = this.#host.editor;
    const list = this.#problems.filter((d) => d.file && d.line !== undefined).map((d) => ({ d, file: d.file!, line: editor.lineNow(d.file!, d.line!, d.version) }));
    if (list.length === 0) {
      this.#host.notices.show({ id: 'command', tone: 'info', text: this.#problems.length ? 'The problems have no place in the source.' : 'No problems.', timeoutMs: 3000 });
      return;
    }
    const main = this.#host.project()?.main ?? '';
    const rank = (f: string): string => (f === main ? '' : f);
    list.sort((a, b) => rank(a.file).localeCompare(rank(b.file)) || a.line - b.line);
    const at = editor.cursorPosition();
    const here = at ? { file: at.file, line: at.line } : { file: main, line: 0 };
    const cmp = (x: { file: string; line: number }): number => rank(x.file).localeCompare(rank(here.file)) || x.line - here.line;
    const target = dir === 1 ? (list.find((x) => cmp(x) > 0) ?? list[0]!) : ([...list].reverse().find((x) => cmp(x) < 0) ?? list[list.length - 1]!);
    this.#host.reveal(target.file, target.line);
    this.#host.notices.show({ id: 'command', tone: target.d.severity === 'error' ? 'error' : 'info', text: target.d.message, timeoutMs: 4000 });
  }
}

/** A fix's tooltip: what it will do. */
function fixDetail(f: QuickFix): string {
  switch (f.kind) {
    case 'package':
      return 'Adds the line to the main file’s preamble';
    case 'edit':
      return `Changes ${f.file}`;
    case 'goto':
      return 'Shows where the group began';
    case 'choose-file':
      return 'Choose the file, and put its path here';
  }
}

/** Copy text: the async clipboard where allowed, else the old way through a hidden field. */
async function copyText(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    return;
  } catch {
    // fall back below
  }
  const ta = h('textarea', { class: 'offscreen', 'aria-hidden': 'true' });
  ta.value = text;
  document.body.append(ta);
  ta.select();
  document.execCommand('copy');
  ta.remove();
}

/** A small question in the window: a name, with suggestions (Insert → Environment…). */
class NamePrompt {
  readonly element: HTMLElement;
  readonly #title: HTMLElement;
  readonly #label: HTMLElement;
  readonly #input: HTMLInputElement;
  readonly #list: HTMLDataListElement;
  #resolve: ((v: string | null) => void) | null = null;

  constructor() {
    this.#title = h('h2', { class: 'np-title' });
    this.#label = h('span', {});
    this.#list = h('datalist', { id: 'np-suggestions' });
    this.#input = h('input', { class: 'np-input', type: 'text', list: 'np-suggestions', spellcheck: 'false', autocomplete: 'off', 'data-testid': 'name-prompt-input' });
    const ok = h('button', { class: 'np-ok', type: 'submit', 'data-testid': 'name-prompt-ok' }, 'Insert');
    const cancel = h('button', { class: 'np-cancel', type: 'button' }, 'Cancel');
    cancel.addEventListener('click', () => this.#done(null));
    const form = h('form', { class: 'np-box', role: 'dialog', 'aria-modal': 'true' }, this.#title, h('label', { class: 'np-label' }, this.#label, this.#input), this.#list, h('div', { class: 'np-buttons' }, cancel, ok));
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      this.#done(this.#input.value);
    });
    form.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        this.#done(null);
      }
    });
    this.element = h('div', { class: 'np-overlay', hidden: true, 'data-testid': 'name-prompt' }, form);
  }

  ask(title: string, label: string, suggestions: readonly string[]): Promise<string | null> {
    this.#done(null);
    this.#title.textContent = title;
    this.#label.textContent = label;
    this.#list.replaceChildren(...suggestions.slice(0, 60).map((s) => h('option', { value: s })));
    this.#input.value = suggestions[0] ?? '';
    this.element.hidden = false;
    this.#input.focus();
    this.#input.select();
    return new Promise((resolve) => (this.#resolve = resolve));
  }

  #done(v: string | null): void {
    const r = this.#resolve;
    this.#resolve = null;
    this.element.hidden = true;
    r?.(v);
  }
}
