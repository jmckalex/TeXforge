import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import * as mupdf from 'mupdf';
import { indexPdf, refAt, scanObject } from '../src/assemble/scan.ts';
import { parseObject, type PdfValue } from '../src/assemble/value.ts';
import { toMupdf } from '../src/raster/feed.ts';
import { bytes, makePdf, text } from './helpers.ts';

describe('scanObject', () => {
  it('finds references and top-level keys, not references inside strings or comments', () => {
    const src =
      '12 0 obj\n<< /Type /Page /Parent 3 0 R % 99 0 R in a comment\n' +
      '/Contents [ 4 0 R 5 0 R ] /Title (a (nested) string with 7 0 R \\) inside) /Hex <3720302052>\n' +
      '/A << /S /GoTo /D [ 6 0 R /XYZ 0 0 null ] >> /N#20ame 8 0 R /Count -2 /F 1.5 >>\nendobj\n';
    const o = scanObject(bytes(src), 0);
    expect(o.num).toBe(12);
    expect(o.gen).toBe(0);
    expect(o.type).toBe('Page');
    expect(o.refs).toEqual([
      { num: 3, key: 'Parent' },
      { num: 4, key: 'Contents' },
      { num: 5, key: 'Contents' },
      { num: 6, key: 'A' },
      { num: 8, key: 'N#20ame' },
    ]);
    expect([...o.keys.keys()]).toEqual(['Type', 'Parent', 'Contents', 'Title', 'Hex', 'A', 'N#20ame', 'Count', 'F']);
    const v = (k: string): string => text(bytes(src).subarray(...o.keys.get(k)!));
    expect(v('Parent')).toBe('3 0 R');
    expect(v('Contents')).toBe('[ 4 0 R 5 0 R ]');
    expect(v('Count')).toBe('-2');
    expect(v('A')).toBe('<< /S /GoTo /D [ 6 0 R /XYZ 0 0 null ] >>');
    expect(o.end).toBe(src.length);
    expect(o.stream).toBeNull();
  });

  it('skips a stream by its direct /Length, even if the body says endstream', () => {
    const body = 'BT (endstream endobj 9 0 R) Tj ET\nendstream';
    const src = `7 0 obj\n<< /Length ${body.length} /Resources 2 0 R >>\nstream\n${body}\nendstream\nendobj\n8 0 obj 1 endobj\n`;
    const o = scanObject(bytes(src), 0);
    expect(o.stream).toEqual({ start: src.indexOf('stream\n') + 7, length: body.length });
    expect(o.refs).toEqual([{ num: 2, key: 'Resources' }]);
    expect(text(bytes(src).subarray(o.start, o.end))).toMatch(/^7 0 obj[\s\S]*endobj\n$/);
  });

  it('resolves an indirect /Length, or finds the body from a known end', () => {
    const src = '7 0 obj\n<< /Length 9 0 R >>\nstream\r\nABC\r\nendstream\nendobj\n';
    expect(scanObject(bytes(src), 0, undefined, undefined, (n) => (n === 9 ? 3 : undefined)).stream!.length).toBe(3);
    expect(scanObject(bytes(src), 0, undefined, src.length).stream!.length).toBe(3);
    // with neither, the scanner searches for "endstream"
    expect(scanObject(bytes(src), 0).stream!.length).toBe(3);
    expect(scanObject(bytes(src), 0).refs).toEqual([{ num: 9, key: 'Length' }]);
  });

  it('handles objects that are not dictionaries', () => {
    expect(scanObject(bytes('5 0 obj [ 1 0 R 2 0 R 3 4 0 R ] endobj'), 0).refs.map((r) => r.num)).toEqual([1, 2, 4]);
    expect(scanObject(bytes('5 0 obj 6 0 R endobj'), 0).refs).toEqual([{ num: 6, key: '' }]);
    expect(scanObject(bytes('5 0 obj (x) endobj'), 0).refs).toEqual([]);
    expect(scanObject(bytes('5 0 obj 42 endobj'), 0).keys.size).toBe(0);
  });

  it('reads value helpers', () => {
    const src = bytes('1 0 obj << /Root 9 0 R /N 3 >> endobj');
    const o = scanObject(src, 0);
    expect(refAt(src, o.keys.get('Root'))).toBe(9);
    expect(refAt(src, o.keys.get('N'))).toBeNull();
  });
});

describe('indexPdf', () => {
  it('indexes a file object by object, skipping the xref table, and reads the trailer', () => {
    const pdf = makePdf(
      [
        '1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj',
        '2 0 obj << /Type /Pages /Kids [ 3 0 R ] /Count 1 >> endobj',
        '3 0 obj << /Type /Page /Parent 2 0 R /Contents 5 0 R /MediaBox [0 0 100 100] >> endobj',
        '5 0 obj << /Length 4 >> stream\nq Q\nendstream endobj',
      ],
      1,
    );
    const idx = indexPdf(pdf);
    expect([...idx.objects.keys()]).toEqual([1, 2, 3, 5]);
    expect(refAt(pdf, idx.trailer.get('Root'))).toBe(1);
    expect(idx.highest).toBe(5);
    expect(idx.version).toBe('1.7');
    for (const o of idx.order) expect(text(pdf.subarray(o.start, o.start + 8))).toMatch(new RegExp(`^${o.num} 0 obj`));
  });
});

// ---------------------------------------------------------------- properties

/** Random PDF values, built as source text and as the value they denote. */
const name = fc.stringMatching(/^[A-Za-z][A-Za-z0-9]{0,6}$/);
const safeStringBody = fc.array(fc.constantFrom('a', 'b', ' ', '1', '0', 'R', '(', ')', '\\', '<', '>', '/', '%', '\n'), { maxLength: 12 });

function literal(chars: string[]): { src: string; bytes: number[] } {
  // Escape parentheses and backslashes so that any sequence is a valid literal string.
  let src = '(';
  const out: number[] = [];
  for (const c of chars) {
    src += c === '(' || c === ')' || c === '\\' ? '\\' + c : c;
    out.push(c.charCodeAt(0));
  }
  return { src: src + ')', bytes: out };
}

type Gen = { src: string; value: PdfValue; refs: number[] };
const valueArb: fc.Arbitrary<Gen> = fc.letrec<{ v: Gen }>((tie) => ({
  v: fc.oneof(
    { depthSize: 'small', withCrossShrink: true },
    fc.integer({ min: -100000, max: 100000 }).map((n) => ({ src: String(n), value: n, refs: [] })),
    fc.double({ min: -1000, max: 1000, noNaN: true }).map((d) => {
      const s = d.toFixed(3);
      return { src: s, value: { real: Number(s) }, refs: [] };
    }),
    name.map((n) => ({ src: '/' + n, value: { name: n }, refs: [] })),
    fc.constantFrom<Gen>(
      { src: 'true', value: true, refs: [] },
      { src: 'false', value: false, refs: [] },
      { src: 'null', value: null, refs: [] },
    ),
    safeStringBody.map((cs) => {
      const l = literal(cs);
      return { src: l.src, value: { str: Uint8Array.from(l.bytes) }, refs: [] };
    }),
    fc.uint8Array({ maxLength: 6 }).map((b) => ({
      src: '<' + [...b].map((x) => x.toString(16).padStart(2, '0')).join('') + '>',
      value: { str: b },
      refs: [],
    })),
    fc.integer({ min: 1, max: 5000 }).map((n) => ({ src: `${n} 0 R`, value: { ref: n, gen: 0 }, refs: [n] })),
    fc.array(tie('v'), { maxLength: 5 }).map((xs) => ({
      src: '[' + xs.map((x) => x.src).join(' ') + ']',
      value: xs.map((x) => x.value),
      refs: xs.flatMap((x) => x.refs),
    })),
    fc.uniqueArray(fc.tuple(name, tie('v')), { maxLength: 5, selector: ([k]) => k }).map((es) => ({
      src: '<<' + es.map(([k, x]) => `/${k} ${x.src}`).join(' ') + '>>',
      value: { dict: new Map(es.map(([k, x]) => [k, x.value])) },
      refs: es.flatMap(([, x]) => x.refs),
    })),
  ),
})).v;

describe('properties', () => {
  it('the scanner finds exactly the references a value holds, in order', () => {
    fc.assert(
      fc.property(valueArb, fc.constantFrom(' ', '\n', '\r\n', '  % c 1 0 R\n'), (g, ws) => {
        const src = `17 0 obj${ws}${g.src}${ws}endobj\n`;
        const o = scanObject(bytes(src), 0);
        expect(o.refs.map((r) => r.num)).toEqual(g.refs);
        expect(o.end).toBe(src.length);
      }),
      { numRuns: 2000 },
    );
  });

  it('the value parser reads what was written', () => {
    fc.assert(
      fc.property(valueArb, (g) => {
        expect(parseObject(bytes(`3 0 obj ${g.src} endobj`)).value).toEqual(g.value);
      }),
      { numRuns: 2000 },
    );
  });

  it('a value rebuilt through MuPDF\'s object API is the object MuPDF reads from the file', () => {
    fc.assert(
      fc.property(valueArb, (g) => {
        const pdf = makePdf(
          [
            '1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj',
            '2 0 obj << /Type /Pages /Kids [] /Count 0 >> endobj',
            `3 0 obj ${g.src} endobj`,
          ],
          1,
        );
        const doc = mupdf.Document.openDocument(pdf, 'application/pdf').asPDF()!;
        try {
          const fromFile = doc.newIndirect(3).resolve().toString(true);
          const rebuilt = toMupdf(doc, parseObject(bytes(`3 0 obj ${g.src} endobj`)).value).toString(true);
          expect(rebuilt).toBe(fromFile);
        } finally {
          doc.destroy();
        }
      }),
      { numRuns: 500 },
    );
  });
});
