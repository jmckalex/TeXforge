/**
 * What the model is told of the editor (renderer/ai/context.ts): the lines about the cursor with
 * `<cursor>` in its place, the selection, and how both are cut when they are long.
 */

import { describe, expect, it } from 'vitest';

import { withContext } from '../src/main/ai/prompt.ts';
import { readContext, sectionAbove, type ContextSource } from '../src/renderer/ai/context.ts';
import { AI_LIMITS } from '../src/shared/ai-api.ts';

/** A source with `main.tex` on screen; `|` marks the cursor. */
function source(marked: string, over: Partial<ContextSource> = {}): ContextSource {
  const head = marked.indexOf('|');
  const text = marked.slice(0, head) + marked.slice(head + 1);
  return { file: 'main.tex', text, head, from: head, to: head, section: null, openFiles: ['main.tex'], mainFile: 'main.tex', engine: 'xelatex', errors: 0, ...over };
}

/** `count` lines, line n being `text(n)`, with the cursor at the start of line `at`. */
const lines = (count: number, at: number, text = (n: number): string => `line ${n}`): ContextSource =>
  source(Array.from({ length: count }, (_, i) => `${i + 1 === at ? '|' : ''}${text(i + 1)}`).join('\n'));

/** The numbers of the lines in `around`. */
const numbers = (around: string): number[] => [...around.matchAll(/^ *(\d+)\| /gm)].map((m) => Number(m[1]));
const range = (first: number, last: number): number[] => Array.from({ length: last - first + 1 }, (_, i) => first + i);

describe('the file and the cursor', () => {
  it('is all empty with no file on screen', () => {
    const c = readContext({ ...source('some|text', { section: 1, openFiles: ['a.tex'], errors: 3 }), file: null, from: 0, to: 4 });
    expect(c).toEqual({ file: null, line: 1, column: 1, selection: null, around: '', section: null, openFiles: ['a.tex'], mainFile: 'main.tex', engine: 'xelatex', errors: 3 });
  });

  it('gives the lines about the cursor with their numbers, and the cursor in its place', () => {
    const c = readContext(source('\\section{Method}\nThe survey |was sent.\n\nMore.', { section: 1 }));
    expect(c.around).toBe('     1| \\section{Method}\n     2| The survey <cursor>was sent.\n     3| \n     4| More.');
    expect(c).toMatchObject({ file: 'main.tex', line: 2, column: 12, selection: null, section: '\\section{Method}', openFiles: ['main.tex'], mainFile: 'main.tex', engine: 'xelatex', errors: 0 });
  });

  it('counts the column in characters, from 1', () => {
    expect(readContext(source('a\n|b'))).toMatchObject({ line: 2, column: 1 });
    // an emoji is two units of the string, one character
    expect(readContext(source('a\n😀é|x'))).toMatchObject({ line: 2, column: 3 });
    expect(readContext(source('|'))).toMatchObject({ line: 1, column: 1, around: '     1| <cursor>' });
    expect(readContext(source('\n|'))).toMatchObject({ line: 2, column: 1, around: '     1| \n     2| <cursor>' });
    expect(readContext(source('|\nx'))).toMatchObject({ line: 1, column: 1, around: '     1| <cursor>\n     2| x' });
  });

  it('brings offsets outside the text inside it', () => {
    const c = readContext({ ...source('ab|'), head: 99, from: -5, to: 99 });
    expect(c).toMatchObject({ line: 1, column: 3, selection: { fromLine: 1, toLine: 1, text: 'ab' } });
  });
});

describe('the lines around', () => {
  it('are 40 before the cursor and 40 after, with no note', () => {
    const c = readContext(lines(200, 100));
    expect(numbers(c.around)).toEqual(range(60, 140));
    expect(c.around).not.toContain('[cut');
    expect(numbers(readContext(lines(200, 5)).around)).toEqual(range(1, 45));
    expect(numbers(readContext(lines(200, 200)).around)).toEqual(range(160, 200));
  });

  it('stay within 12 000 characters, taken before and after in turn, and say what is left out', () => {
    // paragraphs of one line each, as the user writes them
    const c = readContext(lines(100, 50, (n) => `${n} ${'x'.repeat(700)}`));
    expect(c.around.length).toBeLessThanOrEqual(12_000);
    expect(c.around.length).toBeGreaterThan(10_000);
    const shown = numbers(c.around);
    expect(shown).toEqual(range(shown[0]!, shown.at(-1)!));
    // as many before as after, give or take the last
    expect(Math.abs(50 - shown[0]! - (shown.at(-1)! - 50))).toBeLessThanOrEqual(1);
    expect(c.around.split('\n')[0]).toBe(`[cut: lines 10 to ${shown[0]! - 1} are left out]`);
    expect(c.around.split('\n').at(-1)).toBe(`[cut: lines ${shown.at(-1)! + 1} to 90 are left out]`);
    // whole lines only
    for (const row of c.around.split('\n').slice(1, -1)) expect(row.replace('<cursor>', '')).toMatch(/^ *\d+\| \d+ x{700}$/);
  });

  it('go on on one side when a line on the other does not fit', () => {
    const c = readContext(lines(5, 3, (n) => (n === 2 ? 'y'.repeat(13_000) : `line ${n}`)));
    expect(c.around).toBe('[cut: lines 1 to 2 are left out]\n     3| <cursor>line 3\n     4| line 4\n     5| line 5');
    const d = readContext(lines(3, 2, (n) => (n === 3 ? 'y'.repeat(13_000) : `line ${n}`)));
    expect(d.around).toBe('     1| line 1\n     2| <cursor>line 2\n[cut: line 3 is left out]');
  });

  it('cut a cursor line that alone is too long about the cursor, and say how much', () => {
    const long = `${'a'.repeat(30_000)}|${'b'.repeat(30_000)}`;
    const c = readContext(source(`${'p'.repeat(200)}\n${long}\n${'q'.repeat(200)}`));
    expect(c.around.length).toBeLessThanOrEqual(12_000);
    const [above, cursorLine, below] = c.around.split('\n');
    const m = /^ {5}2\| \[cut: (\d+) characters\](a+)<cursor>(b+)\[cut: (\d+) characters\]$/.exec(cursorLine!)!;
    expect(m).not.toBeNull();
    expect(Number(m[1]) + m[2]!.length).toBe(30_000);
    expect(m[3]!.length + Number(m[4])).toBe(30_000);
    expect(Math.abs(m[2]!.length - m[3]!.length)).toBeLessThanOrEqual(1);
    expect([above, below]).toEqual(['[cut: line 1 is left out]', '[cut: line 3 is left out]']);
    expect(c).toMatchObject({ line: 2, column: 30_001 });
  });

  it('give the whole room to one side of the cursor when the other is short', () => {
    const start = readContext(source(`ab|${'c'.repeat(30_000)}`)).around;
    expect(start).toMatch(/^ {5}1\| ab<cursor>c+\[cut: \d+ characters\]$/);
    expect(start.length).toBeGreaterThan(11_500);
    const end = readContext(source(`${'c'.repeat(30_000)}|`)).around;
    expect(end).toMatch(/^ {5}1\| \[cut: \d+ characters\]c+<cursor>$/);
    expect(end.length).toBeGreaterThan(11_500);
    expect(end.length).toBeLessThanOrEqual(12_000);
  });

  it('never cut a character written as two units in half', () => {
    for (const lead of ['', 'a', 'ab']) {
      const c = readContext(source(`${lead}${'😀'.repeat(8000)}|${'😀'.repeat(8000)}${lead}`));
      expect(c.around).not.toMatch(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/);
      expect(c.around.length).toBeLessThanOrEqual(12_000);
    }
  });
});

describe('the selection', () => {
  const text = 'one\ntwo\nthree\nfour';

  it('has its lines and its text, whichever way it was made', () => {
    const c = readContext({ ...source(`|${text}`), head: 4, from: 11, to: 4 });
    expect(c.selection).toEqual({ fromLine: 2, toLine: 3, text: 'two\nthr' });
    expect(c.line).toBe(2);
  });

  it('that ends with a line break does not take the line after it', () => {
    expect(readContext({ ...source(`|${text}`), from: 4, to: 8, head: 8 }).selection).toEqual({ fromLine: 2, toLine: 2, text: 'two\n' });
    expect(readContext({ ...source(`|${text}`), from: 3, to: 4 }).selection).toEqual({ fromLine: 1, toLine: 1, text: '\n' });
  });

  it('is cut at 20 000 characters, and says so', () => {
    const long = `${'word '.repeat(10_000)}`;
    const c = readContext({ ...source(`|${long}`), from: 0, to: long.length });
    expect(c.selection!.text.length).toBeLessThanOrEqual(20_000);
    expect(c.selection!.text.startsWith('word word ')).toBe(true);
    expect(c.selection!.text).toMatch(/\n\[cut: the selection has 50000 characters and only the first 19800 are shown; replace_selection would replace all of it\]$/);
    const whole = 'x'.repeat(20_000);
    expect(readContext({ ...source(`|${whole}`), from: 0, to: whole.length }).selection!.text).toBe(whole);
  });
});

describe('what main takes (AI_LIMITS)', () => {
  it('cuts the heading and the open files to it', () => {
    const openFiles = Array.from({ length: AI_LIMITS.openFiles + 5 }, (_, i) => `chapter-${i}.tex`);
    const c = readContext(source(`\\section{${'S'.repeat(AI_LIMITS.section + 100)}}\na|b`, { section: 1, openFiles }));
    expect(c.section!.length).toBeLessThanOrEqual(AI_LIMITS.section);
    expect(c.openFiles).toEqual(openFiles.slice(0, AI_LIMITS.openFiles));
  });
});

describe('the section', () => {
  const outline = [
    { level: 1, title: '1  Introduction', page: 0, file: 'main.tex', line: 10 },
    { level: 1, title: '2 Method', page: 1, file: 'main.tex', line: 30 },
    { level: 2, title: '2.1 Participants', page: 1, file: 'method.tex', line: 3 },
    { level: 1, title: '3 Results', page: 2, file: 'main.tex', line: 40 },
    { level: 1, title: 'References', page: 3 },
  ];

  it('is the line of the last heading of the same file at or before the cursor’s line', () => {
    expect(sectionAbove(outline, 'main.tex', 10)).toBe(10);
    expect(sectionAbove(outline, 'main.tex', 39)).toBe(30);
    expect(sectionAbove(outline, 'main.tex', 99)).toBe(40);
    expect(sectionAbove(outline, 'method.tex', 5)).toBe(3);
  });

  it('is none before a file’s first heading, or in a file without one: a bibliography, a table’s file', () => {
    expect(sectionAbove(outline, 'main.tex', 9)).toBeNull();
    expect(sectionAbove(outline, 'method.tex', 2)).toBeNull();
    expect(sectionAbove(outline, 'refs.bib', 100)).toBeNull();
    expect(sectionAbove(outline, 'tables/means.tex', 100)).toBeNull();
    // headings whose places are not known name nothing
    expect(sectionAbove([{ level: 1, title: '1 Introduction', page: 0 }], 'main.tex', 5)).toBeNull();
  });

  const section = (text: string, line: number): string | null => readContext(source(text, { section: line })).section;

  it('is told as that line of the source, as it stands now', () => {
    expect(section('  \\section{Method}\\label{sec:method}  \r\nWe |asked.', 1)).toBe('\\section{Method}\\label{sec:method}');
    for (const heading of ['\\part{One}', '\\chapter[Short]{Long}', '\\subsection*{Aside}', '\\subsubsection {A}', '\\paragraph{B} text', '\\subparagraph{C}', 'and then \\section', '100\\% \\section{D}', '\\addsec{E}', '\\addchap[F]{G}']) {
      expect(section(`${heading}\n|`, 1), heading).toBe(heading);
    }
    const long = section(`\\section{${'word '.repeat(100)}}\n|`, 1)!;
    expect(long).toBe(`\\section{${'word '.repeat(100)}}`.slice(0, 200));
    // edited since the last typesetting: the line holds no heading command any more
    for (const other of ['A sentence.', '% \\section{Method}', '\\\\section one', '\\sectionmark{M}', '\\addcontentsline{toc}{section}{M}', '']) {
      expect(section(`${other}\n|`, 1), other).toBeNull();
    }
    expect(section('a|', 7)).toBeNull();
  });

  it('never takes a title from the outline, which a document can fill with whatever it reads', () => {
    // the reviewer's document: a private file, written into the contents, and a heading TeX skips
    const tex = [
      '\\newread\\f \\openin\\f=../private.txt \\read\\f to\\x',
      '\\begin{document}',
      '\\iffalse',
      '\\section{',
      '\\fi',
      '\\addcontentsline{toc}{section}{\\x}',
      'Some |text.',
      '\\end{document}',
    ].join('\n');
    // what the core makes of it (session/structure.ts): TeX's words as the title, at the decoy's line
    const made = [{ level: 1, title: 'THE-PRIVATE-WORDS', page: 0, file: 'main.tex', line: 4 }];
    const c = readContext(source(tex, { section: sectionAbove(made, 'main.tex', 7) }));
    const message = withContext('Tighten this', c, null);
    expect(message).not.toContain('THE-PRIVATE-WORDS');
    expect(message).toContain('cursor: line 7, column 6, under the heading \\section{\n');
  });
});

describe('in front of the user\'s words', () => {
  it('reads as the plan has it', () => {
    const c = readContext(source('\\section{Method}\\label{sec:method}\nThe survey |was sent.', { section: 1 }));
    expect(withContext('Tighten this sentence', c, null)).toBe(
      '<editor>\nfile: main.tex (open: main.tex; main file: main.tex; engine: xelatex; errors: 0)\ncursor: line 2, column 12, under the heading \\section{Method}\\label{sec:method}\n<lines>\n     1| \\section{Method}\\label{sec:method}\n     2| The survey <cursor>was sent.\n</lines>\n</editor>\n\nTighten this sentence',
    );
  });
});
