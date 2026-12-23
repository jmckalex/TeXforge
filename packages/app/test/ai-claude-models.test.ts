// The versions of Claude Code's models (src/main/ai/claude-models.ts): what is taken from the
// program's answer to `initialize`, and the rows of the model menu and of Settings made of it.
import { describe, expect, test } from 'vitest';

import { claudeRows, readModelList, type ClaudeModel } from '../src/main/ai/claude-models.ts';

/** As 2.1.310 lists them, without what nothing here reads. */
const LISTED: ReadonlyArray<readonly [value: string, resolved: string, name: string]> = [
  ['default', 'claude-opus-5-5', 'Default (recommended)'],
  ['opus', 'claude-opus-5-5', 'Opus 5.5'],
  ['claude-fable-5-2', 'claude-fable-5-2', 'Fable 5.2'],
  ['sonnet', 'claude-sonnet-5-5', 'Sonnet 5.5'],
  ['haiku', 'claude-haiku-5-5', 'Haiku 5.5'],
  ['fable', 'claude-fable-5-1', 'Fable 5.1'],
  ['claude-haiku-4-5-20251001', 'claude-haiku-4-5-20251001', 'Haiku 4.5'],
  ['claude-sonnet-5', 'claude-sonnet-5', 'Sonnet 5'],
  ['claude-opus-5', 'claude-opus-5', 'Opus 5'],
  ['claude-opus-4-8', 'claude-opus-4-8', 'Opus 4.8'],
];
const models = (list = LISTED): ClaudeModel[] => list.map(([value, resolved, name]) => ({ value, resolved, name }));

/** The rows as "value = label", the one that stands for `saved` marked. */
const rows = (list: ClaudeModel[] | null, saved: string): string[] => claudeRows(list, saved).map((r) => `${r.id === saved ? '✓ ' : ''}${r.id} = ${r.label}`);

const answer = (response: unknown, over: Record<string, unknown> = {}): string => JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id: '1', response, ...over } });

describe('the answer to initialize', () => {
  test('of each model its value, the model it stands for and its name: nothing else of the answer', () => {
    const listed = LISTED.map(([value, resolvedModel, displayName]) => ({ value, resolvedModel, displayName, description: `marker ${value}`, supportsEffort: true }));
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
          { value: 'kept', displayName: ' Opus 5.5 (1M context) ' },
        ],
      }),
    );
    expect(read).toEqual([
      { value: 'markup', resolved: 'markup', name: null },
      { value: 'long', resolved: 'claude-opus-5', name: null },
      { value: 'kept', resolved: 'kept', name: 'Opus 5.5 (1M context)' },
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

  test('the newest of each family, under the value the list gives for it; Claude Code’s choice with its version', () => {
    expect(rows(models(), '')).toEqual(['✓  = Claude Code’s choice (Opus 5.5)', 'claude-fable-5-2 = Fable 5.2', 'opus = Opus 5.5', 'sonnet = Sonnet 5.5']);
    expect(rows(models(), 'claude-fable-5-2')[1]).toBe('✓ claude-fable-5-2 = Fable 5.2');
  });

  test('versions are numbers: 5.10 is after 5.9, and 6 after that; new ones need no new code', () => {
    const list = (...ids: string[]): ClaudeModel[] => ids.map((id) => ({ value: id, resolved: id, name: null }));
    expect(rows(list('claude-opus-5-9', 'claude-opus-5-10', 'claude-opus-5'), '')[2]).toBe('claude-opus-5-10 = Opus 5.10');
    expect(rows(list('claude-opus-5-10', 'claude-opus-6', 'claude-opus-5-9'), '')[2]).toBe('claude-opus-6 = Opus 6');
    // a date is no version
    expect(rows(list('claude-sonnet-4-20250514', 'claude-sonnet-4-5-20250929'), '')[3]).toBe('claude-sonnet-4-5-20250929 = Sonnet 4.5');
    const later = models([['default', 'claude-mythos-6', 'Default (recommended)'], ['opus', 'claude-opus-5-6', 'Opus 5.6']]);
    expect(rows(later, '')).toEqual(['✓  = Claude Code’s choice (Mythos 6)', 'fable = Fable', 'opus = Opus 5.6', 'sonnet = Sonnet']);
  });

  test('a saved short name that is no longer the newest keeps its own row, at the end, with its version', () => {
    expect(rows(models(), 'fable')).toEqual([' = Claude Code’s choice (Opus 5.5)', 'claude-fable-5-2 = Fable 5.2', 'opus = Opus 5.5', 'sonnet = Sonnet 5.5', '✓ fable = Fable 5.1']);
    expect(rows(models(), 'haiku').at(-1)).toBe('✓ haiku = Haiku 5.5');
  });

  test('a saved older model, listed or not, keeps its own row', () => {
    expect(rows(models(), 'claude-opus-4-8').at(-1)).toBe('✓ claude-opus-4-8 = Opus 4.8');
    expect(rows(models(), 'claude-opus-4-1').at(-1)).toBe('✓ claude-opus-4-1 = Opus 4.1');
    expect(rows(models(), 'opusplan').at(-1)).toBe('✓ opusplan = opusplan');
    for (const saved of ['claude-opus-4-8', 'claude-opus-4-1', 'opusplan']) expect(claudeRows(models(), saved)).toHaveLength(5);
  });

  test('never two rows for one model: the row takes the saved value', () => {
    expect(rows(models(), 'claude-opus-5-5')).toEqual([' = Claude Code’s choice (Opus 5.5)', 'claude-fable-5-2 = Fable 5.2', '✓ claude-opus-5-5 = Opus 5.5', 'sonnet = Sonnet 5.5']);
    expect(rows(models(), 'claude-sonnet-5-5')[3]).toBe('✓ claude-sonnet-5-5 = Sonnet 5.5');
    // Claude Code’s own choice under the name the list has for it
    expect(rows(models(), 'default')).toEqual(['✓ default = Claude Code’s choice (Opus 5.5)', 'claude-fable-5-2 = Fable 5.2', 'opus = Opus 5.5', 'sonnet = Sonnet 5.5']);
  });

  test('a list without a choice of its own, or whose choice has no name that is known', () => {
    expect(rows(models(LISTED.slice(1)), '')[0]).toBe('✓  = Claude Code’s choice');
    expect(rows([{ value: 'default', resolved: 'something', name: 'Default (recommended)' }], '')[0]).toBe('✓  = Claude Code’s choice');
  });
});
