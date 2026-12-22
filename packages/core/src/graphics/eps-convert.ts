/**
 * epstopdf's Ghostscript for a TeX session (docs/10 §6, docs/21): what texdist's built-in
 * repstopdf asks (`EpsConverter`), answered by the graphics worker, waited for on the session's
 * thread (the engine's `tf_system` is synchronous: `GraphicsRunner.runSync`), with the limit and
 * the reads of a PostScript preview: -dSAFER, reading only the project (through the run's view)
 * and TeX Live's folders, writing nothing but its output in the module's memory.
 *
 * One worker thread per process does every session's conversions, one at a time; results are kept
 * per process by the PostScript and options they came from (and the project files Ghostscript
 * read, checked again at use), so that the same figure is converted once, whichever run asks.
 *
 * Each session also keeps which output came from which EPS file (`staleBy`): epstopdf-base asks for
 * a conversion only when the PDF is older than the EPS, and every project and generated file has
 * the session's date (docs/05 §1), so the PDF in the generation would never be older. A change to
 * the EPS file takes its PDF out of the generation instead (held: it stays a generated path), and
 * the run asks again.
 */
import nodePath from 'node:path';
import type { EpsConversion, EpsConverter, GsPdfOptions, ToolWorld } from '@texforge/texdist';
import { hasGhostscript } from '../dvips/ghostscript.ts';
import type { SessionResources } from '../host/resources.ts';
import { xxh64Hex as contentHash } from '../vfs/hash.ts';
import type { EpsOutcome } from './protocol.ts';
import { GraphicsRunner } from './runner.ts';
import { GRAPHICS_LIMITS } from './session.ts';
import type { JobFiles } from './runner.ts';

/** A PostScript file's time limit in the graphics session. */
export const EPS_LIMIT_MS = GRAPHICS_LIMITS.postscript;

interface Kept {
  result: EpsConversion;
  /** Project files Ghostscript read, with their hashes then. */
  reads: Array<[string, string | null]>;
  bytes: number;
}

const runners = new Map<string, GraphicsRunner>();
const kept = new Map<string, Kept>();
let keptBytes = 0;
const KEPT_MAX = 64 << 20;

/** The process's runner for conversions with this Ghostscript. */
function runnerFor(resources: SessionResources): GraphicsRunner {
  const key = resources.ghostscriptDir ?? '';
  let r = runners.get(key);
  if (!r) {
    r = new GraphicsRunner({ resources, preload: 'postscript' });
    runners.set(key, r);
  }
  return r;
}

function keep(key: string, k: Kept): void {
  kept.delete(key);
  kept.set(key, k);
  keptBytes += k.bytes;
  for (const [old, v] of kept) {
    if (keptBytes <= KEPT_MAX || old === key) break;
    kept.delete(old);
    keptBytes -= v.bytes;
  }
}

/** Ghostscript conversions run so far in this process, and the last few's times, ms (for tests and timings). */
export const epsStats = { converted: 0, reused: 0, ms: [] as number[] };

/** Whether these resources have the Ghostscript epstopdf needs. */
export function epsAvailable(resources: SessionResources): boolean {
  return hasGhostscript(resources.ghostscriptDir);
}

export interface EpsConversionsOptions {
  resources: SessionResources;
  /** The project's folder (host path), or null for a project that is not on disk. */
  root: string | null;
  /** TeX Live's folders Ghostscript may read (`TexTree.texLiveDirs`). */
  dirs: readonly string[];
  limitMs?: number;
}

export class EpsConversions {
  readonly #o: EpsConversionsOptions;
  /** EPS file (engine path) → the outputs converted from it. */
  readonly #made = new Map<string, Set<string>>();

  constructor(o: EpsConversionsOptions) {
    this.#o = o;
  }

  /** What the shell-escape runner calls (texdist `EpsConverter`). */
  readonly converter: EpsConverter = {
    convert: (job, view) => this.#convert(job, view),
  };

  #convert(job: { input: string; output: string; ps: Uint8Array; options: GsPdfOptions }, view: ToolWorld): EpsConversion {
    let outs = this.#made.get(job.input);
    if (!outs) this.#made.set(job.input, (outs = new Set()));
    outs.add(job.output);
    const root = this.#o.root && nodePath.isAbsolute(this.#o.root) ? this.#o.root : null;
    const key = `${contentHash(job.ps)}\n${JSON.stringify(job.options)}\n${root ?? ''}`;
    const hashOf = (p: string) => {
      const b = view.read(p);
      return b ? contentHash(b) : null;
    };
    const k = kept.get(key);
    if (k && k.reads.every(([p, h]) => hashOf(p) === h)) {
      epsStats.reused++;
      kept.delete(key);
      kept.set(key, k);
      return k.result;
    }
    const files: JobFiles = {
      find: () => null,
      read: (p) => view.read(p),
      kind: (p) => view.kind(p),
      list: (p) => view.list(p),
    };
    const t0 = performance.now();
    const r = runnerFor(this.#o.resources).runSync<EpsOutcome>(
      { kind: 'eps', ps: job.ps, options: job.options, project: root ? { at: root } : null, dirs: [...this.#o.dirs] },
      files,
      this.#o.limitMs ?? EPS_LIMIT_MS,
    );
    let result: EpsConversion;
    // the whole wait, a thread's start included
    epsStats.ms.push(performance.now() - t0);
    if (epsStats.ms.length > 32) epsStats.ms.shift();
    if (r.ok) {
      epsStats.converted++;
      result = { code: r.out.code, pdf: r.out.pdf, log: r.out.log, reads: r.out.read };
    } else if (r.timedOut) {
      epsStats.converted++;
      const s = (r.ms / 1000).toFixed(1);
      result = { code: -1, pdf: null, log: '', reads: [], error: `Ghostscript was stopped after ${s} s: the drawing did not finish (an endless loop?)` };
    } else {
      // the thread could not start, or stopped: not kept, asked again next time
      return { code: -1, pdf: null, log: '', reads: [], error: `Ghostscript could not run: ${r.error}` };
    }
    keep(key, { result, reads: result.reads.map((p) => [p, hashOf(p)]), bytes: (result.pdf?.length ?? 0) + result.log.length + 256 });
    return result;
  }

  /**
   * The converted outputs (engine paths) that changes to these project files (FileIds) make stale:
   * those converted from them, and epstopdf-base's default name for a changed `.eps`
   * (`<name>-eps-converted-to.pdf`) when `has` says the generation or the project holds it.
   */
  staleBy(files: readonly string[], has: (path: string) => boolean): string[] {
    const out = new Set<string>();
    for (const f of files) {
      const p = `/p/${f}`;
      for (const o of this.#made.get(p) ?? []) out.add(o);
      const m = /^(.*)\.(eps)$/i.exec(p);
      if (m) {
        const d = `${m[1]}-${m[2]}-converted-to.pdf`;
        if (has(d)) out.add(d);
      }
    }
    return [...out];
  }
}
