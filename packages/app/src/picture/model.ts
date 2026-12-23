/**
 * The picture window's model (docs/22 §6.1), pure: no DOM. What the three views show of the
 * picture (the structure list's rows, the outlines drawn over the canvas, the item at a place of
 * the source), and how the window takes a change the main window made to the paper's text of the
 * picture while it has edits of its own (docs/22 §2.5).
 *
 * The working copy is the source pane's text; its *base* is the paper's text of the picture as
 * the session last reported it, and its unapplied edits are a change set from the base to it.
 */

import { ChangeSet } from '@codemirror/state';
import { AXIS_ENVIRONMENTS, axisEdges, flatItems, markPicture, matchAxes, matchPicture, nodeSpecs, OPAQUE_PATH_COMMANDS, parsePicture, placementOf, readCapture, softPath } from '@texforge/tikz';
import type { Affine6, AxisMatch, CapNode, CapStatement, Coord, Item, ItemMatch, MarkedPicture, NodeSpec, Picture, PictureMatch, Statement } from '@texforge/tikz';

// ---------------------------------------------------------------- the paper changed (§2.5)

/** The main window changed the paper's text of the picture: what the window does. */
export type PaperChange =
  /** The paper's text is the base still (the link sent again, on a new port): nothing to do. */
  | { kind: 'unchanged' }
  /** It is the window's own text now (an Apply, or the same edit made there): the base moves, nothing else. */
  | { kind: 'same' }
  /** No unapplied edits: the window takes the paper's text. */
  | { kind: 'follow'; text: string }
  /** Unapplied edits the change does not touch: both kept. `changes` turns the window's text into the merged one; `pending` is the merged text's edits against the new base. */
  | { kind: 'merged'; changes: ChangeSet; pending: ChangeSet }
  /** They overlap: the user decides. */
  | { kind: 'conflict' };

/** The one change from `a` to `b`: their common start and end kept. */
export function diffChanges(a: string, b: string): ChangeSet {
  const n = Math.min(a.length, b.length);
  let p = 0;
  while (p < n && a.charCodeAt(p) === b.charCodeAt(p)) p++;
  let s = 0;
  while (s < n - p && a.charCodeAt(a.length - 1 - s) === b.charCodeAt(b.length - 1 - s)) s++;
  if (p === a.length && p === b.length) return ChangeSet.empty(a.length);
  return ChangeSet.of([{ from: p, to: a.length - s, insert: b.slice(p, b.length - s) }], a.length);
}

function ranges(c: ChangeSet): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  c.iterChangedRanges((fromA, toA) => out.push([fromA, toA]));
  return out;
}

/** Whether two change sets of one document touch the same text (meeting at a point counts). */
export function overlaps(a: ChangeSet, b: ChangeSet): boolean {
  const rb = ranges(b);
  return ranges(a).some(([f, t]) => rb.some(([g, u]) => f <= u && g <= t));
}

/**
 * The paper's text of the picture is now `paper`; the window's base was `base`, its text is
 * `mine`, and `pending` its edits from base to mine.
 */
export function paperChanged(base: string, mine: string, pending: ChangeSet, paper: string): PaperChange {
  if (paper === mine) return { kind: 'same' };
  if (paper === base) return { kind: 'unchanged' };
  if (pending.empty || base === mine) return { kind: 'follow', text: paper };
  if (pending.length !== base.length) return { kind: 'conflict' };
  const theirs = diffChanges(base, paper);
  if (overlaps(theirs, pending)) return { kind: 'conflict' };
  return { kind: 'merged', changes: theirs.map(pending), pending: pending.map(theirs) };
}

/** Text from the session (the file's own line ends) as the editor holds it. */
export const normalise = (s: string): string => s.replace(/\r\n?/g, '\n');

// ---------------------------------------------------------------- a typeset picture

/** A capture read against the text it was made for. */
export interface Typeset {
  text: string;
  pic: Picture;
  match: PictureMatch;
  /** The picture's page's media box (PDF points). */
  box: [number, number, number, number];
  /** Its pgfplots axes matched to the run (docs/26 §5.4; packages/tikz `matchAxes`): for plot mode. */
  axes: AxisMatch[];
  /** The data files' texts it was typeset with (data-files.ts `dataField`'s value), when there are any. */
  data?: unknown;
  /** Its marked parse and capture: its axes matched again when a data file is read. */
  marked?: MarkedPicture;
  capture?: Uint8Array;
}

/** A data file's text by the name the picture writes (null: not read), and why one is not. */
export interface TypesetFiles {
  text(name: string): string | null;
  why(name: string): string | null;
}

/** The axes of a typeset picture matched with data files' texts (docs/26 P5): a file's rows are its points, or the reason it is not read. */
export function axesWith(pic: Picture, marked: MarkedPicture, capture: Uint8Array, files?: TypesetFiles): AxisMatch[] {
  const axes = matchAxes(pic, marked, capture, files ? (n) => files.text(n) : undefined);
  if (files)
    for (const a of axes)
      for (const pm of a.plots) {
        const src = pm.plot.source;
        const file = src.kind === 'table' ? src.file : null;
        const why = file && !pm.data ? files.why(file) : null;
        if (why) pm.why = `${file}: ${why}`;
      }
  return axes;
}

/** A capture with its text: parsed, marked and matched as the session did (its axes too, from the capture's bytes). */
export function typesetOf(text: string, capture: Uint8Array, box: [number, number, number, number], files?: TypesetFiles, data?: unknown): Typeset {
  const pic = parsePicture(text);
  const marked = markPicture(pic);
  const match = matchPicture(pic, marked, readCapture(capture));
  return { text, pic, match, box, axes: axesWith(pic, marked, capture, files), marked, capture, ...(data !== undefined ? { data } : {}) };
}

/** The items of a picture in source order, scopes too, with their depth. */
export function itemsOf(pic: Picture): Array<{ item: Item; depth: number }> {
  return flatItems(pic.items).map((x) => ({ item: x.item, depth: x.scopes.length }));
}

/**
 * The typeset picture's match for each item of `pic` (the source pane's text), when the two texts
 * have the same items in the same order (what typing inside an item leaves); else none until the
 * text is typeset.
 */
export function matchesFor(pic: Picture, t: Typeset | null): Map<Item, ItemMatch> {
  const out = new Map<Item, ItemMatch>();
  if (!t) return out;
  const now = itemsOf(pic);
  const then = itemsOf(t.pic);
  if (now.length !== then.length || now.some((x, i) => x.item.kind !== then[i]!.item.kind || x.depth !== then[i]!.depth)) return out;
  const byItem = new Map(t.match.items.map((m) => [m.item as Item, m]));
  now.forEach((x, i) => {
    const m = byItem.get(then[i]!.item);
    if (m) out.set(x.item, m);
  });
  return out;
}

export interface Row {
  /** Its place in `itemsOf`. */
  index: number;
  item: Item;
  depth: number;
  /** What it is, in words: "Node A ($A$)", "Edge A → B", "Curve (0,0) → (3,0)". */
  label: string;
  /** A word or two more, shown dimmed: how a node is placed, a scope's options. */
  detail: string;
  icon: Icon;
  status: 'editable' | 'shown' | 'inert' | 'scope' | 'unknown';
  /** Why it is not editable (one line), or what the status means. */
  why: string;
}

const STATUS_WORDS: Record<Row['status'], string> = {
  editable: 'Editable: read whole, and TeX agrees with the reading',
  shown: 'Shown',
  inert: 'Draws nothing',
  scope: 'A scope: its items are below it',
  unknown: 'Not typeset yet',
};

/** The structure list's rows. */
export function structureRows(pic: Picture, t: Typeset | null): Row[] {
  const matches = matchesFor(pic, t);
  const block = t?.match.mode === 'block' ? t.match.why : null;
  return itemsOf(pic).map(({ item, depth }, index) => {
    const m = matches.get(item);
    const status: Row['status'] = item.kind === 'scope' ? 'scope' : m ? m.status : 'unknown';
    const why = block ? `The whole picture is one block: ${block.text}` : m?.why ? `${STATUS_WORDS[status]}: ${m.why.text}` : STATUS_WORDS[status];
    const d = describeItem(pic.text, item);
    return { index, item, depth, label: d.label, detail: d.detail, icon: d.icon, status, why };
  });
}

/** The structure list's icons (main.ts draws them). */
export type Icon =
  | 'node'
  | 'coordinate'
  | 'edge'
  | 'line'
  | 'path'
  | 'closed'
  | 'curve'
  | 'rectangle'
  | 'circle'
  | 'ellipse'
  | 'arc'
  | 'grid'
  | 'fill'
  | 'plot'
  | 'loop'
  | 'scope'
  | 'layer'
  | 'command'
  | 'environment'
  | 'definition'
  | 'matrix'
  | 'text';

const squash = (s: string, max: number): string => {
  const t = s.replace(/%[^\n]*/g, ' ').replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
};

/** What an item is, in words, with its icon. */
export function describeItem(text: string, item: Item): { label: string; detail: string; icon: Icon } {
  const src = (sp: { from: number; to: number }, max = 18): string => squash(text.slice(sp.from, sp.to), max);
  switch (item.kind) {
    case 'scope': {
      const opts = item.options ? squash(text.slice(item.options.span.from + 1, item.options.span.to - 1), 40) : '';
      if (item.env === 'pgfonlayer') return { label: `Layer ${item.arg ? src({ from: item.arg.from + 1, to: item.arg.to - 1 }, 24) : ''}`.trim(), detail: opts, icon: 'layer' };
      return { label: 'Scope', detail: opts, icon: 'scope' };
    }
    case 'opaque': {
      const head = squash(text.slice(item.span.from, item.span.to), 28);
      switch (item.what) {
        case 'foreach': {
          const v = /^\\foreach\s*(\\[A-Za-z]+(?:\s*\/\s*\\[A-Za-z]+)*)/.exec(text.slice(item.span.from, item.span.to));
          return { label: `Loop \\foreach${v ? ` ${v[1]!.replace(/\s+/g, '')}` : ''}`, detail: '', icon: 'loop' };
        }
        case 'environment':
          // a pgfplots axis (docs/26): plot mode edits it
          if (AXIS_ENVIRONMENTS.has(item.name)) return { label: item.name === 'axis' ? 'Axis' : `Axis (${item.name})`, detail: axisDetail(text, item.span), icon: 'plot' };
          return { label: `Environment ${item.name}`, detail: '', icon: 'environment' };
        case 'definition':
          return { label: `Definition \\${item.name}`, detail: '', icon: 'definition' };
        case 'command':
          return { label: `Command ${head}`, detail: '', icon: 'command' };
        case 'group':
          return { label: `Group ${head}`, detail: '', icon: 'command' };
        case 'text':
          return { label: `Text ${head}`, detail: '', icon: 'text' };
        case 'unclosed':
          return { label: `Not closed: ${head}`, detail: '', icon: 'text' };
      }
      return { label: head, detail: '', icon: 'text' };
    }
    case 'statement':
      return describeStatement(text, item, src);
  }
}

/** An axis's plots, counted from its text, for its row's detail: "3 plots". */
function axisDetail(text: string, span: { from: number; to: number }): string {
  const n = (text.slice(span.from, span.to).match(/\\addplot(?![A-Za-z@])/g) ?? []).length;
  return n === 1 ? '1 plot' : `${n} plots`;
}

/** A node's name and text, for a label: "A ($A$)". */
function nodeWords(text: string, n: NodeSpec): string {
  const name = n.name?.text ?? '';
  const t = n.text ? squash(text.slice(n.text.inner.from, n.text.inner.to), 20) : '';
  return [name, t ? `(${t})` : ''].filter(Boolean).join(' ');
}

const endName = (c: Coord | 'cycle' | undefined): string | null => (c && c !== 'cycle' && (c.form === 'node' || c.form === 'anchor') ? (c.node ?? null) : null);

function describeStatement(text: string, st: Statement, src: (sp: { from: number; to: number }, max?: number) => string): { label: string; detail: string; icon: Icon } {
  const spec = st.ops[0]?.kind === 'nodespec' && st.ops[0].wordSpan === null ? st.ops[0] : null;
  if (st.command === 'node' && spec) {
    const words = nodeWords(text, spec);
    const placed = placementOf(text, spec);
    const detail = placed ? `${placed.key} of ${placed.of}` : spec.at ? `at (${src(spec.at.inner)})` : '';
    return { label: `Node${words ? ` ${words}` : ''}`, detail, icon: 'node' };
  }
  if (st.command === 'coordinate') return { label: `Coordinate${spec?.name ? ` ${spec.name.text}` : ''}`, detail: spec?.at ? `at (${src(spec.at.inner)})` : '', icon: 'coordinate' };
  if (st.command === 'matrix') {
    const name = /^\\matrix\s*(?:\[[^\]]*\]\s*)?\(([^)]*)\)/.exec(text.slice(st.span.from, st.span.to));
    return { label: `Matrix${name ? ` ${name[1]!.trim()}` : ''}`, detail: '', icon: 'matrix' };
  }
  const filled = st.command === 'fill' || st.command === 'filldraw' || st.command === 'shade' || st.command === 'shadedraw';
  // a plot (stage 8a: an operation of its own): its expression or its points
  const plotOp = st.ops.find((o) => o.kind === 'plot');
  if (plotOp && plotOp.kind === 'plot') {
    if (plotOp.source === 'coordinates') return { label: `Plot of ${plotOp.points?.length ?? 0} points`, detail: '', icon: 'plot' };
    const e = plotOp.expr ? squash(text.slice(plotOp.expr.inner.from, plotOp.expr.inner.to), 24) : '';
    return { label: `Plot${e ? ` (${e})` : ''}`, detail: '', icon: 'plot' };
  }
  const unknown = st.ops.find((o) => o.kind === 'unknown');
  if (unknown && unknown.kind === 'unknown') {
    const w = unknown.what;
    if (w === 'plot' || w === 'plot file' || w === 'plot function') return { label: w === 'plot' ? 'Plot' : `Plot (${w.slice(5)})`, detail: '', icon: 'plot' };
    if (w === 'sin' || w === 'cos') return { label: 'Sine curve', detail: '', icon: 'plot' };
    if (w === 'child') return { label: 'Tree', detail: '', icon: 'command' };
    if (w === 'foreach') return { label: 'Path with \\foreach', detail: '', icon: 'loop' };
    if (OPAQUE_PATH_COMMANDS.has(st.command)) return { label: `\\${st.command}`, detail: '', icon: 'command' };
    return { label: filled ? 'Filled path' : 'Path', detail: w, icon: filled ? 'fill' : 'path' };
  }
  const coords = st.ops.filter((o): o is Coord => o.kind === 'coord');
  const first = coords[0];
  const last = [...st.ops].reverse().find((o) => o.kind === 'line' || o.kind === 'curve' || o.kind === 'to' || o.kind === 'coord');
  const lastTarget = last ? (last.kind === 'coord' ? last : last.target) : undefined;
  const labelled = nodeSpecs(st).some((n) => n.word === 'node' && n.wordSpan !== null);
  // an edge: from a node to a node (`--`, `to`, a curve), or an `edge` operation
  const edges = st.ops.filter((o): o is Extract<typeof o, { kind: 'to' }> => o.kind === 'to' && o.word === 'edge');
  const a = endName(first);
  if (a && edges.length > 0) {
    const tos = edges.map((e) => endName(e.target) ?? src(e.target.inner)).join(', ');
    return { label: `Edge ${a} → ${tos}`, detail: labelled ? 'with a label' : '', icon: 'edge' };
  }
  const b = endName(lastTarget);
  if (a && b && st.ops.some((o) => o.kind === 'line' || o.kind === 'curve' || o.kind === 'to')) {
    const bent = st.ops.find((o) => o.kind === 'to' && o.options);
    const how = st.ops.some((o) => o.kind === 'curve') ? 'curved' : bent && bent.kind === 'to' && bent.options ? squash(text.slice(bent.options.span.from + 1, bent.options.span.to - 1), 16) : '';
    return { label: `Edge ${a} → ${b}`, detail: [how, labelled ? 'with a label' : ''].filter(Boolean).join(', '), icon: 'edge' };
  }
  const shape = st.ops.find((o) => o.kind === 'shape');
  const pre = filled ? 'Filled ' : '';
  const cap = (w: string): string => (filled ? w : w[0]!.toUpperCase() + w.slice(1));
  const at = first ? src(first.inner) : '';
  if (shape && shape.kind === 'shape') {
    const icon: Icon = filled ? 'fill' : shape.shape;
    if (shape.shape === 'rectangle' || shape.shape === 'grid') return { label: `${pre}${cap(shape.shape)} (${at}) to (${shape.target ? src(shape.target.inner) : '?'})`, detail: '', icon };
    if (shape.shape === 'arc') return { label: `${pre}${cap('arc')} from (${at})`, detail: '', icon };
    return { label: `${pre}${cap(shape.shape)} at (${at})`, detail: '', icon };
  }
  const end = lastTarget && lastTarget !== 'cycle' && lastTarget !== first ? src(lastTarget.inner) : '';
  if (st.ops.some((o) => o.kind === 'curve')) return { label: `${pre}${cap('curve')} (${at}) → (${end})`, detail: labelled ? 'with a label' : '', icon: filled ? 'fill' : 'curve' };
  const points = st.ops.filter((o) => o.kind === 'coord' || o.kind === 'line' || o.kind === 'to').length;
  const closed = st.ops.some((o) => o.kind === 'line' && o.target === 'cycle');
  if (closed) return { label: `${pre}${cap('closed path')}, ${points - 1} points`, detail: '', icon: filled ? 'fill' : 'closed' };
  if (points === 2 && end) return { label: `${pre}${cap('line')} (${at}) → (${end})`, detail: labelled ? 'with a label' : '', icon: filled ? 'fill' : 'line' };
  if (points <= 1) return { label: st.command === 'path' ? 'Path' : `\\${st.command}${at ? ` (${at})` : ''}`, detail: labelled ? 'with a node' : '', icon: filled ? 'fill' : 'path' };
  return { label: `${pre}${cap('path')}, ${points} points`, detail: labelled ? 'with a label' : '', icon: filled ? 'fill' : 'path' };
}

/** An item's text on one line: a scope's first line, anything else whole, cut at `max`. */
export function labelOf(text: string, item: Item, max = 64): string {
  let s = text.slice(item.span.from, item.kind === 'scope' ? (item.options?.span.to ?? item.begin.to) : item.span.to);
  s = s.replace(/%[^\n]*/g, ' ').replace(/\s+/g, ' ').trim();
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

/** The innermost item at an offset of the text (a scope only on its own lines, outside its items). */
export function itemAt(pic: Picture, offset: number): number | null {
  let best: number | null = null;
  itemsOf(pic).forEach(({ item }, i) => {
    if (item.span.from <= offset && offset <= item.span.to) best = i;
  });
  return best;
}

// ---------------------------------------------------------------- outlines

/** A soft path as SVG path data, in canvas points (y upwards). */
export function pathData(soft: string): string {
  return pathDataOf(softPath(soft));
}

/** Soft path points (pgf's kinds) as SVG path data. */
export function pathDataOf(pts: ReadonlyArray<[string, number, number]>): string {
  const f = (n: number): string => String(Math.round(n * 100) / 100);
  let d = '';
  for (let i = 0; i < pts.length; i++) {
    const [kind, x, y] = pts[i]!;
    switch (kind) {
      case 'moveto':
        d += `M${f(x)} ${f(y)}`;
        break;
      case 'lineto':
        d += `L${f(x)} ${f(y)}`;
        break;
      case 'curvetosupporta': {
        const b = pts[i + 1];
        const c = pts[i + 2];
        if (b && c) d += `C${f(x)} ${f(y)} ${f(b[1])} ${f(b[2])} ${f(c[1])} ${f(c[2])}`;
        i += 2;
        break;
      }
      case 'closepath':
        d += 'Z';
        break;
      case 'rectcorner': {
        const s = pts[i + 1];
        if (s && s[0] === 'rectsize') {
          d += `M${f(x)} ${f(y)}h${f(s[1])}v${f(s[2])}h${f(-s[1])}Z`;
          i++;
        }
        break;
      }
      default:
        break;
    }
  }
  return d;
}

export type Box = [number, number, number, number];

/** A node's box on the canvas, from its compass anchors. */
export function nodeBox(n: Pick<CapNode, 'anchors'>): Box | null {
  const pts = ['north', 'south', 'east', 'west', 'north east', 'north west', 'south east', 'south west'].map((a) => n.anchors[a]).filter((p) => p !== undefined);
  if (pts.length === 0) return null;
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

export interface Outline {
  /** Path data of what the item drew (what the driver was given), or its path as built. */
  paths: string[];
  /** Its nodes' boxes. */
  boxes: Box[];
}

/** What an item drew, for its outline and its hit area (canvas points). */
/**
 * A `\matrix`'s own node in its match; null for another item. The run makes the cells' nodes and
 * paths first, each in its cell's own coordinates (pgf places them after), so of a matrix only its
 * own node is on the canvas: its outline, box and guides are that node's.
 */
export function matrixNodeOf(m: ItemMatch): CapNode | null {
  // (a match made up of statements alone, as a repeat's copy is, has no item)
  const it = m.item as ItemMatch['item'] | undefined;
  if (it?.kind !== 'statement' || it.command !== 'matrix') return null;
  return m.nodeMatches[0]?.cap ?? m.statements[0]?.allNodes.at(-1) ?? null;
}

export function outlineOf(m: ItemMatch): Outline {
  const paths: string[] = [];
  const boxes: Box[] = [];
  const node = (n: CapNode): void => {
    const b = nodeBox(n);
    if (b) boxes.push(b);
  };
  const mx = matrixNodeOf(m);
  if (mx) {
    node(mx);
    return { paths, boxes };
  }
  // The path as built is on the canvas. What is handed to the driver may not be: an arrow tip is
  // drawn in a frame of its own (pgf's low-level transformation, not captured), so of those only
  // the first, the path itself, is taken, and only when the path as built is not there.
  const statement = (s: CapStatement): void => {
    const d = pathData(s.path ?? s.drawn[0] ?? '');
    if (d) paths.push(d);
    for (const n of s.nodes) node(n);
    for (const c of s.children) statement(c);
  };
  for (const s of m.statements) statement(s);
  if (paths.length === 0 && m.drawn[0]) {
    const p = pathData(m.drawn[0]);
    if (p) paths.push(p);
  }
  for (const n of m.nodes) node(n);
  return { paths, boxes };
}

/**
 * Where a pgfplots axis item's outline goes (docs/26). pgfplots draws an axis in a picture of its
 * own and places it on the picture's canvas (`AxisCapture.place`, the room its labels take): what
 * was captured of it (`inner`) is put there by `place`, `current axis` too (made on the picture's
 * canvas, but with the anchors it had in the axis's picture); the node pgfplots puts the axis's
 * picture in, and what was drawn on the picture's canvas (`outer`), are already there. A matrix
 * in the axis (a legend) has its cells' contents captured where each cell was built, before pgf
 * moved it: its cells' boxes are taken as the capture placed them (the G and C records), and what
 * was drawn in them is left out. A groupplot's panels are placed each its own way, so their inner
 * outline is left out (`drop`) and only the frames are drawn. `frames`: each 2d panel's frame on
 * the canvas (a click inside one is on the axis). Null for an item that is not an axis the run
 * reported.
 */
export function axisShape(t: Typeset, m: ItemMatch): { place: Affine6 | null; drop: boolean; frames: Box[]; inner: Outline; outer: Outline } | null {
  const runs = t.axes.filter((a) => a.item === m.item && a.cap);
  if (runs.length === 0) return null;
  const places = runs.map((a) => a.cap!.place);
  const first = places[0]!;
  const same = places.every((p) => p.every((v, k) => Math.abs(v - first[k]!) < 1e-6));
  const identity = first.every((v, k) => Math.abs(v - [1, 0, 0, 1, 0, 0][k]!) < 1e-6);
  const frames: Box[] = [];
  for (const a of runs) {
    const e = axisEdges(a.cap!);
    if (!e) continue;
    const xs = e.box.map((p) => p[0]);
    const ys = e.box.map((p) => p[1]);
    frames.push([Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]);
  }
  const inner: Outline = { paths: [], boxes: [] };
  const outer: Outline = { paths: [], boxes: [] };
  const box = (b: Box | null, placed: boolean): void => void (b && (placed ? inner : outer).boxes.push(b));
  // (`current axis` is pgfplots@low@level@shape@INNER, on the axis's picture)
  const canvas = (n: CapNode): boolean => n.shape === 'pgfplots@low@level@shape' || n.shape === 'pgfplots@low@level@shape@deprecated';
  const grids = t.match.capture.grids;
  const statement = (s: CapStatement): void => {
    const d = pathData(s.path ?? s.drawn[0] ?? '');
    if (d) (s.depth > 1 ? inner : outer).paths.push(d);
    let cells = false;
    for (const n of s.nodes) {
      box(nodeBox(n), !canvas(n));
      const g = grids.find((g) => g.name === n.name && g.nested === n.nested);
      if (!g) continue;
      cells = true;
      for (const c of g.cells) box(nodeBox(c), true);
    }
    if (!cells) for (const c of s.children) statement(c);
  };
  for (const s of m.statements) statement(s);
  for (const n of m.nodes) box(nodeBox(n), !canvas(n));
  return { place: same && !identity ? first : null, drop: !same, frames, inner, outer };
}

/** The SVG transform that puts canvas points (pt, y upwards) on the page (PDF points, y downwards). */
export function canvasTransform(t: Typeset): string | null {
  const bbox = t.match.capture.bbox;
  if (!bbox) return null;
  const k = 72 / 72.27;
  const h = t.box[3] - t.box[1];
  return `matrix(${k} 0 0 ${-k} ${-bbox[0] * k} ${h + bbox[1] * k})`;
}

/** The structure list's count in words: "1 item, 1 editable", "3 items, 0 editable" (an axis plot mode edits counts as editable: `countRows`). */
export function itemCount(c: { items: number; editable: number }): string {
  return `${c.items} ${c.items === 1 ? 'item' : 'items'}, ${c.editable} editable`;
}

/**
 * Counts for the status line. `plotted`: an item plot mode edits (a pgfplots axis, docs/26 §5),
 * counted as editable though TeX draws it (its status stays "shown").
 */
export function countRows(rows: readonly Row[], plotted: (r: Row) => boolean = () => false): { editable: number; shown: number; items: number } {
  const items = rows.filter((r) => r.status !== 'scope');
  const editable = items.filter((r) => r.status === 'editable' || plotted(r));
  return { items: items.length, editable: editable.length, shown: items.filter((r) => r.status === 'shown' && !editable.includes(r)).length };
}

/**
 * The Inspector's words for a selected item: beside its name (`what`) and under its fields (`note`).
 * `edits` says what the window can still do with an item TeX draws by itself: a repeat's loop has
 * fields of its own, a shown item may move as a block; neither is "not changed by hand".
 */
export function inspectorWords(status: Row['status'], edits: { repeat: boolean; matrix: boolean; block: boolean }): { what: string; note: string } {
  if (status === 'editable')
    return {
      what: 'Editable',
      note: 'Drag its handles, or the item itself; the arrow keys nudge it (⇧: a whole unit); double-click a node to edit its text. Each change is one Undo in the source pane.',
    };
  if (status === 'shown') {
    const move = edits.block ? ' Drag it, or nudge it with the arrow keys, to move it as a block (a shift round it).' : '';
    if (edits.repeat) return { what: 'A repeat', note: `TeX makes its copies from the loop: change its list, range, step or copies above, or unroll it into statements of their own.${move} Its body is edited in the source pane.` };
    if (edits.matrix) return { what: 'A matrix', note: `TeX lays it out from its text: insert and delete rows and columns above, and double-click a cell to edit its text.${move}` };
    return { what: edits.block ? 'Shown; moves as a block' : 'Shown only', note: edits.block ? `TeX draws it as its text says, and the editor does not take it apart.${move} Edit its text in the source pane.` : 'TeX draws it exactly; the editor will not change it by hand. Edit its text in the source pane.' };
  }
  return { what: status === 'scope' ? 'A scope' : status === 'inert' ? 'Draws nothing' : 'Not typeset yet', note: 'Its text is selected in the source pane.' };
}
