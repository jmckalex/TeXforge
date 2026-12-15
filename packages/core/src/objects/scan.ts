/**
 * The object store's scanner (docs/08-preview.md §1): just enough PDF syntax to find, in one
 * object the engine has written, where it ends, its top-level /Type, and the references its
 * dictionary (or other value) part makes. Stream bodies are never read: the object hook gives the
 * object's start and the next object's start, so the body is skipped by finding "endstream" from
 * the end.
 *
 * The engine writes preview-mode objects uncompressed (docs/04-engine-abi.md §7.1), so every
 * reference is visible here. packages/preview has a fuller scanner for whole files; the core does
 * not depend on that package.
 */

export interface ScannedObject {
  /** Object number from "N G obj". */
  num: number;
  /** Offset just after "endobj" and one end of line, relative to the buffer. */
  end: number;
  /** `/Type` name at top level (without '/'), or null. */
  type: string | null;
  /** Referenced object numbers, in order, except those under the top-level key /Parent. */
  refs: number[];
}

export class ObjectScanError extends Error {
  constructor(message: string, at: number) {
    super(`${message} at byte ${at}`);
    this.name = 'ObjectScanError';
  }
}

const SP = 0x20, LF = 0x0a, CR = 0x0d, TAB = 0x09, FF = 0x0c, NUL = 0x00;
const PERCENT = 0x25, SLASH = 0x2f, LPAREN = 0x28, RPAREN = 0x29, BSLASH = 0x5c;
const LT = 0x3c, GT = 0x3e, LBRACK = 0x5b, RBRACK = 0x5d, LBRACE = 0x7b, RBRACE = 0x7d;

function isWhite(b: number): boolean {
  return b === SP || b === LF || b === CR || b === TAB || b === FF || b === NUL;
}

function isDelim(b: number): boolean {
  return (
    b === LPAREN || b === RPAREN || b === LT || b === GT || b === LBRACK || b === RBRACK ||
    b === LBRACE || b === RBRACE || b === SLASH || b === PERCENT
  );
}

const ENDOBJ = [0x65, 0x6e, 0x64, 0x6f, 0x62, 0x6a]; // "endobj"
const ENDSTREAM = [0x65, 0x6e, 0x64, 0x73, 0x74, 0x72, 0x65, 0x61, 0x6d]; // "endstream"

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

// Token kinds.
const T_EOF = 0, T_INT = 1, T_NAME = 2, T_KEYWORD = 3, T_OPEN_DICT = 4, T_CLOSE_DICT = 5;
const T_OPEN_ARRAY = 6, T_CLOSE_ARRAY = 7, T_OTHER = 8;

/** A reusable cursor over one object's bytes. */
class Lexer {
  readonly bytes: Uint8Array;
  readonly end: number;
  pos: number;
  start = 0;
  constructor(bytes: Uint8Array, pos: number, end: number) {
    this.bytes = bytes;
    this.pos = pos;
    this.end = end;
  }

  /** Reads the next token; its bytes are [start, pos). */
  next(): number {
    const b = this.bytes, end = this.end;
    let p = this.pos;
    for (;;) {
      while (p < end && isWhite(b[p]!)) p++;
      if (p < end && b[p] === PERCENT) {
        while (p < end && b[p] !== LF && b[p] !== CR) p++;
        continue;
      }
      break;
    }
    this.start = p;
    if (p >= end) {
      this.pos = p;
      return T_EOF;
    }
    const c = b[p]!;
    if (c === LT) {
      if (b[p + 1] === LT) {
        this.pos = p + 2;
        return T_OPEN_DICT;
      }
      while (p < end && b[p] !== GT) p++; // hex string
      this.pos = p + 1;
      return T_OTHER;
    }
    if (c === GT) {
      this.pos = b[p + 1] === GT ? p + 2 : p + 1;
      return T_CLOSE_DICT;
    }
    if (c === LBRACK) {
      this.pos = p + 1;
      return T_OPEN_ARRAY;
    }
    if (c === RBRACK) {
      this.pos = p + 1;
      return T_CLOSE_ARRAY;
    }
    if (c === LPAREN) {
      let depth = 1;
      p++;
      while (p < end && depth > 0) {
        const d = b[p]!;
        if (d === BSLASH) p++;
        else if (d === LPAREN) depth++;
        else if (d === RPAREN) depth--;
        p++;
      }
      this.pos = p;
      return T_OTHER;
    }
    if (c === SLASH) {
      p++;
      while (p < end && !isWhite(b[p]!) && !isDelim(b[p]!)) p++;
      this.pos = p;
      return T_NAME;
    }
    if (c === LBRACE || c === RBRACE || c === RPAREN) {
      this.pos = p + 1;
      return T_OTHER;
    }
    let digits = true;
    const s = p;
    while (p < end && !isWhite(b[p]!) && !isDelim(b[p]!)) {
      const d = b[p]!;
      if (!((d >= 0x30 && d <= 0x39) || ((d === 0x2b || d === 0x2d) && p === s))) digits = false;
      p++;
    }
    this.pos = p;
    return digits && p > s ? T_INT : T_KEYWORD;
  }

  text(): string {
    let s = '';
    for (let i = this.start; i < this.pos; i++) s += String.fromCharCode(this.bytes[i]!);
    return s;
  }

  int(): number {
    let n = 0, i = this.start, neg = false;
    if (this.bytes[i] === 0x2d) {
      neg = true;
      i++;
    } else if (this.bytes[i] === 0x2b) i++;
    for (; i < this.pos; i++) n = n * 10 + (this.bytes[i]! - 0x30);
    return neg ? -n : n;
  }

  isKeyword(word: string): boolean {
    if (this.pos - this.start !== word.length) return false;
    for (let i = 0; i < word.length; i++) if (this.bytes[this.start + i] !== word.charCodeAt(i)) return false;
    return true;
  }
}

/**
 * Scans the object that starts at `start` ("N G obj") and ends before `bound` (the next object's
 * start, or the end of what has been written). Throws ObjectScanError on malformed input.
 */
export function scanObject(bytes: Uint8Array, start: number, bound: number): ScannedObject {
  // The object ends after the last "endobj" before the bound: nothing but objects is written in
  // preview mode, except the cross-reference table and trailer after the last one.
  const eo = lastIndexOf(bytes, ENDOBJ, start, bound);
  if (eo < 0) throw new ObjectScanError('no endobj', start);
  let end = eo + ENDOBJ.length;
  if (bytes[end] === CR && end < bound) end++;
  if (bytes[end] === LF && end < bound) end++;

  const lx = new Lexer(bytes, start, eo);
  if (lx.next() !== T_INT) throw new ObjectScanError('expected an object number', lx.start);
  const num = lx.int();
  if (lx.next() !== T_INT) throw new ObjectScanError('expected a generation number', lx.start);
  if (lx.next() !== T_KEYWORD || !lx.isKeyword('obj')) throw new ObjectScanError('expected "obj"', lx.start);

  // A stream's dictionary ends before "stream"; never tokenize the body.
  const es = lastIndexOf(bytes, ENDSTREAM, lx.pos, eo);
  let valueEnd = eo;
  if (es >= 0) {
    // Find "stream" keyword after the dictionary: scan the dictionary itself to its end.
    valueEnd = es;
  }
  const refs: number[] = [];
  let type: string | null = null;
  const v = new Lexer(bytes, lx.pos, valueEnd);
  const first = v.next();
  if (first === T_OPEN_DICT) {
    // Top-level dictionary: track keys.
    let key = '';
    let expectKey = true;
    let n1 = NaN, n2 = NaN; // last two integers, for "N G R"
    let depth = 1;
    while (depth > 0) {
      const k = v.next();
      if (k === T_EOF) {
        if (es >= 0) throw new ObjectScanError('unterminated stream dictionary', v.start);
        throw new ObjectScanError('unterminated dictionary', v.start);
      }
      if (depth === 1 && expectKey) {
        if (k === T_CLOSE_DICT) break;
        if (k !== T_NAME) throw new ObjectScanError('expected a dictionary key', v.start);
        key = v.text().slice(1);
        expectKey = false;
        n1 = n2 = NaN;
        if (key === 'Type') {
          const t = v.next();
          if (t === T_NAME) type = v.text().slice(1);
          else if (t === T_OPEN_DICT || t === T_OPEN_ARRAY) depth++;
          expectKey = depth === 1;
        }
        continue;
      }
      switch (k) {
        case T_OPEN_DICT:
        case T_OPEN_ARRAY:
          depth++;
          n1 = n2 = NaN;
          break;
        case T_CLOSE_DICT:
        case T_CLOSE_ARRAY:
          depth--;
          n1 = n2 = NaN;
          if (depth === 1) expectKey = true;
          break;
        case T_INT:
          n1 = n2;
          n2 = v.int();
          if (depth === 1) {
            // A top-level value may be "N G R": look ahead.
            const save = v.pos;
            const k2 = v.next();
            if (k2 === T_INT) {
              const k3 = v.next();
              if (k3 === T_KEYWORD && v.isKeyword('R')) {
                if (key !== 'Parent') refs.push(n2);
                expectKey = true;
                n1 = n2 = NaN;
                break;
              }
            }
            v.pos = save;
            expectKey = true;
            n1 = n2 = NaN;
          }
          break;
        case T_KEYWORD:
          if (v.isKeyword('R') && !Number.isNaN(n1)) {
            if (key !== 'Parent') refs.push(n1);
          }
          n1 = n2 = NaN;
          if (depth === 1) expectKey = true;
          break;
        default:
          n1 = n2 = NaN;
          if (depth === 1) expectKey = true;
      }
    }
  } else if (first === T_OPEN_ARRAY || first === T_INT) {
    // Arrays and bare values: every "N G R" counts.
    let n1 = NaN, n2 = NaN;
    for (let k = first; k !== T_EOF; k = v.next()) {
      if (k === T_INT) {
        n1 = n2;
        n2 = v.int();
      } else {
        if (k === T_KEYWORD && v.isKeyword('R') && !Number.isNaN(n1)) refs.push(n1);
        n1 = n2 = NaN;
      }
    }
  }
  return { num, end, type, refs };
}
