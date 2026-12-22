/**
 * Formats (docs/10 §3): `pdflatex.fmt` for `pdflatex` and `pdftex.fmt` for `pdftex`, built by the
 * WebAssembly engine itself in `-ini` mode from the chosen trees' own sources, as TeX Live's
 * fmtutil builds them:
 *
 *   pdflatex  -ini -etex -translate-file=cp227.tcx -jobname=pdflatex -progname=pdflatex pdflatex.ini
 *   pdftex    -ini -etex -translate-file=cp227.tcx -jobname=pdftex   -progname=pdftex   pdfetex.ini
 *   lualatex  -ini -jobname=lualatex -progname=lualatex --utc lualatex.ini           (tfluahbtex)
 *   luatex    -ini -jobname=luatex   -progname=luatex   --utc luatex.ini             (tfluatex)
 *   xelatex   -ini -etex -jobname=xelatex -progname=xelatex xelatex.ini              (tfxetex)
 *   xetex     -ini -etex -jobname=xetex   -progname=xetex   xetex.ini                (tfxetex)
 *   latex     -ini -etex -translate-file=cp227.tcx -jobname=latex -progname=latex latex.ini   (`dvilatex`)
 *
 * LuaLaTeX's format holds Lua bytecode, so it is built by its engine itself, LuaHBTeX as TeX Live's
 * fmtutil.cnf builds it (`tree.ts` `formatBuild`), and keyed by that build; plain LuaTeX's
 * `luatex.fmt` by tfluatex, from TeX Live's `luatex.ini` (luatexconfig, the primitives enabled,
 * the Unicode data, e-TeX's plain; no luaotfload, which a document loads itself) (docs/04 §10;
 * handover/engine-luatex.md, "For the session"). XeTeX's formats are built by
 * tfxetex and keyed by its build in the same way: a format records the engine's own constants and
 * is refused by another build, so mp-tikz-wasm's prebuilt `xelatex.fmt` (made by its own
 * xetex.wasm from its bundles) is not used, as its `latex.fmt` is not.
 * with the date fixed (SOURCE_DATE_EPOCH = 2025-01-01, as mp-tikz-wasm builds its formats), so a
 * format is a function of the engine build and the trees. With TeX Live, its own `language.dat`
 * (every installed language) is used; with the built-in tree, the tree's `web2c/format-config/`
 * (US English only) is put in the working directory, as mp-tikz-wasm does, and a `pdfetex.ini`
 * when the tree has none. `pdflatex.fmt` is built from TeX Live's `pdflatex.ini` with one
 * addition, which moves pdfTeX's reading of its font map from the first page to the end of
 * `\begin{document}` (PDFLATEX_INI, below): the pages are byte for byte the same.
 *
 * Formats are cached by engine build + trees fingerprint + recipe, one directory per key under
 * the format cache (`<data>/texmf-var/formats`), written atomically. A cached format is mounted as
 * one more tree after the others and named by absolute path (`-fmt=/t/7/pdflatex.fmt`, with
 * `-progname=pdflatex`, which kpathsea would otherwise take from the format's name).
 *
 * The build runs sliced (TF_MODE_DEFAULT, `boot` + `run`): the session does one slice per actor
 * step, so it answers messages while a format is being built (about 5 s with the built-in tree,
 * 6 s with TeX Live 2025, on an M4 Max). A sliced build and a stock run (`runWhole`, mode 0) give
 * byte-identical formats (test/host/format.test.ts).
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { EngineInstance } from '@texforge/protocol';
import { Engine, TF_MODE_DEFAULT } from '@texforge/engine-wasm';
import { MemoryDisk } from '../vfs/disk.ts';
import type { DiskSource } from '../vfs/disk.ts';
import { createHost } from '../vfs/host.ts';
import type { Host } from '../vfs/host.ts';
import { defaultResources } from './resources.ts';
import type { EngineBuild, FormatKind, TexTree } from './tree.ts';
import { formatBuild, formatEngine, formatTreeOf, memoised, texEnvironment, withFormat } from './tree.ts';

/** 2025-01-01T00:00:00Z: the date a format records (`format=pdflatex 2025.1.1`). */
export const FORMAT_DATE = 1735689600;
/** Bump when the recipe changes in a way the arguments do not show. */
export const FORMAT_RECIPE_VERSION = 2;

export interface FormatRecipe {
  kind: FormatKind;
  /** The format's name: `<name>.fmt`, and the progname it is used with. */
  name: string;
  args: string[];
}

export function formatRecipe(kind: FormatKind): FormatRecipe {
  if (kind === 'lualatex') return { kind, name: 'lualatex', args: ['-ini', '-jobname=lualatex', '-progname=lualatex', '-interaction=nonstopmode', '--utc', 'lualatex.ini'] };
  // TeX Live's fmtutil.cnf: `luatex luatex language.def,language.dat.lua luatex.ini`.
  if (kind === 'luatex') return { kind, name: 'luatex', args: ['-ini', '-jobname=luatex', '-progname=luatex', '-interaction=nonstopmode', '--utc', 'luatex.ini'] };
  // TeX Live's fmtutil.cnf: `xelatex xetex language.dat -etex xelatex.ini`, `xetex xetex language.def -etex xetex.ini`.
  if (kind === 'xelatex' || kind === 'xetex') return { kind, name: kind, args: ['-ini', '-etex', `-jobname=${kind}`, `-progname=${kind}`, '-interaction=nonstopmode', `${kind}.ini`] };
  // TeX Live's fmtutil.cnf: `latex pdftex language.dat -translate-file=cp227.tcx *latex.ini`.
  if (kind === 'dvilatex') return { kind, name: 'latex', args: ['-ini', '-etex', '-translate-file=cp227.tcx', '-jobname=latex', '-progname=latex', '-interaction=nonstopmode', 'latex.ini'] };
  const name = kind === 'latex' ? 'pdflatex' : 'pdftex';
  const ini = kind === 'latex' ? 'pdflatex.ini' : 'pdfetex.ini';
  return { kind, name, args: ['-ini', '-etex', '-translate-file=cp227.tcx', `-jobname=${name}`, `-progname=${name}`, '-interaction=nonstopmode', ini] };
}

/**
 * TeX Live's `pdfetex.ini` without `\input pdftexmagfix.tex`, for a tree that has neither (the
 * built-in tree). Public domain, as the original (Thomas Esser, 1998).
 */
const PDFETEX_INI = '% TeXforge: TeX Live\'s pdfetex.ini for a tree that has none (no pdftexmagfix.tex).\n\\input pdftexconfig.tex\n\\input etex.src\n\\dump\n\\endinput\n';

/**
 * TeX Live's `pdflatex.ini`, with one addition to the format: at the end of `\begin{document}`,
 * `\pdfmapline{+}`, which reads pdfTeX's font map then rather than at the first page. It is the
 * same map, read the same way (an empty `+` item adds nothing; a map file a package named in the
 * preamble has already been read, and then the default map is not read at all). What changes is
 * where the work falls: pdftex.map is 46,000 lines (5.5 MB), and parsing it took 40 of the 59 ms
 * of a keystroke on page 1 of corpus/article, since every rollback on page 1 goes to before the
 * first shipout; after `\begin{document}` the checkpoints hold the parsed map. Differences from a
 * stock format: the log shows `{…pdftex.map}` at `\begin{document}` rather than on page 1; and a
 * `\pdfmapfile` without a prefix (`\pdfmapfile{x.map}`, "instead of the default map") given after
 * `\begin{document}` and before the first page adds to the default map instead of replacing it.
 * Not with `\pdfoutput=0` (DVI mode, where the primitive is not allowed).
 */
export const PDFLATEX_INI =
  "% TeXforge (packages/core/src/host/format.ts): TeX Live's pdflatex.ini, with pdfTeX's font map\n" +
  '% read at the end of \\begin{document} instead of at the first page (the same map either way).\n' +
  '\\input pdftexconfig.tex\n' +
  '\\catcode`\\{=1 \\catcode`\\}=2 % (IniTeX has no braces yet; latex.ltx sets every catcode)\n' +
  '\\let\\TeXforgeDump\\dump\n' +
  '\\def\\dump{\\AddToHook{begindocument/end}[texforge]{\\ifnum\\pdfoutput>0 \\pdfmapline{+}\\fi}%\n' +
  '  \\let\\dump\\TeXforgeDump\\let\\TeXforgeDump\\undefined\\dump}\n' +
  '\\catcode`\\{=12 \\catcode`\\}=12\n' +
  '\\input latex.ltx\n' +
  '\\endinput\n';

const buildIds = new Map<string, string>();

/** sha256 of the engine's wasm (`tf<engine>.wasm`), as `Engine.buildId` gives it. */
export function engineBuildId(dir: string = defaultResources().engineDir, engine: EngineBuild = 'pdftex'): string {
  const k = `${engine}:${dir}`;
  let id = buildIds.get(k);
  if (!id) {
    id = createHash('sha256').update(fs.readFileSync(path.join(dir, `tf${engine}.wasm`))).digest('hex');
    buildIds.set(k, id);
  }
  return id;
}

/** The cache key of a format: engine build, trees (at the default shell-escape level: `TexTree.formatBase`), recipe. */
export function formatKey(tree: TexTree, recipe: FormatRecipe, buildId: string): string {
  return createHash('sha256')
    .update(`texforge-format ${FORMAT_RECIPE_VERSION}\n${buildId}\n${formatTreeOf(tree).fingerprint}\n${recipe.args.join(' ')}\n`)
    .digest('hex')
    .slice(0, 32);
}

/**
 * TeX Live's `latex.ini` (tex-ini-files 2023-11-17), for every tree, so that the built-in tree,
 * which may have none, builds the same format: pdfTeX's configuration, then DVI output, then
 * LaTeX. Public domain, as the original (Thomas Esser, 1998).
 */
export const LATEX_INI =
  "% TeXforge (packages/core/src/host/format.ts): TeX Live's latex.ini, LaTeX on pdfTeX writing DVI.\n" +
  '\\ifx\\pdfoutput\\undefined \\else\n' +
  '  \\ifx\\pdfoutput\\relax \\else\n' +
  '    \\input pdftexconfig\n' +
  '    \\pdfoutput=0\n' +
  '  \\fi\n' +
  '\\fi\n' +
  '\\scrollmode\n' +
  '\\input latex.ltx\n' +
  '\\endinput\n';

/** The files a format build finds in its working directory (/p). */
export function formatWorkFiles(tree: TexTree, recipe: FormatRecipe): Record<string, Uint8Array> {
  const files: Record<string, Uint8Array> = { ...(tree.formatConfig ?? {}) };
  if (recipe.kind === 'plain' && tree.kind !== 'texlive' && !tree.disks.some((d) => d.stat('tex/plain/config/pdfetex.ini')?.kind === 'file')) {
    files['pdfetex.ini'] = new TextEncoder().encode(PDFETEX_INI);
  }
  if (recipe.kind === 'latex') files['pdflatex.ini'] = new TextEncoder().encode(PDFLATEX_INI);
  if (recipe.kind === 'dvilatex') files['latex.ini'] = new TextEncoder().encode(LATEX_INI);
  return files;
}

export interface FormatResult {
  kind: FormatKind;
  name: string;
  key: string;
  bytes: Uint8Array;
  /** The build's log (for a failure report and the cache). */
  log: string;
  /** Build time, ms; 0 when it came from the cache. */
  ms: number;
  cached: boolean;
}

/**
 * One format build, run a slice at a time. `step()` until it returns 'done' or 'failed'; then
 * `result` or `error`.
 */
export class FormatBuild {
  readonly tree: TexTree;
  readonly recipe: FormatRecipe;
  readonly key: string;
  readonly host: Host;
  result: FormatResult | null = null;
  error: string | null = null;
  /** After a failure, the whole log (`error` has its end): what a missing file is looked for in. */
  failureLog: string | null = null;
  #engine: EngineInstance | null = null;
  #t0 = 0;

  private constructor(tree: TexTree, recipe: FormatRecipe, key: string) {
    this.tree = tree;
    this.recipe = recipe;
    this.key = key;
    this.host = createHost({
      project: new MemoryDisk(formatWorkFiles(tree, recipe)),
      trees: tree.disks,
      treeFingerprints: tree.fingerprints,
      jobname: recipe.name,
      clock: FORMAT_DATE,
    });
  }

  static async start(given: TexTree, kind: FormatKind, o: { engineDir?: string } = {}): Promise<FormatBuild> {
    // Built on the trees at the default shell-escape level, whatever the project's (TexTree.formatBase).
    const tree = formatTreeOf(given);
    const recipe = formatRecipe(kind);
    const dir = o.engineDir ?? defaultResources().engineDir;
    const build = formatBuild(kind);
    const b = new FormatBuild(tree, recipe, formatKey(tree, recipe, engineBuildId(dir, build)));
    b.#t0 = performance.now();
    const e = await Engine.create({ kind: formatEngine(kind), build, fs: b.host.fs, now: FORMAT_DATE, env: texEnvironment(FORMAT_DATE, tree), mode: TF_MODE_DEFAULT, engineDir: dir });
    b.#engine = e;
    try {
      e.boot(recipe.args);
    } catch (err) {
      b.#fail(`the format build stopped at once: ${(err as Error).message}`);
    }
    return b;
  }

  /** One slice of at most `countdown` quiescent points. */
  step(countdown = 2048): 'running' | 'done' | 'failed' {
    if (this.result) return 'done';
    if (this.error) return 'failed';
    const e = this.#engine!;
    try {
      const r = e.run(countdown);
      e.ctl.event = 0;
      if (r === 'yield') return 'running';
      const history = e.finish();
      const fmt = this.host.vfs.overlayFile(`/p/${this.recipe.name}.fmt`);
      const log = this.#log();
      if (!fmt || fmt.length === 0 || history >= 3) {
        this.#fail(`no ${this.recipe.name}.fmt was written (history ${history})`);
        return 'failed';
      }
      this.result = { kind: this.recipe.kind, name: this.recipe.name, key: this.key, bytes: fmt.slice(), log, ms: performance.now() - this.#t0, cached: false };
      this.dispose();
      return 'done';
    } catch (err) {
      this.#fail(`the format build stopped: ${(err as Error).message}`);
      return 'failed';
    }
  }

  /** Run to the end in one go (tests, the oracle, `tf`). */
  runToEnd(): FormatResult {
    let s: ReturnType<FormatBuild['step']>;
    do s = this.step(1 << 20);
    while (s === 'running');
    if (!this.result) throw new Error(this.error ?? 'format build failed');
    return this.result;
  }

  #log(): string {
    const b = this.host.vfs.overlayFile(`/p/${this.recipe.name}.log`);
    return b ? new TextDecoder('latin1').decode(b) : '';
  }

  #fail(message: string): void {
    const log = this.#log();
    this.failureLog = log;
    const tail = log.split('\n').slice(-25).join('\n');
    const term = (this.#engine as { terminal?: string[] } | null)?.terminal?.slice(-10).join('\n') ?? '';
    this.error = `${message}${tail ? `\n--- ${this.recipe.name}.log (end)\n${tail}` : term ? `\n--- terminal\n${term}` : ''}`;
    this.dispose();
  }

  dispose(): void {
    this.#engine?.dispose();
    this.#engine = null;
  }
}

/** The format cache: `<dir>/<key>/<name>.fmt` (+ `.log`, `info.json`). */
export class FormatCache {
  readonly dir: string;
  constructor(dir: string) {
    this.dir = dir;
  }

  file(key: string, name: string): string {
    return path.join(this.dir, key, `${name}.fmt`);
  }

  get(key: string, name: string): Uint8Array | null {
    try {
      const b = fs.readFileSync(this.file(key, name));
      return new Uint8Array(b.buffer, b.byteOffset, b.byteLength);
    } catch {
      return null;
    }
  }

  /** Write atomically (a temporary directory renamed into place); a failure only costs a rebuild. */
  put(r: FormatResult, given: TexTree): void {
    const tree = formatTreeOf(given);
    const final = path.join(this.dir, r.key);
    if (fs.existsSync(this.file(r.key, r.name))) return;
    const tmp = path.join(this.dir, `.${r.key}.${process.pid}.${Date.now()}`);
    try {
      fs.mkdirSync(tmp, { recursive: true });
      fs.writeFileSync(path.join(tmp, `${r.name}.log`), r.log, 'latin1');
      fs.writeFileSync(path.join(tmp, 'info.json'), JSON.stringify({ name: r.name, trees: tree.label, fingerprint: tree.fingerprint, ms: Math.round(r.ms), built: new Date().toISOString() }, null, 2));
      fs.writeFileSync(path.join(tmp, `${r.name}.fmt`), r.bytes);
      fs.renameSync(tmp, final);
    } catch {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }

  /**
   * Keep the whole log of a format build that failed, `<dir>/failed/<name>.log` (the diagnostic
   * shows its last lines only); its path, or null if it could not be written.
   */
  putFailed(name: string, log: string): string | null {
    const file = path.join(this.dir, 'failed', `${name}.log`);
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, log, 'latin1');
      return file;
    } catch {
      return null;
    }
  }

  /** The log `putFailed` kept for `name`, or null. */
  failedLog(name: string): string | null {
    try {
      return fs.readFileSync(path.join(this.dir, 'failed', `${name}.log`), 'latin1');
    } catch {
      return null;
    }
  }

  /** Remove every cached format (gate 5's "format cache emptied"). */
  clear(): void {
    fs.rmSync(this.dir, { recursive: true, force: true });
  }
}

/** The trees with a built format mounted (memoised by key: one disk per format per process). */
export function mountFormat(tree: TexTree, r: Pick<FormatResult, 'kind' | 'name' | 'key' | 'bytes'>): TexTree {
  const disk: DiskSource = memoised(`format:${r.key}`, () => new MemoryDisk({ [`${r.name}.fmt`]: r.bytes }));
  return withFormat(tree, r.kind, disk, r.name, `fmt:${r.key}`);
}

/**
 * A format for the trees, from the cache or built now (in one go; the session builds sliced).
 * Returns the trees with it mounted.
 */
export async function ensureFormat(tree: TexTree, kind: FormatKind, cache: FormatCache | null, o: { engineDir?: string } = {}): Promise<{ tree: TexTree; result: FormatResult }> {
  if (tree.formats[kind]) return { tree, result: { kind, name: tree.formats[kind]!.progname, key: '', bytes: new Uint8Array(0), log: '', ms: 0, cached: true } };
  const recipe = formatRecipe(kind);
  const key = formatKey(tree, recipe, engineBuildId(o.engineDir ?? defaultResources().engineDir, formatBuild(kind)));
  const hit = cache?.get(key, recipe.name);
  if (hit) {
    const result: FormatResult = { kind, name: recipe.name, key, bytes: hit, log: '', ms: 0, cached: true };
    return { tree: mountFormat(tree, result), result };
  }
  const b = await FormatBuild.start(tree, kind, o);
  const result = b.runToEnd();
  cache?.put(result, tree);
  return { tree: mountFormat(tree, result), result };
}
