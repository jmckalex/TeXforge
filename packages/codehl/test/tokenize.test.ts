import { describe, expect, test } from 'vitest';

import { LANGUAGES, languageForFile, languageForListings, languageForPygments } from '../src/languages.ts';
import { pygmentsType, tokenize } from '../src/tokenize.ts';

describe('the language table', () => {
  test("minted's lexer names, any case", () => {
    expect(languageForPygments('python')?.name).toBe('Python');
    expect(languageForPygments('Py3')?.name).toBe('Python');
    expect(languageForPygments('c++')?.name).toBe('C++');
    expect(languageForPygments('shell-session')?.name).toBe('Bash');
    expect(languageForPygments('nosuch')).toBeNull();
  });

  test("listings' names with their dialects", () => {
    expect(languageForListings('Python')?.name).toBe('Python');
    expect(languageForListings('[Sharp]C')?.name).toBe('C#');
    expect(languageForListings('{[Objective]C}')?.name).toBe('Objective-C');
    expect(languageForListings('[ANSI]C')?.name).toBe('C');
    expect(languageForListings('[LaTeX]TeX')?.name).toBe('TeX');
    expect(languageForListings('[95]Fortran')?.name).toBe('Fortran');
    // a dialect TeXforge does not tell apart falls back to the language
    expect(languageForListings('[Unknown]C++')?.name).toBe('C++');
    expect(languageForListings('Brainfuck')).toBeNull();
  });

  test('file extensions', () => {
    expect(languageForFile('src/main.rs')?.name).toBe('Rust');
    expect(languageForFile('model.m')?.name).toBe('MATLAB');
    expect(languageForFile('Dockerfile')?.name).toBe('Dockerfile');
    expect(languageForFile('README')).toBeNull();
  });
});

describe('tokens', () => {
  const SAMPLE = [
    '#!/usr/bin/env thing',
    '/* a block comment */ // a line',
    'def f(x, y=2): return "s\\"tr" + \'c\' # comment',
    '\tint main(void) { printf("%d\\n", 1 - 2 * 3.5e-1); }',
    '<tag attr="v">text</tag> $var @deco {braces} [brackets]',
    '',
    '    """doc',
    'string""" `back` %percent ~tilde ^caret &amp; ünïcödé λ → 😀',
    'x'.repeat(200),
  ].join('\n');

  test.each(LANGUAGES.map((l) => [l.name, l] as const))('%s: never throws, never loses or adds a character', (_n, lang) => {
    const t = tokenize(SAMPLE, lang);
    expect(t.map((x) => x.value).join('')).toBe(SAMPLE);
    expect(t.every((x) => x.value !== '')).toBe(true);
  });

  test('Python: keywords, definitions, strings, comments, decorators', () => {
    const t = tokenize('@dec\ndef f(x):\n    return "s"  # c\n', languageForPygments('python')!);
    const of = (v: string) => t.find((x) => x.value === v)?.type;
    expect(of('def')).toBe('Keyword');
    expect(of('f')).toBe('Name.Function');
    expect(of('"s"')).toBe('Literal.String');
    expect(of('# c')).toBe('Comment');
    expect(of('@dec')).toBe('Name.Decorator');
  });

  test('C: the preprocessor and types', () => {
    const t = tokenize('#include <x.h>\nint n;\n', languageForPygments('c')!);
    expect(t[0]).toEqual({ type: 'Comment.Preproc', value: '#include <x.h>' });
    expect(t.find((x) => x.value === 'int')?.type).toBe('Keyword.Type');
  });

  test('token names: legacy, tag names with modifiers, several words, errors as text', () => {
    expect(pygmentsType('variable-2', null)).toBe('Name.Variable');
    expect(pygmentsType('variableName.definition', null)).toBe('Name.Function');
    expect(pygmentsType('string.special', null)).toBe('Literal.String.Other');
    expect(pygmentsType('number.unknownModifier', null)).toBe('Literal.Number');
    expect(pygmentsType('nonsense keyword', null)).toBe('Keyword');
    expect(pygmentsType('error', null)).toBe('Text');
    expect(pygmentsType(null, null)).toBe('Text');
  });
});
