// Project Settings…' form, made from the keys TeXforge reads in .texforge.toml (main/project-form.ts),
// and its writes, one key at a time, checked by the readers. It may write what the project asks for
// (shell escape), never a permission: running programs is granted only in main's own question.

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { projectForm, projectMessage, projectSet, readerWarnings } from '../src/main/project-form.ts';
import { parseProjectToml, PROJECT_KEYS } from '../src/main/project-settings.ts';
import { defaultUserSettings } from '../src/main/settings.ts';
import { ASKED_ENGINES } from '../src/shared/standalone.ts';
import type { FormField } from '../src/shared/settings-window-api.ts';

const CONTENT = path.join(path.dirname(fileURLToPath(import.meta.url)), '../src/help/content');
const DOCS = ['chapters/appendix.tex', 'thesis.tex'];
const info = { main: 'thesis.tex', build: { shellEscape: 'restricted' as const, bibliography: 'auto' as const, date: 'today' as const, nativePrograms: false, outside: 'any' as const } };
const user = defaultUserSettings();

const FILE = '# The thesis\n[project]\nmain = "thesis.tex"  # the whole thing\n\n[wrap]\nmode = "sentence"\ncolumn = 72\n';

const fields = (m: ReturnType<typeof projectForm>['model']): Map<string, FormField> => new Map(m.sections.flatMap((s) => s.fields).map((f) => [f.id, f]));
const ok = (r: ReturnType<typeof projectSet>): string | null => {
  if (!r.ok) throw new Error(r.message);
  return r.text;
};

describe('Project Settings…', () => {
  it('has a key for every key the help documents in .texforge.toml, each taken by the readers', async () => {
    const src = await readFile(path.join(CONTENT, '11-projects.md'), 'utf8');
    const documented = [...src.matchAll(/^\| `\[(project|wrap|build|notes)\] ([a-z-]+)` \|/gm)].map((m) => `${m[1]}.${m[2]}`).sort();
    expect(PROJECT_KEYS.map((k) => `${k.table}.${k.key}`).sort()).toEqual(documented);
    for (const k of PROJECT_KEYS) {
      const sample = k.kind === 'choice' ? k.values![0]! : k.kind === 'integer' ? (k.min ?? 0) + 1 : k.kind === 'list' ? ['x'] : k.kind === 'boolean' ? true : 'thesis.tex';
      expect(readerWarnings(k, sample), `${k.table}.${k.key}`).toEqual([]);
      for (const v of k.values ?? []) expect(readerWarnings(k, v), `${k.table}.${k.key} = ${v}`).toEqual([]);
      if (k.kind === 'choice' || k.kind === 'boolean') expect(readerWarnings(k, 'no-such-value').length, `${k.table}.${k.key} refuses others`).toBeGreaterThan(0);
      if (k.kind === 'boolean') expect(readerWarnings(k, false), `${k.table}.${k.key} = false`).toEqual([]);
    }
    // and a key that is not there is one the reader warns about
    expect(parseProjectToml('[project]\nmystery = 1\n').warnings.length).toBe(1);
  });

  it('offers the engines TeXforge has, and the project’s documents as its main file', () => {
    const m = fields(projectForm({ text: FILE, documents: DOCS, info, user }).model);
    const engine = m.get('project.engine')!;
    expect(engine.control.kind === 'choice' && engine.control.choices.map((c) => c.value)).toEqual(['', ...ASKED_ENGINES]);
    expect(engine.value).toBe('');
    const main = m.get('project.main')!;
    expect(main.control.kind === 'choice' && main.control.choices.map((c) => c.value)).toEqual(['', ...DOCS]);
    expect(main.value).toBe('thesis.tex');
  });

  it('shows what the file says, what applies when it says nothing, and a value it ignores', () => {
    const m = projectForm({ text: '[wrap]\ncolumn = 0\nindent = 4\nprotect = ["forest", "tikzcd"]\n', documents: DOCS, info, user }).model;
    const f = fields(m);
    expect(m.sections.map((s) => s.title)).toEqual(['Document', 'Wrapping', 'Typesetting', 'Notes', 'Programs and Files']);
    expect(f.get('wrap.indent')!.value).toBe(4);
    expect(f.get('wrap.protect')!.value).toBe('forest, tikzcd');
    expect(f.get('wrap.column')).toMatchObject({ value: '', problem: '.texforge.toml has column = 0, which is ignored. Enter a whole number, 1 or more.' });
    expect(f.get('wrap.column')!.control).toMatchObject({ kind: 'number', min: 1, integer: true, placeholder: '80, your setting' });
    const mode = f.get('wrap.mode')!.control;
    expect(mode.kind === 'choice' && mode.choices[0]!.label).toBe('Not set: your setting (Hard wrap: fill to the column)');
    expect(mode.kind === 'choice' && mode.choices.map((c) => c.value)).toEqual(['', 'fill', 'sentence', 'soft']);
    expect(projectForm({ text: '[wrap\n', documents: DOCS, info, user }).fileProblem).toMatch(/could not be read/);
    // a boolean key: a popup, since "not set" is a value of its own
    const brace = f.get('wrap.brace-indent')!;
    expect(brace.value).toBe('');
    expect(brace.control).toMatchObject({ kind: 'choice', choices: [{ value: '', label: 'Not set: your setting (Yes)' }, { value: 'true', label: 'Yes' }, { value: 'false', label: 'No' }] });
    expect(fields(projectForm({ text: '[wrap]\nbrace-indent = false\n', documents: DOCS, info, user }).model).get('wrap.brace-indent')!.value).toBe('false');
    const items = f.get('wrap.item-indent')!.control;
    expect(items.kind === 'choice' && items.choices[0]!.label).toBe('Not set: your setting (\\item at its list’s level (as AUCTeX))');
  });

  it('shell escape: exactly the values the reader takes; full without the permission says so, with Allow Programs…', () => {
    const k = PROJECT_KEYS.find((x) => x.table === 'build' && x.key === 'shell-escape')!;
    expect(k.values).toEqual(['off', 'restricted', 'full']);
    for (const v of k.values!) expect(parseProjectToml(`[build]\nshell-escape = "${v}"\n`)).toMatchObject({ warnings: [], settings: { build: { shellEscape: v } } });
    for (const v of ['unrestricted', 'on', 'Full']) expect(readerWarnings(k, v)).not.toEqual([]);

    const field = (text: string | null, nativePrograms = false): FormField =>
      fields(projectForm({ text, documents: DOCS, info: { ...info, build: { ...info.build, nativePrograms } }, user }).model).get('build.shell-escape')!;
    const unset = field(null);
    expect(unset.control).toEqual({
      kind: 'choice',
      choices: [
        { value: '', label: 'Not set: Restricted' },
        { value: 'off', label: 'Off' },
        { value: 'restricted', label: 'Restricted' },
        { value: 'full', label: 'Full' },
      ],
    });
    expect(unset).toMatchObject({ value: '' });
    expect(unset.notice).toBeUndefined();
    expect(field('[build]\nshell-escape = "off"\n').notice).toBeUndefined();
    expect(field('[build]\nshell-escape = "full"\n')).toMatchObject({
      value: 'full',
      notice: 'Programs stay restricted until you allow this project to run them.',
      action: { id: 'allow-programs', label: 'Allow Programs…' },
    });
    const granted = field('[build]\nshell-escape = "full"\n', true);
    expect(granted.value).toBe('full');
    expect(granted.notice).toBeUndefined();
    expect(granted.action).toBeUndefined();
    expect(field('[build]\nshell-escape = "unrestricted"\n')).toMatchObject({ value: '', problem: expect.stringMatching(/ignored\. Choose one of: Off, Restricted, Full\./) });
  });

  it('biber: TeXforge’s own unless set; the installed one without the permission says so, with Allow Programs…', () => {
    const k = PROJECT_KEYS.find((x) => x.table === 'build' && x.key === 'biber')!;
    expect(k.values).toEqual(['builtin', 'native']);
    for (const v of k.values!) expect(parseProjectToml(`[build]\nbiber = "${v}"\n`)).toMatchObject({ warnings: [], settings: { build: { biber: v } } });
    const field = (text: string | null, nativePrograms = false): FormField =>
      fields(projectForm({ text, documents: DOCS, info: { ...info, build: { ...info.build, nativePrograms } }, user }).model).get('build.biber')!;
    expect(field(null).control).toEqual({
      kind: 'choice',
      choices: [
        { value: '', label: 'Not set: TeXforge’s own' },
        { value: 'builtin', label: 'TeXforge’s own' },
        { value: 'native', label: 'Installed on this computer' },
      ],
    });
    expect(field(null).notice).toBeUndefined();
    expect(field('[build]\nbiber = "builtin"\n').notice).toBeUndefined();
    expect(field('[build]\nbiber = "native"\n')).toMatchObject({
      value: 'native',
      notice: 'The installed biber runs only once you allow this project to run programs.',
      action: { id: 'allow-programs', label: 'Allow Programs…' },
    });
    expect(field('[build]\nbiber = "native"\n', true).notice).toBeUndefined();
    expect(ok(projectSet(null, 'build.biber', 'native', DOCS))).toBe('[build]\nbiber = "native"\n');
  });

  it('the index style: a name typed in, checked by the reader; written, changed and taken out', () => {
    const field = (text: string | null): FormField => fields(projectForm({ text, documents: DOCS, info, user }).model).get('build.index-style')!;
    expect(field(null)).toMatchObject({ label: 'Index style', value: '', control: { kind: 'text', placeholder: 'the document’s style, else none' } });
    expect(field('[build]\nindex-style = "styles/house.ist"\n')).toMatchObject({ value: 'styles/house.ist' });
    expect(field('[build]\nindex-style = "../shared/house.ist"\n')).toMatchObject({ value: '', problem: expect.stringMatching(/index-style = "\.\.\/shared\/house\.ist", which is ignored\. Enter a file name, such as house\.ist/) });
    expect(field(null).help).toContainEqual({ t: 'link', text: 'The index’s style', anchor: 'index-style' });
    expect(ok(projectSet(FILE, 'build.index-style', ' house.ist ', DOCS))).toBe(`${FILE}\n[build]\nindex-style = "house.ist"\n`);
    const BUILD = `${FILE}\n[build]\nindex-style = "house.ist"  # the press's\n`;
    expect(ok(projectSet(BUILD, 'build.index-style', 'styles/press', DOCS))).toBe(BUILD.replace('"house.ist"', '"styles/press"'));
    expect(ok(projectSet(BUILD, 'build.index-style', '', DOCS))).toBe(FILE);
    for (const v of ['/Users/me/house.ist', '../house.ist', '~/house.ist', '.house.ist', 'a\\b.ist', '-o', 7]) {
      expect(projectSet(FILE, 'build.index-style', v, DOCS), String(v)).toEqual({ ok: false, message: 'Enter a file name, such as house.ist, or a path inside the project’s folder with “/”.' });
    }
  });

  it('shows the permission to run programs, with its own command beside it, and files outside, with no control', () => {
    const m = projectForm({ text: '[build]\nshell-escape = "full"\n', documents: DOCS, info, user }).model;
    const ids = m.sections.flatMap((s) => s.fields.map((f) => f.id));
    for (const id of ids) expect(id).not.toMatch(/program|grant|allow|trust|outside/i);
    expect(m.sections.find((s) => s.id === 'permissions')!.fields).toEqual([]);
    const notes = m.sections.find((s) => s.id === 'permissions')!.notes!;
    expect(notes.map((n) => n.id)).toEqual(['programs', 'outside']);
    expect(notes[0]).toMatchObject({ text: 'This project may not run programs on your computer.', action: { id: 'allow-programs', label: 'Allow Programs…' } });
    expect(notes[0]!.help).toContainEqual({ t: 'menu', text: 'Project → Allow Programs for This Project…' });
    expect(notes[1]!.text).toBe('It may read any file your account can read.');
    expect(notes[1]!.action).toBeUndefined();
    const allowed = projectForm({ text: null, documents: DOCS, info: { ...info, build: { ...info.build, nativePrograms: true, outside: ['/x'] } }, user }).model;
    const after = allowed.sections.at(-1)!.notes!;
    expect(after.map((n) => n.text)).toEqual(['This project may run programs on your computer.', 'It reads outside its folder only the files you have allowed.']);
    expect(after[0]!.action).toEqual({ id: 'stop-programs', label: 'Stop Allowing Programs' });
    // the only buttons: main's own commands for the permission
    const actions = [...m.sections, ...allowed.sections].flatMap((s) => [...s.fields.map((f) => f.action), ...(s.notes ?? []).map((n) => n.action)]).filter(Boolean);
    for (const a of actions) expect(['allow-programs', 'stop-programs']).toContain(a!.id);
  });

  it('shows the project’s answer about AI assistants, which can be forgotten but never given here', () => {
    const note = (assistant: { setting: boolean; mcp?: boolean; answer: 'allow' | 'deny' | null }) => projectForm({ text: null, documents: DOCS, info, user, assistant }).model.sections.find((s) => s.id === 'permissions')!.notes!.find((n) => n.id === 'assistant')!;
    expect(note({ setting: true, answer: null })).toMatchObject({ text: 'TeXforge will ask you the first time an assistant connects to this project’s window.' });
    expect(note({ setting: true, answer: null }).action).toBeUndefined();
    expect(note({ setting: false, answer: null }).text).toMatch(/your setting is off/);
    expect(note({ setting: false, mcp: false, answer: null }).text).toBe('Assistants cannot use TeXforge: MCP support is off in your settings.');
    expect(note({ setting: true, answer: 'allow' })).toMatchObject({ text: 'An AI assistant may connect to this project’s window.', action: { id: 'forget-assistant', label: 'Forget the Answer' } });
    expect(note({ setting: true, answer: 'deny' })).toMatchObject({ text: expect.stringMatching(/Don’t Allow/), action: { id: 'forget-assistant' } });
    // the side bar's AI needs the same setting and answer
    expect(JSON.stringify(note({ setting: true, answer: 'deny' }).help)).toContain('The AI side bar works by the same setting and the same answer.');
    // without the assistant facts (tests, older callers): no note
    expect(projectForm({ text: null, documents: DOCS, info, user }).model.sections.find((s) => s.id === 'permissions')!.notes!.map((n) => n.id)).toEqual(['programs', 'outside']);
  });

  it('sets, changes and removes one key, keeping the rest of the file', () => {
    const engine = ok(projectSet(FILE, 'project.engine', 'lualatex', DOCS))!;
    expect(engine).toBe(FILE.replace('main = "thesis.tex"  # the whole thing\n', 'main = "thesis.tex"  # the whole thing\nengine = "lualatex"\n'));
    expect(ok(projectSet(FILE, 'project.main', 'chapters/appendix.tex', DOCS))).toBe(FILE.replace('"thesis.tex"', '"chapters/appendix.tex"'));
    expect(ok(projectSet(FILE, 'wrap.column', ' 66 ', DOCS))).toBe(FILE.replace('column = 72', 'column = 66'));
    expect(ok(projectSet(FILE, 'wrap.column', '', DOCS))).toBe(FILE.replace('column = 72\n', ''));
    expect(ok(projectSet(FILE, 'wrap.abbreviations', 'approx., e.g.', DOCS))).toBe(`${FILE}abbreviations = ["approx.", "e.g."]\n`);
    expect(ok(projectSet(FILE, 'wrap.brace-indent', 'false', DOCS))).toBe(`${FILE}brace-indent = false\n`);
    expect(ok(projectSet(`${FILE}brace-indent = false\n`, 'wrap.brace-indent', true, DOCS))).toBe(`${FILE}brace-indent = true\n`);
    expect(ok(projectSet(`${FILE}brace-indent = false\n`, 'wrap.brace-indent', '', DOCS))).toBe(FILE);
    expect(ok(projectSet(FILE, 'wrap.item-indent', 'hanging', DOCS))).toBe(`${FILE}item-indent = "hanging"\n`);
    expect(ok(projectSet(FILE, 'build.bibliography', 'biber', DOCS))).toBe(`${FILE}\n[build]\nbibliography = "biber"\n`);
    // shell escape: each value written, changed, and removed (with its table) when emptied
    const BUILD = `${FILE}\n[build]  # how it is typeset\nbibliography = "biber"\n`;
    for (const v of ['off', 'restricted', 'full']) expect(ok(projectSet(BUILD, 'build.shell-escape', v, DOCS))).toBe(`${BUILD}shell-escape = "${v}"\n`);
    const full = ok(projectSet(`${FILE}\n[build]\nshell-escape = "off"  # for the figures\n`, 'build.shell-escape', 'full', DOCS))!;
    expect(full).toBe(`${FILE}\n[build]\nshell-escape = "full"  # for the figures\n`);
    expect(ok(projectSet(`${FILE}\n[build]\nshell-escape = "full"\n`, 'build.shell-escape', '', DOCS))).toBe(FILE);
    expect(ok(projectSet(null, 'build.shell-escape', 'full', DOCS))).toBe('[build]\nshell-escape = "full"\n');
    // the last key of a table: the bare table goes with it
    expect(ok(projectSet(FILE, 'project.main', '', DOCS))).toBe('# The thesis\n[wrap]\nmode = "sentence"\ncolumn = 72\n');
  });

  it('makes the file only when a value is first set', () => {
    expect(ok(projectSet(null, 'project.engine', '', DOCS))).toBeNull();
    expect(ok(projectSet(null, 'wrap.protect', ' , ', DOCS))).toBeNull();
    expect(ok(projectSet(null, 'project.engine', 'xelatex', DOCS))).toBe('[project]\nengine = "xelatex"\n');
  });

  it('refuses a value the readers do not take, with the reason', () => {
    expect(projectSet(FILE, 'wrap.column', '0', DOCS)).toEqual({ ok: false, message: 'Enter a whole number, 1 or more.' });
    expect(projectSet(FILE, 'wrap.column', '7.5', DOCS)).toEqual({ ok: false, message: 'Enter a whole number, 1 or more.' });
    expect(projectSet(FILE, 'wrap.indent', '-1', DOCS)).toEqual({ ok: false, message: 'Enter a whole number, 0 or more.' });
    expect(projectSet(FILE, 'project.engine', 'optex', DOCS)).toMatchObject({ ok: false, message: expect.stringMatching(/^Choose one of: pdfLaTeX, LuaLaTeX, XeLaTeX/) });
    expect(projectSet(FILE, 'project.main', '../elsewhere.tex', DOCS)).toEqual({ ok: false, message: 'Choose a document of the project.' });
    expect(projectSet(FILE, 'project.main', 'notes.txt', DOCS)).toEqual({ ok: false, message: 'Choose a document of the project.' });
    expect(projectSet('wrap.mode = "fill"\n', 'wrap.mode', 'soft', DOCS)).toMatchObject({ ok: false, message: expect.stringMatching(/was not changed: .*by hand/) });
    expect(projectMessage(PROJECT_KEYS.find((k) => k.key === 'protect')!)).toMatch(/separated by commas/);
    expect(projectSet(FILE, 'wrap.brace-indent', 'maybe', DOCS)).toEqual({ ok: false, message: 'Choose Yes or No.' });
  });

  it('cannot write any key that would grant programs or files, nor shell escape beyond its values', () => {
    expect(projectSet(FILE, 'build.shell-escape', 'unrestricted', DOCS)).toEqual({ ok: false, message: 'Choose one of: Off, Restricted, Full.' });
    expect(projectSet(FILE, 'build.shell-escape', true, DOCS)).toEqual({ ok: false, message: 'Choose one of: Off, Restricted, Full.' });
    for (const [id, v] of [
      ['build.native-programs', 'true'],
      ['build.nativePrograms', 'true'],
      ['build.trusted', 'true'],
      ['build.outside', '/'],
      ['project.allow', 'true'],
      ['programs', 'true'],
      ['allow-programs', ''],
    ] as const) {
      expect(projectSet(FILE, id, v, DOCS), id).toEqual({ ok: false, message: 'This setting is not changed here.' });
    }
  });
});
