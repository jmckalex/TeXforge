// Read what the capture macros wrote, and match it to the parser's statements.
//
// The job's text is the picture reflowed: each item the parser found starts a line of its own
// (only line breaks are added, between items, where TikZ ignores them), so that the line TeX was
// reading when a statement began names exactly one item. A statement the parser read whole is
// then checked against the run: the tokens TikZ's dispatcher looked at must be the ones the
// parse predicts, and each coordinate written as plain numbers must land where the parse
// computes it. What passes is editable point by point; what does not is kept as it is and shown
// by its resolved geometry only.
import { expected, flat } from './parse.ts';
import type { Coord, Item, NodeSpec, Picture, Span } from './parse.ts';

export type Pt = [number, number];
/** pgf's matrix and shift (aa ab ba bb tx ty), then TikZ's x and y vectors (xx xy yx yy), in pt. */
export type Frame = number[];

export interface CapToken {
  token: string;
  line: number;
  /** Where the path was when the dispatcher looked at this token: after the operation before it. */
  canvas: Pt;
  frame: Frame;
}

export interface CapNode {
  name: string;
  shape: string;
  anchor: string;
  text: { wd: number; ht: number; dp: number };
  anchors: Record<string, Pt>;
  /** The background path, when the shape has one (the P record inside the node). */
  outline: string | null;
}

export interface CapStatement {
  line: number;
  tokens: CapToken[];
  nodes: CapNode[];
  /** Its nodes and those of the paths inside it (an edge's label), in the order they were made. */
  allNodes: CapNode[];
  /** The path as built, before decoration and shortening (the last P of the statement). */
  path: string | null;
  /** Soft paths handed to the driver. */
  drawn: string[];
  children: CapStatement[];
}

export interface Capture {
  line: number;
  bbox: [number, number, number, number];
  box: { wd: number; ht: number; dp: number };
  statements: CapStatement[];
  /** Text boxes placed outside any statement or node record (none expected). */
  records: number;
}

const pt = (s: string): number => Number(s.replace(/pt$/, ''));

function tokenOf(meaning: string): string {
  if (meaning.startsWith('the character ')) return meaning.slice(14);
  if (meaning.startsWith('the letter ')) return meaning.slice(11);
  if (meaning.startsWith('begin-group')) return '{';
  if (meaning.startsWith('end-group')) return '}';
  if (meaning.startsWith('macro:->pgfextra') || meaning.startsWith('macro:->pgf@stop') || meaning === '\\relax' || meaning === '\\expandafter') return '';
  return '\\';
}

export function readCapture(lines: string[]): Capture {
  const cap: Capture = { line: 0, bbox: [0, 0, 0, 0], box: { wd: 0, ht: 0, dp: 0 }, statements: [], records: lines.length };
  const stack: CapStatement[] = [];
  const braces: number[] = [];
  let pendingOutline: string | null = null;
  for (const l of lines) {
    const sp = l.indexOf(' ');
    const tag = sp < 0 ? l : l.slice(0, sp);
    const rest = sp < 0 ? '' : l.slice(sp + 1);
    const top = stack[stack.length - 1];
    switch (tag) {
      case 'BEGIN':
        cap.line = Number(rest);
        break;
      case 'BBOX':
        cap.bbox = rest.split(' ').slice(0, 4).map(pt) as Capture['bbox'];
        break;
      case 'BOX': {
        const [wd, ht, dp] = rest.split(' ').map(pt);
        cap.box = { wd: wd!, ht: ht!, dp: dp! };
        break;
      }
      case 'S': {
        const s: CapStatement = { line: Number(rest), tokens: [], nodes: [], allNodes: [], path: null, drawn: [], children: [] };
        if (top) top.children.push(s);
        else cap.statements.push(s);
        stack.push(s);
        braces.push(0);
        break;
      }
      case 'E':
        stack.pop();
        braces.pop();
        break;
      case 'O': {
        if (!top) break;
        const bar = rest.indexOf('|');
        const f = rest.slice(0, bar).split(' ');
        const token = tokenOf(rest.slice(bar + 1));
        const d = braces.length - 1;
        if (token === '}') braces[d]!--;
        // inside a group the dispatcher is reading a to-path's or an edge's own text, not the statement's
        if (braces[d] === 0 && token !== '' && token !== '{' && token !== '}')
          top.tokens.push({ token, line: Number(f[0]), canvas: [pt(f[3]!), pt(f[4]!)], frame: [...f.slice(5, 9).map(Number), ...f.slice(9, 15).map(pt)] });
        if (token === '{') braces[d]!++;
        break;
      }
      case 'P':
        // a node's background path comes before its N record; the statement's own path is the last P
        if (top) {
          pendingOutline = rest;
          top.path = rest;
        }
        break;
      case 'N': {
        if (!top) break;
        const [name, shape, anchor, , tb, , acc] = rest.split('|');
        const [wd, ht, dp] = tb!.split(' ').map(pt);
        const anchors: Record<string, Pt> = {};
        for (const a of acc!.split(';')) {
          if (!a) continue;
          const [k, v] = a.split('=');
          const [x, y] = v!.split(',').map(pt);
          anchors[k!] = [x!, y!];
        }
        const node: CapNode = { name: name!, shape: shape!, anchor: anchor!, text: { wd: wd!, ht: ht!, dp: dp! }, anchors, outline: pendingOutline };
        top.nodes.push(node);
        for (const s of stack) s.allNodes.push(node);
        pendingOutline = null;
        top.path = null;
        break;
      }
      case 'I':
        if (top) top.drawn.push(rest);
        break;
      default:
        break;
    }
  }
  return cap;
}

/** A soft path's points: [kind, x, y] per token. */
export function softPath(p: string): Array<[string, number, number]> {
  const out: Array<[string, number, number]> = [];
  const re = /\\pgfsyssoftpath@(\w+?)token \{([-\d.]+)pt\}\{([-\d.]+)pt\}/g;
  for (let m = re.exec(p); m; m = re.exec(p)) out.push([m[1]!, Number(m[2]), Number(m[3])]);
  return out;
}

// ------------------------------------------------------------------ the reflow

export interface Job {
  /** The picture's text with a line break before each item that did not start a line. */
  text: string;
  /** Offsets (in the picture's text) where a line break was added. */
  breaks: number[];
  /** Item → its first line in the job's text (1 = the picture's first line). */
  lineOf: Map<Item, number>;
  /** Item → its last line. */
  lastLineOf: Map<Item, number>;
}

export function reflow(text: string, pic: Picture): Job {
  const all = flat(pic.items).map((x) => x.item);
  const breaks: number[] = [];
  const startsLine = (at: number): boolean => {
    let j = at - 1;
    while (j >= 0 && (text[j] === ' ' || text[j] === '\t')) j--;
    return j < 0 || text[j] === '\n';
  };
  const marks: number[] = [];
  for (const it of all) {
    marks.push(it.span.from);
    if (it.kind === 'scope') marks.push(it.end.from);
  }
  marks.push(pic.bodyEnd);
  for (const m of marks) if (!startsLine(m)) breaks.push(m);
  breaks.sort((a, b) => a - b);
  let out = '';
  let last = 0;
  for (const b of breaks) {
    out += text.slice(last, b) + '\n';
    last = b;
  }
  out += text.slice(last);
  const moved = (at: number): number => at + breaks.filter((b) => b <= at).length;
  const lineAt = (at: number): number => {
    let n = 1;
    const end = moved(at);
    for (let i = 0; i < end; i++) if (out[i] === '\n') n++;
    return n;
  };
  const lineOf = new Map<Item, number>();
  const lastLineOf = new Map<Item, number>();
  for (const it of all) {
    lineOf.set(it, lineAt(it.span.from));
    lastLineOf.set(it, lineAt(it.span.to - 1));
  }
  return { text: out, breaks, lineOf, lastLineOf };
}

// ------------------------------------------------------------------ frames

/** A point written in a coordinate's own numbers → the canvas, in pt. */
export function toCanvas(f: Frame, local: Pt): Pt {
  const [aa, ab, ba, bb, tx, ty] = f as [number, number, number, number, number, number];
  return [aa * local[0] + ba * local[1] + tx, ab * local[0] + bb * local[1] + ty];
}

/** The canvas → a point in pt before pgf's transformation (the inverse of toCanvas). */
export function fromCanvas(f: Frame, p: Pt): Pt {
  const [aa, ab, ba, bb, tx, ty] = f as [number, number, number, number, number, number];
  const det = aa * bb - ba * ab;
  const x = p[0] - tx;
  const y = p[1] - ty;
  return [(bb * x - ba * y) / det, (-ab * x + aa * y) / det];
}

const UNIT: Record<string, number> = { pt: 1, cm: 28.45274, mm: 2.845274, in: 72.27, bp: 1.00375, pc: 12, sp: 1 / 65536, dd: 1.07, cc: 12.84 };

/** What a coordinate's two numbers mean, in pt before pgf's transformation (its offset, for + and ++). */
export function localOf(f: Frame, c: Coord): Pt | null {
  if (!c.nums) return null;
  const [xx, xy, yx, yy] = f.slice(6) as [number, number, number, number];
  const [a, b] = c.nums;
  if (c.form === 'xy') {
    const x: Pt = a.unit === '' ? [a.value * xx, a.value * xy] : [a.value * UNIT[a.unit]!, 0];
    const y: Pt = b.unit === '' ? [b.value * yx, b.value * yy] : [0, b.value * UNIT[b.unit]!];
    return [x[0] + y[0], x[1] + y[1]];
  }
  if (c.form === 'polar') {
    const t = (a.value * Math.PI) / 180;
    if (b.unit !== '') return [Math.cos(t) * b.value * UNIT[b.unit]!, Math.sin(t) * b.value * UNIT[b.unit]!];
    return [Math.cos(t) * b.value * xx + Math.sin(t) * b.value * yx, Math.cos(t) * b.value * xy + Math.sin(t) * b.value * yy];
  }
  return null;
}

/** New numbers for an xy coordinate so that it means `local` (pt before pgf's transformation), each in its own unit. */
export function numbersFor(f: Frame, c: Coord, local: Pt): [number, number] | null {
  if (c.form !== 'xy' || !c.nums) return null;
  const [xx, xy, yx, yy] = f.slice(6) as [number, number, number, number];
  const [a, b] = c.nums;
  if (a.unit === '' && b.unit === '') {
    const det = xx * yy - yx * xy;
    return [(yy * local[0] - yx * local[1]) / det, (-xy * local[0] + xx * local[1]) / det];
  }
  if (a.unit !== '' && b.unit !== '') return [local[0] / UNIT[a.unit]!, local[1] / UNIT[b.unit]!];
  return null; // one bare, one with a unit: left alone in the spike
}

// ------------------------------------------------------------------ matching

export interface Vertex {
  /** The coordinate in the source. */
  coord: Coord;
  role: 'point' | 'control';
  canvas: Pt;
  frame: Frame;
  /** The point a + or ++ counts from, on the canvas. */
  base: Pt | null;
  /** The parse computes the same place from the coordinate's numbers: it may be dragged. */
  literal: boolean;
}

export interface Matched {
  item: Item;
  /** exact: read whole and confirmed by the run. shown: kept as it is, geometry from the run. */
  status: 'exact' | 'shown';
  why?: string;
  cap: CapStatement[];
  vertices: Vertex[];
  nodes: Array<{ spec: NodeSpec; cap: CapNode }>;
}

const near = (a: Pt, b: Pt, eps = 0.02): boolean => Math.abs(a[0] - b[0]) <= eps && Math.abs(a[1] - b[1]) <= eps;

function nodeSpecs(it: Extract<Item, { kind: 'statement' }>): NodeSpec[] {
  const out: NodeSpec[] = [];
  for (const op of it.ops) {
    if (op.kind === 'node') out.push(op.node);
    else if (op.kind === 'line' || op.kind === 'to') out.push(...op.nodes);
  }
  return out;
}

/**
 * `first` is the line of the job's file the picture begins on. The host knows it (it wrote the
 * file); the BEGIN record's line does not say it: a \begin{tikzpicture} without options makes
 * TikZ look at the next token, which may be on the next line.
 */
export function match(pic: Picture, job: Job, cap: Capture, first: number): Matched[] {
  const out: Matched[] = [];
  let k = 0;
  for (const { item } of flat(pic.items)) {
    if (item.kind === 'scope') continue;
    const a = first + job.lineOf.get(item)! - 1;
    const b = first + job.lastLineOf.get(item)! - 1;
    const mine: CapStatement[] = [];
    while (k < cap.statements.length && cap.statements[k]!.line >= a && cap.statements[k]!.line <= b) mine.push(cap.statements[k++]!);
    const m: Matched = { item, status: 'shown', cap: mine, vertices: [], nodes: [] };
    out.push(m);
    if (item.kind !== 'statement') {
      m.why = `not in the subset (${item.what})`;
      continue;
    }
    if (!item.whole) {
      m.why = 'an operation outside the subset';
      continue;
    }
    if (mine.length !== 1) {
      m.why = `${mine.length} paths where one was read`;
      continue;
    }
    const c = mine[0]!;
    const want = expected(item);
    const got = c.tokens.map((t) => t.token).join(' ');
    if (want.map((w) => w.token).join(' ') !== got) {
      m.why = `TikZ read "${got}", the parse expected "${want.map((w) => w.token).join(' ')}"`;
      continue;
    }
    const specs = nodeSpecs(item);
    const ownNodes = c.allNodes;
    if (specs.length !== ownNodes.length) {
      m.why = `${ownNodes.length} nodes where ${specs.length} were read`;
      continue;
    }
    specs.forEach((spec, i) => m.nodes.push({ spec, cap: ownNodes[i]! }));
    // each operation's point: where the path was when the dispatcher looked at the next token
    const after = (op: number): { canvas: Pt; frame: Frame; before: Pt } | null => {
      const j = want.findIndex((w) => w.op === op);
      if (j < 0 || j + 1 >= c.tokens.length) return null;
      return { canvas: c.tokens[j + 1]!.canvas, frame: c.tokens[j]!.frame, before: c.tokens[j]!.canvas };
    };
    const curve = c.path ? softPath(c.path) : [];
    let curveAt = 0;
    const vertex = (coord: Coord, at: { canvas: Pt; frame: Frame; before: Pt }, role: Vertex['role'] = 'point'): void => {
      const base = coord.rel ? at.before : null;
      const local = localOf(at.frame, coord);
      let literal = false;
      if (local) {
        const origin = base ? fromCanvas(at.frame, base) : ([0, 0] as Pt);
        literal = near(toCanvas(at.frame, [origin[0] + local[0], origin[1] + local[1]]), at.canvas);
      }
      m.vertices.push({ coord, role, canvas: at.canvas, frame: at.frame, base, literal });
    };
    item.ops.forEach((op, i) => {
      const at = after(i);
      if (!at) return;
      if (op.kind === 'coord') vertex(op.coord, at);
      else if (op.kind === 'line' && op.target !== 'cycle') vertex(op.target, at);
      else if (op.kind === 'shape' && op.target) vertex(op.target, at);
      else if (op.kind === 'to') vertex(op.target, at);
      else if (op.kind === 'curve') {
        // the controls are in the path itself: the next curveto's two supports
        while (curveAt < curve.length && curve[curveAt]![0] !== 'curvetosupporta') curveAt++;
        const s1 = curve[curveAt];
        const s2 = curve[curveAt + 1];
        curveAt += 3;
        if (s1 && s2) {
          const ctl = (coord: Coord, p: Pt): void => {
            const local = localOf(at.frame, coord);
            const literal = !!local && !coord.rel && near(toCanvas(at.frame, local), p);
            m.vertices.push({ coord, role: 'control', canvas: p, frame: at.frame, base: null, literal });
          };
          ctl(op.c1, [s1[1], s1[2]]);
          if (op.c2) ctl(op.c2, [s2[1], s2[2]]);
        }
        vertex(op.target, at);
      }
    });
    m.status = 'exact';
  }
  if (k !== cap.statements.length) throw new Error(`${cap.statements.length - k} paths of the run belong to no item (the next began on line ${cap.statements[k]!.line})`);
  return out;
}

export function describe(text: string, m: Matched): string {
  const src = (s: Span): string => text.slice(s.from, s.to).replace(/\s+/g, ' ');
  const head = src(m.item.span);
  const lines = [`${m.status === 'exact' ? 'EXACT' : 'SHOWN'}  ${head.length > 70 ? head.slice(0, 67) + '...' : head}`];
  if (m.why) lines.push(`       ${m.why}; ${m.cap.length} path(s), ${m.cap.reduce((n, c) => n + c.nodes.length + c.children.reduce((x, y) => x + y.nodes.length, 0), 0)} node(s) from the run`);
  for (const v of m.vertices)
    lines.push(`       ${v.role === 'control' ? 'control' : 'point  '} ${src(v.coord.span).padEnd(16)} -> (${v.canvas[0].toFixed(2)}, ${v.canvas[1].toFixed(2)}) pt  ${v.literal ? 'draggable' : `follows (${v.coord.form})`}`);
  for (const n of m.nodes) {
    const c = n.cap.anchors.center;
    lines.push(`       node ${(n.spec.name?.text ?? '(unnamed)').padEnd(10)} ${n.cap.shape}, centre (${c ? c[0].toFixed(2) : '?'}, ${c ? c[1].toFixed(2) : '?'}), text ${n.cap.text.wd.toFixed(1)}x${(n.cap.text.ht + n.cap.text.dp).toFixed(1)} pt`);
  }
  return lines.join('\n');
}
