import { describe, expect, it } from 'vitest';
import { texTokens, firstDifference } from '../src/oracle.ts';
import { LAYOUT_ENVS, VERBATIM_ENVS } from '../src/tables.ts';

const opts = {
  isVerbatimEnv: (n: string) => VERBATIM_ENVS.has(n),
  isLayoutEnv: (n: string) => LAYOUT_ENVS.has(n),
};
const tok = (s: string) => texTokens(s, opts);
const same = (a: string, b: string) => firstDifference(tok(a), tok(b)) === null;

describe('the reader model', () => {
  it('reads end of line as a space, \\par or nothing', () => {
    expect(tok('a b')).toEqual(['11:a', ' ', '11:b', ' ']);
    expect(tok('a\nb')).toEqual(['11:a', ' ', '11:b', ' ']);
    expect(tok('a\n\nb')).toEqual(['11:a', ' ', '\\par', '11:b', ' ']);
    expect(tok('\\foo\nb')).toEqual(['\\foo', '11:b', ' ']);
  });
  it('treats a final line without terminator like one with', () => {
    expect(tok('a\n')).toEqual(tok('a'));
    expect(tok('a\r\nb\r\n')).toEqual(tok('a\nb\n'));
    expect(tok('a\rb')).toEqual(tok('a\nb'));
  });
  it('removes trailing spaces but not tabs', () => {
    expect(tok('\\ \nx')).toEqual(['\\\r', '11:x', ' ']);
    expect(tok('\\\t\nx')).toEqual(['\\\t', '11:x', ' ']);
  });
  it('skips spaces in states N and S', () => {
    expect(same('a b', 'a   \t b')).toBe(true);
    expect(same('a b', 'a\n     b')).toBe(true);
    expect(same('\\foo b', '\\foo\n\n b')).toBe(false);
    expect(same('\\foo  b', '\\foo b')).toBe(true);
    expect(same('\\foo b', '\\foob')).toBe(false);
  });
  it('drops comments with their line end', () => {
    expect(tok('a% c\nb')).toEqual(['11:a', '11:b', ' ']);
    expect(same('a % c\nb', 'a % c b')).toBe(false);
    expect(same('a%\nb', 'a b')).toBe(false);
    expect(same('a\n% c\nb', 'a\nb')).toBe(true);
  });
  it('distinguishes \\ at end of line from a control space', () => {
    expect(same('a\\\nb', 'a\\ b')).toBe(false);
    expect(same('a\\ b', 'a\\  b')).toBe(true);
  });
  it('reads ^^ notation, including at the end of a line', () => {
    expect(tok('^^41')).toEqual(['11:A', ' ']);
    expect(tok('a^^\nb')).toEqual(['11:a', '11:M', '11:b', ' ']);
    expect(same('a^^\nb', 'a^^ b')).toBe(false);
    expect(tok('a^^Mb c')).toEqual(['11:a', ' ']);
  });
  it('knows the default category codes', () => {
    expect(tok('{$&#^_~}')).toEqual(['1:{', '3:$', '4:&', '6:#', '7:^', '8:_', '13:~', '2:}', ' ']);
    expect(tok('@')).toEqual(['12:@', ' ']);
    expect(tok('\\makeatletter\\a@b c')).toEqual(['\\makeatletter', '\\a@b', '11:c', ' ']);
  });
});

describe('inline verbatim', () => {
  it('compares \\verb as bytes', () => {
    expect(same('\\verb|a  b| c', '\\verb|a b| c')).toBe(false);
    expect(same('\\verb|a b| c', '\\verb|a b|\nc')).toBe(true);
    expect(tok('\\verb|%| x')).toEqual(['V:\\verb|%|', ' ', '11:x', ' ']);
  });
  it('knows that % in \\url is not a comment', () => {
    expect(same('\\url{a%b} c\nd', '\\url{a%b} c d')).toBe(true);
    expect(same('\\href{a%b}{x y} c', '\\href{a%b}{x\ny} c')).toBe(true);
  });
  it('makes an unterminated \\verb take its line end with it', () => {
    expect(same('\\verb|a\nb', '\\verb|a b')).toBe(false);
  });
  it('follows \\MakeShortVerb and classes that declare short verbatim', () => {
    expect(same('\\MakeShortVerb{\\|}\n|a  b|', '\\MakeShortVerb{\\|}\n|a b|')).toBe(false);
    expect(same('|a  b|', '|a b|')).toBe(true);
    const doc = (body: string) => `\\documentclass{ltxdoc}\n\\begin{document}\n${body}\n\\end{document}\n`;
    expect(same(doc('|a  b|'), doc('|a b|'))).toBe(false);
  });
});

describe('\\obeylines and \\obeyspaces', () => {
  it('makes line ends count until the group ends', () => {
    expect(same('{\\obeylines a\nb}', '{\\obeylines a b}')).toBe(false);
    expect(same('{\\obeylines a}\nb', '{\\obeylines a} b')).toBe(true);
    expect(same('{\\obeyspaces a  b}', '{\\obeyspaces a b}')).toBe(false);
    expect(same('\\begin{center}\\obeylines a\nb\\end{center} c\nd', '\\begin{center}\\obeylines a\nb\\end{center} c d')).toBe(true);
  });
});

describe('protected regions as bytes', () => {
  it('compares verbatim environments as bytes, the \\end line included', () => {
    const a = '\\begin{verbatim}\n  a  b\n\\end{verbatim}';
    expect(same(a, '\\begin{verbatim}\na b\n\\end{verbatim}')).toBe(false);
    expect(same(a, '  \\begin{verbatim}\n  a  b\n\\end{verbatim}')).toBe(true);
    expect(same(a, '\\begin{verbatim}\n  a  b\n  \\end{verbatim}')).toBe(false);
  });
  it('compares layout environments as bytes except the indentation of their \\end line', () => {
    const a = '\\begin{equation}\n  a = b\n\\end{equation}';
    expect(same(a, '  \\begin{equation}\n  a = b\n  \\end{equation}')).toBe(true);
    expect(same(a, '\\begin{equation}\na = b\n\\end{equation}')).toBe(false);
    expect(same(a, '\\begin{equation}\n  a =\n  b\n\\end{equation}')).toBe(false);
    const n = '\\begin{tabular}{l}\n\\begin{tabular}{l} x \\end{tabular}\n  y\n\\end{tabular}';
    expect(same(n, n.replace('  y', 'y'))).toBe(false);
  });
  it('compares display mathematics as bytes', () => {
    expect(same('\\[\n  a\n\\]', '\\[\na\n\\]')).toBe(false);
    expect(same('\\[\n  a\n\\]', '\\[\n  a\n  \\]')).toBe(true);
    expect(same('x $$ a  b $$ y', 'x $$ a b $$ y')).toBe(false);
    expect(same('x $a  b$ y', 'x $a b$ y')).toBe(true);
    expect(same('x $a$$b$ y', 'x $a$$b$\ny')).toBe(true);
  });
  it('compares the preamble and what follows \\end{document} as bytes', () => {
    const d = (pre: string, post: string) => `\\documentclass{article}\n${pre}\\begin{document}\nhi there\n\\end{document}\n${post}`;
    expect(same(d('\\usepackage{x}\n', ''), d('  \\usepackage{x}\n', ''))).toBe(false);
    expect(same(d('', 'a  b'), d('', 'a b'))).toBe(false);
    expect(same(d('', ''), d('', '').replace('hi there', 'hi\nthere'))).toBe(true);
  });
  it('compares texforge: off regions as bytes', () => {
    const a = 'x\n% texforge: off\na  b\n% texforge: on\ny  z';
    expect(same(a, a.replace('a  b', 'a b'))).toBe(false);
    expect(same(a, a.replace('y  z', 'y z'))).toBe(true);
  });
});
