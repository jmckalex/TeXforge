// The bibliography's files (docs/03 "The bibliography's files"): object -6 of a `resource` request
// gives the generation's .aux files, .bcf and .bbl, the program they call for, and whether the .bbl
// is up to date. Made-up documents and .bib files, typeset by the session as the app does.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { BibliographyFiles, SessionMessage } from '@texforge/protocol';
import { afterAll, describe, expect, it } from 'vitest';
import { openSession, type Opened } from './session-driver.ts';

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'tf-bibfiles-'));
process.env.TEXFORGE_DATA_DIR ??= path.join(scratch, 'data');
afterAll(() => fs.rmSync(scratch, { recursive: true, force: true }));

// Two entries cross-referencing a third: the .bbl cites it (natbib's \citet{proc2005}), so BibTeX
// runs twice, and its second .bbl is the first (left out of its outputs as unchanged).
const REFS = `@article{alpha2001, author = {Ann Alpha}, title = {On Alpha}, journal = {Journal of Tests}, year = 2001}
@book{gamma1999, author = {Gil Gamma}, title = {Gamma}, publisher = {Acme}, year = 1999}
@inproceedings{delta2005, author = {Dee Delta}, title = {Delta}, crossref = {proc2005}}
@inproceedings{eps2005, author = {Eve Epsilon}, title = {Eps}, crossref = {proc2005}}
@proceedings{proc2005, editor = {Pat Proc}, title = {Proceedings of Tests}, year = 2005}
@misc{unused2010, title = {Not cited}, year = 2010}
`;

function project(name: string, files: Record<string, string>): string {
  const dir = path.join(scratch, name);
  fs.mkdirSync(dir, { recursive: true });
  for (const [f, t] of Object.entries(files)) fs.writeFileSync(path.join(dir, f), t);
  return dir;
}

/** Ask for object -6 and step the session until it answers. */
async function bibliographyFiles(o: Opened): Promise<BibliographyFiles> {
  const from = o.messages.length;
  o.session.receive({ type: 'resource', objects: [-6] });
  for (let k = 0; k < 100_000; k++) {
    const got = o.messages.slice(from).find((m): m is Extract<SessionMessage, { type: 'resources' }> => m.type === 'resources' && m.objects.some((x) => x.num === -6));
    if (got) return JSON.parse(new TextDecoder().decode(got.objects.find((x) => x.num === -6)!.bytes)) as BibliographyFiles;
    await o.session.step();
    if (k % 100 === 99) await new Promise((res) => setImmediate(res));
  }
  throw new Error('no answer for object -6');
}

const names = (s: BibliographyFiles) => s.files.map((f) => f.name).sort();
const file = (s: BibliographyFiles, n: string) => s.files.find((f) => f.name === n)?.bytes;

describe('object -6: the bibliography’s files', () => {
  it('BibTeX with natbib, \\bibliography in an \\input file and an \\include: the .aux files and an up-to-date .bbl; stale when BibTeX cannot find the .bib; not settled while typesetting', { timeout: 300_000 }, async () => {
    const dir = project('natbib', {
      'main.tex': '\\documentclass{article}\n\\usepackage{natbib}\n\\begin{document}\nSee \\citet{alpha2001}.\n\\include{ch1}\n\\bibliographystyle{plainnat}\n\\input{back}\n\\end{document}\n',
      'ch1.tex': 'And \\citep{gamma1999}, \\citet{delta2005}, \\citet{eps2005}.\n',
      'back.tex': '\\bibliography{refs}\n',
      'refs.bib': REFS,
    });
    const o = await openSession(dir, { cacheDir: scratch });
    try {
      expect(o.client.phase).toBe('settled');
      const s = await bibliographyFiles(o);
      expect(s).toMatchObject({ settled: true, job: 'main', program: 'bibtex', current: true });
      expect(names(s)).toEqual(['ch1.aux', 'main.aux', 'main.bbl']);
      expect(file(s, 'ch1.aux')).toContain('\\citation{gamma1999}');
      expect(file(s, 'main.bbl')).toContain('\\bibitem[Alpha(2001)]{alpha2001}');
      expect(file(s, 'main.bbl')).not.toContain('unused2010');
      // the crossref'd proceedings, cited by the .bbl itself: BibTeX ran again on that citation
      expect(file(s, 'main.bbl')).toContain('\\bibitem[Proc(2005)]{proc2005}');
      expect(o.session.conductor!.decisions.flatMap((d) => d.tools).filter((t) => t === 'bibtex').length).toBeGreaterThanOrEqual(2);

      // \bibliography names a file that is not there: BibTeX runs, its .bbl is not taken, the old one is stale
      o.edit('back.tex', 0, '\\bibliography{refs}'.length, '\\bibliography{nowhere}');
      // asked at once, before the session has run: not settled
      expect((await bibliographyFiles(o)).settled).toBe(false);
      await o.quiet();
      const stale = await bibliographyFiles(o);
      expect(stale).toMatchObject({ settled: true, program: 'bibtex', current: false });
      expect(file(stale, 'main.bbl')).toContain('alpha2001');

      // back again: up to date
      o.edit('back.tex', 0, '\\bibliography{nowhere}'.length, '\\bibliography{refs}');
      await o.quiet();
      expect(await bibliographyFiles(o)).toMatchObject({ settled: true, current: true });
    } finally {
      o.session.dispose();
    }
  });

  it('read back from saved typesetting, the .bbl is still current (the rerun loop’s record is saved with it)', { timeout: 300_000 }, async () => {
    const dir = project('saved', {
      'main.tex': '\\documentclass{article}\n\\usepackage{natbib}\n\\begin{document}\nSee \\citet{alpha2001} and \\citet{delta2005}.\n\\bibliographystyle{plainnat}\n\\bibliography{refs}\n\\end{document}\n',
      'refs.bib': REFS,
    });
    const saved = { dir: path.join(scratch, 'saved-cache'), idleMs: 0 };
    const a = await openSession(dir, { cacheDir: scratch, options: { saved } });
    expect(await bibliographyFiles(a)).toMatchObject({ program: 'bibtex', current: true });
    a.session.dispose();
    const b = await openSession(dir, { cacheDir: scratch, options: { saved } });
    try {
      expect(b.session.adoption?.outcome, b.session.adoption?.error ?? b.session.adoption?.cause).toBe('adopted');
      expect(await bibliographyFiles(b)).toMatchObject({ settled: true, program: 'bibtex', current: true });
    } finally {
      b.session.dispose();
    }
  });

  it('biblatex: the .bcf, and biber as the program', { timeout: 300_000 }, async () => {
    const dir = project('biblatex', {
      'main.tex': '\\documentclass{article}\n\\usepackage{biblatex}\n\\addbibresource{refs.bib}\n\\begin{document}\nSee \\cite{alpha2001}.\n\\printbibliography\n\\end{document}\n',
      'refs.bib': REFS,
    });
    const o = await openSession(dir, { cacheDir: scratch });
    try {
      const s = await bibliographyFiles(o);
      expect(s).toMatchObject({ settled: true, program: 'biber' });
      expect(names(s)).toContain('main.bcf');
      expect(file(s, 'main.bcf')).toMatch(/<bcf:citekey[^>]*>alpha2001<\/bcf:citekey>/);
    } finally {
      o.session.dispose();
    }
  });

  it('a document with no bibliography: no program, not current', { timeout: 120_000 }, async () => {
    const dir = project('plain', { 'main.tex': '\\documentclass{article}\n\\begin{document}\nNo citations.\n\\end{document}\n' });
    const o = await openSession(dir, { cacheDir: scratch });
    try {
      expect(await bibliographyFiles(o)).toMatchObject({ settled: true, program: null, current: false });
    } finally {
      o.session.dispose();
    }
  });
});
