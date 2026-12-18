/**
 * The window's side of scripts (docs/18 §6, §8): the worker that runs them (worker.ts), the
 * snapshot `tf` reads, the changes a script makes applied to the editor as one undo step, and
 * the answers to its calls. Each call is checked here: `run` only for the allow list
 * (shared/commands/script-allowed.ts), `read` and `files` only for the project's own files, and
 * nothing that writes a file, runs a program or opens a link exists to be called.
 */

import { EditorSelection, type EditorState, type Text } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import { asOneStep, contextFactsAt, insertSnippet, keyEvent, scriptsSettled, typeText, type ScriptHost, type SnippetCodeRequest, type SnippetCodeResult } from '@texforge/editor';
import { SnippetLibrary, testCondition, walk, type Command, type Condition, type ContextFacts, type GlobalCode, type Snippet } from '@texforge/editor/snippets';
import { runScopeHandlers } from '@codemirror/view';

import { scriptMayRun } from '../../shared/commands/script-allowed.ts';
import { LIMITS, type CodePiece, type RunKind, type RunRequest, type RunResult } from './sandbox.ts';
import type { FromWorker, ToWorker } from './serve.ts';

/** What the window gives scripts. */
export interface ScriptWindow {
  view(): EditorView | null;
  /** The file on screen and the document it belongs to (project paths). */
  file(): string | null;
  main(): string | null;
  labels(): ReadonlyArray<{ key: string; text?: string }>;
  citations(): ReadonlyArray<{ key: string; label?: string }>;
  packages(): readonly string[];
  /** The main document's preamble. */
  preamble(): string;
  ask(question: string, initial: string): Promise<string | null>;
  choose(items: ReadonlyArray<{ label: string; detail: string }>, title: string): Promise<number | null>;
  /** A project file's text (a path inside the project; refused otherwise). */
  read(path: string): Promise<string>;
  /** The project's files. */
  files(): Promise<string[]>;
  /** Run a command of the allow list (checked before this is called). */
  run(id: string): Promise<boolean>;
  addPackage(name: string, options: string): Promise<void>;
  message(text: string): void;
  report(error: string): void;
}

interface Batch {
  effects: Array<{ k: 'change'; from: number; to: number; insert: string } | { k: 'message'; text: string }>;
  sels: Array<[number, number]>;
}

/** The section the cursor is under: `{level, title, label}`. */
function sectionAt(state: EditorState, pos: number): { level: string; title: string; label: string | null } | null {
  const from = Math.max(0, pos - 40_000);
  const text = state.sliceDoc(from, pos);
  const re = /\\(part|chapter|section|subsection|subsubsection|paragraph)\*?(?:\[[^\]]*\])?\{([^{}]*(?:\{[^{}]*\}[^{}]*)*)\}(\s*\\label\{([^}]*)\})?/g;
  let last: RegExpExecArray | null = null;
  for (let m = re.exec(text); m; m = re.exec(text)) last = m;
  return last ? { level: last[1]!, title: last[2]!, label: last[4] ?? null } : null;
}

/** A glob (`*.bib`, `chapters/*.tex`, `**\/*.tex`) as a regular expression on project paths. */
export function globToRegExp(glob: string): RegExp {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i]!;
    if (c === '*' && glob[i + 1] === '*') {
      re += '.*';
      i++;
      if (glob[i + 1] === '/') i++;
    } else if (c === '*') re += '[^/]*';
    else if (c === '?') re += '[^/]';
    else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`);
}

/** A project path a script may read: relative, inside the project, no `..`. */
export function projectPathOk(p: string): boolean {
  return p.length > 0 && p.length < 1000 && !/^[/\\~]/.test(p) && !/^[A-Za-z]:/.test(p) && !p.split(/[\\/]/).includes('..') && !p.includes('\0');
}

/** What the host needs of its worker (a Worker; in tests, the sandbox in-process). */
export interface ScriptWorker {
  postMessage(m: ToWorker): void;
  terminate(): void;
  onmessage: ((e: MessageEvent<FromWorker>) => void) | null;
  onerror: ((e: ErrorEvent) => void) | null;
}

export class WindowScripts implements ScriptHost {
  readonly #win: ScriptWindow;
  readonly #makeWorker: () => ScriptWorker;
  #worker: ScriptWorker | null = null;
  #ready: Promise<string | null> | null = null;
  #nextId = 1;
  readonly #runs = new Map<number, { done: (r: RunResult) => void; call: (name: string, payload: string) => Promise<string>; timer: ReturnType<typeof setTimeout> | null; limit: number }>();
  /** Commands of snippet files running now (a script's tf.run of another: at most a few deep). */
  #depth = 0;

  /** `worker`: the worker's script, or (tests) a function that makes something that talks as one. */
  constructor(win: ScriptWindow, worker: string | (() => ScriptWorker) = 'script-worker.js') {
    this.#win = win;
    this.#makeWorker = typeof worker === 'string' ? () => new Worker(worker, { type: 'module', name: 'texforge-scripts' }) : worker;
  }

  /** The files were read again: the worker forgets every file's code. */
  reset(): void {
    this.#worker?.postMessage({ t: 'reset' } satisfies ToWorker);
  }

  dispose(): void {
    this.#worker?.terminate();
    this.#worker = null;
    this.#ready = null;
  }

  #start(): Promise<string | null> {
    if (this.#ready) return this.#ready;
    const w = this.#makeWorker();
    this.#worker = w;
    this.#ready = new Promise((resolve) => {
      w.onmessage = (e: MessageEvent<FromWorker>) => {
        const m = e.data;
        if (m.t === 'ready') resolve(null);
        else if (m.t === 'failed') resolve(m.error);
        else if (m.t === 'call') this.#onCall(m.id, m.callId, m.name, m.payload);
        else if (m.t === 'done') this.#finish(m.id, m.result);
      };
      w.onerror = (e: { message?: string }) => {
        resolve(e.message || 'the script worker failed');
        this.#lost('the script worker stopped');
      };
    });
    return this.#ready;
  }

  /** The worker is gone (stopped by the watchdog, or failed): every run in it fails; the next starts a new one. */
  #lost(why: string): void {
    this.#worker?.terminate();
    this.#worker = null;
    this.#ready = null;
    for (const [id] of this.#runs) this.#finish(id, { ok: false, values: [], finish: null, error: why });
  }

  /** A watchdog for a run: the worker answers within its limit (and some), or is stopped. */
  #arm(id: number): void {
    const r = this.#runs.get(id);
    if (!r) return;
    if (r.timer) clearTimeout(r.timer);
    r.timer = setTimeout(() => this.#lost('a script did not stop when told to; its worker was stopped'), r.limit + 3000);
  }

  #onCall(id: number, callId: number, name: string, payload: string): void {
    const r = this.#runs.get(id);
    const reply = (ok: boolean, value: string) => {
      this.#worker?.postMessage({ t: 'reply', callId, ok, value } satisfies ToWorker);
      this.#arm(id);
    };
    if (!r) return reply(false, 'the run is over');
    if (r.timer) clearTimeout(r.timer);
    r.timer = null;
    r.call(name, payload).then(
      (v) => reply(true, v),
      (err: unknown) => reply(false, err instanceof Error ? err.message : String(err)),
    );
  }

  #finish(id: number, result: RunResult): void {
    const r = this.#runs.get(id);
    if (!r) return;
    this.#runs.delete(id);
    if (r.timer) clearTimeout(r.timer);
    r.done(result);
  }

  async #run(req: RunRequest, call: (name: string, payload: string) => Promise<string>): Promise<RunResult> {
    const failed = await this.#start();
    if (failed) return { ok: false, values: [], finish: null, error: `Scripts cannot run: ${failed}` };
    const id = this.#nextId++;
    const limit = req.kind === 'command' ? LIMITS.commandMs : LIMITS.snippetMs;
    return new Promise<RunResult>((done) => {
      this.#runs.set(id, { done, call, timer: null, limit });
      this.#arm(id);
      this.#worker!.postMessage({ t: 'run', id, req } satisfies ToWorker);
    });
  }

  // ---------------------------------------------------------------- the snapshot

  #snapshot(state: EditorState, kind: RunKind, o: { match?: readonly string[]; visual?: string; fields?: readonly string[]; at?: number } = {}): string {
    const pos = o.at ?? state.selection.main.head;
    let facts: ContextFacts | null = null;
    const f = () => (facts ??= contextFactsAt(state, pos, pos));
    const context = {
      get math() { return f().math; },
      get inline() { return f().math === 'inline'; },
      get display() { return f().math === 'display'; },
      get text() { return !f().math && !f().comment && !f().verbatim; },
      get comment() { return f().comment; },
      get verbatim() { return f().verbatim; },
      get preamble() { return f().preamble; },
      get envs() { return f().envs; },
      get env() { return f().envs[0] ?? null; },
      get argument() { return f().arg; },
      section: sectionAt(state, pos),
    };
    const sels = [state.selection.main, ...state.selection.ranges.filter((r) => r !== state.selection.main)].map((r) => [r.anchor, r.head]);
    const file = this.#win.file();
    return JSON.stringify({
      kind,
      text: state.doc.toString(),
      sels,
      file,
      name: file ? file.slice(file.lastIndexOf('/') + 1) : '',
      main: this.#win.main(),
      context: JSON.parse(JSON.stringify(context)),
      labels: this.#win.labels().map((l) => ({ key: l.key, text: l.text ?? '' })),
      citations: this.#win.citations().map((c) => ({ key: c.key, label: c.label ?? '' })),
      packages: this.#win.packages(),
      preamble: kind === 'command' || kind === 'snippet' ? this.#win.preamble() : '',
      match: o.match ?? [],
      visual: o.visual ?? '',
      fields: o.fields ?? [],
    });
  }

  // ---------------------------------------------------------------- calls

  /** The calls every kind of code may make: questions and the project's files. */
  async #common(name: string, args: unknown[]): Promise<unknown> {
    switch (name) {
      case 'ask':
        return this.#win.ask(String(args[0] ?? ''), String(args[1] ?? ''));
      case 'choose': {
        const items = Array.isArray(args[0]) ? (args[0] as Array<{ label: unknown; detail: unknown }>).slice(0, 5000).map((x) => ({ label: String(x?.label ?? ''), detail: String(x?.detail ?? '') })) : [];
        return this.#win.choose(items, String(args[1] ?? ''));
      }
      case 'read': {
        const p = String(args[0] ?? '');
        if (!projectPathOk(p)) throw new Error(`tf.project.read: “${p.slice(0, 200)}” is not a path inside the project`);
        return this.#win.read(p);
      }
      case 'files': {
        const all = await this.#win.files();
        const pattern = String(args[0] ?? '');
        if (!pattern) return all;
        const re = globToRegExp(pattern);
        return all.filter((f) => re.test(f));
      }
      default:
        throw new Error(`${name} is not something a script can ask for here`);
    }
  }

  /** Apply a batch of changes to the view; the document must be the one the script read. */
  #apply(view: EditorView, base: { doc: Text }, batch: Batch | undefined): void {
    if (!batch) return;
    if (view.state.doc !== base.doc && batch.effects.some((e) => e.k === 'change')) throw new Error('the document changed while the script ran; nothing was changed');
    let len = view.state.doc.length;
    const specs = [];
    for (const e of batch.effects) {
      if (e.k === 'message') {
        this.#win.message(String(e.text));
        continue;
      }
      if (!(Number.isInteger(e.from) && Number.isInteger(e.to) && e.from >= 0 && e.to >= e.from && e.to <= len && typeof e.insert === 'string')) throw new Error('a change was outside the document');
      specs.push({ changes: { from: e.from, to: e.to, insert: e.insert }, sequential: true });
      len += e.insert.length - (e.to - e.from);
    }
    const ranges = (batch.sels ?? []).filter((r) => Array.isArray(r) && r.every((x) => Number.isInteger(x) && x >= 0 && x <= len));
    const selection = ranges.length ? EditorSelection.create(ranges.map(([a, b]) => EditorSelection.range(a, b))) : undefined;
    if (specs.length || selection) view.dispatch(...specs, { ...(selection ? { selection } : {}), sequential: true, scrollIntoView: true, userEvent: 'input.script' });
    base.doc = view.state.doc;
  }

  #fresh(view: EditorView): { text: string; sels: number[][] } {
    const s = view.state.selection;
    return { text: view.state.doc.toString(), sels: [s.main, ...s.ranges.filter((r) => r !== s.main)].map((r) => [r.anchor, r.head]) };
  }

  // ---------------------------------------------------------------- snippets' code

  async snippetCode(req: SnippetCodeRequest): Promise<SnippetCodeResult> {
    const s = req.snippet;
    const state = req.state;
    const visual = req.state.sliceDoc(req.from, req.to);
    const call = async (name: string, payload: string): Promise<string> => {
      const p = JSON.parse(payload) as { args: unknown[]; batch?: Batch };
      if (name === 'package') {
        await this.#win.addPackage(String(p.args[0] ?? ''), String(p.args[1] ?? ''));
        return JSON.stringify({ value: true });
      }
      return JSON.stringify({ value: await this.#common(name, p.args) });
    };
    if (s.context && conditionHasJs(s.context)) {
      let facts: ContextFacts | null = null;
      const ok = await evalCondition(s.context, () => (facts ??= contextFactsAt(state, req.from, req.from)), async (c) => {
        const r = await this.#run({ kind: 'condition', file: s.file, globals: req.globals, pieces: [c], snapshot: this.#snapshot(state, 'condition', { match: req.captures, at: req.from }) }, call);
        if (!r.ok) throw new Error(r.error ?? 'the condition failed');
        return r.values[0] === 'true';
      }).catch((err: Error) => err);
      if (ok instanceof Error) return { ok: false, code: [], error: `Snippet “${s.trigger}”: ${ok.message}` };
      if (!ok) return { ok: false, code: [] };
    }
    const pieces = codePieces(s);
    if (!pieces.length) return { ok: true, code: [] };
    const r = await this.#run({ kind: 'snippet', file: s.file, globals: req.globals, pieces, snapshot: this.#snapshot(state, 'snippet', { match: req.captures, visual }) }, call);
    if (!r.ok) return { ok: false, code: [], error: `Snippet “${s.trigger}” (${r.error})` };
    const fin = r.finish ? (JSON.parse(r.finish) as Batch) : null;
    for (const e of fin?.effects ?? []) if (e.k === 'message') this.#win.message(e.text);
    return { ok: true, code: r.values };
  }

  async liveCode(req: { source: string; line: number; globals: GlobalCode[]; fields: string[]; state: EditorState; file: string }): Promise<string | null> {
    const r = await this.#run(
      { kind: 'live', file: req.file, globals: req.globals, pieces: [{ source: req.source, line: req.line }], snapshot: this.#snapshot(req.state, 'live', { fields: req.fields }) },
      async (name) => {
        throw new Error(`live code cannot ${name}`);
      },
    );
    if (!r.ok) {
      this.#win.report(r.error ?? 'live code failed');
      return null;
    }
    return r.values[0] ?? '';
  }

  // ---------------------------------------------------------------- commands

  /** Run a command of a snippet file on the editor on screen: its changes are one undo step. */
  async command(cmd: Command): Promise<boolean> {
    const view = this.#win.view();
    if (!view) return false;
    if (cmd.inert) {
      this.#win.report(`${cmd.title} (${cmd.file}, line ${cmd.line}): ${cmd.inert}`);
      return false;
    }
    if (cmd.snippet) return insertSnippet(view, cmd.snippet);
    if (!cmd.code) return false;
    if (this.#depth >= 4) {
      this.#win.report(`${cmd.title}: commands run by scripts go no more than four deep`);
      return false;
    }
    this.#depth++;
    try {
      return await asOneStep(view, async () => {
        const base = { doc: view.state.doc };
        const call = async (name: string, payload: string): Promise<string> => {
          const p = JSON.parse(payload) as { args: unknown[]; batch?: Batch };
          this.#apply(view, base, p.batch);
          let value: unknown = true;
          switch (name) {
            case 'run': {
              const id = String(p.args[0] ?? '');
              if (!scriptMayRun(id)) throw new Error(`tf.run: “${id.slice(0, 100)}” is not a command scripts may run (docs: Snippets and Scripts, “What tf.run may run”)`);
              value = await this.#win.run(id);
              await scriptsSettled(view);
              break;
            }
            case 'type':
              await typeText(view, String(p.args[0] ?? ''), () => scriptsSettled(view));
              break;
            case 'keys':
              for (const k of p.args.slice(0, 1000)) {
                const ev = keyEvent(String(k));
                if (!runScopeHandlers(view, ev, 'editor') && ev.key.length === 1 && !ev.ctrlKey && !ev.metaKey) await typeText(view, ev.key);
                await scriptsSettled(view);
              }
              break;
            case 'snippet': {
              const text = `snippet _ "tf.snippet"\n${String(p.args[0] ?? '')}\nendsnippet\n`;
              const s = new SnippetLibrary([{ source: cmd.source, file: cmd.file, text }]).snippets[0];
              if (!s) throw new Error('tf.snippet: the body could not be read');
              value = insertSnippet(view, s);
              await scriptsSettled(view);
              break;
            }
            case 'package':
              await this.#win.addPackage(String(p.args[0] ?? ''), String(p.args[1] ?? ''));
              break;
            default:
              value = await this.#common(name, p.args);
              return JSON.stringify({ value });
          }
          base.doc = view.state.doc;
          return JSON.stringify({ value, snapshot: this.#fresh(view) });
        };
        const r = await this.#run(
          { kind: 'command', file: cmd.file, globals: cmd.globals, pieces: [{ source: cmd.code!, line: cmd.line + 1 }], snapshot: this.#snapshot(view.state, 'command', { visual: view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to) }) },
          call,
        );
        if (!r.ok) {
          this.#win.report(`${cmd.title}: ${r.error}`);
          return false;
        }
        try {
          this.#apply(view, base, r.finish ? (JSON.parse(r.finish) as Batch) : undefined);
        } catch (err) {
          this.#win.report(`${cmd.title}: ${(err as Error).message}`);
          return false;
        }
        return true;
      }, 'input.script');
    } finally {
      this.#depth--;
    }
  }
}

/** The one-time code of a snippet's body, in the order expansion takes the results. */
export function codePieces(s: Snippet): CodePiece[] {
  const out: CodePiece[] = [];
  for (const n of walk(s.nodes)) if (n.kind === 'code' && !n.live) out.push({ source: n.source, line: s.line + 1 + n.line });
  return out;
}

function conditionHasJs(c: Condition): boolean {
  switch (c.k) {
    case 'js':
      return true;
    case 'not':
      return conditionHasJs(c.c);
    case 'and':
    case 'or':
      return conditionHasJs(c.a) || conditionHasJs(c.b);
    default:
      return false;
  }
}

/** A condition with JavaScript in it: the facts as `testCondition` takes them, the code in the sandbox. */
async function evalCondition(c: Condition, facts: () => ContextFacts, js: (piece: CodePiece) => Promise<boolean>): Promise<boolean> {
  switch (c.k) {
    case 'js':
      return js({ source: c.source, line: 1 });
    case 'not':
      return !(await evalCondition(c.c, facts, js));
    case 'and':
      return (await evalCondition(c.a, facts, js)) && evalCondition(c.b, facts, js);
    case 'or':
      return (await evalCondition(c.a, facts, js)) || evalCondition(c.b, facts, js);
    default:
      return testCondition(c, facts);
  }
}
