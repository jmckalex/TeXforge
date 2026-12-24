/**
 * Landscape tables (docs/25 stage 7): a float made rotating's `sidewaystable` (the table turned on a
 * page of its own), or the float, a longtable or a bare table put in a `landscape` environment
 * (pdflscape, which also turns the page in the PDF viewer, or lscape, which turns only the
 * content). The paper's packages decide: rotating loaded → sidewaystable; pdflscape or lscape loaded
 * → landscape; neither → sidewaystable for a float, pdflscape's landscape for a longtable (which a
 * float cannot hold). And the reverse.
 */
import type { Replacement } from './edit.ts';
import type { Container, FoundTable } from './find.ts';
import { envParts, lineEndOf, lineStartOf, onlyTrivia, startsLine, wrapLines } from './layout-around.ts';
import type { LayoutResult } from './layout-util.ts';
import { done, loads, need, no } from './layout-util.ts';

export type LandscapeMethod = 'sidewaystable' | 'landscape';

/** How a table is in landscape now: in a `sidewaystable`, or in a `landscape` environment. */
export function landscapeOf(f: FoundTable): { method: LandscapeMethod; container: Container } | null {
  for (let k = f.containers.length - 1; k >= 0; k--) {
    const c = f.containers[k]!;
    if (c.name === 'sidewaystable' || c.name === 'sidewaystable*') return { method: 'sidewaystable', container: c };
    if (c.name === 'landscape') return { method: 'landscape', container: c };
  }
  return null;
}

/** The way to turn the table, from what the paper loads, with why and the package. */
export function landscapeChoice(doc: string, f: FoundTable): { method: LandscapeMethod; package: string; why: string } {
  const float = f.float && f.float.env !== 'longtable' ? f.float : null;
  const isLong = f.env === 'longtable' || f.env === 'xltabular' || f.env === 'longtblr';
  if (loads(doc, 'rotating') && float && /^table\*?$/.test(float.env)) return { method: 'sidewaystable', package: 'rotating', why: 'the paper loads rotating: its sidewaystable turns the float on a page of its own' };
  if (loads(doc, 'pdflscape')) return { method: 'landscape', package: 'pdflscape', why: 'the paper loads pdflscape: its landscape environment turns the page, in the PDF viewer too' };
  if (loads(doc, 'lscape')) return { method: 'landscape', package: 'lscape', why: 'the paper loads lscape: its landscape environment turns the page’s content' };
  if (float && /^table\*?$/.test(float.env) && !isLong) return { method: 'sidewaystable', package: 'rotating', why: 'rotating’s sidewaystable turns the float on a page of its own, and the paper keeps its place in the float order' };
  return { method: 'landscape', package: 'pdflscape', why: `pdflscape's landscape environment turns the page${isLong ? ' (a longtable is no float, so sidewaystable cannot hold it)' : ''}, in the PDF viewer too` };
}

/**
 * Put the table in landscape (`method` from `landscapeChoice` by default). sidewaystable: the
 * float's `\begin{table}` and `\end{table}` become `sidewaystable`'s (`table*` → `sidewaystable*`).
 * landscape: `\begin{landscape}` and `\end{landscape}` on lines of their own round the float, or the
 * table when it is in none; the page breaks before and after it.
 */
export function makeLandscape(doc: string, f: FoundTable, method?: LandscapeMethod): LayoutResult {
  if (landscapeOf(f)) return done(doc, []);
  const choice = landscapeChoice(doc, f);
  const m = method ?? choice.method;
  const float = f.float && f.float.env !== 'longtable' ? f.float : null;
  if (m === 'sidewaystable') {
    if (!float) return no('sidewaystable is a float: the table is in none (put it in landscape instead)');
    if (!/^table\*?$/.test(float.env)) return no(`a ${float.env} cannot become a sidewaystable`);
    const star = float.env.endsWith('*') ? '*' : '';
    const head = `\\begin{${float.env}}`;
    const tail = `\\end{${float.env}}`;
    if (!doc.startsWith(head, float.from) || !doc.startsWith(tail, float.to - tail.length)) return no('the float is not written as \\begin{table}…\\end{table}');
    return done(doc, [
      { from: float.from, to: float.from + head.length, insert: `\\begin{sidewaystable${star}}` },
      { from: float.to - tail.length, to: float.to, insert: `\\end{sidewaystable${star}}` },
    ], [need('rotating', 'rotating: sidewaystable')], ['the table is set on a page of its own, turned'], doc);
  }
  const target = float ?? { from: f.from, to: f.to };
  const pkg = method && method !== choice.method ? (loads(doc, 'lscape') && !loads(doc, 'pdflscape') ? 'lscape' : 'pdflscape') : choice.package === 'rotating' ? 'pdflscape' : choice.package;
  return done(doc, wrapLines(doc, target.from, target.to, '\\begin{landscape}', '\\end{landscape}'), [need(pkg, `${pkg}: the landscape environment`)], ['the landscape environment starts a new page and ends it'], doc);
}

/** Take the table out of landscape: a sidewaystable back to a table float, a landscape environment that holds only the table (or its float) taken away. */
export function unLandscape(doc: string, f: FoundTable): LayoutResult {
  const now = landscapeOf(f);
  if (!now) return no('the table is not in landscape');
  const c = now.container;
  if (now.method === 'sidewaystable') {
    const star = c.name.endsWith('*') ? '*' : '';
    const head = `\\begin{${c.name}}`;
    const tail = `\\end{${c.name}}`;
    return done(doc, [
      { from: c.from, to: c.from + head.length, insert: `\\begin{table${star}}` },
      { from: c.to - tail.length, to: c.to, insert: `\\end{table${star}}` },
    ]);
  }
  const p = envParts(doc, c);
  const float = f.float && f.float.env !== 'longtable' ? f.float : null;
  const inner = float && float.from > c.from ? float : { from: f.from, to: f.to };
  if (!onlyTrivia(doc, p.headTo, inner.from) || !onlyTrivia(doc, inner.to, p.endFrom)) return no('the landscape environment holds more than this table');
  const reps: Replacement[] = [];
  // \begin{landscape} with its line, when it stands alone on it
  if (startsLine(doc, c.from) && /^\s*$/.test(doc.slice(p.headTo, lineEndOf(doc, p.headTo)))) reps.push({ from: lineStartOf(doc, c.from), to: lineEndOf(doc, p.headTo) + 1, insert: '' });
  else reps.push({ from: c.from, to: p.headTo, insert: '' });
  if (startsLine(doc, p.endFrom) && /^\s*$/.test(doc.slice(c.to, lineEndOf(doc, c.to)))) reps.push({ from: inner.to, to: c.to, insert: '' });
  else reps.push({ from: p.endFrom, to: c.to, insert: '' });
  return done(doc, reps);
}
