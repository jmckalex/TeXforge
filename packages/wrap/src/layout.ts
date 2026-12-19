// Line breaking over a block model (docs/09-editor.md §4.2, §4.3).
//
// Each gap gets one of three treatments: kept as it is, made one space (a join, or a run
// of blanks squeezed so that the next word fits), or a line break with the indentation.
// Fill is greedy: as many words on a line as fit in `column` cells. Sentence mode breaks at
// every sentence end and, with overflow = "break", fills each sentence the same way.

import type { BlockModel, Gap } from './model.ts';
import type { WrapSettings } from './settings.ts';
import { advance } from './width.ts';

export type Act = 'keep' | 'space' | 'break';

export interface Decision {
  gap: number;
  act: Act;
  /** For a break: the level of the new line. */
  level: number;
  /** For a break: keep the blanks before the line feed (the cursor is in them). */
  keepTrailing?: boolean;
}

export interface RunOptions {
  mode: 'fill' | 'sentence';
  /** Break at sentence ends (sentence mode, except when typing). */
  sentenceBreaks: boolean;
  /** Fill by width (fill mode; sentence mode with overflow = "break"). */
  byWidth: boolean;
  /** Treat these gaps as forced breaks, keeping their trailing blanks (the cursor rule). */
  hardGaps?: ReadonlySet<number>;
  /** Never squeeze these gaps to one space (the cursor is inside). */
  noSqueeze?: ReadonlySet<number>;
  /** Never join these gaps (keep existing breaks). */
  noJoin?: boolean;
  /** Stop after deciding a break at a gap for which this returns true. */
  stopAfterBreak?: (gap: number) => boolean;
}

export interface Indenter {
  /** The indentation written for a line of the given level (prefix included). */
  str: (level: number) => string;
  /** Its display width. */
  width: (level: number) => number;
}

export function makeIndenter(model: BlockModel, settings: WrapSettings): Indenter {
  const cache = new Map<number, string>();
  const str = (level: number): string => {
    let s = cache.get(level);
    if (s === undefined) {
      if (settings.indent === 0) s = model.existingIndent;
      else if (settings.indentStyle === 'tab') s = '\t'.repeat(level);
      else s = ' '.repeat(level * settings.indent);
      s += model.prefix;
      cache.set(level, s);
    }
    return s;
  };
  return { str, width: (level) => advance(0, str(level), settings.tabWidth) };
}

/**
 * Lay out words `from`..`to` (inclusive) of a block, the first starting at column
 * `startCol`. Returns decisions for gaps from..to-1, or fewer if `stopAfterBreak` stopped.
 */
export function layoutRun(
  text: string, model: BlockModel, from: number, to: number, startCol: number,
  settings: WrapSettings, ind: Indenter, opt: RunOptions,
): Decision[] {
  const { words, gaps } = model;
  const tw = settings.tabWidth;
  const column = settings.column;
  const out: Decision[] = [];
  const wordEnd = (i: number, col: number): number => advance(col, text, tw, words[i]!.s, words[i]!.e);
  const gapCol = (g: Gap, col: number, act: Act): number =>
    act === 'space' ? col + 1 : advance(col, text, tw, g.s, g.e);
  const isForced = (i: number): boolean => gaps[i]!.forced || (opt.hardGaps?.has(i) ?? false);
  const breaksAtSentence = (i: number): boolean => opt.sentenceBreaks && gaps[i]!.sentenceEnd;
  const levelAfter = (i: number): number => {
    const g = gaps[i]!;
    if (opt.mode === 'fill') return model.level.cont + g.brace;
    return (g.sentenceEnd || (isForced(i) && g.startsSentence) ? model.level.sent : model.level.sentCont) + g.brace;
  };
  const glued = (i: number): boolean => !gaps[i]!.canBreak || !opt.byWidth;
  /** The column after the unit beginning with word j at column col (through gaps that do not break). */
  const unitEnd = (j: number, col: number): number => {
    col = wordEnd(j, col);
    while (j < to && !isForced(j) && !breaksAtSentence(j) && glued(j)) {
      const g = gaps[j]!;
      col = gapCol(g, col, g.nl >= 0 ? 'space' : 'keep');
      j++;
      col = wordEnd(j, col);
    }
    return col;
  };

  let col = wordEnd(from, startCol);
  for (let i = from; i < to; i++) {
    const g = gaps[i]!;
    let act: Act;
    if (isForced(i) || breaksAtSentence(i)) act = 'break';
    else if (glued(i)) act = g.nl >= 0 ? (opt.noJoin ? 'break' : 'space') : 'keep';
    else {
      const asIs: Act = g.nl >= 0 ? 'space' : 'keep';
      if (g.nl >= 0 && opt.noJoin) act = 'break';
      else if (unitEnd(i + 1, gapCol(g, col, asIs)) <= column) act = asIs;
      else if (asIs === 'keep' && !(opt.noSqueeze?.has(i) ?? false) && text.slice(g.s, g.e) !== ' ' &&
               unitEnd(i + 1, col + 1) <= column) act = 'space';
      else act = 'break';
    }
    if (act === 'break') {
      const level = levelAfter(i);
      const d: Decision = { gap: i, act, level };
      if (opt.hardGaps?.has(i)) d.keepTrailing = true;
      out.push(d);
      if (opt.stopAfterBreak?.(i)) return out;
      col = wordEnd(i + 1, ind.width(level));
    } else {
      out.push({ gap: i, act, level: 0 });
      col = wordEnd(i + 1, gapCol(g, col, act));
    }
  }
  return out;
}

/** The text a gap becomes under a decision. */
export function gapText(text: string, g: Gap, d: Decision, ind: Indenter): string {
  if (d.act === 'keep') return text.slice(g.s, g.e);
  if (d.act === 'space') return ' ';
  const trailing = (g.keepTrailing || d.keepTrailing) && g.nl >= 0 ? text.slice(g.s, g.nl) : '';
  return trailing + '\n' + ind.str(d.level);
}
