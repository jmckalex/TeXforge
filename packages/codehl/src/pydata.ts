/**
 * The files of the `latex2pydata` LaTeX package (minted's `_<md5>.data.minted`): a Python literal
 * that is a dict of string keys and string values, or a list of such dicts, read as
 * `latex2pydata.loads` reads them. Dotted keys (`pyopt.lexer`) become nested dicts. A value may
 * itself be a literal (`cachefiles`, a list of strings), which `literal` reads.
 *
 * Only what Python's `ast.literal_eval` accepts of these shapes is accepted: strings in single,
 * double or triple quotes with Python's escapes (and adjacent strings joined), lists, dicts,
 * trailing commas, comments. Anything else throws `PydataError`.
 */

export class PydataError extends Error {}

export type PyValue = string | PyValue[] | { [k: string]: PyValue };

const KEY_RE = /^[A-Za-z_][0-9A-Za-z_]*(?:\.[A-Za-z_][0-9A-Za-z_]*)*$/;

class Reader {
  i = 0;
  readonly s: string;
  constructor(s: string) {
    this.s = s;
  }

  fail(what: string): never {
    const line = this.s.slice(0, this.i).split('\n').length;
    throw new PydataError(`${what} at line ${line}`);
  }

  space(): void {
    for (;;) {
      const ch = this.s[this.i];
      if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '\f') this.i++;
      else if (ch === '\\' && this.s[this.i + 1] === '\n') this.i += 2;
      else if (ch === '#') {
        while (this.i < this.s.length && this.s[this.i] !== '\n') this.i++;
      } else return;
    }
  }

  value(): PyValue {
    this.space();
    const ch = this.s[this.i];
    if (ch === '[') return this.list();
    if (ch === '{') return this.dict();
    if (ch === '"' || ch === "'" || ((ch === 'r' || ch === 'R' || ch === 'u' || ch === 'U') && /['"]/.test(this.s[this.i + 1] ?? ''))) {
      let out = this.string();
      // adjacent string literals are one string, as in Python
      for (;;) {
        const save = this.i;
        this.space();
        const c2 = this.s[this.i];
        if (c2 === '"' || c2 === "'") out += this.string();
        else {
          this.i = save;
          return out;
        }
      }
    }
    return this.fail(ch === undefined ? 'unexpected end' : `unexpected ${JSON.stringify(ch)}`);
  }

  list(): PyValue[] {
    this.i++;
    const out: PyValue[] = [];
    for (;;) {
      this.space();
      if (this.s[this.i] === ']') {
        this.i++;
        return out;
      }
      out.push(this.value());
      this.space();
      if (this.s[this.i] === ',') this.i++;
      else if (this.s[this.i] !== ']') this.fail('expected , or ]');
    }
  }

  dict(): { [k: string]: PyValue } {
    this.i++;
    const out: { [k: string]: PyValue } = {};
    for (;;) {
      this.space();
      if (this.s[this.i] === '}') {
        this.i++;
        return out;
      }
      const k = this.value();
      if (typeof k !== 'string') this.fail('a key that is not a string');
      this.space();
      if (this.s[this.i] !== ':') this.fail('expected :');
      this.i++;
      out[k] = this.value();
      this.space();
      if (this.s[this.i] === ',') this.i++;
      else if (this.s[this.i] !== '}') this.fail('expected , or }');
    }
  }

  string(): string {
    let raw = false;
    while (/[rRuU]/.test(this.s[this.i]!)) {
      if (/[rR]/.test(this.s[this.i]!)) raw = true;
      this.i++;
    }
    const q = this.s[this.i]!;
    const triple = this.s.startsWith(q.repeat(3), this.i);
    const end = triple ? q.repeat(3) : q;
    this.i += end.length;
    let out = '';
    for (;;) {
      if (this.i >= this.s.length) this.fail('unterminated string');
      if (this.s.startsWith(end, this.i)) {
        this.i += end.length;
        return out;
      }
      const ch = this.s[this.i]!;
      if (ch === '\n' && !triple) this.fail('end of line in a string');
      if (ch !== '\\') {
        out += ch;
        this.i++;
        continue;
      }
      const e = this.s[this.i + 1];
      if (raw) {
        out += e === undefined ? '\\' : '\\' + e;
        this.i += 2;
        continue;
      }
      this.i += 2;
      switch (e) {
        case '\n':
          break;
        case '\\':
        case "'":
        case '"':
          out += e;
          break;
        case 'n':
          out += '\n';
          break;
        case 't':
          out += '\t';
          break;
        case 'r':
          out += '\r';
          break;
        case 'a':
          out += '\x07';
          break;
        case 'b':
          out += '\b';
          break;
        case 'f':
          out += '\f';
          break;
        case 'v':
          out += '\v';
          break;
        case 'x':
          out += this.hex(2);
          break;
        case 'u':
          out += this.hex(4);
          break;
        case 'U':
          out += this.hex(8);
          break;
        default:
          if (e !== undefined && /[0-7]/.test(e)) {
            let oct = e;
            while (oct.length < 3 && /[0-7]/.test(this.s[this.i] ?? '')) oct += this.s[this.i++];
            out += String.fromCodePoint(parseInt(oct, 8));
          } else out += '\\' + (e ?? '');
      }
    }
  }

  hex(n: number): string {
    const h = this.s.slice(this.i, this.i + n);
    if (!new RegExp(`^[0-9a-fA-F]{${n}}$`).test(h)) this.fail('a bad escape');
    this.i += n;
    const cp = parseInt(h, 16);
    if (cp > 0x10ffff) this.fail('a bad escape');
    return String.fromCodePoint(cp);
  }
}

/** A Python literal of strings, lists and dicts (`ast.literal_eval`, for these). */
export function literal(text: string): PyValue {
  const r = new Reader(text);
  const v = r.value();
  r.space();
  if (r.i < text.length) r.fail('text after the value');
  return v;
}

export type PyDict = { [k: string]: string | PyDict | string[] };

/**
 * `latex2pydata.loads(text, schema, schema_missing='verbatim')`: a dict or a list of dicts, each
 * of string keys and string values; a key in `schema` as `list` is read as a list of strings.
 */
export function loadPydata(text: string, schema: { list?: readonly string[] } = {}): PyDict | PyDict[] {
  const raw = literal(text.replace(/^﻿/, ''));
  const objs = Array.isArray(raw) ? raw : [raw];
  const data: PyDict[] = [];
  for (const obj of objs) {
    if (typeof obj !== 'object' || obj === null || Array.isArray(obj)) throw new PydataError('data must be dict[str, str] or list[dict[str, str]]');
    const d: PyDict = {};
    for (const [k, v] of Object.entries(obj)) {
      if (typeof v !== 'string') throw new PydataError('data must be dict[str, str] or list[dict[str, str]]');
      if (!KEY_RE.test(k)) throw new PydataError(`unsupported key name "${k}"`);
      let value: string | string[] = v;
      if (schema.list?.includes(k)) {
        const l = literal(v);
        if (!Array.isArray(l) || !l.every((x) => typeof x === 'string')) throw new PydataError(`key "${k}" should have value with type "list[str]"`);
        value = l as string[];
      }
      const path = k.split('.');
      let loc = d;
      for (const p of path.slice(0, -1)) {
        const next = loc[p];
        if (typeof next === 'object' && next !== null && !Array.isArray(next)) loc = next;
        else {
          const nd: PyDict = {};
          loc[p] = nd;
          loc = nd;
        }
      }
      loc[path[path.length - 1]!] = value;
    }
    data.push(d);
  }
  return Array.isArray(raw) ? data : data[0]!;
}
