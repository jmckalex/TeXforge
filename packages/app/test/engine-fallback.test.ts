// After a run: pdfTeX stopped because the document needs LuaTeX or XeTeX (shared/engine-fallback.ts),
// and the fingerprint of a preamble that a remembered switch is kept by (preambleKey).

import { describe, expect, it } from 'vitest';
import type { Diagnostic } from '@texforge/protocol';

import { mayFallBack, preambleKey, runNeedInLog, runNeedOf } from '../src/shared/engine-fallback.ts';

const error = (message: string): Diagnostic => ({ severity: 'error', kind: 'tex', message });

describe('the run’s errors that name an engine', () => {
  it('fontspec’s fatal error, its continuation lines joined', () => {
    const d = error('Fatal Package fontspec Error: The fontspec package requires either XeTeX or\n(fontspec)                      LuaTeX.\n(fontspec)                      \n(fontspec)                      You must change your typesetting engine.');
    expect(runNeedOf([d])).toEqual({ engine: 'lualatex', found: 'fontspec', said: 'The fontspec package requires either XeTeX or LuaTeX.' });
  });
  it('packages that stop on any engine but LuaTeX, named by their own error', () => {
    expect(runNeedOf([error('Package mycas Error: Not running under LuaLaTeX.\n\nSee the mycas package documentation for explanation.')])).toMatchObject({ engine: 'lualatex', found: 'mycas', said: 'Not running under LuaLaTeX.' });
    expect(runNeedOf([error('Package luacode Error: LuaTeX is required for this package. Aborting.\n\nSee the luacode package documentation for explanation.')])).toMatchObject({ engine: 'lualatex', found: 'luacode', said: 'LuaTeX is required for this package.' });
    expect(runNeedOf([error('Package pixels Error: This package requires LuaTeX')])).toMatchObject({ engine: 'lualatex', found: 'pixels' });
    expect(runNeedOf([error('Package lua-ul Error: LuaLaTeX required')])).toMatchObject({ engine: 'lualatex', found: 'lua-ul' });
  });
  it('a class that requires XeLaTeX', () => {
    expect(runNeedOf([error('Class thesisx Error: XeLaTeX is required to compile this document.\n\nSee the thesisx class documentation for explanation.')])).toMatchObject({ engine: 'xelatex', found: 'thesisx' });
  });
  it('the first such error; nothing else is read as a request', () => {
    expect(runNeedOf([error('Undefined control sequence'), error('Package a Error: Not running under LuaLaTeX.'), error('Class b Error: XeLaTeX is required to compile this document.')])).toMatchObject({ found: 'a' });
    expect(runNeedOf([error('Package babel Error: Unknown option `lua\'.'), error('LaTeX Error: File `luacode.sty\' not found.'), error('Package x Error: The option needs LuaTeX in a later version')])).toBeNull();
    expect(runNeedOf([{ severity: 'warning', kind: 'package', message: 'Package fontspec Warning: The fontspec package requires either XeTeX or LuaTeX' }])).toBeNull();
  });
});

describe('the run’s log', () => {
  it('iftex’s \\RequireLuaTeX and its kin, in their box of asterisks', () => {
    const box = (e: string) => ` ********************************************\n * ${e} is required to compile this document.\n * Sorry!\n ********************************************\n\n! Emergency stop.\n`;
    expect(runNeedInLog(box('LuaTeX'))).toEqual({ engine: 'lualatex', found: '\\RequireLuaTeX', said: 'LuaTeX is required to compile this document.' });
    expect(runNeedInLog(box('XeTeX'))).toMatchObject({ engine: 'xelatex', found: '\\RequireXeTeX' });
    expect(runNeedInLog(box('LuaTeX or XeTeX'))).toMatchObject({ engine: 'lualatex', found: '\\RequireTUTeX' });
    expect(runNeedInLog(box('pTeX'))).toBeNull();
  });
  it('an undefined \\directlua or XeTeX primitive at the end of the error’s first line of context', () => {
    expect(runNeedInLog('! Undefined control sequence.\n\\answer ->\\directlua \n                     {tex.print(6*7)}\nl.4 \\answer\n')).toEqual({ engine: 'lualatex', found: '\\directlua', said: 'Undefined control sequence \\directlua.' });
    expect(runNeedInLog('! Undefined control sequence.\nl.9 \\XeTeXinterchartoks\n                     \\cA\\cB{x}\n')).toMatchObject({ engine: 'xelatex', found: '\\XeTeXinterchartoks' });
    // a typing mistake, the logo, or \directlua further along the context: no
    expect(runNeedInLog('! Undefined control sequence.\nl.4 \\sectoin\n           {A}\n')).toBeNull();
    expect(runNeedInLog('! Undefined control sequence.\nl.4 \\XeTeX\n')).toBeNull();
    expect(runNeedInLog('! Undefined control sequence.\nl.4 \\foo\n               \\directlua{x}\n')).toBeNull();
  });
});

describe('which choices may give way', () => {
  it('pdfTeX chosen automatically, never one asked for', () => {
    expect(mayFallBack('pdflatex', 'default')).toBe(true);
    expect(mayFallBack('latex', 'pstricks')).toBe(true);
    for (const s of ['toml-file', 'toml', 'magic', 'plain', 'run'] as const) expect(mayFallBack('pdflatex', s)).toBe(false);
    expect(mayFallBack('lualatex', 'package')).toBe(false);
    expect(mayFallBack('pdftex', 'plain')).toBe(false);
  });
});

describe('a preamble’s fingerprint (a remembered switch is kept while it is the same)', () => {
  const DOC = '\\documentclass{article}\n\\usepackage{answer}   % the macros\n\\begin{document}\nThe answer is \\answer.\n\\end{document}\n';
  const key = preambleKey(DOC);

  it('a short hexadecimal word, the same for the same preamble', () => {
    expect(key).toMatch(/^[0-9a-f]{14}$/);
    expect(preambleKey(DOC)).toBe(key);
  });

  it('the body, comments, blank lines and spacing do not count', () => {
    expect(preambleKey(DOC.replace('The answer is', 'Now the answer is'))).toBe(key);
    expect(preambleKey(DOC.replace('% the macros', '% the macros, which call Lua'))).toBe(key);
    expect(preambleKey(DOC.replace('\\usepackage{answer}', '% a comment line\n\n\\usepackage{answer}'))).toBe(key);
    expect(preambleKey(DOC.replace('\\documentclass{article}', '\\documentclass{article}   '))).toBe(key);
    expect(preambleKey(DOC.replace('\\begin{document}', '\\begin{document}\\directlua{}'))).toBe(key);
  });

  it('a package added, taken out or commented out, the class changed: another fingerprint', () => {
    expect(preambleKey(DOC.replace('\\usepackage{answer}', '\\usepackage{amsmath}\n\\usepackage{answer}'))).not.toBe(key);
    expect(preambleKey(DOC.replace('\\usepackage{answer}', ''))).not.toBe(key);
    expect(preambleKey(DOC.replace('\\usepackage{answer}', '%\\usepackage{answer}'))).not.toBe(key);
    expect(preambleKey(DOC.replace('{article}', '{book}'))).not.toBe(key);
    // an escaped % is text, not a comment
    expect(preambleKey(DOC.replace('% the macros', '\\% the macros'))).not.toBe(key);
  });

  it('a \\begin{document} in a comment does not end the preamble; a file without one is read whole', () => {
    expect(preambleKey(DOC.replace('\\documentclass{article}', '\\documentclass{article}\n% \\begin{document}\n\\usepackage{x}'))).not.toBe(key);
    expect(preambleKey('\\input{macros}\nText.\n')).not.toBe(preambleKey('\\input{macros}\nOther text.\n'));
  });
});
