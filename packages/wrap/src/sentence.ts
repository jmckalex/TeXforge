// Sentence ends (docs/09-editor.md §4.3).
//
// A sentence ends at `.`, `?` or `!`, optionally followed by closing punctuation, then
// white space, then something that can begin a sentence. Not after a known abbreviation,
// not after a single capital (an initial) — unless the author wrote `\@` before the
// punctuation, which TeX also reads as a sentence end.

import { ABBREVIATIONS } from './tables.ts';

const END_RE = /(\\@)?([.?!])([)\]'"}’”»]*)$/u;
const START_RE = /^(?:[\p{Lu}\p{Lt}0-9`"(\[{$“‘«„¿¡]|\\[a-zA-Z]|\\\()/u;

export class SentenceRules {
  private readonly abbreviations: string[];

  constructor(extra: readonly string[] = []) {
    this.abbreviations = [...ABBREVIATIONS, ...extra].filter((a) => a.endsWith('.'));
  }

  /**
   * Does the text `before` (the word before a gap, with `prev` the word before that) end a
   * sentence, as far as its own characters can tell?
   */
  endsSentence(before: string, prev: string): boolean {
    const m = END_RE.exec(before);
    if (!m) return false;
    if (m[1] !== undefined) return true; // \@.
    if (m[2] !== '.') return true;
    const stem = before.slice(0, before.length - m[3]!.length); // up to and including the stop
    // abbreviations, also across the space of a two-word one ("et al.")
    const context = (prev + ' ' + stem).replace(/~/g, ' ');
    for (const a of this.abbreviations) {
      if (context.endsWith(a)) {
        const c = context[context.length - a.length - 1];
        if (c === undefined || !/[\p{L}\\]/u.test(c)) return false;
      }
    }
    // an initial: a single capital before the stop, not part of a longer word or a command
    const beforeStop = [...stem.slice(0, -1)];
    const last = beforeStop[beforeStop.length - 1];
    const prior = beforeStop[beforeStop.length - 2];
    if (last !== undefined && /\p{Lu}/u.test(last) && (prior === undefined || !/[\p{L}\\]/u.test(prior))) {
      return false;
    }
    return true;
  }

  /** Can `word` begin a sentence? */
  beginsSentence(word: string): boolean {
    if (!START_RE.test(word)) return false;
    // structural commands never begin a line inside a block; \\ and spacing commands are not sentences
    return !/^\\(?:label|index|footnote|nocite|protect|hfill|par\b|noindent|item|bibitem|end|begin)/.test(word);
  }
}
