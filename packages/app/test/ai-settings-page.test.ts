// The Settings window's AI Side Bar part without a page (src/settings/ai-model.ts): the list of
// backends, one entry unfolded at a time with the settings of its kind; what is typed is written
// when the field is left; Check checks what is written, and its answer is forgotten when the server
// changes; Add and Remove go to main; a key goes to main once and is kept nowhere; every outcome is
// said in words. Also the part's place in the side bar (sections.ts).

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AiPartModel, type AiDetails, type AiPartModelApi, type AiRow } from '../src/settings/ai-model.ts';
import { withExtraSections } from '../src/settings/sections.ts';
import type { AiKind, AiState } from '../src/shared/ai-api.ts';
import type { AiAddKind } from '../src/shared/ai-backends.ts';
import type { AiEntryField, AiPartEntry, AiPartField, AiPartState, AiSetResult } from '../src/shared/settings-window-api.ts';

const HERE = 'http://127.0.0.1:8002/v1';
const ANTHROPIC = 'https://api.anthropic.com/v1';
const KEY = 'made-up-key-4f1c';
const CLAUDE_MODELS = [{ id: '', label: 'Claude Code’s choice' }, { id: 'fable', label: 'Fable' }, { id: 'opus', label: 'Opus' }, { id: 'sonnet', label: 'Sonnet' }];

const entry = (id: string, kind: AiKind, more: Partial<AiPartEntry> = {}): AiPartEntry => ({ id, kind, omlx: false, on: true, name: '', title: id, address: '', path: '', model: '', effort: '', where: '', server: '', keySaved: false, ...more });
const CLAUDE_CODE = entry('claude-code', 'claude-code', { title: 'Claude Code', where: 'Anthropic, through Claude Code' });
const OMLX = entry('omlx', 'openai', { omlx: true, on: false, title: 'oMLX' });
const SERVER = entry('openai-1', 'openai', { title: '127.0.0.1:8002', address: HERE, where: 'On this Mac', server: HERE });
const CLAUDE = entry('claude-1', 'claude', { title: 'api.anthropic.com', where: 'api.anthropic.com', server: ANTHROPIC });
const STATE: AiPartState = { entries: [CLAUDE_CODE, OMLX, SERVER, CLAUDE], backend: 'openai-1', tools: 'own', apa7Switch: true, omlxAddress: null, claudeModels: CLAUDE_MODELS };
const models = (backend: string): AiState => ({ backend, ready: true, where: 'On this Mac', models: [{ id: 'qwen3', label: 'Qwen 3', loaded: true }, { id: 'gemma', label: 'Gemma' }] });

/** Main, as far as the part uses it: it keeps what is set, as `made` says. */
function fakeApi() {
  const main = {
    state: STATE,
    made: (_id: string, field: AiEntryField, value: string | boolean): Partial<AiPartEntry> => (field === 'address' ? { address: String(value), server: String(value) } : { [field]: value }),
  };
  const change = (id: string, patch: Partial<AiPartEntry>): AiSetResult => {
    main.state = { ...main.state, entries: main.state.entries.map((e) => (e.id === id ? { ...e, ...patch } : e)) };
    return { ok: true, state: main.state };
  };
  const api = {
    ai: vi.fn(async (): Promise<AiPartState> => main.state),
    setAi: vi.fn(async (field: AiPartField, value: string | boolean): Promise<AiSetResult> => ({ ok: true, state: (main.state = { ...main.state, [field]: value }) })),
    setAiEntry: vi.fn(async (id: string, field: AiEntryField, value: string | boolean): Promise<AiSetResult> => change(id, main.made(id, field, value))),
    addAi: vi.fn(async (kind: AiAddKind): Promise<AiSetResult> => {
      const added = kind === 'claude-code' || kind === 'omlx' ? kind : `${kind}-2`;
      main.state = { ...main.state, entries: [...main.state.entries, entry(added, kind === 'omlx' ? 'openai' : kind, { omlx: kind === 'omlx' })] };
      return { ok: true, state: main.state, added };
    }),
    removeAi: vi.fn(async (id: string): Promise<AiSetResult> => ({ ok: true, state: (main.state = { ...main.state, entries: main.state.entries.filter((e) => e.id !== id) }) })),
    setAiKey: vi.fn(async (id: string, _server: string, key: string): Promise<AiSetResult> => change(id, { keySaved: key !== '' })),
    checkAi: vi.fn(async (id: string): Promise<AiState> => models(id)),
    copyAiCommand: vi.fn(async () => true),
  } satisfies AiPartModelApi;
  return { main, api };
}

let main: ReturnType<typeof fakeApi>['main'];
let api: ReturnType<typeof fakeApi>['api'];
let model: AiPartModel;
let changes: number;
beforeEach(() => {
  ({ main, api } = fakeApi());
  changes = 0;
  model = new AiPartModel(api, () => changes++);
  model.setState(STATE);
});
afterEach(() => vi.useRealTimers());

const set = (state: Partial<AiPartState>): void => model.setState((main.state = { ...main.state, ...state }));
const setOne = (id: string, patch: Partial<AiPartEntry>): void => set({ entries: main.state.entries.map((e) => (e.id === id ? { ...e, ...patch } : e)) });
const row = (id: string): AiRow => model.view().entries.find((e) => e.id === id)!;
/** The settings of an entry, unfolded if they are not. */
function details(id: string): AiDetails {
  if (model.view().details?.id !== id) model.unfold(id);
  return model.view().details!;
}
/** An answer that comes when the test says. */
function held<T>(): { promise: Promise<T>; answer: (value: T) => void } {
  let answer!: (value: T) => void;
  const promise = new Promise<T>((r) => (answer = r));
  return { promise, answer };
}
const levels = (...left: string[]) =>
  [{ value: '', label: 'Default' }, { value: 'low', label: 'Low' }, { value: 'medium', label: 'Medium' }, { value: 'high', label: 'High' }, { value: 'xhigh', label: 'Extra High' }, { value: 'max', label: 'Max' }].filter((c) => !left.includes(c.value));

describe('what is shown', () => {
  it('is nothing to change until main has said what is set', () => {
    const fresh = new AiPartModel(api, () => undefined);
    expect(fresh.view()).toMatchObject({ known: false, entries: [], details: null, tools: 'own', apa7Switch: true });
    expect(fresh.view().add.map((a) => a.disabled)).toEqual([true, true, true, true]);
    expect(model.view().known).toBe(true);
    expect(changes).toBe(1);
  });

  it('lists every entry, on or off, with where its text goes, and marks the one that answers', () => {
    setOne('openai-1', { model: 'gemma' });
    expect(model.view().entries.map((e) => [e.id, e.title, e.on, e.where, e.inUse, e.open])).toEqual([
      ['claude-code', 'Claude Code', true, 'Anthropic, through Claude Code', false, false],
      ['omlx', 'oMLX', false, 'Not set up on this Mac.', false, false],
      ['openai-1', '127.0.0.1:8002', true, 'On this Mac', true, false],
      ['claude-1', 'api.anthropic.com', true, 'api.anthropic.com, billed as API use', false, false],
    ]);
    set({ backend: 'omlx' });
    expect(row('omlx').inUse).toBe(false); // it is off
    setOne('omlx', { on: true });
    expect(row('omlx').inUse).toBe(false); // nobody answers until it has a model (his old settings)
    setOne('omlx', { model: '큐원-30B' });
    expect(row('omlx').inUse).toBe(true);
    set({ backend: 'openai-1' });
    expect(row('openai-1').inUse).toBe(true);
    setOne('openai-1', { address: '', where: '', server: '' });
    expect(row('openai-1')).toMatchObject({ where: 'No address yet.', inUse: false });
  });

  it('unfolds one entry at a time', () => {
    expect(model.view().details).toBeNull();
    model.unfold('openai-1');
    expect(model.view().details?.id).toBe('openai-1');
    expect(model.view().entries.map((e) => e.open)).toEqual([false, false, true, false]);
    model.unfold('claude-1');
    expect(model.view().entries.map((e) => e.open)).toEqual([false, false, false, true]);
    model.unfold('claude-1');
    expect(model.view().details).toBeNull();
    expect(changes).toBeGreaterThan(1);
  });

  it('shows in each the settings of its kind', () => {
    const parts = (id: string): string[] => {
      const d = details(id);
      return Object.entries({ name: d.name, address: d.address, path: d.path, effort: d.effort, found: d.found, key: d.key }).flatMap(([k, v]) => (v ? [k] : []));
    };
    expect(parts('claude-code')).toEqual(['path', 'effort']);
    expect(parts('omlx')).toEqual(['found']);
    expect(parts('openai-1')).toEqual(['name', 'address', 'key']);
    expect(parts('claude-1')).toEqual(['name', 'address', 'effort', 'key']);
  });

  it('says what oMLX’s settings name, or that it is not set up, as a warning while it is on', () => {
    expect(details('omlx').found).toEqual({ text: 'oMLX is not set up on this Mac.', warning: false });
    setOne('omlx', { on: true });
    expect(details('omlx').found).toEqual({ text: 'oMLX is not set up on this Mac.', warning: true });
    set({ omlxAddress: HERE });
    expect(details('omlx').found).toEqual({ text: `Address found: ${HERE}`, warning: false });
  });

  it('lists Claude Code’s models as main names them, and follows when their versions come', () => {
    expect(details('claude-code').model).toMatchObject({ value: '', list: CLAUDE_MODELS.map((m) => ({ value: m.id, label: m.label })) });
    setOne('claude-code', { model: 'claude-opus-4-1' });
    set({ claudeModels: [{ id: '', label: 'Claude Code’s choice (Opus 5.5)' }, { id: 'claude-opus-4-1', label: 'Opus 4.1' }] });
    expect(details('claude-code').model).toMatchObject({ value: 'claude-opus-4-1', list: [{ value: '', label: 'Claude Code’s choice (Opus 5.5)' }, { value: 'claude-opus-4-1', label: 'Opus 4.1' }] });
  });

  it('lists the levels of effort the model takes, and shows the one it works at', async () => {
    expect(details('claude-code').effort).toEqual({ value: '', list: levels() }); // not known yet: all of them
    setOne('claude-code', { model: 'claude-opus-4-6', effort: 'xhigh' });
    set({ claudeModels: [{ id: '', label: 'Claude Code’s choice' }, { id: 'claude-opus-4-6', label: 'Opus 4.6', efforts: ['low', 'medium', 'high', 'max'] }] });
    expect(details('claude-code').effort).toEqual({ value: 'high', list: levels('xhigh') });
    set({ claudeModels: [{ id: 'claude-opus-4-6', label: 'Opus 4.6', efforts: [] }] });
    expect(details('claude-code').effort).toEqual({ value: '', list: [{ value: '', label: 'Default' }] });
    // a Claude endpoint: all until its list has said which its model takes
    setOne('claude-1', { model: 'claude-x', effort: 'max' });
    expect(details('claude-1').effort).toEqual({ value: 'max', list: levels() });
    api.checkAi.mockResolvedValueOnce({ backend: 'claude-1', ready: true, where: 'api.anthropic.com', models: [{ id: 'claude-x', label: 'X', efforts: ['low', 'high'] }] });
    await model.check('claude-1');
    expect(details('claude-1').effort).toEqual({ value: 'high', list: levels('medium', 'xhigh', 'max') });
  });

  it('offers in Add what the list takes: Claude Code and oMLX off while they are in it', () => {
    expect(model.view().add).toEqual([
      { kind: 'claude-code', label: 'Claude Code on This Computer', disabled: true },
      { kind: 'omlx', label: 'oMLX on This Mac', disabled: true },
      { kind: 'openai', label: 'OpenAI Endpoint', disabled: false },
      { kind: 'claude', label: 'Claude Endpoint', disabled: false },
    ]);
    set({ entries: [SERVER] });
    expect(model.view().add.map((a) => a.disabled)).toEqual([false, false, false, false]);
    set({ entries: Array.from({ length: 20 }, (_, i) => entry(`openai-${i + 1}`, 'openai')) });
    expect(model.view().add.map((a) => a.disabled)).toEqual([true, true, true, true]);
  });

  it('puts the part after Themes, which is after Window', () => {
    const extra = [{ id: 'themes', after: 'window' }, { id: 'ai', after: 'themes' }];
    expect(withExtraSections([{ id: 'editor' }, { id: 'window' }, { id: 'snippets' }], extra).map((s) => s.id)).toEqual(['editor', 'window', 'themes', 'ai', 'snippets']);
  });
});

describe('what is set', () => {
  it('is written at once for a switch or a popup; a refused one shows what is set', async () => {
    await model.setEntry('omlx', 'on', true);
    await model.set('backend', 'claude-code');
    await model.set('tools', 'mcp');
    await model.set('apa7Switch', false);
    await model.setEntry('claude-code', 'model', 'opus');
    await model.setEntry('claude-code', 'effort', 'high');
    expect(api.setAiEntry.mock.calls).toEqual([['omlx', 'on', true], ['claude-code', 'model', 'opus'], ['claude-code', 'effort', 'high']]);
    expect(api.setAi.mock.calls).toEqual([['backend', 'claude-code'], ['tools', 'mcp'], ['apa7Switch', false]]);
    expect(model.view()).toMatchObject({ tools: 'mcp', apa7Switch: false });
    expect(row('omlx').on).toBe(true);
    expect(details('claude-code')).toMatchObject({ model: { value: 'opus' }, effort: { value: 'high' } });
    api.setAi.mockResolvedValueOnce({ ok: false, message: 'no' });
    const before = changes;
    await model.set('backend', 'openai-1');
    expect(row('claude-code').inUse).toBe(true);
    expect(changes).toBeGreaterThan(before); // drawn again as it was
  });

  it('is written when a field typed in is left, not while typing, and shows what main made of it', async () => {
    main.made = (_id, field, value) => ({ [field]: field === 'address' ? `${String(value)}/v1` : value });
    model.unfold('openai-1');
    model.type('openai-1', 'address', 'http://127.0.0.1');
    model.type('openai-1', 'address', 'http://127.0.0.1:1234');
    expect(api.setAiEntry).not.toHaveBeenCalled();
    expect(details('openai-1').address?.value).toBe('http://127.0.0.1:1234');
    expect(await model.commit('openai-1', 'address')).toBe(true);
    expect(api.setAiEntry.mock.calls).toEqual([['openai-1', 'address', 'http://127.0.0.1:1234']]);
    expect(details('openai-1').address).toEqual({ value: 'http://127.0.0.1:1234/v1', error: null });
    // nothing typed, or typed back to what is set: nothing to write
    expect(await model.commit('openai-1', 'address')).toBe(true);
    model.type('openai-1', 'address', 'http://127.0.0.1:1234/v1');
    expect(await model.commit('openai-1', 'address')).toBe(true);
    expect(api.setAiEntry).toHaveBeenCalledTimes(1);
  });

  it('writes a value once, however often the field is left while main answers', async () => {
    const reply = held<AiSetResult>();
    api.setAiEntry.mockReturnValueOnce(reply.promise);
    model.type('openai-1', 'model', 'qwen3');
    const first = model.commit('openai-1', 'model');
    const second = model.commit('openai-1', 'model');
    reply.answer({ ok: true, state: STATE });
    expect(await Promise.all([first, second])).toEqual([true, true]);
    expect(api.setAiEntry).toHaveBeenCalledTimes(1);
  });

  it('keeps what was typed while main answered, and writes it in its turn', async () => {
    const reply = held<AiSetResult>();
    api.setAiEntry.mockReturnValueOnce(reply.promise);
    model.type('openai-1', 'model', 'qwen');
    const first = model.commit('openai-1', 'model');
    model.type('openai-1', 'model', 'qwen3');
    reply.answer({ ok: true, state: { ...STATE, entries: [CLAUDE_CODE, OMLX, { ...SERVER, model: 'qwen' }, CLAUDE] } });
    await first;
    expect(details('openai-1').model.value).toBe('qwen3');
    await model.commit('openai-1', 'model');
    expect(api.setAiEntry.mock.calls.at(-1)).toEqual(['openai-1', 'model', 'qwen3']);
  });

  it('keeps a refused value in its field with the reason, until it is mended or given back', async () => {
    const why = 'Use https:// for example.com: plain http:// is only for this Mac, private networks and Tailscale.';
    api.setAiEntry.mockResolvedValueOnce({ ok: false, message: why });
    model.type('openai-1', 'address', 'http://example.com');
    expect(await model.commit('openai-1', 'address')).toBe(false);
    expect(details('openai-1').address).toEqual({ value: 'http://example.com', error: why });
    // Escape gives back what is set
    model.revert('openai-1', 'address');
    expect(details('openai-1').address).toEqual({ value: HERE, error: null });
    api.setAiEntry.mockRejectedValueOnce(new Error('Error invoking remote method'));
    model.type('claude-code', 'path', 'claude');
    expect(await model.commit('claude-code', 'path')).toBe(false);
    expect(details('claude-code').path).toEqual({ value: 'claude', error: 'Could not save the setting.' });
    // the same words again are asked again, as main may take them now
    expect(await model.commit('claude-code', 'path')).toBe(true);
    expect(details('claude-code').path?.error).toBeNull();
  });

  it('leaves a field being typed in alone when the settings change elsewhere', () => {
    model.type('openai-1', 'model', 'half a na');
    setOne('openai-1', { model: 'from the menu', address: 'https://api.example.com/v1' });
    expect(details('openai-1').model.value).toBe('half a na');
    expect(details('openai-1').address?.value).toBe('https://api.example.com/v1');
  });

  it('keeps what is typed into one entry apart from the others, and drops it with its entry', async () => {
    model.type('openai-1', 'address', 'http://one.example');
    model.type('claude-1', 'address', 'https://two.example');
    model.type('openai-1', 'name', '집 서버');
    expect(details('openai-1')).toMatchObject({ address: { value: 'http://one.example' }, name: { value: '집 서버' } });
    expect(details('claude-1')).toMatchObject({ address: { value: 'https://two.example' }, name: { value: '' } });
    await model.remove('openai-1');
    set({ entries: [...main.state.entries, SERVER] }); // the ID again, as Add gives the lowest free one
    expect(details('openai-1')).toMatchObject({ address: { value: HERE }, name: { value: '' } });
  });
});

describe('Add and Remove', () => {
  it('adds an entry, unfolded, and says which', async () => {
    expect(await model.add('openai')).toBe('openai-2');
    expect(api.addAi.mock.calls).toEqual([['openai']]);
    expect(model.view().details?.id).toBe('openai-2');
    expect(row('openai-2').open).toBe(true);
  });

  it('says why an entry could not be added', async () => {
    api.addAi.mockResolvedValueOnce({ ok: false, message: 'The list holds at most 20 backends.' });
    expect(await model.add('openai')).toBeNull();
    expect(model.view().report).toEqual({ text: 'The list holds at most 20 backends.', error: true });
    api.addAi.mockRejectedValueOnce(new Error('x'));
    expect(await model.add('claude')).toBeNull();
    expect(model.view().report).toEqual({ text: 'Could not add it.', error: true });
    expect(await model.add('claude')).toBe('claude-2');
    expect(model.view().report).toBeNull();
  });

  it('removes an entry through main, which asks first; a removal that fails says why', async () => {
    model.unfold('claude-1');
    await model.remove('claude-1');
    expect(api.removeAi.mock.calls).toEqual([['claude-1']]);
    expect(model.view().entries.map((e) => e.id)).toEqual(['claude-code', 'omlx', 'openai-1']);
    expect(model.view().details).toBeNull();
    api.removeAi.mockResolvedValueOnce({ ok: false, message: 'Could not remove the key.' });
    await model.remove('openai-1');
    expect(model.view().report).toEqual({ text: 'Could not remove the key.', error: true });
    // cancelled in main: nothing changes
    api.removeAi.mockResolvedValueOnce({ ok: true, state: main.state });
    await model.remove('openai-1');
    expect(model.view().entries).toHaveLength(3);
    expect(model.view().report).toBeNull();
  });
});

describe('Check, for a server', () => {
  it('writes what is typed first, then asks, and says how many models there are', async () => {
    const answer = held<AiState>();
    api.checkAi.mockReturnValueOnce(answer.promise);
    model.unfold('openai-1');
    model.type('openai-1', 'address', 'http://127.0.0.1:1234/v1');
    const done = model.check('openai-1');
    expect(details('openai-1').check).toMatchObject({ running: true, report: { text: 'Checking…', error: false } });
    await vi.waitFor(() => expect(api.checkAi).toHaveBeenCalled());
    expect(api.setAiEntry.mock.calls).toEqual([['openai-1', 'address', 'http://127.0.0.1:1234/v1']]);
    expect(details('openai-1').check.running).toBe(true);
    void model.check('openai-1'); // one question at a time
    answer.answer(models('openai-1'));
    await done;
    expect(api.checkAi.mock.calls).toEqual([['openai-1']]);
    expect(details('openai-1').check).toMatchObject({ running: false, report: { text: '2 models.', error: false } });
    expect(details('openai-1').model.list).toEqual([{ value: 'qwen3', label: 'Qwen 3 (loaded)' }, { value: 'gemma', label: 'Gemma' }]);
    model.unfold('openai-1');
    expect(row('openai-1').report).toEqual({ text: '2 models.', error: false }); // under its name too
  });

  it('says one model, none, or why there is no list', async () => {
    api.checkAi.mockResolvedValueOnce({ ...models('openai-1'), ready: true, models: [{ id: 'a', label: 'a' }] } as AiState);
    await model.check('openai-1');
    expect(row('openai-1').report).toEqual({ text: '1 model.', error: false });
    api.checkAi.mockResolvedValueOnce({ ...models('openai-1'), ready: true, models: [] } as AiState);
    await model.check('openai-1');
    expect(row('openai-1').report).toEqual({ text: 'No chat models.', error: false });
    api.checkAi.mockResolvedValueOnce({ backend: 'openai-1', ready: false, message: 'The server at 127.0.0.1:8002 does not answer.' });
    await model.check('openai-1');
    expect(row('openai-1').report).toEqual({ text: 'The server at 127.0.0.1:8002 does not answer.', error: true });
    expect(details('openai-1').model.list).toEqual([]);
    api.checkAi.mockRejectedValueOnce(new Error('refused'));
    await model.check('openai-1');
    expect(row('openai-1').report).toEqual({ text: 'The check failed.', error: true });
  });

  it('shows the answer of an oMLX whose address changed since the window last heard', async () => {
    set({ omlxAddress: HERE });
    main.state = { ...main.state, omlxAddress: 'http://127.0.0.1:8100/v1' }; // oMLX's own settings changed
    await model.check('omlx');
    expect(details('omlx').found?.text).toBe('Address found: http://127.0.0.1:8100/v1');
    expect(details('omlx').check.report).toEqual({ text: '2 models.', error: false });
  });

  it('chooses a model from the list it brought', async () => {
    await model.check('openai-1');
    expect(await model.pick('openai-1', 'gemma')).toBe(true);
    expect(api.setAiEntry.mock.calls).toEqual([['openai-1', 'model', 'gemma']]);
    expect(details('openai-1').model).toMatchObject({ value: 'gemma', error: null });
    expect(details('openai-1').check.report).toEqual({ text: '2 models.', error: false }); // the list stays
  });

  it('asks nothing while what is typed is refused', async () => {
    api.setAiEntry.mockResolvedValueOnce({ ok: false, message: 'no' });
    model.type('openai-1', 'address', 'nonsense');
    await model.check('openai-1');
    expect(api.checkAi).not.toHaveBeenCalled();
    expect(details('openai-1').check).toMatchObject({ running: false, report: null });
    // another entry is checked all the same
    await model.check('omlx');
    expect(api.checkAi.mock.calls).toEqual([['omlx']]);
  });

  it('forgets an answer when the server changes, and ignores a late one', async () => {
    for (const change of [{ address: 'https://api.example.com/v1', server: 'https://api.example.com/v1' }, { keySaved: true }]) {
      await model.check('openai-1');
      setOne('openai-1', change);
      expect(details('openai-1').check, JSON.stringify(change)).toMatchObject({ running: false, report: null });
      expect(details('openai-1').model.list).toEqual([]);
    }
    await model.check('omlx');
    set({ omlxAddress: 'http://127.0.0.1:8100/v1' });
    expect(row('omlx').report).toBeNull();
    await model.check('openai-1');
    setOne('openai-1', { model: 'gemma', name: '서버' });
    set({ backend: 'claude-code' });
    expect(row('openai-1').report).not.toBeNull();
    const late = held<AiState>();
    api.checkAi.mockReturnValueOnce(late.promise);
    const done = model.check('openai-1');
    await vi.waitFor(() => expect(api.checkAi.mock.calls.length).toBeGreaterThan(4));
    setOne('openai-1', { address: 'http://127.0.0.1:9999/v1', server: 'http://127.0.0.1:9999/v1' });
    late.answer(models('openai-1'));
    await done;
    expect(details('openai-1').check).toMatchObject({ running: false, report: null });
  });

  it('keeps each entry’s answer to itself', async () => {
    const first = held<AiState>();
    const second = held<AiState>();
    api.checkAi.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const one = model.check('openai-1');
    const two = model.check('claude-1');
    await vi.waitFor(() => expect(api.checkAi).toHaveBeenCalledTimes(2));
    second.answer({ backend: 'claude-1', ready: false, message: 'Enter your Claude API key in Settings.' });
    first.answer(models('openai-1'));
    await Promise.all([one, two]);
    expect(row('openai-1').report).toEqual({ text: '2 models.', error: false });
    expect(row('claude-1').report).toEqual({ text: 'Enter your Claude API key in Settings.', error: true });
    expect(row('omlx').report).toBeNull();
  });
});

describe('Check, for Claude Code', () => {
  it('says that it is ready, or why not, with the command to copy', async () => {
    api.checkAi.mockResolvedValueOnce({ backend: 'claude-code', ready: true, models: [], where: 'Anthropic, through Claude Code' });
    await model.check('claude-code');
    expect(api.checkAi.mock.calls).toEqual([['claude-code']]);
    expect(details('claude-code').check).toEqual({ running: false, report: { text: 'Claude Code is installed and signed in.', error: false }, command: null, copied: false });
    api.checkAi.mockResolvedValueOnce({ backend: 'claude-code', ready: false, message: 'Claude Code is signed out.', command: 'claude auth login' });
    await model.check('claude-code');
    expect(details('claude-code').check).toEqual({ running: false, report: { text: 'Claude Code is signed out.', error: true }, command: 'claude auth login', copied: false });
  });

  it('writes the program’s path first, and forgets the answer when the path changes', async () => {
    model.type('claude-code', 'path', '/opt/homebrew/bin/claude');
    await model.check('claude-code');
    expect(api.setAiEntry.mock.calls).toEqual([['claude-code', 'path', '/opt/homebrew/bin/claude']]);
    expect(api.checkAi).toHaveBeenCalledTimes(1);
    setOne('claude-code', { path: '' });
    expect(row('claude-code').report).toBeNull();
  });

  it('copies the command main holds, and says so for a moment', async () => {
    vi.useFakeTimers();
    model.unfold('claude-code');
    await model.copyCommand();
    expect(api.copyAiCommand).toHaveBeenCalledWith();
    expect(details('claude-code').check.copied).toBe(true);
    await vi.advanceTimersByTimeAsync(1500);
    expect(details('claude-code').check.copied).toBe(false);
    api.copyAiCommand.mockResolvedValueOnce(false);
    await model.copyCommand();
    expect(details('claude-code').check.copied).toBe(false);
  });
});

describe('the key', () => {
  it('says whether one is saved for the server, and needs a server', () => {
    expect(details('openai-1').key).toEqual({ usable: true, saved: false, status: 'No key is saved for this server.', report: null });
    setOne('openai-1', { keySaved: true });
    expect(details('openai-1').key).toMatchObject({ saved: true, status: 'A key is saved for this server.' });
    setOne('openai-1', { address: '', server: '', keySaved: false });
    expect(details('openai-1').key).toEqual({ usable: false, saved: false, status: 'Enter the server’s address first.', report: null });
    // a Claude endpoint without an address has Anthropic's
    expect(details('claude-1').key).toMatchObject({ usable: true, status: 'No key is saved for this server.' });
  });

  it('cannot be saved while the address typed is refused: Save would save nothing', async () => {
    api.setAiEntry.mockResolvedValueOnce({ ok: false, message: 'no' });
    model.type('openai-1', 'address', 'nonsense');
    expect(await model.commit('openai-1', 'address')).toBe(false);
    expect(details('openai-1').address?.error).toBe('no');
    expect(details('openai-1').key?.usable).toBe(false);
    // Escape, back to the server that is set
    model.revert('openai-1', 'address');
    expect(details('openai-1').key?.usable).toBe(true);
  });

  it('goes to main once, with the entry and the server it is for, and is kept nowhere', async () => {
    await model.check('openai-1');
    expect(await model.saveKey('openai-1', `  ${KEY} `)).toBe(true);
    expect(api.setAiKey.mock.calls).toEqual([['openai-1', HERE, KEY]]);
    expect(details('openai-1').key).toEqual({ usable: true, saved: true, status: 'A key is saved for this server.', report: { text: 'Key saved.', error: false } });
    expect(JSON.stringify(model.view())).not.toContain('4f1c');
    // the list was asked for without it
    expect(row('openai-1').report).toBeNull();
    await model.removeKey('openai-1');
    expect(api.setAiKey.mock.calls.at(-1)).toEqual(['openai-1', HERE, '']);
    expect(details('openai-1').key).toMatchObject({ saved: false, report: { text: 'Key removed.', error: false } });
    await model.saveKey('claude-1', KEY);
    expect(api.setAiKey.mock.calls.at(-1)).toEqual(['claude-1', ANTHROPIC, KEY]);
    expect(details('openai-1').key?.report).toEqual({ text: 'Key removed.', error: false }); // each entry's own
  });

  it('forgets a check also when a saved key is replaced', async () => {
    setOne('openai-1', { keySaved: true });
    await model.check('openai-1');
    await model.saveKey('openai-1', KEY);
    expect(row('openai-1').report).toBeNull();
  });

  it('is for the server typed, which is written first', async () => {
    model.type('openai-1', 'address', 'https://api.example.com/v1');
    expect(await model.saveKey('openai-1', KEY)).toBe(true);
    expect(api.setAiKey.mock.calls).toEqual([['openai-1', 'https://api.example.com/v1', KEY]]);
  });

  it('is not sent when it is blank, or there is no server, or the address typed is refused', async () => {
    expect(await model.saveKey('openai-1', '   ')).toBe(false);
    expect(await model.saveKey('claude-code', KEY)).toBe(false);
    expect(await model.saveKey('omlx', KEY)).toBe(false);
    api.setAiEntry.mockResolvedValueOnce({ ok: false, message: 'no' });
    model.type('openai-1', 'address', 'nonsense');
    expect(await model.saveKey('openai-1', KEY)).toBe(false);
    model.revert('openai-1', 'address');
    setOne('openai-1', { address: '', server: '' });
    expect(await model.saveKey('openai-1', KEY)).toBe(false);
    expect(api.setAiKey).not.toHaveBeenCalled();
  });

  it('says why it could not be saved, until the server changes', async () => {
    api.setAiKey.mockResolvedValueOnce({ ok: false, message: 'TeXforge cannot save the key, because this system offers no way to encrypt it.' });
    expect(await model.saveKey('openai-1', KEY)).toBe(false);
    expect(details('openai-1').key?.report).toEqual({ text: 'TeXforge cannot save the key, because this system offers no way to encrypt it.', error: true });
    api.setAiKey.mockRejectedValueOnce(new Error(`refused ${KEY}`));
    await model.removeKey('openai-1');
    expect(details('openai-1').key?.report).toEqual({ text: 'Could not remove the key.', error: true });
    setOne('openai-1', { address: 'https://api.example.com/v1', server: 'https://api.example.com/v1' });
    expect(details('openai-1').key?.report).toBeNull();
  });
});
