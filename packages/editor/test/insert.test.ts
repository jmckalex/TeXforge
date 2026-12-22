/**
 * Inserting constructs (insert.ts) on editor states: the selection wrapped not replaced, fields
 * and Tab order, one undo step, several cursors, block constructs on lines of their own with the
 * project's indentation, selected lines taken whole and re-indented, lists from selected lines,
 * the hard-wrap filter leaving the insertion alone in fill and sentence modes, Close
 * Environment, the preamble helpers, and Return and Shift-Return in a field.
 */

import { history, undo } from '@codemirror/commands';
import { indentUnit } from '@codemirror/language';
import { EditorSelection, EditorState, type Extension, type TransactionSpec } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import { describe, expect, it } from 'vitest';

import {
  closeEnvironmentSpec, constructSpec, enterInsertField, environmentsUsed, expandTemplate, fieldMove, hasInsertFields, insertFields, newlineInInsertField, openEnvironmentsAt,
  packagesLoaded, usepackageChange, type InsertSpec,
} from '../src/insert.ts';
import { hardWrap, wrapSettings } from '../src/wrap.ts';

const base = (unit = '  '): Extension[] => [history(), indentUnit.of(unit), insertFields];
const make = (doc: string, sel: EditorSelection | number | [number, number], ext: Extension[] = base()): EditorState =>
  EditorState.create({
    doc,
    selection: typeof sel === 'number' ? EditorSelection.cursor(sel) : Array.isArray(sel) ? EditorSelection.range(sel[0], sel[1]) : sel,
    extensions: [...ext, EditorState.allowMultipleSelections.of(true)],
  });
const run = (s: EditorState, spec: InsertSpec): EditorState => s.update(constructSpec(s, spec)).state;
const tab = (s: EditorState, dir: 1 | -1 = 1): EditorState => {
  const spec = fieldMove(s, dir);
  expect(spec, 'fields are live').not.toBeNull();
  return s.update(spec!).state;
};
const selected = (s: EditorState): string[] => s.selection.ranges.map((r) => s.sliceDoc(r.from, r.to));
const cursorMark = (s: EditorState): string => {
  let out = s.doc.toString();
  for (const r of [...s.selection.ranges].reverse()) out = out.slice(0, r.from) + (r.empty ? '|' : `[${out.slice(r.from, r.to)}]`) + out.slice(r.to);
  return out;
};

const bold: InsertSpec = { template: '\\textbf{${1}}' };
const href: InsertSpec = { template: '\\href{${1:url}}{${2}}', wrap: 2 };
const env = (name: string, body = '\t${1}', extra: Partial<InsertSpec> = {}): InsertSpec => ({ template: `\\begin{${name}}\n${body}\n\\end{${name}}`, block: true, ...extra });

describe('templates', () => {
  it('expand fields, tabs to the unit, new lines at the indentation', () => {
    const p = expandTemplate('\\begin{x}\n\t${1:a} & ${2}\n\\end{x}${0}', '    ', '  ', 1, null);
    expect(p.text).toBe('\\begin{x}\n      a & \n  \\end{x}');
    expect(p.fields.map((f) => [f.n, p.text.slice(f.from, f.to)])).toEqual([[1, 'a'], [2, ''], [0, '']]);
  });
});

describe('wrapping and fields', () => {
  it('no selection: the cursor in the first field, Tab to the end', () => {
    let s = run(make('see  here', 4), bold);
    expect(cursorMark(s)).toBe('see \\textbf{|} here');
    expect(hasInsertFields(s)).toBe(true);
    s = s.update({ changes: { from: 12, insert: 'word' }, selection: EditorSelection.cursor(16), userEvent: 'input.type' }).state;
    expect(hasInsertFields(s)).toBe(true);
    s = tab(s);
    expect(cursorMark(s)).toBe('see \\textbf{word}| here');
    expect(hasInsertFields(s)).toBe(false);
  });

  it('a selection is wrapped, not replaced, and the cursor goes after it', () => {
    const s = run(make('a big word', [2, 5]), bold);
    expect(cursorMark(s)).toBe('a \\textbf{big}| word');
    expect(hasInsertFields(s)).toBe(false);
  });

  it('the wrap field can be another than the first: \\href takes the selection as its text', () => {
    let s = run(make('see the site', [8, 12]), href);
    expect(cursorMark(s)).toBe('see the \\href{[url]}{site}');
    s = tab(s);
    expect(cursorMark(s)).toBe('see the \\href{url}{site}|');
  });

  it('placeholders are selected, Shift-Tab goes back, Escape-like leaving ends the fields', () => {
    let s = run(make('', 0), { template: '\\frac{${1:a}}{${2:b}}' });
    expect(selected(s)).toEqual(['a']);
    s = tab(s);
    expect(selected(s)).toEqual(['b']);
    s = tab(s, -1);
    expect(selected(s)).toEqual(['a']);
    s = s.update({ selection: EditorSelection.cursor(0) }).state;
    expect(hasInsertFields(s)).toBe(false);
  });

  it('is one undo step, kept apart from typing before it', () => {
    let s = make('ab', 2);
    s = s.update({ changes: { from: 2, insert: 'c' }, selection: EditorSelection.cursor(3), userEvent: 'input.type' }).state;
    s = run(s, bold);
    expect(s.doc.toString()).toBe('abc\\textbf{}');
    let u: EditorState = s;
    undo({ state: u, dispatch: (tr) => (u = tr.state) });
    expect(u.doc.toString()).toBe('abc');
  });

  it('works with several cursors, Tab moving them together', () => {
    let s = make('x y z', EditorSelection.create([EditorSelection.cursor(0), EditorSelection.range(2, 3), EditorSelection.cursor(5)]));
    s = run(s, { template: '\\frac{${1:a}}{${2:b}}' });
    expect(s.doc.toString()).toBe('\\frac{a}{b}x \\frac{y}{b} z\\frac{a}{b}');
    expect(selected(s)).toEqual(['a', 'b', 'a']);
    s = tab(s);
    expect(selected(s)).toEqual(['b', '', 'b']);
  });
});

/** A key's command on a state, through the little of a view it uses (no completion is open). */
const press = (command: (view: EditorView) => boolean, s: EditorState): { handled: boolean; state: EditorState } => {
  let state = s;
  const view = { get state() { return state; }, dispatch: (spec: TransactionSpec) => { state = state.update(spec).state; } } as unknown as EditorView;
  const handled = command(view);
  return { handled, state };
};
const enter = (s: EditorState): EditorState => press(enterInsertField, s).state;
const type = (s: EditorState, text: string): EditorState => {
  const r = s.selection.main;
  return s.update({ changes: { from: r.from, to: r.to, insert: text }, selection: EditorSelection.cursor(r.from + text.length), userEvent: 'input.type' }).state;
};

describe('Return and Shift-Return in a field', () => {
  it('Return keeps what was typed and goes to the next field; at the last field it ends them where Tab would', () => {
    let s = run(make('', 0), { template: '\\frac{${1:a}}{${2:b}} ${0}' });
    s = type(s, 'x');
    s = enter(s);
    expect(cursorMark(s)).toBe('\\frac{x}{[b]} ');
    expect(hasInsertFields(s)).toBe(true);
    s = enter(s);
    expect(cursorMark(s)).toBe('\\frac{x}{b} |');
    expect(hasInsertFields(s)).toBe(false);
    // the same as Tab, step for step
    let t = run(make('', 0), { template: '\\frac{${1:a}}{${2:b}} ${0}' });
    t = tab(tab(type(t, 'x')));
    expect(t.doc.toString()).toBe(s.doc.toString());
    expect(t.selection.main.head).toBe(s.selection.main.head);
  });

  it('an environment: the last Return goes to its body (not a field), where Return is the editor’s own', () => {
    let s = run(make('', 0), { template: '\\begin{tabular}{${1:ll}}\n\t${0}\n\\end{tabular}', block: true });
    s = enter(type(s, 'lc'));
    expect(cursorMark(s)).toBe('\\begin{tabular}{lc}\n  |\n\\end{tabular}');
    expect(hasInsertFields(s)).toBe(false);
    expect(press(enterInsertField, s).handled).toBe(false);
  });

  it('outside fields Return and Shift-Return are not taken', () => {
    const s = make('text', 2);
    expect(press(enterInsertField, s).handled).toBe(false);
    expect(press(newlineInInsertField, s).handled).toBe(false);
  });

  it('several cursors move together', () => {
    let s = make('x  z', EditorSelection.create([EditorSelection.cursor(0), EditorSelection.cursor(4)]));
    s = run(s, { template: '\\frac{${1:a}}{${2:b}}' });
    s = enter(s);
    expect(selected(s)).toEqual(['b', 'b']);
    s = enter(s);
    expect(hasInsertFields(s)).toBe(false);
  });

  it('Shift-Return makes a new line inside the field, indented as its line; the field stays current', () => {
    let s = run(make('  ', 2, [...base(), wrapSettings.of({ mode: 'soft' })]), { template: '\\caption{${1}} ${2}${0}' });
    s = type(s, 'one');
    const r = press(newlineInInsertField, s);
    expect(r.handled).toBe(true);
    s = type(r.state, 'two');
    expect(cursorMark(s)).toBe('  \\caption{one\n  two|} ');
    expect(hasInsertFields(s)).toBe(true);
    s = enter(s);
    expect(cursorMark(s)).toBe('  \\caption{one\n  two} |');
    expect(hasInsertFields(s)).toBe(true);
  });

  it('Shift-Return in an empty field with spaces after it keeps the field (only the selection is replaced)', () => {
    let s = run(make('', 0), { template: '${1} and ${2}' });
    s = press(newlineInInsertField, s).state;
    expect(cursorMark(s)).toBe('\n| and ');
    expect(hasInsertFields(s)).toBe(true);
    s = enter(s);
    expect(cursorMark(s)).toBe('\n and |');
  });

  it('Shift-Return in a field with hard wrap on (fill): a kept break, as Return makes; the field current', () => {
    const ext = [...base(), wrapSettings.of({ mode: 'fill', column: 40, keepMarkedBreaks: true }), hardWrap()];
    let s = run(make('Some words.', 11, ext), { template: '\\footnote{${1}}${0}' });
    s = type(s, 'first');
    s = press(newlineInInsertField, s).state;
    s = type(s, 'second');
    expect(cursorMark(s)).toBe('Some words.\\footnote{first\t\n  second|}');
    expect(hasInsertFields(s)).toBe(true);
  });
});

describe('blocks', () => {
  it('go on lines of their own, indented by the project unit, at the line’s indentation', () => {
    const s = run(make('  text here', 7, base('    ')), env('equation'));
    expect(cursorMark(s)).toBe('  text \n  \\begin{equation}\n      |\n  \\end{equation}\n  here');
  });

  it('use a tab when the project indents with tabs', () => {
    const s = run(make('', 0, base('\t')), env('center'));
    expect(s.doc.toString()).toBe('\\begin{center}\n\t\n\\end{center}');
  });

  it('take selected lines whole and re-indent them inside', () => {
    const doc = 'before\n    one\n      two\nafter';
    const s = run(make(doc, [9, 20]), env('quote'));
    expect(s.doc.toString()).toBe('before\n    \\begin{quote}\n      one\n        two\n    \\end{quote}\nafter');
  });

  it('make one \\item per selected line for lists, where the wrapper puts \\item (itemIndent)', () => {
    const doc = 'apples\npears\n\nplums';
    const list = env('itemize', '\\item ${1}', { items: true });
    // hanging, the default (AUCTeX's): \item at the list's level
    expect(cursorMark(run(make(doc, [0, doc.length]), list))).toBe('\\begin{itemize}\n\\item apples\n\\item pears\n\\item plums|\n\\end{itemize}');
    expect(cursorMark(run(make('  x', 3), list))).toBe('  x\n  \\begin{itemize}\n  \\item |\n  \\end{itemize}');
    // nested: one unit inside, also from a template written either way
    const nested = [...base(), wrapSettings.of({ itemIndent: 'nested' })];
    expect(cursorMark(run(make(doc, [0, doc.length], nested), list))).toBe('\\begin{itemize}\n  \\item apples\n  \\item pears\n  \\item plums|\n\\end{itemize}');
    expect(cursorMark(run(make('', 0, nested), env('enumerate', '\t\\item ${1}', { items: true })))).toBe('\\begin{enumerate}\n  \\item |\n\\end{enumerate}');
    expect(cursorMark(run(make('', 0), env('enumerate', '\t\\item ${1}', { items: true })))).toBe('\\begin{enumerate}\n\\item |\n\\end{enumerate}');
  });

  it('a line construct starts a line when the cursor is after text', () => {
    expect(cursorMark(run(make('text', 4), { template: '\\section{${1}}', line: true }))).toBe('text\n\\section{|}');
    expect(cursorMark(run(make('', 0), { template: '\\section{${1}}', line: true }))).toBe('\\section{|}');
  });
});

describe('hard wrap', () => {
  for (const mode of ['fill', 'sentence'] as const) {
    it(`leaves a multi-line construct exactly as inserted (${mode})`, () => {
      const ext = [...base(), wrapSettings.of({ mode, column: 20 }), hardWrap()];
      const long = 'a long line of words that is far wider than twenty columns';
      const s = run(make(long, [2, 6], ext), env('center'));
      expect(s.doc.toString()).toBe('a \n\\begin{center}\n  long\n\\end{center}\n line of words that is far wider than twenty columns');
      const t = run(make(long, long.length, ext), { template: '\\footnote{${1:a placeholder long enough to pass the column}}' });
      expect(t.doc.toString()).toBe(long + '\\footnote{a placeholder long enough to pass the column}');
      // the control: the same text typed is wrapped by the filter
      const typed = make(long, long.length, ext).update({ changes: { from: long.length, insert: ' x' }, selection: EditorSelection.cursor(long.length + 2), userEvent: 'input.type' }).state;
      expect(typed.doc.toString()).not.toBe(long + ' x');
    });
  }
});

describe('environments', () => {
  it('Close Environment ends the innermost open one at its \\begin’s indentation', () => {
    const doc = '\\begin{itemize}\n  \\begin{quote}\n    text\n  \\end{quote}\n  \\item x\n  ';
    const s = make(doc, doc.length);
    expect(openEnvironmentsAt(s, doc.length).map((e) => e.name)).toEqual(['itemize']);
    const spec = closeEnvironmentSpec(s)!;
    expect(cursorMark(s.update(spec).state)).toBe('\\begin{itemize}\n  \\begin{quote}\n    text\n  \\end{quote}\n  \\item x\n\\end{itemize}|');
    const after = make('\\begin{center}\n  x', 18);
    expect(cursorMark(after.update(closeEnvironmentSpec(after)!).state)).toBe('\\begin{center}\n  x\n\\end{center}|');
    expect(closeEnvironmentSpec(make('% \\begin{x}\ntext', 16))).toBeNull();
  });

  it('lists the environments a document uses, most used first', () => {
    expect(environmentsUsed('\\begin{a}\\begin{b}\\begin{b}\\begin{ c}')).toEqual(['b', 'a']);
  });
});

describe('packages', () => {
  it('finds what the preamble loads, and where a \\usepackage line goes', () => {
    const doc = '\\documentclass{article}\n\\usepackage[utf8]{inputenc}\n\\usepackage{amsmath, graphicx}\n% \\usepackage{natbib}\n\\begin{document}\n\\usepackage{late}\n';
    expect([...packagesLoaded(doc)].sort()).toEqual(['amsmath', 'graphicx', 'inputenc']);
    const c = usepackageChange(doc, 'booktabs')!;
    expect(doc.slice(0, c.from) + c.insert + doc.slice(c.from)).toContain('\\usepackage{amsmath, graphicx}\n\\usepackage{booktabs}\n% \\usepackage{natbib}');
    const bare = '\\documentclass{book}\n\\begin{document}';
    const d = usepackageChange(bare, 'url')!;
    expect(bare.slice(0, d.from) + d.insert + bare.slice(d.from)).toBe('\\documentclass{book}\n\\usepackage{url}\n\\begin{document}');
    expect(usepackageChange('just text', 'url')).toBeNull();
  });
});
