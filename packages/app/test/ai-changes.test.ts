/**
 * An edit of the AI side bar's split into its changes (renderer/ai/changes.ts), and through the
 * tools (renderer/ai/tools.ts) on the real editor pane: the cursor, the selection and the held
 * place in words the edit leaves stay with them. As in the editor's ai-edit.test.ts, Node has no
 * document, so the view is stood in for.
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
    /** Several cursors or selections at once, each as [anchor, head]; `ranges` reads them as "from-to". */
    selectAll: (ranges: number[][]) => view().dispatch({ selection: EditorSelection.create(ranges.map(([a, b]) => EditorSelection.range(a!, b!))), userEvent: 'select' }),
    ranges: (): string[] => view().state.selection.ranges.map((r) => `${r.from}-${r.to}`),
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
    w.pane.holdPlace('turn');
    await w.edit('trust a', 'distrust a');
    expect((await w.insert('the ')).ok).toBe(true);
    expect(w.text()).toBe('We like the distrust a lot.\n');
    // what insert_at_cursor itself puts there is still followed by its next text
    const two = open('의 신뢰\n');
    two.select('의 '.length);
    two.pane.holdPlace('turn');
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

  it('is compared word by word, however long what is only added or only taken away', () => {
    const many = `of ${'very '.repeat(2500)}trust`;
    expect(changesOf(0, 'of trust', many).map((c) => [c.from, c.to, c.insert.slice(0, 10)])).toEqual([[3, 3, 'very very ']]);
    expect(changesOf(0, many, 'of trust').map((c) => [c.from, c.to, c.insert])).toEqual([[3, many.length - 5, '']]);
  });
});

// ---------------------------------------------------------------- the reviewer's measure

/** A fixed sequence of numbers below `n` (Park and Miller). */
function numbers(seed: number): (n: number) => number {
  let s = seed;
  return (n) => (s = (s * 48271) % 2147483647) % n;
}

type Kind = 'English' | 'Korean' | 'LaTeX';
const VOCABULARY: Record<Kind, string[]> = {
  English: 'the the the of of and a to in that we it for was is are were this with as by on not trust apology study results readers organizations data breach participants measured reported showed found effect model analysis scale items total significant higher lower after before response rate sample firms customers however also then only'.split(' '),
  Korean: '신뢰 신뢰를 신뢰성은 조직 조직의 사과 사과를 연구 결과 결과는 참여자 척도 측정 측정한 효과 효과가 유의한 나타났다 보였다 분석 데이터 유출 독자 우리는 그리고 또한 수 있다 높은 낮은 이 그 때 후 전 응답 표본 기업은 고객'.split(' '),
  LaTeX: 'the the of a results trust study we measured participants effect scale in and was for not organizations apology breach model rate only p d M SD'.split(' '),
};
/** Letters, digits and their marks: what the measure calls a word. */
const WORD_CHAR = /[\p{L}\p{N}\p{M}]/u;
const wordsOf = (text: string) => [...text.matchAll(/[\p{L}\p{N}\p{M}]+/gu)].map((m) => [m.index, m.index + m[0].length, m[0]] as const);

/** Some 90 words in sentences, lines and paragraphs; LaTeX with its commands, braces, ties, comments and formulas. */
function someText(kind: Kind, random: (n: number) => number): string {
  const word = (): string => VOCABULARY[kind][random(VOCABULARY[kind].length)]!;
  const capital = (w: string): string => w.charAt(0).toUpperCase() + w.slice(1);
  const marked = (w: string): string => {
    if (kind !== 'LaTeX' || random(8) > 0) return w;
    return [`\\textbf{${w}}`, `\\emph{${w}}`, `${w}~\\citep{smith2020}`, `${w} \\cite{lee2019}`, `$p < .05$ ${w}`, `${w} in Table~\\ref{tab:one}`, `\\item ${w}`, `${w} \\\\\n${w} & ${w}`][random(8)]!;
  };
  const sentence = (): string => {
    const words = Array.from({ length: 4 + random(9) }, word);
    if (kind !== 'Korean') words[0] = capital(words[0]!);
    return `${words.map((w, i) => `${marked(w)}${i < words.length - 1 && random(9) === 0 ? ',' : ''}`).join(' ')}.`;
  };
  const paragraph = (): string => Array.from({ length: 2 + random(3) }, sentence).reduce((all, s) => `${all}${random(3) === 0 ? '\n' : ' '}${s}`);
  const head = kind === 'LaTeX' ? `\\section{${capital(word())} ${word()}}\\label{sec:${word()}}\n% ${word()} ${word()}\n` : '';
  return `${head}${Array.from({ length: 3 }, paragraph).join('\n\n')}\n`;
}

/**
 * An edit of `text` that changes about one word in 30: another word for it, an ending or a
 * beginning added, the word taken away, or a word added before or behind it. With old_text and
 * new_text for edit_file, the whole text or a part around the changes, and the words that stay:
 * where each stood and where it stands now.
 */
function someEdit(kind: Kind, text: string, random: (n: number) => number) {
  const words = wordsOf(text);
  const other = (): string => VOCABULARY[kind][random(VOCABULARY[kind].length)]!;
  const endings = kind === 'Korean' ? ['성은', '를', '에서', '들'] : ['s', 'ed', 'ness', 'ing'];
  const beginnings = kind === 'Korean' ? ['비', '재'] : ['un', 're', 'dis'];
  const splices: Array<[number, number, string]> = [];
  const gone = new Set<number>();
  words.forEach(([from, to, was], i) => {
    if (random(30) > 0) return;
    // a command's name goes and comes with its backslash
    const start = text[from - 1] === '\\' ? from - 1 : from;
    const command = start < from;
    const how = command ? random(5) : random(6);
    const splice: [number, number, string] =
      how === 0 ? [from, to, other()]
      : how === 1 ? [from, to, was + endings[random(endings.length)]!]
      : how === 2 ? [from, to, beginnings[random(beginnings.length)]! + was]
      : how === 3 ? (text[to] === ' ' && !command ? [from, to + 1, ''] : text[start - 1] === ' ' ? [start - 1, to, ''] : [start, to, ''])
      : how === 4 ? [start, start, `${other()} `]
      : [to, to, ` ${other()}`];
    if (splices.length > 0 && splice[0] < splices[splices.length - 1]![1]) return;
    splices.push(splice);
    if (how < 4) gone.add(i);
  });
  if (splices.length === 0) return null;
  const now = [...splices].reverse().reduce((all, [from, to, insert]) => all.slice(0, from) + insert + all.slice(to), text);
  // (a word put in place of itself changes nothing)
  if (now === text) return null;
  const moved = (at: number): number => splices.reduce((n, [from, to, insert]) => (to <= at ? n + insert.length - (to - from) : n), at);
  const stay = words.flatMap(([from, to], i) => (gone.has(i) ? [] : [{ from, to, now: moved(from) }]));
  // the part that old_text is: around the changes, with none of the file at one end now and then
  let [a, b] = [0, text.length];
  if (random(4) > 0) {
    const [first, last] = [splices[0]![0], splices[splices.length - 1]![1]];
    a = Math.max(0, first - (random(3) === 0 ? 0 : random(60)));
    b = Math.min(text.length, last + (random(3) === 0 ? 0 : random(60)));
    // no line break at an end, which edit_file may refuse, and no word cut in two
    while (a > 0 && (text[a] === '\n' || (WORD_CHAR.test(text[a - 1]!) && WORD_CHAR.test(text[a] ?? '')))) a--;
    while (b < text.length && (text[b - 1] === '\n' || (WORD_CHAR.test(text[b - 1] ?? '') && WORD_CHAR.test(text[b]!)))) b++;
  }
  let [oldText, newText] = [text.slice(a, b), now.slice(a, b + now.length - text.length)];
  if (oldText === '' || text.indexOf(oldText) !== text.lastIndexOf(oldText)) [oldText, newText] = [text, now];
  return { oldText, newText, now, stay };
}

/** A place at a word that stands at from..to, as [anchor, head]. */
const PLACE = {
  'the cursor before': (from: number): [number, number] => [from, from],
  'the cursor behind': (_: number, to: number): [number, number] => [to, to],
  'the selection of': (from: number, to: number): [number, number] => [from, to],
  'the held place before': (from: number): [number, number] => [from, from],
};
type Check = keyof typeof PLACE;

/** How many words two lists have in common, in order, at most. */
function inCommon(a: readonly string[], b: readonly string[]): number {
  let row = new Int32Array(b.length + 1);
  for (const word of a) {
    const next = new Int32Array(b.length + 1);
    for (let j = 1; j <= b.length; j++) next[j] = word === b[j - 1] ? row[j - 1]! + 1 : Math.max(row[j]!, next[j - 1]!);
    row = next;
  }
  return row[b.length]!;
}

describe('the reviewer’s measure: 600 random edits, about one word in 30 changed', () => {
  it('gives the new text, one Undo the old one, and every word that stays keeps its cursors and its selection', async () => {
    const random = numbers(20261223);
    /** Places off their word although the texts say where it is, and edits that keep too few words. */
    const wrong: string[] = [];
    /** Places of words of which the texts cannot say that they stayed where the edit has them. */
    const unsaid: { doubled: string[]; other: string[] } = { doubled: [], other: [] };
    let edits = 0;
    let places = 0;
    while (edits < 600) {
      const kind = (['English', 'Korean', 'LaTeX'] as const)[edits % 3]!;
      const text = someText(kind, random);
      const made = someEdit(kind, text, random);
      if (!made) continue;
      edits++;
      const { oldText, newText, now, stay } = made;
      const w = open(text);
      /** The checks that have some place off; each of their places is then tried alone. */
      const off: Array<{ check: Check; words: typeof stay }> = [];
      for (const check of ['the cursor before', 'the cursor behind', 'the selection of'] as const) {
        w.selectAll(stay.map((s) => PLACE[check](s.from, s.to)));
        const result = await w.edit(oldText, newText);
        expect(result.ok, result.text).toBe(true);
        expect(w.text()).toBe(now);
        // (the mapping never changes the order of places, so the same set means each is right)
        const got = new Set(w.ranges());
        places += stay.length;
        if (!stay.every((s) => got.has(PLACE[check](s.now, s.now + s.to - s.from).join('-')))) off.push({ check, words: stay });
        w.undo();
        expect(w.text()).toBe(text);
      }
      expect(w.session()).toBe(text);
      // and the held place before a word that stays
      const some = stay[random(stay.length)]!;
      w.select(some.from);
      w.pane.holdPlace('turn');
      await w.edit(oldText, newText);
      expect(w.session()).toBe(now);
      places++;
      if (w.pane.heldPlace('turn')!.from !== some.now) off.push({ check: 'the held place before', words: [some] });
      // which word of the new text the edit keeps each old one as, or -1
      const [was, is] = [wordsOf(text), wordsOf(now)];
      const set = ChangeSet.of(changesOf(text.indexOf(oldText), oldText, newText), text.length);
      const kept = was.map(([from, to, word]) => is.findIndex((other) => other[0] === set.mapPos(from, 1) && other[1] === set.mapPos(to, -1) && other[2] === word));
      const [listA, listB] = [was.map((x) => x[2]), is.map((x) => x[2])];
      const most = inCommon(listA, listB);
      if (kept.filter((k) => k >= 0).length !== most) wrong.push(`${kind} ${edits}: ${kept.filter((k) => k >= 0).length} words are kept of ${most}`);
      for (const { check, words } of off) {
        for (const s of words) {
          const alone = open(text);
          alone.select(...PLACE[check](s.from, s.to));
          if (check === 'the held place before') alone.pane.holdPlace('turn');
          await alone.edit(oldText, newText);
          const held = check === 'the held place before' ? alone.pane.heldPlace('turn')! : null;
          const got = held ? `${held.from}-${held.to}` : alone.ranges()[0]!;
          if (got === PLACE[check](s.now, s.now + s.to - s.from).join('-')) continue;
          const i = was.findIndex(([from]) => from === s.from);
          const k = kept[i]!;
          // kept as an equal word elsewhere, it must be there exactly; not kept, a comparison
          // that keeps as many words must be able to do without it
          const excused = k >= 0 ? got === PLACE[check](is[k]![0], is[k]![1]).join('-') : inCommon(listA.toSpliced(i, 1), listB) === most;
          const said = `${kind} ${edits}: ${check} ${JSON.stringify(text.slice(s.from, s.to))}: ${JSON.stringify(text.slice(Math.max(0, s.from - 25), s.to + 25))} → ${JSON.stringify(now.slice(Math.max(0, s.now - 25), s.now + s.to - s.from + 25))}`;
          const j = is.findIndex(([from]) => from === s.now);
          const doubled = [was[i - 1], was[i + 1], is[j - 1], is[j + 1]].some((other) => other?.[2] === was[i]![2]);
          if (!excused) wrong.push(said);
          else unsaid[doubled ? 'doubled' : 'other'].push(said);
        }
      }
      for (const pane of panes) pane.dispose();
      panes = [];
    }
    console.log(`the measure: ${edits} edits, ${places} places of words that stay; misplaced: ${wrong.length}; where the texts cannot say: ${unsaid.doubled.length} at a doubled word, ${unsaid.other.length} elsewhere`);
    expect(wrong.slice(0, 8)).toEqual([]);
    expect(wrong).toHaveLength(0);
  }, 300_000);
});

describe('insert_at_cursor after the hard wrap has broken the selected lines anew', () => {
  it('replaces what stands there now', async () => {
    const w = open('We asked the students twice about it.\n');
    w.pane.setProjectWrap({ mode: 'fill', column: 30 });
    const selected = 'the students twice';
    w.select(w.at(selected), w.at(selected) + selected.length);
    w.pane.holdPlace('turn');
    // the user types earlier in the paragraph while the model works
    w.select(2);
    w.type(' then');
    const held = w.pane.heldPlace('turn')!;
    expect(w.text().slice(held.from, held.to)).toBe('the students\ntwice');
    expect(await w.insert('the pupils once')).toMatchObject({ ok: true });
    expect(w.text()).toBe('We then asked the pupils once about it.\n');
  });
});
