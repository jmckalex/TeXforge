// The AI side bar's list of backends (main/ai/backend-list.ts, main/settings.ts, shared/ai-backends.ts,
// docs/27 §8): how a settings file from before becomes the list, what an entry, an ID and a name may
// be, what a window may change, and what it is told. Files only: nothing is sent, nothing started.

import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { checkAddress } from '../src/main/ai/address.ts';
import { ANTHROPIC_ADDRESS } from '../src/main/ai/anthropic.ts';
import { defaultBackends, serverAddress, setEntry, type AiChoices } from '../src/main/ai/backend-list.ts';
import { applyRendererPatch, defaultUserSettings, rendererView, sanitizeUserSettings, UserSettingsStore, type UserSettings } from '../src/main/settings.ts';
import { AI_BACKENDS_MAX, canAdd, freeId, groupName, newEntry, runsAt, sentTo } from '../src/shared/ai-backends.ts';
import type { AiBackendEntry, AiBackendView, AiKind } from '../src/shared/ai-api.ts';

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'tf-ai-list-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const entry = (id: string, kind: AiKind, more: Partial<AiBackendEntry> = {}): AiBackendEntry => ({ id, kind, on: true, name: '', address: '', omlx: false, path: '', ...more });
const CLAUDE_CODE = entry('claude-code', 'claude-code');
const OMLX_OFF = entry('omlx', 'openai', { on: false, omlx: true });
const fav = (backend: string, model: string, label = model): { backend: string; model: string; label: string } => ({ backend, model, label });
/** `ai` of a file, as it is read. */
const read = (ai: unknown): UserSettings['ai'] => sanitizeUserSettings({ ai }).settings.ai;
const problems = (ai: unknown): string[] => sanitizeUserSettings({ ai }).problems;
/** The fields `ai` had before the list, which are not written any more. */
const OLD = ['omlx', 'address', 'model', 'claudeModel', 'claudeEffort', 'claudePath'];

/** Read `ai` from a file, write it again as the store does, and read it once more. */
async function written(ai: unknown): Promise<{ first: UserSettings['ai']; file: Record<string, unknown>; again: UserSettings['ai']; problems: string[] }> {
  const file = path.join(dir, 'settings.json');
  await writeFile(file, JSON.stringify({ version: 1, ai }));
  const store = await UserSettingsStore.load(dir);
  const first = structuredClone(store.get().ai);
  await store.update(() => undefined);
  const held = (JSON.parse(await readFile(file, 'utf8')) as { ai: Record<string, unknown> }).ai;
  const next = await UserSettingsStore.load(dir);
  return { first, file: held, again: next.get().ai, problems: next.loadProblems };
}

describe('a settings file from before the list', () => {
  it('with oMLX and favorites: Claude Code, then the server with the ID openai, on; models, favorites and who answers stay', async () => {
    const old = { backend: 'openai', omlx: true, address: '', model: 'Qwen3-Coder-30B', claudeModel: '', claudeEffort: '', claudePath: '', favorites: [fav('openai', 'Qwen3-Coder-30B'), fav('claude-code', 'opus', 'Opus 5.5')], tools: 'own' };
    expect(problems(old)).toEqual([]);
    const wanted = { backends: [CLAUDE_CODE, entry('openai', 'openai', { omlx: true })], backend: 'openai', models: { openai: 'Qwen3-Coder-30B' }, efforts: {}, favorites: old.favorites, tools: 'own', apa7Switch: true };
    expect(read(old)).toEqual(wanted);
    const { file, again, problems: found } = await written(old);
    expect(again).toEqual(wanted);
    expect(file).toEqual(wanted);
    expect(found).toEqual([]);
  });

  it('with a server’s address: the server keeps it as it was, so its saved key is still found', async () => {
    const old = { backend: 'openai', omlx: false, address: 'http://192.168.1.7:11434', model: 'gemma-4:12b' };
    const { first, file, again } = await written(old);
    const server = first.backends.find((b) => b.id === 'openai')!;
    expect(server).toEqual(entry('openai', 'openai', { address: 'http://192.168.1.7:11434/v1' }));
    // the key is kept by the address, as checkAddress() gives it
    expect(serverAddress(server)).toBe((checkAddress(old.address) as { address: string }).address);
    expect(first).toMatchObject({ backend: 'openai', models: { openai: 'gemma-4:12b' } });
    expect(again).toEqual(first);
    for (const k of OLD) expect(file, k).not.toHaveProperty(k);
  });

  it('with Claude Code, its path and effort: the path goes to its entry; with no server set up, the ready-made oMLX, off', async () => {
    const old = {
      backend: 'claude-code', omlx: false, address: '', model: '', claudeModel: 'claude-opus-5-5', claudeEffort: 'max', claudePath: '/Users/kim/.local/bin/claude',
      favorites: [fav('claude-code', '', 'Claude Code’s choice'), fav('claude-code', 'claude-fable-5-2', 'Fable 5.2')], tools: 'mcp',
    };
    expect(problems(old)).toEqual([]);
    const wanted = {
      backends: [entry('claude-code', 'claude-code', { path: '/Users/kim/.local/bin/claude' }), OMLX_OFF],
      backend: 'claude-code', models: { 'claude-code': 'claude-opus-5-5' }, efforts: { 'claude-code': 'max' },
      favorites: old.favorites, tools: 'mcp', apa7Switch: true,
    };
    expect(read(old)).toEqual(wanted);
    const { again, file } = await written(old);
    expect(again).toEqual(wanted);
    expect(file).toEqual(wanted);
  });

  it('with a server’s model or favorites and no server set up any more: oMLX, off, takes the ID openai, and keeps them', async () => {
    for (const old of [
      { backend: 'openai', omlx: false, address: '', model: '', favorites: [fav('openai', 'gemma'), fav('claude-code', '')] },
      { backend: 'claude-code', omlx: false, address: '', model: 'gemma', favorites: [] },
    ]) {
      expect(problems(old)).toEqual([]);
      const ai = read(old);
      expect(ai.backends).toEqual([CLAUDE_CODE, entry('openai', 'openai', { on: false, omlx: true })]);
      expect(ai.favorites).toEqual(old.favorites);
      expect(ai.backend).toBe(old.backend);
      expect(ai.models).toEqual(old.model ? { openai: old.model } : {});
      const { again } = await written(old);
      expect(again).toEqual(ai);
    }
  });

  it('with oMLX on and an address too: the address is not lost', () => {
    const old = { omlx: true, address: 'https://api.example.com/v1' };
    expect(read(old).backends[1]).toEqual(entry('openai', 'openai', { omlx: true, address: 'https://api.example.com/v1' }));
  });

  it('with no server set up, and nothing chosen: nobody answers, as for a new user', async () => {
    const fresh = { backends: [CLAUDE_CODE, OMLX_OFF], backend: '', models: {}, efforts: {}, favorites: [], tools: 'own', apa7Switch: true };
    expect(defaultUserSettings().ai).toEqual(fresh);
    expect(defaultBackends()).toEqual(fresh.backends);
    expect(sanitizeUserSettings({}).settings.ai).toEqual(fresh);
    expect(read({})).toEqual(fresh);
    // the old default asked a server, and none was set up
    expect(read({ backend: 'openai', omlx: false, address: '', model: '', claudeModel: '', claudeEffort: '', claudePath: '', favorites: [] })).toEqual(fresh);
    // no `ai` at all: a file from before the side bar
    const file = path.join(dir, 'settings.json');
    await writeFile(file, JSON.stringify({ version: 1, editor: { fontSize: 15 } }));
    const store = await UserSettingsStore.load(dir);
    expect(store.get().ai).toEqual(fresh);
    expect(store.loadProblems).toEqual([]);
  });

  it('that is damaged: each wrong field is named, the list is made of the rest, and it is stable then', async () => {
    const old = { backend: 'codex', omlx: 'yes', address: 'example.com', model: 'a\nb', claudeModel: '--help', claudeEffort: 'ultra', claudePath: 'claude', favorites: 'all', tools: 'mine' };
    expect([...problems(old)].sort()).toEqual(['ai.address', 'ai.backend', 'ai.claudeEffort', 'ai.claudeModel', 'ai.claudePath', 'ai.favorites', 'ai.model', 'ai.omlx', 'ai.tools']);
    const { first, again, problems: found } = await written(old);
    expect(first).toEqual(defaultUserSettings().ai);
    expect(again).toEqual(first);
    expect(found).toEqual([]);
  });

  it('is not made into a list again once it has one, also when that list is empty', async () => {
    const ai = { backends: [], backend: '', models: {}, efforts: {}, favorites: [], tools: 'own', apa7Switch: false };
    // old fields left beside the list are ignored, and dropped at the next write
    const { first, file } = await written({ ...ai, omlx: true, address: 'http://127.0.0.1:8002/v1', claudeModel: 'opus' });
    expect(first).toEqual(ai);
    expect(file).toEqual(ai);
  });

  it('keeps what ai does not know, when it is written', async () => {
    const { file } = await written({ omlx: true, temperature: 0.2 });
    expect(file['temperature']).toBe(0.2);
    for (const k of OLD) expect(file, k).not.toHaveProperty(k);
  });
});

describe('the entries of the list', () => {
  const ok = [CLAUDE_CODE, entry('claude-1', 'claude', { name: 'Work' }), entry('openai-3', 'openai', { on: false, address: 'https://llm.example.org/v1' })];

  it('one with something wrong is left out and the others are kept', () => {
    const bad = [
      entry('openai-1', 'openai', { address: 'http://example.com/v1' }), // plain http across the internet
      entry('openai-2', 'openai', { address: 'https://me:pw@example.com/v1' }),
      entry('claude code', 'openai'), // no ID
      { ...entry('x', 'openai'), kind: 'gemini' },
      entry('claude-code-2', 'claude-code'), // Claude Code is there once
      entry('claude-code', 'openai'), // that ID is Claude Code's
      entry('claude-1', 'claude'), // a second of an ID
      null,
      'openai-4',
    ];
    const { settings, problems: found } = sanitizeUserSettings({ ai: { backends: [ok[0], ok[1], ...bad, ok[2]] } });
    expect(settings.ai.backends).toEqual(ok);
    expect(found).toEqual(bad.map((_, i) => `ai.backends[${i + 2}]`));
  });

  it('oMLX is there once', () => {
    const { settings, problems: found } = sanitizeUserSettings({ ai: { backends: [entry('omlx', 'openai', { omlx: true }), entry('openai-1', 'openai', { omlx: true })] } });
    expect(settings.ai.backends.map((b) => b.id)).toEqual(['omlx']);
    expect(found).toEqual(['ai.backends[1]']);
  });

  it('have the address checkAddress() gives, a name of 100 printable characters at most, and a full path', () => {
    const [one] = read({ backends: [entry('claude-1', 'claude', { name: '  집 서버 (Claude)  ', address: ' https://LLM.example.org ' })] }).backends;
    expect(one).toMatchObject({ name: '집 서버 (Claude)', address: 'https://llm.example.org/v1' });
    const long = '가'.repeat(100);
    expect(read({ backends: [entry('openai-1', 'openai', { name: long })] }).backends[0]!.name).toBe(long);
    for (const bad of ['가'.repeat(101), 'a\nb', 'a\u202eb', 7]) {
      const { settings, problems: found } = sanitizeUserSettings({ ai: { backends: [{ ...entry('openai-1', 'openai'), name: bad }] } });
      expect(settings.ai.backends[0]!.name, String(bad)).toBe('');
      expect(found, String(bad)).toEqual(['ai.backends[0].name']);
    }
    const { settings, problems: found } = sanitizeUserSettings({ ai: { backends: [{ ...CLAUDE_CODE, path: 'claude', on: 'yes' }] } });
    expect(settings.ai.backends[0]).toEqual({ ...CLAUDE_CODE, on: false }); // nothing goes anywhere without "on"
    expect(found).toEqual(['ai.backends[0].on', 'ai.backends[0].path']);
  });

  it('keep only what belongs to their kind', () => {
    const [cc, gpt, claude] = read({
      backends: [
        { ...CLAUDE_CODE, name: 'Mine', address: 'https://llm.example.org/v1', omlx: true },
        entry('openai-1', 'openai', { path: '/usr/local/bin/claude' }),
        { ...entry('claude-1', 'claude'), omlx: true },
      ],
    }).backends;
    expect(cc).toEqual(CLAUDE_CODE);
    expect(gpt).toEqual(entry('openai-1', 'openai'));
    expect(claude).toEqual(entry('claude-1', 'claude'));
  });

  it('are 20 at most', () => {
    const many = Array.from({ length: AI_BACKENDS_MAX + 3 }, (_, i) => entry(`openai-${i + 1}`, 'openai'));
    const { settings, problems: found } = sanitizeUserSettings({ ai: { backends: many } });
    expect(AI_BACKENDS_MAX).toBe(20);
    expect(settings.ai.backends).toEqual(many.slice(0, 20));
    expect(found).toEqual(['ai.backends']);
    expect(sanitizeUserSettings({ ai: { backends: 'none' } }).problems).toEqual(['ai.backends']);
    expect(sanitizeUserSettings({ ai: { backends: 'none' } }).settings.ai.backends).toEqual(defaultBackends());
  });

  it('are added with the lowest number that is free; Claude Code and oMLX once', () => {
    expect(freeId('openai', [])).toBe('openai-1');
    expect(freeId('openai', [{ id: 'openai-1' }, { id: 'openai-3' }, { id: 'openai' }])).toBe('openai-2');
    expect(freeId('claude', [{ id: 'openai-1' }, { id: 'claude-code' }])).toBe('claude-1');
    const list = [CLAUDE_CODE, OMLX_OFF];
    expect([canAdd('claude-code', list), canAdd('omlx', list), canAdd('openai', list), canAdd('claude', list)]).toEqual([false, false, true, true]);
    expect([canAdd('claude-code', []), canAdd('omlx', [entry('openai', 'openai', { omlx: true })])]).toEqual([true, false]);
    expect(canAdd('omlx', [entry('omlx', 'openai', { address: 'http://127.0.0.1:1234/v1' })])).toBe(false); // the ID is taken
    expect(canAdd('openai', Array.from({ length: 20 }, (_, i) => entry(`openai-${i + 1}`, 'openai')))).toBe(false);
    expect(newEntry('claude-code', [])).toEqual(CLAUDE_CODE);
    expect(newEntry('omlx', [CLAUDE_CODE])).toEqual(entry('omlx', 'openai', { omlx: true }));
    expect(newEntry('openai', [entry('openai-1', 'openai')])).toEqual(entry('openai-2', 'openai'));
    expect(newEntry('claude', list)).toEqual(entry('claude-1', 'claude'));
  });

  it('have their keys kept by their server’s address: a Claude endpoint without one, by Anthropic’s', () => {
    expect(serverAddress(entry('claude-1', 'claude'))).toBe((checkAddress(ANTHROPIC_ADDRESS) as { address: string }).address);
    expect(serverAddress(entry('claude-2', 'claude', { address: 'https://gateway.example.com/anthropic' }))).toBe('https://gateway.example.com/anthropic');
    expect(serverAddress(entry('openai-1', 'openai'))).toBe('');
    // oMLX keeps its own key, and Claude Code has none
    expect(serverAddress(entry('openai', 'openai', { omlx: true, address: 'https://api.example.com/v1' }))).toBe('');
    expect(serverAddress(CLAUDE_CODE)).toBe('');
  });
});

describe('who answers, the models, the efforts and the favorites', () => {
  const backends = [CLAUDE_CODE, entry('openai-1', 'openai', { address: 'http://127.0.0.1:1234/v1' }), entry('claude-1', 'claude', { on: false })];

  it('are read for the entries of the list, checked as each kind of name is', () => {
    const ai = {
      backends, backend: 'claude-1',
      models: { 'claude-code': 'claude-opus-5-5', 'openai-1': ' -weird but a server’s name ', 'claude-1': 'claude-fable-5-2' },
      efforts: { 'claude-code': 'high', 'claude-1': 'xhigh', 'openai-1': '' },
      favorites: [fav('claude-1', 'claude-opus-5-5'), fav('openai-1', 'gemma'), fav('claude-code', '')],
    };
    expect(problems(ai)).toEqual([]);
    expect(read(ai)).toMatchObject({
      backend: 'claude-1',
      models: { 'claude-code': 'claude-opus-5-5', 'openai-1': '-weird but a server’s name', 'claude-1': 'claude-fable-5-2' },
      efforts: { 'claude-code': 'high', 'claude-1': 'xhigh' },
      favorites: ai.favorites,
    });
  });

  it('for an ID that is not in the list, or a wrong value, are named and left out', () => {
    const ai = {
      backends, backend: 'openai-2',
      models: { 'openai-2': 'x', 'claude-code': '--help', 'claude-1': 7, 'openai-1': 'ok' },
      efforts: { 'openai-9': 'low', 'claude-1': 'ultra', 'claude-code': 'low' },
      favorites: [fav('openai-2', 'gone'), fav('claude-code', '-p'), fav('openai-1', ''), fav('claude-1', ''), fav('openai-1', 'kept')],
    };
    const { settings, problems: found } = sanitizeUserSettings({ ai });
    expect(settings.ai).toMatchObject({ backend: '', models: { 'openai-1': 'ok' }, efforts: { 'claude-code': 'low' }, favorites: [fav('openai-1', 'kept')] });
    expect(found).toEqual(['ai.backend', 'ai.models', 'ai.efforts', 'ai.favorites']);
    // names that are not of this object's own are no IDs
    expect(sanitizeUserSettings({ ai: { backends, backend: 'constructor', models: { toString: 'x', ['__proto__']: 'y' } } }).settings.ai).toMatchObject({ backend: '', models: {} });
  });

  it('a window may change those, and nothing else of ai', () => {
    const s = sanitizeUserSettings({ ai: { backends, models: { 'openai-1': 'gemma' } } }).settings;
    const before = structuredClone(s.ai);
    const patch = {
      ai: {
        backend: 'claude-1', models: { 'claude-1': 'claude-opus-5-5' }, efforts: { 'claude-1': 'max' }, favorites: [fav('claude-1', 'claude-opus-5-5')],
        backends: [], tools: 'mcp', apa7Switch: false, omlx: true, address: 'https://elsewhere.example/v1', claudePath: '/tmp/other',
      },
    };
    expect(applyRendererPatch(s, patch as never)).toEqual([]);
    expect(s.ai).toEqual({ ...before, backend: 'claude-1', models: { 'openai-1': 'gemma', 'claude-1': 'claude-opus-5-5' }, efforts: { 'claude-1': 'max' }, favorites: [fav('claude-1', 'claude-opus-5-5')] });
    // '' takes a choice back; nobody answers with ''
    applyRendererPatch(s, { ai: { backend: '', models: { 'claude-1': '' }, efforts: { 'claude-1': '' } } } as never);
    expect(s.ai).toMatchObject({ backend: '', models: { 'openai-1': 'gemma' }, efforts: {} });
    // not for an ID that is not in the list
    const held = structuredClone(s.ai);
    expect(applyRendererPatch(s, { ai: { backend: 'openai-7', models: { 'openai-7': 'x' }, efforts: { nope: 'low' }, favorites: [fav('openai-7', 'x')] } } as never)).toEqual(['ai.backend', 'ai.models', 'ai.efforts', 'ai.favorites']);
    expect(s.ai).toEqual({ ...held, favorites: [] });
    // what a window is given and saves back changes nothing
    applyRendererPatch(s, { ai: rendererView(s).ai } as never);
    expect(s.ai).toEqual({ ...held, favorites: [] });
  });
});

describe('what the windows are told', () => {
  const backends = [
    CLAUDE_CODE,
    entry('omlx', 'openai', { omlx: true }),
    entry('openai-1', 'openai', { address: 'http://127.0.0.1:1234/v1' }),
    entry('openai-2', 'openai', { name: 'Lab', address: 'https://llm.example.org:8443/v1' }),
    entry('claude-1', 'claude'),
    entry('claude-2', 'claude', { name: '지수의 게이트웨이', address: 'https://gateway.example.com/anthropic' }),
    entry('openai-3', 'openai'), // no address yet
    entry('openai-4', 'openai', { on: false, address: 'https://off.example.org/v1' }),
  ];
  const s = sanitizeUserSettings({ ai: { backends, backend: 'openai-2', models: { 'claude-code': 'claude-opus-4-1' }, efforts: { 'claude-1': 'low' } } }).settings;

  it('the entries that are on and set up, in the list’s order, without address, path or key', () => {
    const { ai } = rendererView(s);
    expect(ai.backends.map((b) => b.id)).toEqual(['claude-code', 'omlx', 'openai-1', 'openai-2', 'claude-1', 'claude-2']);
    expect(ai.backends.map(({ kind, name, where }) => [kind, name, where])).toEqual([
      ['claude-code', 'Claude Code', 'Anthropic, through Claude Code'],
      ['openai', 'oMLX', 'On this Mac'],
      ['openai', '127.0.0.1:1234', 'On this Mac'],
      ['openai', 'Lab', 'llm.example.org'],
      ['claude', 'api.anthropic.com', 'api.anthropic.com'],
      ['claude', '지수의 게이트웨이', 'gateway.example.com'],
    ]);
    // Claude Code's rows as main names them now, with the model set among them; no other has rows
    expect(ai.backends[0]!.models.map((m) => m.label)).toEqual(['Claude Code’s choice', 'Fable', 'Opus 4.1', 'Sonnet']);
    expect(ai.backends.slice(1).every((b) => b.models.length === 0)).toBe(true);
    expect(ai).toMatchObject({ backend: 'openai-2', models: { 'claude-code': 'claude-opus-4-1' }, efforts: { 'claude-1': 'low' }, favorites: [], apa7Switch: true });
    expect(Object.keys(ai).sort()).toEqual(['apa7Switch', 'backend', 'backends', 'efforts', 'favorites', 'models']);
    expect(JSON.stringify(ai)).not.toMatch(/8443|\/v1|\/anthropic"|address|path|off\.example/);
    const path1 = sanitizeUserSettings({ ai: { backends: [entry('claude-code', 'claude-code', { path: '/usr/local/bin/claude' })] } }).settings;
    expect(JSON.stringify(rendererView(path1).ai)).not.toMatch(/usr\/local/);
  });

  it('their names in the menu: the group’s title, and what stands beside it', () => {
    const [cc, omlx, local, lab, anthropic, gateway] = rendererView(s).ai.backends as [AiBackendView, AiBackendView, AiBackendView, AiBackendView, AiBackendView, AiBackendView];
    expect(groupName(cc)).toEqual({ title: 'Runs the Claude Code program', beside: null });
    expect(groupName(omlx)).toEqual({ title: 'oMLX', beside: 'On this Mac' });
    expect(groupName(local)).toEqual({ title: '127.0.0.1:1234', beside: 'On this Mac' });
    expect(groupName(lab)).toEqual({ title: 'Lab', beside: 'llm.example.org' });
    // Anthropic's own has the models of Claude Code too: here they cost money
    expect(groupName(anthropic)).toEqual({ title: 'api.anthropic.com', beside: 'billed as API use' });
    expect(groupName({ ...anthropic, name: 'My key' })).toEqual({ title: 'My key', beside: 'api.anthropic.com, billed as API use' });
    expect(groupName(gateway)).toEqual({ title: '지수의 게이트웨이', beside: 'gateway.example.com' });
    // a remote one without a name is its host alone, also with a port
    expect(groupName({ ...lab, name: 'llm.example.org:8443' })).toEqual({ title: 'llm.example.org:8443', beside: null });
    expect(groupName({ ...lab, name: 'llm.example.org' })).toEqual({ title: 'llm.example.org', beside: null });
  });

  it('where a favorite of theirs runs', () => {
    const [cc, omlx, , lab, anthropic] = rendererView(s).ai.backends as [AiBackendView, AiBackendView, AiBackendView, AiBackendView, AiBackendView];
    expect([cc, omlx, lab, anthropic].map(runsAt)).toEqual(['Claude Code', 'oMLX', 'Lab', 'api.anthropic.com, billed as API use']);
    expect(runsAt({ ...anthropic, name: 'My key' })).toBe('My key, billed as API use');
  });

  it('where the text goes, as the line under the model button says it', () => {
    const places = ['api.anthropic.com', 'On this Mac', 'gateway.example.com', 'api.anthropic.com.example.org', 'Anthropic, through Claude Code', ''];
    expect(places.map(sentTo)).toEqual(['api.anthropic.com, billed as API use', ...places.slice(1)]);
  });

  it('of the favorites, which are of an entry that is on and has no address', () => {
    const favorites = [fav('openai-3', 'gemma'), fav('openai-4', 'gemma'), fav('claude-1', 'claude-opus-5-5'), fav('openai-1', 'gemma')];
    const held = sanitizeUserSettings({ ai: { backends, favorites } }).settings;
    expect(rendererView(held).ai.favorites).toEqual([{ ...favorites[0], noAddress: true }, ...favorites.slice(1)]);
    // a window saves them back without it
    applyRendererPatch(held, { ai: { favorites: rendererView(held).ai.favorites } } as never);
    expect(held.ai.favorites).toEqual(favorites);
  });
});

describe('a model chosen in Settings', () => {
  const list = [CLAUDE_CODE, entry('omlx', 'openai', { omlx: true }), entry('openai-1', 'openai', { address: 'http://127.0.0.1:1234/v1' }), entry('openai-2', 'openai', { on: false, address: 'http://127.0.0.1:1235/v1' }), entry('openai-3', 'openai')];
  const choices = (backend: string, models: Record<string, string> = {}): AiChoices => ({ backends: list, backend, models, efforts: {}, favorites: [] });
  const chosen = (from: AiChoices, id: string, value: string): string => {
    setEntry(from, id, 'model', value);
    return from.backend;
  };

  it('while nobody answers makes its entry the one that does', () => {
    // nobody: none chosen, one that is gone, off, without a model, or without an address
    for (const nobody of [choices(''), choices('openai-9'), choices('openai-2', { 'openai-2': 'x' }), choices('omlx'), choices('openai-3', { 'openai-3': 'x' })]) {
      expect(chosen(nobody, 'openai-1', '큐원-30B')).toBe('openai-1');
      expect(nobody.models['openai-1']).toBe('큐원-30B');
    }
    // for Claude Code its own choice is one too
    expect(chosen(choices(''), 'claude-code', '')).toBe('claude-code');
  });

  it('once somebody answers changes the model only', () => {
    for (const somebody of [choices('claude-code'), choices('openai-1', { 'openai-1': 'gemma' }), choices('omlx', { omlx: 'gemma' })]) {
      const was = somebody.backend;
      expect(chosen(somebody, was === 'omlx' ? 'openai-1' : 'omlx', 'qwen')).toBe(was);
    }
  });

  it('of an entry that is off, or taken back, makes nobody answer', () => {
    expect(chosen(choices(''), 'openai-2', 'gemma')).toBe('');
    expect(chosen(choices('', { 'openai-1': 'gemma' }), 'openai-1', '')).toBe('');
    // nor does another field
    const on = choices('');
    setEntry(on, 'openai-1', 'name', 'Lab');
    setEntry(on, 'claude-code', 'effort', 'high');
    expect(on.backend).toBe('');
  });
});
