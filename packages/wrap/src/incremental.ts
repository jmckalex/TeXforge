// Re-wrapping as the user types (docs/09-editor.md §4.2 and §4.3): `(text, edit, settings)
// → changes`, where `text` is the document after the user's edit and the changes are to be
// applied after it, in the same transaction.

import { minimalChange, sortChanges, type Change } from './changes.ts';
import { Wrapper } from './format.ts';
import { layoutRun, makeIndenter, gapText, type Decision } from './layout.ts';
import type { WrapSettings } from './settings.ts';
import { advance } from './width.ts';

export interface EditInfo {
  /** The ranges of the new text that the edit inserted (from = to where it only deleted). */
  ranges: ReadonlyArray<{ from: number; to: number }>;
  /** What the user did: typed (an input event), deleted, or pasted. */
  kind: 'type' | 'delete' | 'paste';
  /** The cursor after the edit; by default the end of the last range. */
  cursor?: number;
}

/**
 * The changes the wrapper makes after a user edit. Fill mode re-breaks from the line before
 * the first edited line and stops at the first break below the edit that falls where a break
 * already is. Sentence mode breaks only at the cursor. Typing a line break, or any edit in
 * an unbalanced block, gives no changes.
 */
export function rewrapAfterEdit(text: string, edit: EditInfo, settings?: Partial<WrapSettings>): Change[] {
  return rewrapWith(new Wrapper(text, settings), edit);
}

/** `rewrapAfterEdit` on a wrapper whose scan holds every block the edit's ranges touch. */
export function rewrapWith(w: Wrapper, edit: EditInfo): Change[] {
  const text = w.text;
  if (!w.active || edit.ranges.length === 0) return [];
  const ranges = [...edit.ranges].sort((a, b) => a.from - b.from);
  const cursor = edit.cursor ?? ranges[ranges.length - 1]!.to;
  if (w.settings.mode === 'fill') {
    if (edit.kind === 'type' && ranges.some((r) => text.slice(r.from, r.to).includes('\n'))) return [];
    return sortChanges(fillAfterEdit(w, ranges, cursor));
  }
  if (edit.kind !== 'type' || ranges.length !== 1) return [];
  const r = ranges[0]!;
  if (r.to <= r.from || text.slice(r.from, r.to).includes('\n')) return [];
  return sortChanges(sentenceAfterTyping(w, r.from, cursor));
}

function fillAfterEdit(w: Wrapper, ranges: ReadonlyArray<{ from: number; to: number }>, cursor: number): Change[] {
  const { sc, text } = w;
  // the blocks the edit touched, with the first edited line and the end of the edit in each
  const touched = new Map<number, { line: number; end: number }>();
  for (const r of ranges) {
    const a = w.lineOf(r.from);
    const z = w.lineOf(r.to);
    for (let x = a; x <= z; x++) {
      const b = sc.lines[x]!.block;
      if (b < 0) continue;
      const t = touched.get(b);
      if (t === undefined) touched.set(b, { line: x, end: r.to });
      else { t.line = Math.min(t.line, x); t.end = Math.max(t.end, r.to); }
    }
  }
  const out: Change[] = [];
  for (const [b, t] of touched) {
    const model = w.model(b);
    if (!model.balanced || model.words.length === 0) continue;
    const block = model.block;
    const start = Math.max(t.line - 1, block.first);
    const fromWord = model.lineFirstWord[start - block.first]!;
    const ind = makeIndenter(model, w.settings);
    const level = w.startLevel(model, start);
    // the cursor rule: blanks the user just typed at the end of a line are not joined away,
    // and a run of blanks holding the cursor is not squeezed
    const hardGaps = new Set<number>();
    const noSqueeze = new Set<number>();
    model.gaps.forEach((g, i) => {
      if (g.nl >= 0 && g.s < cursor && cursor <= g.nl) hardGaps.add(i);
      if (g.nl < 0 && g.s < cursor && cursor < g.e) noSqueeze.add(i);
    });
    let stopped = false;
    const decisions = layoutRun(text, model, fromWord, model.words.length - 1, ind.width(level), w.settings, ind, {
      mode: 'fill', sentenceBreaks: false, byWidth: true, hardGaps, noSqueeze,
      stopAfterBreak: (i) => {
        const g = model.gaps[i]!;
        stopped = g.nl >= 0 && g.nl >= t.end;
        return stopped;
      },
    });
    out.push(...w.changesFor(model, start, level, decisions, ind, stopped));
  }
  return out;
}

function sentenceAfterTyping(w: Wrapper, at: number, cursor: number): Change[] {
  const { sc, text, settings } = w;
  const x = w.lineOf(at);
  const line = sc.lines[x]!;
  if (line.block < 0) return [];
  const model = w.model(line.block);
  if (!model.balanced) return [];
  const ind = makeIndenter(model, settings);
  const out: Change[] = [];
  const j = model.words.findIndex((wd) => wd.s === at);
  // the cursor rule: the character just typed begins a sentence
  let lineFirst = model.lineFirstWord[x - model.block.first]!;
  let startCol = advance(0, text, settings.tabWidth, line.start, model.words[lineFirst]!.s);
  if (j > 0) {
    const g = model.gaps[j - 1]!;
    if (g.nl < 0 && g.sentenceEnd) {
      const level = model.level.sent + g.brace;
      const d: Decision = { gap: j - 1, act: 'break', level };
      const c = minimalChange(text, g.s, g.e, gapText(text, g, d, ind));
      if (c) out.push(c);
      lineFirst = j;
      startCol = ind.width(level);
    }
  }
  // overflow = "break": a line grown past the column is broken (never joined)
  if (settings.overflow === 'break') {
    let lineLast = lineFirst;
    while (lineLast + 1 < model.words.length && model.gaps[lineLast]!.nl < 0) lineLast++;
    const col = advance(startCol, text, settings.tabWidth, model.words[lineFirst]!.s, model.words[lineLast]!.e);
    if (col > settings.column && lineLast > lineFirst) {
      const noSqueeze = new Set<number>();
      model.gaps.forEach((g, i) => { if (g.nl < 0 && g.s < cursor && cursor < g.e) noSqueeze.add(i); });
      const decisions = layoutRun(text, model, lineFirst, lineLast, startCol, settings, ind, {
        mode: 'sentence', sentenceBreaks: false, byWidth: true, noSqueeze,
      });
      for (const d of decisions) {
        if (d.act === 'keep') continue;
        const g = model.gaps[d.gap]!;
        const c = minimalChange(text, g.s, g.e, gapText(text, g, d, ind));
        if (c) out.push(c);
      }
    }
  }
  return out;
}
