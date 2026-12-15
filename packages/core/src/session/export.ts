/**
 * Export (docs/10 §7): a separate, complete build of the world as the client's buffers have it,
 * in its own engine instance in the ordinary mode (no preview mode: the PDF as TeX Live would
 * write it, compressed as the document asks), the whole rerun loop with the session's tools,
 * seeded with the session's generation. The PDF is written to the chosen place atomically (a
 * temporary file beside it, then renamed).
 *
 * The job runs in steps the session interleaves with its own (session.ts): one bounded slice per
 * step, and none while a keystroke's page is still to come, so the live session keeps answering
 * keystrokes. A rerun restores the job's boot checkpoint instead of booting again.
 */
import fs from 'node:fs';
import path from 'node:path';
import type { Diagnostic, FileChange } from '@texforge/protocol';
import type { Clock } from '../conductor/clock.ts';
import { diagnosticOf } from '../conductor/conductor.ts';
import type { Generation } from '../generation/generation.ts';
import type { ToolReport } from '../generation/rerun.ts';
import type { Tool } from '../generation/tools.ts';
import { EngineHost } from '../host/engine-host.ts';
import type { EngineFactory, HostCheckpoint } from '../host/engine-host.ts';
import type { FormatKind, TexTree } from '../host/tree.ts';
import type { DiskSource, WritableDisk } from '../vfs/disk.ts';
import type { OutsideAccess } from '../vfs/outside.ts';

export interface ExportSpec {
  to: string;
  project: DiskSource;
  main: string;
  now: number;
  tree: TexTree;
  format: FormatKind;
  /** The world: the buffers' changes over the project on disk. */
  changes: FileChange[];
  generation?: Generation;
  tools: Tool[];
  engine?: EngineFactory;
  engineDir?: string;
  clock?: Clock;
  /** The engine's cache tree /v (LuaLaTeX: the live session's, luatex-var.ts). */
  cache?: WritableDisk;
  /** Quiescent points per step (a few ms). Default 4096. */
  slice?: number;
  /** Files outside the project, as the live session reads them (vfs/outside.ts). */
  outside?: OutsideAccess;
}

export type ExportOutcome = { ok: true; path: string; passes: number; diagnostics: Diagnostic[] } | { ok: false; diagnostics: Diagnostic[] };

export class ExportJob {
  readonly spec: ExportSpec;
  host: EngineHost | null = null;
  passes = 0;
  outcome: ExportOutcome | null = null;
  #boot: HostCheckpoint | null = null;
  readonly #reports = new Map<string, Diagnostic[]>();

  constructor(spec: ExportSpec) {
    this.spec = spec;
  }

  get done(): boolean {
    return this.outcome !== null;
  }

  /** What the status line says. */
  get detail(): string {
    return this.host ? `export: pass ${Math.max(1, this.passes)}` : 'export: starting';
  }

  #fail(message: string, extra: Diagnostic[] = []): void {
    this.outcome = { ok: false, diagnostics: [...extra, { severity: 'error', kind: 'internal', message }] };
    this.dispose();
  }

  #diagnostics(): Diagnostic[] {
    const h = this.host;
    if (!h) return [];
    const v = (f: string) => h.vfs.versionOf(f);
    return [...h.diagnostics.map((d) => diagnosticOf(d, v)), ...[...this.#reports.values()].flat()];
  }

  #report(reports: readonly ToolReport[]): void {
    for (const r of reports) {
      if (r.diagnostics.length === 0) this.#reports.delete(r.tool);
      else this.#reports.set(r.tool, r.diagnostics.map((d) => ({ severity: d.severity, kind: 'tool' as const, message: `${r.tool}: ${d.message}`, ...(d.needs ? { needs: d.needs } : {}) })));
    }
  }

  /** One bounded piece of work. */
  async step(): Promise<void> {
    if (this.outcome) return;
    try {
      await this.#step();
    } catch (e) {
      this.#fail(`export failed: ${(e as Error).message}`);
    }
  }

  async #step(): Promise<void> {
    const s = this.spec;
    if (!this.host) {
      const h = new EngineHost({
        project: s.project,
        main: s.main,
        now: s.now,
        tree: s.tree,
        format: s.format,
        preview: false,
        generation: s.generation,
        tools: s.tools,
        engine: s.engine,
        engineDir: s.engineDir,
        clock: s.clock,
        ...(s.cache ? { cache: s.cache } : {}),
        ...(s.outside ? { outside: s.outside } : {}),
      });
      this.host = h;
      if (s.changes.length > 0) h.apply(s.changes);
      await h.boot();
      this.passes = 1;
      if (h.status === 'ready') this.#boot = h.take('boot');
      return;
    }
    const h = this.host;
    if (h.status === 'ready') {
      h.slice(s.slice ?? 4096);
      return;
    }
    if (h.status !== 'finished' || h.history >= 3) {
      const why = h.stopReason ?? (h.history >= 3 ? 'the document has errors that stop TeX' : `the export run ended: ${h.death?.why ?? h.status}`);
      this.#fail(`${why}: nothing was exported`, this.#diagnostics());
      return;
    }
    const d = await h.finishRun();
    this.#report(d.reports);
    if (d.kind === 'settled') {
      const pdf = h.vfs.overlayFile(h.pdfPath);
      if (!pdf || pdf.length === 0) {
        this.#fail('the export run wrote no PDF', this.#diagnostics());
        return;
      }
      const diagnostics = this.#diagnostics();
      if (d.unconverged) diagnostics.push({ severity: 'warning', kind: 'tool', message: `the generated files did not settle after ${d.pass} passes: ${d.unconverged.join(', ')}` });
      writeAtomically(s.to, pdf);
      this.outcome = { ok: true, path: s.to, passes: this.passes, diagnostics };
      this.dispose();
      return;
    }
    this.passes++;
    const b = this.#boot;
    if (b && b.journalIndex <= d.journalIndex) h.restore(b);
    else {
      this.#boot = null;
      await h.boot();
      if ((h.status as string) === 'ready') this.#boot = h.take('boot');
    }
  }

  dispose(): void {
    this.host?.dispose();
    this.host = null;
    this.#boot = null;
  }
}

/** Write `bytes` to `to` so that no reader ever sees part of it: a temporary file beside it, renamed. */
export function writeAtomically(to: string, bytes: Uint8Array): void {
  if (!path.isAbsolute(to)) throw new Error(`export: ${to} is not an absolute path`);
  const tmp = path.join(path.dirname(to), `.${path.basename(to)}.${process.pid}.${Date.now()}.tmp`);
  try {
    fs.writeFileSync(tmp, bytes);
    fs.renameSync(tmp, to);
  } catch (e) {
    fs.rmSync(tmp, { force: true });
    throw e;
  }
}
