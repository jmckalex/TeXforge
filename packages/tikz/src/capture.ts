/**
 * The capture's reader (docs/22 §1.3 is the format). The capture is data from a document: names
 * and numbers a hostile picture can choose. The reader takes fixed record shapes, caps lengths
 * and counts, skips what does not parse (counting it), and never throws.
 */

export type Pt = [number, number];
/** pgf's matrix and shift (aa ab ba bb tx ty, the shift in pt), then TikZ's x and y vectors (xx xy yx yy, in pt). */
export type Frame = [number, number, number, number, number, number, number, number, number, number];

export interface CapToken {
  /** The token TikZ's dispatcher acted on: `(`, `-`, `n`, `;`, … (`\` for a control sequence). */
  token: string;
  line: number;
  /** The point the path had reached, on the canvas (after pgf's transformation). */
  canvas: Pt;
  /** The same point before pgf's transformation (TikZ's \tikz@lastx, \tikz@lasty). */
  last: Pt;
  frame: Frame;
}

export interface CapNode {
  /** Its name; a lent one (an unnamed node's) starts `tf@anon@`. */
  name: string;
  lent: boolean;
  shape: string;
  /** The anchor it was placed by. */
  anchor: string;
  line: number;
  text: { wd: number; ht: number; dp: number };
  /** The node's own matrix (pgf's `pgf@sh@nt@<name>`), when it parsed. */
  matrix: [number, number, number, number, number, number] | null;
  /** Anchors on the canvas: center, north, …, text, base (those the shape has). */
  anchors: Record<string, Pt>;
  /** Its background path (the P record before it), as a soft path. */
  outline: string | null;
  /** Inside a picture nested in the marked one. */
  nested: boolean;
}

export interface CapStatement {
  line: number;
  /** The picture depth it is in: 1 is the marked picture, 2 a picture inside one of its nodes. */
  depth: number;
  tokens: CapToken[];
  /** Its own nodes (N records while it was the innermost statement). */
  nodes: CapNode[];
  /** Its nodes and those of the statements inside it of the same picture (an edge's label), in order. */
  allNodes: CapNode[];
  /** The path as built, before decoration and shortening (its last P not taken by a node). */
  path: string | null;
  /** Soft paths handed to the driver (I), and their uses (U) in order. */
  drawn: string[];
  uses: string[];
  children: CapStatement[];
  /** A tikz-cd arrow (its A record, docs/24 §2.3): the cell its command was written in and the nodes it joins. */
  arrow?: CapArrow;
}

/** A record: a tikz-cd arrow as its path runs (docs/24 §2.3). */
export interface CapArrow {
  /** The cell its `\arrow` (or `\ar`, `\rar` …) was written in, as tikz-cd counts it, and the line TeX was on there. */
  row: number;
  column: number;
  line: number;
  /** The nodes it starts and ends at (`<matrix>-r-c`, or a name), and the anchors asked for (`.north`, or empty). */
  start: string;
  target: string;
  startAnchor: string;
  endAnchor: string;
}

/** C record: a node made in a matrix's cell, placed (docs/24 §2.3). */
export interface CapCell {
  name: string;
  /** The cell pgf made it in. */
  row: number;
  column: number;
  shape: string;
  /** On the canvas: center, north, …, text, base (those the shape has). */
  anchors: Record<string, Pt>;
}

/** G record: a matrix with nodes in its cells, placed (docs/24 §2.3), with the C records that follow it. */
export interface CapGrid {
  /** The matrix node's name (tikz-cd's `tikz@f@<n>`; its cells are `<name>-r-c`). */
  name: string;
  /** As pgf counts them (a last row ended by `\\` is one more). */
  rows: number;
  columns: number;
  /** The matrix's text origin on the canvas. */
  origin: Pt;
  /** Each column's and each row's origin, on the canvas. */
  x: number[];
  y: number[];
  /** The em and ex of the font at the matrix (pt). */
  em: number;
  ex: number;
  cells: CapCell[];
  /** Inside a picture nested in the marked one. */
  nested: boolean;
}

/** What came between two marks: the records of one item (or of the picture, before the first mark). */
export interface Segment {
  /** The mark's number; null for what came before the first mark. */
  mark: number | null;
  statements: CapStatement[];
  /** Soft paths drawn outside any statement (pgf's own, or a macro's \pgfpath…). */
  drawn: string[];
  /** Nodes made outside any statement. */
  nodes: CapNode[];
}

export interface Capture {
  /** The format's version (1), the engine (pdftex, luatex, xetex) and pgf's version. */
  version: number;
  engine: string;
  pgf: string;
  /** The checks of the macro file that failed: the statements were not wrapped (or nothing was). */
  unsupported: string[];
  /** tikz-cd's and pgf's matrix internals not as expected (`UNSUPPORTED cd …`): no A, G or C records; a diagram is a block. */
  cdUnsupported: string[];
  /** The matrices with nodes in cells, placed (G, C), in the order they were finished. */
  grids: CapGrid[];
  /** The line TeX was on as the picture began (may be the next line: TikZ looks ahead for `[`). */
  begin: number | null;
  bbox: [number, number, number, number] | null;
  baseline: string;
  box: { wd: number; ht: number; dp: number } | null;
  /** PAGE: closed, the picture's page follows; END: closed, no page follows; null: neither seen. */
  close: 'page' | 'end' | null;
  segments: Segment[];
  /** Records that did not parse, or came where they cannot be. */
  skipped: number;
  /** A cap was reached: the capture is incomplete and must not be used for edits. */
  truncated: boolean;
  /**
   * In a beamer frame (SLIDE): the slide the capture is of, and beamer's pause counter where the
   * picture began (what `+` and `.` in overlay specifications count from).
   */
  slide?: { slide: number; pauses: number };
  /** SLIDES: the frame's slide count, when the frame ended before the picture was typeset on the slide asked for (END follows). */
  slides?: number;
}

/** Caps on what a capture may hold. */
export const CAPTURE_LIMITS = {
  /** The whole capture. */
  bytes: 64 * 1024 * 1024,
  /** One record. */
  line: 1024 * 1024,
  records: 1_000_000,
  /** Statements nested inside one another, pictures inside pictures. */
  depth: 64,
  name: 1024,
  anchors: 64,
  /** A beamer frame's slides (SLIDE, SLIDES, `.tfslides`): core's `SLIDE_MAX`. More is a mistake, or not TeX's. */
  slides: 10_000,
  /** Nodes listed in statements' `allNodes`, all statements together (a node goes to each open statement of its picture). */
  nodeRefs: 1_000_000,
  /** A grid's rows or columns (G). */
  gridSize: 100_000,
};

const DIMEN = /^-?\d+(?:\.\d+)?pt$/;
const NUMBER = /^-?\d+(?:\.\d+)?$/;
const dimen = (s: string | undefined): number => (s !== undefined && DIMEN.test(s) ? Number(s.slice(0, -2)) : NaN);
const number = (s: string | undefined): number => (s !== undefined && NUMBER.test(s) ? Number(s) : NaN);
const finite = (xs: readonly number[]): boolean => xs.every((x) => Number.isFinite(x));

/** The token a `\meaning` names. */
function tokenOf(meaning: string): string {
  if (meaning.startsWith('the character ')) return meaning.slice(14);
  if (meaning.startsWith('the letter ')) return meaning.slice(11);
  if (meaning.startsWith('begin-group')) return '{';
  if (meaning.startsWith('end-group')) return '}';
  if (meaning.startsWith('macro:->pgfextra') || meaning.startsWith('macro:->pgf@stop') || meaning === '\\relax' || meaning === '\\expandafter') return '';
  return '\\';
}

/** `;<anchor>=<x>,<y>…` (N and C records): at most CAPTURE_LIMITS.anchors of them. */
function anchorsOf(acc: string): Record<string, Pt> {
  const anchors: Record<string, Pt> = Object.create(null);
  let n = 0;
  for (const a of acc.split(';')) {
    if (!a) continue;
    const eq = a.indexOf('=');
    const [x, y] = a.slice(eq + 1).split(',').map(dimen);
    if (eq < 1 || !finite([x!, y!]) || ++n > CAPTURE_LIMITS.anchors) continue;
    anchors[a.slice(0, eq)] = [x!, y!];
  }
  return anchors;
}

/** pgf's frame on the canvas: where a point before pgf's transformation lands. */
export function toCanvas(f: Frame | readonly number[], p: Pt): Pt {
  return [f[0]! * p[0] + f[2]! * p[1] + f[4]!, f[1]! * p[0] + f[3]! * p[1] + f[5]!];
}

/**
 * The frame's slide count from `<jobname>.tfslides` (SLIDES, written at the frame's end once the
 * capture is closed), or null.
 */
export function readSlides(input: Uint8Array | string): number | null {
  const text = typeof input === 'string' ? input : new TextDecoder().decode(input.subarray(0, 256));
  const m = /^SLIDES (\d{1,9})\r?\n/.exec(text);
  return m && Number(m[1]) <= CAPTURE_LIMITS.slides ? Number(m[1]) : null;
}

/** Read a capture: the file's bytes or text. */
export function readCapture(input: Uint8Array | string): Capture {
  const cap: Capture = { version: 0, engine: '', pgf: '', unsupported: [], cdUnsupported: [], grids: [], begin: null, bbox: null, baseline: '', box: null, close: null, segments: [], skipped: 0, truncated: false };
  let text: string;
  if (typeof input === 'string') text = input;
  else {
    if (input.length > CAPTURE_LIMITS.bytes) {
      cap.truncated = true;
      input = input.subarray(0, CAPTURE_LIMITS.bytes);
    }
    text = new TextDecoder('utf-8', { fatal: false }).decode(input);
  }
  if (text.length > CAPTURE_LIMITS.bytes) {
    cap.truncated = true;
    text = text.slice(0, CAPTURE_LIMITS.bytes);
  }
  let seg: Segment = { mark: null, statements: [], drawn: [], nodes: [] };
  cap.segments.push(seg);
  const stack: CapStatement[] = [];
  const braces: number[] = [];
  let picDepth = 1;
  let outline: string | null = null;
  let records = 0;
  let nodeRefs = 0;
  let start = 0;
  while (start < text.length) {
    let nl = text.indexOf('\n', start);
    if (nl < 0) nl = text.length;
    const raw = text.slice(start, nl);
    start = nl + 1;
    const l = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
    if (l.length === 0) continue;
    if (++records > CAPTURE_LIMITS.records) {
      cap.truncated = true;
      break;
    }
    if (l.length > CAPTURE_LIMITS.line) {
      cap.skipped++;
      cap.truncated = true;
      continue;
    }
    if (cap.close) {
      cap.skipped++;
      continue;
    }
    const sp = l.indexOf(' ');
    const tag = sp < 0 ? l : l.slice(0, sp);
    const rest = sp < 0 ? '' : l.slice(sp + 1);
    const top = stack[stack.length - 1];
    const bad = (): void => {
      cap.skipped++;
    };
    switch (tag) {
      case 'TFCAP': {
        const [v, engine, pgf] = rest.split(' ');
        cap.version = number(v);
        cap.engine = (engine ?? '').slice(0, 32);
        cap.pgf = (pgf ?? '').slice(0, 32);
        break;
      }
      case 'UNSUPPORTED':
        if (rest.startsWith('cd ')) {
          // one line a check: a macro that fails several is named once
          if (cap.cdUnsupported.length < 64 && !cap.cdUnsupported.includes(rest.slice(3, 203))) cap.cdUnsupported.push(rest.slice(3, 203));
        } else if (cap.unsupported.length < 64) cap.unsupported.push(rest.slice(0, 200));
        break;
      case 'BEGIN':
        cap.begin = number(rest);
        break;
      case 'BBOX': {
        const f = rest.split(' ');
        const b = f.slice(0, 4).map(dimen);
        if (b.length === 4 && finite(b)) {
          cap.bbox = b as [number, number, number, number];
          cap.baseline = (f[4] ?? '').slice(0, 64);
        } else bad();
        break;
      }
      case 'BOX': {
        const [wd, ht, dp] = rest.split(' ').map(dimen);
        if (finite([wd!, ht!, dp!])) cap.box = { wd: wd!, ht: ht!, dp: dp! };
        else bad();
        break;
      }
      case 'SLIDE': {
        const [a, b] = rest.split(' ').map(number);
        if (Number.isSafeInteger(a) && Number.isSafeInteger(b) && a! >= 0 && a! <= CAPTURE_LIMITS.slides && b! >= 0) cap.slide = { slide: a!, pauses: b! };
        else bad();
        break;
      }
      case 'SLIDES': {
        const n = number(rest);
        if (Number.isInteger(n) && n >= 0 && n <= CAPTURE_LIMITS.slides) cap.slides = n;
        else bad();
        break;
      }
      case 'PAGE':
        cap.close = 'page';
        break;
      case 'END':
        cap.close = 'end';
        break;
      case 'M': {
        const m = number(rest);
        if (!Number.isInteger(m) || m < 0) bad();
        else {
          seg = { mark: m, statements: [], drawn: [], nodes: [] };
          cap.segments.push(seg);
        }
        break;
      }
      case '<':
        if (picDepth >= CAPTURE_LIMITS.depth) cap.truncated = true;
        picDepth++;
        break;
      case '>':
        if (picDepth > 1) picDepth--;
        else bad();
        break;
      case 'S': {
        if (stack.length >= CAPTURE_LIMITS.depth) {
          cap.truncated = true;
          break;
        }
        const s: CapStatement = { line: number(rest), depth: picDepth, tokens: [], nodes: [], allNodes: [], path: null, drawn: [], uses: [], children: [] };
        if (top) top.children.push(s);
        else seg.statements.push(s);
        stack.push(s);
        braces.push(0);
        break;
      }
      case 'E':
        if (!top) bad();
        else {
          stack.pop();
          braces.pop();
        }
        break;
      case 'O': {
        if (!top) {
          bad();
          break;
        }
        const bar = rest.indexOf('|');
        const f = (bar < 0 ? '' : rest.slice(0, bar)).split(' ');
        if (bar < 0 || f.length !== 13) {
          bad();
          break;
        }
        const last: Pt = [dimen(f[1]), dimen(f[2])];
        const frame = [...f.slice(3, 7).map(number), dimen(f[7]), dimen(f[8]), ...f.slice(9, 13).map(dimen)] as Frame;
        if (!finite([...last, ...frame])) {
          bad();
          break;
        }
        const token = tokenOf(rest.slice(bar + 1));
        const d = braces.length - 1;
        if (token === '}') braces[d]!--;
        // inside a group the dispatcher is reading a to-path's or an edge's own text, not the statement's
        if (braces[d] === 0 && token !== '' && token !== '{' && token !== '}') {
          if (top.tokens.length < CAPTURE_LIMITS.records) top.tokens.push({ token, line: number(f[0]), canvas: toCanvas(frame, last), last, frame });
        }
        if (token === '{') braces[d]!++;
        break;
      }
      case 'P':
        // a node's background path comes before its N record; the statement's own path is its last P
        outline = rest;
        if (top) top.path = rest;
        break;
      case 'N': {
        const parts = rest.split('|');
        if (parts.length !== 7) {
          bad();
          break;
        }
        const [name, shape, anchor, line, tb, nt, acc] = parts as [string, string, string, string, string, string, string];
        const [wd, ht, dp] = tb.split(' ').map(dimen);
        if (!finite([wd!, ht!, dp!]) || name.length > CAPTURE_LIMITS.name) {
          bad();
          break;
        }
        const anchors = anchorsOf(acc);
        const m = /^\{(-?[\d.]+)\}\{(-?[\d.]+)\}\{(-?[\d.]+)\}\{(-?[\d.]+)\}\{(-?[\d.]+)pt\}\{(-?[\d.]+)pt\}$/.exec(nt);
        const node: CapNode = {
          name,
          lent: name.startsWith('tf@anon@'),
          shape: shape.slice(0, 128),
          anchor: anchor.slice(0, 128),
          line: number(line),
          text: { wd: wd!, ht: ht!, dp: dp! },
          matrix: m ? (m.slice(1, 7).map(Number) as [number, number, number, number, number, number]) : null,
          anchors,
          outline,
          nested: picDepth > 1,
        };
        outline = null;
        if (top) {
          top.nodes.push(node);
          top.path = null;
          for (const s of stack) {
            if (s.depth !== picDepth) continue;
            if (++nodeRefs > CAPTURE_LIMITS.nodeRefs) cap.truncated = true;
            else s.allNodes.push(node);
          }
        } else seg.nodes.push(node);
        break;
      }
      case 'I':
        if (top) top.drawn.push(rest);
        else seg.drawn.push(rest);
        break;
      case 'U':
        if (top && top.uses.length < 4096) top.uses.push(rest.slice(0, 16));
        break;
      case 'A': {
        // <row> <column> <line>|<start>|<target>|<start anchor>|<end anchor>
        const parts = rest.split('|');
        const [r, c, line] = (parts[0] ?? '').split(' ').map(number);
        if (!top || top.arrow || parts.length !== 5 || ![r, c, line].every((v) => Number.isSafeInteger(v) && v! >= 0) || parts.some((p) => p.length > CAPTURE_LIMITS.name)) {
          bad();
          break;
        }
        top.arrow = { row: r!, column: c!, line: line!, start: parts[1]!, target: parts[2]!, startAnchor: parts[3]!, endAnchor: parts[4]! };
        break;
      }
      case 'G': {
        // <name>|<rows> <columns> <x> <y>|<column origins>|<row origins>|<em> <ex>
        const parts = rest.split('|');
        const head = (parts[1] ?? '').split(' ');
        const rows = number(head[0]);
        const columns = number(head[1]);
        const origin: Pt = [dimen(head[2]), dimen(head[3])];
        const list = (t: string | undefined): number[] => (t ?? '').split(' ').filter((v) => v !== '').map(dimen);
        const xs = list(parts[2]);
        const ys = list(parts[3]);
        const [em, ex] = (parts[4] ?? '').split(' ').map(dimen);
        const ok =
          parts.length === 5 && head.length === 4 && parts[0]!.length <= CAPTURE_LIMITS.name && cap.grids.length < CAPTURE_LIMITS.gridSize &&
          [rows, columns].every((v) => Number.isSafeInteger(v) && v >= 0 && v <= CAPTURE_LIMITS.gridSize) && xs.length === columns && ys.length === rows &&
          finite([...origin, ...xs, ...ys, em!, ex!]);
        if (!ok) {
          bad();
          break;
        }
        cap.grids.push({ name: parts[0]!, rows, columns, origin, x: xs.map((v) => v + origin[0]), y: ys.map((v) => v + origin[1]), em: em!, ex: ex!, cells: [], nested: picDepth > 1 });
        break;
      }
      case 'C': {
        // <name>|{<row>}{<column>}|<shape>|;<anchor>=<x>,<y>…, after its matrix's G
        const grid = cap.grids[cap.grids.length - 1];
        const parts = rest.split('|');
        const at = /^\{(\d{1,9})\}\{(\d{1,9})\}$/.exec(parts[1] ?? '');
        if (!grid || parts.length !== 4 || !at || parts[0]!.length > CAPTURE_LIMITS.name) {
          bad();
          break;
        }
        grid.cells.push({ name: parts[0]!, row: Number(at[1]), column: Number(at[2]), shape: parts[2]!.slice(0, 128), anchors: anchorsOf(parts[3]!) });
        break;
      }
      case 'T':
      case 'H':
        break;
      default:
        bad();
    }
  }
  return cap;
}

/** A soft path's points: [kind, x, y] per token (moveto, lineto, curvetosupporta, …). */
export function softPath(p: string): Array<[string, number, number]> {
  const out: Array<[string, number, number]> = [];
  const re = /\\pgfsyssoftpath@(\w+?)token \{(-?[\d.]+)pt\}\{(-?[\d.]+)pt\}/g;
  for (let m = re.exec(p); m; m = re.exec(p)) out.push([m[1]!, Number(m[2]), Number(m[3])]);
  return out;
}

/** The last line of a capture's text: PAGE or END when the file was closed (the host reads it then). */
export function captureClosed(input: Uint8Array | string): 'page' | 'end' | null {
  const text = typeof input === 'string' ? input : new TextDecoder().decode(input.subarray(Math.max(0, input.length - 16)));
  const t = text.trimEnd();
  return t.endsWith('\nPAGE') || t === 'PAGE' ? 'page' : t.endsWith('\nEND') || t === 'END' ? 'end' : null;
}
