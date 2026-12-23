/**
 * An edit of the AI side bar's split into its changes (renderer/ai/changes.ts), and through the
 * tools (renderer/ai/tools.ts) on the real editor pane: the cursor, the selection and the held
 * place in words the edit leaves stay with them. As in the editor's ai-edit.test.ts, Node has no
 * document, so the view is stood in for.
 */

import { undo } from '@codemirror/commands';
import type { FilesChanged, View } from '@texforge/protocol';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { applyByteEdits } from '../../editor/src/adapter.ts';
import { aiTintedLines } from '../../editor/src/ai-place.ts';
import { encodeText, type TextFormat } from '../../editor/src/bytes.ts';
import { TexEditorPane } from '../../editor/src/pane.ts';
import { changesOf, type Change } from '../src/renderer/ai/changes.ts';
import { runTool, type ToolHost } from '../src/renderer/ai/tools.ts';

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
  Object.setPrototypeOf(FakeView, actual.EditorView);
  return { ...actual, EditorView: FakeView };
});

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

let panes: TexEditorPane[] = [];
afterEach(() => {
  for (const pane of panes) pane.dispose();
  panes = [];
});

/** main.tex open in a pane, the session's bytes of it, and the tools' host on them. */
function open(text: string) {
  let bytes: Uint8Array = encodeText(text, UTF8);
  const pane = new TexEditorPane({
    send: (m: FilesChanged | View) => {
      if (m.type !== 'files') return;
      for (const c of m.changes) bytes = c.text !== undefined ? (c.text as Uint8Array) : applyByteEdits(bytes, c.edits!);
    },
    changed: () => undefined,
  });
  panes.push(pane);
  pane.mount(element());
  pane.open({ path: 'main.tex', text, format: UTF8, stamp: { mtimeMs: 1, size: text.length }, roundTrips: true }, true);
  const host: ToolHost = {
    files: () => [{ path: 'main.tex', size: text.length, kind: 'tex' }],
    text: async (file) => pane.textOf(file),
    openQuietly: async () => true,
    editor: { applyEdit: (file, changes) => pane.applyEdit(file, changes), heldPlace: (name) => pane.heldPlace(name), busyWith: (file) => pane.busyWith(file) },
    diagnostics: () => [],
  };
  const view = () => pane.view!;
  const at = (words: string): number => pane.textOf('main.tex')!.indexOf(words);
  return {
    pane,
    host,
    at,
    text: () => pane.textOf('main.tex')!,
    session: () => new TextDecoder().decode(bytes),
    /** What the user's cursor or selection holds, and what stands around it. */
    selection: (): [string, string, string] => {
      const { from, to } = view().state.selection.main;
      const all = pane.textOf('main.tex')!;
      return [all.slice(Math.max(0, from - 6), from), all.slice(from, to), all.slice(to, to + 6)];
    },
    select: (anchor: number, head = anchor) => view().dispatch({ selection: { anchor, head }, userEvent: 'select' }),
    type: (words: string) => view().dispatch(view().state.replaceSelection(words), { userEvent: 'input.type' }),
    tinted: () => aiTintedLines(view().state),
    undo: () => undo({ state: view().state, dispatch: (tr) => view().dispatch(tr) }),
    edit: (old_text: string, new_text: string) => runTool(host, { id: '1', name: 'edit_file', args: { path: 'main.tex', old_text, new_text } }, 'turn'),
    insert: (words: string) => runTool(host, { id: '2', name: 'insert_at_cursor', args: { text: words } }, 'turn'),
  };
}

/** `changes` made to `old`, from the highest down so that their places hold. */
const applied = (old: string, changes: readonly Change[]): string => [...changes].reverse().reduce((text, c) => text.slice(0, c.from) + c.insert + text.slice(c.to), old);
/** The changes as [what stood there, what stands there now], each checked against the text. */
function split(old: string, now: string): Array<[string, string]> {
  const changes = changesOf(0, old, now);
  let end = 0;
  for (const c of changes) {
    expect(c.from).toBeGreaterThanOrEqual(end);
    expect(old.slice(c.from, c.to)).toBe(c.expect);
    end = c.to;
  }
  expect(applied(old, changes)).toBe(now);
  return changes.map((c) => [c.expect, c.insert]);
}

// ---------------------------------------------------------------- the split

describe('an edit’s changes', () => {
  const OLD = 'We recruted 120 students. They answered twice. The resuls were stable.';
  const NEW = 'We recruited 120 students. They answered twice. The results were stable.';

  it('are apart where the words between stay, each no more than what differs', () => {
    expect(split(OLD, NEW)).toEqual([['', 'i'], ['', 't']]);
    expect(changesOf(100, OLD, NEW).map((c) => c.from)).toEqual([100 + 'We recru'.length, 100 + 'We recruted 120 students. They answered twice. The resul'.length]);
  });

  it('are one where only white space stands between two', () => {
    expect(split('The quick brown fox sat.', 'The slow red fox sat.')).toEqual([['quick brown', 'slow red']]);
    expect(split('a\nb c', 'x\ny c')).toEqual([['a\nb', 'x\ny']]);
  });

  it('keep Korean syllables, LaTeX commands and marks of two code units whole', () => {
    expect(split('결과는 안정적이였다. 학생들은 만족했다.', '결과는 안정적이었다. 학생들은 만족하였다.')).toEqual([['였', '었'], ['했', '하였']]);
    expect(split('\\textbf{Results}: see \\citet{smith2020}.', '\\textit{Results}: see \\citep{smith2020}.')).toEqual([['bf', 'it'], ['t', 'p']]);
    // (the two halves of 😀 and 😁 share the first)
    expect(split('😀 is here, 😀.', '😁 is here, 😀.')).toEqual([['😀', '😁']]);
    // Chinese has no spaces: each of its characters is a word of its own
    expect(split('我们招募了学生，结果很稳定。', '我们招募了学者，结果很稳固。')).toEqual([['生', '者'], ['定', '固']]);
  });

  it('are one for a paragraph written anew as a whole', () => {
    // (what both have, the full stop and the line break, stays)
    expect(split('Data breaches have become common.\nReaders worry about them.', 'Companies now lose records often.\nPeople fear that.')).toHaveLength(2);
    expect(split('Data breaches have become common', 'Companies lose records often')).toHaveLength(1);
  });

  /** `n` words that stand nowhere else. */
  const words = (prefix: string, n: number): string => Array.from({ length: n }, (_, i) => `${prefix}${i}`).join(' ');

  it('past the limit of differences, are by lines, and only then one block', () => {
    const old = ['alpha beta', 'kept line', words('x', 1200), 'kept too', 'gamma'].join('\n');
    const now = ['alpha BETA', 'kept line', words('y', 1200), 'kept too', 'gamma delta'].join('\n');
    expect(split(old, now).map(([was]) => was.slice(0, 9))).toEqual(['beta', 'x0 x1 x2 ', '']);
    // more lines differ than the limit: one change
    const many = Array.from({ length: 2500 }, (_, i) => `x${i}`).join('\n');
    expect(split(`kept\n${many}\nkept`, `kept\n${many.replaceAll('x', 'y')}\nkept`)).toHaveLength(1);
  });

  it('give the new text for any two texts', () => {
    const parts = ['a', 'b', 'the', ' ', ' ', '\n', '.', '한', '글', '😀', '\\', '{', '中'];
    let seed = 7;
    const random = (n: number): number => (seed = (seed * 48271) % 2147483647) % n;
    const some = (): string => Array.from({ length: random(30) }, () => parts[random(parts.length)]).join('');
    for (let i = 0; i < 500; i++) {
      const [old, now] = [some(), some()];
      split(old, now);
    }
  });

  it('take little time: 50 ms for 8000 characters written anew, 200 ms for the most the tool accepts', () => {
    /** Prose of `n` characters, the words drawn from a list. */
    const prose = (n: number, list: string[], seed: number): string => {
      let out = '';
      for (let k = seed; out.length < n; k = (k * 48271) % 2147483647) out += `${list[k % list.length]}${k % 13 === 0 ? '.\n' : ' '}`;
      return out.slice(0, n);
    };
    const first = ['the', 'of', 'readers', 'apology', 'trust', 'a', 'study', 'found', 'that', 'organizations', 'and', 'it'];
    const other = ['the', 'of', 'people', 'sorry', 'faith', 'one', 'paper', 'showed', 'which', 'firms', 'or', 'they'];
    for (const [size, limit] of [[8000, 50], [200_000, 200]] as const) {
      const [old, now] = [prose(size, first, 3), prose(size, other, 5)];
      // the best of three: other tests running beside this one can triple a single time
      let ms = Infinity;
      let changes: Change[] = [];
      for (let run = 0; run < 3; run++) {
        const from = performance.now();
        changes = changesOf(0, old, now);
        ms = Math.min(ms, performance.now() - from);
      }
      console.log(`changesOf, ${size} characters written anew: ${ms.toFixed(1)} ms, ${changes.length} changes`);
      expect(applied(old, changes)).toBe(now);
      expect(ms).toBeLessThan(limit);
    }
  });
});

// ---------------------------------------------------------------- through the tools

describe('edit_file in the editor', () => {
  const TEXT = 'We recruted 120 students. They answered twice. The resuls were stable.\n';
  const OLD = TEXT.trimEnd();
  const NEW = 'We recruited 120 students. They answered twice. The results were stable.';
  const FIXED = `${NEW}\n`;

  it('leaves the cursor and the held place where they were: insert_at_cursor then inserts there', async () => {
    const w = open(TEXT);
    w.select(w.at(' The resuls'));
    w.pane.holdPlace('turn');
    expect((await w.edit(OLD, NEW)).ok).toBe(true);
    expect(w.text()).toBe(FIXED);
    expect(w.selection()).toEqual(['twice.', '', ' The r']);
    expect((await w.insert(' The response rate was 81%.')).ok).toBe(true);
    expect(w.text()).toBe('We recruited 120 students. They answered twice. The response rate was 81%. The results were stable.\n');
    expect(w.session()).toBe(w.text());
  });

  it('leaves a selection with its words: what is typed takes its place', async () => {
    const w = open(TEXT);
    w.select(w.at('answered'), w.at('answered') + 'answered twice'.length);
    await w.edit(OLD, NEW);
    expect(w.selection()[1]).toBe('answered twice');
    w.type('X');
    expect(w.text()).toBe('We recruited 120 students. They X. The results were stable.\n');
  });

  it('keeps the cursor before, between and behind the changes', async () => {
    for (const before of ['We ', 'students.', 'twice.', 'stable.']) {
      const w = open(TEXT);
      w.select(w.at(before) + before.length);
      await w.edit(OLD, NEW);
      expect(w.selection()[0].endsWith(before.slice(-6)), before).toBe(true);
    }
  });

  it('refuses insert_at_cursor after its own change took in the held cursor', async () => {
    const w = open('We like teh club a lot.\n');
    w.select('We like te'.length);
    w.pane.holdPlace('turn');
    expect((await w.edit('teh club', 'the club')).ok).toBe(true);
    expect(await w.insert(' very much')).toEqual({ ok: false, text: 'Your own edit has changed the text at the cursor since, so read those lines again and use edit_file.' });
    expect(w.text()).toBe('We like the club a lot.\n');
    // a change beside the cursor, not over it, is no such thing
    const beside = open('We like teh club a lot.\n');
    beside.select('We like '.length);
    beside.pane.holdPlace('turn');
    await beside.edit('teh club', 'the club');
    expect((await beside.insert('all of ')).ok).toBe(true);
    expect(beside.text()).toBe('We like all of the club a lot.\n');
  });

  it('is one undo step that gives back the bytes, tints the lines of each change and names the first to the last', async () => {
    const old = 'One recruted.\nTwo stays.\nThree resuls.\nFour.\n';
    const w = open(old);
    const result = await w.edit('recruted.\nTwo stays.\nThree resuls', 'recruited.\nTwo stays.\nThree results');
    expect(result.edit).toMatchObject({ file: 'main.tex', fromLine: 1, toLine: 3 });
    expect(w.tinted()).toEqual([1, 3]);
    expect(result.text).toBe('Edited main.tex; lines 1 to 3 now read:\n     1| One recruited.\n     2| Two stays.\n     3| Three results.');
    w.undo();
    expect(w.text()).toBe(old);
    expect(w.session()).toBe(old);
  });

  it('checks every change before it makes one', () => {
    const w = open(TEXT);
    const changes = [
      { from: 3, to: 6, insert: 'x', expect: 'rec' },
      { from: 10, to: 12, insert: 'y', expect: 'no' },
    ];
    expect(w.pane.applyEdit('main.tex', changes)).toBeNull();
    expect(w.text()).toBe(TEXT);
    // ascending and apart
    expect(w.pane.applyEdit('main.tex', [{ from: 3, to: 6, insert: 'x', expect: 'rec' }, { from: 5, to: 7, insert: 'y', expect: 'cr' }])).toBeNull();
    expect(w.text()).toBe(TEXT);
  });
});
