/**
 * A side instance that reads one of the session's checkpoints and asks TeX about the names it
 * defines (names/work.ts drives it). It is a new instance of the session's engine over a
 * `ProbeFs`: the checkpoint's memory is copied into it (`store.copyInto`, which changes nothing in
 * the store), its streams re-established from the checkpoint's host state, and then it runs only
 * text the probe injects (`inject`, patch 0018), never a line of the document. The session's own
 * instance, its VFS and its checkpoints are never touched, and the side instance is thrown away
 * when the work is done (or a newer preamble wants it).
 *
 * Each round is TeX written to a file of the probe's (`\immediate\write15`); its last line closes
 * the file, and the close sets the engine's countdown to 1, so that the instance yields at its
 * next quiescent point: before it would read the next line of the document, which the probe's
 * file system refuses (`ProbeStopped`). A round's text goes in chunks of at most `CHUNK` bytes,
 * each ending with a yield of its own (a stream opened and closed), so that TeX never holds more
 * than one chunk's tokens at once.
 *
 * The names listed (round 0): pdfTeX and XeTeX, the string pool (names/pool.ts), found after three
 * probe names are injected; LuaTeX, `tex.hashtokens()` written by Lua.
 */
import type { EngineInstance, EngineKind } from '@texforge/protocol';
import type { HostCheckpoint } from '../host/engine-host.ts';
import type { PagedCheckpointStore } from '../checkpoint/store.ts';
import { POOL_PROBES, PoolSearch, poolStrings } from './pool.ts';
import type { PoolLayout } from './pool.ts';
import { ProbeFs, ProbeStopped } from './probe-fs.ts';

/** What a probe needs of the session's host (EngineHost provides it). */
export interface ProbeSource {
  readonly kind: EngineKind;
  readonly store: PagedCheckpointStore;
  sideInstance(fs: ProbeFs, events: object, print?: (line: string) => void): Promise<EngineInstance>;
}

/** Where the pool was last found, by engine: the next search tries it first (pool.ts). */
const layouts = new Map<EngineKind, PoolLayout>();

/** Bytes of TeX per inject (the engine takes at most 1 MiB). */
const CHUNK = 128 * 1024;
/** Quiescent points per run call: about 3 ms of pdfTeX. */
const SLICE = 4096;

const OUT = 'tfprobe.tfn';
const YIELD = 'tfprobe.tfy';
const LIST = 'tfprobe.tfl';

/**
 * The probe's macros, defined once per instance (they live in the side instance only):
 *   \tfsp, \tfbs   a space and a backslash, for names that have them (`\robby ` and `\\robby `)
 *   \tfQ{i}{name}  if `\name` is defined (and not \relax), write `i \meaning\name`
 *   \tfI{i}{name}  if `\name` is defined (and not \relax), write `i`
 *   \tfY           a yield: a stream opened and closed
 * `\meaning` is expanded in main control (`\expandafter\tfW\meaning\tfX`), never inside the
 * `\write`'s text, so that an `\outer` macro is not a "forbidden control sequence".
 */
const SETUP = [
  '\\batchmode\\newlinechar=-1\\relax\\escapechar=92\\relax',
  '\\def\\tfsp{ }{\\escapechar=-1 \\xdef\\tfbs{\\string\\\\}}',
  '\\def\\tfQ#1#2{\\ifcsname#2\\endcsname\\tfR{#1}{#2}\\fi}',
  '\\def\\tfR#1#2{\\expandafter\\let\\expandafter\\tfX\\csname#2\\endcsname\\ifx\\tfX\\relax\\else\\expandafter\\tfW\\meaning\\tfX\\tfEnd{#1}\\fi\\let\\tfX\\relax}',
  '\\def\\tfW#1\\tfEnd#2{\\immediate\\write15{#2 #1}}',
  '\\def\\tfI#1#2{\\ifcsname#2\\endcsname\\tfJ{#1}{#2}\\fi}',
  '\\def\\tfJ#1#2{\\expandafter\\let\\expandafter\\tfX\\csname#2\\endcsname\\ifx\\tfX\\relax\\else\\immediate\\write15{#1}\\fi\\let\\tfX\\relax}',
  `\\def\\tfY{\\immediate\\openout14=${YIELD}\\relax\\immediate\\closeout14\\relax}`,
].join('');

/** A name as the inject regime reads it inside `\csname…\endcsname`, or null if it cannot be written. */
export function csnameText(name: string): string | null {
  if (/^[A-Za-z0-9@*:_]+$/.test(name)) return name;
  let s = '';
  for (const c of name) {
    if (/[A-Za-z0-9@*:_./!?'"+=<>()[\]|,;-]/.test(c)) s += c;
    else if (c === ' ') s += '\\tfsp ';
    else if (c === '\\') s += '\\tfbs ';
    else return null;
  }
  return s;
}

/** A question for the engine: names to ask about, and whether their meanings are wanted. */
export interface Ask {
  name: string;
  meaning: boolean;
}

/** A round in progress: its chunks still to inject, and what it has written. */
interface Round {
  chunks: string[];
  /** The chunk injected and not yet seen through. */
  inFlight: boolean;
  /** The output file is closed: the round is over. */
  closed: boolean;
  out: string;
}

export class SideProbe {
  readonly #source: ProbeSource;
  readonly #fs: ProbeFs;
  #engine: EngineInstance | null = null;
  #yielded = false;
  #setup = false;
  #round: Round | null = null;
  #search: PoolSearch | null = null;
  /** The loaded checkpoint's memory that is not zeros (store.nonzeroRuns): what the pool search reads. */
  #runs: Array<[number, number]> = [];
  /** A checkpoint has been copied in: the memory is no longer all zeros. */
  #used = false;
  /** The checkpoint now in the instance, and whether it has run anything since. */
  loaded: number | null = null;
  /** Total time in the engine, ms (for the report). */
  engineMs = 0;
  /** A reason the instance stopped, when it did. */
  failure: string | null = null;
  /** What the instance printed on its terminal (for a failure's report; the probe runs in batch mode). */
  readonly terminal: string[] = [];

  /** The session's boot checkpoint: a new instance holds data only where it does (see `load`). */
  readonly #boot: HostCheckpoint | null;

  constructor(source: ProbeSource, boot: HostCheckpoint | null = null) {
    this.#source = source;
    this.#boot = boot;
    this.#fs = new ProbeFs();
    this.#fs.onClose = (path) => {
      if (path.endsWith(OUT) || path.endsWith(YIELD) || path.endsWith(LIST)) {
        this.#yielded = true;
        if (this.#engine) this.#engine.ctl.countdown = 1;
        if (path.endsWith(OUT) && this.#round) this.#round.closed = true;
      }
    };
  }

  get kind(): EngineKind {
    return this.#source.kind;
  }

  /** Make the instance (async: the engine's module is instantiated). */
  async open(): Promise<void> {
    if (this.#engine) return;
    this.#engine = await this.#source.sideInstance(this.#fs, {
      poll: () => 'continue',
      missing: () => 'give-up',
      system: () => -1,
      diagnostic: () => {},
      clockRead: () => {},
      page: () => {},
      pdfObject: () => {},
      destination: () => {},
    }, (line) => this.terminal.push(line));
  }

  /** Bring checkpoint `cp` into the instance: its memory, streams and control block. */
  load(cp: HostCheckpoint): void {
    const e = this.#need();
    const store = this.#source.store;
    // An instance that has not run holds its module's data and what its start-up wrote: pages the
    // boot checkpoint, made from such an instance, has too (it is the same module), so those are
    // the pages to make zeros first, and the rest are zeros already (and stay untouched).
    const fresh = this.loaded === null && !this.#used && this.#boot ? { dirty: store.nonzeroRuns(this.#boot.id) } : undefined;
    e.ensureMemory(store.copyBytes(cp.id));
    store.copyInto(cp.id, new Uint8Array(e.memory.buffer), fresh);
    this.#used = true;
    e.setHostState(cp.engine);
    e.ctl.event = 0;
    e.ctl.watch = 0;
    if (e.hasAuxHooks && e.setUsePrefixes) e.setUsePrefixes([]);
    this.#runs = store.nonzeroRuns(cp.id);
    this.loaded = cp.id;
    this.#setup = false;
    this.#round = null;
    this.failure = null;
  }

  dispose(): void {
    this.#engine?.dispose();
    this.#engine = null;
    this.loaded = null;
  }

  #need(): EngineInstance {
    if (!this.#engine) throw new Error('names probe: the side instance is not open');
    return this.#engine;
  }

  #inject(text: string): boolean {
    const e = this.#need();
    let r = e.inject!(text);
    if (r === 'not-paused' && e.ctl.clock === 0n) {
      // The boot checkpoint: taken before the first tf_run, main_control not yet entered. Its
      // first quiescent point is main_control's first big_switch, before a token is read.
      try {
        e.run(1);
      } catch (err) {
        this.failure = err instanceof Error ? err.message : String(err);
        return false;
      }
      r = e.inject!(text);
    }
    if (r !== 'ok') {
      this.failure = `inject: ${r}`;
      return false;
    }
    return true;
  }

  /**
   * Run until the next yield the probe asked for, or `deadline` (performance.now()). True when it
   * yielded; false when the time is up (call again) or it stopped (`failure`).
   */
  #run(deadline: number): boolean {
    const e = this.#need();
    const t0 = performance.now();
    try {
      while (!this.#yielded) {
        const s = e.run(SLICE);
        if (s === 'end') {
          this.failure = 'the instance ended';
          return false;
        }
        if (performance.now() >= deadline) break;
      }
    } catch (err) {
      this.failure = err instanceof ProbeStopped ? err.message : `the instance stopped: ${err instanceof Error ? err.message : String(err)}`;
      return false;
    } finally {
      this.engineMs += performance.now() - t0;
    }
    if (!this.#yielded) return false;
    this.#yielded = false;
    return true;
  }

  /**
   * Round 0 of pdfTeX and XeTeX: the pool's strings (every name in the hash among them). The
   * inject itself enters the probe names (no run); then the search for the pool, in steps
   * (`poolStep`).
   */
  startPool(): boolean {
    const e = this.#need();
    if (!this.#inject(POOL_PROBES.map((p) => `\\noexpand\\${p}`).join(''))) return false;
    this.#search = new PoolSearch(new Uint8Array(e.memory.buffer), this.kind === 'xetex' ? 2 : 1, layouts.get(this.kind), this.#runs);
    return true;
  }

  /** Search for the pool: its strings when found, 'more' when the time is up, null when it failed. */
  poolStep(deadline: number): string[] | 'more' | null {
    const s = this.#search;
    if (!s) return null;
    if (!s.step(deadline)) return 'more';
    this.#search = null;
    if (!s.result) {
      this.failure = 'the string pool was not found';
      return null;
    }
    layouts.set(this.kind, s.result.layout);
    return poolStrings(new Uint8Array(this.#need().memory.buffer), s.result.layout, s.result.count);
  }

  /** Round 0 of LuaTeX: start writing `tex.hashtokens()`; `listStep` runs it. */
  startList(): boolean {
    this.#yielded = false;
    this.#fs.forget(LIST);
    // No `#`, `%`, `\` or `~` in the Lua: the inject regime would read them as TeX. `\directlua`
    // is expandable: run inside get_x_token, which then reads on; the `\relax` after it is the
    // token it returns, so that main_control comes back to its quiescent point before the next line.
    return this.#inject(`\\directlua{local f = io.open("${LIST}", "w") for _, n in ipairs(tex.hashtokens()) do f:write(n, string.char(0)) end f:close()}\\relax `);
  }

  /** Run round 0 of LuaTeX: the names when done, 'more' when the time is up, null when it failed. */
  listStep(deadline: number): string[] | 'more' | null {
    if (!this.#run(deadline)) return this.failure ? null : 'more';
    const bytes = this.#fs.written(LIST);
    if (!bytes) {
      this.failure = 'Lua wrote no list of names';
      return null;
    }
    return new TextDecoder().decode(bytes).split('\0').filter((n) => n !== '');
  }

  /** Start a round asking about `asks` (index i answers asks[i]). */
  startRound(asks: readonly Ask[]): void {
    const parts: string[] = [];
    if (!this.#setup) parts.push(SETUP);
    parts.push(`\\immediate\\openout15=${OUT}\\relax`);
    asks.forEach((a, i) => {
      const t = csnameText(a.name);
      if (t !== null) parts.push(`\\tf${a.meaning ? 'Q' : 'I'}{${i}}{${t}}`);
    });
    parts.push('\\immediate\\closeout15\\relax');
    const chunks: string[] = [];
    let cur = '';
    for (const p of parts) {
      if (cur.length + p.length + 5 > CHUNK && cur !== '') {
        chunks.push(cur + '\\tfY ');
        cur = '';
      }
      cur += p;
    }
    if (cur !== '') chunks.push(cur);
    this.#fs.forget(OUT);
    this.#yielded = false;
    this.#round = { chunks, inFlight: false, closed: false, out: '' };
  }

  /**
   * Run the round: the answers (index → meaning, '' when only defined-ness was asked) when done,
   * 'more' when the time is up, null when it failed.
   */
  roundStep(deadline: number): Map<number, string> | 'more' | null {
    const r = this.#round;
    if (!r) return null;
    for (;;) {
      if (!r.inFlight) {
        const next = r.chunks.shift();
        if (next === undefined) break;
        if (!this.#inject(next)) return null;
        this.#setup = true;
        r.inFlight = true;
      }
      if (!this.#run(deadline)) return this.failure ? null : 'more';
      r.inFlight = false;
      if (r.closed) break;
      if (performance.now() >= deadline) return 'more';
    }
    if (!r.closed) {
      this.failure = 'the round did not finish';
      return null;
    }
    this.#round = null;
    return parseAnswers(this.#fs.written(OUT) ?? new Uint8Array(0));
  }
}

/** The answers in a round's output: `i meaning` lines (a line that does not start so continues the last). */
export function parseAnswers(bytes: Uint8Array): Map<number, string> {
  const text = new TextDecoder().decode(bytes);
  const out = new Map<number, string>();
  let last = -1;
  for (const line of text.split('\n')) {
    const m = /^(\d+)(?: |$)/.exec(line);
    if (m && Number(m[1]) > last) {
      last = Number(m[1]);
      out.set(last, line.slice(m[0].length));
    } else if (last >= 0 && line !== '') {
      out.set(last, out.get(last)! + '\n' + line);
    }
  }
  return out;
}
