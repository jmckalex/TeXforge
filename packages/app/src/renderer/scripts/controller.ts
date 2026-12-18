/**
 * Snippets and scripts in the window (docs/18): the snippet files read from main, the library
 * made of them as the settings say, given to the editor; the commands they define, in the
 * runner (palette, keys) and the Scripts menu; their problems and a project's own scripts said
 * in notices; Snippets Here…, Why Didn't It Expand?, keyboard macros, the Snippets page,
 * importing. One per window; the registry's Scripts commands find it with `currentScripts()`.
 */

import './scripts.css';

import type { EditorView } from '@codemirror/view';
import {
  explainAt, macroScript, MacroRecorder, previewOf, replay, replayOnLines, scriptsSettled, snippetsHere, startRecording, stopRecording, type MacroStep, type SnippetConfig,
} from '@texforge/editor';
import { importSnippets, SCRIPT_COMMAND_ID, SnippetLibrary, type Command as ScriptCommand, type Snippet } from '@texforge/editor/snippets';

import type { ProjectInfo, RendererSettings, TexforgeApi } from '../../shared/api.ts';
import type { Command } from '../../shared/commands/index.ts';
import { scriptMayRun } from '../../shared/commands/script-allowed.ts';
import type { ScriptMenuState, SnippetFileText } from '../../shared/scripts-api.ts';
import type { CommandRunner, Source } from '../commands/runner.ts';
import type { Notices } from '../notices.ts';
import type { EditorPane } from '../panes.ts';
import { WindowScripts } from './host.ts';
import { SnippetsPage } from './page.ts';
import { ListPicker } from './picker.ts';

/** The editor pane's snippet side (TexEditorPane). */
interface SnippetPane {
  setSnippets(cfg: Partial<SnippetConfig>): void;
  readonly snippets: SnippetConfig;
  insertSnippet(s: Snippet): boolean;
  readonly view: EditorView | null;
  readonly completionData: { labels(): ReadonlyArray<{ key: string; text?: string }>; citations(): ReadonlyArray<{ key: string; label?: string }> };
  readonly active: string | null;
  textOf(file: string): string | null;
}

function snippetPane(p: EditorPane): SnippetPane | null {
  const x = p as EditorPane & Partial<SnippetPane>;
  return typeof x.setSnippets === 'function' && 'view' in x ? (x as unknown as SnippetPane) : null;
}

export interface ScriptsHost {
  api: TexforgeApi;
  editor: EditorPane;
  notices: Notices;
  runner: CommandRunner;
  settings(): RendererSettings;
  project(): ProjectInfo | null;
  packages(): string[];
  askName(title: string, label: string, suggestions: readonly string[]): Promise<string | null>;
  /** Add `\usepackage[options]{name}` to the main document if it lacks it. */
  addPackage(name: string, options: string): Promise<void>;
}

let current: ScriptsController | null = null;

/** The window's scripts, for the registry's Scripts commands. */
export function currentScripts(): ScriptsController | null {
  return current;
}

const SOURCE_WORDS = { builtin: 'TeXforge’s own', user: 'yours', project: 'this project’s' } as const;

export class ScriptsController {
  readonly #host: ScriptsHost;
  readonly #pane: SnippetPane | null;
  readonly scripts: WindowScripts;
  readonly #picker = new ListPicker();
  readonly page: SnippetsPage;
  #files: SnippetFileText[] = [];
  #userDir = '';
  #library = SnippetLibrary.empty();
  #settingsKey = '';
  #problemsShown = '';
  /** Projects whose own scripts were announced in this window (root → what was said). */
  readonly #announced = new Map<string, string>();
  #loading: Promise<void> | null = null;
  #again = false;
  #recorder: MacroRecorder | null = null;
  #macro: MacroStep[] | null = null;
  #macroCount = 0;

  constructor(host: ScriptsHost) {
    this.#host = host;
    this.#pane = snippetPane(host.editor);
    this.scripts = new WindowScripts({
      view: () => this.#pane?.view ?? null,
      file: () => this.#pane?.active ?? null,
      main: () => host.project()?.main ?? null,
      labels: () => this.#pane?.completionData.labels() ?? [],
      citations: () => this.#pane?.completionData.citations() ?? [],
      packages: () => host.packages(),
      preamble: () => {
        const main = host.project()?.main;
        const text = main ? (this.#pane?.textOf(main) ?? '') : '';
        const i = text.indexOf('\\begin{document}');
        return i < 0 ? '' : text.slice(0, i);
      },
      ask: (q, initial) => host.askName(q, '', initial ? [initial] : []),
      choose: (items, title) => this.#picker.pick(title || 'Choose', items.map((x) => ({ label: x.label, detail: x.detail }))),
      read: async (p) => this.#pane?.textOf(p) ?? (await host.api.fs.read(p)).text,
      files: async () => (await host.api.project.files()).map((f) => f.path),
      run: (id) => this.#runAllowed(id),
      addPackage: (name, options) => host.addPackage(name, options),
      message: (text) => host.notices.show({ id: 'script-message', tone: 'info', text, timeoutMs: 8000 }),
      report: (error) => this.#report(error),
    });
    this.page = new SnippetsPage({
      files: () => this.#files,
      library: () => this.#library,
      hasProject: () => host.project() !== null,
      userDir: () => this.#userDir,
      save: async (source, name, text, expect) => {
        const r = await host.api.scripts.write(source, name, text, expect);
        if (!r.ok) return r.message ?? 'Not saved.';
        await this.reload();
        return null;
      },
      scripts: () => this.scripts,
      askName: (title, label, initial) => host.askName(title, label, [initial]),
    });
    document.body.append(this.#picker.element, this.page.element);
    host.api.on('snippets-changed', () => void this.reload());
    host.runner.onRun = (id, source) => {
      // a macro keeps the commands run from a menu or the palette; those run by a key are keys already
      if (this.#recorder && source !== 'key' && source !== 'menu-key' && !id.startsWith('scripts.')) this.#recorder.command(id);
    };
    current = this;
    void this.reload();
  }

  get library(): SnippetLibrary {
    return this.#library;
  }

  /** The project changed: its files. */
  projectChanged(): void {
    void this.reload();
  }

  /** The settings changed: the library again if what it depends on did. */
  applySettings(s: RendererSettings): void {
    const key = JSON.stringify(s.snippets ?? {});
    if (key === this.#settingsKey) return;
    this.#settingsKey = key;
    this.#build();
  }

  /** Read the files again (one reading at a time; a change during one reads again after it). */
  reload(): Promise<void> {
    if (this.#loading) {
      this.#again = true;
      return this.#loading;
    }
    this.#loading = (async () => {
      do {
        this.#again = false;
        try {
          const r = await this.#host.api.scripts.load();
          this.#files = r.files;
          this.#userDir = r.userDir;
          if (r.unreadable.length) this.#host.notices.show({ id: 'snippets-unreadable', tone: 'warning', text: `Some snippet files were not read: ${r.unreadable.join('; ')}` });
          else this.#host.notices.close('snippets-unreadable');
        } catch (err) {
          this.#report(`Snippet files could not be read: ${(err as Error).message}`);
        }
        this.scripts.reset();
        this.#build();
      } while (this.#again);
    })().finally(() => (this.#loading = null));
    return this.#loading;
  }

  #build(): void {
    const s = this.#host.settings().snippets ?? {};
    const files = this.#files.filter((f) => (f.source !== 'builtin' || s.builtin !== false) && (f.source !== 'project' || s.project !== false));
    this.#library = new SnippetLibrary(files.map((f) => ({ source: f.source, file: f.file, text: f.text })));
    this.#pane?.setSnippets({
      library: this.#library,
      enabled: s.enabled === true,
      auto: s.autoExpand !== false,
      scripts: this.scripts,
      report: (m) => this.#report(m),
    });
    this.#commands();
    this.#problems();
    this.#announce(files);
    this.#menu();
    this.page.refresh();
  }

  #commands(): void {
    const cs: Command[] = this.#library.commands.map((c) => ({
      id: c.id,
      title: c.title,
      run: 'window',
      scope: 'editor',
      ...(c.key ? { key: c.key } : {}),
      menu: { menu: 'Scripts', ...(c.menu ? { submenu: c.menu } : {}) },
      detail: `${SOURCE_WORDS[c.source]}: ${c.file}, line ${c.line}`,
    }));
    const keys = this.#host.runner.setExtraCommands(cs, (id, source) => this.runCommand(id, source));
    const problems = keys.problems.filter((p) => SCRIPT_COMMAND_ID.test(p.id)).map((p) => p.reason);
    if (problems.length) this.#host.notices.show({ id: 'snippet-keys', tone: 'warning', text: `Some keys of snippet files were not given: ${problems.join('; ')}.` });
    else this.#host.notices.close('snippet-keys');
  }

  #problems(): void {
    const errors = this.#library.problems.filter((p) => p.severity === 'error');
    const key = errors.map((p) => `${p.file}:${p.line}:${p.message}`).join('\n');
    if (key === this.#problemsShown) return;
    this.#problemsShown = key;
    if (!errors.length) {
      this.#host.notices.close('snippet-problems');
      return;
    }
    const first = errors[0]!;
    const f = this.#files.find((x) => x.file === first.file);
    this.#host.notices.show({
      id: 'snippet-problems',
      tone: 'warning',
      text: `${errors.length === 1 ? 'A snippet file has a problem' : `Snippet files have ${errors.length} problems`}: ${first.file}, line ${first.line}: ${first.message}`,
      detail: errors.length > 1 ? errors.slice(1, 4).map((p) => `${p.file}, line ${p.line}: ${p.message}`).join('\n') : undefined,
      actions: [{ label: 'Edit Snippets…', run: () => this.page.show(f ? { source: f.source, name: f.name, line: first.line } : {}) }],
    });
  }

  /** The first time a project's own snippets load in the window: a notice, not a question (the owner's decision, docs/18 §8). */
  #announce(files: readonly SnippetFileText[]): void {
    const root = this.#host.project()?.root;
    if (!root) return;
    const own = files.filter((f) => f.source === 'project');
    if (!own.length) return;
    const snippets = this.#library.snippets.filter((s) => s.source === 'project');
    const commands = this.#library.commands.filter((c) => c.source === 'project');
    const withCode = snippets.filter((s) => s.code).length + commands.filter((c) => c.code).length;
    const said = `${snippets.length} snippet${snippets.length === 1 ? '' : 's'}${commands.length ? `, ${commands.length} command${commands.length === 1 ? '' : 's'}` : ''}${withCode ? `, ${withCode} with code` : ''}`;
    const before = this.#announced.get(root);
    // again only if it brings more code than it did
    if (before !== undefined && !(withCode > 0 && before !== said && /with code/.test(said) && !before.includes(`${withCode} with code`))) return;
    this.#announced.set(root, said);
    this.#host.notices.show({
      id: 'project-scripts',
      tone: 'info',
      text: `This project has its own scripts: ${said}.`,
      detail: 'They run in the same sandbox as yours: they change only the editor’s text, and cannot write files or run programs.',
      actions: [
        { label: 'Show Them', run: () => this.page.show({ source: 'project', name: own[0]!.name }) },
        { label: 'Turn Off for All Projects', run: () => void this.#host.api.settings.set({ snippets: { project: false } }) },
      ],
      timeoutMs: 20000,
    });
  }

  #menu(): void {
    const s = this.#host.settings().snippets ?? {};
    const counts = (file: string) => {
      const ss = this.#library.snippets.filter((x) => x.file === file);
      const cs = this.#library.commands.filter((x) => x.file === file);
      return { snippets: ss.length + cs.filter((c) => !c.snippet).length, code: ss.filter((x) => x.code).length + cs.filter((c) => c.code).length, problems: this.#library.problems.filter((p) => p.file === file && p.severity === 'error').length };
    };
    const used = this.#files.filter((f) => (f.source !== 'builtin' || s.builtin !== false) && (f.source !== 'project' || s.project !== false));
    const state: ScriptMenuState = {
      files: used.map((f) => ({ source: f.source, file: f.file, ...counts(f.file) })),
      projectOff: s.project === false ? this.#files.filter((f) => f.source === 'project').length : 0,
      commands: this.#library.commands.map((c) => ({ id: c.id, title: c.title, ...(c.menu ? { menu: c.menu } : {}), ...(this.#host.runner.keys.byId.get(c.id) ? { accelerator: this.#host.runner.keys.byId.get(c.id)!.accelerator } : {}) })),
      recording: this.#recorder !== null,
      hasMacro: (this.#macro?.length ?? 0) > 0,
    };
    this.#host.api.scripts.menu(state);
  }

  #report(message: string): void {
    this.#host.notices.show({ id: 'script-error', tone: 'error', text: message, timeoutMs: 12000, actions: [{ label: 'Edit Snippets…', run: () => this.page.show() }] });
  }

  // ---------------------------------------------------------------- commands of snippet files

  /** Run a command of a snippet file (the runner calls this for ids it does not have). */
  async runCommand(id: string, _source: Source): Promise<boolean> {
    const c: ScriptCommand | undefined = this.#library.command(id);
    if (!c) return false;
    return this.scripts.command(c);
  }

  /** `tf.run`: only the allow list (checked again here: the one place a script reaches the app's commands). */
  async #runAllowed(id: string): Promise<boolean> {
    if (!scriptMayRun(id)) throw new Error(`“${id}” is not a command scripts may run`);
    if (id.startsWith('menu:')) return this.#host.api.commands.menuCommand(id.slice(5));
    return this.#host.runner.run(id, 'palette');
  }

  // ---------------------------------------------------------------- Snippets Here…, Why Didn't It Expand?

  async snippetsHere(): Promise<void> {
    const view = this.#pane?.view;
    if (!view) return;
    const off = this.#host.settings().snippets?.enabled !== true;
    const list = off ? [] : snippetsHere(view.state);
    const unit = '  ';
    const i = await this.#picker.pick(
      'Snippets Here',
      list.map((s) => ({
        label: s.regex ? shortPattern(s.trigger) : s.trigger,
        detail: s.description,
        aside: `${s.auto ? 'as typed' : 'Tab'} · ${SOURCE_WORDS[s.source]}`,
        preview: previewOf(s, unit),
      })),
      {
        placeholder: 'Find a snippet that can expand here',
        note: off ? 'Snippets are off: turn on Expand snippets in Settings, under Snippets and Scripts.' : list.length ? undefined : 'No snippet can expand here.',
      },
    );
    if (i === null) return;
    const s = list[i]!;
    view.focus();
    this.#pane?.insertSnippet(s);
  }

  async why(): Promise<void> {
    const view = this.#pane?.view;
    if (!view) return;
    const t = explainAt(view.state);
    const items = t.rows.map((r) => ({
      label: `${r.snippet.regex ? shortPattern(r.snippet.trigger) : r.snippet.trigger} — ${r.verdict === 'as-typed' ? 'expands as typed' : r.verdict === 'tab' ? 'expands with Tab' : 'does not expand'}`,
      detail: r.snippet.description,
      aside: `${r.snippet.file}:${r.snippet.line}`,
      preview: r.reasons.length ? r.reasons.map((x) => `• ${x}`).join('\n') : `It matched “${r.matched}”; nothing stops it.`,
    }));
    const note = [`Before the cursor: “${t.before.trimStart()}”. Here: ${t.here}.`, ...t.notes].join(' ');
    const i = await this.#picker.pick('Why Didn’t It Expand?', items, { note: items.length ? note : `${note} No snippet’s trigger ends at the cursor.`, placeholder: 'Choose one to see it in its file' });
    if (i === null) return;
    const s = t.rows[i]!.snippet;
    const f = this.#files.find((x) => x.file === s.file && x.source === s.source);
    if (f) this.page.show({ source: f.source, name: f.name, line: s.line });
  }

  // ---------------------------------------------------------------- keyboard macros

  get recording(): boolean {
    return this.#recorder !== null;
  }

  toggleRecording(): void {
    if (this.#recorder) {
      const steps = stopRecording() ?? [];
      this.#recorder = null;
      this.#host.notices.close('macro');
      if (steps.length) {
        this.#macro = steps;
        this.#host.notices.show({ id: 'macro', tone: 'info', text: `Macro recorded: ${describeSteps(steps)}.`, timeoutMs: 6000, actions: [{ label: 'Save as Command…', run: () => void this.saveMacro() }] });
      } else this.#host.notices.show({ id: 'macro', tone: 'info', text: 'Nothing was recorded; the last macro is kept.', timeoutMs: 5000 });
      this.#menu();
      return;
    }
    const keys = ['scripts.record-macro', 'scripts.replay-macro'].map((id) => this.#host.runner.keys.byId.get(id)?.key).filter((k): k is string => !!k);
    this.#recorder = new MacroRecorder(keys);
    startRecording(this.#recorder);
    const stop = this.#host.runner.keyOf('scripts.record-macro');
    this.#host.notices.show({
      id: 'macro',
      tone: 'info',
      text: `Recording a macro: typing and keys in the editor, not the mouse.${stop ? ` ${stop} stops.` : ''}`,
      sticky: true,
      actions: [{ label: 'Stop', run: () => this.toggleRecording() }],
    });
    this.#menu();
    this.#pane?.view?.focus();
  }

  async replayMacro(times = 1): Promise<void> {
    const view = this.#pane?.view;
    if (!view || !this.#macro?.length || this.#recorder) return;
    await replay(view, this.#macro, times, this.#replayOptions(view));
  }

  async replayMacroTimes(): Promise<void> {
    if (!this.#macro?.length) return;
    const n = await this.#host.askName('Replay Macro', 'How many times?', ['10']);
    const times = Number(n);
    if (!n || !Number.isInteger(times) || times < 1 || times > 10000) return;
    await this.replayMacro(times);
  }

  async replayMacroLines(): Promise<void> {
    const view = this.#pane?.view;
    if (!view || !this.#macro?.length || this.#recorder) return;
    await replayOnLines(view, this.#macro, this.#replayOptions(view));
  }

  #replayOptions(view: EditorView) {
    return {
      command: (id: string) => (scriptMayRun(id) || id.startsWith('insert.') ? this.#host.runner.run(id, 'palette') : false),
      settle: () => scriptsSettled(view),
    };
  }

  /** The last macro as a command in the user's snippet file, to edit and save there. */
  async saveMacro(): Promise<void> {
    if (!this.#macro?.length) return;
    const name = await this.#host.askName('Save Macro as Command', 'Its name in menus and the palette', [`Macro ${++this.#macroCount}`]);
    if (!name) return;
    const id = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || `macro-${this.#macroCount}`;
    const body = macroScript(this.#macro);
    const block = `# Recorded ${new Date().toISOString().slice(0, 10)}. A key: add a line \`key Mod-Alt-1\` above \`command\`.\nmenu Macros\ncommand ${id} "${name.replace(/"/g, '')}"\n${body}\nendcommand\n`;
    this.page.show({ source: 'user', name: this.#mainUserFile(), append: block });
  }

  #mainUserFile(): string {
    return this.#files.find((f) => f.source === 'user')?.name ?? 'my.snippets';
  }

  // ---------------------------------------------------------------- the Snippets page, new snippets, importing

  edit(): void {
    this.page.show();
  }

  /** The selected LaTeX as a new snippet in the user's file: text that repeats becomes a field and its mirrors. */
  newFromSelection(): void {
    const view = this.#pane?.view;
    const sel = view?.state.selection.main;
    const text = view && sel && !sel.empty ? view.state.sliceDoc(sel.from, sel.to) : '';
    this.page.show({ source: 'user', name: this.#mainUserFile(), append: `snippet new "${text ? 'from a selection' : 'a new snippet'}"\n${text ? bodyFromText(text) : '$0'}\nendsnippet\n` });
  }

  async importFile(): Promise<void> {
    const chosen = await this.#host.api.scripts.importDialog().catch((err: Error) => {
      this.#report(err.message);
      return null;
    });
    if (!chosen) return;
    const r = importSnippets(chosen.name, chosen.text);
    if (r.report.imported === 0) {
      this.#host.notices.show({ id: 'import', tone: 'warning', text: `Nothing could be imported from ${chosen.name}.`, detail: r.report.notes.slice(0, 6).join('\n') });
      return;
    }
    const base = chosen.name.replace(/\.(json|code-snippets|snippets|hsnips)$/i, '').replace(/[^\w .+-]/g, '-').slice(0, 60) || 'imported';
    const taken = new Set(this.#files.filter((f) => f.source === 'user').map((f) => f.name));
    let name = `${base}.snippets`;
    for (let n = 2; taken.has(name); n++) name = `${base} ${n}.snippets`;
    const w = await this.#host.api.scripts.write('user', name, r.text, '');
    if (!w.ok) {
      this.#report(`The imported snippets were not saved: ${w.message ?? ''}`);
      return;
    }
    await this.reload();
    const notes = r.report.notes;
    this.#host.notices.show({
      id: 'import',
      tone: notes.length ? 'warning' : 'info',
      text: `Imported ${r.report.imported} snippet${r.report.imported === 1 ? '' : 's'} from ${chosen.name} into ${name}${notes.length ? `; ${notes.length} note${notes.length === 1 ? '' : 's'} on what did not map` : ''}.`,
      detail: notes.slice(0, 8).join('\n') || undefined,
      actions: [{ label: 'Show the File', run: () => this.page.show({ source: 'user', name }) }],
      timeoutMs: 30000,
    });
  }

  async openFolder(): Promise<void> {
    await this.#host.api.scripts.openFolder();
  }
}

/** A regular-expression trigger for a list: `/…/`, cut short (the description says what it is). */
function shortPattern(p: string): string {
  return p.length > 18 ? `/${p.slice(0, 16)}…/` : `/${p}/`;
}

/** A short account of a macro's steps (`12 characters, 3 keys`). */
function describeSteps(steps: readonly MacroStep[]): string {
  let chars = 0;
  let keys = 0;
  let commands = 0;
  for (const s of steps) {
    if ('text' in s) chars += s.text.length;
    else if ('key' in s) keys++;
    else commands++;
  }
  return [chars ? `${chars} character${chars === 1 ? '' : 's'} typed` : '', keys ? `${keys} key${keys === 1 ? '' : 's'}` : '', commands ? `${commands} command${commands === 1 ? '' : 's'}` : ''].filter(Boolean).join(', ');
}

/**
 * A snippet body from LaTeX text: the words that repeat (an environment's name, a variable)
 * become fields, the first a placeholder and the others its mirrors; `$` before a digit keeps
 * its escape. At most five fields, the longest words first.
 */
export function bodyFromText(text: string): string {
  const words = new Map<string, number>();
  for (const m of text.matchAll(/(?<![\\\w])[A-Za-z][A-Za-z0-9]{1,30}(?!\w)/g)) words.set(m[0], (words.get(m[0]) ?? 0) + 1);
  // TeX's own words are not what changes
  const common = new Set(['begin', 'end', 'label', 'ref', 'item', 'frac', 'left', 'right', 'text', 'mathrm', 'the', 'and', 'of', 'to', 'in', 'a', 'is']);
  const chosen = [...words].filter(([w, n]) => n >= 2 && !common.has(w)).sort((a, b) => b[0].length - a[0].length || b[1] - a[1]).slice(0, 5).map(([w]) => w);
  let body = text.replace(/\$(?=\d|\{\d)/g, '\\$');
  if (!chosen.length) return `${body}$0`;
  const pattern = new RegExp(`(?<![\\\\\\w])(${chosen.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})(?!\\w)`, 'g');
  const seen = new Map<string, number>();
  body = body.replace(pattern, (w: string) => {
    const n = seen.get(w);
    if (n !== undefined) return `$${n}`;
    const k = seen.size + 1;
    seen.set(w, k);
    return `\${${k}:${w}}`;
  });
  return `${body}$0`;
}

