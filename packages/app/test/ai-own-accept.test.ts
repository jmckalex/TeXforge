/**
 * Accept on an edit of the side bar's that waited while the user went on typing (ai/own-edits.ts):
 * it puts in exactly the new text the suggestion shows, in place of exactly the text it was
 * suggested for, and if that cannot be done it changes nothing. Through the window link and its
 * notice, on the real editor pane. Made-up samples, and random ones with a fixed seed.
 */

import { TexEditorPane } from '@texforge/editor';
import { outsideSuggestion } from '@texforge/editor';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { insertPlace, type OwnHost, type OwnSide } from '../src/renderer/ai/own-edits.ts';
import { AssistantLink } from '../src/renderer/assistant-link.ts';
import type { Notice } from '../src/renderer/notices.ts';
import type { AssistantAnswer, AssistantRequest } from '../src/shared/assistant-api.ts';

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
      compositionStarted: false,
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
  return {
    ownerDocument: { createElement: () => element(), activeElement: null, defaultView: null },
    className: '', textContent: '', title: '', hidden: false, value: '', tabIndex: 0, id: '', label: '', dataset: {},
    offsetLeft: 0, offsetWidth: 0, scrollLeft: 0, scrollWidth: 0, clientWidth: 0,
    append() {}, replaceChildren() {}, setAttribute() {}, removeAttribute() {}, addEventListener() {}, contains: () => false, focus() {}, remove() {},
    attachShadow: () => element(),
  } as unknown as HTMLElement;
}

beforeEach(() => {
  vi.stubGlobal('document', { createElement: () => element() });
  vi.stubGlobal('Node', Object);
});
afterEach(() => vi.unstubAllGlobals());

/** A window with main.tex on screen, from..to selected (a cursor if they are the same) and held. */
function open(text: string, from: number, to = from, column?: number) {
  const pane = new TexEditorPane({ send: () => undefined, changed: () => undefined });
  pane.mount(element());
  pane.open({ path: 'main.tex', text, format: { encoding: 'utf-8', bom: false, eol: '\n', mixedEol: false }, stamp: { mtimeMs: 1, size: text.length }, roundTrips: true }, true);
  // (hard wrap is the pane's way unless told otherwise)
  pane.setProjectWrap(column === undefined ? { mode: 'soft' } : { mode: 'fill', column });
  pane.view!.dispatch({ selection: { anchor: from, head: to }, userEvent: 'select' });
  pane.holdPlace('t1');
  pane.holdPlace(insertPlace('t1'), true);
  const handlers = new Map<string, (payload: unknown) => void>();
  const answers: AssistantAnswer[] = [];
  const notices: Notice[] = [];
  const host: OwnHost = {
    files: () => [{ path: 'main.tex', size: 1, kind: 'tex' as const }],
    openFiles: () => pane.tabs(),
    front: () => pane.active,
    text: async (file) => pane.textOf(file),
    openText: (file) => pane.textOf(file),
    openQuietly: async () => true,
    buffer: (file) => pane.outsideState(file),
    editor: pane,
    stopped: () => false,
  };
  const side: OwnSide = { host: () => host, reviewing: () => {} };
  new AssistantLink({
    api: { on: (name: string, fn: (payload: unknown) => void) => { handlers.set(name, fn); return () => {}; }, assistant: { answer: (_nonce: string, a: AssistantAnswer) => void answers.push(a), disconnect: () => {} } } as never,
    editor: () => pane,
    bar: { append: () => {} } as unknown as HTMLElement,
    notice: (n) => void notices.push(n),
    closeNotice: () => {},
    snapshot: () => null,
    diagnostics: () => [],
    send: () => {},
    nextId: () => 1,
    changeEpoch: () => 0,
    readFile: async () => {
      throw new Error('not here');
    },
    sideBar: () => side,
  });
  const now = (): string => pane.textOf('main.tex')!;
  return {
    pane,
    now,
    /** Sends a request with review on; false if it is refused before anything is shown. */
    ask: async (r: Record<string, unknown>): Promise<boolean> => {
      handlers.get('assistant-request')!({ nonce: 'n', review: true, ...r, sideBar: { turn: 't1', own: true } } as unknown as AssistantRequest);
      await vi.waitFor(() => expect(notices.length + answers.length).toBeGreaterThan(0));
      return notices.length > 0;
    },
    /** The text with the suggestion made, as it is shown. */
    shown: (): string => {
      const changes = pane.outsideState('main.tex')!.state.field(outsideSuggestion, false)!.changes;
      return [...changes].reverse().reduce((t, c) => t.slice(0, c.from) + c.insert + t.slice(c.to), now());
    },
    /** What the user does while the suggestion waits: [from, to) replaced by `words`. */
    user: (from: number, to: number, words: string): void =>
      pane.view!.dispatch({ changes: { from, to, insert: words }, selection: { anchor: from + words.length }, userEvent: words === '' ? 'delete.backward' : words.length > 8 ? 'input.paste' : 'input.type' }),
    accept: async (): Promise<AssistantAnswer> => {
      notices[0]!.actions!.find((a) => a.label === 'Accept')!.run();
      await vi.waitFor(() => expect(answers.length).toBeGreaterThan(0));
      return answers[0]!;
    },
  };
}

const edit = (old: string, fresh: string) => ({ op: 'edit', file: 'main.tex', version: 0, edits: [{ old, new: fresh }] });

describe('Accept after the user typed into what the suggestion is about', () => {
  // [name, the text, the call, what is selected or where the cursor is, what the user does: [at, taken, words]]
  const changed: Array<[string, string, Record<string, unknown>, string, Array<[string, number, string]>]> = [
    ['a number typed over', 'We measured trust in 40 people.\n', edit('trust in 40 people', 'trust in 42 people'), '', [['40', 2, '30']]],
    ['a digit retyped', 'We measured trust in 40 people.\n', edit('trust in 40 people', 'trust in 42 people'), '', [['40', 1, ''], ['0 people', 0, '3']]],
    ['a p value', 'The effect was clear, p = .04, in both waves.\n', edit('p = .04,', 'p = .004,'), '', [['.04', 3, '.05']]],
    ['a word added where the rewrite drops one', 'The effect was very large and very robust.\n', { op: 'replace-selection', expected: 'The effect was very large and very robust.', text: 'The effect was large and robust.' }, 'The effect was very large and very robust.', [['very large', 0, 'not ']]],
    ['a table row renamed', 'alpha & 10 \\\\\nbeta & 20 \\\\\n', edit('alpha & 10', 'alpha & 11'), '', [['alpha', 5, 'gamma']]],
    ['the paragraph of the cursor deleted', 'One stays.\n\nWe asked them twice.\n\nThree stays.\n', { op: 'insert', text: ' Each answered alone.' }, 'We asked them twice.|', [['We asked', 22, '']]],
    ['a sentence rewritten', 'We measured trust. It was high.\n', edit('We measured trust.', 'We measured trust twice.'), '', [['We measured', 17, 'We never measured loyalty']]],
    ['a digit typed behind the stretch', 'It was p = .04\n', edit('p = .04', 'p = .004'), '', [['.04', 0, ''], ['\n', 0, '5']]],
    ['a digit typed before the stretch', 'It took 20 days.\n', edit('20 days', '30 days'), '', [['20', 0, '1']]],
    ['a decimal typed behind a number', 'We had 40 of them.\n', edit('had 40', 'had 42'), '', [[' of', 0, '.5']]],
    ['a letter typed at the cursor, into which the new text would run', 'We measured trust and more.\n', { op: 'insert', text: ' a lot' }, 'We measured trust|', [[' and', 0, 'ing']]],
    ['Korean typed behind the stretch', '참가자가 설문에 답했다.\n', edit('설문', '면담'), '', [['에 답', 0, '지']]],
  ];
  it.each(changed)('changes nothing: %s', async (_name, text, call, held, does) => {
    const cursor = held.endsWith('|');
    const from = held === '' ? text.length : text.indexOf(held.replace('|', '')) + (cursor ? held.length - 1 : 0);
    const w = open(text, from, held === '' || cursor ? from : from + held.length);
    expect(await w.ask(call)).toBe(true);
    for (const [at, taken, words] of does) w.user(w.now().indexOf(at), w.now().indexOf(at) + taken, words);
    const before = w.now();
    const a = await w.accept();
    expect(w.now()).toBe(before);
    expect(a.ok ? '' : a.error).toBe('The user accepted, but the text the edit replaces had changed meanwhile, so nothing was made; read the buffer again.');
  });

  const made: Array<[string, string, Record<string, unknown>, string, Array<[string, number, string]>, string]> = [
    ['a new sentence typed behind it, after a space', 'We asked them.\n', edit('asked them.', 'asked them twice.'), '', [['\n', 0, ' Then we left.']], 'We asked them twice. Then we left.\n'],
    ['a new line typed behind it', 'We had 40\n', edit('had 40', 'had 42'), '', [['\n', 0, '\n2 more.']], 'We had 42\n2 more.\n'],
    ['typing before and after, away from it', 'One. We had 40 of them. Three.\n', edit('had 40', 'had 42'), '', [['One', 0, 'Now: '], ['Three', 5, 'Four']], 'Now: One. We had 42 of them. Four.\n'],
    ['a word typed at the cursor after a space', 'We asked them.\n', { op: 'insert', text: ' Twice.' }, 'We asked them.|', [['\n', 0, ' Then we left.']], 'We asked them. Twice. Then we left.\n'],
  ];
  it.each(made)('is made: %s', async (_name, text, call, held, does, expected) => {
    const from = held === '' ? 0 : text.indexOf(held.replace('|', '')) + held.length - 1;
    const w = open(text, from);
    expect(await w.ask(call)).toBe(true);
    for (const [at, taken, words] of does) w.user(w.now().indexOf(at), w.now().indexOf(at) + taken, words);
    const a = await w.accept();
    expect(a.ok, JSON.stringify(a)).toBe(true);
    expect(w.now()).toBe(expected);
  });

  const PUT_BACK = 'We measured trust in 40 people.\nIt was high.\n';
  it.each([
    ['edit_buffer', 'trust in 40 people', edit('trust in 40 people', 'trust in 42 people'), 'We measured trust in 42 people.\nIt was high.\n'],
    ['replace_selection', 'We measured trust in 40 people.', { op: 'replace-selection', expected: 'We measured trust in 40 people.', text: 'We measured trust in 42 people.' }, 'We measured trust in 42 people.\nIt was high.\n'],
  ])('is made where the user changed the text and put it back: %s', async (_name, old, call, expected) => {
    const { undo } = await import('@codemirror/commands');
    type W = ReturnType<typeof open>;
    const undone = (w: W): void => void undo({ state: w.pane.view!.state, dispatch: (tr) => w.pane.view!.dispatch(tr) });
    const [from, at] = [PUT_BACK.indexOf(old), PUT_BACK.indexOf('40')];
    const to = from + old.length;
    const ways: Array<[string, (w: W) => void]> = [
      ['a letter typed, and Undo', (w) => (w.user(at, at, 'x'), undone(w))],
      ['a letter typed and deleted', (w) => (w.user(at, at, 'x'), w.user(at, at + 1, ''))],
      // (at its edges, or all of it: the held place is then shorter than the text)
      ['its end deleted, and Undo', (w) => (w.user(to - 3, to, ''), undone(w))],
      ['its start deleted, and Undo', (w) => (w.user(from, from + 3, ''), undone(w))],
      ['all of it deleted, and Undo', (w) => (w.user(from, to, ''), undone(w))],
      ['its end cut and pasted', (w) => (w.user(to - 3, to, ''), w.user(to - 3, to - 3, old.slice(-3)))],
      ['all of it cut and pasted', (w) => (w.user(from, to, ''), w.user(from, from, old))],
    ];
    for (const [how, change] of ways) {
      const w = open(PUT_BACK, 0, PUT_BACK.indexOf('\n'));
      expect(await w.ask(call)).toBe(true);
      change(w);
      expect(w.now(), how).toBe(PUT_BACK);
      const a = await w.accept();
      expect(a.ok, `${how}: ${JSON.stringify(a)}`).toBe(true);
      expect(w.now(), how).toBe(expected);
    }
  });

  const WRAPPED = 'We asked the pupils about the\nharbour and the tides and the\nmoon in two waves.\n';
  it.each([
    ['replace_selection', { op: 'replace-selection', expected: 'harbour and the tides and the\nmoon', text: 'harbour, the tides, and the moon' }, 'harbour, the tides, and the moon'],
    ['edit_buffer', edit('harbour and the tides', 'harbour, its tides'), 'harbour, its tides and the moon'],
  ])('is made where the hard wrap has broken the paragraph anew: %s, as one step of Undo', async (_name, call, expected) => {
    const from = WRAPPED.indexOf('harbour');
    const w = open(WRAPPED, from, WRAPPED.indexOf(' in two'), 30);
    expect(await w.ask(call)).toBe(true);
    w.user(WRAPPED.indexOf('pupils'), WRAPPED.indexOf('pupils'), 'many young ');
    const before = w.now();
    expect(before).not.toContain('harbour and the tides and the\nmoon');
    const a = await w.accept();
    expect(a.ok, JSON.stringify(a)).toBe(true);
    expect(w.now().replace(/\s+/g, ' ')).toContain(expected);
    const { undo } = await import('@codemirror/commands');
    undo({ state: w.pane.view!.state, dispatch: (tr) => w.pane.view!.dispatch(tr) });
    expect(w.now()).toBe(before);
  });
});

// ---------------------------------------------------------------- random

let seed = 0;
const rnd = (): number => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const int = (n: number): number => Math.floor(rnd() * n);
const pick = <T>(list: readonly T[]): T => list[int(list.length)]!;

const SENTENCES = [
  'We measured trust in 40 people.',
  'The effect was very large and robust.',
  'It held, p = .04, in both waves.',
  'Most answers came within 2 weeks \\cite{kim2019}.',
  '결과는 두 번째 조사에서 더 컸다.',
  '참가자 120명이 설문에 답했다.',
  'Table~\\ref{tab:one} gives 3.5 as the mean.',
  'As \\textcite{lee2020} wrote, little changed.',
  '신뢰는 여전히 \\emph{중요}하다.',
];
/** Rows of a table (without its environment: the pane renames an \end with its \begin). */
const ROWS = 'alpha & 10 \\\\\nbeta & 20 \\\\\n신뢰 & 4.2 \\\\';
const WORDS = ['trust', 'loyalty', 'small', '42', '.004', '7', '설문지', '신뢰', 'all', 'not'];

function paragraphs(tables: boolean): string {
  const out: string[] = [];
  for (let p = 0, n = 2 + int(3); p < n; p++) {
    if (tables && rnd() < 0.2) out.push(ROWS);
    else out.push(Array.from({ length: 1 + int(3) }, () => pick(SENTENCES)).join(' '));
  }
  return `${out.join('\n\n')}\n`;
}

const tokens = (text: string): Array<[number, number]> => [...text.matchAll(/\\[A-Za-z]+(\{[^{}]*\})?|\p{L}+|\p{N}+|\s+|./gu)].map((m) => [m.index, m.index + m[0].length]);
const flat = (text: string): string => text.replace(/\s+/g, (run) => (run.split('\n').length > 2 ? '¶' : ' '));
const word = (s: string | undefined): boolean => s !== undefined && /[\p{L}\p{N}]/u.test(s);

/** A stretch of some words, which the file holds once. */
function stretch(text: string): [number, number] | null {
  const all = tokens(text);
  for (let tries = 0; tries < 20; tries++) {
    const i = int(all.length);
    const j = Math.min(all.length - 1, i + int(rnd() < 0.3 ? 20 : 7));
    let [from, to] = [all[i]![0], all[j]![1]];
    from += text.slice(from, to).length - text.slice(from, to).trimStart().length;
    to = from + text.slice(from, to).trimEnd().length;
    const old = text.slice(from, to);
    if (old !== '' && !old.includes('\n\n') && text.indexOf(old) === from && text.indexOf(old, from + 1) < 0) return [from, to];
  }
  return null;
}

/** `old` with a word or a number exchanged, added or taken out. */
function rewritten(old: string): string {
  const found = [...old.matchAll(/\p{L}+|\p{N}+/gu)];
  const m = found.length > 0 ? pick(found) : null;
  const how = int(3);
  if (m && how === 0) return old.slice(0, m.index) + pick(WORDS) + old.slice(m.index + m[0].length);
  if (m && how === 1 && found.length > 1) return (old.slice(0, m.index) + old.slice(m.index + m[0].length)).trim();
  return `${old} ${pick(WORDS)}`;
}

type Tool = 'edit' | 'replace' | 'insert';

/**
 * One sample: a suggestion, then one or two things the user does, then Accept. What is right is
 * known from how it was made: `refuse` where they reached into the stretch, or typed a letter or
 * digit straight at an end of it that the old or the new text would run into; `accept` where they
 * did not; `either` where they took text away right beside it, or typed punctuation there.
 *
 * The hard wrap moves line breaks and blanks about, so places are kept as counts of the other
 * characters before them.
 */
async function sample(tool: Tool, wrap: boolean): Promise<{ right: 'accept' | 'refuse' | 'either'; wrong: string | null; accepted: boolean } | null> {
  const text = paragraphs(!wrap);
  let from: number;
  let to: number;
  let call: Record<string, unknown>;
  if (tool === 'insert') {
    // behind a sentence, or behind a word within one
    const places = [...text.matchAll(/[.?!](?=\s)|[\p{L}\p{N}](?= )/gu)].map((m) => m.index + 1);
    if (places.length === 0) return null;
    from = to = pick(places);
    call = { op: 'insert', text: pick([' It was seen twice.', ' 다시 물었다.', ' \\citet{park2021} agrees.', ' as before', ' 이번에도', ' in 12 of 40']) };
  } else {
    const found = stretch(text);
    if (!found) return null;
    [from, to] = found;
    const old = text.slice(from, to);
    const fresh = rewritten(old);
    if (fresh === old) return null;
    call = tool === 'edit' ? edit(old, fresh) : { op: 'replace-selection', expected: old, text: fresh };
  }
  const w = open(text, from, to, wrap ? 30 + int(30) : undefined);
  if (!(await w.ask(call))) return null;
  const shown = w.shown();
  const fresh = shown.slice(from, to + shown.length - text.length);
  const old = text.slice(from, to);

  const marks = (s: string): number => s.replace(/\s/g, '').length;
  // where the n-th character that is no blank begins, or ends
  const begins = (s: string, n: number): number => [...s.matchAll(/\S/g)][n]?.index ?? s.length;
  const ends = (s: string, n: number): number => (n === 0 ? 0 : [...s.matchAll(/\S/g)][n - 1]!.index + 1);
  const typed: boolean[] = Array.from({ length: marks(text) }, () => false);
  let [first, last] = [marks(text.slice(0, from)), marks(text.slice(0, to))];
  // (a cursor is where the editor holds it: blanks may be on either side of it)
  const cursor = (): number => w.pane.heldPlace(insertPlace('t1'))!.from;
  const at = (s: string): [number, number] => (old === '' ? [cursor(), cursor()] : [begins(s, first), ends(s, last)]);
  let reached = false;
  let beside = false;
  const done: string[] = [];
  for (let k = 0, n = 1 + int(2); k < n; k++) {
    const now = w.now();
    const [a, b] = at(now);
    const where = pick(['inside', 'start', 'end', 'before', 'after'] as const);
    let p = where === 'inside' ? (b - a > 1 ? a + 1 + int(b - a - 1) : a) : where === 'start' ? a : where === 'end' ? b : where === 'before' ? int(a + 1) : b + int(now.length - b + 1);
    let q = p;
    let words = '';
    const what = pick(['type', 'type', 'delete', 'paste'] as const);
    if (what === 'type') words = pick(['5', 'x', '가', ' and', ' ', '\n', '.', ',', '0', 's', ' New one.']);
    else if (what === 'paste') words = pick([' Pasted as it was.', 'Pasted first. ', '붙여 넣은 말이다.']);
    else {
      const size = 1 + int(where === 'inside' ? 4 : 6);
      if (where === 'end' || (where === 'inside' && rnd() < 0.5)) q = Math.min(now.length, p + size);
      else p = Math.max(0, p - size);
      if (p === q) continue;
    }
    const [index, gone, grown] = [marks(now.slice(0, p)), marks(now.slice(p, q)), marks(words)];
    w.user(p, q, words);
    done.push(`${where} [${p},${q}) ${JSON.stringify(words)}`);
    typed.splice(index, gone, ...Array.from({ length: grown }, () => true));
    const empty = old === '';
    const behind = (p === q && empty && p === a) || p >= b;
    if (behind) {
      beside ||= p === b && (words === '' || /^[.,]/.test(words));
    } else if (q <= a) {
      beside ||= q === a && (words === '' || /[.,]$/.test(words));
      first += grown - gone;
      last += grown - gone;
    } else if (empty ? p < a && q > a : p < b && q > a) {
      reached = true;
      last = Math.max(first, last + grown - gone);
    }
  }
  const before = w.now();
  const [a, b] = at(before);
  const word1 = (i: number): boolean => word(before[i]) && typed[marks(before.slice(0, i))] === true;
  const runs = (word1(a - 1) && (word(old[0]) || word(fresh[0]))) || (word1(b) && (word(old.at(-1)) || word(fresh.at(-1))));
  const expected = reached || runs ? 'refuse' : beside ? 'either' : 'accept';

  await w.accept();
  const after = w.now();
  const same = wrap ? (x: string, y: string) => flat(x) === flat(y) : (x: string, y: string) => x === y;
  const unchanged = after === before;
  const replaced = same(after, before.slice(0, a) + fresh + before.slice(b));
  const reads = !reached && same(before.slice(a, b), old);
  const ok = expected === 'refuse' ? unchanged : expected === 'accept' ? replaced : unchanged || (replaced && reads);
  w.pane.dispose();
  return {
    right: expected,
    accepted: !unchanged,
    wrong: ok ? null : `${tool} wrap=${wrap} expected ${expected}: ${JSON.stringify(text)} call=${JSON.stringify(call)} user=${done.join('; ')} before=${JSON.stringify(before)} after=${JSON.stringify(after)}`,
  };
}

describe('Accept after random typing', () => {
  it.each([
    ['edit', false],
    ['edit', true],
    ['replace', false],
    ['replace', true],
    ['insert', false],
    ['insert', true],
  ] as const)('puts in the new text for what it was suggested for, or nothing: %s, hard wrap %s', async (tool, wrap) => {
    seed = 20261224 + (wrap ? 1 : 0) + tool.length * 10;
    const counts = { samples: 0, accept: 0, refuse: 0, either: 0, accepted: 0 };
    const wrong: string[] = [];
    while (counts.samples < 120) {
      const s = await sample(tool, wrap);
      if (s === null) continue;
      counts.samples++;
      counts[s.right]++;
      if (s.accepted) counts.accepted++;
      if (s.wrong !== null) wrong.push(s.wrong);
    }
    console.log(`${tool} wrap=${wrap}`, JSON.stringify(counts), `wrong: ${wrong.length}`);
    expect(wrong.length, wrong.sort((x, y) => x.length - y.length).slice(0, 4).join('\n\n')).toBe(0);
    // both kinds of sample are there
    expect(counts.accept).toBeGreaterThan(20);
    expect(counts.refuse).toBeGreaterThan(tool === 'insert' ? 5 : 20);
  }, 60_000);
});
