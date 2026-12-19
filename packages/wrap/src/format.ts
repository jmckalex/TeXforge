// Formatting on command (docs/09-editor.md §4.2): a whole file, a selection, a paragraph.
// Every function returns changes to the given text; `formatText` applies them.

import { applyChanges, minimalChange, sortChanges, type Change } from './changes.ts';
import { tokenDifference } from './check.ts';
import type { Difference } from './oracle.ts';
import { buildModel, type BlockModel } from './model.ts';
import { scan, type Scan } from './scan.ts';
import { resolveSettings, type WrapSettings } from './settings.ts';
import { SentenceRules } from './sentence.ts';
import { gapText, layoutRun, makeIndenter, type Decision, type RunOptions } from './layout.ts';

export class Wrapper {
  readonly text: string;
  readonly settings: WrapSettings;
  readonly sc: Scan;
  readonly rules: SentenceRules;
  private readonly models = new Map<number, BlockModel>();

  /**
   * `sc` may be given: a scan of some of the text's lines (a window, `index.ts`) whose
   * lines, kinds and levels are what a scan of the whole text gives for them.
   */
  constructor(text: string, settings?: Partial<WrapSettings>, sc?: Scan) {
    this.text = text;
    this.settings = resolveSettings(settings);
    this.sc = sc ?? scan(text, this.settings);
    this.rules = new SentenceRules(this.settings.abbreviations);
  }

  get active(): boolean {
    return this.settings.mode !== 'soft' && this.sc.accepted;
  }

  model(block: number): BlockModel {
    let m = this.models.get(block);
    if (m === undefined) {
      m = buildModel(this.sc, this.sc.blocks[block]!, this.settings, this.rules);
      this.models.set(block, m);
    }
    return m;
  }

  lineOf(offset: number): number {
    const lines = this.sc.lines;
    let lo = 0;
    let hi = lines.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (lines[mid]!.start <= offset) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  }

  runOptions(): RunOptions {
    const s = this.settings;
    return s.mode === 'sentence'
      ? { mode: 'sentence', sentenceBreaks: true, byWidth: s.overflow === 'break' }
      : { mode: 'fill', sentenceBreaks: false, byWidth: true };
  }

  /** The indentation a line not in a block should have, or null to leave it. */
  atomicIndent(line: number): string | null {
    const l = this.sc.lines[line]!;
    if (this.settings.indent === 0 || l.block >= 0) return null;
    const reindent =
      l.kind === 'structural' || (l.kind === 'comment' && !l.prose) || (l.kind === 'protected' && l.reindent);
    if (!reindent) return null;
    return this.settings.indentStyle === 'tab' ? '\t'.repeat(l.level) : ' '.repeat(l.level * this.settings.indent);
  }

  /** The level the first line of a run starting at `line` gets (with its braces, docs/09 §4.1). */
  startLevel(model: BlockModel, line: number): number {
    const b = model.block;
    if (line === b.first) return model.level.first;
    const g = model.gaps[model.lineFirstWord[line - b.first]! - 1];
    const brace = g?.brace ?? 0;
    if (this.settings.mode === 'fill') return model.level.cont + brace;
    return (g?.startsSentence ? model.level.sent : model.level.sentCont) + brace;
  }

  /**
   * Brace indentation for a blank line after line `x` (Return at the end of a line): the braces
   * still open at the end of `x`, counted from the first line of its text or item block, or 0 if a
   * brace there closes one opened before the block. As for the block's own lines, counted only
   * outside comments, inline verbatim and one-line protected pieces, and only with `indent > 0`.
   */
  openBracesAfter(x: number): number {
    const s = this.settings;
    const line = this.sc.lines[x];
    if (!s.braceIndent || s.indent === 0 || line === undefined || line.block < 0) return 0;
    const b = this.sc.blocks[line.block]!;
    if (b.kind === 'comment') return 0;
    const lexemes = this.sc.lexemes;
    let depth = 0;
    for (let k = this.sc.lines[b.first]!.lexStart; k < line.lexEnd; k++) {
      const l = lexemes[k]!;
      if (l.glue) continue;
      if (l.k === 'ob') depth++;
      else if (l.k === 'cb' && --depth < 0) return 0;
    }
    return depth;
  }

  /** Changes that lay out lines `fromLine`..`toLine` of a block afresh. */
  blockChanges(block: number, fromLine?: number, toLine?: number, opt?: Partial<RunOptions>): Change[] {
    const model = this.model(block);
    if (!model.balanced || model.words.length === 0) return [];
    const b = model.block;
    const a = fromLine ?? b.first;
    const z = toLine ?? b.last;
    const fromWord = model.lineFirstWord[a - b.first]!;
    const toWord = z === b.last ? model.words.length - 1 : model.lineFirstWord[z - b.first + 1]! - 1;
    if (toWord < fromWord) return [];
    const ind = makeIndenter(model, this.settings);
    const level = this.startLevel(model, a);
    const decisions = layoutRun(this.text, model, fromWord, toWord, ind.width(level), this.settings, ind,
      { ...this.runOptions(), ...opt });
    return this.changesFor(model, a, level, decisions, ind);
  }

  /**
   * The changes for a run of decisions starting on line `firstLine`. With `stopped`, the
   * last decision is a break where a line break already is: the line it ends loses its
   * trailing blanks like any re-broken line, but the next line is left as it is.
   */
  changesFor(model: BlockModel, firstLine: number, level: number, decisions: readonly Decision[],
    ind: ReturnType<typeof makeIndenter>, stopped = false): Change[] {
    const out: Change[] = [];
    const line = this.sc.lines[firstLine]!;
    const indent = ind.str(level);
    const c0 = minimalChange(this.text, line.start, line.content, indent.slice(0, indent.length - model.prefix.length));
    if (c0) out.push(c0);
    for (let k = 0; k < decisions.length; k++) {
      const d = decisions[k]!;
      const g = model.gaps[d.gap]!;
      let c: Change | null;
      if (stopped && k === decisions.length - 1) {
        const keep = g.keepTrailing || d.keepTrailing === true;
        c = keep ? null : minimalChange(this.text, g.s, g.nl, '');
      } else c = minimalChange(this.text, g.s, g.e, gapText(this.text, g, d, ind));
      if (c) out.push(c);
    }
    return out;
  }

  /** Changes formatting every line from `fromLine` to `toLine`. */
  rangeChanges(fromLine: number, toLine: number): Change[] {
    if (!this.active) return [];
    const out: Change[] = [];
    const done = new Set<number>();
    for (let x = fromLine; x <= toLine; x++) {
      const l = this.sc.lines[x]!;
      if (l.block >= 0) {
        if (done.has(l.block)) continue;
        done.add(l.block);
        const b = this.sc.blocks[l.block]!;
        out.push(...this.blockChanges(l.block, Math.max(b.first, fromLine), Math.min(b.last, toLine)));
        continue;
      }
      const indent = this.atomicIndent(x);
      if (indent !== null) {
        const c = minimalChange(this.text, l.start, l.content, indent);
        if (c) out.push(c);
      }
    }
    return sortChanges(out);
  }

  /** The lines a selection [from, to] touches (a selection ending at a line's start leaves that line out). */
  selectionLines(from: number, to: number): [number, number] {
    const a = this.lineOf(Math.min(from, to));
    let z = this.lineOf(Math.max(from, to));
    if (to !== from && z > a && this.sc.lines[z]!.start === Math.max(from, to)) z--;
    return [a, z];
  }

  /** The lines of the paragraph (block) holding `pos`, or its own line outside a block. */
  paragraphLines(pos: number): [number, number] {
    const x = this.lineOf(pos);
    const l = this.sc.lines[x]!;
    if (l.block < 0) return [x, x];
    const b = this.sc.blocks[l.block]!;
    return [b.first, b.last];
  }
}

/** Changes that format the whole text. */
export function formatChanges(text: string, settings?: Partial<WrapSettings>): Change[] {
  const w = new Wrapper(text, settings);
  if (!w.active) return [];
  return w.rangeChanges(0, w.sc.lines.length - 1);
}

/** The whole text, formatted. */
export function formatText(text: string, settings?: Partial<WrapSettings>): string {
  return applyChanges(text, formatChanges(text, settings));
}

/** Changes that format the lines touched by the selection [from, to]. */
export function formatRange(text: string, from: number, to: number, settings?: Partial<WrapSettings>): Change[] {
  const w = new Wrapper(text, settings);
  if (!w.active) return [];
  return w.rangeChanges(...w.selectionLines(from, to));
}

/** Changes that format the paragraph (block) holding `pos`, or re-indent its line. */
export function formatParagraph(text: string, pos: number, settings?: Partial<WrapSettings>): Change[] {
  const w = new Wrapper(text, settings);
  if (!w.active) return [];
  return w.rangeChanges(...w.paragraphLines(pos));
}

// ---------------------------------------------------------------- unwrapping (docs/09 §4.2)

/** The column unwrapping fills to: none that a line could reach. */
export const NO_COLUMN = Number.MAX_SAFE_INTEGER;

/**
 * The settings unwrapping formats with (Emacs's unfill): fill, whatever the mode, with no column
 * limit. Everything else stays as given (indentation, braces, items, kept breaks, protected
 * environments), so the lines are joined and indented as a fill would join and indent them.
 */
export function unwrapSettings(settings?: Partial<WrapSettings>): Partial<WrapSettings> {
  return { ...settings, mode: 'fill', column: NO_COLUMN };
}

export interface UnwrapResult {
  /** The changes, sorted and non-overlapping; none when nothing is to be joined or the result was refused. */
  changes: Change[];
  /** Line breaks taken out. */
  joined: number;
  /** Paragraphs (blocks) that lost a line break. */
  paragraphs: number;
  /**
   * Why nothing was changed: the file is one hard wrap leaves alone (the scanner refuses it,
   * docs/09 §3.0), or the result would change what TeX reads (the oracle found a difference).
   */
  refused?: { kind: 'file'; reason: string } | { kind: 'oracle'; difference: Difference };
}

/** Where some text is to be unwrapped: an empty range is the paragraph holding it, any other the lines it touches. */
export interface UnwrapRange {
  from: number;
  to: number;
}

/**
 * Unwrap Paragraphs (docs/09 §4.2): each paragraph's lines joined into one line, as a fill with no
 * column limit joins them (`unwrapSettings`). `ranges`: for an empty range, the paragraph holding
 * it; for any other, the lines it touches (as `formatRange`); null, the whole text. Every break a
 * fill keeps stays: after a line that ends with a comment, `\\` or a control space, or a kept
 * break (↵, with `keepMarkedBreaks`); before `\item` and structural commands; blank lines,
 * `\begin` and `\end` lines, protected regions and frozen lines are left as they are. The first
 * line of a paragraph keeps the indentation a fill gives it, and the continuation indentation goes
 * with the line breaks.
 *
 * The result is checked as the wrapper's own output is, with the oracle (`tokenDifference`): a
 * result that would change what TeX reads is refused whole, with the difference.
 */
export function unwrap(text: string, ranges: readonly UnwrapRange[] | null, settings?: Partial<WrapSettings>): UnwrapResult {
  const st = unwrapSettings(settings);
  const w = new Wrapper(text, st);
  if (!w.sc.accepted) return { changes: [], joined: 0, paragraphs: 0, refused: { kind: 'file', reason: w.sc.reason ?? 'refused' } };
  const spans = ranges === null
    ? [[0, w.sc.lines.length - 1] as [number, number]]
    : ranges.map((r) => (r.from === r.to ? w.paragraphLines(r.from) : w.selectionLines(r.from, r.to))).sort((x, y) => x[0] - y[0]);
  // overlapping and touching spans become one, so that no line is laid out twice
  const merged: Array<[number, number]> = [];
  for (const [a, z] of spans) {
    const last = merged[merged.length - 1];
    if (last !== undefined && a <= last[1] + 1) last[1] = Math.max(last[1], z);
    else merged.push([a, z]);
  }
  const changes = sortChanges(merged.flatMap(([a, z]) => w.rangeChanges(a, z)));
  if (changes.length === 0) return { changes, joined: 0, paragraphs: 0 };
  const difference = tokenDifference(text, applyChanges(text, changes), st);
  if (difference !== null) return { changes: [], joined: 0, paragraphs: 0, refused: { kind: 'oracle', difference } };
  const newlines = (s: string): number => s.split('\n').length - 1;
  let joined = 0;
  const blocks = new Set<number>();
  for (const c of changes) {
    const n = newlines(text.slice(c.from, c.to)) - newlines(c.insert);
    if (n <= 0) continue;
    joined += n;
    blocks.add(w.sc.lines[w.lineOf(c.from)]!.block);
  }
  return { changes, joined, paragraphs: blocks.size };
}

/** The whole text unwrapped (`unwrap` over all of it), or the text itself if the result was refused. */
export function unwrapText(text: string, settings?: Partial<WrapSettings>): string {
  return applyChanges(text, unwrap(text, null, settings).changes);
}

/**
 * The indentation the line holding `pos` should have, or null if the wrapper leaves it
 * alone (protected and frozen lines, refused files, mode off). For the editor's Enter: a
 * new blank line gets the level of where it is (inside an item, one deeper than the item),
 * and a level for each brace the paragraph above leaves open (`braceIndent`); with
 * `indent = 0` it copies the line above.
 */
export function indentationFor(text: string, pos: number, settings?: Partial<WrapSettings>): string | null {
  return indentationWith(new Wrapper(text, settings), pos);
}

/** `indentationFor` on a wrapper whose scan holds the line of `pos` and the line before it. */
export function indentationWith(w: Wrapper, pos: number): string | null {
  const text = w.text;
  if (!w.active) return null;
  const x = w.lineOf(pos);
  const l = w.sc.lines[x]!;
  if (l.kind === 'blank') {
    if (w.settings.indent === 0) {
      const above = x > 0 ? w.sc.lines[x - 1]! : null;
      return above === null ? '' : text.slice(above.start, above.content);
    }
    const level = l.level + (x > 0 ? w.openBracesAfter(x - 1) : 0);
    return w.settings.indentStyle === 'tab' ? '\t'.repeat(level) : ' '.repeat(level * w.settings.indent);
  }
  if (l.block >= 0) {
    const model = w.model(l.block);
    if (!model.balanced) return null;
    const ind = makeIndenter(model, w.settings);
    const s = ind.str(w.startLevel(model, x));
    return s.slice(0, s.length - model.prefix.length);
  }
  return w.atomicIndent(x);
}
