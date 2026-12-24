/**
 * Labels on paths (docs/22 §8, "Labels on paths, as built"): the nodes a path statement carries on
 * its segments, read and edited. A label is a `node` written inside a segment's operation, between
 * the operator and its target (`(a) -- node {x} (b)`, `to[bend left] node {x} (b)`, `edge node {x}
 * (b)`, `.. controls (c) .. node {x} (b)`), which TikZ places on that segment (midway unless it says),
 * or written after the end of a line or a curve (`(a) -- (b) node[pos=.3] {x}`), which TikZ places
 * at the point unless a place key puts it on the segment that leads there (after a to-path or an
 * edge, a place key does not: TikZ keeps their segments to themselves).
 *
 * What is read follows TikZ's own keys (tikz.code.tex): `pos=` and the place words; `auto` (left,
 * right, false), `swap` and its shorthand `'` (each turns the side over); `anchor=` and `above`,
 * `below`, `left`, `right` and their pairs (each turns `auto` off); `sloped`. The picture's, the
 * scopes', the path's and a to-path's options before the label count too, as TikZ applies them
 * first (an after-node does not take a place from them: TikZ clears it for a node that is not on
 * the path). Each edit gives replacements of the picture's text in its own option list, keys
 * replaced where they are written; untouched bytes stay as they are. Null: not offered.
 */
import { combine, dropEntries } from './cdedit.ts';
import { LABEL_POSITIONS } from './cdlabel.ts';
import type { Replacement } from './edit.ts';
import { setNodeText } from './edit.ts';
import type { Coord, NodeSpec, Op, Option, Options, Picture, Statement } from './parse.ts';
import { flatItems, nodeSpecs } from './parse.ts';
import { shortNumber } from './texts.ts';

/** Where a label is on its side of the segment: `auto` (left of the way it goes), `swap` (right), beside it, or on the line. */
export type LabelSide = 'auto' | 'swap' | 'above' | 'below' | 'left' | 'right' | 'on';

/** The sides the Inspector offers, in its order. */
export const PATH_LABEL_SIDES: readonly LabelSide[] = ['auto', 'swap', 'above', 'below', 'left', 'right', 'on'];

/** TikZ's words for places along a segment, and where they are (0 at its start, 1 at its end). */
export const PATH_LABEL_PLACES: Readonly<Record<string, number>> = LABEL_POSITIONS;

/** The text Add Label gives a new label (its field then has the focus). */
export const NEW_LABEL_TEXT = 'label';

export interface LabelSegment {
  /** The operation's index in the statement. */
  op: number;
  kind: 'line' | 'curve' | 'to' | 'edge';
  /** Its ends as the structure list writes them: `(a)`, `(1,0)`, `cycle`. */
  from: string;
  to: string;
  /** Where Add Label writes a new label: before the target, after the nodes written there already. */
  insertAt: number;
}

export interface PathLabel {
  /** Its index among the statement's labels, in the text's order. */
  index: number;
  spec: NodeSpec;
  /** Its index in `nodeSpecs(st)`, the order of the match's `nodeMatches`. */
  node: number;
  /** The segment it is on: an index in `labelSegments`. */
  segment: number;
  /** Written inside the segment's operation (placed midway unless it says), or after the segment's end (placed at that point unless it says). */
  inside: boolean;
  text: string;
  /** The place key it writes itself (the last: `near start`, `pos=0.3`); null when none. */
  placeKey: string | null;
  /** Where along the segment, 0…1; null at the point an after-node follows (no place key), or a `pos` TeX computes. */
  pos: number | null;
  /** The side TikZ gives it; null for another (`above left`, `anchor=west`), which `sideText` says. */
  side: LabelSide | null;
  sideText: string;
  /** The distance of its own `above=2pt` (and below, left, right), kept when the side changes among them. */
  distance: string | null;
  sloped: boolean;
  /** Its own `text=` and `fill=` (null: none written). */
  textColour: string | null;
  fill: string | null;
}

interface Entry {
  key: string;
  value: string | null;
  op: Option;
}

const norm = (k: string): string => k.replace(/\s+/g, ' ').trim();
const entriesOf = (text: string, list: Options | undefined): Entry[] => (list ? list.list.map((op) => ({ key: norm(op.key), value: op.value ? text.slice(op.value.from, op.value.to).trim() : null, op })) : []);
const unbrace = (v: string): string => v.replace(/^\{([\s\S]*)\}$/, '$1').trim();

/** Keys that place a node beside its point, by an anchor (each turns `auto` off). */
const PLACEMENTS = new Set(['above', 'below', 'left', 'right', 'above left', 'above right', 'below left', 'below right']);
const DIRECTIONS = new Set(['above', 'below', 'left', 'right']);
const PLACES = new Map(Object.entries(PATH_LABEL_PLACES));
const isPlace = (e: Entry): boolean => e.key === 'pos' || PLACES.has(e.key);
const isSide = (e: Entry): boolean => e.key === 'auto' || e.key === 'swap' || e.key === "'" || e.key === 'anchor' || PLACEMENTS.has(e.key);

interface State {
  auto: boolean;
  dir: 'left' | 'right';
  /** The key that set the anchor last (`above`, `anchor=west`), with its value. */
  anchor: { key: string; value: string | null } | null;
  sloped: boolean;
  /** The place a label takes: its key's text and where it is (null: a `pos` TeX computes). */
  place: { text: string; pos: number | null } | null;
}

const START: State = { auto: false, dir: 'left', anchor: null, sloped: false, place: null };

/** Keys taken in order, as TikZ does. */
function simulate(entries: readonly Entry[], from: State = START): State {
  const s: State = { ...from };
  for (const e of entries) {
    if (e.key === 'auto') {
      const v = e.value === null ? '' : unbrace(e.value);
      if (v === 'false') s.auto = false;
      else {
        s.auto = true;
        if (v === 'left' || v === 'right') s.dir = v;
      }
    } else if (e.key === 'swap' || e.key === "'") s.dir = s.dir === 'left' ? 'right' : 'left';
    else if (e.key === 'anchor' || PLACEMENTS.has(e.key)) {
      s.anchor = { key: e.key, value: e.value };
      s.auto = false;
    } else if (e.key === 'sloped') s.sloped = e.value === null || unbrace(e.value) !== 'false';
    else if (e.key === 'pos' && e.value !== null) {
      const v = Number(unbrace(e.value));
      s.place = { text: `pos=${e.value}`, pos: Number.isFinite(v) ? v : null };
    } else if (PLACES.has(e.key)) s.place = { text: e.key, pos: PLACES.get(e.key)! };
  }
  return s;
}

const coordWords = (text: string, c: Coord): string => `${c.rel}(${text.slice(c.inner.from, c.inner.to).replace(/\s+/g, ' ').trim()})`;

/** A node in words, for a segment's end: `(n)` when it has a name, else its text. */
const nodeWords = (text: string, n: NodeSpec): string => (n.name ? `(${n.name.text})` : n.text ? `“${text.slice(n.text.inner.from, n.text.inner.to).replace(/\s+/g, ' ').trim().slice(0, 16)}”` : 'a coordinate');

/**
 * The segments of a path statement: each `--`, `-|`, `|-`, curve, `to` and `edge`, with its ends in
 * words. As TikZ draws them: an edge is drawn apart, so the path's point stays where it was; it
 * starts at the node placed last, when one came after the last point (`\node (a) … edge (b)`,
 * `(b) node (n) {x} edge (c)`).
 */
export function labelSegments(text: string, st: Statement): LabelSegment[] {
  const out: LabelSegment[] = [];
  let cur = '';
  let start = '';
  let node: string | null = null;
  for (const [i, op] of st.ops.entries()) {
    if (op.kind === 'coord') {
      cur = coordWords(text, op);
      start = cur;
      node = null;
    } else if (op.kind === 'nodespec') {
      if (op.wordSpan === null) {
        cur = op.name ? `(${op.name.text})` : op.at ? coordWords(text, op.at) : cur;
        start = cur;
      }
      node = op.wordSpan === null ? cur : nodeWords(text, op);
    } else if (op.kind === 'line') {
      const to = op.target === 'cycle' ? 'cycle' : coordWords(text, op.target);
      out.push({ op: i, kind: 'line', from: cur, to, insertAt: op.target === 'cycle' ? op.span.to - 5 : op.target.span.from });
      cur = op.target === 'cycle' ? start : to;
      const n = op.nodes[op.nodes.length - 1];
      node = n ? nodeWords(text, n) : null;
    } else if (op.kind === 'curve') {
      const to = coordWords(text, op.target);
      out.push({ op: i, kind: 'curve', from: cur, to, insertAt: op.target.span.from });
      cur = to;
      const n = op.nodes[op.nodes.length - 1];
      node = n ? nodeWords(text, n) : null;
    } else if (op.kind === 'to') {
      const to = coordWords(text, op.target);
      out.push({ op: i, kind: op.word, from: op.word === 'edge' ? (node ?? cur) : cur, to, insertAt: op.target.span.from });
      if (op.word === 'to') {
        cur = to;
        node = null;
      }
    } else if (op.kind === 'shape' || op.kind === 'plot') {
      cur = '';
      node = null;
    }
  }
  return out;
}

/** A node that may be a label: written with the word `node` on the path, with its text, not placed `at` a coordinate. */
const labelLike = (n: NodeSpec): boolean => n.word === 'node' && n.wordSpan !== null && !!n.text && !n.at;

/** The option lists TikZ applies before a label's own: the picture's, its scopes', the path's up to it, and its to-path's. */
function inherited(text: string, pic: Picture, st: Statement, op: number, inside: boolean): Entry[] {
  const lists: Array<Options | undefined> = [pic.options];
  const scopes = flatItems(pic.items).find((x) => x.item === st)?.scopes ?? [];
  for (const sc of scopes) lists.push(sc.options);
  // the path's own lists (`\node[…]`'s is its node's, not the path's)
  st.ops.forEach((o, k) => {
    if (o.kind === 'options' && k < op) lists.push(o);
  });
  const o = st.ops[op];
  if (inside && o?.kind === 'to') lists.push(o.options);
  return lists.flatMap((l) => entriesOf(text, l));
}

/** The labels on a path statement's segments, in the text's order. */
export function pathLabels(text: string, pic: Picture, st: Statement): PathLabel[] {
  const segs = labelSegments(text, st);
  const specs = nodeSpecs(st);
  const out: PathLabel[] = [];
  const push = (spec: NodeSpec, op: number, segment: number, inside: boolean): void => {
    const own = [...entriesOf(text, spec.options), ...entriesOf(text, spec.options2)];
    const inh = inherited(text, pic, st, op, inside);
    // an after-node takes no place from around it (TikZ clears it for a node not on the path)
    const base = simulate(inh);
    if (!inside) base.place = null;
    const eff = simulate(own, base);
    const placeKey = [...own].reverse().find(isPlace);
    const pos = eff.place ? eff.place.pos : inside ? 0.5 : null;
    let side: LabelSide | null;
    let sideText: string;
    if (eff.auto) {
      side = eff.dir === 'left' ? 'auto' : 'swap';
      sideText = side === 'auto' ? 'auto' : 'auto, swapped';
    } else if (eff.anchor) {
      const k = eff.anchor.key;
      const centre = k === 'anchor' && eff.anchor.value !== null && unbrace(eff.anchor.value) === 'center';
      side = centre ? 'on' : DIRECTIONS.has(k) && !/\bof\b/.test(eff.anchor.value ?? '') ? (k as LabelSide) : null;
      sideText = eff.anchor.value === null ? k : `${k}=${eff.anchor.value}`;
    } else {
      side = 'on';
      sideText = 'on the line';
    }
    const dirEntry = [...own].reverse().find((e) => DIRECTIONS.has(e.key));
    const distance = dirEntry?.value && !/\bof\b/.test(dirEntry.value) ? dirEntry.value : null;
    const last = (key: string): string | null => [...own].reverse().find((e) => e.key === key)?.value ?? null;
    out.push({
      index: out.length,
      spec,
      node: specs.indexOf(spec),
      segment,
      inside,
      text: text.slice(spec.text!.inner.from, spec.text!.inner.to),
      placeKey: placeKey ? (placeKey.value === null ? placeKey.key : `${placeKey.key}=${placeKey.value}`) : null,
      pos,
      side,
      sideText,
      distance,
      sloped: eff.sloped,
      textColour: last('text'),
      fill: last('fill'),
    });
  };
  // the segment an after-node follows: the line or curve just before it (a to-path keeps its place to
  // itself, an edge is drawn apart, a coordinate or a shape starts elsewhere)
  let after: number | null = null;
  for (const [i, op] of st.ops.entries()) {
    if (op.kind === 'line' || op.kind === 'curve' || op.kind === 'to') {
      const seg = segs.findIndex((s) => s.op === i);
      for (const n of op.nodes) if (labelLike(n)) push(n, i, seg, true);
      after = op.kind === 'to' ? null : seg;
    } else if (op.kind === 'nodespec') {
      if (after !== null && labelLike(op)) push(op, i, after, false);
    } else if (op.kind !== 'options') after = null;
  }
  return out;
}

/** Why a label's text would break TeX, or null when it may stand between the node's braces. */
export function pathLabelTextProblem(t: string): string | null {
  let depth = 0;
  for (let i = 0; i < t.length; i++) {
    const c = t[i]!;
    if (c === '\\') {
      if (i === t.length - 1) return 'it ends with a backslash, which would take the closing brace';
      i++;
    } else if (c === '%') return 'a % would hide the rest of the line from TeX (write \\% for a percent sign)';
    else if (c === '{') depth++;
    else if (c === '}' && --depth < 0) return 'a closing brace has no opening one';
  }
  if (depth > 0) return 'an opening brace has no closing one';
  if (/\n\s*\n/.test(t)) return 'a blank line ends the paragraph inside the node';
  return null;
}

/** A key's value as it goes in an option list: braced when it has a comma, an equals sign or a bracket. */
const valueText = (v: string): string => (/[,=[\]]/.test(v) && !(v.startsWith('{') && v.endsWith('}')) ? `{${v}}` : v);

/**
 * A label's own keys changed: those `drop` matches taken out (in either of its option lists), `add`
 * written at the end of its first list (one made after the word `node` when it has none).
 */
function rewrite(text: string, spec: NodeSpec, drop: (e: Entry) => boolean, add: readonly string[]): Replacement[] | null {
  const reps: Replacement[] = [];
  let added = add.length === 0;
  let kept: Option[] = [];
  const sepOf = (l: Options): string => (/,\s/.test(text.slice(l.span.from, l.span.to)) || l.list.length <= 1 ? ', ' : ',');
  for (const l of [spec.options, spec.options2]) {
    if (!l) continue;
    const gone = entriesOf(text, l)
      .filter(drop)
      .map((e) => e.op);
    const first = l === spec.options;
    if (first) kept = l.list.filter((o) => !gone.includes(o));
    if (first && !added && (l.list.length === 0 || gone.length === l.list.length)) {
      // the list keeps its brackets, with the new keys alone in it
      reps.push({ from: l.span.from + 1, to: l.span.to - 1, insert: add.join(', ') });
      added = true;
      continue;
    }
    if (gone.length === 0) continue;
    const r = dropEntries(l, gone, true);
    // a list taken away whole: one blank beside it goes too (`node (n) [red] {x}` → `node (n) {x}`)
    if (gone.length === l.list.length && /[ \t]/.test(text[l.span.from - 1] ?? '') && /\s/.test(text[l.span.to] ?? '')) r[0] = { from: l.span.from - 1, to: l.span.to, insert: '' };
    reps.push(...r);
  }
  if (!added) {
    const l = spec.options;
    if (l) {
      const lastKept = kept[kept.length - 1]!;
      const sep = sepOf(l);
      reps.push({ from: lastKept.span.to, to: lastKept.span.to, insert: `${sep}${add.join(sep)}` });
    } else if (spec.wordSpan) reps.push({ from: spec.wordSpan.to, to: spec.wordSpan.to, insert: `[${add.join(', ')}]` });
    else return null;
  }
  return combine(text, reps);
}

function labelAt(text: string, pic: Picture, st: Statement, index: number): PathLabel | null {
  return pathLabels(text, pic, st)[index] ?? null;
}

/** A label's text replaced; null when it would break TeX (`pathLabelTextProblem` says why). */
export function setPathLabelText(text: string, pic: Picture, st: Statement, index: number, value: string): Replacement[] | null {
  const l = labelAt(text, pic, st, index);
  if (!l || pathLabelTextProblem(value) !== null) return null;
  return setNodeText(text, l.spec, value);
}

/**
 * Where a label is along its segment: a place word (`near start`), a number from 0 to 1 written
 * `pos=0.3`, or null (an after-node at its point: no place key). The place keys it has are taken
 * out; `midway` inside the operation is TikZ's own and is not written.
 */
export function setPathLabelPlace(text: string, pic: Picture, st: Statement, index: number, place: string | number | null): Replacement[] | null {
  const l = labelAt(text, pic, st, index);
  if (!l) return null;
  let add: string[];
  if (place === null) add = [];
  else if (typeof place === 'string') {
    if (!PLACES.has(place)) return null;
    const base = simulate(inherited(text, pic, st, opOf(st, l), l.inside));
    const around = l.inside ? (base.place?.pos ?? 0.5) : null;
    add = place === 'midway' && around === 0.5 ? [] : [place];
  } else {
    if (!Number.isFinite(place) || place < 0 || place > 1) return null;
    add = [`pos=${shortNumber(Math.round(place * 1000) / 1000)}`];
  }
  return rewrite(text, l.spec, isPlace, add);
}

/** The operation a label is written in (inside) or is (after). */
function opOf(st: Statement, l: PathLabel): number {
  return st.ops.findIndex((o: Op) => o === l.spec || ((o.kind === 'line' || o.kind === 'curve' || o.kind === 'to') && o.nodes.includes(l.spec)));
}

/**
 * A label's side: `auto` or `swap` (left or right of the way the segment goes), `above`, `below`,
 * `left`, `right` (its distance kept among them), or `on` the line. Its own side keys (`auto`,
 * `swap`, `'`, `anchor`, the placements) are taken out, and only what the options around it do
 * not already give is written (`swap` alone where the picture sets `auto`; `auto=false` on the
 * line there).
 */
export function setPathLabelSide(text: string, pic: Picture, st: Statement, index: number, side: LabelSide): Replacement[] | null {
  const l = labelAt(text, pic, st, index);
  if (!l || !PATH_LABEL_SIDES.includes(side)) return null;
  const base = simulate(inherited(text, pic, st, opOf(st, l), l.inside));
  const swapWord = l.spec.options?.list.some((o) => o.key === "'") || l.spec.options2?.list.some((o) => o.key === "'") ? "'" : 'swap';
  let add: string[];
  switch (side) {
    case 'auto':
      add = base.auto && base.dir === 'left' ? [] : base.dir === 'left' ? ['auto'] : ['auto=left'];
      break;
    case 'swap':
      add = base.auto ? (base.dir === 'left' ? [swapWord] : []) : base.dir === 'left' ? ['auto', swapWord] : ['auto'];
      break;
    case 'on':
      add = base.auto ? ['auto=false'] : base.anchor ? ['anchor=center'] : [];
      break;
    default:
      add = [l.distance ? `${side}=${l.distance}` : side];
  }
  return rewrite(text, l.spec, isSide, add);
}

/** A label drawn along its segment (`sloped`) or upright. */
export function setPathLabelSloped(text: string, pic: Picture, st: Statement, index: number, on: boolean): Replacement[] | null {
  const l = labelAt(text, pic, st, index);
  if (!l) return null;
  const base = simulate(inherited(text, pic, st, opOf(st, l), l.inside));
  return rewrite(text, l.spec, (e) => e.key === 'sloped', on === base.sloped ? [] : [on ? 'sloped' : 'sloped=false']);
}

/** A label's text colour (`text=`) or the fill behind it (`fill=`); null takes the key out. */
export function setPathLabelColour(text: string, pic: Picture, st: Statement, index: number, key: 'text' | 'fill', value: string | null): Replacement[] | null {
  const l = labelAt(text, pic, st, index);
  if (!l) return null;
  if (value !== null && (value.trim() === '' || /[;{}\\%]/.test(value.replace(/^\{(.*)\}$/, '$1')))) return null;
  return rewrite(text, l.spec, (e) => e.key === key, value === null ? [] : [`${key}=${valueText(value.trim())}`]);
}

/** The names a node gives (`node (n)`, `name=n`, `alias=n`). */
function namesOf(text: string, spec: NodeSpec): string[] {
  const out = spec.name ? [spec.name.text] : [];
  for (const e of [...entriesOf(text, spec.options), ...entriesOf(text, spec.options2)]) if ((e.key === 'name' || e.key === 'alias') && e.value) out.push(unbrace(e.value));
  return out.filter((n) => n !== '');
}

/** A label taken out, with the blanks before it on its line; why not, when another part of the picture refers to a name it gives. */
export function removePathLabel(text: string, pic: Picture, st: Statement, index: number): Replacement[] | { why: string } | null {
  const l = labelAt(text, pic, st, index);
  if (!l) return null;
  const { from: a, to: b } = l.spec.span;
  for (const name of namesOf(text, l.spec)) {
    const esc = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(`\\(\\s*${esc}\\s*(?:\\.[^()]*)?\\)`, 'g');
    for (const m of text.matchAll(re)) {
      const at = m.index ?? 0;
      if (at >= a && at < b) continue;
      return { why: `its name (${name}) is used elsewhere in the picture` };
    }
  }
  let from = a;
  while (from > 0 && (text[from - 1] === ' ' || text[from - 1] === '\t')) from--;
  // at the start of its line: its own blanks go, the line break before it stays
  return [{ from, to: b, insert: '' }];
}

/**
 * A new label on a segment: `node[auto] {label}` before its target (after the labels written there
 * already), which TikZ places midway, left of the way the segment goes. With the new label's index
 * among the statement's labels in the new text.
 */
export function addPathLabel(text: string, pic: Picture, st: Statement, segment: number, content = NEW_LABEL_TEXT): { reps: Replacement[]; index: number } | null {
  const seg = labelSegments(text, st)[segment];
  if (!seg || pathLabelTextProblem(content) !== null) return null;
  const index = pathLabels(text, pic, st).filter((l) => l.spec.span.from < seg.insertAt).length;
  const lead = /\s/.test(text[seg.insertAt - 1] ?? ' ') ? '' : ' ';
  return { reps: [{ from: seg.insertAt, to: seg.insertAt, insert: `${lead}node[auto] {${content}} ` }], index };
}
