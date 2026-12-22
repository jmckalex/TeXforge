// Internal links in the preview (docs/03 "Destinations", docs/08 §5): every named link on the pages
// the client has finds its destination in the table the preview keeps, after the document opens
// and after edits above the targets. The preview takes each `destinations` message whole
// (ViewerController.setDestinations), as a kept document's replay does (app document-state.ts), so
// the newest message must hold every name: the bibliography's names too, which come back unchanged
// at the end of a run after an edit near the start. And a name is the string's value, which is
// what the link's /D reads as, also for names hyperref escapes (parentheses, backslashes, spaces,
// bytes beyond ASCII).
//
// A made-up paper: natbib and hyperref (with and without pagebackref), BibTeX keys of several
// shapes, the bibliography pages after the citations; \ref, \eqref, a footnote, \hyperlink and
// \href to \hypertarget names. pdfLaTeX, LuaLaTeX, and XeLaTeX where tfxetex has its preview.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { EngineName, Page, SessionMessage } from '@texforge/protocol';
import { afterAll, describe, expect, it } from 'vitest';
import { enginePreviews } from '../../src/host/engines.ts';
import { defaultResources } from '../../src/host/resources.ts';
import { pageGeometry } from '../../../preview/src/viewer/geometry.ts';
import { pageLinks } from '../../../preview/src/viewer/links.ts';
import { openSession } from './session-driver.ts';
import type { Opened } from './session-driver.ts';

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'tf-links-'));
afterAll(() => fs.rmSync(scratch, { recursive: true, force: true }));

const base = defaultResources();
const xetex = fs.existsSync(path.join(base.engineDir, 'tfxetex.wasm')) && enginePreviews(base.engineDir, 'xetex');

const KEYS = ['Alpha/Beta:2020', 'Alpha/Beta:2024', 'Gamma.2023', 'Delta:2016', 'eps-ilon_2019', 'a+b@2021', 'key(1)', 'plain'];

const BIB = `@book{Alpha/Beta:2020, author={Ann Alpha and Bob Beta}, title={A Made-up Book}, publisher={Nowhere Press}, year={2020}}
@book{Alpha/Beta:2024, author={Ann Alpha and Bob Beta}, title={A Second Made-up Book}, publisher={Nowhere Press}, year={2024}}
@article{Gamma.2023, author={Carl Gamma}, title={On Things}, journal={Journal of Things}, volume={1}, pages={1--2}, year={2023}}
@article{Delta:2016, author={Dora Delta}, title={On Other Things}, journal={Journal of Things}, volume={2}, pages={3--4}, year={2016}}
@article{eps-ilon_2019, author={Eve Epsilon}, title={Dashes and Underscores}, journal={Journal of Things}, volume={3}, pages={5--6}, year={2019}}
@book{a+b@2021, author={Fay Phi}, title={Signs}, publisher={Nowhere Press}, year={2021}}
@book{key(1), author={Gil Gimel}, title={Parentheses}, publisher={Nowhere Press}, year={2022}}
@article{plain, author={Pat Plain}, title={Plain Keys}, journal={Journal of Things}, volume={4}, pages={7--8}, year={2001}}
`;

/** \hypertarget names and how the link reads them: the value of the string (UTF-8 bytes, one character each). */
const TARGETS: Array<[string, string]> = [
  ['odd(paren)', 'odd(paren)'],
  ['with space', 'with space'],
  ['Müller', String.fromCharCode(...new TextEncoder().encode('Müller'))],
  ['back\\string\\slash', 'back\\slash'],
  ['pct\\%sign', 'pct\\%sign'],
];

const WORDS = 'the session typesets each page as it is written and sends it to the preview while the writer types on'.split(' ');
const para = (seed: number, words = 120): string => Array.from({ length: words }, (_, i) => WORDS[(seed * 7 + i * 3) % WORDS.length]).join(' ') + '.';

function paper(backref: boolean): string {
  const filler = (from: number, n: number) => Array.from({ length: n }, (_, k) => para(from + k)).join('\n\n');
  return `\\documentclass[12pt,a4paper]{article}
\\usepackage[round]{natbib}
\\usepackage{amsmath}
\\usepackage[${backref ? 'pagebackref' : ''}]{hyperref}
\\begin{document}
\\section{Introduction}\\label{sec:intro}
%% EDIT HERE
${para(1)}
As argued \\citep[see][]{Alpha/Beta:2020,Alpha/Beta:2024} and by \\citet{Gamma.2023}, also \\citep{Delta:2016}, \\citep{eps-ilon_2019}, \\citep{a+b@2021}, \\citep{key(1)} and \\citep{plain}.
See Section~\\ref{sec:later} and equation~\\eqref{eq:one}.\\footnote{A note citing \\citet{plain}.}
Targets: ${TARGETS.map(([t], k) => `\\hyperlink{${t}}{link ${k}}`).join(', ')}, and \\href{\\#odd(paren)}{one more}.

${filler(2, 8)}
%% ABOVE LATER
\\section{Later}\\label{sec:later}
\\begin{equation}\\label{eq:one} a = b \\end{equation}
%% MIDDLE
${filler(20, 6)}
\\clearpage
${TARGETS.map(([t], k) => `\\hypertarget{${t}}{Target ${k}.}`).join('\n')}

${filler(40, 6)} Again \\citep{Gamma.2023}.
\\clearpage
\\bibliographystyle{plainnat}
\\bibliography{refs}
\\end{document}
`;
}

/** The pages as the client has them now, and the table the preview holds: the newest message's. */
function clientState(o: Opened): { pages: Page[]; table: Record<string, { page: number }> } {
  const pages = new Map<number, Page>();
  let total = Infinity;
  let table: Record<string, { page: number }> = {};
  for (const m of o.messages as SessionMessage[]) {
    if (m.type === 'page') pages.set(m.index, m as unknown as Page);
    else if (m.type === 'destinations') table = m.names;
    else if (m.type === 'invalidated') total = m.total ?? total;
  }
  return { pages: [...pages.values()].filter((p) => p.index < total).sort((a, b) => a.index - b.index), table };
}

/** Every named link on the client's pages resolves in the preview's table; the citations go to the bibliography, the targets to their page. */
function expectLinksResolve(o: Opened, what: string, backref: boolean): void {
  expect(o.client.phase, what).toBe('settled');
  const { pages, table } = clientState(o);
  const named = new Map<string, number>();
  for (const p of pages) for (const l of pageLinks(p, pageGeometry(p), (n) => o.shared.get(n))) if (l.target.kind === 'named') named.set(l.target.name, p.index);
  const want = [...KEYS.map((k) => `cite.${k}`), ...TARGETS.map(([, v]) => v), 'section.2', 'equation.1', 'Hfootnote.1'];
  for (const n of want) expect(named.has(n), `${what}: a link to ${n}`).toBe(true);
  if (backref) expect([...named.keys()].some((n) => n.startsWith('page.')), `${what}: pagebackref's links`).toBe(true);
  const missing = [...named.keys()].filter((n) => !(n in table));
  expect(missing, `${what}: link targets missing from the preview's table`).toEqual([]);
  // The client's view merged from every message (the oracle's) says the same.
  for (const n of named.keys()) expect(o.client.destinations.get(n)?.page, `${what}: ${n}`).toBe(table[n]!.page);
  const bibliography = pages.length - 1;
  for (const k of KEYS) expect(table[`cite.${k}`]!.page, `${what}: cite.${k}`).toBe(bibliography);
  const targets = table[TARGETS[0]![1]]!.page;
  expect(targets, `${what}: the targets' page`).toBeGreaterThan(table['section.2']!.page);
  for (const [, v] of TARGETS) expect(table[v]!.page, `${what}: ${v}`).toBe(targets);
}

async function check(engine: EngineName, backref: boolean): Promise<void> {
  const dir = path.join(scratch, `${engine}-${backref ? 'backref' : 'plain'}`);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'main.tex'), paper(backref));
  fs.writeFileSync(path.join(dir, 'refs.bib'), BIB);
  const o = await openSession(dir, { cacheDir: scratch, engine });
  try {
    expect(o.client.violations).toEqual([]);
    expect(o.client.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
    expect(clientState(o).pages.length).toBeGreaterThanOrEqual(6);
    expectLinksResolve(o, 'opened', backref);

    // A sentence near the start: the footnote's destination moves, the bibliography's names come back where they were.
    const at = o.text('main.tex').indexOf('%% EDIT HERE');
    o.edit('main.tex', at, at, 'A few more words at the start to move the lines below a little. ');
    o.view('main.tex', at + 5, false);
    await o.quiet();
    expectLinksResolve(o, 'after an edit near the start', backref);

    // A paragraph above Section 2: its destinations move, and the run sends them before it reaches
    // the targets and the bibliography, which come back where they were (\clearpage).
    const above = o.text('main.tex').indexOf('%% ABOVE LATER');
    o.edit('main.tex', above, above, `${para(90, 60)}\n\n`);
    o.view('main.tex', above + 5, false);
    await o.quiet();
    expectLinksResolve(o, 'after a paragraph above Section 2', backref);

    // Two paragraphs after the equation: the targets and the bibliography stay or move down a page.
    const mid = o.text('main.tex').indexOf('%% MIDDLE');
    o.edit('main.tex', mid, mid, `${para(91)}\n\n${para(92)}\n\n`);
    o.view('main.tex', mid + 5, false);
    await o.quiet();
    expectLinksResolve(o, 'after two paragraphs in the middle', backref);
    expect(o.client.violations).toEqual([]);
  } finally {
    o.session.dispose();
  }
}

describe('named links resolve in the preview', () => {
  it('pdfLaTeX, natbib and hyperref with pagebackref', { timeout: 300_000 }, () => check('pdflatex', true));
  it('pdfLaTeX, natbib and hyperref', { timeout: 300_000 }, () => check('pdflatex', false));
  it('LuaLaTeX, natbib and hyperref with pagebackref', { timeout: 300_000 }, () => check('lualatex', true));
  it.skipIf(!xetex)('XeLaTeX, natbib and hyperref with pagebackref', { timeout: 300_000 }, () => check('xelatex', true));
});

// Names the document no longer defines leave the table once a run has been through to the end: a
// \hypertarget deleted near the end (the names on pages before the edit, not typeset again, stay),
// and a bibliography switched from natbib's names (`cite.<key>`; a `thebibliography` written by
// hand, so no BibTeX) to those of the citation-style-language package (`cite<refsection>.<key>`;
// citeproc through biblify). The preview kept the old names where they last were, and the editor's
// hover over a citation showed what was on that page now.

const BIB_CSL = `@book{Alpha:2000, author={Ann Alpha}, title={A Made-up Book}, publisher={Nowhere Press}, year={2000}}
@article{Beta.2010, author={Bob Beta}, title={On Made-up Things}, journal={Journal of Things}, volume={1}, pages={1--2}, year={2010}}
`;

function targetsDoc(): string {
  const filler = (from: number, n: number) => Array.from({ length: n }, (_, k) => para(from + k)).join('\n\n');
  return `\\documentclass[12pt,a4paper]{article}
\\usepackage{hyperref}
\\begin{document}
\\section{First}\\label{sec:first}
\\hypertarget{early}{An early target.}

${filler(1, 12)}
\\section{Later}\\label{sec:later}
%% GONE
\\hypertarget{gone}{A target that goes.}
%% END GONE
\\hypertarget{late}{A late target.}

${filler(30, 4)}
\\end{document}
`;
}

function natbibDoc(): string {
  const filler = (from: number, n: number) => Array.from({ length: n }, (_, k) => para(from + k)).join('\n\n');
  return `\\documentclass[12pt,a4paper]{article}
%% PACKAGE
\\usepackage[round]{natbib}
%% END PACKAGE
\\usepackage[pagebackref]{hyperref}
\\begin{document}
\\section{Introduction}
As argued by \\cite{Alpha:2000} and \\cite{Beta.2010}.

${filler(1, 6)}
\\clearpage
%% BIBLIOGRAPHY
\\begin{thebibliography}{2}
\\bibitem[Alpha(2000)]{Alpha:2000} Ann Alpha. \\newblock \\emph{A Made-up Book}. \\newblock Nowhere Press, 2000.

\\bibitem[Beta(2010)]{Beta.2010} Bob Beta. \\newblock On made-up things. \\newblock \\emph{Journal of Things}, 1:1--2, 2010.

\\end{thebibliography}
%% END BIBLIOGRAPHY
\\end{document}
`;
}

/** Replace the text between `%% <mark>` and `%% END <mark>` (both kept). */
function replaceBetween(o: Opened, file: string, mark: string, insert: string): void {
  const t = o.text(file);
  const from = t.indexOf(`%% ${mark}\n`) + `%% ${mark}\n`.length;
  const to = t.indexOf(`%% END ${mark}\n`);
  o.edit(file, from, to, insert);
}

describe('names the document no longer defines leave the preview’s table', () => {
  it('pdfLaTeX: a \\hypertarget deleted near the end goes; the names on the pages before stay', { timeout: 300_000 }, async () => {
    const dir = path.join(scratch, 'removed-target');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'main.tex'), targetsDoc());
    const o = await openSession(dir, { cacheDir: scratch });
    try {
      expect(o.client.phase).toBe('settled');
      const before = clientState(o).table;
      for (const n of ['early', 'gone', 'late', 'section.1', 'section.2']) expect(n in before, `opened: ${n}`).toBe(true);
      expect(before['early']!.page, 'the early target on the first page').toBe(0);
      expect(before['gone']!.page, 'the target that goes after the first pages').toBeGreaterThanOrEqual(2);

      // The cursor goes there first, as a writer's does: checkpoints are taken near it.
      o.view('main.tex', o.text('main.tex').indexOf('%% GONE'), false);
      await o.quiet();
      const from = o.messages.length;
      replaceBetween(o, 'main.tex', 'GONE', '');
      await o.quiet();
      expect(o.client.phase).toBe('settled');
      expect(o.client.violations).toEqual([]);
      // The pages before the edit were not typeset again: their names come from the run before.
      const sent = o.messages.slice(from).filter((m) => m.type === 'page').map((m) => (m as { index: number }).index);
      expect(sent.length, 'pages sent after the edit').toBeGreaterThan(0);
      expect(Math.min(...sent), 'the first page sent after the edit').toBeGreaterThan(before['early']!.page);
      const after = clientState(o).table;
      expect('gone' in after, 'the deleted target').toBe(false);
      for (const n of ['early', 'late', 'section.1', 'section.2']) expect(n in after, `after the edit: ${n}`).toBe(true);
      expect(after['early']).toEqual(before['early']);
      expect(after['section.1']).toEqual(before['section.1']);

      // A jump back to the start: a reposition parks the engine there, before the end, and the
      // pages it ships again are not sent; nothing leaves the table while it is parked.
      const c = o.session.conductor!;
      const repositions = c.counts.repositions;
      o.view('main.tex', o.text('main.tex').indexOf('\\hypertarget{early}'), false);
      await o.quiet();
      expect(c.counts.repositions, 'a reposition for the jump').toBeGreaterThan(repositions);
      expect(c.host.status, 'the engine parked before the end').toBe('ready');
      expect(clientState(o).table).toEqual(after);
      expect(o.client.violations).toEqual([]);
    } finally {
      o.session.dispose();
    }
  });

  it('pdfLaTeX: natbib’s cite.<key> names go when the bibliography is switched to the citation-style-language package (cite0.<key>)', { timeout: 300_000 }, async () => {
    const dir = path.join(scratch, 'natbib-to-csl');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'main.tex'), natbibDoc());
    fs.writeFileSync(path.join(dir, 'refs.bib'), BIB_CSL);
    const o = await openSession(dir, { cacheDir: scratch });
    try {
      expect(o.client.phase).toBe('settled');
      const before = clientState(o).table;
      for (const k of ['Alpha:2000', 'Beta.2010']) expect(`cite.${k}` in before, `natbib: cite.${k}`).toBe(true);

      // The bibliography first (later in the file), then the package: offsets before it stand.
      replaceBetween(o, 'main.tex', 'BIBLIOGRAPHY', '\\printbibliography\n');
      replaceBetween(o, 'main.tex', 'PACKAGE', '\\usepackage{citation-style-language}\n\\cslsetup{style = apa}\n\\addbibresource{refs.bib}\n');
      o.view('main.tex', o.text('main.tex').indexOf('%% END PACKAGE'), false);
      await o.quiet();
      expect(o.client.phase).toBe('settled');
      expect(o.client.violations).toEqual([]);
      const after = clientState(o).table;
      const { pages } = clientState(o);
      for (const k of ['Alpha:2000', 'Beta.2010']) {
        expect(`cite.${k}` in after, `natbib's cite.${k} after the switch`).toBe(false);
        expect(after[`cite0.${k}`]?.page, `the citation-style-language package's cite0.${k}`).toBe(pages.length - 1);
      }
      // The citations' links name the new destinations.
      const named = new Set<string>();
      for (const p of pages) for (const l of pageLinks(p, pageGeometry(p), (n) => o.shared.get(n))) if (l.target.kind === 'named') named.add(l.target.name);
      for (const k of ['Alpha:2000', 'Beta.2010']) expect(named.has(`cite0.${k}`), `a link to cite0.${k}`).toBe(true);
    } finally {
      o.session.dispose();
    }
  });
});
