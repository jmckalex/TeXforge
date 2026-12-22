/**
 * Package documentation, main's side (main/package-docs.ts, shared/docs-api.ts), without Electron:
 * the answer a window gets (no paths), the words for each missing case, and what main agrees to
 * read: regular files inside the doc folders by real path (a link out of them is refused), a PDF
 * with its page boxes, a README as text.
 */
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({}));

import { PackageDocs, texLiveRootSource, nodeHost } from '@texforge/texdist';
import { answerOf, documentation, insideFolders, readDocFile } from '../src/main/package-docs.ts';
import { ctanPage, missingWords } from '../src/shared/docs-api.ts';
import { DOC_PACKAGE, makeDocTree, MISSING_PACKAGE } from './smoke/fake-docs.ts';

let tmp = '';
let root = '';

beforeAll(async () => {
  tmp = await mkdtemp(path.join(os.tmpdir(), 'texforge-docs-unit-'));
  root = await makeDocTree(tmp);
  // outside the doc folders: a file, and a link to it from inside
  await writeFile(path.join(tmp, 'secret.txt'), 'not documentation');
  await symlink(path.join(tmp, 'secret.txt'), path.join(root, 'texmf-dist', 'doc', 'latex', DOC_PACKAGE, 'README.txt'));
  await mkdir(path.join(root, 'texmf-dist', 'tex'), { recursive: true });
  await writeFile(path.join(root, 'texmf-dist', 'tex', 'x.pdf'), '%PDF');
});
afterAll(async () => {
  if (tmp) await rm(tmp, { recursive: true, force: true });
});

describe('package documentation in main', () => {
  it('TEXFORGE_DOC_TREE names the root; the answer names files, never their paths', () => {
    const docs = documentation({ TEXFORGE_DOC_TREE: root });
    const a = answerOf(docs.lookup(DOC_PACKAGE));
    expect(a.status).toBe('found');
    if (a.status !== 'found') return;
    expect(a.files.map((f) => [f.index, f.name, f.kind])).toEqual([
      [0, `${DOC_PACKAGE}.pdf`, 'pdf'],
      [1, `${DOC_PACKAGE}-code.pdf`, 'pdf'],
      [2, 'README.md', 'text'],
      [3, 'README.txt', 'text'],
    ]);
    expect(JSON.stringify(a)).not.toContain(tmp);
  });

  it('reads a PDF with its pages and a README; refuses a link out of the doc folders and anything outside them', async () => {
    const docs = new PackageDocs(nodeHost({ allowRun: false }), texLiveRootSource(nodeHost({ allowRun: false }), root));
    const r = docs.lookup(DOC_PACKAGE);
    if (r.status !== 'found') throw new Error('not found');
    const folders = docs.docFolders();
    const pdf = await readDocFile(r.files[0]!, folders);
    expect(pdf.kind === 'pdf' && [pdf.pages.length, pdf.pages[0]!.box, pdf.pages[1]!.label]).toEqual([2, [0, 0, 595, 842], '2']);
    const readme = await readDocFile(r.files[2]!, folders);
    expect(readme.kind === 'text' && readme.text).toMatch(/Quantities and units/);
    // README.txt is a link to a file outside: refused, by real path
    expect(await readDocFile(r.files[3]!, folders)).toEqual({ kind: 'error', message: 'README.txt is not in the TeX installation’s documentation.' });
    expect(await insideFolders(path.join(root, 'texmf-dist', 'tex', 'x.pdf'), folders)).toBeNull();
    expect(await insideFolders(path.join(root, 'texmf-dist', 'doc', 'latex'), folders)).toBeNull();
    expect(await insideFolders(path.join(root, 'texmf-dist', 'doc', 'latex', DOC_PACKAGE, '..', '..', '..', 'tex', 'x.pdf'), folders)).toBeNull();
    // not a PDF the viewer knows
    await writeFile(path.join(root, 'texmf-dist', 'doc', 'latex', DOC_PACKAGE, 'broken.pdf'), 'not a pdf');
    const broken = await readDocFile({ ...r.files[0]!, path: path.join(root, 'texmf-dist', 'doc', 'latex', DOC_PACKAGE, 'broken.pdf'), name: 'broken.pdf' }, folders);
    expect(broken).toMatchObject({ kind: 'error', message: expect.stringMatching(/cannot read broken\.pdf/) });
  });

  it('the missing cases, in plain words, each with how to get the documentation', () => {
    const w = (reason: Parameters<typeof missingWords>[0]['reason'], distribution: Parameters<typeof missingWords>[0]['distribution'] = 'texlive') => missingWords({ name: 'amssymb', package: reason === 'not-known' || reason === 'builtin' ? null : 'amsfonts', reason, distribution });
    expect(w('builtin', 'builtin').message).toMatch(/its own TeX tree, which has none/);
    expect(w('builtin', 'builtin').detail).toMatch(/Install TeX Live/);
    expect(w('no-doc-install').detail).toMatch(/tlmgr option docfiles 1, then tlmgr install --reinstall amsfonts/);
    expect(w('files-missing').message).toBe('The documentation of ‘amsfonts’ is not on this computer.');
    expect(w('files-missing', 'miktex').detail).toMatch(/MiKTeX Console/);
    expect(w('none-in-package').message).toBe('‘amsfonts’ comes without documentation in TeX Live.');
    expect(w('not-known').message).toBe('No documentation found for ‘amssymb’.');
    const missing = answerOf(documentation({ TEXFORGE_DOC_TREE: root }).lookup(MISSING_PACKAGE));
    expect(missing).toMatchObject({ status: 'missing', reason: 'files-missing', message: `The documentation of ‘${MISSING_PACKAGE}’ is not on this computer.` });
    expect(ctanPage('SIunitx')).toBe('https://ctan.org/pkg/siunitx');
  });
});
