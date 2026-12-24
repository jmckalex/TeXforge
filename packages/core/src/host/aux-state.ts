/**
 * The session's side of patches 0018 (inject) and 0019 (uses) for one engine host (docs/05 §6
 * "Injectable lines"; docs/04 §2.5, §2.6). It keeps, for the timeline in force:
 *
 *   uses     the names with the prefixes `r@` and `b@` that the run made with `\csname` and
 *            `\ifcsname`, with the clock of each, taken at every yield; complete for clocks below
 *            `complete` (records lost to an overflow make it finite);
 *   offset   the engine's clock minus the session's: an injected stretch passes quiescent points
 *            that a clean run does not have, and every clock the session uses (journal, pages,
 *            checkpoints, these records) is a clean run's;
 *   track    where the run is with respect to reading the generation's `.aux` files at
 *            `\begin{document}` (the window): which it read, from which generation (`read`, the
 *            journal's offsets are its), and what the engine's memory reflects (`basis`: `read`
 *            brought up to date by injections); whether it has read the line with `\end{document}`
 *            (after it, natbib's `\bibcite` is no longer the one the `.aux` was read with); and
 *            what the probe found just after the window.
 *
 * A checkpoint keeps its track; restoring it under a generation whose `.aux` differs injects the
 * difference (EngineHost.restore) or, when that is not possible, the checkpoint is not used.
 */
import type { EngineInstance } from '@texforge/protocol';
import type { Generation } from '../generation/generation.ts';
import type { AuxChange, Probe } from '../generation/aux-lines.ts';
import { classify, diffAux, injectableWith, injectionText, linesOf, OWN_PREFIX, probeResult, probeText, SENTINEL } from '../generation/aux-lines.ts';
import type { GenerationJudgement, Vfs } from '../vfs/vfs.ts';

export interface NameUse {
  readonly clock: number;
  readonly name: string;
}

export interface AuxTrack {
  /** Journal index and clock of the first read of a generated `.aux` file, or null. */
  readonly first: number | null;
  readonly firstClock: number;
  /** Handles on generated `.aux` files not yet read to their end. */
  readonly open: readonly number[];
  /** Every one has been read to its end (at this clock). */
  readonly closed: boolean;
  readonly closedClock: number;
  /** A generated `.aux` file was read again after the window. */
  readonly reread: boolean;
  /** The line with `\end{document}` has been read. */
  readonly ended: boolean;
  /** The generated `.aux` files read (engine paths). */
  readonly paths: readonly string[];
  readonly read: Generation | null;
  readonly basis: Generation | null;
  /** The probe's findings, 'due' when it is still to run, null before the window has closed. */
  readonly probe: Probe | 'due' | null;
  /**
   * Quiescent points the reading of the `.aux` spent on a line, by the command it begins with
   * (lineCommand), measured from the journal's clocks; -1 when lines with it cost different amounts.
   */
  readonly costs: Readonly<Record<string, number>>;
  /** For each `.aux` handle being read: the command of the line last read and the clock it was read at. */
  readonly last: Readonly<Record<number, readonly [string, number]>>;
  /** Journal line entries of the reading, by path (one a line, checked against `read`). */
  readonly entries: Readonly<Record<string, number>>;
  /**
   * What injections in this timeline have added to the journal's length as a clean run's would be
   * (the `order` of a diagnostic is a journal position): one entry for each `.aux` line added.
   */
  readonly entryShift: number;
  /** Likewise for the clock: what injections in this timeline have moved it by (clockShift). */
  readonly clockShift: number;
  /** Journal entries looked at. */
  readonly scanned: number;
}

export const AUX_TRACK0: AuxTrack = {
  first: null,
  firstClock: -1,
  open: [],
  closed: false,
  closedClock: -1,
  reread: false,
  ended: false,
  paths: [],
  read: null,
  basis: null,
  probe: null,
  costs: {},
  last: {},
  entries: {},
  entryShift: 0,
  clockShift: 0,
  scanned: 0,
};

/** The lines TeX reads from a file: one for each line end, and one more for text after the last. */
function texLines(b: Uint8Array | undefined): number {
  if (!b || b.length === 0) return 0;
  let n = 0;
  for (const c of b) if (c === 10) n++;
  return b[b.length - 1] === 10 ? n : n + 1;
}

/** The command a `.aux` line begins with ('' for none): the key of AuxTrack.costs. */
export function lineCommand(line: string): string {
  const m = /^\\([A-Za-z@]+|.)/.exec(line);
  return m ? `\\${m[1]}` : '';
}

/**
 * What reading `next`'s `.aux` files costs beyond reading `old`'s, in quiescent points: by the
 * lines each command begins, at the costs measured; a reason when a cost needed is not known.
 */
export function clockShift(t: AuxTrack, old: Generation, next: Generation, backwards = false): { clock: number; entries: number } | string {
  const n = new Map<string, number>();
  let entries = 0;
  for (const p of t.paths) {
    const k = texLines(next.get(p)?.bytes) - texLines(old.get(p)?.bytes);
    if (k !== 0 && t.entries[p] !== texLines(t.read?.get(p)?.bytes)) return 'the reading of the .aux was not one journal entry a line';
    entries += k;
    for (const l of linesOf(old.get(p)?.bytes ?? new Uint8Array(0))) n.set(lineCommand(l), (n.get(lineCommand(l)) ?? 0) - 1);
    for (const l of linesOf(next.get(p)?.bytes ?? new Uint8Array(0))) n.set(lineCommand(l), (n.get(lineCommand(l)) ?? 0) + 1);
  }
  let shift = 0;
  for (const [cmd, k] of n) {
    if (k === 0) continue;
    const c = t.costs[cmd];
    if (c === undefined) return `the cost of a ${cmd || 'blank'} line is not known`;
    if (c < 0) return `${cmd || 'blank'} lines cost different amounts`;
    shift += k * c;
  }
  return shift < 0 && !backwards ? 'the .aux would be read in fewer points' : { clock: shift, entries };
}

export interface AuxSave {
  readonly track: AuxTrack;
  readonly uses: NameUse[];
  readonly complete: number;
  readonly offset: number;
}

/** What restoring a checkpoint needs: nothing, an injection, or it cannot be brought up to date. */
/** shift: what the reading of the new `.aux` costs beyond the old one's (clockShift). */
export type AuxNeed = { kind: 'none' } | { kind: 'inject'; change: AuxChange; text: string; shift: { clock: number; entries: number } } | { kind: 'no'; why: string };

/** The most bytes `Engine.inject` takes (engine-wasm INJECT_MAX_BYTES). */
const INJECT_MAX = 1 << 20;

const sameAux = (a: Generation | null, b: Generation, paths: readonly string[]) => a !== null && paths.every((p) => a.get(p) === b.get(p) || (a.get(p) !== undefined && b.get(p) !== undefined && same(a.get(p)!.bytes, b.get(p)!.bytes)));

function same(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

const isAux = (p: string) => p.startsWith('/p/') && p.endsWith('.aux');
const isGenAuxKey = (k: string) => k.startsWith('gen:/p/') && k.endsWith('.aux');
const END_DOC = /^[^%]*\\end\s*\{document\}/;
const latin1 = new TextDecoder('latin1');

export class AuxState {
  /** The engine has the hooks and the session uses them (ConductorOptions.auxInject). */
  enabled = false;
  luatex = false;
  track: AuxTrack = AUX_TRACK0;
  uses: NameUse[] = [];
  complete = Infinity;
  offset = 0;
  #probing = false;
  /**
   * `judged`: decisions that spared the reading of the `.aux` (judge with `exclude`), with or
   * without an injection after them. From the first of either, a `.log`'s peak figures are no
   * longer a clean run's (the oracle's withoutPeaks).
   */
  readonly counts = { injections: 0, injectedLines: 0, injectedPoints: 0, judged: 0, probes: 0, overflows: 0, refused: 0, why: {} as Record<string, number> };

  #refuse(why: string): void {
    this.counts.refused++;
    const k = why.replace(/\{.*$/, '').slice(0, 40);
    this.counts.why[k] = (this.counts.why[k] ?? 0) + 1;
  }

  reset(): void {
    this.track = AUX_TRACK0;
    this.uses = [];
    this.complete = Infinity;
    this.offset = 0;
    this.#probing = false;
  }

  save(): AuxSave {
    return { track: this.track, uses: this.uses.slice(), complete: this.complete, offset: this.offset };
  }

  restore(s: AuxSave): void {
    this.track = s.track;
    this.uses = s.uses.slice();
    this.complete = s.complete;
    this.offset = s.offset;
    this.#probing = false;
  }

  /** A checkpoint at `clock` was restored, its track `t`; the engine's own clock is `engineClock`. */
  restored(t: AuxTrack, clock: number, engineClock: number): void {
    this.track = t;
    this.offset = engineClock - clock;
    this.#probing = false;
    let n = this.uses.length;
    while (n > 0 && this.uses[n - 1]!.clock >= clock) n--;
    this.uses.length = n;
    if (clock <= this.complete) this.complete = Infinity;
  }

  /** Before `run`: the probe, if the window has closed and it has not run. */
  beforeRun(e: EngineInstance): void {
    if (!this.enabled || this.track.probe !== 'due' || this.#probing) return;
    if (e.inject?.(probeText()) === 'ok') {
      this.#probing = true;
      this.counts.probes++;
    }
  }

  /**
   * After `run`: take the records. Names the session made (the probe's, an injection's sentinel)
   * are not uses; `skipTo` drops every record up to and including the sentinel (an injected
   * stretch's own), and the sentinel's engine clock is returned.
   */
  take(e: EngineInstance, skipTo = false): number | null {
    if (!this.enabled || !e.takeUses) return null;
    const r = e.takeUses();
    let sentinel: number | null = null;
    let skipping = skipTo;
    const own: string[] = [];
    let last = -1;
    for (const u of r.uses) {
      if (skipping) {
        if (u.name === SENTINEL) {
          sentinel = u.clock;
          skipping = false;
        }
        continue;
      }
      if (u.name.startsWith(OWN_PREFIX)) {
        own.push(u.name);
        continue;
      }
      const clock = u.clock - this.offset;
      last = clock;
      this.uses.push({ clock, name: u.name });
    }
    if (this.#probing) {
      this.#probing = false;
      const p = probeResult(own);
      if (p) this.track = { ...this.track, probe: p };
    }
    if (r.overflowed) {
      // The records kept are those before the first lost one, which was made in this slice, at the
      // clock of the last kept or later.
      this.counts.overflows++;
      const at = last >= 0 ? last : (this.uses.at(-1)?.clock ?? 0);
      this.complete = Math.min(this.complete, at);
    }
    return sentinel;
  }

  /** After a slice: what the new journal entries say of the window and of `\end{document}`. */
  scan(vfs: Vfs, clock: number): void {
    if (!this.enabled) return;
    const entries = vfs.journal.entries;
    let t = this.track;
    if (t.scanned >= entries.length) return;
    let { first, firstClock, closed, closedClock, reread, ended } = t;
    let open = t.open;
    let paths = t.paths;
    let read = t.read;
    let basis = t.basis;
    let probe = t.probe;
    let costs = t.costs;
    let lineEntries = t.entries;
    let last = t.last;
    const sample = (h: number, clock: number, cmd: string | null) => {
      const l = last[h];
      if (l === undefined && cmd === null) return;
      if (costs === t.costs) costs = { ...costs };
      if (last === t.last) last = { ...last };
      if (l) {
        const c = clock - l[1];
        const was = (costs as Record<string, number>)[l[0]];
        (costs as Record<string, number>)[l[0]] = was === undefined || was === c ? c : -1;
      }
      if (cmd === null) delete (last as Record<number, readonly [string, number]>)[h];
      else (last as Record<number, readonly [string, number]>)[h] = [cmd, clock];
    };
    for (let i = t.scanned; i < entries.length; i++) {
      const e = entries[i]!;
      if (e.kind === 'open' && e.handle >= 0 && e.answer.layer === 'gen' && isGenAuxKey(e.answer.key)) {
        if (closed) reread = true;
        else {
          if (first === null) {
            first = i;
            firstClock = e.clock;
          }
          open = [...open, e.handle];
          const p = e.answer.key.slice(4);
          if (!paths.includes(p)) paths = [...paths, p];
        }
      } else if ((e.kind === 'line' || e.kind === 'whole') && isGenAuxKey(e.file)) {
        if (closed || e.kind === 'whole') reread = true;
        else if (e.kind === 'line' && open.includes(e.handle)) {
          const b = vfs.generation.get(e.file.slice(4))?.bytes;
          const text = b ? latin1.decode(b.subarray(e.s, Math.min(b.length, e.s + 80))).split('\n')[0]! : '';
          sample(e.handle, e.clock, lineCommand(text));
          const p = e.file.slice(4);
          if (lineEntries === t.entries) lineEntries = { ...lineEntries };
          (lineEntries as Record<string, number>)[p] = (lineEntries[p] ?? 0) + 1;
        }
      } else if (e.kind === 'eof' && isGenAuxKey(e.file)) {
        if (closed) reread = true;
        else if (open.includes(e.handle)) {
          sample(e.handle, e.clock, null);
          open = open.filter((h) => h !== e.handle);
          if (open.length === 0) {
            closed = true;
            closedClock = e.clock;
            read = basis = vfs.generation;
            probe = 'due';
          }
        }
      } else if (e.kind === 'line' && !ended && e.file.startsWith('proj:/p/') && e.scan.kind === 'line') {
        const c = vfs.project.file(e.file.slice(8));
        if (c && END_DOC.test(latin1.decode(c.bytes.subarray(e.s, e.scan.t)))) ended = true;
      }
    }
    void clock;
    this.track = { first, firstClock, open, closed, closedClock, reread, ended, paths, read, basis, probe, costs, last, entries: lineEntries, entryShift: t.entryShift, clockShift: t.clockShift, scanned: entries.length };
  }

  /** What restoring a checkpoint with track `t` needs under generation `gen`. */
  /**
   * Whether a checkpoint with track `t` is a clean run's under `gen` (a derived session may start
   * from it, core picture/fork.ts): its memory needs no injection, none was made in its timeline
   * before it, and its journal's reads of the `.aux` are of the files in `gen`.
   */
  clean(t: AuxTrack, gen: Generation): boolean {
    if (!this.enabled || t.first === null) return true;
    if (t.entryShift !== 0 || t.clockShift !== 0) return false;
    return this.need(t, gen).kind === 'none' && sameAux(t.read, gen, t.paths);
  }

  need(t: AuxTrack, gen: Generation): AuxNeed {
    if (!this.enabled || t.first === null) return { kind: 'none' };
    if (!t.closed) return sameAux(t.read, gen, t.paths) ? { kind: 'none' } : { kind: 'no', why: 'inside the reading of the .aux' };
    if (sameAux(t.basis, gen, t.paths)) return { kind: 'none' };
    if (t.reread) return { kind: 'no', why: 'the .aux was read again' };
    if (t.ended) return { kind: 'no', why: 'after \\end{document}' };
    const probe = t.probe;
    if (!probe || probe === 'due') return { kind: 'no', why: 'not probed' };
    const basis = t.basis!;
    const d = diffAux(t.paths, (p) => basis.get(p)?.bytes, (p) => gen.get(p)?.bytes);
    if (!d.ok) return { kind: 'no', why: d.why };
    if (!injectableWith(d, probe, this.luatex)) return { kind: 'no', why: 'inert commands or active characters' };
    const text = injectionText(d);
    if (text.length > INJECT_MAX) return { kind: 'no', why: 'too long' };
    const shift = clockShift(t, basis, gen);
    if (typeof shift === 'string') return { kind: 'no', why: shift };
    return { kind: 'inject', change: d, text, shift };
  }

  /**
   * The rerun loop's comparison of the generation in force `old` with a candidate `next` (docs/05
   * §6 "Injectable lines"), or null to compare everything through the journal.
   */
  judge(old: Generation, next: Generation, vfs: Vfs): GenerationJudgement | null {
    if (!this.enabled) return null;
    const t = this.track;
    if (t.first === null) return null;
    const changed = t.paths.filter((p) => old.get(p) !== next.get(p));
    if (changed.length === 0) return null;
    // The journal's reads were made from `read`: its offsets are that file's.
    const read = t.read;
    const base = read && t.paths.some((p) => read.get(p) !== old.get(p)) ? old.withChanges(t.paths.map((p) => [p, read.get(p)?.bytes ?? null] as const)) : undefined;
    // After an injection in this timeline the engine's memory (and the shifts of its clock and of
    // what it stamped) is `basis`'s, not `read`'s: a change the session cannot inject goes back to
    // the reading itself, even when `next` is what was read (a label taken, then removed).
    const injected = t.closed && t.first !== null && !sameAux(read, t.basis ?? old, t.paths);
    const fallback: GenerationJudgement = {
      ...(base ? { old: base } : {}),
      ...(injected ? { point: { journalIndex: t.first!, clock: t.firstClock, cause: 'the .aux read was brought up to date by injection', paths: changed } } : {}),
    };
    if (!t.closed || t.reread) return fallback;
    const probe = t.probe;
    if (!probe || probe === 'due') return fallback;
    const d = diffAux(t.paths, (p) => old.get(p)?.bytes, (p) => next.get(p)?.bytes);
    if (!d.ok || !injectableWith(d, probe, this.luatex)) {
      this.#refuse(d.ok ? 'probe' : d.why);
      return fallback;
    }
    const exclude = new Set(changed);
    const u = this.firstUse(d.names);
    if (u === null) {
      if (this.complete !== Infinity) return fallback;
      // The finished run read the old lines: its clock and what it stamped after the reading move.
      const shift = t.basis ? clockShift(t, t.basis, next, true) : 'no basis';
      if (typeof shift === 'string') {
        this.#refuse(shift);
        return fallback;
      }
      this.counts.judged++;
      return { ...fallback, exclude, point: null, shift };
    }
    if (u.clock >= this.complete) return fallback;
    this.counts.judged++;
    return { ...fallback, exclude, point: { journalIndex: vfs.indexAtClock(u.clock), clock: u.clock, cause: `use of ${u.name} at clock ${u.clock}`, paths: changed } };
  }

  /**
   * The first use of one of `names` (or of a longer name one begins), leaving out the records the
   * reading of the `.aux` itself makes (its `\@newl@bel` looks each name up and defines it).
   */
  firstUse(names: readonly string[], from = -Infinity): NameUse | null {
    if (names.length === 0) return null;
    const set = new Set(names);
    const min = Math.min(...names.map((n) => n.length));
    const t = this.track;
    for (const u of this.uses) {
      if (u.clock < from) continue;
      if (t.first !== null && u.clock >= t.firstClock && (!t.closed || u.clock <= t.closedClock)) continue;
      for (let n = u.name.length; n >= min; n--) if (set.has(n === u.name.length ? u.name : u.name.slice(0, n))) return u;
    }
    return null;
  }
}

/** A line the run has written that differs from the generation's, for the page being edited (docs/05 §6). */
/** A line to take into the generation; a new name goes after the line of `after`, or before `before`, if given. */
export interface AuxLine {
  path: string;
  name: string;
  line: string;
  after?: string;
  before?: string;
}

export interface AuxCandidate extends AuxLine {
  /** The first use of its name (outside the reading of the .aux). */
  use: NameUse;
}

/** The generation's label lines by name: the file, the line, and how many there are. */
type LabelIndex = Map<string, { path: string; line: string; count: number }>;
const indexCache = new WeakMap<Generation, { paths: string; index: LabelIndex }>();

function labelIndex(gen: Generation, paths: readonly string[]): LabelIndex {
  const key = paths.join('\n');
  const c = indexCache.get(gen);
  if (c && c.paths === key) return c.index;
  const index: LabelIndex = new Map();
  for (const p of paths) {
    const b = gen.get(p)?.bytes;
    if (!b) continue;
    for (const l of linesOf(b)) {
      const x = classify(l);
      if (x.kind !== 'label') continue;
      const e = index.get(x.name);
      if (e) e.count++;
      else index.set(x.name, { path: p, line: l, count: 1 });
    }
  }
  indexCache.set(gen, { paths: key, index });
  return index;
}

/**
 * The generation with `lines` taken into it (each replacing its name's line in its file, or added
 * at the file's end), or null if one cannot be (its name is in another file, or more than once).
 */
export function withLines(gen: Generation, paths: readonly string[], lines: ReadonlyArray<AuxLine>): Generation | null {
  const index = labelIndex(gen, paths);
  const files = new Map<string, string[]>();
  for (const c of lines) {
    const old = index.get(c.name);
    if (old && (old.count > 1 || old.path !== c.path)) return null;
    let ls = files.get(c.path);
    if (!ls) {
      const b = gen.get(c.path)?.bytes;
      if (!b) return null;
      files.set(c.path, (ls = linesOf(b)));
    }
    if (old) {
      const i = ls.indexOf(old.line);
      if (i < 0) return null;
      ls[i] = c.line;
    } else {
      const a = c.after ? index.get(c.after) : undefined;
      const b = c.before ? index.get(c.before) : undefined;
      const ia = a && a.path === c.path ? ls.indexOf(a.line) : -1;
      const ib = b && b.path === c.path ? ls.indexOf(b.line) : -1;
      if (ia >= 0) ls.splice(ia + 1, 0, c.line);
      else if (ib >= 0) ls.splice(ib, 0, c.line);
      else ls.push(c.line);
    }
  }
  const enc = (t: string) => Uint8Array.from(t, (ch) => ch.charCodeAt(0) & 0xff);
  return gen.withChanges([...files].map(([p, ls]) => [p, enc(ls.map((l) => l + '\n').join(''))] as const));
}

/**
 * Label lines in what the run has written so far (the overlay's `.aux` files, from byte `seen` of
 * each on) that the generation does not have as they are, with the first use of their names; and
 * how far each file was looked at.
 */
export function writtenCandidates(
  aux: AuxState,
  gen: Generation,
  written: (path: string) => Uint8Array | null,
  seen: ReadonlyMap<string, number>,
  extra: ReadonlyArray<AuxLine> = [],
): { candidates: AuxCandidate[]; seen: Map<string, number> } {
  const t = aux.track;
  const out: AuxCandidate[] = [];
  const next = new Map(seen);
  if (!t.closed || t.reread) return { candidates: out, seen: next };
  const index = labelIndex(gen, t.paths);
  const found: AuxLine[] = [];
  const names = new Map<string, number>();
  for (const p of t.paths) {
    const b = written(p);
    if (!b) continue;
    let from = seen.get(p) ?? 0;
    if (from > b.length) from = 0;
    let end = b.length;
    while (end > from && b[end - 1] !== 10) end--;
    next.set(p, end);
    for (const l of linesOf(b.subarray(from, end))) {
      const x = classify(l);
      if (x.kind !== 'label') continue;
      names.set(x.name, (names.get(x.name) ?? 0) + 1);
      found.push({ path: p, name: x.name, line: l });
    }
  }
  found.push(...extra);
  for (const f of found) {
    if ((names.get(f.name) ?? 0) > 1) continue;
    const g = index.get(f.name);
    if (g && (g.line === f.line || g.count > 1 || g.path !== f.path)) continue;
    const use = aux.firstUse([f.name]);
    if (use && !out.some((o) => o.name === f.name)) out.push({ ...f, use });
  }
  return { candidates: out, seen: next };
}

export { isAux };
