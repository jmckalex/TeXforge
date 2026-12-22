/**
 * The editor pane's side of the `.bib` checks and the "cited here" marks (docs/09 §7,
 * "Bibliography files"). For each open `.bib` file it runs the checks (check.ts) when typing has
 * paused, never on a keystroke, keeping one `BibChecker` per file so that a check after an edit
 * looks again only at the entry edited; hands the pane the marks to draw (`lint`) and the shell
 * the problems to list (errors and warnings; hints are only marked); finds a problem's fixes
 * against the text as it is (`current`); and gathers what the checks and marks need from the
 * rest of the project, through completion's index of it (assist/project-index.ts): whether the
 * document uses biblatex, the keys and `@string`s of its other bibliographies, and where it
 * cites each key, from the TeX sources as they stand, unsaved edits included.
 */

import type { Diagnostic as LintDiagnostic } from '@codemirror/lint';
import type { EditorState, StateEffect, Text } from '@codemirror/state';
import type { Diagnostic } from '@texforge/protocol';
import type { PackedBib } from '../assist/bib.ts';
import type { FileScan } from '../assist/project-scan.ts';
import { BibChecker, type BibCheckOptions, type BibFix, type BibProblem } from './check.ts';
import { citationsSignature, gatherCitations, NO_CITATIONS, type Citations } from './cited.ts';
import { bibScanOf } from './editor.ts';
import { setCitations } from './marks.ts';

/** What of completion's project index the checks use (ProjectIndex has it all). */
export interface BibIndex {
  scans(): Promise<FileScan[]>;
  refresh(force?: boolean): Promise<void> | null;
  bibFiles(): ReadonlyArray<{ path: string; name: string; packed: PackedBib }>;
  readonly bibNamed: boolean;
}

export interface BibWatchHost {
  /** The open `.bib` files and their states now. */
  files(): Array<{ file: string; state: EditorState }>;
  /** Draw a file's marks again (the pane asks `lint` for the bibliography's part). */
  redraw(file: string): void;
  /** Apply an effect to a file's state, on screen or not. */
  effect(file: string, effect: StateEffect<unknown>): void;
  /** The problems a file's checks list (Problems); empty when the file closes or the checks are off. */
  problems(file: string, items: Diagnostic[]): void;
  /** The citations changed (the Outline's marks). */
  citationsChanged(): void;
}

/** A problem as the pane draws it, and the fixes to offer with it. */
export interface BibMark {
  lint: Omit<LintDiagnostic, 'actions'>;
  problem: BibProblem;
}

interface Result {
  doc: Text;
  world: number;
  problems: BibProblem[];
}

interface World {
  version: number;
  biblatex: boolean | undefined;
  bibs: ReadonlyArray<{ path: string; name: string; keys: readonly string[]; macros: readonly string[] }>;
  named: boolean;
  signature: string;
}

/** How long typing must pause before a check (ms). */
export const CHECK_DELAY_MS = 300;
/** How long what the rest of the project says is trusted before it is asked again while typing (ms). */
const WORLD_FRESH_MS = 3000;
/** Problems of one file listed in Problems, at most (the rest are marked in the text). */
export const LISTED_MAX = 200;

const keysOf = new WeakMap<PackedBib, string[]>();

/** The lower-case keys of a packed bibliography. */
function packedKeys(p: PackedBib): string[] {
  let keys = keysOf.get(p);
  if (!keys) {
    keys = [];
    for (let i = 0; i < p.count; i++) {
      const a = p.dStarts[i]!;
      const b = p.display.indexOf('\u0001', a);
      keys.push(p.display.slice(a, b < 0 ? p.dStarts[i + 1]! : b).toLowerCase());
    }
    keysOf.set(p, keys);
  }
  return keys;
}

/** Whether a bibliography's full path is this project file (path separators of either kind). */
function isFile(path: string, file: string): boolean {
  const p = path.replace(/\\/g, '/');
  const f = file.replace(/\\/g, '/');
  return p === f || p.endsWith(`/${f}`);
}

const severityOf = (p: BibProblem): Diagnostic['severity'] => (p.severity === 'hint' ? 'info' : p.severity);

export class BibWatch {
  readonly #host: BibWatchHost;
  readonly #index: BibIndex | null;
  readonly #checkers = new Map<string, BibChecker>();
  readonly #results = new Map<string, Result>();
  /** The problem each listed diagnostic stands for (Problems rows' fixes). */
  readonly #origin = new WeakMap<Diagnostic, { file: string; problem: BibProblem }>();
  #timer: ReturnType<typeof setTimeout> | null = null;
  #on = true;
  #hints = true;
  #world: World = { version: 0, biblatex: undefined, bibs: [], named: false, signature: '' };
  #worldAt = -Infinity;
  #worldPending: Promise<void> | null = null;
  #citations: Citations = NO_CITATIONS;
  #citationsSig = '';
  /** Milliseconds the last check of each file took (tests and measurements). */
  readonly timings = new Map<string, number>();

  constructor(host: BibWatchHost, index: BibIndex | null) {
    this.#host = host;
    this.#index = index;
  }

  dispose(): void {
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = null;
  }

  /** `bib.checks` and `bib.hints`. */
  configure(on: boolean, hints: boolean): void {
    if (on === this.#on && hints === this.#hints) return;
    this.#on = on;
    this.#hints = hints;
    this.#results.clear();
    if (!on) {
      for (const { file } of this.#host.files()) {
        this.#host.problems(file, []);
        this.#host.redraw(file);
      }
      return;
    }
    this.#schedule(0);
  }

  /** A `.bib` file's text changed, or one was opened: check when typing pauses. */
  changed(): void {
    this.#schedule(CHECK_DELAY_MS);
  }

  /** A `.bib` file is shown: what the project says is asked again (the user may come from editing a citation). */
  shown(): void {
    void this.#refreshWorld();
    this.#schedule(0);
  }

  /** A file closed. */
  forget(file: string): void {
    this.#results.delete(file);
    this.#checkers.delete(file);
    this.#host.problems(file, []);
  }

  /** The project's citations as last gathered. */
  get citations(): Citations {
    return this.#citations;
  }

  #schedule(ms: number): void {
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = setTimeout(() => {
      this.#timer = null;
      this.#run();
    }, ms);
  }

  #run(): void {
    if (performance.now() - this.#worldAt > WORLD_FRESH_MS) void this.#refreshWorld();
    if (!this.#on) return;
    for (const { file, state } of this.#host.files()) {
      const r = this.#results.get(file);
      if (r && r.doc === state.doc && r.world === this.#world.version) continue;
      this.#check(file, state);
      this.#host.redraw(file);
      this.#publish(file);
    }
  }

  #options(file: string): BibCheckOptions {
    const w = this.#world;
    // this file among the document's bibliographies (of two paths ending in its name, the shorter);
    // a file the document does not use clashes with nothing
    const self = w.named ? w.bibs.filter((b) => isFile(b.path, file)).sort((a, b) => a.path.length - b.path.length)[0] : undefined;
    const others = self ? w.bibs.filter((b) => b !== self) : [];
    const otherKeys = new Map<string, string>();
    const otherMacros = new Set<string>();
    for (const b of others) {
      for (const k of b.keys) if (!otherKeys.has(k)) otherKeys.set(k, b.name);
      for (const m of b.macros) otherMacros.add(m);
    }
    return { ...(w.biblatex !== undefined ? { biblatex: w.biblatex } : {}), hints: this.#hints, otherKeys, otherMacros };
  }

  #check(file: string, state: EditorState): Result {
    const t0 = performance.now();
    let checker = this.#checkers.get(file);
    if (!checker) this.#checkers.set(file, (checker = new BibChecker()));
    const problems = checker.check(state.doc.toString(), bibScanOf(state), this.#options(file));
    const r: Result = { doc: state.doc, world: this.#world.version, problems };
    this.#results.set(file, r);
    this.timings.set(file, performance.now() - t0);
    return r;
  }

  /** The errors and warnings of a file for Problems. */
  #publish(file: string): void {
    const r = this.#results.get(file);
    if (!r || !this.#on) {
      this.#host.problems(file, []);
      return;
    }
    const items: Diagnostic[] = [];
    let more = 0;
    for (const p of r.problems) {
      if (p.severity === 'hint') continue;
      if (items.length >= LISTED_MAX) {
        more++;
        continue;
      }
      const line = r.doc.lineAt(Math.min(p.from, r.doc.length)).number;
      const lineTo = r.doc.lineAt(Math.min(p.to, r.doc.length)).number;
      const d: Diagnostic = { severity: severityOf(p), kind: 'bib', message: p.message, file, line, ...(lineTo > line ? { lineTo } : {}) };
      this.#origin.set(d, { file, problem: p });
      items.push(d);
    }
    if (more > 0) items.push({ severity: 'info', kind: 'bib', message: `${more} more problems in ${file} are marked in the text but not listed here.` });
    this.#host.problems(file, items);
  }

  /** A file's problems as marks, for the pane to draw with the session's (checked now if the text changed since). */
  lint(file: string, state: EditorState): BibMark[] {
    if (!this.#on) return [];
    let r = this.#results.get(file);
    if (!r) return [];
    if (r.doc !== state.doc) {
      r = this.#check(file, state);
      queueMicrotask(() => this.#publish(file));
    }
    const n = state.doc.length;
    return r.problems.map((p) => {
      const from = Math.min(p.from, n);
      return { lint: { from, to: Math.min(Math.max(p.to, from), n), severity: p.severity, message: p.message, markClass: `tf-bib-${p.code}` }, problem: p };
    });
  }

  /**
   * The problem now that `problem` (found in an earlier text of `file`) stands for: itself while
   * the text is the same, else the same mistake found again in the text as it is; null when it is
   * gone. What a fix is computed from, so that a fix never edits text that changed under it.
   */
  current(file: string, problem: BibProblem): BibProblem | null {
    const state = this.#host.files().find((f) => f.file === file)?.state;
    if (!state) return null;
    let r = this.#results.get(file);
    if (r && r.doc === state.doc && r.problems.includes(problem)) return problem;
    if (!r || r.doc !== state.doc) r = this.#check(file, state);
    return r.problems.find((p) => p.code === problem.code && p.key === problem.key && p.message === problem.message) ?? null;
  }

  /** The fixes of a listed problem (a Problems row), against the text now; null when it is not one of ours or is gone. */
  fixesFor(d: Diagnostic): { file: string; fixes: BibFix[] } | null {
    const o = this.#origin.get(d);
    if (!o) return null;
    const p = this.current(o.file, o.problem);
    return p ? { file: o.file, fixes: p.fixes } : null;
  }

  /** Ask completion's index what the project says now; when that changed, check again and redraw the marks. */
  #refreshWorld(): Promise<void> {
    const index = this.#index;
    if (!index) return Promise.resolve();
    this.#worldAt = performance.now();
    this.#worldPending ??= (async () => {
      await (index.refresh() ?? Promise.resolve());
      const scans = await index.scans();
      const packages = new Set(scans.flatMap((s) => s.packages));
      const biblatex = packages.has('biblatex') ? true : packages.has('natbib') || scans.some((s) => s.bibliographies.length > 0) ? false : undefined;
      const bibs = index.bibFiles().map((b) => ({ path: b.path, name: b.name, keys: packedKeys(b.packed), macros: b.packed.macros ?? [] }));
      const signature = JSON.stringify([biblatex, index.bibNamed, bibs.map((b) => [b.path, b.keys.length, b.macros.length])]) + bibs.map((b) => b.keys.join(',')).join(';');
      if (signature !== this.#world.signature) {
        this.#world = { version: this.#world.version + 1, biblatex, bibs, named: index.bibNamed, signature };
        this.#schedule(0);
      }
      const citations = gatherCitations(scans.map((s) => s.cites?.() ?? []));
      const sig = citationsSignature(citations);
      if (sig !== this.#citationsSig) {
        this.#citationsSig = sig;
        this.#citations = citations;
        for (const { file } of this.#host.files()) this.#host.effect(file, setCitations.of(citations));
        this.#host.citationsChanged();
      }
    })()
      .catch(() => undefined)
      .finally(() => {
        this.#worldPending = null;
      });
    return this.#worldPending;
  }

  /** The citations to give a `.bib` file opened now. */
  citationsEffect(): StateEffect<Citations> {
    return setCitations.of(this.#citations);
  }
}
