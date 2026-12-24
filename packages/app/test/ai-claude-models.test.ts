// The versions of Claude Code's models (src/main/ai/claude-models.ts): what is taken from the
// program's answer to `initialize`, and the rows of the model menu and of Settings made of it.
import { describe, expect, test } from 'vitest';

import { claudeRows, readModelList, type ClaudeModel } from '../src/main/ai/claude-models.ts';
import type { AiEffort } from '../src/shared/ai-effort.ts';

const ALL: AiEffort[] = ['low', 'medium', 'high', 'xhigh', 'max'];
/** As 2.1.310 lists them, without what nothing here reads. */
const LISTED: ReadonlyArray<readonly [value: string, resolved: string, name: string, efforts?: AiEffort[]]> = [
  ['default', 'claude-opus-5-5', 'Default (recommended)'],
  ['opus', 'claude-opus-5-5', 'Opus 5.5'],
  ['claude-fable-5-2', 'claude-fable-5-2', 'Fable 5.2'],
  ['sonnet', 'claude-sonnet-5-5', 'Sonnet 5.5'],
  ['haiku', 'claude-haiku-5-5', 'Haiku 5.5'],
  ['fable', 'claude-fable-5-1', 'Fable 5.1'],
  ['claude-haiku-4-5-20251001', 'claude-haiku-4-5-20251001', 'Haiku 4.5', []],
  ['claude-sonnet-5', 'claude-sonnet-5', 'Sonnet 5'],
  ['claude-opus-5', 'claude-opus-5', 'Opus 5'],
  ['claude-fable-5', 'claude-fable-5', 'Fable 5'],
  ['claude-opus-4-8', 'claude-opus-4-8', 'Opus 4.8'],
  ['claude-opus-4-6', 'claude-opus-4-6', 'Opus 4.6', ['low', 'medium', 'high', 'max']],
];
const models = (list = LISTED): ClaudeModel[] => list.map(([value, resolved, name, efforts = ALL]) => ({ value, resolved, name, efforts }));

/** The rows as "value = label", the one that stands for `saved` marked. */
const rows = (list: ClaudeModel[] | null, saved: string): string[] => claudeRows(list, saved).map((r) => `${r.id === saved ? '✓ ' : ''}${r.id} = ${r.label}`);
/** All of them for that list, with nothing saved. */
const VERSIONS = [
  ' = Claude Code’s choice (Opus 5.5)',
  'claude-fable-5-2 = Fable 5.2',
  'claude-fable-5-1 = Fable 5.1',
  'claude-fable-5 = Fable 5',
  'claude-opus-5-5 = Opus 5.5',
  'claude-opus-5 = Opus 5',
  'claude-opus-4-8 = Opus 4.8',
  'claude-opus-4-6 = Opus 4.6',
  'claude-sonnet-5-5 = Sonnet 5.5',
  'claude-sonnet-5 = Sonnet 5',
];
/** The same with the row of `label` standing for `saved`. */
const marked = (label: string, saved: string): string[] => VERSIONS.map((r) => (r.endsWith(` = ${label}`) ? `✓ ${saved} = ${label}` : r));

const answer = (response: unknown, over: Record<string, unknown> = {}): string => JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id: '1', response, ...over } });

describe('the answer to initialize', () => {
  test('of each model its value, the model it stands for, its name and its levels of effort: nothing else of the answer', () => {
    const listed = LISTED.map(([value, resolvedModel, displayName, efforts = ALL]) => ({ value, resolvedModel, displayName, description: `marker ${value}`, ...(efforts.length ? { supportsEffort: true, supportedEffortLevels: efforts } : {}) }));
    const read = readModelList(answer({ models: listed, account: { email: 'marker-email', organization: 'marker-organization' }, commands: [{ name: 'marker' }] }));
    expect(read).toEqual(models());
    expect(JSON.stringify(read)).not.toContain('marker');
  });

  test('other lines are not the answer', () => {
    for (const line of ['', 'not JSON', '{"type":"sys', '42', 'null', '[1]', JSON.stringify({ type: 'system', subtype: 'init' }), answer({ models: [] }, { request_id: '2' }), JSON.stringify({ type: 'control_response' })]) {
      expect(readModelList(line), line).toBeUndefined();
    }
  });

  test('an error, or no models: nothing', () => {
    expect(readModelList(answer(undefined, { subtype: 'error', error: 'Unsupported control request subtype: initialize' }))).toBeNull();
    for (const response of [undefined, {}, { models: [] }, { models: 'opus' }, { models: [null, 7, 'opus', {}] }]) expect(readModelList(answer(response)), JSON.stringify(response)).toBeNull();
  });

  test('text from outside: a value that is no model’s name is dropped, so is a name that is none; lengths are limited', () => {
    const read = readModelList(
      answer({
        models: [
          { value: '--dangerously-skip-permissions', resolvedModel: 'x', displayName: 'X' },
          { value: 'two words', displayName: 'X' },
          { value: 'line\nbreak', displayName: 'X' },
          { value: 'a'.repeat(201), displayName: 'X' },
          { value: 'markup', resolvedModel: '<b>', displayName: '<img src=x>' },
          { value: 'long', resolvedModel: 'claude-opus-5', displayName: 'Opus '.repeat(20) },
          { value: 'kept', displayName: ' Opus 5.5 (1M context) ', supportedEffortLevels: ['max', 'ultra', 7, null, 'low', '--model'] },
          { value: 'no-levels', supportedEffortLevels: 'max' },
        ],
      }),
    );
    expect(read).toEqual([
      { value: 'markup', resolved: 'markup', name: null, efforts: [] },
      { value: 'long', resolved: 'claude-opus-5', name: null, efforts: [] },
      { value: 'kept', resolved: 'kept', name: 'Opus 5.5 (1M context)', efforts: ['low', 'max'] },
      { value: 'no-levels', resolved: 'no-levels', name: null, efforts: [] },
    ]);
    const many = Array.from({ length: 500 }, (_, i) => ({ value: `m${i}` }));
    expect(readModelList(answer({ models: many }))).toHaveLength(100);
  });
});

describe('the rows of the model menu', () => {
  test('before the program has told: the names as before', () => {
    expect(rows(null, '')).toEqual(['✓  = Claude Code’s choice', 'fable = Fable', 'opus = Opus', 'sonnet = Sonnet']);
    expect(rows(null, 'fable')).toEqual([' = Claude Code’s choice', '✓ fable = Fable', 'opus = Opus', 'sonnet = Sonnet']);
  });

  test('before it has told, a saved full name is the row of its family, with the version the name says', () => {
    expect(rows(null, 'claude-fable-5-2')).toEqual([' = Claude Code’s choice', '✓ claude-fable-5-2 = Fable 5.2', 'opus = Opus', 'sonnet = Sonnet']);
    expect(rows(null, 'claude-haiku-4-5-20251001')).toEqual([' = Claude Code’s choice', 'fable = Fable', 'opus = Opus', 'sonnet = Sonnet', '✓ claude-haiku-4-5-20251001 = Haiku 4.5']);
    expect(rows(null, 'haiku').at(-1)).toBe('✓ haiku = Haiku');
  });

  test('every version of each family, the newest first, under its full name; Claude Code’s choice with its version', () => {
    expect(rows(models(), '')).toEqual(marked('Claude Code’s choice (Opus 5.5)', ''));
    // whatever order the list has
    expect(rows(models().reverse(), '')).toEqual(marked('Claude Code’s choice (Opus 5.5)', ''));
    // and each of them can be the one chosen, which changes nothing in the others
    for (const { id, label } of claudeRows(models(), '')) expect(rows(models(), id)).toEqual(marked(label, id));
  });

  test('versions are numbers: 5.10 is after 5.9, and 6 after that; new ones need no new code', () => {
    const list = (...ids: string[]): ClaudeModel[] => ids.map((id) => ({ value: id, resolved: id, name: null, efforts: [] }));
    expect(rows(list('claude-opus-5-9', 'claude-opus-6', 'claude-opus-5-10', 'claude-opus-5'), '').slice(2)).toEqual(['claude-opus-6 = Opus 6', 'claude-opus-5-10 = Opus 5.10', 'claude-opus-5-9 = Opus 5.9', 'claude-opus-5 = Opus 5', 'sonnet = Sonnet']);
    // a date is no version
    expect(rows(list('claude-sonnet-4-20250514', 'claude-sonnet-4-5-20250929'), '').slice(3)).toEqual(['claude-sonnet-4-5-20250929 = Sonnet 4.5', 'claude-sonnet-4-20250514 = Sonnet 4']);
    const later = models([['default', 'claude-mythos-6', 'Default (recommended)'], ['opus', 'claude-opus-5-6', 'Opus 5.6']]);
    expect(rows(later, '')).toEqual(['✓  = Claude Code’s choice (Mythos 6)', 'fable = Fable', 'claude-opus-5-6 = Opus 5.6', 'sonnet = Sonnet']);
  });

  test('a saved short name is the row of the version it stands for: never two rows for one model', () => {
    expect(rows(models(), 'fable')).toEqual(marked('Fable 5.1', 'fable'));
    expect(rows(models(), 'opus')).toEqual(marked('Opus 5.5', 'opus'));
    // Claude Code’s own choice under the name the list has for it
    expect(rows(models(), 'default')).toEqual(marked('Claude Code’s choice (Opus 5.5)', 'default'));
    // listed twice, with a short and a full name
    expect(rows([...models(), { value: 'claude-opus-5-5', resolved: 'claude-opus-5-5', name: 'Opus 5.5', efforts: ALL }], 'opus')).toEqual(marked('Opus 5.5', 'opus'));
  });

  test('a saved model of another family, or one that is not listed, has a row of its own at the end', () => {
    for (const [saved, label] of [['haiku', 'Haiku 5.5'], ['claude-opus-4-1', 'Opus 4.1'], ['opusplan', 'opusplan']]) expect(rows(models(), saved!)).toEqual([...VERSIONS, `✓ ${saved} = ${label}`]);
  });

  test('a list without a choice of its own, or whose choice has no name that is known', () => {
    expect(rows(models(LISTED.slice(1)), '')[0]).toBe('✓  = Claude Code’s choice');
    expect(rows([{ value: 'default', resolved: 'something', name: 'Default (recommended)', efforts: [] }], '')[0]).toBe('✓  = Claude Code’s choice');
  });

  // a favorite is saved by a row's first name and found by any (renderer/ai/conversation.ts)
  test('a row from the list says every name of its model, the full one first, where its id is not all', () => {
    const names = (list: ClaudeModel[] | null, saved: string): Record<string, string[] | undefined> => Object.fromEntries(claudeRows(list, saved).map((r) => [r.label, r.names]));
    const opus = ['claude-opus-5-5', 'opus'];
    // (the others have one name, their id; Claude Code's own choice is '')
    expect(Object.entries(names(models(), '')).filter(([, all]) => all)).toEqual([
      ['Fable 5.1', ['claude-fable-5-1', 'fable']],
      ['Opus 5.5', opus],
      ['Sonnet 5.5', ['claude-sonnet-5-5', 'sonnet']],
    ]);
    // the same with the saved short name as the row's id
    expect(names(models(), 'opus')['Opus 5.5']).toEqual(opus);
    expect(names(models(), 'default')['Claude Code’s choice (Opus 5.5)']).toEqual(['']);
    expect(names(models(), 'haiku')['Haiku 5.5']).toEqual(['claude-haiku-5-5', 'haiku']);
    // before the program has told, the rows have no names but their ids
    for (const saved of ['', 'fable', 'claude-fable-5-2']) expect(Object.values(names(null, saved)).filter(Boolean)).toEqual([]);
  });

  test('each row has the levels of effort its model takes, as far as they are known', () => {
    const levels = (list: ClaudeModel[] | null, saved: string): Record<string, AiEffort[] | undefined> => Object.fromEntries(claudeRows(list, saved).map((r) => [r.label, r.efforts]));
    expect(levels(models(), 'claude-haiku-4-5-20251001')).toMatchObject({ 'Claude Code’s choice (Opus 5.5)': ALL, 'Fable 5.2': ALL, 'Opus 4.6': ['low', 'medium', 'high', 'max'], 'Haiku 4.5': [] });
    // not known: before the program has told, for a family it lists none of, and for a model it does not list
    expect(Object.values(levels(null, 'claude-opus-4-6'))).toEqual([undefined, undefined, undefined, undefined]);
    expect(levels(models([['opus', 'claude-opus-5-5', 'Opus 5.5']]), 'claude-opus-4-1')).toEqual({ 'Claude Code’s choice': undefined, Fable: undefined, 'Opus 5.5': ALL, Sonnet: undefined, 'Opus 4.1': undefined });
  });
});
