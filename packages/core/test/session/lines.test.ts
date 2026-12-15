// Line numbers across file versions (session/lines.ts): what forward and inverse search use to
// map positions on a page typeset from an older text.
import { describe, expect, it } from 'vitest';
import { countBreaks, DISK, lineAt, LineHistory } from '../../src/session/lines.ts';
import { Prng } from '../../src/conductor/oracle/fuzz.ts';

const enc = new TextEncoder();
const dec = new TextDecoder();

/** Line `n` (1-based) of `t`, without its end. */
function lineText(t: Uint8Array, n: number): string {
  const s = dec.decode(t);
  return s.split(/\r\n|\n|\r/)[n - 1] ?? '';
}

describe('LineHistory', () => {
  it('counts TeX line ends: LF, CRLF as one, a bare CR', () => {
    expect(countBreaks(enc.encode('a\nb\r\nc\rd'))).toBe(3);
    expect(lineAt(enc.encode('a\nb\r\nc\rd'), 7)).toBe(4);
    expect(lineAt(enc.encode('a\r\nb'), 1)).toBe(1); // between CR and LF: still line 1
  });

  it('maps lines below an insertion down, lines above unchanged, and back', () => {
    const text = enc.encode('one\ntwo\nthree\nfour\n');
    const h = new LineHistory(() => text);
    h.apply([{ file: 'a.tex', version: 1, edits: [{ from: 4, to: 4, insert: enc.encode('new 1\nnew 2\n') }] }]);
    expect(dec.decode(h.text('a.tex')!)).toBe('one\nnew 1\nnew 2\ntwo\nthree\nfour\n');
    expect(h.map('a.tex', 1, DISK, 1)).toBe(1);
    expect(h.map('a.tex', 2, DISK, 1)).toBe(4);
    expect(h.map('a.tex', 4, DISK, 1)).toBe(6);
    expect(h.map('a.tex', 6, 1, DISK)).toBe(4);
    expect(h.map('a.tex', 3, 1, DISK)).toBe(1); // an inserted line maps to the old line before it
    expect(h.version('a.tex')).toBe(1);
    expect(h.lineOfOffset('a.tex', 10)).toBe(3);
  });

  it('a CR before the edit joining an inserted LF', () => {
    const h = new LineHistory(() => enc.encode('a\rb\nc\n'));
    // Insert "\n" right after the CR: "a\r\nb" — the CR alone was a line end; with the LF it is one.
    h.apply([{ file: 'f', version: 1, edits: [{ from: 2, to: 2, insert: enc.encode('\n') }] }]);
    expect(dec.decode(h.text('f')!)).toBe('a\r\nb\nc\n');
    expect(h.map('f', 3, DISK, 1)).toBe(3);
    expect(h.map('f', 3, 1, DISK)).toBe(3);
  });

  it('whole texts, deletions, and pruning', () => {
    const h = new LineHistory(() => enc.encode('x\ny\n'));
    h.apply([{ file: 'f', version: 1, text: enc.encode('1\n2\n3\n4\n') }]);
    expect(h.map('f', 2, DISK, 1)).toBe(2);
    h.apply([{ file: 'f', version: 2, edits: [{ from: 0, to: 0, insert: enc.encode('0\n') }] }]);
    expect(h.map('f', 2, 1, 2)).toBe(3);
    h.prune(() => 1);
    expect(h.map('f', 2, 1, 2)).toBe(3);
    h.apply([{ file: 'f', version: 3, deleted: true }]);
    expect(h.text('f')).toBeNull();
    expect(h.map('other', 7, DISK, 5)).toBe(7);
  });

  it('property: a line no edit touched maps to itself through any sequence of versions, both ways', () => {
    const rng = new Prng(11);
    const ends = ['\n', '\r\n', '\r'];
    let checked = 0;
    for (let trial = 0; trial < 400; trial++) {
      const lines = Array.from({ length: rng.int(1, 30) }, (_, i) => `line ${i} ${'x'.repeat(rng.int(0, 8))}`);
      let text: Uint8Array = enc.encode(lines.map((l) => l + rng.pick(ends)).join(''));
      const original = text;
      const h = new LineHistory(() => original);
      // Each line of the first text: its span [start, end) with its line end, while untouched.
      const spans = new Map<number, { start: number; end: number; line: number }>();
      {
        let start = 0;
        let line = 1;
        for (let i = 0; i < text.length; i++) {
          const c = text[i];
          if (c !== 0x0a && c !== 0x0d) continue;
          const end = c === 0x0d && text[i + 1] === 0x0a ? i + 2 : i + 1;
          spans.set(line++, { start, end, line: line - 1 });
          start = end;
          i = end - 1;
        }
        if (start < text.length) spans.set(line, { start, end: text.length, line });
      }
      const versions = rng.int(1, 6);
      for (let v = 1; v <= versions; v++) {
        const n = rng.int(1, 2);
        const cuts = Array.from({ length: 2 * n }, () => rng.int(0, text.length)).sort((a, b) => a - b);
        const edits: Array<{ from: number; to: number; insert: Uint8Array }> = [];
        for (let k = 0; k < n; k++) {
          const ins = rng.chance(0.5) ? `ins${v}${rng.pick(ends)}more${rng.pick(['', ...ends])}` : rng.pick(['', 'w', ...ends]);
          edits.push({ from: cuts[2 * k]!, to: cuts[2 * k + 1]!, insert: enc.encode(ins) });
        }
        h.apply([{ file: 'f', version: v, edits }]);
        const next = h.text('f')!;
        for (const [orig, sp] of spans) {
          // Untouched: every edit wholly before the line (ending before its start, or a pure
          // insertion at its start that ends with an LF) or wholly after its line end.
          let shift = 0;
          let touched = false;
          for (const e of edits) {
            const ins = e.insert;
            if (e.to < sp.start || (e.from === e.to && e.from === sp.start && ins.length > 0 && ins[ins.length - 1] === 0x0a)) shift += ins.length - (e.to - e.from);
            else if (e.from > sp.end || (e.from === sp.end && text[sp.end - 1] === 0x0a)) continue;
            else touched = true;
          }
          if (touched) {
            spans.delete(orig);
            continue;
          }
          const start = sp.start + shift;
          const line = lineAt(next, start);
          expect(dec.decode(next.subarray(start, start + (sp.end - sp.start)))).toBe(dec.decode(text.subarray(sp.start, sp.end)));
          expect(h.map('f', sp.line, v === 1 ? DISK : v - 1, v), `trial ${trial} v${v}: line ${orig}`).toBe(line);
          expect(h.map('f', line, v, v === 1 ? DISK : v - 1), `trial ${trial} v${v}: back to line ${sp.line}`).toBe(sp.line);
          spans.set(orig, { start, end: start + (sp.end - sp.start), line });
          checked++;
        }
        text = next;
      }
      for (const [orig, sp] of spans) expect(h.map('f', sp.line, versions, DISK), `trial ${trial}: back to line ${orig}`).toBe(orig);
    }
    expect(checked).toBeGreaterThan(5000);
  });
});
