/**
 * The session's defined names (docs/03 "Defined names"): when the session has settled and its
 * preamble checkpoint is new (the preamble changed, or the first run), a NamesJob works the names
 * out after a short wait, in slices the session runs only while it has nothing else to do; the
 * result goes to the client as a `names` message and is kept for `definition` requests. A name
 * the job kept no meaning for (an internal one) is looked up by a LookupJob when asked.
 *
 * Nothing here runs in the session's own instance: the jobs read its checkpoints into side
 * instances (names/probe.ts). With no preamble checkpoint (the preamble does not typeset), the
 * last list stays.
 */
import type { Definition, Names, SessionMessage } from '@texforge/protocol';
import type { Conductor } from '../conductor/conductor.ts';
import type { EngineHost, HostCheckpoint } from '../host/engine-host.ts';
import { LookupJob, NamesJob, definitionOf } from './work.ts';
import type { FormatNames, NamesSnapshot } from './work.ts';

/** How long after the session settles with a new preamble the job starts (ms). */
export const NAMES_WAIT_MS = 300;
/** The longest slice of names work between the session's other work (ms). */
export const NAMES_SLICE_MS = 8;

interface Asked {
  id: number;
  name: string;
  resolve?: (d: Definition | null) => void;
}

export class SessionNames {
  readonly #host: () => EngineHost | null;
  readonly #conductor: () => Conductor | null;
  readonly #emit: (m: SessionMessage) => void;
  readonly #now: () => number;
  /** The newest snapshot. */
  snapshot: NamesSnapshot | null = null;
  #message: Names | null = null;
  /** The preamble checkpoint the snapshot (or the job under way) is for. */
  #for: HostCheckpoint | null = null;
  #job: NamesJob | null = null;
  #lookup: { job: LookupJob; asked: Asked[] } | null = null;
  readonly #asked: Asked[] = [];
  /** By engine host: the names the format defines (the boot checkpoint, read once). */
  #format: { host: EngineHost; boot: HostCheckpoint; names: FormatNames } | null = null;
  /** When the next job may start (the session's clock). */
  notBefore = 0;
  /** The last job's outcome (tests, measurements). */
  lastFailure: string | null = null;
  readonly #waitMs: number;

  constructor(o: { host: () => EngineHost | null; conductor: () => Conductor | null; emit: (m: SessionMessage) => void; now: () => number; waitMs?: number }) {
    this.#host = o.host;
    this.#conductor = o.conductor;
    this.#emit = o.emit;
    this.#now = o.now;
    this.#waitMs = o.waitMs ?? NAMES_WAIT_MS;
  }

  /** The list as last sent (null before the first). */
  get message(): Names | null {
    return this.#message;
  }

  /** Is there work (a job, a lookup, or a request waiting for one)? */
  get pending(): boolean {
    return this.#job !== null || this.#lookup !== null || this.#asked.length > 0;
  }

  /** The session settled, or its run failed: a new preamble checkpoint starts a job after the wait. */
  settled(): void {
    const c = this.#conductor();
    const host = this.#host();
    if (!c || !host) return;
    const cp = c.checkpoints.find((x) => x.kind === 'preamble');
    if (!cp || cp === this.#for) return;
    this.#job?.dispose();
    const boot = c.checkpoints.find((x) => x.kind === 'boot') ?? null;
    const format = this.#format && this.#format.host === host && this.#format.boot === boot ? this.#format.names : null;
    this.#for = cp;
    this.#job = new NamesJob(host, cp, boot, format);
    this.notBefore = this.#now() + this.#waitMs;
  }

  /** A slice of work, until `deadline` (performance.now()). */
  async step(deadline: number): Promise<void> {
    const job = this.#job;
    if (job) {
      await job.step(deadline);
      if (this.#job !== job || !job.done) return;
      this.#job = null;
      this.lastFailure = job.failure;
      const host = this.#host();
      if (job.formatFound && host) {
        const boot = this.#conductor()?.checkpoints.find((x) => x.kind === 'boot') ?? null;
        if (boot) this.#format = { host, boot, names: job.formatFound };
      }
      if (job.result) {
        this.snapshot = job.result;
        this.#message = { type: 'names', engine: job.result.engine, names: job.result.names, internal: job.result.internal };
        this.#emit(this.#message);
      }
      return;
    }
    if (!this.#lookup && this.#asked.length > 0) this.#startLookup();
    const l = this.#lookup;
    if (!l) return;
    if (await l.job.step(deadline)) return;
    this.#lookup = null;
    const snap = this.snapshot;
    if (snap) for (const [n, m] of l.job.meanings) snap.meanings.set(n, m);
    for (const a of l.asked) this.#answer(a, this.#known(a.name));
  }

  /** What `name` means now, from what is kept: a Definition, null if it is not defined, undefined if it must be looked up. */
  #known(name: string): Definition | null | undefined {
    const snap = this.snapshot;
    if (!snap) return null;
    const meaning = snap.meanings.get(name);
    const origin = snap.origins.get(name) ?? (this.#format?.names.has(name) ? 'format' : 'preamble');
    if (meaning !== undefined) return definitionOf(name, meaning, origin, (n) => snap.meanings.get(n));
    return this.#internalSet().has(name) ? undefined : null;
  }

  #internal: { of: NamesSnapshot; set: Set<string> } | null = null;
  #internalSet(): Set<string> {
    const snap = this.snapshot!;
    if (this.#internal?.of !== snap) this.#internal = { of: snap, set: new Set(snap.internal) };
    return this.#internal.set;
  }

  /** A `definition` request: answered now when the meaning is kept, else after a lookup. */
  ask(id: number, name: string, resolve?: (d: Definition | null) => void): void {
    const a: Asked = { id, name, ...(resolve ? { resolve } : {}) };
    const known = this.#known(name);
    if (known !== undefined) return this.#answer(a, known);
    this.#asked.push(a);
  }

  #answer(a: Asked, d: Definition | null | undefined): void {
    if (a.resolve) a.resolve(d ?? null);
    else this.#emit({ type: 'definition', id: a.id, name: a.name, definition: d ?? null });
  }

  #startLookup(): void {
    const host = this.#host();
    const cp = this.#for;
    const asked = this.#asked.splice(0);
    if (!host || !cp || !this.snapshot) {
      for (const a of asked) this.#answer(a, null);
      return;
    }
    const names = [...new Set(asked.map((a) => a.name))];
    const boot = this.#conductor()?.checkpoints.find((x) => x.kind === 'boot') ?? null;
    this.#lookup = { job: new LookupJob(host, cp, names, boot), asked };
  }

  dispose(): void {
    this.#job?.dispose();
    this.#job = null;
    this.#lookup?.job.dispose();
    this.#lookup = null;
    for (const a of this.#asked.splice(0)) this.#answer(a, null);
  }
}
