/**
 * The window link's part in the AI side bar's requests (renderer/assistant-link.ts): which of them
 * go the side bar's way (ai/own-edits.ts), the review of its edits with the notice and its buttons,
 * what takes a suggestion away, and the status bar's line. On the real editor pane; Node has no
 * document, so the view and the few elements the link makes are stood in for.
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

interface Element {
  children: unknown[];
  textContent: string;
  title: string;
  hidden: boolean;
  attributes: Record<string, string>;
}

function element(): HTMLElement {
  const el = {
    ownerDocument: { createElement: () => element(), activeElement: null, defaultView: null },
    className: '', textContent: '', title: '', hidden: false, value: '', tabIndex: 0, id: '', label: '', dataset: {},
    offsetLeft: 0, offsetWidth: 0, scrollLeft: 0, scrollWidth: 0, clientWidth: 0,
    children: [] as unknown[],
    attributes: {} as Record<string, string>,
    append(...more: unknown[]) {
      el.children.push(...more);
    },
    setAttribute(name: string, value: string) {
      el.attributes[name] = value;
    },
    replaceChildren() {}, removeAttribute() {}, addEventListener() {}, contains: () => false, focus() {}, remove() {},
    attachShadow: () => element(),
  };
  return el as unknown as HTMLElement;
}

const FORMAT = { encoding: 'utf-8', bom: false, eol: '\n', mixedEol: false } as const;
const panes: TexEditorPane[] = [];

beforeEach(() => {
  vi.stubGlobal('document', { createElement: () => element() });
  // (dom.ts appends an element as it is, and anything else as text)
  vi.stubGlobal('Node', Object);
});

afterEach(() => {
  vi.unstubAllGlobals();
  for (const pane of panes.splice(0)) pane.dispose();
});

const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

/** A window: main.tex on screen with its cursor at the end of "One two.", other.tex in a tab. */
function open() {
  let linked: AssistantLink | undefined;
  const pane = new TexEditorPane({ send: () => undefined, changed: () => linked?.tabsChanged() });
  panes.push(pane);
  pane.mount(element());
  // (two paragraphs, so that no hard wrap joins the lines when the user types)
  const files = { 'main.tex': 'One two.\n\nThree.\n', 'other.tex': 'Four five.\n' };
  for (const [path, text] of Object.entries(files).reverse()) pane.open({ path, text, format: FORMAT, stamp: { mtimeMs: 1, size: text.length }, roundTrips: true }, true);
  pane.view!.dispatch({ selection: { anchor: 'One two.'.length }, userEvent: 'select' });
  pane.holdPlace('t1');
  pane.holdPlace(insertPlace('t1'), true);

  const handlers = new Map<string, (payload: unknown) => void>();
  const answers = new Map<string, AssistantAnswer>();
  const notices: Notice[] = [];
  const closed: string[] = [];
  const reviewing: Array<[string, string | null]> = [];
  let running = true;
  const host: OwnHost = {
    files: () => [...Object.keys(files), '.latexmkrc'].map((path) => ({ path, size: 1, kind: 'tex' as const })),
    openFiles: () => pane.tabs(),
    front: () => pane.active,
    text: async (file) => pane.textOf(file),
    openText: (file) => pane.textOf(file),
    openQuietly: async () => true,
    buffer: (file) => pane.outsideState(file),
    editor: pane,
    highlight: (file, ranges) => void pane.applyOutside(file, {}, ranges),
    stopped: () => !running,
  };
  const side: OwnSide = { host: () => host, reviewing: (turn, file) => void reviewing.push([turn, file]) };
  let indicator!: Element;
  const link = new AssistantLink({
    api: {
      on: (name: string, fn: (payload: unknown) => void) => {
        handlers.set(name, fn);
        return () => {};
      },
      assistant: { answer: (nonce: string, a: AssistantAnswer) => void answers.set(nonce, a), disconnect: () => {} },
    } as never,
    editor: () => pane,
    bar: { append: (el: unknown) => void (indicator = el as Element) } as unknown as HTMLElement,
    notice: (n) => void notices.push(n),
    closeNotice: (id) => void closed.push(id),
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
  linked = link;
  let nonces = 0;
  /** A request as main sends it: the side bar's, with its own tools' rules unless said otherwise. */
  const send = (r: Record<string, unknown>, from: 'own' | 'mcp' | 'another' = 'own', review = false): string => {
    const nonce = `n${++nonces}`;
    handlers.get('assistant-request')!({ nonce, review, ...r, ...(from === 'another' ? {} : { sideBar: { turn: 't1', own: from === 'own' } }) } as unknown as AssistantRequest);
    return nonce;
  };
  const answer = async (nonce: string): Promise<AssistantAnswer> => {
    await vi.waitFor(() => expect(answers.has(nonce)).toBe(true));
    return answers.get(nonce)!;
  };
  const version = (file: string): number => pane.outsideState(file)!.version;
  return {
    pane,
    link,
    send,
    answer,
    answers,
    notices,
    closed,
    reviewing,
    version,
    /** The last notice shown, and what its button `label` does. */
    notice: (): Notice => notices.at(-1)!,
    press: (label: string, hadKeyboard = false): void => notices.at(-1)!.actions!.find((a) => a.label === label)!.run(hadKeyboard),
    buttons: (): string[] => notices.at(-1)!.actions!.map((a) => a.label),
    suggestion: (file = 'main.tex') => pane.outsideState(file)!.state.field(outsideSuggestion, false) ?? null,
    text: (file = 'main.tex') => pane.textOf(file)!,
    edit: (file: string, old: string, fresh: string, from: 'own' | 'mcp' | 'another' = 'own', more: Record<string, unknown> = {}) =>
      send({ op: 'edit', file, version: version(file), edits: [{ old, new: fresh }], ...more }, from, true),
    connect: (...clients: string[]) => handlers.get('assistant-state')!({ clients }),
    access: (access: { state: string; ok: boolean }) => handlers.get('ai-access')!(access),
    stop: () => void (running = false),
    indicator: () => indicator,
  };
}

const value = (a: AssistantAnswer): Record<string, unknown> => {
  expect(a.ok, JSON.stringify(a)).toBe(true);
  return (a.ok ? a.result : {}) as Record<string, unknown>;
};
const refusal = (a: AssistantAnswer): string => {
  expect(a.ok, JSON.stringify(a)).toBe(false);
  return a.ok ? '' : a.error;
};

describe('the side bar’s requests', () => {
  it('go the side bar’s way while its tools are its own, and the original’s way with mcp and from another assistant', async () => {
    const w = open();
    // the side bar's rules refuse a hidden file; the original's way only knows what is open
    expect(refusal(await w.answer(w.send({ op: 'read', file: '.latexmkrc' })))).toBe('.latexmkrc is hidden, so the side bar does not read it; tell the user.');
    for (const from of ['mcp', 'another'] as const) expect(refusal(await w.answer(w.send({ op: 'read', file: '.latexmkrc' }, from))), from).toBe('.latexmkrc is not open in the window.');
    expect(value(await w.answer(w.send({ op: 'read' })))).toMatchObject({ file: 'main.tex', shown: true, text: 'One two.\n\nThree.\n' });
    // the held place, not the cursor of the moment
    w.pane.view!.dispatch({ selection: { anchor: 0 }, userEvent: 'select' });
    expect(value(await w.answer(w.send({ op: 'insert', text: ' Six.' })))).toMatchObject({ outcome: 'applied', now_reads: '     1| One two. Six.' });
    expect(w.text()).toBe('One two. Six.\n\nThree.\n');
    // the original's way inserts at the cursor
    expect(value(await w.answer(w.send({ op: 'insert', text: 'Then ' }, 'mcp')))).toMatchObject({ outcome: 'applied' });
    expect(w.text()).toBe('Then One two. Six.\n\nThree.\n');
  });

  it('reach nothing once the answer is over, or with no side bar', async () => {
    const w = open();
    w.stop();
    expect(refusal(await w.answer(w.send({ op: 'insert', text: ' Six.' })))).toBe('Stopped by the user.');
    expect(w.text()).toBe('One two.\n\nThree.\n');
  });
});

describe('the review of the side bar’s edits', () => {
  it('shows the notice and the suggestion, and makes the edit on Accept', async () => {
    const w = open();
    const n = w.edit('main.tex', 'two', 'zwei');
    await vi.waitFor(() => expect(w.notices).toHaveLength(1));
    expect(w.notice()).toMatchObject({ id: 'assistant-suggestion', text: 'The AI side bar suggests an edit in main.tex.', sticky: true });
    expect(w.buttons()).toEqual(['Accept', 'Reject', 'Show']);
    expect(w.suggestion()).not.toBeNull();
    expect(w.reviewing).toEqual([['t1', 'main.tex']]);
    expect(w.text()).toBe('One two.\n\nThree.\n');
    w.press('Accept');
    expect(value(await w.answer(n))).toMatchObject({ outcome: 'accepted by the user', lines: [{ from: 1, to: 1 }] });
    expect(w.text()).toBe('One zwei.\n\nThree.\n');
    expect(w.suggestion()).toBeNull();
    expect(w.closed.includes('assistant-suggestion')).toBe(true);
    expect(w.reviewing.at(-1)).toEqual(['t1', null]);
  });

  it('leaves the file on screen for an edit in another, with a button Show that brings it there', async () => {
    const w = open();
    const n = w.edit('other.tex', 'five', 'fünf');
    await vi.waitFor(() => expect(w.notices).toHaveLength(1));
    expect(w.notice().text).toBe('The AI side bar suggests an edit in other.tex.');
    expect(w.buttons()).toEqual(['Accept', 'Reject', 'Show']);
    expect(w.pane.active).toBe('main.tex');
    w.press('Show');
    expect(w.pane.active).toBe('other.tex');
    expect(w.suggestion('other.tex')).not.toBeNull();
    w.press('Reject');
    expect(value(await w.answer(n))).toEqual({ file: 'other.tex', outcome: 'rejected by the user: nothing was changed' });
    expect(w.text('other.tex')).toBe('Four five.\n');
    expect(w.suggestion('other.tex')).toBeNull();
  });

  it('accepts an edit where the text is now, and not at all once it has changed', async () => {
    const w = open();
    const first = w.edit('main.tex', 'two', 'zwei');
    await vi.waitFor(() => expect(w.notices).toHaveLength(1));
    w.pane.view!.dispatch({ changes: { from: 0, insert: 'Now: ' }, userEvent: 'input.type' });
    w.press('Accept');
    value(await w.answer(first));
    expect(w.text()).toBe('Now: One zwei.\n\nThree.\n');

    const second = w.edit('main.tex', 'Three', 'Drei');
    await vi.waitFor(() => expect(w.notices).toHaveLength(2));
    w.pane.view!.dispatch({ changes: { from: w.text().indexOf('ree'), insert: 'x' }, userEvent: 'input.type' });
    w.press('Accept');
    expect(refusal(await w.answer(second))).toBe('The user accepted, but the text the edit replaces had changed meanwhile, so nothing was made; read the buffer again.');
    expect(w.text()).toBe('Now: One zwei.\n\nThxree.\n');
  });

  it('is taken away by withdraw (Stop, a new conversation, another project), with mcp too', async () => {
    const w = open();
    for (const [from, words] of [['own', 'Stopped by the user.'], ['mcp', null]] as const) {
      const n = w.edit('main.tex', 'two', 'zwei', from);
      await vi.waitFor(() => expect(w.suggestion()).not.toBeNull());
      w.link.withdraw();
      const a = await w.answer(n);
      if (words) expect(refusal(a)).toBe(words);
      else expect(value(a)).toMatchObject({ outcome: 'rejected by the user: nothing was changed' });
      expect(w.suggestion(), from).toBeNull();
      expect(w.text()).toBe('One two.\n\nThree.\n');
    }
  });

  it('stays when not decided in time, and may be accepted still', async () => {
    const w = open();
    const n = w.edit('main.tex', 'two', 'zwei', 'own', { timeoutMs: 0 });
    expect(value(await w.answer(n))).toEqual({ file: 'main.tex', outcome: 'still waiting for the user: the suggestion is shown in the editor; read the buffer later to see whether it was accepted' });
    expect(w.suggestion()).not.toBeNull();
    expect(w.closed.includes('assistant-suggestion')).toBe(false);
    expect(w.reviewing.at(-1)).toEqual(['t1', null]);
    // the answer may be over by now
    w.stop();
    w.press('Accept');
    expect(w.text()).toBe('One zwei.\n\nThree.\n');
    expect(w.suggestion()).toBeNull();
  });

  it('gives way to a newer suggestion, of the side bar’s or of another assistant’s', async () => {
    const w = open();
    const first = w.edit('main.tex', 'two', 'zwei');
    await vi.waitFor(() => expect(w.notices).toHaveLength(1));
    w.connect('AI side bar', 'Claude Code');
    const second = w.edit('main.tex', 'Three', 'Drei', 'another');
    expect(value(await w.answer(first))).toEqual({ file: 'main.tex', outcome: 'withdrawn: a newer suggestion took its place' });
    await vi.waitFor(() => expect(w.notices).toHaveLength(3));
    // the user is told that the side bar's is gone
    expect(w.notices[1]).toMatchObject({ id: 'assistant-replaced', text: 'A newer suggestion has replaced the one in main.tex. Nothing was changed there.', timeoutMs: 15_000 });
    // named after the assistant that is not the side bar
    expect(w.notice().text).toBe('Claude Code suggests an edit in main.tex.');
    // another assistant's stays at the side bar's Stop
    w.link.withdraw();
    expect(w.suggestion()).not.toBeNull();
    expect(w.answers.has(second)).toBe(false);
    w.press('Reject');
    expect(value(await w.answer(second))).toMatchObject({ outcome: 'rejected by the user: nothing was changed' });
  });

  it('goes on when the side bar’s server ends, and goes when the AI may not work in the project any more', async () => {
    for (const from of ['own', 'mcp'] as const) {
      const w = open();
      w.connect('AI side bar');
      const n = w.edit('main.tex', 'two', 'zwei', from);
      await vi.waitFor(() => expect(w.notices).toHaveLength(1));
      // (main ends an idle server: it is not needed to accept)
      w.connect();
      expect(w.suggestion(), from).not.toBeNull();
      w.press('Accept');
      expect(value(await w.answer(n))).toMatchObject({ outcome: 'accepted by the user' });
      expect(w.text()).toBe('One zwei.\n\nThree.\n');

      const second = w.edit('main.tex', 'zwei', 'two', from);
      await vi.waitFor(() => expect(w.suggestion()).not.toBeNull());
      w.access({ state: 'ok', ok: true });
      expect(w.suggestion(), from).not.toBeNull();
      w.access({ state: 'not-asked', ok: false });
      expect(value(await w.answer(second))).toMatchObject({ outcome: 'rejected by the user: nothing was changed' });
      expect(w.suggestion()).toBeNull();
    }
  });

  it('of another assistant goes when every assistant is let go (Disconnect), as before', async () => {
    const w = open();
    w.connect('Claude Code');
    const n = w.edit('main.tex', 'two', 'zwei', 'another');
    await vi.waitFor(() => expect(w.notices).toHaveLength(1));
    expect(w.buttons()).toEqual(['Accept', 'Reject']);
    w.access({ state: 'denied', ok: false });
    expect(w.suggestion()).not.toBeNull();
    w.connect();
    expect(value(await w.answer(n))).toMatchObject({ outcome: 'rejected by the user: nothing was changed' });
    expect(w.suggestion()).toBeNull();
  });

  it('of one answer goes with that answer, not with another', async () => {
    const w = open();
    for (const from of ['own', 'mcp'] as const) {
      const n = w.edit('main.tex', 'two', 'zwei', from);
      await vi.waitFor(() => expect(w.suggestion()).not.toBeNull());
      w.link.withdraw('t2');
      expect(w.suggestion(), from).not.toBeNull();
      w.link.withdraw('t1');
      await w.answer(n);
      expect(w.suggestion(), from).toBeNull();
    }
  });
});

describe('Accept that changes nothing', () => {
  const NOT_MADE = 'Nothing was changed: the text in main.tex is no longer as it was when the AI suggested its edit.';

  it('tells the user in a notice that goes by itself, whether or not the model still waits', async () => {
    for (const from of ['own', 'mcp', 'another'] as const) {
      for (const timeoutMs of [undefined, 0]) {
        const w = open();
        const n = w.edit('main.tex', 'two', 'zwei', from, timeoutMs === undefined ? {} : { timeoutMs });
        await vi.waitFor(() => expect(w.notices).toHaveLength(1));
        if (timeoutMs === 0) await w.answer(n);
        w.pane.view!.dispatch({ changes: { from: 5, insert: 'x' }, userEvent: 'input.type' });
        w.press('Accept');
        const a = await w.answer(n);
        if (timeoutMs !== 0) expect(refusal(a)).toMatch(/had changed meanwhile/);
        expect(w.notice(), `${from} ${timeoutMs}`).toMatchObject({ id: 'assistant-not-made', text: NOT_MADE });
        expect(w.notice().timeoutMs).toBeGreaterThan(0);
        expect(w.notice().sticky).toBeUndefined();
        expect(w.suggestion()).toBeNull();
        expect(w.closed.includes('assistant-suggestion')).toBe(true);
        expect(w.text()).toBe('One txwo.\n\nThree.\n');
      }
    }
  });

  it('says so where the new text would now run a program', async () => {
    const w = open();
    w.pane.view!.dispatch({ changes: { from: 0, to: w.text().length, insert: 'X{ls}\n' }, userEvent: 'input.type' });
    const n = w.edit('main.tex', 'X', '18');
    await vi.waitFor(() => expect(w.notices).toHaveLength(1));
    w.pane.view!.dispatch({ changes: { from: 0, insert: '\\write ' }, userEvent: 'input.type' });
    w.press('Accept');
    expect(refusal(await w.answer(n))).toMatch(/adds \\write18/);
    expect(w.notice()).toMatchObject({ id: 'assistant-not-made', text: 'Nothing was changed: with what is there now, the edit would add a command that runs a program.' });
    expect(w.text()).toBe('\\write X{ls}\n');
  });

  it('fills a file that had no text only while it still has none', async () => {
    for (const from of ['own', 'mcp'] as const) {
      for (const typed of ['', 'Mine. ']) {
        const w = open();
        w.pane.view!.dispatch({ changes: { from: 0, to: w.text().length, insert: '\n' }, userEvent: 'input.type' });
        const n = w.edit('main.tex', '', 'Theirs.', from);
        await vi.waitFor(() => expect(w.notices).toHaveLength(1));
        w.pane.view!.dispatch({ changes: { from: 0, insert: typed }, userEvent: 'input.type' });
        w.press('Accept');
        const a = await w.answer(n);
        expect(a.ok, `${from} “${typed}”`).toBe(typed === '');
        expect(w.text(), `${from} “${typed}”`).toBe(typed === '' ? 'Theirs.' : 'Mine. \n');
      }
    }
  });
});

describe('the tab of a waiting suggestion', () => {
  it('closed: the suggestion goes with its notice, and the model is told', async () => {
    for (const from of ['own', 'mcp', 'another'] as const) {
      const w = open();
      if (from === 'another') w.connect('Claude Code');
      const n = w.edit('other.tex', 'five', 'fünf', from);
      await vi.waitFor(() => expect(w.notices).toHaveLength(1));
      w.pane.close('other.tex');
      expect(value(await w.answer(n))).toEqual({ file: 'other.tex', outcome: 'withdrawn: the user closed the file' });
      expect(w.closed.includes('assistant-suggestion'), from).toBe(true);
      expect(w.reviewing.at(-1) ?? ['t1', null]).toEqual(['t1', null]);
    }
  });

  it('saved under another name: it goes on there', async () => {
    for (const from of ['own', 'mcp'] as const) {
      const w = open();
      const n = w.edit('main.tex', 'two', 'zwei', from);
      await vi.waitFor(() => expect(w.notices).toHaveLength(1));
      w.pane.rename('main.tex', 'renamed.tex');
      expect(w.notice().text, from).toBe('The AI side bar suggests an edit in renamed.tex.');
      expect(w.reviewing.at(-1)).toEqual(['t1', 'renamed.tex']);
      expect(w.suggestion('renamed.tex')).not.toBeNull();
      w.press('Accept');
      expect(value(await w.answer(n))).toMatchObject({ file: 'renamed.tex', outcome: 'accepted by the user' });
      expect(w.text('renamed.tex')).toBe('One zwei.\n\nThree.\n');
      expect(w.suggestion('renamed.tex')).toBeNull();
    }
  });
});

describe('the keyboard after Accept or Reject', () => {
  it('goes to the editor when the button was pressed with a key, and stays where it is after a click', async () => {
    for (const from of ['own', 'mcp'] as const) {
      for (const button of ['Accept', 'Reject']) {
        for (const hadKeyboard of [true, false]) {
          const w = open();
          const focus = vi.spyOn(w.pane, 'focus');
          w.edit('main.tex', 'two', 'zwei', from);
          await vi.waitFor(() => expect(w.notices).toHaveLength(1));
          expect(w.notice().actions!.map((a) => a.keepsKeyboard)).toEqual([true, true, true]);
          w.press(button, hadKeyboard);
          expect(focus, `${from} ${button} ${hadKeyboard ? 'with a key' : 'clicked'}`).toHaveBeenCalledTimes(hadKeyboard ? 1 : 0);
        }
      }
    }
  });
});

describe('the status bar’s line', () => {
  it('names the side bar when it alone is connected, and counts it with another', () => {
    const w = open();
    const label = (): string => (w.indicator().children[1] as Element).textContent;
    w.connect('AI side bar');
    expect(label()).toBe('AI side bar connected');
    expect(w.indicator().title).toBe('The AI side bar is connected to this window: it can read the open files and edit them. Each edit is one step of Edit → Undo.');
    w.connect('AI side bar', 'Claude Code');
    expect(label()).toBe('2 assistants connected');
    expect(w.indicator().title).toMatch(/^An AI assistant is connected to this window \(AI side bar, Claude Code\):/);
    w.connect();
    expect(w.indicator().hidden).toBe(true);
  });
});
