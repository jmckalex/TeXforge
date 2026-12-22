/**
 * The package name at a position (src/package-docs.ts), for Help → Documentation for Package at
 * Cursor and the context menu: `|` marks the position.
 */
import { describe, expect, it } from 'vitest';

import { packageAt } from '../src/package-docs.ts';

const at = (marked: string): string | null => {
  const pos = marked.indexOf('|');
  return packageAt(marked.slice(0, pos) + marked.slice(pos + 1), pos)?.name ?? null;
};

describe('packageAt', () => {
  it('a single name: anywhere on the command, its options and its date', () => {
    expect(at('\\usepackage{siun|itx}')).toBe('siunitx');
    expect(at('\\use|package{siunitx}')).toBe('siunitx');
    expect(at('|\\usepackage{siunitx}')).toBe('siunitx');
    expect(at('\\usepackage{siunitx}|')).toBe('siunitx');
    expect(at('\\usepackage[det|ect-all]{siunitx}')).toBe('siunitx');
    expect(at('\\usepackage[a=b,\n  c]{siunitx}[2024/01/01|]')).toBe('siunitx');
    expect(at('\\documentclass[11pt]{art|icle}')).toBe('article');
    expect(at('\\RequirePackage{xcol|or}')).toBe('xcolor');
    expect(at('\\LoadClassWithOptions{rep|ort}')).toBe('report');
  });

  it('a list: the name the position is on; on the command, none', () => {
    expect(at('\\usepackage{amsmath,ams|symb}')).toBe('amssymb');
    expect(at('\\usepackage{amsmath, amssymb,\n  |amsthm}')).toBe('amsthm');
    expect(at('\\usepackage{amsmath|,amssymb}')).toBe('amsmath');
    expect(at('\\use|package{amsmath,amssymb}')).toBeNull();
  });

  it('\\PassOptionsToPackage: the second group', () => {
    expect(at('\\PassOptionsToPackage{nam|es}{xcolor}')).toBe('xcolor');
    expect(at('\\PassOptionsToPackage{names}{xco|lor}')).toBe('xcolor');
  });

  it('elsewhere: nothing', () => {
    expect(at('\\usepackage{siunitx} some |text')).toBeNull();
    expect(at('\\usepackage{siunitx}\n\\begin{doc|ument}')).toBeNull();
    expect(at('\\section{use|package}')).toBeNull();
    expect(at('\\usepackage{\\mypkg|}')).toBeNull();
    expect(at('\\usepackage{sub/fi|le}')).toBeNull();
    // the next command is not the first's
    expect(at('\\usepackage{a}\n\\usepackage{b|}')).toBe('b');
    expect(at('\\usepackage{a}{|b}')).toBeNull();
    // unclosed
    expect(at('\\usepackage{siun|itx')).toBeNull();
    // a blank line ends the search
    expect(at('\\usepackage[a,\n\n b|]{x}')).toBeNull();
  });
});
