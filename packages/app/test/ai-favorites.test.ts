// The favorite models of the AI side bar (docs/27-ai-side-bar.md §7): the list that settings.json
// keeps and how it is read (src/shared/ai-favorites.ts, main/settings.ts), what a click on a star
// does, and the rows of the Favorites group (renderer/ai/conversation.ts).
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { claudeRows, type ClaudeModel } from '../src/main/ai/claude-models.ts';
import { applyRendererPatch, defaultUserSettings, rendererView, sanitizeUserSettings, UserSettingsStore } from '../src/main/settings.ts';
import { favoriteRows, favoritesOf, toggleRow, type FavoriteRow } from '../src/renderer/ai/conversation.ts';
import type { AiBackendId, AiBackendView, AiModel, AiState } from '../src/shared/ai-api.ts';
import { AI_EFFORTS } from '../src/shared/ai-effort.ts';
import { isFavorite, MAX_FAVORITES, readFavorites, toggleFavorite, type AiFavorite } from '../src/shared/ai-favorites.ts';

const server = (model: string, label = model): AiFavorite => ({ backend: 'openai', model, label });
const claude = (model: string, label: string): AiFavorite => ({ backend: 'claude-code', model, label });
const OWN = claude('', 'Claude Code’s choice');

describe('the list as it is read', () => {
  it('keeps the good entries in their order, names and labels without blanks around them', () => {
    const good = [server('qwen3-30b'), OWN, claude('claude-fable-5-2', 'Fable 5.2'), server('EXAONE-4.0-32B-한국어', '엑사원 4.0')];
    expect(readFavorites(good)).toEqual(good);
    expect(readFavorites([{ backend: 'openai', model: '  qwen3 ', label: ' 큐원  ', extra: true }])).toEqual([server('qwen3', '큐원')]);
  });

  it('leaves out a wrong entry and keeps those beside it', () => {
    const long = (n: number): string => '모'.repeat(n);
    const wrong: unknown[] = [
      null,
      undefined,
      7,
      'qwen',
      [],
      {},
      { backend: 'openai' },
      { backend: 'openai', model: 'a' },
      { model: 'a', label: 'A' },
      { backend: '', model: 'a', label: 'A' },
      { backend: 3, model: 'a', label: 'A' },
      { backend: 'open\nai', model: 'a', label: 'A' },
      { backend: 'openai', model: 5, label: 'A' },
      { backend: 'openai', model: 'a\nb', label: 'A' },
      { backend: 'openai', model: long(201), label: 'A' },
      { backend: 'openai', model: 'a', label: 7 },
      { backend: 'openai', model: 'a', label: long(201) },
      { backend: 'openai', model: 'a', label: 'bell\u0007' },
      { backend: 'openai', model: 'a', label: 'two\u2028lines' },
    ];
    for (const one of wrong) expect(readFavorites([server('before'), one, server('after')]), JSON.stringify(one)).toEqual([server('before'), server('after')]);
    // as long as a name may be
    expect(readFavorites([server(long(200))])).toEqual([server(long(200))]);
  });

  it('leaves out the second of two that name one model; the same name of another kind is another model', () => {
    expect(readFavorites([server('a', 'first'), server('a', 'second'), claude('a', 'other kind'), server(' a ', 'third')])).toEqual([server('a', 'first'), claude('a', 'other kind')]);
  });

  it(`holds ${MAX_FAVORITES} at most, the first of them`, () => {
    const sixty = Array.from({ length: 60 }, (_, i) => server(`m${i}`));
    expect(MAX_FAVORITES).toBe(50);
    expect(readFavorites(sixty)).toEqual(sixty.slice(0, 50));
    // those left out, and those that do not fit, do not count towards it
    const odd = (one: AiFavorite): boolean => Number(one.model.slice(1)) % 2 === 1;
    expect(readFavorites([null, ...sixty], odd)).toEqual(sixty.filter(odd));
    expect(readFavorites([...Array.from({ length: 30 }, () => server('same')), ...sixty])).toEqual([server('same'), ...sixty.slice(0, 49)]);
  });

  it('is empty for what is no list', () => {
    for (const raw of [undefined, null, {}, 'favorites', 42, true, { 0: server('a'), length: 1 }]) expect(readFavorites(raw), JSON.stringify(raw)).toEqual([]);
  });

  it('takes a kind of model as an ID and nothing else', () => {
    const later = [{ backend: 'a-later-kind-2' as AiBackendId, model: '', label: 'Its own choice' }, { backend: 'a-later-kind-2' as AiBackendId, model: '-x', label: 'x' }];
    expect(readFavorites(later)).toEqual(later);
  });

  it('knows its favorites, takes one out and puts a new one at the end', () => {
    const list = [server('a'), claude('a', 'A'), server('b')];
    expect(isFavorite(list, 'openai', 'a')).toBe(true);
    expect(isFavorite(list, 'claude-code', 'b')).toBe(false);
    expect(toggleFavorite(list, server('a', 'another label'))).toEqual([claude('a', 'A'), server('b')]);
    expect(toggleFavorite(list, server('c'))).toEqual([...list, server('c')]);
    expect(list).toHaveLength(3); // the list given is as it was
    const full = Array.from({ length: MAX_FAVORITES }, (_, i) => server(`m${i}`));
    expect(toggleFavorite(full, server('one-more'))).toEqual(full);
    expect(toggleFavorite(full, server('m7'))).toHaveLength(MAX_FAVORITES - 1);
  });
});

describe('the favorites in the settings (ai.favorites)', () => {
  const list = [server('qwen3-30b'), OWN, claude('claude-fable-5-2', 'Fable 5.2')];
  /** A list of backends with a server of the ID 'openai', as a file from before the list gives. */
  const backends = [
    { id: 'claude-code', kind: 'claude-code', on: true, name: '', address: '', omlx: false, path: '' },
    { id: 'openai', kind: 'openai', on: true, name: '', address: 'http://127.0.0.1:1234/v1', omlx: false, path: '' },
  ];
  let dir = '';
  beforeEach(async () => void (dir = await mkdtemp(path.join(os.tmpdir(), 'texforge-favorites-'))));
  afterEach(() => rm(dir, { recursive: true, force: true }));

  it('are none at first, and a window is told of them', () => {
    expect(defaultUserSettings().ai.favorites).toEqual([]);
    expect(rendererView(defaultUserSettings()).ai.favorites).toEqual([]);
    const s = sanitizeUserSettings({ ai: { backends, favorites: list } });
    expect(s.problems).toEqual([]);
    expect(rendererView(s.settings).ai.favorites).toEqual(list);
  });

  it('keep the good entries of a file that has something wrong in them, and name the setting', () => {
    const { settings, problems } = sanitizeUserSettings({ ai: { model: 'kept', favorites: [list[0], { backend: 'openai', model: '', label: 'a server’s model needs a name' }, list[1], claude('--dangerously-skip-permissions', 'x'), { backend: 'codex', model: 'a', label: 'no such kind' }, list[2], list[0]] } });
    expect(settings.ai.favorites).toEqual(list);
    expect(settings.ai.models).toEqual({ openai: 'kept' });
    expect(problems).toEqual(['ai.favorites']);
    // the names are checked as ai.models are: only Claude Code's may not look like an option
    expect(sanitizeUserSettings({ ai: { favorites: [server('-odd-name')] } })).toMatchObject({ settings: { ai: { favorites: [server('-odd-name')] } }, problems: [] });
    expect(sanitizeUserSettings({ ai: { favorites: 'all of them' } })).toMatchObject({ settings: { ai: { favorites: [] } }, problems: ['ai.favorites'] });
  });

  it('are changed by a window’s patch as the model is, and checked', () => {
    const s = sanitizeUserSettings({ ai: { backends, models: { openai: 'kept' } } }).settings;
    expect(applyRendererPatch(s, { ai: { favorites: list } })).toEqual([]);
    expect(s.ai).toMatchObject({ models: { openai: 'kept' }, backend: '', favorites: list });
    expect(applyRendererPatch(s, { ai: { favorites: [server('b'), claude('', 'Claude Code’s choice'), server('')] } } as never)).toEqual(['ai.favorites']);
    expect(s.ai.favorites).toEqual([server('b'), OWN]);
    // what is no list changes nothing
    expect(applyRendererPatch(s, { ai: { favorites: {} } } as never)).toEqual(['ai.favorites']);
    expect(s.ai.favorites).toEqual([server('b'), OWN]);
    // a patch without them leaves them
    expect(applyRendererPatch(s, { ai: { models: { openai: 'other' } } })).toEqual([]);
    expect(s.ai.favorites).toEqual([server('b'), OWN]);
    // and the last one can be taken out
    expect(applyRendererPatch(s, { ai: { favorites: [] } })).toEqual([]);
    expect(s.ai.favorites).toEqual([]);
  });

  it('are written to settings.json and read back', async () => {
    const file = path.join(dir, 'settings.json');
    await writeFile(file, JSON.stringify({ version: 1, ai: { backends } }));
    const store = await UserSettingsStore.load(dir);
    await store.update((s) => void applyRendererPatch(s, { ai: { favorites: list } }));
    expect((JSON.parse(await readFile(file, 'utf8')) as { ai: { favorites: unknown } }).ai.favorites).toEqual(list);
    const again = await UserSettingsStore.load(dir);
    expect(again.get().ai.favorites).toEqual(list);
    expect(again.loadProblems).toEqual([]);
    // edited by hand, with a mistake
    await writeFile(file, JSON.stringify({ version: 1, ai: { favorites: [list[2], { backend: 'openai' }, list[0]] } }));
    const mistaken = await UserSettingsStore.load(dir);
    expect(mistaken.get().ai.favorites).toEqual([list[2], list[0]]);
    expect(mistaken.loadProblems).toEqual(['invalid setting ignored: ai.favorites']);
  });
});

// ---------------------------------------------------------------- the menu

/** As 2.1.310 lists them, without what nothing here reads. */
const LISTED: ClaudeModel[] = [
  ['default', 'claude-opus-5-5', 'Default (recommended)'],
  ['opus', 'claude-opus-5-5', 'Opus 5.5'],
  ['claude-fable-5-2', 'claude-fable-5-2', 'Fable 5.2'],
  ['sonnet', 'claude-sonnet-5-5', 'Sonnet 5.5'],
  ['fable', 'claude-fable-5-1', 'Fable 5.1'],
  ['claude-opus-4-8', 'claude-opus-4-8', 'Opus 4.8'],
].map(([value, resolved, name]) => ({ value: value!, resolved: resolved!, name: name!, efforts: [...AI_EFFORTS] }));

const claudeReady: AiState = { backend: 'claude-code', ready: true, where: 'Anthropic, through Claude Code', models: [] };
const serverReady = (where: string, ...models: AiModel[]): AiState => ({ backend: 'openai', ready: true, where, models });

describe('the rows of the Favorites group', () => {
  const favorites = [OWN, server('qwen3-30b'), claude('claude-fable-5-2', 'Fable 5.2'), server('gemma-4')];
  const choice = { backend: 'openai' as AiBackendId, model: 'gemma-4' };
  const listed = serverReady('studio.local', { id: 'gemma-4', label: 'gemma-4', loaded: false }, { id: 'qwen3-30b', label: 'qwen3-30b', loaded: true });
  const states = (openai: AiState | null, cc: AiState | null) => (backend: AiBackendId): AiState | null => (backend === 'openai' ? openai : cc);
  const shown = (rows: FavoriteRow[]): string[] => rows.map((r) => `${r.current ? '✓ ' : ''}${r.label} | ${r.where}${r.loaded ? ' | loaded' : ''}${r.why ? ` | ${r.why}` : ''}`);
  /** The entries that are on, as main tells a window of them: Claude Code, and a server. */
  const on = (rows: AiModel[], name = 'oMLX', where = 'On this Mac'): AiBackendView[] => [
    { id: 'claude-code', kind: 'claude-code', name: 'Claude Code', where: 'Anthropic, through Claude Code', models: rows },
    { id: 'openai', kind: 'openai', name, where, models: [] },
  ];

  it('are there before any list, with the names saved with them', () => {
    const rows = favoriteRows(favorites, states(null, null), choice, on(claudeRows(null, '')));
    expect(shown(rows)).toEqual(['Claude Code’s choice | Claude Code', 'qwen3-30b | oMLX', 'Fable 5.2 | Claude Code', '✓ gemma-4 | oMLX']);
    // and can be chosen at once
    expect(rows.map((r) => [r.favorite.backend, r.id])).toEqual([['claude-code', ''], ['openai', 'qwen3-30b'], ['claude-code', 'claude-fable-5-2'], ['openai', 'gemma-4']]);
  });

  it('take the names their groups show once the lists are there, and the server’s loaded mark', () => {
    const rows = favoriteRows(favorites, states(listed, claudeReady), choice, on(claudeRows(LISTED, ''), 'studio.local', 'studio.local'));
    expect(shown(rows)).toEqual(['Claude Code’s choice (Opus 5.5) | Claude Code', 'qwen3-30b | studio.local | loaded', 'Fable 5.2 | Claude Code', '✓ gemma-4 | studio.local']);
    // a server may name a model otherwise than by its ID
    const named = serverReady('On this Mac', { id: 'qwen3-30b', label: 'Qwen3 30B', loaded: false });
    expect(favoriteRows([server('qwen3-30b')], states(named, claudeReady), choice, on([]))[0]!.label).toBe('Qwen3 30B');
  });

  it('stay, and say why, when their entry is not ready', () => {
    const down: AiState = { backend: 'openai', ready: false, message: 'oMLX does not answer. Is it running?' };
    const out: AiState = { backend: 'claude-code', ready: false, message: 'Claude Code is not signed in with a Claude plan.' };
    expect(shown(favoriteRows(favorites, states(down, claudeReady), choice, on(claudeRows(LISTED, ''))))).toEqual([
      'Claude Code’s choice (Opus 5.5) | Claude Code',
      'qwen3-30b | oMLX | oMLX does not answer. Is it running?',
      'Fable 5.2 | Claude Code',
      '✓ gemma-4 | oMLX | oMLX does not answer. Is it running?',
    ]);
    const rows = favoriteRows(favorites, states(null, out), choice, on(claudeRows(null, '')));
    expect(rows.map((r) => r.why)).toEqual(['Claude Code is not signed in with a Claude plan.', null, 'Claude Code is not signed in with a Claude plan.', null]);
    expect(rows.map((r) => r.label)).toEqual(['Claude Code’s choice', 'qwen3-30b', 'Fable 5.2', 'gemma-4']);
  });

  it('stay, and say why, when their list has come without them', () => {
    const without = serverReady('On this Mac', { id: 'gemma-4', label: 'gemma-4', loaded: false });
    const gone = [server('qwen3-30b'), claude('claude-opus-4-1', 'Opus 4.1')];
    expect(favoriteRows(gone, states(without, claudeReady), choice, on(claudeRows(LISTED, ''))).map((r) => r.why)).toEqual(['Not in the server’s list now.', 'Not in Claude Code’s list now.']);
    // a server without a chat model has listed none
    expect(favoriteRows(gone.slice(0, 1), states(serverReady('On this Mac'), claudeReady), choice, on([]))[0]!.why).toBe('Not in the server’s list now.');
    // the program that has not listed its models shows plain names, which are no list: the model can be chosen
    const plain = favoriteRows(gone.slice(1), states(null, claudeReady), choice, on(claudeRows(null, '')))[0]!;
    expect([plain.label, plain.why, plain.id]).toEqual(['Opus 4.1', null, 'claude-opus-4-1']);
  });

  it('of an entry that is on and has no address say so, not that it is off', () => {
    const unaddressed: AiFavorite = { backend: 'openai-1', model: 'gemma-4', label: '젬마 4', noAddress: true };
    const rows = favoriteRows([unaddressed, { backend: 'openai-2', model: 'x', label: 'x' }], states(null, null), choice, on(claudeRows(null, '')));
    expect(shown(rows)).toEqual(['젬마 4 | No address | It has no address in Settings yet.', 'x | Off | Turned off in Settings.']);
  });

  it('of an entry that is off stay, dim; those of Anthropic’s own endpoint say what it costs', () => {
    const rows = favoriteRows([server('a'), claude('', 'Claude Code’s choice')], states(listed, claudeReady), choice, on([]).slice(0, 1));
    expect(shown(rows)).toEqual(['a | Off | Turned off in Settings.', 'Claude Code’s choice | Claude Code']);
    expect(rows[0]).toMatchObject({ id: 'a', current: false });
    const endpoint: AiBackendView = { id: 'claude-1', kind: 'claude', name: 'api.anthropic.com', where: 'api.anthropic.com', models: [] };
    const answer: AiState = { backend: 'claude-1', ready: true, where: 'api.anthropic.com', models: [{ id: 'claude-opus-5-5', label: 'Claude Opus 5.5' }] };
    const paid: AiFavorite[] = [{ backend: 'claude-1', model: 'claude-opus-5-5', label: 'Claude Opus 5.5' }, { backend: 'claude-1', model: 'claude-old', label: 'Old' }];
    const state = (): AiState => answer;
    expect(shown(favoriteRows(paid, state, { backend: 'claude-1', model: 'claude-opus-5-5' }, [endpoint]))).toEqual([
      '✓ Claude Opus 5.5 | api.anthropic.com, billed as API use',
      'Old | api.anthropic.com, billed as API use | Not in the server’s list now.',
    ]);
    // a server without a list leaves out nothing
    expect(favoriteRows(paid.slice(1), () => ({ ...answer, models: [] }), choice, [endpoint])[0]!.why).toBeNull();
  });

  it('are the rows of their groups under any name the program has for the model', () => {
    // saved as `opus` while that was the model in use; now another is, and its row has the full name
    const opus = claude('opus', 'Opus 5.5');
    const [row] = favoriteRows([opus], states(null, claudeReady), { backend: 'claude-code', model: '' }, on(claudeRows(LISTED, '')));
    expect(row).toMatchObject({ id: 'claude-opus-5-5', label: 'Opus 5.5', why: null, current: false });
    // the other way round: the row of the model in use has the short name, which choosing the favorite takes too
    const [fable] = favoriteRows([claude('claude-fable-5-1', 'Fable 5.1')], states(null, claudeReady), { backend: 'claude-code', model: 'fable' }, on(claudeRows(LISTED, 'fable')));
    expect(fable).toMatchObject({ id: 'fable', label: 'Fable 5.1', why: null, current: true });
    // the same name of the other kind is not the model in use
    expect(favoriteRows([server('fable')], states(null, null), { backend: 'claude-code', model: 'fable' }, on([]))[0]!.current).toBe(false);
  });

  it('show a name even where the file has an empty one', () => {
    expect(favoriteRows([claude('', ''), server('q', '')], states(null, null), choice, on([])).map((r) => r.label)).toEqual(['Claude Code’s choice', 'q']);
  });
});

describe('a click on a model’s star', () => {
  const rows = claudeRows(LISTED, '');
  const row = (label: string): AiModel => rows.find((r) => r.label === label)!;

  it('saves Claude Code’s own choice without the version, and a version by its full name', () => {
    const own = toggleRow([], 'claude-code', row('Claude Code’s choice (Opus 5.5)'));
    expect(own).toEqual([OWN]);
    const opus = claudeRows(LISTED, 'opus').find((r) => r.id === 'opus')!;
    expect(toggleRow(own, 'claude-code', opus)).toEqual([OWN, claude('claude-opus-5-5', 'Opus 5.5')]);
    expect(toggleRow([], 'openai', { id: '한글-모델', label: '한글-모델' })).toEqual([server('한글-모델')]);
    // before the program has listed, the name of the row is all there is
    expect(toggleRow([], 'claude-code', claudeRows(null, '')[2]!)).toEqual([claude('opus', 'Opus')]);
  });

  it('takes the model out again, under whatever name it was saved', () => {
    const list = [server('a'), claude('opus', 'Opus'), claude('claude-opus-5-5', 'Opus 5.5'), claude('claude-opus-4-8', 'Opus 4.8')];
    expect(favoritesOf(list, 'claude-code', row('Opus 5.5'))).toEqual(list.slice(1, 3));
    expect(favoritesOf(list, 'openai', row('Opus 5.5'))).toEqual([]);
    expect(toggleRow(list, 'claude-code', row('Opus 5.5'))).toEqual([list[0], list[3]]);
    expect(toggleRow(list, 'claude-code', row('Opus 4.8'))).toEqual(list.slice(0, 3));
  });
});
