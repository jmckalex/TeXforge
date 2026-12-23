/**
 * beamer's overlay specifications in a picture (docs/22 §8 "Stage 8b, as built"): what an item's
 * specification says, the slides it puts the item on, and the edit that sets or clears it.
 *
 * - **Where a specification is.** On a path statement, TikZ's own (`\draw<2->`, `\draw[red]<2->`,
 *   `\node<2->`: the statement is typeset only on those slides, `\alt<…>`); on one of beamer's
 *   commands inside the picture, `\only<2>{…}`, `\uncover<2->{…}`, `\visible`, `\invisible`,
 *   `\onslide<…>{…}` (the parser keeps each as one item, its specification included); and
 *   `\onslide<…>` or `\pause` with no argument, which cover what follows them to the end of the
 *   group (the picture, or the scope they are in).
 * - **Reading one** (beamerbasedecode.sty): parts separated by `|`, each `mode:spec` or `spec`;
 *   parts of the `beamer`, `presentation` and `all` modes count (article and handout modes are not
 *   the preview's), an action part (`alert@2`) does not hide anything. A spec is a comma list of
 *   `*`, `n`, `n-m`, `-m` and `n-`. `+` is the pause counter (plus an offset, `+(1)`), `.` the
 *   counter less one; a specification with a `+` adds one to the counter after it, once. The
 *   counter's value where the picture begins comes from the capture (`SLIDE`); from there the items
 *   are read in order. What cannot be resolved so (a `+` after a command whose argument may hold
 *   pauses beamer counts on some slides only, an option written with a specification, which is a
 *   style of the document's) is said with a reason, not guessed.
 * - **The slides** come from the specification and the frame's slide count (`SLIDES`, from TeX).
 */
import type { Replacement } from './edit.ts';
import type { Item, Picture, Span } from './parse.ts';
import { flatItems } from './parse.ts';

/** Slides from `from` to `to`, both included; `to` null: to the frame's last. */
export type SlideRange = readonly [from: number, to: number | null];

/** A specification read: its slides as ranges, or why they cannot be told. */
export interface SpecRead {
  /** The slides; null when they cannot be told (`why`). `[[1, null]]`: every slide. */
  ranges: SlideRange[] | null;
  /** A `+` was in it: beamer adds one to the pause counter after it. */
  plus: boolean;
  why?: string;
}

/** What an item's slides follow from. */
export type OverlayManner =
  /** A path statement's own specification (TikZ: typeset only on those slides). */
  | 'statement'
  /** beamer's command with an argument: only, uncover, visible, invisible, onslide. */
  | 'command'
  /** `\onslide<…>` or `\pause` with no argument: covers what follows in its group. */
  | 'cover'
  /** A command typeset on every slide whatever its specification says (`\alt`, `\temporal`, `\alert`, `\action`, `\structure`). */
  | 'always'
  /** None: the item is on the slides its group is on. */
  | 'none';

/** An item's overlay specification, as written. */
export interface Overlay {
  manner: OverlayManner;
  /** The command it belongs to (`draw`, `only`, `pause`, …). */
  command: string;
  /** Between the angle brackets, as written; null when there are none. */
  text: string | null;
  /** The specification with its angle brackets, in the picture's text; null when there is none. */
  span: Span | null;
}

/** An item's slides in a frame. */
export interface ItemSlides {
  /** The slides it is on, in order; null when they cannot be told (`why`). */
  slides: number[] | null;
  /** Its own specification, as written (null: none). */
  spec: string | null;
  why?: string;
}

const COMMANDS_WITH_ARGUMENT = new Set(['only', 'uncover', 'visible', 'invisible', 'onslide']);
const ALWAYS = new Set(['alt', 'temporal', 'action', 'alert', 'structure']);
const MODES = new Set(['beamer', 'presentation', 'all']);

/**
 * One specification (between its angle brackets) read with the pause counter at `pauses`.
 * Never throws: what is not beamer's syntax is said in `why`.
 */
export function readSpec(text: string, pauses: number): SpecRead {
  const spec = text.replace(/\s+/g, '');
  let plus = false;
  // + and . resolved first, in every part, as beamer does (\beamer@decodeplus, \beamer@decodedot)
  const resolved = spec.replace(/([+.])(?:\((-?\d+)\))?/g, (_, sign: string, off: string | undefined) => {
    if (sign === '+') plus = true;
    const v = pauses + Number(off ?? 0) - (sign === '.' ? 1 : 0);
    return String(Math.max(0, v));
  });
  const ranges: SlideRange[] = [];
  let any = false;
  for (const part of resolved.split('|')) {
    if (part === '') continue;
    const colon = part.indexOf(':');
    const mode = colon < 0 ? 'beamer' : part.slice(0, colon);
    let body = colon < 0 ? part : part.slice(colon + 1);
    if (!MODES.has(mode)) continue;
    any = true;
    // an action (alert@2): nothing hidden
    if (body.includes('@')) {
      ranges.push([1, null]);
      continue;
    }
    if (body === '') body = '*';
    for (const r of body.split(',')) {
      if (r === '') continue;
      let m: RegExpExecArray | null;
      if (r === '*') ranges.push([1, null]);
      else if ((m = /^(\d+)$/.exec(r))) ranges.push([Number(m[1]), Number(m[1])]);
      else if ((m = /^(\d+)-(\d+)$/.exec(r))) ranges.push([Number(m[1]), Number(m[2])]);
      else if ((m = /^-(\d+)$/.exec(r))) ranges.push([1, Number(m[1])]);
      else if ((m = /^(\d+)-$/.exec(r))) ranges.push([Number(m[1]), null]);
      else return { ranges: null, plus, why: `not an overlay specification beamer reads: <${text}>` };
    }
  }
  // only other modes' parts (handout:…): every slide of the presentation
  if (!any) ranges.push([1, null]);
  return { ranges, plus };
}

/** The most slides a frame's items are listed for (capture `CAPTURE_LIMITS.slides`, core's `SLIDE_MAX`). */
export const OVERLAY_MAX_SLIDES = 10_000;
/** The most slide numbers one `itemSlides` lists, all items together; past it, an item's slides are not told. */
export const OVERLAY_MAX_LISTED = 1_000_000;

/** The same slides as sorted ranges that neither overlap nor touch (one open range at most, last). */
export function normalRanges(ranges: readonly SlideRange[]): SlideRange[] {
  const out: Array<[number, number | null]> = [];
  for (const [a, b] of [...ranges].sort((x, y) => x[0] - y[0])) {
    if (b !== null && b < a) continue;
    const last = out[out.length - 1];
    if (last && (last[1] === null || a <= last[1] + 1)) {
      if (last[1] !== null && (b === null || b > last[1])) last[1] = b;
    } else out.push([a, b]);
  }
  return out;
}

/**
 * The slides both hold, for ranges as `normalRanges` gives them: one pass, the result as long as
 * both together at most (and as `normalRanges` gives them, but for ranges that touch), so that long
 * specifications nested inside one another stay cheap.
 */
export function meetRanges(a: readonly SlideRange[], b: readonly SlideRange[]): SlideRange[] {
  const r: SlideRange[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    const [a0, a1] = a[i]!;
    const [b0, b1] = b[j]!;
    const lo = Math.max(a0, b0);
    const hi = a1 === null ? b1 : b1 === null ? a1 : Math.min(a1, b1);
    if (hi === null || lo <= hi) r.push([lo, hi]);
    if (a1 === null && b1 === null) break;
    if (b1 === null || (a1 !== null && a1 < b1)) i++;
    else j++;
  }
  return r;
}

/** The slides of 1 to `count` the ranges hold, in order. */
export function slidesIn(ranges: readonly SlideRange[], count: number): number[] {
  const out: number[] = [];
  for (const [a, b] of normalRanges(ranges)) {
    if (a > count) break;
    for (let s = Math.max(1, a), z = b === null ? count : Math.min(b, count); s <= z; s++) out.push(s);
  }
  return out;
}

/** An item's overlay specification, as written in `text` (the picture's). */
export function overlayOf(text: string, item: Item): Overlay {
  if (item.kind === 'statement') {
    const span = item.overlay ?? null;
    return { manner: span ? 'statement' : 'none', command: item.command, text: span ? text.slice(span.from + 1, span.to - 1) : null, span };
  }
  if (item.kind === 'opaque' && item.what === 'command' && item.name) {
    const name = item.name;
    const own = text.slice(item.span.from, item.span.to);
    if (name === 'pause') return { manner: 'cover', command: name, text: null, span: null };
    if (!COMMANDS_WITH_ARGUMENT.has(name) && !ALWAYS.has(name)) return { manner: 'none', command: name, text: null, span: null };
    const at = specIn(own, name);
    const span = at ? { from: item.span.from + at.from, to: item.span.from + at.to } : null;
    const spec = span ? text.slice(span.from + 1, span.to - 1) : null;
    if (ALWAYS.has(name)) return { manner: 'always', command: name, text: spec, span };
    // \onslide<…> with no argument after it covers what follows
    const argument = /[}]\s*(<[^<>]*>)?$/.test(own) && own.includes('{');
    return { manner: name === 'onslide' && !argument ? 'cover' : 'command', command: name, text: spec, span };
  }
  return { manner: 'none', command: item.kind === 'opaque' ? item.name : item.kind, text: null, span: null };
}

/** Where the specification is in a beamer command's own text (`\only<2>{…}`, `\only{…}<2>`), or null. */
function specIn(own: string, name: string): Span | null {
  let i = 1 + name.length;
  if (own[i] === '*' || own[i] === '+') i++;
  while (own[i] === ' ' || own[i] === '\t' || own[i] === '\n') i++;
  if (own[i] === '<') {
    const e = own.indexOf('>', i);
    return e < 0 ? null : { from: i, to: e + 1 };
  }
  // after the argument
  if (own.endsWith('>')) {
    const b = own.lastIndexOf('<');
    return b < 0 ? null : { from: b, to: own.length };
  }
  return null;
}

/** Overlay specifications with a `+` or `.`, and `\pause`, inside an item's own text (in an argument the parser does not read). */
const COUNTED = /<[^<>]*[+.][^<>]*>|\\pause(?![A-Za-z@])/;

/**
 * Every item's slides (flatItems order, scopes included), for a frame of `count` slides whose
 * pause counter is `pauses` where the picture begins. `from`: the first slide the picture itself is
 * on, when an `\onslide` or `\pause` of the frame's covers it before (capture `SLIDE`); default 1.
 */
export function itemSlides(pic: Picture, o: { count: number; pauses: number; from?: number }): ItemSlides[] {
  const text = pic.text;
  // a frame of more slides than TeXforge lists (the count is TeX's, so a document's to say): none told
  const asked = Math.max(0, Math.trunc(o.count));
  const tooMany = !(asked <= OVERLAY_MAX_SLIDES);
  const count = tooMany ? 0 : asked;
  /** Slide numbers listed so far (each item counted at the most it could have: `count`). */
  let listed = 0;
  const all: SlideRange[] = [[Math.max(1, o.from ?? 1), null]];
  const out: ItemSlides[] = [];
  let pauses = o.pauses;
  /** A command before whose argument may hold pauses beamer counts on some slides only: what then. */
  let unsure: string | null = null;
  const meet = meetRanges;
  const walk = (items: readonly Item[], context: SlideRange[] | null, why: string | undefined): void => {
    let ctx = context;
    let ctxWhy = why;
    for (const item of items) {
      const ov = overlayOf(text, item);
      let read: SpecRead | null = null;
      if (ov.manner === 'cover' && ov.command === 'pause') {
        // \pause, or \pause[n] (the counter set to n)
        const n = /^\\pause\s*\[\s*(\d+)\s*\]/.exec(text.slice(item.span.from, item.span.to));
        pauses = n ? Number(n[1]) : pauses + 1;
        read = { ranges: [[pauses, null]], plus: false };
      } else if (ov.text !== null) {
        const counted = /[+.]/.test(ov.text);
        read = readSpec(ov.text, pauses);
        if (read.ranges) read = { ...read, ranges: normalRanges(read.ranges) };
        if (counted && unsure) read = { ranges: null, plus: read.plus, why: unsure };
        if (read.plus) pauses += 1;
      }
      // what the item is on: its group's slides, cut by its own specification
      let ranges: SlideRange[] | null = ctx;
      let reason = ctxWhy;
      if (ov.manner === 'statement' || ov.manner === 'command') {
        if (read && read.ranges === null) {
          ranges = null;
          reason = read.why;
        } else if (read && ranges) {
          ranges = ov.command === 'invisible' ? meet(ranges, complement(read.ranges!, count)) : meet(ranges, read.ranges!);
        }
      }
      if (ranges && item.kind === 'statement' && optionSpec(text, item)) {
        ranges = null;
        reason = 'an option with an overlay specification (a style of the document): its slides are TeX’s to say';
      }
      if (ranges && tooMany) {
        ranges = null;
        reason = `the frame has more than ${OVERLAY_MAX_SLIDES} slides`;
      } else if (ranges && (listed += count) > OVERLAY_MAX_LISTED) {
        ranges = null;
        reason = 'too many items and slides to list';
      }
      out.push(ranges ? { slides: slidesIn(ranges, count), spec: ov.text } : { slides: null, spec: ov.text, why: reason ?? 'not known' });
      // \onslide<…> or \pause: what follows in this group is on those slides
      if (ov.manner === 'cover' && read) {
        if (read.ranges === null) {
          ctx = null;
          ctxWhy = read.why;
        } else if (context) ctx = meet(context, read.ranges);
      }
      if (item.kind === 'scope') walk(item.items, ctx, ctxWhy);
      // what the command's argument holds (after its name and specification); \pause itself is counted above
      const rest = item.kind === 'opaque' && ov.command !== 'pause' ? text.slice(ov.span ? ov.span.to : item.span.from + 1 + ov.command.length, item.span.to) : '';
      if (COUNTED.test(rest)) {
        unsure = `a + or . after \\${ov.command || 'a command'}, whose argument beamer may count pauses in on some slides only`;
      }
    }
  };
  walk(pic.items, all, undefined);
  return out;
}

function complement(ranges: readonly SlideRange[], count: number): SlideRange[] {
  const on = new Set(slidesIn(ranges, count));
  const out: SlideRange[] = [];
  for (let s = 1; s <= count; s++) if (!on.has(s)) out.push([s, s]);
  return normalRanges(out);
}

/** A statement whose options hold an overlay specification (`visible on=<2->`, a style the document defines). */
function optionSpec(text: string, item: Extract<Item, { kind: 'statement' }>): boolean {
  for (const op of item.ops) {
    const lists = op.kind === 'options' ? [op] : op.kind === 'nodespec' ? [op.options, op.options2] : [];
    for (const l of lists) if (l && /=\s*\{?\s*<[^<>]*>/.test(text.slice(l.span.from, l.span.to))) return true;
  }
  return false;
}

/**
 * Set an item's overlay specification (`spec`, without angle brackets), or clear it (null), in
 * the manner it is written: a specification already there is replaced where it stands (on a
 * statement before or after its first option list, on a beamer command before or after its
 * argument); a statement without one gets it right after its command (`\draw<2->`). Null for an
 * item that takes none here (a scope, a `\foreach`, a command of the author's, `\pause`); no
 * replacement when nothing changes. `spec` must be one specification: no `<`, `>`, `;`, braces,
 * backslashes or line breaks.
 */
export function setOverlay(text: string, item: Item, spec: string | null): Replacement[] | null {
  if (spec !== null && (/[<>;{}\\\n\r%]/.test(spec) || spec.trim() === '')) return null;
  const ov = overlayOf(text, item);
  if (ov.span) {
    const r: Replacement = spec === null ? { from: ov.span.from, to: ov.span.to, insert: '' } : { from: ov.span.from + 1, to: ov.span.to - 1, insert: spec };
    return text.slice(r.from, r.to) === r.insert ? [] : [r];
  }
  const takes = item.kind === 'statement' || (item.kind === 'opaque' && (COMMANDS_WITH_ARGUMENT.has(ov.command) || ALWAYS.has(ov.command)));
  if (!takes) return null;
  if (spec === null) return [];
  if (item.kind === 'statement') return [{ from: item.commandSpan.to, to: item.commandSpan.to, insert: `<${spec}>` }];
  const at = item.span.from + 1 + ov.command.length + (text[item.span.from + 1 + ov.command.length] === '*' ? 1 : 0);
  return [{ from: at, to: at, insert: `<${spec}>` }];
}

/**
 * What in a picture's text can change a frame's slides: every overlay specification and `\pause`,
 * in order (the picture session counts the slides again only when this changes).
 */
export function overlaySignature(text: string): string {
  return (text.match(/<[^<>\n]*>|\\pause(?![A-Za-z@])/g) ?? []).join('\u0000');
}

/** Every item's overlay specification (flatItems order, scopes included). */
export function overlaysOf(pic: Picture): Overlay[] {
  return flatItems(pic.items).map(({ item }) => overlayOf(pic.text, item));
}
