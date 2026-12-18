import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';

import { embedEscapes, escapeTex, formatLatex, styleDefs, styleName, styleNames, type Token } from '../src/latex.ts';

interface Fixtures {
  version: string;
  format: Array<{ lexer: string; options: Record<string, string | boolean>; tokens: Array<[string, string]>; output: string }>;
  styles: Record<string, string>;
}
const FIX = JSON.parse(readFileSync(new URL('./fixtures/pygments.json', import.meta.url), 'utf8')) as Fixtures;

describe("Pygments' LatexFormatter, ported", () => {
  test.each(FIX.format.map((f, i) => [i, f.lexer, JSON.stringify(f.options), f] as const))('%i: %s %s', (_i, _l, _o, f) => {
    const tokens: Token[] = f.tokens.map(([type, value]) => ({ type, value }));
    expect(formatLatex(tokens, f.options)).toBe(f.output);
  });

  test('style names join the ancestors, root first', () => {
    expect(styleName('Name.Function')).toBe('n+nf');
    expect(styleName('Text.Whitespace')).toBe('+w');
    expect(styleName('Text')).toBe('');
    expect(styleName('Literal.String.Doc')).toBe('l+s+sd');
    expect(styleName('Escape')).toBe('esc');
    expect(styleName('Name.Function.Magic')).toBe('n+nf+fm');
  });

  test('escapes', () => {
    expect(escapeTex('\\{}^_&<>#%$-\'"~', 'PYG')).toBe(
      '\\PYGZbs{}\\PYGZob{}\\PYGZcb{}\\PYGZca{}\\PYGZus{}\\PYGZam{}\\PYGZlt{}\\PYGZgt{}\\PYGZsh{}\\PYGZpc{}\\PYGZdl{}\\PYGZhy{}\\PYGZsq{}\\PYGZdq{}\\PYGZti{}',
    );
  });
});

describe('style definitions', () => {
  test.each(Object.keys(FIX.styles))('%s', (key) => {
    const [name, cp] = key.split(':') as [string, string | undefined];
    expect(styleDefs(name, cp ?? 'PYG')).toBe(FIX.styles[key]);
  });

  test('every style of Pygments 2.19.1 is there, and an unknown one is null', () => {
    expect(styleNames()).toHaveLength(49);
    expect(styleNames()).toContain('default');
    expect(styleDefs('no-such-style')).toBeNull();
  });
});

describe('escapeinside (LatexEmbeddedLexer)', () => {
  // a lexer that knows only `#` comments and double-quoted strings
  const lex = (code: string): Token[] => {
    const out: Token[] = [];
    const re = /(#[^\n]*)|("[^"\n]*")|([^#"]+)/g;
    for (const m of code.matchAll(re)) out.push({ type: m[1] ? 'Comment.Single' : m[2] ? 'Literal.String.Double' : 'Text', value: m[0] });
    return out;
  };

  test('outside comments and strings an escape is given to TeX as it is', () => {
    expect(embedEscapes('a |\\x| b\n', '|', '|', lex)).toEqual([
      { type: 'Text', value: 'a ' },
      { type: 'Escape', value: '\\x' },
      { type: 'Text', value: ' b\n' },
    ]);
  });

  test('inside a comment or a string it is left to the formatter', () => {
    const t = embedEscapes('x # |c|\n"|s|"\n', '|', '|', lex);
    expect(t.map((x) => x.type)).not.toContain('Escape');
    expect(t.map((x) => x.value).join('')).toBe('x # |c|\n"|s|"\n');
  });

  test('an escape that is never closed is an error token', () => {
    expect(embedEscapes('a |b\n', '|', '|', lex)).toEqual([
      { type: 'Text', value: 'a ' },
      { type: 'Error', value: '|' },
      { type: 'Text', value: 'b\n' },
    ]);
  });
});
