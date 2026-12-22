/**
 * The `.bib` checks (bib/check.ts) and where the project cites each key (bib/cited.ts), on
 * made-up files in several layouts: each check, its quick fix applied, and files that must give
 * no false alarm (biblatex's fields, `@string`s joined with `#`, entries that inherit through
 * `crossref`).
 */

import { describe, expect, test } from 'vitest';
import { BibChecker, checkBib, citeUsesOf, gatherCitations, scanBib, titleCapitals, type BibCheckOptions, type BibFix, type BibProblem } from '../../src/bib/index.ts';
import { generatedBib } from './fixtures.ts';

const run = (text: string, options: BibCheckOptions = {}): BibProblem[] => checkBib(text, scanBib(text), options);
const codes = (text: string, options: BibCheckOptions = {}): string[] => run(text, options).map((p) => p.code);
const only = (text: string, code: string, options: BibCheckOptions = {}): BibProblem[] => run(text, options).filter((p) => p.code === code);

/** The text after a fix, and where its cursor ends up. */
function applied(text: string, fix: BibFix): { text: string; cursor: number | undefined } {
  let out = text;
  for (const c of [...fix.changes].sort((a, b) => b.from - a.from)) out = out.slice(0, c.from) + c.insert + out.slice(c.to);
  return { text: out, cursor: fix.cursor };
}

const fixOf = (p: BibProblem | undefined, id?: string): BibFix => {
  const f = id ? p?.fixes.find((x) => x.id === id) : p?.fixes[0];
  if (!f) throw new Error(`no fix ${id ?? ''} for ${p?.code}`);
  return f;
};

// ---------------------------------------------------------------- files that are right

/** BibDesk's way: = aligned per entry, braces, no trailing comma. */
const BIBDESK = `%% Made-up references.

@string{jgt = {Journal of Made-up Games}}

@article{nash1950equilibrium,
\tauthor = {Nash, John F.},
\tjournal = jgt # { Letters},
\tmonth = jan,
\ttitle = {Equilibrium Points in {$n$}-Person Games},
\tyear = {1950}}

@book{lewis1969convention,
\tauthor = {Lewis, David},
\tpublisher = {Harvard University Press},
\ttitle = {Convention},
\tyear = {1969}}
`;

/** Zotero with Better BibTeX's way. */
const ZOTERO = `@inproceedings{selten1975reexamination,
  title = {Reexamination of the Perfectness Concept},
  booktitle = {Made-up Proceedings},
  author = {Selten, Reinhard},
  year = {1975},
  pages = {25--55}
}

@phdthesis{harsanyi1959,
  title = {A Bargaining Model},
  author = {Harsanyi, John C.},
  school = {Made-up University},
  year = {1959}
}
`;

/** Quotes, bare numbers, upper-case names, a trailing comma, a one-line entry. */
const QUOTES = `@ARTICLE{turing1936,
    AUTHOR  = "Turing, Alan M.",
    TITLE   = "On Computable Numbers",
    JOURNAL = "Proceedings of a Made-up Society",
    YEAR    = 1936,
}
@MISC{note1, NOTE = "one line", YEAR = 2001}
`;

describe('no false alarms', () => {
  test('BibDesk, Zotero and hand-written layouts give nothing', () => {
    expect(run(BIBDESK)).toEqual([]);
    expect(run(ZOTERO)).toEqual([]);
    expect(run(QUOTES)).toEqual([]);
  });

  test('a generated file of varied entries gives no errors', () => {
    const text = generatedBib(300, 7);
    expect(run(text).filter((p) => p.severity === 'error')).toEqual([]);
  });

  test('biblatex: date stands for year, journaltitle for journal, location and the rest are fields like others', () => {
    const t = `@article{a, author = {Nash, John}, title = {Games}, journaltitle = {Made-up Annals}, date = {1951-09}}
@online{b, author = {Lewis, David}, title = {A Page}, date = {2020}, url = {https://example.org/}}
@thesis{c, author = {Smith, Anna}, title = {T}, type = {phdthesis}, institution = {U}, date = {2001}}
`;
    expect(run(t, { biblatex: true })).toEqual([]);
    // the file's own biblatex fields say biblatex when the document does not say
    expect(run(t)).toEqual([]);
    // read as BibTeX, an article with only a date has no year
    expect(codes(`@article{a, author = {N}, title = {T}, journal = {J}, date = {1951}}`, { biblatex: false })).toEqual(['missing-field']);
  });

  test('biblatex reads journal as journaltitle and school as institution', () => {
    const t = `@article{a, author = {N}, title = {T}, journal = {J}, year = {1950}}\n@phdthesis{b, author = {N}, title = {T}, school = {S}, year = {1990}}\n`;
    expect(run(t, { biblatex: true })).toEqual([]);
  });

  test('a crossref parent gives the fields its children lack; a parent elsewhere gives anything', () => {
    const t = `@inproceedings{child,
  author    = {Nash, John},
  title     = {A Talk},
  crossref  = {proc1950},
}

@proceedings{proc1950,
  title     = {Made-up Proceedings},
  year      = {1950},
}

@inproceedings{orphan,
  author    = {Lewis, David},
  title     = {Another Talk},
  crossref  = {elsewhere},
}
`;
    expect(run(t)).toEqual([]);
  });

  test('@string names joined with #, the months, and the abbreviations of the standard styles are defined', () => {
    const t = `@string{pub = "Made-up"}
@string{press = pub # " Press"}
@book{a, author = {N}, title = {T}, publisher = press, year = 1999, month = dec, note = cacm}
`;
    expect(run(t)).toEqual([]);
  });
});

// ---------------------------------------------------------------- syntax

describe('syntax errors and their fixes', () => {
  test('a comma missing after a value: Add the Comma', () => {
    const t = `@book{a,\n  author = {Lewis, David}\n  title = {Convention},\n  publisher = {P},\n  year = {1969},\n}\n`;
    const [p] = only(t, 'missing-comma');
    expect(p!.severity).toBe('error');
    const after = applied(t, fixOf(p)).text;
    expect(after).toContain('author = {Lewis, David},\n');
    expect(run(after)).toEqual([]);
  });

  test('a comma missing after the key', () => {
    const t = `@misc{a\n  note = {x},\n}\n`;
    const [p] = only(t, 'missing-comma');
    expect(applied(t, fixOf(p)).text).toBe(`@misc{a,\n  note = {x},\n}\n`);
  });

  test('a bare word that is not a number: Put It in Braces', () => {
    const t = `@misc{a, year = 19x0}`;
    const [p] = only(t, 'bad-number');
    expect(applied(t, fixOf(p)).text).toBe(`@misc{a, year = {19x0}}`);
  });

  test('an entry left open is an error, with no fix', () => {
    const p = run(`@misc{a,\n  title = {Unclosed,\n}\n`).find((x) => x.code === 'unclosed-entry');
    expect(p?.severity).toBe('error');
    expect(p?.fixes).toEqual([]);
  });
});

// ---------------------------------------------------------------- keys

describe('duplicate keys', () => {
  test('twice in the file, case ignored: both marked, each naming the other line', () => {
    const t = `@misc{nash1950, note = {a}}\n\n@misc{Nash1950, note = {b}}\n`;
    const ps = only(t, 'duplicate-key');
    expect(ps.map((p) => [p.severity, t.slice(p.from, p.to)])).toEqual([['error', 'nash1950'], ['error', 'Nash1950']]);
    expect(ps[0]!.message).toMatch(/line 3/);
    expect(ps[1]!.message).toMatch(/line 1/);
  });

  test('also in another bibliography the document uses', () => {
    const t = `@misc{lewis1969, note = {a}}\n`;
    const [p] = only(t, 'duplicate-key', { otherKeys: new Map([['lewis1969', 'other.bib']]) });
    expect(p!.message).toMatch(/other\.bib/);
    expect(only(t, 'duplicate-key', { otherKeys: new Map([['nash1950', 'other.bib']]) })).toEqual([]);
  });
});

// ---------------------------------------------------------------- required fields

describe('required fields, and adding one in the file’s layout', () => {
  test('= aligned within the entry: the new field is aligned and goes where the order puts it', () => {
    const t = `@article{nash1950,
  author  = {Nash, John F.},
  title   = {Equilibrium Points},
  year    = {1950},
  pages   = {48--49},
}
`;
    const [p] = only(t, 'missing-field');
    expect(p!.severity).toBe('warning');
    expect(p!.message).toMatch(/“journal”/);
    const f = applied(t, fixOf(p));
    expect(f.text).toBe(`@article{nash1950,
  author  = {Nash, John F.},
  title   = {Equilibrium Points},
  journal = {},
  year    = {1950},
  pages   = {48--49},
}
`);
    expect(f.text.slice(f.cursor! - 1, f.cursor! + 1)).toBe('{}');
    expect(only(f.text, 'empty-field')).toHaveLength(1);
  });

  test('tabs, quotes and capitals, no trailing comma, the brace after the last field', () => {
    const t = `@ARTICLE{a,\n\tTITLE = "Numbers",\n\tAUTHOR = "Turing, Alan",\n\tYEAR = 1936}\n`;
    const f = applied(t, fixOf(only(t, 'missing-field')[0]));
    expect(f.text).toBe(`@ARTICLE{a,\n\tTITLE = "Numbers",\n\tAUTHOR = "Turing, Alan",\n\tJOURNAL = "",\n\tYEAR = 1936}\n`);
    expect(f.text.slice(f.cursor! - 1, f.cursor! + 1)).toBe('""');
  });

  test('appended after the last field, adding the comma it lacks', () => {
    const t = `@book{b,\n  title = {T},\n  publisher = {P},\n  year = {2000}\n}\n`;
    const p = only(t, 'missing-field')[0]!;
    expect(p.message).toMatch(/“author” or “editor”/);
    expect(p.fixes.map((x) => x.title)).toEqual(['Add an Empty “author”', 'Add an Empty “editor”']);
    // author comes before title in the usual order
    expect(applied(t, fixOf(p, 'add-author')).text).toBe(`@book{b,\n  author = {},\n  title = {T},\n  publisher = {P},\n  year = {2000}\n}\n`);
    const u = `@unpublished{u,\n  author = {N},\n  title = {T}\n}\n`;
    expect(applied(u, fixOf(only(u, 'missing-field')[0])).text).toBe(`@unpublished{u,\n  author = {N},\n  title = {T},\n  note = {}\n}\n`);
  });

  test('a one-line entry stays on one line; CRLF line ends are kept', () => {
    const t = `@unpublished{u, author = {N}, title = {T}}`;
    expect(applied(t, fixOf(only(t, 'missing-field')[0])).text).toBe(`@unpublished{u, author = {N}, title = {T}, note = {}}`);
    const c = `@unpublished{u,\r\n  author = {N},\r\n  title = {T},\r\n}\r\n`;
    expect(applied(c, fixOf(only(c, 'missing-field')[0])).text).toBe(`@unpublished{u,\r\n  author = {N},\r\n  title = {T},\r\n  note = {},\r\n}\r\n`);
  });

  test('an entry with no fields at all', () => {
    const t = `@booklet{b,\n}\n`;
    const f = applied(t, fixOf(only(t, 'missing-field')[0])).text;
    expect(f).toBe(`@booklet{b,\n  title = {},\n}\n`);
  });

  test('an empty required field is said to be empty, with no fix', () => {
    const t = `@article{a, author = {N}, title = {T}, journal = {}, year = {1950}}`;
    const [p] = only(t, 'empty-field');
    expect(t.slice(p!.from, p!.to)).toBe('journal = {}');
    expect(p!.fixes).toEqual([]);
  });

  test('a type neither BibTeX nor biblatex knows needs nothing', () => {
    expect(run(`@whatever{a, note = {x}}`)).toEqual([]);
  });
});

// ---------------------------------------------------------------- one field

describe('fields', () => {
  test('a field given twice: the second is marked; Remove when it has its line to itself', () => {
    const t = `@misc{a,\n  title = {One},\n  note = {x},\n  title = {Two},\n}\n`;
    const [p] = only(t, 'field-twice');
    expect(t.slice(p!.from, p!.to)).toBe('title');
    expect(p!.from).toBe(t.lastIndexOf('title'));
    expect(applied(t, fixOf(p)).text).toBe(`@misc{a,\n  title = {One},\n  note = {x},\n}\n`);
    const one = `@misc{a, title = {One}, title = {Two}}`;
    expect(only(one, 'field-twice')[0]!.fixes).toEqual([]);
  });

  test('an @string nothing defines; Write It as Text', () => {
    const t = `@book{a, author = {N}, title = {T}, publisher = Springer, year = 2000}`;
    const [p] = only(t, 'undefined-string');
    expect(p!.severity).toBe('warning');
    expect(applied(t, fixOf(p)).text).toBe(`@book{a, author = {N}, title = {T}, publisher = {Springer}, year = 2000}`);
    // defined in another bibliography of the document
    expect(only(t, 'undefined-string', { otherMacros: new Set(['springer']) })).toEqual([]);
    // defined after its use in this file (biber reads them all first; BibTeX would warn, rarely written so)
    expect(only(`${t}\n@string{Springer = "S"}`, 'undefined-string')).toEqual([]);
  });

  test('names separated by commas: marked, and fixed when each part is a whole name', () => {
    const t = `@misc{a, author = {John Nash, Anna Smith, Bob Lee}}`;
    const [p] = only(t, 'name-commas');
    expect(applied(t, fixOf(p)).text).toBe(`@misc{a, author = {John Nash and Anna Smith and Bob Lee}}`);
    const surnames = `@misc{a, editor = {Nash, J., Smith, A.}}`;
    expect(only(surnames, 'name-commas')[0]!.fixes).toEqual([]);
    for (const fine of ['Nash, John', 'Nash, Jr., John', 'Nash, John and Smith, Anna', 'John Nash and Anna Smith', '{Nash, Smith, and Lee, Inc.}']) {
      expect(only(`@misc{a, author = {${fine}}}`, 'name-commas')).toEqual([]);
    }
  });

  test('probably the same work: the same DOI in two forms, or the same title and year', () => {
    const t = `@misc{a, doi = {10.1000/ABC}, title = {One}}\n@misc{b, doi = {https://doi.org/10.1000/abc}, title = {Two}}\n`;
    const ps = only(t, 'probable-duplicate');
    expect(ps.map((p) => t.slice(p.from, p.to))).toEqual(['a', 'b']);
    expect(ps[0]!.message).toMatch(/“b”.*same DOI/);
    const u = `@misc{a, title = {Equilibrium {Points}}, year = 1950}\n@misc{b, title = {equilibrium points.}, year = {1950}}\n@misc{c, title = {Equilibrium points}, year = 1951}\n`;
    expect(only(u, 'probable-duplicate').map((p) => p.message.match(/“(\w)”/)![1])).toEqual(['b', 'a']);
  });
});

// ---------------------------------------------------------------- hints

describe('hints', () => {
  test('capitals in a title in sentence case: a name is marked; the first word and after a colon are not', () => {
    expect(titleCapitals('Equilibrium points in games of Nash type').map((w) => w.text)).toEqual(['Nash']);
    expect(titleCapitals('Games: A survey of {Nash} equilibria').map((w) => w.text)).toEqual([]);
    expect(titleCapitals('A model of “Bayesian” players').map((w) => w.text)).toEqual(['Bayesian']);
    expect(titleCapitals('The $N$-player game').map((w) => w.text)).toEqual([]);
  });

  test('in title case only acronyms and inner capitals are marked', () => {
    expect(titleCapitals('Equilibrium Points in N-Person Games').map((w) => w.text)).toEqual([]);
    expect(titleCapitals('Equilibrium Points in DNA Games of McKay Type').map((w) => w.text)).toEqual(['DNA', 'McKay']);
  });

  test('the fixes: one word, or every marked word of the title, in one step', () => {
    const t = `@misc{a, title = {Signals and conventions from Lewis to Skyrms}}`;
    const ps = only(t, 'title-capital');
    expect(ps.map((p) => [p.severity, t.slice(p.from, p.to)])).toEqual([['hint', 'Lewis'], ['hint', 'Skyrms']]);
    expect(applied(t, fixOf(ps[1], 'brace-word')).text).toBe(`@misc{a, title = {Signals and conventions from Lewis to {Skyrms}}}`);
    expect(applied(t, fixOf(ps[0], 'brace-title')).text).toBe(`@misc{a, title = {Signals and conventions from {Lewis} to {Skyrms}}}`);
    expect(run(applied(t, fixOf(ps[0], 'brace-title')).text)).toEqual([]);
  });

  test('a page range with one hyphen: Write 12--34', () => {
    const t = `@misc{a, pages = {12-34}}`;
    const [p] = only(t, 'page-hyphen');
    expect(p!.severity).toBe('hint');
    expect(applied(t, fixOf(p)).text).toBe(`@misc{a, pages = {12--34}}`);
    expect(only(`@misc{a, pages = {12--34}}`, 'page-hyphen')).toEqual([]);
    expect(only(`@misc{a, pages = {e1002345}}`, 'page-hyphen')).toEqual([]);
  });

  test('hints: false leaves them out', () => {
    expect(run(`@misc{a, title = {Games of Nash type}, pages = {1-2}}`, { hints: false })).toEqual([]);
  });
});

// ---------------------------------------------------------------- incremental

describe('BibChecker keeps each entry’s verdict', () => {
  test('a check after an edit gives what a fresh check gives', () => {
    const before = generatedBib(200, 3) + `\n@article{x, title = {Games of Nash type}, year = 1950}\n`;
    const checker = new BibChecker();
    checker.check(before, scanBib(before));
    const at = before.indexOf('@article{x');
    const after = `${before.slice(0, at)}@misc{y, pages = {1-2}}\n${before.slice(at).replace('Games of Nash', 'Games of nash')}`;
    expect(checker.check(after, scanBib(after))).toEqual(checkBib(after, scanBib(after)));
  });

  test('positions follow an entry that moved', () => {
    const one = `@misc{a, pages = {1-2}}\n`;
    const checker = new BibChecker();
    const p1 = checker.check(one, scanBib(one));
    const two = `% a comment above\n${one}`;
    const p2 = checker.check(two, scanBib(two));
    expect(p2[0]!.from - p1[0]!.from).toBe(18);
    expect(applied(two, fixOf(p2[0])).text).toBe(`% a comment above\n@misc{a, pages = {1--2}}\n`);
  });
});

// ---------------------------------------------------------------- citations

describe('citations', () => {
  const MAIN = String.raw`\documentclass{article}
\begin{document}
Conventions \cite{lewis1969,nash1950} matter.
% \cite{commented}
See \citep[p.~2]{lewis1969}.
\begin{verbatim}\cite{verbatim}\end{verbatim}
\nocite{*} % and \nocite{*} here is a comment
\end{document}
`;

  test('each citation with its line and snippet; comments and verbatim cite nothing', () => {
    const uses = citeUsesOf(MAIN, 'main.tex');
    expect(uses.map((u) => [u.key, u.line])).toEqual([['lewis1969', 3], ['nash1950', 3], ['lewis1969', 5], ['*', 7]]);
    expect(uses[0]!.snippet).toBe('Conventions \\cite{lewis1969,nash1950} matter.');
    expect(uses[0]!.file).toBe('main.tex');
  });

  test('gathered by key, \\nocite{*} apart', () => {
    const c = gatherCitations([citeUsesOf(MAIN, 'main.tex'), citeUsesOf('\\cite{nash1950}', 'ch1.tex')]);
    expect(c.byKey.get('nash1950')!.map((u) => `${u.file}:${u.line}`)).toEqual(['main.tex:3', 'ch1.tex:1']);
    expect(c.byKey.get('lewis1969')).toHaveLength(2);
    expect(c.star.map((u) => u.line)).toEqual([7]);
    expect(c.byKey.has('commented')).toBe(false);
  });

  test('a long line is cut round the citation', () => {
    const line = `${'word '.repeat(30)}\\cite{k}${' more'.repeat(30)}`;
    const [u] = citeUsesOf(line, 'a.tex');
    expect(u!.snippet.startsWith('…')).toBe(true);
    expect(u!.snippet.endsWith('…')).toBe(true);
    expect(u!.snippet).toContain('\\cite{k}');
  });
});
