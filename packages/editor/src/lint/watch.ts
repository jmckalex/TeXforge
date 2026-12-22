/**
 * The editor pane's side of the lint (docs/09 §7 "Lint"): ChkTeX run on the TeX file shown, as the
 * editor holds it, when typing has paused (never on a keystroke). The check itself runs in main, in
 * a worker thread with a time and memory limit (main/assist/chktex-service.ts), so nothing here
 * waits for it: a reply that comes after more typing is mapped through the edits made since, and
 * the file is checked again.
 *
 * Its warnings are drawn as hints (a faint dotted line, `tf-lint`), with their fixes, beside the
 * session's own diagnostics (the pane's `#lint` passes them as `extra`), and listed in Problems in
 * a group of their own (`kind: 'lint'`), apart from TeX's errors.
 */

import type { Diagnostic as LintDiagnostic } from '@codemirror/lint';
import { ChangeSet, type EditorState, type Text } from '@codemirror/state';
import type { Diagnostic } from '@texforge/protocol';
import { fixAt, lintMessage, rangeOfWarning, type LintFix, type LintReply, type LintRequest, type LintWarning } from './chktex.ts';

/** The files the lint checks: LaTeX documents (not packages, classes or other languages). */
export const LINTED_FILE = /\.(tex|ltx)$/i;

export interface LintWatchHost {
  /** The file shown and its state, when it is one the lint checks. */
  shown(): { file: string; state: EditorState } | null;
  /** A file's state now, open or not. */
  state(file: string): EditorState | null;
  /** Ask main for a check (absent: no lint). */
  check: ((request: LintRequest) => Promise<LintReply>) | null;
  /** Draw a file's marks again (the pane asks `marks` for the lint's part). */
  redraw(file: string): void;
  /** The warnings to list in Problems; empty when the file closes or the lint is off. */
  problems(file: string, items: Diagnostic[]): void;
}

/** A warning where it is now, with its fix. */
export interface LintMark {
  from: number;
  to: number;
  warning: LintWarning;
  fix: LintFix | null;
}

interface Result {
  /** The text that was checked. */
  doc: Text;
  /** The edits made since, and the text they lead to (`head`): what the marks are mapped through. */
  changes: ChangeSet;
  head: Text;
  warnings: LintWarning[];
  tabSize: number;
  notes: string[];
}

/** How long typing must pause before a check (ms). */
export const LINT_DELAY_MS = 500;
/** Warnings of one file listed in Problems, at most (the rest are marked in the text). */
export const LINT_LISTED_MAX = 200;
/** Warnings of one file marked in the text, at most (a file with more is not one ChkTeX's advice suits). */
export const LINT_MARKED_MAX = 2000;

export class LintWatch {
  readonly #host: LintWatchHost;
  readonly #results = new Map<string, Result>();
  /** The diagnostic each listed row stands for (Problems rows' fixes). */
  readonly #origin = new WeakMap<Diagnostic, { file: string; warning: LintWarning }>();
  #timer: ReturnType<typeof setTimeout> | null = null;
  #on = false;
  #key = '';
  #running: string | null = null;
  #again = false;
  /** The marks last placed: for a file, a result and a text (the pane draws them again on every diagnostics message). */
  #placed: { file: string; result: Result; doc: Text; marks: LintMark[] } | null = null;
  /** Round trips of the last checks, main's own time and the whole (tests and measurements). */
  readonly timings: Array<{ file: string; ms: number; total: number }> = [];

  constructor(host: LintWatchHost) {
    this.#host = host;
  }

  dispose(): void {
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = null;
  }

  get on(): boolean {
    return this.#on && this.#host.check !== null;
  }

  /** `lint.chktex`, and what else decides the warnings (`lint.warnings`): a change checks again. */
  configure(on: boolean, key: string): void {
    if (on === this.#on && key === this.#key) return;
    this.#on = on;
    this.#key = key;
    const files = [...this.#results.keys()];
    this.#results.clear();
    for (const file of files) {
      this.#host.problems(file, []);
      this.#host.redraw(file);
    }
    if (on) this.#schedule(0);
  }

  /** The text of `file` changed by `changes` (from `before` to `after`): map the marks; check when typing pauses. */
  changed(file: string, before: Text, changes: ChangeSet, after: Text): void {
    const r = this.#results.get(file);
    if (r && r.head === before) {
      r.changes = r.changes.compose(changes);
      r.head = after;
    }
    if (this.on && LINTED_FILE.test(file)) this.#schedule(LINT_DELAY_MS);
  }

  /** A file is shown (opened, or its tab chosen): check it now if it changed since. */
  shown(): void {
    if (this.on) this.#schedule(0);
  }

  /** A file closed (or was renamed away). */
  forget(file: string): void {
    if (this.#results.delete(file)) this.#host.problems(file, []);
  }

  #schedule(ms: number): void {
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = setTimeout(() => {
      this.#timer = null;
      void this.#run();
    }, ms);
  }

  async #run(): Promise<void> {
    const check = this.#host.check;
    if (!this.on || !check) return;
    const shown = this.#host.shown();
    if (!shown || !LINTED_FILE.test(shown.file)) return;
    const { file, state } = shown;
    const r = this.#results.get(file);
    if (r && r.doc === state.doc) return;
    if (this.#running !== null) {
      // one check at a time: this one after it
      this.#again = true;
      return;
    }
    this.#running = file;
    const doc = state.doc;
    const key = this.#key;
    const t0 = performance.now();
    let reply: LintReply;
    try {
      reply = await check({ file, text: doc.toString() });
    } catch (err) {
      reply = { status: 'error', message: (err as Error).message };
    }
    this.#running = null;
    if (key === this.#key && this.#on) {
      if (reply.status === 'ok') {
        this.timings.push({ file, ms: reply.ms, total: performance.now() - t0 });
        if (this.timings.length > 50) this.timings.shift();
        this.#results.set(file, { doc, changes: ChangeSet.empty(doc.length), head: doc, warnings: reply.warnings, tabSize: reply.tabSize, notes: reply.notes });
        this.#host.redraw(file);
        this.#publish(file);
      } else if (reply.status === 'timeout' || reply.status === 'error') {
        // this check failed: no warnings for this text, and why in Problems
        const prev = this.#results.get(file);
        this.#results.set(file, { doc, changes: ChangeSet.empty(doc.length), head: doc, warnings: [], tabSize: 8, notes: [reply.message] });
        if (prev) this.#host.redraw(file);
        this.#publish(file);
      }
    }
    const now = this.#host.shown();
    if (this.#again || (now && now.file === file && now.state.doc !== doc)) {
      this.#again = false;
      this.#schedule(reply.status === 'superseded' ? 0 : LINT_DELAY_MS);
    }
  }

  /** The warnings of a file where they are in `state` now; empty when they cannot be placed there. */
  marks(file: string, state: EditorState): LintMark[] {
    if (!this.on) return [];
    const r = this.#results.get(file);
    if (!r || r.head !== state.doc) return [];
    const p = this.#placed;
    if (p && p.file === file && p.result === r && p.doc === state.doc) return p.marks;
    const out: LintMark[] = [];
    const moved = !r.changes.empty;
    for (const w of r.warnings) {
      if (out.length >= LINT_MARKED_MAX) break;
      const at = rangeOfWarning(r.doc, w, r.tabSize);
      if (!at) continue;
      let { from, to } = at;
      if (moved) {
        const a = r.changes.mapPos(from, 1);
        const b = r.changes.mapPos(to, -1);
        // the text it was about was deleted or rewritten
        if (to > from && b <= a) continue;
        from = a;
        to = Math.max(a, b);
      }
      const fix = fixAt(state.doc, w.code, w.message, from, to);
      out.push({ from, to, warning: w, fix });
    }
    this.#placed = { file, result: r, doc: state.doc, marks: out };
    return out;
  }

  /** The marks as the pane draws them, each with its fix as the tooltip's button (`apply` gets the mark's range as it is then). */
  lint(file: string, state: EditorState, apply: (file: string, warning: LintWarning, from: number, to: number) => void): LintDiagnostic[] {
    return this.marks(file, state).map((m) => ({
      from: m.from,
      to: m.to,
      severity: 'hint',
      source: 'ChkTeX',
      message: lintMessage(m.warning),
      markClass: 'tf-lint',
      ...(m.fix ? { actions: [{ name: m.fix.title, apply: (_view: unknown, from: number, to: number) => apply(file, m.warning, from, to) }] } : {}),
    }));
  }

  /** The fix for a warning found at [from, to) of the file's text now, or null. */
  fixNow(file: string, warning: LintWarning, from: number, to: number): LintFix | null {
    const state = this.#host.state(file);
    return state ? fixAt(state.doc, warning.code, warning.message, from, to) : null;
  }

  /** A file's warnings for Problems. */
  #publish(file: string): void {
    const r = this.#results.get(file);
    if (!r || !this.on) {
      this.#host.problems(file, []);
      return;
    }
    const items: Diagnostic[] = [];
    for (const note of r.notes) items.push({ severity: 'info', kind: 'lint', message: `ChkTeX: ${note}`, file });
    let more = 0;
    for (const w of r.warnings) {
      if (items.length >= LINT_LISTED_MAX) {
        more++;
        continue;
      }
      const d: Diagnostic = { severity: 'info', kind: 'lint', message: lintMessage(w), file, line: w.line };
      this.#origin.set(d, { file, warning: w });
      items.push(d);
    }
    if (more > 0) items.push({ severity: 'info', kind: 'lint', message: `${more} more ChkTeX warnings in ${file} are marked in the text but not listed here.` });
    this.#host.problems(file, items);
  }

  /** The fix of a listed warning (a Problems row) against the text now; null when it has none or is gone. */
  fixFor(d: Diagnostic): { file: string; fix: LintFix } | null {
    const o = this.#origin.get(d);
    if (!o) return null;
    const state = this.#host.state(o.file);
    if (!state) return null;
    const m = this.marks(o.file, state).find((x) => x.warning === o.warning);
    return m?.fix ? { file: o.file, fix: m.fix } : null;
  }

  /** Whether a file's last check is of its text now (tests). */
  current(file: string): boolean {
    const r = this.#results.get(file);
    const state = this.#host.state(file);
    return !!r && !!state && r.doc === state.doc;
  }
}
