// Project → Extract Cited References… and Inline Bibliography from .bbl (docs/11 §5f): the cited
// keys from each program's record, the new .bib (entries verbatim, crossref, @string, @preamble),
// and the inlined .bbl put in and taken out to the byte. Made-up documents and .bib files only.

import type { BibliographyFiles } from '@texforge/protocol';
import { describe, expect, it } from 'vitest';

import { biberCited, bibtexCited, citedKeys, cslCited } from '../src/shared/bib-cited.ts';
import { extractCited, extractedName, scanBib } from '../src/shared/bib-extract.ts';
import { bblToInline, INLINE_BEGIN, INLINE_END, INLINE_TAG, planInline, planRepoint, planRestore, type Change, type SourceText } from '../src/shared/bib-inline.ts';

const REFS = `% Made-up references for the tests.
@string{acme = "Acme Press"}
@string{jt = {Journal of Tests}}
@String{unused = "Never Used"}

@preamble{ "\\newcommand{\\noopsort}[1]{}" }

@article{alpha2001,
  author  = {Ann Alpha},
  title   = {On {Alpha} Things},
  journal = jt,
  year    = 2001,
}

@Book{gamma1999,
  author = "Gil Gamma",
  title = "Gamma",
  publisher = acme # " Ltd",
  year = {1999}
}

@inproceedings(delta2005,
  author = {Dee Delta},
  title = {Delta (and more)},
  crossref = {proc2005},
)

@inproceedings{eps2005, author = {Eve Epsilon}, title = {Eps}, crossref = {proc2005}}

@proceedings{proc2005,
  title = {Proceedings of Tests},
  publisher = acme,
  year = 2005,
}

@misc{unused2010, title = {Not cited}}
`;

const MORE = `@comment{ this is a comment, with an @article{fake, title={x}} inside }
@book{beta2010,
  author = {Bea Beta},
  title  = {Beta},
  xdata  = {pubdata},
}
@xdata{pubdata, publisher = {Beta House}, location = {Nowhere}}
@article{alpha2001, title = {A second alpha: ignored}}
`;

describe('the cited keys of each program (bib-cited)', () => {
  it('BibTeX: \\citation and \\bibdata lines, through \\@input, in order; \\nocite{*}', () => {
    const files = [
      { name: 'main.aux', bytes: '\\relax\n\\citation{alpha2001}\n\\citation{gamma1999,delta2005}\n\\@input{ch1.aux}\n\\citation{alpha2001}\n\\bibstyle{plainnat}\n\\bibdata{refs,more}\n' },
      { name: 'ch1.aux', bytes: '\\relax\n\\citation{beta2010}\n\\citation{*}\n' },
    ];
    expect(bibtexCited(files, 'main')).toEqual({ keys: ['alpha2001', 'gamma1999', 'delta2005', 'beta2010'], all: true, data: ['refs', 'more'], unsupported: [] });
    expect(citedKeys('bibtex', files, 'main')?.keys).toHaveLength(4);
    expect(citedKeys('bibtex', files.slice(1), 'main')).toBeNull();
  });

  it('biblatex: the .bcf citekeys of every refsection and its .bib data sources; others are named', () => {
    const bcf = `<?xml version="1.0" encoding="UTF-8"?>
<bcf:controlfile version="3.11" bltxversion="3.20" xmlns:bcf="https://sourceforge.net/projects/biblatex">
  <bcf:bibdata section="0">
    <bcf:datasource type="file" datatype="bibtex" glob="false">refs.bib</bcf:datasource>
    <bcf:datasource type="file" datatype="biblatexml" glob="false">extra.bltxml</bcf:datasource>
  </bcf:bibdata>
  <bcf:section number="0">
    <bcf:citekey order="1" intorder="1">alpha2001</bcf:citekey>
    <bcf:citekey order="2" intorder="1">R&amp;D2020</bcf:citekey>
  </bcf:section>
  <bcf:bibdata section="1">
    <bcf:datasource type="file" datatype="bibtex" glob="false">more.bib</bcf:datasource>
    <bcf:datasource type="file" datatype="bibtex" glob="false">refs.bib</bcf:datasource>
  </bcf:bibdata>
  <bcf:section number="1">
    <bcf:citekey order="3" intorder="1">alpha2001</bcf:citekey>
    <bcf:citekey order="4" intorder="1" nocite="1">*</bcf:citekey>
  </bcf:section>
</bcf:controlfile>`;
    expect(biberCited(bcf)).toEqual({ keys: ['alpha2001', 'R&D2020'], all: true, data: ['refs.bib', 'more.bib'], unsupported: ['extra.bltxml'] });
    expect(citedKeys('biber', [{ name: 'main.aux', bytes: '' }], 'main')).toBeNull();
  });

  it('citation-style-language: the ids of \\csl@aux@cite and the files of \\csl@aux@data', () => {
    const aux = [
      '\\relax',
      '\\csl@aux@style{0}{apa}',
      '\\csl@aux@data{0}{refs.bib,more.bib,extra.json}{}',
      '\\csl@aux@cite {0}{citationID={alpha2001@1},citationItems={{id={alpha2001}}},properties={noteIndex={0}}}',
      '\\csl@aux@cite {0}{citationID={gamma1999,delta2005@1},citationItems={{id={gamma1999},label={page},locator={p.~3}},{id={delta2005}}},properties={noteIndex={0}}}',
      '\\csl@aux@cite {0}{citationID={@nocite},citationItems={{id={*}}},properties={noteIndex={0}}}',
      '',
    ].join('\n');
    expect(cslCited([{ name: 'main.aux', bytes: aux }], 'main')).toEqual({ keys: ['alpha2001', 'gamma1999', 'delta2005'], all: true, data: ['refs.bib', 'more.bib'], unsupported: ['extra.json'] });
  });
});

describe('the new .bib (bib-extract)', () => {
  const sources = [
    { name: 'refs.bib', text: REFS },
    { name: 'more.bib', text: MORE },
  ];

  it('reads BibTeX’s grammar: braces, quotes, numbers, # and parentheses; @comment skipped', () => {
    const { items, problems } = scanBib(REFS + MORE);
    expect(problems).toEqual([]);
    expect(items.map((i) => `${i.kind}:${i.key}`)).toEqual([
      'string:acme',
      'string:jt',
      'string:unused',
      'preamble:',
      'entry:alpha2001',
      'entry:gamma1999',
      'entry:delta2005',
      'entry:eps2005',
      'entry:proc2005',
      'entry:unused2010',
      'entry:beta2010',
      'entry:pubdata',
      'entry:alpha2001',
    ]);
    const delta = items.find((i) => i.key === 'delta2005')!;
    expect(delta.fields.get('crossref')?.literal).toBe('proc2005');
    expect(delta.fields.get('title')?.literal).toBe('Delta (and more)');
    expect(items.find((i) => i.key === 'gamma1999')!.macros).toEqual(['acme']);
  });

  it('copies the cited entries as written, with their crossref, the strings they use and the preamble, in file order', () => {
    const r = extractCited(sources, { keys: ['delta2005', 'alpha2001', 'gamma1999'], all: false }, 'The entries main.tex cites, taken from refs.bib and more.bib by TeXforge.');
    expect(r.missing).toEqual([]);
    expect(r).toMatchObject({ entries: 4, strings: 2, preambles: 1 });
    const want = [
      '% The entries main.tex cites, taken from refs.bib and more.bib by TeXforge.',
      '@string{acme = "Acme Press"}',
      '@string{jt = {Journal of Tests}}',
      '@preamble{ "\\newcommand{\\noopsort}[1]{}" }',
      REFS.slice(REFS.indexOf('@article{alpha2001'), REFS.indexOf('}\n\n@Book') + 1),
      REFS.slice(REFS.indexOf('@Book{gamma1999'), REFS.indexOf('}\n\n@inproceedings(') + 1),
      REFS.slice(REFS.indexOf('@inproceedings(delta2005'), REFS.indexOf(')\n\n@inproceedings{eps') + 1),
      REFS.slice(REFS.indexOf('@proceedings{proc2005'), REFS.indexOf('}\n\n@misc') + 1),
    ].join('\n\n') + '\n';
    expect(r.text).toBe(want);
    // the result reads back as the same entries
    expect(scanBib(r.text).items.filter((i) => i.kind === 'entry').map((i) => i.key)).toEqual(['alpha2001', 'gamma1999', 'delta2005', 'proc2005']);
  });

  it('several .bib files: the first entry of a key wins, an xdata entry comes along; keys match without case', () => {
    const r = extractCited(sources, { keys: ['Beta2010', 'alpha2001'], all: false });
    expect(scanBib(r.text).items.filter((i) => i.kind === 'entry').map((i) => i.key)).toEqual(['alpha2001', 'beta2010', 'pubdata']);
    expect(r.text).not.toContain('A second alpha');
    expect(r.text).not.toContain('@comment');
  });

  it('reports the cited keys no file has, and the entries named that are missing', () => {
    const r = extractCited([{ name: 'a.bib', text: '@article{x, crossref = {nowhere}, title = {X}}\n' }], { keys: ['x', 'ghost', 'phantom'], all: false });
    expect(r.missing).toEqual(['ghost', 'phantom']);
    expect(r.linkedMissing).toEqual([{ from: 'x', field: 'crossref', key: 'nowhere' }]);
    expect(r.entries).toBe(1);
  });

  it('\\nocite{*}: every entry (the first of each key), every string used', () => {
    const r = extractCited(sources, { keys: [], all: true });
    expect(r.entries).toBe(8);
    expect(r.text).toContain('@misc{unused2010');
    expect(r.text).not.toContain('Never Used');
  });

  it('a damaged entry is skipped and reported by line; the rest is read', () => {
    const r = extractCited([{ name: 'bad.bib', text: '@article{ok1, title = {Fine}}\n\n@article{bad, title = {unclosed}\n\n@article{ok2, title = "Also fine"}\n' }], { keys: ['ok1', 'ok2'], all: false });
    expect(r.entries).toBe(2);
    expect(r.problems).toEqual([{ file: 'bad.bib', line: 3, message: expect.stringMatching(/bad/) }]);
  });

  it('bytes are copied unchanged (any encoding); CRLF files give CRLF', () => {
    const latin = '@book{caf\xe9, title = {Caf\xe9 \xe0 la carte}}\r\n';
    const r = extractCited([{ name: 'l.bib', text: latin }], { keys: ['caf\xe9'], all: false });
    expect(r.text).toBe('@book{caf\xe9, title = {Caf\xe9 \xe0 la carte}}\r\n');
  });

  it('names the new file after the one .bib, or the job', () => {
    expect(extractedName(['refs'], 'main')).toBe('refs-cited.bib');
    expect(extractedName(['sub/refs.bib'], 'main')).toBe('refs-cited.bib');
    expect(extractedName(['refs', 'more'], 'paper')).toBe('paper-cited.bib');
  });
});

/** Apply changes (ascending) to a text. */
const apply = (text: string, changes: readonly Change[]): string => {
  let out = text;
  for (const c of [...changes].sort((a, b) => b.from - a.from)) out = out.slice(0, c.from) + c.insert + out.slice(c.to);
  return out;
};

const BBL = '\\begin{thebibliography}{2}\n\\providecommand{\\natexlab}[1]{#1}\n\n\\bibitem[Alpha(2001)]{alpha2001}\nAnn Alpha.\n\\newblock On {Alpha} things, 2001.\n\n\\end{thebibliography}\n';

describe('the inlined .bbl (bib-inline)', () => {
  const main = '\\documentclass{article}\n\\usepackage{natbib}\n\\begin{document}\nSee \\citet{alpha2001}.\n\n\\bibliographystyle{plainnat}\n  \\bibliography{refs,more} % the references\n\\end{document}\n';

  it('comments out \\bibliography, keeps \\bibliographystyle, puts the .bbl between markers on the next lines; removing gives the text back to the byte', () => {
    const files: SourceText[] = [{ file: 'main.tex', text: main }];
    const p = planInline(files, BBL, 'main');
    if (!p.ok) throw new Error(p.reason);
    expect(p).toMatchObject({ file: 'main.tex', line: 7, commented: false });
    const inlined = apply(main, p.changes);
    expect(inlined).toBe(
      '\\documentclass{article}\n\\usepackage{natbib}\n\\begin{document}\nSee \\citet{alpha2001}.\n\n\\bibliographystyle{plainnat}\n' +
        `  %\\bibliography{refs,more} % the references${INLINE_TAG}\n` +
        `${INLINE_BEGIN}, from main.bbl\n% (Project → Remove Inlined Bibliography takes it out)\n${BBL}${INLINE_END}\n` +
        '\\end{document}\n',
    );
    // once in, not twice
    expect(planInline([{ file: 'main.tex', text: inlined }], BBL, 'main')).toMatchObject({ ok: false, reason: expect.stringMatching(/inlined already/) });
    const r = planRestore([{ file: 'main.tex', text: inlined }]);
    if (!r.ok) throw new Error(r.reason);
    expect(r).toMatchObject({ blocks: 1, uncommented: 1 });
    expect(apply(inlined, r.edits[0]!.changes)).toBe(main);
    expect(planRestore([{ file: 'main.tex', text: main }])).toMatchObject({ ok: false });
  });

  it('a \\bibliography line commented out already is the place, left as it is (and after removing too)', () => {
    const text = '\\begin{document}\nx\n% \\bibliographystyle{plain}\n%\\bibliography{refs}\n\\end{document}\n';
    const p = planInline([{ file: 'main.tex', text }], BBL, 'main');
    if (!p.ok) throw new Error(p.reason);
    expect(p).toMatchObject({ line: 4, commented: true });
    const inlined = apply(text, p.changes);
    expect(inlined.split('\n')[3]).toBe('%\\bibliography{refs}');
    expect(inlined.split('\n')[4]).toMatch(/^% >>> TeXforge/);
    const r = planRestore([{ file: 'main.tex', text: inlined }]);
    if (!r.ok) throw new Error(r.reason);
    expect(r.uncommented).toBe(0);
    expect(apply(inlined, r.edits[0]!.changes)).toBe(text);
  });

  it('in an \\input file; the last line with no line end; \\% and \\\\ are not comments or commands', () => {
    const main2 = '\\begin{document}\n100\\% sure\\\\bibliography\n\\input{back}\n\\end{document}\n';
    const back = '\\bibliographystyle{plainnat}\n\\bibliography{refs}';
    const files: SourceText[] = [
      { file: 'main.tex', text: main2 },
      { file: 'back.tex', text: back },
    ];
    const p = planInline(files, BBL.trimEnd(), 'main');
    if (!p.ok) throw new Error(p.reason);
    expect(p).toMatchObject({ file: 'back.tex', line: 2 });
    const inlined = apply(back, p.changes);
    expect(inlined.endsWith(INLINE_END)).toBe(true);
    const r = planRestore([files[0]!, { file: 'back.tex', text: inlined }]);
    if (!r.ok) throw new Error(r.reason);
    expect(r.edits.map((e) => e.file)).toEqual(['back.tex']);
    expect(apply(inlined, r.edits[0]!.changes)).toBe(back);
  });

  it('refuses two \\bibliography lines, none, more on the line, and a block with no end', () => {
    const two = [
      { file: 'a.tex', text: '\\bibliography{a}\n' },
      { file: 'b.tex', text: '\\bibliography{b}\n' },
    ];
    expect(planInline(two, BBL, 'main')).toMatchObject({ ok: false, reason: expect.stringMatching(/2 places.*a\.tex, line 1.*b\.tex, line 1/) });
    expect(planInline([{ file: 'a.tex', text: 'no bibliography here\n\\bibliographystyle{plain}\n' }], BBL, 'main')).toMatchObject({ ok: false, reason: expect.stringMatching(/no \\bibliography line/) });
    expect(planInline([{ file: 'a.tex', text: '\\bibliography{a}\\end{document}\n' }], BBL, 'main')).toMatchObject({ ok: false, reason: expect.stringMatching(/line of its own/) });
    expect(planRestore([{ file: 'a.tex', text: `${INLINE_BEGIN}, from main.bbl\nstuff\n` }])).toMatchObject({ ok: false, reason: expect.stringMatching(/no end marker/) });
  });

  it('a style on the same line stays, and comes back', () => {
    const text = '\\bibliographystyle{plain}\\bibliography{refs}\n';
    const p = planInline([{ file: 'm.tex', text }], BBL, 'm');
    if (!p.ok) throw new Error(p.reason);
    const inlined = apply(text, p.changes);
    expect(inlined.split('\n')[0]).toBe(`\\bibliographystyle{plain}%\\bibliography{refs}${INLINE_TAG}`);
    const r = planRestore([{ file: 'm.tex', text: inlined }]);
    expect(r.ok && apply(inlined, r.edits[0]!.changes)).toBe(text);
  });
});

describe('pointing \\bibliography at the extracted file (planRepoint)', () => {
  it('the one \\bibliography in force names the new file alone; refused with none or two', () => {
    const text = '%\\bibliography{old}\n\\bibliographystyle{plainnat}\n\\bibliography{refs,more} % keep\n';
    const p = planRepoint([{ file: 'main.tex', text }], 'refs-cited');
    if (!p.ok) throw new Error(p.reason);
    expect(p.line).toBe(3);
    expect(apply(text, p.changes)).toBe('%\\bibliography{old}\n\\bibliographystyle{plainnat}\n\\bibliography{refs-cited} % keep\n');
    expect(planRepoint([{ file: 'main.tex', text: '%\\bibliography{old}\n' }], 'x')).toMatchObject({ ok: false });
    expect(planRepoint([{ file: 'a.tex', text: '\\bibliography{a}\n' }, { file: 'b.tex', text: '\\bibliography{b}\n' }], 'x')).toMatchObject({ ok: false });
  });
});

describe('which .bbl may be inlined (bblToInline)', () => {
  const state = (o: Partial<BibliographyFiles>): BibliographyFiles => ({
    epoch: 3,
    settled: true,
    job: 'main',
    program: 'bibtex',
    current: true,
    files: [
      { name: 'main.aux', bytes: '\\bibdata{refs}\n' },
      { name: 'main.bbl', bytes: '\\bibitem{caf\xc3\xa9}\n' },
    ],
    ...o,
  });

  it('an up-to-date BibTeX .bbl, decoded as the file is', () => {
    expect(bblToInline(state({}), 'utf-8')).toEqual({ ok: true, bbl: '\\bibitem{café}\n', job: 'main' });
    expect(bblToInline(state({}), 'latin1')).toEqual({ ok: true, bbl: '\\bibitem{caf\xc3\xa9}\n', job: 'main' });
  });

  it('refuses biblatex, citation-style-language, a stale .bbl, none, an unfinished run, and bytes the file cannot hold', () => {
    expect(bblToInline(state({ program: 'biber' }), 'utf-8')).toMatchObject({ ok: false, reason: expect.stringMatching(/biblatex.*data/) });
    expect(bblToInline(state({ program: 'citeproc' }), 'utf-8')).toMatchObject({ ok: false, reason: expect.stringMatching(/citation-style-language.*citations as well/) });
    expect(bblToInline(state({ current: false }), 'utf-8')).toMatchObject({ ok: false, reason: expect.stringMatching(/out of date/) });
    expect(bblToInline(state({ files: [] }), 'utf-8')).toMatchObject({ ok: false, reason: expect.stringMatching(/no main\.bbl/) });
    expect(bblToInline(state({ settled: false }), 'utf-8')).toMatchObject({ ok: false, reason: expect.stringMatching(/finished typesetting/) });
    expect(bblToInline(state({ program: null }), 'utf-8')).toMatchObject({ ok: false, reason: expect.stringMatching(/no BibTeX bibliography/) });
    expect(bblToInline(state({ files: [{ name: 'main.bbl', bytes: '\\bibitem{caf\xe9}\n' }] }), 'utf-8')).toMatchObject({ ok: false, reason: expect.stringMatching(/not UTF-8/) });
  });
});
