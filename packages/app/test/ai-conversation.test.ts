/**
 * The AI side bar's conversation (src/renderer/ai/conversation.ts): the events of a turn, tool
 * calls and their lines, stopping, errors and Try Again, new conversations, the model menu, and
 * what the side bar decides about keys, the place line and scrolling.
 */

import { describe, expect, it, vi } from 'vitest';

import { atEnd, Conversation, effortButton, effortRows, emptyText, hasModel, keyAction, limitChanges, limitText, menuGroup, modelButton, ModelMenu, placeText, thinkingSeconds, toolLine, type Choice, type ConversationDeps, type Exchange, type KeyPress } from '../src/renderer/ai/conversation.ts';
import type { AiBackendId, AiBackendView, AiContext, AiKind, AiLimit, AiMessage, AiState, AiToolCall, AiToolName, AiToolResult } from '../src/shared/ai-api.ts';
import { AI_EFFORTS, effortInForce } from '../src/shared/ai-effort.ts';

const CONTEXT: AiContext = { file: 'main.tex', line: 3, column: 1, selection: null, around: '', section: null, openFiles: ['main.tex'], mainFile: 'main.tex', engine: 'pdflatex', errors: 0 };

/** Lets the promises that are resolved be heard. */
const settle = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

interface Run {
  call: AiToolCall;
  turn: string;
  done(result: AiToolResult): void;
  fail(error: Error): void;
}

function setup() {
  const log: string[] = [];
  const sent: AiMessage[] = [];
  const results: Array<[string, string, AiToolResult]> = [];
  const runs: Run[] = [];
  const announced: string[] = [];
  const choice = { backend: 'openai' as AiBackendId, kind: 'openai' as AiKind | null, model: 'qwen', label: 'qwen', where: 'On this Mac' };
  const style = { apa7: false };
  let ids = 0;
  const ai = {
    state: vi.fn<(backend: AiBackendId) => Promise<AiState>>(),
    send: vi.fn((message: AiMessage) => {
      log.push(`send ${message.turn}`);
      sent.push(message);
      return Promise.resolve();
    }),
    toolResult: vi.fn((turn: string, callId: string, result: AiToolResult) => void results.push([turn, callId, result])),
    stop: vi.fn((turn: string) => void log.push(`stop ${turn}`)),
    forget: vi.fn((conversation: string) => void log.push(`forget ${conversation}`)),
    openSettings: vi.fn(),
    look: vi.fn(),
  };
  const deps = {
    ai,
    context: vi.fn(() => CONTEXT),
    hold: vi.fn((turn: string) => void log.push(`hold ${turn}`)),
    run: vi.fn((call: AiToolCall, turn: string, _stopped: () => boolean) => new Promise<AiToolResult>((done, fail) => runs.push({ call, turn, done, fail }))),
    choice: () => choice,
    apa7: () => style.apa7,
    newId: () => `id-${++ids}`,
  } satisfies ConversationDeps;
  const view = { changed: vi.fn(), cleared: vi.fn(), finished: (words: string) => void announced.push(words) };
  const conversation = new Conversation(deps, view);
  const turn = (): string => sent.at(-1)!.turn;
  return {
    conversation,
    deps,
    ai,
    view,
    log,
    sent,
    results,
    runs,
    announced,
    choice,
    style,
    turn,
    last: (): Exchange => conversation.exchanges.at(-1)!,
    say: (text: string, of = turn()) => conversation.receive({ type: 'text', turn: of, text }),
    think: (of = turn()) => conversation.receive({ type: 'thinking', turn: of }),
    call: (id: string, name: AiToolName, args: Record<string, unknown> = {}, of = turn()) => conversation.receive({ type: 'tool', turn: of, call: { id, name, args } }),
    end: (how: 'done' | 'stopped' | 'limit' = 'done', of = turn()) => conversation.receive({ type: 'end', turn: of, how }),
    error: (message: string, command?: string, of = turn()) => conversation.receive({ type: 'error', turn: of, message, ...(command ? { command } : {}) }),
  };
}

/** An answer: its text, and in their places its tool calls as their lines. */
const shape = (x: Exchange): string[] => x.parts.map((p) => (p.kind === 'text' ? p.text : `[${toolLine(p.call, p.result).text}]`));

const edit = (fromLine: number, toLine = fromLine): AiToolResult => ({ ok: true, text: 'Done.', edit: { file: 'main.tex', fromLine, toLine } });
const STOPPED = { ok: false, text: 'Stopped by the user.' };

describe('sending a message', () => {
  it('holds the cursor’s place and sends the words with the context and the style', () => {
    const t = setup();
    t.style.apa7 = true;
    expect(t.conversation.send('Fix the citation.')).toBe('sent');
    expect(t.log).toEqual(['hold id-2', 'send id-2']);
    expect(t.sent[0]).toEqual({ turn: 'id-2', conversation: 'id-1', text: 'Fix the citation.', context: CONTEXT, style: 'apa7' });
    expect(t.last()).toMatchObject({ words: 'Fix the citation.', parts: [], thinking: true, outcome: null });
    expect(t.conversation.running).toBe(true);
    expect(t.view.changed).toHaveBeenCalledWith(t.last());
    t.end();
    t.style.apa7 = false;
    t.conversation.send('And this.');
    expect(t.sent[1]).toMatchObject({ turn: 'id-3', conversation: 'id-1', style: null });
  });

  it('keeps the indentation of the words and drops the blank lines around them', () => {
    const t = setup();
    t.conversation.send('\n\n  \\item one\n\n');
    expect(t.sent[0]!.text).toBe('  \\item one');
  });

  it('sends nothing that is empty, and nothing while an answer runs', () => {
    const t = setup();
    expect(t.conversation.send('  \n ')).toBe('empty');
    expect(t.conversation.send('one')).toBe('sent');
    expect(t.conversation.send('two')).toBe('busy');
    expect(t.sent).toHaveLength(1);
    expect(t.conversation.exchanges).toHaveLength(1);
  });

  it('sends nothing without a chosen model; Claude Code needs none', () => {
    const t = setup();
    t.choice.model = '';
    expect(t.conversation.send('one')).toBe('no-model');
    // nobody chosen, or the one chosen is off: no kind
    Object.assign(t.choice, { backend: '', kind: null, model: 'left over' });
    expect(t.conversation.send('one')).toBe('no-model');
    // a Claude endpoint needs a model, as a server does
    Object.assign(t.choice, { backend: 'claude-1', kind: 'claude', model: '' });
    expect(t.conversation.send('one')).toBe('no-model');
    expect(t.log).toEqual([]);
    expect(t.conversation.exchanges).toHaveLength(0);
    Object.assign(t.choice, { backend: 'claude-code', kind: 'claude-code', model: '' });
    expect(t.conversation.send('one')).toBe('sent');
  });

  it('makes IDs with crypto.randomUUID()', () => {
    const t = setup();
    const conversation = new Conversation({ ...t.deps, newId: undefined }, t.view);
    conversation.send('one');
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
    expect(t.sent[0]!.turn).toMatch(uuid);
    expect(t.sent[0]!.conversation).toMatch(uuid);
    expect(t.sent[0]!.conversation).not.toBe(t.sent[0]!.turn);
  });
});

describe('an answer', () => {
  it('grows as it is written; it thinks until its first word and whenever the model thinks again', () => {
    const t = setup();
    t.conversation.send('one');
    t.say('\n');
    expect(t.last().thinking).toBe(true);
    t.say('Hel');
    t.say('lo.');
    expect(t.last().thinking).toBe(false);
    expect(shape(t.last())).toEqual(['\nHello.']);
    t.think();
    expect(t.last().thinking).toBe(true);
    t.say(' More.');
    expect(t.last().thinking).toBe(false);
    expect(shape(t.last())).toEqual(['\nHello. More.']);
  });

  it('counts its thinking from when that began: at the message, at a tool call, and after words', () => {
    vi.useFakeTimers({ now: 1000 });
    try {
      const t = setup();
      t.conversation.send('one');
      expect(t.last().since).toBe(1000);
      vi.advanceTimersByTime(2000);
      t.think();
      expect(t.last().since).toBe(1000);
      t.say('Hel');
      vi.advanceTimersByTime(3000);
      t.think();
      expect(t.last().since).toBe(6000);
      vi.advanceTimersByTime(1000);
      t.call('c1', 'list_files');
      expect(t.last().since).toBe(7000);
    } finally {
      vi.useRealTimers();
    }
  });

  it('shows the seconds of its thinking after five', () => {
    expect([0, 4999, 5000, 12_900, 72_000].map(thinkingSeconds)).toEqual(['', '', ' 5 s', ' 12 s', ' 72 s']);
  });

  it('is announced once, when it is complete, without the marks', () => {
    const t = setup();
    t.conversation.send('one');
    t.say('A **bold** ');
    t.say('claim.');
    expect(t.announced).toEqual([]);
    t.end();
    t.end();
    expect(t.last().outcome).toEqual({ how: 'done' });
    expect(t.last().thinking).toBe(false);
    expect(t.conversation.running).toBe(false);
    expect(t.announced).toEqual(['A bold claim.']);
  });

  it('says so when nothing at all came', () => {
    const t = setup();
    t.conversation.send('one');
    t.end();
    expect(t.announced).toEqual(['The answer is complete.']);
  });

  it('ends at the limit, or stopped by main', () => {
    const t = setup();
    t.conversation.send('one');
    t.say('Long');
    t.end('limit');
    t.conversation.send('two');
    t.end('stopped');
    expect(t.conversation.exchanges.map((x) => x.outcome)).toEqual([{ how: 'limit' }, { how: 'stopped' }]);
    expect(t.announced).toEqual(['Long\nThe answer was cut off at its limit.', 'Stopped.']);
  });
});

describe('tool calls', () => {
  it('runs a call, gives main the result, and keeps the text around it apart', async () => {
    const t = setup();
    t.conversation.send('one');
    t.say('I look.');
    t.call('c1', 'read_file', { path: 'main.tex' });
    expect(t.runs).toHaveLength(1);
    expect(t.runs[0]).toMatchObject({ call: { id: 'c1', name: 'read_file', args: { path: 'main.tex' } }, turn: 'id-2' });
    expect(t.last().thinking).toBe(true);
    expect(shape(t.last())).toEqual(['I look.', '[Reading main.tex…]']);
    t.runs[0]!.done({ ok: true, text: '1  x' });
    await settle();
    expect(t.results).toEqual([['id-2', 'c1', { ok: true, text: '1  x' }]]);
    t.say('Found it.');
    expect(shape(t.last())).toEqual(['I look.', '[Read main.tex]', 'Found it.']);
  });

  it('shows two edits of one answer, each in its place', async () => {
    const t = setup();
    t.conversation.send('one');
    t.call('c1', 'edit_file', { path: 'main.tex', old_text: 'a', new_text: 'b' });
    t.runs[0]!.done(edit(241, 243));
    await settle();
    t.say('And the next.');
    t.call('c2', 'insert_at_cursor', { text: 'c' });
    t.runs[1]!.done(edit(250));
    await settle();
    t.end();
    expect(shape(t.last())).toEqual(['[Edited main.tex, lines 241 to 243]', 'And the next.', '[Edited main.tex, line 250]']);
    expect(t.results.map(([, id, r]) => [id, r.ok])).toEqual([['c1', true], ['c2', true]]);
    expect(t.announced).toEqual(['Edited main.tex, lines 241 to 243.\nAnd the next.\nEdited main.tex, line 250.']);
  });

  it('gives a tool that fails its message as the result', async () => {
    const t = setup();
    t.conversation.send('one');
    t.call('c1', 'edit_file', { path: 'a.sty' });
    t.runs[0]!.fail(new Error('a.sty is read-only.'));
    t.deps.run.mockImplementationOnce(() => {
      throw new Error('No editor.');
    });
    t.call('c2', 'list_files');
    await settle();
    expect(t.results).toEqual([
      ['id-2', 'c1', { ok: false, text: 'a.sty is read-only.' }],
      ['id-2', 'c2', { ok: false, text: 'No editor.' }],
    ]);
    expect(shape(t.last())).toEqual(['[An edit was refused]', '[Could not look at the project’s files]']);
  });
});

describe('stopping', () => {
  it('tells main and takes no more from the turn', () => {
    const t = setup();
    t.conversation.send('one');
    t.say('Half');
    t.conversation.stop();
    expect(t.log).toContain('stop id-2');
    expect(t.last().outcome).toEqual({ how: 'stopped' });
    expect(t.last().thinking).toBe(false);
    expect(t.conversation.running).toBe(false);
    t.say(' and more');
    t.think();
    t.end('done');
    t.error('late');
    expect(shape(t.last())).toEqual(['Half']);
    expect(t.last().outcome).toEqual({ how: 'stopped' });
    expect(t.announced).toEqual(['Half\nStopped.']);
    t.conversation.stop();
    expect(t.ai.stop).toHaveBeenCalledTimes(1);
  });

  it('answers a call that comes after it without carrying it out', () => {
    const t = setup();
    t.conversation.send('one');
    t.conversation.stop();
    t.call('c1', 'edit_file', { path: 'main.tex' });
    expect(t.deps.run).not.toHaveBeenCalled();
    expect(t.results).toEqual([['id-2', 'c1', STOPPED]]);
    expect(t.last().parts).toEqual([]);
  });

  it('still records a call that was running', async () => {
    const t = setup();
    t.conversation.send('one');
    t.call('c1', 'edit_file', { path: 'main.tex' });
    t.conversation.stop();
    t.view.changed.mockClear();
    t.runs[0]!.done(edit(3));
    await settle();
    expect(shape(t.last())).toEqual(['[Edited main.tex, line 3]']);
    expect(t.view.changed).toHaveBeenCalledWith(t.last());
    expect(t.results).toEqual([['id-2', 'c1', edit(3)]]);
    expect(t.announced).toHaveLength(1);
  });

  it('tells a call that is running that it was stopped, or that the conversation is new', () => {
    const t = setup();
    t.conversation.send('one');
    t.call('c1', 'edit_file', { path: 'main.tex' });
    const first = t.deps.run.mock.calls[0]![2];
    expect(first()).toBe(false);
    t.conversation.stop();
    expect(first()).toBe(true);
    t.conversation.send('two');
    t.call('c2', 'edit_file', { path: 'main.tex' });
    const second = t.deps.run.mock.calls[1]![2];
    expect([first(), second()]).toEqual([true, false]);
    t.conversation.reset();
    expect(second()).toBe(true);
  });

  it('changes nothing with the events of an old turn, and answers its calls', () => {
    const t = setup();
    t.conversation.send('one');
    const first = t.turn();
    t.end();
    t.conversation.send('two');
    t.say('x', first);
    t.think(first);
    t.call('c9', 'read_file', { path: 'main.tex' }, first);
    t.end('done', first);
    t.error('late', undefined, first);
    expect(t.conversation.exchanges[0]!.parts).toEqual([]);
    expect(t.last().parts).toEqual([]);
    expect(t.conversation.running).toBe(true);
    expect(t.deps.run).not.toHaveBeenCalled();
    expect(t.results).toEqual([[first, 'c9', STOPPED]]);
  });
});

describe('an error', () => {
  it('has its message and command, and Try Again sends the words again', () => {
    const t = setup();
    t.conversation.send('Do it.');
    const first = t.last();
    t.say('Ha');
    t.error('Claude Code is signed out.', 'claude auth login');
    expect(first.outcome).toEqual({ how: 'error', message: 'Claude Code is signed out.', command: 'claude auth login' });
    expect(t.conversation.running).toBe(false);
    expect(t.conversation.canRetry(first)).toBe(true);
    expect(t.announced).toEqual(['Ha\nClaude Code is signed out.\nCommand: claude auth login']);
    t.style.apa7 = true;
    expect(t.conversation.retry()).toBe('sent');
    expect(t.sent[1]).toMatchObject({ turn: 'id-3', conversation: 'id-1', text: 'Do it.', style: 'apa7' });
    expect(t.deps.hold).toHaveBeenLastCalledWith('id-3');
    expect(t.conversation.canRetry(first)).toBe(false);
    expect(t.conversation.canRetry(t.last())).toBe(false);
    expect(t.conversation.retry()).toBe('busy');
  });

  it('is the only end after which there is Try Again', () => {
    const t = setup();
    expect(t.conversation.retry()).toBe('empty');
    t.conversation.send('one');
    t.end();
    expect(t.conversation.canRetry(t.last())).toBe(false);
    expect(t.conversation.retry()).toBe('empty');
    expect(t.sent).toHaveLength(1);
  });

  it('is what a message that could not be sent ends with', async () => {
    const t = setup();
    t.ai.send.mockImplementationOnce(() => Promise.reject(new Error('The window has no AI.')));
    t.conversation.send('one');
    await settle();
    expect(t.last().outcome).toEqual({ how: 'error', message: 'The window has no AI.' });
    t.deps.context.mockImplementationOnce(() => {
      throw new Error('No editor.');
    });
    expect(t.conversation.send('two')).toBe('sent');
    expect(t.last().outcome).toEqual({ how: 'error', message: 'No editor.' });
    expect(t.conversation.running).toBe(false);
  });

  it('is never without words', () => {
    const t = setup();
    t.conversation.send('one');
    t.error('');
    expect(t.announced).toEqual(['The answer failed.']);
    expect(t.conversation.canRetry(t.last())).toBe(true);
  });
});

describe('a new conversation', () => {
  it('stops the running answer, forgets the old one and starts with a new ID', async () => {
    const t = setup();
    t.conversation.send('one');
    t.call('c1', 'edit_file', { path: 'main.tex' });
    t.conversation.reset();
    expect(t.log.slice(-2)).toEqual(['stop id-2', 'forget id-1']);
    expect(t.conversation.exchanges).toEqual([]);
    expect(t.conversation.running).toBe(false);
    expect(t.view.cleared).toHaveBeenCalledTimes(1);
    expect(t.announced).toEqual([]);
    // the old turn: nothing more of it, but main does not wait for its calls
    t.say('late', 'id-2');
    t.call('c2', 'edit_file', {}, 'id-2');
    t.view.changed.mockClear();
    t.runs[0]!.done(edit(3));
    await settle();
    expect(t.view.changed).not.toHaveBeenCalled();
    expect(t.results).toEqual([
      ['id-2', 'c2', STOPPED],
      ['id-2', 'c1', edit(3)],
    ]);
    t.conversation.send('two');
    expect(t.sent[1]).toMatchObject({ conversation: 'id-3', turn: 'id-4' });
    expect(t.conversation.exchanges).toHaveLength(1);
  });

  it('forgets the one before, running or not', () => {
    const t = setup();
    t.conversation.send('one');
    t.end();
    t.conversation.reset();
    expect(t.ai.stop).not.toHaveBeenCalled();
    expect(t.log.at(-1)).toBe('forget id-1');
  });

  it('is forgotten, and its answer stopped, when the side bar goes', () => {
    const t = setup();
    t.conversation.send('one');
    t.conversation.dispose();
    expect(t.log.slice(-2)).toEqual(['stop id-2', 'forget id-1']);
    expect(t.view.cleared).not.toHaveBeenCalled();
  });
  it('knows the file of the last edit of the conversation that was made', async () => {
    const t = setup();
    expect(t.conversation.lastEditedFile).toBeNull();
    t.conversation.send('one');
    t.call('c1', 'edit_file', { path: 'other.tex' });
    t.runs[0]!.done({ ok: true, text: 'Done.', edit: { file: 'other.tex', fromLine: 1, toLine: 1 } });
    await settle();
    expect(t.conversation.lastEditedFile).toBe('other.tex');
    // neither a refused edit nor a reading is one
    t.call('c2', 'edit_file', { path: 'main.tex' });
    t.call('c3', 'read_file', { path: 'main.tex' });
    t.runs[1]!.done({ ok: false, text: 'No.' });
    t.runs[2]!.done({ ok: true, text: '…' });
    await settle();
    expect(t.conversation.lastEditedFile).toBe('other.tex');
    t.end();
    t.conversation.send('two');
    expect(t.conversation.lastEditedFile).toBe('other.tex');
    t.call('c4', 'insert_at_cursor');
    t.runs[3]!.done(edit(2));
    await settle();
    expect(t.conversation.lastEditedFile).toBe('main.tex');
    t.conversation.reset();
    expect(t.conversation.lastEditedFile).toBeNull();
  });
});

describe('the line of a tool call', () => {
  const line = (name: AiToolName, args: Record<string, unknown>, result: AiToolResult | null) => toolLine({ id: 'c', name, args }, result);
  const ok: AiToolResult = { ok: true, text: '…' };
  const no: AiToolResult = { ok: false, text: 'There is no such file.' };

  it.each([
    ['read_file', { path: 'main.tex' }, ['Reading main.tex…', 'Read main.tex', 'Could not read main.tex']],
    ['read_file', {}, ['Reading a file…', 'Read a file', 'Could not read a file']],
    ['list_files', {}, ['Looking at the project’s files…', 'Looked at the project’s files', 'Could not look at the project’s files']],
    ['problems', {}, ['Looking at the problems…', 'Looked at the problems', 'Could not look at the problems']],
    ['edit_file', { path: 'main.tex' }, ['Editing main.tex…', 'Edited main.tex', 'An edit was refused']],
    ['insert_at_cursor', { text: 'x' }, ['Editing…', 'Edited the file', 'An edit was refused']],
  ] as const)('%s', (name, args, [running, done, failed]) => {
    expect(line(name, args, null)).toEqual({ text: running, title: null, show: null });
    expect(line(name, args, ok)).toEqual({ text: done, title: null, show: null });
    expect(line(name, args, no)).toEqual({ text: failed, title: 'There is no such file.', show: null });
  });

  it('names the lines an edit changed, and offers to show them', () => {
    expect(line('edit_file', { path: 'main.tex' }, edit(241, 243))).toEqual({ text: 'Edited main.tex, lines 241 to 243', title: null, show: { file: 'main.tex', fromLine: 241, toLine: 243 } });
    expect(line('insert_at_cursor', {}, edit(241))).toEqual({ text: 'Edited main.tex, line 241', title: null, show: { file: 'main.tex', fromLine: 241, toLine: 241 } });
  });

  it('takes no path that is no text', () => {
    expect(line('read_file', { path: 7 }, ok).text).toBe('Read a file');
    expect(line('read_file', { path: '' }, ok).text).toBe('Read a file');
  });
});

describe('the line about the place', () => {
  const at = (selection: { fromLine: number; toLine: number; words: number } | null, file: string | null = 'main.tex') => placeText({ file, line: 241, selection });

  it('names the file and the line or the selection', () => {
    expect(at(null)).toBe('main.tex, line 241');
    expect(at({ fromLine: 241, toLine: 243, words: 30 })).toBe('main.tex, lines 241 to 243 selected');
    expect(at({ fromLine: 241, toLine: 241, words: 12 })).toBe('main.tex, line 241, 12 words selected');
    expect(at({ fromLine: 241, toLine: 241, words: 1 })).toBe('main.tex, line 241, 1 word selected');
    expect(at({ fromLine: 241, toLine: 241, words: 0 })).toBe('main.tex, line 241, text selected');
    expect(at(null, null)).toBe('No file open');
  });
});

describe('the model in use', () => {
  it('names the button, and says what to do while none is chosen', () => {
    const openai = { backend: 'openai', kind: 'openai', model: 'qwen', label: 'Qwen 3' } as const;
    expect(hasModel(openai)).toBe(true);
    expect(modelButton(openai)).toEqual({ text: 'Qwen 3', name: 'Model: Qwen 3' });
    expect(modelButton({ ...openai, label: '' }).text).toBe('qwen');
    const none = { backend: 'openai', kind: 'openai', model: '', label: '' } as const;
    expect(hasModel(none)).toBe(false);
    expect(modelButton(none)).toEqual({ text: 'Choose a Model', name: 'Choose a Model' });
    const nobody = { backend: '', kind: null, model: '', label: '' } as const;
    expect(hasModel(nobody)).toBe(false);
    expect(modelButton(nobody).text).toBe('Choose a Model');
    expect(hasModel({ kind: 'claude', model: '' })).toBe(false);
    const claude = { backend: 'claude-code', kind: 'claude-code', model: '', label: 'Claude Code’s choice' } as const;
    expect(hasModel(claude)).toBe(true);
    expect(modelButton(claude).text).toBe('Claude Code’s choice');
    expect(modelButton({ ...claude, label: '' }).text).toBe('Claude Code’s choice');
    expect(emptyText(true)).toBe('Ask about the document, or say what to change. The model sees the lines around the cursor and can read and edit the project’s files.');
    expect(emptyText(false)).toBe('Choose a model in the menu above, or set up a server in Settings.');
  });
});

describe('the effort', () => {
  const ALL = [...AI_EFFORTS];
  const claude: Choice = { backend: 'claude-code', kind: 'claude-code', model: 'claude-opus-5-5', label: 'Opus 5.5', effort: '', efforts: ALL };
  const labels = (choice: Choice): string[] => effortRows(choice).map((r) => `${r.current ? '✓ ' : ''}${r.label}`);

  it('has a button that says the level, and a menu of those the model takes', () => {
    expect(effortButton(claude)).toEqual({ text: 'Default', name: 'Effort: Default' });
    expect(labels(claude)).toEqual(['✓ Default', 'Low', 'Medium', 'High', 'Extra High', 'Max']);
    expect(effortRows(claude).map((r) => r.id)).toEqual(['', ...ALL]);
    expect(effortButton({ ...claude, effort: 'xhigh' })).toEqual({ text: 'Extra High', name: 'Effort: Extra High' });
    expect(labels({ ...claude, effort: 'xhigh' })).toEqual(['Default', 'Low', 'Medium', 'High', '✓ Extra High', 'Max']);
  });

  it('shows the level at which the model works: the next below, if it does not take the one chosen', () => {
    const older: Choice = { ...claude, effort: 'xhigh', efforts: ['low', 'medium', 'high', 'max'] };
    expect(effortButton(older)!.text).toBe('High');
    expect(labels(older)).toEqual(['Default', 'Low', 'Medium', '✓ High', 'Max']);
    expect(effortButton({ ...older, effort: 'max' })!.text).toBe('Max');
    expect(effortInForce('low', ['medium', 'high'])).toBe('');
    expect(effortInForce('', ['medium'])).toBe('');
  });

  it('offers all levels while those of the model are not known, and has no button without any, or with a server', () => {
    for (const efforts of [undefined, ALL]) expect(effortRows({ ...claude, effort: 'max', efforts }).filter((r) => r.current).map((r) => r.id)).toEqual(['max']);
    expect(labels({ ...claude, efforts: undefined })).toHaveLength(6);
    expect(effortButton({ ...claude, effort: 'max', efforts: [] })).toBeNull();
    expect(effortButton({ backend: 'openai', kind: 'openai', model: 'qwen', label: 'Qwen 3' })).toBeNull();
    expect(effortButton({ backend: '', kind: null, model: '', label: '' })).toBeNull();
  });

  it('of a Claude endpoint: with a model that takes levels, or with one chosen while they are not known', () => {
    const endpoint: Choice = { backend: 'claude-1', kind: 'claude', model: 'claude-opus-5-5', label: 'Claude Opus 5.5', effort: '', efforts: ['low', 'high'] };
    expect(effortButton(endpoint)).toEqual({ text: 'Default', name: 'Effort: Default' });
    expect(effortButton({ ...endpoint, effort: 'max' })!.text).toBe('High');
    expect(effortButton({ ...endpoint, efforts: [] })).toBeNull();
    // before its list has come, nothing says it takes levels, unless one is chosen already
    expect(effortButton({ ...endpoint, efforts: undefined })).toBeNull();
    expect(effortButton({ ...endpoint, efforts: undefined, effort: 'low' })).toEqual({ text: 'Low', name: 'Effort: Low' });
    expect(effortButton({ ...endpoint, model: '', label: '' })).toBeNull();
  });
});

describe('keys', () => {
  const press = (key: string, more: Partial<KeyPress> = {}): KeyPress => ({ key, code: '', keyCode: 0, isComposing: false, shiftKey: false, altKey: false, ctrlKey: false, metaKey: false, ...more });
  const idle = { input: true, running: false, empty: true, mac: true };
  const running = { ...idle, running: true };

  it('passes ⌘Z and ⇧⌘Z (Ctrl elsewhere) to the editor while nothing is typed in the bar', () => {
    for (const at of [idle, running, { ...idle, input: false }]) {
      expect(keyAction(press('z', { metaKey: true }), at)).toBe('undo');
      expect(keyAction(press('z', { metaKey: true, shiftKey: true }), at)).toBe('redo');
      expect(keyAction(press('Z', { metaKey: true, shiftKey: true }), at)).toBe('redo');
    }
    // a keyboard that types no Latin letters (Korean): the key in the place of Z
    expect(keyAction(press('ㅋ', { code: 'KeyZ', metaKey: true }), idle)).toBe('undo');
    // another layout: by the letter, wherever it is
    expect(keyAction(press('y', { code: 'KeyZ', metaKey: true }), idle)).toBeNull();
    expect(keyAction(press('z', { code: 'KeyW', metaKey: true }), idle)).toBe('undo');
    const elsewhere = { ...idle, mac: false };
    expect(keyAction(press('z', { ctrlKey: true }), elsewhere)).toBe('undo');
    expect(keyAction(press('z', { ctrlKey: true, shiftKey: true }), elsewhere)).toBe('redo');
    expect(keyAction(press('z', { metaKey: true }), elsewhere)).toBeNull();
    for (const other of [{}, { ctrlKey: true }, { metaKey: true, ctrlKey: true }, { metaKey: true, altKey: true }]) expect(keyAction(press('z', other), idle)).toBeNull();
    // typed words, or an input method composing: the key is the input’s own
    expect(keyAction(press('z', { metaKey: true }), { ...idle, empty: false })).toBeNull();
    expect(keyAction(press('z', { metaKey: true, isComposing: true }), idle)).toBeNull();
    expect(keyAction(press('z', { metaKey: true, keyCode: 229 }), idle)).toBeNull();
  });

  it('sends with Return, and leaves Shift-Return to the input', () => {
    expect(keyAction(press('Enter'), idle)).toBe('send');
    expect(keyAction(press('Enter'), running)).toBe('send'); // and send() says busy: no new line
    expect(keyAction(press('Enter', { shiftKey: true }), idle)).toBeNull();
    expect(keyAction(press('Enter'), { ...idle, input: false })).toBeNull(); // a button's own
    expect(keyAction(press('a'), idle)).toBeNull();
  });

  it('stops with Escape, or goes back to the editor', () => {
    expect(keyAction(press('Escape'), running)).toBe('stop');
    expect(keyAction(press('Escape'), idle)).toBe('editor');
    expect(keyAction(press('Escape'), { ...running, input: false })).toBe('stop');
  });

  it('leaves Return and Escape to an input method that is composing', () => {
    for (const composing of [{ isComposing: true }, { keyCode: 229 }]) {
      expect(keyAction(press('Enter', composing), idle)).toBeNull();
      expect(keyAction(press('Escape', composing), idle)).toBeNull();
      expect(keyAction(press('Escape', composing), running)).toBeNull();
    }
  });

  it('leaves keys with other modifiers to the menus', () => {
    for (const modifier of [{ metaKey: true }, { ctrlKey: true }, { altKey: true }]) {
      expect(keyAction(press('Enter', modifier), idle)).toBeNull();
      expect(keyAction(press('Escape', modifier), idle)).toBeNull();
    }
  });
});

describe('scrolling', () => {
  it('knows the end of the conversation, to a few pixels', () => {
    expect(atEnd({ scrollTop: 600, clientHeight: 400, scrollHeight: 1000 })).toBe(true);
    expect(atEnd({ scrollTop: 597.5, clientHeight: 400, scrollHeight: 1000 })).toBe(true);
    expect(atEnd({ scrollTop: 560, clientHeight: 400, scrollHeight: 1000 })).toBe(false);
    expect(atEnd({ scrollTop: 0, clientHeight: 400, scrollHeight: 200 })).toBe(true);
  });
});

describe('the model menu', () => {
  const ready: AiState = { backend: 'openai', ready: true, where: 'On this Mac', models: [{ id: 'a', label: 'A', loaded: true }, { id: 'b', label: 'B', loaded: false }] };
  const claude: AiState = { backend: 'claude-code', ready: true, where: 'Anthropic, through Claude Code', models: [{ id: '', label: 'Claude Code’s choice' }] };

  function menu() {
    const asked: Array<{ backend: AiBackendId; answer(state: AiState): void; fail(e: Error): void }> = [];
    const changed: AiBackendId[] = [];
    const ai = { state: (backend: AiBackendId) => new Promise<AiState>((answer, fail) => asked.push({ backend, answer, fail })) };
    return { asked, changed, models: new ModelMenu(ai, (backend) => changed.push(backend)) };
  }

  it('asks nothing until it opens, then both, each on its own', async () => {
    const { asked, changed, models } = menu();
    expect(asked).toHaveLength(0);
    models.open(['claude-code', 'openai']);
    expect(asked.map((a) => a.backend)).toEqual(['claude-code', 'openai']);
    expect(models.state('openai')).toBeNull();
    asked[0]!.answer(claude);
    await settle();
    expect(models.state('claude-code')).toBe(claude);
    expect(models.state('openai')).toBeNull();
    expect(changed).toEqual(['claude-code', 'openai', 'claude-code', 'openai']);
    asked[1]!.answer(ready);
    await settle();
    expect(models.state('openai')).toBe(ready);
    models.close();
  });

  it('keeps the server’s models back until Claude Code’s, which stand above them, are there; 1.5 s at most', async () => {
    vi.useFakeTimers();
    try {
      const { asked, changed, models } = menu();
      models.open(['claude-code', 'openai']);
      asked[1]!.answer(ready);
      await vi.advanceTimersByTimeAsync(1499);
      expect(models.state('openai')).toBeNull();
      changed.length = 0;
      asked[0]!.answer(claude);
      await vi.advanceTimersByTimeAsync(0);
      expect(changed).toEqual(['claude-code', 'openai']); // both at once
      expect(models.state('openai')).toBe(ready);
      // Check Again takes nothing away from the server's
      models.check('claude-code');
      expect(models.state('claude-code')).toBeNull();
      expect(models.state('openai')).toBe(ready);
      models.close();
      // a program that does not answer
      models.open(['claude-code', 'openai']);
      asked[4]!.answer(ready);
      await vi.advanceTimersByTimeAsync(1499);
      expect(models.state('openai')).toBeNull();
      changed.length = 0;
      await vi.advanceTimersByTimeAsync(1);
      expect(changed).toEqual(['claude-code', 'openai']);
      expect(models.state('openai')).toBe(ready);
      expect(models.state('claude-code')).toBeNull();
      // closed while one waits: nothing comes of it later
      models.close();
      models.open(['claude-code', 'openai']);
      models.close();
      changed.length = 0;
      await vi.advanceTimersByTimeAsync(5000);
      expect(changed).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('of four entries, each waits for all those above it, 1.5 s at the most in all', async () => {
    vi.useFakeTimers();
    try {
      const { asked, changed, models } = menu();
      const list = ['claude-code', 'omlx', 'openai-1', 'claude-1'];
      models.open(list);
      expect(asked.map((a) => a.backend)).toEqual(list);
      const shown = (): boolean[] => list.map((id) => models.state(id) !== null);
      const answer = async (i: number): Promise<void> => {
        asked[i]!.answer({ ...ready, backend: list[i]! });
        await vi.advanceTimersByTimeAsync(0);
      };
      changed.length = 0;
      await answer(2);
      expect(shown()).toEqual([false, false, false, false]); // two above it are still looking
      await answer(0);
      expect(shown()).toEqual([true, false, false, false]);
      changed.length = 0;
      await answer(1);
      expect(shown()).toEqual([true, true, true, false]); // openai-1's comes with it
      expect(changed).toEqual(['omlx', 'openai-1', 'claude-1']); // those below are drawn again
      await answer(3);
      expect(shown()).toEqual([true, true, true, true]);
      models.close();
      // the last comes first, the others late: after 1.5 s from the opening, what has come is shown
      models.open(list);
      asked[7]!.answer(ready);
      await vi.advanceTimersByTimeAsync(1499);
      expect(shown()).toEqual([false, false, false, false]);
      await vi.advanceTimersByTimeAsync(1);
      expect(shown()).toEqual([false, false, false, true]);
      asked[5]!.answer(ready);
      await vi.advanceTimersByTimeAsync(0);
      expect(shown()).toEqual([false, true, false, true]); // nothing holds it back now
      models.close();
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps what the lists said of a model after it closes', async () => {
    const { asked, models } = menu();
    models.open(['claude-1']);
    asked[0]!.answer({ backend: 'claude-1', ready: true, where: 'api.anthropic.com', models: [{ id: 'claude-opus-5-5', label: 'Claude Opus 5.5', efforts: ['low', 'high'] }] });
    await settle();
    models.close();
    expect(models.listed('claude-1', 'claude-opus-5-5')).toEqual({ id: 'claude-opus-5-5', label: 'Claude Opus 5.5', efforts: ['low', 'high'] });
    expect(models.listed('claude-1', 'gone')).toBeUndefined();
    expect(models.listed('claude-2', 'claude-opus-5-5')).toBeUndefined();
    // a check that fails says nothing about the models, and leaves what was known
    models.open(['claude-1']);
    asked[1]!.answer({ backend: 'claude-1', ready: false, message: 'Enter your Claude API key in Settings.' });
    await settle();
    models.close();
    expect(models.listed('claude-1', 'claude-opus-5-5')?.label).toBe('Claude Opus 5.5');
  });

  it('asks again on Check Again, and drops answers to earlier questions', async () => {
    const { asked, changed, models } = menu();
    models.open(['claude-code', 'openai']);
    models.close();
    asked[1]!.answer(ready);
    await settle();
    expect(models.state('openai')).toBeNull();
    models.open(['claude-code', 'openai']);
    asked[2]!.answer(claude);
    await settle();
    models.check('openai');
    expect(asked).toHaveLength(5);
    changed.length = 0;
    asked[3]!.answer(ready);
    await settle();
    expect(changed).toEqual([]);
    expect(models.state('openai')).toBeNull();
    asked[4]!.answer(ready);
    await settle();
    expect(models.state('openai')).toBe(ready);
    models.close();
  });

  it('takes a question that fails for a backend that is not ready', async () => {
    const { asked, models } = menu();
    models.open(['claude-code', 'openai']);
    asked[0]!.fail(new Error('No handler for ai-state.'));
    await settle();
    expect(models.state('claude-code')).toEqual({ backend: 'claude-code', ready: false, message: 'No handler for ai-state.' });
    asked[1]!.fail(new Error('No handler for ai-state.'));
    await settle();
    expect(models.state('openai')).toEqual({ backend: 'openai', ready: false, message: 'No handler for ai-state.' });
    models.close();
  });

  const view = (id: string, kind: AiKind, name: string, where: string, models: AiBackendView['models'] = []): AiBackendView => ({ id, kind, name, where, models });
  const oMlx = view('openai', 'openai', 'oMLX', 'On this Mac');
  const claudeCode = view('claude-code', 'claude-code', 'Claude Code', 'Anthropic, through Claude Code');
  const cc = (models: AiBackendView['models']): AiBackendView => ({ ...claudeCode, models });

  it('shows Looking… until there is an answer', () => {
    expect(menuGroup(oMlx, null, { backend: 'openai', model: 'a' })).toEqual({ title: 'oMLX', where: 'On this Mac', note: 'Looking…', command: null, models: [], checkAgain: false });
    expect(menuGroup(claudeCode, null, { backend: 'openai', model: 'a' })).toMatchObject({ title: 'Runs the Claude Code program', where: null, note: 'Looking…' });
  });

  it('lists the models, the loaded and the one in use marked', () => {
    expect(menuGroup(oMlx, ready, { backend: 'openai', model: 'b' })).toEqual({
      title: 'oMLX',
      where: 'On this Mac',
      note: null,
      command: null,
      models: [
        { id: 'a', label: 'A', loaded: true, current: false },
        { id: 'b', label: 'B', loaded: false, current: true },
      ],
      checkAgain: false,
    });
    expect(menuGroup(claudeCode, claude, { backend: 'claude-code', model: '' })).toMatchObject({ title: 'Runs the Claude Code program', where: null, models: [{ id: '', current: true, loaded: false }] });
    // the same ID on the other side is not in use
    expect(menuGroup(claudeCode, claude, { backend: 'openai', model: '' }).models[0]!.current).toBe(false);
    // an endpoint: the user’s name and its host, and what Anthropic’s own costs
    const answer: AiState = { backend: 'claude-1', ready: true, where: 'api.anthropic.com', models: [{ id: 'claude-opus-5-5', label: 'Claude Opus 5.5' }] };
    expect(menuGroup(view('claude-1', 'claude', 'api.anthropic.com', 'api.anthropic.com'), answer, { backend: 'claude-1', model: 'claude-opus-5-5' })).toMatchObject({ title: 'api.anthropic.com', where: 'billed as API use', models: [{ id: 'claude-opus-5-5', current: true }] });
    expect(menuGroup(view('openai-1', 'openai', '집 서버', 'llm.example.org'), ready, { backend: 'claude-1', model: 'a' })).toMatchObject({ title: '집 서버', where: 'llm.example.org' });
  });

  it('Claude Code’s rows are those main names now, with their versions, once it is ready', () => {
    const named = [{ id: '', label: 'Claude Code’s choice (Opus 5.5)' }, { id: 'claude-fable-5-2', label: 'Fable 5.2' }];
    expect(menuGroup(cc(named), claude, { backend: 'claude-code', model: 'claude-fable-5-2' }).models).toEqual([
      { id: '', label: 'Claude Code’s choice (Opus 5.5)', loaded: false, current: false },
      { id: 'claude-fable-5-2', label: 'Fable 5.2', loaded: false, current: true },
    ]);
    // without them, those of the check
    expect(menuGroup(cc([]), claude, { backend: 'claude-code', model: '' }).models.map((m) => m.label)).toEqual(['Claude Code’s choice']);
    expect(menuGroup(cc(named), null, { backend: 'claude-code', model: '' }).models).toEqual([]);
    expect(menuGroup(cc(named), { backend: 'claude-code', ready: false, message: 'Claude Code is signed out.' }, { backend: 'claude-code', model: '' }).models).toEqual([]);
  });

  it('says why a group is not ready, with its command and Check Again', () => {
    expect(menuGroup(claudeCode, { backend: 'claude-code', ready: false, message: 'Claude Code is signed out.', command: 'claude auth login' }, { backend: 'openai', model: 'a' })).toEqual({
      title: 'Runs the Claude Code program',
      where: null,
      note: 'Claude Code is signed out.',
      command: 'claude auth login',
      models: [],
      checkAgain: true,
    });
    expect(menuGroup(oMlx, { backend: 'openai', ready: true, where: 'On this Mac', models: [] }, { backend: 'openai', model: '' }, 'kept')).toMatchObject({ note: 'No chat models.', models: [], checkAgain: true });
  });

  it('a server without a list of models offers the one that Settings name', () => {
    // a Claude endpoint is ready then (anthropic.ts), an OpenAI one says why it has no list
    const endpoint = view('claude-1', 'claude', 'gateway.example.com', 'gateway.example.com');
    const empty: AiState = { backend: 'claude-1', ready: true, where: 'gateway.example.com', models: [] };
    expect(menuGroup(endpoint, empty, { backend: 'claude-1', model: 'claude-x' }, 'claude-x')).toMatchObject({ note: null, models: [{ id: 'claude-x', label: 'claude-x', current: true }], checkAgain: false });
    expect(menuGroup(endpoint, empty, { backend: '', model: '' })).toMatchObject({ note: 'No chat models.', models: [] });
    const message = 'The server at llm.example.org has no list of models at this address; check the address in Settings.';
    const server = view('openai-1', 'openai', 'llm.example.org', 'llm.example.org');
    expect(menuGroup(server, { backend: 'openai-1', ready: false, message, noList: true }, { backend: '', model: '' }, 'gpt-x')).toMatchObject({ note: message, models: [{ id: 'gpt-x', label: 'gpt-x' }], checkAgain: true });
    // another trouble offers nothing, and neither does a server without a list and without a name
    expect(menuGroup(server, { backend: 'openai-1', ready: false, message: 'The server at llm.example.org does not answer.' }, { backend: '', model: '' }, 'gpt-x').models).toEqual([]);
    expect(menuGroup(server, { backend: 'openai-1', ready: false, message, noList: true }, { backend: '', model: '' }).models).toEqual([]);
  });
});

describe('the line about a limit of the plan', () => {
  const at = (day: number, hour: number, minute = 0): number => new Date(2026, 11, day, hour, minute).getTime();
  const weekly: AiLimit = { of: 'weekly', percent: 82, resets: at(27, 10) };

  it('names the limit, what is used of it and when it starts again: the day, or today', () => {
    expect(limitText(weekly, at(23, 9))).toBe('82% of your weekly Claude limit is used. It resets on Sunday, 27 December, at 10:00.');
    expect(limitText({ ...weekly, resets: at(23, 11, 30) }, at(23, 9))).toBe('82% of your weekly Claude limit is used. It resets today at 11:30.');
    expect(limitText({ of: 'session', percent: null, resets: null }, at(23, 9))).toBe('Your Claude session limit is nearly used up.');
    expect(limitText({ of: 'weekly Opus', percent: 82, resets: null }, at(23, 9))).toBe('82% of your weekly Claude limit for Opus is used.');
    expect(limitText({ of: 'weekly Sonnet', percent: null, resets: null }, at(23, 9))).toBe('Your weekly Claude limit for Sonnet is nearly used up.');
    expect(limitText({ of: '', percent: 90, resets: null }, at(23, 9))).toBe('90% of your Claude limit is used.');
    expect(limitText({ ...weekly, percent: null, resets: null }, at(23, 9))).toBe('Your weekly Claude limit is nearly used up.');
    expect(limitText(weekly, at(27, 10))).toBeNull(); // it has started again
    expect(limitText(null, at(23, 9))).toBeNull();
  });

  it('changes its words at midnight, and goes when the limit starts again', () => {
    expect(limitChanges(weekly, at(23, 9))).toBe(at(24, 0));
    expect(limitChanges(weekly, at(27, 9))).toBe(at(27, 10));
    expect(limitChanges(weekly, at(27, 10))).toBeNull();
    expect(limitChanges({ ...weekly, resets: null }, at(23, 9))).toBeNull();
  });

  it('belongs to the account: any turn brings it, and it stays with a new conversation', () => {
    const t = setup();
    const limited = vi.fn();
    Object.assign(t.view, { limited });
    Object.assign(t.choice, { backend: 'claude-code', kind: 'claude-code' });
    t.conversation.send('one');
    t.conversation.receive({ type: 'limit', turn: 'an older turn', limit: weekly });
    expect(limited).toHaveBeenCalledTimes(1);
    t.say('ok');
    t.end();
    t.conversation.reset();
    expect(t.conversation.limit).toEqual(weekly);
    t.conversation.receive({ type: 'limit', turn: 'x', limit: null }); // an answer brought another status
    expect(t.conversation.limit).toBeNull();
    expect(limited).toHaveBeenCalledTimes(2);
  });

  it('goes when a server answers instead of Claude Code', () => {
    const t = setup();
    t.conversation.receive({ type: 'limit', turn: 'x', limit: weekly });
    t.conversation.send('one'); // to a server
    t.error('No connection.');
    expect(t.conversation.limit).toEqual(weekly); // it has not answered
    t.conversation.send('two');
    t.say('Here.');
    expect(t.conversation.limit).toBeNull();
  });

  it('goes when a Claude endpoint answers too: by its kind, not by its ID', () => {
    const t = setup();
    Object.assign(t.choice, { backend: 'claude-1', kind: 'claude', model: 'claude-opus-5-5' });
    t.conversation.receive({ type: 'limit', turn: 'x', limit: weekly });
    t.conversation.send('one');
    t.say('Here.');
    expect(t.conversation.limit).toBeNull();
  });
});
