/**
 * ChkTeX in WebAssembly, run once on one text (docs/09 §7 "Lint"; the module: engines/scripts/
 * build-chktex.sh). Used by the lint's worker thread (chktex-worker.ts) and by the gate
 * (engines/scripts/gate-chktex.ts), so that the gate checks the very runs the app makes.
 *
 * Each check gets a fresh instance of the module, compiled once, so nothing carries over from one
 * check to the next. Its file system is the instance's memory, filled here before it starts:
 *
 *   /chktex/chktexrc     the global chktexrc made from ChkTeX's source (beside the module)
 *   /work/.chktexrc      the project's .chktexrc, when it has one (ChkTeX reads the current folder's)
 *   /work/texforge.tex   the text to check (the current folder is /work)
 *
 * No other file is there and nothing reaches the computer's files: the glue has no NODEFS or
 * NODERAWFS, stdin is empty, HOME is unset (so no ~/.chktexrc). ChkTeX runs with -q (no banner),
 * -I0 (it does not follow \input: each file is checked when it is shown) and an output format of
 * one tab-separated line per warning, which `parseOutput` reads.
 */

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import type { LintWarning } from '@texforge/editor/lint';

/** The module's files, all in one folder (engines/dist; tools/ in the packaged app). */
export const CHKTEX_FILES = ['chktex.mjs', 'chktex.wasm', 'chktexrc'] as const;

/** One warning a line: kind, number, line, column, length, message. */
export const OUTPUT_FORMAT = '%k\t%n\t%l\t%c\t%d\t%m\n';

/** The file ChkTeX is given (its name is never printed: the format has no %f). */
export const CHECKED_NAME = 'texforge.tex';

/** ChkTeX's options for a check: quiet, no \input, the format, then the settings' (`-nN`, `-wN`). */
export function chktexArgs(options: readonly string[]): string[] {
  return ['-q', '-I0', `-f${OUTPUT_FORMAT}`, ...options, CHECKED_NAME];
}

/** The settings' warning changes as ChkTeX's options: `-nN` turns N off, `-wN` makes it a warning (on). */
export function warningOptions(list: { off: readonly number[]; on: readonly number[] }): string[] {
  return [...list.on.map((n) => `-w${n}`), ...list.off.map((n) => `-n${n}`)];
}

/** The tab size ChkTeX expands tabs to: 8, unless the .chktexrc sets `TabSize` (its last setting wins). */
export function tabSizeOf(rc: string | null): number {
  let size = 8;
  if (rc === null) return size;
  for (const line of rc.split(/\r?\n/)) {
    const m = /^\s*TabSize\s*(?:=\s*)?(?:\{\s*)?(\d+)/.exec(line.replace(/#.*/, ''));
    if (m) size = Number(m[1]);
  }
  return size > 0 && size <= 64 ? size : 8;
}

const KINDS: Record<string, LintWarning['kind']> = { Warning: 'warning', Error: 'error', Message: 'message' };

/** ChkTeX's output lines (OUTPUT_FORMAT) as warnings; a line not of that form is left out. */
export function parseOutput(lines: readonly string[]): LintWarning[] {
  const out: LintWarning[] = [];
  for (const line of lines) {
    const m = /^(Warning|Error|Message)\t(\d+)\t(\d+)\t(\d+)\t(\d+)\t(.*)$/.exec(line);
    if (!m) continue;
    out.push({ kind: KINDS[m[1]!]!, code: Number(m[2]), line: Number(m[3]), column: Number(m[4]), length: Number(m[5]), message: m[6]!.trim() });
  }
  return out;
}

export interface ChktexJob {
  text: string;
  /** The project's .chktexrc, or null. */
  rc: string | null;
  /** The settings' options (`warningOptions`). */
  options: readonly string[];
}

export interface ChktexOutcome {
  warnings: LintWarning[];
  /** What ChkTeX said on stderr (a .chktexrc it could not read, an option it refused). */
  notes: string[];
  exit: number | null;
  /** Its raw output lines (the gate compares them with native ChkTeX's). */
  stdout: string[];
}

interface EmModule {
  FS: { mkdir(p: string): void; writeFile(p: string, data: Uint8Array | string): void; chdir(p: string): void };
  ENV: Record<string, string | undefined>;
  callMain(args: string[]): number;
}
type Factory = (options: Record<string, unknown>) => Promise<EmModule>;

export interface ChktexModule {
  factory: Factory;
  compiled: WebAssembly.Module;
  globalRc: Uint8Array;
}

/** Whether `dir` holds the module's files. */
export function hasChktex(dir: string | null): dir is string {
  return dir !== null && CHKTEX_FILES.every((f) => fs.existsSync(path.join(dir, f)));
}

/** Load the module from `dir`: its glue imported, its WebAssembly compiled, the global chktexrc read. */
export async function loadChktex(dir: string): Promise<ChktexModule> {
  const factory = ((await import(pathToFileURL(path.join(dir, 'chktex.mjs')).href)) as { default: Factory }).default;
  const compiled = await WebAssembly.compile(await fs.promises.readFile(path.join(dir, 'chktex.wasm')));
  const globalRc = new Uint8Array(await fs.promises.readFile(path.join(dir, 'chktexrc')));
  return { factory, compiled, globalRc };
}

const encoder = new TextEncoder();

/** Check one text with a fresh instance. */
export async function runChktex(mod: ChktexModule, job: ChktexJob): Promise<ChktexOutcome> {
  const stdout: string[] = [];
  const stderr: string[] = [];
  let exit: number | null = null;
  const text = encoder.encode(job.text);
  const rc = job.rc === null ? null : encoder.encode(job.rc);
  const m = await mod.factory({
    noInitialRun: true,
    thisProgram: 'chktex',
    print: (s: string) => stdout.push(s),
    printErr: (s: string) => stderr.push(s),
    stdin: () => null,
    onExit: (code: number) => {
      exit = code;
    },
    onAbort: (what: unknown) => {
      stderr.push(`aborted: ${String(what)}`);
    },
    preRun: [
      (em: EmModule) => {
        em.ENV['HOME'] = undefined;
        em.FS.mkdir('/chktex');
        em.FS.writeFile('/chktex/chktexrc', mod.globalRc);
        em.FS.mkdir('/work');
        if (rc) em.FS.writeFile('/work/.chktexrc', rc);
        em.FS.writeFile(`/work/${CHECKED_NAME}`, text);
        em.FS.chdir('/work');
      },
    ],
    instantiateWasm: (imports: WebAssembly.Imports, receive: (i: WebAssembly.Instance, m: WebAssembly.Module) => void) => {
      const inst = new WebAssembly.Instance(mod.compiled, imports);
      receive(inst, mod.compiled);
      return inst.exports;
    },
  });
  // Emscripten's exit sets the process's exit code to ChkTeX's (2 when it warned): put it back
  const exitCode = process.exitCode;
  try {
    const code = m.callMain(chktexArgs(job.options));
    exit ??= code;
  } catch (err) {
    const status = (err as { status?: unknown }).status;
    if (typeof status === 'number') exit ??= status;
    else stderr.push(`stopped: ${(err as Error).message ?? String(err)}`);
  } finally {
    process.exitCode = exitCode;
  }
  const notes = stderr.map((s) => s.trim()).filter((s) => s !== '');
  return { warnings: parseOutput(stdout), notes, exit, stdout };
}
