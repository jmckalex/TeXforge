/**
 * Main's part of Rename Label or Citation Key… (src/main/rename-bib.ts): bibliographies outside
 * the project are read for the preview, and one is written only from the name the document gives,
 * only at the places the file has the key, only with a valid new key, only if it has not changed,
 * and only when the user says yes; Undo puts the bytes back.
 */

import { mkdir, mkdtemp, readFile, realpath, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { bibKeySites } from '@texforge/editor/key-sites';
import { BibService, type BibContext } from '../src/main/assist/bib-service.ts';
import { renameBibliographies, renameInBibliography, undoRenameInBibliography, type RenameDone } from '../src/main/rename-bib.ts';
import type { RenameBib } from '../src/shared/rename-api.ts';

const MASTER = '@book{lewis1969,\r\n  title = {Convention, after lewis1969},\r\n  year = 1969\r\n}\r\n@incollection{part,\r\n  crossref = {lewis1969}\r\n}\r\n';

let dir = '';
let root = '';
let shared = '';
let bibs: BibService;
beforeEach(async () => {
  dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'texforge-rename-main-')));
  root = path.join(dir, 'paper');
  shared = path.join(dir, 'shared');
  await mkdir(root);
  await mkdir(shared);
  await writeFile(path.join(root, 'refs.bib'), '@book{local, year = 2000}\n');
  await writeFile(path.join(shared, 'master.bib'), MASTER);
  bibs = new BibService({ workerFile: null, notify: () => undefined });
});
afterEach(async () => {
  bibs.dispose();
  await rm(dir, { recursive: true, force: true });
});

const ctx = (o: Partial<BibContext> = {}): BibContext => ({ root, main: 'main.tex', outside: 'any', covers: () => false, ...o });

/** The outside bibliography as the window gets it. */
async function outside(name = path.join(shared, 'master.bib')): Promise<Extract<RenameBib, { status: 'outside' }>> {
  const [b] = await renameBibliographies(ctx(), bibs, [name]);
  if (b?.status !== 'outside') throw new Error(`not outside: ${JSON.stringify(b)}`);
  return b;
}

/** The places of `key` in a text (as the window finds them). */
const places = (text: string, key: string): Array<{ from: number; to: number }> => bibKeySites(text).filter((s) => s.key === key).map((s) => ({ from: s.from, to: s.to }));

describe('the bibliographies a document names', () => {
  it('says which are inside the project, reads those outside, and says why not for the rest', async () => {
    await symlink(path.join(shared, 'master.bib'), path.join(root, 'linked.bib'));
    const r = await renameBibliographies(ctx(), bibs, ['refs', path.join(shared, 'master.bib'), 'none', 'linked']);
    expect(r[0]).toEqual({ name: 'refs', status: 'inside', path: 'refs.bib' });
    expect(r[1]).toMatchObject({ status: 'outside', path: path.join(shared, 'master.bib'), text: MASTER.replace(/\r\n/g, '\n') });
    expect(r[2]).toMatchObject({ name: 'none', status: 'missing' });
    // the link leads to the same file outside: given once
    expect(r).toHaveLength(3);
  });

  it('reads nothing outside the project that the outside rule does not allow', async () => {
    const r = await renameBibliographies(ctx({ outside: [] }), bibs, [path.join(shared, 'master.bib')]);
    expect(r[0]).toMatchObject({ status: 'refused' });
    expect('text' in r[0]!).toBe(false);
  });
});

describe('renaming a key in a bibliography outside the project', () => {
  it('writes the new key at the key places only, keeping the line endings, after asking', async () => {
    const b = await outside();
    const asked: unknown[] = [];
    const kept: RenameDone[] = [];
    const reply = await renameInBibliography(
      ctx(),
      bibs,
      { name: b.name, path: b.path, stamp: b.stamp, from: 'lewis1969', to: 'lewis1969conv', places: places(b.text, 'lewis1969') },
      async (o) => {
        asked.push(o);
        return true;
      },
      (d) => kept.push(d),
    );
    expect(reply).toEqual({ ok: true, path: b.path, count: 2 });
    expect(asked).toEqual([{ path: b.path, count: 2, from: 'lewis1969', to: 'lewis1969conv' }]);
    // the title's words are not a key: left as they were
    expect(await readFile(b.path, 'utf8')).toBe(MASTER.replace('@book{lewis1969,', '@book{lewis1969conv,').replace('crossref = {lewis1969}', 'crossref = {lewis1969conv}'));
    // undo puts the bytes back
    expect(await undoRenameInBibliography(kept[0]!)).toEqual({ ok: true, path: b.path });
    expect(await readFile(b.path, 'utf8')).toBe(MASTER);
  });

  it('writes nothing when the user says no', async () => {
    const b = await outside();
    const reply = await renameInBibliography(ctx(), bibs, { name: b.name, path: b.path, stamp: b.stamp, from: 'lewis1969', to: 'x', places: places(b.text, 'lewis1969') }, async () => false, () => undefined);
    expect(reply).toMatchObject({ ok: false, reason: 'cancelled' });
    expect(await readFile(b.path, 'utf8')).toBe(MASTER);
  });

  it('refuses places that are not the key, a bad new key, a changed file, another file and a file inside the project', async () => {
    const b = await outside();
    const yes = async (): Promise<boolean> => true;
    const req = { name: b.name, path: b.path, stamp: b.stamp, from: 'lewis1969', to: 'new', places: places(b.text, 'lewis1969') };
    // the occurrence in the title
    const inTitle = b.text.indexOf('after lewis1969') + 'after '.length;
    expect(await renameInBibliography(ctx(), bibs, { ...req, places: [{ from: inTitle, to: inTitle + 9 }] }, yes, () => undefined)).toMatchObject({ ok: false, reason: 'changed' });
    expect(await renameInBibliography(ctx(), bibs, { ...req, to: 'a b' }, yes, () => undefined)).toMatchObject({ ok: false, reason: 'refused' });
    expect(await renameInBibliography(ctx(), bibs, { ...req, to: 'a}x' }, yes, () => undefined)).toMatchObject({ ok: false, reason: 'refused' });
    expect(await renameInBibliography(ctx(), bibs, { ...req, path: path.join(shared, 'other.bib') }, yes, () => undefined)).toMatchObject({ ok: false, reason: 'refused' });
    expect(await renameInBibliography(ctx(), bibs, { ...req, name: 'refs', path: path.join(root, 'refs.bib') }, yes, () => undefined)).toMatchObject({ ok: false, reason: 'refused' });
    expect(await renameInBibliography(ctx({ outside: [] }), bibs, req, yes, () => undefined)).toMatchObject({ ok: false, reason: 'refused' });
    expect(await renameInBibliography(ctx(), bibs, { ...req, places: [] }, yes, () => undefined)).toMatchObject({ ok: false, reason: 'refused' });
    // changed on disk since it was read
    const later = new Date(Date.now() + 5000);
    await utimes(b.path, later, later);
    expect(await renameInBibliography(ctx(), bibs, req, yes, () => undefined)).toMatchObject({ ok: false, reason: 'changed' });
    expect(await readFile(b.path, 'utf8')).toBe(MASTER);
  });

  it('does not undo over a later change', async () => {
    const b = await outside();
    const kept: RenameDone[] = [];
    await renameInBibliography(ctx(), bibs, { name: b.name, path: b.path, stamp: b.stamp, from: 'lewis1969', to: 'new', places: places(b.text, 'lewis1969') }, async () => true, (d) => kept.push(d));
    await writeFile(b.path, '@book{changed,}\n');
    const r = await undoRenameInBibliography(kept[0]!);
    expect(r.ok).toBe(false);
    expect(await readFile(b.path, 'utf8')).toBe('@book{changed,}\n');
    expect((await stat(b.path)).size).toBe(16);
  });
});
