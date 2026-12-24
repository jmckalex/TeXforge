/**
 * Writing the horizontal edges of one boundary (borders.ts): the rules between two rows, in the
 * table's manner.
 *
 * Only the rules that must change are written again: those over the columns asked for, those
 * they overlap, and partial rules of the same line next to an asked column (so that
 * `\cline{1-1}` and a new rule on column 2 become `\cline{1-2}`). Their text, with the
 * `\arrayrulecolor` commands around them, is replaced by the rules the wanted lines need; every
 * other rule keeps its bytes, and columns not asked for stay with the rule that drew them
 * (`\cmidrule(lr){2-3} \cmidrule(l){4-5}` is not made one rule).
 *
 * - A line over every column is one full rule: `\hline`, `\hline\hline`, makecell's `\Xhline{w}`;
 *   booktabs' `\toprule` (heavy, at the top), `\midrule` (light, inside), `\bottomrule` (heavy, at
 *   the bottom), `\specialrule{w}{0pt}{0pt}` (thick), or by the name the line was read from
 *   (`\toprule` after a longtable's caption, `\midrule[0.8pt]`).
 * - Over some columns, one rule a run: `\cline{a-b}`, `\Xcline{a-b}{w}`; booktabs'
 *   `\cmidrule(lr){a-b}` (trimmed on the sides inside the table, or as the rule it replaces was),
 *   `\cmidrule[w]` for heavy and thick runs.
 * - makecell's rules take no `\arrayrulecolor` (a plain `\hrule`): a coloured thick line over
 *   every column is `\specialrule{w}{0pt}{0pt}`, over some columns refused.
 * - Double over some columns (or crossing vertical rules) is `\hhline{…}` for the whole boundary
 *   (hhline), with `|` where a vertical rule meets it; in booktabs' style, cmidrules twice with
 *   `\morecmidrules` between.
 * - A colour is set by `\arrayrulecolor{c}` before the rules that take it and put back after
 *   them, so the colour in effect after the boundary is what it was.
 *
 * A boundary with no rule gets its rules where the table puts them: on a line of their own at the
 * rules' indentation, or after the row end on the row's line, as the table does.
 */
import type { BorderLine, BorderMap, HBound, HSeg } from './borders-read.ts';
import { colourArg, sameLine } from './borders-read.ts';
import type { Replacement } from './edit.ts';
import type { Grid } from './grid.ts';
import { LINE_RULES } from './grid.ts';
import type { Manner } from './manner.ts';
import { blank, lineEnd, lineStart, rowStart, rowStop } from './manner.ts';

/** What a border edit works with and writes into. */
export interface WriteCtx {
  g: Grid;
  s: string;
  /** Columns and rows. */
  C: number;
  n: number;
  m: Manner;
  /** booktabs' rules or `\hline`'s for single lines. */
  mode: 'booktabs' | 'hline';
  bounds: HBound[];
  /** The `\arrayrulecolor` in effect for each row's vertical rules. */
  rowState: Array<string | undefined>;
  map: BorderMap;
  /** Between two rules written on one line (the table's own, else nothing). */
  sep: string;
  /** Before a rule on a line of its own. */
  indent: string;
  reps: Replacement[];
  packages: Set<string>;
  notes: string[];
}

/** One asked edge of a boundary: its column, the line wanted, and whether the line there already is it. */
export interface HAsk {
  c: number;
  line: BorderLine | null;
  keep: boolean;
}

interface Item {
  /** First column, for ordering. */
  a: number;
  text: string;
  /** The rule colour it needs; null: any (a command that draws nothing). */
  colour: string | undefined | null;
}

const PARTIAL = new Set(['cline', 'cmidrule', 'cdashline', 'Xcline']);
const SECTION_ENDS: ReadonlySet<string> = new Set(['endhead', 'endfirsthead', 'endfoot', 'endlastfoot']);
const BOOKTABS_NAMES = new Set(['toprule', 'midrule', 'bottomrule', 'cmidrule', 'specialrule']);
const MAKECELL_NAMES = new Set(['Xhline', 'Xcline']);

/** `\arrayrulecolor` setting a colour (none: black). */
function arc(x: WriteCtx, c: string | undefined): string {
  x.packages.add('xcolor');
  return `\\arrayrulecolor${colourArg(c)}`;
}

/** The rules' text: colour commands where the colour changes, the rules joined by the table's separator, the colour put back at the end. */
export function assemble(x: WriteCtx, items: readonly Item[], stateIn: string | undefined, stateOut: string | undefined): string {
  let cur = stateIn;
  let out = '';
  let lastRule = false;
  for (const it of items) {
    if (it.colour !== null && it.colour !== cur) {
      out += arc(x, it.colour);
      cur = it.colour;
    } else if (lastRule) out += x.sep;
    out += it.text;
    lastRule = true;
  }
  if (cur !== stateOut) out += arc(x, stateOut);
  return out;
}

/** The replacement taking [from, to) away: its line when it has the line to itself, else it and the blanks before it (after it, when it starts its line). */
export function removeRange(s: string, from: number, to: number): Replacement {
  const ls = lineStart(s, from);
  const le = lineEnd(s, to);
  if (blank(s, ls, from) && blank(s, to, le)) return { from: ls, to: Math.min(s.length, le + 1), insert: '' };
  let f = from;
  while (f > ls && (s[f - 1] === ' ' || s[f - 1] === '\t')) f--;
  if (f === ls) {
    let t = to;
    while (s[t] === ' ' || s[t] === '\t') t++;
    return { from, to: t, insert: '' };
  }
  return { from: f, to, insert: '' };
}

/** The vertical line meeting boundary k at column boundary b, in the rows above or below it. */
function crossing(v: BorderMap['v'], k: number, n: number, b: number): BorderLine | null {
  return (k < n ? v[k]?.[b] : null) ?? (k > 0 ? v[k - 1]?.[b] : null) ?? null;
}

/** Which family writes a line: booktabs' rules, makecell's, or the kernel's. */
function familyOf(x: WriteCtx, l: BorderLine): 'booktabs' | 'makecell' | 'kernel' {
  if (BOOKTABS_NAMES.has(l.source)) return 'booktabs';
  if (MAKECELL_NAMES.has(l.source)) return 'makecell';
  if (l.source === 'hline' || l.source === 'cline' || l.source === 'hhline' || l.source === 'firsthline' || l.source === 'lasthline') return 'kernel';
  return x.mode === 'booktabs' ? 'booktabs' : l.style === 'thick' ? 'makecell' : 'kernel';
}

/** The rules for the wanted lines over the columns U (runs of one line, one rule each). */
function ruleItems(x: WriteCtx, k: number, want: ReadonlyArray<BorderLine | null>, U: ReadonlySet<number>, D: ReadonlySet<number>, affected: ReadonlySet<HSeg>, vAfter: BorderMap['v']): Item[] | string {
  const C = x.C;
  const n = x.n;
  // the rule drawing a column now (its first line): columns left as they are stay with their own rule
  const owner = (c: number): HSeg | undefined => [...affected].find((sg) => sg.layer === 0 && sg.cols[0] <= c && c <= sg.cols[1]);
  // a run's line is an asked column's where it has one (its source names the rule to write)
  const runs: Array<{ a: number; b: number; line: BorderLine; asked: boolean }> = [];
  for (const c of [...U].sort((p, q) => p - q)) {
    const l = want[c];
    if (!l) continue;
    const last = runs[runs.length - 1];
    const apart = !D.has(c) && !D.has(c - 1) && owner(c) !== owner(c - 1);
    if (last && last.b === c - 1 && sameLine(last.line, l) && !apart) {
      last.b = c;
      if (D.has(c) && !last.asked) [last.line, last.asked] = [l, true];
    } else runs.push({ a: c, b: c, line: l, asked: D.has(c) });
  }
  const full = U.size === C && runs.length === 1 && runs[0]!.a === 0 && runs[0]!.b === C - 1;
  const trim = (a: number, b: number): string => {
    const segs = [...affected].filter((sg) => sg.name === 'cmidrule' && sg.trim);
    const L = segs.find((sg) => sg.cols[0] === a);
    const R = segs.find((sg) => sg.cols[1] === b);
    const l = L ? L.trim!.l : a > 0 ? 'l' : '';
    const r = R ? R.trim!.r : b < C - 1 ? 'r' : '';
    return l || r ? `(${l}${r})` : '';
  };
  const range = (a: number, b: number): string => `${a + 1}-${b + 1}`;
  const book = (): void => void x.packages.add('booktabs');
  /** One run's rule, drawn once (a double run: its first line). */
  const once = (r: { a: number; b: number; line: BorderLine }, isFull: boolean): string | null => {
    const { a, b, line } = r;
    // a rule already drawing just this line is kept as written
    const same = [...affected].find((sg) => !sg.hh && sg.layer === 0 && sg.cols[0] === a && sg.cols[1] === b && sg.full === isFull && sameLine(sg.line, line) && sg.line.style !== 'double');
    if (same && (same.full || PARTIAL.has(same.name))) return x.s.slice(same.rule.lead.span.from, same.rule.lead.span.to);
    // booktabs' rules by the name the line was read from (\toprule, \midrule, \bottomrule), else by place
    const named = line.source === 'toprule' || line.source === 'midrule' || line.source === 'bottomrule' ? line.source : null;
    switch (line.style) {
      case 'single': {
        if (!isFull) return `\\cline{${range(a, b)}}`;
        const kept = [...affected].find((sg) => sg.full && (sg.name === 'firsthline' || sg.name === 'lasthline'));
        return `\\${kept?.name ?? 'hline'}`;
      }
      case 'dashed':
        x.packages.add('arydshln');
        return isFull ? '\\hdashline' : `\\cdashline{${range(a, b)}}`;
      case 'heavy':
        book();
        if (!isFull) return `\\cmidrule[\\heavyrulewidth]${trim(a, b)}{${range(a, b)}}`;
        if (named === 'toprule' || named === 'bottomrule') return `\\${named}`;
        return k === 0 ? '\\toprule' : k === n ? '\\bottomrule' : `\\${named ?? 'midrule'}[\\heavyrulewidth]`;
      case 'light':
      case 'double':
        book();
        if (!isFull) return `\\cmidrule${trim(a, b)}{${range(a, b)}}`;
        if (named === 'midrule') return '\\midrule';
        if (named) return `\\${named}[\\lightrulewidth]`;
        return k === 0 ? '\\toprule[\\lightrulewidth]' : k === n ? '\\bottomrule[\\lightrulewidth]' : '\\midrule';
      case 'thick': {
        const w = line.width || '1pt';
        if (familyOf(x, line) === 'booktabs') {
          book();
          if (!isFull) return `\\cmidrule[${w}]${trim(a, b)}{${range(a, b)}}`;
          return named ? `\\${named}[${w}]` : `\\specialrule{${w}}{0pt}{0pt}`;
        }
        // makecell's rules take no \arrayrulecolor: a coloured one across the row is booktabs' (as \Xhline, with no space around it)
        if (line.colour !== undefined) {
          if (!isFull) return null;
          book();
          return `\\specialrule{${w}}{0pt}{0pt}`;
        }
        x.packages.add('makecell');
        return isFull ? `\\Xhline{${w}}` : `\\Xcline{${range(a, b)}}{${w}}`;
      }
    }
  };
  if (!runs.some((r) => r.line.style === 'double')) {
    const items: Item[] = [];
    for (const r of runs) {
      const text = once(r, full);
      if (text === null) return "a thick rule over part of a row is makecell's \\Xcline, which takes no colour (\\arrayrulecolor): a thick rule there is black, a coloured one single";
      items.push({ a: r.a, text, colour: r.line.colour });
    }
    return items;
  }
  // doubles: the whole boundary (U is every column here)
  const doubles = runs.filter((r) => r.line.style === 'double');
  const bookish = doubles.some((r) => familyOf(x, r.line) === 'booktabs');
  const colour = doubles[0]!.line.colour;
  if (!bookish) {
    const crosses = Array.from({ length: C + 1 }, (_, b) => crossing(vAfter, k, n, b));
    if (full && crosses.every((l) => l === null)) return [{ a: 0, text: `\\hline${x.sep}\\hline`, colour }];
    if (want.some((l) => l && l.style !== 'single' && l.style !== 'double') || new Set(want.filter((l) => l).map((l) => l!.colour ?? '')).size > 1) {
      return 'a double line here is drawn with \\hhline, which draws only single and double lines of one colour';
    }
    let t = '';
    for (let b = 0; b <= C; b++) {
      const v = crosses[b];
      if (v) t += v.style === 'double' ? '||' : '|';
      if (b < C) t += want[b] === null ? '~' : want[b]!.style === 'double' ? '=' : '-';
    }
    x.packages.add('hhline');
    return [{ a: 0, text: `\\hhline{${t}}`, colour }];
  }
  book();
  if (full) {
    const name = k === 0 ? 'toprule' : k === n ? 'bottomrule' : 'midrule';
    return [{ a: 0, text: `\\${name}${x.sep}\\${name}`, colour }];
  }
  if (runs.some((r) => r.line.style === 'single' || r.line.style === 'dashed')) return "a double line in booktabs' style shares its boundary only with booktabs' rules";
  const texts = runs.map((r) => once(r, false));
  const second = doubles.map((r) => once(r, false));
  if ([...texts, ...second].some((t) => t === null)) return "a thick rule over part of a row is makecell's \\Xcline, which takes no colour (\\arrayrulecolor): a thick rule there is black, a coloured one single";
  const first = runs.map((r, i) => ({ a: r.a, text: texts[i]!, colour: r.line.colour }));
  return [...first, { a: C, text: '\\morecmidrules', colour: null }, ...doubles.map((r, i) => ({ a: C, text: second[i]!, colour: r.line.colour }))];
}

/**
 * Write boundary k's asked edges (`asks`) into `x.reps`. `vAfter`: the vertical edges as they will
 * be, for an `\hhline`'s crossings. A reason when it cannot be done, else null.
 */
export function writeBoundary(x: WriteCtx, k: number, asks: readonly HAsk[], vAfter: BorderMap['v']): string | null {
  const s = x.s;
  const C = x.C;
  const bound = x.bounds[k]!;
  const cur = x.map.h[k]!;
  const asked = new Map(asks.map((a) => [a.c, a]));
  const D = new Set(asks.filter((a) => !a.keep).map((a) => a.c));
  // a readable \hhline whose crossings the vertical edges no longer match is written again
  const hh = bound.segs.find((sg) => sg.hh);
  let force = false;
  if (hh?.hh?.readable) for (let b = 0; b <= C; b++) if ((crossing(vAfter, k, x.n, b) !== null) !== /[|:#]/.test(hh.hh.cross[b] ?? '')) force = true;
  if (!D.size && !force) return null;
  if (hh && !hh.hh!.readable) return `an \\hhline at boundary ${k} has an argument this editor does not read; it is changed by hand`;
  const fullAsk = D.size > 0 && asked.size === C && asks.every((a) => sameLine(a.line, asks[0]!.line));
  const want = Array.from({ length: C }, (_, c) => {
    const a = asked.get(c);
    return a && (D.has(c) || fullAsk) ? a.line : (cur[c] ?? null);
  });
  const all = (): Set<number> => new Set(Array.from({ length: C }, (_, c) => c));
  let U = fullAsk || force ? all() : new Set(D);
  const affected = new Set<HSeg>();
  const alone = (sg: HSeg): boolean => {
    for (let c = sg.cols[0]; c <= sg.cols[1]; c++) if (!sameLine(cur[c], sg.line)) return false;
    return true;
  };
  const grow = (): void => {
    for (let changed = true; changed; ) {
      changed = false;
      for (const sg of bound.segs) {
        if (affected.has(sg)) continue;
        let hit = false;
        for (let c = sg.cols[0]; c <= sg.cols[1] && !hit; c++) hit = U.has(c);
        if (!hit && PARTIAL.has(sg.name) && !sg.bad && sg.layer === 0 && alone(sg)) {
          for (const d of D) if ((sg.cols[1] === d - 1 || sg.cols[0] === d + 1) && sameLine(sg.line, want[d])) hit = true;
        }
        if (!hit) continue;
        affected.add(sg);
        for (let c = sg.cols[0]; c <= sg.cols[1]; c++) U.add(c);
        changed = true;
      }
    }
  };
  grow();
  if ([...U].some((c) => want[c]?.style === 'double') || [...affected].some((sg) => sg.hh)) {
    U = all();
    grow();
  }
  const bad = [...affected].find((sg) => sg.bad);
  if (bad) return `a \\${bad.name} at boundary ${k} whose columns are not read`;
  const items = ruleItems(x, k, want, U, D, affected, vAfter);
  if (typeof items === 'string') return items;
  const leads = bound.leads;
  const index = (sg: HSeg): number => leads.indexOf(sg.rule);
  const gapBlank = (i: number, j: number): boolean => /^\s*$/.test(s.slice(leads[i]!.lead.span.to, leads[j]!.lead.span.from));
  if (affected.size) {
    const list = [...affected];
    if (new Set(list.map((sg) => sg.rule.source)).size > 1) return `the rules at boundary ${k} are split by a longtable head or foot`;
    const src = list[0]!.rule.source;
    let lo = Math.min(...list.map(index));
    let hi = Math.max(...list.map(index));
    while (lo > 0 && leads[lo - 1]!.name === 'arrayrulecolor' && leads[lo - 1]!.source === src && gapBlank(lo - 1, lo)) lo--;
    while (hi + 1 < leads.length && leads[hi + 1]!.name === 'arrayrulecolor' && leads[hi + 1]!.source === src && gapBlank(hi, hi + 1)) hi++;
    for (let i = lo; i <= hi; i++) {
      const nm = leads[i]!.name;
      if (!LINE_RULES.has(nm) && nm !== 'arrayrulecolor' && nm !== 'morecmidrules') return `the rules at boundary ${k} are mixed with \\${nm}`;
      if (i > lo && s.slice(leads[i - 1]!.lead.span.to, leads[i]!.lead.span.from).includes('%')) return `a comment lies between the rules at boundary ${k}`;
    }
    const kept = bound.segs.filter((sg) => !affected.has(sg) && index(sg) >= lo && index(sg) <= hi);
    if (kept.some((sg) => sg.layer > 0)) return `the rules at boundary ${k} have a second line (\\morecmidrules) beside the ones to change`;
    const all = kept.length ? [...items, ...kept.map((sg) => ({ a: sg.cols[0], text: s.slice(sg.rule.lead.span.from, sg.rule.lead.span.to), colour: sg.line.colour }))].sort((p, q) => p.a - q.a) : items;
    const stateIn = bound.before[lo];
    const stateOut = hi + 1 < leads.length ? bound.before[hi + 1] : bound.stateOut;
    const text = assemble(x, all, stateIn, stateOut);
    const from = leads[lo]!.lead.span.from;
    const to = leads[hi]!.lead.span.to;
    x.reps.push(text === '' ? removeRange(s, from, to) : { from, to, insert: text });
    return null;
  }
  if (!items.length) return null;
  if (bound.segs.length) {
    // beside the boundary's rules: before the first one further right, else after the last
    const first = items[0]!.a;
    const right = bound.segs.find((sg) => sg.cols[0] > first);
    if (right) {
      let i = index(right);
      while (i > 0 && leads[i - 1]!.name === 'arrayrulecolor' && leads[i - 1]!.source === right.rule.source && gapBlank(i - 1, i)) i--;
      const state = bound.before[i];
      x.reps.push({ from: leads[i]!.lead.span.from, to: leads[i]!.lead.span.from, insert: `${assemble(x, items, state, state)}${x.sep}` });
      return null;
    }
    const last = bound.segs[bound.segs.length - 1]!;
    let i = index(last);
    while (i + 1 < leads.length && leads[i + 1]!.name === 'arrayrulecolor' && leads[i + 1]!.source === last.rule.source && gapBlank(i, i + 1)) i++;
    const state = i + 1 < leads.length ? bound.before[i + 1] : bound.stateOut;
    x.reps.push({ from: leads[i]!.lead.span.to, to: leads[i]!.lead.span.to, insert: `${x.sep}${assemble(x, items, state, state)}` });
    return null;
  }
  x.reps.push(emptyInsert(x, k, items));
  return null;
}

/** New rules at a boundary that has none, where the table puts its rules. */
function emptyInsert(x: WriteCtx, k: number, items: readonly Item[]): Replacement {
  const s = x.s;
  const m = x.m;
  const g = x.g;
  const bound = x.bounds[k]!;
  // after a colour command already there, so that the rules take it
  const colours = bound.leads.filter((r) => r.name === 'arrayrulecolor');
  if (colours.length) {
    const lastC = colours[colours.length - 1]!;
    const i = bound.leads.indexOf(lastC);
    const state = i + 1 < bound.leads.length ? bound.before[i + 1] : bound.stateOut;
    const text = assemble(x, items, state, state);
    const at = lastC.lead.span.to;
    const le = lineEnd(s, at);
    return /^[ \t\r]*(%.*)?$/.test(s.slice(at, le)) ? { from: le, to: le, insert: `\n${x.indent}${text}` } : { from: at, to: at, insert: text };
  }
  const text = assemble(x, items, bound.stateIn, bound.stateIn);
  if (k === 0) {
    const r0 = g.rows[0]!.row;
    const firstLead = r0.lead.find((l) => l.kind === 'lead');
    const P = firstLead ? firstLead.span.from : rowStart(r0);
    const ls = lineStart(s, P);
    const body = g.table.body.from;
    if (blank(s, ls, P)) {
      // rules after the row end on the row's line: the top one ends the `\begin` line
      if (m.ruleOnRowLine && ls > body && /^[ \t]*\r?\n$/.test(s.slice(body, ls))) return { from: body, to: body, insert: ` ${text}` };
      return { from: ls, to: ls, insert: `${x.indent}${text}\n` };
    }
    return { from: P, to: P, insert: `${text} ` };
  }
  // a longtable section with no row of its own between the rows (`\endlastfoot` alone): its rules go in it
  const between = g.table.rows.slice(g.rows[k - 1]!.source + 1, k < x.n ? g.rows[k]!.source : undefined);
  const section = between.filter((r) => r.end && SECTION_ENDS.has(r.end.kind) && r.cells.every((c) => c.content.from === c.content.to)).pop();
  if (section) {
    const at = section.end!.span.from;
    const ls = lineStart(s, at);
    return blank(s, ls, at) ? { from: ls, to: ls, insert: `${x.indent}${text}\n` } : { from: at, to: at, insert: `${text} ` };
  }
  const prev = g.rows[k - 1]!.row;
  const stop = rowStop(prev);
  if (!prev.end) return { from: stop, to: stop, insert: `${m.endSep}${m.rowEnd}${m.ruleOnRowLine ? ' ' : `\n${x.indent}`}${text}` };
  const next = k < x.n ? g.rows[k]!.row : null;
  const le = lineEnd(s, stop);
  if (next && rowStart(next) < le) return { from: stop, to: stop, insert: ` ${text}` };
  if (m.ruleOnRowLine) return { from: stop, to: stop, insert: ` ${text}` };
  if (/^[ \t\r]*(%.*)?$/.test(s.slice(stop, le))) return { from: le, to: le, insert: `\n${x.indent}${text}` };
  return { from: stop, to: stop, insert: ` ${text}` };
}
