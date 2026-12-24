/**
 * The document's colours (docs/22 §5, "Colours"): what a colour picker offers and how each colour
 * looks. Read from the paper's preamble (and the picture): xcolor's base colours, the name sets its
 * options load (dvipsnames, svgnames, x11names), and the document's own `\definecolor`,
 * `\providecolor`, `\colorlet`, `\definecolorset`, `\providecolorset` and `\definecolors`, in the
 * order TeX reads them. Each colour gets its value in xcolor's core model and an RGB value for
 * display, computed by xcolor's own rules (its manual, §2.3.2 and §6; xcolor.sty): a definition's
 * model chosen from a model list by the target model, integer models made core, mixes `a!p!b`
 * computed in the first colour's model (the second converted to it, unless the first is gray, which
 * is converted to the second's), an incomplete mix ending in white, the complement of `-a`, and the
 * conversions of xcolor's table 8 (cmyk to rgb through cmy). A target model (a package option, or
 * `\selectcolormodel`) converts each colour as it is defined.
 *
 * The text is a document's: it never throws, and its work is bounded (at most `MAX_OWN` colours of
 * the document's own, `MAX_STEPS` steps in an expression).
 */
import { BASE_COLOURS, DVIPS_NAMES, SVG_NAMES, X11_NAMES } from './colour-names.ts';
import type { Picture, Span } from './parse.ts';

export type ColourModel = 'rgb' | 'cmy' | 'cmyk' | 'hsb' | 'gray';

/** A colour in one of xcolor's core models, its numbers in [0,1]. */
export interface ColourValue {
  model: ColourModel;
  values: number[];
}

export type ColourSource = 'base' | 'dvipsnames' | 'svgnames' | 'x11names' | 'preamble' | 'picture';

export interface DocColour {
  name: string;
  source: ColourSource;
  /**
   * For the document's own: the command (`definecolor`, `providecolor`, `colorlet`,
   * `definecolorset`, `providecolorset`, `definecolors`), its span in the text it was read from
   * (the preamble or the picture), and the definition as written (`{RGB}{30,60,110}`, `ink!20`).
   */
  command?: string;
  span?: Span;
  definition?: string;
  value: ColourValue | null;
  /** In [0,1]: xcolor's conversion to rgb. */
  rgb: [number, number, number] | null;
  /** `#1e3c6e`. */
  hex: string | null;
  /** Why there is no value (one line). */
  why?: string;
  /** Why TikZ cannot draw with it, when it cannot: pgf has no hsb colours ("Unsupported color model"). */
  cannotDraw?: string;
}

export interface Palette {
  /**
   * The list a colour picker shows: the document's own first (the preamble's, then the picture's,
   * in order), then the name sets loaded (in the order loaded), then xcolor's base colours. A name
   * defined twice appears once, with its last definition.
   */
  colours: DocColour[];
  /** The name sets loaded (`dvipsnames`; `svgnames*` when only prepared, whose colours `\definecolors` must name). */
  sets: string[];
  /** xcolor's target model (a package option or `\selectcolormodel`, as last set), null for natural. */
  target: ColourModel | null;
}

/** The most colours of the document's own read (definitions past it are left out). */
export const MAX_OWN = 2000;
/** The most mixing steps (`!p!name`) of one expression, and the longest expression read. */
export const MAX_STEPS = 32;
const MAX_EXPR = 400;

const CORE: readonly ColourModel[] = ['rgb', 'cmy', 'cmyk', 'hsb', 'gray'];
/** Models a definition may be written in (xcolor's numerical models; `named` is an alias). */
type NumModel = ColourModel | 'RGB' | 'HTML' | 'HSB' | 'Gray' | 'Hsb' | 'tHsb' | 'wave';
const NUM_MODELS: ReadonlySet<string> = new Set(['rgb', 'cmy', 'cmyk', 'hsb', 'gray', 'RGB', 'HTML', 'HSB', 'Gray', 'Hsb', 'tHsb', 'wave']);
/** Target models (package options and `\selectcolormodel`). */
type Target = ColourModel | 'RGB' | 'HTML' | 'HSB' | 'Gray';
const TARGETS: ReadonlySet<string> = new Set(['rgb', 'cmy', 'cmyk', 'hsb', 'gray', 'RGB', 'HTML', 'HSB', 'Gray']);
/** xcolor's defaults: \rangeRGB, \rangeHSB, \rangeGray, \rangeHsb, \rangetHsb. */
const RANGE_RGB = 255;
const RANGE_HSB = 240;
const RANGE_GRAY = 15;
const RANGE_HSB_DEG = 360;
const RANGE_THSB: ReadonlyArray<[number, number]> = [[0, 0], [60, 30], [120, 60], [180, 120], [210, 180], [240, 240], [360, 360], [361, 361]];

const SETS = ['dvipsnames', 'svgnames', 'x11names'] as const;
type SetName = (typeof SETS)[number];

const clamp = (x: number): number => (x < 0 ? 0 : x > 1 ? 1 : x);
const width = (m: ColourModel): number => (m === 'cmyk' ? 4 : m === 'gray' ? 1 : 3);

// ---------------------------------------------------------------- conversions (xcolor's §6.3)

function rgbToHsb(v: readonly number[]): number[] {
  const [r, g, b] = v as [number, number, number];
  // xcolor's second method (eq. 42-44): i from the three comparisons, then Φ
  const i = (g > r ? 0 : 4) + (b > g ? 0 : 2) + (r > b ? 0 : 1);
  const phi = (x: number, y: number, z: number, u: number, v: number): number[] => {
    const d = x - z;
    const hue = (u * d + v * (x - y)) / (6 * d);
    return [hue > 1 ? 1 : hue, d / x, x];
  };
  switch (i) {
    case 1:
      return phi(b, g, r, 3, 1);
    case 2:
      return phi(g, r, b, 1, 1);
    case 3:
      return phi(g, b, r, 3, -1);
    case 4:
      return phi(r, b, g, 5, 1);
    case 5:
      return phi(b, r, g, 5, -1);
    case 6:
      return phi(r, g, b, 1, -1);
    default:
      return [0, 0, b];
  }
}

function hsbToRgb([h, s, b]: number[]): number[] {
  const six = 6 * h!;
  const i = Math.min(6, Math.max(0, Math.floor(six)));
  let f = six - i;
  if (i % 2 === 0) f = 1 - f;
  const F = [[0, f, 1], [f, 0, 1], [1, 0, f], [1, f, 0], [f, 1, 0], [0, 1, f], [0, f, 1]][i]!;
  return F.map((x) => clamp(b! * (1 - s! * x)));
}

function cmyToCmyk([c, m, y]: number[]): number[] {
  // undercolour removal and black generation, linear with xcolor's default \adjustUCRBG {1,1,1,1}
  const k = Math.min(c!, m!, y!);
  return [clamp(c! - k), clamp(m! - k), clamp(y! - k), clamp(k)];
}

const cmykToCmy = ([c, m, y, k]: number[]): number[] => [c!, m!, y!].map((x) => clamp(x + k!));
const rgbToGray = ([r, g, b]: number[]): number => 0.3 * r! + 0.59 * g! + 0.11 * b!;
const flip = (v: readonly number[]): number[] => v.map((x) => 1 - x);

/** A colour in another core model, by xcolor's conversion pairs (its table 8). */
export function convertColour(v: ColourValue, to: ColourModel): ColourValue {
  const x = v.values;
  if (v.model === to) return { model: to, values: [...x] };
  const out = (values: number[]): ColourValue => ({ model: to, values });
  switch (v.model) {
    case 'rgb':
      if (to === 'cmy') return out(flip(x));
      if (to === 'cmyk') return out(cmyToCmyk(flip(x)));
      if (to === 'hsb') return out(rgbToHsb(x));
      return out([rgbToGray(x)]);
    case 'cmy':
      if (to === 'rgb') return out(flip(x));
      if (to === 'cmyk') return out(cmyToCmyk(x));
      if (to === 'gray') return out([1 - rgbToGray(x)]);
      return out(rgbToHsb(flip(x)));
    case 'cmyk': {
      if (to === 'gray') return out([1 - clamp(rgbToGray(x) + x[3]!)]);
      const cmy = cmykToCmy(x);
      if (to === 'cmy') return out(cmy);
      if (to === 'rgb') return out(flip(cmy));
      return out(rgbToHsb(flip(cmy)));
    }
    case 'hsb': {
      const rgb = hsbToRgb(x);
      if (to === 'rgb') return out(rgb);
      if (to === 'cmy') return out(flip(rgb));
      if (to === 'cmyk') return out(cmyToCmyk(flip(rgb)));
      return out([rgbToGray(rgb)]);
    }
    case 'gray': {
      const g = x[0]!;
      if (to === 'rgb') return out([g, g, g]);
      if (to === 'cmy') return out([1 - g, 1 - g, 1 - g]);
      if (to === 'cmyk') return out([0, 0, 0, 1 - g]);
      return out([0, 0, g]);
    }
  }
}

/** The complementary colour (xcolor §6.3: the vector's complement; cmyk through cmy; hsb by its lemma 3). */
function complement(v: ColourValue): ColourValue {
  if (v.model === 'cmyk') return { model: 'cmyk', values: cmyToCmyk(flip(cmykToCmy(v.values))) };
  if (v.model === 'hsb') {
    const [h, s, b] = v.values as [number, number, number];
    const hue = h < 0.5 ? h + 0.5 : h - 0.5;
    const bb = 1 - b * (1 - s);
    return { model: 'hsb', values: bb === 0 ? [hue, 0, 0] : [hue, (b * s) / bb, bb] };
  }
  return { model: v.model, values: flip(v.values) };
}

// ---------------------------------------------------------------- definitions

const NUMBER = /^[-+]?(?:\d+\.?\d*|\.\d+)$/;

/** A spec's numbers (separated by commas or blanks), or null. */
function numbers(spec: string, n: number): number[] | null {
  const parts = spec.trim().split(/[\s,]+/).filter(Boolean);
  if (parts.length !== n || !parts.every((p) => NUMBER.test(p))) return null;
  return parts.map(Number);
}

/** A number model's spec in its core model (xcolor's \XC@coremodel), or why not. */
function coreOf(model: NumModel, spec: string): ColourValue | string {
  const plain = (m: ColourModel): ColourValue | string => {
    const v = numbers(spec, width(m));
    return v ? { model: m, values: v.map(clamp) } : `not ${width(m)} plain numbers`;
  };
  switch (model) {
    case 'rgb':
    case 'cmy':
    case 'cmyk':
    case 'hsb':
    case 'gray':
      return plain(model);
    case 'RGB': {
      const v = numbers(spec, 3);
      return v ? { model: 'rgb', values: v.map((x) => clamp(x / RANGE_RGB)) } : 'not 3 plain numbers';
    }
    case 'HTML': {
      const m = /^\s*([0-9A-Fa-f]{6})\s*$/.exec(spec);
      if (!m) return 'not six hexadecimal digits';
      return { model: 'rgb', values: [0, 2, 4].map((i) => parseInt(m[1]!.slice(i, i + 2), 16) / 255) };
    }
    case 'HSB': {
      const v = numbers(spec, 3);
      return v ? { model: 'hsb', values: v.map((x) => clamp(x / RANGE_HSB)) } : 'not 3 plain numbers';
    }
    case 'Gray': {
      const v = numbers(spec, 1);
      return v ? { model: 'gray', values: [clamp(v[0]! / RANGE_GRAY)] } : 'not a plain number';
    }
    case 'Hsb': {
      const v = numbers(spec, 3);
      return v ? { model: 'hsb', values: [clamp(v[0]! / RANGE_HSB_DEG), clamp(v[1]!), clamp(v[2]!)] } : 'not 3 plain numbers';
    }
    case 'tHsb': {
      const v = numbers(spec, 3);
      if (!v) return 'not 3 plain numbers';
      // tHsb's hue to Hsb's, piecewise linear by \rangetHsb
      let hue = v[0]!;
      for (let k = 1; k < RANGE_THSB.length; k++) {
        const [x0, y0] = RANGE_THSB[k - 1]!;
        const [x1, y1] = RANGE_THSB[k]!;
        if (hue < x1) {
          hue = y0 + ((y1 - y0) / (x1 - x0)) * (hue - x0);
          break;
        }
      }
      return { model: 'hsb', values: [clamp(hue / RANGE_HSB_DEG), clamp(v[1]!), clamp(v[2]!)] };
    }
    case 'wave': {
      const v = numbers(spec, 1);
      if (!v) return 'not a plain number';
      const l = v[0]!;
      // xcolor's \XC@cnv@wave@hsb (Dan Bruton's algorithm); its slopes are TeX factors, in units of 2^-16
      const tex = (a: number): number => Math.round(a * 65536) / 65536;
      const part = (a: number, b: number, base: number, sign: number): number => base + sign * clamp(tex(a) * l + b);
      const h6 =
        l < 440 ? part(-0.0166667, 7.33333, 4, 1) : l < 490 ? part(0.02, -8.8, 4, -1) : l < 510 ? part(-0.05, 25.5, 2, 1) : l < 580 ? part(0.0142857, -7.28571, 2, -1) : l < 645 ? part(-0.0153846, 9.92308, 0, 1) : 0;
      const b = l < 420 ? clamp(tex(0.0175) * l - 6.35) : l > 700 ? clamp(tex(-0.00875) * l + 7.125) : 1;
      return { model: 'hsb', values: [clamp(h6 / 6), 1, b] };
    }
  }
}

/** A core value under a target model: converted, and for the integer targets rounded to their steps (and back to core). */
function toTarget(v: ColourValue, target: Target | null): ColourValue {
  if (target === null) return v;
  const round = (m: ColourModel, n: number): ColourValue => {
    const c = convertColour(v, m);
    return { model: m, values: c.values.map((x) => Math.floor(0.5 + n * x) / n) };
  };
  switch (target) {
    case 'RGB':
      return round('rgb', RANGE_RGB);
    case 'HTML':
      return round('rgb', 255);
    case 'HSB':
      return round('hsb', RANGE_HSB);
    case 'Gray':
      return round('gray', RANGE_GRAY);
    default:
      return convertColour(v, target);
  }
}

/**
 * A definition's value (\definecolor's model and spec lists, xcolor's \XC@getmodclr): the model
 * the target names in the list, else the first; `core:m1/m2` converts to `core` at once; then the
 * target model, then the core model. A string says why there is none.
 */
function defineValue(models: string, specs: string, target: Target | null, lookup: (name: string) => ColourValue | null): ColourValue | string {
  let list = models.trim();
  let core: ColourModel | null = null;
  const colon = list.indexOf(':');
  if (colon >= 0) {
    const c = list.slice(0, colon).trim();
    if (!(CORE as readonly string[]).includes(c)) return `unknown model ${c}`;
    core = c as ColourModel;
    list = list.slice(colon + 1);
  }
  const ms = list.split('/').map((m) => m.trim());
  const ss = specs.split('/');
  if (ms.length > 8) return 'more than eight models';
  let pos = target === null ? -1 : ms.indexOf(target);
  if (pos < 0) pos = 0;
  const model = ms[pos]!;
  const spec = ss[pos] ?? '';
  if (model === 'named') {
    // an alias of a colour already defined (xcolor's \XC@c@l@rlet)
    const v = lookup(spec.trim());
    return v ?? `no colour named ${spec.trim()}`;
  }
  if (!NUM_MODELS.has(model)) return model === 'ps' ? 'PostScript code' : `unknown model ${model}`;
  let v = coreOf(model as NumModel, spec);
  if (typeof v === 'string') return v;
  if (core) v = convertColour(v, core);
  return toTarget(v, target);
}

// ---------------------------------------------------------------- expressions (xcolor §2.3)

/** The value a mix takes for a name xcolor keeps ready in a model (\XC@clr@<model>@<name>): white everywhere, and in hsb gray and black with the current hue. */
function ready(model: ColourModel, name: string, cur: ColourValue): number[] | null {
  if (name === 'white') {
    if (model === 'rgb') return [1, 1, 1];
    if (model === 'cmy') return [0, 0, 0];
    if (model === 'cmyk') return [0, 0, 0, 0];
    if (model === 'gray') return [1];
    return [cur.values[0]!, 0, 1];
  }
  if (model === 'hsb' && name === 'gray') return [cur.values[0]!, 0, 0.5];
  if (model === 'hsb' && name === 'black') return [cur.values[0]!, 0, 0];
  return null;
}

type Lookup = (name: string) => ColourValue | null;

/** A standard expression: `-name!p1!name1!p2!…`; a string says why there is no value. */
function standard(expr: string, lookup: Lookup): ColourValue | string {
  let minus = 0;
  while (expr[minus] === '-') minus++;
  const rest = expr.slice(minus);
  if (rest.includes('!!')) return 'a colour series';
  const parts = rest.split('!');
  if ((parts.length - 1) / 2 > MAX_STEPS) return 'too many steps';
  const first = parts[0]!.trim();
  if (first === '' || first === '.') return first === '.' ? 'the current colour' : 'no colour';
  let cur = lookup(first);
  if (!cur) return `no colour named ${first}`;
  for (let i = 1; i < parts.length; i += 2) {
    const pText = parts[i]!.trim();
    const name = (parts[i + 1] ?? '').trim() || 'white';
    const p = pText === '' ? 100 : NUMBER.test(pText) ? Number(pText) : NaN;
    if (!(p >= 0 && p <= 100)) return `not a percentage: ${pText}`;
    if (p === 100) continue;
    if (p === 0) {
      const o = lookup(name);
      if (!o) return `no colour named ${name}`;
      cur = o;
      continue;
    }
    let other: number[] | null = ready(cur.model, name, cur);
    if (!other) {
      const o = lookup(name);
      if (!o) return `no colour named ${name}`;
      // the second is converted to the first's model, unless the first is gray (xcolor §2.3.2, note 4)
      if (cur.model === 'gray') cur = convertColour(cur, o.model);
      other = convertColour(o, cur.model).values;
    }
    const a: number[] = cur.values;
    const o: number[] = other;
    cur = { model: cur.model, values: a.map((x, k) => (p * x + (100 - p) * o[k]!) / 100) };
  }
  return minus % 2 === 1 ? complement(cur) : cur;
}

/** An extended expression `model,div:expr1,dec1;expr2,dec2;…` (xcolor §2.3.3), wrapped into [0,1] as xcolor does. */
function extended(expr: string, lookup: Lookup): ColourValue | string {
  const colon = expr.indexOf(':');
  const head = expr.slice(0, colon).split(',');
  const model = head[0]!.trim() as ColourModel;
  if (!CORE.includes(model)) return `unknown model ${model}`;
  const pairs = expr
    .slice(colon + 1)
    .split(';')
    .map((x) => x.trim())
    .filter(Boolean);
  if (pairs.length === 0 || pairs.length > MAX_STEPS) return pairs.length === 0 ? 'no colours' : 'too many steps';
  const terms: Array<{ v: ColourValue; dec: number }> = [];
  for (const pair of pairs) {
    const k = pair.lastIndexOf(',');
    const dec = k < 0 ? NaN : Number(pair.slice(k + 1).trim());
    if (k < 0 || !NUMBER.test(pair.slice(k + 1).trim())) return 'not a weight';
    const v = standard(pair.slice(0, k).trim(), lookup);
    if (typeof v === 'string') return v;
    terms.push({ v: convertColour(v, model), dec });
  }
  const divText = head[1]?.trim();
  const div = divText ? (NUMBER.test(divText) ? Number(divText) : NaN) : terms.reduce((s, t) => s + t.dec, 0);
  if (!(Number.isFinite(div) && div !== 0)) return 'a weight of nothing';
  const sum = new Array<number>(width(model)).fill(0);
  for (const t of terms) t.v.values.forEach((x, i) => (sum[i]! += (x * t.dec) / div));
  return { model, values: sum.map((x) => (x === 1 ? 1 : x - Math.floor(x))) };
}

/** Any colour expression, with names looked up; a string says why there is no value. */
function evaluate(expr: string, lookup: Lookup): ColourValue | string {
  const e = expr.trim();
  if (e.length === 0) return 'no colour';
  if (e.length > MAX_EXPR) return 'too long';
  if (e.includes('>')) return 'a colour function';
  if (e.includes(':')) return extended(e, lookup);
  return standard(e, lookup);
}

// ---------------------------------------------------------------- the tables

type Entry = { name: string; models: string; specs: string };

const tableCache = new Map<string, Entry[]>();
function table(which: 'base' | SetName): Entry[] {
  let t = tableCache.get(which);
  if (t) return t;
  t = [];
  if (which === 'base') {
    for (const e of BASE_COLOURS.split(';')) {
      const [name, models, specs] = e.split(':');
      t.push({ name: name!, models: models!, specs: specs! });
    }
  } else {
    const src = which === 'dvipsnames' ? DVIPS_NAMES : which === 'svgnames' ? SVG_NAMES : X11_NAMES;
    const models = which === 'dvipsnames' ? 'cmyk' : 'rgb';
    for (const e of src.split(';')) {
      const k = e.indexOf(',');
      t.push({ name: e.slice(0, k), models, specs: e.slice(k + 1) });
    }
  }
  tableCache.set(which, t);
  return t;
}

// ---------------------------------------------------------------- reading the text

/** The text with each comment (a `%` not escaped, to the end of its line) blanked, offsets kept. */
function blankComments(s: string): string {
  let out = '';
  let from = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '\\') i++;
    else if (c === '%') {
      let j = i;
      while (j < s.length && s[j] !== '\n') j++;
      out += s.slice(from, i) + ' '.repeat(j - i);
      from = j;
      i = j - 1;
    }
  }
  return out + s.slice(from);
}

const isSpace = (c: string | undefined): boolean => c === ' ' || c === '\t' || c === '\n' || c === '\r';

/** After blanks from i (no blank line: TeX's \par ends an argument list). */
function spaces(s: string, i: number): number {
  let nl = 0;
  while (i < s.length && isSpace(s[i])) if (s[i++] === '\n' && ++nl > 1) return i - 1;
  return i;
}

/** For each `{` of a text, the index after its `}` (-1: it does not close); escaped braces skipped. One pass, kept for the last text. */
let braces: { s: string; close: Int32Array } | null = null;
function closeOf(s: string): Int32Array {
  if (braces && braces.s === s) return braces.close;
  const close = new Int32Array(s.length).fill(-1);
  const open: number[] = [];
  for (let j = 0; j < s.length; j++) {
    const c = s[j];
    if (c === '\\') j++;
    else if (c === '{') open.push(j);
    else if (c === '}') {
      const o = open.pop();
      if (o !== undefined) close[o] = j + 1;
    }
  }
  braces = { s, close };
  return close;
}

/** The longest optional argument read (`[…]`): options, a type, a model. */
const MAX_OPTIONAL = 4000;

/**
 * The end (after the close) of a group opening at i with `{` or `[` (a bracket's groups of braces
 * jumped over; it ends at its `]`, gives up at a `}` or after MAX_OPTIONAL); -1 when it does not
 * close. Linear in the text over all calls: braces come from one pass.
 */
function groupEnd(s: string, i: number): number {
  const close = closeOf(s);
  if (s[i] === '{') return close[i]!;
  if (s[i] !== '[') return -1;
  for (let j = i + 1; j < s.length && j - i <= MAX_OPTIONAL; j++) {
    const c = s[j];
    if (c === '\\') j++;
    else if (c === '{') {
      const e = close[j]!;
      if (e < 0) return -1;
      j = e - 1;
    } else if (c === '}') return -1;
    else if (c === ']') return j + 1;
  }
  return -1;
}

interface Arg {
  /** With its braces or brackets (a single token: itself). */
  span: Span;
  /** Its text, trimmed. */
  text: string;
}

/** Arguments after a command (`o` optional `[…]`, `m` mandatory `{…}` or one token); null when one is missing. */
function args(s: string, at: number, pattern: string): { args: Array<Arg | null>; end: number } | null {
  const out: Array<Arg | null> = [];
  let i = at;
  for (const kind of pattern) {
    const k = spaces(s, i);
    if (kind === 'o') {
      if (s[k] !== '[') {
        out.push(null);
        continue;
      }
      const e = groupEnd(s, k);
      if (e < 0) return null;
      out.push({ span: { from: k, to: e }, text: s.slice(k + 1, e - 1).trim() });
      i = e;
    } else {
      if (s[k] === '{') {
        const e = groupEnd(s, k);
        if (e < 0) return null;
        out.push({ span: { from: k, to: e }, text: s.slice(k + 1, e - 1).trim() });
        i = e;
      } else if (k < s.length && s[k] !== '}' && s[k] !== '\\' && !isSpace(s[k])) {
        out.push({ span: { from: k, to: k + 1 }, text: s[k]! });
        i = k + 1;
      } else return null;
    }
  }
  return { args: out, end: i };
}

/** A comma list at brace depth 0, trimmed, empty entries left out. */
function commaList(s: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i <= s.length; i++) {
    const c = s[i];
    if (c === '{') depth++;
    else if (c === '}') depth--;
    else if ((c === ',' && depth === 0) || i === s.length) {
      const t = s.slice(start, i).trim();
      if (t) out.push(t);
      start = i + 1;
    }
  }
  return out;
}

/** A name xcolor and TikZ can both take (no macro parameter, control sequence, brace or expression character). */
const plainName = (n: string): boolean => n.length > 0 && n.length <= 100 && n !== '.' && !/[#\\{}!,;:/>%[\]=]/.test(n) && !/^-/.test(n);

/** A value without the braces round it all (`{a,b}` → `a,b`; `{a}{b}` stays). */
const unbrace = (t: string): string => {
  const v = t.trim();
  if (!v.startsWith('{') || !v.endsWith('}')) return v;
  let depth = 0;
  for (let i = 0; i < v.length; i++) {
    if (v[i] === '\\') i++;
    else if (v[i] === '{') depth++;
    else if (v[i] === '}' && --depth === 0 && i < v.length - 1) return v;
  }
  return depth === 0 ? v.slice(1, -1).trim() : v;
};

const DOCUMENT = /\\begin\s*\{document\}/;

/** xcolor's options in the order it takes them: the class's, those passed to it, those it is loaded with. */
function xcolorOptions(s: string): string[] {
  const global: string[] = [];
  const passed: string[] = [];
  const local: string[] = [];
  const re = /\\(documentclass|usepackage|RequirePackage|PassOptionsToPackage)(?![A-Za-z@])/g;
  for (let m = re.exec(s); m; m = re.exec(s)) {
    const cmd = m[1]!;
    const a = args(s, m.index + m[0].length, cmd === 'PassOptionsToPackage' ? 'mm' : 'om');
    if (!a) continue;
    const [opts, pkgs] = a.args;
    const options = opts ? commaList(opts.text) : [];
    if (cmd === 'documentclass') {
      for (const o of options) {
        // beamer's xcolor=… (and xcolor={…}) is passed to xcolor; other class options are global
        const x = /^xcolor\s*=\s*([\s\S]*)$/.exec(o);
        if (x) passed.push(...commaList(unbrace(x[1]!)));
        else global.push(o);
      }
    } else if (pkgs && commaList(pkgs.text).includes('xcolor')) (cmd === 'PassOptionsToPackage' ? passed : local).push(...options);
  }
  return [...global, ...passed, ...local];
}

interface State {
  target: Target | null;
  env: Map<string, ColourValue>;
  prepared: Map<string, ColourValue>;
  listed: Map<string, { colour: DocColour; rank: number }>;
  sets: string[];
  own: number;
}

const rankOf = (source: ColourSource, state: State): number => (source === 'preamble' || source === 'picture' ? 0 : source === 'base' ? 1000 : 1 + state.sets.findIndex((s) => s.replace('*', '') === source));

function list(state: State, colour: DocColour): void {
  const rank = rankOf(colour.source, state);
  const had = state.listed.get(colour.name);
  if (had && had.rank === rank) had.colour = colour;
  else {
    state.listed.delete(colour.name);
    state.listed.set(colour.name, { colour, rank });
  }
}

function colourOf(name: string, source: ColourSource, v: ColourValue | string, extra: Partial<DocColour> = {}): DocColour {
  if (typeof v === 'string') return { name, source, ...extra, value: null, rgb: null, hex: null, why: v };
  const rgb = convertColour(v, 'rgb').values as [number, number, number];
  const c: DocColour = { name, source, ...extra, value: v, rgb, hex: hexOf(rgb) };
  if (v.model === 'hsb') c.cannotDraw = 'pgf draws no hsb colour: convert it, \\colorlet{name}[rgb]{…}';
  return c;
}

const hexOf = (rgb: readonly number[]): string => '#' + rgb.map((x) => Math.floor(0.5 + 255 * clamp(x)).toString(16).padStart(2, '0')).join('');

/** Define a colour from a table (base, or a set) under the current target. */
function defineFrom(state: State, e: Entry, source: ColourSource, prepare: boolean): void {
  const v = defineValue(e.models, e.specs, state.target, (n) => state.env.get(n) ?? null);
  if (typeof v === 'string') return;
  if (prepare) {
    state.prepared.set(e.name, v);
    return;
  }
  state.env.set(e.name, v);
  list(state, colourOf(e.name, source, v));
}

/** The document's own definitions in a text (the preamble or the picture), in order. */
function readDefinitions(state: State, text: string, source: 'preamble' | 'picture'): void {
  const s = blankComments(text);
  const re = /\\(definecolorset|providecolorset|definecolors|providecolors|definecolor|providecolor|xdefinecolor|colorlet|selectcolormodel)(?![A-Za-z@])/g;
  const lookup: Lookup = (n) => state.env.get(n) ?? null;
  const define = (name: string, v: ColourValue | string, extra: Partial<DocColour>): void => {
    if (state.own >= MAX_OWN) return;
    state.own++;
    if (typeof v !== 'string') state.env.set(name, v);
    else state.env.delete(name);
    list(state, colourOf(name, source, v, extra));
  };
  for (let m = re.exec(s); m; m = re.exec(s)) {
    if (state.own >= MAX_OWN) return;
    const cmd = m[1]!;
    const at = m.index + m[0].length;
    if (cmd === 'selectcolormodel') {
      const a = args(s, at, 'm');
      if (!a) continue;
      const t = a.args[0]!.text;
      if (t === 'natural') state.target = null;
      else if (TARGETS.has(t)) state.target = t as Target;
      re.lastIndex = a.end;
      continue;
    }
    if (cmd === 'definecolor' || cmd === 'providecolor' || cmd === 'xdefinecolor') {
      // \definecolor[type]{name}[prefix]{model-list}{spec-list}
      const a = args(s, at, 'omomm');
      if (!a) continue;
      re.lastIndex = a.end;
      const [, nameArg, , model, spec] = a.args;
      const name = nameArg!.text;
      if (!plainName(name) || (cmd === 'providecolor' && state.env.has(name))) continue;
      const span = { from: m.index, to: a.end };
      define(name, defineValue(model!.text, spec!.text, state.target, lookup), { command: cmd === 'xdefinecolor' ? 'definecolor' : cmd, span, definition: text.slice(model!.span.from, spec!.span.to) });
    } else if (cmd === 'colorlet') {
      // \colorlet[type]{name}[num model]{color}
      const a = args(s, at, 'omom');
      if (!a) continue;
      re.lastIndex = a.end;
      const [, nameArg, model, expr] = a.args;
      const name = nameArg!.text;
      if (!plainName(name)) continue;
      let v = evaluate(expr!.text, lookup);
      if (typeof v !== 'string' && model) {
        // the expression's colour converted to the model given, then defined (so the target applies)
        const mt = model.text === 'Hsb' || model.text === 'tHsb' ? 'hsb' : model.text;
        if (mt === 'natural' || mt === '') v = toTarget(v, state.target);
        else if (TARGETS.has(mt)) v = toTarget(toTarget(v, mt as Target), state.target);
        else v = `cannot convert to ${mt}`;
      } else if (typeof v !== 'string') v = toTarget(v, state.target);
      const exprText = text.slice(expr!.span.from, expr!.span.to);
      const definition = model ? `${text.slice(model.span.from, model.span.to)}${exprText}` : unbrace(exprText);
      define(name, v, { command: 'colorlet', span: { from: m.index, to: a.end }, definition });
    } else if (cmd === 'definecolorset' || cmd === 'providecolorset') {
      // \definecolorset[type]{model-list}{head}{tail}{name,spec-list;…}
      const a = args(s, at, 'ommmm');
      if (!a) continue;
      re.lastIndex = a.end;
      const [, models, head, tail, set] = a.args;
      const span = { from: m.index, to: a.end };
      const body = set!;
      // entries with their places in the text, for the definition as written
      let start = body.span.from + (s[body.span.from] === '{' ? 1 : 0);
      const stop = body.span.to - (s[body.span.to - 1] === '}' ? 1 : 0);
      for (let k = start; k <= stop; k++) {
        if (k < stop && s[k] !== ';') continue;
        const entry = s.slice(start, k).trim();
        const entryAt = start;
        start = k + 1;
        if (!entry) continue;
        const comma = entry.indexOf(',');
        if (comma < 0) continue;
        const name = `${head!.text}${entry.slice(0, comma).trim()}${tail!.text}`;
        if (!plainName(name) || (cmd === 'providecolorset' && state.env.has(name))) continue;
        const specs = entry.slice(comma + 1);
        const written = text.slice(entryAt, k).trim();
        define(name, defineValue(models!.text, specs, state.target, lookup), {
          command: cmd,
          span,
          definition: `{${models!.text}}{${written.slice(written.indexOf(',') + 1).trim()}}`,
        });
        if (state.own >= MAX_OWN) return;
      }
    } else {
      // \definecolors{name, new=old, …}: colours of a starred set, prepared, now defined
      const a = args(s, at, 'm');
      if (!a) continue;
      re.lastIndex = a.end;
      for (const id of commaList(a.args[0]!.text)) {
        const eq = id.indexOf('=');
        const name = (eq < 0 ? id : id.slice(0, eq)).trim();
        const old = (eq < 0 ? id : id.slice(eq + 1)).trim();
        const v = state.prepared.get(old);
        if (!v || !plainName(name) || (cmd === 'providecolors' && state.env.has(name))) continue;
        define(name, toTarget(v, state.target), { command: cmd, span: { from: m.index, to: a.end }, definition: id });
      }
    }
  }
}

/**
 * The document's colours: xcolor's base colours and the name sets its options load, then the
 * preamble's own definitions and the picture's, in the order TeX reads them. `preamble` is the
 * main file's text before `\begin{document}` (a whole main file may be given: it is cut there);
 * `pic` the picture or its text.
 */
export function documentColours(preamble: string, pic?: Picture | string | null): Palette {
  const blanked = blankComments(preamble);
  const cut = blanked.search(DOCUMENT);
  const pre = cut >= 0 ? preamble.slice(0, cut) : preamble;
  const preBlank = cut >= 0 ? blanked.slice(0, cut) : blanked;
  const state: State = { target: null, env: new Map(), prepared: new Map(), listed: new Map(), sets: [], own: 0 };
  const loaded = new Set<string>();
  for (const o of xcolorOptions(preBlank)) {
    if (o === 'natural') state.target = null;
    else if (TARGETS.has(o)) state.target = o as Target;
    const set = SETS.find((x) => o === x || o === `${x}*`);
    // the first of `svgnames` and `svgnames*` counts; the other is then ignored, as xcolor does
    if (set && !loaded.has(set)) {
      loaded.add(set);
      state.sets.push(o);
    }
  }
  for (const e of table('base')) defineFrom(state, e, 'base', false);
  for (const set of state.sets) {
    const name = set.replace('*', '') as SetName;
    for (const e of table(name)) defineFrom(state, e, name, set.endsWith('*'));
  }
  readDefinitions(state, pre, 'preamble');
  const picText = typeof pic === 'string' ? pic : (pic?.text ?? '');
  if (picText) readDefinitions(state, picText, 'picture');
  const colours = [...state.listed.values()]
    .map((x, i) => ({ ...x, i }))
    .sort((a, b) => a.rank - b.rank || a.i - b.i)
    .map((x) => x.colour);
  const target: ColourModel | null = state.target === null ? null : state.target === 'RGB' || state.target === 'HTML' ? 'rgb' : state.target === 'HSB' ? 'hsb' : state.target === 'Gray' ? 'gray' : state.target;
  return { colours, sets: state.sets, target };
}

// ---------------------------------------------------------------- expressions against a palette

const lookups = new WeakMap<Palette, Map<string, ColourValue>>();
let baseLookup: Map<string, ColourValue> | null = null;

function lookupOf(palette: Palette | undefined): Map<string, ColourValue> {
  if (!palette) {
    if (!baseLookup) {
      baseLookup = new Map();
      for (const c of documentColours('').colours) if (c.value) baseLookup.set(c.name, c.value);
    }
    return baseLookup;
  }
  let m = lookups.get(palette);
  if (!m) {
    m = new Map();
    for (const c of palette.colours) if (c.value) m.set(c.name, c.value);
    lookups.set(palette, m);
  }
  return m;
}

/**
 * A colour expression's value: a name, `-name`, mixes and their chains (`blue!30`, `red!50!black`,
 * `red!50!green!20!blue`), an extended expression (`rgb:red,4;green,2`); names from the palette
 * (xcolor's base colours without one). Null for what it cannot resolve: series, the current colour
 * `.`, functions (`>wheel`), names not defined.
 */
export function colourValue(expr: string, palette?: Palette): ColourValue | null {
  const m = lookupOf(palette);
  const v = evaluate(expr, (n) => m.get(n) ?? null);
  return typeof v === 'string' ? null : v;
}

/** A colour expression in rgb, in [0,1] (xcolor's conversion); null when it cannot be resolved. */
export function colourRgb(expr: string, palette?: Palette): [number, number, number] | null {
  const v = colourValue(expr, palette);
  return v ? (convertColour(v, 'rgb').values as [number, number, number]) : null;
}

/** A colour expression as `#rrggbb`, for a swatch; null when it cannot be resolved. */
export function colourHex(expr: string, palette?: Palette): string | null {
  const rgb = colourRgb(expr, palette);
  return rgb ? hexOf(rgb) : null;
}

// ---------------------------------------------------------------- a new colour

/**
 * A new colour as `\definecolor{name}{HTML}{RRGGBB}`, for Apply to put in a main file's preamble
 * (as libraries.ts `usetikzlibraryChange` places `\usetikzlibrary`): after the last line of the
 * preamble's own colour definitions, else after the line loading xcolor, else tikz, else the last
 * `\usepackage`, else `\documentclass`. Null when the name is taken (a colour the document has,
 * its base colours and sets included) or not letters and digits, the colour not six hexadecimal
 * digits, or the text no main file.
 */
export function defineColourChange(text: string, name: string, hex: string): { from: number; to: number; insert: string } | null {
  if (!/^[A-Za-z][A-Za-z0-9]{0,63}$/.test(name)) return null;
  const h = /^#?([0-9A-Fa-f]{6})$/.exec(hex.trim());
  if (!h) return null;
  const palette = documentColours(text);
  if (palette.colours.some((c) => c.name === name)) return null;
  const blanked = blankComments(text);
  const cut = blanked.search(DOCUMENT);
  const pre = cut >= 0 ? blanked.slice(0, cut) : blanked;
  const lineEnd = (i: number): number => {
    const e = pre.indexOf('\n', i);
    return e < 0 ? pre.length : e;
  };
  let at = -1;
  const own = palette.colours.filter((c) => c.source === 'preamble' && c.span).map((c) => c.span!.to);
  if (own.length > 0) at = lineEnd(Math.max(...own));
  const lastLine = (re: RegExp): number => {
    let found = -1;
    for (let m = re.exec(pre); m !== null; m = re.exec(pre)) found = m.index + m[0].length;
    return found;
  };
  if (at < 0) at = lastLine(/^[ \t]*\\(?:usepackage|RequirePackage)\s*(?:\[[^\]]*\])?\s*\{[^}]*\bxcolor\b[^}]*\}.*$/gm);
  if (at < 0) at = lastLine(/^[ \t]*\\(?:usepackage|RequirePackage)\s*(?:\[[^\]]*\])?\s*\{[^}]*\btikz\b[^}]*\}.*$/gm);
  if (at < 0) at = lastLine(/^[ \t]*\\usepackage\b.*$/gm);
  if (at < 0) at = lastLine(/^[ \t]*\\documentclass\b.*$/gm);
  if (at < 0) return null;
  return { from: at, to: at, insert: `\n\\definecolor{${name}}{HTML}{${h[1]!.toUpperCase()}}` };
}
