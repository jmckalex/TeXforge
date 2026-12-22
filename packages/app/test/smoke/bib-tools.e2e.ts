/**
 * The bibliography for a submission (docs/11 §5f; renderer/bib-tools.ts) in the real application
 * against the real session, hidden, with prompt.ts's seams answering the save dialog, on a made-up
 * natbib project whose `\bibliography{refs,more}` is in an `\input` file:
 *
 * - Project → Extract Cited References… writes the cited entries (verbatim, with the crossref'd
 *   proceedings, the @string definitions they use and the @preamble) and leaves the document as
 *   it was; its notice's Use in \bibliography points the line at the new file, and the pages are
 *   the same;
 * - Project → Inline Bibliography from .bbl puts the session's .bbl in place of `\bibliography`;
 *   with every .bib file gone the document typesets to the same pages (exported PDFs compared
 *   pixel by pixel); Remove Inlined Bibliography gives the file back to the byte;
 * - a .bbl BibTeX could not remake (its .bib missing) is refused as out of date.
 *
 *   npm run e2e:bib-tools -w @texforge/app
 */

import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';

import * as mupdf from 'mupdf';
import type { Page } from 'playwright-core';
import type { EditorProbe } from '@texforge/editor';
import { App, sleep, waitUntil } from './harness.ts';

mupdf.setLog({ warning: () => {}, error: () => {} });

const MAIN = [
  '\\documentclass{article}',
  '\\usepackage{natbib}',
  '\\begin{document}',
  '\\section{Results}',
  'As \\citet{alpha2001} showed, and as others confirm \\citep{gamma1999,delta2005}, the matter is settled.',
  'See also \\citet{eps2005} and \\citet[p.~3]{beta2010}.',
  '',
  '\\bibliographystyle{plainnat}',
  '\\input{back}',
  '\\end{document}',
  '',
].join('\n');

const BACK = '% the references\n\\bibliography{refs,more}\n';

const REFS = `% Made-up references.
@string{acme = "Acme Press"}
@string{jt = {Journal of Tests}}
@string{unused = "Never Used"}

@preamble{ "\\providecommand{\\noopsort}[1]{}" }

@article{alpha2001,
  author  = {Ann Alpha},
  title   = {On {Alpha} Things},
  journal = jt,
  year    = 2001,
}

@book{gamma1999,
  author    = "Gil Gamma",
  title     = "Gamma and \\noopsort{x}Beyond",
  publisher = acme # " Ltd",
  year      = {1999}
}

@inproceedings(delta2005,
  author   = {Dee Delta},
  title    = {Delta (and more)},
  pages    = {1--10},
  crossref = {proc2005},
)

@inproceedings{eps2005, author = {Eve Epsilon}, title = {Eps}, pages = {11--20}, crossref = {proc2005}}

@proceedings{proc2005,
  editor    = {Pat Proc},
  title     = {Proceedings of Tests},
  publisher = acme,
  year      = 2005,
}

@misc{unused2010, author = {Nobody}, title = {Not cited}, year = 2010}
`;

const MORE = `@book{beta2010,
  author    = {Bea Beta},
  title     = {Beta},
  publisher = {Beta House},
  year      = 2010,
}

@article{unused2011, author = {No One}, title = {Also not cited}, journal = {None}, year = 2011}
`;

let tmp = '';
let userData = '';
let proj = '';
let a: App;
let before1: Buffer[] = [];

// ---------------------------------------------------------------- helpers

const compose = (body: string): ((...x: unknown[]) => unknown) => new Function('el', 'x', body) as (...x: unknown[]) => unknown;
const probe = <T>(p: Page, fn: (ed: EditorProbe, arg: never) => T, arg?: unknown): Promise<T> =>
  p.getByTestId('editor-text').evaluate(compose(`return (${fn.toString()})(el.texforgeEditor, x);`) as (el: Element, x: unknown) => T, arg) as Promise<T>;
const phase = (): Promise<string | null> => a.page.getByTestId('status-phase').getAttribute('data-phase');
const epoch = async (): Promise<number> => Number(await a.page.getByTestId('status-phase').getAttribute('data-epoch'));
const notice = (): Promise<string> => a.page.locator('[data-testid="notice"][data-id="bib-tools"]').innerText().catch(() => '');

/** Wait for the commands' notice to say `re`; the failure names what it said. */
async function noticeSays(re: RegExp, timeout = 30_000): Promise<void> {
  let last = '';
  try {
    await waitUntil(`the notice ${re}`, async () => re.test((last = await notice())), timeout);
  } catch {
    throw new Error(`the notice never said ${re}; it says: ${last || '(nothing)'}`);
  }
}

/** Wait for a run newer than epoch `e0` to settle. */
async function settledAfter(e0: number, what: string): Promise<void> {
  await waitUntil(`${what}: a new run`, async () => (await epoch()) > e0, 60_000);
  await waitUntil(`${what}: settled`, async () => (await phase()) === 'settled', 180_000);
}

/** File → Export PDF… to `name` in the scratch folder; the pages, rendered. */
async function exportPages(name: string): Promise<Buffer[]> {
  const pdf = path.join(tmp, name);
  await a.path('export', pdf);
  const from = await a.logLength();
  await a.clickMenu('export-pdf');
  await waitUntil(`${name} exported`, async () => (await a.log(from)).some((r) => r.dir === 'in' && r.type === 'export'), 180_000);
  const reply = (await a.log(from)).find((r) => r.dir === 'in' && r.type === 'export')!.m;
  assert.equal(reply.ok, true, `export of ${name}: ${JSON.stringify(reply.diagnostics)}`);
  const doc = mupdf.Document.openDocument(await readFile(pdf), 'application/pdf');
  const out: Buffer[] = [];
  for (let i = 0; i < doc.countPages(); i++) {
    const page = doc.loadPage(i);
    const pix = page.toPixmap(mupdf.Matrix.scale(2, 2), mupdf.ColorSpace.DeviceRGB, false);
    out.push(Buffer.from(pix.getPixels()));
    pix.destroy();
    page.destroy();
  }
  doc.destroy();
  return out;
}

function samePages(got: Buffer[], want: Buffer[], what: string): void {
  assert.equal(got.length, want.length, `${what}: the number of pages`);
  got.forEach((p, i) => assert.ok(p.equals(want[i]!), `${what}: page ${i + 1} is the same, pixel for pixel`));
}

const disk = (f: string): Promise<string> => readFile(path.join(proj, f), 'utf8');

async function saveAll(): Promise<void> {
  await a.clickMenu('save-all');
  await waitUntil('saved', async () => !(await probe(a.page, (ed) => ed.tabs().some((t) => ed.dirty(t)))), 10_000);
}

// ---------------------------------------------------------------- set-up

before(async () => {
  tmp = await realpath(await mkdtemp(path.join(os.tmpdir(), 'texforge-bibtools-')));
  userData = path.join(tmp, 'user-data');
  proj = path.join(tmp, 'paper');
  await mkdir(proj, { recursive: true });
  await writeFile(path.join(proj, 'main.tex'), MAIN);
  await writeFile(path.join(proj, 'back.tex'), BACK);
  await writeFile(path.join(proj, 'refs.bib'), REFS);
  await writeFile(path.join(proj, 'more.bib'), MORE);
  a = await App.launch({ userData, warmFormats: true, settings: { editor: { autosave: 'off', wrap: { mode: 'off', column: 80 } } } });
  await a.path('open-folder', proj);
  await a.clickMenu('open-folder');
  await waitUntil('main.tex in the editor', async () => (await probe(a.page, (ed) => ed.file()).catch(() => null)) === 'main.tex', 60_000);
  await waitUntil('first run settled', async () => (await phase()) === 'settled', 180_000);
  before1 = await exportPages('before.pdf');
  assert.ok(before1.length >= 1);
});

after(async () => {
  await a?.close().catch(() => undefined);
  if (tmp) await rm(tmp, { recursive: true, force: true });
});

// ---------------------------------------------------------------- the tests

test('the three commands are a section of the Project menu, before Project Settings…, with no keys', async () => {
  const items = await a.app.evaluate(({ Menu }) => {
    const project = Menu.getApplicationMenu()!.items.find((i) => i.label === 'Project')!;
    return project.submenu!.items.map((i) => ({ id: i.id, label: i.label, type: i.type, accelerator: (i.accelerator as string | undefined) ?? null, enabled: i.enabled }));
  });
  const at = items.findIndex((i) => i.id === 'cmd:bib.extract-cited');
  assert.ok(at > 0, 'Extract Cited References… in the Project menu');
  assert.deepEqual(
    items.slice(at - 1, at + 5).map((i) => i.type === 'separator' ? '—' : i.label),
    ['—', 'Extract Cited References…', 'Inline Bibliography from .bbl', 'Remove Inlined Bibliography', '—', 'Project Settings…'],
  );
  for (const i of items.slice(at, at + 3)) {
    assert.equal(i.accelerator, null, `${i.label}: no key`);
    assert.equal(i.enabled, true);
  }
});

test('Extract Cited References…: the cited entries as written, their crossref, @string and @preamble; the document untouched', async () => {
  const chosen = path.join(proj, 'main-cited.bib');
  // the save dialog's seam, recording what it was offered
  await a.app.evaluate((_e, to) => {
    const g = globalThis as unknown as { texforgePathSeam: (p: string, o: unknown) => unknown; __offered: unknown[] };
    const was = g.texforgePathSeam;
    g.__offered = [];
    g.texforgePathSeam = (purpose: string, options: unknown) => {
      if (purpose !== 'extract-bib') return was(purpose, options);
      g.__offered.push(options);
      return to;
    };
  }, chosen);
  const e0 = await epoch();
  await a.clickMenu('cmd:bib.extract-cited');
  await noticeSays(/Wrote main-cited\.bib/, 30_000);
  const offered = await a.app.evaluate(() => (globalThis as unknown as { __offered: Array<{ defaultPath: string }> }).__offered);
  assert.equal(offered.length, 1);
  assert.equal(offered[0]!.defaultPath, path.join(proj, 'main-cited.bib'), 'two .bib files: named after the job, in the main file’s folder');
  assert.match(await notice(), /6 entries, 2 @string definitions, the @preamble/);

  const got = await readFile(chosen, 'utf8');
  const slice = (src: string, from: string, to: string): string => src.slice(src.indexOf(from), src.indexOf(to, src.indexOf(from)) + to.length);
  const want = [
    '% The entries main.tex cites, taken from refs.bib, more.bib by TeXforge.',
    '@string{acme = "Acme Press"}',
    '@string{jt = {Journal of Tests}}',
    '@preamble{ "\\providecommand{\\noopsort}[1]{}" }',
    slice(REFS, '@article{alpha2001', '\n}'),
    slice(REFS, '@book{gamma1999', '\n}'),
    slice(REFS, '@inproceedings(delta2005', '\n)'),
    slice(REFS, '@inproceedings{eps2005', '}}'),
    slice(REFS, '@proceedings{proc2005', '\n}'),
    slice(MORE, '@book{beta2010', '\n}'),
  ].join('\n\n') + '\n';
  assert.equal(got, want);
  // nothing in the document changed, on disk or in the editor
  assert.equal(await disk('main.tex'), MAIN);
  assert.equal(await disk('back.tex'), BACK);
  assert.equal(await probe(a.page, (ed) => ed.dirty('main.tex')), false);
  await sleep(500);
  assert.equal(await epoch(), e0, 'no new run: the document is as it was');
});

test('Use in \\bibliography: the line names the new file alone; the pages are the same', async () => {
  const e0 = await epoch();
  await a.page.getByTestId('bib-extract-use').click();
  await noticeSays(/back\.tex, line 2: \\bibliography\{main-cited\}/, 10_000);
  await settledAfter(e0, 'after Use in \\bibliography');
  await saveAll();
  assert.equal(await disk('back.tex'), '% the references\n\\bibliography{main-cited}\n');
  samePages(await exportPages('repointed.pdf'), before1, 'with main-cited.bib');
});

test('Inline Bibliography from .bbl: in place of \\bibliography in the \\input file; with no .bib at all, the same pages; Remove gives the file back to the byte', async () => {
  const pointed = await readFile(path.join(proj, 'back.tex'));
  let e0 = await epoch();
  await a.clickMenu('cmd:bib.inline');
  await noticeSays(/Put main\.bbl into back\.tex in place of \\bibliography \(line 2/, 30_000);
  await settledAfter(e0, 'inlined');
  await saveAll();
  const inlined = await disk('back.tex');
  const lines = inlined.split('\n');
  assert.equal(lines[0], '% the references');
  assert.equal(lines[1], '%\\bibliography{main-cited} % TeXforge: inlined below');
  assert.equal(lines[2], '% >>> TeXforge: inlined bibliography, from main.bbl');
  assert.equal(lines[3], '% (Project → Remove Inlined Bibliography takes it out)');
  assert.match(inlined, /\\begin\{thebibliography\}\{6\}[\s\S]*\\bibitem\[Alpha\(2001\)\]\{alpha2001\}[\s\S]*\\end\{thebibliography\}\n% <<< TeXforge: end of inlined bibliography\n$/);
  assert.equal(await disk('main.tex'), MAIN, '\\bibliographystyle stays');

  // the document needs no .bib now: every one taken out of the project, the same pages
  const away = path.join(tmp, 'away');
  await mkdir(away);
  e0 = await epoch();
  for (const f of ['refs.bib', 'more.bib', 'main-cited.bib']) await rename(path.join(proj, f), path.join(away, f));
  await sleep(1500);
  await waitUntil('settled with the .bib files gone', async () => (await phase()) === 'settled', 180_000);
  samePages(await exportPages('inlined.pdf'), before1, 'inlined, with no .bib');
  for (const f of ['refs.bib', 'more.bib', 'main-cited.bib']) await rename(path.join(away, f), path.join(proj, f));

  // once in, not twice
  await a.clickMenu('cmd:bib.inline');
  await noticeSays(/inlined already/, 10_000);

  e0 = await epoch();
  await a.clickMenu('cmd:bib.remove-inlined');
  await noticeSays(/Took the inlined bibliography out of back\.tex; \\bibliography is back/, 10_000);
  await settledAfter(e0, 'removed');
  await saveAll();
  assert.ok((await readFile(path.join(proj, 'back.tex'))).equals(pointed), 'back.tex is byte for byte as before inlining');
});

test('a .bbl that is out of date (BibTeX cannot find the .bib) is refused, and nothing changes', async () => {
  const e0 = await epoch();
  await writeFile(path.join(proj, 'back.tex'), '% the references\n\\bibliography{nowhere}\n');
  await settledAfter(e0, 'with \\bibliography{nowhere}');
  await a.clickMenu('cmd:bib.inline');
  await noticeSays(/main\.bbl is out of date/, 30_000);
  await sleep(300);
  assert.equal(await disk('back.tex'), '% the references\n\\bibliography{nowhere}\n');
  assert.equal(await probe(a.page, (ed) => ed.tabs().some((t) => ed.dirty(t))), false, 'no buffer changed');
});
