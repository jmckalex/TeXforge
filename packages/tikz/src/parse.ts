/**
 * The picture's parser (docs/22 §1.2): a lossless concrete syntax tree of a subset of TikZ.
 *
 * Every byte of the picture's text belongs to exactly one leaf: a node's own bytes are those of
 * its span not covered by its children, and `print` gives the text back (the property the tests
 * check over generated and mutated pictures). It never throws: what it does not know is an opaque
 * item, and an operation outside the subset makes its statement opaque from that operation on.
 * Offsets are into the text given: the picture, from `\begin{tikzpicture}` to its `\end`.
 */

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

export type CoordForm = 'xy' | 'polar' | 'node' | 'anchor' | 'calc' | 'other';

export interface Coord {
  kind: 'coord';
  /** With the parentheses and any `+` or `++` before them. */
  span: Span;
  /** Between the parentheses. */
  inner: Span;
  rel: '' | '+' | '++';
  form: CoordForm;
  /** For xy: x and y; for polar: angle and radius. Present only when both are plain numbers. */
  nums?: [Num, Num];
  /** For the node and anchor forms. */
  node?: string;
  anchor?: string;
}

export interface Option {
  kind: 'option';
  span: Span;
  /** The key's text, trimmed (the whole entry when there is no `=`). */
  key: string;
  keySpan: Span;
  /** The value's span (after the `=` and blanks), when there is one. */
  value?: Span;
}

export interface Options {
  kind: 'options';
  /** With the brackets. */
  span: Span;
  list: Option[];
}

export interface NodeName {
  kind: 'name';
  /** With the parentheses. */
  span: Span;
  text: string;
}

export interface NodeText {
  kind: 'text';
  /** With the braces. */
  span: Span;
  /** Between the braces. */
  inner: Span;
}

export interface NodeSpec {
  kind: 'nodespec';
  span: Span;
  word: 'node' | 'coordinate';
  /** The word itself; null for `\node` and `\coordinate`, whose word is the command. */
  wordSpan: Span | null;
  options?: Options;
  /** A second option list after the name (`node (a) [red] {…}`). */
  options2?: Options;
  name?: NodeName;
  at?: Coord;
  text?: NodeText;
}

/** One operation of a path: an option list, a coordinate, a node, or one of these. */
export type Op =
  | Options
  | Coord
  | NodeSpec
  | { kind: 'line'; span: Span; via: '--' | '-|' | '|-'; target: Coord | 'cycle'; nodes: NodeSpec[] }
  /** `.. controls (c1) and (c2) .. (target)`; `nodes` after either `..`, in order (TikZ places them on the curve). */
  | { kind: 'curve'; span: Span; c1: Coord; c2: Coord | null; target: Coord; nodes: NodeSpec[] }
  | { kind: 'shape'; span: Span; shape: 'rectangle' | 'grid' | 'circle' | 'ellipse' | 'arc'; options?: Options; target?: Coord; arg?: Span }
  | { kind: 'to'; span: Span; word: 'to' | 'edge'; options?: Options; nodes: NodeSpec[]; target: Coord }
  | PlotOp
  | { kind: 'unknown'; span: Span; what: string };

/**
 * A `plot` operation (stage 8a, plot.ts): `plot[…] coordinates {(…) (…)}` or `plot[…] (x, {f(x)})`;
 * `joined` for `--plot`, which continues the path (TikZ's dispatcher then acts on the `-` alone).
 * `plot file` and `plot function` (gnuplot) stay unknown operations.
 */
export interface PlotOp {
  kind: 'plot';
  span: Span;
  joined: boolean;
  /** The word `plot`. */
  word: Span;
  options?: Options;
  source: 'coordinates' | 'expression';
  /** For coordinates: the word `coordinates` and the braces round the points. */
  list?: { word: Span; span: Span };
  points?: Coord[];
  /** For an expression: its coordinate, `(\x, {f(\x)})`. */
  expr?: Coord;
}

export interface Statement {
  kind: 'statement';
  span: Span;
  /** The command's name without its backslash: draw, node, … */
  command: string;
  commandSpan: Span;
  ops: Op[];
  /** The `;`; null when the statement has none before its container ends. */
  semicolon: Span | null;
  /** Read whole: every operation is in the subset. */
  whole: boolean;
  /**
   * A beamer overlay specification, with its angle brackets: `\draw<2->`, `\draw[red]<2->` (TikZ
   * takes it on either side of the first option list), `\node<2->` (overlay.ts reads it). Not an
   * operation: the statement's own bytes.
   */
  overlay?: Span;
}

export interface Scope {
  kind: 'scope';
  span: Span;
  /** `scope`, or `pgfonlayer` (its layer's name is `arg`). */
  env: 'scope' | 'pgfonlayer';
  /** `\begin{scope}` (plain TeX: `\scope`). */
  begin: Span;
  options?: Options;
  arg?: Span;
  items: Item[];
  /** `\end{scope}` (plain TeX: `\endscope`); null when it is missing (the scope runs to its container's end). */
  end: Span | null;
}

export type OpaqueWhat = 'foreach' | 'environment' | 'command' | 'definition' | 'group' | 'text' | 'unclosed';

export interface Opaque {
  kind: 'opaque';
  span: Span;
  what: OpaqueWhat;
  /** The command's or environment's name, when there is one. */
  name: string;
}

export type Item = Statement | Scope | Opaque;

export interface Picture {
  kind: 'picture';
  text: string;
  span: Span;
  /**
   * `\begin{tikzpicture}`, or plain TeX's `\tikzpicture` (`\tikz` for an inline picture); null when
   * the text starts with none of them (then all of it is one opaque item).
   */
  begin: Span | null;
  options?: Options;
  items: Item[];
  /** `\end{tikzpicture}`, `\endtikzpicture`, or an inline picture's closing brace (null for `\tikz … ;`). */
  end: Span | null;
  /** An inline `\tikz` (stage 8a, inline.ts): `{…}` its body in braces (`open` the brace), `;` one statement after the command. */
  inline?: { form: 'group' | 'single'; open: Span | null };
}

/** Commands that are path statements (`\path` with something before it). */
export const PATH_COMMANDS: ReadonlySet<string> = new Set(['path', 'draw', 'fill', 'filldraw', 'clip', 'shade', 'shadedraw', 'pattern', 'useasboundingbox', 'node', 'coordinate']);
/** Path commands the parser keeps opaque whole (their statement is a statement, its body unknown). */
export const OPAQUE_PATH_COMMANDS: ReadonlySet<string> = new Set(['matrix', 'pic', 'graph', 'calendar', 'datavisualization']);
const DEFINITIONS = new Set(['def', 'gdef', 'edef', 'xdef', 'let', 'newcommand', 'renewcommand', 'providecommand', 'tikzset', 'pgfkeys', 'pgfmathsetmacro', 'pgfmathsetlengthmacro', 'pgfmathtruncatemacro', 'pgfmathparse', 'colorlet', 'definecolor', 'setlength', 'pgfdeclarelayer', 'pgfsetlayers', 'tikzstyle', 'newlength', 'pgfmathsetseed']);
/** beamer's commands that take an overlay specification after their name (beamerbaseoverlay.sty). */
export const OVERLAY_COMMANDS: ReadonlySet<string> = new Set(['only', 'uncover', 'visible', 'invisible', 'onslide', 'alt', 'temporal', 'action', 'alert', 'structure']);
const UNITS = 'pt|cm|mm|in|ex|em|bp|pc|sp|dd|cc';
const NUMBER = new RegExp(`^([-+]?(?:\\d+\\.?\\d*|\\.\\d+))\\s*(${UNITS})?$`);

const isLetter = (c: string | undefined): boolean => c !== undefined && /[A-Za-z@]/.test(c);
const isBlank = (c: string | undefined): boolean => c === ' ' || c === '\t' || c === '\n' || c === '\r';

class Reader {
  readonly s: string;
  constructor(s: string) {
    this.s = s;
  }
  /** After blanks and comments from i. */
  trivia(i: number, end = this.s.length): number {
    while (i < end) {
      const c = this.s[i];
      if (isBlank(c)) i++;
      else if (c === '%') while (i < end && this.s[i] !== '\n') i++;
      else break;
    }
    return i;
  }
  /** After blanks only (no comment, no blank line) from i: the space TeX skips between arguments. */
  spaces(i: number, end = this.s.length): number {
    let nl = 0;
    while (i < end && isBlank(this.s[i])) if (this.s[i++] === '\n' && ++nl > 1) return i - 1;
    return i;
  }
  /** A control word or symbol at i: its name, or null. */
  cs(i: number): string | null {
    if (this.s[i] !== '\\') return null;
    let j = i + 1;
    if (!isLetter(this.s[j])) return j < this.s.length ? this.s[j]! : null;
    while (isLetter(this.s[j])) j++;
    return this.s.slice(i + 1, j);
  }
  /** The word w at i, not followed by a letter. */
  word(i: number, w: string): boolean {
    return this.s.startsWith(w, i) && !/[A-Za-z]/.test(this.s[i + w.length] ?? '');
  }
  /**
   * The end of the group opening at `open` (`{`, `[` or `(`): the index after its close, or -1
   * when it does not close before `end`. Braces nest inside all three; `\x` and comments are skipped.
   */
  group(open: number, end = this.s.length): number {
    const o = this.s[open];
    const close = o === '{' ? '}' : o === '[' ? ']' : ')';
    let depth = 0;
    let j = open;
    while (j < end) {
      const c = this.s[j]!;
      if (c === '\\') j += 2;
      else if (c === '%') while (j < end && this.s[j] !== '\n') j++;
      else if (c === '{' && o !== '{') {
        j = this.group(j, end);
        if (j < 0) return -1;
      } else {
        if (c === o) depth++;
        else if (c === close && --depth === 0) return j + 1;
        j++;
      }
    }
    return -1;
  }
  /** The `;` ending a statement that starts at i, outside groups; -1 when there is none before end. */
  semicolon(i: number, end: number): number {
    let j = i;
    while (j < end) {
      const c = this.s[j]!;
      if (c === '\\') j += 2;
      else if (c === '%') while (j < end && this.s[j] !== '\n') j++;
      else if (c === '{' || c === '[' || c === '(') {
        const g = this.group(j, end);
        if (g < 0) return -1;
        j = g;
      } else if (c === ';') return j;
      else j++;
    }
    return -1;
  }
  /**
   * Where plain TeX's environment `\env` opened just before `from` ends: the index of its
   * `\endenv`, matching nested `\env`s; -1 when it does not end before `end`.
   */
  plainEnd(env: string, from: number, end = this.s.length): number {
    let depth = 1;
    let j = from;
    while (j < end) {
      const c = this.s[j]!;
      if (c === '%') while (j < end && this.s[j] !== '\n') j++;
      else if (c === '\\') {
        const name = this.cs(j);
        if (name === `end${env}` && --depth === 0) return j;
        if (name === env) depth++;
        j += 1 + (name?.length ?? 1);
      } else j++;
    }
    return -1;
  }
  /** The overlay specification at i (`<…>`, no `<` or line break inside): the index after its `>`, or -1. */
  overlay(i: number, end: number): number {
    if (this.s[i] !== '<') return -1;
    for (let j = i + 1; j < end; j++) {
      const c = this.s[j];
      if (c === '>') return j + 1;
      if (c === '<' || c === '\n' || c === ';' || c === '{' || c === '}' || c === '\\') return -1;
    }
    return -1;
  }
  /**
   * Where the environment opened just before `from` ends: the index of its `\end{env}`, matching
   * nested `\begin{env}`s; -1 when it does not end before `end`.
   */
  envEnd(env: string, from: number, end = this.s.length): number {
    const b = `\\begin{${env}}`;
    const e = `\\end{${env}}`;
    let depth = 1;
    let j = from;
    while (j < end) {
      const c = this.s[j]!;
      if (c === '%') while (j < end && this.s[j] !== '\n') j++;
      else if (c === '\\') {
        if (this.s.startsWith(e, j)) {
          if (--depth === 0) return j;
          j += e.length;
        } else if (this.s.startsWith(b, j)) {
          depth++;
          j += b.length;
        } else j += 2;
      } else j++;
    }
    return -1;
  }
}

function trimmed(s: string, from: number, to: number): Span {
  while (from < to && isBlank(s[from])) from++;
  while (to > from && isBlank(s[to - 1])) to--;
  return { from, to };
}

function options(r: Reader, from: number, end: number): Options | null {
  const to = r.group(from, end);
  if (to < 0) return null;
  const list: Option[] = [];
  const push = (a: number, b: number): void => {
    const sp = trimmed(r.s, a, b);
    if (sp.to === sp.from) return;
    let eq = -1;
    let d = 0;
    for (let k = sp.from; k < sp.to; k++) {
      const c = r.s[k]!;
      if (c === '\\') k++;
      else if (c === '{' || c === '(' || c === '[') d++;
      else if (c === '}' || c === ')' || c === ']') d--;
      else if (c === '=' && d === 0) {
        eq = k;
        break;
      }
    }
    if (eq < 0) list.push({ kind: 'option', span: sp, key: r.s.slice(sp.from, sp.to), keySpan: sp });
    else {
      const keySpan = trimmed(r.s, sp.from, eq);
      const value = trimmed(r.s, eq + 1, sp.to);
      list.push({ kind: 'option', span: sp, key: r.s.slice(keySpan.from, keySpan.to), keySpan, value });
    }
  };
  let depth = 0;
  let start = from + 1;
  for (let j = from + 1; j < to - 1; j++) {
    const c = r.s[j]!;
    if (c === '\\') j++;
    else if (c === '%') while (j < to - 1 && r.s[j] !== '\n') j++;
    else if (c === '{' || c === '(' || c === '[') depth++;
    else if (c === '}' || c === ')' || c === ']') depth--;
    else if (c === ',' && depth === 0) {
      push(start, j);
      start = j + 1;
    }
  }
  push(start, to - 1);
  return { kind: 'options', span: { from, to }, list };
}

function numberIn(s: string, from: number, to: number): Num | null {
  const sp = trimmed(s, from, to);
  const m = NUMBER.exec(s.slice(sp.from, sp.to));
  if (!m) return null;
  return { span: sp, value: Number(m[1]), unit: m[2] ?? '' };
}

/** A coordinate at i: `(…)`, `+(…)` or `++(…)`; null when there is none. */
function coord(r: Reader, i: number, end: number): Coord | null {
  let rel: Coord['rel'] = '';
  let j = i;
  if (r.s.startsWith('++', j)) {
    rel = '++';
    j = r.trivia(j + 2, end);
  } else if (r.s[j] === '+') {
    rel = '+';
    j = r.trivia(j + 1, end);
  }
  if (r.s[j] !== '(') return null;
  const to = r.group(j, end);
  if (to < 0) return null;
  const inner = { from: j + 1, to: to - 1 };
  const text = r.s.slice(inner.from, inner.to);
  const c: Coord = { kind: 'coord', span: { from: i, to }, inner, rel, form: 'other' };
  if (/^\s*\$/.test(text)) c.form = 'calc';
  else if (/[{}\\[\]|!=%$]|\bcs\b|intersection/.test(text)) c.form = 'other';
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
  } else if (text.trim() !== '') {
    const k = text.indexOf('.');
    const name = (k < 0 ? text : text.slice(0, k)).trim();
    if (/^[^\s.:,()]+(?: [^\s.:,()]+)*$/.test(name) && !/^[-+]?[\d.]+$/.test(text.trim())) {
      c.node = name;
      if (k < 0) c.form = 'node';
      else {
        c.form = 'anchor';
        c.anchor = text.slice(k + 1).trim();
      }
    }
  }
  return c;
}

/** `node` or `coordinate` at i (or, for `\node` and `\coordinate`, what follows the command). */
function nodeSpec(r: Reader, i: number, end: number, implicit: 'node' | 'coordinate' | null): NodeSpec | null {
  let word: 'node' | 'coordinate';
  let wordSpan: Span | null = null;
  let j = i;
  if (implicit) word = implicit;
  else if (r.word(i, 'node')) word = 'node';
  else if (r.word(i, 'coordinate')) word = 'coordinate';
  else return null;
  if (!implicit) {
    wordSpan = { from: i, to: i + word.length };
    j = wordSpan.to;
  }
  const n: NodeSpec = { kind: 'nodespec', span: { from: i, to: j }, word, wordSpan };
  for (;;) {
    const k = r.trivia(j, end);
    const c = r.s[k];
    if (c === '[' && !n.options && !n.name) {
      const o = options(r, k, end);
      if (!o) return null;
      n.options = o;
      j = o.span.to;
    } else if (c === '[' && !n.options2) {
      const o = options(r, k, end);
      if (!o) return null;
      if (n.options) n.options2 = o;
      else n.options = o;
      j = o.span.to;
    } else if (c === '(' && !n.name && !n.at) {
      const to = r.group(k, end);
      if (to < 0) return null;
      n.name = { kind: 'name', span: { from: k, to }, text: r.s.slice(k + 1, to - 1).trim() };
      j = to;
    } else if (r.word(k, 'at') && !n.at) {
      const co = coord(r, r.trivia(k + 2, end), end);
      if (!co) return null;
      n.at = co;
      j = co.span.to;
    } else if (c === '{' && word === 'node') {
      const to = r.group(k, end);
      if (to < 0) return null;
      n.text = { kind: 'text', span: { from: k, to }, inner: { from: k + 1, to: to - 1 } };
      j = to;
      break;
    } else break;
  }
  if (word === 'node' && !n.text) return null;
  n.span.to = j;
  return n;
}

const SHAPES = ['rectangle', 'grid', 'circle', 'ellipse', 'arc'] as const;

/** The operations of a statement from i to its semicolon at end (`skip`: its overlay specification, passed over). */
function operations(r: Reader, i: number, end: number, implicit: 'node' | 'coordinate' | null, skip?: Span): { ops: Op[]; whole: boolean } {
  const ops: Op[] = [];
  const nodesAfter = (at: number): { nodes: NodeSpec[]; to: number } | null => {
    const nodes: NodeSpec[] = [];
    let j = at;
    for (;;) {
      const k = r.trivia(j, end);
      if (!r.word(k, 'node') && !r.word(k, 'coordinate')) return { nodes, to: j };
      const n = nodeSpec(r, k, end, null);
      if (!n) return null;
      nodes.push(n);
      j = n.span.to;
    }
  };
  let j = i;
  if (skip && r.trivia(j, end) === skip.from) j = skip.to;
  if (implicit) {
    const k = r.trivia(j, end);
    const n = nodeSpec(r, k, end, implicit);
    if (!n) return { ops: k < end ? [{ kind: 'unknown', span: { from: k, to: end }, what: implicit }] : [], whole: false };
    ops.push(n);
    j = n.span.to;
  }
  for (;;) {
    const from = r.trivia(j, end);
    if (from >= end) return { ops, whole: true };
    if (skip && from === skip.from) {
      j = skip.to;
      continue;
    }
    const op = operation(r, from, end, nodesAfter);
    if (!op) {
      const w = /^\\?[A-Za-z]+|^\S/.exec(r.s.slice(from, Math.min(end, from + 30)))?.[0] ?? '?';
      ops.push({ kind: 'unknown', span: { from, to: end }, what: w });
      return { ops, whole: false };
    }
    if (op.kind === 'unknown') {
      ops.push(op);
      return { ops, whole: false };
    }
    ops.push(op);
    j = op.span.to;
  }
}

function operation(r: Reader, from: number, end: number, nodesAfter: (at: number) => { nodes: NodeSpec[]; to: number } | null): Op | null {
  const c = r.s[from]!;
  if (c === '[') return options(r, from, end);
  if (c === '(' || c === '+') return coord(r, from, end);
  if (r.s.startsWith('--', from) && r.word(r.trivia(from + 2, end), 'plot')) return plot(r, from, r.trivia(from + 2, end), end);
  if (r.word(from, 'plot')) return plot(r, from, from, end);
  if (r.s.startsWith('--', from) || r.s.startsWith('-|', from) || r.s.startsWith('|-', from)) {
    const via = r.s.slice(from, from + 2) as '--' | '-|' | '|-';
    const after = nodesAfter(from + 2);
    if (!after) return null;
    const k = r.trivia(after.to, end);
    if (r.word(k, 'cycle')) return { kind: 'line', span: { from, to: k + 5 }, via, target: 'cycle', nodes: after.nodes };
    const co = coord(r, k, end);
    return co ? { kind: 'line', span: { from, to: co.span.to }, via, target: co, nodes: after.nodes } : null;
  }
  if (r.s.startsWith('..', from)) {
    const pre = nodesAfter(from + 2);
    if (!pre) return null;
    let k = r.trivia(pre.to, end);
    if (!r.word(k, 'controls')) return null;
    const c1 = coord(r, r.trivia(k + 8, end), end);
    if (!c1) return null;
    k = r.trivia(c1.span.to, end);
    let c2: Coord | null = null;
    if (r.word(k, 'and')) {
      c2 = coord(r, r.trivia(k + 3, end), end);
      if (!c2) return null;
      k = r.trivia(c2.span.to, end);
    }
    if (!r.s.startsWith('..', k)) return null;
    const post = nodesAfter(k + 2);
    if (!post) return null;
    const target = coord(r, r.trivia(post.to, end), end);
    return target ? { kind: 'curve', span: { from, to: target.span.to }, c1, c2, target, nodes: [...pre.nodes, ...post.nodes] } : null;
  }
  const shape = SHAPES.find((w) => r.word(from, w));
  if (shape) {
    const op: Extract<Op, { kind: 'shape' }> = { kind: 'shape', span: { from, to: from + shape.length }, shape };
    let k = r.trivia(op.span.to, end);
    if (r.s[k] === '[') {
      const o = options(r, k, end);
      if (!o) return null;
      op.options = o;
      op.span.to = o.span.to;
      k = r.trivia(o.span.to, end);
    }
    if (shape === 'rectangle' || shape === 'grid') {
      const co = coord(r, k, end);
      if (!co) return null;
      op.target = co;
      op.span.to = co.span.to;
    } else if (r.s[k] === '(') {
      const to = r.group(k, end);
      if (to < 0) return null;
      op.arg = { from: k, to };
      op.span.to = to;
    } else if (!op.options) return null;
    return op;
  }
  if (r.word(from, 'to') || r.word(from, 'edge')) {
    const word = r.word(from, 'to') ? 'to' : 'edge';
    let k = r.trivia(from + word.length, end);
    let o: Options | undefined;
    if (r.s[k] === '[') {
      o = options(r, k, end) ?? undefined;
      if (!o) return null;
      k = o.span.to;
    }
    const after = nodesAfter(k);
    if (!after) return null;
    const target = coord(r, r.trivia(after.to, end), end);
    if (!target) return null;
    return { kind: 'to', span: { from, to: target.span.to }, word, ...(o ? { options: o } : {}), nodes: after.nodes, target };
  }
  if (r.word(from, 'node') || r.word(from, 'coordinate')) return nodeSpec(r, from, end, null);
  return null;
}

/**
 * A plot operation from `from` (its `--`, or the word) with the word `plot` at `w`: null when it is not
 * one; an unknown operation (to the statement's end) for `plot file` and `plot function`.
 */
function plot(r: Reader, from: number, w: number, end: number): PlotOp | { kind: 'unknown'; span: Span; what: string } | null {
  const op: PlotOp = { kind: 'plot', span: { from, to: w + 4 }, joined: from !== w, word: { from: w, to: w + 4 }, source: 'expression' };
  let k = r.trivia(w + 4, end);
  if (r.s[k] === '[') {
    const o = options(r, k, end);
    if (!o) return null;
    op.options = o;
    k = r.trivia(o.span.to, end);
  }
  if (r.word(k, 'file') || r.word(k, 'function')) return { kind: 'unknown', span: { from, to: end }, what: r.word(k, 'file') ? 'plot file' : 'plot function' };
  if (r.word(k, 'coordinates')) {
    const open = r.trivia(k + 11, end);
    if (r.s[open] !== '{') return null;
    const close = r.group(open, end);
    if (close < 0) return null;
    const points: Coord[] = [];
    for (let j = r.trivia(open + 1, close - 1); j < close - 1; j = r.trivia(j, close - 1)) {
      const c = coord(r, j, close - 1);
      if (!c) return null;
      points.push(c);
      j = c.span.to;
    }
    op.source = 'coordinates';
    op.list = { word: { from: k, to: k + 11 }, span: { from: open, to: close } };
    op.points = points;
    op.span.to = close;
    return op;
  }
  const c = r.s[k] === '(' ? coord(r, k, end) : null;
  if (!c || c.rel) return null;
  op.expr = c;
  op.span.to = c.span.to;
  return op;
}

/**
 * A path statement's overlay specification (TikZ's \tikz@command@path): right after the command,
 * or after its first option list (`\draw[red]<2->`, not for `\node` and `\coordinate`, whose
 * option list belongs to their node).
 */
function statementOverlay(r: Reader, name: string, after: number, semi: number): Span | null {
  let k = r.trivia(after, semi);
  let o = r.overlay(k, semi);
  if (o < 0 && r.s[k] === '[' && name !== 'node' && name !== 'coordinate') {
    const g = r.group(k, semi);
    if (g < 0) return null;
    k = r.trivia(g, semi);
    o = r.overlay(k, semi);
  }
  return o < 0 ? null : { from: k, to: o };
}

/** The items of a container's body, from `from` to `end` (where its `\end{…}` begins). */
function items(r: Reader, from: number, end: number): Item[] {
  const out: Item[] = [];
  let text = -1;
  const flushText = (to: number): void => {
    if (text < 0) return;
    out.push({ kind: 'opaque', span: trimmed(r.s, text, to), what: 'text', name: '' });
    text = -1;
  };
  let i = from;
  for (;;) {
    i = r.trivia(i, end);
    if (i >= end) break;
    const name = r.cs(i);
    const item = name !== null ? itemAt(r, i, end, name) : r.s[i] === '{' ? group(r, i, end) : null;
    if (!item) {
      if (text < 0) text = i;
      i++;
      continue;
    }
    flushText(i);
    out.push(item);
    i = item.span.to;
  }
  flushText(end);
  return out;
}

function group(r: Reader, i: number, end: number): Opaque {
  const to = r.group(i, end);
  return to < 0 ? { kind: 'opaque', span: trimmed(r.s, i, end), what: 'unclosed', name: '{' } : { kind: 'opaque', span: { from: i, to }, what: 'group', name: '{' };
}

function itemAt(r: Reader, i: number, end: number, name: string): Item | null {
  const unclosed = (): Opaque => ({ kind: 'opaque', span: trimmed(r.s, i, end), what: 'unclosed', name });
  if (PATH_COMMANDS.has(name) || OPAQUE_PATH_COMMANDS.has(name)) {
    const after = i + 1 + name.length;
    const semi = r.semicolon(after, end);
    if (semi < 0) return unclosed();
    const commandSpan = { from: i, to: after };
    const overlay = statementOverlay(r, name, after, semi);
    let ops: Op[];
    let whole: boolean;
    const first = r.trivia(overlay && overlay.from === r.trivia(after, semi) ? overlay.to : after, semi);
    // \matrix: a node whose text is the cells (matrix.ts reads them), when nothing else is on its path
    const matrix = name === 'matrix' ? nodeSpec(r, first, semi, 'node') : null;
    if (matrix && r.trivia(matrix.span.to, semi) === semi) {
      ops = [matrix];
      whole = true;
    } else if (OPAQUE_PATH_COMMANDS.has(name)) {
      const k = first;
      ops = k < semi ? [{ kind: 'unknown', span: { from: k, to: semi }, what: name }] : [];
      whole = false;
    } else ({ ops, whole } = operations(r, after, semi, name === 'node' || name === 'coordinate' ? name : null, overlay ?? undefined));
    return { kind: 'statement', span: { from: i, to: semi + 1 }, command: name, commandSpan, ops, semicolon: { from: semi, to: semi + 1 }, whole, ...(overlay ? { overlay } : {}) };
  }
  if (name === 'scope' || name === 'pgfonlayer') {
    // plain TeX's environments: \scope[…] … \endscope, \pgfonlayer{…} … \endpgfonlayer
    const close = i + 1 + name.length;
    const e = r.plainEnd(name, close, end);
    if (e < 0) return unclosed();
    const endTo = e + 4 + name.length;
    const s: Scope = { kind: 'scope', span: { from: i, to: endTo }, env: name, begin: { from: i, to: close }, items: [], end: { from: e, to: endTo } };
    let k = close;
    const a = r.trivia(k, e);
    if (name === 'pgfonlayer') {
      const g = r.s[a] === '{' ? r.group(a, e) : -1;
      if (g < 0) return { kind: 'opaque', span: s.span, what: 'environment', name };
      s.arg = { from: a, to: g };
      k = g;
    } else if (r.s[a] === '[') {
      const o = options(r, a, e);
      if (!o) return { kind: 'opaque', span: s.span, what: 'environment', name };
      s.options = o;
      k = o.span.to;
    }
    s.items = items(r, k, e);
    return s;
  }
  if (name === 'begin') {
    const open = r.trivia(i + 6, end);
    const close = r.s[open] === '{' ? r.group(open, end) : -1;
    if (close < 0) return null;
    const env = r.s.slice(open + 1, close - 1).trim();
    const e = r.envEnd(env, close, end);
    if (e < 0) return unclosed();
    const endTo = e + `\\end{${env}}`.length;
    if (env === 'scope' || env === 'pgfonlayer') {
      const s: Scope = { kind: 'scope', span: { from: i, to: endTo }, env, begin: { from: i, to: close }, items: [], end: { from: e, to: endTo } };
      let k = close;
      if (env === 'pgfonlayer') {
        const a = r.trivia(k, e);
        const g = r.s[a] === '{' ? r.group(a, e) : -1;
        if (g < 0) return { kind: 'opaque', span: s.span, what: 'environment', name: env };
        s.arg = { from: a, to: g };
        k = g;
      } else {
        const a = r.trivia(k, e);
        if (r.s[a] === '[') {
          const o = options(r, a, e);
          if (!o) return { kind: 'opaque', span: s.span, what: 'environment', name: env };
          s.options = o;
          k = o.span.to;
        }
      }
      s.items = items(r, k, e);
      return s;
    }
    return { kind: 'opaque', span: { from: i, to: endTo }, what: 'environment', name: env };
  }
  if (name === 'end' || name === 'endscope' || name === 'endpgfonlayer' || name === 'endtikzpicture') return null;
  if (name === 'foreach') {
    const to = foreachEnd(r, i + 8, end);
    return to < 0 ? unclosed() : { kind: 'opaque', span: { from: i, to }, what: 'foreach', name };
  }
  // a command of the author's, a definition, \tikzset, …: with the groups written after it (and a
  // beamer command's overlay specification: \only<2>{…}, \onslide<2->)
  let j = i + 1 + name.length;
  const definition = DEFINITIONS.has(name);
  if (r.s[j] === '*') j++;
  if (OVERLAY_COMMANDS.has(name)) {
    if (r.s[j] === '+' && name === 'onslide') j++;
    const o = r.overlay(r.spaces(j, end), end);
    if (o > 0) j = o;
  }
  if (name === 'def' || name === 'gdef' || name === 'edef' || name === 'xdef') {
    const k = r.trivia(j, end);
    const cs = r.cs(k);
    if (cs === null) return { kind: 'opaque', span: { from: i, to: j }, what: 'definition', name };
    let b = k + 1 + cs.length;
    while (b < end && r.s[b] !== '{') b++;
    const g = b < end ? r.group(b, end) : -1;
    return g < 0 ? unclosed() : { kind: 'opaque', span: { from: i, to: g }, what: 'definition', name };
  }
  if (name === 'let') {
    let k = r.trivia(j, end);
    const a = r.cs(k);
    if (a === null) return { kind: 'opaque', span: { from: i, to: j }, what: 'definition', name };
    k = r.trivia(k + 1 + a.length, end);
    if (r.s[k] === '=') k = r.trivia(k + 1, end);
    const b = r.cs(k);
    const to = b !== null ? k + 1 + b.length : Math.min(end, k + 1);
    return { kind: 'opaque', span: { from: i, to }, what: 'definition', name };
  }
  for (;;) {
    let k = r.spaces(j, end);
    // \tikzstyle{name}=[…] (the old form of a style)
    if (name === 'tikzstyle' && r.s[k] === '=') k = r.spaces(k + 1, end);
    const c = r.s[k];
    if (c === '{' || c === '[') {
      const g = r.group(k, end);
      if (g < 0) return unclosed();
      j = g;
    } else if (definition && j === i + 1 + name.length && r.cs(k) !== null && (name.endsWith('command') || name === 'colorlet')) {
      j = k + 1 + r.cs(k)!.length;
    } else break;
  }
  // beamer also takes the specification after the argument (\only{…}<2>), read with no space before it
  if (OVERLAY_COMMANDS.has(name) && j > i + 1 + name.length && r.s[j - 1] === '}') {
    const o = r.overlay(j, end);
    if (o > 0) j = o;
  }
  return { kind: 'opaque', span: { from: i, to: j }, what: definition ? 'definition' : 'command', name };
}

/** The end of a `\foreach` whose variables start at i: past its list and its body. */
function foreachEnd(r: Reader, i: number, end: number): number {
  // the variables and options, up to the word `in`
  let j = i;
  for (;;) {
    j = r.trivia(j, end);
    if (j >= end) return -1;
    if (r.word(j, 'in')) break;
    if (r.s[j] === '[' || r.s[j] === '{') {
      j = r.group(j, end);
      if (j < 0) return -1;
    } else if (r.s[j] === '\\') j += 1 + (r.cs(j)?.length ?? 1);
    else j++;
  }
  j = r.trivia(j + 2, end);
  // the list: a group or a macro
  if (r.s[j] === '{') j = r.group(j, end);
  else if (r.s[j] === '\\') j += 1 + (r.cs(j)?.length ?? 1);
  else return -1;
  if (j < 0) return -1;
  // the body: a group, another \foreach, or one statement
  const b = r.trivia(j, end);
  if (r.s[b] === '{') return r.group(b, end);
  if (r.cs(b) === 'foreach') return foreachEnd(r, b + 8, end);
  const semi = r.semicolon(b, end);
  return semi < 0 ? -1 : semi + 1;
}

/** Parse one picture: its text from `\begin{tikzpicture}` to its `\end{tikzpicture}` (or plain TeX's `\tikzpicture` to `\endtikzpicture`). */
export function parsePicture(text: string): Picture {
  const r = new Reader(text);
  const pic: Picture = { kind: 'picture', text, span: { from: 0, to: text.length }, begin: null, items: [], end: null };
  const start = r.trivia(0);
  const B = '\\begin{tikzpicture}';
  if (r.cs(start) === 'tikz') return inlinePicture(r, pic, start);
  // plain TeX's form: \tikzpicture … \endtikzpicture
  const plain = !text.startsWith(B, start) && r.cs(start) === 'tikzpicture';
  if (!text.startsWith(B, start) && !plain) {
    if (start < text.length) pic.items.push({ kind: 'opaque', span: trimmed(text, start, text.length), what: 'unclosed', name: '' });
    return pic;
  }
  pic.begin = { from: start, to: start + (plain ? '\\tikzpicture'.length : B.length) };
  const E = plain ? '\\endtikzpicture' : '\\end{tikzpicture}';
  const e = plain ? r.plainEnd('tikzpicture', pic.begin.to) : r.envEnd('tikzpicture', pic.begin.to);
  const bodyEnd = e < 0 ? text.length : e;
  let k = pic.begin.to;
  const a = r.trivia(k, bodyEnd);
  if (text[a] === '[') {
    const o = options(r, a, bodyEnd);
    if (o) {
      pic.options = o;
      k = o.span.to;
    }
  }
  pic.items = items(r, k, bodyEnd);
  if (e >= 0) pic.end = { from: e, to: e + E.length };
  return pic;
}

/**
 * An inline picture (find.ts's span of one): `\tikz[…]{…}`, its body's items between the braces, or
 * `\tikz[…] … ;`, the rest of the text (one statement, to its `;`). `begin` is the command.
 */
function inlinePicture(r: Reader, pic: Picture, start: number): Picture {
  const text = r.s;
  pic.begin = { from: start, to: start + 5 };
  let k = pic.begin.to;
  const a = r.trivia(k);
  if (text[a] === '[') {
    const o = options(r, a, text.length);
    if (o) {
      pic.options = o;
      k = o.span.to;
    }
  }
  const b = r.trivia(k);
  const close = text[b] === '{' ? r.group(b, text.length) : -1;
  if (close >= 0) {
    pic.inline = { form: 'group', open: { from: b, to: b + 1 } };
    pic.items = items(r, b + 1, close - 1);
    pic.end = { from: close - 1, to: close };
  } else {
    pic.inline = { form: 'single', open: null };
    pic.items = items(r, k, text.length);
  }
  return pic;
}

/** The items of a body from `from` to `to` of a text (a `\foreach`'s, a matrix cell's), as a picture's are read. */
export function parseItems(text: string, from: number, to: number): Item[] {
  return items(new Reader(text), from, to);
}

/** The option list whose `[` is at `at`, or null. */
export function parseOptions(text: string, at: number, end = text.length): Options | null {
  return text[at] === '[' ? options(new Reader(text), at, end) : null;
}

/** The coordinate (`(…)`, `+(…)`, `++(…)`) at `at`, or null. */
export function parseCoord(text: string, at: number, end = text.length): Coord | null {
  return coord(new Reader(text), at, end);
}

// ------------------------------------------------------------------ the tree as a tree

export type Node = Picture | Item | Op | Option | NodeName | NodeText;

/** A node's children, in order; each lies inside its parent and after the one before. */
export function children(n: Node): Node[] {
  switch (n.kind) {
    case 'picture':
      return [...(n.options ? [n.options] : []), ...n.items];
    case 'scope':
      return [...(n.options ? [n.options] : []), ...n.items];
    case 'statement':
      return n.ops;
    case 'opaque':
    case 'coord':
    case 'option':
    case 'name':
    case 'text':
    case 'unknown':
      return [];
    case 'options':
      return n.list;
    case 'nodespec': {
      const parts: Node[] = [];
      if (n.options) parts.push(n.options);
      if (n.name) parts.push(n.name);
      if (n.options2) parts.push(n.options2);
      if (n.at) parts.push(n.at);
      if (n.text) parts.push(n.text);
      return parts.sort((a, b) => a.span.from - b.span.from);
    }
    case 'line':
      return [...n.nodes, ...(n.target === 'cycle' ? [] : [n.target])];
    case 'curve':
      return [...n.nodes, n.c1, ...(n.c2 ? [n.c2] : []), n.target].sort((a, b) => a.span.from - b.span.from);
    case 'shape':
      return [...(n.options ? [n.options] : []), ...(n.target ? [n.target] : [])];
    case 'to':
      return [...(n.options ? [n.options] : []), ...n.nodes, n.target];
    case 'plot':
      return [...(n.options ? [n.options] : []), ...(n.points ?? []), ...(n.expr ? [n.expr] : [])];
  }
}

/**
 * The text again, from the tree: each node's own bytes (its span less its children's) and its
 * children's, in order. Equal to the text exactly when every byte belongs to one leaf.
 */
export function print(pic: Picture): string {
  const s = pic.text;
  const out: string[] = [];
  let at = 0;
  const walk = (n: Node): void => {
    if (n.span.from < at || n.span.to < n.span.from || n.span.to > s.length) throw new Error(`a ${n.kind} at ${n.span.from}–${n.span.to} overlaps what came before (${at})`);
    out.push(s.slice(at, n.span.from));
    at = n.span.from;
    for (const c of children(n)) walk(c);
    out.push(s.slice(at, n.span.to));
    at = n.span.to;
  };
  walk(pic);
  out.push(s.slice(at));
  return out.join('');
}

/** Every item of a picture in source order, scopes opened, with the scopes they are in. */
export function flatItems(items: readonly Item[], scopes: Scope[] = []): Array<{ item: Item; scopes: Scope[] }> {
  const out: Array<{ item: Item; scopes: Scope[] }> = [];
  for (const it of items) {
    out.push({ item: it, scopes });
    if (it.kind === 'scope') out.push(...flatItems(it.items, [...scopes, it]));
  }
  return out;
}

/** A statement's node and coordinate parts, in order (its own, an edge's and a to-path's labels). */
export function nodeSpecs(st: Statement): NodeSpec[] {
  const out: NodeSpec[] = [];
  for (const op of st.ops) {
    if (op.kind === 'nodespec') out.push(op);
    else if (op.kind === 'line' || op.kind === 'to' || op.kind === 'curve') out.push(...op.nodes);
  }
  return out;
}

/** The 1-based line of an offset. */
export function lineAt(text: string, offset: number): number {
  let n = 1;
  for (let i = 0; i < offset && i < text.length; i++) if (text.charCodeAt(i) === 10) n++;
  return n;
}
