// The capture's reader and the check, without TeX: a capture from the spikes' paper (picture 1, made
// with pdfTeX by the test helper) is read and matched; then the reader and the check are given
// malformed, cut, spliced and oversized captures, which must never throw, must stay within the
// reader's caps, and must never make an item editable that the check could not confirm.
import fs from 'node:fs';
import path from 'node:path';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { CAPTURE_LIMITS, captureClosed, markPicture, matchPicture, parsePicture, readCapture, readSlides } from '../src/index.ts';
import type { Capture } from '../src/index.ts';

const here = path.dirname(new URL(import.meta.url).pathname);
const text = fs.readFileSync(path.join(here, 'fixtures/spike-1.tex'), 'utf8');
const capture = fs.readFileSync(path.join(here, 'fixtures/spike-1.tfcap'), 'utf8');
const pic = parsePicture(text);
const marked = markPicture(pic);
const lines = capture.split('\n');

function bounded(c: Capture): void {
  expect(c.unsupported.length).toBeLessThanOrEqual(64);
  expect(c.engine.length).toBeLessThanOrEqual(32);
  for (const s of c.segments) {
    for (const st of s.statements) for (const n of st.nodes) expect(Object.keys(n.anchors).length).toBeLessThanOrEqual(CAPTURE_LIMITS.anchors);
    for (const n of s.nodes) expect(n.name.length).toBeLessThanOrEqual(CAPTURE_LIMITS.name);
  }
}

describe('the capture', () => {
  it("in a beamer frame: the slide and pause counter (SLIDE), the frame's count (SLIDES), a statement on other slides", () => {
    const pic = parsePicture('\\begin{tikzpicture}\n\\draw (0,0) -- (1,0);\n\\draw<2-> (0,0) -- (0,1);\n\\end{tikzpicture}');
    const marked = markPicture(pic);
    const cap = readCapture('TFCAP 1 pdftex 3.1.11\nBEGIN 12\nSLIDE 1 1\nM 0\nS 13\nE\nM 1\nBOX 28.0pt 1.0pt 0.0pt\nPAGE\n');
    expect(cap.slide).toEqual({ slide: 1, pauses: 1 });
    expect(cap.skipped).toBe(0);
    const m = matchPicture(pic, marked, cap);
    expect(m.items[1]!.why).toEqual({ code: 'slide', text: 'not on slide 1 (<2->)' });
    expect(readCapture('TFCAP 1 pdftex 3.1.11\nSLIDES 3\nEND\n').slides).toBe(3);
    expect(readCapture('SLIDE x 1\nSLIDES -1\n').skipped).toBe(2);
    expect(readSlides('SLIDES 4\n')).toBe(4);
    expect(readSlides(new TextEncoder().encode('SLIDES 12\r\n'))).toBe(12);
    expect(readSlides('SLIDES 4')).toBeNull();
    // a count past the slides TeXforge lists is not taken (TeX's to write, so a document's)
    expect(readSlides(`SLIDES ${CAPTURE_LIMITS.slides}\n`)).toBe(CAPTURE_LIMITS.slides);
    expect(readSlides(`SLIDES ${CAPTURE_LIMITS.slides + 1}\n`)).toBeNull();
    expect(readSlides('SLIDES 999999999\n')).toBeNull();
    const past = readCapture(`TFCAP 1 pdftex 3.1.11\nSLIDE ${CAPTURE_LIMITS.slides + 1} 0\nSLIDES 100000000000000000000\nEND\n`);
    expect([past.slide, past.slides, past.skipped]).toEqual([undefined, undefined, 2]);
  });
  it('is read: its head, its segments by mark, its page', () => {
    const c = readCapture(capture);
    expect([c.version, c.engine, c.pgf, c.unsupported, c.close, c.truncated, c.skipped]).toEqual([1, 'pdftex', '3.1.11', [], 'page', false, 0]);
    expect(c.segments.filter((s) => s.mark !== null).length).toBe(lines.filter((l) => l.startsWith('M ')).length);
    expect(c.box!.wd).toBeCloseTo(177.73927, 4);
    expect(captureClosed(capture)).toBe('page');
    expect(captureClosed(capture.replace(/PAGE\n?$/, ''))).toBe(null);
    expect(readCapture(new TextEncoder().encode(capture))).toEqual(c);
  });

  it('is matched to the picture: every statement editable (as in the golden report)', () => {
    const m = matchPicture(pic, marked, readCapture(capture));
    expect(m.mode).toBe('editable');
    expect(m.items.filter((i) => i.status === 'editable').length).toBe(10);
    expect(m.items.flatMap((i) => i.vertices).length).toBe(21);
  });

  it('makes a block of what it cannot use', () => {
    const why = (c: string): string | undefined => matchPicture(pic, marked, readCapture(c)).why?.code;
    expect(why(capture.replace(/PAGE\n?$/, 'END\n'))).toBe('incomplete');
    expect(why(capture.replace(/PAGE\n?$/, ''))).toBe('incomplete');
    expect(why(capture.replace('TFCAP 1 pdftex 3.1.11', 'TFCAP 1 pdftex 3.1.9\nUNSUPPORTED pgf 3.1.9'))).toBe('unsupported');
    expect(why(capture.replace('TFCAP 1', 'TFCAP 2'))).toBe('incomplete');
    expect(matchPicture(pic, marked, readCapture('')).mode).toBe('block');
  });

  it('never throws on cut, spliced or garbled captures, and stays within its caps', () => {
    const line = fc.nat({ max: lines.length - 1 });
    const garble = fc.oneof(fc.constantFrom('', '{', '}', 'nan', '1e999pt', '-', '|', '\\', ' ', 'S', 'E', 'M 99', 'N |||', 'O 1 2', 'P \\x', '\u0000', '\uFFFD'), fc.string({ maxLength: 12 }));
    fc.assert(
      fc.property(fc.array(fc.tuple(fc.constantFrom('drop', 'dup', 'swap', 'garble', 'cut'), line, line, garble), { maxLength: 6 }), (muts) => {
        const l = [...lines];
        for (const [what, i, j, g] of muts) {
          if (i >= l.length || j >= l.length) continue;
          if (what === 'drop') l.splice(i, 1);
          else if (what === 'dup') l.splice(i, 0, l[j]!);
          else if (what === 'swap') [l[i], l[j]] = [l[j]!, l[i]!];
          else if (what === 'garble') l[i] = l[i]!.slice(0, j % (l[i]!.length + 1)) + g + l[i]!.slice(j % (l[i]!.length + 1));
          else l.splice(i);
        }
        const c = readCapture(l.join('\n'));
        bounded(c);
        const m = matchPicture(pic, marked, c);
        // an item the run confirmed has exactly one statement and the tokens the parse expected
        for (const it of m.items) if (it.status === 'editable') expect(it.statements.length).toBe(1);
      }),
      { numRuns: 800 },
    );
  });

  it('never throws on random bytes', () => {
    fc.assert(
      fc.property(fc.uint8Array({ maxLength: 2000 }), (b) => {
        bounded(readCapture(b));
        matchPicture(pic, marked, readCapture(b));
      }),
      { numRuns: 300 },
    );
  });

  it('stops at its caps: a record too long, too deep, too many records, too many bytes', () => {
    const head = 'TFCAP 1 pdftex 3.1.11\nBEGIN 1\n';
    expect(readCapture(head + 'S 1 ' + 'x'.repeat(CAPTURE_LIMITS.line + 1) + '\n').truncated).toBe(true);
    const deep = readCapture(head + 'S 1\n'.repeat(CAPTURE_LIMITS.depth + 5));
    expect(deep.truncated).toBe(true);
    expect(readCapture(head + 'M 0\n'.repeat(CAPTURE_LIMITS.records + 1)).truncated).toBe(true);
    const big = new Uint8Array(CAPTURE_LIMITS.bytes + 1).fill(10);
    expect(readCapture(big).truncated).toBe(true);
    const anchors = Array.from({ length: CAPTURE_LIMITS.anchors + 10 }, (_, k) => `a${k}=1pt,2pt`).join(' ');
    const many = readCapture(`${head}S 1\nN n|rectangle|center|1|1pt 1pt 1pt|${anchors}\nE 1\n`);
    bounded(many);
    // a node goes to each open statement's allNodes: all of them together are capped
    const open = Math.ceil(CAPTURE_LIMITS.nodeRefs / 20_000) + 1;
    const nodes = readCapture(head + 'S 1\n'.repeat(open) + 'N a|b|c|1|1pt 1pt 1pt||\n'.repeat(20_000));
    expect(nodes.truncated).toBe(true);
    let refs = 0;
    const count = (s: (typeof nodes.segments)[number]['statements'][number]): void => {
      refs += s.allNodes.length;
      s.children.forEach(count);
    };
    nodes.segments.forEach((g) => g.statements.forEach(count));
    expect(refs).toBe(CAPTURE_LIMITS.nodeRefs);
  });
});
