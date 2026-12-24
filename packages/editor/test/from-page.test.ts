/**
 * From a drag over the typeset pages to the same words in the source (src/from-page.ts, docs/08 §6).
 * Each sample is a source and the text its pages show, line by line, with the source line SyncTeX
 * gives each page line (0: none, as for a page number). The expected selection is written out by
 * hand. The random test of many drags is from-page-random.test.ts.
 */
import { ChangeSet, Text } from '@codemirror/state';
import { describe, expect, test } from 'vitest';
import { fileOfPageText, findInSource, findSince, type PageText } from '../src/from-page.ts';

const R = String.raw;

/** A page line: the source line SyncTeX gives it (0: none), its text, its file. */
type PageLine = readonly [line: number, text: string, file?: string];

interface Highlight {
  /** The highlight begins at this text of the page (the `fromNth` time it appears, from 0) … */
  from: string;
  fromNth?: number;
  /** … and ends with this one, after it (default: `from` itself). */
  to?: string;
  toNth?: number;
  backward?: boolean;
}

function nth(text: string, what: string, n: number, start = 0): number {
  let at = text.indexOf(what, start);
  for (let k = 0; k < n && at >= 0; k++) at = text.indexOf(what, at + 1);
  if (at < 0) throw new Error(`the page has no “${what}” (${n})`);
  return at;
}

function pageText(lines: readonly PageLine[], h: Highlight, version = 0): PageText {
  let text = '';
  const places: PageText['places'][number][] = [];
  for (const [line, t, file = 'main.tex'] of lines) {
    if (line > 0) places.push({ from: text.length, to: text.length + t.length, file, line, version });
    text += `${t}\n`;
  }
  const from = nth(text, h.from, h.fromNth ?? 0);
  const last = h.to ?? h.from;
  const to = nth(text, last, h.toNth ?? 0, h.to === undefined ? from : from) + last.length;
  return { text, places, from, to, backward: h.backward ?? false };
}

const lineNow = (line: number): number => line;

/** The selected source, with how it was found (`lines`: whole lines); null: nothing. */
function select(source: string, lines: readonly PageLine[], h: Highlight, map: (line: number) => number = lineNow): { text: string; kind: string; from: number; to: number } | null {
  const found = findInSource(source, pageText(lines, h), 'main.tex', map);
  return found ? { text: source.slice(found.from, found.to), kind: found.kind, from: found.from, to: found.to } : null;
}

/** As `select`, and the words were found. */
function words(source: string, lines: readonly PageLine[], h: Highlight): string {
  const r = select(source, lines, h);
  expect(r?.kind).toBe('words');
  return r!.text;
}

// ---------------------------------------------------------------- the paragraph most samples use

const PAPER = R`\documentclass{article}
\begin{document}
Village bakers learn their craft from aunts and uncles \parencite{kim2019, lee2020}. The rise was
small, \textit{M} = 3.42, $p < .001$, in the \textit{Journal of Rye Bread} published last year.
\end{document}
`;
const PAPER_PAGE: PageLine[] = [
  [3, 'Village bakers learn their craft from aunts and uncles (Kim, 2019; Lee, 2020). The rise was'],
  [4, 'small, M = 3.42, p < .001, in the Journal of Rye Bread published last year.'],
  [0, '1'],
];

describe('characters that stand in the source as they are (6a)', () => {
  test('a word, half a word, one letter', () => {
    expect(words(PAPER, PAPER_PAGE, { from: 'uncles' })).toBe('uncles');
    expect(words(PAPER, PAPER_PAGE, { from: 'illag' })).toBe('illag');
    expect(words(PAPER, PAPER_PAGE, { from: 'g', to: 'g' })).toBe('g');
    expect(words(PAPER, PAPER_PAGE, { from: 'craft' })).toBe('craft');
  });

  test('from the middle of one word to the middle of another, over two source lines', () => {
    expect(words(PAPER, PAPER_PAGE, { from: 'ise was', to: 'sma' })).toBe('ise was\nsma');
  });

  test('a drag backwards selects the same', () => {
    expect(words(PAPER, PAPER_PAGE, { from: 'aunts', to: 'uncles', backward: true })).toBe('aunts and uncles');
  });

  const SIGNS = R`\documentclass{article}
\begin{document}
Rates rose by 5\% \& fell --- from 10--12 ` + '``high\'\'' + R` levels~of na\"ive hope\ldots{} Prices: \$4, item \#2, a\_b, caf\'{e} and \LaTeX.
\end{document}
`;
  const SIGNS_PAGE: PageLine[] = [
    [3, 'Rates rose by 5% & fell — from 10–12 “high” levels of naïve hope... Prices: $4, item #2,'],
    [3, 'a_b, café and LATEX.'],
  ];

  test('a sign that is written in another way is taken whole', () => {
    expect(words(SIGNS, SIGNS_PAGE, { from: '5%' })).toBe(R`5\%`);
    expect(words(SIGNS, SIGNS_PAGE, { from: '%' })).toBe(R`\%`);
    expect(words(SIGNS, SIGNS_PAGE, { from: '& fell —' })).toBe(R`\& fell ---`);
    expect(words(SIGNS, SIGNS_PAGE, { from: '0–1' })).toBe('0--1');
    expect(words(SIGNS, SIGNS_PAGE, { from: '“high”' })).toBe('``high\'\'');
    expect(words(SIGNS, SIGNS_PAGE, { from: 'levels of na' })).toBe('levels~of na');
    expect(words(SIGNS, SIGNS_PAGE, { from: 'ïve' })).toBe(R`\"ive`);
    expect(words(SIGNS, SIGNS_PAGE, { from: 'hope...' })).toBe(R`hope\ldots`);
    expect(words(SIGNS, SIGNS_PAGE, { from: '$4' })).toBe(R`\$4`);
    expect(words(SIGNS, SIGNS_PAGE, { from: '#2,', to: 'a_b' })).toBe(R`\#2,` + ' ' + R`a\_b`);
    expect(words(SIGNS, SIGNS_PAGE, { from: 'café' })).toBe(R`caf\'{e}`);
    expect(words(SIGNS, SIGNS_PAGE, { from: 'LATEX' })).toBe(R`\LaTeX`);
  });

  test('a word that TeX broke with a hyphen at the end of a line', () => {
    const src = 'Apprentices consider information carefully before they pass it along to others.\n';
    const page: PageLine[] = [
      [1, 'Apprentices consider infor-'],
      [1, 'mation carefully before they pass it along to others.'],
    ];
    expect(words(src, page, { from: 'infor-', to: 'mation' })).toBe('information');
    expect(words(src, page, { from: 'for-', to: 'mat' })).toBe('format');
  });

  test('a real hyphen at the end of a line stays', () => {
    const src = 'They filled in a self-made chart about the loaves they baked.\n';
    const page: PageLine[] = [
      [1, 'They filled in a self-'],
      [1, 'made chart about the loaves they baked.'],
    ];
    expect(words(src, page, { from: 'self-', to: 'made' })).toBe('self-made');
  });
});

describe('an edge in what a command makes takes the whole command (6b)', () => {
  test('a citation, from inside it to the end of a sentence', () => {
    expect(words(PAPER, PAPER_PAGE, { from: 'Lee', to: 'The rise was' })).toBe(R`\parencite{kim2019, lee2020}. The rise was`);
    expect(words(PAPER, PAPER_PAGE, { from: '2019' })).toBe(R`\parencite{kim2019, lee2020}`);
    expect(words(PAPER, PAPER_PAGE, { from: 'uncles', to: '(Kim' })).toBe(R`uncles \parencite{kim2019, lee2020}`);
  });

  test('a formula, with its dollar signs', () => {
    expect(words(PAPER, PAPER_PAGE, { from: 'p < .001' })).toBe('$p < .001$');
    expect(words(PAPER, PAPER_PAGE, { from: '001' })).toBe('$p < .001$');
    expect(words(PAPER, PAPER_PAGE, { from: '3.42', to: 'p' })).toBe('3.42, $p < .001$');
  });

  const DOC = R`\documentclass{article}
\begin{document}
\section{Method}
\label{sec:method}
We baked two batches.\footnote{Run in a stone oven in 2025.} See Table~\ref{tab:one} for details.
\begin{itemize}
\item Loaves were crisp.
\item Rolls were not. % a comment of mine
\end{itemize}
\end{document}
`;
  const DOC_PAGE: PageLine[] = [
    [3, '1 Method'],
    [5, 'We baked two batches.1 See Table 3 for details.'],
    [7, '• Loaves were crisp.'],
    [8, '• Rolls were not.'],
    [5, '1Run in a stone oven in 2025.'],
    [0, '1'],
  ];

  test('the number of a heading', () => {
    expect(words(DOC, DOC_PAGE, { from: '1 Method' })).toBe(R`\section{Method}`);
    expect(words(DOC, DOC_PAGE, { from: 'Method' })).toBe('Method');
  });

  test('a number from \\ref', () => {
    expect(words(DOC, DOC_PAGE, { from: 'Table 3' })).toBe(R`Table~\ref{tab:one}`);
    expect(words(DOC, DOC_PAGE, { from: '3 for' })).toBe(R`\ref{tab:one} for`);
  });

  test('a footnote mark, and words inside the footnote', () => {
    expect(words(DOC, DOC_PAGE, { from: 'batches.1' })).toBe(R`batches.\footnote{Run in a stone oven in 2025.}`);
    expect(words(DOC, DOC_PAGE, { from: 'in a stone' })).toBe('in a stone');
  });

  test('the mark of a list', () => {
    expect(words(DOC, DOC_PAGE, { from: '• Loaves' })).toBe(R`\item Loaves`);
    expect(words(DOC, DOC_PAGE, { from: 'crisp.', to: '• Rolls' })).toBe('crisp.\n\\item Rolls');
  });

  test('a symbol', () => {
    const src = R`Pick \checkmark{} where it applies, and \LaTeXe{} is what we used.` + '\n';
    const page: PageLine[] = [[1, 'Pick ✓ where it applies, and LATEX2ε is what we used.']];
    expect(words(src, page, { from: '✓' })).toBe(R`\checkmark{}`.slice(0, -2));
    expect(words(src, page, { from: 'Pick', to: '✓' })).toBe(R`Pick \checkmark`);
  });

  test('a quotation mark of \\enquote', () => {
    const src = R`They called it \enquote{sour dough} again and again.` + '\n';
    const page: PageLine[] = [[1, 'They called it “sour dough” again and again.']];
    expect(words(src, page, { from: 'sour dough' })).toBe('sour dough');
    expect(words(src, page, { from: '“sour' })).toBe(R`\enquote{sour dough}`);
    expect(words(src, page, { from: 'it “', to: '”' })).toBe(R`it \enquote{sour dough}`);
  });
});

describe('the edges go outward over what prints nothing, to balance the braces (6c)', () => {
  test('the brief’s own example', () => {
    expect(words(PAPER, PAPER_PAGE, { from: 'Journal of Rye', to: 'published' })).toBe(R`\textit{Journal of Rye Bread} published`);
    expect(words(PAPER, PAPER_PAGE, { from: 'in the', to: 'Rye Bread' })).toBe(R`in the \textit{Journal of Rye Bread}`);
    expect(words(PAPER, PAPER_PAGE, { from: 'M = 3.42' })).toBe(R`\textit{M} = 3.42`);
  });

  test('inside the braces nothing is added', () => {
    expect(words(PAPER, PAPER_PAGE, { from: 'Journal of Rye Bread' })).toBe('Journal of Rye Bread');
    expect(words(PAPER, PAPER_PAGE, { from: 'Rye' })).toBe('Rye');
  });

  test('when more that prints would have to be taken, the edges stay', () => {
    expect(words(PAPER, PAPER_PAGE, { from: 'Bread', to: 'published' })).toBe('Bread} published');
  });

  test('nested commands and a bare group', () => {
    const src = R`Say \textbf{\textit{very} loud} things {\em here today} now.` + '\n';
    const page: PageLine[] = [[1, 'Say very loud things here today now.']];
    expect(words(src, page, { from: 'very', to: 'things' })).toBe(R`\textbf{\textit{very} loud} things`);
    expect(words(src, page, { from: 'here', to: 'now' })).toBe(R`{\em here today} now`);
    // closing \textit alone would not balance, and \textbf would take “loud”: the edges stay
    expect(words(src, page, { from: 'Say', to: 'very' })).toBe(R`Say \textbf{\textit{very`);
  });

  test('a piece that may print anything takes only as much as such a piece prints', () => {
    // the footnote is set below the list: the words before it on the page are not beside it in the source
    const src = R`We baked two batches.\footnote{Run in a stone oven in 2025.} Then came the list.
\begin{itemize}
\item Loaves were crisp and praised by nearly everyone.
\item Rolls were not.
\end{itemize}
`;
    const page: PageLine[] = [
      [1, 'We baked two batches.1 Then came the list.'],
      [3, '• Loaves were crisp and praised by nearly everyone.'],
      [4, '• Rolls were not.'],
      [1, '1Run in a stone oven in 2025.'],
    ];
    expect(words(src, page, { from: 'in a stone' })).toBe('in a stone');
    expect(words(src, page, { from: 'stone' })).toBe('stone');
  });

  test('a heading that prints no number of its own goes with its words', () => {
    const src = R`\documentclass[man]{apa7}
\begin{document}
The first part ends here.

\section{Flour Choices}

Hearths remain a central feature.
\end{document}
`;
    const page: PageLine[] = [
      [3, 'The first part ends here.'],
      [5, 'Flour Choices'],
      [7, 'Hearths remain a central feature.'],
    ];
    expect(words(src, page, { from: 'Choices', to: 'Hearths' })).toBe('Choices}\n\nHearths');
    expect(words(src, page, { from: 'Flour', to: 'Hearths' })).toBe('\\section{Flour Choices}\n\nHearths');
  });
});

describe('comments, line breaks and labels between the edges are inside (6d)', () => {
  test('a comment and a label', () => {
    const src = 'One sentence ends here. % TODO: check\n\\label{p:one}Another one begins\nhere and goes on.\n';
    const page: PageLine[] = [
      [1, 'One sentence ends here. Another one begins'],
      [3, 'here and goes on.'],
    ];
    expect(words(src, page, { from: 'ends here.', to: 'and goes' })).toBe('ends here. % TODO: check\n\\label{p:one}Another one begins\nhere and goes');
  });
});

describe('the same phrase twice (what decides)', () => {
  const src = R`In the first bake the effect of oven heat was small but clear. In the second bake the effect of oven heat was large and robust.` + '\n';
  const page: PageLine[] = [
    [1, 'In the first bake the effect of oven heat was small but clear. In the second bake the'],
    [1, 'effect of oven heat was large and robust.'],
  ];
  test('in one long line', () => {
    const second = select(src, page, { from: 'oven heat', fromNth: 1 });
    expect(second?.from).toBe(src.lastIndexOf('oven heat'));
    const first = select(src, page, { from: 'oven heat' });
    expect(first?.from).toBe(src.indexOf('oven heat'));
    const whole = select(src, page, { from: 'the effect', fromNth: 0, to: 'small' });
    expect(whole?.from).toBe(src.indexOf('the effect'));
  });

  test('hard-wrapped, the line tells them apart too', () => {
    const wrapped = 'We say it again.\nWe say it again.\nWe say it again.\n';
    const page3: PageLine[] = [
      [1, 'We say it again.'],
      [2, 'We say it again.'],
      [3, 'We say it again.'],
    ];
    expect(select(wrapped, page3, { from: 'say', fromNth: 1 })?.from).toBe(wrapped.indexOf('say', 17));
  });
});

describe('Korean', () => {
  const KO = R`\documentclass{article}
\usepackage{kotex}
\begin{document}
제빵사는 부모와 친구를 통해 기술을 배운다 \parencite{kim2019}. 효과는 \textbf{매우} 작았다.
\end{document}
`;
  const KO_PAGE: PageLine[] = [
    [4, '제빵사는 부모와 친구를 통해 기술을 배운다 (Kim, 2019). 효과는 매우 작'],
    [4, '았다.'],
  ];

  test('words, part of a word, a command around one', () => {
    expect(words(KO, KO_PAGE, { from: '친구를 통해' })).toBe('친구를 통해');
    expect(words(KO, KO_PAGE, { from: '모와 친' })).toBe('모와 친');
    expect(words(KO, KO_PAGE, { from: '매우 작', to: '았다' })).toBe(R`\textbf{매우} 작았다`);
  });

  test('a source in decomposed Hangul', () => {
    const nfd = KO.normalize('NFD');
    const r = findInSource(nfd, pageText(KO_PAGE, { from: '친구를' }), 'main.tex', lineNow);
    expect(r && nfd.slice(r.from, r.to)).toBe('친구를'.normalize('NFD'));
  });
});

describe('a paragraph over a page break', () => {
  const src = R`\documentclass{article}
\begin{document}
A stone oven keeps its warmth for hours, so the village can fill it with loaves long after the fire has died.
\end{document}
`;
  const page: PageLine[] = [
    [3, 'A stone oven keeps its warmth for hours, so the'],
    [0, '1'],
    [0, 'RUNNING HEAD 2'],
    [3, 'village can fill it with loaves long after the fire has died.'],
  ];
  test('the page number and the running head are passed over', () => {
    expect(words(src, page, { from: 'warmth', to: 'fill' })).toBe('warmth for hours, so the village can fill');
    expect(words(src, page, { from: 'so the', to: 'village' })).toBe('so the village');
  });

  test('a drag that begins on the page number or the running head selects nothing (10)', () => {
    const p = pageText(page, { from: '1', to: 'fill' });
    expect(fileOfPageText(p)).toBeNull();
    expect(findInSource(src, p, 'main.tex', lineNow)).toBeNull();
    expect(select(src, page, { from: 'RUNNING', to: 'fill' })).toBeNull();
    // going backwards, the drag begins at its end
    expect(select(src, page, { from: 'warmth', to: 'HEAD 2', backward: true })).toBeNull();
  });

  test('one that only ends there takes what comes before (10)', () => {
    expect(words(src, page, { from: 'warmth', to: 'RUNNING' })).toBe('warmth for hours, so the');
    expect(words(src, page, { from: '1', to: 'loaves', backward: true })).toBe('village can fill it with loaves');
  });
});

describe('a text edited since the page was made (7)', () => {
  const src = R`\documentclass{article}
\begin{document}
A new first paragraph, added after the page was made, with its own words.

Another new one.

The quick brown fox jumps over the lazy dog near the old stone bridge.
\end{document}
`;
  const page: PageLine[] = [[3, 'The quick brown fox jumps over the lazy dog near the old stone bridge.']];
  test('the words are looked for from the line carried through the edits', () => {
    const r = select(src, page, { from: 'brown fox', to: 'lazy' }, (line) => (line === 3 ? 7 : line));
    expect(r).toMatchObject({ kind: 'words', text: 'brown fox jumps over the lazy' });
  });

  test('a word changed inside the range does not move the edges', () => {
    const changed = src.replace('jumps over', 'leaps over');
    const r = select(changed, page, { from: 'brown', to: 'dog' }, () => 7);
    expect(r?.text).toBe('brown fox leaps over the lazy dog');
  });
});

describe('words that are not found (8)', () => {
  const src = R`\documentclass{article}
\newenvironment{finding}{\textbf{Key finding:} }{}
\begin{document}
Some words stand before it here.

\begin{finding}
Crust was darker among loaves.
\end{finding}

And some words stand after it.
\end{document}
`;
  const page: PageLine[] = [
    [4, 'Some words stand before it here.'],
    [6, 'Key finding: Crust was darker among loaves.'],
    [10, 'And some words stand after it.'],
  ];
  test('whole lines, from the first line to the last that SyncTeX gives', () => {
    expect(select(src, page, { from: 'Key finding', to: 'loaves' })).toMatchObject({ kind: 'lines', text: R`\begin{finding}` });
  });

  test('a first letter that happens to stand before the words that follow is not the edge', () => {
    // (the “K” of “Key” is not the “k” of “walk”, though the words after it follow that one)
    const walk = R`\documentclass{article}
\newenvironment{finding}{\textbf{Key finding:} }{}
\begin{document}
A long walk begins once more.

\begin{finding}
Crust was darker among loaves than among rolls.
\end{finding}
\end{document}
`;
    const shown: PageLine[] = [
      [4, 'A long walk begins once more.'],
      [7, 'Key finding: Crust was darker among loaves than among rolls.'],
    ];
    expect(select(walk, shown, { from: 'Key finding', to: 'than among' })).toMatchObject({ kind: 'lines' });
  });

  test('a macro’s words at one end are not taken for a citation’s far away', () => {
    const src = R`\documentclass{article}
\usepackage[round]{natbib}
\newenvironment{finding}{\textbf{Key finding:} }{}
\begin{document}

\section{Introduction}
Village bakers learn their craft from aunts and uncles at home \citep{kim2019}. The rise was
small in the journal published last year.

At night the youngest one looks it up again, alone, and finds that the picture was far older.
Months later the same picture returns with a new caption, and the whole walk begins once more.

\begin{finding}
Crust was darker among loaves than among rolls.
\end{finding}

\end{document}
`;
    const shown: PageLine[] = [
      [6, '1 Introduction'],
      [7, 'Village bakers learn their craft from aunts and uncles at home (Kim, 2019). The rise was'],
      [8, 'small in the journal published last year.'],
      [0, '1'],
      [10, 'At night the youngest one looks it up again, alone, and finds that the picture was far older.'],
      [11, 'Months later the same picture returns with a new caption, and the whole walk begins once more.'],
      [13, 'Key finding:'],
      [14, 'Crust was darker among loaves than among rolls.'],
    ];
    expect(select(src, shown, { from: 'Key finding', to: 'than among' })).toMatchObject({ kind: 'lines' });
  });
});

describe('pages that show the source in another order', () => {
  const src = R`\documentclass{article}
\title{Crust Colour and the Heat of Village Hearths}
\newcommand{\keywords}[1]{Keywords: #1}
\begin{document}
\keywords{rye flour, sourdough, long proofing}
\maketitle
Young bakers weigh what their teachers hand them\footnote{The flour came from two kinds of grain.} and pass it on to others.
\end{document}
`;
  // the keywords' page, then the title printed again: the title stands before them in the source
  const titled: PageLine[] = [
    [5, 'Keywords: rye flour, sourdough, long proofing'],
    [0, '2'],
    [6, 'Crust Colour and the Heat of Village Hearths'],
  ];
  // a footnote's text at the page's foot stands before the words after its mark
  const noted: PageLine[] = [
    [7, 'Young bakers weigh what their teachers hand them1 and pass it on to others.'],
    [7, '1The flour came from two kinds of grain.'],
  ];

  test('the part where the drag began, as far as the source follows the pages', () => {
    expect(select(src, titled, { from: 'sourdough', to: 'Colour' })).toMatchObject({ kind: 'part', text: 'sourdough, long proofing' });
    expect(select(src, noted, { from: 'pass', to: 'kinds' })).toMatchObject({ kind: 'part', text: 'pass it on to others.' });
  });

  test('a drag backwards keeps the part it began in', () => {
    expect(select(src, titled, { from: 'sourdough', to: 'Colour', backward: true })).toMatchObject({ kind: 'part', text: 'Crust Colour' });
    expect(select(src, noted, { from: 'pass', to: 'kinds', backward: true })).toMatchObject({ kind: 'part', text: R`\footnote{The flour came from two kinds of grain.}` });
  });

  test('a drag in the order of the source is left alone', () => {
    expect(select(src, noted, { from: 'weigh', to: 'others' })).toMatchObject({ kind: 'words', text: R`weigh what their teachers hand them\footnote{The flour came from two kinds of grain.} and pass it on to others` });
  });
});

describe('two files (9)', () => {
  const lines: PageLine[] = [
    [1, 'The end of the introduction sits here.', 'intro.tex'],
    [3, 'The method follows in the main file.', 'main.tex'],
  ];
  const intro = 'The end of the introduction sits here.\n';
  const main = R`\documentclass{article}
\begin{document}\input{intro}
The method follows in the main file.
\end{document}
`;

  test('the file where the drag began, and the other named', () => {
    expect(fileOfPageText(pageText(lines, { from: 'introduction', to: 'method' }))).toEqual({ file: 'intro.tex', other: 'main.tex' });
    expect(fileOfPageText(pageText(lines, { from: 'introduction', to: 'method', backward: true }))).toEqual({ file: 'main.tex', other: 'intro.tex' });
    expect(fileOfPageText(pageText(lines, { from: 'method' }))).toEqual({ file: 'main.tex', other: null });
  });

  test('up to the last highlighted character that comes from it', () => {
    const p = pageText(lines, { from: 'introduction', to: 'method' });
    const a = findInSource(intro, p, 'intro.tex', lineNow)!;
    expect(intro.slice(a.from, a.to)).toBe('introduction sits here.');
    const q = pageText(lines, { from: 'introduction', to: 'method', backward: true });
    const b = findInSource(main, q, 'main.tex', lineNow)!;
    expect(main.slice(b.from, b.to)).toBe('The method');
  });

  test('through another file and back: the \\input is inside the range, and no other file is named', () => {
    const mid = 'A sentence that a second file holds, long enough to have words of its own.\n';
    const around = R`\documentclass{article}
\begin{document}
Before the other file stands this line.
\input{mid}
After the other file stands that line.
\end{document}
`;
    const across: PageLine[] = [
      [3, 'Before the other file stands this line.', 'main.tex'],
      [1, 'A sentence that a second file holds, long enough to have words of its own.', 'mid.tex'],
      [5, 'After the other file stands that line.', 'main.tex'],
    ];
    const h = { from: 'stands this', to: 'that line' };
    expect(fileOfPageText(pageText(across, h))).toEqual({ file: 'main.tex', other: null });
    for (const backward of [false, true]) {
      const found = findInSource(around, pageText(across, { ...h, backward }), 'main.tex', lineNow)!;
      expect(found.kind).toBe('words');
      expect(around.slice(found.from, found.to)).toBe(around.slice(around.indexOf('stands this'), around.indexOf('that line') + 'that line'.length));
    }
    expect(mid).toContain('second file');
  });
});

describe('text with no place of its own in the project’s files (10)', () => {
  const src = R`\documentclass{article}
\begin{document}
\tableofcontents
Body text about the effects of oven heat among young loaves.
\includegraphics[width=2cm]{figure}

\printbibliography
\end{document}
`;
  const nothing = (lines: PageLine[], from: string): void => {
    const p = pageText(lines, { from });
    const at = fileOfPageText(p);
    if (at) expect(findInSource(src, p, at.file, lineNow)).toBeNull();
    else expect(at).toBeNull();
  };

  test('a running head and a page number', () => {
    nothing([[0, 'RUNNING HEAD 3']], 'RUNNING');
    nothing([[0, '12']], '12');
  });

  test('an entry of the reference list, typeset where the list is printed', () => {
    nothing([[7, 'Kim, J. (2019). The effects of oven heat among young loaves.']], 'oven heat');
  });

  test('an entry of the reference list, under the line TeX had read on to after \\printbibliography', () => {
    // (biblatex looks for an option: the entries have the next line, blank or not)
    const later = R`\documentclass{article}
\begin{document}
Body text about the effects of oven heat among young loaves.

\printbibliography

% the tables
\begin{table}
\caption{The effects of oven heat by group}
\end{table}
\appendix
\end{document}
`;
    for (const line of [6, 7]) {
      const p = pageText([[line, 'Kim, J. (2019). The effects of oven heat among young loaves.']], { from: 'oven heat' });
      expect(findInSource(later, p, 'main.tex', lineNow), `line ${line}`).toBeNull();
    }
    // the last paragraph before the list keeps its place
    expect(words(later, [[4, 'Body text about the effects of oven heat among young loaves.']], { from: 'oven heat' })).toBe('oven heat');
  });

  test('an entry of the reference list under a heading that follows it', () => {
    const appendix = R`\documentclass{article}
\begin{document}
Body text about the effects of oven heat among young loaves.

\printbibliography
\section{Materials}
The materials were these.
\end{document}
`;
    const p = pageText([[6, 'Lee, A. (2020). Millers and the choice of flour in bakeries.']], { from: 'choice of flour' });
    expect(findInSource(appendix, p, 'main.tex', lineNow)).toBeNull();
  });

  test('an entry of the reference list from a generated file', () => {
    nothing([[4, '[1] J. Kim. The effects of oven heat.', 'main.bbl']], 'oven heat');
  });

  test('the table of contents', () => {
    nothing([[3, '1 Introduction . . . . . 2']], 'Introduction');
    nothing([[1, '1 Introduction . . . . . 2', 'main.toc']], 'Introduction');
  });

  test('the text of a picture', () => {
    nothing([[5, 'Heat of the hearth']], 'Heat');
  });

  test('a file of the TeX installation', () => {
    nothing([[10, 'Some text a package writes.', '/texmf/tex/latex/x/x.sty']], 'package');
  });

  test('a drag from the body into the reference list selects the body', () => {
    const lines: PageLine[] = [
      [4, 'Body text about the effects of oven heat among young loaves.'],
      [7, 'References'],
      [7, 'Kim, J. (2019). Bread.'],
    ];
    expect(words(src, lines, { from: 'oven heat', to: 'Kim' })).toBe('oven heat among young loaves.');
  });
});

describe('the title page', () => {
  const src = R`\documentclass[man]{apa7}
\title{Crust Colour and the Heat of Village Hearths}
\author{Masked for Review}
\abstract{Using village baking logs, we asked how oven temperature changes the crust.}
\keywords{baking logs, crust}
\begin{document}
\maketitle

Village bakeries keep very old habits of their own.
\end{document}
`;
  const page: PageLine[] = [
    [7, 'Abstract'],
    [7, 'Using village baking logs, we asked how oven'],
    [7, 'temperature changes the crust.'],
    [7, 'Keywords: baking logs, crust'],
  ];
  test('the abstract and keywords are found in the preamble', () => {
    expect(words(src, page, { from: 'village baking logs' })).toBe('village baking logs');
    expect(words(src, page, { from: 'asked', to: 'temperature' })).toBe('asked how oven temperature');
    expect(words(src, page, { from: 'logs, crust' })).toBe('logs, crust');
  });
});

describe('ConTeXt and plain TeX (11)', () => {
  test('ConTeXt', () => {
    const src = R`\starttext
\section{Start}
A {\bf bold} claim stands here \cite[kim] and more.
\stoptext
`;
    const page: PageLine[] = [[3, 'A bold claim stands here (Kim) and more.']];
    expect(words(src, page, { from: 'bold claim' })).toBe(R`{\bf bold} claim`);
    expect(words(src, page, { from: 'claim', to: 'more' })).toBe(R`claim stands here \cite[kim] and more`);
  });

  test('plain TeX', () => {
    const src = R`\noindent The {\it first} thing to say is short.
\bye
`;
    const page: PageLine[] = [[1, 'The first thing to say is short.']];
    expect(words(src, page, { from: 'first thing' })).toBe(R`{\it first} thing`);
  });
});

/** The 1-based line of the first line of `source` that holds `what`. */
const lineOf = (source: string, what: string): number => source.split('\n').findIndex((l) => l.includes(what)) + 1;

describe('the title page: its words stand far above', () => {
  // an apa7 preamble: the abstract 70 lines above \maketitle, its sentence again after it
  const sentence = 'Stone ovens keep their warmth for hours, so a village can bake long after the fire has died.';
  const src = [
    '\\documentclass[man]{apa7}',
    '\\title{Heat in Village Ovens}',
    `\\abstract{Many bakers share one oven. ${sentence} We asked forty of them.}`,
    ...Array.from({ length: 70 }, (_, i) => `\\usepackage{p${i}}`),
    '\\begin{document}',
    '\\maketitle',
    '',
    '\\section{Introduction}',
    `${sentence} Nobody had measured it.`,
    '\\end{document}',
    '',
  ].join('\n');
  // SyncTeX gives every word of the abstract page the line of \maketitle
  const made = lineOf(src, '\\maketitle');
  const page: PageLine[] = [
    [made, 'Abstract'],
    [made, 'Many bakers share one oven. Stone ovens keep their'],
    [made, 'warmth for hours, so a village can bake long after the'],
    [made, 'fire has died. We asked forty of them.'],
  ];

  test('a drag on the abstract page selects the abstract, not its sentence after \\maketitle', () => {
    expect(select(src, page, { from: 'Stone ovens', to: 'has died.' })).toMatchObject({ kind: 'words', text: sentence, from: src.indexOf(sentence) });
    expect(select(src, page, { from: 'village' })).toMatchObject({ kind: 'words', from: src.indexOf('village') });
    expect(select(src, page, { from: 'village', backward: true })).toMatchObject({ kind: 'words', from: src.indexOf('village') });
  });
});

describe('never far beyond the highlight', () => {
  // paragraphs that differ, so that each has one place
  const WHO = ['The miller', 'A teacher', 'The baker', 'Our neighbour', 'The oldest aunt', 'A young farmer', 'The village priest', 'My uncle'];
  const DID = ['weighed', 'sifted', 'carried', 'counted', 'stored'];
  const WHAT = ['the rye flour', 'five sacks of wheat', 'the morning loaves', 'a blue ledger', 'the salt jar', 'some dry firewood', 'the sourdough crock'];
  const para = (n: number): string => `${WHO[n % 8]} ${DID[n % 5]} ${WHAT[n % 7]} on day ${n} of the long harvest month, and then wrote down how warm the floor of the oven had been.`;
  const paragraphs = (from: number, to: number): string[] => Array.from({ length: to - from + 1 }, (_, i) => [para(from + i), '']).flat();

  // a figure near the top of the source, which the pages show much later
  const floated = ['\\documentclass{article}', '\\begin{document}', para(1), '', '\\begin{figure}[t]', '\\caption{An oven and its loaves in the morning.}', '\\end{figure}', '', ...paragraphs(2, 40), '\\end{document}', ''].join('\n');
  const later: PageLine[] = [
    [lineOf(floated, '\\caption'), 'Figure 1: An oven and its loaves in the morning.'],
    [lineOf(floated, 'on day 31 '), para(31).slice(0, 60)],
    [lineOf(floated, 'on day 31 '), para(31).slice(60)],
  ];

  // (the drags are over 60 characters: of shorter ones, the far end is taken near the near one)
  test('an end in a float set far from where it stands: only the part where the drag began', () => {
    expect(select(floated, later, { from: 'loaves', to: 'oven had' })).toMatchObject({ kind: 'part', text: 'loaves in the morning.' });
    const back = select(floated, later, { from: 'loaves', to: 'oven had', backward: true })!;
    expect(back).toMatchObject({ kind: 'part' });
    expect(back.from).toBeGreaterThanOrEqual(floated.indexOf(para(31)));
  });

  // words no source has (the labels of two environments), with 40 paragraphs between them
  const far = ['\\documentclass{article}', '\\newenvironment{finding}{\\textbf{Key finding:} }{}', '\\newenvironment{caveat}{\\textbf{One caveat:} }{}', '\\begin{document}', '\\begin{finding}', 'Crust was darker among loaves.', '\\end{finding}', '', ...paragraphs(1, 40), '\\begin{caveat}', 'The oven of the east lane cooled fast.', '\\end{caveat}', '\\end{document}', ''].join('\n');
  const finding: PageLine[] = [
    [lineOf(far, '\\begin{finding}'), 'Key finding:'],
    [lineOf(far, 'Crust was'), 'Crust was darker among loaves.'],
  ];
  const caveat: PageLine = [lineOf(far, '\\begin{caveat}'), 'One caveat: The oven of the east lane cooled fast.'];
  const found = '\\begin{finding}\nCrust was darker among loaves.';

  test('whole lines that would reach far beyond it: only the lines where the drag began', () => {
    expect(select(far, [...finding, caveat], { from: 'Key', to: 'caveat:' })).toMatchObject({ kind: 'start', text: found });
    expect(select(far, [...finding, caveat], { from: 'Key', to: 'caveat:', backward: true })).toMatchObject({ kind: 'start', text: '\\begin{caveat}' });
  });

  test('whole lines with all between them highlighted stay whole lines', () => {
    const all: PageLine[] = [...finding, ...Array.from({ length: 40 }, (_, i) => [lineOf(far, `on day ${i + 1} `), para(i + 1)] as const), caveat];
    const r = select(far, all, { from: 'Key', to: 'caveat:' })!;
    expect(r.kind).toBe('lines');
    expect(r.text.startsWith('\\begin{finding}')).toBe(true);
    expect(r.text.endsWith('\\begin{caveat}')).toBe(true);
  });

  test('a drag from the abstract into the text does not take what only the title page shows', () => {
    const abstract = 'Stone ovens keep their warmth for hours, so a village can bake long after the fire has died.';
    // (no “s” in it: nothing near can pass for the “S” the drag begins with)
    const note = 'We thank the baker of the four lane for their patient bread. '.repeat(50).trim();
    const src = ['\\documentclass[man]{apa7}', '\\title{Heat in Village Ovens}', `\\abstract{${abstract}}`, `\\authornote{${note}}`, '\\begin{document}', '\\maketitle', '', 'Nobody had measured it.', '\\end{document}', ''].join('\n');
    const page: PageLine[] = [
      [lineOf(src, '\\maketitle'), 'Abstract'],
      [lineOf(src, '\\maketitle'), abstract],
      [lineOf(src, 'Nobody had'), 'Nobody had measured it.'],
    ];
    expect(select(src, page, { from: 'Stone', to: 'Nobody had' })).toMatchObject({ kind: 'part', text: abstract });
  });
});

describe('one end inside a footnote', () => {
  const src = R`\documentclass{article}
\begin{document}
Young bakers weigh what their teachers hand them.\footnote{The flour came from two kinds of grain.}
\end{document}
`;
  const page: PageLine[] = [
    [3, 'Young bakers weigh what their teachers hand them.1'],
    [3, '1The flour came from two kinds of grain.'],
  ];
  const cuts = (h: Highlight): boolean => findInSource(src, pageText(page, h), 'main.tex', lineNow)!.cutsNote === true;

  test('and the other not in it: said, since typing over the selection would break it', () => {
    expect(select(src, page, { from: 'teachers', to: 'two kinds' })).toMatchObject({ kind: 'words', text: R`teachers hand them.\footnote{The flour came from two kinds` });
    expect(cuts({ from: 'teachers', to: 'two kinds' })).toBe(true);
    expect(cuts({ from: 'teachers', to: 'two kinds', backward: true })).toBe(true);
  });

  test('both in it, or neither: not said', () => {
    expect(cuts({ from: 'flour', to: 'grain' })).toBe(false);
    expect(cuts({ from: 'teachers', to: 'them' })).toBe(false);
    // (the mark stands for the whole footnote)
    expect(cuts({ from: 'weigh', to: '1' })).toBe(false);
  });
});

describe('changed since the page was typeset, and found at another place', () => {
  const then = ['\\documentclass{article}', '\\begin{document}', 'Trust rose after reading the article.', '', 'A middle paragraph stands here between the two of them.', '', 'The miller counts his sacks in the morning light.', '\\end{document}', ''].join('\n');
  const page: PageLine[] = [[3, 'Trust rose after reading the article.']];
  const h: Highlight = { from: 'rose', to: 'reading' };

  /** The text after the changes, what is selected in it, and whether that is another place. */
  function after(changes: Array<{ from: string; to?: string; insert: string }>): { at: number; elsewhere: boolean } {
    const set = ChangeSet.of(
      changes.map((c) => ({ from: then.indexOf(c.from), to: then.indexOf(c.from) + (c.to ?? '').length, insert: c.insert })),
      then.length,
    );
    const now = set.apply(Text.of(then.split('\n'))).toString();
    const lineAt = (text: string, offset: number): number => text.slice(0, offset).split('\n').length;
    const lineNow = (line: number): number => lineAt(now, set.mapPos(then.split('\n').slice(0, line - 1).join('\n').length + 1, 1));
    const r = findSince(now, pageText(page, h), 'main.tex', lineNow, { then, lineThen: (line) => line, carry: (pos, side) => set.mapPos(pos, side), whole: true })!;
    return { at: r.found.from, elsewhere: r.moved };
  }

  test('the words were rewritten, and the old ones stand further down', () => {
    const r = after([
      { from: 'Trust rose', to: 'Trust rose after reading the article.', insert: 'Nothing moved at all.' },
      { from: 'The miller', insert: 'Trust rose after reading the article.\n\n' },
    ]);
    expect(r.elsewhere).toBe(true);
  });

  test('an edit elsewhere, or inside the words: the same place', () => {
    expect(after([{ from: 'A middle', insert: 'Much later. ' }]).elsewhere).toBe(false);
    expect(after([{ from: 'after', to: 'after', insert: 'once' }]).elsewhere).toBe(false);
    expect(after([{ from: 'Trust rose', insert: 'A new paragraph above.\n\n' }]).elsewhere).toBe(false);
  });
});

describe('text typed just before or after the words, not typeset yet', () => {
  const typeset = 'The new clerk counted the sourdough crock on day 339 of the harvest. Then one shepherd stored a wooden peel. Nobody at table 113 doubted what the neighbours said about it afterwards.';
  const src = (paragraph: string): string => ['\\documentclass{article}', '\\begin{document}', 'The village priest weighed a blue ledger.', '', paragraph, '\\end{document}', ''].join('\n');
  const page: PageLine[] = [
    [5, 'The new clerk counted the sourdough crock on day 339 of the harvest. Then one'],
    [5, 'shepherd stored a wooden peel. Nobody at table 113 doubted what the'],
    [5, 'neighbours said about it afterwards.'],
  ];

  test('before them: the selection does not begin inside one of the new words', () => {
    const now = src(typeset.replace('day 339', 'Freshly added words. day 339'));
    for (const backward of [false, true]) expect(select(now, page, { from: 'day', to: 'stored', backward })).toMatchObject({ kind: 'words', text: 'day 339 of the harvest. Then one shepherd stored' });
  });

  test('after them: it does not end inside one', () => {
    const now = src(typeset.replace('wooden peel.', 'wooden peel, or so the tale is still told.'));
    for (const backward of [false, true]) expect(select(now, page, { from: 'shepherd', to: 'peel', backward })).toMatchObject({ kind: 'words', text: 'shepherd stored a wooden peel' });
  });

  test('a word that the line breaking divided stays divided', () => {
    const long = src('We timed the long fermentation of the dough overnight.');
    const hyphened: PageLine[] = [
      [5, 'We timed the long fermen-'],
      [5, 'tation of the dough overnight.'],
    ];
    expect(words(long, hyphened, { from: 'tation', to: 'dough' })).toBe('tation of the dough');
    expect(words(long, hyphened, { from: 'long', to: 'fermen' })).toBe('long fermen');
    const korean = src('효모와 반죽의 온도를 쟀다.');
    expect(words(korean, [[5, '효모와 반'], [5, '죽의 온도를 쟀다.']], { from: '죽의', to: '온도를' })).toBe('죽의 온도를');
  });
});

describe('a text edited since the page was typeset: the ends of the words are carried', () => {
  const paragraph = 'The new clerk counted the sourdough crock on day 339 of the harvest. Then one shepherd stored a wooden peel.';
  const then = ['\\documentclass{article}', '\\begin{document}', 'The village priest weighed a blue ledger.', '', paragraph, '', 'The miller counts his sacks.', '\\end{document}', ''].join('\n');
  const page: PageLine[] = [
    [5, 'The new clerk counted the sourdough crock on day 339 of the harvest. Then one'],
    [5, 'shepherd stored a wooden peel.'],
  ];
  const h: Highlight = { from: 'day', to: 'harvest' };

  /** A change where `before` ends: `gone` deleted, `insert` put in. */
  function edited(...changes: Array<[before: string, gone: string, insert: string]>) {
    const set = ChangeSet.of(
      changes.map(([before, gone, insert]) => {
        const from = then.indexOf(before) + before.length;
        expect(then.slice(from, from + gone.length)).toBe(gone);
        return { from, to: from + gone.length, insert };
      }),
      then.length,
    );
    const now = set.apply(Text.of(then.split('\n'))).toString();
    const run = (highlight: Highlight, carried: boolean) => {
      const r = findSince(now, pageText(page, highlight), 'main.tex', lineNow, carried ? { then, lineThen: lineNow, carry: (pos, side) => set.mapPos(pos, side), whole: true } : null)!;
      return { ...r.found, moved: r.moved, text: now.slice(r.found.from, r.found.to) };
    };
    return { now, run };
  }

  test('the dragged word typed again just before them: still the words of the page, and nothing said', () => {
    const { now, run } = edited(['crock on ', '', 'Then the day came at last. ']);
    for (const backward of [false, true]) expect(run({ ...h, backward }, true)).toMatchObject({ kind: 'words', text: 'day 339 of the harvest', from: now.indexOf('day 339'), moved: false });
    // (without the history the new word is taken)
    expect(run(h, false).text).toBe('day came at last. day 339 of the harvest');
  });

  test('typed before, after, between and inside the first word: what was typed outside stays out', () => {
    const { run } = edited(['crock on ', '', 'Added. '], ['on d', '', 'X'], ['339 ', '', 'or so '], ['the harvest', '', ' of that year']);
    expect(run(h, true)).toMatchObject({ kind: 'words', text: 'dXay 339 or so of the harvest', moved: false });
  });

  test('an end deleted or typed over: searched for in the text now, as before', () => {
    for (const change of [['crock on ', 'day ', ''], ['crock on ', 'd', 'q'], ['of the harves', 't', '']] as const) {
      const { run } = edited([...change]);
      expect(run(h, true)).toEqual(run(h, false));
    }
  });

  test('cut and pasted elsewhere: found there, and said', () => {
    const { now, run } = edited(['blue ledger.\n\n', paragraph, 'Gone.'], ['counts his sacks.\n', '', `\n${paragraph}\n`]);
    expect(run(h, true)).toMatchObject({ text: 'day 339 of the harvest', from: now.indexOf('day 339'), moved: true });
  });

  test('a footnote made since around one end is said', () => {
    const { run } = edited(['339 ', '', '\\footnote{'], ['the harvest', '', '}']);
    expect(run(h, true)).toMatchObject({ text: 'day 339 \\footnote{of the harvest', cutsNote: true });
  });
});

describe('the time it takes (12)', () => {
  // about 60 pages: 300 paragraphs of a line each, with emphasis, citations and statistics
  const WORDS = 'breadmaking crustiness crumbliness loaves ovens flour water salt yeast sourdough fermentation proofing baking heating stoneware baguettes sandwiches wholemeal rye reported'.split(' ');
  const word = (i: number): string => WORDS[(i * 7 + (i >> 3)) % WORDS.length]!;
  const paragraphs = Array.from({ length: 300 }, (_, p) => {
    let source = '';
    let page = '';
    for (let i = p * 60; i < p * 60 + 60; i++) {
      if (i % 17 === 5) (source += `\\textit{${word(i)}} `), (page += `${word(i)} `);
      else if (i % 23 === 7) (source += `${word(i)} \\parencite{key${i}} `), (page += `${word(i)} (Kim, 2019) `);
      else if (i % 29 === 11) (source += `\\textit{M} = ${i % 9}.${i % 90}, `), (page += `M = ${i % 9}.${i % 90}, `);
      else (source += `${word(i)} `), (page += `${word(i)} `);
    }
    return { source: source.trim(), page: page.trim() };
  });
  const source = `\\documentclass{article}\n\\begin{document}\n${paragraphs.map((x) => x.source).join('\n\n')}\n\\end{document}\n`;

  test('a drag on a paper of 60 pages is found in less than 100 ms', () => {
    expect(source.length).toBeGreaterThan(150_000);
    // (paragraph 150 is on source line 3 + 2 × 150; its printed text in lines of about 90 characters)
    const line = 3 + 2 * 150;
    const printed = paragraphs[150]!.page.match(/.{1,90}(?: |$)/g)!.map((t) => [line, t.trim()] as const);
    const h: Highlight = { from: printed[1]![1].slice(0, 12), to: printed[3]![1].slice(-12) };
    const times: number[] = [];
    let found = '';
    for (let k = 0; k < 4; k++) {
      const t0 = performance.now();
      found = words(source, printed, h);
      times.push(performance.now() - t0);
    }
    expect(found.startsWith(printed[1]![1].slice(0, 6))).toBe(true);
    console.log(`60 pages (${source.length} characters): first drag ${times[0]!.toFixed(0)} ms, then ${times.slice(1).map((t) => t.toFixed(0)).join(', ')} ms`);
    // (the best of three, on a busy machine; the first one also reads the source)
    expect(Math.min(...times.slice(1))).toBeLessThan(100);
  });
});
