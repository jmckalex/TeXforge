/**
 * Made-up xlsx files for the xlsx reader's tests (docs/25 §4, stage 9): the ZIP archives and their
 * XML are built here, by hand, since no spreadsheet program is at hand. Timestamps are fixed, so a
 * run gives the same archives again (given the same zlib).
 *
 *   node packages/tables/test/fixtures/make-xlsx.ts     write the files beside this script
 *
 * Besides good workbooks, a few hostile ones: a zip bomb, an entity bomb, nesting too deep, a
 * relationship that climbs out of the archive, an encrypted entry, an OLE compound file.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

export interface ZipItem {
  name: string;
  data: Uint8Array | string;
  /** 0 stored, 8 deflate (the default). */
  method?: number;
  /** Bytes written as the entry's data as they are (a damaged or hostile entry); `data` is then what it claims to hold. */
  raw?: Uint8Array;
  /** Overrides of what the headers say. */
  crc?: number;
  size?: number;
  flags?: number;
}

export interface ZipBuild {
  /** Write ZIP64 records (sizes and offsets in ZIP64 fields, a ZIP64 end record). */
  zip64?: boolean;
}

const enc = new TextEncoder();
const bytesOf = (d: Uint8Array | string): Uint8Array => (typeof d === 'string' ? enc.encode(d) : d);

class Out {
  parts: number[] = [];
  u8(...v: number[]): void {
    for (const x of v) this.parts.push(x & 0xff);
  }
  u16(v: number): void {
    this.u8(v, v >>> 8);
  }
  u32(v: number): void {
    this.u8(v, v >>> 8, v >>> 16, v >>> 24);
  }
  u64(v: number): void {
    this.u32(v % 0x100000000);
    this.u32(Math.floor(v / 0x100000000));
  }
  bytes(b: Uint8Array): void {
    for (const x of b) this.parts.push(x);
  }
  get length(): number {
    return this.parts.length;
  }
}

/** A ZIP archive of the items, written by hand (1980-01-01 00:00 for every entry). */
export function buildZip(items: ZipItem[], o: ZipBuild = {}): Uint8Array {
  const out = new Out();
  const central: Array<{ item: ZipItem; name: Uint8Array; offset: number; crc: number; csize: number; usize: number; method: number; flags: number }> = [];
  for (const item of items) {
    const name = enc.encode(item.name);
    const data = bytesOf(item.data);
    const method = item.method ?? 8;
    const body = item.raw ?? (method === 8 ? new Uint8Array(zlib.deflateRawSync(data, { level: 6 })) : data);
    const crc = item.crc ?? zlib.crc32(data) >>> 0;
    const usize = item.size ?? data.length;
    const flags = (item.flags ?? 0) | (/[^\x20-\x7e]/.test(item.name) ? 0x800 : 0);
    const offset = out.length;
    out.u32(0x04034b50);
    out.u16(o.zip64 ? 45 : 20);
    out.u16(flags);
    out.u16(method);
    out.u16(0);
    out.u16(0x21);
    out.u32(crc);
    out.u32(o.zip64 ? 0xffffffff : body.length);
    out.u32(o.zip64 ? 0xffffffff : usize);
    out.u16(name.length);
    out.u16(o.zip64 ? 20 : 0);
    out.bytes(name);
    if (o.zip64) {
      out.u16(1);
      out.u16(16);
      out.u64(usize);
      out.u64(body.length);
    }
    out.bytes(body);
    central.push({ item, name, offset, crc, csize: body.length, usize, method, flags });
  }
  const cdOffset = out.length;
  for (const c of central) {
    out.u32(0x02014b50);
    out.u16(o.zip64 ? 45 : 20);
    out.u16(o.zip64 ? 45 : 20);
    out.u16(c.flags);
    out.u16(c.method);
    out.u16(0);
    out.u16(0x21);
    out.u32(c.crc);
    out.u32(o.zip64 ? 0xffffffff : c.csize);
    out.u32(o.zip64 ? 0xffffffff : c.usize);
    out.u16(c.name.length);
    out.u16(o.zip64 ? 28 : 0);
    out.u16(0);
    out.u16(0);
    out.u16(0);
    out.u32(0);
    out.u32(o.zip64 ? 0xffffffff : c.offset);
    out.bytes(c.name);
    if (o.zip64) {
      out.u16(1);
      out.u16(24);
      out.u64(c.usize);
      out.u64(c.csize);
      out.u64(c.offset);
    }
  }
  const cdSize = out.length - cdOffset;
  if (o.zip64) {
    const end64 = out.length;
    out.u32(0x06064b50);
    out.u64(44);
    out.u16(45);
    out.u16(45);
    out.u32(0);
    out.u32(0);
    out.u64(central.length);
    out.u64(central.length);
    out.u64(cdSize);
    out.u64(cdOffset);
    out.u32(0x07064b50);
    out.u32(0);
    out.u64(end64);
    out.u32(1);
  }
  out.u32(0x06054b50);
  out.u16(0);
  out.u16(0);
  out.u16(o.zip64 ? 0xffff : central.length);
  out.u16(o.zip64 ? 0xffff : central.length);
  out.u32(o.zip64 ? 0xffffffff : cdSize);
  out.u32(o.zip64 ? 0xffffffff : cdOffset);
  out.u16(0);
  return Uint8Array.from(out.parts);
}

// ---------------------------------------------------------------- the parts of a workbook

const NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const RNS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const DECL = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';

export interface SheetSpec {
  name: string;
  state?: 'visible' | 'hidden' | 'veryHidden';
  /** The sheet's XML inside `<sheetData>`. */
  data: string;
  /** After `</sheetData>` (mergeCells and the like). */
  after?: string;
}

export interface WorkbookSpec {
  sheets: SheetSpec[];
  shared?: string[];
  styles?: string;
  date1904?: boolean;
  macros?: boolean;
  /** Extra relationships of the workbook, as XML. */
  extraRels?: string;
  /** Leave the workbook's relationships out. */
  noWorkbookRels?: boolean;
  /** Extra entries. */
  extra?: ZipItem[];
}

const esc = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export function workbookItems(w: WorkbookSpec): ZipItem[] {
  const main = w.macros ? 'application/vnd.ms-excel.sheet.macroEnabled.main+xml' : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml';
  const types =
    `${DECL}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>' +
    (w.macros ? '<Default Extension="bin" ContentType="application/vnd.ms-office.vbaProject"/>' : '') +
    `<Override PartName="/xl/workbook.xml" ContentType="${main}"/>` +
    w.sheets.map((_, k) => `<Override PartName="/xl/worksheets/sheet${k + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('') +
    (w.shared ? '<Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/>' : '') +
    (w.styles ? '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' : '') +
    '</Types>';
  const rootRels = `${DECL}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>`;
  const workbook =
    `${DECL}<workbook xmlns="${NS}" xmlns:r="${RNS}"><workbookPr${w.date1904 ? ' date1904="1"' : ''}/><bookViews><workbookView/></bookViews><sheets>` +
    w.sheets.map((s, k) => `<sheet name="${esc(s.name)}" sheetId="${k + 1}"${s.state && s.state !== 'visible' ? ` state="${s.state}"` : ''} r:id="rId${k + 1}"/>`).join('') +
    '</sheets></workbook>';
  const n = w.sheets.length;
  const wbRels =
    `${DECL}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    w.sheets.map((_, k) => `<Relationship Id="rId${k + 1}" Type="${REL}/worksheet" Target="worksheets/sheet${k + 1}.xml"/>`).join('') +
    (w.styles ? `<Relationship Id="rId${n + 1}" Type="${REL}/styles" Target="styles.xml"/>` : '') +
    (w.shared ? `<Relationship Id="rId${n + 2}" Type="${REL}/sharedStrings" Target="sharedStrings.xml"/>` : '') +
    (w.extraRels ?? '') +
    '</Relationships>';
  const items: ZipItem[] = [
    { name: '[Content_Types].xml', data: types },
    { name: '_rels/.rels', data: rootRels },
    { name: 'xl/workbook.xml', data: workbook },
  ];
  if (!w.noWorkbookRels) items.push({ name: 'xl/_rels/workbook.xml.rels', data: wbRels });
  w.sheets.forEach((s, k) => items.push({ name: `xl/worksheets/sheet${k + 1}.xml`, data: `${DECL}<worksheet xmlns="${NS}" xmlns:r="${RNS}"><sheetData>${s.data}</sheetData>${s.after ?? ''}</worksheet>` }));
  if (w.styles) items.push({ name: 'xl/styles.xml', data: `${DECL}<styleSheet xmlns="${NS}">${w.styles}</styleSheet>` });
  if (w.shared) items.push({ name: 'xl/sharedStrings.xml', data: `${DECL}<sst xmlns="${NS}" count="${w.shared.length}" uniqueCount="${w.shared.length}">${w.shared.map((si) => `<si>${si}</si>`).join('')}</sst>` });
  if (w.extra) items.push(...w.extra);
  return items;
}

const t = (s: string): string => `<t${/^\s|\s$/.test(s) ? ' xml:space="preserve"' : ''}>${esc(s)}</t>`;

/** fonts 0 plain, 1 bold, 2 italic; cellXfs: 0 plain, 1 bold, 2 0.00%, 3 id 14, 4 d-mmm-yyyy, 5 #,##0.00, 6 0.00, 7 #,##0.000, 8 italic, 9 yyyy-mm-dd hh:mm, 10 h:mm AM/PM, 11 [h]:mm:ss, 12 accounting "$", 13 0.0E+00 */
const STYLES =
  '<numFmts count="4"><numFmt numFmtId="164" formatCode="d-mmm-yyyy"/><numFmt numFmtId="165" formatCode="#,##0.000"/><numFmt numFmtId="166" formatCode="yyyy-mm-dd hh:mm"/><numFmt numFmtId="167" formatCode="0.0E+00"/></numFmts>' +
  '<fonts count="3"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font><font><i/><sz val="11"/><name val="Calibri"/></font></fonts>' +
  '<fills count="1"><fill><patternFill patternType="none"/></fill></fills><borders count="1"><border/></borders>' +
  '<cellStyleXfs count="1"><xf numFmtId="0" fontId="1"/></cellStyleXfs>' +
  '<cellXfs count="14"><xf numFmtId="0" fontId="0"/><xf numFmtId="0" fontId="1" applyFont="1"/><xf numFmtId="10" fontId="0" applyNumberFormat="1"/>' +
  '<xf numFmtId="14" fontId="0" applyNumberFormat="1"/><xf numFmtId="164" fontId="0" applyNumberFormat="1"/><xf numFmtId="4" fontId="0" applyNumberFormat="1"/>' +
  '<xf numFmtId="2" fontId="0" applyNumberFormat="1"/><xf numFmtId="165" fontId="0" applyNumberFormat="1"/><xf numFmtId="0" fontId="2" applyFont="1"/>' +
  '<xf numFmtId="166" fontId="0"/><xf numFmtId="18" fontId="0"/><xf numFmtId="46" fontId="0"/><xf numFmtId="44" fontId="0"/><xf numFmtId="167" fontId="0"/></cellXfs>' +
  '<dxfs count="1"><dxf><font><b/></font></dxf></dxfs>';

function basic(): WorkbookSpec {
  const shared = [
    t('Item'),
    t('Count'),
    t('Share'),
    t('Date'),
    t('Price'),
    t('Done'),
    t('Apples'),
    '<r><rPr><b/></rPr><t>Pe</t></r><r><t>ars</t></r>',
    t('Figs & dates <fresh>'),
    '<r><t>東京</t></r><rPh sb="0" eb="2"><t>トウキョウ</t></rPh><phoneticPr fontId="1"/>',
    t('Café'),
    t('Tab_x0009_end'),
  ];
  const data =
    '<row r="1"><c r="A1" s="1" t="s"><v>0</v></c><c r="B1" s="1" t="s"><v>1</v></c><c r="C1" s="1" t="s"><v>2</v></c><c r="D1" s="1" t="s"><v>3</v></c><c r="E1" s="1" t="s"><v>4</v></c><c r="F1" s="1" t="s"><v>5</v></c></row>' +
    '<row r="2"><c r="A2" t="s"><v>6</v></c><c r="B2"><v>12</v></c><c r="C2" s="2"><v>0.125</v></c><c r="D2" s="3"><v>45366</v></c><c r="E2" s="5"><v>1234.5</v></c><c r="F2" t="b"><v>1</v></c></row>' +
    '<row r="3"><c r="A3" t="s"><v>7</v></c><c r="B3"><v>7</v></c><c r="C3" s="2"><v>0.5</v></c><c r="D3" s="4"><v>45367</v></c><c r="E3" s="6"><v>0.30000000000000004</v></c><c r="F3" t="b"><v>0</v></c></row>' +
    '<row r="4"><c r="A4" t="inlineStr" s="8"><is><t>Figs</t></is></c><c r="B4"><f>B2+B3</f><v>19</v></c><c r="C4" t="e"><f>1/0</f><v>#DIV/0!</v></c><c r="D4" t="str"><f>IF(1,"n/a")</f><v>n/a</v></c><c r="E4"><f>E2*2</f></c><c r="F4" s="1"/></row>' +
    '<row r="5"><c r="A5" t="s"><v>9</v></c><c r="B5"><v>1E-7</v></c><c r="C5"><v>1234567.891</v></c><c r="D5" t="d" s="3"><v>2024-03-17T00:00:00</v></c><c r="E5" s="7"><v>9876.54321</v></c><c r="F5" t="s"><v>10</v></c></row>' +
    '<row r="6"><c r="A6" t="s"><v>11</v></c><c r="B6" s="12"><v>-1234.5</v></c><c r="C6" s="13"><v>123456</v></c><c r="D6" t="s"><v>8</v></c></row>';
  return {
    shared,
    styles: STYLES,
    sheets: [
      { name: 'Data', data },
      { name: 'Notes', data: '<row r="1"><c r="A1" t="inlineStr"><is><t>Second sheet</t></is></c></row><row r="2"><c r="A2"><v>42</v></c></row>' },
      { name: 'Secret', state: 'hidden', data: '<row r="1"><c r="A1" t="inlineStr"><is><t>hidden</t></is></c></row>' },
    ],
  };
}

function dates1904(): WorkbookSpec {
  return {
    date1904: true,
    styles: STYLES,
    shared: [t('When'), t('Time')],
    sheets: [
      {
        name: 'Dates',
        data:
          '<row r="1"><c r="A1" t="s" s="1"><v>0</v></c><c r="B1" t="s" s="1"><v>1</v></c></row>' +
          '<row r="2"><c r="A2" s="3"><v>43904</v></c><c r="B2" s="10"><v>0.5</v></c></row>' +
          '<row r="3"><c r="A3" s="9"><v>43904.75</v></c><c r="B3" s="11"><v>1.5</v></c></row>' +
          '<row r="4"><c r="A4" s="4"><v>0</v></c><c r="B4" s="10"><v>0.75</v></c></row>',
      },
    ],
  };
}

function merged(): WorkbookSpec {
  return {
    styles: STYLES,
    sheets: [
      {
        name: 'Merged',
        data:
          '<row r="3"><c r="B3" t="inlineStr" s="1"><is><t>Results</t></is></c><c r="C3" s="1"/></row>' +
          '<row r="4"><c r="B4" t="inlineStr" s="1"><is><t>Group</t></is></c><c r="C4" t="inlineStr" s="1"><is><t>A</t></is></c><c r="D4" t="inlineStr" s="1"><is><t>B</t></is></c><c r="E4" t="inlineStr" s="1"><is><t>C</t></is></c></row>' +
          '<row r="5"><c r="B5" t="inlineStr"><is><t>G1</t></is></c><c r="C5"><v>1</v></c><c r="D5"><v>2</v></c><c r="E5"><v>3</v></c></row>' +
          '<row r="6"><c r="B6" t="inlineStr"><is><t>ignored</t></is></c><c r="C6"><v>4</v></c><c r="D6"><v>5</v></c><c r="E6"><v>6</v></c></row>' +
          '<row r="7"><c r="B7" t="inlineStr"><is><t>G2</t></is></c><c r="C7"><v>7</v></c><c r="D7"><v>8</v></c><c r="E7"><v>9</v></c></row>' +
          '<row r="100"><c r="Z100" s="1"/></row>',
        after: '<mergeCells count="3"><mergeCell ref="B3:E3"/><mergeCell ref="B5:B6"/><mergeCell ref="H20:I21"/></mergeCells>',
      },
    ],
  };
}

function inline(): WorkbookSpec {
  return {
    noWorkbookRels: true,
    sheets: [{ name: 'Plain', data: '<row><c t="inlineStr"><is><t>x</t></is></c><c t="inlineStr"><is><t>y</t></is></c></row><row><c><v>1</v></c><c><v>2.5</v></c></row><row><c><v>3</v></c><c><v>-4</v></c></row>' }],
  };
}

const garbage = (n: number, seed: number): Uint8Array => {
  const b = new Uint8Array(n);
  let x = seed;
  for (let i = 0; i < n; i++) {
    x = (x * 1103515245 + 12345) >>> 0;
    b[i] = x >>> 24;
  }
  return b;
};

/** The archives, by file name, with the items each was built from. */
export function fixtureItems(): Map<string, { items: ZipItem[]; build?: ZipBuild }> {
  const out = new Map<string, { items: ZipItem[]; build?: ZipBuild }>();
  out.set('basic.xlsx', { items: workbookItems(basic()) });
  out.set('dates1904.xlsx', { items: workbookItems(dates1904()) });
  out.set('merged.xlsx', { items: workbookItems(merged()) });
  out.set('inline.xlsx', { items: workbookItems(inline()) });
  // macros: the VBA part is garbage that does not even inflate; the reader must never touch it
  out.set('macro.xlsm', { items: workbookItems({ ...inline(), macros: true, extra: [{ name: 'xl/vbaProject.bin', data: 'never read', raw: garbage(64, 7), crc: 0 }] }) });
  out.set('zip64.xlsx', { items: workbookItems(inline()), build: { zip64: true } });
  // hostile
  const bomb = ' '.repeat(20 * 1024 * 1024);
  out.set('bomb.xlsx', { items: workbookItems({ sheets: [{ name: 'Bomb', data: '' }] }).map((it) => (it.name === 'xl/worksheets/sheet1.xml' ? { ...it, data: `<worksheet xmlns="${NS}"><sheetData>${bomb}</sheetData></worksheet>` } : it)) });
  const laughs = `<?xml version="1.0"?><!DOCTYPE lolz [<!ENTITY lol "lol"><!ENTITY lol2 "&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;"><!ENTITY lol3 "&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;">]><sst xmlns="${NS}"><si><t>&lol3;</t></si></sst>`;
  out.set('doctype.xlsx', { items: workbookItems({ ...inline(), shared: [t('x')] }).map((it) => (it.name === 'xl/sharedStrings.xml' ? { ...it, data: laughs } : it)) });
  out.set('deep.xlsx', { items: workbookItems({ sheets: [{ name: 'Deep', data: `<row r="1"><c r="A1"><v>1</v></c></row>`, after: `${'<extLst>'.repeat(300)}${'</extLst>'.repeat(300)}` }] }) });
  out.set('escape.xlsx', {
    items: workbookItems({ sheets: [{ name: 'Fine', data: '<row r="1"><c r="A1"><v>1</v></c></row>' }, { name: 'Outside', data: '' }, { name: 'External', data: '' }] }).map((it) =>
      it.name === 'xl/_rels/workbook.xml.rels'
        ? {
            ...it,
            data: `${DECL}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${REL}/worksheet" Target="../../../../etc/passwd"/><Relationship Id="rId3" Type="${REL}/worksheet" Target="file:///etc/passwd" TargetMode="External"/></Relationships>`,
          }
        : it,
    ),
  });
  out.set('encrypted-entry.xlsx', { items: workbookItems(inline()).map((it) => (it.name === 'xl/worksheets/sheet1.xml' ? { ...it, flags: 1 } : it)) });
  return out;
}

/** An OLE compound file's signature and some bytes: what an encrypted xlsx or an old .xls starts with. */
export const COMPOUND = Uint8Array.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, ...garbage(504, 3)]);

/** Every fixture's bytes, by file name. */
export function fixtureFiles(): Map<string, Uint8Array> {
  const out = new Map<string, Uint8Array>();
  for (const [name, { items, build }] of fixtureItems()) out.set(name, buildZip(items, build));
  out.set('encrypted.xlsx', COMPOUND);
  return out;
}

export const FIXTURES = path.dirname(fileURLToPath(import.meta.url));

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  for (const [name, bytes] of fixtureFiles()) {
    fs.writeFileSync(path.join(FIXTURES, name), bytes);
    console.log(`${name}: ${bytes.length} bytes`);
  }
}
