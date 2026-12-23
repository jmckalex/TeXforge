/**
 * Decorations (docs/22 §5, "decorations in the style panel"; §8 stage 6): a path's
 * `decorate, decoration={…}` read from its own option list (`snake`, `zigzag`, `coil`,
 * `random steps`, `bumps`, `brace` with their `amplitude`, `segment length`, `aspect`, `raise`
 * and `mirror`; `markings` read only), set and cleared there. A decoration's other keys, in
 * the braces, stay as they are written; the library each needs is given as data.
 */
import type { Replacement } from './edit.ts';
import { optionsOf } from './edit.ts';
import { insertLast, removeEntries, separatorOf, tidy } from './layout.ts';
import type { Option, Span, Statement } from './parse.ts';

/** The library each decoration needs (`\usetikzlibrary`). */
export const DECORATION_LIBRARIES: Readonly<Record<string, string>> = {
  snake: 'decorations.pathmorphing',
  zigzag: 'decorations.pathmorphing',
  coil: 'decorations.pathmorphing',
  'random steps': 'decorations.pathmorphing',
  bumps: 'decorations.pathmorphing',
  saw: 'decorations.pathmorphing',
  brace: 'decorations.pathreplacing',
  border: 'decorations.pathreplacing',
  waves: 'decorations.pathreplacing',
  ticks: 'decorations.pathreplacing',
  markings: 'decorations.markings',
};

/** The decorations the style panel offers (markings are read, not offered). */
export const DECORATIONS: readonly string[] = ['snake', 'zigzag', 'coil', 'random steps', 'bumps', 'brace'];
/** The keys the panel sets (each decoration ignores those it has no use for). */
export const DECORATION_KEYS: readonly string[] = ['amplitude', 'segment length', 'aspect', 'raise', 'mirror'];

export const libraryFor = (name: string): string | null => DECORATION_LIBRARIES[name] ?? null;

/** One entry of a decoration's braces. */
interface Entry {
  span: Span;
  key: string;
  value?: string;
}

export interface Decoration {
  /** The decoration's name as written (`zigzag`), or null when the braces name none. */
  name: string | null;
  /** amplitude, segment length, aspect, raise (their texts), mirror. */
  amplitude: string | null;
  segmentLength: string | null;
  aspect: string | null;
  raise: string | null;
  mirror: boolean;
  library: string | null;
  /** The keys in the statement's list: `decorate` (or `decorate=true`) and `decoration=`. */
  decorate: Option | null;
  decoration: Option | null;
  editable: boolean;
  why?: string;
}

/** The entries of a braced key list, commas at depth 0 (spans in the text). */
function entries(text: string, from: number, to: number): Entry[] {
  const out: Entry[] = [];
  const push = (a: number, b: number): void => {
    while (a < b && /\s/.test(text[a]!)) a++;
    while (b > a && /\s/.test(text[b - 1]!)) b--;
    if (a === b) return;
    const s = text.slice(a, b);
    let eq = -1;
    let d = 0;
    for (let k = 0; k < s.length; k++) {
      const c = s[k];
      if (c === '{' || c === '(' || c === '[') d++;
      else if (c === '}' || c === ')' || c === ']') d--;
      else if (c === '=' && d === 0) {
        eq = k;
        break;
      }
    }
    out.push(eq < 0 ? { span: { from: a, to: b }, key: s } : { span: { from: a, to: b }, key: s.slice(0, eq).trim(), value: s.slice(eq + 1).trim() });
  };
  let depth = 0;
  let start = from;
  for (let j = from; j < to; j++) {
    const c = text[j];
    if (c === '\\') j++;
    else if (c === '{' || c === '(' || c === '[') depth++;
    else if (c === '}' || c === ')' || c === ']') depth--;
    else if (c === ',' && depth === 0) {
      push(start, j);
      start = j + 1;
    }
  }
  push(start, to);
  return out;
}

/** The inside of a decoration's value: between its braces, or the bare value. */
function inside(text: string, o: Option): Span | null {
  if (!o.value) return null;
  const v = o.value;
  if (text[v.from] === '{' && text[v.to - 1] === '}') return { from: v.from + 1, to: v.to - 1 };
  return v;
}

/**
 * The decoration a `decoration=` value names (`snake`, `{zigzag, amplitude=2pt}`): its first entry
 * without a value other than `mirror`, as `decorationOf` reads it; null when it names none.
 */
export function decorationName(value: string): string | null {
  const v = value.trim();
  const braced = v.startsWith('{') && v.endsWith('}');
  for (const e of entries(v, braced ? 1 : 0, braced ? v.length - 1 : v.length)) if (e.value === undefined && e.key !== 'mirror') return e.key;
  return null;
}

/** A path's decoration, from its own option list; null when it has none (no `decorate` and no `decoration=`). */
export function decorationOf(text: string, st: Statement): Decoration | null {
  const list = optionsOf(st).list?.list ?? [];
  const decorate = list.find((o) => o.key === 'decorate') ?? null;
  const decoration = list.find((o) => o.key === 'decoration' && o.value) ?? null;
  if (!decorate && !decoration) return null;
  const d: Decoration = { name: null, amplitude: null, segmentLength: null, aspect: null, raise: null, mirror: false, library: null, decorate, decoration, editable: true };
  const inner = decoration ? inside(text, decoration) : null;
  const es = inner ? entries(text, inner.from, inner.to) : [];
  for (const e of es) {
    if (e.value === undefined) {
      if (e.key === 'mirror') d.mirror = true;
      else if (!d.name) d.name = e.key;
    } else if (e.key === 'amplitude') d.amplitude = e.value;
    else if (e.key === 'segment length') d.segmentLength = e.value;
    else if (e.key === 'aspect') d.aspect = e.value;
    else if (e.key === 'raise') d.raise = e.value;
    else if (e.key === 'mirror') d.mirror = e.value !== 'false';
  }
  d.library = d.name ? libraryFor(d.name) : null;
  if (d.name === 'markings') Object.assign(d, { editable: false, why: 'markings: change them in the source' });
  else if (d.name && !DECORATIONS.includes(d.name)) Object.assign(d, { editable: false, why: `a decoration the panel does not offer (${d.name})` });
  else if (decorate?.value && text.slice(decorate.value.from, decorate.value.to).trim() !== 'true') Object.assign(d, { editable: false, why: 'decorate set to a value: change it in the source' });
  return d;
}

export interface DecorationSpec {
  name: string;
  /** A key's text (`2pt`), null to remove it, absent to keep what is there. */
  amplitude?: string | null;
  segmentLength?: string | null;
  aspect?: string | null;
  raise?: string | null;
  mirror?: boolean;
}

const FIELD: Record<string, keyof DecorationSpec> = { amplitude: 'amplitude', 'segment length': 'segmentLength', aspect: 'aspect', raise: 'raise' };
const simple = (s: string): boolean => /^[-+]?(?:\d+\.?\d*|\.\d+)\s*(?:pt|cm|mm|in|ex|em|bp)?$/.test(s);

/**
 * Set a path's decoration: `decorate, decoration={name, key=value, …}` in its own option list,
 * the name and the panel's keys changed where they are and the others kept. Null for a name the
 * panel does not offer, a value that is not a plain length or number, or a decoration read only.
 */
export function setDecoration(text: string, st: Statement, spec: DecorationSpec): Replacement[] | null {
  if (!DECORATIONS.includes(spec.name)) return null;
  for (const k of ['amplitude', 'segmentLength', 'aspect', 'raise'] as const) {
    const v = spec[k];
    if (typeof v === 'string' && !simple(v)) return null;
  }
  const cur = decorationOf(text, st);
  if (cur && !cur.editable) return null;
  const { list, at } = optionsOf(st);
  // the braces' entries again: the name first, the others as they were, the panel's keys set
  const inner = cur?.decoration ? inside(text, cur.decoration) : null;
  const old = inner ? entries(text, inner.from, inner.to) : [];
  const sep = inner && /,\s/.test(text.slice(inner.from, inner.to)) ? ', ' : inner && old.length > 1 ? ',' : ', ';
  const out: string[] = [];
  let named = false;
  const seen = new Set<string>();
  for (const e of old) {
    if (e.value === undefined && e.key !== 'mirror') {
      if (!named) out.push(spec.name);
      named = true;
      continue;
    }
    const field = e.key === 'mirror' ? 'mirror' : FIELD[e.key];
    if (!field) {
      out.push(text.slice(e.span.from, e.span.to));
      continue;
    }
    seen.add(field);
    if (field === 'mirror') {
      if (spec.mirror === undefined || spec.mirror) out.push(text.slice(e.span.from, e.span.to));
      continue;
    }
    const v = spec[field] as string | null | undefined;
    if (v === undefined) out.push(text.slice(e.span.from, e.span.to));
    else if (v !== null) out.push(`${e.key}=${v}`);
  }
  if (!named) out.unshift(spec.name);
  for (const [key, field] of Object.entries(FIELD)) {
    const v = spec[field] as string | null | undefined;
    if (!seen.has(field) && typeof v === 'string') out.push(`${key}=${v}`);
  }
  if (spec.mirror && !seen.has('mirror')) out.push('mirror');
  const value = out.length === 1 ? out[0]! : `{${out.join(sep)}}`;
  const reps: Replacement[] = [];
  if (cur?.decoration?.value) reps.push({ from: cur.decoration.value.from, to: cur.decoration.value.to, insert: cur.decoration.value && text[cur.decoration.value.from] === '{' ? `{${out.join(sep)}}` : value });
  const entriesToAdd = [...(cur?.decorate ? [] : ['decorate']), ...(cur?.decoration ? [] : [`decoration=${value}`])];
  if (entriesToAdd.length) {
    if (!list) reps.push({ from: at, to: at, insert: `[${entriesToAdd.join(', ')}]` });
    else reps.push(insertLast(text, list, entriesToAdd.join(separatorOf(text, list))));
  }
  return tidy(text, reps);
}

/** Clear a path's decoration: its `decorate` and `decoration=` keys go. Null when it is read only. */
export function clearDecoration(text: string, st: Statement): Replacement[] | null {
  const cur = decorationOf(text, st);
  if (!cur) return [];
  if (!cur.editable && cur.name !== 'markings') return null;
  const list = optionsOf(st).list;
  if (!list) return [];
  return removeEntries(list, [cur.decorate, cur.decoration].filter((o): o is Option => o !== null));
}
