/**
 * What the AI side bar reads as Markdown (src/renderer/ai/markdown.ts): the constructs it shows,
 * LaTeX that must come out as it went in, HTML as text, and an answer that arrives in pieces.
 */

import { describe, expect, it } from 'vitest';

import { parseMarkdown, plainText, type Block, type Inline } from '../src/renderer/ai/markdown.ts';

/** The blocks written short; ‹…› marks what was read as formatting. */
const inline = (n: Inline): string => (n.kind === 'text' ? n.text : n.kind === 'code' ? `‹code:${n.text}›` : `‹${n.kind}:${n.children.map(inline).join('')}›`);

function block(b: Block): string {
  if (b.kind === 'paragraph') return `p(${b.children.map(inline).join('')})`;
  if (b.kind === 'heading') return `h${b.level}(${b.children.map(inline).join('')})`;
  if (b.kind === 'code') return `pre[${b.language}](${b.text})`;
  return `${b.ordered ? 'ol' : 'ul'}(${b.items.map((i) => `${i.number ?? '-'}:${i.blocks.map(block).join(' ')}`).join(' | ')})`;
}

const read = (text: string): string => parseMarkdown(text).map(block).join(' ');

/** A paragraph in which nothing was read as anything. */
const asWritten = (text: string): Block[] => [{ kind: 'paragraph', children: [{ kind: 'text', text }] }];

describe('paragraphs and headings', () => {
  it('separates paragraphs at blank lines and keeps the line breaks in them', () => {
    expect(read('One.\n\nTwo,\nstill two.\n')).toBe('p(One.) p(Two,\nstill two.)');
    expect(read('a\r\n\r\nb')).toBe('p(a) p(b)');
    expect(read('  \\item first')).toBe('p(  \\item first)');
    expect(read('')).toBe('');
    expect(read('\n  \n')).toBe('');
  });

  it('reads # headings, without the closing marks', () => {
    expect(read('# One\n## Two ##\n###### Six')).toBe('h1(One) h2(Two) h6(Six)');
    expect(read('# C#')).toBe('h1(C#)');
    expect(read('## A **bold** word')).toBe('h2(A ‹strong:bold› word)');
  });

  it('takes for no heading what has no space, no words, or too many marks', () => {
    expect(read('#1 is the first argument')).toBe('p(#1 is the first argument)');
    expect(read('#')).toBe('p(#)');
    expect(read('####### seven')).toBe('p(####### seven)');
  });
});

describe('lists', () => {
  it('keeps the numbers of a numbered list', () => {
    expect(read('1. a\n2. b\n10. c')).toBe('ol(1:p(a) | 2:p(b) | 10:p(c))');
    expect(read('3) c')).toBe('ol(3:p(c))');
  });

  it('reads the other marks as one bulleted list', () => {
    expect(read('- a\n* b\n+ c')).toBe('ul(-:p(a) | -:p(b) | -:p(c))');
  });

  it('is one list with blank lines between its items', () => {
    expect(read('1. a\n\n2. b\n\n\n3. c')).toBe('ol(1:p(a) | 2:p(b) | 3:p(c))');
  });

  it('nests a list that is further in', () => {
    expect(read('- a\n  - b\n  - c\n- d')).toBe('ul(-:p(a) ul(-:p(b) | -:p(c)) | -:p(d))');
    expect(read('1. a\n  - b\n2. c')).toBe('ol(1:p(a) ul(-:p(b)) | 2:p(c))');
  });

  it('keeps a code block in its item', () => {
    expect(read('1. Add:\n\n   ```latex\n   \\usepackage{x}\n\n   % y\n   ```\n2. Done.')).toBe('ol(1:p(Add:) pre[latex](\\usepackage{x}\n\n% y) | 2:p(Done.))');
    expect(read('1. Add:\n   ```\nabc\n   ```\n2. Then')).toBe('ol(1:p(Add:) pre[](abc) | 2:p(Then))');
  });

  it('ends at a paragraph after a blank line, and takes a line that only goes on', () => {
    expect(read('- a\n\nThat is all.')).toBe('ul(-:p(a)) p(That is all.)');
    expect(read('- a\nand more')).toBe('ul(-:p(a\nand more))');
    // only a line of text goes on: a code block is not continued
    expect(read('- a\n  ```\n  x\n  ```\nAfter it.')).toBe('ul(-:p(a) pre[](x)) p(After it.)');
    expect(read('- a\n\n  more of a')).toBe('ul(-:p(a) p(more of a))');
    expect(read('- a\n# B')).toBe('ul(-:p(a)) h1(B)');
    expect(read('- a\n---')).toBe('ul(-:p(a)) p(---)');
    expect(read('- a\n1. b')).toBe('ul(-:p(a)) ol(1:p(b))');
  });

  it('starts in a paragraph only as Markdown starts it there', () => {
    expect(read('Steps:\n1. a\n2. b')).toBe('p(Steps:) ol(1:p(a) | 2:p(b))');
    expect(read('Then:\n- a')).toBe('p(Then:) ul(-:p(a))');
    expect(read('The year was\n1990. It rained.')).toBe('p(The year was\n1990. It rained.)');
  });

  it('takes for no list what has no space after the mark, or is a rule', () => {
    expect(read('1.5 times')).toBe('p(1.5 times)');
    expect(read('-1 is less')).toBe('p(-1 is less)');
    expect(read('- - -')).toBe('p(- - -)');
    expect(read('---')).toBe('p(---)');
  });

  it('nests no deeper than it can draw, however many marks there are', () => {
    expect(() => parseMarkdown(`${'- '.repeat(20_000)}x`)).not.toThrow();
  });
});

describe('bold, italics and inline code', () => {
  it('reads both marks of each', () => {
    expect(read('**bold** and __bold__')).toBe('p(‹strong:bold› and ‹strong:bold›)');
    expect(read('*it* and _it_')).toBe('p(‹em:it› and ‹em:it›)');
    expect(read('***both***')).toBe('p(‹em:‹strong:both››)');
    expect(read('**a *b* c**')).toBe('p(‹strong:a ‹em:b› c›)');
    expect(read('(**bold**), then.')).toBe('p((‹strong:bold›), then.)');
  });

  it('leaves marks with nothing to close them', () => {
    expect(read('**bold')).toBe('p(**bold)');
    expect(read('3 * 4 * 5')).toBe('p(3 * 4 * 5)');
    expect(read('see *.aux and *.log')).toBe('p(see *.aux and *.log)');
    expect(read('a `code')).toBe('p(a `code)');
  });

  it('reads bold next to Korean, where a particle follows without a space', () => {
    expect(read('**중요**합니다')).toBe('p(‹strong:중요›합니다)');
    expect(read('**(중요)**합니다')).toBe('p(‹strong:(중요)›합니다)');
    expect(read('이것은 **“핵심”**이다')).toBe('p(이것은 ‹strong:“핵심”›이다)');
  });

  it('takes an underscore inside a word for no emphasis', () => {
    expect(parseMarkdown('snake_case_name, my_file.tex and a_b_c')).toEqual(asWritten('snake_case_name, my_file.tex and a_b_c'));
    expect(parseMarkdown('변수_이름_값')).toEqual(asWritten('변수_이름_값'));
    expect(read('_one_ of file_name')).toBe('p(‹em:one› of file_name)');
  });

  it('reads inline code, with nothing formatted in it', () => {
    expect(read('`x_i` and `**a**`')).toBe('p(‹code:x_i› and ‹code:**a**›)');
    expect(read('``a`b``')).toBe('p(‹code:a`b›)');
    expect(read('` `` `')).toBe('p(‹code:``›)');
    expect(read('use ```x``` here')).toBe('p(use ‹code:x› here)');
    expect(read('`a\nb`')).toBe('p(‹code:a b›)');
    expect(read("`don't` and `x = ''`")).toBe("p(‹code:don't› and ‹code:x = ''›)");
    expect(read('`\\section*{A}` and `\\`')).toBe('p(‹code:\\section*{A}› and ‹code:\\›)');
  });
});

describe('code blocks', () => {
  it('keeps the code as it was written, with the language', () => {
    expect(read('```latex\n\\begin{equation}\n  x = 1\n\n\\end{equation}\n```\n')).toBe('pre[latex](\\begin{equation}\n  x = 1\n\n\\end{equation})');
    expect(read('```\n# not a heading\n- **x**\n```')).toBe('pre[](# not a heading\n- **x**)');
    expect(read('~~~\na ``` b\n~~~')).toBe('pre[](a ``` b)');
    expect(read('````\n```\n````')).toBe('pre[](```)');
    expect(read('  ```\n    a\n  ```')).toBe('pre[](  a)');
  });

  it('interrupts a paragraph, and text goes on after it', () => {
    expect(read('Text\n```\nx\n```\nmore')).toBe('p(Text) pre[](x) p(more)');
  });

  it('is a code block before it is closed', () => {
    expect(read('```')).toBe('pre[]()');
    expect(read('```py')).toBe('pre[py]()');
    expect(read('```\nab')).toBe('pre[](ab)');
    // the end of a line, or the first marks of the closing fence, are not code yet
    expect(read('```\nab\n')).toBe('pre[](ab)');
    expect(read('```\nab\n``')).toBe('pre[](ab)');
  });
});

describe('LaTeX comes out as it went in', () => {
  it.each([
    String.raw`\section*{Intro} and \section*{Methods}`,
    String.raw`$x_i + y_j$ and $a*b*c$`,
    String.raw`$$\sum_{i=1}^{n} x_i$$`,
    '$$\n*a* _b_\n$$',
    String.raw`\[ a *b* c \]`,
    String.raw`\( f_*(x) *g* \)`,
    String.raw`\hat{y}_{i} = \hat{\beta}_{0} + \hat{\beta}_{1}x_{i}`,
    String.raw`x^{*} and y^{*}, z^* and w^*`,
    "Use ``quoted'' text and ``more''.",
    "Type `a' or `b' here.",
    "(`a') and (`b')",
    String.raw`50\% \& \$5 \{x\} \# \_a\_ \*b\*`,
    String.raw`\verb|*x*| and \verb+_y_+`,
    String.raw`a \\*[2pt] b \\* c`,
    'the align* and gather* environments',
    'see https://example.com/_a_/*b* now',
    'It costs $5, not $10.',
    "\\'{e}, \\\"{o} and \\`{a}",
    '% a comment * with a star',
    String.raw`\begin{itemize}` + '\n' + String.raw`  \item one_two` + '\n' + String.raw`\end{itemize}`,
  ])('text %#', (text) => {
    expect(parseMarkdown(text)).toEqual(asWritten(text));
  });

  it('still reads the formatting around it', () => {
    expect(read('**The value $x_i$** holds')).toBe('p(‹strong:The value $x_i$› holds)');
    expect(read('$5 **not** $10')).toBe('p($5 ‹strong:not› $10)');
    expect(read('it costs $5 and `$x$` is math')).toBe('p(it costs $5 and ‹code:$x$› is math)');
    expect(read("``quoted'' and `code`")).toBe("p(``quoted'' and ‹code:code›)");
    expect(read("`a' and `code`")).toBe("p(`a' and ‹code:code›)");
    expect(read('**see https://example.com/a**')).toBe('p(‹strong:see https://example.com/a›)');
    expect(read('**https://example.com**입니다')).toBe('p(‹strong:https://example.com›입니다)');
  });

  it.each([
    '$$\nx = a\n+ b\n- c\n# d\n1. e\n$$',
    '\\[\n  - x\n\\]',
    '\\begin{align}\n  a &= b \\\\\n  - c &= d\n\\end{align}',
    '\\begin{itemize} % two deep\n\\begin{itemize}\n- a\n\\end{itemize}\n\n- b\n\\end{itemize}',
    '\\begin{tabular}{ll}\n+ & *a* \\\\\n\\end{tabular}',
    '\\begin{equation} f*g = h*k \\end{equation}',
  ])('reads no Markdown in display math and environments: %#', (text) => {
    expect(parseMarkdown(text)).toEqual(asWritten(text));
  });

  it('reads Markdown again where they end', () => {
    expect(read('So:\n$$\n- x\n$$\nwith **x**\n- a')).toBe('p(So:) p($$\n- x\n$$) p(with ‹strong:x›) ul(-:p(a))');
    expect(read('- a\n\\begin{center}\n- b\n\\end{center}')).toBe('ul(-:p(a)) p(\\begin{center}\n- b\n\\end{center})');
    // display math holds no blank line, so one ends it even if it was never closed
    expect(read('$$\n\n- a')).toBe('p($$) ul(-:p(a))');
    // a command named in a sentence opens nothing
    expect(read('\\begin{itemize} starts a list.\n\n- **a**')).toBe('p(\\begin{itemize} starts a list.) ul(-:p(‹strong:a›))');
  });
});

describe('HTML and links', () => {
  it('are text', () => {
    const text = '<b>bold</b> <img src=x onerror=alert(1)> [TeXforge](https://example.com) &amp; <https://x.y>';
    expect(parseMarkdown(text)).toEqual(asWritten(text));
    expect(read('<script>\nalert(1)\n</script>')).toBe('p(<script>\nalert(1)\n</script>)');
  });
});

describe('an answer that arrives in pieces', () => {
  const answer = [
    '## Two fixes',
    '',
    'The **label** is missing in $x_1$ and `\\ref{a_b}`.',
    '',
    '1. Add it:',
    '',
    '   ```latex',
    '   \\label{sec:method}',
    '   ```',
    '2. Then run it again.',
    '',
    '- one',
    '  - two',
    '- three',
    '',
    '```latex',
    '\\section*{Method}',
    '',
    '# not a heading',
    '```',
    '',
    'Done: ``quoted\'\' and $$y = x^{*}$$.',
    '',
    '$$',
    'a = b',
    '- c',
    '$$',
    '\\begin{align}',
    '  d &= e',
    '\\end{align}',
    'That is all.',
  ].join('\n');

  /** Every block, a list's items one by one. */
  const units = (text: string): string[] =>
    parseMarkdown(text).flatMap((b) => (b.kind === 'list' ? b.items.map((i) => `${b.ordered ? 'ol' : 'ul'} ${i.number}: ${i.blocks.map(block).join(' ')}`) : [block(b)]));

  it('never changes what is above the last two', () => {
    const whole = units(answer);
    // a heading, a paragraph, two numbered items, two bulleted ones, a code block, a paragraph,
    // the display math, the environment, a paragraph
    expect(whole).toHaveLength(11);
    for (let n = 0; n <= answer.length; n++) {
      const so = units(answer.slice(0, n)).slice(0, -2);
      expect(so, JSON.stringify(answer.slice(0, n))).toEqual(whole.slice(0, so.length));
    }
  });

  it('shows a fence’s lines as code from the first one on', () => {
    const from = answer.indexOf('```latex\n\\section') + '```latex'.length;
    const to = answer.indexOf('# not a heading\n```') + '# not a heading\n'.length;
    for (let n = from; n <= to; n++) expect(parseMarkdown(answer.slice(0, n)).at(-1)?.kind, JSON.stringify(answer.slice(from, n))).toBe('code');
  });
});

describe('plain text, for VoiceOver', () => {
  it('has the words without their marks', () => {
    expect(plainText(parseMarkdown('# A\n\n**b** `c`\n\n1. d\n2. *e*\n\n- f\n\n```\ng_h\n```'))).toBe('A\nb c\n1. d\n2. e\nf\ng_h');
    expect(plainText(parseMarkdown(''))).toBe('');
  });
});
