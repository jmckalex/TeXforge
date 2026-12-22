// What diagnostics are shown while the session typesets (held-diagnostics.ts): nothing that was
// shown vanishes and returns within a run; an error found again is never shown twice; one the run
// has passed without finding it again goes at once, not at the run's end.

import { describe, expect, it } from 'vitest';

import type { Diagnostic, Diagnostics, Invalidated, Page, Status, Sync } from '@texforge/protocol';
import { HeldDiagnostics } from '../src/renderer/held-diagnostics.ts';

const err = (line: number, message = 'Undefined control sequence.', extra: Partial<Diagnostic> = {}): Diagnostic => ({ severity: 'error', kind: 'tex', file: 'main.tex', line, message, ...extra });
const warn = (line: number, message: string, extra: Partial<Diagnostic> = {}): Diagnostic => ({ severity: 'warning', kind: 'tex', file: 'main.tex', line, message, ...extra });
const list = (epoch: number, items: Diagnostic[]): Diagnostics => ({ type: 'diagnostics', epoch, from: 0, items });
const status = (epoch: number, phase: Status['phase']): Status => ({ type: 'status', epoch, phase, current: 0 });
const invalidated = (epoch: number, from: number): Invalidated => ({ type: 'invalidated', epoch, from });
const page = (epoch: number, index: number, versions: Record<string, number> = {}): Page => ({
  type: 'page',
  index,
  epoch,
  label: String(index + 1),
  box: [0, 0, 612, 792],
  output: { kind: 'pdf-file', bytes: new Uint8Array(0), pageInFile: index },
  versions,
});
/** A page's Sync with one record for each [file, line]. */
const sync = (epoch: number, index: number, lines: Array<[string, number]>): Sync => {
  const files = [...new Set(lines.map(([f]) => f))];
  const records = new Float32Array(lines.length * 8);
  lines.forEach(([f, line], i) => {
    records[i * 8 + 5] = files.indexOf(f);
    records[i * 8 + 6] = line;
  });
  return { type: 'sync', index, epoch, records, files };
};

function holder(shift: (d: Diagnostic) => number = (d) => d.line!) {
  let now = 0;
  const h = new HeldDiagnostics({ lineNow: shift, now: () => now, warningDelayMs: 500 });
  return { h, advance: (ms: number) => (now += ms), lines: () => h.shown.map((d) => `${d.line} ${d.message}`) };
}

describe('HeldDiagnostics', () => {
  it('keeps what the rollback left out until the run of the newest epoch ends, then shows the session’s list', () => {
    const { h } = holder();
    const a = err(10);
    const b = err(20, 'Missing $ inserted.');
    h.receive(list(1, [a, b]));
    h.status(status(1, 'settled'));
    expect(h.shown).toEqual([a, b]);
    // an edit at line 5: epoch 2 starts from a checkpoint before both errors
    expect(h.receive(list(2, []))).toBe(false);
    expect(h.shown).toEqual([a, b]);
    // the run reaches the first again: the session's (newer) one replaces it, the other is still kept
    const a2 = err(10);
    h.receive(list(2, [a2]));
    expect(h.shown).toEqual([a2, b]);
    // an older epoch's end does not let go
    h.receive(list(3, []));
    h.status(status(2, 'settled'));
    expect(h.shown).toEqual([a2, b]);
    // the newest epoch's end does: b was fixed by the edit
    h.status(status(3, 'settled'));
    expect(h.shown).toEqual([]);
  });

  it('shows a new error at once, in the place the session gives it among those kept', () => {
    const { h } = holder();
    const a = err(10);
    const c = err(30, 'Too many }’s.');
    h.receive(list(1, [a, c]));
    h.status(status(1, 'settled'));
    h.receive(list(2, []));
    const a2 = err(10);
    const b = err(20, 'Missing $ inserted.');
    h.receive(list(2, [a2, b]));
    expect(h.shown).toEqual([a2, b, c]);
    h.status(status(2, 'failed'));
    expect(h.shown).toEqual([a2, b]);
  });

  it('matches through edits: the same line now, or a few lines away (hard wrap re-broke the paragraph), numbers in the message aside', () => {
    // lines of version 1 are one further down now
    const { h, advance } = holder((d) => (d.version === 1 ? d.line! + 1 : d.line!));
    const a = err(10, 'Undefined control sequence.', { version: 1 });
    const box = warn(40, 'Overfull \\hbox (56.1pt too wide) in paragraph at lines 40--40', { version: 1 });
    const two = err(11, 'Undefined control sequence.', { version: 1 });
    h.receive(list(1, [a, two, box]));
    h.status(status(1, 'settled'));
    advance(500);
    h.tick();
    expect(h.shown).toEqual([a, two, box]);
    h.receive(list(2, []));
    // found again at version 2: a at line 11 (exact), two at line 13 (moved by a re-break), the box's message renumbered
    const a2 = err(11, 'Undefined control sequence.', { version: 2 });
    const two2 = err(13, 'Undefined control sequence.', { version: 2 });
    const box2 = warn(41, 'Overfull \\hbox (56.1pt too wide) in paragraph at lines 41--41', { version: 2 });
    h.receive(list(2, [a2, two2, box2]));
    expect(h.shown).toEqual([a2, two2, box2]);
  });

  it('shows a new warning only once it has been reported for a moment: one that lasts a keystroke never appears', () => {
    const { h, advance } = holder();
    const box = warn(12, 'Overfull \\hbox (2.4pt too wide) in paragraph at lines 12--14');
    h.receive(list(1, [box]));
    h.status(status(1, 'settled'));
    expect(h.shown).toEqual([]);
    expect(h.nextDue).toBe(500);
    advance(80);
    h.receive(list(2, []));
    h.status(status(2, 'settled'));
    expect(h.nextDue).toBe(null);
    advance(1000);
    expect(h.tick()).toBe(false);
    expect(h.shown).toEqual([]);
    // one that stays is shown when due, also across epochs
    h.receive(list(3, [box]));
    advance(300);
    const again = warn(12, 'Overfull \\hbox (2.4pt too wide) in paragraph at lines 12--14');
    h.receive(list(4, [again]));
    expect(h.shown).toEqual([]);
    advance(200);
    expect(h.tick()).toBe(true);
    expect(h.shown).toEqual([again]);
    // and one that asks for something is shown at once
    const outside = warn(1, 'not allowed: /x/refs.bib', { needs: 'outside-file', path: '/x/refs.bib' });
    h.receive(list(4, [again, outside]));
    expect(h.shown).toEqual([again, outside]);
  });

  it('typing above an error, key after key: the error is shown at every message', () => {
    const { h } = holder();
    const e = err(30);
    h.receive(list(1, [e]));
    h.status(status(1, 'settled'));
    for (let epoch = 2; epoch < 40; epoch++) {
      h.receive(list(epoch, []));
      expect(h.shown).toHaveLength(1);
      if (epoch % 3 === 0) h.status(status(epoch - 1, 'settled'));
      h.receive(list(epoch, [err(30)]));
      expect(h.shown).toHaveLength(1);
      h.status(status(epoch, 'settled'));
      expect(h.shown).toHaveLength(1);
    }
  });

  it('a fixed error goes once the run has shipped the page after the one it was reported on, before the run ends', () => {
    const { h } = holder();
    const a = err(10, 'Environment foo undefined.', { page: 2 });
    const b = err(40, 'Missing $ inserted.', { page: 6 });
    h.receive(list(1, [a, b]));
    h.status(status(1, 'settled'));
    // the edit fixes `a`: epoch 2 starts at page 1, and its list there has neither
    expect(h.progress(invalidated(2, 1))).toBe(false);
    h.receive(list(2, []));
    expect(h.shown).toEqual([a, b]);
    // its own page is not enough (a source the edit pushed onto the next page is read before that one ships)
    h.progress(page(2, 1));
    h.progress(page(2, 2));
    expect(h.shown).toEqual([a, b]);
    expect(h.progress(page(2, 3))).toBe(true);
    expect(h.shown).toEqual([b]);
    // b is still ahead of the run
    for (let k = 4; k <= 6; k++) h.progress(page(2, k));
    expect(h.shown).toEqual([b]);
    h.progress(page(2, 7));
    expect(h.shown).toEqual([]);
  });

  it('or once a page current in the newest epoch has material of its file after its lines', () => {
    // lines of version 1 are two further down now; the pages they were reported on are far ahead
    const { h, advance } = holder((d) => (d.version === 1 ? d.line! + 2 : d.line!));
    const a = err(10, 'Environment foo undefined.', { page: 6, version: 1 });
    const box = warn(20, 'Overfull \\hbox (3.0pt too wide) in paragraph at lines 20--24', { page: 6, version: 1, lineTo: 24 });
    const other = err(15, 'Undefined control sequence.', { file: 'chapter.tex', page: 6 });
    h.receive(list(1, [a, box, other]));
    h.status(status(1, 'settled'));
    advance(500);
    h.tick();
    expect(h.shown).toEqual([a, box, other]);
    h.progress(invalidated(2, 2));
    h.receive(list(2, []));
    // page 2 of the new run: main.tex up to its line 12 (now 12, version 2), chapter.tex up to 30
    h.progress(page(2, 2, { 'main.tex': 2 }));
    expect(h.progress(sync(2, 2, [['main.tex', 11], ['main.tex', 13], ['chapter.tex', 30]]))).toBe(true);
    // a was on line 12 now (10 of version 1): passed; chapter.tex's line 15: passed
    expect(h.shown).toEqual([box]);
    // the box's lines are 22--26 now: the run is past them only beyond 26
    h.progress(page(2, 3, { 'main.tex': 2 }));
    expect(h.progress(sync(2, 3, [['main.tex', 26]]))).toBe(false);
    expect(h.shown).toEqual([box]);
    // a Sync of version 1 reaching its line 25 is line 27 now
    h.progress(page(2, 4, { 'main.tex': 1 }));
    h.progress(sync(2, 4, [['main.tex', 25]]));
    expect(h.shown).toEqual([]);
  });

  it('reported again before the page after its own: never let go (a source pushed onto the next page)', () => {
    const { h } = holder();
    const a = err(30, 'Undefined control sequence.', { page: 4 });
    h.receive(list(1, [a]));
    h.status(status(1, 'settled'));
    h.progress(invalidated(2, 0));
    h.receive(list(2, []));
    for (let k = 0; k <= 4; k++) {
      h.progress(page(2, k));
      h.progress(sync(2, k, [['main.tex', 6 * k + 5]]));
      expect(h.shown).toHaveLength(1);
    }
    // read after page 4 shipped, sent before page 5
    const a2 = err(30, 'Undefined control sequence.', { page: 5 });
    h.receive(list(2, [a2]));
    expect(h.shown).toEqual([a2]);
    h.progress(page(2, 5));
    h.progress(page(2, 6));
    expect(h.shown).toEqual([a2]);
  });

  it('pages of an older epoch, or none yet of the newest list’s, say nothing; one without a page is kept until the run ends', () => {
    const { h } = holder();
    const a = err(10, 'Environment foo undefined.', { page: 1 });
    const tool = { severity: 'error', kind: 'tool', message: 'bibtex: I found no \\citation commands' } as Diagnostic;
    h.receive(list(1, [a, tool]));
    h.status(status(1, 'settled'));
    h.progress(invalidated(2, 0));
    h.receive(list(2, []));
    // a list of epoch 3 whose pages have not come yet: epoch 2's pages are not the newest run's
    h.receive(list(3, []));
    h.progress(page(2, 0));
    h.progress(page(2, 1));
    h.progress(page(2, 2));
    expect(h.shown).toEqual([a, tool]);
    // epoch 3 begins past a's page: a goes at once; the tool's stays until the run ends
    expect(h.progress(invalidated(3, 5))).toBe(true);
    expect(h.shown).toEqual([tool]);
    h.status(status(3, 'settled'));
    expect(h.shown).toEqual([]);
  });

  it('a new project starts empty', () => {
    const { h } = holder();
    h.receive(list(1, [err(1)]));
    h.reset();
    expect(h.shown).toEqual([]);
    expect(h.session).toEqual([]);
  });
});

describe('a new session for the same document (a MiKTeX package installed, another engine)', () => {
  it('its first list, empty, and its run’s end clear what the earlier session reported', () => {
    const h = new HeldDiagnostics({ lineNow: (p) => p.line });
    h.receive(list(3, [err(8, "File `geometry.sty' not found", { kind: 'file', fatal: true })]));
    h.status(status(3, 'failed'));
    expect(h.shown).toHaveLength(1);
    // the new session's epochs come after the old one's (session-link.ts); its run is clean
    h.progress(invalidated(4, 0));
    h.receive(list(4, []));
    h.progress(page(4, 0));
    h.status(status(4, 'settled'));
    expect(h.shown).toEqual([]);
  });
});
