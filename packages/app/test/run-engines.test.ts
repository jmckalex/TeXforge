// Engines a run asked for, remembered per project and document for the next window
// (src/main/run-engines.ts): what is kept, checked, moved with a rename and dropped with the Trash.

import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { RUN_ENGINES_FILE, RunEngineStore, runFileOf, runSwitchOf } from '../src/main/run-engines.ts';
import { loadProject } from '../src/main/project.ts';
import type { RunSwitch } from '../src/shared/api.ts';

let dir: string;
let store: RunEngineStore;
const ROOT = '/Users/someone/papers/answer';
const LUA: RunSwitch = { engine: 'lualatex', found: '\\directlua', preamble: '0a1b2c3d4e5f60' };
const XE: RunSwitch = { engine: 'xelatex', found: 'bjfuthesis', preamble: '00000000abcdef' };

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'tf-run-engines-'));
  store = new RunEngineStore(dir);
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('what a window may send', () => {
  it('a switch: LuaLaTeX or XeLaTeX, what asked for it, the preamble’s fingerprint', () => {
    expect(runSwitchOf(LUA)).toEqual(LUA);
    expect(runSwitchOf({ ...XE, extra: 1 })).toEqual(XE);
    for (const bad of [null, 'lualatex', { ...LUA, engine: 'pdflatex' }, { ...LUA, found: '' }, { ...LUA, found: 'x'.repeat(81) }, { ...LUA, found: 'a\nb' }, { ...LUA, preamble: 'not hex' }, { ...LUA, preamble: 7 }]) {
      expect(runSwitchOf(bad), JSON.stringify(bad)).toBeNull();
    }
  });

  it('a document: a .tex path in the project, ./ taken out', () => {
    expect(runFileOf('./talks//slides.tex')).toBe('talks/slides.tex');
    for (const bad of ['', '../up.tex', '/abs/a.tex', 'notes.txt', 3, 'a\\b.tex']) expect(runFileOf(bad), String(bad)).toBeNull();
  });
});

describe('the store', () => {
  it('remembers a switch per project and document, and forgets it; the file is outside the project', async () => {
    expect(store.get(ROOT)).toEqual({});
    expect(store.set(ROOT, 'hidden.tex', LUA)).toEqual({ 'hidden.tex': LUA });
    store.set(ROOT, 'thesis.tex', XE);
    store.set('/Users/someone/other', 'hidden.tex', XE);
    expect(new RunEngineStore(dir).get(ROOT)).toEqual({ 'hidden.tex': LUA, 'thesis.tex': XE });
    expect(path.dirname(store.file)).toBe(dir);
    expect(path.basename(store.file)).toBe(RUN_ENGINES_FILE);
    // a second switch for a document named otherwise on a disk that ignores case replaces it
    expect(store.set(ROOT, 'Hidden.TEX', XE)).toEqual({ 'Hidden.TEX': XE, 'thesis.tex': XE });
    expect(store.set(ROOT, 'hidden.tex', null)).toEqual({ 'thesis.tex': XE });
    store.set(ROOT, 'thesis.tex', null);
    expect(store.get(ROOT)).toEqual({});
    const kept = JSON.parse(await readFile(store.file, 'utf8')) as { projects: Record<string, unknown> };
    expect(Object.keys(kept.projects)).toEqual(['/Users/someone/other']);
  });

  it('a rename moves the switches of the documents in it; the Trash drops them', () => {
    store.set(ROOT, 'talks/a.tex', LUA);
    store.set(ROOT, 'talks/b/c.tex', XE);
    store.set(ROOT, 'talksnot.tex', XE);
    expect(store.move(ROOT, 'talks', 'old talks')).toEqual({ 'old talks/a.tex': LUA, 'old talks/b/c.tex': XE, 'talksnot.tex': XE });
    expect(store.move(ROOT, 'talksnot.tex', 'notes.tex')).toEqual({ 'old talks/a.tex': LUA, 'old talks/b/c.tex': XE, 'notes.tex': XE });
    expect(store.drop(ROOT, 'old talks/b')).toEqual({ 'old talks/a.tex': LUA, 'notes.tex': XE });
    expect(store.get(ROOT)).toEqual({ 'old talks/a.tex': LUA, 'notes.tex': XE });
  });

  it('a file that is not right reads as nothing; entries that are not right are left out', async () => {
    await writeFile(store.file, 'not json');
    expect(store.get(ROOT)).toEqual({});
    await writeFile(store.file, JSON.stringify({ version: 1, projects: { [ROOT]: { at: 1, files: { 'a.tex': LUA, '../b.tex': LUA, 'c.tex': { ...LUA, engine: 'context' } } }, relative: { at: 1, files: { 'a.tex': LUA } } } }));
    expect(store.get(ROOT)).toEqual({ 'a.tex': LUA });
    expect(store.get('relative')).toEqual({});
  });
});

describe('the project a window gets', () => {
  it('carries what is remembered for it, and nothing when there is nothing', async () => {
    const root = path.join(dir, 'project');
    await (await import('node:fs/promises')).mkdir(root);
    await writeFile(path.join(root, 'hidden.tex'), '\\documentclass{article}\n\\usepackage{answer}\n\\begin{document}\nThe answer is \\answer.\n\\end{document}\n');
    const without = await loadProject(root, { programs: () => false });
    expect(without.runEngines).toBeUndefined();
    store.set(without.root, 'hidden.tex', LUA);
    const info = await loadProject(root, { programs: () => false, runEngines: (r) => store.get(r) });
    expect(info.runEngines).toEqual({ 'hidden.tex': LUA });
    // the engine main finds is still the automatic one: the window decides whether the switch holds
    expect([info.engine, info.engineSource]).toEqual(['pdflatex', 'default']);
  });
});
