/**
 * MetaPost as a library: mp-tikz-wasm's `mplib.{mjs,wasm}` (MetaPost 2.11's mplib, LGPL-3.0, with
 * its C surface `mpwasm_*`, docs/04 of mp-tikz-wasm), driven through `ccall`. One instance runs one
 * job (`MpInstance`); the module is loaded once per thread and kept.
 *
 * What the module may reach is what its hooks give it (`MplibHooks`):
 * - `findFile` answers every file MetaPost opens for reading that the module's own file system
 *   (MEMFS, nothing mounted) does not already hold. Writing never asks: mplib opens the name in
 *   the module's file system, so a job's `write … to` lands in memory and goes with the job.
 * - `makeText` answers `btex … etex`, `verbatimtex … etex` and `maketext` (graphics/labels.ts).
 * - `runScript` answers `runscript`: TeXforge runs no script, so it is always refused.
 * mplib's `run_editor` does nothing and `run_make_mpx` is never reached (extensions are on).
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

/** mplib's `mp_filetype` (mplib.h), and dvitomp's two pseudo types (mpwasm_mpx.c). */
export const MP_FTYPE = {
  terminal: 0, error: 1, program: 2, log: 3, postscript: 4, bitmap: 5, memfile: 6, metrics: 7, fontmap: 8, font: 9, encoding: 10, text: 11,
  mpxTfm: 100, mpxVf: 101,
} as const;

export interface MplibHooks {
  findFile?: (name: string, ftype: number, mode: string) => string | null | undefined;
  makeText?: (text: string, mode: number) => string | null | undefined;
  runScript?: (script: string) => string | null | undefined;
}

/** The Emscripten module, as far as it is used here. */
export interface MplibModule {
  FS: any;
  ccall(name: string, ret: string | null, argTypes: string[], args: unknown[]): any;
  stringToNewUTF8(s: string): number;
  mpwasmHooks?: MplibHooks;
}

type Factory = (opts: Record<string, unknown>) => Promise<MplibModule>;

/** Whether a directory holds the module's two files. */
export function hasMplib(dir: string | null | undefined): dir is string {
  return !!dir && fs.existsSync(path.join(dir, 'mplib.mjs')) && fs.existsSync(path.join(dir, 'mplib.wasm'));
}

/** Load mplib.mjs and mplib.wasm from `dir` (the wasm compiled already, if given). */
export async function loadMplib(dir: string, compiled?: WebAssembly.Module): Promise<MplibModule> {
  const factory = ((await import(pathToFileURL(path.join(dir, 'mplib.mjs')).href)) as { default: Factory }).default;
  const wasm = compiled ?? new WebAssembly.Module(fs.readFileSync(path.join(dir, 'mplib.wasm')));
  return factory({
    print: () => {},
    printErr: () => {},
    instantiateWasm: (imports: WebAssembly.Imports, receive: (i: WebAssembly.Instance, m: WebAssembly.Module) => void) => {
      const inst = new WebAssembly.Instance(wasm, imports);
      receive(inst, wasm);
      return inst.exports;
    },
  });
}

export interface MpOptions {
  jobName: string;
  /** plain (MetaPost's own), mpost (plain with the `mpost` program's additions). Default plain. */
  memName?: string;
  /** 0 scaled (the default), 1 double, 3 decimal. */
  mathMode?: 0 | 1 | 3;
  randomSeed?: number;
}

export interface FigureDims {
  bbox: [number, number, number, number];
  width: number;
  height: number;
  depth: number;
}

/** One MetaPost job on the module: made, run once, read, freed. */
export class MpInstance {
  readonly #M: MplibModule;
  readonly #ctx: number;
  #freed = false;

  constructor(M: MplibModule, o: MpOptions) {
    this.#M = M;
    this.#ctx = M.ccall('mpwasm_new', 'number', [], []);
    const int = (k: string, v: number) => M.ccall('mpwasm_set_int', 'number', ['number', 'string', 'number'], [this.#ctx, k, v]);
    const str = (k: string, v: string) => M.ccall('mpwasm_set_str', 'number', ['number', 'string', 'string'], [this.#ctx, k, v]);
    int('math_mode', o.mathMode ?? 0);
    // btex, verbatimtex and maketext reach make_text (not the classic .mpx route, which runs programs)
    int('extensions', 1);
    // nonstop: errors are reported and the job carries on, as a preview wants
    int('interaction', 2);
    int('halt_on_error', 0);
    int('random_seed', o.randomSeed ?? 42);
    int('recorder', 0);
    int('troff_mode', 0);
    int('file_line_error_style', 0);
    str('mem_name', o.memName ?? 'plain');
    str('job_name', o.jobName);
  }

  /** Run one line of MetaPost (mplib reads exactly one); MetaPost's history, 0 (spotless) to 3 (fatal). */
  run(line: string): number {
    return this.#M.ccall('mpwasm_run', 'number', ['number', 'string'], [this.#ctx, line]);
  }

  get terminal(): string {
    return this.#M.ccall('mpwasm_term_out', 'string', ['number'], [this.#ctx]) ?? '';
  }

  get figureCount(): number {
    return this.#M.ccall('mpwasm_figure_count', 'number', ['number'], [this.#ctx]);
  }

  charcode(i: number): number {
    return this.#M.ccall('mpwasm_figure_charcode', 'number', ['number', 'number'], [this.#ctx, i]);
  }

  dims(i: number): FigureDims {
    const d = (k: number) => this.#M.ccall('mpwasm_figure_dim', 'number', ['number', 'number', 'number'], [this.#ctx, i, k]) as number;
    return { bbox: [d(0), d(1), d(2), d(3)], width: d(4), height: d(5), depth: d(6) };
  }

  /** Figure `i` as SVG (`prologues` 3: text as the glyphs' outlines); each call renders afresh. */
  svg(i: number, prologues = 3): string | null {
    return this.#M.ccall('mpwasm_figure_svg', 'string', ['number', 'number', 'number'], [this.#ctx, i, prologues]);
  }

  /** Figure `i` as EPS (`prologues` 3: the fonts embedded). */
  ps(i: number, prologues = 3): string | null {
    return this.#M.ccall('mpwasm_figure_ps', 'string', ['number', 'number', 'number', 'number'], [this.#ctx, i, prologues, -1]);
  }

  free(): void {
    if (this.#freed) return;
    this.#freed = true;
    this.#M.ccall('mpwasm_free', null, ['number'], [this.#ctx]);
  }
}

/** dvitomp inside the module: a DVI of label pages to MetaPost pictures; 0 on success. */
export function dvitomp(M: MplibModule, dvi: string, mpx: string): number {
  return M.ccall('mpwasm_dvitomp', 'number', ['string', 'string', 'number'], [dvi, mpx, 0]);
}

export function dvitompError(M: MplibModule): string {
  return M.ccall('mpwasm_mpx_last_error', 'string', [], []) ?? '';
}

export function mplibVersion(M: MplibModule): string {
  return M.ccall('mpwasm_version', 'string', [], []) ?? '';
}
