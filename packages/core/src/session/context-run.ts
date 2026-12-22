/**
 * ConTeXt LMTX's passes over a session's world (docs/20-context.md §2), as mtx-context runs them:
 * each pass a stock run of tfluametatex (`runWhole`), in a fresh instance, over the session's VFS
 * put back to its start (`rollback(initial)`), with the job's `.tuc` from the pass before as the
 * generation in force. After a pass ConTeXt's `<job>.tua` becomes the `.tuc`; the run has settled
 * when the `.tuc` is what it was before the pass, or after nine passes, or when a pass fails.
 *
 * One pass per `step()`, so that the session can answer its client between passes and abandon a
 * run that a change has made stale. The first pass of a run reads the last run's `.tuc`, as a
 * native rerun reads the file left in the folder: an edit that moves nothing settles in one pass.
 *
 * The session asks only what `ContextRunner` says of a run.
 */
import { createHash } from 'node:crypto';
import type { Diagnostic } from '@texforge/protocol';
import { Engine, EngineExitError, TfMode } from '@texforge/engine-wasm';
import { Generation } from '../generation/generation.ts';
import type { Host } from '../vfs/host.ts';
import { contextDiagnostics } from './context-log.ts';

/** mtx-context's limit (`multipass_nofruns`). */
export const CONTEXT_MAX_PASSES = 9;

export interface ContextRunSpec {
  /** The session's host (VFS, project, outside, trees, /v). */
  host: Host;
  /** The main file, project-relative. */
  main: string;
  /** `<job>`: the main file's base name without `.tex`. */
  jobname: string;
  /** `tf.now`: what every clock in the engine reads (TfMode.CLOCK). */
  now: number;
  /** ConTeXt's environment (host/context-var.ts `contextLayout`). */
  env: Record<string, string>;
  /** The format and its Lua start-up, engine paths (`/v/formats/cont-en.{fmt,lui}`). */
  fmt: string;
  lua: string;
  engineDir: string;
  /** The engine's mounts and working directory (OutsideAccess.engineLayout), or /p alone. */
  layout: { mounts: string[]; cwd: string; way: string[] } | null;
  /** The `.tuc` the first pass reads (the last run's), or null. */
  tuc: Uint8Array | null;
  /** Extra ConTeXt flags (`--c:…`), after TeXforge's (the gate's fixed dates). */
  extra?: string[];
  /**
   * Go on past a TeX error, as TeXforge's LaTeX runs do (ConTeXt's directive
   * `system.quitonerror=no`): the pass reports it and finishes its pages, though ConTeXt then
   * keeps the last `.tuc` and the passes stop there. A fatal Lua error still ends the pass. The
   * session sets it; the gate does not (`context` itself stops at the first error).
   */
  carryOn?: boolean;
  /** Terminal lines, as the engine prints them. */
  print?: (line: string) => void;
}

export interface ContextPass {
  pass: number;
  status: number;
  ms: number;
}

export interface ContextOutcome {
  /** 'settled': the `.tuc` stood still; 'limit': nine passes; 'failed': a pass ended with an error status. */
  end: 'settled' | 'limit' | 'failed';
  passes: ContextPass[];
  /** The last pass's PDF, or null if it wrote none (ConTeXt writes one after most errors). */
  pdf: Uint8Array | null;
  synctex: Uint8Array | null;
  log: Uint8Array | null;
  terminal: string[];
  diagnostics: Diagnostic[];
  /** The `.tuc` the next run starts from. */
  tuc: Uint8Array | null;
  ms: number;
}

/** What the session asks of a run. */
export interface ContextRunner {
  /** One unit of work; 'done' once `outcome` is set. */
  step(): Promise<'running' | 'done'>;
  readonly outcome: ContextOutcome | null;
  /** Passes made so far. */
  readonly passes: number;
  dispose(): void;
}

const md5 = (b: Uint8Array | null) => (b ? createHash('md5').update(b).digest('hex') : 'none');

/** The command line of pass `pass` (as mtx-context builds it for `context --synctex <main>`). */
export function contextArgs(spec: Pick<ContextRunSpec, 'main' | 'fmt' | 'lua' | 'extra' | 'carryOn'>, pass: number): string[] {
  const input = `./${spec.main}`;
  // one --c:directives, ConTeXt's own and the extra flags' together
  const DIRECTIVES = '--c:directives=';
  const extra = (spec.extra ?? []).filter((a) => !a.startsWith(DIRECTIVES));
  const directives = [...(spec.carryOn ? ['system.quitonerror=no'] : []), ...(spec.extra ?? []).filter((a) => a.startsWith(DIRECTIVES)).map((a) => a.slice(DIRECTIVES.length).replace(/^"(.*)"$/, '$1'))];
  return [
    `--jobname=${input}`,
    `--fmt=${spec.fmt}`,
    `--lua=${spec.lua}`,
    `--c:currentrun=${pass}`,
    `--c:fulljobname=${input}`,
    `--c:input=${input}`,
    `--c:kindofrun=${pass === 1 ? 1 : pass === CONTEXT_MAX_PASSES ? 4 : 2}`,
    `--c:maxnofruns=${CONTEXT_MAX_PASSES}`,
    '--c:synctex',
    '--c:texmfbinpath=/bin',
    ...(directives.length > 0 ? [`${DIRECTIVES}${directives.join(',')}`] : []),
    ...extra,
  ];
}

export class ContextJob implements ContextRunner {
  readonly spec: ContextRunSpec;
  outcome: ContextOutcome | null = null;
  readonly #passes: ContextPass[] = [];
  #tuc: Uint8Array | null;
  readonly #terminal: string[] = [];
  readonly #t0 = performance.now();
  #disposed = false;

  constructor(spec: ContextRunSpec) {
    this.spec = spec;
    this.#tuc = spec.tuc;
  }

  get passes(): number {
    return this.#passes.length;
  }

  #path(ext: string): string {
    return `/p/${this.spec.jobname}.${ext}`;
  }

  async step(): Promise<'running' | 'done'> {
    if (this.outcome) return 'done';
    if (this.#disposed) throw new Error('the ConTeXt run was disposed of');
    const s = this.spec;
    const vfs = s.host.vfs;
    const pass = this.#passes.length + 1;
    vfs.rollback(vfs.initial);
    const tuc = this.#path('tuc');
    vfs.promote(this.#tuc ? Generation.from([[tuc, this.#tuc]]) : Generation.empty());
    this.#terminal.length = 0;
    const keep = (line: string) => {
      this.#terminal.push(line);
      if (this.#terminal.length > 400) this.#terminal.shift();
      s.print?.(line);
    };
    const t0 = performance.now();
    const e = await Engine.create({
      kind: 'luametatex',
      fs: s.host.fs,
      mode: TfMode.CLOCK,
      now: s.now,
      env: s.env,
      engineDir: s.engineDir,
      program: '/bin/luametatex',
      print: keep,
      printErr: keep,
      ...(s.layout ? { mounts: s.layout.mounts, cwd: s.layout.cwd, way: s.layout.way } : {}),
    });
    let status: number;
    try {
      status = e.runWhole(contextArgs(s, pass));
    } catch (err) {
      status = err instanceof EngineExitError ? err.status : 255;
      keep(`[TeXforge: the engine stopped: ${(err as Error).message}]`);
    } finally {
      e.dispose();
    }
    this.#passes.push({ pass, status, ms: performance.now() - t0 });
    const tua = vfs.overlayFile(this.#path('tua'));
    const before = md5(this.#tuc);
    if (tua) this.#tuc = tua.slice();
    const failed = status !== 0;
    if (failed || md5(this.#tuc) === before || pass >= CONTEXT_MAX_PASSES) this.#finish(failed ? 'failed' : pass >= CONTEXT_MAX_PASSES && md5(this.#tuc) !== before ? 'limit' : 'settled');
    return this.outcome ? 'done' : 'running';
  }

  #finish(end: ContextOutcome['end']): void {
    const vfs = this.spec.host.vfs;
    const log = vfs.overlayFile(this.#path('log'));
    const root = this.spec.layout && this.spec.layout.cwd !== '/p' ? this.spec.layout.cwd : null;
    const diagnostics = log ? contextDiagnostics(new TextDecoder('utf-8').decode(log), root) : [];
    if (end === 'failed' && !diagnostics.some((d) => d.severity === 'error')) {
      const last = this.#passes[this.#passes.length - 1]!;
      diagnostics.push({
        severity: 'error',
        kind: 'tex',
        message: log ? `ConTeXt stopped (status ${last.status}); the log says no more` : `ConTeXt stopped before it wrote a log (status ${last.status})`,
        terminal: this.#terminal.slice(-12).join('\n'),
        fatal: true,
      });
    }
    this.outcome = {
      end,
      passes: this.#passes.slice(),
      pdf: vfs.overlayFile(this.#path('pdf'))?.slice() ?? null,
      synctex: vfs.overlayFile(this.#path('synctex'))?.slice() ?? null,
      log: log?.slice() ?? null,
      terminal: this.#terminal.slice(),
      diagnostics,
      tuc: this.#tuc,
      ms: performance.now() - this.#t0,
    };
  }

  /** Run every pass now (tests, the gate). */
  async runToEnd(): Promise<ContextOutcome> {
    while ((await this.step()) === 'running');
    return this.outcome!;
  }

  dispose(): void {
    this.#disposed = true;
  }
}
