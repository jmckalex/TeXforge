// The Settings window's AI Side Bar part without a page (src/settings/ai-model.ts): what is typed
// is written when the field is left; Check checks what is written, and its answer is forgotten
// when the server changes; the key goes to main once and is kept nowhere; every outcome is said in
// words. Also the part's place in the side bar (sections.ts).

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AiPartModel, type AiPartModelApi } from '../src/settings/ai-model.ts';
import { withExtraSections } from '../src/settings/sections.ts';
import type { AiState } from '../src/shared/ai-api.ts';
import type { AiPartField, AiPartState, AiSetResult } from '../src/shared/settings-window-api.ts';

const HERE: AiPartState = {
  backend: 'openai',
  omlx: false,
  address: 'http://127.0.0.1:8002/v1',
  model: '',
  claudeModel: '',
  claudeEffort: '',
  claudePath: '',
  tools: 'own',
  omlxAddress: null,
  keySaved: false,
  where: 'On this Mac',
  claudeModels: [{ id: '', label: 'Claude Code’s choice' }, { id: 'fable', label: 'Fable' }, { id: 'opus', label: 'Opus' }, { id: 'sonnet', label: 'Sonnet' }],
};
const KEY = 'sk-made-up-4f1c';
const MODELS: AiState = { backend: 'openai', ready: true, where: 'On this Mac', models: [{ id: 'qwen3', label: 'Qwen 3', loaded: true }, { id: 'gemma', label: 'Gemma' }] };

/** Main, as far as the part uses it: it keeps what is set, as `made` says. */
function fakeApi() {
  const main = {
    state: HERE,
    made: (field: AiPartField, value: string | boolean): Partial<AiPartState> => ({ [field]: value }),
  };
  const api = {
    ai: vi.fn(async (): Promise<AiPartState> => main.state),
    setAi: vi.fn(async (field: AiPartField, value: string | boolean): Promise<AiSetResult> => ({ ok: true, state: (main.state = { ...main.state, ...main.made(field, value) }) })),
    setAiKey: vi.fn(async (_address: string, key: string): Promise<AiSetResult> => ({ ok: true, state: (main.state = { ...main.state, keySaved: key !== '' }) })),
    checkAi: vi.fn(async (_backend: string): Promise<AiState> => MODELS),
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
  model.setState(HERE);
});
afterEach(() => vi.useRealTimers());

const set = (state: Partial<AiPartState>): void => model.setState((main.state = { ...main.state, ...state }));
/** An answer that comes when the test says. */
function held<T>(): { promise: Promise<T>; answer: (value: T) => void } {
  let answer!: (value: T) => void;
  const promise = new Promise<T>((r) => (answer = r));
  return { promise, answer };
}

describe('what is shown', () => {
  it('is nothing to change until main has said what is set', () => {
    const fresh = new AiPartModel(api, () => undefined);
    expect(fresh.view()).toMatchObject({ known: false, backend: 'openai', omlx: false, address: { value: '', error: null } });
    expect(model.view()).toMatchObject({ known: true, address: { value: HERE.address, error: null }, where: 'On this Mac' });
    expect(changes).toBe(1);
  });

  it('says where the text goes, and when no server is set up', () => {
    set({ where: 'api.example.com' });
    expect(model.view().where).toBe('api.example.com');
    set({ where: 'Anthropic, through Claude Code' });
    expect(model.view().where).toBe('Anthropic, through Claude Code');
    set({ where: '' });
    expect(model.view().where).toBe('No server is set up yet.');
  });

  it('says what oMLX’s settings name, or that it is not set up, as a warning while its switch is on', () => {
    expect(model.view().found).toEqual({ text: 'oMLX is not set up on this Mac.', warning: false });
    set({ omlx: true });
    expect(model.view().found).toEqual({ text: 'oMLX is not set up on this Mac.', warning: true });
    set({ omlxAddress: 'http://127.0.0.1:8002/v1' });
    expect(model.view().found).toEqual({ text: 'Address found: http://127.0.0.1:8002/v1', warning: false });
  });

  it('lists Claude Code’s models as main names them, and follows when their versions come', () => {
    expect(model.view().claudeModel).toEqual({ value: '', list: [{ value: '', label: 'Claude Code’s choice' }, { value: 'fable', label: 'Fable' }, { value: 'opus', label: 'Opus' }, { value: 'sonnet', label: 'Sonnet' }] });
    set({ claudeModel: 'claude-opus-4-1', claudeModels: [{ id: '', label: 'Claude Code’s choice (Opus 5.5)' }, { id: 'claude-opus-4-1', label: 'Opus 4.1' }] });
    expect(model.view().claudeModel).toEqual({ value: 'claude-opus-4-1', list: [{ value: '', label: 'Claude Code’s choice (Opus 5.5)' }, { value: 'claude-opus-4-1', label: 'Opus 4.1' }] });
  });

  it('lists the levels of effort the model takes, and shows the one it works at', () => {
    const list = (...values: string[]) => [{ value: '', label: 'Default' }, { value: 'low', label: 'Low' }, { value: 'medium', label: 'Medium' }, { value: 'high', label: 'High' }, { value: 'xhigh', label: 'Extra High' }, { value: 'max', label: 'Max' }].filter((c) => !values.includes(c.value));
    expect(model.view().claudeEffort).toEqual({ value: '', list: list() }); // not known yet: all of them
    set({ claudeModel: 'claude-opus-4-6', claudeEffort: 'xhigh', claudeModels: [{ id: '', label: 'Claude Code’s choice' }, { id: 'claude-opus-4-6', label: 'Opus 4.6', efforts: ['low', 'medium', 'high', 'max'] }] });
    expect(model.view().claudeEffort).toEqual({ value: 'high', list: list('xhigh') });
    set({ claudeModels: [{ id: 'claude-opus-4-6', label: 'Opus 4.6', efforts: [] }] });
    expect(model.view().claudeEffort).toEqual({ value: '', list: [{ value: '', label: 'Default' }] });
  });

  it('puts the part after Themes, which is after Window', () => {
    const extra = [{ id: 'themes', after: 'window' }, { id: 'ai', after: 'themes' }];
    expect(withExtraSections([{ id: 'editor' }, { id: 'window' }, { id: 'snippets' }], extra).map((s) => s.id)).toEqual(['editor', 'window', 'themes', 'ai', 'snippets']);
  });
});

describe('what is set', () => {
  it('is written at once for a switch or a popup; a refused one shows what is set', async () => {
    await model.set('omlx', true);
    await model.set('backend', 'claude-code');
    await model.set('claudeModel', 'opus');
    await model.set('claudeEffort', 'high');
    expect(api.setAi.mock.calls).toEqual([['omlx', true], ['backend', 'claude-code'], ['claudeModel', 'opus'], ['claudeEffort', 'high']]);
    expect(model.view()).toMatchObject({ omlx: true, backend: 'claude-code', claudeModel: { value: 'opus' }, claudeEffort: { value: 'high' } });
    api.setAi.mockResolvedValueOnce({ ok: false, message: 'no' });
    const before = changes;
    await model.set('backend', 'openai');
    expect(model.view().backend).toBe('claude-code');
    expect(changes).toBeGreaterThan(before); // the popup is drawn again as it was
  });

  it('is written when a field typed in is left, not while typing, and shows what main made of it', async () => {
    main.made = (field, value) => ({ [field]: field === 'address' ? `${String(value)}/v1` : value });
    model.type('address', 'http://127.0.0.1');
    model.type('address', 'http://127.0.0.1:1234');
    expect(api.setAi).not.toHaveBeenCalled();
    expect(model.view().address.value).toBe('http://127.0.0.1:1234');
    expect(await model.commit('address')).toBe(true);
    expect(api.setAi.mock.calls).toEqual([['address', 'http://127.0.0.1:1234']]);
    expect(model.view().address).toEqual({ value: 'http://127.0.0.1:1234/v1', error: null });
    // nothing typed, or typed back to what is set: nothing to write
    expect(await model.commit('address')).toBe(true);
    model.type('address', 'http://127.0.0.1:1234/v1');
    expect(await model.commit('address')).toBe(true);
    expect(api.setAi).toHaveBeenCalledTimes(1);
  });

  it('writes a value once, however often the field is left while main answers', async () => {
    const reply = held<AiSetResult>();
    api.setAi.mockReturnValueOnce(reply.promise);
    model.type('model', 'qwen3');
    const first = model.commit('model');
    const second = model.commit('model');
    reply.answer({ ok: true, state: { ...HERE, model: 'qwen3' } });
    expect(await Promise.all([first, second])).toEqual([true, true]);
    expect(api.setAi).toHaveBeenCalledTimes(1);
  });

  it('keeps what was typed while main answered, and writes it in its turn', async () => {
    const reply = held<AiSetResult>();
    api.setAi.mockReturnValueOnce(reply.promise);
    model.type('model', 'qwen');
    const first = model.commit('model');
    model.type('model', 'qwen3');
    reply.answer({ ok: true, state: { ...HERE, model: 'qwen' } });
    await first;
    expect(model.view().model.value).toBe('qwen3');
    await model.commit('model');
    expect(api.setAi.mock.calls.at(-1)).toEqual(['model', 'qwen3']);
  });

  it('keeps a refused value in its field with the reason, until it is mended or given back', async () => {
    const why = 'Use https:// for example.com: plain http:// is only for this Mac, private networks and Tailscale.';
    api.setAi.mockResolvedValueOnce({ ok: false, message: why });
    model.type('address', 'http://example.com');
    expect(await model.commit('address')).toBe(false);
    expect(model.view().address).toEqual({ value: 'http://example.com', error: why });
    // Escape gives back what is set
    model.revert('address');
    expect(model.view().address).toEqual({ value: HERE.address, error: null });
    api.setAi.mockRejectedValueOnce(new Error('Error invoking remote method'));
    model.type('claudePath', 'claude');
    expect(await model.commit('claudePath')).toBe(false);
    expect(model.view().claudePath).toEqual({ value: 'claude', error: 'Could not save the setting.' });
    // the same words again are asked again, as main may take them now
    expect(await model.commit('claudePath')).toBe(true);
    expect(model.view().claudePath.error).toBeNull();
  });

  it('leaves a field being typed in alone when the settings change elsewhere', () => {
    model.type('model', 'half a na');
    set({ model: 'from the menu', address: 'https://api.example.com/v1' });
    expect(model.view().model.value).toBe('half a na');
    expect(model.view().address.value).toBe('https://api.example.com/v1');
  });
});

describe('Check, for the server', () => {
  it('writes what is typed first, then asks, and says how many models there are', async () => {
    const answer = held<AiState>();
    api.checkAi.mockReturnValueOnce(answer.promise);
    model.type('address', 'http://127.0.0.1:1234/v1');
    const done = model.check('openai');
    expect(model.view().server).toEqual({ running: true, report: { text: 'Checking…', error: false } });
    await vi.waitFor(() => expect(api.checkAi).toHaveBeenCalled());
    expect(api.setAi.mock.calls).toEqual([['address', 'http://127.0.0.1:1234/v1']]);
    expect(model.view().server.running).toBe(true);
    void model.check('openai'); // one question at a time
    answer.answer(MODELS);
    await done;
    expect(api.checkAi.mock.calls).toEqual([['openai']]);
    expect(model.view().server).toEqual({ running: false, report: { text: '2 models.', error: false } });
    expect(model.view().model.list).toEqual([{ value: 'qwen3', label: 'Qwen 3 (loaded)' }, { value: 'gemma', label: 'Gemma' }]);
  });

  it('says one model, none, or why there is no list', async () => {
    api.checkAi.mockResolvedValueOnce({ ...MODELS, ready: true, models: [{ id: 'a', label: 'a' }] } as AiState);
    await model.check('openai');
    expect(model.view().server.report).toEqual({ text: '1 model.', error: false });
    api.checkAi.mockResolvedValueOnce({ ...MODELS, ready: true, models: [] } as AiState);
    await model.check('openai');
    expect(model.view().server.report).toEqual({ text: 'No chat models.', error: false });
    api.checkAi.mockResolvedValueOnce({ backend: 'openai', ready: false, message: 'The server at 127.0.0.1:8002 does not answer.' });
    await model.check('openai');
    expect(model.view().server.report).toEqual({ text: 'The server at 127.0.0.1:8002 does not answer.', error: true });
    expect(model.view().model.list).toEqual([]);
    api.checkAi.mockRejectedValueOnce(new Error('refused'));
    await model.check('openai');
    expect(model.view().server.report).toEqual({ text: 'The check failed.', error: true });
  });

  it('shows the answer of an oMLX whose address changed since the window last heard', async () => {
    set({ omlx: true, omlxAddress: 'http://127.0.0.1:8002/v1' });
    main.state = { ...main.state, omlxAddress: 'http://127.0.0.1:8100/v1' }; // oMLX's own settings changed
    await model.check('openai');
    expect(model.view().found.text).toBe('Address found: http://127.0.0.1:8100/v1');
    expect(model.view().server.report).toEqual({ text: '2 models.', error: false });
  });

  it('chooses a model from the list it brought', async () => {
    await model.check('openai');
    expect(await model.pick('gemma')).toBe(true);
    expect(api.setAi.mock.calls).toEqual([['model', 'gemma']]);
    expect(model.view().model).toMatchObject({ value: 'gemma', error: null });
    expect(model.view().server.report).toEqual({ text: '2 models.', error: false }); // the list stays
  });

  it('asks nothing while what is typed is refused', async () => {
    api.setAi.mockResolvedValueOnce({ ok: false, message: 'no' });
    model.type('address', 'nonsense');
    await model.check('openai');
    expect(api.checkAi).not.toHaveBeenCalled();
    expect(model.view().server).toEqual({ running: false, report: null });
  });

  it('checks oMLX whatever was typed as another server’s address', async () => {
    api.setAi.mockResolvedValueOnce({ ok: false, message: 'no' });
    model.type('address', 'nonsense');
    await model.commit('address');
    set({ omlx: true });
    await model.check('openai');
    expect(api.checkAi.mock.calls).toEqual([['openai']]);
    expect(api.setAi).toHaveBeenCalledTimes(1);
  });

  it('forgets an answer when the server changes, and ignores a late one', async () => {
    for (const change of [{ address: 'https://api.example.com/v1' }, { omlx: true }, { omlxAddress: 'http://127.0.0.1:8100/v1' }, { keySaved: true }]) {
      await model.check('openai');
      set(change);
      expect(model.view().server, JSON.stringify(change)).toEqual({ running: false, report: null });
      expect(model.view().model.list).toEqual([]);
    }
    await model.check('openai');
    set({ model: 'gemma', claudeModel: 'opus', backend: 'openai' });
    expect(model.view().server.report).not.toBeNull();
    const late = held<AiState>();
    api.checkAi.mockReturnValueOnce(late.promise);
    const done = model.check('openai');
    await vi.waitFor(() => expect(api.checkAi.mock.calls.length).toBeGreaterThan(5));
    set({ address: 'http://127.0.0.1:9999/v1' });
    late.answer(MODELS);
    await done;
    expect(model.view().server).toEqual({ running: false, report: null });
  });
});

describe('Check, for Claude Code', () => {
  beforeEach(() => set({ backend: 'claude-code' }));

  it('says that it is ready, or why not, with the command to copy', async () => {
    api.checkAi.mockResolvedValueOnce({ backend: 'claude-code', ready: true, models: [], where: 'Anthropic, through Claude Code' });
    await model.check('claude-code');
    expect(api.checkAi.mock.calls).toEqual([['claude-code']]);
    expect(model.view().claude).toEqual({ running: false, report: { text: 'Claude Code is installed and signed in.', error: false }, command: null, copied: false });
    api.checkAi.mockResolvedValueOnce({ backend: 'claude-code', ready: false, message: 'Claude Code is signed out.', command: 'claude auth login' });
    await model.check('claude-code');
    expect(model.view().claude).toEqual({ running: false, report: { text: 'Claude Code is signed out.', error: true }, command: 'claude auth login', copied: false });
    // the server's answer is its own
    expect(model.view().server).toEqual({ running: false, report: null });
  });

  it('writes the program’s path first, and forgets the answer when the path changes', async () => {
    model.type('claudePath', '/opt/homebrew/bin/claude');
    await model.check('claude-code');
    expect(api.setAi.mock.calls).toEqual([['claudePath', '/opt/homebrew/bin/claude']]);
    expect(api.checkAi).toHaveBeenCalledTimes(1);
    set({ claudePath: '' });
    expect(model.view().claude.report).toBeNull();
  });

  it('copies the command main holds, and says so for a moment', async () => {
    vi.useFakeTimers();
    await model.copyCommand();
    expect(api.copyAiCommand).toHaveBeenCalledWith();
    expect(model.view().claude.copied).toBe(true);
    await vi.advanceTimersByTimeAsync(1500);
    expect(model.view().claude.copied).toBe(false);
    api.copyAiCommand.mockResolvedValueOnce(false);
    await model.copyCommand();
    expect(model.view().claude.copied).toBe(false);
  });
});

describe('the key', () => {
  it('says whether one is saved for the server, and needs a server', () => {
    expect(model.view().key).toEqual({ usable: true, saved: false, status: 'No key is saved for this server.', report: null });
    set({ keySaved: true });
    expect(model.view().key).toMatchObject({ saved: true, status: 'A key is saved for this server.' });
    set({ address: '', keySaved: false });
    expect(model.view().key).toEqual({ usable: false, saved: false, status: 'Enter the server’s address first.', report: null });
  });

  it('cannot be saved while the address typed is refused: Save would save nothing', async () => {
    api.setAi.mockResolvedValueOnce({ ok: false, message: 'no' });
    model.type('address', 'nonsense');
    expect(await model.commit('address')).toBe(false);
    expect(model.view().address.error).toBe('no');
    expect(model.view().key.usable).toBe(false);
    // Escape, back to the server that is set
    model.revert('address');
    expect(model.view().key.usable).toBe(true);
  });

  it('goes to main once, with the server it is for, and is kept nowhere', async () => {
    await model.check('openai');
    expect(await model.saveKey(`  ${KEY} `)).toBe(true);
    expect(api.setAiKey.mock.calls).toEqual([[HERE.address, KEY]]);
    expect(model.view().key).toEqual({ usable: true, saved: true, status: 'A key is saved for this server.', report: { text: 'Key saved.', error: false } });
    expect(JSON.stringify(model.view())).not.toContain('4f1c');
    // the list was asked for without it
    expect(model.view().server.report).toBeNull();
    await model.removeKey();
    expect(api.setAiKey.mock.calls.at(-1)).toEqual([HERE.address, '']);
    expect(model.view().key).toMatchObject({ saved: false, report: { text: 'Key removed.', error: false } });
  });

  it('forgets a check also when a saved key is replaced', async () => {
    set({ keySaved: true });
    await model.check('openai');
    await model.saveKey(KEY);
    expect(model.view().server.report).toBeNull();
  });

  it('is for the server typed, which is written first', async () => {
    model.type('address', 'https://api.example.com/v1');
    expect(await model.saveKey(KEY)).toBe(true);
    expect(api.setAiKey.mock.calls).toEqual([['https://api.example.com/v1', KEY]]);
  });

  it('is not sent when it is blank, or there is no server, or the address typed is refused', async () => {
    expect(await model.saveKey('   ')).toBe(false);
    api.setAi.mockResolvedValueOnce({ ok: false, message: 'no' });
    model.type('address', 'nonsense');
    expect(await model.saveKey(KEY)).toBe(false);
    model.revert('address');
    set({ address: '' });
    expect(await model.saveKey(KEY)).toBe(false);
    expect(api.setAiKey).not.toHaveBeenCalled();
  });

  it('says why it could not be saved, until the server changes', async () => {
    api.setAiKey.mockResolvedValueOnce({ ok: false, message: 'TeXforge cannot save the key, because this system offers no way to encrypt it.' });
    expect(await model.saveKey(KEY)).toBe(false);
    expect(model.view().key.report).toEqual({ text: 'TeXforge cannot save the key, because this system offers no way to encrypt it.', error: true });
    api.setAiKey.mockRejectedValueOnce(new Error(`refused ${KEY}`));
    await model.removeKey();
    expect(model.view().key.report).toEqual({ text: 'Could not remove the key.', error: true });
    set({ address: 'https://api.example.com/v1' });
    expect(model.view().key.report).toBeNull();
  });
});
