/**
 * A statement's style as the Inspector shows it (docs/22 §5, the style panel): colour, line width,
 * dash, arrow tips, fill, opacity, rounded corners, a pattern and its colour, a shading, and for a
 * node its shape (with a polygon's sides or a star's points), inner sep, minimum size, text width and align, read from the keys of the
 * statement's own option list (the bracket after the command, or a `\node`'s), and set there as a
 * person would: a value replaced where its key is, a key added at the end of the list (so that it
 * wins over a style named before it), keys removed with their commas. A field is read only when
 * another option list of the statement (later in the path, on an edge or a node in it) sets the
 * same thing: the editor would change the first and TeX would use the other.
 */
import type { Replacement } from './edit.ts';
import { optionsOf } from './edit.ts';
import type { Option, Options, Statement } from './parse.ts';

export type StyleField = 'color' | 'width' | 'dash' | 'arrows' | 'fill' | 'opacity' | 'corners' | 'shape' | 'sides' | 'innerSep' | 'minSize' | 'textWidth' | 'align' | 'pattern' | 'patternColor';

export interface StyleValue {
  field: StyleField;
  /** What the statement's own list says (a key's text, or a value), or null: not set there (TikZ's default, or a style's). */
  value: string | null;
  editable: boolean;
  /** Why it is read only (one line). */
  why?: string;
}

/** xcolor's base colours. */
export const COLOURS: readonly string[] = ['black', 'darkgray', 'gray', 'lightgray', 'white', 'red', 'orange', 'brown', 'yellow', 'olive', 'lime', 'green', 'teal', 'cyan', 'blue', 'violet', 'purple', 'magenta', 'pink'];
export const WIDTHS: readonly string[] = ['ultra thin', 'very thin', 'thin', 'semithick', 'thick', 'very thick', 'ultra thick'];
export const DASHES: readonly string[] = ['solid', 'dashed', 'densely dashed', 'loosely dashed', 'dotted', 'densely dotted', 'loosely dotted', 'dash dot', 'densely dash dot', 'loosely dash dot', 'dash dot dot'];
/** Tips that need no library (TikZ's own `>`, which a picture's `>=` may change). */
export const ARROWS: readonly string[] = ['->', '<-', '<->'];
/** arrows.meta's tips (Apply adds the library; packages/tikz libraries.ts). */
export const META_ARROWS: readonly string[] = ['-Stealth', 'Stealth-', 'Stealth-Stealth', '-Latex', 'Latex-Latex', '-To', '-Circle', '|-|'];
/** Every tip the style panel offers. */
export const ALL_ARROWS: readonly string[] = [...ARROWS, ...META_ARROWS];
export const CORNERS: readonly string[] = ['rounded corners', 'rounded corners=1pt', 'rounded corners=2pt', 'rounded corners=4pt', 'rounded corners=8pt'];
/** A node's shapes: TikZ's own rectangle and circle; shapes.geometric's; shapes.misc's rounded rectangle. */
export const SHAPES: readonly string[] = ['rectangle', 'circle', 'ellipse', 'diamond', 'regular polygon', 'star', 'trapezium', 'isosceles triangle', 'rounded rectangle'];
/** The patterns library's patterns. */
export const PATTERNS: readonly string[] = ['horizontal lines', 'vertical lines', 'north east lines', 'north west lines', 'grid', 'crosshatch', 'dots', 'crosshatch dots', 'fivepointed stars', 'sixpointed stars', 'bricks', 'checkerboard'];
/** A length as the style panel takes one: `3pt`, `1.5mm`, `0.5em`. */
const isLength = (s: string): boolean => /^\d*\.?\d+\s*(?:pt|mm|cm|em|ex|bp|in)$/.test(s);
/** A text width as the Inspector takes one: a length, or a part of the line's width (`0.4\linewidth`, `\textwidth`). */
export const isTextWidth = (s: string): boolean => isLength(s) || /^(?:\d*\.?\d+\s*)?\\(?:linewidth|textwidth|columnwidth|hsize)$/.test(s);
/**
 * TikZ's `align` choices the Inspector offers (TikZ's own words). With `text width` they align the
 * lines TeX breaks; without it, they make `\\` break lines, the node as wide as its widest line.
 */
export const ALIGNS: readonly string[] = ['left', 'center', 'right', 'justify'];

/** A colour as xcolor writes one, without braces or macros: `red`, `ink!40`, `red!50!black`. */
export const isColour = (s: string): boolean => /^[A-Za-z][A-Za-z0-9.]*(?:!\d{1,3}(?:\.\d+)?(?:![A-Za-z][A-Za-z0-9.]*)?)*$/.test(s);
const knownColour = (s: string): boolean => isColour(s) && (COLOURS.includes(s) || s.includes('!'));

/** An option without `=` that TikZ reads as arrow tips: a `-` outside braces, no blank outside them. */
function isArrowSpec(key: string): boolean {
  if (WIDTHS.includes(key) || DASHES.includes(key)) return false;
  let depth = 0;
  let dash = false;
  for (const c of key) {
    if (c === '{' || c === '[') depth++;
    else if (c === '}' || c === ']') depth--;
    else if (depth === 0 && /\s/.test(c)) return false;
    else if (depth === 0 && c === '-') dash = true;
  }
  return dash && /^[-<>|()[\]{}A-Za-z0-9.=, ]+$/.test(key);
}

/**
 * Which field an option sets, if any. `colours`: the document's colour names (colours.ts
 * `documentColours`), so that a bare colour of its own (`ink`, `ink!40`) is the stroke's, as TikZ
 * takes any defined colour as a key; without them only xcolor's base names and mixes are.
 */
export function fieldOf(o: Option, colours?: ReadonlySet<string>): StyleField | null {
  const k = o.key;
  if (o.value) {
    if (k === 'color' || k === 'draw') return 'color';
    if (k === 'line width') return 'width';
    if (k === 'dash pattern' || k === 'dash') return 'dash';
    if (k === 'arrows') return 'arrows';
    if (k === 'fill') return 'fill';
    if (k === 'opacity' || k === 'draw opacity' || k === 'fill opacity') return 'opacity';
    if (k === 'rounded corners') return 'corners';
    if (k === 'shape') return 'shape';
    if (k === 'regular polygon sides' || k === 'star points') return 'sides';
    if (k === 'inner sep') return 'innerSep';
    if (k === 'minimum size') return 'minSize';
    if (k === 'text width') return 'textWidth';
    if (k === 'align') return 'align';
    if (k === 'pattern') return 'pattern';
    if (k === 'pattern color') return 'patternColor';
    return null;
  }
  if (k === 'rounded corners' || k === 'sharp corners') return 'corners';
  if (SHAPES.includes(k)) return 'shape';
  if (WIDTHS.includes(k)) return 'width';
  if (DASHES.includes(k)) return 'dash';
  if (k === 'fill') return 'fill';
  if (knownColour(k) || (colours && isColour(k) && colours.has(k.split('!')[0]!))) return 'color';
  if (isArrowSpec(k)) return 'arrows';
  return null;
}

/** Every option list of a statement other than its own (later in the path, on edges and nodes in it). */
function otherLists(st: Statement, own: Options | undefined): Options[] {
  const out: Options[] = [];
  const node = (n: { options?: Options; options2?: Options }): void => {
    for (const o of [n.options, n.options2]) if (o && o !== own) out.push(o);
  };
  for (const op of st.ops) {
    if (op.kind === 'options' && op !== own) out.push(op);
    else if (op.kind === 'nodespec') node(op);
    else if (op.kind === 'line' || op.kind === 'curve') op.nodes.forEach(node);
    else if (op.kind === 'to') {
      if (op.options) out.push(op.options);
      op.nodes.forEach(node);
    } else if (op.kind === 'shape' && op.options) out.push(op.options);
  }
  return out;
}

/** The fields the Inspector shows for a statement, in order. */
export function fieldsFor(st: Statement): StyleField[] {
  if (st.command === 'coordinate') return [];
  if (st.command === 'node') return ['color', 'width', 'dash', 'fill', 'pattern', 'patternColor', 'opacity', 'corners', 'shape', 'sides', 'innerSep', 'minSize', 'textWidth', 'align'];
  return ['color', 'width', 'dash', 'arrows', 'fill', 'pattern', 'patternColor', 'opacity', 'corners'];
}

/** A statement's style, field by field (`colours`: the document's colour names, as for `fieldOf`). */
export function styleOf(text: string, st: Statement, colours?: ReadonlySet<string>): StyleValue[] {
  const own = optionsOf(st).list;
  const elsewhere = new Set(otherLists(st, own).flatMap((l) => l.list.map((o) => fieldOf(o, colours))));
  return fieldsFor(st).map((field) => {
    const found = (own?.list ?? []).filter((o) => fieldOf(o, colours) === field);
    // `draw=` with a colour is the stroke's colour, before a bare colour key
    const shown = field === 'color' ? (found.find((o) => o.key === 'draw') ?? found.find((o) => o.key === 'color') ?? found[0]) : found[0];
    let value: string | null = shown ? (shown.value ? text.slice(shown.value.from, shown.value.to) : shown.key) : null;
    if (field === 'fill' && shown && !shown.value) value = 'fill';
    // `rounded corners=2pt` is one choice: the option whole
    if (field === 'corners' && shown) value = text.slice(shown.span.from, shown.span.to).replace(/\s*=\s*/, '=');
    const v: StyleValue = { field, value, editable: true };
    if (elsewhere.has(field)) Object.assign(v, { editable: false, why: 'set again later in the statement, which TeX uses: change it in the source' });
    else if (field === 'fill' && (st.command === 'fill' || st.command === 'filldraw')) Object.assign(v, { value: value ?? `\\${st.command}`, editable: false, why: `\\${st.command} fills with the colour` });
    else if (field === 'dash' && shown?.value) Object.assign(v, { editable: true, why: 'a dash pattern of its own' });
    else if (field === 'sides' && !sidesKey(text, st)) Object.assign(v, { editable: false, why: 'for a regular polygon or a star' });
    return v;
  });
}

/**
 * Set a field in a statement's own option list (`null`: TikZ's default, the keys removed). Null when
 * the value is not one the field takes, or the field is read only. `colours`: the document's colour
 * names, as for `fieldOf` (a stroke `ink` then replaces a bare `ink` rather than adding to it).
 */
export function setStyle(text: string, st: Statement, field: StyleField, value: string | null, colours?: ReadonlySet<string>): Replacement[] | null {
  const cur = styleOf(text, st, colours).find((f) => f.field === field);
  if (!cur || !cur.editable) return null;
  const { list, at } = optionsOf(st);
  const all = list?.list ?? [];
  let matches = all.filter((o) => fieldOf(o, colours) === field);
  let entry: string | null;
  switch (field) {
    case 'color': {
      if (value !== null && !isColour(value)) return null;
      const draw = matches.find((o) => o.key === 'draw' && o.value);
      const color = matches.find((o) => o.key === 'color' && o.value);
      const target = draw ?? color;
      if (target && value !== null) return target.value && text.slice(target.value.from, target.value.to) === value ? [] : [{ from: target.value!.from, to: target.value!.to, insert: value }];
      // `draw=` keeps drawing when its colour goes: only bare colours and `color=` are removed
      if (value === null) matches = matches.filter((o) => o.key !== 'draw');
      entry = value;
      break;
    }
    case 'width':
      if (value !== null && !WIDTHS.includes(value)) return null;
      entry = value;
      break;
    case 'dash':
      if (value !== null && !DASHES.includes(value)) return null;
      entry = value;
      break;
    case 'arrows':
      if (value !== null && !ALL_ARROWS.includes(value)) return null;
      entry = value;
      break;
    case 'corners':
      if (value !== null && !CORNERS.includes(value) && value !== 'sharp corners') return null;
      entry = value === 'sharp corners' ? null : value;
      break;
    case 'shape':
      if (value !== null && !SHAPES.includes(value)) return null;
      entry = value === 'rectangle' ? null : value;
      break;
    case 'sides': {
      const key = sidesKey(text, st);
      if (!key || (value !== null && !(/^\d{1,2}$/.test(value) && Number(value) >= 3 && Number(value) <= 30))) return null;
      entry = value === null ? null : `${key}=${value}`;
      break;
    }
    case 'innerSep':
    case 'minSize':
      if (value !== null && !isLength(value)) return null;
      entry = value === null ? null : `${field === 'innerSep' ? 'inner sep' : 'minimum size'}=${value}`;
      break;
    case 'textWidth':
      if (value !== null && !isTextWidth(value)) return null;
      entry = value === null ? null : `text width=${value}`;
      break;
    case 'align':
      if (value !== null && !ALIGNS.includes(value)) return null;
      entry = value === null ? null : `align=${value}`;
      break;
    case 'pattern':
      if (value !== null && !PATTERNS.includes(value)) return null;
      entry = value === null ? null : `pattern=${value}`;
      break;
    case 'patternColor':
      if (value !== null && !isColour(value)) return null;
      entry = value === null ? null : `pattern color=${value}`;
      break;
    case 'fill':
      if (value !== null && !isColour(value)) return null;
      entry = value === null ? null : `fill=${value}`;
      break;
    case 'opacity': {
      if (value !== null && !(/^(?:0?\.\d+|0|1(?:\.0*)?)$/.test(value) && Number(value) <= 1)) return null;
      entry = value === null || Number(value) === 1 ? null : `opacity=${value}`;
      // only the one key: the draw and fill opacities of their own stay
      matches = matches.filter((o) => o.key === 'opacity');
      break;
    }
  }
  return editList(text, list, all, matches, entry, at);
}

/**
 * The keys `matches` of `list` made into `entry` (the first replaced, the others removed), or
 * removed (`entry` null); `entry` added at the end when there are none (a list made at `at`).
 */
function editList(text: string, list: Options | undefined, all: readonly Option[], matches: readonly Option[], entry: string | null, at: number): Replacement[] {
  if (matches.length === 0) {
    if (entry === null) return [];
    if (!list) return [{ from: at, to: at, insert: `[${entry}]` }];
    const last = all[all.length - 1];
    if (!last) return [{ from: list.span.from + 1, to: list.span.to - 1, insert: entry }];
    const sep = /,\s/.test(text.slice(list.span.from, list.span.to)) || all.length === 1 ? ', ' : ',';
    return [{ from: last.span.to, to: last.span.to, insert: `${sep}${entry}` }];
  }
  const out: Replacement[] = [];
  const kept = new Set(all.filter((o) => !matches.includes(o)));
  if (entry !== null) {
    const first = matches[0]!;
    if (text.slice(first.span.from, first.span.to) !== entry) out.push({ from: first.span.from, to: first.span.to, insert: entry });
    kept.add(first);
  }
  if (kept.size === 0) return [{ from: list!.span.from, to: list!.span.to, insert: '' }];
  let seenKept = false;
  all.forEach((o, i) => {
    if (kept.has(o)) {
      seenKept = true;
      return;
    }
    // before the first kept key a key goes with the comma after it, after one with the comma before it
    if (seenKept) out.push({ from: all[i - 1]!.span.to, to: o.span.to, insert: '' });
    else out.push({ from: o.span.from, to: all[i + 1]!.span.from, insert: '' });
  });
  return out;
}

/** The key a node's shape takes its count by (`regular polygon sides`, `star points`), or null for another shape. */
function sidesKey(text: string, st: Statement): string | null {
  const own = optionsOf(st).list?.list ?? [];
  const shape = own.filter((o) => fieldOf(o) === 'shape').map((o) => (o.value ? text.slice(o.value.from, o.value.to).trim() : o.key))[0];
  return shape === 'regular polygon' ? 'regular polygon sides' : shape === 'star' ? 'star points' : null;
}

// ---------------------------------------------------------------- shadings

/**
 * A shading: an axis shading from top to bottom (`top color`, `bottom color`) or from left to right
 * (`left color`, `right color`), with an optional `middle color`; or a ball (`ball color`); with an
 * optional `shading angle` (degrees).
 */
export interface Shading {
  kind: 'vertical' | 'horizontal' | 'ball';
  /** The top or left colour (the ball's for `ball`). */
  from: string;
  /** The bottom or right colour (unused for `ball`). */
  to?: string | null;
  middle?: string | null;
  angle?: string | null;
}

const SHADING_KEYS = new Set(['top color', 'bottom color', 'left color', 'right color', 'middle color', 'ball color', 'shading angle', 'shading', 'inner color', 'outer color']);

/** A statement's shading as its own option list writes it; why it is read only when it is one the panel does not write. */
export function shadingOf(text: string, st: Statement): { shading: Shading | null; editable: boolean; why?: string } {
  const own = optionsOf(st).list?.list ?? [];
  const keys = new Map<string, string>();
  for (const o of own) if (SHADING_KEYS.has(o.key) && o.value) keys.set(o.key, text.slice(o.value.from, o.value.to).trim());
  const elsewhere = otherLists(st, optionsOf(st).list).some((l) => l.list.some((o) => SHADING_KEYS.has(o.key)));
  if (elsewhere) return { shading: null, editable: false, why: 'set again later in the statement, which TeX uses: change it in the source' };
  if (keys.has('inner color') || keys.has('outer color') || (keys.has('shading') && !['axis', 'ball'].includes(keys.get('shading')!))) {
    return { shading: null, editable: false, why: 'a shading of its own (radial, or named): change it in the source' };
  }
  const angle = keys.get('shading angle') ?? null;
  if (keys.has('ball color')) return { shading: { kind: 'ball', from: keys.get('ball color')!, angle }, editable: true };
  const middle = keys.get('middle color') ?? null;
  if (keys.has('left color') || keys.has('right color')) return { shading: { kind: 'horizontal', from: keys.get('left color') ?? 'white', to: keys.get('right color') ?? 'white', middle, angle }, editable: true };
  if (keys.has('top color') || keys.has('bottom color') || middle) return { shading: { kind: 'vertical', from: keys.get('top color') ?? 'white', to: keys.get('bottom color') ?? 'white', middle, angle }, editable: true };
  return { shading: null, editable: true };
}

/** A shading's keys, in the order a person writes them. */
export function shadingEntries(s: Shading): string[] | null {
  const colours = [s.from, s.to, s.middle].filter((c): c is string => typeof c === 'string');
  if (!colours.every(isColour) || (s.angle && !/^-?\d{1,3}(?:\.\d+)?$/.test(s.angle))) return null;
  const out: string[] = [];
  if (s.kind === 'ball') out.push(`ball color=${s.from}`);
  else {
    const [a, b] = s.kind === 'vertical' ? ['top', 'bottom'] : ['left', 'right'];
    out.push(`${a} color=${s.from}`);
    if (s.middle) out.push(`middle color=${s.middle}`);
    out.push(`${b} color=${s.to ?? 'white'}`);
  }
  if (s.angle && Number(s.angle) !== 0) out.push(`shading angle=${s.angle}`);
  return out;
}

/**
 * Set a statement's shading (null: removed). Only the shading's keys change; a plain `fill=` stays
 * unless `replaceFill` (the user chose to replace it). Null when read only or not valid.
 */
export function setShading(text: string, st: Statement, s: Shading | null, replaceFill = false): Replacement[] | null {
  if (!shadingOf(text, st).editable) return null;
  const entries = s === null ? [] : shadingEntries(s);
  if (entries === null) return null;
  const { list, at } = optionsOf(st);
  const all = list?.list ?? [];
  const fill = replaceFill && s !== null && !(st.command === 'fill' || st.command === 'filldraw');
  const matches = all.filter((o) => SHADING_KEYS.has(o.key) || (fill && fieldOf(o) === 'fill'));
  const sep = list && (/,\s/.test(text.slice(list.span.from, list.span.to)) || all.length <= 1) ? ', ' : list ? ',' : ', ';
  return editList(text, list, all, matches, entries.length ? entries.join(sep) : null, at);
}
