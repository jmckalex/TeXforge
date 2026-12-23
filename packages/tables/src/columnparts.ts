/**
 * A column of the spec as its parts, for edits that write a spec of their own from it (a merged
 * cell's `\multicolumn`, a cell aligned alone) and that need to know whether its cells are
 * mathematics: its `>{…}`, its letter and argument, its `<{…}`. A letter the document defines with
 * `\newcolumntype` (`\newcolumntype{L}{>{$}l<{$}}`) is read through its definition, its arguments
 * put in; the built-in letters as the parse gives them.
 */
import type { Grid } from './grid.ts';
import type { ColumnType } from './spec.ts';

export interface ColumnParts {
  /** The `>{…}` before the letter, and the `<{…}` after it, as written (`>{$}`, `>{\bfseries}`). */
  pre: string;
  post: string;
  letter: string;
  /** The letter's first argument with its braces (`{2cm}`), or null. */
  arg: string | null;
  /** Read through a `\newcolumntype`. */
  defined: boolean;
}

/** Alignment commands in a `>{…}`: a merged or aligned cell states its own. */
export const ALIGNING = /\\(?:raggedright|raggedleft|centering|RaggedRight|RaggedLeft|Centering|arraybackslash)(?![A-Za-z@])\s*/g;

const GROUP = String.raw`\{(?:[^{}]|\{(?:[^{}]|\{[^{}]*\})*\})*\}`;
const DEFINED = new RegExp(String.raw`^\s*((?:>\s*${GROUP}\s*)*)([A-Za-z])\s*(${GROUP})?((?:\s*<\s*${GROUP})*)\s*$`);

/** The parts of column `col`, or null when there is none or a definition is not of that form. */
export function columnParts(g: Grid, col: number, types?: ReadonlyMap<string, ColumnType>): ColumnParts | null {
  const e = g.table.columns[col]?.entry;
  if (!e) return null;
  const s = g.table.text;
  const ty = types?.get(e.letter);
  if (ty) {
    const body = ty.body.replace(/#(\d)/g, (_, k: string) => {
      const a = e.args[Number(k) - 1];
      return a ? s.slice(a.inner.from, a.inner.to) : '';
    });
    const m = DEFINED.exec(body);
    if (!m) return null;
    return { pre: m[1]!.replace(/\s+$/, ''), letter: m[2]!, arg: m[3] ?? null, post: m[4]!.trim(), defined: true };
  }
  const part = (args: typeof e.pre, mark: string): string => args.map((p) => `${mark}{${s.slice(p.inner.from, p.inner.to)}}`).join('');
  return { pre: part(e.pre, '>'), post: part(e.post, '<'), letter: e.letter, arg: e.args[0] ? s.slice(e.args[0].span.from, e.args[0].span.to) : null, defined: false };
}

/** `>{…}` or `<{…}` parts with the alignment commands taken out (a part left empty goes). */
export function withoutAligning(parts: string, mark: '>' | '<'): string {
  const out: string[] = [];
  const re = new RegExp(`${mark === '>' ? '>' : '<'}\\s*(${GROUP})`, 'g');
  for (let m = re.exec(parts); m; m = re.exec(parts)) {
    const inner = m[1]!.slice(1, -1).replace(ALIGNING, '');
    if (inner.trim() !== '') out.push(`${mark}{${inner}}`);
  }
  return out.join('');
}

/** Whether a column's `>{…}` opens mathematics and its `<{…}` closes it (`>{$}c<{$}`, `>{\(}c<{\)}`). */
export function partsMath(p: ColumnParts | null): boolean {
  if (!p) return false;
  const dollars = (t: string): number => t.match(/(?<!\\)\$/g)?.length ?? 0;
  const opens = dollars(p.pre) % 2 === 1 || (/\\\(/.test(p.pre) && !/\\\)/.test(p.pre));
  const closes = dollars(p.post) % 2 === 1 || /\\\)/.test(p.post);
  return opens && closes;
}

/** The alignment a paragraph column's `>{…}` states, or null. */
export function paragraphAlignment(pre: string): 'l' | 'c' | 'r' | null {
  if (/\\(?:raggedright|RaggedRight)(?![A-Za-z@])/.test(pre)) return 'l';
  if (/\\(?:centering|Centering)(?![A-Za-z@])/.test(pre)) return 'c';
  if (/\\(?:raggedleft|RaggedLeft)(?![A-Za-z@])/.test(pre)) return 'r';
  return null;
}
