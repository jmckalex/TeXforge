/**
 * The xlsx reader (docs/25 §4 "xlsx, reading only", §8 risk 7, §10 decision 7): one sheet of a
 * workbook as a grid of the text its cells show, by a reader of TeXforge's own, with limits.
 *
 * What it reads, from the ZIP (zip.ts) by name into memory, never to disk:
 * - `[Content_Types].xml` and `_rels/.rels`: where the workbook is, whether it has macros;
 * - the workbook (sheets, their names and states, the 1904 date system) and its relationships,
 *   whose targets are only ever names of entries of the same archive (an external target, or one
 *   that climbs out of the archive with `..`, is refused);
 * - `sharedStrings.xml` (plain and rich text; phonetic runs left out);
 * - `styles.xml`: number formats (shown as Excel shows them, numfmt.ts) and whether a cell's font
 *   is bold or italic, nothing else;
 * - the one sheet: values, shared and inline strings, booleans, errors, dates; a formula gives its
 *   saved value only and is never evaluated; merged cells become spans.
 *
 * What it never reads: macros (`vbaProject.bin` is never inflated; an `.xlsm` is read as values
 * with a notice), external links, drawings, comments, `.xlsb` (refused), and an encrypted workbook
 * or an old `.xls` (an OLE compound file, refused). Errors are values; nothing throws.
 */
import type { ColumnKind, DataGrid, DataSpan, Deadline, IoResult, ReadLimits } from './data.ts';
import { DEFAULT_LIMITS, deadline, done, fail } from './data.ts';
import { formatCode, formatGeneral, formatNumber, formatText, isDateFormat, isoDate, isoToSerial } from './numfmt.ts';
import { guessHeader, readDate, readNumber } from './values.ts';
import { XmlAbort, scanXml, xmlBytesToText } from './xml.ts';
import type { XmlHandler } from './xml.ts';
import type { ZipArchive, ZipLimits } from './zip.ts';
import { DEFAULT_ZIP_LIMITS, openZip } from './zip.ts';

export interface XlsxLimits extends ReadLimits, ZipLimits {
  maxXmlDepth: number;
  maxAttributes: number;
}

/** The limits; `maxBytes` is the file's size. */
export const DEFAULT_XLSX_LIMITS: Readonly<XlsxLimits> = { ...DEFAULT_LIMITS, ...DEFAULT_ZIP_LIMITS, maxXmlDepth: 256, maxAttributes: 256 };

export type XlsxValue = number | boolean | string | null;

export interface XlsxSheetInfo {
  name: string;
  /** Its place among the workbook's sheets, from 0. */
  index: number;
  hidden: boolean;
  kind: 'worksheet' | 'chartsheet' | 'other';
}

export interface XlsxTable extends DataGrid {
  /** The sheet read. */
  sheet: string;
  sheets: XlsxSheetInfo[];
  /** Each slot's value: a number (a date as its serial number), a boolean, text (an error such as `#DIV/0!` too), or null. */
  values: XlsxValue[][];
  /** The workbook carries macros (never read). */
  macros: boolean;
  date1904: boolean;
}

export interface XlsxOptions {
  /** A sheet's name, or its index from 0. By default the first sheet that is not hidden. */
  sheet?: string | number;
  limits?: Partial<XlsxLimits>;
}

interface SheetRef extends XlsxSheetInfo {
  /** The entry's name in the archive; null when the target is outside it. */
  part: string | null;
  external: boolean;
}

interface Workbook {
  zip: ZipArchive;
  sheets: SheetRef[];
  date1904: boolean;
  macros: boolean;
  shared: string | null;
  styles: string | null;
}

interface Ctx {
  lim: XlsxLimits;
  dl: Deadline;
}

/** Styles, fonts and number formats each (Excel's own limit is 64,000 cell formats). */
const MAX_STYLES = 65_536;

const CFB = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];

/** Text from an OOXML string: `_xHHHH_` stands for the character HHHH (`_x000D_`, a carriage return). */
const unescapeX = (s: string): string => (s.indexOf('_x') < 0 ? s : s.replace(/_x([0-9A-Fa-f]{4})_/g, (_, h: string) => String.fromCharCode(parseInt(h, 16))));

/** A relationship's target as an entry name of the archive, from the directory of the part it belongs to; null for one outside it. */
export function resolvePart(dir: string, target: string): string | null {
  if (/^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith('//') || target.includes('\\')) return null;
  let t = target;
  try {
    t = decodeURIComponent(target);
  } catch {
    return null;
  }
  const path = t.startsWith('/') ? t.slice(1) : dir + t;
  const out: string[] = [];
  for (const seg of path.split('/')) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..') {
      if (out.length === 0) return null;
      out.pop();
    } else out.push(seg);
  }
  return out.length ? out.join('/') : null;
}

const dirOf = (part: string): string => part.slice(0, part.lastIndexOf('/') + 1);
const relsOf = (part: string): string => `${dirOf(part)}_rels/${part.slice(part.lastIndexOf('/') + 1)}.rels`;

function xml(ctx: Ctx, wb: { zip: ZipArchive }, part: string, h: XmlHandler): IoResult<null> {
  const r = wb.zip.read(part);
  if (!r.ok) return r;
  return scanXml(xmlBytesToText(r.value), h, { limits: { maxLength: ctx.lim.maxEntryBytes, maxDepth: ctx.lim.maxXmlDepth, maxAttributes: ctx.lim.maxAttributes }, deadline: ctx.dl });
}

interface Rel {
  type: string;
  target: string;
  external: boolean;
}

function readRels(ctx: Ctx, wb: { zip: ZipArchive }, part: string): IoResult<Map<string, Rel>> {
  const rels = new Map<string, Rel>();
  if (!wb.zip.entry(part)) return done(rels);
  const r = xml(ctx, wb, part, {
    open(name, a) {
      if (name !== 'Relationship') return;
      const id = a.get('Id');
      if (id === undefined || rels.has(id)) return;
      rels.set(id, { type: a.get('Type') ?? '', target: a.get('Target') ?? '', external: (a.get('TargetMode') ?? '').toLowerCase() === 'external' });
    },
  });
  return r.ok ? done(rels) : r;
}

function openWorkbook(bytes: Uint8Array, ctx: Ctx): IoResult<Workbook> {
  if (bytes.length > ctx.lim.maxBytes) return fail(`the file is larger than ${ctx.lim.maxBytes} bytes`);
  if (bytes.length >= 8 && CFB.every((b, i) => bytes[i] === b)) {
    return fail('an encrypted workbook or an old .xls file (a compound file), which is not read: save it as .xlsx without a password');
  }
  if (bytes.length < 4 || bytes[0] !== 0x50 || bytes[1] !== 0x4b) return fail('not an xlsx file (not a ZIP archive)');
  const z = openZip(bytes, { limits: ctx.lim, deadline: ctx.dl });
  if (!z.ok) return z;
  const zip = z.value;
  const wbz = { zip };
  let macros = false;
  let binary = false;
  for (const name of zip.entries.keys()) {
    const lower = name.toLowerCase();
    if (lower.endsWith('vbaproject.bin')) macros = true;
    if (lower === 'xl/workbook.bin') binary = true;
  }
  if (zip.entry('[Content_Types].xml')) {
    const r = xml(ctx, wbz, '[Content_Types].xml', {
      open(name, a) {
        if (name !== 'Override' && name !== 'Default') return;
        const type = (a.get('ContentType') ?? '').toLowerCase();
        if (type.includes('macroenabled') || type.includes('vbaproject')) macros = true;
        if (type.includes('sheet.binary')) binary = true;
      },
    });
    if (!r.ok) return r;
  }
  // the workbook: the package's office document
  let wbPart = 'xl/workbook.xml';
  const root = readRels(ctx, wbz, '_rels/.rels');
  if (!root.ok) return root;
  for (const rel of root.value.values()) {
    if (!rel.type.endsWith('/officeDocument') || rel.external) continue;
    const p = resolvePart('', rel.target);
    if (p && zip.entry(p)) wbPart = zip.entry(p)!.name;
    break;
  }
  if (binary || wbPart.toLowerCase().endsWith('.bin')) return fail('an .xlsb (binary) workbook, which is not read: save it as .xlsx');
  if (!zip.entry(wbPart)) return fail('not an xlsx file (no workbook in it)');
  const raw: Array<{ name: string; state: string; id: string }> = [];
  let date1904 = false;
  const stack: string[] = [];
  const wr = xml(ctx, wbz, wbPart, {
    open(name, a, empty) {
      if (name === 'sheet' && stack[stack.length - 1] === 'sheets') raw.push({ name: a.get('name') ?? '', state: a.get('state') ?? 'visible', id: a.get('id') ?? '' });
      if (name === 'workbookPr') date1904 = /^(1|true)$/i.test(a.get('date1904') ?? '');
      if (raw.length > ctx.lim.maxEntries) throw new XmlAbort(`a workbook of more than ${ctx.lim.maxEntries} sheets`);
      if (!empty) stack.push(name);
    },
    close() {
      stack.pop();
    },
  });
  if (!wr.ok) return wr;
  const rels = readRels(ctx, wbz, relsOf(wbPart));
  if (!rels.ok) return rels;
  const dir = dirOf(wbPart);
  const target = (suffix: string, fallback: string): string | null => {
    for (const rel of rels.value.values()) {
      if (!rel.type.endsWith(suffix) || rel.external) continue;
      const p = resolvePart(dir, rel.target);
      return p && zip.entry(p) ? zip.entry(p)!.name : null;
    }
    return zip.entry(fallback)?.name ?? null;
  };
  const sheets: SheetRef[] = raw.map((s, index) => {
    const rel = rels.value.get(s.id);
    const hidden = s.state !== 'visible';
    if (!rel) {
      const guess = zip.entry(`${dir}worksheets/sheet${index + 1}.xml`);
      return { name: s.name, index, hidden, kind: 'worksheet', part: guess?.name ?? null, external: false };
    }
    const kind = rel.type.endsWith('/worksheet') ? 'worksheet' : rel.type.endsWith('/chartsheet') ? 'chartsheet' : 'other';
    const p = rel.external ? null : resolvePart(dir, rel.target);
    return { name: s.name, index, hidden, kind, part: p ? (zip.entry(p)?.name ?? p) : null, external: rel.external };
  });
  if (sheets.length === 0 && zip.entry(`${dir}worksheets/sheet1.xml`)) {
    sheets.push({ name: 'Sheet1', index: 0, hidden: false, kind: 'worksheet', part: zip.entry(`${dir}worksheets/sheet1.xml`)!.name, external: false });
  }
  return done({ zip, sheets, date1904, macros, shared: target('/sharedStrings', `${dir}sharedStrings.xml`), styles: target('/styles', `${dir}styles.xml`) });
}

const info = (s: SheetRef): XlsxSheetInfo => ({ name: s.name, index: s.index, hidden: s.hidden, kind: s.kind });

const context = (o: { limits?: Partial<XlsxLimits> }): Ctx => {
  const lim: XlsxLimits = { ...DEFAULT_XLSX_LIMITS, ...o.limits };
  return { lim, dl: deadline(lim.timeLimitMs) };
};

/** The sheets of a workbook, without reading any of them. */
export function xlsxSheets(bytes: Uint8Array, o: { limits?: Partial<XlsxLimits> } = {}): IoResult<XlsxSheetInfo[]> {
  try {
    const wb = openWorkbook(bytes, context(o));
    return wb.ok ? done(wb.value.sheets.map(info), wb.notices) : wb;
  } catch {
    return fail('a workbook that could not be read');
  }
}

/** One sheet of a workbook as a grid of the text its cells show, with values, spans and kinds. */
export function readXlsx(bytes: Uint8Array, o: XlsxOptions = {}): IoResult<XlsxTable> {
  try {
    return read(bytes, o, context(o));
  } catch {
    return fail('a workbook that could not be read');
  }
}

interface Style {
  code: string;
  date: boolean;
  emph: string;
}

function readStyles(ctx: Ctx, wb: Workbook): IoResult<Style[]> {
  if (!wb.styles) return done([]);
  const custom = new Map<number, string>();
  const fonts: string[] = [];
  const xfs: Array<{ fmt: number; font: number }> = [];
  const stack: string[] = [];
  let font = -1;
  const r = xml(ctx, wb, wb.styles, {
    open(name, a, empty) {
      const parent = stack[stack.length - 1];
      const grand = stack[stack.length - 2];
      if (name === 'numFmt' && parent === 'numFmts') {
        const id = Number(a.get('numFmtId'));
        if (Number.isInteger(id) && id >= 0) custom.set(id, a.get('formatCode') ?? 'General');
      } else if (name === 'font' && parent === 'fonts' && grand === 'styleSheet') {
        fonts.push('');
        font = fonts.length - 1;
      } else if ((name === 'b' || name === 'i') && parent === 'font' && grand === 'fonts' && font >= 0) {
        const on = !/^(0|false)$/i.test(a.get('val') ?? '1');
        if (on && !fonts[font]!.includes(name)) fonts[font] = name === 'b' ? `b${fonts[font]}` : `${fonts[font]}i`;
      } else if (name === 'xf' && parent === 'cellXfs') xfs.push({ fmt: Number(a.get('numFmtId') ?? 0) || 0, font: Number(a.get('fontId') ?? 0) || 0 });
      if (xfs.length > MAX_STYLES || fonts.length > MAX_STYLES || custom.size > MAX_STYLES) throw new XmlAbort(`a styles part with more than ${MAX_STYLES} styles`);
      if (!empty) stack.push(name);
      else if (name === 'font') font = -1;
    },
    close(name) {
      stack.pop();
      if (name === 'font') font = -1;
    },
  });
  if (!r.ok) return r;
  const formats = new Map<number, { code: string; date: boolean }>();
  return done(
    xfs.map((x) => {
      let f = formats.get(x.fmt);
      if (!f) {
        const code = formatCode(x.fmt, custom);
        f = { code, date: isDateFormat(code) };
        formats.set(x.fmt, f);
      }
      return { code: f.code, date: f.date, emph: fonts[x.font] ?? '' };
    }),
  );
}

function readShared(ctx: Ctx, wb: Workbook): IoResult<string[]> {
  if (!wb.shared) return done([]);
  const out: string[] = [];
  let inSi = false;
  let inT = false;
  let phonetic = 0;
  let cur = '';
  const r = xml(ctx, wb, wb.shared, {
    open(name, _a, empty) {
      if (name === 'si') {
        cur = '';
        inSi = !empty;
        if (empty) out.push('');
      } else if (name === 'rPh' && !empty) phonetic++;
      else if (name === 't' && inSi && phonetic === 0 && !empty) inT = true;
      if (out.length > ctx.lim.maxCells) throw new XmlAbort(`more than ${ctx.lim.maxCells} shared strings`);
    },
    close(name) {
      if (name === 'si') {
        out.push(unescapeX(cur));
        inSi = false;
      } else if (name === 't') inT = false;
      else if (name === 'rPh') phonetic--;
    },
    text(t) {
      if (!inT) return;
      cur += t;
      if (cur.length > ctx.lim.maxCellLength) throw new XmlAbort(`a cell longer than ${ctx.lim.maxCellLength} characters`);
    },
  });
  return r.ok ? done(out) : r;
}

/** A cell reference (`B12`) as 0-based row and column, or null. */
export function cellRef(ref: string): { row: number; col: number } | null {
  const m = /^\$?([A-Za-z]{1,3})\$?(\d{1,7})$/.exec(ref);
  if (!m) return null;
  let col = 0;
  for (const ch of m[1]!.toUpperCase()) col = col * 26 + (ch.charCodeAt(0) - 64);
  const row = Number(m[2]);
  if (col < 1 || col > 16384 || row < 1 || row > 1048576) return null;
  return { row: row - 1, col: col - 1 };
}

type CellKind = 'number' | 'date' | 'text';

function read(bytes: Uint8Array, o: XlsxOptions, ctx: Ctx): IoResult<XlsxTable> {
  const opened = openWorkbook(bytes, ctx);
  if (!opened.ok) return opened;
  const wb = opened.value;
  const notices: string[] = [];
  if (wb.macros) notices.push('the workbook has macros: its values are read, its macros never');
  // the sheet
  let pick: SheetRef | undefined;
  if (typeof o.sheet === 'string') {
    const want = o.sheet;
    pick = wb.sheets.find((s) => s.name === want) ?? wb.sheets.find((s) => s.name.toLowerCase() === want.toLowerCase());
    if (!pick) return fail(`the workbook has no sheet named ${JSON.stringify(want)}`);
  } else if (typeof o.sheet === 'number') {
    pick = wb.sheets[o.sheet];
    if (!pick) return fail(`the workbook has no sheet ${o.sheet + 1}`);
  } else pick = wb.sheets.find((s) => !s.hidden && s.kind === 'worksheet') ?? wb.sheets.find((s) => s.kind === 'worksheet');
  if (!pick) return fail('the workbook has no worksheet');
  if (pick.kind === 'chartsheet') return fail(`${JSON.stringify(pick.name)} is a chart sheet, which holds no cells`);
  if (pick.kind !== 'worksheet') return fail(`${JSON.stringify(pick.name)} is not a worksheet`);
  if (pick.external) return fail(`${JSON.stringify(pick.name)} is an external link, which is not read`);
  if (!pick.part) return fail(`${JSON.stringify(pick.name)} points outside the workbook (refused)`);
  if (!wb.zip.entry(pick.part)) return fail(`${JSON.stringify(pick.name)} is missing from the workbook`);
  if (wb.sheets.length > 1) notices.push(`the workbook has ${wb.sheets.length} sheets; ${JSON.stringify(pick.name)} is read`);
  const styles = readStyles(ctx, wb);
  if (!styles.ok) return styles;
  const shared = readShared(ctx, wb);
  if (!shared.ok) return shared;
  const sst = shared.value;
  const lim = ctx.lim;

  // the cells, as found
  const cRow: number[] = [];
  const cCol: number[] = [];
  const cText: string[] = [];
  const cValue: XlsxValue[] = [];
  const cKind: CellKind[] = [];
  const cEmph: string[] = [];
  const merges: DataSpan[] = [];
  let anyEmph = false;
  let missingShared = 0;
  let unsaved = 0;
  const stack: string[] = [];
  let row = -1;
  let nextCol = 0;
  // the cell being read
  let cell: { row: number; col: number; t: string; s: number; v: string; hasV: boolean; f: boolean; is: string } | null = null;
  let inV = false;
  let inIsT = false;
  let phonetic = 0;
  const grow = (s: string, t: string): string => {
    const r = s + t;
    if (r.length > lim.maxCellLength) throw new XmlAbort(`a cell longer than ${lim.maxCellLength} characters`);
    return r;
  };
  const finish = (): void => {
    const c = cell!;
    cell = null;
    nextCol = c.col + 1;
    if (c.f && !c.hasV) unsaved++;
    const st = styles.value[c.s];
    let text = '';
    let value: XlsxValue = null;
    let kind: CellKind = 'text';
    const v = c.v;
    switch (c.t) {
      case 's': {
        const k = Number(v.trim());
        if (v.trim() === '' || !Number.isInteger(k) || k < 0 || k >= sst.length) {
          if (c.hasV) missingShared++;
        } else value = text = sst[k]!;
        break;
      }
      case 'str':
      case 'inlineStr': {
        const s = unescapeX(c.t === 'str' ? v : c.is);
        if (s !== '') value = text = s;
        break;
      }
      case 'b':
        if (v.trim() !== '') {
          value = /^(1|true)$/i.test(v.trim());
          text = value ? 'TRUE' : 'FALSE';
        }
        break;
      case 'e':
        if (v !== '') value = text = v;
        break;
      case 'd': {
        const serial = isoToSerial(v, wb.date1904);
        if (serial === null) {
          if (v !== '') value = text = v;
        } else {
          value = serial;
          kind = 'date';
          text = st?.date ? formatNumber(serial, st.code, wb.date1904) : isoDate(serial, wb.date1904);
        }
        break;
      }
      default: {
        const t = v.trim();
        if (t === '') break;
        const n = Number(t);
        if (!Number.isFinite(n)) {
          value = text = t;
          break;
        }
        value = n;
        if (st?.date) {
          kind = 'date';
          text = formatNumber(n, st.code, wb.date1904);
        } else {
          kind = 'number';
          text = st && st.code !== '@' ? formatNumber(n, st.code, wb.date1904) : formatGeneral(n);
        }
      }
    }
    if (value === null || text === '') return;
    if (typeof value === 'string' && st && c.t !== 'e') text = formatText(text, st.code);
    // a format's literals can make the text longer than the value
    if (text.length > lim.maxCellLength) throw new XmlAbort(`a cell longer than ${lim.maxCellLength} characters`);
    if (kind === 'text' && typeof value === 'string') kind = readNumber(text) !== null ? 'number' : readDate(text) !== null ? 'date' : 'text';
    if (cRow.length >= lim.maxCells) throw new XmlAbort(`a sheet of more than ${lim.maxCells} cells`);
    cRow.push(c.row);
    cCol.push(c.col);
    cText.push(text);
    cValue.push(value);
    cKind.push(kind);
    const e = st?.emph ?? '';
    cEmph.push(e);
    if (e) anyEmph = true;
  };
  const sr = xml(ctx, wb, pick.part, {
    open(name, a, empty) {
      const parent = stack[stack.length - 1];
      if (name === 'row' && parent === 'sheetData') {
        const r = Number(a.get('r'));
        row = Number.isInteger(r) && r >= 1 && r <= 1048576 ? r - 1 : row + 1;
        nextCol = 0;
      } else if (name === 'c' && parent === 'row') {
        const ref = a.get('r');
        let at: { row: number; col: number } | null;
        if (ref !== undefined) {
          at = cellRef(ref);
          if (!at) throw new XmlAbort(`a cell reference beyond the sheet's grid: ${ref.slice(0, 20)}`);
        } else at = { row: Math.max(0, row), col: nextCol };
        if (at.col > 16383) throw new XmlAbort("a cell beyond the sheet's grid");
        cell = { row: at.row, col: at.col, t: a.get('t') ?? 'n', s: Number(a.get('s') ?? 0) || 0, v: '', hasV: false, f: false, is: '' };
        if (empty) finish();
      } else if (cell && parent === 'c' && name === 'v') {
        cell.hasV = true;
        inV = !empty;
      } else if (cell && parent === 'c' && name === 'f') cell.f = true;
      else if (cell && name === 'rPh' && !empty) phonetic++;
      else if (cell && name === 't' && (parent === 'is' || parent === 'r') && phonetic === 0 && !empty) inIsT = true;
      else if (name === 'mergeCell' && parent === 'mergeCells') {
        const [x = '', y] = (a.get('ref') ?? '').split(':');
        const p = cellRef(x);
        const q = y === undefined ? p : cellRef(y);
        if (p && q) {
          const r0 = Math.min(p.row, q.row);
          const c0 = Math.min(p.col, q.col);
          merges.push({ row: r0, col: c0, rows: Math.abs(q.row - p.row) + 1, cols: Math.abs(q.col - p.col) + 1 });
          if (merges.length > lim.maxCells) throw new XmlAbort('too many merged cells');
        }
      }
      if (!empty) stack.push(name);
    },
    close(name) {
      stack.pop();
      if (name === 'c' && cell) finish();
      else if (name === 'v') inV = false;
      else if (name === 't') inIsT = false;
      else if (name === 'rPh') phonetic--;
    },
    text(t) {
      if (!cell) return;
      if (inV) cell.v = grow(cell.v, t);
      else if (inIsT) cell.is = grow(cell.is, t);
    },
  });
  if (!sr.ok) return sr;
  if (missingShared) notices.push(`${missingShared} cell${missingShared === 1 ? '' : 's'} named a shared string the workbook lacks; left empty`);
  if (unsaved) notices.push(`${unsaved} formula${unsaved === 1 ? ' has' : 's have'} no saved value; left empty (formulas are never computed)`);
  if (cRow.length === 0) return fail(`the sheet ${JSON.stringify(pick.name)} has no cells with values`);

  // the extent of the values, with the merged cells that start at one
  let minR = Infinity;
  let maxR = -1;
  let minC = Infinity;
  let maxC = -1;
  const filled = new Set<number>();
  for (let k = 0; k < cRow.length; k++) {
    minR = Math.min(minR, cRow[k]!);
    maxR = Math.max(maxR, cRow[k]!);
    minC = Math.min(minC, cCol[k]!);
    maxC = Math.max(maxC, cCol[k]!);
    filled.add(cRow[k]! * 16384 + cCol[k]!);
  }
  for (const m of merges) {
    if (!filled.has(m.row * 16384 + m.col)) continue;
    maxR = Math.max(maxR, Math.min(m.row + m.rows - 1, minR + lim.maxRows - 1));
    maxC = Math.max(maxC, Math.min(m.col + m.cols - 1, minC + lim.maxColumns - 1));
  }
  const nRows = maxR - minR + 1;
  const nCols = maxC - minC + 1;
  if (nRows > lim.maxRows) return fail(`the sheet has more than ${lim.maxRows} rows`);
  if (nCols > lim.maxColumns) return fail(`the sheet has more than ${lim.maxColumns} columns`);
  if (nRows * nCols > lim.maxCells) return fail(`the sheet has more than ${lim.maxCells} cells`);
  const rows = Array.from({ length: nRows }, () => Array.from({ length: nCols }, () => ''));
  const values: XlsxValue[][] = Array.from({ length: nRows }, () => Array.from({ length: nCols }, (): XlsxValue => null));
  const kinds: Array<Array<CellKind | null>> = Array.from({ length: nRows }, () => Array.from({ length: nCols }, (): CellKind | null => null));
  const emphasis = anyEmph ? Array.from({ length: nRows }, () => Array.from({ length: nCols }, () => '')) : null;
  for (let k = 0; k < cRow.length; k++) {
    const r = cRow[k]! - minR;
    const c = cCol[k]! - minC;
    rows[r]![c] = cText[k]!;
    values[r]![c] = cValue[k]!;
    kinds[r]![c] = cKind[k]!;
    if (emphasis) emphasis[r]![c] = cEmph[k]!;
  }
  // spans, clipped to the extent; a merge overlapping an earlier one is left out
  const spans: DataSpan[] = [];
  const taken = new Set<number>();
  let dropped = 0;
  // the slots looked at for overlaps, bounded (merges overlapping at their last slot would cost each one's area)
  let work = 0;
  for (const m of merges) {
    const r0 = Math.max(m.row, minR);
    const c0 = Math.max(m.col, minC);
    const r1 = Math.min(m.row + m.rows - 1, maxR);
    const c1 = Math.min(m.col + m.cols - 1, maxC);
    if (r1 < r0 || c1 < c0 || (r1 === r0 && c1 === c0)) continue;
    work += (r1 - r0 + 1) * (c1 - c0 + 1);
    if (work > 4 * lim.maxCells) return fail(`merged ranges that cover more than ${4 * lim.maxCells} cells in all`);
    if (ctx.dl.over()) return fail('the workbook took too long to read');
    if (r0 !== m.row || c0 !== m.col) {
      dropped++;
      continue;
    }
    let clash = false;
    for (let r = r0; r <= r1 && !clash; r++) for (let c = c0; c <= c1; c++) if (taken.has(r * 16384 + c)) clash = true;
    if (clash) {
      dropped++;
      continue;
    }
    for (let r = r0; r <= r1; r++)
      for (let c = c0; c <= c1; c++) {
        taken.add(r * 16384 + c);
        if (r === r0 && c === c0) continue;
        // only the top-left cell of a merged range keeps its value, as in Excel
        rows[r - minR]![c - minC] = '';
        values[r - minR]![c - minC] = null;
        kinds[r - minR]![c - minC] = null;
        if (emphasis) emphasis[r - minR]![c - minC] = '';
      }
    spans.push({ row: r0 - minR, col: c0 - minC, rows: r1 - r0 + 1, cols: c1 - c0 + 1 });
  }
  if (dropped) notices.push(`${dropped} merged range${dropped === 1 ? '' : 's'} left out (overlapping, or starting outside the cells read)`);
  const header = headerOf(rows, kinds, emphasis, nCols);
  const columnKinds: ColumnKind[] = Array.from({ length: nCols }, (_, c) => {
    const seen = new Set<CellKind>();
    for (let r = header; r < nRows; r++) {
      const k = kinds[r]![c];
      if (k) seen.add(k);
    }
    return seen.size === 0 ? 'empty' : seen.size === 1 ? [...seen][0]! : 'text';
  });
  const table: XlsxTable = {
    rows,
    columns: nCols,
    spans,
    header,
    align: Array.from({ length: nCols }, () => null),
    kinds: columnKinds,
    sheet: pick.name,
    sheets: wb.sheets.map(info),
    values,
    macros: wb.macros,
    date1904: wb.date1904,
  };
  if (emphasis) table.emphasis = emphasis;
  return done(table, notices);
}

/** The header rows: bold rows at the top over rows that are not (up to four); else one when the first row is text over a column of numbers or dates; else the text guess. */
function headerOf(rows: string[][], kinds: Array<Array<CellKind | null>>, emphasis: string[][] | null, columns: number): number {
  if (rows.length < 2) return 0;
  const first = kinds[0]!;
  const texts = first.filter((k) => k !== null);
  if (texts.length === 0) return 0;
  if (emphasis) {
    // bold rows at the top over rows that are not
    const bold = (r: number): boolean => rows[r]!.some((t) => t !== '') && rows[r]!.every((t, c) => t === '' || emphasis[r]![c]!.includes('b'));
    let n = 0;
    while (n < rows.length && n < 4 && bold(n)) n++;
    if (n > 0 && n < rows.length && !bold(n)) return n;
  }
  if (texts.some((k) => k !== 'text')) return 0;
  for (let c = 0; c < columns; c++) {
    if (first[c] !== 'text') continue;
    const below = kinds.slice(1).map((r) => r[c]).filter((k) => k !== null);
    if (below.length > 0 && below.every((k) => k === 'number') || (below.length > 0 && below.every((k) => k === 'date'))) return 1;
  }
  return guessHeader(rows, columns);
}
