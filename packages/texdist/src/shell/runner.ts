/**
 * The shell-escape runner (docs/10 §6): what `tf_system` reaches. It decides by the project's
 * policy, then runs the command in wasm (bibtex, makeindex), by the tree service (kpsewhich),
 * built in (latexminted, answered by codehl: docs/17 §2) or natively in a scratch directory with
 * a time limit, and takes the files it wrote into the overlay. The request, its inputs' hashes and its outputs become a journal `tool` entry, and are
 * remembered, so that a re-run after a rollback replays the outputs without running the program
 * again, and a changed input runs it again.
 *
 * Requests arrive synchronously from inside the engine. Native programs run with spawnSync; the
 * wasm programs run on instances made ahead of time (`prepare`), since making one is
 * asynchronous. A request that finds no instance ready runs natively if a TeX Live is present and
 * the project may run programs, else is refused and marked `retryable` (see handover/dist.md on
 * the protocol).
 */
import fs from 'node:fs';
import path from 'node:path';
import { contentHash, normalizePath } from '../hash.ts';
import type { Cnf } from '../cnf.ts';
import { findOnPath, findProgramIn } from '../discover.ts';
import { nodeHost } from '../platform.ts';
import type { NativeGrant } from '../tools/native.ts';
import { indexStyleProblem, styleFile, styleNames, withStyle } from '../tools/makeindex.ts';
import { searchedPath } from '../tools/aux.ts';
import { isNativeGrant, nativeEnv, nativeProgramsUnavailable, runNativeSync } from '../tools/native.ts';
import type { ToolWorld, WasmTools } from '../tools/wasm.ts';
import type { BuiltinRun } from './latexminted.ts';
import { runEpstopdf } from './epstopdf.ts';
import type { EpsConverter } from './epstopdf.ts';
import { runExtractbb } from './extractbb.ts';
import { isFigureEngine, parseFigureRequest } from './figure.ts';
import type { FigureRequest } from './figure.ts';
import { kpsewhich } from './kpsewhich.ts';
import { runLatexminted } from './latexminted.ts';
import { decide, runnerFor } from './policy.ts';
import type { Runner, ShellEscapePolicy, Verdict } from './policy.ts';

/** What the runner needs of the VFS. core's `Vfs` provides all of it. */
export interface ShellEscapeHost {
  /** The job name: `<jobname>.idx` is the main index (`indexStyle`). core's Vfs has it. */
  readonly jobname?: string;
  view(): ToolWorld;
  overlayFile(path: string): Uint8Array | null;
  overlayOutputs(): Array<[string, Uint8Array | null]>;
  recordTool(command: string, inputs: readonly string[], outputs: readonly string[]): void;
  /**
   * A request whose answer is not ready (a TikZ figure being made, docs/19 §4.1): a journal entry
   * that depends on nothing in the world, invalidated only when the answer is ready (`key`).
   */
  recordPendingTool?(command: string, key: string, holdBack?: readonly string[]): void;
  /** The request read the clock (a figure job did): the journal records `tf.now`. */
  clockRead?(): number;
  open(path: string, flags: { read: boolean; write: boolean; create: boolean; truncate: boolean; append: boolean }): number;
  write(handle: number, from: Uint8Array, position: number): number;
  close(handle: number): void;
  unlink(path: string): number;
  mkdir(path: string): number;
}

export interface ShellEscapeRunnerOptions {
  host: ShellEscapeHost;
  policy: ShellEscapePolicy;
  /** The generated texmf.cnf, engine side (TreeSet.engineCnf()), for kpsewhich. */
  cnf: Cnf;
  /** The TeX Live bin directory, if there is a TeX Live. */
  binDir: string | null;
  wasm?: WasmTools | null;
  /** The engine's program name, kpsewhich's default -progname. Default 'pdflatex'. */
  progname?: string;
  /** Per native command. Default 60 s. */
  timeoutMs?: number;
  /** Which project files a native command gets: those its arguments name (default), or all. */
  populate?: 'named' | 'project';
  /** Warm instances kept per wasm program (WasmTools.poolSize). Default 3. */
  poolSize?: number;
  scratchParent?: string;
  /** Called for every message (refusals, failures), besides `diagnostics`. */
  onDiagnostic?: (message: string) => void;
  /** A `full` request was refused because it has not been granted: the app may ask the user (grants.ts). */
  onNeedsGrant?: (command: string) => void;
  /**
   * TikZ externalisation (docs/19): what answers a figure request. Absent: figure requests are
   * refused. Whatever it is, a command naming one of FIGURE_ENGINES never runs natively.
   */
  figures?: FigureHook | null;
  /**
   * TeXforge's Ghostscript, which answers repstopdf (and epstopdf under `full`) built in, without
   * the native-programs grant (shell/epstopdf.ts). Absent: they are TeX Live's programs, run
   * natively with the grant.
   */
  eps?: EpsConverter | null;
  /**
   * The project's grant to run native programs (`nativeProgramsGrant`, from
   * BuildSettings.nativePrograms). Without it no command runs natively, and `full` is
   * `restricted`: only what runs in wasm or by the tree service (bibtex, makeindex, kpsewhich).
   */
  grant?: NativeGrant | null;
  /**
   * The project's style for the main index (BuildSettings.indexStyle). A makeindex request on
   * `<jobname>.idx` (imakeidx running makeindex itself) runs with it in place of the document's
   * `-s`, as the rerun loop's makeindex does (tools/makeindex.ts), since the document reads the
   * `.ind` at once. If makeindex finds no such style, the request runs as the document asked.
   */
  indexStyle?: string;
}

/** What the runner gets from the figure hook (docs/19 §4.1). */
export type FigureAnswer =
  /** A figure job's result, valid now: its outputs go into the overlay, its reads into the journal. */
  | { kind: 'made'; status: number; outputs: Array<[string, Uint8Array]>; inputs: string[]; clock: boolean; message?: string }
  /** Being made: TikZ goes on without it (the picture inline); the journal entry waits for it. */
  | { kind: 'pending'; key: string; holdBack?: string[] }
  | { kind: 'refused'; message: string };

export interface FigureHook {
  /** The session's program name and job name, which a request must match. */
  readonly progname: string;
  readonly jobname: string;
  /** Answer a request; `view` is what the engine sees now (the overlay over the world). */
  request(request: FigureRequest, view: ToolWorld & { inOverlay(path: string): boolean }): FigureAnswer;
}

export interface ShellEscapeOutcome {
  verdict: Verdict;
  /** Exit status, or -1 if refused or not run. */
  status: number;
  stdout: Uint8Array;
  /** Engine paths written into the overlay. */
  outputs: string[];
  /** Answered from the replay cache without running anything. */
  replayed: boolean;
  /** How it ran. */
  ranBy: 'wasm' | 'tree' | 'builtin' | 'native' | 'replay' | 'figure' | null;
  /** Refused only because no wasm instance was ready; running the pass again will work. */
  retryable?: boolean;
  diagnostics: string[];
}

interface CacheEntry {
  inputs: Array<[string, string | null]>;
  outputs: Array<[string, Uint8Array | null]>;
  status: number;
  stdout: Uint8Array;
  /** What the run said (a program's errors): said again when it is replayed, for the run that replays it. */
  said: string[];
}

const SHELL_META = /[|&;<>()$`\\*?[\]#~\n\r]/;

/**
 * The PATH a `full` command gets: TeX Live's bin directory, this process's PATH, then what a
 * login shell on a Mac would add (`/etc/paths`, `/etc/paths.d/*`, Homebrew's directories), since
 * an application started from the Finder has only /usr/bin:/bin:/usr/sbin:/sbin. Directories
 * that do not exist are left out.
 */
export function fullShellPath(bin: string | null, env: NodeJS.ProcessEnv = process.env, root = '/'): string {
  const sep = process.platform === 'win32' ? ';' : ':';
  const dirs: string[] = [];
  if (bin) dirs.push(bin);
  dirs.push(...(env.PATH ?? '').split(sep));
  if (process.platform !== 'win32') {
    const lines = (f: string) => {
      try {
        return fs.readFileSync(f, 'utf8').split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
      } catch {
        return [];
      }
    };
    dirs.push(...lines(path.join(root, 'etc/paths')));
    let extra: string[] = [];
    try {
      extra = fs.readdirSync(path.join(root, 'etc/paths.d')).sort();
    } catch {
      // none
    }
    for (const f of extra) dirs.push(...lines(path.join(root, 'etc/paths.d', f)));
    dirs.push('/opt/homebrew/bin', '/opt/homebrew/sbin', '/usr/local/bin');
  }
  const seen = new Set<string>();
  return dirs.filter((d) => d && !seen.has(d) && (seen.add(d), d === bin || fs.existsSync(d))).join(sep);
}
const enc = new TextEncoder();

function hashOf(b: Uint8Array | null): string | null {
  return b ? contentHash(b) : null;
}

/** The overlay over the world: what the engine itself would see now. */
export function runView(host: ShellEscapeHost): ToolWorld & { inOverlay(path: string): boolean } {
  const world = host.view();
  const ov = new Map(host.overlayOutputs());
  const hasChildren = (dir: string) => [...ov].some(([p, b]) => b !== null && p.startsWith(dir + '/'));
  return {
    // (the folders searched besides the project's, and the way to them: ToolWorld.also)
    ...(world.also && world.root ? { also: world.also, root: world.root } : {}),
    inOverlay: (p) => ov.has(normalizePath(p)),
    read(path) {
      const p = normalizePath(path);
      if (ov.has(p)) return ov.get(p) ?? null;
      return world.read(p);
    },
    kind(path) {
      const p = normalizePath(path);
      if (ov.has(p)) return ov.get(p) ? 'file' : hasChildren(p) ? 'dir' : null;
      return world.kind(p) ?? (hasChildren(p) ? 'dir' : null);
    },
    list(dir) {
      const d = normalizePath(dir);
      const names = new Set(world.list(d) ?? []);
      let isDir = world.kind(d) === 'dir';
      for (const [p, b] of ov) {
        if (!p.startsWith(d + '/')) continue;
        const rest = p.slice(d.length + 1);
        const first = rest.split('/')[0]!;
        if (b === null && !rest.includes('/')) names.delete(first);
        else if (b !== null) {
          names.add(first);
          isDir = true;
        }
      }
      return isDir ? [...names].sort() : null;
    },
  };
}

export class ShellEscapeRunner {
  readonly options: ShellEscapeRunnerOptions;
  readonly diagnostics: string[] = [];
  /** Commands actually executed (not replayed), for tests and the status line. */
  executed = 0;
  readonly #cache = new Map<string, CacheEntry[]>();

  constructor(options: ShellEscapeRunnerOptions) {
    if (options.policy.level === 'full' && !isNativeGrant(options.grant)) options = { ...options, policy: { ...options.policy, level: 'restricted' } };
    this.options = options;
    if (options.wasm) options.wasm.poolSize = Math.max(options.wasm.poolSize, options.poolSize ?? 3);
  }

  /** Make the wasm instances ready. Call before a run (and between passes). */
  async prepare(): Promise<void> {
    const w = this.options.wasm;
    if (!w) return;
    await Promise.all((['bibtex', 'makeindex'] as const).filter((n) => w.has(n)).map((n) => w.prepare(n)));
  }

  /** EngineEvents.system: the exit status, or -1 if refused. */
  system(command: string): number {
    return this.request(command, 'system').status;
  }

  /** popen (`\input|"cmd"`, `io.popen`): the program's standard output, or null if refused. */
  popen(command: string): { status: number; stdout: Uint8Array } | null {
    const o = this.request(command, 'popen');
    return o.verdict.allow ? { status: o.status, stdout: o.stdout } : null;
  }

  #say(out: ShellEscapeOutcome, message: string): void {
    out.diagnostics.push(message);
    this.diagnostics.push(message);
    this.options.onDiagnostic?.(message);
  }

  request(command: string, _mode: 'system' | 'popen' = 'system'): ShellEscapeOutcome {
    // A TikZ figure (docs/19 §2): before the policy's checks, at every level; never native.
    // The first word as the shell would see it, quotes and a directory taken off: `"pdflatex"` and
    // `/usr/local/texlive/2025/bin/universal-darwin/pdflatex` are pdflatex too.
    const first = (command.trim().split(/[\s'"]+/).find(Boolean) ?? '').replace(/^.*\//, '');
    if (isFigureEngine(first)) return this.#figure(command, first);
    const asked = decide(command, this.options.policy);
    const out: ShellEscapeOutcome = { verdict: asked, status: -1, stdout: new Uint8Array(0), outputs: [], replayed: false, ranBy: null, diagnostics: [] };
    if (!asked.allow) {
      // Where no native program is started (Windows), no grant would help: say so, offer none.
      const unavailable = asked.reason === 'needs-grant' ? nativeProgramsUnavailable() : null;
      this.#say(out, unavailable ? `shell escape refused: ${asked.name ?? 'the command'} ${unavailable}` : `shell escape refused: ${asked.message}`);
      if (asked.reason === 'needs-grant' && !unavailable) this.options.onNeedsGrant?.(command);
      return out;
    }
    const view = runView(this.options.host);
    // Replay: the same command with every input as it was.
    const hit = (this.#cache.get(command) ?? []).find((e) => e.inputs.every(([p, h]) => hashOf(view.read(p)) === h));
    if (hit) {
      for (const m of hit.said) this.#say(out, m);
      this.#apply(view, hit.outputs);
      this.options.host.recordTool(command, hit.inputs.map(([p]) => p).filter((p) => !view.inOverlay(p)), hit.outputs.map(([p]) => p));
      return { ...out, status: hit.status, stdout: hit.stdout, outputs: hit.outputs.map(([p]) => p), replayed: true, ranBy: 'replay' };
    }
    // The project's index style, for imakeidx's own makeindex on the main index (`indexStyle`).
    const styleProbes: string[] = [];
    const verdict = this.#withIndexStyle(asked, command, view, styleProbes);
    out.verdict = verdict;

    const fullShell = verdict.mode === 'full' && SHELL_META.test(command);
    const wasm = this.options.wasm ?? null;
    let runner: Runner = fullShell ? 'native' : runnerFor(verdict.name, (n) => !!wasm?.has(n), !!this.options.eps);
    let reads: string[] = [];
    let outputs: Array<[string, Uint8Array | null]> = [];
    let status = -1;
    let stdout: Uint8Array = new Uint8Array(0);

    // Built in: latexminted, extractbb, and repstopdf/epstopdf with TeXforge's Ghostscript. Under
    // `full`, an epstopdf command only TeX Live's unrestricted epstopdf can run goes on natively.
    const builtin = runner === 'builtin' ? this.#builtin(verdict, view) : null;
    if (runner === 'builtin' && !builtin) runner = 'native';
    if (runner === 'tree') {
      const r = kpsewhich(verdict.args, view, this.options.cnf, { progname: this.options.progname ?? 'pdflatex' });
      status = r.status;
      stdout = enc.encode(r.stdout);
      reads = r.probes;
      out.ranBy = 'tree';
    } else if (builtin) {
      status = builtin.status;
      stdout = enc.encode(builtin.stdout);
      reads = builtin.reads;
      outputs = builtin.outputs;
      out.ranBy = 'builtin';
      for (const m of builtin.messages ?? []) this.#say(out, `shell escape: ${m}`);
    } else if (runner === 'wasm' && wasm && (verdict.name === 'bibtex' || verdict.name === 'makeindex') && wasm.ready(verdict.name)) {
      const r = wasm.runSync(verdict.name, { args: verdict.args, world: view, cwd: '/p' })!;
      status = r.exitCode;
      stdout = enc.encode(r.log + (r.log ? '\n' : ''));
      reads = r.reads;
      outputs = [...r.outputs];
      out.ranBy = 'wasm';
    } else {
      const unavailable = nativeProgramsUnavailable();
      const program = unavailable ? null : this.#program(verdict, fullShell);
      // A wasm program not ready yet runs natively only with the grant; without it the request is
      // refused as retryable, never as one that needs the grant (TeXforge has the program).
      if (!program || (runner === 'wasm' && !isNativeGrant(this.options.grant))) {
        if (runner === 'wasm') {
          out.retryable = true;
          if (wasm) wasm.poolSize++;
          void wasm?.prepare(verdict.name as 'bibtex' | 'makeindex').catch(() => undefined);
          this.#say(out, `shell escape: ${verdict.name}.wasm was not ready; the run will be repeated`);
        } else if (unavailable) {
          this.#say(out, `shell escape: ${verdict.name} ${unavailable}`);
        } else {
          this.#say(
            out,
            verdict.mode === 'restricted'
              ? `shell escape: ${verdict.name} is allowed but not available: it needs a TeX Live installation that has it`
              : `shell escape: ${verdict.name} was not found`,
          );
        }
        return out;
      }
      if (!isNativeGrant(this.options.grant)) {
        this.#say(out, `shell escape: ${verdict.name} is a program installed on this computer, and this project has not been allowed to run programs`);
        this.options.onNeedsGrant?.(command);
        return out;
      }
      const files = this.#populate(view, verdict);
      const timeoutMs = this.options.timeoutMs ?? 60_000;
      const r = runNativeSync({
        grant: this.options.grant,
        program: program.file,
        args: program.args,
        files,
        timeoutMs,
        env: program.env,
        ...(this.options.scratchParent ? { scratchParent: this.options.scratchParent } : {}),
      });
      status = r.timedOut || r.status === null ? -1 : r.status;
      stdout = r.stdout;
      reads = [...files.keys()].map((rel) => `/p/${rel}`);
      outputs = [...r.outputs].map(([rel, b]) => [`/p/${rel}`, b] as [string, Uint8Array]);
      out.ranBy = 'native';
      if (r.timedOut) this.#say(out, `shell escape: ${verdict.name} did not finish within ${Math.round(timeoutMs / 1000)} s and was stopped`);
      if (r.error) this.#say(out, `shell escape: ${verdict.name} could not be started: ${r.error}`);
      for (const x of r.refused) this.#say(out, `shell escape: output of ${verdict.name} not taken: ${x}`);
    }
    this.executed++;
    // where the project's index style was looked for: one made later is a changed input
    if (styleProbes.length > 0) reads = [...new Set([...reads, ...styleProbes])];
    if (status !== 0 && out.ranBy !== 'tree' && out.ranBy !== 'builtin') this.#say(out, `shell escape: ${verdict.name} exited with status ${status}`);
    this.#apply(view, outputs);
    const inputs: Array<[string, string | null]> = reads.map((p) => [p, hashOf(view.read(p))]);
    this.options.host.recordTool(command, reads.filter((p) => !view.inOverlay(p)), outputs.map(([p]) => p));
    const list = this.#cache.get(command) ?? [];
    list.unshift({ inputs, outputs, status, stdout, said: [...out.diagnostics] });
    this.#cache.set(command, list.slice(0, 8));
    return { ...out, status, stdout, outputs: outputs.map(([p]) => p) };
  }

  /** A built-in program's run (`runnerFor`'s 'builtin'), or null when this one must run natively. */
  #builtin(verdict: Verdict & { allow: true }, view: ToolWorld & { inOverlay(path: string): boolean }): (BuiltinRun & { messages?: string[] }) | null {
    const progname = this.options.progname ?? 'pdflatex';
    // (a paper's: a name given from the opened folder is found there too; ToolWorld.also)
    const also = (name: string): string | null => {
      const p = view.also ? searchedPath(view, name) : null;
      return p && view.kind(p) === 'file' ? p : null;
    };
    if (verdict.name === 'latexminted') {
      const find = (name: string): string | null => {
        const k = kpsewhich([name], view, this.options.cnf, { progname });
        const p = k.status === 0 ? k.stdout.split('\n')[0]!.trim() : '';
        return p ? p.replace(/^\.\//, '') : also(name);
      };
      return runLatexminted(verdict.args, view, find);
    }
    if (verdict.name === 'extractbb') {
      // kpathsea's graphic/figure search (TEXPICTS: the folder, then TEXINPUTS): a project file by
      // its name, else as TeX would find it in the trees.
      const find = (name: string) => {
        const own = normalizePath(`/p/${name}`);
        if (!name.startsWith('/') && view.kind(own) === 'file') return { path: own, probes: [own] };
        const k = kpsewhich(['-format=tex', name], view, this.options.cnf, { progname });
        const p = k.status === 0 ? k.stdout.split('\n')[0]!.trim() : '';
        return { path: p ? p.replace(/^\.\//, '') : null, probes: [own, ...k.probes] };
      };
      return runExtractbb(verdict.args, view, find, () => this.options.host.clockRead?.() ?? Math.floor(Date.now() / 1000));
    }
    return runEpstopdf(verdict.args, view, this.options.eps ?? null, verdict.mode === 'restricted' || verdict.name === 'repstopdf', verdict.name);
  }

  /**
   * `verdict` with the project's index style (`indexStyle`) in place of the document's, if it is a
   * makeindex request on the main index (`<jobname>.idx`, or `<jobname>`) that runs without the
   * shell, and makeindex would find the style: in the project, then the trees (INDEXSTYLE, by the
   * tree service). Else `verdict` as it is: the rerun loop's makeindex says that the style is
   * missing. The style is checked as an argument is in restricted mode (indexStyleProblem). The
   * paths the answer depends on are added to `probes`.
   */
  #withIndexStyle(verdict: Verdict & { allow: true }, command: string, view: ToolWorld, probes: string[]): Verdict & { allow: true } {
    const style = this.options.indexStyle;
    const job = this.options.host.jobname;
    if (!style || !job || verdict.name !== 'makeindex') return verdict;
    if (indexStyleProblem(style) !== null || (verdict.mode === 'full' && SHELL_META.test(command))) return verdict;
    const input = verdict.args.at(-1);
    if (input !== `${job}.idx` && input !== job) return verdict;
    probes.push(...styleNames(style).map((n) => `/p/${n}`));
    if (styleFile(view, style) === null) {
      const k = kpsewhich(['-format=ist', style], view, this.options.cnf, { progname: 'makeindex' });
      probes.push(...k.probes);
      if (k.status !== 0) return verdict;
    }
    return { ...verdict, args: [...withStyle(verdict.args.slice(0, -1), style), input] };
  }

  /**
   * A command naming one of FIGURE_ENGINES (docs/19 §2): a TikZ figure request, answered by the
   * figure hook, or refused. Nothing here starts a program.
   */
  #figure(command: string, name: string): ShellEscapeOutcome {
    const refused = (why: string): ShellEscapeOutcome => {
      const out: ShellEscapeOutcome = {
        verdict: { allow: false, reason: 'not-listed', name, message: why },
        status: -1,
        stdout: new Uint8Array(0),
        outputs: [],
        replayed: false,
        ranBy: null,
        diagnostics: [],
      };
      this.#say(out, `shell escape: ${name} refused: ${why}. TeXforge makes TikZ's figures itself, with the document's own engine, and never runs ${name} installed on this computer`);
      return out;
    };
    const hook = this.options.figures;
    if (this.options.policy.level === 'off') return refused('shell escape is off for this project');
    if (!hook) return refused('TikZ figures are not made here');
    const parsed = parseFigureRequest(command, { progname: hook.progname, jobname: hook.jobname });
    if (!parsed.ok) return refused(`this is not a TikZ figure request TeXforge accepts: ${parsed.message}`);
    const view = runView(this.options.host);
    const a = hook.request(parsed.request, view);
    const out: ShellEscapeOutcome = {
      verdict: { allow: true, mode: 'restricted', name, args: [] },
      status: -1,
      stdout: new Uint8Array(0),
      outputs: [],
      replayed: false,
      ranBy: 'figure',
      diagnostics: [],
    };
    if (a.kind === 'refused') return refused(a.message);
    const h = this.options.host;
    if (a.kind === 'pending') {
      h.recordPendingTool?.(command, a.key, a.holdBack ?? []);
      out.status = 1;
      return out;
    }
    this.#apply(view, a.outputs);
    if (a.clock) h.clockRead?.();
    h.recordTool(command, a.inputs.filter((p) => !view.inOverlay(p)), a.outputs.map(([p]) => p));
    if (a.message) this.#say(out, a.message);
    return { ...out, status: a.status, outputs: a.outputs.map(([p]) => p) };
  }

  /** The executable and arguments for a native run. */
  #program(verdict: Verdict & { allow: true }, fullShell: boolean): { file: string; args: string[]; env: Record<string, string> } | null {
    const host = nodeHost({ allowRun: false });
    const bin = this.options.binDir;
    if (verdict.mode === 'restricted') {
      // Only from the TeX Live's own bin directory, never from the PATH.
      const file = bin ? findProgramIn(host, bin, verdict.name) : null;
      return file ? { file, args: verdict.args, env: nativeEnv(bin!) } : null;
    }
    // full: as TeX Live does, through the shell when the command uses it; the user's PATH after TeX Live's.
    const PATH = fullShellPath(bin);
    const env = nativeEnv(bin ?? '', { PATH });
    if (fullShell) {
      if (process.platform === 'win32') return { file: process.env.ComSpec ?? 'C:\\Windows\\System32\\cmd.exe', args: ['/d', '/s', '/c', verdict.command], env };
      return { file: '/bin/sh', args: ['-c', verdict.command], env };
    }
    const file = (bin && findProgramIn(host, bin, verdict.name)) || findOnPath({ ...host, env: { PATH } }, verdict.name);
    return file ? { file, args: verdict.args, env } : null;
  }

  /** The files a native command gets in its scratch directory. */
  #populate(view: ToolWorld, verdict: Verdict & { allow: true }): Map<string, Uint8Array> {
    const files = new Map<string, Uint8Array>();
    let budget = 64 * 1024 * 1024;
    const addFile = (p: string) => {
      if (!p.startsWith('/p/') || files.has(p.slice(3))) return;
      const b = view.read(p);
      if (!b || b.length > budget) return;
      budget -= b.length;
      files.set(p.slice(3), b);
    };
    const addTree = (dir: string, depth: number) => {
      if (depth > 12) return;
      for (const n of view.list(dir) ?? []) {
        const c = `${dir}/${n}`;
        const k = view.kind(c);
        if (k === 'file') addFile(c);
        else if (k === 'dir' && !n.startsWith('.')) addTree(c, depth + 1);
      }
    };
    if (this.options.populate === 'project') {
      addTree('/p', 0);
      return files;
    }
    const words = verdict.mode === 'full' && SHELL_META.test(verdict.command) ? verdict.command.split(/[\s"'=<>|;&()]+/) : verdict.args.flatMap((a) => [a, ...(a.includes('=') ? [a.slice(a.indexOf('=') + 1)] : [])]);
    for (const w of words) {
      if (!w || w.startsWith('-') || w.startsWith('/') || w.split(/[/\\]/).includes('..')) continue;
      const p = normalizePath(`/p/${w}`);
      const k = view.kind(p);
      if (k === 'file') addFile(p);
      else if (k === 'dir' && p !== '/p') addTree(p, 0);
    }
    return files;
  }

  /** Write outputs into the overlay through the engine's file system. */
  #apply(view: ToolWorld, outputs: ReadonlyArray<readonly [string, Uint8Array | null]>): void {
    const h = this.options.host;
    for (const [p, b] of outputs) {
      if (b === null) {
        h.unlink(p);
        continue;
      }
      // Directories the output needs.
      const parts = p.split('/').filter(Boolean);
      for (let i = 2; i < parts.length; i++) {
        const d = '/' + parts.slice(0, i).join('/');
        if (view.kind(d) !== 'dir') h.mkdir(d);
      }
      const fd = h.open(p, { read: false, write: true, create: true, truncate: true, append: false });
      if (fd < 0) continue;
      let off = 0;
      while (off < b.length) {
        const n = h.write(fd, b.subarray(off), off);
        if (n <= 0) break;
        off += n;
      }
      h.close(fd);
    }
  }
}
