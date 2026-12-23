// Helpers for the tests of tikz-cd edits without TeX: the corpus's diagrams, a diagram's graph by the
// text of its cells (the text-level form of docs/24 §3.9's graph), and a seeded random source.
import fs from 'node:fs';
import { applyReplacements, diagramCell, picturesIn, readDiagram } from '../src/index.ts';
import type { CdArrow, Diagram, Replacement } from '../src/index.ts';
import { CORPUS } from './typeset.ts';

export interface CorpusDiagram {
  paper: string;
  name: string;
  /** Its number among the paper's pictures (1-based). */
  n: number;
  at: { from: number; to: number };
  text: string;
  d: Diagram;
}

/** The corpus's diagrams whose arrows are all read whole (those an edit of the grid is offered on), outside definitions. */
export function corpusDiagrams(): CorpusDiagram[] {
  const out: CorpusDiagram[] = [];
  for (const name of fs.readdirSync(CORPUS).filter((f) => f.startsWith('tikzcd-') && f.endsWith('.tex'))) {
    const paper = fs.readFileSync(`${CORPUS}/${name}`, 'utf8');
    picturesIn(paper).forEach((p, i) => {
      if (p.kind !== 'diagram' || p.inDefinition) return;
      const text = paper.slice(p.from, p.to);
      const d = readDiagram(text);
      if (d && d.arrows.every((a) => a.whole)) out.push({ paper, name, n: i + 1, at: { from: p.from, to: p.to }, text, d });
    });
  }
  return out;
}

export const read = (t: string): Diagram => {
  const d = readDiagram(t);
  if (!d) throw new Error(`not read:\n${t}`);
  return d;
};

/** A cell by its text (`(arrows)` for one with only arrows, `(none)` for a place without a cell). */
export function cellText(d: Diagram, row: number, column: number): string {
  const c = diagramCell(d, row, column);
  return c ? d.text.slice(c.text.from, c.text.to).trim() || (c.empty ? '(empty)' : '(arrows)') : '(none)';
}

/** One arrow as `[start] -> [target] {labels}` by its cells' text (a name's end by its name); `labels` in place of its own. */
export function arrowEntry(d: Diagram, a: CdArrow, labels?: readonly string[]): string {
  const e = (x: CdArrow['start']): string => (x.kind === 'place' ? `[${cellText(d, x.row, x.column)}]` : `name:${x.name}`);
  return `${e(a.start)} -> ${e(a.target)} {${(labels ?? labelTexts(d, a)).join('|')}}`;
}

/** An arrow's labels' texts. */
export const labelTexts = (d: Diagram, a: CdArrow): string[] => a.labels.map((l) => d.text.slice(l.text.from, l.text.to));

/** The diagram's graph, sorted, leaving out the arrows in `skip`. */
export const graphOf = (d: Diagram, skip: ReadonlySet<CdArrow> = new Set()): string[] =>
  d.arrows
    .filter((a) => !skip.has(a))
    .map((a) => arrowEntry(d, a))
    .sort();

/** Replacements applied, which must neither overlap nor start at one offset (an insertion may touch a range's end). */
export function apply(text: string, reps: readonly Replacement[]): string {
  const s = [...reps].sort((a, b) => a.from - b.from);
  for (let i = 1; i < s.length; i++) if (s[i]!.from < s[i - 1]!.to || s[i]!.from === s[i - 1]!.from) throw new Error('replacements overlap');
  return applyReplacements(text, reps);
}

/** Whether a diagram's body has a blank line (a paragraph, which TeX refuses in a matrix). */
export const paragraph = (d: Diagram): boolean => /\n[ \t]*\n/.test(d.text.slice(d.body.from, d.body.to));

/** How many characters an edit touches: each replacement's longer side. */
export const touched = (reps: readonly Replacement[]): number => reps.reduce((n, r) => n + Math.max(r.to - r.from, r.insert.length), 0);

/** A seeded random source (mulberry32). */
export function random(seed: number): { next: () => number; int: (lo: number, hi: number) => number; pick: <T>(xs: readonly T[]) => T } {
  let a = seed >>> 0;
  const next = (): number => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (lo: number, hi: number): number => lo + Math.floor(next() * (hi - lo + 1));
  return { next, int, pick: (xs) => xs[int(0, xs.length - 1)]! };
}

export const median = (xs: number[]): number => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[Math.floor((s.length - 1) / 2)]! : 0;
};
