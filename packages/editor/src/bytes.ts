/**
 * How a file is stored on disk: encoding, byte-order mark, line ending. The editor holds text
 * with '\n' line ends; the session holds each file as the bytes it will have on disk, and the
 * offsets of `FileChange` count those bytes, a BOM included (docs/03 §2, handover/app.md).
 *
 * `TextFormat` is structurally the app's (`packages/app/src/shared/text-format.ts`); this
 * package does not import the app. The encodings behave as the app's do: UTF-8 (a lone
 * surrogate is written as U+FFFD, three bytes, as `TextEncoder` writes it), UTF-16 with a BOM,
 * and ISO-8859-1, where a character above U+00FF cannot be written.
 */

export type Encoding = 'utf-8' | 'utf-16le' | 'utf-16be' | 'latin1';
export type Eol = '\n' | '\r\n' | '\r';

export interface TextFormat {
  encoding: Encoding;
  bom: boolean;
  eol: Eol;
  mixedEol: boolean;
}

export const NEW_FILE_FORMAT: Readonly<TextFormat> = Object.freeze({ encoding: 'utf-8', bom: false, eol: '\n', mixedEol: false });

export class UnencodableError extends Error {
  readonly char: string;
  constructor(char: string, encoding: Encoding) {
    const cp = char.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0');
    super(`U+${cp} cannot be written in ${encoding}`);
    this.name = 'UnencodableError';
    this.char = char;
  }
}

const utf8 = new TextEncoder();

export function bomLength(format: TextFormat): number {
  if (!format.bom || format.encoding === 'latin1') return 0;
  return format.encoding === 'utf-8' ? 3 : 2;
}

function bomBytes(format: TextFormat): number[] {
  if (bomLength(format) === 0) return [];
  return format.encoding === 'utf-8' ? [0xef, 0xbb, 0xbf] : format.encoding === 'utf-16le' ? [0xff, 0xfe] : [0xfe, 0xff];
}

/** Bytes of one line-end in this format. */
export function eolBytes(format: TextFormat): number {
  return rawByteLength(format.eol, format.encoding);
}

/** Byte length of a string with no line feeds (or whose line ends are already as on disk). */
export function rawByteLength(s: string, encoding: Encoding): number {
  switch (encoding) {
    case 'utf-16le':
    case 'utf-16be':
      return s.length * 2;
    case 'latin1':
      return s.length;
    case 'utf-8': {
      let n = 0;
      for (let i = 0; i < s.length; i++) {
        const c = s.charCodeAt(i);
        if (c < 0x80) n += 1;
        else if (c < 0x800) n += 2;
        else if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length && (s.charCodeAt(i + 1) & 0xfc00) === 0xdc00) {
          n += 4;
          i++;
        } else n += 3;
      }
      return n;
    }
  }
}

/** Byte length of editor text ('\n' line ends) once written in `format`, without a BOM. */
export function textByteLength(text: string, format: TextFormat): number {
  let lines = 0;
  for (let i = text.indexOf('\n'); i >= 0; i = text.indexOf('\n', i + 1)) lines++;
  return rawByteLength(text, format.encoding) + lines * (eolBytes(format) - rawByteLength('\n', format.encoding));
}

export function applyEol(text: string, eol: Eol): string {
  return eol === '\n' ? text : text.replace(/\n/g, eol);
}

/** Encode a string whose line ends are already as on disk; no BOM. Throws `UnencodableError`. */
export function encodeRaw(raw: string, encoding: Encoding): Uint8Array {
  switch (encoding) {
    case 'utf-8':
      return utf8.encode(raw);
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
        if (u > 0xff) throw new UnencodableError(String.fromCodePoint(raw.codePointAt(i)!), encoding);
        out[i] = u;
      }
      return out;
    }
  }
}

/** Editor text as the bytes of the file, BOM included. Throws `UnencodableError`. */
export function encodeText(text: string, format: TextFormat): Uint8Array {
  const body = encodeRaw(applyEol(text, format.eol), format.encoding);
  const bom = bomBytes(format);
  if (bom.length === 0) return body;
  const out = new Uint8Array(bom.length + body.length);
  out.set(bom);
  out.set(body, bom.length);
  return out;
}

/** Can `text` be written in `encoding`? */
export function encodable(text: string, encoding: Encoding): boolean {
  if (encoding !== 'latin1') return true;
  // eslint-disable-next-line no-control-regex
  return !/[^\x00-\xff]/.test(text);
}

/** Decode the bytes of a text in `encoding` (no BOM, line ends as on disk). For tests and checks. */
export function decodeRaw(bytes: Uint8Array, encoding: Encoding): string {
  switch (encoding) {
    case 'utf-8':
      return new TextDecoder('utf-8').decode(bytes);
    case 'utf-16le':
    case 'utf-16be': {
      const le = encoding === 'utf-16le';
      let s = '';
      for (let i = 0; i + 1 < bytes.length; i += 2) s += String.fromCharCode(le ? bytes[i]! | (bytes[i + 1]! << 8) : (bytes[i]! << 8) | bytes[i + 1]!);
      return s;
    }
    case 'latin1': {
      let s = '';
      for (const b of bytes) s += String.fromCharCode(b);
      return s;
    }
  }
}

/** How the format is shown in the editor's header (the app's `describeFormat`). */
export function describeFormat(f: TextFormat): { encoding: string; eol: string } {
  const enc = { 'utf-8': 'UTF-8', 'utf-16le': 'UTF-16 LE', 'utf-16be': 'UTF-16 BE', latin1: 'Latin-1' }[f.encoding];
  const eol = { '\n': 'LF', '\r\n': 'CRLF', '\r': 'CR' }[f.eol];
  return { encoding: f.bom && f.encoding !== 'utf-16le' && f.encoding !== 'utf-16be' ? `${enc} BOM` : enc, eol: f.mixedEol ? `${eol} (mixed)` : eol };
}
