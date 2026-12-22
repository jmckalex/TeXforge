// The graphics session's readers (docs/21): MetaPost's terminal, Ghostscript's errors, a PDF's
// page boxes, figures in a MetaPost file, characters in a Metafont file and in a GF file, the
// labels' TeX file and dvitomp's output.
import { describe, expect, it } from 'vitest';
import { labelJob, labelKey, splitMpx } from '../../src/graphics/labels.ts';
import { fileOf, parseMpTerminal } from '../../src/graphics/mp-log.ts';
import { parseGf } from '../../src/graphics/gf.ts';
import { pixelPath, sampleText } from '../../src/graphics/mf-cards.ts';
import { charSpans, figureSpans, spansOfChars } from '../../src/graphics/mp-scan.ts';
import { lineAt, parsePsErrors, pdfPageBoxes, psPreviewArgs } from '../../src/graphics/ps.ts';

const enc = new TextEncoder();

describe('MetaPost terminal', () => {
  it('finds an error, its file and line, and the files it came through', () => {
    const t = `This is MetaPost
(/job/p/figs/a.mp (/job/t/1/metapost/base/boxes.mp)
>> foo
! Isolated expression.
<to be read again>
                   ;
l.4 draw foo;
              bar
I couldn't find an \`=' or \`:=' after the
expression that is shown above this error message.

)
Warning: something odd
`;
    const e = parseMpTerminal(t);
    expect(e[0]).toMatchObject({ message: 'Isolated expression', path: '/job/p/figs/a.mp', line: 4, severity: 'error' });
    expect(e[0]!.detail).toContain('foo');
    expect(e.some((x) => x.severity === 'warning')).toBe(true);
    expect(fileOf('/job/p/figs/a.mp')).toEqual({ project: 'figs/a.mp' });
    expect(fileOf('/job/t/1/metapost/base/boxes.mp')).toEqual({ other: 'metapost/base/boxes.mp' });
  });
});

describe('Ghostscript', () => {
  it('runs SAFER, and reads an error and its line', () => {
    expect(psPreviewArgs('in.ps', 'out.pdf', true)).toEqual(expect.arrayContaining(['-dSAFER', '-dEPSCrop', '-sOutputFile=out.pdf']));
    expect(psPreviewArgs('in.ps', 'out.pdf', false)).not.toContain('-dEPSCrop');
    const log = 'Error: /undefined in foo\nOperand stack:\n   1   2\nCurrent file position is 31\nGPL Ghostscript: Unrecoverable error, exit code 1\n';
    expect(parsePsErrors(log)[0]).toMatchObject({ message: 'undefined in foo', position: 31 });
    const src = enc.encode('%!PS\n1 2 moveto\n3 4 lineto foo\n');
    expect(lineAt(src, 31)).toBe(3);
  });

  it('reads the page boxes of a PDF', () => {
    const pdf = enc.encode(
      '%PDF-1.4\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n2 0 obj << /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >> endobj\n' +
        '3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 100 50] >> endobj\n4 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n',
    );
    expect(pdfPageBoxes(pdf)).toEqual([
      [0, 0, 100, 50],
      [0, 0, 612, 792],
    ]);
  });
});

describe('MetaPost figures in the text', () => {
  it('spans beginfig to endfig, comments and strings and TeX left out', () => {
    const t = '% beginfig(9) in a comment\ninput boxes\nbeginfig(1);\n draw "endfig" ;\nendfig;\nverbatimtex beginfig etex\nbeginfig(2); btex endfig etex;\nendfig;\n';
    const s = figureSpans(enc.encode(t));
    expect(s.map((x) => x.line)).toEqual([3, 7]);
    expect(t.slice(s[0]!.from, s[0]!.to)).toBe('beginfig(1);\n draw "endfig" ;\nendfig;');
  });
});

describe('labels', () => {
  it('makes one TeX file of the labels missing, LaTeX when verbatimtex has a class', () => {
    const k = labelKey([], '$x$');
    const job = labelJob([{ verbatim: '\\documentclass{article}\\begin{document}' }, { key: k, text: '$x$', missing: true }, { key: 'done', text: 'y', missing: false }]);
    expect(job?.latex).toBe(true);
    expect(job?.keys).toEqual([k]);
    expect(job?.tex).toContain('$x$');
    expect(job?.tex).toContain('\\documentclass{article}');
    expect(labelJob([{ key: 'done', text: 'y', missing: false }])).toBeNull();
    expect(splitMpx('% written by dvitomp\n_s("a"...);\nsetbounds x;\nmpxbreak\n_s("b");\nmpxbreak\n')).toEqual(['_s("a"...); setbounds x;', '_s("b");']);
  });
});

describe('Metafont characters', () => {
  it('finds each beginchar, its code and line, and matches GF characters to them', () => {
    const t = `% a font
beginchar("A", 1, 1, 0); "an A"; endchar;
for c = 1 upto 2: beginchar(c, 1, 1, 0); endchar; endfor
beginchar(oct"142", 1, 1, 0); % "b"
endchar;
`;
    const spans = charSpans(new TextEncoder().encode(t));
    expect(spans.map((s) => [s.code, s.line])).toEqual([[65, 2], [null, 3], [98, 4]]);
    // shipped: A, then 1 and 2 from the loop, then b
    expect(spansOfChars([65, 1, 2, 98], spans).map((s) => s?.line ?? null)).toEqual([2, 3, null, 4]);
  });

  it('reads a GF file: runs, specials, escapements', () => {
    // pre; a title, a label (" 01" at 3, 4) and a rule; boc1 for "A", 3 columns × 2 rows: rows 1 and 0
    const b: number[] = [247, 131, 0];
    const xxx = (s: string) => b.push(239, s.length, ...[...s].map((c) => c.charCodeAt(0)));
    const yyy = (v: number) => b.push(243, ...[(v * 65536) >>> 24, ((v * 65536) >>> 16) & 255, ((v * 65536) >>> 8) & 255, (v * 65536) & 255]);
    xxx('title An A');
    xxx(' 01');
    yyy(3);
    yyy(4);
    xxx('rule');
    yyy(0), yyy(0), yyy(3), yyy(0);
    b.push(68, 65, 2, 2, 1, 1); // code 65, columns 0…2, rows 0…1
    b.push(0, 3); // row 1: none white, three black (a row starts white)
    b.push(74 + 1, 1); // a new row (0), from column 1: one black
    b.push(69);
    b.push(248, 0, 0, 0, 0, 0, 0xa0, 0, 0, 0, 0, 0, 0, 0, 0x24, 0, 0, 0, 0x24, 0, 0, ...new Array(16).fill(0));
    b.push(245, 65, 0, 4, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0);
    b.push(249, 0, 0, 0, 0, 131, 223, 223, 223, 223);
    const f = parseGf(new Uint8Array(b))!;
    expect(f.designSize).toBe(10);
    expect(f.hppp).toBe(36);
    expect(f.chars).toHaveLength(1);
    const c = f.chars[0]!;
    expect(c).toMatchObject({ code: 65, titles: ['An A'], labels: [{ text: '1', place: 0, dot: true, x: 3, y: 4 }], rules: [[0, 0, 3, 0]], minM: 0, maxM: 2, minN: 0, maxN: 1, dx: 4 });
    expect(c.runs).toEqual([[1, 0, 3], [0, 1, 2]]);
    expect(pixelPath(c)).toBe('M0 1h3v1h-3zM1 0h1v1h-1z');
    expect(sampleText(f)).toEqual({ codes: [65], phrase: false });
    expect(parseGf(new Uint8Array([1, 2, 3]))).toBeNull();
  });
});
