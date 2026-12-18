/**
 * Running scripts (docs/18 §2.2, §8): JavaScript in QuickJS, a JavaScript engine compiled to
 * WebAssembly. Code in the sandbox has the language and `tf` (prelude.ts), and nothing of the
 * host: no Node, no DOM, no `fetch`, no file system, no timers. The one door out is `__call`,
 * which hands a request to the window (worker.ts → host.ts), where each kind of request is
 * checked; `tf.run` reaches only the allow list (shared/commands/script-allowed.ts).
 *
 * Each snippet file with code has a context of its own (its `global js` blocks evaluated once),
 * so files do not see each other's code; all share one runtime with a memory limit. Runs are one
 * at a time. Time is limited per run, not counting the time the window takes to answer (a
 * question to the user). A run that is stopped, throws or runs out of memory changes nothing.
 *
 * Used by the window's worker, and by the tests under Node with the same WebAssembly.
 */

import type { QuickJSContext, QuickJSHandle, QuickJSRuntime, QuickJSWASMModule } from 'quickjs-emscripten-core';

import { PRELUDE } from './prelude.ts';

export const LIMITS = {
  /** Code in a snippet, live code, a condition. */
  snippetMs: 250,
  /** A command. */
  commandMs: 10_000,
  memoryBytes: 64 * 1024 * 1024,
  stackBytes: 1024 * 1024,
} as const;

export type RunKind = 'snippet' | 'command' | 'live' | 'condition';

export interface CodePiece {
  source: string;
  /** The file's line the code starts on. */
  line: number;
}

export interface RunRequest {
  kind: RunKind;
  /** The snippet file the code is in (its context; how errors name it). */
  file: string;
  globals: readonly CodePiece[];
  /** Snippet code: each piece's text in order. A command: one piece. Live code, a condition: one. */
  pieces: readonly CodePiece[];
  /** The `tf` snapshot (see host.ts `Snapshot`), as JSON. */
  snapshot: string;
}

export interface RunResult {
  ok: boolean;
  /** Snippet and live code: each piece's text. A condition: 'true' or 'false'. */
  values: string[];
  /** The last batch of changes, as JSON (`{effects, sels}`); null after an error. */
  finish: string | null;
  /** For people: file, line, what happened. */
  error?: string;
}

/** A call out of the sandbox: its name and JSON arguments; resolves to the JSON answer. */
export type HostCall = (name: string, payload: string) => Promise<string>;

interface FileContext {
  ctx: QuickJSContext;
  /** A `global js` block that failed: every run in the file reports it. */
  globalError: string | null;
}

export class Sandbox {
  readonly #module: QuickJSWASMModule;
  #runtime!: QuickJSRuntime;
  readonly #contexts = new Map<string, FileContext>();
  #queue: Promise<unknown> = Promise.resolve();
  /** When the code running now must stop (ms since the epoch); Infinity while waiting for the window. */
  #deadline = Infinity;
  #interrupted = false;
  /** The host call of the current run, if one is outstanding. */
  #call: HostCall | null = null;
  readonly #waiting = new Set<Promise<void>>();

  constructor(module: QuickJSWASMModule) {
    this.#module = module;
    this.#fresh();
  }

  #fresh(): void {
    for (const c of this.#contexts.values()) {
      try {
        c.ctx.dispose();
      } catch {
        /* a runtime out of memory may not dispose cleanly */
      }
    }
    this.#contexts.clear();
    this.#runtime = this.#module.newRuntime();
    this.#runtime.setMemoryLimit(LIMITS.memoryBytes);
    this.#runtime.setMaxStackSize(LIMITS.stackBytes);
    this.#runtime.setInterruptHandler(() => {
      if (Date.now() <= this.#deadline) return false;
      this.#interrupted = true;
      return true;
    });
  }

  /** Forget every file's context (the files were read again). */
  reset(): void {
    this.#queue = this.#queue.then(() => this.#fresh());
  }

  /** Run code; one run at a time. `call` answers the run's requests to the window. */
  run(req: RunRequest, call: HostCall): Promise<RunResult> {
    const next = this.#queue.then(() => this.#run(req, call));
    this.#queue = next.catch(() => undefined);
    return next;
  }

  #context(file: string, globals: readonly CodePiece[]): FileContext {
    const key = `${file}\n${globals.map((g) => g.source).join('\n\u0000\n')}`;
    let fc = this.#contexts.get(key);
    if (fc) return fc;
    for (const [k, c] of this.#contexts) {
      if (k.slice(0, k.indexOf('\n')) !== file) continue;
      c.ctx.dispose();
      this.#contexts.delete(k);
    }
    const ctx = this.#runtime.newContext();
    const callFn = ctx.newFunction('__call', (nameH: QuickJSHandle, argsH: QuickJSHandle) => {
      const name = ctx.getString(nameH);
      const args = ctx.getString(argsH);
      const deferred = ctx.newPromise();
      const call = this.#call;
      const saved = this.#pause();
      const settled = (call ? call(name, args) : Promise.reject(new Error('no window to answer')))
        .then(
          (v) => {
            const h = ctx.newString(v);
            deferred.resolve(h);
            h.dispose();
          },
          (err: unknown) => {
            const h = ctx.newError(err instanceof Error ? err.message : String(err));
            deferred.reject(h);
            h.dispose();
          },
        )
        .finally(() => {
          this.#resume(saved);
          this.#waiting.delete(settled);
        });
      this.#waiting.add(settled);
      return deferred.handle;
    });
    ctx.setProp(ctx.global, '__call', callFn);
    callFn.dispose();
    fc = { ctx, globalError: null };
    const prelude = ctx.evalCode(PRELUDE, 'prelude.js');
    if (prelude.error) {
      fc.globalError = `the scripting interface failed to start: ${this.#describe(ctx, prelude.error, file, 0)}`;
      prelude.error.dispose();
    } else prelude.value.dispose();
    for (const g of globals) {
      if (fc.globalError) break;
      this.#deadline = Date.now() + LIMITS.snippetMs * 4;
      this.#interrupted = false;
      const r = ctx.evalCode(`\n${g.source}`, file);
      this.#deadline = Infinity;
      if (r.error) {
        fc.globalError = `global js: ${this.#describe(ctx, r.error, file, g.line - 2)}`;
        r.error.dispose();
      } else r.value.dispose();
    }
    this.#contexts.set(key, fc);
    return fc;
  }

  /** Waiting for the window: the clock stops. Returns what to start it again with. */
  #pause(): number {
    const left = this.#deadline - Date.now();
    this.#deadline = Infinity;
    return left;
  }

  #resume(left: number): void {
    this.#deadline = Number.isFinite(left) ? Date.now() + Math.max(0, left) : Infinity;
  }

  async #run(req: RunRequest, call: HostCall): Promise<RunResult> {
    const budget = req.kind === 'command' ? LIMITS.commandMs : LIMITS.snippetMs;
    let fc: FileContext;
    try {
      fc = this.#context(req.file, req.globals);
    } catch (err) {
      this.#fresh();
      return { ok: false, values: [], finish: null, error: `${req.file}: ${(err as Error).message}` };
    }
    if (fc.globalError) return { ok: false, values: [], finish: null, error: `${req.file}: ${fc.globalError}` };
    const { ctx } = fc;
    this.#call = call;
    this.#interrupted = false;
    this.#deadline = Date.now() + budget;
    const values: string[] = [];
    try {
      const begin = ctx.getProp(ctx.global, '__begin');
      const snap = ctx.newString(req.snapshot);
      const b = ctx.callFunction(begin, ctx.undefined, snap);
      begin.dispose();
      snap.dispose();
      if (b.error) {
        const e = this.#describe(ctx, b.error, req.file, 0);
        b.error.dispose();
        return { ok: false, values: [], finish: null, error: `${req.file}: ${e}` };
      }
      b.value.dispose();
      for (const piece of req.pieces) {
        const v = await this.#piece(ctx, req, piece);
        if (typeof v !== 'string') return { ok: false, values: [], finish: null, error: v.error };
        values.push(v);
      }
      const fin = ctx.evalCode('__finish()', 'prelude.js');
      if (fin.error) {
        fin.error.dispose();
        return { ok: false, values: [], finish: null, error: `${req.file}: the run could not finish` };
      }
      const finish = ctx.getString(fin.value);
      fin.value.dispose();
      return { ok: true, values, finish };
    } catch (err) {
      // out of memory, or the engine in a bad state: start again from nothing
      this.#fresh();
      return { ok: false, values: [], finish: null, error: `${req.file}: ${(err as Error).message}` };
    } finally {
      this.#deadline = Infinity;
      this.#call = null;
    }
  }

  /** One piece of code: its text, or what went wrong. */
  async #piece(ctx: QuickJSContext, req: RunRequest, piece: CodePiece): Promise<string | { error: string }> {
    const asText = req.kind === 'condition' ? '(v) => (v ? "true" : "false")' : '(v) => (v == null ? "" : String(v))';
    // an expression first; statements (with `return`) if it is not one
    const forms = req.kind === 'command' ? [`(async (match) => {\n${piece.source}\n})(globalThis.match).then(() => "")`] : [
      `(async (match, t) => (\n${piece.source}\n))(globalThis.match, globalThis.t).then(${asText})`,
      `(async (match, t) => {\n${piece.source}\n})(globalThis.match, globalThis.t).then(${asText})`,
    ];
    let promise: QuickJSHandle | null = null;
    let syntax: string | null = null;
    for (const form of forms) {
      const r = ctx.evalCode(form, req.file);
      if (!r.error) {
        promise = r.value;
        break;
      }
      const name = ctx.getProp(r.error, 'name');
      const isSyntax = ctx.typeof(name) === 'string' && ctx.getString(name) === 'SyntaxError';
      name.dispose();
      syntax = this.#describe(ctx, r.error, req.file, piece.line - 2);
      r.error.dispose();
      if (!isSyntax) break;
    }
    if (!promise) return { error: `${req.file}: ${syntax ?? 'the code could not run'}` };
    try {
      for (;;) {
        const jobs = this.#runtime.executePendingJobs();
        if (jobs.error) {
          const e = this.#describe(ctx, jobs.error, req.file, piece.line - 2);
          jobs.error.dispose();
          return { error: `${req.file}: ${e}` };
        }
        const st = ctx.getPromiseState(promise);
        if (st.type === 'fulfilled') {
          const s = ctx.typeof(st.value) === 'string' ? ctx.getString(st.value) : '';
          st.value.dispose();
          return s;
        }
        if (st.type === 'rejected') {
          const e = this.#describe(ctx, st.error, req.file, piece.line - 2);
          st.error.dispose();
          return { error: `${req.file}: ${e}` };
        }
        if (this.#waiting.size === 0) return { error: `${req.file}, line ${piece.line}: the code waits for something that never comes` };
        await Promise.race([...this.#waiting]);
      }
    } finally {
      promise.dispose();
    }
  }

  /** An error from the sandbox, for people: `line 12: TypeError: x is not a function`. */
  #describe(ctx: QuickJSContext, err: QuickJSHandle, file: string, offset: number): string {
    if (this.#interrupted) {
      this.#interrupted = false;
      return 'took too long and was stopped';
    }
    let message = '';
    let stack = '';
    try {
      const d = ctx.dump(err) as { name?: string; message?: string; stack?: string } | string;
      if (typeof d === 'string') message = d;
      else {
        message = `${d?.name ?? 'Error'}: ${d?.message ?? ''}`;
        stack = d?.stack ?? '';
      }
    } catch {
      message = 'an error';
    }
    if (/out of memory/i.test(message)) return 'ran out of memory and was stopped';
    const at = new RegExp(`${file.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}:(\\d+)`).exec(stack);
    return at ? `line ${Number(at[1]) + offset}: ${message}` : message;
  }
}
