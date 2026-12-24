/**
 * The pages of a finished PDF, read without a PDF library (ConTeXt's runs, docs/20-context.md §2):
 * how many, each one's media box and rotation, and a digest of what is drawn on it, so that after
 * a new run only the pages whose drawing changed are sent again.
 *
 * Enough of PDF for the files ConTeXt LMTX (and pdfTeX, LuaTeX) write: a classic cross-reference
 * table or cross-reference streams (with /Prev and /XRefStm), objects in object streams, Flate
 * only (with the PNG predictors cross-reference streams use). Anything it cannot read gives null,
 * and the caller falls back to sending every page.
 *
 * A page's digest covers its content streams, its annotations' dictionaries (links), and the
 * streams of the XObjects it draws (images and forms, three levels down), as their bytes are in
 * the file. Fonts are left out: a page whose own drawing is unchanged is still drawn right from its
 * older PDF, which has every glyph that page uses.
 */
import { createHash } from 'node:crypto';
import { inflateSync } from 'node:zlib';

export interface PdfPageInfo {
  /** Media box in PDF points, as the page (or its ancestors) gives it. */
  box: [number, number, number, number];
  rotate: number;
  digest: string;
}

type Obj = number | boolean | null | string | Name | Ref | Obj[] | Dict | Stream;
class Name {
  readonly name: string;
  constructor(name: string) {
    this.name = name;
  }
}
class Ref {
  readonly num: number;
  readonly gen: number;
  constructor(num: number, gen: number) {
    this.num = num;
    this.gen = gen;
  }
}
type Dict = Map<string, Obj>;
interface Stream {
  dict: Dict;
  /** The raw bytes, as in the file. */
  raw: Uint8Array;
}
const isStream = (o: unknown): o is Stream => typeof o === 'object' && o !== null && 'raw' in o && 'dict' in o;
const isDict = (o: unknown): o is Dict => o instanceof Map;

const WS = new Set([0x00, 0x09, 0x0a, 0x0c, 0x0d, 0x20]);
const DELIM = new Set([0x28, 0x29, 0x3c, 0x3e, 0x5b, 0x5d, 0x7b, 0x7d, 0x2f, 0x25]);

class Lexer {
  pos: number;
  readonly b: Uint8Array;
  constructor(b: Uint8Array, pos = 0) {
    this.b = b;
    this.pos = pos;
  }
  skip(): void {
    const b = this.b;
    for (;;) {
      while (this.pos < b.length && WS.has(b[this.pos]!)) this.pos++;
      if (b[this.pos] === 0x25) {
        while (this.pos < b.length && b[this.pos] !== 0x0a && b[this.pos] !== 0x0d) this.pos++;
        continue;
      }
      return;
    }
  }
  word(): string {
    this.skip();
    const s = this.pos;
    while (this.pos < this.b.length && !WS.has(this.b[this.pos]!) && !DELIM.has(this.b[this.pos]!)) this.pos++;
    return latin1(this.b, s, this.pos);
  }
  /** One object; `r` resolves an indirect object for a stream's /Length. */
  value(r?: (o: Obj) => Obj): Obj {
    this.skip();
    const b = this.b;
    const c = b[this.pos];
    if (c === undefined) throw new Error('end of data');
    if (c === 0x2f) {
      this.pos++;
      const s = this.pos;
      while (this.pos < b.length && !WS.has(b[this.pos]!) && !DELIM.has(b[this.pos]!)) this.pos++;
      return new Name(latin1(b, s, this.pos).replace(/#([0-9A-Fa-f]{2})/g, (_, h: string) => String.fromCharCode(parseInt(h, 16))));
    }
    if (c === 0x3c && b[this.pos + 1] === 0x3c) {
      this.pos += 2;
      const d: Dict = new Map();
      for (;;) {
        this.skip();
        if (b[this.pos] === 0x3e && b[this.pos + 1] === 0x3e) {
          this.pos += 2;
          break;
        }
        const k = this.value(r);
        if (!(k instanceof Name)) throw new Error('dictionary key');
        d.set(k.name, this.value(r));
      }
      // a stream?
      const save = this.pos;
      if (this.word() === 'stream') {
        if (b[this.pos] === 0x0d) this.pos++;
        if (b[this.pos] === 0x0a) this.pos++;
        let len = d.get('Length');
        if (len instanceof Ref && r) len = r(len);
        if (typeof len !== 'number') throw new Error('stream length');
        const raw = b.subarray(this.pos, this.pos + len);
        this.pos += len;
        return { dict: d, raw };
      }
      this.pos = save;
      return d;
    }
    if (c === 0x3c) {
      const e = b.indexOf(0x3e, this.pos);
      const hex = latin1(b, this.pos + 1, e).replace(/\s/g, '');
      this.pos = e + 1;
      let s = '';
      for (let i = 0; i < hex.length; i += 2) s += String.fromCharCode(parseInt(hex.slice(i, i + 2).padEnd(2, '0'), 16));
      return s;
    }
    if (c === 0x28) {
      let depth = 0;
      let s = '';
      for (this.pos++; this.pos < b.length; this.pos++) {
        const ch = b[this.pos]!;
        if (ch === 0x5c) {
          s += String.fromCharCode(ch, b[++this.pos]!);
          continue;
        }
        if (ch === 0x28) depth++;
        if (ch === 0x29 && depth-- === 0) break;
        s += String.fromCharCode(ch);
      }
      this.pos++;
      return s;
    }
    if (c === 0x5b) {
      this.pos++;
      const a: Obj[] = [];
      for (;;) {
        this.skip();
        if (b[this.pos] === 0x5d) {
          this.pos++;
          return a;
        }
        a.push(this.value(r));
      }
    }
    const w = this.word();
    if (w === 'true') return true;
    if (w === 'false') return false;
    if (w === 'null') return null;
    const n = Number(w);
    if (w === '' || Number.isNaN(n)) throw new Error(`unexpected ${JSON.stringify(w)}`);
    // `n g R`?
    if (Number.isInteger(n)) {
      const save = this.pos;
      const g = this.word();
      if (/^\d+$/.test(g)) {
        const k = this.word();
        if (k === 'R') return new Ref(n, Number(g));
      }
      this.pos = save;
    }
    return n;
  }
}

function latin1(b: Uint8Array, from: number, to: number): string {
  let s = '';
  for (let i = from; i < to; i += 8192) s += String.fromCharCode(...b.subarray(i, Math.min(to, i + 8192)));
  return s;
}

function decode(s: Stream): Uint8Array {
  const f = s.dict.get('Filter');
  const filters = f instanceof Name ? [f.name] : Array.isArray(f) ? f.map((x) => (x as Name).name) : [];
  let data: Uint8Array = s.raw;
  for (const name of filters) {
    if (name !== 'FlateDecode') throw new Error(`filter ${name}`);
    data = inflateSync(data);
  }
  const p = s.dict.get('DecodeParms');
  if (isDict(p)) {
    const pred = p.get('Predictor');
    if (typeof pred === 'number' && pred >= 10) data = unpredict(data, (p.get('Columns') as number) ?? 1);
  }
  return data;
}

/** PNG predictors, one byte per sample (what cross-reference streams use). */
function unpredict(data: Uint8Array, cols: number): Uint8Array {
  const rows = Math.floor(data.length / (cols + 1));
  const out = new Uint8Array(rows * cols);
  for (let r = 0; r < rows; r++) {
    const t = data[r * (cols + 1)]!;
    for (let c = 0; c < cols; c++) {
      const x = data[r * (cols + 1) + 1 + c]!;
      const a = c > 0 ? out[r * cols + c - 1]! : 0;
      const up = r > 0 ? out[(r - 1) * cols + c]! : 0;
      const ul = r > 0 && c > 0 ? out[(r - 1) * cols + c - 1]! : 0;
      let v = x;
      if (t === 1) v = x + a;
      else if (t === 2) v = x + up;
      else if (t === 3) v = x + ((a + up) >> 1);
      else if (t === 4) {
        const pa = Math.abs(up - ul), pb = Math.abs(a - ul), pc = Math.abs(a + up - 2 * ul);
        v = x + (pa <= pb && pa <= pc ? a : pb <= pc ? up : ul);
      }
      out[r * cols + c] = v & 0xff;
    }
  }
  return out;
}

type Entry = { kind: 'off'; offset: number } | { kind: 'in'; stream: number; index: number };

class PdfFile {
  readonly xref = new Map<number, Entry>();
  trailer: Dict = new Map();
  readonly #cache = new Map<number, Obj>();
  readonly #streams = new Map<number, Map<number, Obj>>();

  readonly b: Uint8Array;

  constructor(b: Uint8Array) {
    this.b = b;
    const tail = latin1(b, Math.max(0, b.length - 1024), b.length);
    const m = /startxref\s+(\d+)/g;
    let at = -1;
    for (let x = m.exec(tail); x; x = m.exec(tail)) at = Number(x[1]);
    if (at < 0) throw new Error('no startxref');
    const seen = new Set<number>();
    while (at >= 0 && !seen.has(at)) {
      seen.add(at);
      at = this.#section(at);
    }
  }

  /** One cross-reference section; returns the next (/Prev) or -1. */
  #section(at: number): number {
    const lx = new Lexer(this.b, at);
    const save = lx.pos;
    if (lx.word() === 'xref') {
      for (;;) {
        const s = lx.pos;
        const w = lx.word();
        if (w === 'trailer') break;
        const first = Number(w);
        const count = Number(lx.word());
        if (!Number.isInteger(first) || !Number.isInteger(count)) {
          lx.pos = s;
          break;
        }
        for (let i = 0; i < count; i++) {
          const off = Number(lx.word());
          lx.word();
          const t = lx.word();
          if (t === 'n' && !this.xref.has(first + i)) this.xref.set(first + i, { kind: 'off', offset: off });
        }
      }
      const tr = lx.value() as Dict;
      for (const [k, v] of tr) if (!this.trailer.has(k)) this.trailer.set(k, v);
      const stm = tr.get('XRefStm');
      if (typeof stm === 'number') this.#section(stm);
      const prev = tr.get('Prev');
      return typeof prev === 'number' ? prev : -1;
    }
    lx.pos = save;
    lx.word();
    lx.word();
    if (lx.word() !== 'obj') throw new Error('xref');
    const s = lx.value((o) => this.resolve(o));
    if (!isStream(s)) throw new Error('xref stream');
    const w = (s.dict.get('W') as number[]) ?? [1, 2, 1];
    const size = s.dict.get('Size') as number;
    const index = (s.dict.get('Index') as number[]) ?? [0, size];
    const data = decode(s);
    const row = w[0]! + w[1]! + w[2]!;
    const field = (p: number, n: number, dflt: number) => {
      if (n === 0) return dflt;
      let v = 0;
      for (let i = 0; i < n; i++) v = v * 256 + data[p + i]!;
      return v;
    };
    let p = 0;
    for (let k = 0; k < index.length; k += 2) {
      for (let i = 0; i < index[k + 1]!; i++, p += row) {
        const num = index[k]! + i;
        const t = field(p, w[0]!, 1);
        const a = field(p + w[0]!, w[1]!, 0);
        const c = field(p + w[0]! + w[1]!, w[2]!, 0);
        if (this.xref.has(num)) continue;
        if (t === 1) this.xref.set(num, { kind: 'off', offset: a });
        else if (t === 2) this.xref.set(num, { kind: 'in', stream: a, index: c });
      }
    }
    for (const [k, v] of s.dict) if (!this.trailer.has(k) && k !== 'Length' && k !== 'Filter' && k !== 'DecodeParms') this.trailer.set(k, v);
    const prev = s.dict.get('Prev');
    return typeof prev === 'number' ? prev : -1;
  }

  object(num: number): Obj {
    if (this.#cache.has(num)) return this.#cache.get(num)!;
    const e = this.xref.get(num);
    let v: Obj = null;
    if (e?.kind === 'off') {
      const lx = new Lexer(this.b, e.offset);
      lx.word();
      lx.word();
      if (lx.word() !== 'obj') throw new Error(`object ${num}`);
      v = lx.value((o) => this.resolve(o));
    } else if (e?.kind === 'in') {
      v = this.#inStream(e.stream).get(num) ?? null;
    }
    this.#cache.set(num, v);
    return v;
  }

  #inStream(num: number): Map<number, Obj> {
    let m = this.#streams.get(num);
    if (m) return m;
    m = new Map();
    this.#streams.set(num, m);
    const s = this.object(num);
    if (!isStream(s)) return m;
    const data = decode(s);
    const n = s.dict.get('N') as number;
    const first = s.dict.get('First') as number;
    const head = new Lexer(data);
    const pairs: Array<[number, number]> = [];
    for (let i = 0; i < n; i++) pairs.push([Number(head.word()), Number(head.word())]);
    for (const [obj, off] of pairs) m.set(obj, new Lexer(data, first + off).value((o) => this.resolve(o)));
    return m;
  }

  resolve(o: Obj): Obj {
    for (let i = 0; o instanceof Ref && i < 32; i++) o = this.object(o.num);
    return o;
  }
}

function numberBox(o: Obj): [number, number, number, number] | null {
  if (!Array.isArray(o) || o.length !== 4 || !o.every((x) => typeof x === 'number')) return null;
  return o as [number, number, number, number];
}

/**
 * The pages of `pdf`, in order, or null if it cannot be read. `digests: false` leaves the digests
 * empty (the app's documentation window wants only the boxes, of manuals up to thousands of pages).
 */
export function pdfPages(pdf: Uint8Array, options: { digests?: boolean } = {}): PdfPageInfo[] | null {
  const digests = options.digests !== false;
  try {
    const f = new PdfFile(pdf);
    const root = f.resolve(f.trailer.get('Root') ?? null);
    if (!isDict(root)) return null;
    const out: PdfPageInfo[] = [];
    // each node of the page tree once: a tree that names a node twice (or itself) is read as if it
    // named it once, so a small file cannot make the walk exponential (extractbb's walk does the same)
    const seen = new Set<Dict>();
    const walk = (node: Obj, box: [number, number, number, number] | null, rotate: number, depth: number) => {
      const d = f.resolve(node);
      if (!isDict(d) || depth > 64 || seen.has(d)) return;
      seen.add(d);
      const b = numberBox(f.resolve(d.get('MediaBox') ?? null)) ?? box;
      const r = typeof d.get('Rotate') === 'number' ? (d.get('Rotate') as number) : rotate;
      const kids = f.resolve(d.get('Kids') ?? null);
      if (Array.isArray(kids)) {
        for (const k of kids) walk(k, b, r, depth + 1);
        return;
      }
      if (!digests) {
        out.push({ box: b ?? [0, 0, 612, 792], rotate: r, digest: '' });
        return;
      }
      const h = createHash('sha256');
      const add = (o: Obj, level: number) => {
        const v = f.resolve(o);
        if (isStream(v)) {
          h.update(v.raw);
          if (level > 0) {
            const xo = f.resolve(f.resolve(v.dict.get('Resources') ?? null) instanceof Map ? ((f.resolve(v.dict.get('Resources')!) as Dict).get('XObject') ?? null) : null);
            if (isDict(xo)) for (const [k, x] of [...xo].sort(([a], [b2]) => (a < b2 ? -1 : 1))) {
              h.update(`/${k}`);
              add(x, level - 1);
            }
          }
        } else if (Array.isArray(v)) for (const x of v) add(x, level);
      };
      add(d.get('Contents') ?? null, 0);
      const res = f.resolve(d.get('Resources') ?? null);
      const xo = isDict(res) ? f.resolve(res.get('XObject') ?? null) : null;
      if (isDict(xo)) for (const [k, x] of [...xo].sort(([a], [b2]) => (a < b2 ? -1 : 1))) {
        h.update(`/${k}`);
        add(x, 3);
      }
      const annots = f.resolve(d.get('Annots') ?? null);
      if (Array.isArray(annots)) for (const a of annots) h.update(show(f.resolve(a), f, 2));
      h.update(JSON.stringify([b, r]));
      out.push({ box: b ?? [0, 0, 612, 792], rotate: r, digest: h.digest('hex') });
    };
    walk(root.get('Pages') ?? null, null, 0, 0);
    return out;
  } catch {
    return null;
  }
}

/** A dictionary as text, references resolved `depth` levels down (for a digest). */
function show(o: Obj, f: PdfFile, depth: number): string {
  if (o instanceof Ref) return depth > 0 ? show(f.resolve(o), f, depth - 1) : `${o.num} R`;
  if (o instanceof Name) return `/${o.name}`;
  if (Array.isArray(o)) return `[${o.map((x) => show(x, f, depth)).join(' ')}]`;
  if (isStream(o)) return `stream ${o.raw.length}`;
  if (isDict(o)) return `<<${[...o].filter(([k]) => k !== 'P' && k !== 'Parent').map(([k, v]) => `/${k} ${show(v, f, depth)}`).join(' ')}>>`;
  return JSON.stringify(o);
}
