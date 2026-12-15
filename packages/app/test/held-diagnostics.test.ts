// What diagnostics are shown while the session typesets (held-diagnostics.ts): nothing that was
// shown vanishes and returns within a run; an error found again is never shown twice.

import { describe, expect, it } from 'vitest';

import type { Diagnostic, Diagnostics, Status } from '@texforge/protocol';
import { HeldDiagnostics } from '../src/renderer/held-diagnostics.ts';

const err = (line: number, message = 'Undefined control sequence.', extra: Partial<Diagnostic> = {}): Diagnostic => ({ severity: 'error', kind: 'tex', file: 'main.tex', line, message, ...extra });
const warn = (line: number, message: string, extra: Partial<Diagnostic> = {}): Diagnostic => ({ severity: 'warning', kind: 'tex', file: 'main.tex', line, message, ...extra });
const list = (epoch: number, items: Diagnostic[]): Diagnostics => ({ type: 'diagnostics', epoch, from: 0, items });
const status = (epoch: number, phase: Status['phase']): Status => ({ type: 'status', epoch, phase, current: 0 });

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

  it('a new project starts empty', () => {
    const { h } = holder();
    h.receive(list(1, [err(1)]));
    h.reset();
    expect(h.shown).toEqual([]);
    expect(h.session).toEqual([]);
  });
});
