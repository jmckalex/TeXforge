/**
 * makeindex as a rerun-loop tool (docs/05 §7): `makeindex.wasm` on the run's index files, read
 * through the world, its outputs into the generation.
 *
 * Which runs (what latexmk and makeglossaries do):
 * - `<job>.idx` → `<job>.ind`, `<job>.ilg` (with the project's index style, if one is set);
 * - each glossary the `glossaries` package declared in the aux (`\@newglossary{name}{log}{out}{in}`)
 *   whose input exists, with its `\@istfilename` style and `\@glsorder` (letter order: `-l`);
 * - `<job>.nlo` (nomencl) → `<job>.nls` with `nomencl.ist`;
 * - every further index the run's transcript names ("Writing index file names.idx": imakeidx's
 *   `\makeindex[name=names]`, as latexmk finds them), with the options imakeidx asks for in its
 *   "Remember to run ... `makeindex -s names.ist names.idx'" warning.
 *
 * The fingerprint is the content of every input file and of a style file found in the project
 * (a style in a tree is fingerprinted by name). Index files contain page numbers, so unlike
 * BibTeX's a moved page does change it, as it must: the `.ind` shows the page.
 */
import type { generation } from '@texforge/core';
import { fingerprintOf } from '../hash.ts';
import { glossaryDecls, projectRelative, text, toolPath } from './aux.ts';
import { deniedDiagnostics } from './bibtex.ts';
import { formatMessage, parseMakeindexLog } from './logs.ts';
import type { ToolWorld, WasmRunResult, WasmTools } from './wasm.ts';

type Tool = generation.Tool;
type ToolContext = generation.ToolContext;
type ToolResult = generation.ToolResult;

export interface MakeindexToolOptions {
  wasm: WasmTools;
  /** A style for the main index (`-s`), e.g. from the project file. */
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
}

/**
 * The indexes a run's transcript says it wrote besides `<job>.idx`, each with the makeindex options
 * imakeidx's warning gives for it (only those that select a style or an ordering).
 */
export function furtherIndexes(log: Uint8Array | null | undefined, job: string): Array<{ input: string; options: string[] }> {
  if (!log) return [];
  const t = new TextDecoder('latin1').decode(log);
  const out: Array<{ input: string; options: string[] }> = [];
  for (const m of t.matchAll(/^Writing index file (.+\.idx)\r?$/gm)) {
    const input = m[1]!;
    if (input === `${job}.idx` || out.some((o) => o.input === input) || projectRelative(input) === null || input.includes('/')) continue;
    const said = [...t.matchAll(/`makeindex ([^`']*)'/g)].map((w) => w[1]!.trim().split(/\s+/)).find((a) => a.at(-1) === input);
    const options: string[] = [];
    const a = said ?? [];
    for (let i = 0; i < a.length - 1; i++) {
      if (a[i] === '-s' && i + 1 < a.length - 1 && /^[\w.-]+$/.test(a[i + 1]!)) options.push('-s', a[++i]!);
      else if (/^-[lcgr]$/.test(a[i]!)) options.push(a[i]!);
    }
    out.push({ input, options });
  }
  return out;
}

/** The makeindex runs the world calls for (engine paths are relative to /p, as makeindex sees them). */
export function indexJobs(world: ToolWorld & { readonly log?: Uint8Array | null }, job: string, options: Pick<MakeindexToolOptions, 'indexStyle'> = {}): IndexJob[] {
  const jobs: IndexJob[] = [];
  const exists = (name: string) => world.kind(`/p/${name}`) === 'file';
  if (exists(`${job}.idx`)) {
    const style = options.indexStyle ?? null;
    jobs.push({ label: 'index', input: `${job}.idx`, args: [...(style ? ['-s', style] : []), `${job}.idx`], style, log: `${job}.ilg` });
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

export function makeindexFingerprint(ctx: ToolContext, options: Pick<MakeindexToolOptions, 'indexStyle'> = {}): string | null {
  const jobs = indexJobs(ctx, ctx.jobname, options);
  if (jobs.length === 0) return null;
  const parts: Array<string | Uint8Array | null> = ['makeindex/1'];
  for (const j of jobs) {
    parts.push(j.args.join(' '), ctx.read(`/p/${j.input}`));
    if (j.style) {
      const p = toolPath(j.style);
      parts.push(`style:${j.style}`, p ? ctx.read(p) : null);
    }
  }
  return fingerprintOf(...parts);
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

export function makeindexTool(options: MakeindexToolOptions): Tool {
  return {
    name: 'makeindex',
    fingerprint: (ctx) => makeindexFingerprint(ctx, options),
    async run(ctx): Promise<ToolResult> {
      const outputs = new Map<string, Uint8Array | null>();
      const diagnostics: Array<string | generation.ToolDiagnostic> = [];
      for (const j of indexJobs(ctx, ctx.jobname, options)) {
        if (j.unsupported) {
          diagnostics.push(`error: ${j.unsupported}`);
          continue;
        }
        const r = await options.wasm.run('makeindex', { args: j.args, world: ctx, cwd: '/p' });
        for (const [p, b] of r.outputs) outputs.set(p, b);
        diagnostics.push(...deniedDiagnostics(r), ...makeindexDiagnostics(r, j));
      }
      return { outputs, diagnostics };
    },
  };
}
