/**
 * The names the engine has defined after the preamble, and what they mean (docs/03 "Defined
 * names", docs/09 §7): worked out in the background on a side instance (names/probe.ts) from the
 * session's preamble checkpoint, once for each preamble that typesets, and kept until the next.
 * The session steps it in slices when it has nothing urgent to do (session.ts), so that it never
 * stands between a keystroke and its page.
 *
 * A job, for one preamble checkpoint:
 *   1. (once per session) the boot checkpoint: the names the format defines, so that a name the
 *      preamble defined (the class, a package, the document) can be told from one LaTeX had;
 *   2. the preamble checkpoint: every name in the hash (round 0), which of them are defined and
 *      what the user-facing ones mean (round 1), and the meanings of the macros those lead to
 *      (a robust command's, an optional argument's, a document command's code: rounds 2 to 4).
 * The side instance is made for the job and dropped when it ends (compute, then free). A lookup
 * of a name the job did not keep the meaning of (an internal one) is a small job of its own.
 */
import type { CheckpointId, Definition, DefinedName, EngineKind } from '@texforge/protocol';
import type { HostCheckpoint } from '../host/engine-host.ts';
import { innerName, shapeOf, specOf, trimmed } from './meaning.ts';
import { SideProbe } from './probe.ts';
import type { Ask, ProbeSource } from './probe.ts';

/** User-facing names: letters (environments may end with `*`). */
const USER = /^[A-Za-z]+\*?$/;
/** Internal names: with `@`, or expl3's `_` and `:`; never expl3's private ones (`__`). */
const INTERNAL = /^[A-Za-z0-9@_:]+$/;

/** Split a list of names into user-facing and internal ones (each once), dropping the rest. */
export function classify(all: Iterable<string>): { user: string[]; internal: string[] } {
  const user = new Set<string>();
  const internal = new Set<string>();
  for (const n of all) {
    if (USER.test(n)) user.add(n);
    else if (INTERNAL.test(n) && /[@_:]/.test(n) && !n.includes('__') && /[A-Za-z]/.test(n)) internal.add(n);
  }
  return { user: [...user], internal: [...internal] };
}

/** What a job found. */
export interface NamesSnapshot {
  engine: EngineKind;
  /** The preamble checkpoint it was worked out from. */
  preamble: CheckpointId;
  names: DefinedName[];
  internal: string[];
  /** The meanings asked for: the user-facing names' and the inner macros'. */
  meanings: Map<string, string>;
  /** By user-facing name: format or preamble. */
  origins: Map<string, DefinedName['origin']>;
  stats: NamesStats;
}

export interface NamesStats {
  /** Wall time from the job's start to its end, slices and the gaps between them included. */
  wallMs: number;
  /** Time in the job's own slices. */
  busyMs: number;
  /** Time in the side instance's engine. */
  engineMs: number;
  /** Names listed (round 0), asked about (round 1), defined user-facing, defined internal. */
  listed: number;
  asked: number;
  user: number;
  internal: number;
  /** Rounds run on the preamble checkpoint. */
  rounds: number;
  /** Whether the format's names were worked out in this job (the boot checkpoint read). */
  boot: boolean;
}

/** The names the format defines (user-facing and internal), from the boot checkpoint. */
export type FormatNames = Set<string>;

const MACRO = /^(?:\\(?:long|protected|outer))* ?macro:/;

/** The list of defined names from the meanings of the user-facing names defined. */
export function buildNames(meanings: Map<string, string>, format: FormatNames | null): { names: DefinedName[]; origins: Map<string, DefinedName['origin']> } {
  const lookup = (n: string): string | undefined => meanings.get(n);
  const names: DefinedName[] = [];
  const origins = new Map<string, DefinedName['origin']>();
  const originOf = (n: string): DefinedName['origin'] => (format !== null && format.has(n) ? 'format' : 'preamble');
  const isEnv = (n: string): boolean => {
    const end = meanings.get('end' + n);
    return end !== undefined && MACRO.test(end) && meanings.has(n);
  };
  for (const [n, meaning] of meanings) {
    if (!USER.test(n)) continue;
    // `\endX` of an environment X: not offered on its own
    if (n.startsWith('end') && n.length > 3 && isEnv(n.slice(3))) continue;
    const env = isEnv(n);
    if (!env && n.endsWith('*')) continue;
    const s = shapeOf(n, meaning, lookup);
    const origin = originOf(n);
    origins.set(n, origin);
    names.push({ name: n, kind: env ? 'environment' : 'command', origin, how: s.how, ...(s.args ? { args: specOf(s.args) } : {}) });
  }
  return { names, origins };
}

/** A definition as the protocol carries it, from a name's meaning and those of its inner macros. */
export function definitionOf(name: string, meaning: string, origin: DefinedName['origin'], lookup: (name: string) => string | undefined): Definition {
  const s = shapeOf(name, meaning, lookup);
  return {
    name,
    how: s.how,
    origin,
    meaning: trimmed(meaning),
    ...(s.args ? { args: specOf(s.args) } : {}),
    ...(s.spec !== undefined ? { spec: s.spec } : {}),
    ...(s.inner ? { inner: { name: s.inner.name, meaning: trimmed(s.inner.meaning) } } : {}),
  };
}

/** The names `asks` lead to (innerName) that `known` does not hold yet. */
function innerAsks(names: Iterable<string>, known: Map<string, string>): Ask[] {
  const next: Ask[] = [];
  const seen = new Set<string>();
  for (const n of names) {
    const m = known.get(n);
    if (m === undefined) continue;
    const inner = innerName(n, m);
    if (inner !== null && !known.has(inner) && !seen.has(inner)) {
      seen.add(inner);
      next.push({ name: inner, meaning: true });
    }
  }
  return next;
}

/** Rounds after the first: at most this many levels of inner macros (`X` → `X␣` → `\X␣` is two). */
const MAX_DEPTH = 4;

type RoundPhase = { at: 'round'; boot: boolean; asks: Ask[]; depth: number };
type Phase =
  | { at: 'open' }
  | { at: 'load' }
  | { at: 'list'; boot: boolean }
  | { at: 'list-lua'; boot: boolean }
  | { at: 'ask'; all: string[]; boot: boolean }
  | RoundPhase
  | { at: 'answered'; round: RoundPhase; answers: Map<number, string> }
  | { at: 'done' };

/**
 * One job: the names after one preamble checkpoint. `step` runs it until a deadline and says
 * whether there is more; `result` is its outcome (null if it failed: `failure`).
 */
export class NamesJob {
  readonly preamble: HostCheckpoint;
  readonly #boot: HostCheckpoint | null;
  readonly #source: ProbeSource;
  #probe: SideProbe;
  #format: FormatNames | null;
  #phase: Phase = { at: 'open' };
  #opening: Promise<void> | null = null;
  readonly #meanings = new Map<string, string>();
  #internal: string[] = [];
  #listed = 0;
  #asked = 0;
  #rounds = 0;
  #engineMs = 0;
  readonly #t0 = performance.now();
  #busy = 0;
  result: NamesSnapshot | null = null;
  failure: string | null = null;
  /** Called after each piece of work with its name and time (measurements, tests). */
  trace: ((what: string, ms: number) => void) | null = null;
  /** The format's names, when this job worked them out (the caller keeps them for the next). */
  formatFound: FormatNames | null = null;

  constructor(source: ProbeSource, preamble: HostCheckpoint, boot: HostCheckpoint | null, format: FormatNames | null) {
    this.preamble = preamble;
    this.#boot = boot;
    this.#format = format;
    this.#source = source;
    this.#probe = new SideProbe(source, boot);
  }

  get done(): boolean {
    return this.#phase.at === 'done';
  }

  /** Drop the side instance (the job is over, or not wanted). */
  dispose(): void {
    this.#probe.dispose();
    if (this.#phase.at !== 'done') {
      this.#phase = { at: 'done' };
      this.failure ??= 'cancelled';
    }
  }

  /** Run until `deadline` (performance.now()); true while there is more to do. */
  async step(deadline: number): Promise<boolean> {
    const t0 = performance.now();
    try {
      return await this.#step(deadline);
    } catch (err) {
      this.#fail(err instanceof Error ? err.message : String(err));
      return false;
    } finally {
      this.#busy += performance.now() - t0;
    }
  }

  #fail(why: string): false {
    this.failure = why;
    this.#probe.dispose();
    this.#phase = { at: 'done' };
    return false;
  }

  async #step(deadline: number): Promise<boolean> {
    for (;;) {
      const p = this.#phase;
      const t0 = performance.now();
      switch (p.at) {
        case 'done':
          return false;
        case 'open': {
          this.#opening ??= this.#probe.open();
          await this.#opening;
          this.#opening = null;
          // disposed while the instance was being made
          if ((this.#phase.at as Phase['at']) === 'done') {
            this.#probe.dispose();
            return false;
          }
          this.#phase = { at: 'load' };
          break;
        }
        case 'load': {
          const boot = this.#format === null && this.#boot !== null;
          if (!this.#begin(boot ? this.#boot! : this.preamble, boot)) return false;
          break;
        }
        case 'list': {
          const all = this.#probe.poolStep(deadline);
          if (all === null) return this.#fail(this.#probe.failure ?? 'no names');
          if (all === 'more') break;
          this.#phase = { at: 'ask', all, boot: p.boot };
          break;
        }
        case 'list-lua': {
          const r = this.#probe.listStep(deadline);
          if (r === null) return this.#fail(this.#probe.failure ?? 'no names');
          if (r === 'more') break;
          this.#phase = { at: 'ask', all: r, boot: p.boot };
          break;
        }
        case 'ask':
          this.#listed = p.all.length;
          this.#ask(p.all, p.boot);
          break;
        case 'round': {
          const r = this.#probe.roundStep(deadline);
          if (r === null) return this.#fail(this.#probe.failure ?? 'a round failed');
          if (r === 'more') break;
          this.#phase = { at: 'answered', round: p, answers: r };
          break;
        }
        case 'answered':
          if (!this.#answered(p.round, p.answers)) return false;
          break;
      }
      this.trace?.(p.at, performance.now() - t0);
      if (performance.now() >= deadline) return (this.#phase.at as Phase['at']) !== 'done';
    }
  }

  #begin(cp: HostCheckpoint, boot: boolean): boolean {
    this.#probe.load(cp);
    if (this.#probe.kind === 'luatex') {
      if (!this.#probe.startList()) return this.#fail(this.#probe.failure ?? 'no names');
      this.#phase = { at: 'list-lua', boot };
    } else {
      if (!this.#probe.startPool()) return this.#fail(this.#probe.failure ?? 'no names');
      this.#phase = { at: 'list', boot };
    }
    return true;
  }

  /** Round 1: user-facing names with their meanings (at boot, only whether they are defined), internal ones defined or not. */
  #ask(all: string[], boot: boolean): void {
    const { user, internal } = classify(all);
    const asks: Ask[] = user.map((name) => ({ name, meaning: !boot }));
    for (const name of internal) asks.push({ name, meaning: false });
    if (!boot) this.#asked = asks.length;
    this.#probe.startRound(asks);
    this.#phase = { at: 'round', boot, asks, depth: 1 };
  }

  #answered(p: RoundPhase, answers: Map<number, string>): boolean {
    if (p.boot) {
      const format: FormatNames = new Set();
      for (const i of answers.keys()) format.add(p.asks[i]!.name);
      this.#format = this.formatFound = format;
      // A fresh instance for the preamble: one copy into untouched memory leaves its pages of
      // zeros out of resident memory, which a second copy into used memory would not.
      this.#engineMs += this.#probe.engineMs;
      this.#probe.dispose();
      this.#probe = new SideProbe(this.#source, this.#boot);
      this.#phase = { at: 'open' };
      return true;
    }
    this.#rounds = p.depth;
    for (const [i, m] of answers) {
      const a = p.asks[i]!;
      if (a.meaning) this.#meanings.set(a.name, m);
      else this.#internal.push(a.name);
    }
    const next = innerAsks(p.depth === 1 ? this.#meanings.keys() : p.asks.map((a) => a.name), this.#meanings);
    if (next.length > 0 && p.depth < MAX_DEPTH) {
      this.#probe.startRound(next);
      this.#phase = { at: 'round', boot: false, asks: next, depth: p.depth + 1 };
      return true;
    }
    this.#finish();
    return true;
  }

  #finish(): void {
    const meanings = this.#meanings;
    const { names, origins } = buildNames(meanings, this.#format);
    this.result = {
      engine: this.#probe.kind,
      preamble: this.preamble.id,
      names,
      internal: this.#internal,
      meanings,
      origins,
      stats: {
        wallMs: performance.now() - this.#t0,
        busyMs: this.#busy,
        engineMs: this.#engineMs + this.#probe.engineMs,
        listed: this.#listed,
        asked: this.#asked,
        user: names.length,
        internal: this.#internal.length,
        rounds: this.#rounds,
        boot: this.formatFound !== null,
      },
    };
    this.#probe.dispose();
    this.#phase = { at: 'done' };
  }
}

/**
 * A lookup of names whose meanings no job kept (internal ones, for hover): a side instance from
 * the preamble checkpoint, a round for the names, and rounds for what they lead to.
 */
export class LookupJob {
  readonly names: string[];
  readonly #probe: SideProbe;
  readonly #cp: HostCheckpoint;
  #asks: Ask[] = [];
  #depth = 0;
  #opening: Promise<void> | null = null;
  readonly meanings = new Map<string, string>();
  done = false;
  failure: string | null = null;

  constructor(source: ProbeSource, cp: HostCheckpoint, names: string[], boot: HostCheckpoint | null = null) {
    this.names = names;
    this.#cp = cp;
    this.#probe = new SideProbe(source, boot);
  }

  dispose(): void {
    this.#probe.dispose();
    this.done = true;
  }

  async step(deadline: number): Promise<boolean> {
    try {
      if (this.#depth === 0) {
        this.#opening ??= this.#probe.open();
        await this.#opening;
        if (this.done) {
          this.#probe.dispose();
          return false;
        }
        this.#probe.load(this.#cp);
        this.#asks = this.names.map((name) => ({ name, meaning: true }));
        this.#probe.startRound(this.#asks);
        this.#depth = 1;
      }
      for (;;) {
        const r = this.#probe.roundStep(deadline);
        if (r === null) throw new Error(this.#probe.failure ?? 'a round failed');
        if (r === 'more') return true;
        for (const [i, m] of r) this.meanings.set(this.#asks[i]!.name, m);
        const next = innerAsks(this.#asks.map((a) => a.name), this.meanings);
        if (next.length === 0 || this.#depth >= MAX_DEPTH) break;
        this.#asks = next;
        this.#depth++;
        this.#probe.startRound(next);
        if (performance.now() >= deadline) return true;
      }
    } catch (err) {
      this.failure = err instanceof Error ? err.message : String(err);
    }
    this.dispose();
    return false;
  }
}
