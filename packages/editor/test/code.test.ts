/**
 * Code listings in the editor (docs/17 §4): which text is a listing's code, in which language,
 * and the token classes it is coloured with.
 */
import { Text } from '@codemirror/state';
import { describe, expect, it } from 'vitest';
import { codeMarks, codeRegions, listingsLanguageOption, newMintedEnvironments } from '../src/code.ts';

const doc = (s: string) => Text.of(s.split('\n'));

/** Each region as [its code, its language's name]. */
function regions(s: string, from = 0, to = s.length): Array<[string, string]> {
  const d = doc(s);
  return codeRegions(d, from, to).map((r) => [d.sliceString(r.from, r.to), r.lang.name]);
}

describe('codeRegions', () => {
  it('minted: the environment, with options, \\mint and \\mintinline in each delimiter form', () => {
    const s = [
      '\\begin{minted}[linenos,',
      '  frame=lines]{python}',
      'def f(x):',
      '    return x',
      '\\end{minted}',
      'Text \\mintinline{c}{int x;} and \\mintinline[breaklines]{rust}|let y = 1;| then',
      '\\mint{bash}!echo hi!',
    ].join('\n');
    expect(regions(s)).toEqual([
      ['def f(x):\n    return x\n', 'Python'],
      ['int x;', 'C'],
      ['let y = 1;', 'Rust'],
      ['echo hi', 'Bash'],
    ]);
  });

  it('listings: language= in the options, else the last \\lstset; \\lstinline', () => {
    const s = [
      '\\lstset{basicstyle=\\ttfamily, language=Java}',
      '\\begin{lstlisting}[language={[Sharp]C}]',
      'var x = 1;',
      '\\end{lstlisting}',
      '\\begin{lstlisting}',
      'class A {}',
      '  \\end{lstlisting}',
      'and \\lstinline[language=Python]|x = 2| or \\lstinline{int y;}',
    ].join('\n');
    expect(regions(s)).toEqual([
      ['var x = 1;\n', 'C#'],
      ['class A {}\n', 'Java'],
      ['x = 2', 'Python'],
      ['int y;', 'Java'],
    ]);
  });

  it('the environments \\newminted makes, with or without a name', () => {
    const s = [
      '\\newminted{python}{linenos}',
      '\\newminted[jscode]{javascript}{}',
      '\\begin{document}',
      '\\begin{pythoncode}',
      'x = 1',
      '\\end{pythoncode}',
      '\\begin{jscode}',
      'let y = 2;',
      '\\end{jscode}',
    ].join('\n');
    expect([...newMintedEnvironments(doc(s))].filter(([k]) => !k.endsWith('*'))).toEqual([['pythoncode', 'python'], ['jscode', 'javascript']]);
    expect(regions(s)).toEqual([
      ['x = 1\n', 'Python'],
      ['let y = 2;\n', 'JavaScript'],
    ]);
  });

  it('leaves out commented openers, unknown languages and listings outside the range', () => {
    const s = [
      '% \\begin{minted}{python}',
      '\\begin{minted}{nosuchlanguage}',
      'x',
      '\\end{minted}',
      'a \\mintinline{c}{int a;}',
      '\\begin{verbatim}',
      'not code',
      '\\end{verbatim}',
    ].join('\n');
    expect(regions(s)).toEqual([['int a;', 'C']]);
    const at = s.indexOf('\\begin{verbatim}');
    expect(regions(s, at, s.length)).toEqual([]);
  });

  it('finds a listing that began above the visible range', () => {
    const body = Array.from({ length: 200 }, (_, i) => `x${i} = ${i}`).join('\n');
    const s = `\\begin{minted}{python}\n${body}\n\\end{minted}\n`;
    const at = s.indexOf('x150');
    const r = codeRegions(doc(s), at, at + 20);
    expect(r.length).toBe(1);
    expect(r[0]!.lang.name).toBe('Python');
  });

  it('reads language= as listings writes it', () => {
    expect(listingsLanguageOption('language=Python, numbers=left')).toBe('Python');
    expect(listingsLanguageOption('numbers=left,language = {[Sharp]C}')).toBe('{[Sharp]C}');
    expect(listingsLanguageOption('language=[LaTeX]TeX')).toBe('[LaTeX]TeX');
    expect(listingsLanguageOption('numbers=left')).toBeNull();
  });
});

describe('codeMarks', () => {
  it('marks tokens with their Pygments short names, and nothing outside the code', () => {
    const s = '\\begin{minted}{python}\ndef greet(name):\n    return "hi"\n\\end{minted}\n';
    const d = doc(s);
    const marks: Array<[string, string]> = codeMarks(d, [{ from: 0, to: s.length }]).map((r) => [d.sliceString(r.from, r.to), (r.value.spec as { class: string }).class]);
    expect(marks).toContainEqual(['def', 'cm-tf-c cm-tf-c-k']);
    expect(marks).toContainEqual(['greet', 'cm-tf-c cm-tf-c-nf']);
    expect(marks).toContainEqual(['return', 'cm-tf-c cm-tf-c-k']);
    // punctuation and plain words: the base class, the style's text colour
    expect(marks.find(([t]) => t.includes('('))?.[1]).toMatch(/^cm-tf-c( |$)/);
    expect(marks.find(([t]) => t.includes('hi'))?.[1]).toMatch(/^cm-tf-c cm-tf-c-s/);
    expect(marks.some(([t]) => t.includes('minted'))).toBe(false);
  });
});
