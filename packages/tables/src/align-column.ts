/**
 * A column's alignment (docs/25 §3.7): its spec letter, as the author would change it.
 *
 * - `l`, `c`, `r` on a column of those letters: the letter.
 * - `l`, `c`, `r` on a paragraph column (`p`, `m`, `b`, tabularx's `X`): `>{\raggedright\arraybackslash}`,
 *   `\centering` or `\raggedleft` before it (array's `>{…}`), in place of one there. The
 *   `\arraybackslash` keeps `\\` the row end (§1.1); a column whose command was written without
 *   it, where `\\` breaks the cell's lines, keeps going without it.
 * - `{ p: width }`: a paragraph column of that width, justified (`p{3cm}`; an `m` or `b` keeps its
 *   letter); a `>{…}` that set an alignment goes.
 * - array's `w{l}{2cm}`: its first argument; tabulary's `L`, `C`, `R`, `J`: the letter.
 * - A column inside `*{n}{c}`: the repeat is opened around it (`*{2}{c}r*{1}{c}` is written
 *   `ccrc`… with repeats of two or more kept as repeats).
 *
 * Refused: siunitx's `S` (its numbers are aligned by its options), a column type the document
 * defines, a column the parser does not know, a column type of several columns.
 */
import type { Grid } from './grid.ts';
import type { EditResult, Replacement } from './edit.ts';
import { ok, refuse, structureRefusal, withPackages } from './edit.ts';
import type { SpecColumn, SpecEntry } from './spec.ts';

export type ColumnAlignment = 'l' | 'c' | 'r' | { p: string };

type ColumnEntry = Extract<SpecEntry, { kind: 'column' }>;

const PARAGRAPH = new Set(['p', 'm', 'b', 'X']);
const RAGGED = /\\(?:raggedright|raggedleft|centering|RaggedRight|RaggedLeft|Centering)(?![A-Za-z@])\s*(?:\\arraybackslash(?![A-Za-z@]))?\s*/;
const COMMAND: Record<'l' | 'c' | 'r', string> = { l: '\\raggedright', c: '\\centering', r: '\\raggedleft' };

/** What a column of the spec is aligned as, in the words of `ColumnAlignment` (null when it is not one of those). */
export function alignmentOf(s: string, e: ColumnEntry): ColumnAlignment | null {
  if (e.letter === 'l' || e.letter === 'c' || e.letter === 'r') return e.letter;
  if (TABULARY[e.letter]) return TABULARY[e.letter]!;
  if ((e.letter === 'w' || e.letter === 'W') && e.args[0]) {
    const a = s.slice(e.args[0].inner.from, e.args[0].inner.to).trim();
    return a === 'l' || a === 'c' || a === 'r' ? a : null;
  }
  if (!PARAGRAPH.has(e.letter)) return null;
  for (const p of e.pre) {
    const t = s.slice(p.inner.from, p.inner.to);
    if (/\\(?:raggedright|RaggedRight)(?![A-Za-z@])/.test(t)) return 'l';
    if (/\\(?:centering|Centering)(?![A-Za-z@])/.test(t)) return 'c';
    if (/\\(?:raggedleft|RaggedLeft)(?![A-Za-z@])/.test(t)) return 'r';
  }
  if (e.letter === 'X') return null;
  return { p: e.args[0] ? s.slice(e.args[0].inner.from, e.args[0].inner.to) : '' };
}

/** tabulary's letters and what they set. */
const TABULARY: Record<string, 'l' | 'c' | 'r' | undefined> = { L: 'l', C: 'c', R: 'r' };
const TABULARY_LETTER = { l: 'L', c: 'C', r: 'R' } as const;

/** The entry's new text for an alignment, or why not. */
function entryText(s: string, e: ColumnEntry, a: ColumnAlignment): string | { why: string } {
  if (e.letter === 'S' || e.letter === 's') return { why: "an S column aligns its numbers by siunitx's options" };
  if (!e.known) return { why: `the column type ${e.letter} is not known here` };
  const text = s.slice(e.span.from, e.span.to);
  const core = s.slice(e.core.from, e.core.to);
  const before = s.slice(e.span.from, e.core.from);
  const post = s.slice(e.core.to, e.span.to);
  // the `>{…}` parts with an alignment command taken out (a part left empty goes); a command
  // written without \arraybackslash keeps \\ a line break of the cell, and the new one does too
  let back = '\\arraybackslash';
  const pre = e.pre
    .map((p) => {
      const t = s.slice(p.inner.from, p.inner.to);
      const m = RAGGED.exec(t);
      if (m && !/arraybackslash/.test(m[0])) back = '';
      const inner = t.replace(RAGGED, '');
      return inner.trim() === '' ? '' : `>{${inner}}`;
    })
    .join('');
  if (typeof a === 'object') {
    const width = a.p.trim();
    if (!width) return { why: 'a paragraph column needs a width' };
    return `${pre}${e.letter === 'm' || e.letter === 'b' ? e.letter : 'p'}{${width}}${post}`;
  }
  if (e.letter === 'l' || e.letter === 'c' || e.letter === 'r') return e.letter === a ? text : `${before}${a}${post}`;
  if (TABULARY[e.letter] || e.letter === 'J') return `${before}${TABULARY_LETTER[a]}${post}`;
  if ((e.letter === 'w' || e.letter === 'W') && e.args[0]) {
    const arg = e.args[0];
    return `${s.slice(e.span.from, arg.inner.from)}${a}${s.slice(arg.inner.to, e.span.to)}`;
  }
  if (PARAGRAPH.has(e.letter)) return `>{${COMMAND[a]}${back}}${pre}${core}${post}`;
  return { why: `a ${e.letter} column cannot be aligned here` };
}

/** The spec text of the entries, a repeat opened (repeats of two or more copies kept), with `column`'s entry replaced. */
function opened(s: string, entries: readonly SpecEntry[], target: SpecColumn, insert: string): string {
  const R = target.repeats[0]!;
  const unit = s.slice(R.entry.body.inner.from, R.entry.body.inner.to);
  const n = R.entry.count!;
  const before = R.copy;
  const after = n - before - 1;
  const rep = (k: number): string => (k === 0 ? '' : k === 1 ? unit : `*{${k}}{${unit}}`);
  void entries;
  return `${rep(before)}${insert}${rep(after)}`;
}

/** Set column `col`'s alignment. */
export function setAlignment(g: Grid, col: number, a: ColumnAlignment): EditResult {
  const why = structureRefusal(g);
  if (why) return refuse(why);
  const t = g.table;
  const s = t.text;
  const c = t.columns[col];
  if (!c) return refuse(`no column ${col + 1}`);
  const e = c.entry;
  if (e.columns !== 1) return refuse('a column type of several columns');
  const next = entryText(s, e, a);
  if (typeof next === 'object') return refuse(next.why);
  const packages = next.includes('>{') && !s.slice(e.span.from, e.span.to).includes('>{') ? ['array'] : [];
  if (c.repeats.length === 0) return withPackages(ok(s, [{ from: e.span.from, to: e.span.to, insert: next }]), packages);
  if (next === s.slice(e.span.from, e.span.to)) return ok(s, []);
  const R = c.repeats[0]!.entry;
  if (c.repeats.length > 1 || R.count === null || R.entries.filter((x) => x.kind !== 'trivia').length !== 1) return refuse('a column inside a nested *{…}{…} or a repeat of several columns');
  const reps: Replacement[] = [{ from: R.span.from, to: R.span.to, insert: opened(s, R.entries, c, next) }];
  return withPackages(ok(s, reps), packages);
}
