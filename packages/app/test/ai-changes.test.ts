/**
 * An edit of the AI side bar's split into its changes (renderer/ai/changes.ts), and through its own
 * rules for editing (renderer/ai/own-edits.ts) on the real editor pane: the cursor, the selection
 * and the held places in words the edit leaves stay with them. As in the editor's ai-edit.test.ts,
 * Node has no document, so the view is stood in for.
 */

import { undo } from '@codemirror/commands';
import { ChangeSet, EditorSelection } from '@codemirror/state';
import type { FilesChanged, View } from '@texforge/protocol';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { applyByteEdits } from '../../editor/src/adapter.ts';
import { aiTintedLines } from '../../editor/src/ai-place.ts';
import { encodeText, type TextFormat } from '../../editor/src/bytes.ts';
import { TexEditorPane } from '../../editor/src/pane.ts';
import { changesOf, type Change } from '../src/renderer/ai/changes.ts';
import { insertPlace, ownRequest, type OwnHost, type OwnRequest } from '../src/renderer/ai/own-edits.ts';
import type { LiveOp } from '../src/shared/assistant-api.ts';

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
  const host: OwnHost = {
    files: () => [{ path: 'main.tex', size: text.length, kind: 'tex' }],
    openFiles: () => pane.tabs(),
    front: () => pane.active,
    text: async (file) => pane.textOf(file),
    openText: (file) => pane.textOf(file),
    openQuietly: async () => true,
    buffer: (file) => pane.outsideState(file),
    editor: pane,
    stopped: () => false,
  };
  /** One request of the model's in the answer 'turn': whether it was done, and its words or result. */
  const ask = async (op: LiveOp): Promise<{ ok: boolean; text: string; result: { outcome?: string; lines?: Array<{ from: number; to: number }>; now_reads?: string } }> => {
    const a = await ownRequest(host, { ...op, nonce: 'n', review: false, sideBar: { turn: 'turn', own: true } } as OwnRequest, 'turn', () => new Promise(() => {}));
    return a.ok ? { ok: true, text: '', result: a.result as { outcome: string } } : { ok: false, text: a.error, result: {} };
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
    /** Several cursors or selections at once, each as [anchor, head]; `ranges` reads them as "from-to". */
    selectAll: (ranges: number[][]) => view().dispatch({ selection: EditorSelection.create(ranges.map(([a, b]) => EditorSelection.range(a!, b!))), userEvent: 'select' }),
    ranges: (): string[] => view().state.selection.ranges.map((r) => `${r.from}-${r.to}`),
    type: (words: string) => view().dispatch(view().state.replaceSelection(words), { userEvent: 'input.type' }),
    tinted: () => aiTintedLines(view().state),
    undo: () => undo({ state: view().state, dispatch: (tr) => view().dispatch(tr) }),
    /** The places held for a message, as the window holds them (dock.ts). */
    hold: (): void => {
      pane.holdPlace('turn');
      pane.holdPlace(insertPlace('turn'), true);
    },
    edit: (old: string, fresh: string) => ask({ op: 'edit', file: 'main.tex', version: pane.outsideState('main.tex')!.version, edits: [{ old, new: fresh }] }),
    insert: (words: string) => ask({ op: 'insert', text: words }),
    /** The selection held for the message, replaced. */
    replace: (words: string) => ask({ op: 'replace-selection', text: words, expected: pane.heldPlace('turn')!.selected }),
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

  it('cut a sentence added behind a changed last word from that word, the old full stop with its own', () => {
    expect(split('We measured trust.', 'We measured loyalty. It was high.')).toEqual([['trust', 'loyalty'], ['', ' It was high.']]);
    expect(split('우리는 신뢰를 측정하였다.', '우리는 신뢰를 확인하였다. 결과는 높게 나타났다.')).toEqual([['측정', '확인'], ['', ' 결과는 높게 나타났다.']]);
    expect(split('A & 1 \\\\', 'A & 2 \\\\\nB & 3 \\\\')).toEqual([['1', '2'], ['', '\nB & 3 \\\\']]);
  });

  it('cut a sentence, a row or a field made longer from what is added behind it, and back', () => {
    // (else what is put in would stand before the old full stop, which then ends the added one)
    expect(split('We measured trust.', 'We measured trust and loyalty. It was very high.')).toEqual([['', ' and loyalty'], ['', ' It was very high.']]);
    expect(split('We measured trust and loyalty. It was very high.', 'We measured trust.')).toEqual([[' and loyalty', ''], [' It was very high.', '']]);
    expect(split('신뢰를 측정했다.', '신뢰를 측정했다가 멈췄다. 결과는 높게 나타났다.')).toEqual([['', '가 멈췄다'], ['', ' 결과는 높게 나타났다.']]);
    expect(split('A & 1 \\\\', 'A & 1 & 2 \\\\\nB & 3 & 4 \\\\')).toEqual([['', '& 2 '], ['', '\nB & 3 & 4 \\\\']]);
    // a full stop that ends no sentence stays in the middle of what is put in: behind an
    // abbreviation or an initial, in brackets, or with nothing like a sentence behind it
    for (const more of [', as Dr. Kim Lee did', ' in the U.S. Army Corps', ' (see Kim. Also Lee)', ' in Fig. 2 and after', ' at Univ. Press', ', e.g. The Scale']) {
      expect(split('We measured trust.', `We measured trust${more}.`), more).toEqual([['', more]]);
    }
  });

  it('keep a footnote whole: its full stop is not taken for the sentence’s', () => {
    // (else the cursor behind the sentence, and a selection of it, would end inside the footnote)
    for (const more of ['\\footnote{Based on the pilot.} It was high.', '\\footnote{Note.}\n\\end{quote}', '\\footnote{See Kim. Also Lee.}\n\nNew paragraph.']) {
      expect(split('We measured trust.', `We measured trust.${more}`), more).toEqual([['', more]]);
    }
  });

  it('keep a full stop with its sentence when a phrase goes before it and the next sentence goes', () => {
    expect(split('We saw the breach.\n\nThe results in a model held. We trust it.', 'We saw the breach is strong.\n\nWe trust it.')).toEqual([['', ' is strong'], ['The results in a model held. ', '']]);
  });

  it('pair a word with its new ending or particle, with other words added or removed beside it', () => {
    expect(split('We saw effect here.', 'We saw trust effects here.')).toEqual([['', 'trust '], ['', 's']]);
    // of two that are alike, with the one that is more so
    expect(split('We measured effect here.', 'We measured effective design effects here.')).toEqual([['', 'effective design '], ['', 's']]);
    expect(split('또한 신뢰를 보았다.', '또한 새 신뢰는 보았다.')).toEqual([['', '새 '], ['를', '는']]);
    // and what is added is cut as a sentence of its own again
    expect(split('We measured trust model.', 'We measured donor effects. We measured trsut model.')).toEqual([['', 'We measured donor effects. '], ['us', 'su']]);
    // (not with one alike in a sentence added behind: the old sentence keeps its end)
    expect(split('We tested the models.', 'We tested the theory. It is a simple model.')).toEqual([['models', 'theory'], ['', ' It is a simple model.']]);
  });

  it('mark a footnote put in by itself ahead: what is typed next does not come before it', () => {
    const marked = (was: string, now: string): Array<[string, boolean]> => changesOf(0, was, now).map((c) => [c.insert, c.ahead === true]);
    expect(marked('We saw trust.', 'We saw trust\\footnote{See x.}.')).toEqual([['\\footnote{See x.}', true]]);
    expect(marked('We saw it. Next.', 'We saw it.\\footnote[2]{See \\textbf{x}, \\{y\\}.} Next.')).toEqual([['\\footnote[2]{See \\textbf{x}, \\{y\\}.}', true]]);
    // with more behind it, where the white space there is the old text's: the footnote by itself
    expect(marked('We saw it. Next.', 'We saw it.\\footnote{A.} And more. Next.')).toEqual([['\\footnote{A.}', true], ['And more. ', true]]);
    expect(marked('We saw it.\nWe end.', 'We saw it.\\footnote{A.}\n% old\nWe end.')).toEqual([['\\footnote{A.}', true], ['% old\n', true]]);
    // not with anything else
    for (const more of [' and\\footnote{A.}', '\\footnote{A.} and', '\\footnote{A.}\\footnote{B.}', '\\footnotemark{}', '\\emph{A.}', '\\footnote{A.}{}']) {
      expect(marked('We saw trust.', `We saw trust${more}.`), more).toEqual([[more, false]]);
    }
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

  it('are exact where only one of the two texts has any, however much that is', () => {
    const many = words('y', 3000);
    for (const [old, now] of [['alpha beta', `alpha ${many} beta`], [`alpha ${many} beta`, 'alpha beta'], ['alpha\nbeta', `alpha ${many}\nbeta`]] as const) {
      const changes = split(old, now);
      expect(changes.map(([was, is]) => (was === '' ? 'added' : is === '' ? 'taken' : 'both'))).toEqual([old.length < now.length ? 'added' : 'taken']);
    }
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

  it('take little time for a long run of blank lines too', () => {
    const from = performance.now();
    split('We saw the results.', `We saw big${'\n'.repeat(50_000)}the outcomes.`);
    expect(performance.now() - from).toBeLessThan(200);
  });

  // The limits are far above what a busy Mac needs (54.8 and 202 ms at a load of 13 and more, 372 ms
  // for one run at a load of 26) and far below what the comparison takes without its limit on the
  // differences (changes.ts): 38 s for 200 000 characters written anew.
  it('take little time: under 0.5 s for 8000 characters written anew, under 3 s for the most the tool accepts', () => {
    /** Prose of `n` characters, the words drawn from a list. */
    const prose = (n: number, list: string[], seed: number): string => {
      let out = '';
      for (let k = seed; out.length < n; k = (k * 48271) % 2147483647) out += `${list[k % list.length]}${k % 13 === 0 ? '.\n' : ' '}`;
      return out.slice(0, n);
    };
    const first = ['the', 'of', 'readers', 'apology', 'trust', 'a', 'study', 'found', 'that', 'organizations', 'and', 'it'];
    const other = ['the', 'of', 'people', 'sorry', 'faith', 'one', 'paper', 'showed', 'which', 'firms', 'or', 'they'];
    for (const [size, limit] of [[8000, 500], [200_000, 3000]] as const) {
      const [old, now] = [prose(size, first, 3), prose(size, other, 5)];
      // and the same prose with one word in 50 another, where most words match
      let n = 0;
      const few = old.replace(/[a-z]+/g, (w) => (++n % 50 === 0 ? 'another' : w));
      for (const [what, text] of [['written anew', now], ['one word in 50 changed', few]] as const) {
        // the best of three: other tests running beside this one can triple a single time
        let ms = Infinity;
        let changes: Change[] = [];
        for (let run = 0; run < 3; run++) {
          const from = performance.now();
          changes = changesOf(0, old, text);
          ms = Math.min(ms, performance.now() - from);
        }
        console.log(`changesOf, ${size} characters ${what}: ${ms.toFixed(1)} ms, ${changes.length} changes`);
        expect(applied(old, changes)).toBe(text);
        expect(ms).toBeLessThan(limit);
      }
    }
  });
});

// ---------------------------------------------------------------- through the rules

describe('edit_buffer in the editor', () => {
  const TEXT = 'We recruted 120 students. They answered twice. The resuls were stable.\n';
  const OLD = TEXT.trimEnd();
  const NEW = 'We recruited 120 students. They answered twice. The results were stable.';
  const FIXED = `${NEW}\n`;

  it('leaves the cursor and the held place where they were: insert_at_cursor then inserts there', async () => {
    const w = open(TEXT);
    w.select(w.at(' The resuls'));
    w.hold();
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
    w.hold();
    expect((await w.edit('teh club', 'the club')).ok).toBe(true);
    expect(await w.insert(' very much')).toMatchObject({ ok: false, text: 'Your own edit has changed the text at the cursor since, so read those lines again and use edit_buffer.' });
    expect(w.text()).toBe('We like the club a lot.\n');
    // a change beside the cursor, not over it, is no such thing
    const beside = open('We like teh club a lot.\n');
    beside.select('We like '.length);
    beside.hold();
    await beside.edit('teh club', 'the club');
    expect((await beside.insert('all of ')).ok).toBe(true);
    expect(beside.text()).toBe('We like all of the club a lot.\n');
  });

  it('is one undo step that gives back the bytes, tints the lines of each change and names the first to the last', async () => {
    const old = 'One recruted.\nTwo stays.\nThree resuls.\nFour.\n';
    const w = open(old);
    const { result } = await w.edit('recruted.\nTwo stays.\nThree resuls', 'recruited.\nTwo stays.\nThree results');
    expect(result.lines).toEqual([{ from: 1, to: 1 }, { from: 3, to: 3 }]);
    expect(w.tinted()).toEqual([1, 3]);
    expect(result.now_reads).toBe('     1| One recruited.\n      …\n     3| Three results.');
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

  /**
   * The last word changed and a sentence, a row or a field added behind it. Each as [old_text,
   * new_text, what stands before the cursor in the old one, and in the new one].
   */
  const ADDED_BEHIND: ReadonlyArray<readonly [string, string, string, string]> = [
    ['We measured trust.', 'We measured loyalty. It was high.', 'We measured trust.', 'We measured loyalty.'],
    ['우리는 신뢰를 측정하였다.', '우리는 신뢰를 확인하였다. 결과는 높게 나타났다.', '우리는 신뢰를 측정하였다.', '우리는 신뢰를 확인하였다.'],
    ['We ran a survey. We measured trust. Loyalty rose.', 'We ran a survey. We measured commitment. It was high. Loyalty rose.', 'We measured trust.', 'We measured commitment.'],
    ['A & 1 \\\\', 'A & 2 \\\\\nB & 3 \\\\', 'A & 1 \\\\', 'A & 2 \\\\'],
    ['year = {2001},', 'year = {2002},\n  volume = {3},', 'year = {2001},', 'year = {2002},'],
    ['We measured trust.', 'We measured trust and loyalty. It was very high.', 'We measured trust.', 'We measured trust and loyalty.'],
    ['and trust effect. We measured, too.', 'and trust effects. We\nmeasured the model. We measured, too.', 'and trust effect.', 'and trust effects.'],
  ];

  it('leaves a cursor and a selection with a sentence whose last word changes when one is added behind it', async () => {
    for (const [was, now, before, then] of ADDED_BEHIND) {
      const [at, to] = [was.indexOf(before) + before.length, now.indexOf(then) + then.length];
      const cursor = open(`${was}\n`);
      cursor.select(at);
      expect((await cursor.edit(was, now)).ok).toBe(true);
      expect(cursor.ranges(), was).toEqual([`${to}-${to}`]);
      const selection = open(`${was}\n`);
      selection.select(was.indexOf(before), at);
      await selection.edit(was, now);
      expect(selection.ranges(), was).toEqual([`${now.indexOf(then)}-${to}`]);
    }
  });

  it('so replace_selection, which rewrites that selected sentence then, leaves the added one', async () => {
    const w = open('We measured trust. Loyalty rose.\n');
    w.select(0, 'We measured trust.'.length);
    w.hold();
    await w.edit('We measured trust. Loyalty rose.', 'We measured loyalty. It was high. Loyalty rose.');
    expect((await w.replace('We measured commitment.')).ok).toBe(true);
    expect(w.text()).toBe('We measured commitment. It was high. Loyalty rose.\n');
  });

  it('puts a cursor behind a footnote that is added where it stands', async () => {
    for (const [now, before] of [['We saw trust\\footnote{See x.}. Next.', 'We saw trust'], ['We saw trust.\\footnote{See x.} Next.', 'We saw trust.']] as const) {
      const w = open('We saw trust. Next.\n');
      w.select(before.length);
      expect((await w.edit('We saw trust. Next.', now)).ok).toBe(true);
      const at = before.length + '\\footnote{See x.}'.length;
      expect(w.ranges(), now).toEqual([`${at}-${at}`]);
    }
  });

  /**
   * After the edit of `was` into `now`: what a cursor before `word`, a cursor behind it and a
   * selection of it hold, each as [before it, in it, behind it], 6 characters at most each side.
   */
  async function after(was: string, now: string, word: string, at = was.indexOf(word)): Promise<Array<[string, string, string]>> {
    const out: Array<[string, string, string]> = [];
    for (const [anchor, head] of [[at, at], [at + word.length, at + word.length], [at, at + word.length]] as const) {
      const w = open(was);
      w.select(anchor, head);
      expect((await w.edit(was, now)).ok).toBe(true);
      expect(w.text()).toBe(now);
      out.push(w.selection());
    }
    return out;
  }
  /** What `after` gives when all three keep to the word, which stands at `at` of `now`. */
  const kept = (now: string, word: string, at = now.indexOf(word)): Array<[string, string, string]> => {
    const around = (from: number, to: number): [string, string, string] => [now.slice(Math.max(0, from - 6), from), now.slice(from, to), now.slice(to, to + 6)];
    return [around(at, at), around(at + word.length, at + word.length), around(at, at + word.length)];
  };

  it('keeps to a word that stays, though a word beside it begins or ends as it does', async () => {
    expect(await after('We measured total trust.', 'We measured trust.', 'trust')).toEqual(kept('We measured trust.', 'trust'));
    expect(await after('We see a lot of trust.', 'We see a lot of the trust.', 'trust')).toEqual(kept('We see a lot of the trust.', 'trust'));
    expect(await after('우리는 신뢰를 본다.', '우리는 신뢰성은 신뢰를 본다.', '신뢰를')).toEqual(kept('우리는 신뢰성은 신뢰를 본다.', '신뢰를'));
    expect(await after('그 신뢰', '그 신뢰성은 신뢰', '신뢰')).toEqual(kept('그 신뢰성은 신뢰', '신뢰', 7));
    // one letter more is still the insertion of one letter
    expect(split('We recruted them.', 'We recruited them.')).toEqual([['', 'i']]);
  });

  it('keeps words before white space: a phrase that stays is found in a sentence written anew', async () => {
    const was = 'We then measured trust with the scale.';
    const now = 'With the same scale, we then also measured trust.';
    expect((await after(was, now, 'measured trust'))[2]).toEqual(kept(now, 'measured trust')[2]);
  });

  it('keeps a cursor before a word behind what comes in front of it, at the start of a line or of old_text too', async () => {
    expect(await after('One.\ntrust grew.', 'One.\nThe trust grew.', 'trust')).toEqual(kept('One.\nThe trust grew.', 'trust'));
    expect(await after('trust grew.', 'The trust grew.', 'trust')).toEqual(kept('The trust grew.', 'trust'));
    expect(await after('See (trust) here.', 'See (the trust) here.', 'trust')).toEqual(kept('See (the trust) here.', 'trust'));
    expect(await after('A \\textbf{x} here.', 'A \\emph{y} \\textbf{x} here.', '\\textbf')).toEqual(kept('A \\emph{y} \\textbf{x} here.', '\\textbf'));
    // where old_text begins inside the file, what stands around it counts
    const w = open('We like trust a lot.\n');
    w.select('We like '.length);
    await w.edit('trust a', 'the trust a');
    expect(w.selection()).toEqual(['e the ', '', 'trust ']);
  });

  it('keeps the held place before a word that the edit gives a beginning', async () => {
    const w = open('We like trust a lot.\n');
    w.select('We like '.length);
    w.hold();
    await w.edit('trust a', 'distrust a');
    expect((await w.insert('the ')).ok).toBe(true);
    expect(w.text()).toBe('We like the distrust a lot.\n');
    // what insert_at_cursor itself puts there is still followed by its next text
    const two = open('의 신뢰\n');
    two.select('의 '.length);
    two.hold();
    await two.insert('조직');
    await two.insert('에 대한 ');
    expect(two.text()).toBe('의 조직에 대한 신뢰\n');
  });

  it('keeps a cursor behind a word, not behind what is added there', async () => {
    const w = open('We trust. They do.\n');
    w.select('We trust'.length);
    await w.edit('We trust. They do.', 'We trust them, you know. They do.');
    expect(w.selection()).toEqual([' trust', '', ' them,']);
  });

  /**
   * A sentence or a command added or taken away beside one that begins the same: the same new
   * text comes from cutting across both, and only one cut leaves the user's places. Each as
   * [old_text, new_text, what stays, the changes as [taken away, put in]].
   */
  const BESIDE: ReadonlyArray<readonly [string, string, string, Array<[string, string]>]> = [
    ['As shown \\cite{a} \\cite{b}.', 'As shown \\cite{b}.', '\\cite{b}', [['\\cite{a} ', '']]],
    ['As shown \\cite{b}.', 'As shown \\cite{a} \\cite{b}.', '\\cite{b}', [['', '\\cite{a} ']]],
    ['\\textbf{Aim} and \\textbf{Method}.', '\\textbf{Method}.', '\\textbf{Method}', [['\\textbf{Aim} and ', '']]],
    ['\\item First one.\n\\item Second one.', '\\item Second one.', '\\item Second one.', [['\\item First one.\n', '']]],
    ['See \\ref{tab:a}, \\ref{tab:b}.', 'See \\ref{tab:b}.', '\\ref{tab:b}', [['\\ref{tab:a}, ', '']]],
    ['We measured trust.', 'We recruited 120 students. We measured trust.', 'We measured trust.', [['', 'We recruited 120 students. ']]],
    ['We recruited students. We measured trust.', 'We measured trust.', 'We measured trust.', [['We recruited students. ', '']]],
    ['The survey was short.\n\nThe results were clear.', 'The survey was short.\n\nThe next part gives them.\n\nThe results were clear.', 'The results were clear.', [['', 'The next part gives them.\n\n']]],
    ['This had limits. This study has two.', 'This study has two.', 'This study has two.', [['This had limits. ', '']]],
    ['우리는 학생을 모집했다. 우리는 신뢰를 측정했다.', '우리는 신뢰를 측정했다.', '우리는 신뢰를 측정했다.', [['우리는 학생을 모집했다. ', '']]],
  ];

  /** The same where a paragraph's lines are broken inside its sentences, as the hard wrap does. */
  const WRAPPED: typeof BESIDE = [
    ['First. We saw it in\nthe data. We saw it in\nthe end.', 'First. We saw it in\nthe end.', 'We saw it in\nthe end.', [['We saw it in\nthe data. ', '']]],
    ['First. We saw it in\nthe end.', 'First. We saw it in\nthe data. We saw it in\nthe end.', 'We saw it in\nthe end.', [['', 'We saw it in\nthe data. ']]],
    ['우리는 신뢰를\n측정했다. 우리는 신뢰를\n확인했다.', '우리는 신뢰를\n확인했다.', '우리는 신뢰를\n확인했다.', [['우리는 신뢰를\n측정했다. ', '']]],
  ];

  /** What samples of the measure showed with wrapped lines and other seeds, made small. */
  const HARDER: typeof BESIDE = [
    // two insertions that are one: a sentence in brackets in front of one that begins as it does
    ['We saw it. We measured trust.', 'We saw it. (We measured faith.) We measured trust.', 'We measured trust.', [['', '(We measured faith.) ']]],
    // one insertion that is two: compared from the other end too
    ['We measured trust.', 'We measured faith. We then measured trust.', 'measured trust', [['', 'We measured faith. '], ['', 'then ']]],
    // a full stop before what is added and another behind it: the added text goes behind the first
    ['As \\emph{k} shows. ``Aim.\'\'', 'As \\emph{k} shows.\n% note\nWe add this. ``Aim.\'\'', 'As \\emph{k} shows.', [['', '\n% note\nWe add this.']]],
    // a word found once outweighs two that begin sentences
    ['We measured trust. We measured loyalty.', 'We measured faith. We measured loss. We measured trust.', 'We measured trust.', [['', 'We measured faith. We measured loss. '], [' We measured loyalty.', '']]],
    // a command's name outweighs marks
    ['We~\\textbf{k}.\n\n\\item items trust model.', '\\item, breach~\\cite{m} study.', '\\item', [['We~\\textbf{k}.\n\n', ''], [' items trust model', ', breach~\\cite{m} study']]],
  ];

  it('cuts whole commands and sentences where one that begins the same is added or taken away', () => {
    for (const [was, now, , changes] of [...BESIDE, ...WRAPPED, ...HARDER]) expect(split(was, now), `${was} → ${now}`).toEqual(changes);
  });

  it('so the cursors and the selection of the one that stays keep to it', async () => {
    for (const [was, now, stays] of [...BESIDE, ...WRAPPED, ...HARDER]) expect(await after(was, now, stays), `${was} → ${now}`).toEqual(kept(now, stays));
  });

  it('and replace_selection replaces what the user selected, not what the edit just added', async () => {
    const sentence = open('We measured trust. It was high.\n');
    sentence.select(0, 'We measured trust.'.length);
    sentence.hold();
    expect((await sentence.edit('We measured trust. It was high.', 'We recruited 120 students. We measured trust. It was high.')).ok).toBe(true);
    expect((await sentence.replace('We then measured their trust.')).ok).toBe(true);
    expect(sentence.text()).toBe('We recruited 120 students. We then measured their trust. It was high.\n');
    const cited = open('As shown \\cite{b}.\n');
    cited.select(cited.at('\\cite{b}'), cited.at('\\cite{b}') + '\\cite{b}'.length);
    cited.hold();
    expect((await cited.edit('shown \\cite{b}', 'shown \\cite{a} \\cite{b}')).ok).toBe(true);
    expect((await cited.replace('\\citep{b}')).ok).toBe(true);
    expect(cited.text()).toBe('As shown \\cite{a} \\citep{b}.\n');
  });

  it('keeps a cursor in front of a paragraph with it when a paragraph is put there, whatever it begins with', async () => {
    for (const second of ['Results were clear.', "``Trust'' was high.", '$p$ values were small.', '(1) The first aim.', '% TODO check\nResults.', '\\noindent Results.']) {
      const [was, now] = [`The survey.\n\n${second}`, `The survey.\n\nWhat comes next.\n\n${second}`];
      expect(await after(was, now, second), second).toEqual(kept(now, second));
      // old_text that begins with the paragraph
      const w = open(was);
      w.select(w.at(second));
      expect((await w.edit(second, `What comes next.\n\n${second}`)).ok).toBe(true);
      expect(w.selection(), second).toEqual(kept(now, second)[0]);
    }
    // a line put in front of a line, and a paragraph at the start of the file
    expect((await after('A.\n(B.)', 'A.\nC.\n(B.)', '(B.)'))[0]).toEqual(kept('A.\nC.\n(B.)', '(B.)')[0]);
    expect((await after('$x$ holds.', 'First.\n\n$x$ holds.', '$x$'))[0]).toEqual(kept('First.\n\n$x$ holds.', '$x$')[0]);
  });

  it('leaves the held place behind the paragraph it stands behind when a paragraph is added there', async () => {
    const w = open('The survey.\n\nResults.\n');
    w.select('The survey.'.length);
    w.hold();
    expect((await w.edit('The survey.\n\nResults.', 'The survey.\n\nWhat comes next.\n\nResults.')).ok).toBe(true);
    expect((await w.insert(' It was short.')).ok).toBe(true);
    expect(w.text()).toBe('The survey. It was short.\n\nWhat comes next.\n\nResults.\n');
  });

  it('is compared word by word, however long what is only added or only taken away', () => {
    const many = `of ${'very '.repeat(2500)}trust`;
    expect(changesOf(0, 'of trust', many).map((c) => [c.from, c.to, c.insert.slice(0, 10)])).toEqual([[3, 3, 'very very ']]);
    expect(changesOf(0, many, 'of trust').map((c) => [c.from, c.to, c.insert])).toEqual([[3, many.length - 5, '']]);
  });
});

// ---------------------------------------------------------------- the measure

// Samples whose truth is known by how they are made, never taken from the comparison: every word,
// command and sentence is a piece of its own, with a number. They are changed (words, commands
// and sentences added, taken away, written anew; two sentences exchanged) and edit_buffer makes
// the change, with the user's cursor before and behind each piece that stays, and a selection of it.

/** A fixed sequence of numbers below `n` (Park and Miller). */
function numbers(seed: number): (n: number) => number {
  let s = seed;
  return (n) => (s = (s * 48271) % 2147483647) % n;
}

type Kind = 'English' | 'Korean' | 'LaTeX';
type Layer = 'word' | 'command' | 'sentence';
/** A word or a command; a command's own word stands at [from, length] in it. */
interface Unit {
  id: number;
  text: string;
  words: Array<[from: number, length: number, id: number]>;
}
/** What stands before the words (a quote, a formula, a comment), the words and commands, the end. */
interface Sentence {
  id: number;
  lead: string;
  items: Array<{ unit: Unit; sep: string }>;
  /** How many items it begins with, as other sentences do. */
  opening: number;
  end: string;
}
/** Paragraphs of sentences, each with what stands before it in its paragraph. */
type Doc = Array<Array<{ s: Sentence; sep: string }>>;
/** A piece that stays: where it stands in the old text and begins in the new one, and its sentence. */
interface Piece {
  id: number;
  layer: Layer;
  sentence: number;
  from: number;
  to: number;
  now: number;
}

const WORDS: Record<Kind, string[]> = {
  English: 'trust apology study results readers data breach participants model scale items effect'.split(' '),
  Korean: '신뢰 조직 사과 연구 결과 참여자 척도 측정 효과 데이터 유출 독자'.split(' '),
  LaTeX: 'trust apology study results readers data breach participants model scale items effect'.split(' '),
};
/** How sentences begin: many alike, as real ones do. */
const OPENINGS: Record<Kind, string[][]> = {
  English: [['We'], ['We', 'measured'], ['This', 'study'], ['The', 'results']],
  Korean: [['우리는'], ['본', '연구는'], ['또한'], ['우리는', '또한']],
  LaTeX: [['We'], ['We', 'measured'], ['The', 'results'], ['\\item'], ['\\noindent', 'We']],
};
/** What may stand before a LaTeX sentence's first word. */
const LEADS = ['', '', '', '', '``', '(', '$p < .05$ ', '% note\n'];

/** A sample, its change, old_text and new_text for it, and what stays; null if nothing changed. */
function sample(kind: Kind, random: (n: number) => number) {
  let last = 0;
  const layers = new Map<number, Layer>();
  const pick = <T>(list: readonly T[]): T => list[random(list.length)]!;
  const number = (layer: Layer): number => {
    layers.set(++last, layer);
    return last;
  };
  /** A word, with its number in it, so that no two are alike (but for the openings). */
  const word = (text?: string): Unit => {
    const id = number('word');
    return { id, text: text ?? `${pick(WORDS[kind])}${id}`, words: [] };
  };
  const command = (name = pick(['cite', 'citep', 'textbf', 'emph', 'ref']), key?: string, inner = number('word')): Unit => {
    const id = number('command');
    const own = key ?? `k${id}`;
    const text = name === 'ref' ? `\\ref{tab:${own}}` : `\\${name}{${own}}`;
    return { id, text, words: [[text.length - 1 - own.length, own.length, inner]] };
  };
  /** A line broken inside a sentence, as the hard wrap does, now and then in place of a blank. */
  const blank = (): string => (random(12) === 0 ? '\n' : ' ');
  const item = (): { unit: Unit; sep: string } =>
    kind === 'LaTeX' && random(6) === 0
      ? { unit: command(), sep: pick([blank(), '~']) }
      : { unit: word(), sep: random(10) === 0 ? ', ' : kind === 'LaTeX' && random(15) === 0 ? ' % note\n' : blank() };
  const sentence = (opening = pick(OPENINGS[kind])): Sentence => {
    const items = opening.map((text) => ({ unit: text.startsWith('\\') ? { id: number('command'), text, words: [] } : word(text), sep: blank() }));
    for (let n = 1 + random(5); n > 0; n--) items.push(item());
    const lead = kind === 'LaTeX' && opening[0] !== '\\item' ? pick(LEADS) : '';
    return { id: number('sentence'), lead, items, opening: opening.length, end: lead === '``' ? ".''" : lead === '(' ? '.)' : '.' };
  };
  const openingOf = (s: Sentence): string[] => s.items.slice(0, s.opening).map((x) => x.unit.text);
  const between = (s: Sentence): string => (s.lead.startsWith('%') || s.items[0]!.unit.text === '\\item' || random(8) === 0 ? '\n' : ' ');
  const old: Doc = Array.from({ length: 2 + random(3) }, () => Array.from({ length: 1 + random(3) }, () => sentence()).map((s) => ({ s, sep: between(s) })));
  const doc: Doc = old.map((p) => p.map(({ s, sep }) => ({ sep, s: { ...s, items: s.items.map((x) => ({ ...x })) } })));
  const first = new Set(doc.flat().map((x) => x.s.id));

  /** The two sentences exchanged. */
  let exchanged: [Sentence, Sentence] | null = null;
  for (let changes = 1 + random(3); changes > 0; changes--) {
    const p = random(doc.length);
    const j = random(doc[p]!.length);
    const s = doc[p]![j]!.s;
    const k = random(s.items.length);
    const what = random(kind === 'LaTeX' ? 11 : 8);
    if (what === 0 || what === 8) {
      // a word or a command added
      const at = random(s.items.length + 1);
      s.items.splice(at, 0, what === 0 ? { unit: word(), sep: ' ' } : { unit: command(), sep: pick([' ', '~']) });
    } else if (what === 1 || what === 9) {
      // a word or a command taken away
      if (s.items.length > 1 && (what === 1 || s.items[k]!.unit.words.length > 0)) s.items.splice(k, 1);
    } else if (what === 2) {
      if (s.items[k]!.unit.words.length === 0) s.items[k]!.unit = word();
    } else if (what === 10) {
      // a command with another key, or another name around the same one
      const unit = s.items[k]!.unit;
      const [from, length, inner] = unit.words[0] ?? [0, 0, 0];
      if (length > 0) s.items[k]!.unit = random(2) ? command() : command(pick(['cite', 'citep', 'textbf', 'emph'].filter((n) => !unit.text.startsWith(`\\${n}{`))), unit.text.slice(from, from + length), inner);
    } else if (what === 3) {
      // a sentence added, half of the time beginning as the one beside it does
      const at = random(doc[p]!.length + 1);
      const added = sentence(random(2) ? openingOf(doc[p]![Math.min(at, doc[p]!.length - 1)]!.s) : undefined);
      doc[p]!.splice(at, 0, { s: added, sep: between(added) });
      if (at === 0) doc[p]![1]!.sep = between(doc[p]![1]!.s);
    } else if (what === 4) {
      if (doc[p]!.length > 1) doc[p]!.splice(j, 1);
      else if (doc.length > 1) doc.splice(p, 1);
    } else if (what === 5) {
      doc[p]![j]!.s = { ...s, items: [...s.items.slice(0, s.opening), ...Array.from({ length: 1 + random(5) }, item)] };
    } else if (what === 6) {
      // a paragraph added
      const at = random(doc.length + 1);
      const added = sentence(random(2) ? openingOf(doc[Math.min(at, doc.length - 1)]![0]!.s) : undefined);
      doc.splice(at, 0, [{ s: added, sep: ' ' }]);
    } else if (!exchanged) {
      const there = doc[random(doc.length)]!;
      const other = there[random(there.length)]!;
      if (other.s !== s && first.has(s.id) && first.has(other.s.id)) {
        exchanged = [s, other.s];
        [doc[p]![j]!.s, other.s] = [other.s, s];
      }
    }
  }

  /** The text of a document, and where each piece stands in it; each command and word, too. */
  const render = (d: Doc) => {
    let text = '';
    const at = new Map<number, { from: number; to: number; sentence: number }>();
    d.forEach((paragraph, i) => {
      if (i) text += '\n\n';
      paragraph.forEach(({ s, sep }, j) => {
        if (j) text += sep;
        const start = text.length;
        text += s.lead;
        s.items.forEach(({ unit, sep }, k) => {
          if (k) text += sep;
          const from = text.length;
          text += unit.text;
          at.set(unit.id, { from, to: text.length, sentence: s.id });
          for (const [inner, length, id] of unit.words) at.set(id, { from: from + inner, to: from + inner + length, sentence: s.id });
        });
        text += s.end;
        at.set(s.id, { from: start, to: text.length, sentence: s.id });
      });
    });
    return { text: `${text}\n`, at };
  };
  const [a, b] = [render(old), render(doc)];
  if (a.text === b.text) return null;
  // old_text: the whole text, or the whole sentences around what differs, now and then with more
  const [was, now] = [a.text, b.text];
  let head = 0;
  while (was[head] === now[head]) head++;
  let tail = 0;
  while (tail < Math.min(was.length, now.length) - head && was[was.length - 1 - tail] === now[now.length - 1 - tail]) tail++;
  let [oldText, newText] = [was.slice(0, -1), now.slice(0, -1)];
  if (random(3) > 0) {
    const sentences = old.flat().map(({ s }) => a.at.get(s.id)!);
    const froms = sentences.map((x) => x.from).filter((x) => x <= head);
    const tos = sentences.map((x) => x.to).filter((x) => x >= was.length - tail);
    const from = froms[froms.length - 1 - (random(3) === 0 ? 1 : 0)] ?? 0;
    const to = tos[random(3) === 0 ? 1 : 0] ?? was.length - 1;
    const part = [was.slice(from, to), now.slice(from, to + now.length - was.length)] as const;
    if (part[0] !== '' && part[1] !== '' && was.indexOf(part[0]) === was.lastIndexOf(part[0]) && !/^\n|\n$/.test(part[0])) [oldText, newText] = part;
  }

  const stay: Piece[] = [];
  for (const [id, { from, to, sentence }] of a.at) {
    const there = b.at.get(id);
    if (there && was.slice(from, to) === now.slice(there.from, there.to)) stay.push({ id, layer: layers.get(id)!, sentence, from, to, now: there.from });
  }
  // the sentences of which nothing stays but how they begin, as others do: which of the new
  // sentences one of them became, the texts do not say
  const kept = new Set(stay.map((p) => p.id));
  const anew = new Set(old.flat().filter(({ s }) => !s.items.slice(s.opening).some(({ unit }) => kept.has(unit.id) || unit.words.some((w) => kept.has(w[2])))).map(({ s }) => s.id));
  // of those, the ones that begin alike: where all of them lost every other word, which of them
  // stayed, the texts do not say. For each, where the others' opening words stand
  const twins = new Map(
    old.flat().filter(({ s }) => anew.has(s.id)).map(({ s }) => {
      const alike = old.flat().filter(({ s: t }) => t.id !== s.id && anew.has(t.id) && openingOf(t).join(' ') === openingOf(s).join(' '));
      return [s.id, alike.map(({ s: t }) => t.items.slice(0, t.opening).map((x) => a.at.get(x.unit.id)!))] as const;
    }),
  );
  // the places of a sentence's opening words, wherever a sentence begins with one, where a sentence
  // lost or changed one of its own
  const after = new Map(doc.flat().map(({ s }) => [s.id, openingOf(s).join(' ')]));
  const taken = new Set(old.flat().filter(({ s }) => after.has(s.id) && after.get(s.id) !== openingOf(s).join(' ')).flatMap(({ s }) => openingOf(s)));
  const openings = old.flat().flatMap(({ s }) => s.items.slice(0, s.opening).map((x) => x.unit));
  const shared = new Set(openings.filter((unit) => taken.has(unit.text)).map((unit) => unit.id));
  // Where two sentences were exchanged, something has to move, and a place cannot be carried
  // along: what moved is both sentences, if something stays between them, or one of the two
  // with what stands between. Each such reading as the pieces that moved in it
  let readings: Array<Set<number>> = [new Set()];
  if (exchanged) {
    const sentences = old.flat().map((x) => x.s);
    const [i, j] = (exchanged as [Sentence, Sentence]).map((s) => sentences.findIndex((o) => o.id === s.id)).sort((x, y) => x - y) as [number, number];
    const piecesOf = (s: Sentence): number[] => [s.id, ...s.items.flatMap((x) => [x.unit.id, ...x.unit.words.map((w) => w[2])])];
    const [first, last] = [piecesOf(sentences[i]!), piecesOf(sentences[j]!)];
    const between = sentences.slice(i + 1, j).flatMap(piecesOf);
    readings = [new Set([...first, ...between]), new Set([...last, ...between])];
    if (between.some((id) => stay.some((p) => p.id === id))) readings.push(new Set([...first, ...last]));
  }
  return { was, now, oldText, newText, stay, anew, twins, shared, readings };
}

/** A place at a piece that stands at from..to, as [anchor, head]. */
const PLACE = {
  'the cursor before': (from: number): [number, number] => [from, from],
  'the cursor behind': (_: number, to: number): [number, number] => [to, to],
  'the selection of': (from: number, to: number): [number, number] => [from, to],
};
type Check = keyof typeof PLACE;

/**
 * What the two texts cannot say, each kind with a sample; how many places the measure below loses
 * to each may not grow, and no place may be wrong for any other reason.
 */
const UNDECIDABLE = {
  // 'We measured a. They saw b.' → 'They saw b. We measured a.': something has to move (one of
  // the two sentences; both, if what stands between them is longer), and a change cannot take a
  // place along with what it moves. Which moved, the texts do not say
  exchanged: 950,
  // 'The results results3, effect4.' → 'The results trust23 items24.\n\nThe results items19.': of
  // a sentence only its opening is left, and either new sentence may be the old one. And
  // 'We scale20 readers21. We, trust24.' → 'We study32 breach33.': of two sentences that begin
  // alike only that is left, and either may be the one that stayed
  anew: 12,
  // '우리는 또한 사과11.' → '우리는 또한 결과37.\n\n우리는 참여자41 사과11.': a sentence loses a word it
  // begins with and one that begins so is put beside it, which can be taken for it
  shared: 5,
};

/** A place off its piece: where it is now. */
interface Miss {
  piece: Piece;
  check: Check | 'the held place before';
  at: [number, number];
}

describe('the measure: samples changed by edit_buffer', () => {
  it('gives the new text, one Undo the old one, and keeps every place in what stays', async () => {
    const random = numbers(20261223);
    const wrong: string[] = [];
    const unsaid = { exchanged: 0, anew: 0, shared: 0 };
    let [edits, places] = [0, 0];
    while (edits < 300) {
      const kind = (['English', 'Korean', 'LaTeX'] as const)[edits % 3]!;
      const made = sample(kind, random);
      if (!made) continue;
      edits++;
      const { was, now, oldText, newText, stay, anew, twins, shared, readings } = made;
      // what edit_buffer changes
      const at = was.indexOf(oldText);
      const changes = changesOf(at, oldText, newText, was.slice(Math.max(0, at - 2), at), was.slice(at + oldText.length, at + oldText.length + 3));
      /** Whether one that begins like `sentence` kept its opening in its place. */
      const twinStayed = (sentence: number): boolean => twins.get(sentence)?.some((opening) => opening.every((word) => !changes.some((c) => c.from < word.to && word.from < c.to))) ?? false;
      const w = open(was);
      const misses: Miss[] = [];
      // the pieces of one layer do not overlap, so their selections stay apart
      for (const layer of ['word', 'command', 'sentence'] as const) {
        const here = stay.filter((p) => p.layer === layer).sort((x, y) => x.from - y.from);
        if (here.length === 0) continue;
        for (const check of Object.keys(PLACE) as Check[]) {
          w.selectAll(here.map((p) => PLACE[check](p.from, p.to)));
          const result = await w.edit(oldText, newText);
          expect(result.ok, result.text).toBe(true);
          expect(w.text()).toBe(now);
          // (in their order: two places that changed with each other would else pass for right)
          const got = w.ranges();
          places += here.length;
          const right = (p: Piece): string => PLACE[check](p.now, p.now + p.to - p.from).join('-');
          w.undo();
          expect(w.text()).toBe(was);
          if (got.length === here.length && here.every((p, i) => got[i] === right(p))) continue;
          for (const piece of here) {
            const alone = open(was);
            alone.select(...PLACE[check](piece.from, piece.to));
            await alone.edit(oldText, newText);
            const [from, to] = alone.ranges()[0]!.split('-').map(Number) as [number, number];
            if (`${from}-${to}` !== right(piece)) misses.push({ piece, check, at: [from, to] });
          }
        }
      }
      expect(w.session()).toBe(was);
      // and the held place before a word that stays
      const words = stay.filter((p) => p.layer === 'word');
      if (words.length > 0) {
        const piece = words[random(words.length)]!;
        w.select(piece.from);
        w.pane.holdPlace('turn');
        await w.edit(oldText, newText);
        expect(w.session()).toBe(now);
        places++;
        const held = w.pane.heldPlace('turn')!.from;
        if (held !== piece.now) misses.push({ piece, check: 'the held place before', at: [held, held] });
      }
      // of an exchange, the reading that explains most; nothing else is excused by it
      const left = readings.map((gone) => misses.filter((m) => !gone.has(m.piece.id))).sort((x, y) => x.length - y.length)[0]!;
      unsaid.exchanged += misses.length - left.length;
      for (const { piece, check, at: [from, to] } of left) {
        // (in a sentence of which only the opening is left, a place must still be on such a word,
        // unless the comparison took another that begins alike for the one that stayed)
        const word = was.slice(piece.from, piece.to);
        const onSuch = check === 'the cursor behind' ? now.slice(0, from).endsWith(word) : now.startsWith(word, from) && (check !== 'the selection of' || to - from === word.length);
        if (anew.has(piece.sentence) && (onSuch || twinStayed(piece.sentence))) unsaid.anew++;
        else if (shared.has(piece.id)) unsaid.shared++;
        else wrong.push(`${kind} ${edits}: ${check} ${JSON.stringify(word)} of ${JSON.stringify(oldText)} → ${JSON.stringify(newText)}`);
      }
      for (const pane of panes) pane.dispose();
      panes = [];
    }
    console.log(`the measure: ${edits} edits, ${places} places of what stays; wrong: ${wrong.length}; the texts cannot say: ${unsaid.exchanged} with sentences exchanged, ${unsaid.anew} in a sentence of which only the opening is left, ${unsaid.shared} at the opening of a sentence that lost a word of it`);
    expect(wrong.slice(0, 8)).toEqual([]);
    expect(places).toBeGreaterThanOrEqual(20_000);
    expect(unsaid.exchanged).toBeLessThanOrEqual(UNDECIDABLE.exchanged);
    expect(unsaid.anew).toBeLessThanOrEqual(UNDECIDABLE.anew);
    expect(unsaid.shared).toBeLessThanOrEqual(UNDECIDABLE.shared);
  }, 300_000);
});

describe('replace_selection after the hard wrap has broken the selected lines anew', () => {
  it('replaces what stands there now', async () => {
    const w = open('We asked the students twice about it.\n');
    w.pane.setProjectWrap({ mode: 'fill', column: 30 });
    const selected = 'the students twice';
    w.select(w.at(selected), w.at(selected) + selected.length);
    w.hold();
    // the user types earlier in the paragraph while the model works
    w.select(2);
    w.type(' then');
    const held = w.pane.heldPlace('turn')!;
    expect(w.text().slice(held.from, held.to)).toBe('the students\ntwice');
    expect(await w.replace('the pupils once')).toMatchObject({ ok: true });
    expect(w.text()).toBe('We then asked the pupils once about it.\n');
  });
});
