// Saved typesetting (persist/, docs/06 §7): a session saved at rest and on close is read back at
// the next open of the same document, its pages live at once, and what it then shows and does is
// what a fresh run shows: the pages byte for byte, their Sync, the diagnostics and destinations.
// What changed while the document was closed (an \input file, the .bib, a style file in the
// project, the day) is typeset again from the latest checkpoint before it; another engine or other
// build settings are another key, and a damaged cache is not used. Made-up documents; skipped
// without a TeX Live (latexmk on the PATH), as the other session tests with BibTeX are.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { EngineName, OpenProject, PdfObject } from '@texforge/protocol';
import { afterAll, describe, expect, it } from 'vitest';
import { assemblePage } from '../../../preview/src/assemble/assemble.ts';
import type { PdfObjectsOutput } from '../../src/objects/index.ts';
import type { SavedTypesettingOptions } from '../../src/persist/saved-session.ts';
import { TypesetCache } from '../../src/persist/cache.ts';
import { NOW, openSession, which } from './session-driver.ts';
import type { Opened } from './session-driver.ts';

const scratch = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tf-saved-')));
process.env.TEXFORGE_DATA_DIR ??= path.join(scratch, 'data');
afterAll(() => fs.rmSync(scratch, { recursive: true, force: true }));
const latexmk = which('latexmk');
const DAY = 86400;

const CHAPTER = (n: number) => `\\section{Chapter ${n}}\\label{ch${n}}
${Array.from({ length: 6 }, (_, k) => `Paragraph ${k} of chapter ${n}, which goes on for a while so that the lines break and the page fills; see Section~\\ref{ch${(n % 3) + 1}} on page~\\pageref{ch${(n % 3) + 1}}, and \\citet{fermat1637}.`).join('\n\n')}
`;

const MAIN = `\\documentclass{article}
\\usepackage{natbib}
\\usepackage{notes}
\\usepackage{hyperref}
\\begin{document}
\\title{A made-up paper}\\author{Nobody}\\maketitle
\\tableofcontents
\\input{one}
\\newpage
\\input{two}
\\newpage
\\InputIfFileExists{late}{}{Nothing late yet.}
\\input{three}
\\bibliographystyle{plainnat}
\\bibliography{refs}
\\end{document}
`;

const bib = (title: string) => `@article{fermat1637,
  author  = {Pierre de Fermat},
  title   = {${title}},
  journal = {Arithmetica},
  year    = {1637}
}
`;

let dirs = 0;
function project(): string {
  const dir = path.join(scratch, `p${++dirs}`);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'main.tex'), MAIN);
  fs.writeFileSync(path.join(dir, 'one.tex'), CHAPTER(1));
  fs.writeFileSync(path.join(dir, 'two.tex'), CHAPTER(2));
  fs.writeFileSync(path.join(dir, 'three.tex'), CHAPTER(3));
  fs.writeFileSync(path.join(dir, 'notes.sty'), '\\ProvidesPackage{notes}\\newcommand\\note[1]{\\textbf{#1}}\n');
  fs.writeFileSync(path.join(dir, 'refs.bib'), bib('Observations on Diophantus'));
  return dir;
}

let caches = 0;
function savedOptions(): SavedTypesettingOptions {
  return { dir: path.join(scratch, `cache${++caches}`), idleMs: 0 };
}

/** What the client holds: each current page as one PDF, its Sync, the diagnostics and the destinations. */
function shown(o: Opened): { pages: string[]; syncs: string[]; diagnostics: string; destinations: string } {
  const pages: string[] = [];
  const syncs: string[] = [];
  const bundles = o.client.currentBundles();
  if (bundles.length > 0) {
    for (const b of bundles) pages.push(Buffer.from(assemblePage(b.output as PdfObjectsOutput, (n) => (b.resolved.get(n) ? ({ num: n, bytes: b.resolved.get(n)! } as PdfObject) : o.shared.get(n))).bytes).toString('base64'));
  } else for (const p of o.client.current()) pages.push(Buffer.from(p.bytes).toString('base64'));
  for (let i = 0; i < pages.length; i++) {
    const s = o.client.syncs.get(i);
    syncs.push(s ? `${s.files.join('|')}:${Buffer.from(s.records.buffer, s.records.byteOffset, s.records.byteLength).toString('base64')}` : '');
  }
  const diagnostics = JSON.stringify(o.client.diagnostics.map((d) => ({ ...d, order: undefined })));
  const destinations = JSON.stringify([...o.client.destinations].map(([k, v]) => [k, v.page, v.x, v.y]).sort());
  return { pages, syncs, diagnostics, destinations };
}

async function open(dir: string, saved: SavedTypesettingOptions | undefined, o: { engine?: EngineName; settings?: Partial<OpenProject['settings']> } = {}): Promise<Opened> {
  return openSession(dir, { cacheDir: path.join(scratch, 'c'), ...(o.engine ? { engine: o.engine } : {}), ...(o.settings ? { settings: o.settings } : {}), options: saved ? { saved } : {} });
}

async function fresh(dir: string, o: { engine?: EngineName; settings?: Partial<OpenProject['settings']> } = {}): Promise<ReturnType<typeof shown>> {
  const f = await open(dir, undefined, o);
  const s = shown(f);
  f.session.dispose();
  return s;
}

function expectSame(a: ReturnType<typeof shown>, b: ReturnType<typeof shown>): void {
  expect(b.pages.length).toBeGreaterThan(0);
  expect(a.pages.length).toBe(b.pages.length);
  for (let i = 0; i < a.pages.length; i++) expect(a.pages[i] === b.pages[i], `page ${i}`).toBe(true);
  expect(a.syncs).toEqual(b.syncs);
  expect(a.diagnostics).toBe(b.diagnostics);
  expect(a.destinations).toBe(b.destinations);
}

const corpus = path.resolve(__dirname, '../../../../corpus');
function corpusProject(name: string): string {
  const dir = path.join(scratch, `${name}-${++dirs}`);
  fs.cpSync(path.join(corpus, name), dir, { recursive: true });
  return dir;
}

/** Open, saved when quiet; open again: read back, as a fresh run; an edit in both, the same. */
async function roundTrip(dir: string, o: { engine?: EngineName; main?: string; file: string; marker: RegExp; insert: string }): Promise<void> {
  const saved = savedOptions();
  const a = await open(dir, saved, o);
  expect(a.client.phase).toBe('settled');
  expect(a.session.saver?.last, 'saved when quiet').not.toBeNull();
  expect(a.session.saver!.last!.checkpoints).toBeGreaterThan(1);
  a.session.dispose();
  const want = await fresh(dir, o);

  const b = await open(dir, saved, o);
  expect(b.session.adoption?.outcome, b.session.adoption?.error ?? b.session.adoption?.cause).toBe('adopted');
  expect(b.client.violations).toEqual([]);
  expectSame(shown(b), want);
  const at = b.text(o.file).search(o.marker);
  expect(at).toBeGreaterThan(0);
  b.edit(o.file, at, at, o.insert);
  await b.quiet();
  const c = await open(dir, undefined, o);
  c.edit(o.file, at, at, o.insert);
  await c.quiet();
  expect(b.client.violations).toEqual([]);
  expectSame(shown(b), shown(c));
  b.session.dispose();
  c.session.dispose();
}

describe.skipIf(!latexmk)('saved typesetting', () => {
  it('pdfLaTeX: read back with live pages, as a fresh run (BibTeX, references, hyperref), and typing goes on', async () => {
    await roundTrip(project(), { file: 'two.tex', marker: /Paragraph 3/, insert: 'Inserted words. ' });
  }, 240_000);

  it('LuaLaTeX (fontspec, unicode-math)', async () => {
    await roundTrip(corpusProject('fontspec'), { engine: 'lualatex', file: 'main.tex', marker: /\\section/, insert: 'Inserted words. ' });
  }, 600_000);

  it('XeLaTeX (fontspec through fontconfig)', async () => {
    await roundTrip(corpusProject('article-xelatex'), { engine: 'xelatex', file: 'main.tex', marker: /\\section\{Introduction/, insert: 'Inserted words. ' });
  }, 600_000);

  it('the latex route (PSTricks through dvips and Ghostscript)', async () => {
    await roundTrip(corpusProject('pstricks'), { engine: 'latex', file: 'main.tex', marker: /\\section/, insert: 'Inserted words. ' });
  }, 900_000);

  /** Saved once; then `change` while closed; read back: from a checkpoint before the change, ending as a fresh run does. */
  async function changedWhileClosed(change: (dir: string) => void, o: { settings?: Partial<OpenProject['settings']>; expectCause?: RegExp } = {}): Promise<void> {
    const dir = project();
    const saved = savedOptions();
    const a = await open(dir, saved);
    expect(a.session.saver?.last).not.toBeNull();
    a.session.dispose();
    change(dir);
    const b = await open(dir, saved, o);
    expect(b.session.adoption?.outcome, b.session.adoption?.error).toBe('partly');
    if (o.expectCause) expect(b.session.adoption?.cause).toMatch(o.expectCause);
    expect(b.client.violations).toEqual([]);
    expectSame(shown(b), await fresh(dir, o));
    b.session.dispose();
  }

  it('an \\input file changed while closed: typeset again from the checkpoint before its reading', async () => {
    await changedWhileClosed((dir) => fs.writeFileSync(path.join(dir, 'three.tex'), CHAPTER(3).replace('Paragraph 2', 'A changed paragraph 2')), { expectCause: /three\.tex/ });
  }, 240_000);

  it('the .bib changed while closed: BibTeX again, and the pages that cite', async () => {
    await changedWhileClosed((dir) => fs.writeFileSync(path.join(dir, 'refs.bib'), bib('A changed title')));
  }, 240_000);

  it('a style file in the project changed while closed', async () => {
    await changedWhileClosed((dir) => fs.writeFileSync(path.join(dir, 'notes.sty'), '\\ProvidesPackage{notes}\\newcommand\\note[1]{\\emph{#1}}\\AtBeginDocument{\\large}\n'), { expectCause: /notes\.sty/ });
  }, 240_000);

  it('a file added where the document looked for one (a directory listed or a file not found)', async () => {
    await changedWhileClosed((dir) => fs.writeFileSync(path.join(dir, 'late.tex'), 'Something late after all.\n'), { expectCause: /late/ });
  }, 240_000);

  it('another day: from the checkpoint before the document read the clock (\\today), as a fresh run on that day', async () => {
    await changedWhileClosed(() => undefined, { settings: { date: { fixed: NOW + DAY } }, expectCause: /clock/ });
  }, 240_000);

  it('an edit not saved to disk: nothing is saved while it is unsaved, on close too (Don’t Save); the last save before it is read back', async () => {
    const dir = project();
    const saved = savedOptions();
    const a = await open(dir, saved);
    await a.quiet();
    const before = a.session.saver?.last ?? null;
    expect(before?.checkpoints).toBeGreaterThan(1);
    const manifests = (): string[] => fs.readdirSync(saved.dir, { recursive: true }).map(String).filter((f) => f.endsWith('.json')).map((f) => fs.readFileSync(path.join(saved.dir, f), 'utf8')).sort();
    const written = manifests();
    expect(written.length).toBeGreaterThan(0);
    const at = a.text('one.tex').indexOf('Paragraph 2');
    a.edit('one.tex', at, at, 'Words never saved. ');
    await a.quiet();
    expect(a.session.saver?.last).toBe(before);
    a.session.dispose();
    expect(manifests()).toEqual(written);
    const b = await open(dir, saved);
    expect(b.session.adoption?.outcome).toBe('adopted');
    expectSame(shown(b), await fresh(dir));
    b.session.dispose();
  }, 240_000);

  it('a keystroke sent before the session has read its saved typesetting back: applied after, as in a fresh run', async () => {
    const dir = project();
    const saved = savedOptions();
    const a = await open(dir, saved);
    a.session.dispose();
    const at = fs.readFileSync(path.join(dir, 'one.tex'), 'latin1').indexOf('Paragraph 4');
    const b = await openSession(dir, { cacheDir: path.join(scratch, 'c'), options: { saved }, early: (edit) => edit('one.tex', at, at, 'Typed at once. ') });
    expect(b.session.adoption?.outcome).toBe('adopted');
    expect(b.client.violations).toEqual([]);
    const c = await open(dir, undefined);
    c.edit('one.tex', at, at, 'Typed at once. ');
    await c.quiet();
    expectSame(shown(b), shown(c));
    b.session.dispose();
    c.session.dispose();
  }, 240_000);

  it('saved again after typing, on close: the next open reads the edited state back when the edit was saved to disk', async () => {
    const dir = project();
    const saved = savedOptions();
    const a = await open(dir, saved);
    const at = a.text('three.tex').indexOf('Paragraph 1');
    a.edit('three.tex', at, at, 'Saved words. ');
    await a.quiet();
    fs.writeFileSync(path.join(dir, 'three.tex'), a.text('three.tex'));
    a.session.dispose();
    const b = await open(dir, saved);
    expect(b.session.adoption?.outcome).toBe('adopted');
    expectSame(shown(b), await fresh(dir));
    b.session.dispose();
  }, 240_000);

  it('another engine or other build settings: another key, not read back', async () => {
    const dir = project();
    const saved = savedOptions();
    const a = await open(dir, saved);
    a.session.dispose();
    const b = await open(dir, saved, { settings: { bibliography: 'bibtex' } });
    expect(b.session.adoption).toBeNull();
    b.session.dispose();
    const c = await open(dir, saved, { settings: { indexStyle: 'other.ist' } });
    expect(c.session.adoption).toBeNull();
    c.session.dispose();
    const d = await open(dir, saved, { engine: 'lualatex' });
    expect(d.session.adoption).toBeNull();
    d.session.dispose();
  }, 600_000);

  it('a damaged cache is not used: a checkpoint that does not check, or a state that does not', async () => {
    const dir = project();
    const saved = savedOptions();
    const a = await open(dir, saved);
    a.session.dispose();
    const cache = new TypesetCache({ dir: saved.dir });
    const [entry] = cache.entries();
    const folder = path.join(saved.dir, entry!.name);
    const ck = fs.readdirSync(folder).find((f) => f.endsWith('.ck'))!;
    const bytes = fs.readFileSync(path.join(folder, ck));
    bytes[bytes.length - 3]! ^= 0x40;
    fs.writeFileSync(path.join(folder, ck), bytes);
    const want = await fresh(dir);
    const b = await open(dir, saved);
    expect(b.session.adoption?.outcome).toBe('failed');
    expectSame(shown(b), want);
    b.session.dispose();
    // saved again on close; now the state
    const st = fs.readdirSync(folder).find((f) => f.startsWith('state-'))!;
    const sb = fs.readFileSync(path.join(folder, st));
    sb[20]! ^= 1;
    fs.writeFileSync(path.join(folder, st), sb);
    const c = await open(dir, saved);
    expect(c.session.adoption).toBeNull();
    expectSame(shown(c), want);
    c.session.dispose();
  }, 240_000);
});
