/**
 * The BibTeX language of `.bib` buffers (bib/language.ts, bib/editor.ts) on editor states (no
 * DOM): the tree, its colours' classes, the incremental parse against a fresh one, the blocks it
 * reuses and its speed on 5,000 entries, folding and the folded summary, the cursor unfolding an
 * entry, hard wrap off, and the language chosen by the editor's setup.
 */

import { ensureSyntaxTree, foldable, foldedRanges, foldEffect, syntaxTree } from '@codemirror/language';
import { EditorSelection, EditorState, type Extension } from '@codemirror/state';
import { Tree, TreeFragment, type ChangedRange } from '@lezer/common';
import { highlightTree } from '@lezer/highlight';
import { describe, expect, it } from 'vitest';
import { bibClasses, bibScanOf, bibSummariesOf, bibtex, isBibState, multiLineEntries, prepare } from '../../src/bib/editor.ts';
import { bibParser } from '../../src/bib/language.ts';
import { editorExtensions } from '../../src/setup.ts';
import { wrapChangesFor, wrapStatus } from '../../src/wrap.ts';
import { generatedBib } from './fixtures.ts';

const SAMPLE = `% Made-up references.
@string{jgt = "Journal of Made-up Games"}

@article{nash1950equilibrium,
  author  = {Nash, John F.},
  title   = {Equilibrium Points in {$n$}-Person Games},
  journal = jgt,
  year    = 1950,
}

@book{lewis1969convention,
  author = {Lewis, David},
  title  = {Convention: A Philosophical Study},
  year   = {1969}
}
`;

function stateOf(doc: string, extra: Extension = []): EditorState {
  const state = EditorState.create({ doc, extensions: [bibtex(), extra] });
  ensureSyntaxTree(state, state.doc.length, 5000);
  return state;
}

/** Every named node as `Name@from-to`. */
function nodes(tree: Tree): string[] {
  const out: string[] = [];
  tree.iterate({ enter: (n) => void (n.name && out.push(`${n.name}@${n.from}-${n.to}`)) });
  return out;
}

/** The stable classes (`tf-bib-…`) on each stretch of text, as `class:text`. */
function classes(doc: string): string[] {
  const tree = bibParser.parse(doc);
  const out: string[] = [];
  highlightTree(tree, bibClasses, (from, to, cls) => out.push(`${cls}:${doc.slice(from, to)}`));
  return out;
}

describe('the tree', () => {
  it('blocks, entries and their parts', () => {
    const tree = bibParser.parse(SAMPLE);
    const top: string[] = [];
    const c = tree.cursor();
    c.firstChild();
    do top.push(c.name);
    while (c.nextSibling());
    expect(top).toEqual(['Comment', 'StringDef', 'Entry', 'Entry']);
    const names = nodes(tree).map((n) => n.split('@')[0]);
    for (const n of ['EntryType', 'Key', 'Field', 'FieldName', 'Equals', 'ProseValue', 'Value', 'Brace', 'Quote', 'Number', 'MacroRef', 'Comma', 'StringName', 'Math']) expect(names).toContain(n);
    expect(tree.length).toBe(SAMPLE.length);
  });

  it('colours: type, key, field, value, @string name, comment, TeX', () => {
    const doc = '% note\n@string{jgt = "J"}\n@article{k1, title = {A {\\"o} b}, journal = jgt, year = 2001}\n';
    const c = classes(doc);
    expect(c).toContain('tf-bib-comment:% note');
    expect(c).toContain('tf-bib-type:@string');
    expect(c).toContain('tf-bib-string-name:jgt');
    expect(c).toContain('tf-bib-type:@article');
    expect(c).toContain('tf-bib-key:k1');
    expect(c).toContain('tf-bib-field:title');
    expect(c.some((x) => x.startsWith('tf-bib-value') && x.includes('A '))).toBe(true);
    expect(c.some((x) => x.includes('tf-bib-tex') && x.endsWith(':\\"'))).toBe(true);
    expect(c.some((x) => x.includes('tf-bib-macro') && x.endsWith(':jgt'))).toBe(true);
    expect(c.some((x) => x.includes('tf-bib-number') && x.endsWith(':2001'))).toBe(true);
  });

  it('an @comment block and text between entries are comments', () => {
    const c = classes('Stray text\n@comment{jabref-meta: x;}\n@misc{a}');
    expect(c).toContain('tf-bib-comment:Stray text');
    expect(c).toContain('tf-bib-comment:@comment{jabref-meta: x;}');
  });

  it('a broken entry does not spoil the ones after it', () => {
    const tree = bibParser.parse('@article{a,\n  title = {open,\n\n@book{b, title = {Fine}}\n');
    const keys = nodes(tree).filter((n) => n.startsWith('Key@'));
    expect(keys.length).toBe(2);
  });
});

describe('the incremental parse', () => {
  /** Parse `next` from `tree` of `prev`, after one change. */
  function reparse(tree: Tree, change: ChangedRange, next: string): Tree {
    const fragments = TreeFragment.applyChanges(TreeFragment.addTree(tree), [change]);
    return bibParser.parse(next, fragments);
  }

  it('gives the tree a fresh parse gives, edit after edit', () => {
    let seed = 3;
    const rnd = (n: number): number => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) % n);
    const pieces = ['{', '}', ',', '=', '"', '@misc{x,', '\n', ' ', 'a', '%', '#', '\n@book{', 'title = {T},', '$'];
    let text = generatedBib(40, 5);
    let tree = bibParser.parse(text);
    for (let round = 0; round < 400; round++) {
      const from = rnd(text.length + 1);
      const del = rnd(3) === 0 ? Math.min(rnd(12), text.length - from) : 0;
      const ins = rnd(4) === 0 ? '' : pieces[rnd(pieces.length)]!;
      const next = text.slice(0, from) + ins + text.slice(from + del);
      tree = reparse(tree, { fromA: from, toA: from + del, fromB: from, toB: from + ins.length }, next);
      expect(nodes(tree)).toEqual(nodes(bibParser.parse(next)));
      text = next;
    }
  });

  it('reuses every block an edit did not touch, and is quick on 5,000 entries', () => {
    const text = generatedBib(5000, 2);
    const t0 = performance.now();
    const tree = bibParser.parse(text);
    const full = performance.now() - t0;
    const blocks = (t: Tree): Tree[] => {
      const out: Tree[] = [];
      const walk = (n: Tree): void => {
        for (const c of n.children) {
          if (!(c instanceof Tree)) continue;
          if (c.type.name) out.push(c);
          else walk(c);
        }
      };
      walk(t);
      return out;
    };
    const before = new Set(blocks(tree));
    const at = text.indexOf('title', text.length >> 1) + 9;
    const next = text.slice(0, at) + 'x' + text.slice(at);
    const t1 = performance.now();
    const again = reparse(tree, { fromA: at, toA: at, fromB: at, toB: at + 1 }, next);
    const step = performance.now() - t1;
    const after = blocks(again);
    const reused = after.filter((b) => before.has(b)).length;
    expect(after.length).toBe(before.size);
    expect(reused).toBeGreaterThanOrEqual(after.length - 2);
    console.log(`bib parse: 5,000 entries in ${full.toFixed(1)} ms; after a keystroke ${step.toFixed(2)} ms (${after.length - reused} block(s) scanned again)`);
    expect(step).toBeLessThan(50);
  });

  it('typing in an editor state of 5,000 entries', () => {
    let state = stateOf(generatedBib(5000, 4));
    const at = state.doc.toString().indexOf('title', state.doc.length >> 1) + 9;
    const times: number[] = [];
    for (let i = 0; i < 50; i++) {
      const t0 = performance.now();
      state = state.update({ changes: { from: at + i, insert: 'x' }, selection: EditorSelection.cursor(at + i + 1), userEvent: 'input.type' }).state;
      times.push(performance.now() - t0);
    }
    expect(syntaxTree(state).length).toBe(state.doc.length);
    times.sort((a, b) => a - b);
    const median = times[times.length >> 1]!;
    console.log(`typing in a .bib of 5,000 entries: median ${median.toFixed(2)} ms a keystroke, slowest ${times[times.length - 1]!.toFixed(2)} ms`);
    expect(median).toBeLessThan(10);
  });
});

describe('folding', () => {
  it('folds each entry over more than one line, from its @ to its closing brace', () => {
    const state = stateOf(SAMPLE);
    const line = state.doc.line(4);
    const range = foldable(state, line.from, line.to);
    expect(range).toEqual({ from: line.from, to: SAMPLE.indexOf('}\n\n@book') + 1 });
    // the one-line @string is not folded
    const l2 = state.doc.line(2);
    expect(foldable(state, l2.from, l2.to)).toBeNull();
    expect(multiLineEntries(state).length).toBe(2);
  });

  it('a folded entry shows its key, authors, year and title in columns', () => {
    const state = stateOf(SAMPLE);
    const [nash, lewis] = multiLineEntries(state);
    const p = prepare(state, nash!);
    expect(p.summary).toMatchObject({ key: 'nash1950equilibrium', authors: 'Nash', year: '1950', title: 'Equilibrium Points in n-Person Games' });
    expect(prepare(state, lewis!).summary).toMatchObject({ key: 'lewis1969convention', authors: 'Lewis', year: '1969' });
    expect(p.widths).toEqual({ key: 'nash1950equilibrium'.length, authors: 6 });
  });

  it('a cursor put inside a folded entry unfolds it; at its start it does not', () => {
    let state = stateOf(SAMPLE);
    const [nash] = multiLineEntries(state);
    state = state.update({ effects: foldEffect.of(nash!) }).state;
    expect(foldedRanges(state).size).toBe(1);
    state = state.update({ selection: EditorSelection.cursor(nash!.from) }).state;
    expect(foldedRanges(state).size).toBe(1);
    state = state.update({ selection: EditorSelection.cursor(nash!.from + 12) }).state;
    expect(foldedRanges(state).size).toBe(0);
  });
});

describe('the buffer', () => {
  it('summaries and the scan are kept for the text', () => {
    const state = stateOf(SAMPLE);
    expect(bibScanOf(state)).toBe(bibScanOf(state));
    expect(bibSummariesOf(state).map((s) => s.key)).toEqual(['nash1950equilibrium', 'lewis1969convention']);
  });

  it('hard wrap leaves a .bib alone, and says why', () => {
    const completion = { commands: [], environments: [], citations: [], labels: [], files: [] } as never;
    const state = EditorState.create({ doc: SAMPLE, extensions: editorExtensions({ wrap: { mode: 'fill', column: 30 }, keymap: 'default', fontSize: 13, completion, language: 'bibtex' }) });
    expect(isBibState(state)).toBe(true);
    expect(wrapStatus(state)).toMatchObject({ active: false, reason: 'a .bib file keeps its lines as they are' });
    const at = SAMPLE.indexOf('Philosophical');
    const tr = state.update({ changes: { from: at, insert: 'very long words typed here to pass the column ' }, userEvent: 'input.type' });
    expect(wrapChangesFor(tr)).toBeNull();
    expect(tr.state.doc.toString()).toBe(SAMPLE.slice(0, at) + 'very long words typed here to pass the column ' + SAMPLE.slice(at));
    // a LaTeX buffer is not a .bib one
    const tex = EditorState.create({ doc: 'x', extensions: editorExtensions({ wrap: { mode: 'fill', column: 30 }, keymap: 'default', fontSize: 13, completion }) });
    expect(isBibState(tex)).toBe(false);
  });

  it('toggles comments with %', () => {
    const state = stateOf(SAMPLE);
    expect(state.languageDataAt<{ line: string }>('commentTokens', 30)[0]).toEqual({ line: '%' });
  });
});
