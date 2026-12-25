/**
 * BibTeX as a rerun-loop tool (docs/05 §7): biblify's `bibtex` (biblify.ts), or `bibtex.wasm`
 * where biblify is not there or the session asks for it (`TEXFORGE_BIBTEX=wasm`, kept for one
 * release), reads the `.aux` files, the `.bst` and the `.bib` files through the world and writes
 * `<job>.bbl` and `<job>.blg` into the generation. Both give TeX Live's bibtex 0.99d's output
 * byte for byte. As latexmk does, it also runs on each further `.aux` file the run wrote with its own
 * `\bibdata` (multibib's `\newcites`, bibunits, bibtopic: `bibtexJobs`), writing `<name>.bbl`.
 *
 * Its fingerprint is latexmk's: only the `\citation`, `\bibdata` and `\bibstyle` lines of the aux
 * files (following `\@input`), and the `.bib` and `.bst` files they name as found in the project.
 * A moved page number does not rerun it. A file found in a tree is fingerprinted by name: a tree
 * cannot change while its fingerprint stands, and a new tree fingerprint restarts the session.
 */
import type { generation } from '@texforge/core';
import { fingerprintOf } from '../hash.ts';
import { bibtexAuxLines, projectRelative, searchedPath, type AuxLines } from './aux.ts';
import { BiblifyFailure, departureDiagnostics } from './biblify.ts';
import type { Biblify } from './biblify.ts';
import { formatMessage, parseBibtexLog } from './logs.ts';
import type { ToolWorld, WasmRunResult, WasmTools } from './wasm.ts';

type Tool = generation.Tool;
type ToolContext = generation.ToolContext;
type ToolResult = generation.ToolResult;

export interface BibtexToolOptions {
  /** biblify: runs BibTeX's jobs when given. */
  biblify?: Biblify | null;
  /** bibtex.wasm: runs them when biblify is not given. */
  wasm?: WasmTools | null;
  /**
   * 'auto' (default): not when the run wrote a `.bcf` (biblatex with biber, docs/05 §7).
   * 'force': whenever the aux has `\bibdata`.
   */
  mode?: 'auto' | 'force';
  /** Extra arguments (e.g. `-min-crossrefs=3`). */
  args?: string[];
}

/**
 * The file a name in `\bibdata` / `\bibstyle` refers to, with the default suffix (kpathsea adds it
 * only to a name without it: `refs.bib` is not looked for as `refs.bib.bib`, as native BibTeX
 * does): in the project, or outside it (aux.ts `toolPath`), as the world allows.
 */
function inProject(world: ToolWorld, name: string, suffix: string): { path: string | null; bytes: Uint8Array | null } {
  const withSuffix = name.endsWith(suffix) ? name : name + suffix;
  const path = searchedPath(world, withSuffix);
  return { path, bytes: path ? world.read(path) : null };
}

/** One BibTeX run: the aux file's name without `.aux`, relative to /p (BibTeX's argument). */
export interface BibtexJob {
  name: string;
  aux: AuxLines;
}

/**
 * The aux files BibTeX runs on: the job's own when it has `\bibdata`, then each further aux file
 * the run wrote, as its transcript names them (`\openout3 = `sec.aux'.`), that the job's aux does
 * not `\@input` (an `\include`d file's is read with it) and that has its own `\bibdata`. These
 * are multibib's `\newcites`, bibunits' and bibtopic's bibliographies, each with its own `.bbl`;
 * latexmk runs BibTeX on them too. Without a transcript, the job's own only.
 */
export function bibtexJobs(world: ToolWorld & { readonly log?: Uint8Array | null }, job: string): BibtexJob[] {
  const jobs: BibtexJob[] = [];
  const top = `/p/${job}.aux`;
  const main = bibtexAuxLines(world, top);
  if (main && main.bibdata.length > 0) jobs.push({ name: job, aux: main });
  if (!world.log) return jobs;
  const seen = new Set([top, ...(main?.files ?? [])]);
  const log = new TextDecoder('latin1').decode(world.log);
  for (const m of log.matchAll(/^\\openout\d+ = `"?(.+?\.aux)"?'\.\r?$/gm)) {
    const path = projectRelative(m[1]!);
    if (!path || seen.has(path)) continue;
    seen.add(path);
    const aux = bibtexAuxLines(world, path);
    if (aux && aux.bibdata.length > 0) jobs.push({ name: path.slice('/p/'.length, -'.aux'.length), aux });
  }
  return jobs;
}

/** The inputs BibTeX depends on, as a fingerprint; null when it does not apply. */
export function bibtexFingerprint(ctx: ToolContext, options: Pick<BibtexToolOptions, 'mode' | 'args'> = {}): string | null {
  const job = ctx.jobname;
  if ((options.mode ?? 'auto') === 'auto' && ctx.read(`/p/${job}.bcf`) !== null) return null;
  const jobs = bibtexJobs(ctx, job);
  if (jobs.length === 0) return null;
  const parts: Array<string | Uint8Array | null> = ['bibtex/1', (options.args ?? []).join(' ')];
  for (const { name, aux } of jobs) {
    // The job's own aux is fingerprinted as it always was; a further one is named first.
    if (name !== job) parts.push(`aux:${name}`);
    parts.push(aux.lines.join('\n'));
    for (const b of aux.bibdata) {
      const f = inProject(ctx, b, '.bib');
      parts.push(`bib:${b}`, f.bytes);
    }
    if (aux.bibstyle) {
      const f = inProject(ctx, aux.bibstyle, '.bst');
      parts.push(`bst:${aux.bibstyle}`, f.bytes);
    }
  }
  return fingerprintOf(...parts);
}

/** Files outside the project a run asked for and could not read (confined mode), as diagnostics. */
export function deniedDiagnostics(r: Pick<WasmRunResult, 'denied'>): generation.ToolDiagnostic[] {
  return r.denied.map((path) => ({ severity: 'warning', message: `${path} is outside the project folder`, needs: 'outside-file', path }));
}

/** Diagnostics from a BibTeX run: the `.blg`'s warnings and errors, and a failure to start. */
export function bibtexDiagnostics(r: WasmRunResult, job: string): Array<string | generation.ToolDiagnostic> {
  const blg = r.outputs.get(`/p/${job}.blg`);
  const msgs = parseBibtexLog(blg ? new TextDecoder().decode(blg) : r.log).map(formatMessage);
  // BibTeX's exit status: 0 after warnings, 1 if it could not start, 2 after errors, 3 fatal.
  if (r.exitCode !== 0 && !msgs.some((m) => m.startsWith('error'))) {
    const said = r.log.split('\n').filter((l) => l.trim() && !/^This is /.test(l)).slice(-3).join(' ');
    msgs.push(`error: ${said || `bibtex failed (exit ${r.exitCode})`}`);
  }
  return [...deniedDiagnostics(r), ...msgs];
}

/**
 * The database and style files a BibTeX run could not open, as its `.blg` (or transcript) names
 * them: "I couldn't open database file refs.bib", "I couldn't open style file x.bst".
 */
export function bibtexMissingInputs(r: Pick<WasmRunResult, 'outputs' | 'log'>, job: string): string[] {
  const blg = r.outputs.get(`/p/${job}.blg`);
  const text = blg ? new TextDecoder().decode(blg) : r.log;
  const names = [...text.matchAll(/^I couldn't open (?:database|style) file (.+?)\s*$/gm)].map((m) => m[1]!);
  return [...new Set(names)];
}

/** BibTeX on one aux file (`name` without `.aux`). */
async function runOne(ctx: ToolContext, name: string, options: BibtexToolOptions): Promise<{ outputs: Map<string, Uint8Array | null>; unchanged: string[]; diagnostics: Array<string | generation.ToolDiagnostic> }> {
  const bbl = `/p/${name}.bbl`;
  // The .bbl the next pass would read without this run: the project's own, or an earlier run's.
  const kept = ctx.read(bbl);
  let r: WasmRunResult;
  const notes: string[] = [];
  // What the run wrote as it was (left out of the outputs): still this run's (ToolResult.unchanged)
  let unchanged: string[];
  if (options.biblify) {
    try {
      const b = await options.biblify.run(ctx, { mode: 'bibtex', job: name, ...(options.args?.length ? { args: options.args } : {}) });
      r = { exitCode: b.status, log: b.log, outputs: b.outputs, reads: b.reads, denied: b.denied, ms: b.ms };
      unchanged = [...b.files.keys()].filter((p) => !b.outputs.has(p));
      notes.push(...departureDiagnostics(b.departures), ...b.refused.map((x) => `warning: BibTeX output not taken: ${x}`));
    } catch (e) {
      if (!(e instanceof BiblifyFailure)) throw e;
      return { outputs: new Map(), unchanged: [], diagnostics: [`error: BibTeX stopped on ${name}.aux: ${e.message}`] };
    }
  } else if (options.wasm) {
    r = await options.wasm.run('bibtex', { args: [...(options.args ?? []), name], world: ctx, cwd: '/p' });
    // bibtex.wasm says only what changed: a run that finished (exit 0, or 2 after errors) wrote its .bbl and .blg
    unchanged = r.exitCode === 0 || r.exitCode === 2 ? [bbl, `/p/${name}.blg`].filter((p) => !r.outputs.has(p) && ctx.read(p) !== null) : [];
  } else {
    return { outputs: new Map(), unchanged: [], diagnostics: ['error: BibTeX is not available (neither biblify.wasm nor bibtex.wasm was found)'] };
  }
  const missing = bibtexMissingInputs(r, name);
  if (missing.length > 0) {
    // Without its database or style BibTeX can only write an empty bibliography, which would
    // replace a .bbl already there or add an empty References section. As latexmk does, its
    // .bbl is not taken: a project that ships its .bbl without the .bib it was made from (as
    // arXiv's sources do) keeps its references, and one with neither has no bibliography.
    const outputs = new Map(r.outputs);
    outputs.delete(bbl);
    const diagnostics =
      kept !== null
        ? [...deniedDiagnostics(r), `warning: BibTeX could not find ${missing.join(', ')}, so the bibliography is ${name}.bbl as it is`]
        : bibtexDiagnostics(r, name);
    return { outputs, unchanged: unchanged.filter((p) => p !== bbl), diagnostics: [...diagnostics, ...notes] };
  }
  return { outputs: new Map(r.outputs), unchanged, diagnostics: [...bibtexDiagnostics(r, name), ...notes] };
}

/** A further bibliography's message names its aux file: "warning: sec.aux: …". */
function namedFor(name: string, d: string | generation.ToolDiagnostic): string | generation.ToolDiagnostic {
  if (typeof d !== 'string') return d.needs ? d : { ...d, message: `${name}.aux: ${d.message}` };
  const m = /^(error|warning|info):\s*/.exec(d);
  return m ? `${m[0]}${name}.aux: ${d.slice(m[0].length)}` : `${name}.aux: ${d}`;
}

export function bibtexTool(options: BibtexToolOptions): Tool {
  return {
    name: 'bibtex',
    fingerprint: (ctx) => bibtexFingerprint(ctx, options),
    async run(ctx): Promise<ToolResult> {
      const job = ctx.jobname;
      const jobs = bibtexJobs(ctx, job).map((j) => j.name);
      const outputs = new Map<string, Uint8Array | null>();
      const unchanged: string[] = [];
      const diagnostics: Array<string | generation.ToolDiagnostic> = [];
      for (const name of jobs.length > 0 ? jobs : [job]) {
        const r = await runOne(ctx, name, options);
        for (const [p, b] of r.outputs) outputs.set(p, b);
        unchanged.push(...r.unchanged);
        diagnostics.push(...(name === job ? r.diagnostics : r.diagnostics.map((d) => namedFor(name, d))));
      }
      return { outputs, unchanged, diagnostics };
    },
  };
}
