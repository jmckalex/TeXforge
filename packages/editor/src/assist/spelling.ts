/**
 * Spell checking in the source editor with the platform's checker (docs/09 §7, "Assistance").
 *
 * The editor draws its own marks rather than letting Chromium mark the content: Chromium checks
 * text it is not shown being typed only when the page is idle, which a busy (or hidden) window
 * never is, and its marks vanish whenever CodeMirror redraws a line, which would make them blink
 * as hard wrap refills a paragraph. So the words are chosen here (spell-words.ts: prose only,
 * never command names, labels, keys, file names, mathematics or verbatim), the platform's checker
 * gives the verdict for each (Electron's `webFrame.isWordMisspelled`: macOS's own checker on a
 * Mac, Hunspell elsewhere), and the marks are decorations that move with the text.
 *
 * Checking runs in slices of a few milliseconds between keystrokes, on the lines in view, and
 * waits while the user types; the word being typed is never marked. A mark is only taken away
 * when its word is edited or the line is checked again and the word is right: it never goes and
 * comes back within one keystroke. A right-click on a marked word opens the menu (suggestions,
 * Learn Spelling, Ignore Spelling).
 */

import { syntaxTree } from '@codemirror/language';
import { Facet, StateEffect, StateField, type EditorState, type Extension, type Range, type Text, type Transaction } from '@codemirror/state';
import { Decoration, EditorView, ViewPlugin, type DecorationSet, type ViewUpdate } from '@codemirror/view';
import { NOT_PROSE_TOKENS, proseWords, type ProseWord, type Region } from './spell-words.ts';

export type SpellChoice = { action: 'replace'; text: string } | { action: 'learn' } | { action: 'ignore' };

/** The platform's checker, as the preload offers it (`window.texforge.spelling`). */
export interface SpellChecker {
  /** For each word, whether it is misspelt. Synchronous: it asks the platform's checker. */
  misspelt(words: readonly string[]): boolean[];
  suggestions(word: string): string[];
  /** The menu for a marked word, at the pointer; the user's choice, or null (closed, or Cut/Copy/Paste, which main does itself). */
  menu(request: { word: string; suggestions: string[] }): Promise<SpellChoice | null>;
}

export const spellChecker = Facet.define<SpellChecker | null, SpellChecker | null>({ combine: (v) => v.find((x) => x !== null) ?? null });
export const spellcheckOn = Facet.define<boolean, boolean>({ combine: (v) => v.some(Boolean) });
/**
 * In a program's file (MetaPost, PostScript: docs/21), the only tokens that are prose: their
 * names (`comment`). Absent, the text is prose but for NOT_PROSE_TOKENS (TeX, BibTeX).
 */
export const codeProse = Facet.define<readonly string[], ReadonlySet<string> | null>({ combine: (v) => (v.length === 0 ? null : new Set(v.flat())) });

/** Verdicts by word, for this window (the checker is the same for every file). */
const verdicts = new Map<string, boolean>();
/** Ignore Spelling: words not marked again in this window until it closes. */
const ignored = new Set<string>();

/**
 * Whether the checker answers yet. Just after it is switched on (main switches the session's
 * checker, which reaches this window a moment later) or while Chromium fetches a dictionary off
 * the Mac, it calls every word right; those verdicts must not be kept. A word no dictionary has
 * tells: until it is refused, nothing is checked.
 */
let checkerReady = false;
const NOT_A_WORD = 'qzxjvkwq';

/** Forget the verdicts (the user learnt a word, or the checker changed). */
export function forgetVerdicts(word?: string): void {
  if (word === undefined) {
    verdicts.clear();
    checkerReady = false;
  } else verdicts.delete(word);
}

// ---------------------------------------------------------------- the marks

interface MarkSet {
  /** Replace the marks in [from, to) with these. */
  from: number;
  to: number;
  marks: Array<Range<Decoration>>;
}

const setMarks = StateEffect.define<MarkSet>({
  map: (v, mapping) => ({ from: mapping.mapPos(v.from, -1), to: mapping.mapPos(v.to, 1), marks: v.marks.map((m) => m.value.range(mapping.mapPos(m.from, 1), mapping.mapPos(m.to, -1))).filter((m) => m.to > m.from) }),
});
const clearMarks = StateEffect.define<null>();
const dropWord = StateEffect.define<string>();

const markOf = (word: string): Decoration => Decoration.mark({ class: 'cm-tf-misspelt', attributes: { 'data-word': word } });

/** The word around a position (letters, apostrophes, TeX accents), as a range. */
export function wordAround(doc: Text, pos: number): { from: number; to: number } {
  const line = doc.lineAt(pos);
  const left = /[\p{L}'’\\"^`~=.{}-]*$/u.exec(line.text.slice(0, pos - line.from))![0].length;
  const right = /^[\p{L}'’\\"^`~=.{}-]*/u.exec(line.text.slice(pos - line.from))![0].length;
  return { from: pos - left, to: pos + right };
}

/** The word the user is typing: after typing or deleting, the word at the cursor. Null for other transactions. */
function typedWord(tr: Transaction): { from: number; to: number } | null {
  if (!tr.docChanged || !(tr.isUserEvent('input') || tr.isUserEvent('delete'))) return null;
  return wordAround(tr.newDoc, tr.newSelection.main.head);
}

export const spellMarks = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(marks, tr) {
    let next = marks.map(tr.changes);
    // the word being typed loses its mark at once (only that one: a refill of hard wrap moves
    // line breaks, and the words around them keep their marks); it is checked when typing stops
    const w = typedWord(tr);
    if (w !== null) next = next.update({ filterFrom: w.from, filterTo: w.to, filter: (f, t) => t < w.from || f > w.to });
    for (const e of tr.effects) {
      if (e.is(setMarks)) next = next.update({ filterFrom: e.value.from, filterTo: e.value.to, filter: (f, t) => t <= e.value.from || f >= e.value.to, add: e.value.marks, sort: true });
      else if (e.is(clearMarks)) next = Decoration.none;
      else if (e.is(dropWord)) next = next.update({ filter: (_f, _t, d) => d.spec.attributes?.['data-word'] !== e.value });
    }
    return next;
  },
  provide: (f) => EditorView.decorations.from(f),
});

/** The marked words of a state, for tests and the probe. */
export function markedWords(state: EditorState): Array<{ from: number; to: number; word: string }> {
  const out: Array<{ from: number; to: number; word: string }> = [];
  state.field(spellMarks, false)?.between(0, state.doc.length, (from, to, d) => {
    out.push({ from, to, word: String(d.spec.attributes?.['data-word'] ?? '') });
  });
  return out;
}

// ---------------------------------------------------------------- the words of a range

/** The stretches of [from, to) that the tokens say are not prose. */
export function notProse(state: EditorState, from: number, to: number): Region[] {
  const prose = state.facet(codeProse);
  if (prose) return outsideTokens(state, from, to, prose);
  const out: Region[] = [];
  syntaxTree(state).iterate({
    from,
    to,
    enter: (node) => {
      if (NOT_PROSE_TOKENS.has(node.name)) {
        const last = out[out.length - 1];
        if (last && node.from <= last.to) last.to = Math.max(last.to, node.to);
        else out.push({ from: node.from, to: node.to });
      }
    },
  });
  return out;
}

/** A program's file: everything in [from, to) but the tokens named in `prose`. */
function outsideTokens(state: EditorState, from: number, to: number, prose: ReadonlySet<string>): Region[] {
  const out: Region[] = [];
  let at = from;
  syntaxTree(state).iterate({
    from,
    to,
    enter: (node) => {
      if (!prose.has(node.name)) return;
      if (node.from > at) out.push({ from: at, to: node.from });
      at = Math.max(at, node.to);
    },
  });
  if (at < to) out.push({ from: at, to });
  return out;
}

/** The prose words of lines [from, to) of a state. */
export function wordsOf(state: EditorState, from: number, to: number): ProseWord[] {
  return proseWords(state.sliceDoc(from, to), from, notProse(state, from, to));
}

// ---------------------------------------------------------------- the runner

const SLICE_MS = 3;
const TYPING_PAUSE_MS = 350;
const CHUNK_LINES = 40;

function yieldSoon(fn: () => void): void {
  if (typeof MessageChannel === 'undefined') {
    setTimeout(fn, 0);
    return;
  }
  const ch = new MessageChannel();
  ch.port1.onmessage = () => {
    ch.port1.close();
    fn();
  };
  ch.port2.postMessage(null);
}

class SpellRunner {
  readonly view: EditorView;
  /** Line ranges still to check (merged, sorted). */
  #queue: Array<{ from: number; to: number }> = [];
  #timer: ReturnType<typeof setTimeout> | null = null;
  #running = false;
  /** The word the cursor is typing (never marked while the cursor is in it). */
  #typing: { from: number; to: number } | null = null;
  #destroyed = false;

  constructor(view: EditorView) {
    this.view = view;
    if (this.#active()) this.#enqueueVisible(0);
  }

  #active(): boolean {
    return this.view.state.facet(spellcheckOn) && this.view.state.facet(spellChecker) !== null;
  }

  update(u: ViewUpdate): void {
    const was = u.startState.facet(spellcheckOn) && u.startState.facet(spellChecker) !== null;
    const now = this.#active();
    if (!now) {
      if (was) {
        this.#queue = [];
        queueMicrotask(() => !this.#destroyed && this.view.dispatch({ effects: clearMarks.of(null) }));
      }
      return;
    }
    if (!was) {
      this.#enqueueVisible(0);
      return;
    }
    if (u.docChanged) {
      this.#queue = this.#queue.map((r) => ({ from: u.changes.mapPos(r.from, -1), to: u.changes.mapPos(r.to, 1) }));
      const typed = u.transactions.some((tr) => typedWord(tr) !== null);
      if (typed) this.#typing = wordAround(u.state.doc, u.state.selection.main.head);
      else if (this.#typing) this.#typing = { from: u.changes.mapPos(this.#typing.from, -1), to: u.changes.mapPos(this.#typing.to, 1) };
      u.changes.iterChangedRanges((_fa, _ta, fromB, toB) => {
        const a = u.state.doc.lineAt(fromB);
        const b = u.state.doc.lineAt(Math.min(toB, u.state.doc.length));
        this.#push(a.from, b.to);
      });
      this.#schedule(typed ? TYPING_PAUSE_MS : 30);
      return;
    }
    if (u.selectionSet && this.#typing) {
      const head = u.state.selection.main.head;
      if (head < this.#typing.from || head > this.#typing.to) {
        // the cursor left the word it typed: check that line now
        const line = u.state.doc.lineAt(Math.min(this.#typing.from, u.state.doc.length));
        this.#typing = null;
        this.#push(line.from, line.to);
        this.#schedule(30);
      }
    }
    if (u.viewportChanged) this.#enqueueVisible(30);
  }

  #enqueueVisible(delay: number): void {
    for (const r of this.view.visibleRanges) {
      const a = this.view.state.doc.lineAt(r.from);
      const b = this.view.state.doc.lineAt(r.to);
      this.#push(a.from, b.to);
    }
    this.#schedule(delay);
  }

  #push(from: number, to: number): void {
    const q = [...this.#queue, { from, to }].sort((x, y) => x.from - y.from);
    const merged: Array<{ from: number; to: number }> = [];
    for (const r of q) {
      const last = merged[merged.length - 1];
      if (last && r.from <= last.to + 1) last.to = Math.max(last.to, r.to);
      else merged.push({ ...r });
    }
    this.#queue = merged;
  }

  #schedule(delay: number): void {
    if (this.#timer !== null) clearTimeout(this.#timer);
    this.#timer = setTimeout(() => {
      this.#timer = null;
      if (!this.#running) this.#run();
    }, delay);
  }

  /** Check queued lines that are in view, a slice at a time. */
  #run(): void {
    if (this.#destroyed || !this.#active()) return;
    this.#running = true;
    const t0 = performance.now();
    const state = this.view.state;
    const checker = state.facet(spellChecker)!;
    if (!checkerReady) {
      checkerReady = checker.misspelt([NOT_A_WORD])[0] === true;
      if (!checkerReady) {
        this.#running = false;
        this.#schedule(400);
        return;
      }
    }
    const visible = this.view.visibleRanges;
    const effects: MarkSet[] = [];
    while (this.#queue.length > 0) {
      const r = this.#queue[0]!;
      // only what is in view (with a margin); the rest is checked when it comes into view
      const lo = Math.max(r.from, (visible[0]?.from ?? 0) - 2000);
      const hi = Math.min(r.to, (visible[visible.length - 1]?.to ?? state.doc.length) + 2000);
      if (lo >= hi || lo > state.doc.length) {
        this.#queue.shift();
        continue;
      }
      // a chunk of whole lines
      const first = state.doc.lineAt(lo);
      const lastLine = state.doc.lineAt(Math.min(hi, state.doc.length));
      const end = state.doc.line(Math.min(lastLine.number, first.number + CHUNK_LINES - 1)).to;
      const words = wordsOf(state, first.from, end);
      const unknown = [...new Set(words.map((w) => w.word).filter((w) => !verdicts.has(w) && !ignored.has(w)))];
      let k = 0;
      while (k < unknown.length && performance.now() - t0 < SLICE_MS) {
        const batch = unknown.slice(k, k + 4);
        const v = checker.misspelt(batch);
        batch.forEach((w, j) => verdicts.set(w, v[j] === true));
        k += batch.length;
      }
      if (k < unknown.length) break; // out of time: carry on in the next slice
      const typing = this.#typing;
      const marks = words
        .filter((w) => verdicts.get(w.word) === true && !ignored.has(w.word))
        .filter((w) => !(typing && w.from <= typing.to && w.to >= typing.from))
        .map((w) => markOf(w.word).range(w.from, w.to));
      effects.push({ from: first.from, to: end, marks });
      if (end >= r.to) this.#queue.shift();
      else r.from = end + 1;
      if (performance.now() - t0 >= SLICE_MS) break;
    }
    // only what changes: an unchanged set of marks is not dispatched
    const changed = effects.filter((e) => !sameMarks(state, e));
    if (changed.length > 0) this.view.dispatch({ effects: changed.map((e) => setMarks.of(e)) });
    this.#running = false;
    if (this.#queue.length > 0 && !this.#destroyed) yieldSoon(() => this.#timer === null && !this.#running && this.#run());
  }

  /** Drop the marks of a word everywhere (Ignore, Learn). */
  dropWord(word: string): void {
    this.view.dispatch({ effects: dropWord.of(word) });
  }

  destroy(): void {
    this.#destroyed = true;
    if (this.#timer !== null) clearTimeout(this.#timer);
  }
}

function sameMarks(state: EditorState, e: MarkSet): boolean {
  const now: string[] = [];
  state.field(spellMarks, false)?.between(e.from, e.to, (f, t) => {
    if (f >= e.from && t <= e.to) now.push(`${f}:${t}`);
  });
  const next = e.marks.map((m) => `${m.from}:${m.to}`);
  return now.length === next.length && now.every((x, i) => x === next[i]);
}

const runner = ViewPlugin.fromClass(SpellRunner);

/** The marked word at a position, or null. */
function markAt(state: EditorState, pos: number): { from: number; to: number; word: string } | null {
  let found: { from: number; to: number; word: string } | null = null;
  state.field(spellMarks, false)?.between(pos, pos, (from, to, d) => {
    if (from <= pos && pos <= to) found = { from, to, word: String(d.spec.attributes?.['data-word'] ?? '') };
  });
  return found;
}

const menuHandler = EditorView.domEventHandlers({
  contextmenu(event, view) {
    const checker = view.state.facet(spellChecker);
    if (!checker || !view.state.facet(spellcheckOn)) return false;
    const pos = view.posAtCoords({ x: event.clientX, y: event.clientY });
    if (pos === null) return false;
    const mark = markAt(view.state, pos);
    if (mark === null) return false;
    event.preventDefault();
    const original = view.state.sliceDoc(mark.from, mark.to);
    const suggestions = checker.suggestions(mark.word).slice(0, 6);
    void checker.menu({ word: mark.word, suggestions }).then((choice) => {
      if (!choice) return;
      const plugin = view.plugin(runner);
      if (choice.action === 'replace') {
        // the word may have moved: find it again where the mark is now
        const now = markAt(view.state, Math.min(mark.from, view.state.doc.length)) ?? (view.state.sliceDoc(mark.from, mark.to) === original ? mark : null);
        // the mark goes with the word (a replacement covering a mark exactly would keep it)
        if (now) view.dispatch({ changes: { from: now.from, to: now.to, insert: choice.text }, effects: setMarks.of({ from: now.from, to: now.from + choice.text.length, marks: [] }), userEvent: 'input.replace', scrollIntoView: true });
      } else if (choice.action === 'ignore') {
        ignored.add(mark.word);
        plugin?.dropWord(mark.word);
      } else if (choice.action === 'learn') {
        verdicts.set(mark.word, false);
        plugin?.dropWord(mark.word);
      }
    });
    return true;
  },
});

const theme = EditorView.baseTheme({
  '.cm-tf-misspelt': {
    textDecorationLine: 'underline',
    textDecorationStyle: 'wavy',
    textDecorationColor: 'var(--spell, #e5484d)',
    textDecorationSkipInk: 'none',
    textUnderlineOffset: '0.18em',
  },
});

/** The spelling extension; `checker` null (no platform checker) makes it inert. */
export function spelling(checker: SpellChecker | null): Extension {
  return [spellChecker.of(checker), spellMarks, runner, menuHandler, theme];
}
