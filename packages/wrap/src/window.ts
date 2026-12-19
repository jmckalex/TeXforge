// Incremental scanning, for the editor's keystrokes (docs/09-editor.md §6, "Speed").
//
// A scan of the whole text costs time in proportion to its length (28 ms at 1 MB); a
// keystroke needs only the scan of the block it is in. `WrapIndex` keeps, for one text:
//
// - snapshots of the scanner's state at closed blank lines (no region open there: see
//   `WalkState` in scan.ts), from which the walk can be resumed;
// - what the lexer found that bears on the whole file: reasons to refuse it (§3.0), the
//   class, \begin{document} and \bye (the plain-TeX test), verbatim regions, the lexer's
//   own changes of state (`@` a letter, short verbs);
// - the offsets of environment declarations (the harvest of scan.ts) and of control
//   characters.
//
// After an edit, the text is scanned only from the last snapshot before the edit to the
// first closed blank line after it, the window; everything outside the window is reused,
// shifted. The window is exact: lines before a closed blank line do not depend on the text
// after it (nothing is open there that could close later and reach back), and the walk
// from a snapshot is the walk the whole scan makes from that line. The two places where
// the whole scan reaches back further — a \begin{document} or a class after lines that
// had neither, which protects everything before it — are detected, and then the whole
// scan is used. `test/window.test.ts` checks the index against the whole scan.

import { applyChanges, type Change } from './changes.ts';
import { indentationWith, Wrapper } from './format.ts';
import { rewrapWith, type EditInfo } from './incremental.ts';
import { INITIAL_LEX_STATE, lexRange, sameLexState, type LexState } from './lexer.ts';
import {
  catcodeProblem, harvestEnvironments, HARVEST_KEY_RE, lexemeVerdict, predicatesFor, sameSnapshotState, walkLines,
  type Scan, type Snapshot,
} from './scan.ts';
import { resolveSettings, type ItemIndent, type WrapSettings } from './settings.ts';

/** One changed range: `[fromA, toA)` of the old text became `[fromB, toB)` of the new. */
export interface TextEdit {
  fromA: number;
  toA: number;
  fromB: number;
  toB: number;
}

type Fact =
  | { kind: 'refuse'; pos: number; reason: string }
  | { kind: 'catcode'; pos: number; e: number; reason: string | null }
  | { kind: 'class' | 'document' | 'bye'; pos: number }
  | { kind: 'raw'; pos: number; e: number }
  | { kind: 'lex'; pos: number; state: LexState };

type Preds = Pick<Scan, 'isVerbatimEnv' | 'isLayoutEnv'>;

interface Window {
  /** The window is the lines from `from` to `end` (a closed blank line, or the end of the text). */
  from: number;
  end: number;
  /** The state the window started in (null: the start of the text). */
  init: Snapshot | null;
  scan: Scan;
  /** Snapshots at closed blank lines in [from, end). */
  snaps: Snapshot[];
  /** The snapshot at `end`, unless `end` is the end of the text. */
  endSnap: Snapshot | null;
  facts: Fact[];
  /** The lexer's state at `end`. */
  endLex: LexState;
}

// eslint-disable-next-line no-control-regex
const CONTROL_RE = /[\x00-\x08\x0b\r\x0e-\x1f\x7f]/g;

function matchesIn(re: RegExp, text: string, from: number, to: number): number[] {
  const out: number[] = [];
  const g = new RegExp(re.source, 'g');
  const part = text.slice(from, to);
  for (let m = g.exec(part); m !== null; m = g.exec(part)) out.push(from + m.index);
  return out;
}

/** Positions after an edit of the lines [a, zOld] (old) into [a, zNew] (new): keep, drop, shift, add. */
function remapPositions(list: readonly number[], a: number, zOld: number, delta: number, fresh: readonly number[]): number[] {
  const out: number[] = [];
  let i = 0;
  for (; i < list.length && list[i]! < a; i++) out.push(list[i]!);
  out.push(...fresh);
  for (; i < list.length; i++) if (list[i]! > zOld) out.push(list[i]! + delta);
  return out;
}

/** Index of the first element of a sorted list of positions that is ≥ `pos`. */
function lowerBound(list: ArrayLike<number>, pos: number): number {
  let lo = 0;
  let hi = list.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (list[mid]! < pos) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function factLowerBound(facts: readonly Fact[], pos: number): number {
  let lo = 0;
  let hi = facts.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (facts[mid]!.pos < pos) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** The end of the blank line starting at `pos` (its line feed, or the end of the text). */
function blankLineEnd(text: string, pos: number): number {
  let e = pos;
  while (e < text.length && (text.charCodeAt(e) === 32 || text.charCodeAt(e) === 9)) e++;
  return e;
}

/**
 * Scan the lines from `from` (0 with `init` null, or a closed blank line with its snapshot)
 * to the first closed blank line after `minEnd`, or to the end of the text.
 */
function scanWindow(text: string, preds: Preds, from: number, init: Snapshot | null, minEnd: number, items: ItemIndent): Window {
  const n = text.length;
  const startLex = init?.lex ?? INITIAL_LEX_STATE;
  let to = Math.min(n, Math.max(minEnd + 1, from) + 2048);
  for (;;) {
    const run = lexRange(text, preds, from, to, startLex);
    const lastEnd = run.lexemes.length > 0 ? run.lexemes[run.lexemes.length - 1]!.e : from;
    let coverEnd = n;
    if (lastEnd < n) {
      const nl = text.indexOf('\n', Math.max(from, lastEnd - 1));
      coverEnd = nl < 0 ? n : nl;
    }
    const w = walkLines(text, preds, run.lexemes, run.changes, from, coverEnd, init, true, items);
    const endSnap = w.snapshots.find((s) => s.pos > minEnd && s.pos > from) ?? null;
    if (endSnap === null && coverEnd < n) {
      // no closed blank line yet: lex further (to the end, if the walk stopped at \end{document})
      to = w.stopped ? n : Math.min(n, from + 2 * Math.max(to - from, 1024));
      continue;
    }
    const end = endSnap?.pos ?? n;
    let lines = w.lines;
    let blocks = w.blocks;
    let lexemes = run.lexemes;
    if (endSnap !== null) {
      let cut = lines.length;
      while (cut > 0 && lines[cut - 1]!.start >= end) cut--;
      lines = lines.slice(0, cut);
      blocks = blocks.filter((b) => b.first < cut);
      lexemes = lexemes.slice(0, cut > 0 ? lines[cut - 1]!.lexEnd : 0);
    }
    // facts, in offset order: lexeme facts and the lexer's changes of state, merged
    const facts: Fact[] = [];
    let ci = 0;
    let endLex = startLex;
    const pushChangesBefore = (pos: number): void => {
      while (ci < run.changes.length && run.changes[ci]!.pos < pos) {
        const c = run.changes[ci++]!;
        if (c.pos < end) facts.push({ kind: 'lex', pos: c.pos, state: c.state });
      }
    };
    for (let k = 0; k < lexemes.length; k++) {
      const l = lexemes[k]!;
      pushChangesBefore(l.s + 1);
      if (l.k === 'raw') facts.push({ kind: 'raw', pos: l.s, e: l.e });
      else if (l.k === 'cw' && l.name === 'catcode') facts.push({ kind: 'catcode', pos: l.s, e: l.e, reason: catcodeProblem(text, l.e) });
      else {
        const v = lexemeVerdict(text, lexemes, k);
        if (v !== null) facts.push('refuse' in v ? { kind: 'refuse', pos: l.s, reason: v.refuse } : { kind: v.fact, pos: l.s });
      }
    }
    pushChangesBefore(end);
    for (const c of run.changes) if (c.pos <= end) endLex = c.state;
    return {
      from, end, init,
      scan: { text, accepted: true, lines, blocks, lexemes, ...preds },
      snaps: w.snapshots.filter((s) => s.pos < end),
      endSnap,
      facts,
      endLex,
    };
  }
}

/**
 * What the scanner knows about one text, kept up to date edit by edit; see the top of the
 * file. Immutable: `update` returns a new index.
 */
export class WrapIndex {
  readonly text: string;
  readonly settings: WrapSettings;
  private readonly preds: Preds;
  private readonly harvestKey: string;
  private readonly candidates: readonly number[];
  private readonly controls: readonly number[];
  private readonly facts: readonly Fact[];
  /** Offsets of the snapshots, ascending, and their states. */
  private readonly snapPos: readonly number[];
  private readonly snapAt: readonly SnapState[];
  /** The last window scanned (reused when it covers what is asked). */
  private window: Window | null;

  private constructor(
    text: string, settings: WrapSettings, preds: Preds, harvestKey: string, candidates: readonly number[],
    controls: readonly number[], facts: readonly Fact[], snapPos: readonly number[], snapAt: readonly SnapState[],
    window: Window | null,
  ) {
    this.text = text;
    this.settings = settings;
    this.preds = preds;
    this.harvestKey = harvestKey;
    this.candidates = candidates;
    this.controls = controls;
    this.facts = facts;
    this.snapPos = snapPos;
    this.snapAt = snapAt;
    this.window = window;
  }

  /** Scan a whole text (as `scan` does, and recording snapshots). */
  static build(text: string, settings?: Partial<WrapSettings>): WrapIndex {
    const s = resolveSettings(settings);
    const candidates = matchesIn(HARVEST_KEY_RE, text, 0, text.length);
    const controls = matchesIn(CONTROL_RE, text, 0, text.length);
    const harvest = harvestEnvironments(text, s.protect, candidates);
    const preds = predicatesFor(harvest);
    const w = scanWindow(text, preds, 0, null, text.length, s.itemIndent);
    return new WrapIndex(text, s, preds, harvest.key, candidates, controls, w.facts, w.snaps.map((x) => x.pos), w.snaps.map(stateOf), w);
  }

  /**
   * The same index with other settings; rescanned only if the environments to protect differ, or
   * where `\item` lines go (the window's levels follow it; the snapshots do not).
   */
  withSettings(settings?: Partial<WrapSettings>): WrapIndex {
    const s = resolveSettings(settings);
    if (s.protect.join('\0') !== this.settings.protect.join('\0') || s.itemIndent !== this.settings.itemIndent) {
      return WrapIndex.build(this.text, s);
    }
    return new WrapIndex(this.text, s, this.preds, this.harvestKey, this.candidates, this.controls, this.facts,
      this.snapPos, this.snapAt, this.window);
  }

  /**
   * The index of `text`, which is this index's text with `edits` applied: changed ranges,
   * ascending and not overlapping, `fromA`/`toA` in the old text and `fromB`/`toB` in the new.
   */
  update(text: string, edits: readonly TextEdit[]): WrapIndex {
    if (edits.length === 0) return text === this.text ? this : WrapIndex.build(text, this.settings);
    const first = edits[0]!;
    const last = edits[edits.length - 1]!;
    const delta = text.length - this.text.length;

    // offsets found by searching the text, within lines: redo the edited lines
    const a = text.lastIndexOf('\n', first.fromB - 1) + 1;
    let zNew = text.indexOf('\n', last.toB);
    if (zNew < 0) zNew = text.length;
    const zOld = zNew - delta;
    const candidates = remapPositions(this.candidates, a, zOld, delta, matchesIn(HARVEST_KEY_RE, text, a, zNew));
    const controls = remapPositions(this.controls, a, zOld, delta, matchesIn(CONTROL_RE, text, a, zNew));
    const harvest = harvestEnvironments(text, this.settings.protect, candidates);
    if (harvest.key !== this.harvestKey) return WrapIndex.build(text, this.settings);

    // the window: from the last snapshot whose blank line ends before the edit
    const si = this.startBefore(first.fromB);
    const from = si < 0 ? 0 : this.snapPos[si]!;
    const w = scanWindow(text, this.preds, from, this.snapshot(si), last.toB, this.settings.itemIndent);

    // the facts: before the window (a \catcode near the edit judged again), the window's,
    // after it (shifted) — valid only if the lexer meets the old text after the window in
    // the state it had there
    const n = text.length;
    let oldEnd = this.text.length;
    if (w.end < n) {
      oldEnd = w.end - delta;
      if (!sameLexState(w.endLex, this.lexStateAt(oldEnd)) || this.insideRaw(oldEnd)) return WrapIndex.build(text, this.settings);
    }
    const head = this.facts.slice(0, factLowerBound(this.facts, from)).map((f): Fact =>
      f.kind === 'catcode' && f.e + 60 > first.fromB ? { ...f, reason: catcodeProblem(text, f.e) } : f);
    const tail = w.end < n ? this.facts.slice(factLowerBound(this.facts, oldEnd)).map((f) => shiftFact(f, delta)) : [];
    const facts = [...head, ...w.facts, ...tail];

    // the snapshots: before the window, the window's, and the old ones after it if the walk
    // arrived there in the same state (else only the one at the window's end)
    const keep = lowerBound(this.snapPos, from);
    const snapPos = this.snapPos.slice(0, keep);
    const snapAt = this.snapAt.slice(0, keep);
    for (const s of w.snaps) { snapPos.push(s.pos); snapAt.push(stateOf(s)); }
    if (w.endSnap !== null) {
      const j = lowerBound(this.snapPos, oldEnd);
      if (this.snapPos[j] === oldEnd && sameSnapshotState({ pos: oldEnd, ...this.snapAt[j]! }, w.endSnap)) {
        for (let k = j; k < this.snapPos.length; k++) {
          snapPos.push(this.snapPos[k]! + delta);
          snapAt.push(this.snapAt[k]!);
        }
      } else {
        snapPos.push(w.endSnap.pos);
        snapAt.push(stateOf(w.endSnap));
      }
    }
    return new WrapIndex(text, this.settings, this.preds, this.harvestKey, candidates, controls, facts, snapPos, snapAt, w);
  }

  /** Whether the scanner accepts the text (docs/09 §3.0); `scan(text).accepted`. */
  get accepted(): boolean {
    return this.reason === undefined;
  }

  /** Why the scanner refuses the text; `scan(text).reason`. */
  get reason(): string | undefined {
    if (this.controls.length > 0) {
      return this.controls.some((p) => this.text.charCodeAt(p) === 13) ? 'carriage returns (convert line ends first)' : 'control characters';
    }
    let cls = false;
    let doc = false;
    let bye = false;
    for (const f of this.facts) {
      if (f.kind === 'refuse') return f.reason;
      if (f.kind === 'catcode' && f.reason !== null) return `changes category codes (${f.reason})`;
      if (f.kind === 'class') cls = true;
      else if (f.kind === 'document') doc = true;
      else if (f.kind === 'bye') bye = true;
    }
    return bye && !cls && !doc ? 'plain TeX' : undefined;
  }

  /** `rewrapAfterEdit(this.text, edit, this.settings)`, scanning only the window around the edit. */
  rewrapAfterEdit(edit: EditInfo): Change[] {
    if (this.settings.mode === 'soft' || edit.ranges.length === 0 || !this.accepted) return [];
    let from = Infinity;
    let to = -Infinity;
    for (const r of edit.ranges) {
      from = Math.min(from, r.from);
      to = Math.max(to, r.to);
    }
    return rewrapWith(this.wrapper(from, to), edit);
  }

  /** `indentationFor(this.text, pos, this.settings)`, scanning only the window around `pos`. */
  indentationFor(pos: number): string | null {
    if (this.settings.mode === 'soft' || !this.accepted) return null;
    const lineStart = this.text.lastIndexOf('\n', pos - 1) + 1;
    const prevStart = lineStart >= 2 ? this.text.lastIndexOf('\n', lineStart - 2) + 1 : 0;
    return indentationWith(this.wrapper(prevStart, pos), pos);
  }

  /**
   * The kind of block the line holding `pos` belongs to (a paragraph of text, an `\item`'s text, a
   * comment block), or null: a line the wrapper leaves alone or only re-indents (blank,
   * structural, protected), or the wrapper does not act here at all.
   */
  blockKindAt(pos: number): 'text' | 'item' | 'comment' | null {
    if (this.settings.mode === 'soft' || !this.accepted) return null;
    const w = this.wrapper(pos, pos);
    if (!w.active) return null;
    const line = w.sc.lines[w.lineOf(pos)]!;
    return line.block >= 0 ? w.sc.blocks[line.block]!.kind : null;
  }

  /** The text after `rewrapAfterEdit`'s changes (for tests). */
  applyRewrap(edit: EditInfo): string {
    return applyChanges(this.text, this.rewrapAfterEdit(edit));
  }

  /** A wrapper whose scan holds every line from the one holding `from` to the one holding `to`. */
  private wrapper(from: number, to: number): Wrapper {
    let w = this.window;
    if (w === null || !(w.end > to && (w.init === null ? w.from === 0 : blankLineEnd(this.text, w.from) < from))) {
      const si = this.startBefore(from);
      w = scanWindow(this.text, this.preds, si < 0 ? 0 : this.snapPos[si]!, this.snapshot(si), to, this.settings.itemIndent);
      this.window = w;
    }
    // Lines that had neither a class nor \begin{document} before them are protected by one
    // that comes later (scan.ts: `protect(0, …)`, and a class without \begin{document}):
    // if one comes after the window, only the whole scan is exact.
    const pre = w.init === null || (!w.init.walk.sawClass && !w.init.walk.inDocument);
    if (pre && w.end < this.text.length) {
      for (let i = factLowerBound(this.facts, w.end); i < this.facts.length; i++) {
        const k = this.facts[i]!.kind;
        if (k === 'class' || k === 'document') return new Wrapper(this.text, this.settings);
      }
    }
    return new Wrapper(this.text, this.settings, w.scan);
  }

  private snapshot(i: number): Snapshot | null {
    return i < 0 ? null : { pos: this.snapPos[i]!, ...this.snapAt[i]! };
  }

  /** The last snapshot whose blank line ends before `pos`, or -1. */
  private startBefore(pos: number): number {
    let i = lowerBound(this.snapPos, pos) - 1;
    while (i >= 0 && blankLineEnd(this.text, this.snapPos[i]!) >= pos) i--;
    return i;
  }

  private lexStateAt(pos: number): LexState {
    let state = INITIAL_LEX_STATE;
    for (const f of this.facts) {
      if (f.pos > pos) break;
      if (f.kind === 'lex') state = f.state;
    }
    return state;
  }

  private insideRaw(pos: number): boolean {
    return this.facts.some((f) => f.kind === 'raw' && f.pos < pos && pos < f.e);
  }

  /** For tests: the facts and snapshots, comparable with those of a fresh build. */
  internals(): { facts: readonly Fact[]; snapshots: ReadonlyArray<{ pos: number; state: SnapState }>; candidates: readonly number[]; controls: readonly number[] } {
    return {
      facts: this.facts,
      snapshots: this.snapPos.map((pos, i) => ({ pos, state: this.snapAt[i]! })),
      candidates: this.candidates,
      controls: this.controls,
    };
  }
}

type SnapState = Omit<Snapshot, 'pos'>;

function stateOf(s: Snapshot): SnapState {
  return { walk: s.walk, lex: s.lex };
}

function shiftFact(f: Fact, delta: number): Fact {
  switch (f.kind) {
    case 'catcode': return { ...f, pos: f.pos + delta, e: f.e + delta };
    case 'raw': return { ...f, pos: f.pos + delta, e: f.e + delta };
    default: return { ...f, pos: f.pos + delta };
  }
}
