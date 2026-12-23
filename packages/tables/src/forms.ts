/**
 * The three forms a column's numbers take (docs/25 §4, stage 6), and the rewriting of a number from
 * one to another, part by part:
 *
 * - **text** (`l`, `c`, `r`, `p{…}`…): the cell is text, so a minus wants `$-$`, `\textminus` or
 *   math round the number, `\pm` and `\times 10^{…}` want math, and anything goes otherwise;
 * - **S** (siunitx): the cell is siunitx's input. A bare `-`, `\pm`, `e5`; no `$`; no group
 *   separators (siunitx 3 ends a number at `\,`; grouping is its options); text before or after the number is printed as text,
 *   aligned, and a brace group is text (a header, a missing value). Zero-width commands before the
 *   number (`\bfseries`, `\color`) apply to it;
 * - **D** (dcolumn, `D{<in>}{<out>}{<places>}`): the cell is math, split at the input separator.
 *   One number per cell (a second separator splits again): a bare `-`, no `$`, no separate
 *   uncertainty (written compact), exponents as `\times 10^{…}`, text in `\mbox{…}`, and text cells
 *   in `\multicolumn{1}{c}{…}`, as dcolumn's documentation advises.
 *
 * `rewriteNumber` gives the replacements that write a number read in one form (numbers.ts) in
 * another, touching only the parts that must change.
 */
import { compactDigits } from './columns.ts';
import type { Replacement } from './edit.ts';
import type { NumberReading, Part, SignStyle } from './numbers.ts';
import { groupDigits } from './numbers.ts';
import type { Arg, Span } from './scan.ts';
import type { ColumnType, SpecColumn } from './spec.ts';
import type { Table } from './parse.ts';
import { makeDec, partsOf } from './decimal.ts';
import { signText } from './cellwrite.ts';

/** dcolumn's third argument: decimals to the right (`2`), centred on the separator (`-1`), or digits on each side (`3.2`). */
export type DPlaces = { kind: 'right'; decimals: number } | { kind: 'centre' } | { kind: 'both'; left: number; right: number };

export interface KeyVal {
  key: string;
  value: string | null;
  /** The pair, without the commas round it. */
  span: Span;
  valueSpan: Span | null;
}

export type ColumnKind =
  | { kind: 'text'; letter: string }
  | { kind: 'S'; arg: Arg | null; options: KeyVal[]; viaType: string | null }
  | { kind: 'D'; input: string; output: string; places: DPlaces; placesText: string; viaType: string | null };

/** `key=value` pairs of an option list (commas at brace depth 0 split them). */
export function keyvals(s: string, inner: Span): KeyVal[] {
  const out: KeyVal[] = [];
  let depth = 0;
  let start = inner.from;
  const push = (end: number): void => {
    let a = start;
    let b = end;
    while (a < b && /\s/.test(s[a]!)) a++;
    while (b > a && /\s/.test(s[b - 1]!)) b--;
    if (a >= b) return;
    const piece = s.slice(a, b);
    let eq = -1;
    let d = 0;
    for (let i = 0; i < piece.length; i++) {
      if (piece[i] === '{') d++;
      else if (piece[i] === '}') d--;
      else if (piece[i] === '=' && d === 0) {
        eq = i;
        break;
      }
    }
    if (eq < 0) out.push({ key: piece.trim(), value: null, span: { from: a, to: b }, valueSpan: null });
    else {
      let va = a + eq + 1;
      while (va < b && /\s/.test(s[va]!)) va++;
      out.push({ key: piece.slice(0, eq).trim(), value: s.slice(va, b), span: { from: a, to: b }, valueSpan: { from: va, to: b } });
    }
  };
  for (let i = inner.from; i < inner.to; i++) {
    const c = s[i];
    if (c === '\\') i++;
    else if (c === '{') depth++;
    else if (c === '}') depth--;
    else if (c === ',' && depth === 0) {
      push(i);
      start = i + 1;
    }
  }
  push(inner.to);
  return out;
}

/** A user column type's body with its arguments put in (`D{.}{.}{#1}` with `2` → `D{.}{.}{2}`). */
function expandType(s: string, entry: SpecColumn['entry'], t: ColumnType): string {
  return t.body.replace(/#(\d)/g, (_, d: string) => {
    const a = entry.args[Number(d) - 1];
    return a ? s.slice(a.inner.from, a.inner.to) : '';
  });
}

/** Parse dcolumn's places argument. */
export function parsePlaces(text: string): DPlaces | null {
  const t = text.trim();
  if (/^-\d+$/.test(t)) return { kind: 'centre' };
  if (/^\d+$/.test(t)) return { kind: 'right', decimals: Number(t) };
  const m = /^(\d+)[.,](\d+)$/.exec(t);
  return m ? { kind: 'both', left: Number(m[1]), right: Number(m[2]) } : null;
}

/** A `D{in}{out}{places}` text read, or null. */
function readD(body: string): { input: string; output: string; placesText: string } | null {
  const m = /^\s*D\s*\{([^{}]*)\}\s*\{((?:[^{}]|\{[^{}]*\})*)\}\s*\{([^{}]*)\}\s*$/.exec(body);
  return m ? { input: m[1]!.trim(), output: m[2]!.trim(), placesText: m[3]!.trim() } : null;
}

/** What kind of column a spec column is: text, siunitx's `S`, or dcolumn's `D` (directly or through a `\newcolumntype`). */
export function columnKindOf(t: Table, c: SpecColumn | null, types?: ReadonlyMap<string, ColumnType>): ColumnKind {
  if (!c) return { kind: 'text', letter: '?' };
  const s = t.text;
  const e = c.entry;
  if (e.letter === 'S' && !types?.has('S')) {
    const arg = e.args[0] && s[e.args[0].span.from] === '[' ? e.args[0] : null;
    return { kind: 'S', arg, options: arg ? keyvals(s, arg.inner) : [], viaType: null };
  }
  if (e.letter === 'D' && !types?.has('D') && e.args.length === 3) {
    const [a, b, p] = e.args as [Arg, Arg, Arg];
    const placesText = s.slice(p.inner.from, p.inner.to).trim();
    const places = parsePlaces(placesText);
    if (places) return { kind: 'D', input: s.slice(a.inner.from, a.inner.to).trim(), output: s.slice(b.inner.from, b.inner.to).trim(), places, placesText, viaType: null };
  }
  const ty = types?.get(e.letter);
  if (ty && e.columns === 1) {
    const body = expandType(s, e, ty);
    const d = readD(body);
    const places = d ? parsePlaces(d.placesText) : null;
    if (d && places) return { kind: 'D', input: d.input, output: d.output, places, placesText: d.placesText, viaType: e.letter };
    const sm = /^\s*S\s*(?:\[(.*)\])?\s*$/s.exec(body);
    if (sm) return { kind: 'S', arg: null, options: sm[1] ? keyvals(sm[1], { from: 0, to: sm[1].length }) : [], viaType: e.letter };
  }
  return { kind: 'text', letter: e.letter };
}

/** The value of a key in a list (the last one wins, as in pgfkeys and l3keys); undefined when absent, null without a value. */
export function optionValue(options: readonly KeyVal[], key: string): string | null | undefined {
  let v: string | null | undefined;
  for (const o of options) if (o.key === key) v = o.value;
  return v;
}

/** A value without one pair of braces round it (`{,}` → `,`). */
export const unbraced = (v: string | null | undefined): string | null => (v == null ? null : /^\{.*\}$/s.test(v.trim()) ? v.trim().slice(1, -1) : v.trim());

// ------------------------------------------------------------------------------------ rewriting a number

/** The form to write a number in. */
export type Target =
  | { kind: 'S' }
  | { kind: 'D'; sep: string }
  | {
      kind: 'text';
      /** The sign's style; `inmath` puts the whole number in one `$…$`. */
      sign: SignStyle;
      /** Group digits with this separator (from at least `groupMin` digits); undefined: as written. */
      group?: string | null;
      groupMin?: number;
      /** Write this decimal marker; undefined: as written. */
      marker?: string;
      /** Write exponents as `e5` or `\times 10^{5}`; undefined: as written. */
      exponent?: 'e' | 'times';
      /** Write uncertainties compact or separate (with this sign, `$\pm$` by default); undefined: as written. */
      uncertainty?: { style: 'compact' | 'separate'; pm?: string };
    };

/** Whether text begins with what an `S` column would take as part of the number, or with a space it would drop. */
const startsNumberish = (t: string): boolean => /^(?:[\s~0-9.,+\-()<>=eEdD]|\\[,;: !]|\\pm(?![A-Za-z])|\\mp(?![A-Za-z])|\\thinspace)/.test(t);

/**
 * The replacements that write `n` in the target form, or null when it cannot be written so (the
 * caller then treats the cell as text). Only the parts that must change are written.
 */
export function rewriteNumber(n: NumberReading, t: Target): Replacement[] | null {
  const s = n.text;
  const reps: Replacement[] = [];
  const handled: Part[] = [];
  const put = (p: Part, insert: string): void => {
    reps.push({ from: p.from, to: p.to, insert });
    handled.push(p);
  };
  const keep = (p: Part): void => {
    handled.push(p);
  };
  const text = (p: Part): string => s.slice(p.from, p.to);
  // a sign inside the number's math: only a signed number is put in math
  const whole = t.kind === 'text' && t.sign === 'inmath' && n.sign !== null && n.sign.style !== 'paren';
  // the mode each part is written for: siunitx's input, math (dcolumn, or a number in one $…$), text
  const mode: 'si' | 'math' | 'text' = t.kind === 'S' ? 'si' : t.kind === 'D' || whole ? 'math' : 'text';
  const hasOwnMath = (p: Part): boolean => text(p).includes('$') || text(p).includes('\\(');
  const inNumberMath = n.math === 'whole';
  // wrappers
  let boldDigits = false;
  for (const w of n.wrappers) {
    if (w.name === '\\num' || w.name === '\\tablenum') {
      if (mode !== 'text') {
        put(w.open, '');
        put(w.close, '');
      } else {
        keep(w.open);
        keep(w.close);
      }
    } else if (w.name === '\\textbf' || w.name === '\\textit' || w.name === '\\emph') {
      if (mode === 'si') {
        put(w.open, w.name === '\\textbf' ? '\\bfseries ' : '\\itshape ');
        put(w.close, '');
      } else if (mode === 'math' && t.kind === 'D' && w.name === '\\textbf') {
        put(w.open, '');
        put(w.close, '');
        boldDigits = true;
      } else {
        keep(w.open);
        keep(w.close);
      }
    } else if (w.name === '\\qty' || w.name === '\\SI') {
      if (mode !== 'text') put(w.open, '');
      else keep(w.open);
      keep(w.close);
    } else {
      keep(w.open);
      keep(w.close);
    }
  }
  // `\bfseries` before the number in an S cell, going to D: bold digits instead
  if (n.decor && t.kind === 'D' && /\\(bfseries|bf)\b/.test(text(n.decor))) {
    put(n.decor, text(n.decor).replace(/\\(?:bfseries|bf)\b\s*/, ''));
    boldDigits = true;
  }
  if (n.decor && !handled.includes(n.decor)) keep(n.decor);
  // the comparator
  if (n.comparator) {
    const c = n.comparator.text.replace(/^\\text(less|greater)$/, (_, x: string) => (x === 'less' ? '<' : '>'));
    const bare = c;
    if (mode === 'text' && !inNumberMath) put(n.comparator.part, text(n.comparator.part).includes('$') ? text(n.comparator.part) : `$${bare}$`);
    else if (text(n.comparator.part).includes('$') || c !== n.comparator.text) put(n.comparator.part, bare);
    else keep(n.comparator.part);
  }
  // the prefix (a currency)
  if (n.prefix) {
    const pt = text(n.prefix.part);
    if (mode === 'math' && t.kind === 'D' && !/^\\\$\s*$/.test(pt.trim())) put(n.prefix.part, `\\mbox{${pt.trimEnd()}}`);
    else if (mode === 'text' && /^\\mbox\{.*\}$/.test(pt.trim())) put(n.prefix.part, pt.trim().slice(6, -1));
    else keep(n.prefix.part);
  }
  // the sign
  const sg = n.sign;
  const core = coreSpan(n);
  if (sg) {
    if (sg.style === 'paren') {
      // S brackets negatives by an option; D cannot keep a `)` after an integer clear of the separator's place
      if (mode === 'si' || t.kind === 'D') {
        put(sg.part, '-');
        if (sg.close) put(sg.close, '');
      } else {
        keep(sg.part);
        if (sg.close) keep(sg.close);
      }
    } else if (mode === 'si' || mode === 'math') {
      if (text(sg.part) !== sg.char) put(sg.part, sg.char);
      else keep(sg.part);
    } else {
      const want = t.kind === 'text' ? t.sign : 'ascii';
      const out = signText(want === 'inmath' ? 'ascii' : want, sg.char);
      if (want === 'paren' && sg.char === '-') {
        put(sg.part, '(');
        reps.push({ from: core.to, to: core.to, insert: ')' });
      } else if (text(sg.part) !== out) put(sg.part, out);
      else keep(sg.part);
    }
  }
  if (n.enclosed) {
    keep(n.enclosed.open);
    keep(n.enclosed.close);
  }
  // the mantissa: groups and marker
  const u = n.uncertainty;
  let decimals = n.decimals;
  let padTo = (decimals ?? '').length;
  const toCompact = u?.style === 'separate' && (t.kind === 'D' || (t.kind === 'text' && t.uncertainty?.style === 'compact'));
  if (toCompact) padTo = Math.max(padTo, Math.max(u!.value.scale, 0));
  if (n.digits.from < n.digits.to) {
    let group = n.group;
    let marker: string | null = n.marker;
    if (mode === 'si') {
      // siunitx 3 ends a number at `\,` (the rest is printed as text after it) and errors on `{,}`: it
      // groups digits itself (group-separator, group-minimum-digits), so the separators go
      group = null;
      if (marker === '{,}') marker = ',';
    } else if (t.kind === 'D') {
      if (group === ',' ) group = '{,}';
      else if (group === ' ' || group === "'" || group === '\u2009' || group === '\u202f' || group === '\u00a0') group = '\\,';
      if (marker !== null && marker !== t.sep) marker = t.sep;
    } else if (t.kind === 'text') {
      if (t.group !== undefined && t.group !== group) group = t.group;
      if (t.marker !== undefined && marker !== null) marker = t.marker;
      // braces a comma needs in math only (D's `{,}`) come off in text, unless asked for
      if (t.marker === undefined && marker === '{,}' && !inNumberMath) marker = ',';
      if (t.group === undefined && group === '{,}' && !inNumberMath) group = ',';
    }
    if (padTo > (decimals ?? '').length) {
      decimals = (decimals ?? '') + '0'.repeat(padTo - (decimals ?? '').length);
      if (marker === null) marker = t.kind === 'D' ? t.sep : '.';
    }
    // a grouped number keeps its grouping (with the new separator); an ungrouped one is grouped only when a text target asks
    const int = n.group ? groupDigits(n.integer, group, 1) : t.kind === 'text' && t.group ? groupDigits(n.integer, t.group, t.groupMin ?? 4) : n.integer;
    const body = boldDigits ? `${n.integer ? `\\mathbf{${int}}` : ''}${decimals !== null ? `${marker}\\mathbf{${decimals}}` : ''}` : `${int}${decimals !== null ? `${marker}${decimals}` : ''}`;
    if (body !== text(n.digits)) put(n.digits, body);
    else keep(n.digits);
  }
  // the uncertainty
  if (u) {
    const toSeparate = u.style === 'compact' && t.kind === 'text' && t.uncertainty?.style === 'separate';
    if (toSeparate) {
      const { integer, decimals: ud } = partsOf(u.value);
      const value = ud ? `${integer}${n.marker ?? '.'}${ud}` : integer;
      const pm = t.uncertainty!.pm ?? (inNumberMath ? '\\pm' : '$\\pm$');
      put(u.part, ` ${inNumberMath ? pm.replace(/\$/g, '') : pm} ${value}`);
    } else if (u.style === 'compact') keep(u.part);
    else if (toCompact) put(u.part, `(${compactDigits(u.value, padTo)})`);
    else {
      const pmPart = { from: u.part.from, to: u.valuePart.from };
      const want = mode === 'text' && !inNumberMath ? ' $\\pm$ ' : ' \\pm ';
      const cur = text(pmPart);
      const ok = mode === 'text' && !inNumberMath ? cur.includes('$') || u.pm === '±' || u.pm === '\\textpm' : !cur.includes('$') && (u.pm === '\\pm' || u.pm === '+-');
      if (ok) keep(pmPart);
      else put(pmPart, want);
      keep(u.valuePart);
    }
  }
  // the exponent
  const e = n.exponent;
  if (e) {
    const sign = e.value < 0 ? '-' : '';
    const pow = `${sign}${Math.abs(e.value)}`;
    if (mode === 'si') {
      if (e.style === 'times') put(e.part, `e${pow}`);
      else keep(e.part);
    } else if (mode === 'math') {
      if (e.style === 'e') put(e.part, `\\times 10^{${pow}}`);
      else if (hasOwnMath(e.part)) put(e.part, text(e.part).replace(/\$/g, ''));
      else keep(e.part);
    } else {
      const want = t.kind === 'text' ? t.exponent : undefined;
      if (want === 'e' && e.style === 'times' && !inNumberMath) put(e.part, `e${pow}`);
      else if (want === 'times' && e.style === 'e') put(e.part, inNumberMath ? ` \\times 10^{${pow}}` : `$\\times 10^{${pow}}$`);
      else if (e.style === 'e' && !inNumberMath && t.kind === 'text' && /[eE]/.test(text(e.part)[0]!) && n.wrappers.length === 0) keep(e.part);
      else if (e.style === 'times' && !hasOwnMath(e.part) && !inNumberMath) put(e.part, `$${text(e.part).trim().startsWith('\\') ? text(e.part).trim() : text(e.part)}$`);
      else keep(e.part);
    }
  }
  // marks
  if (n.marks) {
    const mt = text(n.marks);
    if (mode === 'math' && hasOwnMath(n.marks)) put(n.marks, mt.replace(/\$/g, ''));
    else if ((mode === 'text' || mode === 'si') && mt.includes('^') && !hasOwnMath(n.marks) && !(inNumberMath && mode === 'text')) put(n.marks, `$${mt}$`);
    else keep(n.marks);
  }
  // the suffix
  const sf = n.suffix;
  if (sf) {
    const st = text(sf.part);
    if (sf.macro === 'qty' || sf.macro === 'SI') {
      const unit = `${sf.macro === 'SI' ? '\\si' : '\\unit'}{${sf.unit}}`;
      // `\qty{3.5}{\metre}`: the close of the number's argument and the unit argument
      const qw = n.wrappers.find((w) => w.name === '\\qty' || w.name === '\\SI')!;
      const span = { from: qw.close.from, to: sf.part.to };
      handled.push(qw.close);
      if (mode === 'si') put(span, `{\\,${unit}}`);
      else if (mode === 'math') put(span, `\\mbox{\\,${unit}}`);
      else keep(sf.part);
    } else if (mode === 'si') {
      const braced = /^\{.*\}$/s.test(st.trim());
      if (!braced && startsNumberish(st)) put(sf.part, `{${st}}`);
      else keep(sf.part);
    } else if (mode === 'math') {
      const percent = sf.kind === 'percent' && /^(\\,)?\\%$/.test(st.trim());
      const inner = /^\{(.*)\}$/s.exec(st.trim());
      if (percent) keep(sf.part);
      else put(sf.part, `\\mbox{${inner ? inner[1] : st}}`);
    } else {
      // out of the braces (S) or the `\mbox` (D) the other forms put round it
      const lead = /^\s*(?:\\mbox\s*)?/.exec(st)![0].length;
      const end = st.trimEnd().length;
      if (st[lead] === '{' && closeOf(st, lead) === end - 1) put(sf.part, st.slice(0, /^\s*/.exec(st)![0].length) + st.slice(lead + 1, end - 1));
      else keep(sf.part);
    }
  }
  // the math toggles that are not in a part handled above: the number's own `$…$`
  const inside = (p: Part): boolean => handled.some((h) => h.from <= p.from && p.to <= h.to) || reps.some((r) => r.from <= p.from && p.to <= r.to && r.from < r.to);
  const free = n.toggles.filter((x) => !inside(x));
  if (mode === 'si' || (mode === 'math' && t.kind === 'D')) for (const x of free) put(x, '');
  else if (whole) {
    // one $…$ round the core: the core's own toggles go, and a pair is written unless it is there
    if (!(n.math === 'whole' && free.length === 2)) {
      for (const x of n.toggles) if (!reps.some((r) => r.from === x.from && r.to === x.to)) reps.push({ from: x.from, to: x.to, insert: '' });
      const from = Math.min(core.from, n.comparator?.part.from ?? Infinity);
      reps.push({ from, to: from, insert: '$' });
      reps.push({ from: core.to, to: core.to, insert: '$' });
      // parts written with their own toggles above lose them
      for (const r of reps) if (r.insert.startsWith('$') && r.insert.endsWith('$') && r.insert.length > 2) r.insert = r.insert.slice(1, -1);
      if (sg && sg.style !== 'paren') {
        const r = reps.find((x) => x.from === sg.part.from && x.to === sg.part.to);
        if (r) r.insert = sg.char;
        else reps.push({ from: sg.part.from, to: sg.part.to, insert: sg.char });
      }
    }
  } else if (mode === 'text' && n.math === 'whole' && free.length === 2) {
    // out of the number's math: only when nothing left needs it
    const needs = (u?.style === 'separate' && !handled.some((h) => reps.some((r) => r.from === h.from && r.insert.includes('$')))) || (e?.style === 'times') || (n.marks && text(n.marks).includes('^'));
    if (!needs && sg && t.kind === 'text' && t.sign !== 'inmath') for (const x of free) put(x, '');
    else if (sg && t.kind === 'text' && t.sign !== 'inmath') {
      // the number keeps its math; its sign is a plain minus inside it
      const r = reps.find((x) => x.from === sg.part.from);
      if (r) r.insert = sg.char;
    }
  }
  return reps.filter((r) => r.insert !== s.slice(r.from, r.to));
}

/** The index of the `}` closing the `{` at i, or -1. */
function closeOf(t: string, i: number): number {
  let depth = 0;
  for (let k = i; k < t.length; k++) {
    const c = t[k];
    if (c === '\\') k++;
    else if (c === '{') depth++;
    else if (c === '}' && --depth === 0) return k;
  }
  return -1;
}

/** From a number's sign (or first digit) to its last digit, uncertainty or exponent. */
export function coreSpan(n: NumberReading): Part {
  const from = Math.min(n.sign?.part.from ?? Infinity, n.digits.from, n.exponent?.part.from ?? Infinity);
  const to = Math.max(n.digits.to, n.uncertainty?.part.to ?? 0, n.exponent?.part.to ?? 0);
  return { from, to };
}

/** The digits a value takes in units of a given number of decimals (for the uncertainty of a padded value). */
export function scaledDigits(v: { digits: string; scale: number }, decimals: number): string {
  return partsOf(makeDec(false, v.digits, v.scale - decimals)).integer;
}
