/**
 * A project's `.bib` link to a `.bib` file outside it (the user setting `bib.treatLinkedAsProject`,
 * src/main/linked-bib.ts): main decides, from real paths at the moment it is asked, and only the
 * user's own settings can turn it on. Off, replace and Rename treat the file as outside, as before.
 * Made-up files in a scratch folder only.
 */

import { lstat, mkdir, mkdtemp, readFile, realpath, rm, stat, symlink, unlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { BibService, type BibContext } from '../src/main/assist/bib-service.ts';
import { projectLinks, readProjectFile, writeProjectFile } from '../src/main/files.ts';
import { linkedOutsideBib, linkedOutsideBibs } from '../src/main/linked-bib.ts';
import { setLinkPolicy } from '../src/main/paths.ts';
import { parseProjectToml } from '../src/main/project-settings.ts';
import { replaceInFile, undoReplace, type ReplaceDone } from '../src/main/project-tools/replace.ts';
import { renameBibliographies } from '../src/main/rename-bib.ts';
import { checkSetting } from '../src/main/settings-form.ts';
import { applyRendererPatch, defaultUserSettings, editsLinkedBibs, rendererView, sanitizeUserSettings } from '../src/main/settings.ts';

const SHARED = '@book{quill2019,\n  title = {Made Up},\n  year = 2019\n}\n';

let dir = '';
let root = '';
let away = '';
beforeEach(async () => {
  dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'texforge-linked-bib-')));
  root = path.join(dir, 'paper');
  away = path.join(dir, 'library');
  await mkdir(root);
  await mkdir(away);
  await writeFile(path.join(away, 'shared.bib'), SHARED);
  await writeFile(path.join(away, 'other.bib'), '@misc{other, year = 2001}\n');
  await writeFile(path.join(away, 'notes.txt'), 'not a bibliography\n');
  await writeFile(path.join(root, 'local.bib'), '@misc{local, year = 2000}\n');
  await symlink(path.join(away, 'shared.bib'), path.join(root, 'refs.bib'));
});
afterEach(async () => {
  setLinkPolicy('follow');
  await rm(dir, { recursive: true, force: true });
});

describe('which files count (linkedOutsideBib)', () => {
  it('a .bib link in the project to a regular .bib file outside it, by its real path', async () => {
    expect(await linkedOutsideBib(root, 'refs.bib')).toBe(path.join(away, 'shared.bib'));
  });

  it('not a project file, a link into the project, a link to another kind of file, or one not named .bib', async () => {
    await symlink(path.join(root, 'local.bib'), path.join(root, 'inner.bib'));
    await symlink(path.join(away, 'notes.txt'), path.join(root, 'notes.bib'));
    await symlink(path.join(away, 'shared.bib'), path.join(root, 'refs.txt'));
    expect(await linkedOutsideBib(root, 'local.bib')).toBeNull();
    expect(await linkedOutsideBib(root, 'inner.bib')).toBeNull();
    expect(await linkedOutsideBib(root, 'notes.bib')).toBeNull();
    expect(await linkedOutsideBib(root, 'refs.txt')).toBeNull();
    expect(await linkedOutsideBib(root, 'missing.bib')).toBeNull();
  });

  it('not a link to a folder, nor a .bib file reached through a linked folder', async () => {
    await mkdir(path.join(away, 'refs.bib'));
    await symlink(path.join(away, 'refs.bib'), path.join(root, 'folder.bib'));
    await symlink(away, path.join(root, 'lib'));
    expect(await linkedOutsideBib(root, 'folder.bib')).toBeNull();
    expect(await linkedOutsideBib(root, 'lib/shared.bib')).toBeNull();
  });

  it('a chain of links, inside or outside the project, to a .bib file outside', async () => {
    await symlink(path.join(root, 'refs.bib'), path.join(root, 'alias.bib'));
    await symlink(path.join(away, 'shared.bib'), path.join(away, 'hop.bib'));
    await symlink(path.join(away, 'hop.bib'), path.join(root, 'far.bib'));
    expect(await linkedOutsideBib(root, 'alias.bib')).toBe(path.join(away, 'shared.bib'));
    expect(await linkedOutsideBib(root, 'far.bib')).toBe(path.join(away, 'shared.bib'));
  });

  it('a dangling link, a loop, a path that climbs out, an absolute path: none', async () => {
    await symlink(path.join(away, 'gone.bib'), path.join(root, 'dangling.bib'));
    await symlink(path.join(root, 'loop2.bib'), path.join(root, 'loop1.bib'));
    await symlink(path.join(root, 'loop1.bib'), path.join(root, 'loop2.bib'));
    expect(await linkedOutsideBib(root, 'dangling.bib')).toBeNull();
    expect(await linkedOutsideBib(root, 'loop1.bib')).toBeNull();
    expect(await linkedOutsideBib(root, '../library/shared.bib')).toBeNull();
    expect(await linkedOutsideBib(root, path.join(away, 'shared.bib'))).toBeNull();
  });

  it('judged as the link is now: retargeted to another .bib outside, to a text file, into the project', async () => {
    const retarget = async (to: string): Promise<void> => {
      await unlink(path.join(root, 'refs.bib'));
      await symlink(to, path.join(root, 'refs.bib'));
    };
    await retarget(path.join(away, 'other.bib'));
    expect(await linkedOutsideBib(root, 'refs.bib')).toBe(path.join(away, 'other.bib'));
    await retarget(path.join(away, 'notes.txt'));
    expect(await linkedOutsideBib(root, 'refs.bib')).toBeNull();
    await retarget(path.join(root, 'local.bib'));
    expect(await linkedOutsideBib(root, 'refs.bib')).toBeNull();
  });

  it('nothing when links are confined (outsideFiles: ask)', async () => {
    setLinkPolicy('confine');
    expect(await linkedOutsideBib(root, 'refs.bib')).toBeNull();
  });

  it('the project’s list: real path → the link’s path, links to folders and other files left out', async () => {
    await symlink(away, path.join(root, 'lib'));
    await symlink(path.join(away, 'notes.txt'), path.join(root, 'notes.bib'));
    const m = await linkedOutsideBibs(root, await projectLinks(root));
    expect([...m]).toEqual([[path.join(away, 'shared.bib'), 'refs.bib']]);
  });
});

describe('replace in a closed file (Rename, Find in Project)', () => {
  const req = { path: 'refs.bib', options: { query: 'quill2019', regex: false, matchCase: true, wholeWord: false }, replace: 'quill2019made' };
  const linked = (rel: string): Promise<string | null> => linkedOutsideBib(root, rel);

  it('off: a link out of the project is refused, as before', async () => {
    const r = await replaceInFile(root, req, () => undefined);
    expect(r).toMatchObject({ ok: false, reason: 'outside' });
    expect(await readFile(path.join(away, 'shared.bib'), 'utf8')).toBe(SHARED);
  });

  it('on: the target is written, the link stays a link, Undo writes it back', async () => {
    let done: ReplaceDone | null = null;
    const r = await replaceInFile(root, req, (d) => (done = d), linked);
    expect(r).toMatchObject({ ok: true, count: 1, path: 'refs.bib' });
    expect(await readFile(path.join(away, 'shared.bib'), 'utf8')).toBe(SHARED.replace('quill2019', 'quill2019made'));
    expect((await lstat(path.join(root, 'refs.bib'))).isSymbolicLink()).toBe(true);
    const u = await undoReplace(root, done!, linked);
    expect(u).toMatchObject({ ok: true });
    expect(await readFile(path.join(away, 'shared.bib'), 'utf8')).toBe(SHARED);
    expect((await lstat(path.join(root, 'refs.bib'))).isSymbolicLink()).toBe(true);
  });

  it('on: a link to a file that is not a .bib file, or a .bib file through a linked folder, is still refused', async () => {
    await symlink(path.join(away, 'notes.txt'), path.join(root, 'notes.bib'));
    await symlink(away, path.join(root, 'lib'));
    expect(await replaceInFile(root, { ...req, path: 'notes.bib', options: { ...req.options, query: 'not' } }, () => undefined, linked)).toMatchObject({ ok: false, reason: 'outside' });
    expect(await replaceInFile(root, { ...req, path: 'lib/shared.bib' }, () => undefined, linked)).toMatchObject({ ok: false, reason: 'outside' });
    expect(await readFile(path.join(away, 'notes.txt'), 'utf8')).toBe('not a bibliography\n');
    expect(await readFile(path.join(away, 'shared.bib'), 'utf8')).toBe(SHARED);
  });

  it('on: Undo after the link was pointed at a text file is refused', async () => {
    let done: ReplaceDone | null = null;
    await replaceInFile(root, req, (d) => (done = d), linked);
    await unlink(path.join(root, 'refs.bib'));
    await symlink(path.join(away, 'notes.txt'), path.join(root, 'refs.bib'));
    expect(await undoReplace(root, done!, linked)).toMatchObject({ ok: false });
    expect(await readFile(path.join(away, 'notes.txt'), 'utf8')).toBe('not a bibliography\n');
  });
});

describe('saving from the editor (the link rule, either way)', () => {
  it('writes the target and keeps the link; a link pointed elsewhere since the file was read is a conflict', async () => {
    const r = await readProjectFile(root, 'refs.bib');
    const w = await writeProjectFile(root, 'refs.bib', r.text + '% one\n', r.format, r.stamp);
    expect(w.ok).toBe(true);
    expect(await readFile(path.join(away, 'shared.bib'), 'utf8')).toBe(SHARED + '% one\n');
    expect((await lstat(path.join(root, 'refs.bib'))).isSymbolicLink()).toBe(true);
    if (!w.ok) return;
    await unlink(path.join(root, 'refs.bib'));
    await symlink(path.join(away, 'other.bib'), path.join(root, 'refs.bib'));
    const again = await writeProjectFile(root, 'refs.bib', r.text + '% two\n', r.format, w.stamp);
    expect(again).toMatchObject({ ok: false, reason: 'conflict' });
    expect(await readFile(path.join(away, 'other.bib'), 'utf8')).toBe('@misc{other, year = 2001}\n');
    expect((await stat(path.join(root, 'refs.bib'))).isFile()).toBe(true);
    expect((await lstat(path.join(root, 'refs.bib'))).isSymbolicLink()).toBe(true);
  });
});

describe('Rename’s bibliographies', () => {
  let bibs: BibService;
  beforeEach(() => {
    bibs = new BibService({ workerFile: null, notify: () => undefined });
  });
  afterEach(() => bibs.dispose());
  const ctx = (): BibContext => ({ root, main: 'main.tex', outside: 'any', covers: () => false });
  const linked = async (): Promise<Map<string, string>> => linkedOutsideBibs(root, await projectLinks(root));

  it('off: the linked file is outside, read for the preview, as before', async () => {
    const [b] = await renameBibliographies(ctx(), bibs, ['refs']);
    expect(b).toMatchObject({ status: 'outside', path: path.join(away, 'shared.bib') });
  });

  it('on: it is inside, under the link’s path, by any name that reaches it; another file outside stays outside', async () => {
    const r = await renameBibliographies(ctx(), bibs, ['refs', path.join(away, 'other.bib')], linked);
    expect(r[0]).toEqual({ name: 'refs', status: 'inside', path: 'refs.bib' });
    expect(r[1]).toMatchObject({ status: 'outside', path: path.join(away, 'other.bib') });
    const [full] = await renameBibliographies(ctx(), bibs, [path.join(away, 'shared.bib')], linked);
    expect(full).toEqual({ name: path.join(away, 'shared.bib'), status: 'inside', path: 'refs.bib' });
  });
});

describe('the setting', () => {
  it('is off by default, read from the user’s settings file, and refused when not a boolean', () => {
    expect(editsLinkedBibs(defaultUserSettings())).toBe(false);
    expect(editsLinkedBibs(sanitizeUserSettings({ bib: { treatLinkedAsProject: true } }).settings)).toBe(true);
    expect(sanitizeUserSettings({ bib: { treatLinkedAsProject: 'yes' } }).problems).toEqual(['bib.treatLinkedAsProject']);
    expect(checkSetting('bib.treatLinkedAsProject', true)).toEqual({ ok: true, value: true });
  });

  it('a document window can neither set it nor see it', () => {
    const s = defaultUserSettings();
    expect(applyRendererPatch(s, { bib: { treatLinkedAsProject: true } } as never)).toEqual([]);
    expect(editsLinkedBibs(s)).toBe(false);
    const on = sanitizeUserSettings({ bib: { treatLinkedAsProject: true, hints: false } }).settings;
    expect(rendererView(on).bib).not.toHaveProperty('treatLinkedAsProject');
    expect(applyRendererPatch(on, { bib: { hints: true } })).toEqual([]);
    expect(editsLinkedBibs(on)).toBe(true);
  });

  it('a project’s .texforge.toml cannot set it', () => {
    for (const text of ['[bib]\ntreatLinkedAsProject = true\n', 'treatLinkedAsProject = true\n', '[build]\ntreatLinkedAsProject = true\n']) {
      const { settings, warnings } = parseProjectToml(text);
      expect(JSON.stringify(settings)).not.toMatch(/treatLinkedAsProject/);
      expect(warnings.length).toBeGreaterThan(0);
    }
  });
});
