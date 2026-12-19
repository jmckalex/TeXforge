/**
 * No input of any kind changes text outside the lines it touches and the paragraph hard wrap
 * may refill (docs/09 §7, "Input the page carries out"). Property tests on editor states in
 * Node, over random documents (session.ts's) and random multi-line insertions at random
 * places, with wrap off, fill and sentence:
 *
 * 1. Every kind of input as the transaction it becomes (typed, on one line or several, composed, inserted by the page
 *    and made by input-guard.ts, pasted, dropped, completed, a construct or an image inserted
 *    by a command, a deletion), through every filter of the editor (setup.ts): the text before
 *    the paragraph holding the edit and after it is exactly what the change alone gives, and
 *    no blank line comes or goes beyond the change's own. The one exception is by design: an
 *    edit inside the name of a `\begin` or `\end` renames its partner (pairs.ts).
 * 2. Input the page carries out and CodeMirror reads back (input-guard.ts's guard): a faithful
 *    reading, as CodeMirror makes it from the page, goes through untouched; a reading that has
 *    lost or gained a line break outside the input's lines (what CodeMirror 6.44 made of a
 *    multi-line insertion in a long document) becomes the insertion the page announced, or
 *    nothing when it announced none.
 *
 * EDITOR_RUNS sets the number of documents per mode (default 60).
 */

import { EditorSelection, EditorState, Text, type TransactionSpec } from '@codemirror/state';
import type { WrapSettings } from '@texforge/wrap';
import { describe, expect, it } from 'vitest';
import { INSERT_EVENT } from '../src/insert.ts';
import { envTagAt } from '../src/latex.ts';
import { checkReadChange, inputPlace, insertionSpec, type Announced } from '../src/input-guard.ts';
import { editorExtensions } from '../src/setup.ts';
import { document, Rand, settings } from './session.ts';

const RUNS = Number(process.env['EDITOR_RUNS'] ?? 60);
const MODES: Array<WrapSettings['mode']> = ['soft', 'fill', 'sentence'];

const completion = { labels: () => [], citations: () => [], files: () => [], current: () => null };

function stateFor(doc: string, wrap: Partial<WrapSettings>, selection: EditorSelection): EditorState {
  return EditorState.create({ doc, selection, extensions: editorExtensions({ wrap, keymap: 'default', fontSize: 13, completion }) });
}

const LINES = [
  'Dictated words, a sentence or two. And then another one.',
  'naïve café text with \\emph{marks} and $x^2$ in it',
  '\\section{Inserted}',
  '\\begin{itemize}',
  '  \\item an item',
  '\\end{itemize}',
  '% a comment line',
  '\\input{x}',
  'a',
  '',
  '',
  '   ',
  'trailing blanks   ',
];

/** Random text holding at least one line break: dictated paragraphs, commands, blank lines. */
function multiLine(r: Rand): string {
  const n = 2 + r.int(6);
  const lines = Array.from({ length: n }, () => r.pick(LINES));
  let t = lines.join(r.chance(0.1) ? '\r\n' : '\n');
  if (r.chance(0.3)) t = '\n' + t;
  if (r.chance(0.4)) t += '\n';
  return t;
}

const isBlank = (s: string): boolean => /^[ \t]*$/.test(s);

/** The lines of `doc` from the one holding `a` to the one holding `b`, widened to the blank lines (or the ends) around them. */
function paragraphAround(doc: Text, a: number, b: number): { from: number; to: number } {
  let first = doc.lineAt(a).number;
  let last = doc.lineAt(b).number;
  while (first > 1 && !isBlank(doc.line(first - 1).text)) first--;
  while (last < doc.lines && !isBlank(doc.line(last + 1).text)) last++;
  return { from: doc.line(first).from, to: doc.line(last).to };
}

const blankLines = (doc: Text): number => {
  let n = 0;
  for (let i = 1; i <= doc.lines; i++) if (isBlank(doc.line(i).text)) n++;
  return n;
};

interface Kind {
  name: string;
  spec(state: EditorState, from: number, to: number, text: string): TransactionSpec;
}

const event = (userEvent: string): Kind['spec'] => (state, from, to, text) => ({
  changes: { from, to, insert: text }, selection: EditorSelection.cursor(from + state.toText(text).length), userEvent, scrollIntoView: true,
});

const KINDS: Kind[] = [
  { name: 'typed', spec: event('input.type') },
  { name: 'typed, one line', spec: event('input.type') },
  { name: 'composed', spec: event('input.type.compose') },
  { name: 'inserted by the page', spec: (state, from, to, text) => insertionSpec(state, from, to, text) },
  { name: 'pasted', spec: event('input.paste') },
  { name: 'dropped', spec: event('input.drop') },
  { name: 'completed', spec: event('input.complete') },
  { name: 'a construct', spec: event(INSERT_EVENT) },
  { name: 'an image', spec: event('assist.image') },
  { name: 'deleted', spec: (_s, from, to) => ({ changes: { from, to }, selection: EditorSelection.cursor(from), userEvent: 'delete.selection' }) },
];

describe('no input changes text outside its lines and the paragraph hard wrap may refill', () => {
  for (const mode of MODES) {
    it(`every kind of input, wrap ${mode}`, () => {
      let checked = 0;
      let renames = 0;
      let refilled = 0;
      for (let run = 0; run < RUNS; run++) {
        const r = new Rand(7000 + run * 31 + MODES.indexOf(mode));
        const doc = document(r, { latin1Only: false });
        const wrap = mode === 'soft' ? { mode: 'soft' as const, column: 80 } : settings(r, mode);
        for (const kind of KINDS) {
          const from = r.int(doc.length + 1);
          const deleting = kind.name === 'deleted';
          const span = deleting || r.chance(0.3) ? r.int(Math.min(120, doc.length - from) + 1) : 0;
          const to = from + span;
          const text = deleting ? '' : kind.name === 'typed, one line' ? ' ' + r.pick(LINES.slice(0, 2)) + ' ' : multiLine(r);
          const state = stateFor(doc, wrap, EditorSelection.single(from, to));
          const tr = state.update(kind.spec(state, from, to, text));
          // the user's change alone, and the paragraph around what it touched
          const alone = state.changes({ from, to, insert: text });
          const u = alone.apply(state.doc);
          const end = alone.mapPos(to, 1);
          const region = paragraphAround(u, from, end);
          const f = tr.newDoc;
          // the one change elsewhere by design: an edit inside a \begin or \end name renames its partner (pairs.ts)
          const tag = envTagAt(state, from);
          if (tag !== null && from >= tag.nameFrom && to <= tag.nameTo && !text.includes('\n')) {
            renames++;
            continue;
          }
          const where = `run ${run} wrap ${JSON.stringify(wrap)} ${kind.name} at ${from}-${to} ${JSON.stringify(text)}`;
          const before = u.sliceString(0, region.from);
          const after = u.sliceString(region.to);
          expect(f.sliceString(0, before.length), where).toBe(before);
          expect(f.sliceString(f.length - after.length), where).toBe(after);
          expect(blankLines(f), where).toBe(blankLines(u));
          if (f.toString() !== u.toString()) refilled++;
          checked++;
        }
      }
      expect(checked + renames).toBe(RUNS * KINDS.length);
      // hard wrap did act where it may (one-line typing in sentence mode, pastes and deletions in fill mode)
      if (mode === 'soft') expect(refilled).toBe(0);
      else expect(refilled).toBeGreaterThan(RUNS / 10);
    });
  }
});

// ---------------------------------------------------------------- reading the page back

/** CodeMirror's reading of a DOM change (applyDOMChange and findDiff in @codemirror/view): the change it hands its input handlers. */
function readBack(old: string, page: string, sel: { from: number; to: number }): { from: number; to: number } | null {
  if (sel.from !== sel.to && old.slice(0, sel.from) === page.slice(0, sel.from) && old.slice(sel.to) === page.slice(page.length - (old.length - sel.to))) {
    return { from: sel.from, to: sel.to };
  }
  const minLen = Math.min(old.length, page.length);
  let from = 0;
  while (from < minLen && old.charCodeAt(from) === page.charCodeAt(from)) from++;
  if (from === minLen && old.length === page.length) return null;
  let toA = old.length;
  let toB = page.length;
  while (toA > 0 && toB > 0 && old.charCodeAt(toA - 1) === page.charCodeAt(toB - 1)) {
    toA--;
    toB--;
  }
  const preferred = sel.from;
  if (toA < from && old.length < page.length) {
    const move = preferred <= from && preferred >= toA ? from - preferred : 0;
    from -= move;
    toA = from;
  } else if (toB < from) {
    const move = preferred <= from && preferred >= toB ? from - preferred : 0;
    from -= move;
    toA = from + (toA - toB);
  }
  return { from, to: toA };
}

describe('a change read back from the page stays where the input was made', () => {
  it('a faithful reading goes through; one with a line break lost or gained elsewhere becomes the announced insertion, or nothing', () => {
    let faithful = 0;
    let misread = 0;
    for (let run = 0; run < RUNS * 3; run++) {
      const r = new Rand(9100 + run);
      const doc = document(r, { latin1Only: false }).replace(/\r\n?/g, '\n');
      const from = r.int(doc.length + 1);
      const to = r.chance(0.3) ? from + r.int(Math.min(80, doc.length - from) + 1) : from;
      const text = r.chance(0.8) ? multiLine(r).replace(/\r\n?/g, '\n') : 'x';
      const state = EditorState.create({ doc, selection: EditorSelection.single(from, to) });
      const intended = doc.slice(0, from) + text + doc.slice(to);
      const announced: Announced = { inputType: 'insertText', text, from, to, doc: state.doc };
      const where = `run ${run} at ${from}-${to} ${JSON.stringify(text)}`;

      const read = readBack(doc, intended, { from, to });
      if (read !== null) {
        expect(checkReadChange(state, read, announced), where).toBeNull();
        expect(checkReadChange(state, read, null), where).toBeNull();
        faithful++;
      }

      // a line break lost (or one too many) somewhere outside the input's lines, above or below
      const place = inputPlace(state.doc, [from, to]);
      const breaks: number[] = [];
      for (let i = 0; i < doc.length; i++) if (doc[i] === '\n' && (i < place.from - 1 || i > place.to)) breaks.push(i);
      if (breaks.length === 0) continue;
      const at = r.pick(breaks);
      const lose = r.chance(0.7);
      const shifted = at < from ? at : at - (to - from) + text.length;
      const page = lose ? intended.slice(0, shifted) + intended.slice(shifted + 1) : intended.slice(0, shifted) + '\n' + intended.slice(shifted);
      const bad = readBack(doc, page, { from, to });
      expect(bad, where).not.toBeNull();
      const fixed = checkReadChange(state, bad!, announced);
      expect(fixed, where).not.toBeNull();
      expect(fixed, where).not.toBe('drop');
      expect(state.update(fixed as TransactionSpec).newDoc.toString(), where).toBe(intended);
      expect(checkReadChange(state, bad!, null), where).toBe('drop');
      // an announcement made against another document says nothing
      expect(checkReadChange(state, bad!, { ...announced, doc: Text.of(['other']) }), where).toBe('drop');
      misread++;
    }
    expect(faithful).toBeGreaterThan(RUNS * 2);
    expect(misread).toBeGreaterThan(RUNS);
  });

  it('the reported case: an insertion at \\end{document} read with the line break after the first line lost', () => {
    const doc = '\\documentclass{article}\n\\begin{document}\nSome text.\n\nMore text.\n\\end{document}\n';
    const at = doc.lastIndexOf('\\end{document}');
    const lines = '\\input{extra}\n\\input{linked/more}\n';
    const state = EditorState.create({ doc, selection: EditorSelection.cursor(at) });
    const intended = doc.slice(0, at) + lines + doc.slice(at);
    const page = intended.replace('\\documentclass{article}\n', '\\documentclass{article}');
    const bad = readBack(doc, page, { from: at, to: at })!;
    expect(bad.from).toBe(23); // what CodeMirror made of it: a change from the end of the first line
    const fixed = checkReadChange(state, bad, { inputType: 'insertText', text: lines, from: at, to: at, doc: state.doc });
    expect(state.update(fixed as TransactionSpec).newDoc.toString()).toBe(intended);
  });
});
