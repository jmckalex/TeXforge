/**
 * A parser for one PDF object's value ("N G obj <value> [stream … endstream] endobj") into plain
 * JavaScript, for the live-document strategy (docs/08-preview.md §2, way 3): MuPDF's JavaScript API
 * can replace an object only with a value built through its own constructors, and has no call that
 * parses PDF source. Integers and reals are kept apart, so that a value rebuilt in MuPDF is the
 * same object the file holds.
 *
 * No Node APIs.
 */
import { ascii, nextToken, type Token } from './scan.ts';

export type PdfValue =
  | null
  | boolean
  | number // an integer
  | PdfReal
  | PdfName
  | PdfString
  | PdfRef
  | PdfValue[]
  | PdfDict;

export interface PdfReal { real: number }
export interface PdfName { name: string }
export interface PdfString { str: Uint8Array }
export interface PdfRef { ref: number; gen: number }
export interface PdfDict { dict: Map<string, PdfValue> }

export interface ParsedObject {
  num: number;
  gen: number;
  value: PdfValue;
  /** The stream body, if any, as a view of the input. */
  stream: Uint8Array | null;
}

export function isDict(v: PdfValue): v is PdfDict {
  return typeof v === 'object' && v !== null && 'dict' in v;
}

/** Parses "N G obj … endobj". */
export function parseObject(bytes: Uint8Array): ParsedObject {
  const p = new Parser(bytes);
  const num = p.int();
  const gen = p.int();
  p.keyword('obj');
  const value = p.value();
  let stream: Uint8Array | null = null;
  const k = p.peekKeyword();
  if (k === 'stream') {
    p.next();
    let s = p.tok.end;
    if (bytes[s] === 0x0d) s++;
    if (bytes[s] === 0x0a) s++;
    // The body ends before "endstream", found from the end of the object.
    const es = lastEndstream(bytes);
    if (es < s) throw new Error(`parseObject ${num}: no endstream`);
    let e = es;
    if (bytes[e - 1] === 0x0a) e--;
    if (bytes[e - 1] === 0x0d) e--;
    stream = bytes.subarray(s, Math.max(s, e));
  }
  return { num, gen, value, stream };
}

function lastEndstream(b: Uint8Array): number {
  const pat = 'endstream';
  for (let i = b.length - pat.length; i >= 0; i--) {
    let k = 0;
    while (k < pat.length && b[i + k] === pat.charCodeAt(k)) k++;
    if (k === pat.length) return i;
  }
  return -1;
}

class Parser {
  readonly tok: Token = { kind: 'eof', start: 0, end: 0 };
  private pos = 0;
  private peeked = false;
  private readonly b: Uint8Array;
  constructor(bytes: Uint8Array) {
    this.b = bytes;
  }

  next(): Token {
    if (this.peeked) this.peeked = false;
    else {
      nextToken(this.b, this.pos, this.b.length, this.tok);
      this.pos = this.tok.end;
    }
    return this.tok;
  }
  peek(): Token {
    if (!this.peeked) {
      nextToken(this.b, this.pos, this.b.length, this.tok);
      this.pos = this.tok.end;
      this.peeked = true;
    }
    return this.tok;
  }
  peekKeyword(): string | null {
    const t = this.peek();
    return t.kind === 'keyword' ? ascii(this.b, t.start, t.end) : null;
  }
  text(): string {
    return ascii(this.b, this.tok.start, this.tok.end);
  }
  int(): number {
    const t = this.next();
    if (t.kind !== 'int') throw new Error(`expected an integer at ${t.start}`);
    return Number(this.text());
  }
  keyword(w: string): void {
    const t = this.next();
    if (t.kind !== 'keyword' || this.text() !== w) throw new Error(`expected "${w}" at ${t.start}`);
  }

  value(): PdfValue {
    const t = this.next();
    switch (t.kind) {
      case 'int': {
        const n = Number(this.text());
        // "N G R"?
        const save = { pos: this.pos };
        const t2 = this.peek();
        if (t2.kind === 'int') {
          const g = Number(ascii(this.b, t2.start, t2.end));
          this.peeked = false;
          const t3 = this.peek();
          if (t3.kind === 'keyword' && t3.end - t3.start === 1 && this.b[t3.start] === 0x52) {
            this.peeked = false;
            return { ref: n, gen: g };
          }
          // Not a reference: rewind to just after the first integer.
          this.peeked = false;
          this.pos = save.pos;
        }
        return n;
      }
      case 'real':
        return { real: Number(this.text()) };
      case 'name':
        return { name: decodeName(this.b, t.start + 1, t.end) };
      case 'string':
        return { str: this.b[t.start] === 0x28 ? literalString(this.b, t.start, t.end) : hexString(this.b, t.start, t.end) };
      case '[': {
        const arr: PdfValue[] = [];
        while (this.peek().kind !== ']') {
          if (this.tok.kind === 'eof') throw new Error('unterminated array');
          arr.push(this.value());
        }
        this.next();
        return arr;
      }
      case '<<': {
        const dict = new Map<string, PdfValue>();
        for (;;) {
          const k = this.next();
          if (k.kind === '>>') break;
          if (k.kind !== 'name') throw new Error(`expected a key at ${k.start}`);
          const key = decodeName(this.b, k.start + 1, k.end);
          dict.set(key, this.value());
        }
        return { dict };
      }
      case 'keyword': {
        const w = this.text();
        if (w === 'true') return true;
        if (w === 'false') return false;
        if (w === 'null') return null;
        throw new Error(`unexpected keyword "${w}" at ${t.start}`);
      }
      default:
        throw new Error(`unexpected token ${t.kind} at ${t.start}`);
    }
  }
}

function hexVal(c: number): number {
  if (c >= 0x30 && c <= 0x39) return c - 0x30;
  if (c >= 0x41 && c <= 0x46) return c - 0x37;
  if (c >= 0x61 && c <= 0x66) return c - 0x57;
  return -1;
}

function decodeName(b: Uint8Array, s: number, e: number): string {
  let out = '';
  for (let i = s; i < e; i++) {
    const c = b[i]!;
    if (c === 0x23 && i + 2 < e && hexVal(b[i + 1]!) >= 0 && hexVal(b[i + 2]!) >= 0) {
      out += String.fromCharCode(hexVal(b[i + 1]!) * 16 + hexVal(b[i + 2]!));
      i += 2;
    } else out += String.fromCharCode(c);
  }
  return out;
}

function hexString(b: Uint8Array, s: number, e: number): Uint8Array {
  const out: number[] = [];
  let hi = -1;
  for (let i = s + 1; i < e - 1; i++) {
    const v = hexVal(b[i]!);
    if (v < 0) continue;
    if (hi < 0) hi = v;
    else {
      out.push(hi * 16 + v);
      hi = -1;
    }
  }
  if (hi >= 0) out.push(hi * 16);
  return Uint8Array.from(out);
}

function literalString(b: Uint8Array, s: number, e: number): Uint8Array {
  const out: number[] = [];
  for (let i = s + 1; i < e - 1; i++) {
    let c = b[i]!;
    if (c === 0x0d) {
      // an unescaped end of line is read as LF
      if (b[i + 1] === 0x0a) i++;
      out.push(0x0a);
      continue;
    }
    if (c !== 0x5c) {
      out.push(c);
      continue;
    }
    c = b[++i]!;
    switch (c) {
      case 0x6e: out.push(0x0a); break; // \n
      case 0x72: out.push(0x0d); break; // \r
      case 0x74: out.push(0x09); break; // \t
      case 0x62: out.push(0x08); break; // \b
      case 0x66: out.push(0x0c); break; // \f
      case 0x0d: if (b[i + 1] === 0x0a) i++; break; // line continuation
      case 0x0a: break;
      default:
        if (c >= 0x30 && c <= 0x37) {
          let v = c - 0x30;
          for (let k = 0; k < 2 && b[i + 1]! >= 0x30 && b[i + 1]! <= 0x37 && i + 1 < e - 1; k++) v = v * 8 + (b[++i]! - 0x30);
          out.push(v & 0xff);
        } else out.push(c); // \( \) \\ and any other: the character itself
    }
  }
  return Uint8Array.from(out);
}
