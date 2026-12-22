/**
 * The rerun loop (docs/05 §6): when a run reaches the end of the document, run the tools whose
 * inputs changed, compare what the run read from the generation with what it wrote, and either
 * report settled or promote a new generation and say where to roll back to.
 *
 * The comparison is the journal's own validity check: the candidate generation is the old one
 * with every overlay output and tool output replacing its file, and the first journal entry that
 * candidate invalidates is the rollback point. If there is none, nothing the run read differs and
 * the candidate is adopted at no cost (it differs only in files no run read). This also catches
 * a path that becomes generated and so stops resolving to the project folder.
 */
import { unreadableReason } from '../vfs/disk.ts';
import { normalize } from '../vfs/paths.ts';
import type { GenerationJudgement, Invalidation, WorldView } from '../vfs/vfs.ts';
import { Generation } from './generation.ts';
import type { Tool, ToolContext, ToolDiagnostic } from './tools.ts';
import { outputsOf, toolDiagnostic } from './tools.ts';

/**
 * What one tool said when it ran, replacing what it said before; empty diagnostics also when a
 * tool stopped applying to the document (its fingerprint became null), which clears it.
 */
export interface ToolReport {
  tool: string;
  diagnostics: ToolDiagnostic[];
}

/**
 * A tool's context that notes the files it read that are there and could not be read
 * (`WorldView.failure`: permissions, a cloud provider's file …), and the words for them: the tool
 * itself says only that it could not open the file (BibTeX: "I couldn't open database file").
 */
function noting(ctx: ToolContext): { ctx: ToolContext; said: () => ToolDiagnostic[] } {
  const failure = ctx.failure;
  if (!failure) return { ctx, said: () => [] };
  const unread = new Map<string, string>();
  const read = (path: string) => {
    const b = ctx.read(path);
    if (!b) {
      const code = failure(path);
      if (code !== null) unread.set(path.replace(/^\/p\//, ''), code);
    }
    return b;
  };
  return { ctx: { ...ctx, read }, said: () => [...unread].map(([p, code]) => ({ severity: 'error' as const, message: `${p} could not be read: ${unreadableReason(code)}` })) };
}

/** What the rerun loop needs of the VFS (`Vfs` implements it). */
export interface RerunHost {
  readonly generation: Generation;
  readonly editCount: number;
  readonly jobname: string;
  overlayOutputs(): Array<[string, Uint8Array | null]>;
  /** The outputs a candidate is made from, when some are held back (vfs.ts `candidateOutputs`). */
  candidateOutputs?(): Array<[string, Uint8Array | null]>;
  view(gen: Generation): WorldView;
  generationInvalidation(next: Generation, o?: GenerationJudgement): { journalIndex: number; cause: string; paths: string[] } | null;
  promote(next: Generation, o?: GenerationJudgement): Invalidation;
  /** A file the run wrote, as it is now (the transcript, for `ToolContext.log`). */
  overlayFile?(path: string): Uint8Array | null;
}

export interface RerunOptions {
  /** Run in this order between passes; a later tool sees an earlier one's outputs. */
  tools?: readonly Tool[];
  /** Passes without an intervening edit before giving up (docs/05 §6: five). */
  maxPasses?: number;
}

export type RerunDecision =
  | {
      kind: 'settled';
      /** Runs completed since the last edit, this one included. */
      pass: number;
      /** Tools that ran. */
      tools: string[];
      /** Present when the pass limit was reached: the generated files that still differ. */
      unconverged?: string[];
      diagnostics: string[];
      reports: ToolReport[];
      /** `.aux` files whose change was taken without a pass from where they are read (docs/05 §6). */
      injected?: string[];
    }
  | {
      kind: 'rerun';
      /** Roll back to the latest checkpoint at or before this journal index, and run again. */
      journalIndex: number;
      /** And at or before this clock: the first use of a name an injectable `.aux` change defines (docs/05 §6). */
      clock?: number;
      cause: string;
      /** The number of the pass about to run. */
      pass: number;
      /** The generated files whose change invalidated something. */
      changed: string[];
      tools: string[];
      diagnostics: string[];
      reports: ToolReport[];
      injected?: string[];
    };

/** What `RerunLoop.save` records (opaque). */
export interface RerunSave {
  readonly passes: number;
  readonly lastEdit: number;
  readonly fingerprints: ReadonlyMap<string, string>;
  /** Absent in sessions saved before it was kept (persist/): nothing is known to be a tool's then. */
  readonly made?: ReadonlyMap<string, Made>;
}

/** Which tool wrote a file of the generation, and the fingerprint of the inputs it ran on. */
export interface Made {
  readonly tool: string;
  readonly fp: string;
}

/**
 * Whether a file of the generation is a tool's output from the inputs the generation gives that
 * tool now (`RerunLoop.outputState`): a `.bbl` from an earlier run, kept when BibTeX's last run
 * could not find its `.bib` and its `.bbl` was not taken, is not.
 */
export interface OutputState {
  /** The tool that wrote it. */
  tool: string;
  /** Written by that tool's latest run, and the tool's inputs are as they were for that run. */
  current: boolean;
}

export class RerunLoop {
  /** Told the name of each tool just before it runs (the conductor's `Status.detail`). */
  onTool: ((name: string) => void) | null = null;
  /**
   * Given the generation in force and a candidate, how to compare them (docs/05 §6 "Injectable
   * lines"): null compares every path through the journal, as always.
   */
  judge: ((old: Generation, next: Generation) => GenerationJudgement | null) | null = null;
  readonly host: RerunHost;
  readonly tools: readonly Tool[];
  readonly maxPasses: number;
  #passes = 0;
  #lastEdit = -1;
  #fingerprints = new Map<string, string>();
  /** The generation's files a tool wrote, by engine path: which tool, from which inputs. */
  #made = new Map<string, Made>();

  constructor(host: RerunHost, options: RerunOptions = {}) {
    this.host = host;
    this.tools = options.tools ?? [];
    this.maxPasses = options.maxPasses ?? 5;
  }

  /** Runs completed since the last edit. */
  get passes(): number {
    return this.#passes;
  }

  /** The loop's own state, for `restore` when the pass it started is abandoned (docs/05 §6). */
  save(): RerunSave {
    return { passes: this.#passes, lastEdit: this.#lastEdit, fingerprints: new Map(this.#fingerprints), made: new Map(this.#made) };
  }

  restore(s: RerunSave): void {
    this.#passes = s.passes;
    this.#lastEdit = s.lastEdit;
    this.#fingerprints = new Map(s.fingerprints);
    this.#made = new Map(s.made ?? []);
  }

  /**
   * Whether `path` (an engine path, `/p/doc.bbl`) in the generation in force was written by a
   * tool's latest run on the inputs that tool has now: its fingerprint on the generation now is the
   * one it last ran on, and that run wrote the file. Null when no tool wrote it (a file of the
   * project, the engine's own output, or nothing). Reads what the fingerprint reads (the `.aux`
   * lines, the `.bib` files), as the rerun loop does at the end of a run.
   */
  outputState(path: string): OutputState | null {
    const made = this.#made.get(path);
    if (!made) return null;
    const tool = this.tools.find((t) => t.name === made.tool);
    if (!tool || !this.host.generation.has(path)) return { tool: made.tool, current: false };
    const host = this.host;
    const log = host.overlayFile?.(`/p/${host.jobname}.log`) ?? null;
    const fp = tool.fingerprint({ ...host.view(host.generation), jobname: host.jobname, log });
    return { tool: made.tool, current: fp !== null && fp === made.fp && fp === this.#fingerprints.get(made.tool) };
  }

  /** The number `finishRun` would give the run it decides (1 for the first run after an edit). */
  get nextPass(): number {
    return (this.host.editCount !== this.#lastEdit ? 0 : this.#passes) + 1;
  }

  /**
   * Call when a run has reached the end and `tf_finish()` has closed its files. Also call it again
   * after a change that invalidated nothing while the run was finished: a tool's inputs (a `.bib`)
   * may have changed although the engine read none of them.
   *
   * With `outputs`, the decision is made on those in place of the run's own: a generation predicted
   * before the run's end (the conductor's speculation, docs/05 §6), which the tools run on as on a
   * real one. The pass it asks for ends in this same comparison with what that pass wrote.
   */
  /**
   * Run tool `name` now on the generation with `outputs` (a prediction of what the run will have
   * written at its end: the conductor's early BibTeX, docs/05 §6), unless its fingerprint there is
   * the one it last ran on or it does not apply (null). Nothing is taken: the caller takes the
   * outputs into the generation and then calls `ranEarly`, so that the run's end does not run it
   * again on the same inputs.
   */
  async runEarly(name: string, outputs: Array<[string, Uint8Array | null]>): Promise<{ fp: string; outputs: Array<[string, Uint8Array | null]>; unchanged: string[]; report: ToolReport } | null> {
    const tool = this.tools.find((t) => t.name === name);
    if (!tool) return null;
    const host = this.host;
    // The transcript so far: it names the further aux files written yet (BibTeX's, tools/bibtex.ts).
    const log = host.overlayFile?.(`/p/${host.jobname}.log`) ?? null;
    const ctx: ToolContext = { ...host.view(host.generation.withChanges(outputs)), jobname: host.jobname, log };
    const fp = tool.fingerprint(ctx);
    if (fp === null || fp === this.#fingerprints.get(name)) return null;
    const n = noting(ctx);
    const result = await tool.run(n.ctx);
    const out = outputsOf(result).map(([p, b]) => [normalize(p), b] as [string, Uint8Array | null]);
    return { fp, outputs: out, unchanged: [...(result.unchanged ?? [])].map((p) => normalize(p)), report: { tool: name, diagnostics: [...n.said(), ...(result.diagnostics ?? []).map(toolDiagnostic)] } };
  }

  /** After `runEarly`'s outputs were taken: its inputs are the tool's last; `outputs` and `unchanged` its files. */
  ranEarly(name: string, fp: string, outputs: Iterable<readonly [string, Uint8Array | null]> = [], unchanged: Iterable<string> = []): void {
    this.#fingerprints.set(name, fp);
    noteMade(this.#made, name, fp, outputs, unchanged);
  }

  async finishRun(outputs?: Array<[string, Uint8Array | null]>): Promise<RerunDecision> {
    const host = this.host;
    if (host.editCount !== this.#lastEdit) {
      this.#passes = 0;
      this.#lastEdit = host.editCount;
    }
    this.#passes++;

    const runOutputs = outputs ?? host.candidateOutputs?.() ?? host.overlayOutputs();
    let next = host.generation.withChanges(runOutputs);
    const ran: string[] = [];
    const diagnostics: string[] = [];
    const reports: ToolReport[] = [];
    const fingerprints = new Map(this.#fingerprints);
    // A file the run itself wrote is no longer a tool's (a document that writes its own .bbl).
    const made = new Map(this.#made);
    for (const [p] of runOutputs) made.delete(normalize(p));
    const log = host.overlayFile?.(`/p/${host.jobname}.log`) ?? null;
    for (const tool of this.tools) {
      const ctx: ToolContext = { ...host.view(next), jobname: host.jobname, log };
      const fp = tool.fingerprint(ctx);
      if (fp === null) {
        if (fingerprints.delete(tool.name)) reports.push({ tool: tool.name, diagnostics: [] });
        continue;
      }
      if (fp === fingerprints.get(tool.name) && !tool.everyPass) continue;
      if (!tool.everyPass) this.onTool?.(tool.name);
      const n = noting(ctx);
      const result = await tool.run(n.ctx);
      fingerprints.set(tool.name, fp);
      const written = outputsOf(result).map(([p, b]) => [normalize(p), b] as const);
      next = next.withChanges(written);
      noteMade(made, tool.name, fp, written, result.unchanged);
      ran.push(tool.name);
      const said = [...n.said(), ...(result.diagnostics ?? []).map(toolDiagnostic)];
      reports.push({ tool: tool.name, diagnostics: said });
      for (const d of said) diagnostics.push(`${tool.name}: ${d.severity}: ${d.message}`);
    }

    const j = this.judge?.(host.generation, next) ?? undefined;
    let q = host.generationInvalidation(next, j);
    const pt = j?.point;
    if (pt) {
      const paths = [...new Set([...(q?.paths ?? []), ...pt.paths])].sort();
      q = !q || pt.journalIndex < q.journalIndex ? { journalIndex: pt.journalIndex, cause: pt.cause, paths } : { ...q, paths };
    }
    if (!q) {
      host.promote(next, j);
      this.#fingerprints = fingerprints;
      this.#made = made;
      const pass = this.#passes;
      this.#passes = 0;
      return { kind: 'settled', pass, tools: ran, diagnostics, reports, ...(j?.exclude?.size ? { injected: [...j.exclude] } : {}) };
    }
    if (this.#passes >= this.maxPasses) {
      // Give up as latexmk does: keep the generation the pages were typeset from.
      return { kind: 'settled', pass: this.#passes, tools: ran, unconverged: q.paths, diagnostics, reports };
    }
    const inv = host.promote(next, j);
    this.#fingerprints = fingerprints;
    this.#made = made;
    return {
      kind: 'rerun',
      journalIndex: inv?.journalIndex ?? q.journalIndex,
      ...(pt ? { clock: pt.clock } : {}),
      cause: inv?.cause ?? q.cause,
      pass: this.#passes + 1,
      changed: q.paths,
      tools: ran,
      diagnostics,
      reports,
      ...(j?.exclude?.size ? { injected: [...j.exclude] } : {}),
    };
  }
}

/** A tool's run on inputs `fp` wrote `outputs` (null: removed the file), and `unchanged` as they were. */
function noteMade(made: Map<string, Made>, tool: string, fp: string, outputs: Iterable<readonly [string, Uint8Array | null]>, unchanged: Iterable<string> = []): void {
  for (const [p, b] of outputs) {
    const path = normalize(p);
    if (b === null) made.delete(path);
    else made.set(path, { tool, fp });
  }
  for (const p of unchanged) made.set(normalize(p), { tool, fp });
}

export { Generation };
