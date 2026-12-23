/**
 * Repeats (docs/22 §8, stage 8a): a `\foreach` statement of a picture (an opaque item of the parse)
 * read as its variables, options (`count`, `evaluate`, `remember`), list and body; its iterations as
 * pgffor makes them; edits of its list, range, step and count; a repeat made from one statement;
 * unrolling into plain statements; and the run's statements tied to their iterations, so that the
 * window can show the copies as one item and highlight each.
 *
 * pgffor's ranges (`a,...,b`, `a,b,...,c`, letters, a context round the dots as in `2^...`) are
 * counted as pgffor counts them: in TeX's dimensions (1/65536 pt), printed as TeX prints them, so a
 * range that drifts (`0,0.1,...,1` stops at 0.90005) gives the copies the run makes. A `\foreach`
 * on a path (`\draw … foreach …`) is the path's, not read here.
 */
import { evaluate } from './arith.ts';
import type { CapStatement } from './capture.ts';
import type { Replacement } from './edit.ts';
import type { ItemMatch } from './match.ts';
import { expectedTokens } from './match.ts';
import type { Coord, Item, Opaque, Option, Options, Span, Statement } from './parse.ts';
import { flatItems, nodeSpecs, parseItems, parseOptions } from './parse.ts';
import { changed, csAt, groupEnd, indentAt, isBlank, shortNumber, trivia } from './texts.ts';

export interface ListEntry {
  /** Trimmed of blanks. */
  span: Span;
  text: string;
  /** The value pgffor gives it: the text, without one pair of braces round all of it. */
  value: string;
  /** It holds `...`: a range from the entry before it to the entry after it. */
  dots: boolean;
}

export interface Repeat {
  item: Opaque;
  span: Span;
  /** The variables in order (`\x`, `\y` of `\x/\y`), each with its span. */
  vars: Array<{ name: string; span: Span }>;
  /** The option lists between the variables and `in`. */
  options: Options[];
  /** `count=\i` (`from` 1 unless given). */
  count: { variable: string; from: number; option: Option } | null;
  /** `evaluate=\x as \y using …` (and `evaluate=\x`, `evaluate={\y=…}`): the variable set, and the expression. */
  evaluate: Array<{ variable: string; using: string; option: Option }>;
  /** `remember=\x as \lastx (initially 0)`. */
  remember: Array<{ variable: string; as: string; initially: string; option: Option }>;
  /** The list: in braces (`inner` between them), or a macro (`macro`, then not read). */
  list: { span: Span; inner: Span | null; macro: string | null; entries: ListEntry[] };
  /** The body: a group (`inner` between its braces) or one statement (or another `\foreach`). */
  body: { span: Span; inner: Span; braced: boolean; items: Item[] };
  /** The body is one `\foreach`: the nested repeat. */
  inner: Repeat | null;
}

/** The `\foreach` an item is, read; null when the item is not one or cannot be read. */
export function readRepeat(text: string, item: Item): Repeat | null {
  if (item.kind !== 'opaque' || item.what !== 'foreach' || csAt(text, item.span.from) !== 'foreach') return null;
  const end = item.span.to;
  const rep: Repeat = {
    item,
    span: item.span,
    vars: [],
    options: [],
    count: null,
    evaluate: [],
    remember: [],
    list: { span: { from: 0, to: 0 }, inner: null, macro: null, entries: [] },
    body: { span: { from: 0, to: 0 }, inner: { from: 0, to: 0 }, braced: false, items: [] },
    inner: null,
  };
  let j = item.span.from + 8;
  for (;;) {
    j = trivia(text, j, end);
    if (j >= end) return null;
    if (text.startsWith('in', j) && !/[A-Za-z]/.test(text[j + 2] ?? '')) break;
    const c = text[j];
    if (c === '[') {
      const o = parseOptions(text, j, end);
      if (!o) return null;
      rep.options.push(o);
      j = o.span.to;
    } else if (c === '\\') {
      const cs = csAt(text, j);
      if (!cs) return null;
      rep.vars.push({ name: `\\${cs}`, span: { from: j, to: j + 1 + cs.length } });
      j += 1 + cs.length;
    } else if (c === '/') j++;
    else return null;
  }
  if (rep.vars.length === 0) return null;
  j = trivia(text, j + 2, end);
  if (text[j] === '{') {
    const g = groupEnd(text, j, end);
    if (g < 0) return null;
    rep.list = { span: { from: j, to: g }, inner: { from: j + 1, to: g - 1 }, macro: null, entries: entriesOf(text, j + 1, g - 1) };
    j = g;
  } else if (text[j] === '\\') {
    const cs = csAt(text, j)!;
    rep.list = { span: { from: j, to: j + 1 + cs.length }, inner: null, macro: `\\${cs}`, entries: [] };
    j += 1 + cs.length;
  } else return null;
  const b = trivia(text, j, end);
  if (text[b] === '{' && groupEnd(text, b, end) === end) {
    rep.body = { span: { from: b, to: end }, inner: { from: b + 1, to: end - 1 }, braced: true, items: parseItems(text, b + 1, end - 1) };
  } else rep.body = { span: { from: b, to: end }, inner: { from: b, to: end }, braced: false, items: parseItems(text, b, end) };
  const only = rep.body.items.length === 1 ? rep.body.items[0]! : null;
  if (only?.kind === 'opaque' && only.what === 'foreach') rep.inner = readRepeat(text, only);
  readKeys(text, rep);
  return rep;
}

/** The entries of a list between its braces, split at commas outside braces (and outside parentheses an entry starts with, as pgffor reads `(x,y)`). */
function entriesOf(text: string, from: number, to: number): ListEntry[] {
  const out: ListEntry[] = [];
  let start = from;
  const push = (a: number, b: number): void => {
    let x = a;
    let y = b;
    while (x < y && isBlank(text[x])) x++;
    while (y > x && isBlank(text[y - 1])) y--;
    if (x === y && out.length === 0 && b >= to) return;
    const t = text.slice(x, y);
    const value = t.startsWith('{') && groupEnd(t, 0) === t.length ? t.slice(1, -1) : t;
    out.push({ span: { from: x, to: y }, text: t, value, dots: dotsIn(t) });
  };
  let j = from;
  let entryStart = true;
  while (j < to) {
    const c = text[j]!;
    if (entryStart && isBlank(c)) {
      j++;
      continue;
    }
    if (c === '{' || (entryStart && c === '(')) {
      const g = groupEnd(text, j, to);
      if (g < 0) break;
      j = g;
      entryStart = false;
      continue;
    }
    entryStart = false;
    if (c === '\\') j += 2;
    else if (c === ',') {
      push(start, j);
      start = j + 1;
      entryStart = true;
      j++;
    } else j++;
  }
  push(start, to);
  return out;
}

/** Whether an entry has `...` outside braces. */
function dotsIn(t: string): boolean {
  let d = 0;
  for (let k = 0; k < t.length; k++) {
    const c = t[k];
    if (c === '\\') k++;
    else if (c === '{') d++;
    else if (c === '}') d--;
    else if (d === 0 && t.startsWith('...', k)) return true;
  }
  return false;
}

/** The `count`, `evaluate` and `remember` keys of a repeat's options. */
function readKeys(text: string, rep: Repeat): void {
  for (const o of rep.options.flatMap((l) => l.list)) {
    const v = o.value ? text.slice(o.value.from, o.value.to).trim() : '';
    if (o.key === 'count') {
      const m = /^(\\[A-Za-z@]+)\s*(?:from\s+(-?\d+))?$/.exec(v);
      if (m) rep.count = { variable: m[1]!, from: m[2] ? Number(m[2]) : 1, option: o };
    } else if (o.key === 'evaluate') {
      const old = /^(\\[A-Za-z@]+)(?:\s+as\s+(\\[A-Za-z@]+))?(?:\s+using\s+([\s\S]+))?$/.exec(v);
      if (old) rep.evaluate.push({ variable: old[2] ?? old[1]!, using: old[3] ?? old[1]!, option: o });
      else
        for (const part of v.replace(/^\{|\}$/g, '').split(';')) {
          const m = /^\s*(\\[A-Za-z@]+)\s*=\s*([\s\S]+?)\s*$/.exec(part);
          if (m) rep.evaluate.push({ variable: m[1]!, using: m[2]!, option: o });
        }
    } else if (o.key === 'remember') {
      const m = /^(\\[A-Za-z@]+)\s+as\s+(\\[A-Za-z@]+)(?:\s*\(initially\s+([^)]*)\))?$/.exec(v);
      if (m) rep.remember.push({ variable: m[1]!, as: m[2]!, initially: m[3]?.trim() ?? '0', option: o });
    }
  }
}

// ---------------------------------------------------------------- iterations

const SP = 65536;
/** A decimal as TeX scans it into a dimension, in sp. */
const toSp = (s: string): number | null => (/^\s*[-+]?(?:\d+\.?\d*|\.\d+)\s*$/.test(s) ? Math.round(Number(s) * SP) : null);

/** A dimension in sp as TeX prints it (print_scaled), without pt. */
export function printScaled(s: number): string {
  let out = '';
  if (s < 0) {
    out = '-';
    s = -s;
  }
  out += String(Math.floor(s / SP));
  out += '.';
  s = 10 * (s % SP) + 5;
  let delta = 10;
  do {
    if (delta > SP) s = s + 0x8000 - 50000;
    out += String(Math.floor(s / SP));
    s = 10 * (s % SP);
    delta *= 10;
  } while (s > delta);
  return out;
}

/** The values pgffor iterates over for a list's entries; null when a range cannot be read (or would not end). */
export function listValues(entries: readonly ListEntry[], limit = 10000): string[] | null {
  const out: string[] = [];
  for (let k = 0; k < entries.length; k++) {
    const e = entries[k]!;
    if (!e.dots) {
      out.push(e.value);
      continue;
    }
    const end = entries[k + 1];
    const last = out[out.length - 1];
    if (!end || last === undefined) return null;
    k++;
    const at = e.value.indexOf('...');
    const pre = e.value.slice(0, at);
    const post = e.value.slice(at + 3);
    const strip = (v: string): string | null => (v.startsWith(pre) && v.endsWith(post) && v.length >= pre.length + post.length ? v.slice(pre.length, v.length - post.length).trim() : null);
    const a = strip(last);
    const z = strip(end.value);
    const p = out.length >= 2 ? strip(out[out.length - 2]!) : null;
    if (a === null || z === null) return null;
    const letter = (v: string | null): number | null => (v !== null && /^[A-Za-z]$/.test(v) ? v.charCodeAt(0) * SP : null);
    const alpha = letter(a) !== null;
    const num = (v: string | null): number | null => (v === null ? null : alpha ? letter(v) : toSp(v));
    const va = num(a);
    const vz = num(z);
    const vp = out.length >= 2 ? num(p) : null;
    if (va === null || vz === null || (out.length >= 2 && vp === null)) return null;
    const skip = vp !== null ? va - vp : vz > va ? SP : -SP;
    if (skip === 0) return null;
    for (let it = va + skip; skip < 0 ? it >= vz : it <= vz; it += skip) {
      if (out.length > limit) return null;
      const v = alpha ? String.fromCharCode(Math.round(it / SP)) : printScaled(it).replace(/\.0$/, '');
      out.push(pre + v + post);
    }
  }
  return out;
}

/** One iteration: its index and what each variable (and count, evaluate, remember) holds. */
export interface Iteration {
  index: number;
  bindings: Record<string, string>;
}

/** A repeat's iterations (not its nested repeat's); null when its list cannot be read. */
export function iterations(rep: Repeat): Iteration[] | null {
  if (rep.list.macro !== null) return null;
  const values = listValues(rep.list.entries);
  if (!values) return null;
  const out: Iteration[] = [];
  const remembered: Record<string, string> = {};
  for (const r of rep.remember) remembered[r.as] = r.initially;
  values.forEach((v, index) => {
    const b: Record<string, string> = { ...remembered };
    // \x/\y: a value's parts at `/`; too few parts, the last again
    const parts = rep.vars.length > 1 ? v.split('/') : [v];
    rep.vars.forEach((x, k) => {
      b[x.name] = (parts[Math.min(k, parts.length - 1)] ?? '').trim();
    });
    if (rep.count) b[rep.count.variable] = String(rep.count.from + index);
    for (const e of rep.evaluate) {
      const n = evaluate(substitute(e.using, b));
      b[e.variable] = n === null ? `{${substitute(e.using, b)}}` : shortNumber(n);
    }
    for (const r of rep.remember) remembered[r.as] = b[r.variable] ?? '';
    out.push({ index, bindings: b });
  });
  return out;
}

/** Text with each variable (a control word) replaced by its value; the blanks TeX skips after a control word go too. */
export function substitute(t: string, bindings: Record<string, string>): string {
  return t.replace(/\\([A-Za-z@]+)[ \t]*/g, (all, name: string) => {
    const v = bindings[`\\${name}`];
    return v === undefined ? all : v;
  });
}

// ---------------------------------------------------------------- copies and the run

/** A copy: an iteration of the repeat (of its nested ones too, for a nested repeat) and its statements. */
export interface RepeatCopy {
  /** 0-based, over every copy, in the order the run makes them. */
  index: number;
  /** What every variable holds for it (outer loops' too). */
  bindings: Record<string, string>;
  /** The copy's items as text: the body's, the variables replaced and numbers worked out. */
  text: string[];
  /** The run's statements for it (filled by `repeatCopies`). */
  statements: CapStatement[];
  /** Every statement of the copy was read whole and TikZ acted on the tokens its text predicts. */
  confirmed: boolean;
}

/**
 * The most copies, nested repeats' included, and the most text they may hold, that are made one by
 * one (shown, moved as a block, unrolled); a repeat that makes more stays shown, with the reason.
 */
export const COPY_LIMIT = 2000;
export const COPY_TEXT_LIMIT = 1 << 20;
const TOO_MANY = `it makes more than ${COPY_LIMIT} copies (or more than a MiB of their text): too many to take one by one`;

/** What copies may still be made: one budget for a repeat and every repeat nested in it. */
interface CopyBudget {
  copies: number;
  chars: number;
  over: boolean;
}

/** The copies a repeat makes, nested repeats unrolled; null when a list cannot be read, a body item may draw what the parse cannot count, or there are too many (`COPY_LIMIT`). */
export function copiesOf(text: string, rep: Repeat, outer: Record<string, string> = {}): RepeatCopy[] | null {
  return copiesWithin(text, rep, outer, { copies: COPY_LIMIT, chars: COPY_TEXT_LIMIT, over: false });
}

/** The copies, or why there are none: too many, or a list or body that cannot be read. */
function copiesOrWhy(text: string, rep: Repeat): { copies: RepeatCopy[] } | { why: string } {
  const budget: CopyBudget = { copies: COPY_LIMIT, chars: COPY_TEXT_LIMIT, over: false };
  const copies = copiesWithin(text, rep, {}, budget);
  if (copies) return { copies };
  return { why: budget.over ? TOO_MANY : 'its list (or a nested one) cannot be read, or its body has a command whose drawing cannot be counted' };
}

function copiesWithin(text: string, rep: Repeat, outer: Record<string, string>, budget: CopyBudget): RepeatCopy[] | null {
  const its = iterations(rep);
  if (!its) return null;
  const out: RepeatCopy[] = [];
  const spend = (chars: number, copies: number): boolean => {
    budget.chars -= chars;
    budget.copies -= copies;
    if (budget.chars < 0 || budget.copies < 0) budget.over = true;
    return !budget.over;
  };
  for (const it of its) {
    const b = { ...outer, ...it.bindings };
    const texts: string[] = [];
    const nested: RepeatCopy[] = [];
    for (const item of rep.body.items) {
      const t = substitute(text.slice(item.span.from, item.span.to), b);
      if (!spend(t.length, 0)) return null;
      if (item.kind === 'opaque' && item.what === 'foreach') {
        // the nested list may name the outer variables: read it again from its text with them replaced
        const inner = readRepeat(t, parseItems(t, 0, t.length)[0]!);
        const cs = inner ? copiesWithin(t, inner, b, budget) : null;
        if (!cs) return null;
        for (const c of cs) nested.push(c);
        continue;
      }
      if (item.kind === 'opaque' && item.what !== 'definition' && item.what !== 'text') return null;
      texts.push(simplify(t));
    }
    if (nested.length) {
      // the body's own statements around a nested loop: kept with its first copy (rare)
      if (texts.length) nested[0]!.text = [...texts, ...nested[0]!.text];
      for (const c of nested) out.push({ ...c, index: out.length });
    } else {
      if (!spend(0, 1)) return null;
      out.push({ index: out.length, bindings: b, text: texts, statements: [], confirmed: false });
    }
  }
  return out;
}

/** The path statements of copy text (scopes opened). */
function statementsOf(t: string): Statement[] | null {
  const out: Statement[] = [];
  for (const { item } of flatItems(parseItems(t, 0, t.length))) {
    if (item.kind === 'statement') out.push(item);
    else if (item.kind === 'opaque' && item.what !== 'definition' && item.what !== 'text') return null;
  }
  return out;
}

/**
 * The run's statements tied to the copies: in order, as many per copy as its text has path
 * statements; each copy confirmed when its statements were read whole and TikZ acted on the tokens
 * they predict and made as many nodes. Null (with why) when the counts do not agree.
 */
export function repeatCopies(text: string, rep: Repeat, m: ItemMatch): { copies: RepeatCopy[]; why: string | null } {
  const got = copiesOrWhy(text, rep);
  if ('why' in got) return { copies: [], why: got.why };
  const copies = got.copies;
  const per = copies.map((c) => c.text.map(statementsOf));
  if (per.some((l) => l.some((s) => s === null))) return { copies, why: 'its body has a command whose drawing cannot be counted' };
  const counts = per.map((l) => l.reduce((n, s) => n + s!.length, 0));
  const total = counts.reduce((a, b) => a + b, 0);
  if (total !== m.statements.length) return { copies, why: `the run made ${m.statements.length} statements where ${total} were read` };
  let k = 0;
  copies.forEach((c, i) => {
    c.statements = m.statements.slice(k, k + counts[i]!);
    k += counts[i]!;
    const sts = per[i]!.flatMap((l) => l!);
    c.confirmed = sts.every((st, j) => {
      const cap = c.statements[j]!;
      if (!st.whole) return false;
      const want = expectedTokens(st).map((w) => w.token).join(' ');
      const got = cap.tokens.map((t) => t.token).join(' ');
      const labels = nodeSpecs(st).reduce((n, s) => n + 1 + [...(s.options?.list ?? []), ...(s.options2?.list ?? [])].filter((o) => o.key === 'label' || o.key === 'pin').length, 0);
      return want === got && labels === cap.allNodes.length;
    });
  });
  return { copies, why: null };
}

// ---------------------------------------------------------------- unrolled text

/** The coordinates of a statement (its path's, its nodes' `at`s, a plot's points). */
function coordsOf(st: Statement): Coord[] {
  const out: Coord[] = [];
  for (const op of st.ops) {
    if (op.kind === 'coord') out.push(op);
    else if (op.kind === 'line' && op.target !== 'cycle') out.push(op.target);
    else if (op.kind === 'curve') out.push(op.c1, ...(op.c2 ? [op.c2] : []), op.target);
    else if (op.kind === 'shape' && op.target) out.push(op.target);
    else if (op.kind === 'to') out.push(op.target);
    else if (op.kind === 'plot') out.push(...(op.points ?? []));
  }
  for (const n of nodeSpecs(st)) if (n.at) out.push(n.at);
  return out;
}

/** Each coordinate's parts that are arithmetic on numbers (after the variables were replaced) worked out: `(2*1.5, {0.3+0.2})` → `(3, 0.5)`. */
export function simplify(t: string): string {
  const reps: Replacement[] = [];
  for (const { item } of flatItems(parseItems(t, 0, t.length))) {
    if (item.kind !== 'statement') continue;
    for (const c of coordsOf(item)) {
      if (c.form === 'calc' || c.form === 'xy' || c.form === 'polar') continue;
      const inner = t.slice(c.inner.from, c.inner.to);
      const sep = splitTop(inner);
      if (!sep) continue;
      for (const [a, b] of sep) {
        let x = a;
        let y = b;
        while (x < y && isBlank(inner[x])) x++;
        while (y > x && isBlank(inner[y - 1])) y--;
        let part = inner.slice(x, y);
        const m = /^([\s\S]*?)\s*(pt|cm|mm|in|bp)?$/.exec(part)!;
        const unit = m[2] && !/[A-Za-z]$/.test(m[1]!) ? m[2] : '';
        part = unit ? m[1]! : part;
        if (part.startsWith('{') && groupEnd(part, 0) === part.length) part = part.slice(1, -1);
        if (/^\s*[-+]?(?:\d+\.?\d*|\.\d+)\s*$/.test(part)) continue;
        const v = evaluate(part);
        if (v === null) continue;
        reps.push({ from: c.inner.from + x, to: c.inner.from + y, insert: shortNumber(v) + unit });
      }
    }
  }
  let out = t;
  for (const r of reps.sort((p, q) => q.from - p.from)) out = out.slice(0, r.from) + r.insert + out.slice(r.to);
  return out;
}

/** A coordinate's inside split at its one comma (or the colon of a polar one) outside groups: the two parts' offsets. */
function splitTop(s: string): Array<[number, number]> | null {
  let d = 0;
  let at = -1;
  let colon = -1;
  for (let k = 0; k < s.length; k++) {
    const c = s[k];
    if (c === '\\') k++;
    else if (c === '{' || c === '(') d++;
    else if (c === '}' || c === ')') d--;
    else if (d === 0 && c === ',') {
      if (at >= 0) return null;
      at = k;
    } else if (d === 0 && c === ':' && colon < 0) colon = k;
  }
  const k = at >= 0 ? at : colon;
  return k < 0 ? null : [
    [0, k],
    [k + 1, s.length],
  ];
}

/**
 * The repeat replaced by its copies, one item per line at its indentation, the variables replaced and
 * the coordinates' arithmetic worked out, so that each copy is a statement of its own. Nested repeats
 * are unrolled too unless `deep` is false. Null when a list cannot be read.
 */
export function unrollRepeat(text: string, rep: Repeat, o: { deep?: boolean } = {}): Replacement[] | null {
  const indent = indentAt(text, rep.span.from);
  let lines: string[];
  if (o.deep === false) {
    const its = iterations(rep);
    if (!its || its.length > COPY_LIMIT) return null;
    lines = its.flatMap((it) => rep.body.items.map((item) => simplify(substitute(text.slice(item.span.from, item.span.to), it.bindings))));
  } else {
    const copies = copiesOf(text, rep);
    if (!copies) return null;
    lines = copies.flatMap((c) => c.text);
  }
  return [{ from: rep.span.from, to: rep.span.to, insert: lines.join(`\n${indent}`) }];
}

// ---------------------------------------------------------------- edits of the list

/** The first range of a list: the entries it spans (the one or two before the dots, the dots, the end). */
export function rangeOf(rep: Repeat): { first: number; second: number | null; dots: number; end: number } | null {
  const e = rep.list.entries;
  const d = e.findIndex((x) => x.dots);
  if (d < 1 || d + 1 >= e.length) return null;
  const hasSecond = d >= 2 && !e[d - 2]!.dots;
  return { first: hasSecond ? d - 2 : d - 1, second: hasSecond ? d - 1 : null, dots: d, end: d + 1 };
}

/** The separator the list's author writes between entries. */
const separatorOf = (text: string, rep: Repeat): string => (rep.list.inner && /,\s/.test(text.slice(rep.list.inner.from, rep.list.inner.to)) ? ', ' : ',');

/** The list's entries replaced (written with the author's separator). Null for a list given as a macro. */
export function setRepeatList(text: string, rep: Repeat, entries: readonly string[]): Replacement[] | null {
  const inner = rep.list.inner;
  if (!inner) return null;
  const at = trivia(text, inner.from, inner.to);
  const lead = text.slice(inner.from, at).replace(/%[^\n]*\n?/g, '');
  const tail = /\s*$/.exec(text.slice(inner.from, inner.to))![0];
  return changed(text, [{ from: inner.from, to: inner.to, insert: lead + entries.join(separatorOf(text, rep)) + tail }]);
}

/** The text of a range from `from` by `step` to `to`: `a,...,b` for a step of ±1 when the author writes ranges so, else `a,a+step,...,b`. */
function rangeText(from: number, step: number, to: number, sep: string, short: boolean): string[] {
  const n = (v: number): string => shortNumber(v);
  if (short && Math.abs(step) === 1 && Math.sign(to - from) === Math.sign(step)) return [n(from), '...', n(to)];
  return [n(from), n(from + step), '...', n(to)];
}

/** A list of values as written: a range when it is an arithmetic progression of three or more numbers pgffor counts back exactly, else the values. */
function writeValues(vals: readonly number[], short: boolean): string[] {
  if (vals.length >= 3) {
    const step = vals[1]! - vals[0]!;
    if (vals.every((v, i) => Math.abs(v - (vals[0]! + i * step)) < 1e-9)) {
      const r = rangeText(vals[0]!, step, vals[vals.length - 1]!, ',', short);
      const back = listValues(r.map((t) => ({ span: { from: 0, to: 0 }, text: t, value: t, dots: t === '...' })));
      if (back && back.length === vals.length && back.every((b, i) => Math.abs(Number(b) - vals[i]!) < 1e-4)) return r;
    }
  }
  return vals.map(shortNumber);
}

/** The numbers of the list's values, or null when one is not a number (or the list cannot be read). */
export function numericValues(rep: Repeat): number[] | null {
  const v = listValues(rep.list.entries);
  if (!v || rep.list.macro !== null) return null;
  const out = v.map((x) => (/^\s*[-+]?(?:\d+\.?\d*|\.\d+)\s*$/.test(x) ? Number(x) : NaN));
  return out.some(Number.isNaN) ? null : out;
}

/** The list written as the range from `from` by `step` to `to` (an exact list when pgffor would drift). Null when it would make no copy, or for a macro list. */
export function setRepeatRange(text: string, rep: Repeat, from: number, to: number, step = to >= from ? 1 : -1): Replacement[] | null {
  if (step === 0 || Math.sign(to - from) * Math.sign(step) < 0) return null;
  const n = Math.floor((to - from) / step + 1e-9) + 1;
  if (n < 1 || n > 10000) return null;
  const vals = Array.from({ length: n }, (_, i) => from + i * step);
  const r = rangeOf(rep);
  return setRepeatList(text, rep, writeValues(vals, !!r && r.second === null));
}

/** The step of the list's range (its numbers kept from the first to as far as the end allows). Null when the list is not numeric. */
export function setRepeatStep(text: string, rep: Repeat, step: number): Replacement[] | null {
  const vals = numericValues(rep);
  if (!vals || vals.length === 0 || step === 0) return null;
  const from = vals[0]!;
  const end = vals.length > 1 ? (rangeOf(rep) ? Number(rep.list.entries[rangeOf(rep)!.end]!.value) : vals[vals.length - 1]!) : from + step;
  if (Number.isNaN(end) || Math.sign(end - from) * Math.sign(step) < 0) return null;
  return setRepeatRange(text, rep, from, end, step);
}

/**
 * How many copies: a numeric list keeps its first value and step and gets as many values (its end
 * moved); another list is cut, or refused (null) when it would have to grow.
 */
export function setRepeatCount(text: string, rep: Repeat, n: number): Replacement[] | null {
  if (n < 1 || !Number.isInteger(n) || rep.list.macro !== null) return null;
  const vals = numericValues(rep);
  if (vals && vals.length >= 1) {
    const step = vals.length >= 2 ? vals[1]! - vals[0]! : 1;
    const arithmetic = vals.every((v, i) => Math.abs(v - (vals[0]! + i * step)) < 1e-4);
    if (arithmetic) return setRepeatRange(text, rep, vals[0]!, vals[0]! + (n - 1) * step, step);
  }
  const values = listValues(rep.list.entries);
  if (!values || n > values.length) return null;
  if (n === values.length) return [];
  // the entries as the author wrote them when there is no range among the first n, else the values
  const kept = rep.list.entries.slice(0, n);
  return setRepeatList(text, rep, kept.some((e) => e.dots) ? values.slice(0, n) : kept.map((e) => e.text));
}

// ---------------------------------------------------------------- a repeat made from a statement

const CANDIDATES = ['\\x', '\\y', '\\i', '\\j', '\\k', '\\n', '\\t', '\\s'];

/**
 * A repeat made from one statement: the numbers chosen (one coordinate's x or y, and any others to
 * move with it) replaced by the variable (the first) or the variable plus their difference from it,
 * and `\foreach \x in {v,v+step,...,v+(count-1)step}` written before the statement. Null when a
 * number is not a plain one, or numbers with units differ.
 */
export function makeRepeat(text: string, st: Statement, targets: ReadonlyArray<{ coord: Coord; axis: 0 | 1 }>, o: { count?: number; step?: number; variable?: string } = {}): Replacement[] | null {
  const nums = targets.map((t) => t.coord.nums?.[t.axis]);
  if (nums.length === 0 || nums.some((n) => !n)) return null;
  const own = text.slice(st.span.from, st.span.to);
  const used = (v: string): boolean => new RegExp(`\\${v}(?![A-Za-z@])`).test(own);
  const variable = o.variable ?? CANDIDATES.find((v) => !used(v));
  if (!variable || !/^\\[A-Za-z]+$/.test(variable) || used(variable)) return null;
  const count = o.count ?? 5;
  const step = o.step ?? 1;
  if (count < 1 || step === 0) return null;
  const v0 = nums[0]!.value;
  const reps: Replacement[] = [];
  for (const n of nums) {
    const d = n!.value - v0;
    if (n!.unit !== '' && Math.abs(d) > 1e-9) return null;
    const expr = Math.abs(d) < 1e-9 ? variable : `${variable}${d > 0 ? '+' : '-'}${shortNumber(Math.abs(d))}`;
    reps.push({ from: n!.span.from, to: n!.span.to, insert: n!.unit ? `${expr} ${n!.unit}` : expr });
  }
  const vals = Array.from({ length: count }, (_, i) => v0 + i * step);
  const list = writeValues(vals, false).join(',');
  reps.push({ from: st.span.from, to: st.span.from, insert: `\\foreach ${variable} in {${list}} ` });
  return reps;
}
