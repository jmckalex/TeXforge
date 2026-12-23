/**
 * makeindex as a rerun-loop tool (docs/05 §7): `makeindex.wasm` on the run's index files, read
 * through the world, its outputs into the generation.
 *
 * Which runs (what latexmk and makeglossaries do):
 * - `<job>.idx` → `<job>.ind`, `<job>.ilg`, with the options the document gives makeindex for it
 *   (imakeidx's `\makeindex[options=-s mystyle]`, read from the transcript as below), the
 *   project's index style (`indexStyle`) in place of the document's if one is set;
 * - each glossary the `glossaries` package declared in the aux (`\@newglossary{name}{log}{out}{in}`)
 *   whose input exists, with its `\@istfilename` style and `\@glsorder` (letter order: `-l`);
 * - `<job>.nlo` (nomencl) → `<job>.nls` with `nomencl.ist`;
 * - every further index the run's transcript names ("Writing index file names.idx": imakeidx's
 *   `\makeindex[name=names]`, as latexmk finds them), with the options the document gives for it.
 *
 * imakeidx's options for an index are in the transcript either way: with shell escape it runs
 * makeindex itself ("runsystem(makeindex -s names.ist names.idx)...executed safely (allowed)."),
 * without, it asks for the run ("Remember to run ... `makeindex -s names.ist names.idx'"). Running
 * makeindex with the same options here makes the same `.ind` as its own run.
 *
 * The project's style is found as makeindex finds a style (`-s`): in the project, then the TeX
 * trees (INDEXSTYLE), `.ist` added to a name without it. If makeindex cannot find it, the index is
 * made without it (with the document's options) and an error says which file and which setting.
 *
 * The fingerprint is the content of every input file and of a style file found in the project
 * (a style in a tree is fingerprinted by name). Index files contain page numbers, so unlike
 * BibTeX's a moved page does change it, as it must: the `.ind` shows the page.
 */
import type { generation } from '@texforge/core';
import { fingerprintOf } from '../hash.ts';
import { unsafePath } from '../shell/policy.ts';
import { glossaryDecls, projectRelative, searchedPath, text } from './aux.ts';
import { deniedDiagnostics } from './bibtex.ts';
import { formatMessage, parseMakeindexLog } from './logs.ts';
import type { ToolWorld, WasmRunResult, WasmTools } from './wasm.ts';

type Tool = generation.Tool;
type ToolContext = generation.ToolContext;
type ToolResult = generation.ToolResult;

export interface MakeindexToolOptions {
  wasm: WasmTools;
  /**
   * The project's style for the main index (`-s`; BuildSettings.indexStyle, `[build] index-style`
   * in `.texforge.toml`), in place of one the document gives. A file name or a path inside the
   * project, checked by the application.
   */
  indexStyle?: string;
}

/** One makeindex invocation the document needs. */
export interface IndexJob {
  /** What it is, for diagnostics: 'index', 'glossary main', 'nomencl'. */
  label: string;
  input: string;
  args: string[];
  /** Style file named with -s, if any. */
  style: string | null;
  /** The transcript it writes. */
  log: string;
  /** Not runnable (an xindy style): the reason. */
  unsupported?: string;
  /**
   * The style is the project's (`indexStyle`): the job without it, as the document asks, run in
   * its place if makeindex cannot find the project's style.
   */
  instead?: { args: string[]; style: string | null };
}

/**
 * The options of the makeindex runs a run's transcript names, by input file (the first named for
 * each): imakeidx's own runs through shell escape ("runsystem(makeindex -s mystyle doc.idx)..."),
 * or, without shell escape, the runs its warning asks for ("Remember to run ... `makeindex -s
 * mystyle doc.idx'"). Only the options that select a style (a plain file name) or an ordering are
 * kept.
 */
export function makeindexOptions(log: Uint8Array | null | undefined): Map<string, string[]> {
  const out = new Map<string, string[]>();
  if (!log) return out;
  const t = new TextDecoder('latin1').decode(log);
  for (const m of t.matchAll(/^runsystem\(makeindex ([^)\r\n]*)\)\.\.\.|`makeindex ([^`']*)'/gm)) {
    const a = (m[1] ?? m[2]!).trim().split(/\s+/);
    const last = a.at(-1)!;
    // makeindex adds .idx to a name without an extension
    const input = /\.[^./]*$/.test(last) ? last : `${last}.idx`;
    if (out.has(input)) continue;
    const options: string[] = [];
    for (let i = 0; i < a.length - 1; i++) {
      if (a[i] === '-s' && i + 1 < a.length - 1 && /^[\w.-]+$/.test(a[i + 1]!)) options.push('-s', a[++i]!);
      else if (/^-[lcgr]$/.test(a[i]!)) options.push(a[i]!);
    }
    out.set(input, options);
  }
  return out;
}

/**
 * The indexes a run's transcript says it wrote besides `<job>.idx`, each with the makeindex options
 * the document gives for it (`makeindexOptions`).
 */
export function furtherIndexes(log: Uint8Array | null | undefined, job: string): Array<{ input: string; options: string[] }> {
  if (!log) return [];
  const t = new TextDecoder('latin1').decode(log);
  const said = makeindexOptions(log);
  const out: Array<{ input: string; options: string[] }> = [];
  for (const m of t.matchAll(/^Writing index file (.+\.idx)\r?$/gm)) {
    const input = m[1]!;
    if (input === `${job}.idx` || out.some((o) => o.input === input) || projectRelative(input) === null || input.includes('/')) continue;
    out.push({ input, options: said.get(input) ?? [] });
  }
  return out;
}

/** `options` with the style (`-s name`) replaced by `style`, first; the other options kept. */
export function withStyle(options: readonly string[], style: string): string[] {
  const rest: string[] = [];
  for (let i = 0; i < options.length; i++) {
    if (options[i] === '-s') i++;
    else if (!/^-s./.test(options[i]!)) rest.push(options[i]!);
  }
  return ['-s', style, ...rest];
}

/** The makeindex runs the world calls for (engine paths are relative to /p, as makeindex sees them). */
export function indexJobs(world: ToolWorld & { readonly log?: Uint8Array | null }, job: string, options: Pick<MakeindexToolOptions, 'indexStyle'> = {}): IndexJob[] {
  const jobs: IndexJob[] = [];
  const exists = (name: string) => world.kind(`/p/${name}`) === 'file';
  if (exists(`${job}.idx`)) {
    const input = `${job}.idx`;
    // the document's options (imakeidx's), the project's style in place of the document's
    const said = makeindexOptions(world.log).get(input) ?? [];
    const s = said.indexOf('-s');
    const own = { args: [...said, input], style: s >= 0 ? said[s + 1]! : null };
    const style = options.indexStyle || null;
    jobs.push(
      style
        ? { label: 'index', input, args: [...withStyle(said, style), input], style, log: `${job}.ilg`, instead: own }
        : { label: 'index', input, ...own, log: `${job}.ilg` },
    );
  }
  const aux = text(world.read(`/p/${job}.aux`));
  if (aux) {
    const g = glossaryDecls(aux);
    for (const d of g.glossaries) {
      const input = `${job}.${d.in}`;
      if (!exists(input)) continue;
      const style = g.ist;
      const log = `${job}.${d.log}`;
      const j: IndexJob = {
        label: `glossary ${d.name}`,
        input,
        args: [...(g.order === 'letter' ? ['-l'] : []), ...(style ? ['-s', style] : []), '-t', log, '-o', `${job}.${d.out}`, input],
        style,
        log,
      };
      if (style && /\.xdy$/i.test(style)) j.unsupported = `glossary ${d.name} uses the xindy style ${style}; xindy is not available (use makeindex)`;
      jobs.push(j);
    }
  }
  if (exists(`${job}.nlo`)) {
    jobs.push({ label: 'nomencl', input: `${job}.nlo`, args: ['-s', 'nomencl.ist', '-t', `${job}.nlg`, '-o', `${job}.nls`, `${job}.nlo`], style: 'nomencl.ist', log: `${job}.nlg` });
  }
  for (const f of furtherIndexes(world.log, job)) {
    if (!exists(f.input)) continue;
    const base = f.input.slice(0, -4);
    const s = f.options.indexOf('-s');
    jobs.push({ label: `index ${base}`, input: f.input, args: [...f.options, f.input], style: s >= 0 ? f.options[s + 1]! : null, log: `${base}.ilg` });
  }
  return jobs;
}

/**
 * Why `name` cannot be the project's index style (`indexStyle`), or null: a file name, or a path
 * from the project's folder written with `/` (`styles/house.ist`), as makeindex is given one in
 * restricted shell escape: no absolute path, no `..`, no `~`, no dot file, not an option.
 */
export function indexStyleProblem(name: unknown): string | null {
  if (typeof name !== 'string' || name.trim() === '' || name !== name.trim()) return 'is not a file name';
  if (name.length > 200) return 'is longer than 200 characters';
  if (name.includes('\\')) return 'has a “\\”: write the path with “/”';
  if (name.startsWith('-')) return 'begins with “-”, which makeindex would read as an option';
  const why = unsafePath(name);
  return why ? `is ${why}: name a file in the project or the TeX trees` : null;
}

/** The names makeindex (kpathsea) tries for a style `-s name`, in order: `.ist` added first to a name without it. */
export function styleNames(name: string): string[] {
  return /\.ist$/i.test(name) ? [name] : [`${name}.ist`, name];
}

/**
 * The file a style name (`-s`) is, when it is not in a tree: in the project (or outside it, as the
 * world allows), or in the other folders the world searches (`searchedPath`), with `.ist` added
 * first to a name without it, as kpathsea tries it. Null when it is not there: then makeindex looks
 * for it in the trees.
 */
export function styleFile(world: ToolWorld, name: string): string | null {
  for (const n of styleNames(name)) {
    const p = searchedPath(world, n);
    if (p && world.kind(p) === 'file') return p;
  }
  return null;
}

export function makeindexFingerprint(ctx: ToolContext, options: Pick<MakeindexToolOptions, 'indexStyle'> = {}): string | null {
  const jobs = indexJobs(ctx, ctx.jobname, options);
  if (jobs.length === 0) return null;
  const parts: Array<string | Uint8Array | null> = ['makeindex/1'];
  for (const j of jobs) {
    parts.push(j.args.join(' '), ctx.read(`/p/${j.input}`));
    if (j.style) {
      const p = styleFile(ctx, j.style);
      parts.push(`style:${j.style}`, p, p ? ctx.read(p) : null);
      // the project's style not in the project may be nowhere: then the document's is used
      const own = !p && j.instead?.style ? styleFile(ctx, j.instead.style) : null;
      if (own) parts.push(`instead:${j.instead!.style}`, own, ctx.read(own));
    }
  }
  return fingerprintOf(...parts);
}

/** makeindex stopped because it found no style file of that name (scanst.c: "Index style file %s not found."). */
export function styleNotFound(r: WasmRunResult): boolean {
  return r.exitCode !== 0 && /Index style file .* not found/.test(r.log);
}

/** The error for the project's index style that makeindex did not find. */
export function missingStyleMessage(style: string): string {
  return `error: the project's index style ${style} ([build] index-style in .texforge.toml) is not in the project or the TeX trees; the index is made without it`;
}

export function makeindexDiagnostics(r: WasmRunResult, j: IndexJob): string[] {
  const ilg = r.outputs.get(`/p/${j.log}`);
  const msgs = parseMakeindexLog(ilg ? new TextDecoder().decode(ilg) : r.log).map(formatMessage);
  if (r.exitCode !== 0 && !msgs.some((m) => m.startsWith('error'))) {
    const said = r.log.split('\n').filter((l) => l.trim() && !/^This is /.test(l)).slice(-3).join(' ');
    msgs.push(`error: ${j.label}: ${said || `makeindex failed (exit ${r.exitCode})`}`);
  }
  return msgs;
}

export function makeindexTool(given: MakeindexToolOptions): Tool {
  // a style that is no file name of the project's (indexStyleProblem) is not used, and said once a run
  const bad = given.indexStyle ? indexStyleProblem(given.indexStyle) : null;
  const options: MakeindexToolOptions = bad ? { wasm: given.wasm } : given;
  return {
    name: 'makeindex',
    fingerprint: (ctx) => makeindexFingerprint(ctx, options),
    async run(ctx): Promise<ToolResult> {
      const outputs = new Map<string, Uint8Array | null>();
      const diagnostics: Array<string | generation.ToolDiagnostic> = [];
      if (bad) diagnostics.push(`error: the project's index style ${JSON.stringify(given.indexStyle)} ([build] index-style in .texforge.toml) ${bad}; it is not used`);
      for (const j of indexJobs(ctx, ctx.jobname, options)) {
        if (j.unsupported) {
          diagnostics.push(`error: ${j.unsupported}`);
          continue;
        }
        let r = await options.wasm.run('makeindex', { args: j.args, world: ctx, cwd: '/p' });
        let ran = j;
        if (j.instead && styleNotFound(r)) {
          // the project's style is nowhere: the index as the document asks for it, and why
          diagnostics.push(missingStyleMessage(j.style!));
          ran = { ...j, ...j.instead };
          r = await options.wasm.run('makeindex', { args: ran.args, world: ctx, cwd: '/p' });
        }
        for (const [p, b] of r.outputs) outputs.set(p, b);
        diagnostics.push(...deniedDiagnostics(r), ...makeindexDiagnostics(r, ran));
      }
      return { outputs, diagnostics };
    },
  };
}
