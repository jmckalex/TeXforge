// What the preview pane says while it has no page (renderer/preview-progress.ts): which words
// when, the failure, the quiet ends, the restart, the seconds, and that no spinner is ever left
// behind.

import { describe, expect, it } from 'vitest';

import type { Diagnostic, Status } from '@texforge/protocol';
import type { PagesShown, ProgressView } from '@texforge/preview/pane';
import { busyWords, ELAPSED_AFTER_MS, elapsedWords, KEEP_MAX_MS, MIN_BUSY_MS, PreviewProgress, SHOW_AFTER_MS, SILENT_MS } from '../src/renderer/preview-progress.ts';

const st = (phase: Status['phase'], extra: Partial<Status> = {}): Status => ({ type: 'status', epoch: 1, phase, current: 0, ...extra });

function harness(o: { hidden?: () => boolean } = {}) {
  let now = 1_000_000;
  let next = 1;
  const timers: Array<{ at: number; fn: () => void; id: number }> = [];
  const shown: Array<ProgressView | null> = [];
  const ran: string[] = [];
  const p = new PreviewProgress(
    { show: (v) => shown.push(v), problems: () => ran.push('problems'), log: () => ran.push('log') },
    {
      now: () => now,
      setTimer: (fn, ms) => {
        const t = { at: now + ms, fn, id: next++ };
        timers.push(t);
        return t.id;
      },
      clearTimer: (id) => {
        const i = timers.findIndex((t) => t.id === id);
        if (i >= 0) timers.splice(i, 1);
      },
      ...(o.hidden ? { hidden: o.hidden } : {}),
    },
  );
  const advance = (ms: number): void => {
    const end = now + ms;
    for (;;) {
      timers.sort((a, b) => a.at - b.at);
      const t = timers[0];
      if (!t || t.at > end) break;
      timers.shift();
      now = t.at;
      t.fn();
    }
    now = end;
  };
  const last = (): ProgressView | null => (shown.length ? shown[shown.length - 1]! : null);
  const title = (): string | null => last()?.title ?? null;
  return { p, shown, ran, advance, last, title, timers, open: () => p.document('/p\nmain.tex') };
}

describe('the words, by phase', () => {
  it('a first open, step by step: the session’s own messages, first-use and how long', () => {
    const fmt = busyWords(st('booting', { detail: 'building pdflatex.fmt, once for this TeX distribution (texlive 2025); this takes a few seconds' }), 'pdflatex');
    expect(fmt).toEqual({ title: 'Preparing LaTeX for its first use…', note: 'About 5 seconds. This happens once for each TeX installation; later opens start at once.' });
    expect(busyWords(st('booting', { detail: 'building lualatex.fmt, once for this TeX distribution (x)' }), 'lualatex').title).toBe('Preparing LuaLaTeX for its first use…');
    expect(busyWords(st('booting', { detail: 'opening the TeX distribution' }), 'pdflatex')).toEqual({ title: 'Starting the typesetter…', note: '' });
    expect(busyWords(st('booting', { detail: 'built pdflatex.fmt in 5.2 s' }), 'pdflatex').title).toBe('LaTeX is ready (prepared in 5.2 s)');
    expect(busyWords(st('typesetting'), 'pdflatex')).toEqual({ title: 'Typesetting…', note: 'The first page shows as soon as TeX has made it.' });
  });

  it('LuaLaTeX’s and XeLaTeX’s fonts, a face’s cache, Metafont, a tool, a figure, dvips', () => {
    const lua = busyWords(st('booting', { detail: "LuaLaTeX: preparing the font cache, once for this TeX distribution and the computer's fonts (the font name database and Latin Modern)" }), 'lualatex');
    expect(lua).toEqual({ title: 'Preparing LuaLaTeX’s fonts for their first use…', note: '10 to 30 seconds. This happens once; later opens start at once.' });
    expect(busyWords(st('booting', { detail: "LuaLaTeX: building the font name database of the TeX distribution and the computer's fonts (once; this can take a while)" }), 'lualatex').title).toBe('Preparing LuaLaTeX’s fonts for their first use…');
    const face = { detail: 'LuaLaTeX: building the font cache for lmroman10-regular (once per font: up to a second, a few for a large CJK or emoji font)' };
    expect(busyWords(st('booting', face), 'lualatex')).toEqual({ title: 'Preparing the font lmroman10-regular for its first use…', note: 'Once per font: up to a second, a few for a large CJK or emoji font.' });
    // while typesetting the status bar keeps this in its tooltip; the empty pane says it
    expect(busyWords(st('typesetting', face), 'lualatex').title).toBe('Preparing the font lmroman10-regular for its first use…');
    expect(busyWords(st('booting', { detail: "XeLaTeX: preparing the font list, once for this TeX distribution and the computer's fonts" }), 'xelatex')).toEqual({
      title: 'Preparing XeLaTeX’s fonts for their first use…',
      note: 'Up to half a minute. This happens once; later opens start at once.',
    });
    expect(busyWords(st('typesetting', { detail: 'XeLaTeX: reading the fonts in a folder that changed, for the font list' }), 'xelatex').title).toBe('Reading new fonts for XeLaTeX’s list of fonts…');
    expect(busyWords(st('typesetting', { detail: 'Making the font bbm10 (Metafont)' }), 'pdflatex')).toEqual({ title: 'Making the font bbm10 with Metafont…', note: 'Once for each font, in about a second; it is kept for later runs.' });
    expect(busyWords(st('settling', { detail: 'Making the fonts bbm10, bbm12 (Metafont)' }), 'pdflatex').title).toBe('Making the fonts bbm10, bbm12 with Metafont…');
    expect(busyWords(st('typesetting', { detail: 'running BibTeX' }), 'pdflatex').title).toBe('Running BibTeX…');
    expect(busyWords(st('settling', { detail: 'running makeindex' }), 'pdflatex').title).toBe('Making the index…');
    expect(busyWords(st('typesetting', { detail: 'Making TikZ figures: 1 of 3' }), 'pdflatex').title).toBe('Making TikZ figures (1 of 3)…');
    expect(busyWords(st('typesetting', { current: 0, total: 3, detail: 'dvips: converting page 1 of 3' }), 'latex')).toEqual({ title: 'Making PDF pages with dvips…', note: 'About a tenth of a second a page.' });
  });

  it('the seconds', () => {
    expect(elapsedWords(5_400)).toBe('5 s');
    expect(elapsedWords(59_999)).toBe('59 s');
    expect(elapsedWords(65_000)).toBe('1 min 05 s');
  });
});

describe('the panel over an empty preview', () => {
  it('a first open: nothing for a moment, then a spinner whose words follow the session, the seconds after 5 s, gone with the first page', () => {
    const { p, shown, advance, last, title, open } = harness();
    open();
    advance(SHOW_AFTER_MS - 1);
    expect(shown).toEqual([]);
    advance(1);
    expect(last()).toMatchObject({ tone: 'busy', title: 'Starting the typesetter…', elapsed: '', actions: [] });
    p.status(st('booting', { detail: 'building pdflatex.fmt, once for this TeX distribution (texlive 2025)' }), 'pdflatex');
    expect(last()).toMatchObject({ title: 'Preparing LaTeX for its first use…', note: expect.stringContaining('About 5 seconds') });
    advance(ELAPSED_AFTER_MS - SHOW_AFTER_MS - 1);
    expect(last()!.elapsed).toBe('');
    advance(1);
    expect(last()!.elapsed).toBe('5 s');
    advance(1000);
    expect(last()!.elapsed).toBe('6 s');
    p.status(st('booting', { detail: 'built pdflatex.fmt in 5.2 s' }), 'pdflatex');
    // the engine's own start after it: the words stay
    p.status(st('booting'), 'pdflatex');
    expect(title()).toBe('LaTeX is ready (prepared in 5.2 s)');
    p.status(st('typesetting'), 'pdflatex');
    expect(title()).toBe('Typesetting…');
    // the first page arrives: kept until it is drawn, then gone at once
    p.pages('drawing');
    advance(100);
    expect(last()).toMatchObject({ tone: 'busy' });
    p.pages('shown');
    expect(last()).toBeNull();
    const n = shown.length;
    advance(60_000);
    expect(shown.length).toBe(n);
  });

  it('a quick open never shows it; nor does a kept document whose pages come back', () => {
    const { p, shown, advance, open } = harness();
    open();
    p.status(st('booting'), 'pdflatex');
    p.status(st('typesetting'), 'pdflatex');
    advance(200);
    p.pages('drawing');
    advance(100);
    p.pages('shown');
    advance(5000);
    expect(shown).toEqual([]);
    // another document, kept: the panes are cleared and its pages replayed at once, its last
    // status a failure (after some pages)
    p.document('/p\nslides.tex');
    p.switched();
    p.status(st('failed', { detail: 'fatal error', current: 3 }), 'pdflatex');
    p.pages('drawing');
    advance(80);
    p.pages('shown');
    advance(5000);
    expect(shown).toEqual([]);
  });

  it('a run that stops before its first page: a summary, its first error, and a way to Problems and the log', () => {
    const { p, ran, advance, last, open } = harness();
    open();
    p.status(st('typesetting'), 'pdflatex');
    advance(SHOW_AFTER_MS);
    expect(last()!.tone).toBe('busy');
    const errors: Diagnostic[] = [
      { severity: 'warning', kind: 'latex', message: 'Label(s) may have changed' },
      { severity: 'error', kind: 'tex', message: 'File `chapter1.tex\' not found', file: 'main.tex', line: 4, fatal: true },
    ];
    p.errors(errors);
    p.status(st('failed', { detail: 'Emergency stop' }), 'pdflatex');
    // the spinner stays its moment first
    expect(last()!.tone).toBe('busy');
    advance(MIN_BUSY_MS);
    expect(last()).toMatchObject({ tone: 'error', title: 'Stopped: Emergency stop', note: 'File `chapter1.tex\' not found (main.tex, line 4)', elapsed: '' });
    expect(last()!.actions.map((a) => a.label)).toEqual(['Show Problems', 'Show Log']);
    for (const a of last()!.actions) a.run();
    expect(ran).toEqual(['problems', 'log']);
  });

  it('typing in a document that stops before its first page does not blink between the failure and a spinner', () => {
    const { p, shown, advance, last, open } = harness();
    open();
    p.status(st('failed', { detail: 'fatal error' }), 'pdflatex');
    expect(last()).toMatchObject({ tone: 'error', title: 'Stopped by an error' });
    const n = shown.length;
    for (let i = 0; i < 40; i++) {
      p.status(st('typesetting', { epoch: 2 + i }), 'pdflatex');
      advance(60 + (i % 5) * 50);
      p.status(st('failed', { epoch: 2 + i, detail: 'fatal error' }), 'pdflatex');
      advance(40);
    }
    expect(shown.length).toBe(n);
    // a long run after the fix: the spinner, its seconds counted from the run's start
    p.status(st('typesetting', { epoch: 100 }), 'pdflatex');
    advance(SHOW_AFTER_MS);
    expect(last()).toMatchObject({ tone: 'busy', title: 'Typesetting…', elapsed: '' });
    advance(ELAPSED_AFTER_MS - SHOW_AFTER_MS);
    expect(last()!.elapsed).toBe('5 s');
    p.pages('drawing');
    p.pages('shown');
    expect(last()).toBeNull();
  });

  it('a summary in the session’s words with the error in it gives only the place on its second line', () => {
    const { p, last, open } = harness();
    open();
    p.errors([{ severity: 'error', kind: 'tex', message: 'File `chapter-one.tex\' not found', file: 'main.tex', line: 3, fatal: true }]);
    p.status(st('failed', { detail: 'pdfTeX stopped: File `chapter-one.tex\' not found' }), 'pdflatex');
    expect(last()).toMatchObject({ tone: 'error', title: 'pdfTeX stopped: File `chapter-one.tex\' not found', note: 'In main.tex, line 3.' });
  });

  it('a failure with no spinner before it (the session could not start) shows at once', () => {
    const { p, last, open } = harness();
    open();
    p.errors([{ severity: 'error', kind: 'tool', message: 'no TeX Live found' }]);
    p.status(st('failed', { epoch: 0, detail: 'no TeX distribution' }), 'pdflatex');
    expect(last()).toMatchObject({ tone: 'error', title: 'No TeX installation found', note: 'no TeX Live found' });
  });

  it('a run that ends with no pages, and a project with no document: a quiet line, no spinner', () => {
    const { p, advance, last, open } = harness();
    open();
    p.status(st('typesetting'), 'pdflatex');
    advance(SHOW_AFTER_MS + MIN_BUSY_MS);
    p.status(st('settled', { current: 0, total: 0 }), 'pdflatex');
    expect(last()).toMatchObject({ tone: 'quiet', title: 'No pages of output', actions: [] });
    p.document(null);
    expect(last()).toMatchObject({ tone: 'quiet', title: 'No document to typeset' });
  });

  it('nothing while the window does not know its project yet (no quiet line flashes as it opens), nor behind the welcome screen', () => {
    const { p, shown, advance } = harness();
    advance(10_000);
    expect(shown).toEqual([]);
    p.document(undefined);
    advance(10_000);
    expect(shown).toEqual([]);
  });

  it('the core restarting, and a session that has not spoken yet, are said', () => {
    const { p, advance, last, open } = harness();
    p.core({ state: 'up', generation: 1, pid: 1 });
    open();
    advance(SHOW_AFTER_MS);
    expect(last()).toMatchObject({ title: 'Starting the typesetter…', note: '' });
    advance(SILENT_MS - SHOW_AFTER_MS);
    expect(last()!.note).toBe('Waiting for the typesetter, which may be busy with another document.');
    p.status(st('booting', { detail: 'opening the TeX distribution' }), 'pdflatex');
    p.status(st('typesetting'), 'pdflatex');
    p.core({ state: 'down', generation: 1, code: 9, restartInMs: 500 });
    expect(last()).toMatchObject({ tone: 'busy', title: 'The typesetter stopped; starting it again…', note: 'Your text is safe.' });
    p.core({ state: 'starting', generation: 2 });
    p.core({ state: 'up', generation: 2, pid: 2 });
    expect(last()).toMatchObject({ title: 'Starting the typesetter again…' });
    p.status(st('booting', { epoch: 5 }), 'pdflatex');
    expect(last()!.title).toBe('Starting the typesetter…');
    // the seconds go on from the first open: the user has waited that long
    expect(last()!.elapsed).toBe(elapsedWords(SILENT_MS));
  });

  it('no seconds counted while the window is hidden; they come back with it', () => {
    let hidden = false;
    const { p, shown, advance, last, open } = harness({ hidden: () => hidden });
    open();
    p.status(st('booting', { detail: 'building pdflatex.fmt, once' }), 'pdflatex');
    advance(SHOW_AFTER_MS);
    hidden = true;
    advance(1);
    p.visibility();
    const n = shown.length;
    advance(20_000);
    expect(shown.length).toBe(n);
    hidden = false;
    p.visibility();
    expect(last()!.elapsed).toBe('20 s');
  });

  it('pages on their way keep the panel, but not for ever', () => {
    const { p, advance, last, open } = harness();
    open();
    p.status(st('typesetting'), 'pdflatex');
    advance(SHOW_AFTER_MS);
    p.pages('drawing');
    advance(KEEP_MAX_MS - 1);
    expect(last()!.tone).toBe('busy');
    advance(1);
    expect(last()).toBeNull();
    // a settled status with pages, and none ever arrives
    p.pages('empty');
    p.status(st('typesetting', { epoch: 3 }), 'pdflatex');
    advance(SHOW_AFTER_MS);
    expect(last()!.tone).toBe('busy');
    p.status(st('settled', { epoch: 3, current: 2, total: 2 }), 'pdflatex');
    advance(KEEP_MAX_MS);
    expect(last()).toBeNull();
  });

  it('another document shown: what was shown for the last one goes at once', () => {
    const { p, advance, last, open } = harness();
    open();
    p.status(st('failed', { detail: 'fatal error' }), 'pdflatex');
    expect(last()!.tone).toBe('error');
    p.document('/p\nother.tex');
    expect(last()).toBeNull();
    advance(SHOW_AFTER_MS);
    expect(last()).toMatchObject({ title: 'Starting the typesetter…' });
  });

  it('no spinner is ever left behind: whatever came before, a page, a failure or no pages ends it', () => {
    // a seeded walk through every input, then one of the endings
    let seed = 12345;
    const rand = (n: number): number => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed % n;
    };
    const statuses: Status[] = [
      st('booting', { detail: 'opening the TeX distribution' }),
      st('booting', { detail: 'building pdflatex.fmt, once' }),
      st('booting', { detail: 'LuaLaTeX: preparing the font cache, once' }),
      st('typesetting'),
      st('typesetting', { detail: 'running BibTeX' }),
      st('settling', { detail: 'pass 2' }),
      st('failed', { detail: 'fatal error' }),
      st('settled', { current: 2, total: 2 }),
      st('settled', { current: 0, total: 0 }),
    ];
    const pages: PagesShown[] = ['empty', 'drawing', 'shown'];
    for (let run = 0; run < 300; run++) {
      const { p, shown, advance, last, open } = harness();
      open();
      for (let k = 0, steps = 1 + rand(25); k < steps; k++) {
        switch (rand(6)) {
          case 0:
          case 1:
            p.status({ ...statuses[rand(statuses.length)]!, epoch: k }, 'pdflatex');
            break;
          case 2:
            p.pages(pages[rand(3)]!);
            break;
          case 3:
            p.core(rand(2) ? { state: 'down', generation: k, code: 1, restartInMs: 10 } : { state: 'up', generation: k, pid: 1 });
            break;
          case 4:
            p.switched();
            break;
          default:
            p.errors(rand(2) ? [{ severity: 'error', kind: 'tex', message: `error ${k}`, fatal: true }] : []);
        }
        advance(rand(1200));
      }
      p.core({ state: 'up', generation: 99, pid: 1 });
      const ending = rand(3);
      if (ending === 0) {
        p.pages('drawing');
        p.pages('shown');
      } else if (ending === 1) {
        p.pages('empty');
        p.status(st('failed', { epoch: 1000, detail: 'fatal error' }), 'pdflatex');
      } else {
        p.pages('empty');
        p.status(st('settled', { epoch: 1000, current: 0, total: 0 }), 'pdflatex');
      }
      advance(MIN_BUSY_MS + KEEP_MAX_MS);
      const end = last();
      if (ending === 0) expect(end, `run ${run}`).toBeNull();
      else expect(end?.tone, `run ${run}`).toBe(ending === 1 ? 'error' : 'quiet');
      // and it stays so: nothing more is shown, no seconds tick on
      const n = shown.length;
      advance(30_000);
      expect(shown.length, `run ${run}`).toBe(n);
    }
  });
});
