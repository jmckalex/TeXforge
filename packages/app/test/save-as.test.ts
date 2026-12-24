// File → Save As…, main's side (src/main/save-as.ts): only the panel's answer is written, atomically,
// in the tab's format; the tab's own file is left as it is; a file open in another tab, a folder, a
// broken link and the installation's own file are refused with nothing written.

import { lstat, mkdir, mkdtemp, readdir, readFile, readlink, realpath, rm, stat, symlink, writeFile, chmod } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { FileStamp, SaveAsRequest } from '../src/shared/api.ts';
import { saveAs, saveAsRequestOf, type SaveAsPanel } from '../src/main/save-as.ts';
import { setLinkPolicy } from '../src/main/paths.ts';

let tmp: string;
let root: string;

beforeEach(async () => {
  tmp = await realpath(await mkdtemp(path.join(os.tmpdir(), 'tf-save-as-')));
  root = path.join(tmp, 'project');
  await mkdir(path.join(root, 'chapters'), { recursive: true });
  await writeFile(path.join(root, 'paper.tex'), 'saved text\n');
  await writeFile(path.join(root, 'chapters', 'one.tex'), 'one\n');
});

afterEach(async () => {
  setLinkPolicy('follow');
  await rm(tmp, { recursive: true, force: true });
});

const UTF8 = { encoding: 'utf-8', bom: false, eol: '\n', mixedEol: false } as const;

function request(over: Partial<SaveAsRequest> = {}): SaveAsRequest {
  return { file: 'paper.tex', key: null, name: 'paper.tex', text: 'unsaved text\n', format: { ...UTF8 }, open: ['paper.tex'], ...over };
}

/** A host whose panel answers `answer`, recording what it was given and what was reported written. */
function host(answer: string | null) {
  const panels: SaveAsPanel[] = [];
  const own: Array<[string, FileStamp]> = [];
  return {
    panels,
    own,
    h: {
      root,
      pick: async (panel: SaveAsPanel) => {
        panels.push(panel);
        return answer;
      },
      ownWrite: (file: string, stamp: FileStamp) => void own.push([file, stamp]),
    },
  };
}

const leftovers = async (dir: string): Promise<string[]> => (await readdir(dir)).filter((f) => f.endsWith('.tf-save'));

describe('saveAsRequestOf', () => {
  it('takes a project file’s request, its names normalised', () => {
    expect(saveAsRequestOf({ file: './chapters/../paper.tex', key: null, name: 'paper.tex', text: 'x', format: UTF8, open: ['a/./b.tex', 3, null] })).toEqual({
      file: 'paper.tex',
      key: null,
      name: 'paper.tex',
      text: 'x',
      format: UTF8,
      open: ['a/b.tex'],
    });
  });

  it('takes a read-only tab’s (a key and no file), its name reduced to a file name', () => {
    const r = saveAsRequestOf({ file: null, key: '/texlive/tex/latex/base/article.cls', name: '../../evil/article.cls\u0007', text: 'x', format: null, open: [] });
    expect(r).toMatchObject({ file: null, key: '/texlive/tex/latex/base/article.cls', name: 'article.cls', format: null });
  });

  it('refuses what is not a request', () => {
    const good = { file: 'paper.tex', key: null, name: 'paper.tex', text: 'x', format: UTF8, open: [] };
    for (const bad of [
      null,
      'paper.tex',
      { ...good, file: null },
      { ...good, key: '/a/b.cls' },
      { ...good, file: null, key: 'relative.cls' },
      { ...good, text: 3 },
      { ...good, format: { encoding: 'ebcdic', bom: false, eol: '\n', mixedEol: false } },
      { ...good, open: 'paper.tex' },
      { ...good, name: undefined },
    ]) expect(saveAsRequestOf(bad), JSON.stringify(bad)).toBeNull();
  });
});

describe('saveAs', () => {
  it('starts the panel beside the file, with its name; asks before replacing', async () => {
    const t = host(null);
    await saveAs(t.h, request({ file: 'chapters/one.tex', name: 'one.tex', open: ['chapters/one.tex'] }));
    expect(t.panels).toEqual([{ title: 'Save As', buttonLabel: 'Save', defaultPath: path.join(root, 'chapters', 'one.tex'), properties: ['createDirectory', 'showOverwriteConfirmation'] }]);
  });

  it('a read-only tab’s panel starts in the project’s folder', async () => {
    const t = host(null);
    await saveAs(t.h, request({ file: null, key: path.join(tmp, 'tree', 'madeart.cls'), name: 'madeart.cls', open: [] }));
    expect(t.panels[0]!.defaultPath).toBe(path.join(root, 'madeart.cls'));
  });

  it('cancelled: nothing is written', async () => {
    const t = host(null);
    expect(await saveAs(t.h, request())).toEqual({ ok: false, reason: 'cancelled' });
    expect(await readdir(root)).toEqual(['chapters', 'paper.tex']);
    expect(t.own).toEqual([]);
  });

  it('a new file of the project: written in the tab’s format, the tab’s file left as it is, the watcher told', async () => {
    const t = host(path.join(root, 'paper-csl.tex'));
    const r = await saveAs(t.h, request({ text: 'a\nb\n', format: { encoding: 'utf-8', bom: false, eol: '\r\n', mixedEol: false } }));
    expect(r).toMatchObject({ ok: true, where: 'project', path: 'paper-csl.tex' });
    expect(await readFile(path.join(root, 'paper-csl.tex'), 'utf8')).toBe('a\r\nb\r\n');
    expect(await readFile(path.join(root, 'paper.tex'), 'utf8')).toBe('saved text\n');
    const st = await stat(path.join(root, 'paper-csl.tex'));
    expect(t.own).toEqual([['paper-csl.tex', { mtimeMs: st.mtimeMs, size: st.size }]]);
    expect(r.ok && r.where === 'project' && r.stamp).toEqual({ mtimeMs: st.mtimeMs, size: st.size });
    expect(await leftovers(root)).toEqual([]);
  });

  it('into a folder of the project: its path there', async () => {
    const t = host(path.join(root, 'chapters', 'copy.tex'));
    expect(await saveAs(t.h, request())).toMatchObject({ ok: true, where: 'project', path: 'chapters/copy.tex' });
    expect(await readFile(path.join(root, 'chapters', 'copy.tex'), 'utf8')).toBe('unsaved text\n');
  });

  it('outside the project: written, and its path given (the window does not follow it)', async () => {
    await mkdir(path.join(tmp, 'elsewhere'));
    const t = host(path.join(tmp, 'elsewhere', 'paper.tex'));
    expect(await saveAs(t.h, request())).toEqual({ ok: true, where: 'outside', path: path.join(tmp, 'elsewhere', 'paper.tex') });
    expect(await readFile(path.join(tmp, 'elsewhere', 'paper.tex'), 'utf8')).toBe('unsaved text\n');
    expect(await readFile(path.join(root, 'paper.tex'), 'utf8')).toBe('saved text\n');
    expect(t.own).toEqual([]);
  });

  it('the tab’s own file chosen: `same`, for the window to save it as Save does; nothing written here', async () => {
    const t = host(path.join(root, 'paper.tex'));
    expect(await saveAs(t.h, request())).toEqual({ ok: false, reason: 'same' });
    expect(await readFile(path.join(root, 'paper.tex'), 'utf8')).toBe('saved text\n');
  });

  it('a file open in another tab of the window is refused, and left as it is', async () => {
    const t = host(path.join(root, 'chapters', 'one.tex'));
    const r = await saveAs(t.h, request({ open: ['paper.tex', 'chapters/one.tex'] }));
    expect(r).toEqual({ ok: false, reason: 'open', message: 'chapters/one.tex is open in another tab: close it first, or choose another name.' });
    expect(await readFile(path.join(root, 'chapters', 'one.tex'), 'utf8')).toBe('one\n');
    expect(t.own).toEqual([]);
  });

  it('a file not open is replaced (the panel asked), keeping its permissions', async () => {
    await chmod(path.join(root, 'chapters', 'one.tex'), 0o640);
    const t = host(path.join(root, 'chapters', 'one.tex'));
    expect(await saveAs(t.h, request())).toMatchObject({ ok: true, where: 'project', path: 'chapters/one.tex' });
    expect(await readFile(path.join(root, 'chapters', 'one.tex'), 'utf8')).toBe('unsaved text\n');
    expect((await stat(path.join(root, 'chapters', 'one.tex'))).mode & 0o777).toBe(0o640);
  });

  it('a folder, a missing folder, a broken link and a relative path are refused', async () => {
    await symlink(path.join(tmp, 'nothing.tex'), path.join(root, 'broken.tex'));
    for (const [chosen, why] of [
      [path.join(root, 'chapters'), /^chapters is not a file\.$/],
      [path.join(root, 'nowhere', 'x.tex'), /is not there/],
      [path.join(root, 'broken.tex'), /a symbolic link to nothing/],
      ['relative.tex', /no absolute path/],
    ] as const) {
      const r = await saveAs(host(chosen).h, request());
      expect(r.ok, chosen).toBe(false);
      expect(!r.ok && 'message' in r ? r.message : '', chosen).toMatch(why);
    }
    expect(await readdir(root)).toEqual(['broken.tex', 'chapters', 'paper.tex']);
  });

  it('a link: the file it names is written and the link kept; not out of a project that keeps to its folder', async () => {
    await mkdir(path.join(tmp, 'shared'));
    await writeFile(path.join(tmp, 'shared', 'macros.tex'), 'old\n');
    await symlink(path.join(tmp, 'shared', 'macros.tex'), path.join(root, 'macros.tex'));
    setLinkPolicy('confine');
    const confined = await saveAs(host(path.join(root, 'macros.tex')).h, request());
    expect(confined).toEqual({ ok: false, reason: 'refused', message: 'macros.tex is a symbolic link that leads outside the project.' });
    expect(await readFile(path.join(tmp, 'shared', 'macros.tex'), 'utf8')).toBe('old\n');
    setLinkPolicy('follow');
    expect(await saveAs(host(path.join(root, 'macros.tex')).h, request())).toMatchObject({ ok: true, where: 'project', path: 'macros.tex' });
    expect(await readFile(path.join(tmp, 'shared', 'macros.tex'), 'utf8')).toBe('unsaved text\n');
    expect((await lstat(path.join(root, 'macros.tex'))).isSymbolicLink()).toBe(true);
    expect(await readlink(path.join(root, 'macros.tex'))).toBe(path.join(tmp, 'shared', 'macros.tex'));
  });

  it('a read-only tab: a copy anywhere but over the installation’s own file', async () => {
    await mkdir(path.join(tmp, 'tree'));
    const key = path.join(tmp, 'tree', 'madeart.cls');
    await writeFile(key, 'caf\xe9\n', 'latin1');
    const ro = request({ file: null, key, name: 'madeart.cls', text: 'café\n', format: { encoding: 'latin1', bom: false, eol: '\n', mixedEol: false }, open: ['paper.tex'] });
    const itself = await saveAs(host(key).h, ro);
    expect(itself).toMatchObject({ ok: false, reason: 'refused' });
    expect(!itself.ok && 'message' in itself && itself.message).toMatch(/TeX installation’s own madeart\.cls/);
    expect(await saveAs(host(path.join(root, 'madeart.cls')).h, ro)).toMatchObject({ ok: true, where: 'project', path: 'madeart.cls' });
    expect(await readFile(path.join(root, 'madeart.cls'))).toEqual(Buffer.from('caf\xe9\n', 'latin1'));
  });

  it('text the format cannot hold: nothing written', async () => {
    const t = host(path.join(root, 'latin.tex'));
    const r = await saveAs(t.h, request({ text: 'snow ☃\n', format: { encoding: 'latin1', bom: false, eol: '\n', mixedEol: false } }));
    expect(r).toMatchObject({ ok: false, reason: 'unencodable' });
    expect(await readdir(root)).toEqual(['chapters', 'paper.tex']);
  });

  it('a tab’s file outside the project is refused before any panel', async () => {
    const t = host(path.join(root, 'x.tex'));
    expect(await saveAs(t.h, request({ file: '../outside.tex' }))).toMatchObject({ ok: false, reason: 'refused' });
    expect(t.panels).toEqual([]);
  });
});
