/**
 * The AI side bar's part of the editor (ai-place.ts; pane.ts `applyEdit`, `holdPlace`,
 * `heldPlace`), on the real pane. Node has no document, so the view is stood in for: it holds the
 * state and hands transactions to the pane as CodeMirror's does, which is where the pane does its
 * work. What the session is sent is checked as the gates check it (gates.test.ts): each change,
 * at the next version, applied to the bytes it has gives the bytes of the editor's text.
 */

import { redo, undo } from '@codemirror/commands';
import type { StateCommand } from '@codemirror/state';
import type { FilesChanged, View } from '@texforge/protocol';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { applyByteEdits } from '../src/adapter.ts';
import { AI_PLACES, AI_TINT_MS, aiTintedLines } from '../src/ai-place.ts';
import { ASSISTANT_EDIT_EVENT } from '../src/assistant-edit.ts';
import { encodeText, type TextFormat } from '../src/bytes.ts';
import { outsideEditSpec, outsideSuggestion } from '../src/outside-edit.ts';
import { TexEditorPane, type FileRead } from '../src/pane.ts';
import { beginOneStep, endOneStep } from '../src/snippets/one-step.ts';

vi.mock('@codemirror/view', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@codemirror/view')>();
  type State = import('@codemirror/state').EditorState;
  type Tr = import('@codemirror/state').Transaction;
  type Spec = import('@codemirror/state').TransactionSpec;
  function FakeView(config: { state: State; dispatchTransactions(trs: readonly Tr[], view: unknown): void }) {
    const part = () => ({ dataset: {}, setAttribute() {} });
    const view = {
      state: config.state,
      contentDOM: part(),
      dom: part(),
      scrollDOM: { getBoundingClientRect: () => ({ top: 0 }) },
      documentTop: 0,
      root: { activeElement: null },
      update(trs: readonly Tr[]) {
        view.state = trs.at(-1)?.state ?? view.state;
      },
      setState(state: State) {
        view.state = state;
      },
      dispatch(...specs: Array<Tr | Spec>) {
        const made = specs.length === 1 && 'startState' in specs[0]! ? [specs[0] as Tr] : [view.state.update(...(specs as Spec[]))];
        config.dispatchTransactions(made, view);
      },
      lineBlockAtHeight: () => ({ from: 0, top: 0 }),
      scrollSnapshot: () => actual.EditorView.scrollIntoView(0),
      focus() {},
      destroy() {},
    };
    return view;
  }
  // the facets and effects that are EditorView's own (theme, decorations, scrollIntoView …)
  Object.setPrototypeOf(FakeView, actual.EditorView);
  return { ...actual, EditorView: FakeView };
});

/** An element with as much of the DOM as the pane's header and tabs use. */
function element(): HTMLElement {
  const doc = { createElement: () => element(), activeElement: null, defaultView: null };
  return {
    ownerDocument: doc, className: '', textContent: '', title: '', hidden: false, value: '', tabIndex: 0, id: '', label: '', dataset: {},
    offsetLeft: 0, offsetWidth: 0, scrollLeft: 0, scrollWidth: 0, clientWidth: 0,
    append() {}, replaceChildren() {}, setAttribute() {}, removeAttribute() {}, addEventListener() {}, contains: () => false, focus() {}, remove() {},
    attachShadow: () => element(),
  } as unknown as HTMLElement;
}

const UTF8: TextFormat = { encoding: 'utf-8', bom: false, eol: '\n', mixedEol: false };
const read = (path: string, text: string): FileRead => ({ path, text, format: UTF8, stamp: { mtimeMs: 1, size: text.length }, roundTrips: true });

/** A pane as the window has it, and the session it sends to. */
class Window {
  readonly pane: TexEditorPane;
  /** The bytes the session has of each file, and their version. */
  readonly files = new Map<string, { bytes: Uint8Array; version: number }>();
  sent = 0;
  changed = 0;

  constructor(files: Record<string, string>, mounted = true) {
    this.pane = new TexEditorPane({ send: (m) => this.#receive(m), changed: () => this.changed++ });
    if (mounted) this.pane.mount(element());
    for (const [path, text] of Object.entries(files)) {
      this.files.set(path, { bytes: encodeText(text, UTF8), version: 0 });
      this.pane.open(read(path, text), mounted);
    }
  }

  #receive(m: FilesChanged | View): void {
    if (m.type !== 'files') return;
    for (const c of m.changes) {
      this.sent++;
      const had = this.files.get(c.file);
      if (c.deleted) this.files.delete(c.file);
      else if (c.text !== undefined) this.files.set(c.file, { bytes: c.text as Uint8Array, version: c.version });
      else {
        expect(c.version).toBe(had!.version + 1);
        this.files.set(c.file, { bytes: applyByteEdits(had!.bytes, c.edits!), version: c.version });
      }
    }
  }

  text(file = 'main.tex'): string | null {
    return this.pane.textOf(file);
  }

  /** The session has exactly the editor's text. */
  inStep(file = 'main.tex'): void {
    expect(new TextDecoder().decode(this.files.get(file)!.bytes)).toBe(this.text(file));
  }

  /** Replace `old` (which stands once) by `insert`, as the side bar does. */
  replace(old: string, insert: string, file = 'main.tex') {
    const from = this.text(file)!.indexOf(old);
    return this.#lines(this.pane.applyEdit(file, [{ from, to: from + old.length, insert, expect: old }]));
  }

  insertAt(at: number, insert: string, file = 'main.tex') {
    return this.#lines(this.pane.applyEdit(file, [{ from: at, to: at, insert, expect: '' }]));
  }

  /** Put `insert` at the held place, as insert_at_cursor does. */
  fill(insert: string, name = 'turn', file = 'main.tex') {
    const at = this.pane.heldPlace(name)!;
    return this.#lines(this.pane.applyEdit(file, [{ from: at.from, to: at.to, insert, expect: this.text(file)!.slice(at.from, at.to) }], name));
  }

  /** The lines an edit names, without the version of its text. */
  #lines(edit: { fromLine: number; toLine: number } | null): { fromLine: number; toLine: number } | null {
    return edit && { fromLine: edit.fromLine, toLine: edit.toLine };
  }

  select(anchor: number, head = anchor): void {
    this.pane.view!.dispatch({ selection: { anchor, head }, userEvent: 'select' });
  }

  /** The user types over [from, to) of the file on screen. */
  type(from: number, text: string, to = from): void {
    this.pane.view!.dispatch({ changes: { from, to, insert: text }, selection: { anchor: from + text.length }, userEvent: 'input.type' });
  }

  run(command: StateCommand): boolean {
    const view = this.pane.view!;
    return command({ state: view.state, dispatch: (tr) => view.dispatch(tr) });
  }

  /** The held place's text, with the file it is in. */
  held(name: string): [string, string] | null {
    const at = this.pane.heldPlace(name);
    return at && [at.file, this.text(at.file)!.slice(at.from, at.to)];
  }

  tinted(): number[] {
    return aiTintedLines(this.pane.view!.state);
  }
}

const TEXT = 'one\ntwo\nthree\n';
let windows: Window[] = [];
const open = (files: Record<string, string> = { 'main.tex': TEXT }, mounted = true): Window => {
  const w = new Window(files, mounted);
  windows.push(w);
  return w;
};

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  for (const w of windows) w.pane.dispose();
  windows = [];
  vi.useRealTimers();
});

describe('applyEdit', () => {
  it('changes the text, sends it to the session as any change, and one undo gives back the exact text', () => {
    const w = open();
    const before = w.changed;
    expect(w.replace('two', '2 and 2b')).toEqual({ fromLine: 2, toLine: 2 });
    expect(w.text()).toBe('one\n2 and 2b\nthree\n');
    expect(w.sent).toBe(1);
    w.inStep();
    expect(w.changed).toBeGreaterThan(before);
    expect(w.pane.buffers()[0]).toMatchObject({ file: 'main.tex', dirty: true, version: 1 });

    expect(w.run(undo)).toBe(true);
    expect(w.text()).toBe(TEXT);
    w.inStep();
    expect(w.pane.buffers()[0]!.dirty).toBe(false);
    expect(w.run(undo)).toBe(false);
    w.run(redo);
    expect(w.text()).toBe('one\n2 and 2b\nthree\n');
    w.inStep();
  });

  it('makes each edit an undo step of its own, however close and quick they are', () => {
    const w = open();
    w.insertAt(3, 'A');
    w.insertAt(4, 'B');
    expect(w.text()).toBe('oneAB\ntwo\nthree\n');
    w.run(undo);
    expect(w.text()).toBe('oneA\ntwo\nthree\n');
    w.run(undo);
    expect(w.text()).toBe(TEXT);
    w.inStep();
  });

  it('keeps what is typed between two edits, right beside them, a step of its own', () => {
    // (a blank line, so that the hard wrap has nothing to join when something is typed)
    const w = open({ 'main.tex': 'one\n\ntwo\n' });
    w.insertAt(3, ' AI1');
    w.type(7, 'x');
    w.insertAt(8, ' AI2');
    expect(w.text()).toBe('one AI1x AI2\n\ntwo\n');
    w.run(undo);
    expect(w.text()).toBe('one AI1x\n\ntwo\n');
    w.run(undo);
    expect(w.text()).toBe('one AI1\n\ntwo\n');
    w.run(undo);
    expect(w.text()).toBe('one\n\ntwo\n');
    w.inStep();
  });

  it('changes a tab that is not on screen, whose undo is there when it is shown', () => {
    const w = open({ 'main.tex': TEXT, 'other.tex': 'other\n' });
    expect(w.pane.active).toBe('other.tex');
    expect(w.replace('three', '3')).toEqual({ fromLine: 3, toLine: 3 });
    expect(w.pane.active).toBe('other.tex');
    expect(w.text()).toBe('one\ntwo\n3\n');
    w.inStep();
    expect(w.text('other.tex')).toBe('other\n');
    w.pane.show('main.tex');
    w.run(undo);
    expect(w.text()).toBe(TEXT);
    w.inStep();
  });

  it('needs no view: a tab opened without being shown is changed and sent', () => {
    const w = open({ 'main.tex': TEXT }, false);
    expect(w.replace('one', '1')).toEqual({ fromLine: 1, toLine: 1 });
    expect(w.text()).toBe('1\ntwo\nthree\n');
    w.inStep();
  });

  it('names the lines and the version of the text they are lines of, so that Show goes to them after typing above', () => {
    const w = open({ 'main.tex': 'one\ntwo\nthree\nfour\nfive\nsix\n' });
    const edit = w.pane.applyEdit('main.tex', [{ from: w.text()!.indexOf('five'), to: w.text()!.indexOf('five') + 4, insert: '5', expect: 'five' }])!;
    expect(edit).toMatchObject({ fromLine: 5, toLine: 5 });
    w.type(0, 'new\nlines\n');
    w.pane.reveal('main.tex', edit.fromLine, 1, edit.version);
    const state = w.pane.view!.state;
    expect(state.doc.lineAt(state.selection.main.head).text).toBe('5');
  });

  it('keeps the place of each edit for Show, which still finds it when its version is forgotten', () => {
    // (paragraphs of their own: hard wrap refills the one that is typed in)
    const w = open({ 'main.tex': 'one\n\ntwo\n\nthree\n\nfour\n\nfive\n\nsix\n' });
    const edit = w.pane.applyEdit('main.tex', [{ from: w.text()!.indexOf('five'), to: w.text()!.indexOf('five') + 4, insert: '5', expect: 'five' }])!;
    // 600 keys above it, each a version of the text (the log keeps 512), some of them Return
    for (let i = 0; i < 600; i++) w.type(0, i % 100 === 0 ? '\n' : 'a');
    w.pane.reveal('main.tex', edit.fromLine, 1, edit.version);
    const state = w.pane.view!.state;
    expect(state.doc.lineAt(state.selection.main.head).text).toBe('5');
    expect(state.selection.main.head).toBe(state.doc.lineAt(state.selection.main.head).from);
  });

  it('takes the newer of two edits of the same version and line, as a rename begins the versions anew', () => {
    const w = open({ 'main.tex': 'one\n\ntwo\n\nthree\n\nfour\n\nfive\n\nsix\n' });
    w.type(0, 'a');
    const five = w.text()!.indexOf('five');
    const older = w.pane.applyEdit('main.tex', [{ from: five, to: five + 4, insert: '5', expect: 'five' }])!;
    w.pane.rename('main.tex', 'other.tex');
    // put in front of the older one, which moves two lines down
    const newer = w.pane.applyEdit('other.tex', [{ from: five, to: five, insert: 'new\n\n', expect: '' }])!;
    expect([newer.version, newer.fromLine]).toEqual([older.version, older.fromLine]);
    // (the version forgotten, so that the kept place counts)
    for (let i = 0; i < 600; i++) w.type(w.text('other.tex')!.length, 'a');
    w.pane.reveal('other.tex', newer.fromLine, 1, newer.version);
    const state = w.pane.view!.state;
    expect(state.doc.lineAt(state.selection.main.head).text).toBe('new');
  });

  it('keeps the places of the last 100 edits of a file only', () => {
    const w = open({ 'main.tex': 'x\n'.repeat(3) });
    const edits = Array.from({ length: 101 }, (_, i) => w.pane.applyEdit('main.tex', [{ from: w.text()!.length, to: w.text()!.length, insert: `${i}\n`, expect: '' }])!);
    for (let i = 0; i < 600; i++) w.type(0, '\n');
    const lineOf = (n: number): string => {
      w.pane.reveal('main.tex', edits[n]!.fromLine, 1, edits[n]!.version);
      const state = w.pane.view!.state;
      return state.doc.lineAt(state.selection.main.head).text;
    };
    expect(lineOf(1)).toBe('1');
    expect(lineOf(100)).toBe('100');
    // the oldest is gone: its line number as it was, which is an empty line now
    expect(lineOf(0)).toBe('');
  });

  it('answers null, and changes and sends nothing, for a text that no longer fits', () => {
    const w = open();
    w.type(0, 'typed ');
    const sent = w.sent;
    const now = w.text();
    // what stood at 4..7 when the model looked has moved on
    expect(w.pane.applyEdit('main.tex', [{ from: 4, to: 7, insert: '2', expect: 'two' }])).toBeNull();
    expect(w.pane.applyEdit('main.tex', [{ from: -1, to: 2, insert: 'x', expect: 'ty' }])).toBeNull();
    expect(w.pane.applyEdit('main.tex', [{ from: 3, to: 2, insert: 'x', expect: '' }])).toBeNull();
    expect(w.pane.applyEdit('main.tex', [{ from: 0, to: 999, insert: 'x', expect: now! }])).toBeNull();
    expect(w.pane.applyEdit('nowhere.tex', [{ from: 0, to: 0, insert: 'x', expect: '' }])).toBeNull();
    expect(w.pane.applyEdit('main.tex', [])).toBeNull();
    expect(w.text()).toBe(now);
    expect(w.sent).toBe(sent);
    expect(w.tinted()).toEqual([]);
  });

  it('is not typing: the hard wrap refills nothing', () => {
    const long = 'a word that goes on and on well past the column of the wrap';
    const w = open({ 'main.tex': 'short\n', 'twin.tex': 'short\n' });
    w.pane.setProjectWrap({ mode: 'fill', column: 20 });
    // (typed, the same words are wrapped)
    w.type(5, ` ${long}`);
    expect(w.text('twin.tex')!.split('\n').length).toBeGreaterThan(3);
    w.pane.show('main.tex');
    w.insertAt(5, ` ${long}`);
    expect(w.text()).toBe(`short ${long}\n`);
    w.inStep();
  });

  it('gives back the lines the new text takes, with line ends as the editor has them', () => {
    const w = open({ 'main.tex': 'a\nb\nc\n' });
    expect(w.replace('b', 'x\ny\nz')).toEqual({ fromLine: 2, toLine: 4 });
    expect(w.replace('y\n', '')).toEqual({ fromLine: 3, toLine: 3 });
    // a new text that ends with a line break does not take the line after it
    expect(w.replace('x\n', 'p\nq\n')).toEqual({ fromLine: 2, toLine: 3 });
    expect(w.replace('q', 'r\r\ns\rt')).toEqual({ fromLine: 3, toLine: 5 });
    expect(w.text()).toBe('a\np\nr\ns\nt\nz\nc\n');
    w.inStep();
  });

  it('fills an empty file', () => {
    const w = open({ 'main.tex': '' });
    expect(w.insertAt(0, 'first\n')).toEqual({ fromLine: 1, toLine: 1 });
    expect(w.text()).toBe('first\n');
    w.inStep();
  });
});

describe('while the editor is busy', () => {
  it('changes nothing while a group of steps is open (a macro’s, a script’s): it would join that undo step', () => {
    const w = open({ 'main.tex': TEXT, 'other.tex': 'other\n' });
    w.pane.show('main.tex');
    expect(w.pane.busyWith('main.tex')).toBeNull();
    beginOneStep(w.pane.view!);
    expect(w.pane.busyWith('main.tex')).toBe('command');
    expect(w.pane.busyWith('other.tex')).toBeNull();
    expect(w.replace('two', '2')).toBeNull();
    // also while another tab is on screen
    w.pane.show('other.tex');
    expect(w.pane.busyWith('main.tex')).toBe('command');
    expect(w.replace('two', '2')).toBeNull();
    expect(w.sent).toBe(0);
    w.pane.show('main.tex');
    endOneStep(w.pane.view!);
    expect(w.pane.busyWith('main.tex')).toBeNull();
    expect(w.replace('two', '2')).toEqual({ fromLine: 2, toLine: 2 });
  });

  it('says that an input method is composing in the file on screen', () => {
    const w = open({ 'main.tex': TEXT, 'other.tex': 'other\n' });
    w.pane.show('main.tex');
    Object.assign(w.pane.view!, { compositionStarted: true });
    expect(w.pane.busyWith('main.tex')).toBe('composing');
    expect(w.pane.busyWith('other.tex')).toBeNull();
    Object.assign(w.pane.view!, { compositionStarted: false });
    expect(w.pane.busyWith('main.tex')).toBeNull();
  });
});

describe('undo and redo passed on to the editor', () => {
  it('act on the file on screen, as the keys in the editor do', () => {
    const w = open({ 'main.tex': TEXT, 'other.tex': 'other\n' });
    w.pane.show('main.tex');
    w.replace('two', '2');
    expect(w.pane.undoOrRedo('undo')).toBe(true);
    expect(w.text()).toBe(TEXT);
    w.inStep();
    expect(w.pane.undoOrRedo('undo')).toBe(false);
    expect(w.pane.undoOrRedo('redo')).toBe(true);
    expect(w.text()).toBe('one\n2\nthree\n');
    w.inStep();
    w.pane.show('other.tex');
    expect(w.pane.undoOrRedo('undo')).toBe(false);
    expect(w.text()).toBe('one\n2\nthree\n');
    // no view, no file on screen
    expect(open({ 'main.tex': TEXT }, false).pane.undoOrRedo('undo')).toBe(false);
  });
});

describe('beside an assistant connected to the window (assistant-edit.ts, applyOutside)', () => {
  it('keeps one undo step for each edit, its own and the side bar’s, and the hard wrap refills neither', () => {
    const long = 'a word that goes on and on well past the column of the wrap';
    const w = open({ 'main.tex': 'one\n\ntwo\n' });
    w.pane.setProjectWrap({ mode: 'fill', column: 20 });
    w.replace('one', long); // the side bar's
    const at = w.text()!.indexOf('two');
    const out = outsideEditSpec(w.pane.view!.state, [{ from: at, to: at + 3, insert: long, expect: 'two' }], ASSISTANT_EDIT_EVENT);
    expect(out.ok && w.pane.applyOutside('main.tex', out.spec)).toBe(true);
    expect(w.text()).toBe(`${long}\n\n${long}\n`);
    w.inStep();
    w.run(undo);
    expect(w.text()).toBe(`${long}\n\ntwo\n`);
    w.run(undo);
    expect(w.text()).toBe('one\n\ntwo\n');
    w.inStep();
  });
});

describe('held places', () => {
  it('are the selection of the file on screen, and null with none', () => {
    const w = open();
    w.select(7, 4);
    expect(w.pane.holdPlace('a')).toEqual({ file: 'main.tex', from: 4, to: 7 });
    expect(w.held('a')).toEqual(['main.tex', 'two']);
    expect(w.pane.heldPlace('never held')).toBeNull();

    // no file, a file of the TeX installation on screen, no view
    expect(open({}).pane.holdPlace('b')).toBeNull();
    w.pane.openReadOnly({ key: '/texmf/article.cls', name: 'article.cls', shown: 'article.cls', text: 'x' });
    expect(w.pane.holdPlace('c')).toBeNull();
    expect(w.held('a')).toEqual(['main.tex', 'two']);
    expect(open({ 'main.tex': TEXT }, false).pane.holdPlace('d')).toBeNull();
  });

  it('hold, with `end`, the cursor at the end of the selection, where insert_at_cursor puts its text', () => {
    const w = open();
    w.select(7, 4);
    expect(w.pane.holdPlace('a', true)).toEqual({ file: 'main.tex', from: 7, to: 7 });
    w.select(9);
    expect(w.pane.holdPlace('b', true)).toEqual({ file: 'main.tex', from: 9, to: 9 });
    w.type(0, 'zero ');
    expect(w.pane.heldPlace('a')).toEqual({ file: 'main.tex', from: 12, to: 12, selected: '' });
  });

  it('move with what is typed before them, behind them and over them', () => {
    const w = open();
    // (the typed text stays as typed: the refill has a test of its own below)
    w.pane.setWrapMode('soft');
    w.select(4, 7);
    w.pane.holdPlace('two');
    w.select(8);
    w.pane.holdPlace('cursor');

    w.type(0, 'zero\n');
    expect(w.held('two')).toEqual(['main.tex', 'two']);
    expect(w.pane.heldPlace('cursor')).toEqual({ file: 'main.tex', from: 13, to: 13, selected: '' });
    // at the ends of the selection: not taken into it
    w.type(9, '<');
    w.type(13, '>');
    expect(w.held('two')).toEqual(['main.tex', 'two']);
    // behind both
    w.type(w.text()!.length, 'four\n');
    expect(w.held('two')).toEqual(['main.tex', 'two']);
    // the user goes on typing at the held cursor: it stays where it was
    const at = w.pane.heldPlace('cursor')!.from;
    w.type(at, 'more ');
    expect(w.pane.heldPlace('cursor')).toEqual({ file: 'main.tex', from: at, to: at, selected: '' });
    // over the selection: the place takes what stands there now
    const two = w.pane.heldPlace('two')!;
    w.type(two.from, 'TWO!', two.to);
    expect(w.held('two')).toEqual(['main.tex', 'TWO!']);
    // into its middle: the place grows, and keeps the text that was selected
    w.type(two.from + 2, 'o ');
    expect(w.held('two')).toEqual(['main.tex', 'TWo O!']);
    expect(w.pane.heldPlace('two')!.selected).toBe('two');
    // over more than the selection: an empty place behind it, not one that would replace it all
    w.type(0, 'all new ', w.text()!.indexOf('!') + 3);
    // (the place a deletion left behind: it held a selection, which is gone)
    expect(w.pane.heldPlace('two')).toEqual({ file: 'main.tex', from: 8, to: 8, selected: 'two', changedBy: 'user' });
    expect(w.pane.heldPlace('cursor')!.from).toBeGreaterThanOrEqual(8);
    w.inStep();
  });

  it('keep to their text while the hard wrap refills the paragraph', () => {
    const w = open({ 'main.tex': 'alpha beta gamma\ndelta epsilon\n' });
    w.pane.setProjectWrap({ mode: 'fill', column: 20 });
    w.select(11, 16);
    w.pane.holdPlace('turn');
    w.type(5, ' and then some more words');
    // (refilled: no line is longer than the column, and the word has moved down)
    expect(Math.max(...w.text()!.split('\n').map((l) => l.length))).toBeLessThanOrEqual(20);
    expect(w.held('turn')).toEqual(['main.tex', 'gamma']);
    w.inStep();
  });

  it('take what the hard wrap makes of a selection for the selected text now', () => {
    const w = open({ 'main.tex': 'alpha beta gamma delta\n' });
    w.pane.setProjectWrap({ mode: 'fill', column: 20 });
    w.select(11, 22);
    w.pane.holdPlace('turn');
    w.type(5, ' and');
    expect(w.held('turn')).toEqual(['main.tex', 'gamma\ndelta']);
    expect(w.pane.heldPlace('turn')!.selected).toBe('gamma\ndelta');
    expect(w.pane.heldPlace('turn')!.changedBy).toBeUndefined();
    // nor is it the user's when the side bar then changes a word of it
    w.replace('delta', 'Delta');
    expect(w.pane.heldPlace('turn')!.selected).toBe('gamma\nDelta');
  });

  it('keep the user’s white space in a selection the user’s, whatever changes it afterwards', () => {
    const w = open({ 'main.tex': '\\begin{verbatim}\nif x:\ny = 1\n\\end{verbatim}\n\nalpha beta gamma delta\n' });
    const at = w.text()!.indexOf('if x:');
    w.select(at, at + 'if x:\ny = 1'.length);
    w.pane.holdPlace('code');
    // the user indents a line of it: white space, and theirs
    w.type(w.text()!.indexOf('y = 1'), '    ');
    expect(w.pane.heldPlace('code')).toMatchObject({ selected: 'if x:\ny = 1', changedBy: 'user' });
    // an edit of the side bar's inside it does not make it the text the user selected
    w.replace('y = 1', 'y = 2');
    expect(w.pane.heldPlace('code')!.selected).toBe('if x:\ny = 1');
    // nor does the hard wrap, where the user's own words are in it
    const prose = w.text()!.indexOf('gamma');
    w.select(prose, prose + 'gamma delta'.length);
    w.pane.holdPlace('prose');
    w.type(prose + 2, 'X');
    w.pane.setProjectWrap({ mode: 'fill', column: 20 });
    w.type(w.text()!.indexOf(' beta'), 's');
    expect(w.held('prose')![1]).toBe('gaXmma\ndelta');
    expect(w.pane.heldPlace('prose')!.selected).toBe('gamma delta');
  });

  it('after a filling stand behind the new text, so that a second one follows the first', () => {
    const w = open();
    w.select(3);
    w.pane.holdPlace('turn');
    w.fill(' first');
    w.fill(' second');
    expect(w.text()).toBe('one first second\ntwo\nthree\n');
    // (with the range of what was put there)
    expect(w.pane.heldPlace('turn')).toEqual({ file: 'main.tex', from: 16, to: 16, selected: '', filled: { from: 3, to: 16 } });
  });

  it('stay in front of what another edit puts in at them, unless that is marked as going behind', () => {
    const w = open();
    w.select(3);
    w.pane.holdPlace('turn');
    w.insertAt(3, ' and more');
    expect(w.pane.heldPlace('turn')).toEqual({ file: 'main.tex', from: 3, to: 3, selected: '' });
    w.pane.applyEdit('main.tex', [{ from: 3, to: 3, insert: ' x', expect: '', ahead: true }]);
    expect(w.pane.heldPlace('turn')).toEqual({ file: 'main.tex', from: 5, to: 5, selected: '' });
  });

  it('are filled one at a time: another held at the same cursor stays where it was', () => {
    const w = open();
    w.select(3);
    w.pane.holdPlace('first');
    w.pane.holdPlace('turn');
    w.fill(' new');
    expect(w.pane.heldPlace('turn')!.from).toBe(7);
    expect(w.pane.heldPlace('first')).toEqual({ file: 'main.tex', from: 3, to: 3, selected: '' });
  });

  it('that were a selection take what replaces exactly them, and are empty behind it once filled', () => {
    const w = open();
    w.select(4, 7);
    w.pane.holdPlace('turn');
    w.replace('two', 'deux');
    expect(w.pane.heldPlace('turn')).toEqual({ file: 'main.tex', from: 4, to: 8, selected: 'deux' });
    w.fill('2');
    expect(w.pane.heldPlace('turn')).toEqual({ file: 'main.tex', from: 5, to: 5, selected: '', filled: { from: 4, to: 5 } });
    w.fill(' and more');
    expect(w.text()).toBe('one\n2 and more\nthree\n');
    // one undo step each, and the place follows
    w.run(undo);
    expect(w.text()).toBe('one\n2\nthree\n');
    expect(w.pane.heldPlace('turn')).toMatchObject({ from: 5, to: 5, filled: { from: 4, to: 5 } });
  });

  it('that were a selection are a cursor there once an edit has deleted exactly them', () => {
    const w = open();
    w.select(4, 7);
    w.pane.holdPlace('turn');
    w.replace('two', '');
    expect(w.pane.heldPlace('turn')).toEqual({ file: 'main.tex', from: 4, to: 4, selected: '' });
  });

  it('mark a cursor the user’s when a change not the side bar’s takes away the words around it', () => {
    const w = open({ 'main.tex': 'We like the club a lot.\n' });
    w.pane.setWrapMode('soft');
    w.select(11);
    w.pane.holdPlace('turn');
    // at an end of what is typed over, the cursor is not in it
    w.type(3, 'love', 7);
    w.type(11, ' so');
    expect(w.pane.heldPlace('turn')).toEqual({ file: 'main.tex', from: 11, to: 11, selected: '' });
    // a sentence pasted over the words it stood in
    w.type(8, 'that group', 18);
    expect(w.pane.heldPlace('turn')).toEqual({ file: 'main.tex', from: 8, to: 8, selected: '', changedBy: 'user' });
    // a file changed on disk in two places, which is one change from the first to the last
    const d = open();
    d.select(7);
    d.pane.holdPlace('turn');
    d.pane.reload(read('main.tex', 'ONE\ntwo\nTHREE\n'));
    expect(d.pane.heldPlace('turn')!.changedBy).toBe('user');
  });

  it('do not mark one that only the hard wrap’s new line breaks take in', () => {
    const w = open({ 'main.tex': 'alpha beta  gamma delta epsilon zeta\n' });
    w.pane.setProjectWrap({ mode: 'fill', column: 20 });
    // between two blanks, which the refill makes one line break of
    w.select(11);
    w.pane.holdPlace('turn');
    w.type(0, 'And then ');
    expect(w.text()).toBe('And then alpha beta\ngamma delta epsilon\nzeta\n');
    expect(w.pane.heldPlace('turn')!.changedBy).toBeUndefined();
  });

  it('keep what filled them: an undo that changes it marks them, and a redo leaves the mark', () => {
    const w = open();
    w.select(3);
    w.pane.holdPlace('turn');
    w.fill(' new');
    // typed behind it and taken back: not its text
    w.type(7, '!');
    w.run(undo);
    expect(w.pane.heldPlace('turn')!.changedBy).toBeUndefined();
    w.run(undo);
    expect(w.text()).toBe(TEXT);
    expect(w.pane.heldPlace('turn')!.changedBy).toBe('user');
    w.run(redo);
    expect(w.text()).toBe('one new\ntwo\nthree\n');
    expect(w.pane.heldPlace('turn')!.changedBy).toBe('user');
  });

  it('are not marked by an undo that only takes the hard wrap’s breaks out of what filled them', () => {
    const w = open({ 'main.tex': 'alpha.\n' });
    w.pane.setProjectWrap({ mode: 'fill', column: 20 });
    w.select(6);
    w.pane.holdPlace('turn');
    w.fill(' beta gamma del');
    w.type(0, 'And ');
    expect(w.text()).toBe('And alpha. beta\ngamma del\n');
    w.run(undo);
    expect(w.text()).toBe('alpha. beta gamma del\n');
    expect(w.pane.heldPlace('turn')!.changedBy).toBeUndefined();
  });

  it('keep to their text through an edit of the side bar elsewhere, or inside them', () => {
    const w = open();
    w.select(4, 13);
    w.pane.holdPlace('turn');
    w.replace('one', 'first of all');
    expect(w.held('turn')).toEqual(['main.tex', 'two\nthree']);
    w.replace('two', '2');
    expect(w.held('turn')).toEqual(['main.tex', '2\nthree']);
  });

  it('are carried along while another file is on screen, and kept by a renamed one', () => {
    const w = open({ 'main.tex': TEXT, 'other.tex': 'other\n' });
    w.pane.show('main.tex');
    w.select(4, 7);
    w.pane.holdPlace('turn');
    w.pane.show('other.tex');
    w.insertAt(0, 'before\n');
    w.type(0, 'typed in the other file ');
    expect(w.held('turn')).toEqual(['main.tex', 'two']);
    expect(w.pane.rename('main.tex', 'chapters/one.tex')).toBe(true);
    expect(w.held('turn')).toEqual(['chapters/one.tex', 'two']);
    w.replace('two', '2', 'chapters/one.tex');
    expect(w.text('chapters/one.tex')).toBe('before\none\n2\nthree\n');
    w.inStep('chapters/one.tex');
  });

  it('follow a file that changed on disk', () => {
    const w = open();
    w.select(8, 13);
    w.pane.holdPlace('turn');
    w.pane.reload(read('main.tex', 'zero\none\ntwo\nthree\n'));
    expect(w.held('turn')).toEqual(['main.tex', 'three']);
  });

  it('of a selection keep the text that was selected: typed into or deleted, the place no longer holds it', () => {
    /** `teh club` selected and held, then what the user does: [what the place holds now, what was selected]. */
    const after = (does: (w: Window) => void): [string, string] => {
      const w = open({ 'main.tex': 'We like teh club a lot.\n' });
      w.pane.setWrapMode('soft');
      w.select(8, 16);
      w.pane.holdPlace('turn');
      does(w);
      const at = w.pane.heldPlace('turn')!;
      return [w.text()!.slice(at.from, at.to), at.selected];
    };
    expect(after(() => undefined)).toEqual(['teh club', 'teh club']);
    // over all of it, key by key: the first one replaces the selection
    expect(after((w) => {
      w.type(8, 'o', 16);
      w.type(9, 'ur group');
    })).toEqual(['o', 'teh club']);
    expect(after((w) => w.type(11, 'x'))).toEqual(['tehx club', 'teh club']);
    expect(after((w) => {
      w.type(8, 'really ');
      w.type(23, ' here');
    })).toEqual(['teh club', 'teh club']);
    expect(after((w) => w.type(8, '', 16))).toEqual(['', 'teh club']);
  });

  it('of a selection keep it as the user’s through an edit of the side bar inside it, and only there', () => {
    const w = open({ 'main.tex': 'We like teh club a lot.\n' });
    w.select(8, 16);
    w.pane.holdPlace('turn');
    w.replace('teh', 'the');
    expect(w.pane.heldPlace('turn')).toEqual({ file: 'main.tex', from: 8, to: 16, selected: 'the club' });
    // across an end of the selection: what is left of it is not what was selected
    w.replace('club a lot', 'group');
    const at = w.pane.heldPlace('turn')!;
    expect(at.selected).toBe('the club');
    expect(w.text()!.slice(at.from, at.to)).not.toBe(at.selected);
    // and one typed into stays typed into, whatever the side bar then does there
    const u = open({ 'main.tex': 'We like teh club a lot.\n' });
    u.pane.setWrapMode('soft');
    u.select(8, 16);
    u.pane.holdPlace('turn');
    u.type(11, 'x');
    u.replace('club', 'group');
    expect(u.pane.heldPlace('turn')!.selected).toBe('teh club');
  });

  it('say who changed the selected text: the side bar’s own edit, the user, or both (then the user)', () => {
    /** `teh club` selected and held, then what is done: what the place holds now, and who changed it. */
    const held = (does: (w: Window) => void): [string, string | undefined] => {
      const w = open({ 'main.tex': 'We like teh club a lot.\n' });
      w.pane.setWrapMode('soft');
      w.select(8, 16);
      w.pane.holdPlace('turn');
      does(w);
      const at = w.pane.heldPlace('turn')!;
      return [w.text()!.slice(at.from, at.to), at.changedBy];
    };
    // the side bar's edit across an end of the selection, or over all of it and more: what it
    // became stays the place
    expect(held((w) => w.replace('club a lot', 'group'))).toEqual(['teh group', 'own']);
    expect(held((w) => w.replace('like teh', 'love the'))).toEqual(['love the club', 'own']);
    expect(held((w) => w.replace('We like teh club a lot', 'Nothing'))).toEqual(['Nothing', 'own']);
    // the user's typing, and both in either order: the user's words are the ones to keep
    expect(held((w) => w.type(11, 'x'))[1]).toBe('user');
    expect(held((w) => (w.replace('club a lot', 'group'), w.type(9, 'x')))).toEqual(['txeh group', 'user']);
    expect(held((w) => (w.type(11, 'x'), w.replace('club a lot', 'group')))).toEqual(['tehx group', 'user']);
    // nobody: an edit inside it, which stays the user's, and changes elsewhere
    expect(held((w) => w.replace('teh', 'the'))).toEqual(['the club', undefined]);
    expect(held((w) => (w.replace('We', 'They'), w.type(0, 'And ')))).toEqual(['teh club', undefined]);
  });

  it('are gone with a closed file, also when it is opened again', () => {
    const w = open({ 'main.tex': TEXT, 'other.tex': 'other\n' });
    w.pane.show('main.tex');
    w.pane.holdPlace('turn');
    w.pane.close('main.tex');
    expect(w.pane.heldPlace('turn')).toBeNull();
    w.pane.open(read('main.tex', TEXT));
    expect(w.pane.heldPlace('turn')).toBeNull();
  });

  it('are the eight newest, one to a name', () => {
    const w = open({ 'main.tex': TEXT, 'other.tex': 'other\n' });
    for (let i = 0; i < AI_PLACES; i++) w.pane.holdPlace(`p${i}`);
    expect(w.pane.heldPlace('p0')).not.toBeNull();
    // the same name again, in another file: it moves, and pushes none out
    w.pane.show('main.tex');
    w.select(4, 7);
    w.pane.holdPlace('p3');
    expect(w.held('p3')).toEqual(['main.tex', 'two']);
    expect(w.pane.heldPlace('p0')).not.toBeNull();
    w.pane.holdPlace('new');
    expect(w.pane.heldPlace('p0')).toBeNull();
    for (const name of ['p1', 'p2', 'p3', 'p4', 'p5', 'p6', 'p7', 'new']) expect(w.pane.heldPlace(name), name).not.toBeNull();
    w.pane.holdPlace('newer');
    expect(w.pane.heldPlace('p1')).toBeNull();
    expect(w.pane.heldPlace('p3')).not.toBeNull();
    expect(w.pane.view!.state.doc.toString()).toBe(TEXT);
  });
});

describe('a suggestion', () => {
  it('shows its file, unless it is made quietly', () => {
    const w = open({ 'main.tex': TEXT, 'b.tex': 'x\n' });
    w.pane.show('b.tex');
    const suggestion = { id: 1, changes: [{ from: 0, to: 3, insert: '1' }] };
    expect(w.pane.suggest('main.tex', suggestion, true)).toBe(true);
    expect(w.pane.active).toBe('b.tex');
    expect(w.pane.outsideState('main.tex')!.state.field(outsideSuggestion)).toEqual(suggestion);
    expect(w.pane.suggest('main.tex', suggestion)).toBe(true);
    expect(w.pane.active).toBe('main.tex');
  });
});

describe('the tint', () => {
  it('marks the lines an edit changed, and goes after four seconds', () => {
    const w = open({ 'main.tex': 'a\nb\nc\nd\n' });
    w.replace('b\nc', 'B\nC\nC2');
    expect(w.tinted()).toEqual([2, 3, 4]);
    vi.advanceTimersByTime(AI_TINT_MS - 1);
    expect(w.tinted()).toEqual([2, 3, 4]);
    const sent = w.sent;
    vi.advanceTimersByTime(1);
    expect(w.tinted()).toEqual([]);
    expect(w.sent).toBe(sent);
    expect(AI_TINT_MS).toBe(4000);
    // taking it away is no undo step: the next undo is the edit's
    w.run(undo);
    expect(w.text()).toBe('a\nb\nc\nd\n');
  });

  it('moves with the text, and each edit\'s goes in its own time', () => {
    const w = open({ 'main.tex': 'a\nb\nc\n' });
    w.replace('b', 'B');
    vi.advanceTimersByTime(3000);
    w.replace('c', 'C');
    expect(w.tinted()).toEqual([2, 3]);
    w.type(0, 'new\n');
    expect(w.tinted()).toEqual([3, 4]);
    vi.advanceTimersByTime(1000);
    expect(w.tinted()).toEqual([4]);
    vi.advanceTimersByTime(3000);
    expect(w.tinted()).toEqual([]);
  });

  it('is on a tab that is not on screen too, and leaves a renamed one', () => {
    const w = open({ 'main.tex': TEXT, 'other.tex': 'other\n' });
    w.replace('two', '2');
    expect(w.tinted()).toEqual([]);
    w.pane.show('main.tex');
    expect(w.tinted()).toEqual([2]);
    w.pane.show('other.tex');
    w.pane.rename('main.tex', 'renamed.tex');
    vi.advanceTimersByTime(AI_TINT_MS);
    w.pane.show('renamed.tex');
    expect(w.tinted()).toEqual([]);
  });

  it('is nothing to take away from a closed file', () => {
    const w = open();
    w.replace('two', '2');
    w.pane.close('main.tex');
    w.pane.open(read('main.tex', TEXT));
    expect(w.tinted()).toEqual([]);
    expect(() => vi.advanceTimersByTime(AI_TINT_MS)).not.toThrow();
  });
});
