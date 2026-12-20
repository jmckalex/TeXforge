/**
 * Running a native program (docs/10 §6): in a scratch directory populated from the file layer
 * with the files the request names, with a time limit, its new and changed files collected as
 * outputs. The project folder is never the working directory and is never written.
 *
 * What a native program can do is not confined by this: it is a process of the user's, steered
 * by the project's files, and a project that can steer a program can run anything. So nothing
 * runs here without a grant (docs/03, "Programs outside the sandbox"): a `NativeGrant`, which only
 * `nativeProgramsGrant` makes, from `BuildSettings.nativePrograms` (the user's per-project
 * permission, kept outside the project by the application). Both runners throw
 * `NativeProgramsRefused` without one, whoever calls them, before anything is created or started;
 * on a platform where the containment below is not there (Windows: `nativeProgramsUnavailable`)
 * they throw `NativeProgramsUnavailable`, grant or not.
 * The policy (shell/policy.ts) further decides which programs, with which arguments, may run.
 * Here we also make sure that nothing a program leaves behind is taken in except plain files
 * inside the scratch directory: a symbolic link it creates is refused, not followed.
 */
import { spawn, spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as nodePath from 'node:path';

/** Permission to start native programs for one project; made only by `nativeProgramsGrant`. */
export interface NativeGrant {
  readonly kind: 'native-programs';
}

const issued = new WeakSet<NativeGrant>();

/**
 * The grant for a project whose settings allow native programs (`BuildSettings.nativePrograms`
 * true), else null. The one way to obtain a `NativeGrant`: an object of the same shape made
 * elsewhere is not one.
 */
export function nativeProgramsGrant(settings: { readonly nativePrograms?: boolean } | null | undefined): NativeGrant | null {
  if (settings?.nativePrograms !== true) return null;
  const g: NativeGrant = Object.freeze({ kind: 'native-programs' as const });
  issued.add(g);
  return g;
}

/** Whether `g` is a grant `nativeProgramsGrant` made. */
export function isNativeGrant(g: unknown): g is NativeGrant {
  return typeof g === 'object' && g !== null && issued.has(g as NativeGrant);
}

/** A native program was asked for without the project's grant. */
export class NativeProgramsRefused extends Error {
  readonly program: string;
  constructor(program: string) {
    super(`refusing to start ${program}: this project has not been allowed to run programs installed on the computer (BuildSettings.nativePrograms)`);
    this.name = 'NativeProgramsRefused';
    this.program = program;
  }
}

/**
 * Why programs installed on the computer are never started on this platform, whatever the grant,
 * or null where they may be (with the grant). The containment the grant relies on is the same
 * code on macOS and Linux (POSIX: a program and all it starts are one process group, killed
 * whole at the time limit; arguments passed without a shell). On Windows it is not there yet: a
 * program stopped at the time limit leaves the programs it started running (no process group),
 * `full`'s commands would go through cmd.exe, whose quoting the runner does not do, and none of
 * it has been tried on Windows. Until it is, Windows refuses (handover/win-linux.md).
 */
export function nativeProgramsUnavailable(platform: NodeJS.Platform = process.platform): string | null {
  if (platform === 'win32') return NATIVE_PROGRAMS_UNAVAILABLE_WINDOWS;
  return null;
}

/** The reason `nativeProgramsUnavailable` gives on Windows, the end of a sentence naming the program. */
export const NATIVE_PROGRAMS_UNAVAILABLE_WINDOWS =
  'is a program installed on this computer, and TeXforge does not run such programs on Windows yet (BibTeX, biber, makeindex, kpsewhich, latexminted and TikZ’s figures, which TeXforge runs itself, work)';

/** A native program was asked for on a platform where none is started (`nativeProgramsUnavailable`). */
export class NativeProgramsUnavailable extends Error {
  readonly program: string;
  constructor(program: string, why: string) {
    super(`refusing to start ${program}: it ${why}`);
    this.name = 'NativeProgramsUnavailable';
    this.program = program;
  }
}

function requireGrant(req: NativeRunRequest): void {
  const unavailable = nativeProgramsUnavailable();
  if (unavailable) throw new NativeProgramsUnavailable(req.program, unavailable);
  if (!isNativeGrant(req.grant)) throw new NativeProgramsRefused(req.program);
}

/** Processes the two runners have started, for tests (the spawn boundary). */
export const nativeSpawns = { count: 0 };

export interface NativeRunRequest {
  /** The project's grant (`nativeProgramsGrant`). Without it nothing runs: the runner throws. */
  grant: NativeGrant | null;
  /** Absolute path of the executable. Never looked up on the PATH. */
  program: string;
  args: readonly string[];
  /** Files to place in the scratch directory: relative path ('/'-separated) → bytes. */
  files: ReadonlyMap<string, Uint8Array>;
  /** Default 60 s. */
  timeoutMs?: number;
  /** The whole environment of the program (nothing is inherited). */
  env?: Record<string, string>;
  /** Where to make the scratch directory. Default: the system's temporary directory. */
  scratchParent?: string;
  /** Collect at most this many bytes of outputs (default 256 MiB) and files (default 10,000). */
  maxOutputBytes?: number;
  maxOutputFiles?: number;
  /** Standard output is captured (for popen); always captured up to 16 MiB. */
  stdin?: Uint8Array;
}

export interface NativeRunResult {
  /** Exit status; null if killed. */
  status: number | null;
  signal: string | null;
  timedOut: boolean;
  stdout: Uint8Array;
  stderr: string;
  /** New or changed plain files in the scratch directory: relative path → bytes. */
  outputs: Map<string, Uint8Array>;
  /** What was not taken in, and why (a symbolic link, a special file, a limit). */
  refused: string[];
  /** The program could not be started (ENOENT, EACCES). */
  error?: string;
  ms: number;
}

/** A relative path that stays inside the directory it is relative to. */
export function safeRelative(rel: string): boolean {
  if (rel === '' || rel.startsWith('/') || rel.startsWith('\\') || /^[A-Za-z]:/.test(rel) || rel.includes('\0')) return false;
  return rel.split(/[/\\]/).every((s) => s !== '..' && s !== '');
}

function makeScratch(req: NativeRunRequest): string {
  const parent = req.scratchParent ?? os.tmpdir();
  fs.mkdirSync(parent, { recursive: true });
  for (const rel of req.files.keys()) if (!safeRelative(rel)) throw new Error(`refusing to place ${JSON.stringify(rel)} outside the scratch directory`);
  const dir = fs.mkdtempSync(nodePath.join(parent, 'texforge-'));
  try {
    for (const [rel, bytes] of req.files) {
      const abs = nodePath.join(dir, ...rel.split('/'));
      fs.mkdirSync(nodePath.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, bytes);
    }
  } catch (e) {
    fs.rmSync(dir, { recursive: true, force: true });
    throw e;
  }
  return dir;
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && Buffer.compare(Buffer.from(a.buffer, a.byteOffset, a.byteLength), Buffer.from(b.buffer, b.byteOffset, b.byteLength)) === 0;
}

/** New or changed plain files below `dir`; symbolic links and special files are refused. */
export function collectOutputs(dir: string, inputs: ReadonlyMap<string, Uint8Array>, limits: { bytes: number; files: number }): { outputs: Map<string, Uint8Array>; refused: string[] } {
  const outputs = new Map<string, Uint8Array>();
  const refused: string[] = [];
  let bytes = 0;
  const walk = (rel: string) => {
    const abs = rel ? nodePath.join(dir, ...rel.split('/')) : dir;
    let ents: fs.Dirent[];
    try {
      ents = fs.readdirSync(abs, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of ents.sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isSymbolicLink()) {
        refused.push(`${r}: a symbolic link`);
        continue;
      }
      if (e.isDirectory()) {
        walk(r);
        continue;
      }
      if (!e.isFile()) {
        refused.push(`${r}: not a plain file`);
        continue;
      }
      const data = new Uint8Array(fs.readFileSync(nodePath.join(abs, e.name)));
      const before = inputs.get(r);
      if (before && sameBytes(before, data)) continue;
      if (outputs.size >= limits.files || bytes + data.length > limits.bytes) {
        refused.push(`${r}: output limit reached`);
        continue;
      }
      bytes += data.length;
      outputs.set(r, data);
    }
  };
  walk('');
  return { outputs, refused };
}

function removeScratch(dir: string): void {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {
    /* best effort */
  }
}

/** A minimal environment for a TeX Live program: its bin directory first on the PATH. */
export function nativeEnv(binDir: string, extra: Record<string, string> = {}): Record<string, string> {
  const win = process.platform === 'win32';
  const sys = win ? `${process.env.SystemRoot ?? 'C:\\Windows'}\\System32` : '/usr/bin:/bin:/usr/sbin:/sbin';
  const env: Record<string, string> = {
    PATH: `${binDir}${nodePath.delimiter}${sys}`,
    HOME: os.homedir(),
    TMPDIR: os.tmpdir(),
    LANG: process.env.LANG ?? 'C.UTF-8',
    // kpathsea-based programs: the paranoid output rule, no further shell escape.
    openout_any: 'p',
    shell_escape: 'f',
  };
  if (win) Object.assign(env, { TEMP: os.tmpdir(), TMP: os.tmpdir(), USERPROFILE: os.homedir(), SystemRoot: process.env.SystemRoot ?? 'C:\\Windows' });
  return { ...env, ...extra };
}

const MAX_STDOUT = 16 * 1024 * 1024;

/** Run synchronously (a shell-escape request arrives synchronously from inside the engine). */
export function runNativeSync(req: NativeRunRequest): NativeRunResult {
  requireGrant(req);
  const t0 = performance.now();
  const dir = makeScratch(req);
  try {
    nativeSpawns.count++;
    const r = spawnSync(req.program, [...req.args], {
      cwd: dir,
      env: req.env ?? {},
      timeout: req.timeoutMs ?? 60_000,
      killSignal: 'SIGKILL',
      maxBuffer: MAX_STDOUT,
      windowsHide: true,
      shell: false,
      ...(req.stdin ? { input: req.stdin } : { stdio: ['ignore', 'pipe', 'pipe'] }),
    });
    const err = r.error as NodeJS.ErrnoException | undefined;
    const timedOut = err?.code === 'ETIMEDOUT';
    const { outputs, refused } = collectOutputs(dir, req.files, { bytes: req.maxOutputBytes ?? 256 * 1024 * 1024, files: req.maxOutputFiles ?? 10_000 });
    const result: NativeRunResult = {
      status: r.status,
      signal: r.signal,
      timedOut,
      stdout: r.stdout ? new Uint8Array(r.stdout) : new Uint8Array(0),
      stderr: r.stderr ? r.stderr.toString() : '',
      outputs,
      refused,
      ms: performance.now() - t0,
    };
    if (err && !timedOut) result.error = `${err.code ?? 'error'}: ${err.message}`;
    return result;
  } finally {
    removeScratch(dir);
  }
}

/** Run asynchronously (a rerun-loop tool such as biber). On timeout the whole process group is killed. */
export async function runNative(req: NativeRunRequest): Promise<NativeRunResult> {
  requireGrant(req);
  const t0 = performance.now();
  const dir = makeScratch(req);
  try {
    return await new Promise<NativeRunResult>((resolve) => {
      const win = process.platform === 'win32';
      nativeSpawns.count++;
      const child = spawn(req.program, [...req.args], { cwd: dir, env: req.env ?? {}, detached: !win, windowsHide: true, shell: false, stdio: [req.stdin ? 'pipe' : 'ignore', 'pipe', 'pipe'] });
      const out: Buffer[] = [];
      let outLen = 0;
      const err: Buffer[] = [];
      let timedOut = false;
      let startError: string | undefined;
      child.stdout?.on('data', (b: Buffer) => {
        if (outLen < MAX_STDOUT) out.push(b);
        outLen += b.length;
      });
      child.stderr?.on('data', (b: Buffer) => err.push(b));
      if (req.stdin) child.stdin?.end(Buffer.from(req.stdin));
      const kill = () => {
        try {
          if (!win && child.pid) process.kill(-child.pid, 'SIGKILL');
          else child.kill('SIGKILL');
        } catch {
          child.kill('SIGKILL');
        }
      };
      const timer = setTimeout(() => {
        timedOut = true;
        kill();
      }, req.timeoutMs ?? 60_000);
      child.on('error', (e: NodeJS.ErrnoException) => {
        startError = `${e.code ?? 'error'}: ${e.message}`;
      });
      child.on('close', (status, signal) => {
        clearTimeout(timer);
        const { outputs, refused } = collectOutputs(dir, req.files, { bytes: req.maxOutputBytes ?? 256 * 1024 * 1024, files: req.maxOutputFiles ?? 10_000 });
        const r: NativeRunResult = {
          status,
          signal,
          timedOut,
          stdout: new Uint8Array(Buffer.concat(out)),
          stderr: Buffer.concat(err).toString(),
          outputs,
          refused,
          ms: performance.now() - t0,
        };
        if (startError) r.error = startError;
        resolve(r);
      });
    });
  } finally {
    removeScratch(dir);
  }
}
