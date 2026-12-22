// The status bar in a writer's words, kept still while typing; the outline's current section.

import { describe, expect, it } from 'vitest';

import type { Status } from '@texforge/protocol';
import { currentSection, effectiveWrap, headingText } from '../src/renderer/outline.ts';
import { describeStatus, StatusPresenter, type StatusWords } from '../src/renderer/status-words.ts';

const st = (phase: Status['phase'], extra: Partial<Status> = {}): Status => ({ type: 'status', epoch: 1, phase, current: 0, ...extra });

describe('describeStatus', () => {
  it('says what is happening in words, not protocol', () => {
    expect(describeStatus(st('booting', { detail: 'opening the TeX distribution' })).text).toBe('Starting the typesetter…');
    const fmt = describeStatus(st('booting', { detail: 'building pdflatex.fmt (first use of this TeX installation)' }), 'pdflatex');
    expect(fmt.text).toMatch(/Preparing LaTeX for its first use/);
    expect(fmt.counting).toBe(true);
    expect(describeStatus(st('booting', { detail: 'built pdflatex.fmt in 5.6 s' })).text).toMatch(/ready \(prepared in 5\.6 s\)/);
    // the page count, not the pages already current (that starts again with every key); progress in the tooltip
    expect(describeStatus(st('typesetting', { current: 3, total: 6 }))).toMatchObject({ pages: '6 pages', title: '3 of 6 pages current' });
    expect(describeStatus(st('settling', { detail: 'pass 2' })).text).toBe('Updating cross-references (pass 2)…');
    expect(describeStatus(st('settling', { detail: 'bibtex' })).text).toBe('Running BibTeX…');
    expect(describeStatus(st('settling', { detail: 'biber' })).text).toBe('Running Biber…');
    // what the session makes while it settles, named (they read as cross-references before)
    expect(describeStatus(st('settling', { detail: 'Making TikZ figures: 2 of 5' })).text).toBe('Making TikZ figures (2 of 5)…');
    expect(describeStatus(st('settling', { detail: 'Making the font bbm10 (Metafont)' })).text).toBe('Making the font bbm10 with Metafont…');
    expect(describeStatus(st('settling', { detail: 'running BibTeX' })).text).toBe('Running BibTeX…');
    // The latex route: the run is done, its last pages are being made into PDF.
    expect(describeStatus(st('typesetting', { current: 2, total: 3, detail: 'dvips: converting page 3 of 3' }))).toMatchObject({ text: 'Making PDF pages with dvips…', pages: '3 pages' });
    expect(describeStatus(st('failed', { detail: 'latex is not available' }), 'latex').text).toBe('LaTeX (dvips) preview is not available yet');
    expect(describeStatus(st('settled', { current: 6, total: 6, ms: { pass: 12 } }))).toMatchObject({ text: 'Up to date', pages: '6 pages', tone: 'idle' });
    expect(describeStatus(st('settled', { current: 1, total: 1 })).pages).toBe('1 page');
    expect(describeStatus(st('settled', { total: 3, detail: 'did not converge: page numbers' })).tone).toBe('warning');
  });

  it('says why a first LuaLaTeX open waits, and counts the seconds', () => {
    const names = describeStatus(st('booting', { detail: "LuaLaTeX: preparing the font cache, once for this TeX distribution and the computer's fonts (the font name database and Latin Modern)" }), 'lualatex');
    expect(names.text).toBe('Preparing LuaLaTeX’s fonts for their first use (10 to 30 seconds)…');
    // the preview pane's two lines (preview-progress.ts): the words, then how often and how long
    expect(names).toMatchObject({ lead: 'Preparing LuaLaTeX’s fonts for their first use…', note: '10 to 30 seconds. This happens once; later opens start at once.' });
    expect(names.counting).toBe(true);
    expect(describeStatus(st('booting', { detail: "LuaLaTeX: building the font name database of the TeX distribution and the computer's fonts (once; this can take a while)" })).counting).toBe(true);
    const changed = describeStatus(st('booting', { detail: "LuaLaTeX: the computer's fonts have changed; bringing the font name database up to date" }));
    expect(changed.text).toMatch(/fonts have changed/);
    expect(changed.counting).toBe(true);
    expect(describeStatus(st('booting', { detail: 'LuaLaTeX: building the font cache for lmroman10-regular (once per font: up to a second, a few for a large CJK or emoji font)' })).text).toBe('Preparing the font lmroman10-regular for its first use…');
    // plain LuaTeX's own cache tree, in the same words with its own name
    expect(describeStatus(st('booting', { detail: "LuaTeX: preparing the font cache, once for this TeX distribution (the font name database and Latin Modern)" }), 'luatex').text).toBe('Preparing LuaTeX’s fonts for their first use (10 to 30 seconds)…');
    expect(describeStatus(st('booting', { detail: 'LuaTeX: font cache ready in 11.0 s' }), 'luatex').text).toBe('LuaTeX’s fonts are ready (prepared in 11.0 s)');
    expect(describeStatus(st('booting', { detail: 'LuaTeX: building the font cache for lmroman10-regular (once per font: up to a second, a few for a large CJK or emoji font)' })).text).toBe('Preparing the font lmroman10-regular for its first use…');
    expect(describeStatus(st('booting', { detail: 'LuaLaTeX: font name database up to date in 5.7 s' })).text).toMatch(/ready \(prepared in 5\.7 s\)/);
    // While typesetting a face's cache is in the tooltip only.
    expect(describeStatus(st('typesetting', { detail: 'LuaLaTeX: building the font cache for x (once per font)' })).text).toBe('Typesetting…');
  });

  it('names failures plainly', () => {
    expect(describeStatus(st('failed', { detail: 'no TeX distribution' }))).toMatchObject({ text: 'No TeX installation found', tone: 'error' });
    expect(describeStatus(st('failed', { detail: 'no TeX Live' }))).toMatchObject({ text: 'No TeX installation found', tone: 'error' });
    expect(describeStatus(st('failed', { detail: 'lualatex is not available yet (M9)' })).text).toBe('LuaLaTeX preview is not available yet');
    expect(describeStatus(st('failed', { detail: 'fatal error' })).text).toBe('Stopped by an error');
    expect(describeStatus(st('failed', { detail: 'Emergency stop' })).text).toBe('Stopped: Emergency stop');
  });

  it('shows the session’s own words for a stop, capitalised, without a second “Stopped:”', () => {
    const words = (detail: string): string => describeStatus(st('failed', { detail })).text;
    expect(words('pdfTeX stopped: TeX capacity exceeded, sorry [input stack size=10000]')).toBe('pdfTeX stopped: TeX capacity exceeded, sorry [input stack size=10000]');
    expect(words('LuaTeX stopped: ./fig.jpg: reading JPEG image failed (no marker found)')).toBe('LuaTeX stopped: ./fig.jpg: reading JPEG image failed (no marker found)');
    expect(words('the engine crashed (WebAssembly trap: memory access out of bounds)')).toBe('The engine crashed (WebAssembly trap: memory access out of bounds)');
    expect(words('the engine ran out of memory')).toBe('The engine ran out of memory');
    expect(words('stopped: the document seems to be in an endless loop')).toBe('Stopped: the document seems to be in an endless loop');
    expect(words('pdfTeX stopped (exit status 1) without saying why; the end of the terminal is in the log')).toMatch(/^pdfTeX stopped \(exit status 1\)/);
  });
});

describe('StatusPresenter', () => {
  function harness() {
    let now = 0;
    const timers: Array<{ at: number; fn: () => void; id: number }> = [];
    let next = 1;
    const shown: StatusWords[] = [];
    const p = new StatusPresenter((w) => shown.push(w), {
      busyDelayMs: 400,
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
    });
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
    return { p, shown, advance };
  }

  it('does not flicker on keystrokes: a quick typeset never reaches the screen', () => {
    const { p, shown, advance } = harness();
    p.update(describeStatus(st('settled', { current: 6, total: 6 })));
    expect(shown.map((w) => w.text)).toEqual(['Up to date']);
    for (let i = 0; i < 50; i++) {
      p.update(describeStatus(st('typesetting', { current: 5, total: 6 })));
      advance(30);
      p.update(describeStatus(st('settled', { current: 6, total: 6 })));
      advance(70);
    }
    expect(shown.map((w) => w.text)).toEqual(['Up to date']);
  });

  it('shows a long pass once it has lasted a moment', () => {
    const { p, shown, advance } = harness();
    p.update(describeStatus(st('settled', { total: 300 })));
    p.update(describeStatus(st('typesetting', { current: 10, total: 300 })));
    advance(399);
    expect(shown).toHaveLength(1);
    advance(1);
    expect(shown.at(-1)!.text).toBe('Typesetting…');
    advance(2000);
    p.update(describeStatus(st('settled', { total: 300 })));
    expect(shown.at(-1)!.text).toBe('Up to date');
  });

  it('keeps busy words, once shown, at least a moment: a pass just longer than the delay does not flash them', () => {
    const { p, shown, advance } = harness();
    p.update(describeStatus(st('settled', { current: 4, total: 4 })));
    p.update(describeStatus(st('typesetting', { current: 0 })));
    advance(400);
    expect(shown.map((w) => [w.text, w.pages])).toEqual([['Up to date', '4 pages'], ['Typesetting…', '4 pages']]);
    advance(20);
    p.update(describeStatus(st('settled', { current: 4, total: 4 })));
    expect(shown.at(-1)!.text).toBe('Typesetting…');
    advance(579);
    expect(shown.at(-1)!.text).toBe('Typesetting…');
    advance(1);
    expect(shown.at(-1)!.text).toBe('Up to date');
    // and while the session keeps typesetting (typing on), the page count does not come and go
    p.update(describeStatus(st('typesetting', { current: 1 })));
    advance(450);
    for (let i = 0; i < 20; i++) {
      p.update(describeStatus(st('typesetting', { current: i % 2 })));
      advance(50);
    }
    expect(new Set(shown.slice(2).map((w) => w.pages))).toEqual(new Set(['4 pages']));
  });

  it('counts the seconds of a first format build so that it does not look like a hang', () => {
    const { p, shown, advance } = harness();
    p.update(describeStatus(st('booting', { detail: 'building pdflatex.fmt (first use)' })));
    advance(3100);
    expect(shown.map((w) => w.pages)).toEqual(['', '1 s', '2 s', '3 s']);
    p.update(describeStatus(st('booting', { detail: 'built pdflatex.fmt in 5.6 s' })));
    advance(3000);
    expect(shown.at(-1)!.text).toMatch(/ready/);
    expect(shown.filter((w) => w.pages.endsWith(' s')).length).toBe(3);
  });
});

describe('outline', () => {
  const outline = [
    { level: 1, title: '1 Introduction', page: 0, file: 'chapters/intro.tex', line: 1 },
    { level: 2, title: '1.1 Aims', page: 1, file: 'chapters/intro.tex', line: 30 },
    { level: 1, title: '2 Method', page: 3, file: 'chapters/method.tex', line: 1 },
    { level: 2, title: '2.1 Data', page: 4, file: 'chapters/method.tex', line: 40 },
  ];

  it('the current section is the last heading at or before the cursor', () => {
    expect(currentSection(outline, { file: 'chapters/intro.tex', line: 10 }, null)).toBe(0);
    expect(currentSection(outline, { file: 'chapters/intro.tex', line: 31 }, null)).toBe(1);
    expect(currentSection(outline, { file: 'chapters/method.tex', line: 39 }, null)).toBe(2);
    expect(currentSection(outline, { file: 'chapters/method.tex', line: 400 }, null)).toBe(3);
  });

  it('without source lines, by where the cursor is on the pages', () => {
    const pages = outline.map(({ level, title, page }) => ({ level, title, page }));
    expect(currentSection(pages, { file: 'x.tex', line: 5 }, { page: 2, top: null })).toBe(1);
    expect(currentSection(pages, { file: 'x.tex', line: 5 }, { page: 4, top: null })).toBe(3);
    expect(currentSection(pages, { file: 'x.tex', line: 5 }, null)).toBe(-1);
    // two headings on page 4 (index 3 at 100 pt, a new one at 500 pt): the cursor's height decides
    const two = [...pages, { level: 2, title: '2.2 More', page: 4 }];
    const tops = [80, 90, 72, 100, 500];
    expect(currentSection(two, null, { page: 4, top: 300 }, tops)).toBe(3);
    expect(currentSection(two, null, { page: 4, top: 520 }, tops)).toBe(4);
    expect(currentSection(two, null, { page: 4, top: 50 }, tops)).toBe(2);
  });

  it('finds a heading on its page without its number', () => {
    expect(headingText('2.3  Glue and\n penalties')).toEqual({ full: '2.3 Glue and penalties', bare: 'Glue and penalties' });
    expect(headingText('A.1 Proofs').bare).toBe('Proofs');
    expect(headingText('Preface').bare).toBe('Preface');
  });

  it('the project’s wrap keys win over the user’s', () => {
    expect(effectiveWrap({ table: { mode: 'sentence' } }, { mode: 'fill', column: 72 })).toEqual({ mode: 'sentence', column: 72, project: true });
    expect(effectiveWrap({ table: {} }, { mode: 'soft', column: 72 })).toEqual({ mode: 'soft', column: 72, project: false });
    expect(effectiveWrap({ table: { mode: 'off', column: 60 } }, { mode: 'fill', column: 72 }), '"off": soft wrap’s earlier name').toEqual({ mode: 'soft', column: 60, project: true });
    expect(effectiveWrap(null, { mode: 'fill', column: 100 })).toEqual({ mode: 'fill', column: 100, project: false });
  });
});
