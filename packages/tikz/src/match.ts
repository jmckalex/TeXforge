/**
 * Matching and the check (docs/22 §1.4, §1.5). The capture's records are tied to items by the
 * marks; a statement the parser read whole is then checked against the run: the tokens TikZ's
 * dispatcher acted on must be the ones the parse predicts, its node parts as many as the nodes it
 * made, and each coordinate written as plain numbers must land, by the frame the run reported,
 * where TeX put it. A statement that passes is editable; each coordinate that lands is draggable.
 * Everything else is shown: drawn by TeX, attributed to its item, never edited by hand.
 */
import type { CapNode, CapStatement, Capture, Frame, Pt } from './capture.ts';
import { softPath, toCanvas } from './capture.ts';
import { fromCanvas, localOf, near } from './geometry.ts';
import type { MarkedPicture } from './job.ts';
import { matrixCellNodes } from './matrix.ts';
import type { Coord, Item, NodeSpec, Picture, Scope, Statement } from './parse.ts';
import { flatItems, nodeSpecs, OPAQUE_PATH_COMMANDS } from './parse.ts';
import { AXIS_ENVIRONMENTS } from './pgfplots.ts';

/** Why an item is not editable, or a picture is a block. */
export type WhyCode =
  // items
  | 'foreach'
  | 'command'
  | 'environment'
  /** A pgfplots axis (docs/26): shown, and edited in the picture window's plot mode. */
  | 'axis'
  | 'group'
  | 'text'
  | 'unclosed'
  | 'definition'
  | 'operation'
  | 'opaque-command'
  | 'paths'
  | 'tokens'
  | 'nodes'
  /** A statement with an overlay specification that draws nothing on the slide typeset. */
  | 'slide'
  // pictures
  | 'unsupported'
  | 'incomplete'
  | 'not-a-picture'
  | 'marks'
  | 'inline'
  | 'library'
  | 'in-definition';

export interface Why {
  code: WhyCode;
  /** One line for the Inspector and the report. */
  text: string;
}

export interface Vertex {
  coord: Coord;
  /** A point of the path, a Bézier control, or a node's `at`. */
  role: 'point' | 'control' | 'at';
  /** The operation's index in its statement. */
  op: number;
  /** Where TeX put it, on the canvas. */
  canvas: Pt;
  /** The frame in force for it. */
  frame: Frame;
  /** The point a `+` or `++` counts from, on the canvas. */
  base: Pt | null;
  /** Its numbers give its place: it may be dragged. Otherwise it follows what it names. */
  draggable: boolean;
  /** For `at`: the node. */
  node?: NodeSpec;
  /** For a control: the end of the curve it belongs to (the start for the first, the end for the second), on the canvas. */
  toward?: Pt;
  /**
   * For a point of `plot coordinates`: its index in the list. Moving it `alone` must not rewrite the
   * relative point after the plot unless it is the plot's last point (that one counts from the last).
   */
  plot?: number;
}

export interface NodeMatch {
  spec: NodeSpec;
  cap: CapNode;
  /** The nodes its `label=` and `pin=` options made. */
  labels: CapNode[];
}

export interface ItemMatch {
  item: Statement | Item;
  /** editable: read whole and confirmed. shown: drawn, not edited by hand. inert: draws nothing (a definition). */
  status: 'editable' | 'shown' | 'inert';
  why: Why | null;
  /** The run's statements for it (top level), the soft paths and nodes made outside statements. */
  statements: CapStatement[];
  drawn: string[];
  nodes: CapNode[];
  vertices: Vertex[];
  nodeMatches: NodeMatch[];
}

export interface PictureMatch {
  /** editable: items are matched (each editable or shown); block: the picture as a whole. */
  mode: 'editable' | 'block';
  why: Why | null;
  /** Every item but scopes, in source order. */
  items: ItemMatch[];
  scopes: Scope[];
  /** What the run made outside every item (before the first mark, at the ends). */
  extra: { statements: CapStatement[]; drawn: string[]; nodes: CapNode[] };
  capture: Capture;
}

/** The tokens TikZ's dispatcher will act on for a statement read whole, each with its operation's index (-1: none). */
export function expectedTokens(st: Statement): Array<{ token: string; op: number }> {
  const out: Array<{ token: string; op: number }> = [];
  if (st.command !== 'path' && st.command !== 'node' && st.command !== 'coordinate' && st.command !== 'matrix') out.push({ token: '[', op: -1 });
  st.ops.forEach((op, i) => {
    switch (op.kind) {
      case 'options':
        out.push({ token: '[', op: i });
        break;
      case 'coord':
        out.push({ token: op.rel ? '+' : '(', op: i });
        break;
      case 'nodespec':
        out.push({ token: op.word === 'node' ? 'n' : 'c', op: i });
        break;
      case 'line':
        out.push({ token: op.via === '|-' ? '|' : '-', op: i });
        // nodes collected on the path come after it, a coordinate as a node of shape coordinate
        for (const _ of op.nodes) out.push({ token: 'n', op: i });
        break;
      case 'curve':
        out.push({ token: '.', op: i });
        for (const _ of op.nodes) out.push({ token: 'n', op: i });
        break;
      case 'shape':
        out.push({ token: op.shape[0]!, op: i });
        break;
      case 'to':
        out.push({ token: op.word[0]!, op: i });
        break;
      case 'plot':
        // `--plot` continues the path: the dispatcher acts on the `-`; what the plot reads it reads itself
        out.push({ token: op.joined ? '-' : 'p', op: i });
        break;
      case 'unknown':
        out.push({ token: '?', op: i });
        break;
    }
  });
  out.push({ token: ';', op: -1 });
  return out;
}

const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

function opaqueWhy(it: Extract<Item, { kind: 'opaque' }>): Why {
  switch (it.what) {
    case 'foreach':
      return { code: 'foreach', text: 'a \\foreach: what it draws is shown' };
    case 'environment':
      // a pgfplots axis: the window's plot mode edits it (docs/26 §5.4)
      if (AXIS_ENVIRONMENTS.has(it.name)) return { code: 'axis', text: `a pgfplots axis (${it.name}): edited in plot mode` };
      return { code: 'environment', text: `an environment (${it.name}) the parser does not read` };
    case 'definition':
      return { code: 'definition', text: `a definition (\\${it.name})` };
    case 'group':
      return { code: 'group', text: 'a group in braces' };
    case 'text':
      return { code: 'text', text: 'text that is not TikZ' };
    case 'unclosed':
      return { code: 'unclosed', text: `not closed before the picture ends${it.name ? ` (${it.name.length === 1 ? it.name : `\\${it.name}`})` : ''}` };
    default:
      return { code: 'command', text: `a command of the author's or a package's (\\${it.name})` };
  }
}

/** Why a statement of one of OPAQUE_PATH_COMMANDS is shown, in words. */
function commandWhy(cmd: string): string {
  if (cmd === 'matrix') return 'a \\matrix: TikZ lays out its cells';
  if (cmd === 'pic') return 'a \\pic: drawn by its definition, which the editor does not read';
  return `a \\${cmd} statement, which the editor does not read`;
}

/** Why a statement with an operation outside the parser's subset is shown, in words. */
function operationWhy(what: string): string {
  switch (what) {
    case 'node':
    case 'coordinate':
      return `a ${what} the editor cannot read whole`;
    case 'plot':
      return 'a plot: TeX computes its points, so they have no handles';
    case 'plot file':
      return 'a plot from a file (plot file): its points are in the file';
    case 'plot function':
      return 'a plot by gnuplot (plot function): its points are computed outside TeX';
    case 'sin':
    case 'cos':
      return 'a sine or cosine curve (sin, cos): TeX computes its shape, so it has no handles';
    case 'parabola':
      return 'a parabola: TeX computes its shape, so it has no handles';
    case 'let':
      return 'a let operation: its points are computed';
    case 'child':
      return 'a tree (child): TikZ places its nodes';
    case 'foreach':
      return 'a \\foreach on the path: what it draws is shown';
    case 'decorate':
      return 'a decorate operation: its path is made by the decoration';
    case 'pic':
      return 'a pic on the path: drawn by its definition';
    default:
      return what.startsWith('\\') ? `a macro on the path (${what}): the editor cannot see what it does` : `an operation the editor does not read (${what})`;
  }
}

/** Match a picture's capture to its parse, and check each statement. */
export function matchPicture(pic: Picture, marked: MarkedPicture, cap: Capture): PictureMatch {
  const flat = flatItems(pic.items);
  const scopes = flat.map((x) => x.item).filter((it): it is Scope => it.kind === 'scope');
  const out: PictureMatch = { mode: 'editable', why: null, items: [], scopes, extra: { statements: [], drawn: [], nodes: [] }, capture: cap };
  const per = new Map<Item, ItemMatch>();
  for (const { item } of flat) {
    if (item.kind === 'scope') continue;
    const m: ItemMatch = { item, status: 'shown', why: null, statements: [], drawn: [], nodes: [], vertices: [], nodeMatches: [] };
    per.set(item, m);
    out.items.push(m);
  }
  if (!pic.begin) return block(out, { code: 'not-a-picture', text: 'the text is not a tikzpicture environment' });
  if (cap.unsupported.length > 0) return block(out, { code: 'unsupported', text: `the capture macros do not support this pgf (${cap.pgf || '?'}): ${cap.unsupported.slice(0, 3).join('; ')}` });
  if (cap.truncated || cap.close !== 'page' || cap.version !== 1) return block(out, { code: 'incomplete', text: cap.truncated ? 'the capture was cut short' : cap.version !== 1 ? `a capture of format ${cap.version || '?'}` : 'the run did not finish the picture' });
  for (const seg of cap.segments) {
    const target = seg.mark === null ? undefined : marked.marks[seg.mark];
    const m = target?.kind === 'item' ? per.get(target.item) : undefined;
    const into = m ?? out.extra;
    into.statements.push(...seg.statements);
    into.drawn.push(...seg.drawn);
    into.nodes.push(...seg.nodes);
  }
  for (const m of out.items) check(m, pic.text, cap.slide?.slide);
  return out;
}

function block(out: PictureMatch, why: Why): PictureMatch {
  out.mode = 'block';
  out.why = why;
  for (const m of out.items) {
    m.status = 'shown';
    m.why = why;
  }
  return out;
}

function check(m: ItemMatch, text: string, slide: number | undefined): void {
  const item = m.item;
  const drew = m.statements.length > 0 || m.drawn.length > 0 || m.nodes.length > 0;
  if (item.kind === 'opaque') {
    m.why = opaqueWhy(item);
    m.status = item.what === 'definition' && !drew ? 'inert' : 'shown';
    return;
  }
  if (item.kind !== 'statement') return;
  if (!item.whole) {
    const unknown = item.ops.find((o) => o.kind === 'unknown');
    const what = unknown && unknown.kind === 'unknown' ? unknown.what : item.command;
    m.why = OPAQUE_PATH_COMMANDS.has(item.command) ? { code: 'opaque-command', text: commandWhy(item.command) } : { code: 'operation', text: operationWhy(what) };
    return;
  }
  if (item.overlay && !drew) {
    // beamer typesets it on other slides only (TikZ's \alt<…>)
    m.why = { code: 'slide', text: `not on ${slide ? `slide ${slide}` : 'this slide'} (${text.slice(item.overlay.from, item.overlay.to)})` };
    return;
  }
  if (m.statements.length !== 1) {
    m.why = { code: 'paths', text: `${plural(m.statements.length, 'path')} where one was read` };
    return;
  }
  const c = m.statements[0]!;
  const want = expectedTokens(item);
  const got = c.tokens.map((t) => t.token).join(' ');
  const wanted = want.map((w) => w.token).join(' ');
  if (got !== wanted) {
    m.why = { code: 'tokens', text: `TikZ read "${got.slice(0, 80)}", the parse expected "${wanted.slice(0, 80)}"` };
    return;
  }
  const specs = nodeSpecs(item);
  // a node's `label=` and `pin=` options make a node each, right after it
  const extra = specs.map((spec) => [...(spec.options?.list ?? []), ...(spec.options2?.list ?? [])].filter((o) => o.key === 'label' || o.key === 'pin').length);
  // a matrix's cells make their nodes before the matrix node (matrix.ts counts them)
  const cells = item.command === 'matrix' ? matrixCellNodes(text, item) : 0;
  if (cells === null) {
    m.why = { code: 'opaque-command', text: `${commandWhy('matrix')}, and its cells' nodes cannot be counted from its text` };
    return;
  }
  const parts = cells + specs.length + extra.reduce((a, b) => a + b, 0);
  if (parts !== c.allNodes.length) {
    m.why = { code: 'nodes', text: `${plural(c.allNodes.length, 'node')} where ${parts} ${parts === 1 ? 'was' : 'were'} read` };
    return;
  }
  let k = cells;
  specs.forEach((spec, i) => {
    m.nodeMatches.push({ spec, cap: c.allNodes[k]!, labels: c.allNodes.slice(k + 1, k + 1 + extra[i]!) });
    k += 1 + extra[i]!;
  });
  m.status = 'editable';
  vertices(m, item, c, want);
}

/** The points of a confirmed statement: where TeX put each, and whether its numbers say so. */
function vertices(m: ItemMatch, st: Statement, c: CapStatement, want: Array<{ token: string; op: number }>): void {
  const first = (op: number): number => want.findIndex((w) => w.op === op);
  // an operation's point: where the path was when the dispatcher looked at the next token
  const after = (op: number): { canvas: Pt; frame: Frame; before: Pt } | null => {
    const j = first(op);
    if (j < 0 || j + 1 >= c.tokens.length) return null;
    return { canvas: c.tokens[j + 1]!.canvas, frame: c.tokens[j]!.frame, before: c.tokens[j]!.canvas };
  };
  const lands = (frame: Frame, coord: Coord, base: Pt | null, at: Pt): boolean => {
    const local = localOf(frame, coord);
    if (!local) return false;
    const origin = base ? fromCanvas(frame, base) : ([0, 0] as Pt);
    if (!origin) return false;
    return near(toCanvas(frame, [origin[0] + local[0], origin[1] + local[1]]), at);
  };
  const point = (op: number, coord: Coord, at: { canvas: Pt; frame: Frame; before: Pt }): void => {
    const base = coord.rel ? at.before : null;
    m.vertices.push({ coord, role: 'point', op, canvas: at.canvas, frame: at.frame, base, draggable: lands(at.frame, coord, base, at.canvas) });
  };
  const curve = c.path ? softPath(c.path) : [];
  let curveAt = 0;
  const specs = nodeSpecs(st);
  st.ops.forEach((op, i) => {
    if (op.kind === 'nodespec') {
      // a node's `at`: its placing anchor is where the coordinate says
      const k = specs.indexOf(op);
      const cap = m.nodeMatches[k]?.cap;
      const j = first(i);
      if (op.at && cap && j >= 0) {
        const frame = c.tokens[j]!.frame;
        const base = op.at.rel ? c.tokens[j]!.canvas : null;
        const placed = cap.anchors[cap.anchor] ?? null;
        m.vertices.push({ coord: op.at, role: 'at', op: i, canvas: placed ?? cap.anchors.center ?? [NaN, NaN], frame, base, draggable: !!placed && lands(frame, op.at, base, placed), node: op });
      }
      return;
    }
    const at = after(i);
    if (!at) return;
    if (op.kind === 'coord') point(i, op, at);
    else if (op.kind === 'line' && op.target !== 'cycle') point(i, op.target, at);
    else if (op.kind === 'shape' && op.target) point(i, op.target, at);
    else if (op.kind === 'to') point(i, op.target, at);
    else if (op.kind === 'plot' && op.points) {
      // each point of `plot coordinates` where its numbers say, through the plot's frame; draggable when the
      // path (or a mark drawn centred on it) goes through it there (a closed smooth plot starts elsewhere)
      const frame = c.tokens[first(i)]!.frame;
      const ends = curve.map((p, k) => ({ p: [p[1], p[2]] as Pt, k, end: p[0] !== 'curvetosupporta' && p[0] !== 'curvetosupportb' && p[0] !== 'rectsize' }));
      let last = -1;
      op.points.forEach((coord, n) => {
        const local = coord.rel ? null : localOf(frame, coord);
        if (!local) return;
        const want = toCanvas(frame, local);
        const hit = ends.find((e) => e.end && e.k >= curveAt && near(e.p, want));
        if (hit) last = Math.max(last, hit.k);
        const mark = !hit && c.drawn.some((d) => centred(d, want));
        m.vertices.push({ coord, role: 'point', op: i, canvas: want, frame, base: null, draggable: !!hit || mark, plot: n });
      });
      if (last >= 0) curveAt = last + 1;
    } else if (op.kind === 'curve') {
      // the controls are in the path itself: the next curveto's two supports
      while (curveAt < curve.length && curve[curveAt]![0] !== 'curvetosupporta') curveAt++;
      const s0 = curve[curveAt - 1];
      const s1 = curve[curveAt];
      const s2 = curve[curveAt + 1];
      const s3 = curve[curveAt + 2];
      curveAt += 3;
      if (s1 && s2) {
        const ctl = (coord: Coord, p: Pt, toward: Pt | undefined): void => {
          m.vertices.push({ coord, role: 'control', op: i, canvas: p, frame: at.frame, base: null, draggable: !coord.rel && lands(at.frame, coord, null, p), ...(toward ? { toward } : {}) });
        };
        ctl(op.c1, [s1[1], s1[2]], s0 ? [s0[1], s0[2]] : undefined);
        if (op.c2) ctl(op.c2, [s2[1], s2[2]], s3 ? [s3[1], s3[2]] : undefined);
      }
      point(i, op.target, at);
    }
  });
}

/** Whether a soft path's extent is centred on a point (a plot mark drawn there). */
function centred(path: string, p: Pt): boolean {
  const pts = softPath(path);
  if (pts.length === 0) return false;
  const xs = pts.map((q) => q[1]);
  const ys = pts.map((q) => q[2]);
  return near([(Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2], p);
}
