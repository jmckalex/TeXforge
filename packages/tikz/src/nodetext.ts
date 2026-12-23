/**
 * A node's text over several lines (docs/22 §8, "Node text width and align, as built"): the keys a
 * node's lines and box depend on as TikZ applies them (`text width`, `align`, the minimum sizes,
 * the inner sep), read from its own option list and from what it inherits; a text set in place with
 * a line break; the text width taken away without losing the lines.
 *
 * What TikZ does with `\\` in a node (pgf 3.1, tikz.code.tex, checked by typesetting in
 * test/nodetext.test.ts): with `text width` the text is set in a minipage of that width, which
 * breaks lines at `\\` and where the words no longer fit (ragged right unless `align` says
 * otherwise); with `align` and no text width, `\\` ends a line of an `\halign` and the node is as
 * wide as its widest line; with neither (or `align=none`), the text is one `\hbox`, where LaTeX's
 * `\\` breaks nothing: the words either side of it run together on one line, and the blank after it
 * is lost, with no error.
 */
import { UNIT } from './geometry.ts';
import { optionsOf, replaceOption, setNodeText, setOption, type Replacement } from './edit.ts';
import type { NamedStyle } from './named.ts';
import { flatItems, parseOptions, type NodeSpec, type Option, type Options, type Picture, type Statement } from './parse.ts';
import { fieldOf, setStyle, styleOf } from './style.ts';

/** Where a key in force on a node comes from. */
export interface KeySource {
  /** Its value as written (braces round it taken off), or null for a key without one. */
  value: string | null;
  /** Written in the node's own option list (not through a style named there). */
  own: boolean;
  /** Where, in words: `its own options`, `the picture`, `a scope`, `the path`, `every node`, `style box`. */
  from: string;
}

/** The keys a node's lines and box depend on, as in force on it (null: TikZ's default). */
export interface NodeTextKeys {
  textWidth: KeySource | null;
  align: KeySource | null;
  /** `minimum width`, or `minimum size`, whichever comes last. */
  minWidth: KeySource | null;
  minHeight: KeySource | null;
  /** `inner xsep`, or `inner sep`, whichever comes last. */
  innerXsep: KeySource | null;
  innerYsep: KeySource | null;
}

interface Found {
  key: string;
  value: string | null;
  own: boolean;
  from: string;
}

const norm = (k: string): string => k.replace(/\s+/g, ' ').trim();
const unbrace = (v: string): string => {
  const t = v.trim();
  return t.startsWith('{') && t.endsWith('}') ? t.slice(1, -1).trim() : t;
};

/** The entries of a key list given as text (`draw, text width=3cm`). */
function entriesOfText(s: string): Array<{ key: string; value: string | null }> {
  const t = `[${s}]`;
  const list = parseOptions(t, 0);
  return (list?.list ?? []).map((o) => ({ key: norm(o.key), value: o.value ? t.slice(o.value.from, o.value.to).trim() : null }));
}

const entriesOfList = (text: string, list: Options | undefined): Array<{ key: string; value: string | null }> =>
  (list?.list ?? []).map((o: Option) => ({ key: norm(o.key), value: o.value ? text.slice(o.value.from, o.value.to).trim() : null }));

/**
 * The keys in force on a node, in TeX's order: the picture's options, its scopes', the path's
 * before the node (and a to-path's for a node on it), then, as TikZ starts the node, `every node`
 * (with what scopes add to it by `nodes={…}`), then the node's own lists. A named style in any of
 * them is opened where it is named (one without arguments; at most eight deep).
 */
function keysInForce(text: string, pic: Picture, st: Statement, spec: NodeSpec, styles: readonly NamedStyle[]): Found[] {
  const byName = new Map(styles.map((s) => [s.name, s]));
  const out: Found[] = [];
  const add = (entries: ReadonlyArray<{ key: string; value: string | null }>, own: boolean, from: string, depth = 0): void => {
    for (const e of entries) {
      if (e.key.includes('/.')) continue;
      if (e.key === 'nodes') continue;
      const named = e.value === null ? byName.get(e.key) : undefined;
      if (named && !named.automatic && named.args === 0 && depth < 8) {
        add(named.entries.flatMap(entriesOfText), false, `style ${named.name}`, depth + 1);
        continue;
      }
      out.push({ key: e.key, value: e.value === null ? null : unbrace(e.value), own, from });
    }
  };
  // (by its place: the statement may come from another parse of the same text)
  const scopes = flatItems(pic.items).find((x) => x.item === st || (x.item.kind === 'statement' && x.item.span.from === st.span.from && x.item.span.to === st.span.to))?.scopes ?? [];
  const outer: Array<{ list: Options | undefined; from: string }> = [{ list: pic.options, from: 'the picture' }, ...scopes.map((sc) => ({ list: sc.options, from: 'a scope' }))];
  // the path's own lists before the node (`\node[…]`'s list is the node's, not the path's)
  const own = new Set<Options | undefined>([optionsOf(spec).list, spec.options2]);
  const at = st.ops.findIndex((o) => o === spec || ((o.kind === 'line' || o.kind === 'curve' || o.kind === 'to') && o.nodes.includes(spec)));
  st.ops.forEach((o, k) => {
    if (o.kind === 'options' && k < at && !own.has(o)) outer.push({ list: o, from: 'the path' });
  });
  const on = st.ops[at];
  if (on?.kind === 'to' && on.options) outer.push({ list: on.options, from: 'the path' });
  for (const l of outer) add(entriesOfList(text, l.list), false, l.from);
  // as the node starts: every node, then what `nodes={…}` added to it, in order
  const every = byName.get('every node');
  if (every) add(every.entries.flatMap(entriesOfText), false, 'every node');
  for (const l of outer) for (const e of entriesOfList(text, l.list)) if (e.key === 'nodes' && e.value) add(entriesOfText(unbrace(e.value)), false, l.from);
  for (const l of [optionsOf(spec).list, spec.options2]) add(entriesOfList(text, l), true, 'its own options');
  return out;
}

/** A statement's own node: `\node …`'s (null for another statement). */
export function ownNode(st: Statement): NodeSpec | null {
  const first = st.ops[0];
  return st.command === 'node' && first?.kind === 'nodespec' && first.wordSpan === null ? first : null;
}

/** The keys a node's lines and box depend on, as in force on it (`spec`: a node of `st`; its own node when left out). */
export function nodeTextKeys(text: string, pic: Picture, st: Statement, styles: readonly NamedStyle[] = [], spec: NodeSpec | null = ownNode(st)): NodeTextKeys {
  const none: NodeTextKeys = { textWidth: null, align: null, minWidth: null, minHeight: null, innerXsep: null, innerYsep: null };
  if (!spec) return none;
  const found = keysInForce(text, pic, st, spec, styles);
  const last = (...keys: string[]): KeySource | null => {
    for (let i = found.length - 1; i >= 0; i--) {
      const f = found[i]!;
      if (keys.includes(f.key)) return { value: f.value, own: f.own, from: f.from };
    }
    return null;
  };
  return {
    textWidth: last('text width'),
    align: last('align'),
    minWidth: last('minimum width', 'minimum size'),
    minHeight: last('minimum height', 'minimum size'),
    innerXsep: last('inner xsep', 'inner sep'),
    innerYsep: last('inner ysep', 'inner sep'),
  };
}

/** `\\` breaks the node's lines: it has a text width, or an align other than `none`. */
export function breaksLines(k: Pick<NodeTextKeys, 'textWidth' | 'align'>): boolean {
  return k.textWidth !== null || (k.align !== null && k.align.value !== null && k.align.value !== 'none');
}

/** How many `\\` a node's text has (a control symbol: `\\\\` is two, `\%` none). */
export function lineBreaks(t: string): number {
  let n = 0;
  for (let i = 0; i < t.length; i++) {
    if (t[i] !== '\\') continue;
    if (t[i + 1] === '\\') n++;
    i++;
  }
  return n;
}

/**
 * A node's text set in place to `value` (the canvas's text field). When it has more `\\` than
 * before and neither `align` nor `text width` is in force on the node, `align=center` goes in the
 * node's own options in the same change: without one of them TikZ runs the lines together.
 */
export function setNodeTextBreaking(text: string, pic: Picture, st: Statement, spec: NodeSpec, value: string, styles: readonly NamedStyle[] = []): { reps: Replacement[]; aligned: boolean } {
  const reps = setNodeText(text, spec, value);
  if (!spec.text) return { reps, aligned: false };
  const before = text.slice(spec.text.inner.from, spec.text.inner.to);
  if (lineBreaks(value) <= lineBreaks(before) || breaksLines(nodeTextKeys(text, pic, st, styles, spec))) return { reps, aligned: false };
  const owner = ownNode(st) === spec ? st : spec;
  return { reps: [...reps, ...setOption(text, owner, 'align', 'center')], aligned: true };
}

/**
 * The node's own text width taken away. When its text has `\\` and no `align` is in force, the
 * key becomes `align=left` in the same change, so that its lines stay apart (a text width's lines
 * are ragged right). `{why}` when there is nothing of its own to take away, or it cannot be changed.
 */
export function clearTextWidth(text: string, pic: Picture, st: Statement, styles: readonly NamedStyle[] = []): { reps: Replacement[]; aligned: boolean } | { why: string } {
  const spec = ownNode(st);
  if (!spec) return { why: 'Only a \\node has a text width here' };
  const k = nodeTextKeys(text, pic, st, styles, spec);
  if (!k.textWidth) return { why: 'It has no text width' };
  if (!k.textWidth.own) return { why: `Its text width (${k.textWidth.value ?? ''}) comes from ${k.textWidth.from}: it has none of its own to take away` };
  const field = styleOf(text, st).find((f) => f.field === 'textWidth');
  if (!field?.editable) return { why: field?.why ?? 'Its text width cannot be changed here' };
  const keepLines = spec.text !== undefined && lineBreaks(text.slice(spec.text.inner.from, spec.text.inner.to)) > 0 && !breaksLines({ textWidth: null, align: k.align });
  const own = (optionsOf(st).list?.list ?? []).filter((o) => fieldOf(o) === 'textWidth');
  if (keepLines && own.length === 1) return { reps: replaceOption(text, own[0]!, 'align=left'), aligned: true };
  const reps = setStyle(text, st, 'textWidth', null);
  return reps === null ? { why: 'Its text width cannot be changed here' } : { reps, aligned: false };
}

/** A TeX length in pt (`em`: the font's em, for `em` and `ex`); null for what is not a plain length (`\linewidth`, an expression). */
export function lengthPt(s: string, em = 10): number | null {
  const m = /^\s*(-?\d*\.?\d+)\s*(pt|mm|cm|in|bp|pc|dd|cc|sp|em|ex)\s*$/.exec(s);
  if (!m) return null;
  const per = m[2] === 'em' ? em : m[2] === 'ex' ? 0.430555 * em : UNIT[m[2]!]!;
  return Number(m[1]) * per;
}
