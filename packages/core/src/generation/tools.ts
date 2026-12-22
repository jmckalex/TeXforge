/**
 * Tools run between passes (docs/05 §7): BibTeX, biber, makeindex, and the like. A tool is a
 * function from input files to output files. This is the interface; the real tools are M10's.
 */
import { xxh64Hex } from '../vfs/hash.ts';
import type { WorldView } from '../vfs/vfs.ts';

/**
 * What a tool sees: the world as the next pass will see it (the finished run's outputs, the
 * generation, the project, the trees), in the engine's namespace (/p/doc.aux, /t/0/…). Reads are
 * not journalled: a tool's dependence is its fingerprint.
 */
export interface ToolContext extends WorldView {
  readonly jobname: string;
  /**
   * The finished run's transcript (`<job>.log`), which is not in the generation (no run reads
   * it). For a tool that, as latexmk does, learns from it what to run: imakeidx's further
   * indexes ("Writing index file names.idx"). Absent where there is no run; in an early run
   * (`Rerun.runEarly`), the transcript so far.
   */
  readonly log?: Uint8Array | null;
}

/** A message from a tool, as the session reports it (a `Diagnostic` of kind 'tool'). */
export interface ToolDiagnostic {
  severity: 'error' | 'warning' | 'info';
  message: string;
  /**
   * It would work if the user allowed the project to run native programs, or to read a file
   * outside its folder (docs/03; `path` is that file).
   */
  needs?: 'native-programs' | 'outside-file';
  /** With `needs: 'outside-file'`: the absolute path that was not allowed. */
  path?: string;
}

export interface ToolResult {
  /** Files written, by engine path ('/p/doc.bbl'); null removes one. They go into the generation. */
  outputs: Iterable<readonly [string, Uint8Array | null]> | Record<string, Uint8Array | null>;
  /**
   * Messages for the session to report (a `.blg`'s warnings, a failure): structured, or as text
   * that starts with its severity ('error: …', 'warning: …'; anything else is 'info').
   */
  diagnostics?: Array<string | ToolDiagnostic>;
  /**
   * Files the run wrote that are the same as the ones there (engine paths), left out of `outputs`
   * so that nothing is invalidated: still this run's (`RerunLoop.outputState`). A file the run
   * did not make (a `.bbl` BibTeX could not remake, the older one kept) is in neither.
   */
  unchanged?: Iterable<string>;
}

/** A tool's message, structured. */
export function toolDiagnostic(d: string | ToolDiagnostic): ToolDiagnostic {
  if (typeof d !== 'string') return d;
  const m = /^(error|warning|info):\s*/.exec(d);
  return m ? { severity: m[1] as ToolDiagnostic['severity'], message: d.slice(m[0].length) } : { severity: 'info', message: d };
}

export interface Tool {
  readonly name: string;
  /**
   * A fingerprint of the inputs as this run left them, latexmk-style: only what matters to the
   * tool (for BibTeX, the `\citation`, `\bibdata` and `\bibstyle` lines of the `.aux` files and
   * the `.bib` and `.bst` files they name), so that a moved page number does not rerun it. Null
   * when the tool does not apply to this document. The tool runs when this differs from the
   * fingerprint of its last run.
   */
  fingerprint(ctx: ToolContext): string | null;
  run(ctx: ToolContext): ToolResult | Promise<ToolResult>;
  /**
   * Run after every pass whose fingerprint is not null, whatever the last one was, and without a
   * status of its own: a rename of a file the run writes, which must not stay in the generation
   * (ConTeXt's `.tua`, which a pass looks for and the tool makes the `.tuc`: context-live.ts).
   */
  everyPass?: boolean;
}

const encoder = new TextEncoder();

/** A fingerprint of several parts (strings, bytes, or null for an absent file). */
export function fingerprintOf(...parts: ReadonlyArray<string | Uint8Array | null>): string {
  const chunks: Uint8Array[] = [];
  for (const p of parts) {
    const b = p === null ? encoder.encode('\u0000absent') : typeof p === 'string' ? encoder.encode(p) : p;
    chunks.push(encoder.encode(`${b.length}:`), b);
  }
  const all = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
  let o = 0;
  for (const c of chunks) {
    all.set(c, o);
    o += c.length;
  }
  return xxh64Hex(all);
}

/** The lines of `bytes` (UTF-8) that start with one of `prefixes`, in order. */
export function linesStartingWith(bytes: Uint8Array | null, prefixes: readonly string[]): string[] {
  if (!bytes) return [];
  return new TextDecoder()
    .decode(bytes)
    .split(/\r\n|\r|\n/)
    .filter((l) => prefixes.some((p) => l.startsWith(p)));
}

export function outputsOf(r: ToolResult): Array<[string, Uint8Array | null]> {
  const o = r.outputs;
  if (Symbol.iterator in o) return [...(o as Iterable<readonly [string, Uint8Array | null]>)].map(([p, b]) => [p, b]);
  return Object.entries(o as Record<string, Uint8Array | null>);
}
