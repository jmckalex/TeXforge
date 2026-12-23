// The file list's Rename, Move to Trash and New Folder in main (src/main/file-ops.ts), the names
// they take (src/shared/file-names.ts), .texforge.toml following a rename (moveProjectPaths in
// src/main/project-settings.ts), the context menu's items (src/main/file-menu.ts) and the
// watcher taking the app's own moves as its own (src/main/watch.ts).

import { lstat, mkdir, mkdtemp, readdir, readFile, realpath, rename, rm, stat, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ Menu: { buildFromTemplate: () => ({ popup: () => undefined }) } }));

import { checkName, isUnder, movedPath, stemLength, untitledFolder } from '../src/shared/file-names.ts';
import { FileOpRefused, folderTrash, followRenameInProjectFile, makeFolder, projectEntry, projectFolder, renameEntry, shownEntry, trashEntry } from '../src/main/file-ops.ts';
import { moveProjectPaths, parseProjectToml } from '../src/main/project-settings.ts';
import { TomlEditRefused } from '../src/main/toml-edit.ts';
import { fileMenuItems, fileTarget } from '../src/main/file-menu.ts';
import { listProject } from '../src/main/files.ts';
import { PathRefused, setLinkPolicy } from '../src/main/paths.ts';
import { ProjectWatcher, type ProjectChanges } from '../src/main/watch.ts';

let tmp: string;
let root: string;
let outside: string;

beforeEach(async () => {
  tmp = await realpath(await mkdtemp(path.join(os.tmpdir(), 'tf-file-ops-')));
  root = path.join(tmp, 'project');
  outside = path.join(tmp, 'elsewhere');
  await mkdir(path.join(root, 'chapters'), { recursive: true });
  await mkdir(outside);
  await writeFile(path.join(root, 'main.tex'), 'main');
  await writeFile(path.join(root, 'chapters', 'one.tex'), 'one');
  await writeFile(path.join(outside, 'shared.tex'), 'shared');
});

afterEach(async () => {
  setLinkPolicy('follow');
  await rm(tmp, { recursive: true, force: true });
});

describe('checkName', () => {
  it('takes an ordinary name, without the space around it', () => {
    expect(checkName('  thesis.tex ')).toEqual({ ok: true, name: 'thesis.tex' });
    expect(checkName('Résumé (draft).tex')).toEqual({ ok: true, name: 'Résumé (draft).tex' });
    expect(checkName('.latexmkrc')).toEqual({ ok: true, name: '.latexmkrc' });
  });

  it('refuses what is not a name', () => {
    for (const bad of ['', '   ', '.', '..', 'a/b', 'a\\b', 'tab\there', 'nul\u0000', 'x'.repeat(256), 'é'.repeat(128), 'main.tex.tf-save']) {
      expect(checkName(bad).ok, JSON.stringify(bad)).toBe(false);
    }
    expect(checkName('x'.repeat(255)).ok).toBe(true);
  });

  it('a colon on a Mac; Windows’ own rules on Windows', () => {
    expect(checkName('a:b.tex', { platform: 'darwin' }).ok).toBe(false);
    expect(checkName('a:b.tex', { platform: 'linux' }).ok).toBe(true);
    for (const bad of ['con', 'aux.tex', 'a?.tex', 'end.', 'a<b']) expect(checkName(bad, { platform: 'win32' }).ok, bad).toBe(false);
    expect(checkName('aux.tex', { platform: 'darwin' }).ok).toBe(true);
  });

  it('a folder whose name begins with a dot would be hidden: refused for folders only', () => {
    expect(checkName('.hidden', { folder: true })).toMatchObject({ ok: false });
    expect(checkName('.hidden')).toMatchObject({ ok: true });
  });

  it('says why', () => {
    const r = checkName('a/b');
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.message).toMatch(/“\/”/);
  });
});

describe('paths under a renamed entry', () => {
  it('movedPath and isUnder', () => {
    expect(movedPath('ch/one.tex', 'ch', 'chapters')).toBe('chapters/one.tex');
    expect(movedPath('ch', 'ch', 'chapters')).toBe('chapters');
    expect(movedPath('chx/one.tex', 'ch', 'chapters')).toBeNull();
    expect(isUnder('a/b/c', 'a/b')).toBe(true);
    expect(isUnder('a/bc', 'a/b')).toBe(false);
  });

  it('names offered: untitled folders, the stem selected', () => {
    expect([1, 2, 3].map(untitledFolder)).toEqual(['untitled folder', 'untitled folder 2', 'untitled folder 3']);
    expect(stemLength('thesis.tex', false)).toBe(6);
    expect(stemLength('archive.tar.gz', false)).toBe(11);
    expect(stemLength('.latexmkrc', false)).toBe(10);
    expect(stemLength('v1.2', true)).toBe(4);
  });
});

describe('the path check of file operations', () => {
  it('an entry of the project: its folder resolved, itself not followed', async () => {
    await symlink(path.join(outside, 'shared.tex'), path.join(root, 'shared.tex'));
    const e = await projectEntry(root, 'chapters/./one.tex');
    expect(e).toEqual({ rel: 'chapters/one.tex', dir: path.join(root, 'chapters'), abs: path.join(root, 'chapters', 'one.tex'), folder: false });
    // a link is an entry of its own (renamed and trashed as the link)
    expect((await projectEntry(root, 'shared.tex')).abs).toBe(path.join(root, 'shared.tex'));
    expect((await projectEntry(root, 'chapters')).folder).toBe(true);
  });

  it('refuses paths that leave the project, the project itself, and what is not there', async () => {
    for (const bad of ['../elsewhere/shared.tex', 'chapters/../../elsewhere', '/etc/hosts', '', '.', 'a\\b']) {
      await expect(projectEntry(root, bad), bad).rejects.toBeInstanceOf(PathRefused);
    }
    await expect(projectEntry(root, 'missing.tex')).rejects.toMatchObject({ reason: 'missing' });
    await expect(projectEntry(root, 42)).rejects.toBeInstanceOf(PathRefused);
  });

  it('refuses entries in a linked folder outside the project, whatever the link policy', async () => {
    await symlink(outside, path.join(root, 'linked'));
    for (const policy of ['follow', 'confine'] as const) {
      setLinkPolicy(policy);
      await expect(projectEntry(root, 'linked/shared.tex')).rejects.toMatchObject({ reason: 'symlink' });
      await expect(projectFolder(root, 'linked')).rejects.toMatchObject({ reason: 'symlink' });
      await expect(renameEntry(root, 'linked/shared.tex', 'other.tex')).rejects.toBeInstanceOf(PathRefused);
      await expect(makeFolder(root, 'linked')).rejects.toBeInstanceOf(PathRefused);
    }
    expect(await readdir(outside)).toEqual(['shared.tex']);
    // the link itself is the project's: it can be renamed
    await renameEntry(root, 'linked', 'shared-folder');
    expect((await lstat(path.join(root, 'shared-folder'))).isSymbolicLink()).toBe(true);
    expect(await readdir(outside)).toEqual(['shared.tex']);
  });

  it('a folder for New Folder or New File… is the project’s own and a folder', async () => {
    expect(await projectFolder(root, '')).toBe(root);
    expect(await projectFolder(root, 'chapters')).toBe(path.join(root, 'chapters'));
    await expect(projectFolder(root, 'main.tex')).rejects.toMatchObject({ reason: 'invalid' });
    await expect(projectFolder(root, '..')).rejects.toBeInstanceOf(PathRefused);
  });
});

describe('renameEntry', () => {
  it('renames a file in its folder and gives its new path', async () => {
    const seen: string[] = [];
    const r = await renameEntry(root, 'chapters/one.tex', ' first.tex ', { before: (from, to) => seen.push(`${from}>${to}`) });
    expect(r.to).toBe('chapters/first.tex');
    expect(seen).toEqual(['chapters/one.tex>chapters/first.tex']);
    expect(await readFile(path.join(root, 'chapters', 'first.tex'), 'utf8')).toBe('one');
    await expect(stat(path.join(root, 'chapters', 'one.tex'))).rejects.toThrow();
  });

  it('renames a folder with what is in it', async () => {
    expect((await renameEntry(root, 'chapters', 'parts')).to).toBe('parts');
    expect(await readFile(path.join(root, 'parts', 'one.tex'), 'utf8')).toBe('one');
  });

  it('refuses a name that is taken, or not valid, and changes nothing', async () => {
    await writeFile(path.join(root, 'chapters', 'two.tex'), 'two');
    await expect(renameEntry(root, 'chapters/one.tex', 'two.tex')).rejects.toThrow(/“two\.tex” is already taken/);
    await expect(renameEntry(root, 'main.tex', 'chapters')).rejects.toBeInstanceOf(FileOpRefused);
    await expect(renameEntry(root, 'main.tex', '../main.tex')).rejects.toBeInstanceOf(FileOpRefused);
    await expect(renameEntry(root, 'chapters', '.chapters')).rejects.toBeInstanceOf(FileOpRefused);
    expect(await readFile(path.join(root, 'chapters', 'two.tex'), 'utf8')).toBe('two');
    expect(await readFile(path.join(root, 'chapters', 'one.tex'), 'utf8')).toBe('one');
    expect(await readFile(path.join(root, 'main.tex'), 'utf8')).toBe('main');
  });

  it('the same name is no change; a change of case alone is allowed', async () => {
    expect((await renameEntry(root, 'main.tex', 'main.tex')).to).toBe('main.tex');
    expect((await renameEntry(root, 'main.tex', 'Main.tex')).to).toBe('Main.tex');
    expect(await readdir(root)).toContain('Main.tex');
    expect(await readdir(root)).not.toContain('main.tex');
  });
});

describe('.texforge.toml follows a rename', () => {
  const FILE = [
    '# shared by everyone on the paper',
    '[project]',
    'main = "main.tex"   # the paper',
    'engine = "pdflatex"',
    '',
    '[engines]',
    '"main.tex" = "lualatex"  # its own',
    '"talks/slides.tex" = "latex"',
    '"other.tex" = "xelatex"',
    '',
  ].join('\n');

  it('main and the document’s [engines] key name the new path, each where it stands, comments kept', () => {
    const out = moveProjectPaths(FILE, 'main.tex', 'thesis.tex')!;
    expect(out).toBe(FILE.replace('main = "main.tex"', 'main = "thesis.tex"').replace('"main.tex" = "lualatex"', '"thesis.tex" = "lualatex"'));
    expect(parseProjectToml(out).settings).toMatchObject({ main: 'thesis.tex', engine: 'pdflatex', engines: { 'thesis.tex': 'lualatex', 'talks/slides.tex': 'latex', 'other.tex': 'xelatex' } });
  });

  it('a folder renamed: main and the keys of the documents inside it follow; names that only start alike stay', () => {
    const inside = FILE.replace('main = "main.tex"', 'main = "./talks//slides.tex"');
    const out = moveProjectPaths(inside, 'talks', 'old talks')!;
    expect(out).toBe(inside.replace('main = "./talks//slides.tex"', 'main = "old talks/slides.tex"').replace('"talks/slides.tex" = "latex"', '"old talks/slides.tex" = "latex"'));
    expect(moveProjectPaths(inside, 'tal', 'x')).toBeNull();
    expect(moveProjectPaths(FILE, 'notes.tex', 'n.tex')).toBeNull();
    // only an [engines] key names it: main stays
    expect(moveProjectPaths(FILE, 'other.tex', 'o.tex')).toBe(FILE.replace('"other.tex"', '"o.tex"'));
  });

  it('names compared as the disk compares them; a path out of the project is not one of its files', () => {
    expect(moveProjectPaths('[project]\nmain = "Main.TEX"\n', 'main.tex', 'paper.tex')).toBe('[project]\nmain = "paper.tex"\n');
    expect(moveProjectPaths('[project]\nmain = "../main.tex"\n', 'main.tex', 'paper.tex')).toBeNull();
    expect(moveProjectPaths('[project]\r\nmain = "main.tex" # crlf\r\n', 'main.tex', 'paper.tex')).toBe('[project]\r\nmain = "paper.tex" # crlf\r\n');
    expect(moveProjectPaths('', 'main.tex', 'paper.tex')).toBeNull();
  });

  it('a form the editor does not change, or a file that is not TOML but names it: refused, nothing to write', () => {
    expect(() => moveProjectPaths('project.main = "main.tex"\n', 'main.tex', 'paper.tex')).toThrow(TomlEditRefused);
    expect(() => moveProjectPaths('project = { main = "main.tex" }\n', 'main.tex', 'paper.tex')).toThrow(/change it by hand/);
    // main is fine, but the [engines] table is inline: all or nothing
    expect(() => moveProjectPaths('[project]\nmain = "main.tex"\n\n[x]\n', 'main.tex', 'paper.tex')).not.toThrow();
    expect(() => moveProjectPaths('engines = { "main.tex" = "lualatex" }\n[project]\nmain = "main.tex"\n', 'main.tex', 'paper.tex')).toThrow(TomlEditRefused);
    expect(() => moveProjectPaths('[project\nmain = "main.tex"\n', 'main.tex', 'paper.tex')).toThrow(/not valid TOML/);
    expect(moveProjectPaths('[project\nmain = "other.tex"\n', 'main.tex', 'paper.tex')).toBeNull();
  });

  it('in the project folder: written atomically with its new stamp, or left byte for byte as it was', async () => {
    const toml = path.join(root, '.texforge.toml');
    expect(await followRenameInProjectFile(root, 'main.tex', 'paper.tex')).toBeNull();
    await writeFile(toml, FILE);
    await renameEntry(root, 'main.tex', 'paper.tex');
    const stamp = await followRenameInProjectFile(root, 'main.tex', 'paper.tex');
    const st = await stat(toml);
    expect(stamp).toEqual({ mtimeMs: st.mtimeMs, size: st.size });
    expect(await readFile(toml, 'utf8')).toBe(FILE.replace('main = "main.tex"', 'main = "paper.tex"').replace('"main.tex" = "lualatex"', '"paper.tex" = "lualatex"'));
    expect(await followRenameInProjectFile(root, 'chapters', 'parts')).toBeNull();
    const refused = 'project.main = "paper.tex"   # by hand\n';
    await writeFile(toml, refused);
    await expect(followRenameInProjectFile(root, 'paper.tex', 'final.tex')).rejects.toBeInstanceOf(TomlEditRefused);
    expect(await readFile(toml, 'utf8')).toBe(refused);
    expect((await readdir(root)).filter((n) => n.endsWith('.tf-save'))).toEqual([]);
  });
});

describe('trashEntry and makeFolder', () => {
  it('moves the entry with the Trash given (a folder in the tests), nothing else', async () => {
    const trash = path.join(tmp, 'Trash');
    const e = await trashEntry(root, 'chapters', folderTrash(trash));
    expect(e.rel).toBe('chapters');
    await expect(stat(path.join(root, 'chapters'))).rejects.toThrow();
    const [moved] = await readdir(trash);
    expect(moved).toMatch(/-chapters$/);
    expect(await readFile(path.join(trash, moved!, 'one.tex'), 'utf8')).toBe('one');
    expect(await readdir(root)).toEqual(['main.tex']);
  });

  it('a link goes to the Trash as the link; where it leads stays', async () => {
    await symlink(path.join(outside, 'shared.tex'), path.join(root, 'shared.tex'));
    await trashEntry(root, 'shared.tex', folderTrash(path.join(tmp, 'Trash')));
    expect(await readFile(path.join(outside, 'shared.tex'), 'utf8')).toBe('shared');
  });

  it('makes untitled folders, each a new name', async () => {
    expect(await makeFolder(root, '')).toBe('untitled folder');
    expect(await makeFolder(root, '')).toBe('untitled folder 2');
    expect(await makeFolder(root, 'chapters')).toBe('chapters/untitled folder');
    expect((await stat(path.join(root, 'chapters', 'untitled folder'))).isDirectory()).toBe(true);
  });

  it('the listing gives every folder, empty ones too', async () => {
    await mkdir(path.join(root, 'empty', 'deeper'), { recursive: true });
    await mkdir(path.join(root, '.git'));
    const l = await listProject(root);
    expect(l.folders.sort()).toEqual(['chapters', 'empty', 'empty/deeper']);
    expect(l.files.map((f) => f.path).sort()).toEqual(['chapters/one.tex', 'main.tex']);
  });
});

describe('the context menu', () => {
  const labels = (items: ReturnType<typeof fileMenuItems>): string[] => items.map((i) => (i === null ? '-' : `${i.label}${i.enabled ? '' : ' (off)'}`));

  it('a file: Open (if the editor opens it) and Reveal in Finder, Rename, Move to Trash', () => {
    expect(labels(fileMenuItems({ path: 'a.tex', folder: false, editable: true }, 'darwin'))).toEqual(['Open', 'Reveal in Finder', '-', 'Rename', 'Move to Trash']);
    // one the editor does not open can still be shown
    expect(labels(fileMenuItems({ path: 'fig.png', folder: false, editable: false }, 'darwin'))).toEqual(['Open (off)', 'Reveal in Finder', '-', 'Rename', 'Move to Trash']);
    expect(fileMenuItems({ path: 'a.tex', folder: false, editable: true }, 'darwin')[4]).toMatchObject({ label: 'Move to Trash', accelerator: 'Command+Backspace' });
  });

  it('a folder and the list: New File… and New Folder, then Reveal in Finder in a group of its own', () => {
    expect(labels(fileMenuItems({ path: 'ch', folder: true, editable: false }, 'darwin'))).toEqual(['New File…', 'New Folder', '-', 'Reveal in Finder', '-', 'Rename', 'Move to Trash']);
    expect(labels(fileMenuItems({ path: '', folder: true, editable: false }, 'darwin'))).toEqual(['New File…', 'New Folder', '-', 'Reveal in Finder']);
  });

  it('the item is named as the system names its file manager', () => {
    const reveal = (platform: string): string | undefined => fileMenuItems({ path: 'a.tex', folder: false, editable: true }, platform).find((i) => i?.action === 'reveal')?.label;
    expect([reveal('darwin'), reveal('win32'), reveal('linux')]).toEqual(['Reveal in Finder', 'Show in Explorer', 'Show in Folder']);
  });

  it('what the window sends is checked for its shape', () => {
    expect(fileTarget(null)).toBeNull();
    expect(fileTarget({ path: 3 })).toBeNull();
    expect(fileTarget({ path: '', folder: false })).toEqual({ path: '', folder: true, editable: false });
    expect(fileTarget({ path: 'a.tex', folder: 'yes', editable: true })).toEqual({ path: 'a.tex', folder: false, editable: true });
  });
});

describe('where Reveal in Finder points', () => {
  it('a file, a folder, and the folder opened itself', async () => {
    expect(await shownEntry(root, 'main.tex')).toBe(path.join(root, 'main.tex'));
    expect(await shownEntry(root, 'chapters')).toBe(path.join(root, 'chapters'));
    expect(await shownEntry(root, 'chapters/one.tex')).toBe(path.join(root, 'chapters', 'one.tex'));
    expect(await shownEntry(root, '')).toBe(root);
  });

  it('a link is shown itself, not what it points to; in a linked folder that the list enters, the file in it', async () => {
    await symlink(path.join(outside, 'shared.tex'), path.join(root, 'shared.tex'));
    await symlink(outside, path.join(root, 'linked'));
    expect(await shownEntry(root, 'shared.tex')).toBe(path.join(root, 'shared.tex'));
    expect(await shownEntry(root, 'linked')).toBe(path.join(root, 'linked'));
    expect((await listProject(root)).files.map((f) => f.path)).toContain('linked/shared.tex');
    expect(await shownEntry(root, 'linked/shared.tex')).toBe(path.join(outside, 'shared.tex'));
    // where links must stay inside the project, the list does not enter it, and nothing in it is shown
    setLinkPolicy('confine');
    await expect(shownEntry(root, 'linked/shared.tex')).rejects.toMatchObject({ reason: 'symlink' });
  });

  it('refused: a path that is none of the project’s, and an entry that is gone', async () => {
    for (const rel of ['../elsewhere/shared.tex', 'chapters/../../elsewhere', path.join(outside, 'shared.tex'), 'a\\b', 7, null]) {
      await expect(shownEntry(root, rel), String(rel)).rejects.toBeInstanceOf(PathRefused);
    }
    for (const rel of ['gone.tex', 'gone/one.tex', 'main.tex/one.tex']) {
      await expect(shownEntry(root, rel), rel).rejects.toMatchObject({ reason: 'missing' });
    }
  });
});

describe('the watcher and the app’s own moves', () => {
  const until = async (cond: () => boolean, ms = 3000): Promise<void> => {
    const end = Date.now() + ms;
    while (!cond()) {
      if (Date.now() > end) throw new Error('timed out');
      await new Promise((r) => setTimeout(r, 20));
    }
  };

  it('a rename and a move to the Trash made by the app are reported as a listing, not as paths', async () => {
    const reports: ProjectChanges[] = [];
    const w = new ProjectWatcher(root, (c) => reports.push(c), { settleMs: 60 });
    w.start();
    try {
      // events of the files just made may come late (FSEvents): not this test's
      await new Promise((r) => setTimeout(r, 300));
      reports.length = 0;
      w.ownMove('chapters/one.tex', 'chapters/first.tex');
      await rename(path.join(root, 'chapters', 'one.tex'), path.join(root, 'chapters', 'first.tex'));
      w.ownMove('main.tex', null);
      await rename(path.join(root, 'main.tex'), path.join(tmp, 'main.tex'));
      // another program's change meanwhile is still reported
      await writeFile(path.join(root, 'other.tex'), 'other');
      await until(() => reports.some((r) => r.paths.includes('other.tex')));
      await new Promise((r) => setTimeout(r, 150));
      const paths = reports.flatMap((r) => r.paths);
      expect(paths).not.toContain('chapters/one.tex');
      expect(paths).not.toContain('chapters/first.tex');
      expect(paths).not.toContain('main.tex');
      expect(reports.some((r) => r.listing)).toBe(true);
    } finally {
      w.stop();
    }
  });
});
