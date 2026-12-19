// A block as words and the gaps between them (docs/09-editor.md §3.3). A gap is a run of
// blanks inside a line, or the line end with the blanks around it; the layout decides
// for each gap whether to keep it, make it one space, or break the line there.

import type { Lex } from './lexer.ts';
import type { Block, Scan } from './scan.ts';
import { KEPT_BREAK, type WrapSettings } from './settings.ts';
import { SentenceRules } from './sentence.ts';
import { advance } from './width.ts';
import {
  STATEMENT_COMMANDS, ALONE_COMMANDS, ITEM_COMMANDS, PARAGRAPH_ARG_COMMANDS, TEXT_IN_MATH_COMMANDS,
  isUnbreakableArgCommand,
} from './tables.ts';

export interface Word {
  s: number;
  e: number;
}

export interface Gap {
  s: number;
  e: number;
  /** Offset of the line feed in the gap, or -1 for a gap inside a line. */
  nl: number;
  /** A break may be made here. */
  canBreak: boolean;
  /** A break must stay here (the line before is hard at its end). */
  forced: boolean;
  /** The blanks before the line feed must be kept (they follow a backslash). */
  keepTrailing: boolean;
  /** A sentence ends here and a break may be made (sentence mode breaks here). */
  sentenceEnd: boolean;
  /** The word after the gap begins a sentence (sets the indentation after a forced break). */
  startsSentence: boolean;
  /**
   * Brace indentation (docs/09 §4.1): the levels a line beginning after this gap gets on top of
   * its block's, one for each brace opened earlier in the block and still open, less the closing
   * braces the line begins with. 0 when the setting is off, with `indent = 0`, and in comments.
   */
  brace: number;
}

export interface BlockModel {
  block: Block;
  balanced: boolean;
  words: Word[];
  gaps: Gap[];
  /** For each line of the block, the index of its first word. */
  lineFirstWord: number[];
  /** Comment blocks: the `%` run and blanks written after the indentation of every line. */
  prefix: string;
  /** Levels: first line, fill continuation, sentence start, sentence continuation. */
  level: { first: number; cont: number; sent: number; sentCont: number };
  /** The indentation the first line has now, copied when `indent = 0`. */
  existingIndent: string;
}

const NO_BREAK_BEFORE = new Set([...STATEMENT_COMMANDS, ...ALONE_COMMANDS, ...ITEM_COMMANDS]);
const PROSE_START_RE = /^[\p{L}\p{N}]/u;
const TAG_WORD_RE = /^[\p{L}\p{N}_-]+:$/u;

type ArgKind = 'plain' | 'unbreak' | 'para' | 'textmath' | 'opt';
interface Frame {
  kind: ArgKind;
  bracket: boolean;
  math: number;
  /** The command whose argument this is, so that its next argument is recognised. */
  cmd: string | null;
}

/** Width of `s` with every run of white space counted as one cell. */
function canonicalWidth(s: string, tabWidth: number): number {
  return advance(0, s.replace(/[ \t]*\n[ \t]*|[ \t]+/g, ' '), tabWidth);
}

export function buildModel(sc: Scan, block: Block, settings: WrapSettings, rules: SentenceRules): BlockModel {
  return block.kind === 'comment' ? commentModel(sc, block, settings, rules) : textModel(sc, block, settings, rules);
}

function levelsFor(sc: Scan, block: Block): BlockModel['level'] {
  const l0 = sc.lines[block.first]!.level;
  if (block.kind === 'item') return { first: l0, cont: l0 + 1, sent: l0 + 1, sentCont: l0 + 2 };
  if (block.kind === 'comment') return { first: l0, cont: l0, sent: l0, sentCont: l0 };
  return { first: l0, cont: l0, sent: l0, sentCont: l0 + 1 };
}

function textModel(sc: Scan, block: Block, settings: WrapSettings, rules: SentenceRules): BlockModel {
  const { text, lexemes, lines } = sc;
  const first = lines[block.first]!;
  const last = lines[block.last]!;
  const keepMarked = settings.keepMarkedBreaks;
  const words: Word[] = [];
  const gaps: Gap[] = [];
  const lineFirstWord: number[] = [];
  const sentenceOk: boolean[] = [];
  const prevLexOfGap: Lex[] = [];
  const mathBlocked: boolean[] = [];
  const structuralAfter: boolean[] = [];

  let balanced = true;
  const frames: Frame[] = [];
  /** Brace frames (not brackets) in `frames`. */
  let braces = 0;
  const braceIndent = settings.braceIndent && settings.indent > 0;
  let math = 0;
  let textMathDepth = 0;
  let unbreak = 0;
  let optDepth = 0;
  let chainCmd: string | null = null;
  let chainAlive = false;
  let chainStep = 0;
  let formulaStart = -1;
  let formulaGaps: number[] = [];

  let wordStart = -1;
  let wordEnd = -1;
  let gapStart = -1;
  let gapNl = -1;
  let prev: Lex | null = null;
  let prevIndex = -1;
  let lineIndex = block.first;

  /** Does the word that ends at lexeme `k` end with \\ (and perhaps * and [...])? */
  const endsWithDoubleBackslash = (k: number): boolean => {
    let j = k;
    if (lexemes[j]!.k === 'cbk') {
      let depth = 0;
      for (; j >= 0; j--) {
        const l = lexemes[j]!;
        if (l.k === 'cbk') depth++;
        else if (l.k === 'obk') { depth--; if (depth === 0) break; }
        else if (l.k === 'ws' || l.k === 'nl') return false;
      }
      j--;
    }
    if (j >= 0 && lexemes[j]!.k === 'tx' && text.slice(lexemes[j]!.s, lexemes[j]!.e) === '*') j--;
    return j >= 0 && lexemes[j]!.k === 'cs' && lexemes[j]!.name === '\\';
  };

  const finishGap = (next: Lex, nextIndex: number): void => {
    const p = prev!;
    const nl = gapNl;
    const inFormula = math !== 0 || textMathDepth > 0;
    let other = unbreak > 0; // a reason not to break other than mathematics
    let forced = false;
    let keepTrailing = false;
    if (p.k === 'cs' && (p.name === ' ' || p.name === '\t' || p.name === '\n')) {
      other = true; // a control space, or a backslash ending the line
      if (nl >= 0) { forced = true; keepTrailing = true; }
    }
    if (p.k === 'cm' && nl >= 0) forced = true;
    // a break the user marked as kept: the line ends with a tab (docs/09 §3.2)
    if (keepMarked && nl > gapStart && text[nl - 1] === KEPT_BREAK) { forced = true; keepTrailing = true; }
    // \verb with a blank as delimiter: a line break after it would strip the closing blank
    if (p.k === 'verb' && !p.bad && /[ \t]$/.test(text.slice(p.s, p.e))) {
      other = true;
      if (nl >= 0) { forced = true; keepTrailing = true; }
    }
    if ((p.k === 'cs' || p.k === 'tx' || p.k === 'cbk') && endsWithDoubleBackslash(prevIndex)) {
      if (nl >= 0) forced = true;
      else other = true;
    }
    if (p.k === 'cw' && (next.k === 'ob' || next.k === 'obk')) other = true; // a command and its argument
    if (next.k === 'cm') other = true; // a comment stays with the word before it
    const structuralNext =
      (next.k === 'cw' && NO_BREAK_BEFORE.has(next.name!)) ||
      (next.k === 'cs' && (next.name === '[' || next.name === ']')) ||
      (next.k === 'dol' && lexemes[nextIndex + 1]?.k === 'dol' && lexemes[nextIndex + 1]!.s === next.e);
    if (structuralNext) {
      other = true;
      if (nl >= 0) forced = true; // never join such a line up, never break before it
    }
    const top = frames[frames.length - 1];
    sentenceOk.push(!inFormula && unbreak === 0 && optDepth === 0 && (top === undefined || top.kind === 'para'));
    mathBlocked.push(inFormula && !other && !forced);
    structuralAfter.push(structuralNext);
    prevLexOfGap.push(p);
    // the braces open before the next word, less the `}` it begins with (a line that begins by
    // closing a group is at the level of what holds the group)
    let brace = 0;
    if (braceIndent && braces > 0) {
      let closers = 0;
      for (let j = nextIndex; j < to && lexemes[j]!.k === 'cb' && !lexemes[j]!.glue; j++) closers++;
      brace = Math.max(0, braces - closers);
    }
    gaps.push({
      s: gapStart, e: next.s, nl, canBreak: !inFormula && !other && !forced, forced, keepTrailing,
      sentenceEnd: false, startsSentence: false, brace,
    });
    if (inFormula) formulaGaps.push(gaps.length - 1);
  };

  const startFormula = (at: number): void => {
    formulaStart = at;
    formulaGaps = [];
  };
  const endFormula = (at: number): void => {
    if (formulaStart >= 0 && canonicalWidth(text.slice(formulaStart, at), settings.tabWidth) > settings.column) {
      for (const g of formulaGaps) if (mathBlocked[g]) gaps[g]!.canBreak = true;
    }
    formulaStart = -1;
    formulaGaps = [];
  };

  const from = first.lexStart;
  const to = last.lexEnd;
  let k = from;
  while (k < to && lexemes[k]!.k === 'ws') k++;
  for (; k < to; k++) {
    const l = lexemes[k]!;
    if (l.k === 'nl' || (l.k === 'ws' && !l.glue)) {
      if (l.k === 'nl') {
        if (gapStart < 0) gapStart = l.s;
        gapNl = l.s;
        lineIndex++;
      } else if (gapStart < 0) gapStart = l.s;
      if (wordStart >= 0) {
        words.push({ s: wordStart, e: wordEnd });
        wordStart = -1;
      }
      continue;
    }
    // a lexeme of a word
    if (gapStart >= 0) {
      if (words.length > 0) finishGap(l, k);
      gapStart = -1;
      gapNl = -1;
    }
    if (wordStart < 0) {
      wordStart = l.s;
      while (lineFirstWord.length <= lineIndex - block.first) lineFirstWord.push(words.length);
    }
    wordEnd = l.e;
    if (!l.glue) {
      switch (l.k) {
        case 'cw':
          chainCmd = l.name!;
          chainAlive = true;
          chainStep = 0;
          break;
        case 'ob': case 'obk': {
          const cmd = chainAlive ? chainCmd : null;
          const bracket = l.k === 'obk';
          if (bracket && cmd === null) { chainAlive = false; break; } // a bracket in running text
          let kind: ArgKind = 'plain';
          // as the scanner and the oracle: a text group only right after the command (rule R7)
          if (!bracket && cmd !== null && chainStep === 0 && math !== 0 && TEXT_IN_MATH_COMMANDS.has(cmd)) kind = 'textmath';
          else if (cmd !== null && isUnbreakableArgCommand(cmd)) kind = 'unbreak';
          else if (bracket) kind = 'opt';
          else if (cmd !== null && PARAGRAPH_ARG_COMMANDS.has(cmd)) kind = 'para';
          frames.push({ kind, bracket, math, cmd });
          if (!bracket) braces++;
          if (kind === 'unbreak') unbreak++;
          if (kind === 'opt') optDepth++;
          if (kind === 'textmath') { textMathDepth++; math = 0; }
          chainAlive = false;
          break;
        }
        case 'cb': case 'cbk': {
          const bracket = l.k === 'cbk';
          const top = frames[frames.length - 1];
          if (bracket && (top === undefined || !top.bracket)) { chainAlive = false; break; } // running text
          if (top === undefined || top.bracket !== bracket) { balanced = false; chainAlive = false; break; }
          frames.pop();
          if (!bracket) braces--;
          if (top.kind === 'unbreak') unbreak--;
          if (top.kind === 'opt') optDepth--;
          if (top.kind === 'textmath') { textMathDepth--; math = top.math; }
          chainCmd = top.cmd;
          chainAlive = top.cmd !== null;
          chainStep++;
          break;
        }
        case 'dol': {
          chainAlive = false;
          const next = lexemes[k + 1];
          const doubled = next !== undefined && next.k === 'dol' && next.s === l.e && !next.glue;
          if (math === 0) {
            if (doubled) { balanced = false; break; }
            if (textMathDepth === 0) startFormula(l.s);
            math = 1;
          } else if (math === 1) {
            math = 0;
            if (textMathDepth === 0) endFormula(l.e);
          } else balanced = false;
          break;
        }
        case 'cs':
          chainAlive = false;
          if (l.name === '(' && math === 0) {
            if (textMathDepth === 0) startFormula(l.s);
            math = 2;
          } else if (l.name === ')' && math === 2) {
            math = 0;
            if (textMathDepth === 0) endFormula(l.e);
          }
          break;
        case 'verb': case 'raw':
          if (l.bad) balanced = false;
          chainAlive = false;
          break;
        case 'hat':
          balanced = false;
          break;
        default:
          chainAlive = false;
      }
    } else if (l.bad) balanced = false;
    prev = l;
    prevIndex = k;
  }
  if (wordStart >= 0) words.push({ s: wordStart, e: wordEnd });
  if (frames.length > 0 || math !== 0 || textMathDepth > 0) balanced = false;
  while (lineFirstWord.length < block.last - block.first + 1) lineFirstWord.push(words.length);

  // A line that begins with a command such as \label or \index is structural when nothing
  // but the command's arguments is on it (docs/09-editor.md §3.2). In a block such a line has
  // more, or an argument that goes on to the next line; keep every gap from the command to
  // just after its arguments as it is, so that the line neither becomes nor stops being alone.
  for (let x = block.first; x <= block.last; x++) {
    const line = lines[x]!;
    let k0 = line.lexStart;
    while (k0 < line.lexEnd && lexemes[k0]!.k === 'ws') k0++;
    const f = lexemes[k0];
    if (f === undefined || f.k !== 'cw' || !ALONE_COMMANDS.has(f.name!) || ITEM_COMMANDS.has(f.name!)) continue;
    const spanEnd = argumentsEnd(text, lexemes, k0, last.lexEnd);
    for (let i = 0; i < gaps.length; i++) {
      const g = gaps[i]!;
      if (g.s < f.e) continue;
      if (g.s > spanEnd) break;
      g.canBreak = false;
      mathBlocked[i] = false;
      if (g.nl >= 0) g.forced = true;
    }
  }

  // A caption's block (docs/09 §3.2) ends with the line on which the caption's arguments end, and
  // begins with the command: no break between the command and its arguments, nor after them, so
  // that the block keeps its first and last lines.
  const cap = block.caption;
  if (cap !== undefined) {
    const between = new Set(cap.between);
    for (const g of gaps) if (g.s >= cap.end || between.has(g.s)) g.canBreak = false;
  }

  // sentence ends
  for (let g = 0; g < gaps.length; g++) {
    const gap = gaps[g]!;
    const after = text.slice(words[g + 1]!.s, words[g + 1]!.e);
    let beforeWord = g;
    let before = text.slice(words[g]!.s, words[g]!.e);
    const p = prevLexOfGap[g]!;
    if (p.k === 'cm') {
      before = text.slice(words[g]!.s, p.s).replace(/[ \t]+$/, '');
      if (before === '' && g > 0) {
        beforeWord = g - 1;
        before = text.slice(words[g - 1]!.s, words[g - 1]!.e);
      }
    }
    const prevWord = beforeWord > 0 ? text.slice(words[beforeWord - 1]!.s, words[beforeWord - 1]!.e) : '';
    const ended = sentenceOk[g]! && rules.endsSentence(before, prevWord);
    gap.sentenceEnd = ended && gap.canBreak && rules.beginsSentence(after);
    // after a forced break the next line begins a sentence if the text before it ended one,
    // or ended with \\ (the author's own line break)
    // and a line that begins with a structural command (\index, \only<2>{…}) is indented
    // like a sentence start: it may stand alone once filled, and a structural line has the
    // block's own level
    gap.startsSentence = gap.sentenceEnd ||
      (gap.forced && (ended || endsWithDoubleBackslashText(before) || structuralAfter[g]!));
  }

  return {
    block, balanced, words, gaps, lineFirstWord, prefix: '', level: levelsFor(sc, block),
    existingIndent: text.slice(first.start, first.content),
  };
}

/**
 * Where the arguments of the command at lexeme `k` end: `*`, `<…>`, `[…]`, `{…}` with blanks
 * between them on the same line (as the scanner reads them), a group may span lines.
 */
function argumentsEnd(text: string, lexemes: readonly Lex[], k: number, end: number): number {
  let j = k + 1;
  let at = lexemes[k]!.e;
  while (j < end) {
    const l = lexemes[j]!;
    if (l.k === 'ws') { j++; continue; }
    if (l.k === 'nl') break;
    const t = text.slice(l.s, l.e);
    if (l.k === 'tx' && (t === '*' || /^<[^>]*>\*?$/.test(t))) { at = l.e; j++; continue; }
    if (l.k === 'ob' || l.k === 'obk') {
      const close = l.k === 'ob' ? 'cb' : 'cbk';
      let depth = 0;
      for (; j < end; j++) {
        const x = lexemes[j]!;
        if (x.k === l.k) depth++;
        else if (x.k === close) { depth--; if (depth === 0) break; }
      }
      if (j >= end) return lexemes[end - 1]!.e;
      at = lexemes[j]!.e;
      j++;
      continue;
    }
    break;
  }
  return at;
}

const endsWithDoubleBackslashText = (s: string): boolean => /(?:^|[^\\])(?:\\\\)+\*?(?:\[[^\]]*\])?$/.test(s);

function commentModel(sc: Scan, block: Block, settings: WrapSettings, rules: SentenceRules): BlockModel {
  const { text, lines } = sc;
  const words: Word[] = [];
  const gaps: Gap[] = [];
  const lineFirstWord: number[] = [];
  const prefix = lines[block.first]!.commentKey!;
  let pendingNl = -1;
  let gapStart = -1;
  for (let x = block.first; x <= block.last; x++) {
    const line = lines[x]!;
    const bodyStart = line.content + line.commentKey!.length;
    lineFirstWord.push(words.length);
    const re = /[^ \t]+/g;
    re.lastIndex = 0;
    const body = text.slice(bodyStart, line.end);
    for (let m = re.exec(body); m !== null; m = re.exec(body)) {
      const s = bodyStart + m.index;
      const e = s + m[0].length;
      if (words.length > 0) {
        const nextWord = m[0];
        const nonProse = !PROSE_START_RE.test(nextWord) || TAG_WORD_RE.test(nextWord) || /^texforge:/i.test(nextWord);
        // a break the user marked as kept: the line ends with a tab (docs/09 §3.2)
        const kept = settings.keepMarkedBreaks && pendingNl > gapStart && text[pendingNl - 1] === KEPT_BREAK;
        gaps.push({
          s: gapStart, e: s, nl: pendingNl, canBreak: (pendingNl >= 0 || !nonProse) && !kept, forced: kept,
          keepTrailing: kept, sentenceEnd: false, startsSentence: false, brace: 0,
        });
      }
      words.push({ s, e });
      gapStart = e;
      pendingNl = -1;
    }
    pendingNl = line.end;
  }
  for (let g = 0; g < gaps.length; g++) {
    const gap = gaps[g]!;
    const before = text.slice(words[g]!.s, words[g]!.e);
    const prev = g > 0 ? text.slice(words[g - 1]!.s, words[g - 1]!.e) : '';
    const after = text.slice(words[g + 1]!.s, words[g + 1]!.e);
    gap.sentenceEnd = gap.canBreak && rules.endsSentence(before, prev) && rules.beginsSentence(after) &&
      PROSE_START_RE.test(after);
    gap.startsSentence = gap.sentenceEnd;
  }
  return {
    block, balanced: true, words, gaps, lineFirstWord, prefix, level: levelsFor(sc, block),
    existingIndent: text.slice(lines[block.first]!.start, lines[block.first]!.content),
  };
}
