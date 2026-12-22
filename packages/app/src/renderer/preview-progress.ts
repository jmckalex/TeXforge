/**
 * What the preview pane says while it has no page to show (docs/08 §4, "Before the first page"):
 * on a first open, a document opened in a new window, a kept document coming back with nothing
 * drawn yet, a run from scratch or a new engine that leaves no pages. A spinner and a line saying
 * what TeXforge is doing, in the words the status bar uses (status-words.ts, from the session's
 * own status messages), with how often and how long where the session says so; the seconds
 * counted once the wait passes ELAPSED_AFTER_MS. It ends in a page, a failure (a short summary,
 * the first error and a way to Problems and the log), or a quiet line (no pages of output, no
 * document); a restart of the core, or a session that has not spoken yet, is said too.
 *
 * The rules, as the status bar's (docs/08 §4: nothing appears and disappears within one
 * keystroke's round trip):
 * - nothing shows until the pane has been empty for SHOW_AFTER_MS, so a kept document's pages,
 *   drawn a moment after it is shown, never meet a spinner;
 * - a page on screen hides it at once; pages on their way (held and not yet drawn: the pane
 *   answers `drawing`; or announced by a settled status) keep what is shown, for at most
 *   KEEP_MAX_MS;
 * - a failure or a quiet line replaces a spinner once that has been up MIN_BUSY_MS; a spinner
 *   replaces them only once the work has lasted SHOW_AFTER_MS, so typing in a document that stops
 *   before its first page does not blink between the two.
 *
 * No DOM, and one timer at a time (the earliest thing due); none for the seconds while the
 * window is hidden. The pane's panel is preview/src/viewer/progress.ts.
 */

import type { Diagnostic, DocumentEngine as EngineName, Status } from '@texforge/protocol';
import type { PagesShown, ProgressAction, ProgressView } from '@texforge/preview/pane';

import type { CoreState } from '../shared/api.ts';
import { describeStatus, workWords } from './status-words.ts';

/** How long the pane must have been empty before a spinner shows (as the status bar's busy delay). */
export const SHOW_AFTER_MS = 400;
/** How long a spinner, once shown, stays before a failure or a quiet line replaces it. */
export const MIN_BUSY_MS = 600;
/** From this long into a wait, the seconds are shown. */
export const ELAPSED_AFTER_MS = 5000;
/**
 * What is shown is kept at most this long for pages on their way: held and not drawn yet (the pane
 * answers `drawing`), or announced by a settled status and not arrived.
 */
export const KEEP_MAX_MS = 3000;
/** No word from the session for this long, before it has said anything: say that the window waits for it. */
export const SILENT_MS = 5000;

export interface ProgressHost {
  show(view: ProgressView | null): void;
  /** Show the Problems list. */
  problems(): void;
  /** Show the log, at the run's error if there is one. */
  log(): void;
}

export interface ProgressOptions {
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (t: unknown) => void;
  now?: () => number;
  /** The window is hidden: no seconds are counted (default: never). */
  hidden?: () => boolean;
}

/** What is to be shown, without the seconds. */
type Target = Omit<ProgressView, 'elapsed'>;

const sameTarget = (a: Target | null, b: Target | null): boolean =>
  a === b || (a !== null && b !== null && a.tone === b.tone && a.title === b.title && a.note === b.note && a.actions.map((x) => x.id).join() === b.actions.map((x) => x.id).join());

/** "12 s", "1 min 05 s". */
export function elapsedWords(ms: number): string {
  const s = Math.floor(ms / 1000);
  if (s < 60) return `${s} s`;
  return `${Math.floor(s / 60)} min ${String(s % 60).padStart(2, '0')} s`;
}

/** The first error to name for a run that stopped: the one it stopped at, else the first. */
export function firstError(items: readonly Diagnostic[]): Diagnostic | null {
  return items.find((d) => d.severity === 'error' && d.fatal) ?? items.find((d) => d.severity === 'error') ?? null;
}

/** The busy words for a status while the pane waits for its first page. */
export function busyWords(m: Status, engine: EngineName | undefined): { title: string; note: string } {
  const w = describeStatus(m, engine);
  const detail = m.detail ?? '';
  // what the status bar keeps for its tooltip while typing (a face's font cache, a tool's run):
  // here it is the reason the page is not there yet
  if (m.phase === 'typesetting') {
    const work = workWords(detail);
    if (work) return { title: work.text, note: work.note ?? '' };
    return { title: w.text, note: 'The first page shows as soon as TeX has made it.' };
  }
  return { title: w.lead ?? w.text, note: w.note ?? '' };
}

export class PreviewProgress {
  readonly #host: ProgressHost;
  readonly #set: (fn: () => void, ms: number) => unknown;
  readonly #clear: (t: unknown) => void;
  readonly #now: () => number;
  readonly #hidden: () => boolean;
  readonly #actions: readonly ProgressAction[];

  #pages: PagesShown = 'empty';
  /** Since when what is shown is kept for pages on their way (null: it is not). */
  #keepFrom: number | null = null;
  /** The document shown (null: none; undefined: not known yet, as while the window opens); its change starts a new wait. */
  #document: string | null | undefined = undefined;
  #core: CoreState['state'] = 'starting';
  /** The core went down; until the new session speaks, the words say it starts again. */
  #restarting = false;
  #status: Status | null = null;
  #engine: EngineName | undefined;
  #error: Diagnostic | null = null;
  /** When the wait began: the elapsed seconds count from here. */
  #since: number;
  /** When the session (or the core) last said anything. */
  #heard: number;
  /** When the work wanted (busy) began, while something else is shown; null while it is not busy. */
  #busyFrom: number | null = null;
  #shown: Target | null = null;
  #shownElapsed = '';
  /** When the spinner on screen was first shown. */
  #busyShownAt = 0;
  #timer: unknown = null;
  #disposed = false;

  constructor(host: ProgressHost, options: ProgressOptions = {}) {
    this.#host = host;
    this.#set = options.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    this.#clear = options.clearTimer ?? ((t) => clearTimeout(t as ReturnType<typeof setTimeout>));
    this.#now = options.now ?? (() => Date.now());
    this.#hidden = options.hidden ?? (() => false);
    this.#since = this.#now();
    this.#heard = this.#since;
    this.#actions = [
      { id: 'problems', label: 'Show Problems', run: () => this.#host.problems() },
      { id: 'log', label: 'Show Log', run: () => this.#host.log() },
    ];
  }

  /** What is on screen (tests). */
  get shown(): ProgressView | null {
    return this.#shown ? { ...this.#shown, elapsed: this.#shownElapsed } : null;
  }

  // ---------------------------------------------------------------- inputs

  /**
   * The window typesets this document (a key: root and main); null, its project has none;
   * undefined, the window has no project (the welcome screen). Another one starts a new wait.
   */
  document(key: string | null | undefined): void {
    if (key === this.#document) return;
    this.#document = key;
    this.switched();
  }

  /**
   * Another document's session is shown: what is known is its, from the messages that follow, and
   * what was shown for the last one goes at once.
   */
  switched(): void {
    this.#status = null;
    this.#error = null;
    this.#since = this.#heard = this.#now();
    if (this.#shown) {
      this.#shown = null;
      this.#shownElapsed = '';
      this.#host.show(null);
    }
    this.#update();
  }

  status(m: Status, engine: EngineName | undefined): void {
    // The engine's own start (a booting status with no detail) after a step of the session's: the
    // step's words stay ("LaTeX is ready …"), rather than "Starting the typesetter…" again.
    const keep = m.phase === 'booting' && !m.detail && this.#status?.phase === 'booting' && !!this.#status.detail;
    if (!keep) this.#status = m;
    this.#engine = engine;
    this.#restarting = false;
    this.#heard = this.#now();
    this.#update();
  }

  /** The diagnostics as the window shows them (the failure names the first error). */
  errors(items: readonly Diagnostic[]): void {
    const e = firstError(items);
    if (e === this.#error || (e && this.#error && e.message === this.#error.message && e.file === this.#error.file && e.line === this.#error.line)) return;
    this.#error = e;
    if (this.#status?.phase === 'failed') this.#update();
  }

  core(s: CoreState): void {
    if (s.state === this.#core) return;
    this.#core = s.state;
    if (s.state === 'down') {
      // the sessions are gone; what they said is no longer true
      this.#restarting = true;
      this.#status = null;
    }
    this.#heard = this.#now();
    this.#update();
  }

  /** The pane's answer (preview/src/viewer/progress.ts `pagesShown`). */
  pages(s: PagesShown): void {
    if (s === this.#pages) return;
    const was = this.#pages;
    this.#pages = s;
    // the pages went: a new wait
    if (s === 'empty' && was === 'shown') this.#since = this.#now();
    this.#update();
  }

  /** The window was shown or hidden: the seconds start or stop. */
  visibility(): void {
    this.#update();
  }

  dispose(): void {
    this.#disposed = true;
    this.#cancel();
  }

  // ---------------------------------------------------------------- the decision

  /** What the inputs ask for now: null for nothing, 'keep' for what is shown. */
  #target(now: number): Target | null | 'keep' {
    if (this.#pages === 'shown') return null;
    if (this.#pages === 'drawing') return 'keep';
    if (this.#document === undefined) return null;
    if (this.#document === null) {
      return { tone: 'quiet', title: 'No document to typeset', note: 'Open a document of its own (one with \\documentclass), or name it with main under [project] in .texforge.toml.', actions: [] };
    }
    if (this.#core === 'down') return { tone: 'busy', title: 'The typesetter stopped; starting it again…', note: 'Your text is safe.', actions: [] };
    const m = this.#status;
    if (!m) {
      if (this.#restarting) return { tone: 'busy', title: 'Starting the typesetter again…', note: 'Your text is safe.', actions: [] };
      const silent = now - this.#heard >= SILENT_MS;
      return { tone: 'busy', title: 'Starting the typesetter…', note: silent ? 'Waiting for the typesetter, which may be busy with another document.' : '', actions: [] };
    }
    if (m.phase === 'failed') {
      const title = describeStatus(m, this.#engine).text;
      // the first error and where it is; only where, when the summary has its words already
      const e = this.#error;
      const where = e?.file ? `${e.file}${e.line !== undefined ? `, line ${e.line}` : ''}` : '';
      const note = !e ? '' : !title.includes(e.message) ? `${e.message}${where ? ` (${where})` : ''}` : where ? `In ${where}.` : '';
      return { tone: 'error', title, note, actions: this.#actions };
    }
    if (m.phase === 'settled') {
      const none = m.total !== undefined ? m.total === 0 : m.current === 0;
      if (none) return { tone: 'quiet', title: 'No pages of output', note: 'TeX finished the document without making a page.', actions: [] };
      // the pages are on their way to the pane
      return 'keep';
    }
    return { tone: 'busy', ...busyWords(m, this.#engine), actions: [] };
  }

  #update(): void {
    if (this.#disposed) return;
    this.#cancel();
    const now = this.#now();
    let wake = Infinity;
    const due = (at: number): void => {
      if (at > now && at < wake) wake = at;
    };
    const target = this.#target(now);
    const shown = this.#shown;
    if (target !== null && target !== 'keep' && target.tone === 'busy') this.#busyFrom ??= now;
    else if (target !== 'keep') this.#busyFrom = null;
    if (target === 'keep') this.#keepFrom ??= now;
    else this.#keepFrom = null;
    let next: Target | null;
    if (target === null) next = null;
    else if (target === 'keep') {
      // pages on their way: what is shown stays, but not for ever
      next = shown;
      const from = this.#keepFrom!;
      if (shown && now - from >= KEEP_MAX_MS) next = null;
      else if (shown) due(from + KEEP_MAX_MS);
    } else if (target.tone === 'busy') {
      if (shown?.tone === 'busy') next = target;
      else if (shown === null) {
        // nothing yet: once the pane has been empty a moment
        if (now - this.#since >= SHOW_AFTER_MS) next = target;
        else {
          next = null;
          due(this.#since + SHOW_AFTER_MS);
        }
      } else {
        // a failure or a quiet line: the work must last a moment first (a key's quick run)
        const from = this.#busyFrom!;
        if (now - from >= SHOW_AFTER_MS) {
          next = target;
          this.#since = from;
        } else {
          next = shown;
          due(from + SHOW_AFTER_MS);
        }
      }
    } else if (shown?.tone === 'busy' && now - this.#busyShownAt < MIN_BUSY_MS) {
      // a spinner, once up, stays a moment
      next = shown;
      due(this.#busyShownAt + MIN_BUSY_MS);
    } else next = target;
    // the silent session's note comes when it is due
    if (target !== null && target !== 'keep' && this.#status === null && !this.#restarting && this.#core !== 'down') due(this.#heard + SILENT_MS);

    let elapsed = '';
    if (next?.tone === 'busy') {
      const ms = now - this.#since;
      if (ms >= ELAPSED_AFTER_MS) elapsed = elapsedWords(ms);
      // the next second, while the window can be seen
      if (!this.#hidden()) due(this.#since + Math.max(ELAPSED_AFTER_MS, (Math.floor(ms / 1000) + 1) * 1000));
    }
    if (next?.tone === 'busy' && shown?.tone !== 'busy') this.#busyShownAt = now;
    const changed = !sameTarget(next, shown) || elapsed !== this.#shownElapsed;
    this.#shown = next;
    this.#shownElapsed = next ? elapsed : '';
    if (changed) this.#host.show(next ? { ...next, elapsed } : null);
    if (wake < Infinity) this.#timer = this.#set(() => {
      this.#timer = null;
      this.#update();
    }, wake - now);
  }

  #cancel(): void {
    if (this.#timer !== null) this.#clear(this.#timer);
    this.#timer = null;
  }
}
