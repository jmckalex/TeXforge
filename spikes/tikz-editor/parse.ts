// A parser of a TikZ subset into statements with exact source spans (a spike: enough of TikZ to
// test the matching and the round trip, not the product's grammar). Everything it does not know
// is kept as an opaque item: its text is never touched, and the typeset run says what it drew.
//
// Offsets are into the text given (the picture, from \begin{tikzpicture} to \end{tikzpicture}).

export interface Span {
  from: number;
  to: number;
}

export interface Num {
  span: Span;
  value: number;
  /** '' for a bare number (TikZ's x and y vectors), else a TeX unit. */
  unit: string;
}

export interface Coord {
  /** With the parentheses and any + or ++ before them. */
  span: Span;
  /** Between the parentheses. */
  inner: Span;
  rel: '' | '+' | '++';
  form: 'xy' | 'polar' | 'node' | 'anchor' | 'calc' | 'other';
  /** For xy: x and y; for polar: angle and radius. Present only when both are plain numbers. */
  nums?: [Num, Num];
  /** For node and anchor forms. */
  node?: string;
  anchor?: string;
}

export interface Option {
  span: Span;
  key: string;
  /** The value's span (after the `=`), when there is one. */
  value?: Span;
}

export interface Options {
  /** With the brackets. */
  span: Span;
  list: Option[];
}

export type Op =
  | { kind: 'options'; span: Span; options: Options }
  | { kind: 'coord'; span: Span; coord: Coord }
  | { kind: 'line'; span: Span; via: '--' | '-|' | '|-'; target: Coord | 'cycle'; nodes: NodeSpec[] }
  | { kind: 'curve'; span: Span; c1: Coord; c2: Coord | null; target: Coord }
  | { kind: 'shape'; span: Span; shape: 'rectangle' | 'grid' | 'circle' | 'ellipse' | 'arc'; target?: Coord; options?: Options; arg?: Span }
  | { kind: 'to'; span: Span; word: 'to' | 'edge'; options?: Options; target: Coord; nodes: NodeSpec[] }
  | { kind: 'node'; span: Span; node: NodeSpec }
  | { kind: 'unknown'; span: Span };

export interface NodeSpec {
  span: Span;
  word: 'node' | 'coordinate';
  options?: Options;
  name?: { span: Span; text: string };
  at?: Coord;
  /** The text between the braces (a node), without them. */
  text?: Span;
}

export type Item =
  | { kind: 'statement'; span: Span; line: number; command: string; ops: Op[]; whole: boolean }
  | { kind: 'scope'; span: Span; line: number; options?: Options; items: Item[]; end: Span }
  | { kind: 'opaque'; span: Span; line: number; what: string };

export interface Picture {
  span: Span;
  options?: Options;
  items: Item[];
  /** Where a new statement goes: before \end{tikzpicture}. */
  bodyEnd: number;
}

const PATH_COMMANDS = ['path', 'draw', 'fill', 'filldraw', 'node', 'coordinate', 'clip', 'shade', 'shadedraw', 'pattern', 'useasboundingbox', 'matrix', 'pic', 'graph'];

class Reader {
  readonly s: string;
  i = 0;
  constructor(s: string, at = 0) {
    this.s = s;
    this.i = at;
  }
  /** Blanks and comments. */
  ws(): void {
    for (;;) {
      const c = this.s[this.i];
      if (c === ' ' || c === '\t' || c === '\n' || c === '\r') this.i++;
      else if (c === '%') while (this.i < this.s.length && this.s[this.i] !== '\n') this.i++;
      else return;
    }
  }
  at(word: string): boolean {
    return this.s.startsWith(word, this.i);
  }
  /** A word of letters at the position, not followed by a letter. */
  word(w: string): boolean {
    return this.s.startsWith(w, this.i) && !/[A-Za-z]/.test(this.s[this.i + w.length] ?? '');
  }
  /** The end of the group opening at `i` (`{`, `[` or `(`): the index after its close; braces nest inside all three. */
  group(open = this.i): number {
    const o = this.s[open]!;
    const close = o === '{' ? '}' : o === '[' ? ']' : ')';
    let depth = 0;
    let j = open;
    while (j < this.s.length) {
      const c = this.s[j]!;
      if (c === '\\') {
        j += 2;
        continue;
      }
      if (c === '%') {
        while (j < this.s.length && this.s[j] !== '\n') j++;
        continue;
      }
      if (c === '{') {
        if (o === '{') depth++;
        else {
          j = this.group(j);
          continue;
        }
      } else if (c === o) depth++;
      else if (c === close) {
        depth--;
        if (depth === 0) return j + 1;
      }
      j++;
    }
    throw new Error(`unclosed ${o} at ${open}`);
  }
  /** A control word at the position: its name, or null. */
  cs(): string | null {
    const m = /^\\([A-Za-z@]+|.)/.exec(this.s.slice(this.i, this.i + 40));
    return m ? m[1]! : null;
  }
}

function lineOf(s: string, offset: number): number {
  let n = 1;
  for (let i = 0; i < offset; i++) if (s[i] === '\n') n++;
  return n;
}

function options(r: Reader): Options {
  const from = r.i;
  const to = r.group();
  const list: Option[] = [];
  // split at commas that are not inside braces, brackets or parentheses
  let depth = 0;
  let start = from + 1;
  const push = (a: number, b: number): void => {
    let x = a;
    let y = b;
    while (x < y && /\s/.test(r.s[x]!)) x++;
    while (y > x && /\s/.test(r.s[y - 1]!)) y--;
    if (y === x) return;
    const text = r.s.slice(x, y);
    let eq = -1;
    let d = 0;
    for (let k = 0; k < text.length; k++) {
      const c = text[k]!;
      if (c === '{') d++;
      else if (c === '}') d--;
      else if (c === '=' && d === 0) {
        eq = k;
        break;
      }
    }
    if (eq < 0) list.push({ span: { from: x, to: y }, key: text });
    else {
      let v = x + eq + 1;
      while (v < y && /\s/.test(r.s[v]!)) v++;
      list.push({ span: { from: x, to: y }, key: text.slice(0, eq).trim(), value: { from: v, to: y } });
    }
  };
  for (let j = from + 1; j < to - 1; j++) {
    const c = r.s[j]!;
    if (c === '\\') j++;
    else if (c === '{' || c === '(' || c === '[') depth++;
    else if (c === '}' || c === ')' || c === ']') depth--;
    else if (c === ',' && depth === 0) {
      push(start, j);
      start = j + 1;
    }
  }
  push(start, to - 1);
  r.i = to;
  return { span: { from, to }, list };
}

const NUMBER = /^\s*([-+]?(?:\d+\.?\d*|\.\d+))\s*(pt|cm|mm|in|ex|em|bp|pc|sp|dd|cc)?\s*$/;

function numberIn(s: string, from: number, to: number): Num | null {
  const m = NUMBER.exec(s.slice(from, to));
  if (!m) return null;
  const lead = /^\s*/.exec(s.slice(from, to))![0].length;
  const text = s.slice(from, to).trim();
  return { span: { from: from + lead, to: from + lead + text.length }, value: Number(m[1]), unit: m[2] ?? '' };
}

/** A coordinate at the position: `(…)`, `+(…)` or `++(…)`. Null when there is none. */
function coord(r: Reader): Coord | null {
  const from = r.i;
  let rel: Coord['rel'] = '';
  let j = r.i;
  if (r.s.startsWith('++', j)) {
    rel = '++';
    j += 2;
  } else if (r.s[j] === '+') {
    rel = '+';
    j += 1;
  }
  if (r.s[j] !== '(') return null;
  const to = r.group(j);
  r.i = to;
  const inner = { from: j + 1, to: to - 1 };
  const text = r.s.slice(inner.from, inner.to);
  const c: Coord = { span: { from, to }, inner, rel, form: 'other' };
  if (/^\s*\$/.test(text)) c.form = 'calc';
  else if (/[{}\\[\]|!]/.test(text) || text.includes('intersection')) c.form = 'other';
  else if (text.includes(',')) {
    const k = text.indexOf(',');
    if (text.indexOf(',', k + 1) < 0) {
      const a = numberIn(r.s, inner.from, inner.from + k);
      const b = numberIn(r.s, inner.from + k + 1, inner.to);
      if (a && b) {
        c.form = 'xy';
        c.nums = [a, b];
      }
    }
  } else if (text.includes(':')) {
    const k = text.indexOf(':');
    const a = numberIn(r.s, inner.from, inner.from + k);
    const b = numberIn(r.s, inner.from + k + 1, inner.to);
    if (a && b && a.unit === '') {
      c.form = 'polar';
      c.nums = [a, b];
    }
  } else if (text.includes('.')) {
    const k = text.indexOf('.');
    c.form = 'anchor';
    c.node = text.slice(0, k).trim();
    c.anchor = text.slice(k + 1).trim();
  } else if (text.trim() !== '') {
    c.form = 'node';
    c.node = text.trim();
  }
  return c;
}

/** `node` or `coordinate` at the position, with what follows it up to its text (a node) or its last part. */
function nodeSpec(r: Reader): NodeSpec | null {
  const from = r.i;
  const word = r.word('node') ? 'node' : r.word('coordinate') ? 'coordinate' : null;
  if (!word) return null;
  r.i += word.length;
  const n: NodeSpec = { span: { from, to: r.i }, word };
  for (;;) {
    const before = r.i;
    r.ws();
    if (r.s[r.i] === '[') n.options = options(r);
    else if (r.s[r.i] === '(') {
      const to = r.group();
      n.name = { span: { from: r.i + 1, to: to - 1 }, text: r.s.slice(r.i + 1, to - 1).trim() };
      r.i = to;
    } else if (r.word('at')) {
      r.i += 2;
      r.ws();
      const c = coord(r);
      if (!c) throw new Error(`a coordinate expected after "at" at ${r.i}`);
      n.at = c;
    } else if (word === 'node' && r.s[r.i] === '{') {
      const to = r.group();
      n.text = { from: r.i + 1, to: to - 1 };
      r.i = to;
      break;
    } else {
      r.i = before;
      break;
    }
  }
  n.span.to = r.i;
  return n;
}

/** The operations of a statement's text from `r.i` to its semicolon at `end`. */
function operations(r: Reader, end: number): { ops: Op[]; whole: boolean } {
  const ops: Op[] = [];
  let whole = true;
  const nodesThen = (): NodeSpec[] => {
    const out: NodeSpec[] = [];
    for (;;) {
      r.ws();
      const n = nodeSpec(r);
      if (!n) return out;
      out.push(n);
    }
  };
  while (r.i < end) {
    r.ws();
    if (r.i >= end) break;
    const from = r.i;
    const c = r.s[r.i]!;
    try {
      if (c === '[') {
        const o = options(r);
        ops.push({ kind: 'options', span: o.span, options: o });
      } else if (c === '(' || c === '+') {
        const co = coord(r);
        if (!co) throw new Error('coordinate');
        ops.push({ kind: 'coord', span: co.span, coord: co });
      } else if (r.at('--') || r.at('-|') || r.at('|-')) {
        const via = r.s.slice(r.i, r.i + 2) as '--' | '-|' | '|-';
        r.i += 2;
        const nodes = nodesThen();
        r.ws();
        if (r.word('cycle')) {
          r.i += 5;
          ops.push({ kind: 'line', span: { from, to: r.i }, via, target: 'cycle', nodes });
        } else {
          const co = coord(r);
          if (!co) throw new Error('target');
          ops.push({ kind: 'line', span: { from, to: r.i }, via, target: co, nodes });
        }
      } else if (r.at('..')) {
        r.i += 2;
        r.ws();
        if (!r.word('controls')) throw new Error('controls');
        r.i += 8;
        r.ws();
        const c1 = coord(r);
        if (!c1) throw new Error('control');
        r.ws();
        let c2: Coord | null = null;
        if (r.word('and')) {
          r.i += 3;
          r.ws();
          c2 = coord(r);
        }
        r.ws();
        if (!r.at('..')) throw new Error('..');
        r.i += 2;
        r.ws();
        const target = coord(r);
        if (!target) throw new Error('target');
        ops.push({ kind: 'curve', span: { from, to: r.i }, c1, c2, target });
      } else if (r.word('rectangle') || r.word('grid') || r.word('circle') || r.word('ellipse') || r.word('arc')) {
        const shape = (['rectangle', 'grid', 'circle', 'ellipse', 'arc'] as const).find((w) => r.word(w))!;
        r.i += shape.length;
        r.ws();
        const op: Op = { kind: 'shape', span: { from, to: r.i }, shape };
        if (r.s[r.i] === '[') {
          op.options = options(r);
          r.ws();
        }
        if (shape === 'rectangle' || shape === 'grid') {
          const co = coord(r);
          if (!co) throw new Error('corner');
          op.target = co;
        } else if (r.s[r.i] === '(') {
          const to = r.group();
          op.arg = { from: r.i + 1, to: to - 1 };
          r.i = to;
        }
        op.span.to = r.i;
        ops.push(op);
      } else if (r.word('to') || r.word('edge')) {
        const word = r.word('to') ? 'to' : 'edge';
        r.i += word.length;
        r.ws();
        const op: Op = { kind: 'to', span: { from, to: r.i }, word, target: null as unknown as Coord, nodes: [] };
        if (r.s[r.i] === '[') op.options = options(r);
        op.nodes = nodesThen();
        r.ws();
        const co = coord(r);
        if (!co) throw new Error('target');
        op.target = co;
        op.span.to = r.i;
        ops.push(op);
      } else if (r.word('node') || r.word('coordinate')) {
        const n = nodeSpec(r)!;
        ops.push({ kind: 'node', span: n.span, node: n });
      } else throw new Error('unknown');
    } catch {
      // not in the subset: the rest of the statement is kept as it is
      whole = false;
      ops.push({ kind: 'unknown', span: { from, to: end } });
      r.i = end;
    }
  }
  return { ops, whole };
}

/** The index of the `;` that ends the statement starting at `from` (outside braces, brackets, parentheses). */
function semicolon(r: Reader, from: number): number {
  let j = from;
  while (j < r.s.length) {
    const c = r.s[j]!;
    if (c === '\\') j += 2;
    else if (c === '%') while (j < r.s.length && r.s[j] !== '\n') j++;
    else if (c === '{' || c === '[' || c === '(') j = r.group(j);
    else if (c === ';') return j;
    else j++;
  }
  throw new Error(`no semicolon after ${from}`);
}

function items(r: Reader, until: string): { items: Item[]; end: Span } {
  const out: Item[] = [];
  let opaqueFrom = -1;
  const closeOpaque = (to: number): void => {
    if (opaqueFrom < 0) return;
    let t = to;
    while (t > opaqueFrom && /\s/.test(r.s[t - 1]!)) t--;
    out.push({ kind: 'opaque', span: { from: opaqueFrom, to: t }, line: lineOf(r.s, opaqueFrom), what: r.s.slice(opaqueFrom, t).split(/[\s{[]/)[0]! });
    opaqueFrom = -1;
  };
  for (;;) {
    r.ws();
    if (r.i >= r.s.length) throw new Error(`no ${until}`);
    const from = r.i;
    if (r.at(until)) {
      closeOpaque(from);
      r.i += until.length;
      return { items: out, end: { from, to: r.i } };
    }
    const name = r.cs();
    if (name && PATH_COMMANDS.includes(name)) {
      closeOpaque(from);
      const end = semicolon(r, from);
      r.i = from + 1 + name.length;
      let ops: Op[];
      let whole: boolean;
      if (name === 'node' || name === 'coordinate') {
        // \node … ; is \path node … ;
        r.i = from + 1;
        ({ ops, whole } = operations(r, end));
      } else if (name === 'matrix' || name === 'pic' || name === 'graph') {
        ops = [{ kind: 'unknown', span: { from: r.i, to: end } }];
        whole = false;
      } else ({ ops, whole } = operations(r, end));
      r.i = end + 1;
      out.push({ kind: 'statement', span: { from, to: end + 1 }, line: lineOf(r.s, from), command: name, ops, whole });
    } else if (r.at('\\begin{scope}')) {
      closeOpaque(from);
      r.i += '\\begin{scope}'.length;
      r.ws();
      const o = r.s[r.i] === '[' ? options(r) : undefined;
      const inner = items(r, '\\end{scope}');
      out.push({ kind: 'scope', span: { from, to: r.i }, line: lineOf(r.s, from), ...(o ? { options: o } : {}), items: inner.items, end: inner.end });
    } else {
      // anything else (\foreach, a macro of the author's, \tikzset, another environment): one opaque item each
      closeOpaque(from);
      opaqueFrom = from;
      if (r.at('\\begin{')) {
        const close = r.group(r.i + 6);
        const env = r.s.slice(r.i + 7, close - 1);
        const e = r.s.indexOf(`\\end{${env}}`, close);
        r.i = e < 0 ? r.s.length : e + env.length + 6;
      } else if (name === 'foreach') {
        // \foreach … in {list} body: its statements are the loop's, not the picture's
        r.i = r.s.indexOf(' in', r.i) + 3;
        r.ws();
        if (r.s[r.i] === '{') r.i = r.group();
        else r.i += 1 + (r.cs()?.length ?? 0);
        r.ws();
        if (r.s[r.i] === '{') r.i = r.group();
        else r.i = semicolon(r, r.i) + 1;
      } else if (name) {
        // a command with the groups written right after it
        r.i += 1 + name.length;
        while (r.s[r.i] === '{' || r.s[r.i] === '[') r.i = r.group();
      } else if (r.s[r.i] === '{' || r.s[r.i] === '[' || r.s[r.i] === '(') r.i = r.group();
      else r.i++;
      closeOpaque(r.i);
    }
  }
}

export function parsePicture(text: string): Picture {
  const r = new Reader(text);
  r.ws();
  if (!r.at('\\begin{tikzpicture}')) throw new Error('not a tikzpicture');
  r.i += '\\begin{tikzpicture}'.length;
  const o = text[r.i] === '[' ? options(r) : undefined;
  const body = items(r, '\\end{tikzpicture}');
  return { span: { from: 0, to: r.i }, ...(o ? { options: o } : {}), items: body.items, bodyEnd: body.end.from };
}

/**
 * The tokens TikZ's dispatcher will look at for a statement the parser read whole, in order (the
 * check on the parse: the typeset run reports what it really looked at). `v` marks the operations
 * that leave the path at a new point: after the i-th such token the run's next record has it.
 */
export function expected(st: Extract<Item, { kind: 'statement' }>): Array<{ token: string; op: number }> {
  const out: Array<{ token: string; op: number }> = [];
  const c = st.command;
  if (c !== 'path' && c !== 'node' && c !== 'coordinate') out.push({ token: '[', op: -1 });
  st.ops.forEach((op, i) => {
    switch (op.kind) {
      case 'options':
        out.push({ token: '[', op: i });
        break;
      case 'coord':
        out.push({ token: op.coord.rel ? '+' : '(', op: i });
        break;
      case 'line':
        out.push({ token: op.via === '|-' ? '|' : '-', op: i });
        for (const _ of op.nodes) out.push({ token: _.word === 'node' ? 'n' : 'c', op: i });
        break;
      case 'curve':
        out.push({ token: '.', op: i });
        break;
      case 'shape':
        out.push({ token: op.shape[0]!, op: i });
        break;
      case 'to':
        out.push({ token: op.word[0]!, op: i });
        break;
      case 'node':
        out.push({ token: op.node.word === 'node' ? 'n' : 'c', op: i });
        break;
      default:
        out.push({ token: '?', op: i });
    }
  });
  out.push({ token: ';', op: -1 });
  return out;
}

/** Every statement of a picture in source order, scopes opened, with the scopes it is in. */
export function flat(items: Item[], depth = 0): Array<{ item: Item; depth: number }> {
  const out: Array<{ item: Item; depth: number }> = [];
  for (const it of items) {
    out.push({ item: it, depth });
    if (it.kind === 'scope') out.push(...flat(it.items, depth + 1));
  }
  return out;
}
