/**
 * What the session is doing, in a writer's words (docs/11 §5), and a presenter that keeps the
 * status bar still while the user types.
 *
 * The session reports `typesetting` after every keystroke and `settled` a few milliseconds
 * later. Shown as they come, the status bar would blink on every key. So busy states are shown
 * only once they have lasted a moment (`busyDelayMs`): a keystroke's quick re-typesetting never
 * reaches the screen, while a pass over a long book or a first format build does. Idle and
 * failed states are shown at once, except that a busy state, once shown, stays at least
 * `minBusyMs`: a pass that took just longer than the delay does not flash its words (docs/08 §4:
 * nothing may appear and disappear within one keystroke's round trip).
 *
 * The pages field is the document's page count, never the count of pages already current: that
 * starts again from the edited page with every keystroke, so it would flicker while typing. How
 * far a pass has got is in the tooltip. No DOM here.
 */

import type { DocumentEngine as EngineName, Status } from '@texforge/protocol';

export type Tone = 'idle' | 'busy' | 'warning' | 'error';

export interface StatusWords {
  /** The phase field: "Up to date", "Typesetting…", "Preparing LaTeX for its first use…". */
  text: string;
  /** The pages field: "6 pages", "3 of 6 pages current". */
  pages: string;
  tone: Tone;
  /** A longer explanation, for the tooltip. */
  title: string;
  /** The protocol phase it came from (tests read it from `data-phase`). */
  phase: Status['phase'];
  /** A format build in progress: the presenter adds the seconds it has taken. */
  counting?: boolean;
  /**
   * For the preview pane, which has room for two lines while it has no page (preview-progress.ts):
   * `text` without its estimate in brackets, and a line on how often and how long ("About 5
   * seconds. This happens once …"). Absent: the pane shows `text` alone.
   */
  lead?: string;
  note?: string;
}

/** The session's engine names, as a writer knows them. */
const ENGINE_LABELS: Record<string, string> = { pdflatex: 'pdfLaTeX', lualatex: 'LuaLaTeX', xelatex: 'XeLaTeX', latex: 'LaTeX (dvips)', pdftex: 'pdfTeX', luatex: 'LuaTeX', xetex: 'XeTeX', context: 'ConTeXt' };

function engineLabel(engine: EngineName | undefined): string {
  return engine === 'pdftex' || engine === 'luatex' || engine === 'xetex' ? 'plain TeX' : engine === 'lualatex' ? 'LuaLaTeX' : engine === 'xelatex' ? 'XeLaTeX' : engine === 'latex' ? 'LaTeX (dvips)' : engine === 'context' ? 'ConTeXt' : 'LaTeX';
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}

/** Roughly how long the first-use steps take (measured on an Apple silicon Mac, 2026-12-18: formats 5.2–5.7 s, LuaLaTeX's fonts 11 s, XeLaTeX's list 2 s; Intel under Rosetta 19 s for XeLaTeX's list). */
const FORMAT_ABOUT = 'about 5 seconds';
const LUA_FONTS_ABOUT = '10 to 30 seconds';
const XE_FONTS_ABOUT = 'up to half a minute';
const ONCE_PER_TEX = 'This happens once for each TeX installation; later opens start at once.';
const ONCE = 'This happens once; later opens start at once.';

const sentence = (s: string): string => s[0]!.toUpperCase() + s.slice(1);

/**
 * Words for a piece of work a status's detail names while a run goes on (core: conductor.ts,
 * font-work.ts, figure-work.ts, luatex-var.ts; the run's tools): the status bar shows them while the
 * session settles, the preview pane also while it typesets towards its first page. Null for any
 * other detail.
 */
export function workWords(detail: string): { text: string; note?: string } | null {
  if (/^dvips: converting page/.test(detail)) return { text: 'Making PDF pages with dvips…', note: 'About a tenth of a second a page.' };
  const mf = /^Making the fonts? (.+) \(Metafont\)$/.exec(detail);
  if (mf) return { text: `Making the font${mf[1]!.includes(',') ? 's' : ''} ${mf[1]} with Metafont…`, note: 'Once for each font, in about a second; it is kept for later runs.' };
  const figures = /^Making TikZ figures: (\d+ of \d+)/.exec(detail);
  if (figures) return { text: `Making TikZ figures (${figures[1]})…` };
  const face = /^Lua(?:La)?TeX: building the font cache for (\S+)(?: \((.*)\))?/.exec(detail);
  if (face) return { text: `Preparing the font ${face[1]} for its first use…`, ...(face[2] ? { note: `${sentence(face[2])}.` } : {}) };
  if (/^XeLaTeX: reading the fonts in /.test(detail)) return { text: 'Reading new fonts for XeLaTeX’s list of fonts…' };
  if (/biber/i.test(detail)) return { text: 'Running Biber…' };
  if (/bibtex/i.test(detail)) return { text: 'Running BibTeX…' };
  if (/citeproc/i.test(detail)) return { text: 'Making the CSL bibliography…' };
  if (/makeindex|index/i.test(detail)) return { text: 'Making the index…' };
  return null;
}

/** The words for one status message. */
/**
 * A failed run's detail for the bar. The session says in its own words what stopped
 * (docs/03, "When the engine stops": `pdfTeX stopped: …`, `LuaTeX stopped: …`, `the engine
 * crashed: …`, `the engine ran out of memory`, `stopped: the document seems to be in an endless
 * loop`): shown as it is, capitalised (an engine's name keeps its own capitals), with
 * `Stopped:` in front only when the detail does not already say so.
 */
export function stoppedWords(detail: string): string {
  if (!/\b(stopped|crashed|ran out of memory)\b/i.test(detail)) return `Stopped: ${detail}`;
  return /^[a-z]+\b/.test(detail) ? detail[0]!.toUpperCase() + detail.slice(1) : detail;
}

export function describeStatus(m: Status, engine?: EngineName): StatusWords {
  const detail = m.detail ?? '';
  const total = m.total;
  // busy: the page count if known (else the presenter keeps what it shows); progress in the tooltip
  const pagesBusy = total !== undefined && total > 0 ? plural(total, 'page') : '';
  const progress = total !== undefined && total > 0 ? `${m.current} of ${plural(total, 'page')} current` : m.current > 0 ? `${plural(m.current, 'page')} current` : '';
  const base = { phase: m.phase, title: [detail, m.phase === 'typesetting' || m.phase === 'settling' || m.phase === 'installing' ? progress : ''].filter(Boolean).join(' · ') };
  switch (m.phase) {
    case 'booting': {
      if (/^building /.test(detail)) {
        const lead = `Preparing ${engineLabel(engine)} for its first use`;
        return {
          ...base,
          text: `${lead} (${FORMAT_ABOUT})…`,
          pages: '',
          tone: 'busy',
          title: `${detail}. ${ONCE_PER_TEX}`,
          counting: true,
          lead: `${lead}…`,
          note: `${sentence(FORMAT_ABOUT)}. ${ONCE_PER_TEX}`,
        };
      }
      const built = /^built (\S+?)\.fmt in ([\d.]+) s/.exec(detail);
      if (built) return { ...base, text: `${engineLabel(engine)} is ready (prepared in ${built[2]} s)`, pages: '', tone: 'busy' };
      // LuaLaTeX's (or plain LuaTeX's) font cache (core's luatex-var.ts): the names database is one
      // long step, during which every window waits; the words say so and the seconds are counted.
      const lua = /^(LuaLaTeX|LuaTeX): /.exec(detail)?.[1] ?? 'LuaLaTeX';
      if (/^Lua(?:La)?TeX: (preparing the font cache|building the font name database)/.test(detail)) {
        const lead = `Preparing ${lua}’s fonts for their first use`;
        return { ...base, text: `${lead} (${LUA_FONTS_ABOUT})…`, pages: '', tone: 'busy', title: `${detail}. ${ONCE}`, counting: true, lead: `${lead}…`, note: `${sentence(LUA_FONTS_ABOUT)}. ${ONCE}` };
      }
      if (/^Lua(?:La)?TeX: the computer's fonts have changed/.test(detail)) {
        const lead = `Your fonts have changed: updating ${lua}’s list of fonts`;
        return { ...base, text: `${lead} (a few seconds)…`, pages: '', tone: 'busy', counting: true, lead: `${lead}…`, note: 'A few seconds.' };
      }
      const ready = /^Lua(?:La)?TeX: (font cache ready|font name database up to date) in ([\d.]+) s/.exec(detail);
      if (ready) return { ...base, text: `${lua}’s fonts are ready (prepared in ${ready[2]} s)`, pages: '', tone: 'busy' };
      // XeLaTeX's list of fonts (core's xetex-var.ts): made in a thread of its own, so only this
      // document waits for it.
      if (/^XeLaTeX: preparing the font list/.test(detail)) {
        return { ...base, text: 'Preparing XeLaTeX’s fonts for their first use…', pages: '', tone: 'busy', title: `${detail}. ${ONCE}`, counting: true, note: `${sentence(XE_FONTS_ABOUT)}. ${ONCE}` };
      }
      if (/^XeLaTeX: the computer's fonts have changed/.test(detail)) {
        return { ...base, text: 'Your fonts have changed: updating XeLaTeX’s list of fonts…', pages: '', tone: 'busy', counting: true, note: 'A few seconds.' };
      }
      const xeReady = /^XeLaTeX: (font list ready|font list up to date) in ([\d.]+) s/.exec(detail);
      if (xeReady) return { ...base, text: `XeLaTeX’s fonts are ready (prepared in ${xeReady[2]} s)`, pages: '', tone: 'busy' };
      // a face's font cache, a folder of fonts read again
      const work = workWords(detail);
      if (work) return { ...base, text: work.text, pages: '', tone: 'busy', ...(work.note ? { note: work.note } : {}) };
      return { ...base, text: 'Starting the typesetter…', pages: '', tone: 'busy' };
    }
    case 'typesetting': {
      // While typing, only the dvips route's last pages are named: a face's font cache, a tool's
      // run and the like are in the tooltip (they come and go with the keys). The preview pane
      // names them while it waits for its first page (preview-progress.ts).
      const dvips = /^dvips: converting page/.test(detail) ? workWords(detail) : null;
      if (dvips) return { ...base, text: dvips.text, pages: pagesBusy, tone: 'busy', ...(dvips.note ? { note: dvips.note } : {}) };
      return { ...base, text: 'Typesetting…', pages: pagesBusy, tone: 'busy' };
    }
    case 'settling': {
      const work = workWords(detail);
      if (work) return { ...base, text: work.text, pages: pagesBusy, tone: 'busy', ...(work.note ? { note: work.note } : {}) };
      const pass = /pass (\d+)/.exec(detail);
      return { ...base, text: `Updating cross-references${pass ? ` (pass ${pass[1]})` : ''}…`, pages: pagesBusy, tone: 'busy' };
    }
    case 'settled': {
      const pages = total !== undefined ? plural(total, 'page') : m.current > 0 ? plural(m.current, 'page') : '';
      const unconverged = /^did not converge: (.*)$/.exec(detail);
      if (unconverged) {
        return { ...base, text: 'Up to date, but references keep changing', pages, tone: 'warning', title: `LaTeX gave different results on every pass (${unconverged[1]}); the pages are those of the last pass.` };
      }
      const ms = m.ms?.pass;
      return { ...base, text: 'Up to date', pages, tone: 'idle', title: ms !== undefined ? `Last pass ${Math.round(ms)} ms` : '' };
    }
    case 'failed': {
      if (/no TeX distribution/i.test(detail) || detail === 'no TeX Live') return { ...base, text: 'No TeX installation found', pages: '', tone: 'error' };
      if (/^no engine$/i.test(detail)) return { ...base, text: 'The typesetting engine is missing', pages: '', tone: 'error' };
      const refused = /^(\w+) is not available\b/.exec(detail);
      if (refused) return { ...base, text: `${ENGINE_LABELS[refused[1]!.toLowerCase()] ?? refused[1]} preview is not available yet`, pages: '', tone: 'error' };
      if (/format .* failed/i.test(detail)) return { ...base, text: `${engineLabel(engine)} could not be prepared`, pages: '', tone: 'error' };
      if (/internal error/i.test(detail)) return { ...base, text: 'The typesetter failed (internal error)', pages: '', tone: 'error' };
      return { ...base, text: detail && detail !== 'fatal error' ? stoppedWords(detail) : 'Stopped by an error', pages: pagesBusy, tone: 'error' };
    }
    case 'installing':
      return { ...base, text: `Installing ${detail || 'a package'}…`, pages: pagesBusy, tone: 'busy' };
  }
}

export interface PresenterOptions {
  /** How long a busy state must last before it is shown (ms). */
  busyDelayMs?: number;
  /** How long a busy state, once shown, stays at least (ms). */
  minBusyMs?: number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (t: unknown) => void;
  now?: () => number;
}

/** Shows status words, holding busy ones back for a moment (see the file comment). */
export class StatusPresenter {
  readonly #show: (w: StatusWords) => void;
  readonly #delay: number;
  readonly #minBusy: number;
  /** When the busy state on screen was first shown (null: not busy). */
  #busySince: number | null = null;
  /** An idle or failed state waiting for the busy one on screen to have stayed `minBusyMs`. */
  #after: { words: StatusWords; timer: unknown } | null = null;
  readonly #set: (fn: () => void, ms: number) => unknown;
  readonly #clear: (t: unknown) => void;
  readonly #now: () => number;
  #shown: StatusWords | null = null;
  #pending: { words: StatusWords; timer: unknown } | null = null;
  #counter: { timer: unknown; since: number } | null = null;

  constructor(show: (w: StatusWords) => void, options: PresenterOptions = {}) {
    this.#show = show;
    this.#delay = options.busyDelayMs ?? 400;
    this.#minBusy = options.minBusyMs ?? 600;
    this.#set = options.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    this.#clear = options.clearTimer ?? ((t) => clearTimeout(t as ReturnType<typeof setTimeout>));
    this.#now = options.now ?? (() => Date.now());
  }

  /** What is on screen. */
  get shown(): StatusWords | null {
    return this.#shown;
  }

  update(w: StatusWords): void {
    const quick = w.phase === 'typesetting' || w.phase === 'settling';
    // a busy state whose page count is not known keeps the count on screen
    if ((w.tone === 'busy' || w.phase === 'failed') && w.pages === '' && !w.counting && w.phase !== 'booting' && this.#shown && this.#shown.pages !== '' && !this.#shown.counting) w = { ...w, pages: this.#shown.pages };
    if (w.tone !== 'busy' && this.#busySince !== null && this.#shown?.tone === 'busy') {
      // the busy words on screen stay their minimum time, then this
      const wait = this.#busySince + this.#minBusy - this.#now();
      if (wait > 0) {
        this.#cancelPending();
        if (this.#after) {
          this.#after.words = w;
          return;
        }
        const after = {
          words: w,
          timer: this.#set(() => {
            if (this.#after !== after) return;
            this.#after = null;
            this.#display(after.words);
          }, wait),
        };
        this.#after = after;
        return;
      }
    }
    if (w.tone === 'busy') this.#cancelAfter();
    if (!quick || this.#shown?.tone === 'busy' || this.#shown === null) {
      // idle, failed, booting: at once; and a busy state that follows one already shown
      this.#cancelPending();
      this.#cancelAfter();
      this.#display(w);
      return;
    }
    if (this.#pending) {
      this.#pending.words = w;
      return;
    }
    const pending = {
      words: w,
      timer: this.#set(() => {
        if (this.#pending !== pending) return;
        this.#pending = null;
        this.#display(pending.words);
      }, this.#delay),
    };
    this.#pending = pending;
  }

  dispose(): void {
    this.#cancelPending();
    this.#cancelAfter();
    this.#stopCounter();
  }

  #cancelAfter(): void {
    if (this.#after) this.#clear(this.#after.timer);
    this.#after = null;
  }

  #cancelPending(): void {
    if (this.#pending) this.#clear(this.#pending.timer);
    this.#pending = null;
  }

  #display(w: StatusWords): void {
    if (w.counting) {
      if (!this.#counter) this.#startCounter();
    } else this.#stopCounter();
    const same = this.#shown && this.#shown.text === w.text && this.#shown.pages === w.pages && this.#shown.tone === w.tone && this.#shown.title === w.title && this.#shown.phase === w.phase;
    if (w.tone !== 'busy') this.#busySince = null;
    else if (this.#busySince === null || this.#shown?.tone !== 'busy') this.#busySince = this.#now();
    this.#shown = w;
    if (!same) this.#show(w);
  }

  #startCounter(): void {
    const since = this.#now();
    const tick = (): void => {
      const s = this.#shown;
      if (!this.#counter || !s?.counting) return;
      const secs = Math.floor((this.#now() - since) / 1000);
      this.#show({ ...s, pages: secs > 0 ? `${secs} s` : '' });
      this.#counter.timer = this.#set(tick, 1000);
    };
    this.#counter = { since, timer: this.#set(tick, 1000) };
  }

  #stopCounter(): void {
    if (this.#counter) this.#clear(this.#counter.timer);
    this.#counter = null;
  }
}
