/**
 * How a text file is stored on disk: encoding, byte-order mark, line ending. Files are read into
 * a string with '\n' line ends (what an editor holds) plus a `TextFormat`; saving re-applies the
 * format, so line endings and encoding are preserved as found (docs/11 §4). Pure; runs in main
 * and in the renderer.
 */

export type Encoding = 'utf-8' | 'utf-16le' | 'utf-16be' | 'latin1';
export type Eol = '\n' | '\r\n' | '\r';

export interface TextFormat {
  encoding: Encoding;
  /** The file starts with a byte-order mark (kept on save). */
  bom: boolean;
  /** The line ending written on save: the most frequent one found. */
  eol: Eol;
  /** More than one kind of line ending was found; saving will write `eol` throughout. */
  mixedEol: boolean;
}

/** New files are UTF-8 with LF (docs/11 §4). */
export const NEW_FILE_FORMAT: Readonly<TextFormat> = Object.freeze({
  encoding: 'utf-8',
  bom: false,
  eol: '\n',
  mixedEol: false,
});

export class UnencodableError extends Error {
  readonly line: number;
  readonly char: string;
  constructor(char: string, line: number, encoding: Encoding) {
    const cp = char.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0');
    super(`U+${cp} on line ${line} cannot be written in ${encoding}`);
    this.name = 'UnencodableError';
    this.line = line;
    this.char = char;
  }
}

const utf8Fatal = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const utf8Encoder = new TextEncoder();

/** Decode a file's bytes. Text is returned with '\n' line ends. Never throws. */
export function decodeText(bytes: Uint8Array): { text: string; format: TextFormat } {
  let encoding: Encoding;
  let bom = false;
  let raw: string;
  const afterBom = bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf
    ? decodeUtf8OrNull(bytes.subarray(3))
    : null;
  if (afterBom !== null) {
    encoding = 'utf-8';
    bom = true;
    raw = afterBom;
  } else if (bytes.length % 2 === 0 && bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    encoding = 'utf-16le';
    bom = true;
    raw = utf16Decode(bytes.subarray(2), true);
  } else if (bytes.length % 2 === 0 && bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    encoding = 'utf-16be';
    bom = true;
    raw = utf16Decode(bytes.subarray(2), false);
  } else {
    const s = decodeUtf8OrNull(bytes);
    if (s !== null) {
      encoding = 'utf-8';
      raw = s;
    } else {
      // Not UTF-8: ISO-8859-1, which maps every byte to one code point and back, so the file
      // round-trips whatever it really is (Latin-1, Windows-1252, …).
      encoding = 'latin1';
      raw = latin1Decode(bytes);
    }
  }
  const { eol, mixed } = detectEol(raw);
  return { text: normalizeEol(raw), format: { encoding, bom, eol, mixedEol: mixed } };
}

/** Encode editor text ('\n' line ends) for disk, BOM included. Throws `UnencodableError`. */
export function encodeText(text: string, format: TextFormat): Uint8Array {
  const body = encodeRaw(applyEol(text, format.eol), format.encoding);
  const bl = bomLength(format);
  if (bl === 0) return body;
  const out = new Uint8Array(bl + body.length);
  out.set(format.encoding === 'utf-8' ? [0xef, 0xbb, 0xbf] : format.encoding === 'utf-16le' ? [0xff, 0xfe] : [0xfe, 0xff]);
  out.set(body, bl);
  return out;
}

/** Encode a string whose line ends are already as on disk; no BOM. Throws `UnencodableError`. */
export function encodeRaw(raw: string, encoding: Encoding): Uint8Array {
  switch (encoding) {
    case 'utf-8':
      return utf8Encoder.encode(raw);
    case 'utf-16le':
    case 'utf-16be': {
      const le = encoding === 'utf-16le';
      const out = new Uint8Array(raw.length * 2);
      for (let i = 0; i < raw.length; i++) {
        const u = raw.charCodeAt(i);
        out[2 * i + (le ? 0 : 1)] = u & 0xff;
        out[2 * i + (le ? 1 : 0)] = u >> 8;
      }
      return out;
    }
    case 'latin1': {
      const out = new Uint8Array(raw.length);
      for (let i = 0; i < raw.length; i++) {
        const u = raw.charCodeAt(i);
        if (u > 0xff) throw new UnencodableError(String.fromCodePoint(raw.codePointAt(i)!), lineOf(raw, i), encoding);
        out[i] = u;
      }
      return out;
    }
  }
}

/** Byte length of a string whose line ends are already as on disk; no BOM. */
export function rawByteLength(raw: string, encoding: Encoding): number {
  switch (encoding) {
    case 'utf-8':
      return utf8Length(raw);
    case 'utf-16le':
    case 'utf-16be':
      return raw.length * 2;
    case 'latin1':
      return raw.length;
  }
}

/** Length of the byte-order mark `format` writes (Latin-1 has none; its `bom` is ignored). */
export function bomLength(format: TextFormat): number {
  if (!format.bom || format.encoding === 'latin1') return 0;
  return format.encoding === 'utf-8' ? 3 : 2;
}

export function applyEol(text: string, eol: Eol): string {
  return eol === '\n' ? text : text.replace(/\n/g, eol);
}

export function normalizeEol(raw: string): string {
  return raw.indexOf('\r') < 0 ? raw : raw.replace(/\r\n?/g, '\n');
}

export function detectEol(raw: string): { eol: Eol; mixed: boolean } {
  let crlf = 0;
  let cr = 0;
  let lf = 0;
  for (let i = 0; i < raw.length; i++) {
    const c = raw.charCodeAt(i);
    if (c === 13) {
      if (raw.charCodeAt(i + 1) === 10) {
        crlf++;
        i++;
      } else cr++;
    } else if (c === 10) lf++;
  }
  const kinds = (crlf > 0 ? 1 : 0) + (cr > 0 ? 1 : 0) + (lf > 0 ? 1 : 0);
  let eol: Eol = '\n';
  if (crlf > lf && crlf >= cr) eol = '\r\n';
  else if (cr > lf && cr > crlf) eol = '\r';
  return { eol, mixed: kinds > 1 };
}

/** A short name for the status bar: "UTF-8", "UTF-8 BOM", "Latin-1", with "LF"/"CRLF"/"CR". */
export function describeFormat(f: TextFormat): { encoding: string; eol: string } {
  const enc = { 'utf-8': 'UTF-8', 'utf-16le': 'UTF-16 LE', 'utf-16be': 'UTF-16 BE', latin1: 'Latin-1' }[f.encoding];
  const eol = { '\n': 'LF', '\r\n': 'CRLF', '\r': 'CR' }[f.eol];
  return { encoding: f.bom && f.encoding !== 'utf-16le' && f.encoding !== 'utf-16be' ? `${enc} BOM` : enc, eol: f.mixedEol ? `${eol} (mixed)` : eol };
}

export function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

// ---------------------------------------------------------------- internals

function decodeUtf8OrNull(bytes: Uint8Array): string | null {
  try {
    return utf8Fatal.decode(bytes);
  } catch {
    return null;
  }
}

function latin1Decode(bytes: Uint8Array): string {
  let s = '';
  const CHUNK = 0x4000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    s += String.fromCharCode.apply(null, Array.from(bytes.subarray(i, i + CHUNK)));
  }
  return s;
}

function utf16Decode(bytes: Uint8Array, le: boolean): string {
  let s = '';
  const units: number[] = [];
  for (let i = 0; i + 1 < bytes.length; i += 2) {
    units.push(le ? bytes[i]! | (bytes[i + 1]! << 8) : (bytes[i]! << 8) | bytes[i + 1]!);
    if (units.length === 0x4000) {
      s += String.fromCharCode.apply(null, units);
      units.length = 0;
    }
  }
  s += String.fromCharCode.apply(null, units);
  return s; // (callers pass an even number of bytes)
}

function utf8Length(s: string): number {
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length && (s.charCodeAt(i + 1) & 0xfc00) === 0xdc00) {
      n += 4;
      i++;
    } else n += 3; // BMP, or a lone surrogate (encoded as U+FFFD, three bytes)
  }
  return n;
}

function lineOf(raw: string, index: number): number {
  let line = 1;
  for (let i = 0; i < index; i++) {
    const c = raw.charCodeAt(i);
    if (c === 10) line++;
    else if (c === 13 && raw.charCodeAt(i + 1) !== 10) line++;
  }
  return line;
}
