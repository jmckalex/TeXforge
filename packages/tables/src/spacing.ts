/**
 * `\arraystretch` and `\tabcolsep` round one table (docs/25 stage 7), as the Inspector's table fields
 * set them. They must not leak into the tables after: each is set inside a group that holds the
 * table, the float (or any environment, or a box command's argument) round it, else a
 * `\begingroup`…`\endgroup` written for it, which goes again with the last setting. A tblr table has
 * keys for both: `stretch` and `colsep`.
 */
import type { Replacement } from './edit.ts';
import type { FoundTable } from './find.ts';
import { envParts, indentOf, innermost, lastArgOpen, lineStartOf, removeRange, startsLine } from './layout-around.ts';
import type { LayoutResult } from './layout-util.ts';
import { done, no } from './layout-util.ts';
import { parseTable } from './parse.ts';
import { argAt, skipTrivia } from './scan.ts';
import type { Span } from './scan.ts';
import { setTblrKeys, tblrKeyValue } from './tblr-edit.ts';

export interface SpacingSetting {
  /** The value as written (`1.2`, `4pt`). */
  value: string;
  /** The whole command (`\renewcommand{\arraystretch}{1.2}`). */
  span: Span;
  /** The value's text. */
  valueSpan: Span;
}

export interface Spacing {
  arraystretch: SpacingSetting | null;
  tabcolsep: SpacingSetting | null;
  /** What groups them: the container round the table, a `\begingroup` written for them, or nothing yet. */
  group: 'container' | 'begingroup' | null;
  /** In a tblr table: the keys' values instead (`stretch`, `colsep`). */
  tblr?: { stretch: string | null; colsep: string | null };
}

/** `\renewcommand{\arraystretch}{1.2}` and its forms (`\renewcommand*\arraystretch{1.2}`, `\def\arraystretch{1.2}`). */
const STRETCH = /\\(?:renewcommand\*?\s*\{?\s*\\arraystretch\s*\}?|def\s*\\arraystretch)\s*\{\s*([^{}]*?)\s*\}/y;
/** `\setlength{\tabcolsep}{4pt}`, `\setlength\tabcolsep{4pt}`, `\tabcolsep=4pt`. */
const COLSEP = /(?:\\setlength\s*\{?\s*\\tabcolsep\s*\}?\s*\{\s*([^{}]*?)\s*\}|\\tabcolsep\s*=?\s*(-?\d*\.?\d+\s*(?:pt|em|ex|mm|cm|in|bp)))/y;

/** Where settings for the table may stand: from the start of its group (or of the run of settings before it) to the table. */
function scope(doc: string, f: FoundTable): { from: number; to: number; group: 'container' | 'begingroup' | null; begingroup?: Span; endgroup?: Span } {
  const c = innermost(f);
  if (c) {
    const from = c.name.startsWith('\\') ? lastArgOpen(doc, c) + 1 : envParts(doc, c).headTo;
    return { from, to: f.from, group: 'container' };
  }
  // a \begingroup before the table, with only settings between, and an \endgroup after it
  const settings = settingsIn(doc, 0, f.from, true);
  const startAt = settings.length ? settings[0]!.s.span.from : f.from;
  const before = doc.slice(0, startAt).replace(/[ \t\n]*$/, '');
  const after = skipTrivia(doc, f.to);
  if (before.endsWith('\\begingroup') && doc.startsWith('\\endgroup', after)) {
    const bg = before.length - '\\begingroup'.length;
    return { from: bg + '\\begingroup'.length, to: f.from, group: 'begingroup', begingroup: { from: bg, to: bg + '\\begingroup'.length }, endgroup: { from: after, to: after + '\\endgroup'.length } };
  }
  return { from: startAt, to: f.from, group: null };
}

/** The settings in [from, to): each `\arraystretch` or `\tabcolsep` command at the group's level. `tail`: only the run right before `to`. */
function settingsIn(doc: string, from: number, to: number, tail = false): Array<{ kind: 'arraystretch' | 'tabcolsep'; s: SpacingSetting }> {
  const out: Array<{ kind: 'arraystretch' | 'tabcolsep'; s: SpacingSetting }> = [];
  const read = (i: number): { kind: 'arraystretch' | 'tabcolsep'; s: SpacingSetting } | null => {
    for (const [kind, re] of [['arraystretch', STRETCH], ['tabcolsep', COLSEP]] as const) {
      re.lastIndex = i;
      const m = re.exec(doc);
      if (!m || m.index !== i || i + m[0].length > to) continue;
      const value = (m[1] ?? m[2] ?? '').trim();
      let at = i + (m[1] !== undefined ? m[0].lastIndexOf('{') + 1 : m[0].lastIndexOf(m[2]!));
      while (doc[at] === ' ' || doc[at] === '\t') at++;
      return { kind, s: { value, span: { from: i, to: i + m[0].length }, valueSpan: { from: at, to: at + value.length } } };
    }
    return null;
  };
  if (tail) {
    // the run of settings right before `to`, with only blanks between them
    const all = settingsIn(doc, lineStartOf(doc, Math.max(0, to - 4000)), to);
    const out2: typeof all = [];
    let end = to;
    for (let k = all.length - 1; k >= 0; k--) {
      if (!/^\s*$/.test(doc.slice(all[k]!.s.span.to, end))) break;
      out2.unshift(all[k]!);
      end = all[k]!.s.span.from;
    }
    return out2;
  }
  let depth = 0;
  for (let i = from; i < to; i++) {
    const ch = doc[i];
    if (ch === '%') {
      const nl = doc.indexOf('\n', i);
      i = nl < 0 ? to : nl;
    } else if (ch === '{') {
      const a = argAt(doc, i, to);
      if (a) i = a.span.to - 1;
      else depth++;
    } else if (ch === '\\' && depth === 0) {
      const r = read(i);
      if (r) {
        out.push(r);
        i = r.s.span.to - 1;
      } else i++;
    }
  }
  return out;
}

/** The table's `\arraystretch` and `\tabcolsep`, as set in its group (or its tblr keys). */
export function spacingOf(doc: string, f: FoundTable): Spacing {
  const sc = scope(doc, f);
  const found = settingsIn(doc, sc.from, sc.to);
  const last = (k: 'arraystretch' | 'tabcolsep'): SpacingSetting | null => [...found].reverse().find((x) => x.kind === k)?.s ?? null;
  const out: Spacing = { arraystretch: last('arraystretch'), tabcolsep: last('tabcolsep'), group: sc.group };
  if (f.kind === 'environment') {
    const t = parseTable(doc.slice(f.from, f.to));
    if (t.tblr) out.tblr = { stretch: tblrKeyValue(t, 'stretch')?.text ?? null, colsep: tblrKeyValue(t, 'colsep')?.text ?? null };
  }
  return out;
}

const COMMANDS = { arraystretch: (v: string): string => `\\renewcommand{\\arraystretch}{${v}}`, tabcolsep: (v: string): string => `\\setlength{\\tabcolsep}{${v}}` };

/**
 * Set or take away (null) the table's `\arraystretch` and `\tabcolsep` (undefined: left as they
 * are). A setting there gets its value replaced; a new one goes on a line of its own just before
 * the table, inside its group; a table in no group gets a `\begingroup`…`\endgroup` round it and
 * the settings, taken away again with the last setting. In a tblr table, its `stretch` and `colsep`
 * keys.
 */
export function setSpacing(doc: string, f: FoundTable, set: { arraystretch?: string | null; tabcolsep?: string | null }): LayoutResult {
  if (f.kind !== 'environment' || !f.closed) return no('not a table environment');
  if (set.arraystretch !== undefined && set.arraystretch !== null && !/^\s*\d*\.?\d+\s*$/.test(set.arraystretch)) return no('\\arraystretch is a number (1.2)');
  const t = parseTable(doc.slice(f.from, f.to));
  if (t.tblr) {
    const keys: Array<[string, string | null]> = [];
    if (set.arraystretch !== undefined) keys.push(['stretch', set.arraystretch]);
    if (set.tabcolsep !== undefined) keys.push(['colsep', set.tabcolsep]);
    const r = setTblrKeys(t, keys);
    if (typeof r === 'string') return no(r);
    return done(doc, r.map((x) => ({ from: x.from + f.from, to: x.to + f.from, insert: x.insert })));
  }
  const sc = scope(doc, f);
  const found = settingsIn(doc, sc.from, sc.to);
  const reps: Replacement[] = [];
  const adds: string[] = [];
  let left = 0;
  for (const kind of ['arraystretch', 'tabcolsep'] as const) {
    const want = set[kind];
    const have = found.filter((x) => x.kind === kind);
    if (want === undefined) {
      left += have.length;
      continue;
    }
    const last = have[have.length - 1];
    for (const h of have) if (h !== last || want === null) reps.push(removeRange(doc, h.s.span.from, h.s.span.to));
    if (want === null) continue;
    left++;
    if (last) {
      if (last.s.value !== want.trim()) reps.push({ from: last.s.valueSpan.from, to: last.s.valueSpan.to, insert: want.trim() });
    } else adds.push(COMMANDS[kind](want.trim()));
  }
  const ind = indentOf(doc, f.from);
  const lineBefore = startsLine(doc, f.from);
  if (adds.length) {
    if (sc.group === null) {
      // no group: one round the table and its settings
      if (lineBefore) {
        const ls = lineStartOf(doc, f.from);
        reps.push({ from: ls, to: ls, insert: `${ind}\\begingroup\n${adds.map((a) => `${ind}${a}\n`).join('')}` });
        reps.push({ from: f.to, to: f.to, insert: `\n${ind}\\endgroup` });
      } else {
        reps.push({ from: f.from, to: f.from, insert: `\\begingroup${adds.join('')}` });
        reps.push({ from: f.to, to: f.to, insert: '\\endgroup' });
      }
    } else if (lineBefore) {
      const ls = lineStartOf(doc, f.from);
      reps.push({ from: ls, to: ls, insert: adds.map((a) => `${ind}${a}\n`).join('') });
    } else reps.push({ from: f.from, to: f.from, insert: adds.join('') });
  }
  if (left === 0 && sc.group === 'begingroup' && sc.begingroup && sc.endgroup) {
    // the group was the settings': it goes with them (the \endgroup with the blanks before it)
    reps.push(removeRange(doc, sc.begingroup.from, sc.begingroup.to));
    reps.push({ from: f.to, to: sc.endgroup.to, insert: '' });
  }
  return done(doc, reps);
}
