/**
 * A light scanner over the bytes of uncompressed PDF objects (docs/08-preview.md §1).
 *
 * It does not build values. It walks one object's dictionary part token by token and reports what
 * the object store needs: the references it makes (`N G R`, with the top-level key they sit under),
 * the byte range of each top-level value, `/Type` and `/Subtype`, and where the stream body is.
 * Strings, comments and stream bodies are skipped, so a `1 0 R` inside a string is not a reference.
 *
 * No Node APIs: this runs in a browser worker as well.
 */

// ---------------------------------------------------------------- character classes

const WS = new Uint8Array(256);
const DELIM = new Uint8Array(256);
for (const c of [0x00, 0x09, 0x0a, 0x0c, 0x0d, 0x20]) WS[c] = 1;
for (const c of '()<>[]{}/%') DELIM[c.charCodeAt(0)] = 1;

export function isWhite(b: number): boolean {
  return WS[b] === 1;
}
function isRegular(b: number): boolean {
  return WS[b] === 0 && DELIM[b] === 0;
}

const C_LT = 0x3c, C_GT = 0x3e, C_LB = 0x5b, C_RB = 0x5d, C_LP = 0x28, C_RP = 0x29, C_SL = 0x2f, C_PC = 0x25;
const C_BS = 0x5c, C_CR = 0x0d, C_LF = 0x0a, C_LBRACE = 0x7b, C_RBRACE = 0x7d;

/** ASCII text of a byte range (names, numbers and keywords are ASCII). */
export function ascii(bytes: Uint8Array, start: number, end: number): string {
  let s = '';
  for (let i = start; i < end; i++) s += String.fromCharCode(bytes[i]!);
  return s;
}

/** Skips white space and comments. */
export function skipWhite(bytes: Uint8Array, pos: number, end: number): number {
  while (pos < end) {
    const b = bytes[pos]!;
    if (WS[b]) pos++;
    else if (b === C_PC) {
      while (pos < end && bytes[pos] !== C_LF && bytes[pos] !== C_CR) pos++;
    } else break;
  }
  return pos;
}

// ---------------------------------------------------------------- tokens

/** Token kinds. */
export type TokKind =
  | 'int' // 12, -3, +4
  | 'real' // 1.5, .5, -2.
  | 'name' // /Type
  | 'string' // (…) or <…>
  | 'keyword' // true false null R obj endobj stream endstream, and anything else regular
  | '<<'
  | '>>'
  | '['
  | ']'
  | '{'
  | '}'
  | 'eof';

export interface Token {
  kind: TokKind;
  start: number;
  end: number;
}

/** Reads one token at `pos` (after white space). Strings are skipped with their nesting and escapes. */
export function nextToken(bytes: Uint8Array, pos: number, end: number, out: Token): TokKind {
  pos = skipWhite(bytes, pos, end);
  out.start = pos;
  if (pos >= end) {
    out.kind = 'eof';
    out.end = pos;
    return 'eof';
  }
  const b = bytes[pos]!;
  if (b === C_SL) {
    pos++;
    while (pos < end && isRegular(bytes[pos]!)) pos++;
    out.kind = 'name';
  } else if (b === C_LP) {
    let depth = 1;
    pos++;
    while (pos < end && depth > 0) {
      const c = bytes[pos++]!;
      if (c === C_BS) pos++;
      else if (c === C_LP) depth++;
      else if (c === C_RP) depth--;
    }
    out.kind = 'string';
  } else if (b === C_LT) {
    if (bytes[pos + 1] === C_LT) {
      pos += 2;
      out.kind = '<<';
    } else {
      pos++;
      while (pos < end && bytes[pos] !== C_GT) pos++;
      pos++;
      out.kind = 'string';
    }
  } else if (b === C_GT) {
    pos += bytes[pos + 1] === C_GT ? 2 : 1;
    out.kind = '>>';
  } else if (b === C_LB) {
    pos++;
    out.kind = '[';
  } else if (b === C_RB) {
    pos++;
    out.kind = ']';
  } else if (b === C_LBRACE) {
    pos++;
    out.kind = '{';
  } else if (b === C_RBRACE) {
    pos++;
    out.kind = '}';
  } else if (b === C_RP) {
    pos++; // stray ')': treat as a keyword so that scanning goes on
    out.kind = 'keyword';
  } else {
    const s = pos;
    while (pos < end && isRegular(bytes[pos]!)) pos++;
    out.kind = classifyRegular(bytes, s, pos);
  }
  out.end = pos;
  return out.kind;
}

function classifyRegular(bytes: Uint8Array, s: number, e: number): TokKind {
  let i = s;
  if (bytes[i] === 0x2b || bytes[i] === 0x2d) i++;
  let digits = 0;
  let dot = 0;
  for (; i < e; i++) {
    const c = bytes[i]!;
    if (c >= 0x30 && c <= 0x39) digits++;
    else if (c === 0x2e && dot === 0) dot = 1;
    else return 'keyword';
  }
  if (digits === 0) return 'keyword';
  return dot ? 'real' : 'int';
}

function intValue(bytes: Uint8Array, s: number, e: number): number {
  let i = s;
  let sign = 1;
  if (bytes[i] === 0x2d) {
    sign = -1;
    i++;
  } else if (bytes[i] === 0x2b) i++;
  let v = 0;
  for (; i < e; i++) v = v * 10 + (bytes[i]! - 0x30);
  return sign * v;
}

function isKeyword(bytes: Uint8Array, t: Token, word: string): boolean {
  if (t.kind !== 'keyword' || t.end - t.start !== word.length) return false;
  for (let i = 0; i < word.length; i++) if (bytes[t.start + i] !== word.charCodeAt(i)) return false;
  return true;
}

// ---------------------------------------------------------------- one object

/** A reference `num gen R` found in an object, with the top-level dictionary key it sits under. */
export interface Ref {
  num: number;
  /** Top-level key of the object's dictionary ('' if the object is not a dictionary). */
  key: string;
}

export interface ObjectInfo {
  num: number;
  gen: number;
  /** Byte range of "N G obj … endobj" in the scanned buffer. */
  start: number;
  end: number;
  /** References made by the dictionary (or other value) part, in order. Never from a stream body. */
  refs: Ref[];
  /** Top-level dictionary entries: key (without '/') → byte range of the value. Empty if not a dictionary. */
  keys: Map<string, [number, number]>;
  /** `/Type` and `/Subtype` names (without '/'), if present at top level. */
  type: string | null;
  subtype: string | null;
  /** The stream body, if the object is a stream: offset and length in the scanned buffer. */
  stream: { start: number; length: number } | null;
}

export class ScanError extends Error {
  constructor(message: string, at: number) {
    super(`${message} at byte ${at}`);
    this.name = 'ScanError';
  }
}

/**
 * Scans the object that starts at `pos` ("N G obj").
 *
 * `end` bounds the scan. If the caller knows where the object ends (the engine's object hook gives
 * that), pass it as `knownEnd`: a stream body is then found from the end ("endstream" before
 * "endobj") and its /Length is not needed. Otherwise /Length must be a direct integer, or
 * `lengthOf` must resolve an indirect one; failing both, the body is found by searching for
 * "endstream".
 */
export function scanObject(
  bytes: Uint8Array,
  pos: number,
  end: number = bytes.length,
  knownEnd?: number,
  lengthOf?: (num: number) => number | undefined,
): ObjectInfo {
  const tok: Token = { kind: 'eof', start: 0, end: 0 };
  const start = skipWhite(bytes, pos, end);
  nextToken(bytes, start, end, tok);
  if (tok.kind !== 'int') throw new ScanError('expected object number', tok.start);
  const num = intValue(bytes, tok.start, tok.end);
  nextToken(bytes, tok.end, end, tok);
  if (tok.kind !== 'int') throw new ScanError('expected generation number', tok.start);
  const gen = intValue(bytes, tok.start, tok.end);
  nextToken(bytes, tok.end, end, tok);
  if (!isKeyword(bytes, tok, 'obj')) throw new ScanError('expected "obj"', tok.start);

  const refs: Ref[] = [];
  let keys = new Map<string, [number, number]>();
  let type: string | null = null;
  let subtype: string | null = null;
  let length: number | null = null;
  let lengthRef: number | null = null;

  const k0 = nextToken(bytes, tok.end, end, tok);
  if (k0 === '<<') {
    const d = readDict(bytes, tok, end, refs);
    ({ keys, type, subtype, length, lengthRef } = d);
    nextToken(bytes, d.end, end, tok);
  } else if (k0 !== 'keyword' || !isKeyword(bytes, tok, 'endobj')) {
    const ve = skipValue(bytes, tok, end, refs, '');
    nextToken(bytes, ve, end, tok);
  }

  let stream: ObjectInfo['stream'] = null;
  if (isKeyword(bytes, tok, 'stream')) {
    let bodyStart = tok.end;
    if (bytes[bodyStart] === C_CR) bodyStart++;
    if (bytes[bodyStart] === C_LF) bodyStart++;
    let len: number | undefined;
    if (knownEnd !== undefined) {
      const es = lastIndexOf(bytes, ENDSTREAM, bodyStart, knownEnd);
      if (es < 0) throw new ScanError(`object ${num}: no endstream`, bodyStart);
      len = trimEol(bytes, bodyStart, es) - bodyStart;
    } else if (length !== null) len = length;
    else if (lengthRef !== null && lengthOf) len = lengthOf(lengthRef);
    if (len === undefined) {
      const es = indexOf(bytes, ENDSTREAM, bodyStart, end);
      if (es < 0) throw new ScanError(`object ${num}: no endstream`, bodyStart);
      len = trimEol(bytes, bodyStart, es) - bodyStart;
    }
    stream = { start: bodyStart, length: len };
    nextToken(bytes, bodyStart + len, end, tok);
    if (!isKeyword(bytes, tok, 'endstream')) throw new ScanError(`object ${num}: expected "endstream"`, tok.start);
    nextToken(bytes, tok.end, end, tok);
  }
  if (!isKeyword(bytes, tok, 'endobj')) throw new ScanError(`object ${num}: expected "endobj"`, tok.start);
  let objEnd = tok.end;
  // Take the end of line after endobj with the object.
  if (bytes[objEnd] === C_CR) objEnd++;
  if (bytes[objEnd] === C_LF) objEnd++;
  if (knownEnd !== undefined && objEnd > knownEnd) objEnd = knownEnd;
  return { num, gen, start, end: objEnd, refs, keys, type, subtype, stream };
}

interface DictInfo {
  keys: Map<string, [number, number]>;
  type: string | null;
  subtype: string | null;
  length: number | null;
  lengthRef: number | null;
  /** Offset just after the closing ">>". */
  end: number;
}

/** Reads a dictionary whose "<<" is `open`, entry by entry, collecting references into `refs`. */
function readDict(bytes: Uint8Array, open: Token, end: number, refs: Ref[]): DictInfo {
  const tok: Token = { kind: 'eof', start: 0, end: open.end };
  const info: DictInfo = { keys: new Map(), type: null, subtype: null, length: null, lengthRef: null, end: 0 };
  for (;;) {
    const k = nextToken(bytes, tok.end, end, tok);
    if (k === '>>') break;
    if (k !== 'name') throw new ScanError('expected a dictionary key', tok.start);
    const key = ascii(bytes, tok.start + 1, tok.end);
    const first = nextToken(bytes, tok.end, end, tok);
    const vs = tok.start;
    const firstEnd = tok.end;
    const nrefs = refs.length;
    const ve = skipValue(bytes, tok, end, refs, key);
    info.keys.set(key, [vs, ve]);
    if (key === 'Type' && first === 'name') info.type = ascii(bytes, vs + 1, firstEnd);
    else if (key === 'Subtype' && first === 'name') info.subtype = ascii(bytes, vs + 1, firstEnd);
    else if (key === 'Length') {
      if (refs.length > nrefs) info.lengthRef = refs[nrefs]!.num;
      else if (first === 'int') info.length = intValue(bytes, vs, firstEnd);
    }
    tok.end = ve;
  }
  info.end = tok.end;
  return info;
}

/**
 * Skips one value whose first token is `first`, collecting the references in it. Returns the
 * offset just after the value. `first` is clobbered.
 */
function skipValue(bytes: Uint8Array, first: Token, end: number, refs: Ref[], key: string): number {
  const t = first;
  if (t.kind === '<<' || t.kind === '[') {
    let depth = 1;
    // positions of the last two integers, for "N G R"
    let n1s = -1, n1e = -1, n2s = -1, n2e = -1;
    let p = t.end;
    while (depth > 0) {
      switch (nextToken(bytes, p, end, t)) {
        case 'eof':
          throw new ScanError('unterminated array or dictionary', t.start);
        case '<<':
        case '[':
          depth++;
          n1s = n2s = -1;
          break;
        case '>>':
        case ']':
          depth--;
          n1s = n2s = -1;
          break;
        case 'int':
          n1s = n2s;
          n1e = n2e;
          n2s = t.start;
          n2e = t.end;
          break;
        case 'keyword':
          if (n1s >= 0 && t.end - t.start === 1 && bytes[t.start] === 0x52) refs.push({ num: intValue(bytes, n1s, n1e), key });
          n1s = n2s = -1;
          break;
        default:
          n1s = n2s = -1;
      }
      p = t.end;
    }
    return p;
  }
  if (t.kind === 'int') {
    const ns = t.start, ne = t.end;
    if (nextToken(bytes, ne, end, t) === 'int') {
      if (nextToken(bytes, t.end, end, t) === 'keyword' && t.end - t.start === 1 && bytes[t.start] === 0x52) {
        refs.push({ num: intValue(bytes, ns, ne), key });
        return t.end;
      }
    }
    return ne;
  }
  if (t.kind === 'eof') throw new ScanError('missing value', t.start);
  return t.end;
}

const ENDSTREAM = [0x65, 0x6e, 0x64, 0x73, 0x74, 0x72, 0x65, 0x61, 0x6d]; // "endstream"

function indexOf(bytes: Uint8Array, pat: number[], from: number, to: number): number {
  const first = pat[0]!;
  for (let i = from; i + pat.length <= to; i++) {
    if (bytes[i] !== first) continue;
    let k = 1;
    while (k < pat.length && bytes[i + k] === pat[k]) k++;
    if (k === pat.length) return i;
  }
  return -1;
}

function lastIndexOf(bytes: Uint8Array, pat: number[], from: number, to: number): number {
  const first = pat[0]!;
  for (let i = to - pat.length; i >= from; i--) {
    if (bytes[i] !== first) continue;
    let k = 1;
    while (k < pat.length && bytes[i + k] === pat[k]) k++;
    if (k === pat.length) return i;
  }
  return -1;
}

/** The end of a stream body that is followed by "endstream" at `es`: drop one EOL before it. */
function trimEol(bytes: Uint8Array, from: number, es: number): number {
  let e = es;
  if (e > from && bytes[e - 1] === C_LF) e--;
  if (e > from && bytes[e - 1] === C_CR) e--;
  return e;
}

// ---------------------------------------------------------------- a whole file (the stand-in)

export interface PdfIndex {
  /** The latest object for each number. */
  objects: Map<number, ObjectInfo>;
  /** Objects in file order. */
  order: ObjectInfo[];
  /** The PDF version from the header, e.g. "1.7". */
  version: string;
  /** Top-level entries of the (last) trailer dictionary: key → value range. */
  trailer: Map<string, [number, number]>;
  /** The highest object number in the trailer's /Size, minus one: every number the writer allocated. */
  highest: number;
}

/**
 * Indexes an ordinary uncompressed PDF by scanning it from the front, object after object, the way
 * the engine's object hook would report them. Requires classic objects (no object streams), which
 * is what pdfTeX writes with \pdfobjcompresslevel=0. The cross-reference table is not used.
 */
export function indexPdf(bytes: Uint8Array): PdfIndex {
  const end = bytes.length;
  if (!(bytes[0] === C_PC && ascii(bytes, 0, 5) === '%PDF-')) throw new ScanError('not a PDF', 0);
  let p = 5;
  while (p < end && !WS[bytes[p]!]) p++;
  const version = ascii(bytes, 5, p);
  const objects = new Map<number, ObjectInfo>();
  const order: ObjectInfo[] = [];
  let trailer = new Map<string, [number, number]>();
  let highest = 0;
  const tok: Token = { kind: 'eof', start: 0, end: 0 };
  const lengthOf = (n: number): number | undefined => {
    const o = objects.get(n);
    if (!o) return undefined;
    nextToken(bytes, o.keys.size === 0 ? valueStartOf(bytes, o) : o.start, o.end, tok);
    return tok.kind === 'int' ? intValue(bytes, tok.start, tok.end) : undefined;
  };
  for (;;) {
    p = skipWhite(bytes, p, end);
    if (p >= end) break;
    nextToken(bytes, p, end, tok);
    if (tok.kind === 'int') {
      const o = scanObject(bytes, p, end, undefined, lengthOf);
      objects.set(o.num, o);
      order.push(o);
      if (o.num > highest) highest = o.num;
      p = o.end;
    } else if (isKeyword(bytes, tok, 'xref')) {
      // Skip the table: lines of "start count" and 20-byte entries, up to "trailer".
      p = tok.end;
      for (;;) {
        if (nextToken(bytes, p, end, tok) !== 'int') break;
        nextToken(bytes, tok.end, end, tok); // count
        const count = intValue(bytes, tok.start, tok.end);
        p = skipWhite(bytes, tok.end, end) + 20 * count;
      }
    } else if (isKeyword(bytes, tok, 'trailer')) {
      const dict = scanDictAt(bytes, tok.end, end);
      trailer = dict.keys;
      p = dict.end;
    } else if (isKeyword(bytes, tok, 'startxref')) {
      nextToken(bytes, tok.end, end, tok);
      p = tok.end;
    } else {
      throw new ScanError('unexpected token between objects', tok.start);
    }
  }
  const size = trailer.get('Size');
  if (size) {
    nextToken(bytes, size[0], size[1], tok);
    if (tok.kind === 'int') highest = Math.max(highest, intValue(bytes, tok.start, tok.end) - 1);
  }
  return { objects, order, version, trailer, highest };
}

function valueStartOf(bytes: Uint8Array, o: ObjectInfo): number {
  // after "N G obj"
  const tok: Token = { kind: 'eof', start: 0, end: 0 };
  nextToken(bytes, o.start, o.end, tok);
  nextToken(bytes, tok.end, o.end, tok);
  nextToken(bytes, tok.end, o.end, tok);
  return tok.end;
}

/** Reads the trailer's dictionary, which starts after the keyword at `pos`. */
function scanDictAt(bytes: Uint8Array, pos: number, end: number): { keys: Map<string, [number, number]>; end: number } {
  const tok: Token = { kind: 'eof', start: 0, end: 0 };
  nextToken(bytes, pos, end, tok);
  if (tok.kind !== '<<') throw new ScanError('expected the trailer dictionary', tok.start);
  const d = readDict(bytes, tok, end, []);
  return { keys: d.keys, end: d.end };
}

// ---------------------------------------------------------------- small value readers

/** Reads the first token of a value range as an integer reference target ("N G R") or null. */
export function refAt(bytes: Uint8Array, range: [number, number] | undefined): number | null {
  if (!range) return null;
  const t: Token = { kind: 'eof', start: 0, end: 0 };
  nextToken(bytes, range[0], range[1], t);
  if (t.kind !== 'int') return null;
  const n = intValue(bytes, t.start, t.end);
  nextToken(bytes, t.end, range[1], t);
  if (t.kind !== 'int') return null;
  nextToken(bytes, t.end, range[1], t);
  return isKeyword(bytes, t, 'R') ? n : null;
}

/** Reads a value range holding an array of numbers ("[0 0 595.276 841.89]"). */
export function numbersAt(bytes: Uint8Array, range: [number, number] | undefined): number[] | null {
  if (!range) return null;
  const t: Token = { kind: 'eof', start: 0, end: 0 };
  const out: number[] = [];
  let p = range[0];
  for (;;) {
    nextToken(bytes, p, range[1], t);
    if (t.kind === 'eof') break;
    if (t.kind === 'int' || t.kind === 'real') out.push(Number(ascii(bytes, t.start, t.end)));
    else if (t.kind !== '[' && t.kind !== ']') return null;
    p = t.end;
  }
  return out;
}
