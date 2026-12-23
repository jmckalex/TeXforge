// The xlsx reader fuzzed (docs/25 §9, the security note): random bytes; every prefix of the good
// fixtures; byte flips; mutations of the ZIP's header fields; hostile text spliced into the XML of
// rebuilt archives; and random good workbooks, which must read back as written. For every input:
// readXlsx returns (never throws), a result keeps the limits it was given, and each call finishes
// well inside a time bound. The counts and the slowest call are printed at the end.
import fc from 'fast-check';
import { afterAll, describe, expect, it } from 'vitest';
import type { XlsxLimits } from '../../src/io/xlsx.ts';
import { DEFAULT_XLSX_LIMITS, readXlsx } from '../../src/io/xlsx.ts';
import { formatGeneral } from '../../src/io/numfmt.ts';
import { buildZip, fixtureFiles, fixtureItems, workbookItems } from '../fixtures/make-xlsx.ts';
import type { ZipItem } from '../fixtures/make-xlsx.ts';

/** Each call must finish within this (it takes milliseconds; the bound leaves room for a busy machine). */
const BOUND_MS = 2000;
const SMALL: Partial<XlsxLimits> = { maxRows: 4, maxColumns: 3, maxCells: 10, maxCellLength: 6, maxEntryBytes: 4096, maxTotalBytes: 8192, maxXmlDepth: 8, maxEntries: 12 };

const stats = { calls: 0, ok: 0, maxMs: 0, slowest: '', reasons: new Map<string, number>() };

function check(bytes: Uint8Array, label: string, limits?: Partial<XlsxLimits>): void {
  const lim = { ...DEFAULT_XLSX_LIMITS, ...limits };
  const t0 = performance.now();
  const r = readXlsx(bytes, limits ? { limits } : {});
  const ms = performance.now() - t0;
  stats.calls++;
  if (ms > stats.maxMs) {
    stats.maxMs = ms;
    stats.slowest = label;
  }
  expect(ms, `${label}: time`).toBeLessThan(BOUND_MS);
  if (!r.ok) {
    expect(typeof r.why).toBe('string');
    const key = r.why.replace(/"[^"]*"/g, '"…"').replace(/\d+/g, 'N');
    stats.reasons.set(key, (stats.reasons.get(key) ?? 0) + 1);
    return;
  }
  stats.ok++;
  const t = r.value;
  expect(t.rows.length).toBeGreaterThan(0);
  expect(t.rows.length).toBeLessThanOrEqual(lim.maxRows);
  expect(t.columns).toBeLessThanOrEqual(lim.maxColumns);
  expect(t.rows.length * t.columns).toBeLessThanOrEqual(lim.maxCells);
  expect(t.values.length).toBe(t.rows.length);
  expect(t.kinds.length).toBe(t.columns);
  expect(t.align.length).toBe(t.columns);
  expect(t.header).toBeLessThanOrEqual(t.rows.length);
  for (const [i, row] of t.rows.entries()) {
    expect(row.length).toBe(t.columns);
    expect(t.values[i]!.length).toBe(t.columns);
    for (const cell of row) expect(cell.length).toBeLessThanOrEqual(lim.maxCellLength);
  }
  const covered = new Set<number>();
  for (const s of t.spans) {
    expect(s.rows >= 1 && s.cols >= 1 && s.rows * s.cols > 1).toBe(true);
    expect(s.row + s.rows).toBeLessThanOrEqual(t.rows.length);
    expect(s.col + s.cols).toBeLessThanOrEqual(t.columns);
    for (let r2 = s.row; r2 < s.row + s.rows; r2++)
      for (let c = s.col; c < s.col + s.cols; c++) {
        expect(covered.has(r2 * t.columns + c)).toBe(false);
        covered.add(r2 * t.columns + c);
      }
  }
}

const files = fixtureFiles();
const good = ['basic.xlsx', 'dates1904.xlsx', 'merged.xlsx', 'inline.xlsx', 'macro.xlsm', 'zip64.xlsx'];
const goodBytes = good.map((n) => [n, files.get(n)!] as const);
const u32At = (b: Uint8Array, i: number): number => (b[i]! | (b[i + 1]! << 8) | (b[i + 2]! << 16) | (b[i + 3]! << 24)) >>> 0;

/** The offsets of the archive's header fields: in each local header, central record and end record, with their widths. */
function fields(b: Uint8Array): Array<[number, 2 | 4]> {
  const out: Array<[number, 2 | 4]> = [];
  for (let i = 0; i + 4 <= b.length; i++) {
    const s = u32At(b, i);
    if (s === 0x04034b50) for (const [o, w] of [[4, 2], [6, 2], [8, 2], [14, 4], [18, 4], [22, 4], [26, 2], [28, 2]] as const) out.push([i + o, w]);
    if (s === 0x02014b50) for (const [o, w] of [[8, 2], [10, 2], [16, 4], [20, 4], [24, 4], [28, 2], [30, 2], [32, 2], [34, 2], [42, 4]] as const) out.push([i + o, w]);
    if (s === 0x06054b50) for (const [o, w] of [[4, 2], [6, 2], [8, 2], [10, 2], [12, 4], [16, 4], [20, 2]] as const) out.push([i + o, w]);
    if (s === 0x06064b50) for (const o of [16, 20, 24, 28, 32, 36, 40, 44, 48, 52]) out.push([i + o, 4]);
    if (s === 0x07064b50) for (const o of [4, 8, 12, 16]) out.push([i + o, 4]);
  }
  return out.filter(([o, w]) => o + w <= b.length);
}

describe('readXlsx, fuzzed', () => {
  afterAll(() => {
    const top = [...stats.reasons.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12);
    console.log(`xlsx fuzz: ${stats.calls} calls, ${stats.ok} read, slowest ${stats.maxMs.toFixed(1)} ms (${stats.slowest}); refusals: ${top.map(([k, n]) => `${n}× ${k}`).join('; ')}`);
  });

  it('returns for random bytes, bare or behind a ZIP signature', () => {
    fc.assert(
      fc.property(fc.uint8Array({ maxLength: 4096 }), fc.constantFrom('', 'PK\x03\x04', 'PK\x05\x06'), (b, head) => {
        const pre = Uint8Array.from([...head].map((c) => c.charCodeAt(0)));
        check(Uint8Array.from([...pre, ...b]), 'random');
      }),
      { numRuns: 3000 },
    );
  });

  it('returns for every prefix and many suffixes of the good fixtures', () => {
    for (const [name, b] of goodBytes) {
      for (let n = 0; n < b.length; n++) check(b.subarray(0, n), `${name} cut to ${n}`);
      for (let n = 1; n < b.length; n += 7) check(b.subarray(n), `${name} from ${n}`);
    }
  });

  it('returns for byte flips, with the default limits and small ones', () => {
    fc.assert(
      fc.property(fc.constantFrom(...goodBytes), fc.array(fc.tuple(fc.nat(), fc.integer({ min: 0, max: 255 })), { minLength: 1, maxLength: 10 }), fc.boolean(), ([name, b], flips, small) => {
        const d = b.slice();
        for (const [at, v] of flips) d[at % d.length] = v;
        check(d, `${name} flipped`, small ? SMALL : undefined);
      }),
      { numRuns: 4000 },
    );
  });

  it('returns when the ZIP’s header fields lie', () => {
    const interesting = fc.oneof(fc.constantFrom(0, 1, 2, 8, 0x40, 0x41, 0x800, 0xff, 0xffff, 0x10000, 0x7fffffff, 0xffffffff), fc.nat({ max: 0xffffffff }));
    fc.assert(
      fc.property(fc.constantFrom(...goodBytes), fc.array(fc.tuple(fc.nat(), interesting, fc.integer({ min: -2, max: 2 })), { minLength: 1, maxLength: 4 }), ([name, b], edits) => {
        const d = b.slice();
        const fs = fields(d);
        for (const [pick, v, nudge] of edits) {
          const [at, w] = fs[pick % fs.length]!;
          const old = w === 2 ? d[at]! | (d[at + 1]! << 8) : u32At(d, at);
          const value = nudge !== 0 && pick % 3 === 0 ? old + nudge : v;
          for (let k = 0; k < w; k++) d[at + k] = (value >>> (8 * k)) & 0xff;
        }
        check(d, `${name} fields`);
      }),
      { numRuns: 4000 },
    );
  });

  it('returns when hostile text is spliced into the XML', () => {
    const pieces = fc.constantFrom(
      '<',
      '>',
      '</c>',
      '</row>',
      '<row>',
      '&',
      '&bogus;',
      '&#0;',
      '<!DOCTYPE x [<!ENTITY a "b">]>',
      '<![CDATA[',
      '<c r="XFD1048576"><v>1</v></c>',
      '<c r="A1048576"><v>2</v></c>',
      '<c r="ZZZZ1"><v>1</v></c>',
      '<c t="s"><v>99999999</v></c>',
      '<c t="s"><v>-1</v></c>',
      '<c t="d"><v>9999-99-99</v></c>',
      '<c t="b"><v>maybe</v></c>',
      '<c s="9999"><v>1e308</v></c>',
      '<c s="3"><v>-5</v></c>',
      '<c s="3"><v>1e300</v></c>',
      '<mergeCells><mergeCell ref="A1:XFD1048576"/><mergeCell ref="A1:B2"/><mergeCell ref="B1:C3"/></mergeCells>',
      '<numFmts><numFmt numFmtId="0" formatCode="[h]:mm:ss;# ????/????;@"/></numFmts>',
      `<numFmts><numFmt numFmtId="1" formatCode="${'0'.repeat(2000)}"/></numFmts>`,
      '<si><t>' + 'x'.repeat(50) + '</t></si>',
      '<a>'.repeat(40),
      '</a>'.repeat(40),
      ' r="0"',
      ' t="inlineStr"',
      ' xml:space="preserve"',
      '<sheet name="X" sheetId="9" r:id="rId99"/>',
      '<Relationship Id="rId1" Type="x/worksheet" Target="../../../etc/passwd"/>',
      '<Relationship Id="rId1" Type="x/officeDocument" Target="xl/workbook.bin"/>',
      '<workbookPr date1904="true"/>',
      '\u0000',
      '\ufffe',
    );
    const sources = ['basic.xlsx', 'merged.xlsx', 'dates1904.xlsx', 'inline.xlsx'].map((n) => fixtureItems().get(n)!);
    fc.assert(
      fc.property(fc.constantFrom(...sources), fc.nat(), fc.array(fc.tuple(fc.nat(), pieces), { minLength: 1, maxLength: 3 }), fc.boolean(), (src, which, splices, small) => {
        const xmlItems = src.items.filter((i) => typeof i.data === 'string');
        const target = xmlItems[which % xmlItems.length]!;
        let text = target.data as string;
        for (const [at, piece] of splices) {
          const k = at % (text.length + 1);
          text = text.slice(0, k) + piece + text.slice(k);
        }
        const items: ZipItem[] = src.items.map((i) => (i === target ? { ...i, data: text } : i));
        check(buildZip(items, src.build), `${target.name} spliced`, small ? SMALL : undefined);
      }),
      { numRuns: 2000 },
    );
  });

  it('returns for well-formed but odd workbooks: far cells, odd merges, odd formats and types', () => {
    const col = (n: number): string => {
      let s = '';
      for (let k = n + 1; k > 0; k = Math.floor((k - 1) / 26)) s = String.fromCharCode(65 + ((k - 1) % 26)) + s;
      return s;
    };
    const ref = fc.tuple(fc.oneof(fc.integer({ min: 0, max: 6 }), fc.integer({ min: 0, max: 16383 })), fc.oneof(fc.integer({ min: 1, max: 8 }), fc.integer({ min: 1, max: 1048576 }))).map(([c, r]) => `${col(c)}${r}`);
    const code = fc.constantFrom('General', '0', '0.00%', '#,##0.00', 'yyyy-mm-dd', 'd-mmm-yy', '[h]:mm:ss', 'mm:ss.000', '# ????/????', '0.00E+00', '@', '"x"@"y"', ';;;', '[>=1]"a";[<0]"b";0', '[$€-407]#,##0', '0;-0;"zero";@', 'hh:mm AM/PM', 'mmmmm dddd', '"' + 'L'.repeat(300) + '"0');
    const cellXml = fc.tuple(ref, fc.constantFrom('n', 's', 'str', 'inlineStr', 'b', 'e', 'd', 'x'), fc.integer({ min: 0, max: 20 }), fc.oneof(fc.double({ noNaN: true }), fc.constantFrom('', '0', '1', '-1', '1e308', 'abc', '2024-03-15T12:00:00', '99999999999'))).map(
      ([r, t, s, v]) => (t === 'inlineStr' ? `<c r="${r}" t="inlineStr" s="${s}"><is><t>${String(v)}</t></is></c>` : `<c r="${r}" t="${t}" s="${s}"><v>${String(v)}</v></c>`),
    );
    const merge = fc.tuple(ref, ref).map(([a, b]) => `<mergeCell ref="${a}:${b}"/>`);
    fc.assert(
      fc.property(fc.array(cellXml, { maxLength: 12 }), fc.array(merge, { maxLength: 4 }), fc.array(code, { minLength: 1, maxLength: 6 }), fc.boolean(), fc.boolean(), (cells, merges, codes, d1904, small) => {
        const styles =
          `<numFmts>${codes.map((c, k) => `<numFmt numFmtId="${164 + k}" formatCode="${c.replace(/&/g, '&amp;').replace(/"/g, '&quot;')}"/>`).join('')}</numFmts>` +
          '<fonts><font><b/></font><font><i val="0"/></font></fonts>' +
          `<cellXfs>${codes.map((_, k) => `<xf numFmtId="${164 + k}" fontId="${k % 3}"/>`).join('')}<xf numFmtId="14"/></cellXfs>`;
        const data = `<row r="1">${cells.join('')}</row>`;
        const bytes = buildZip(workbookItems({ styles, shared: ['<t>s0</t>', '<t>s1</t>'], date1904: d1904, sheets: [{ name: 'Odd', data, after: merges.length ? `<mergeCells>${merges.join('')}</mergeCells>` : '' }] }));
        check(bytes, 'odd workbook', small ? SMALL : undefined);
      }),
      { numRuns: 2000 },
    );
  });

  it('reads random good workbooks back as written', () => {
    const cell = fc.oneof(
      fc.constant(null),
      fc.boolean(),
      fc.double({ noNaN: true, noDefaultInfinity: true, min: -1e12, max: 1e12 }),
      fc.integer({ min: -1e6, max: 1e6 }),
      fc.string({ minLength: 1, maxLength: 12 }).filter((s) => !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\r\ufffe\uffff\ud800-\udfff]|_x/.test(s)),
    );
    const esc = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    fc.assert(
      fc.property(fc.array(fc.array(cell, { minLength: 1, maxLength: 5 }), { minLength: 1, maxLength: 6 }), fc.boolean(), (grid, shared) => {
        const strings: string[] = [];
        const data = grid
          .map((row, r) => {
            const cells = row
              .map((v, c) => {
                const ref = `${String.fromCharCode(65 + c)}${r + 1}`;
                if (v === null) return '';
                if (typeof v === 'boolean') return `<c r="${ref}" t="b"><v>${v ? 1 : 0}</v></c>`;
                if (typeof v === 'number') return `<c r="${ref}"><v>${String(Object.is(v, -0) ? 0 : v)}</v></c>`;
                if (shared) {
                  strings.push(`<t xml:space="preserve">${esc(v)}</t>`);
                  return `<c r="${ref}" t="s"><v>${strings.length - 1}</v></c>`;
                }
                return `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${esc(v)}</t></is></c>`;
              })
              .join('');
            return `<row r="${r + 1}">${cells}</row>`;
          })
          .join('');
        const bytes = buildZip(workbookItems({ sheets: [{ name: 'R', data }], ...(shared ? { shared: strings } : {}) }));
        const shown = grid.map((row) => row.map((v) => (v === null ? '' : typeof v === 'boolean' ? (v ? 'TRUE' : 'FALSE') : typeof v === 'number' ? formatGeneral(Object.is(v, -0) ? 0 : v) : v)));
        const width = Math.max(...shown.map((r) => r.length));
        const full = shown.map((r) => [...r, ...Array.from({ length: width - r.length }, () => '')]);
        // the reader trims empty rows and columns at the start and the end
        const rowsWith = full.map((r, i) => (r.some((x) => x !== '') ? i : -1)).filter((i) => i >= 0);
        const colsWith = Array.from({ length: width }, (_, c) => (full.some((r) => r[c] !== '') ? c : -1)).filter((c) => c >= 0);
        const r = readXlsx(bytes);
        check(bytes, 'random good workbook');
        if (rowsWith.length === 0) {
          expect(r.ok).toBe(false);
          return;
        }
        const [r0, r1, c0, c1] = [rowsWith[0]!, rowsWith[rowsWith.length - 1]!, colsWith[0]!, colsWith[colsWith.length - 1]!];
        const want = full.slice(r0, r1 + 1).map((row) => row.slice(c0, c1 + 1));
        expect(r.ok && r.value.rows).toEqual(want);
      }),
      { numRuns: 1500 },
    );
  });
});
