// Which section a settings window shows (src/settings/sections.ts): opened at a setting, the one
// shown before, the one remembered, the first; the side bar's keys; the titles marked.

import { describe, expect, it } from 'vitest';

import { projectForm } from '../src/main/project-form.ts';
import { settingsForm } from '../src/main/settings-form.ts';
import { defaultUserSettings } from '../src/main/settings.ts';
import { chooseSection, sectionMarks, sectionOf, stepSection } from '../src/settings/sections.ts';
import { isSectionId, type FormModel } from '../src/shared/settings-window-api.ts';

const user = (): FormModel => settingsForm(defaultUserSettings(), { savedBytes: 0 });

describe('the section shown', () => {
  it('finds the section of a setting, and of a line shown', () => {
    const m = user();
    expect(sectionOf(m, 'editor.fontSize')).toBe('editor');
    expect(sectionOf(m, 'editor.wrap.column')).toBe('wrap');
    expect(sectionOf(m, 'ui.theme')).toBe('window');
    expect(sectionOf(m, 'saved-typesetting-size')).toBe('saved');
    expect(sectionOf(m, 'no.such.setting')).toBeNull();
  });

  it('first opened: the first section; then the one remembered; a setting asked for wins', () => {
    const m = user();
    expect(chooseSection(m, {})).toBe('editor');
    expect(chooseSection(m, { remembered: 'notes' })).toBe('notes');
    expect(chooseSection(m, { remembered: 'notes', focus: 'savedTypesetting.enabled' })).toBe('saved');
  });

  it('a new form keeps the section shown; one gone, or unknown, is passed over', () => {
    const m = user();
    expect(chooseSection(m, { current: 'general', remembered: 'notes' })).toBe('general');
    expect(chooseSection(m, { current: 'gone', remembered: 'notes' })).toBe('notes');
    expect(chooseSection(m, { current: 'gone', remembered: 'gone too', focus: 'no.such' })).toBe('editor');
    expect(chooseSection({ sections: [] }, {})).toBeNull();
  });

  it('Project Settings opened at the fill column shows Wrapping', () => {
    const info = { main: 'main.tex', build: { shellEscape: 'restricted' as const, bibliography: 'auto' as const, date: 'today' as const, nativePrograms: false, outside: 'any' as const } };
    const { model } = projectForm({ text: '[wrap]\ncolumn = 72\n', documents: ['main.tex'], info, user: defaultUserSettings() });
    expect(model.sections.length).toBeGreaterThanOrEqual(4);
    expect(model.sections[0]!.id).not.toBe('wrap');
    expect(chooseSection(model, { focus: 'wrap.column' })).toBe('wrap');
  });
});

describe('the side bar', () => {
  const ids = ['editor', 'wrap', 'window', 'general'];

  it('Up and Down move one at a time and stop at the ends; Home and End go to them', () => {
    expect(stepSection(ids, 'wrap', 'ArrowDown')).toBe('window');
    expect(stepSection(ids, 'wrap', 'ArrowUp')).toBe('editor');
    expect(stepSection(ids, 'editor', 'ArrowUp')).toBe('editor');
    expect(stepSection(ids, 'general', 'ArrowDown')).toBe('general');
    expect(stepSection(ids, 'window', 'Home')).toBe('editor');
    expect(stepSection(ids, 'wrap', 'End')).toBe('general');
  });

  it('other keys are left to the page', () => {
    expect(stepSection(ids, 'wrap', 'ArrowRight')).toBeNull();
    expect(stepSection(ids, 'wrap', 'Enter')).toBeNull();
    expect(stepSection([], 'wrap', 'ArrowDown')).toBeNull();
  });

  it('marks a section holding a refused value, or a value the file has wrong', () => {
    const m = user();
    expect(sectionMarks(m, new Set()).size).toBe(0);
    const marked = sectionMarks(m, new Set(['editor.fontSize']));
    expect([...marked]).toEqual([['editor', 'error']]);
    const withProblem: FormModel = { sections: m.sections.map((s) => (s.id === 'window' ? { ...s, fields: s.fields.map((f, i) => (i === 0 ? { ...f, problem: 'Not a theme.' } : f)) } : s)) };
    expect([...sectionMarks(withProblem, new Set(['editor.fontSize']))]).toEqual([
      ['editor', 'error'],
      ['window', 'problem'],
    ]);
    // a refusal outweighs a problem in the same section
    expect(sectionMarks(withProblem, new Set([withProblem.sections.find((s) => s.id === 'window')!.fields[1]!.id])).get('window')).toBe('error');
  });

  it('main keeps a section id only', () => {
    expect(isSectionId('saved')).toBe(true);
    expect(isSectionId('snippets-and_scripts')).toBe(true);
    expect(isSectionId('')).toBe(false);
    expect(isSectionId('a'.repeat(41))).toBe(false);
    expect(isSectionId('../x')).toBe(false);
    expect(isSectionId(3)).toBe(false);
  });
});
