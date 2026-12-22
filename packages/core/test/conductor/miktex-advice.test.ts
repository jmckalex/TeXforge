/**
 * The advice on a file MiKTeX lacks (conductor.ts `missingAdvice`, `diagnosticOf` with the trees'
 * `miktexPackage`): the MiKTeX package that has it, named for the user to install; TeXforge never
 * installs into MiKTeX. Other trees keep the general advice.
 */
import { describe, expect, it } from 'vitest';
import { diagnosticOf, missingAdvice, splitTerminal } from '../../src/conductor/conductor.ts';
import { NoTexLive, noTexMessage } from '../../src/host/distribution.ts';
import type { DiagRecord } from '../../src/host/engine-host.ts';

const PACKAGES: Record<string, string> = {
  'natbib.sty': 'natbib',
  'ngerman.ldf': 'babel-german',
  'lua-uni-data.lua': 'lua-uni-algos',
  'texgyretermes-regular.otf': 'tex-gyre',
};
const pkg = (name: string) => PACKAGES[name] ?? null;

function record(message: string, extra: Partial<DiagRecord> = {}): DiagRecord {
  return { kind: 'error', message, help: '', path: '/p/main.tex', line: 3, clock: 0, page: 0, order: 0, ...extra };
}

describe('advice on a file MiKTeX lacks', () => {
  it('a file not found: its package, and how to install it', () => {
    const d = diagnosticOf(record("LaTeX Error: File `natbib.sty' not found."), () => undefined, pkg);
    expect(d.kind).toBe('file');
    expect(d.help).toMatch(/^The document asks for natbib\.sty, which is in the MiKTeX package natbib, not installed\. /);
    expect(d.help).toContain('`miktex packages install natbib`');
    const none = diagnosticOf(record("LaTeX Error: File `nothing.sty' not found."), () => undefined, pkg);
    expect(none.help).toContain('no MiKTeX package has a file of that name');
    // the client offers to install the package (a button); none for a file no package has
    expect(d).toMatchObject({ needs: 'miktex-package', package: 'natbib' });
    expect(d.help).toContain('Install it with the button');
    expect(none.needs).toBeUndefined();
    expect(none.package).toBeUndefined();
    expect(diagnosticOf(record("Package babel Error: Unknown option 'ngerman'."), () => undefined, pkg)).toMatchObject({ needs: 'miktex-package', package: 'babel-german' });
    // a warning is no reason to install anything
    expect(diagnosticOf(record("LaTeX Error: File `natbib.sty' not found.", { kind: 'overfull-hbox' }), () => undefined, pkg).needs).toBeUndefined();
  });

  it("babel's unknown language, a Lua module, fontspec's font by file name", () => {
    expect(missingAdvice("Package babel Error: Unknown option 'ngerman'.", null, pkg)).toMatch(/^babel's language ngerman \(ngerman\.ldf\) is in the MiKTeX package babel-german/);
    expect(missingAdvice("expl3.lua:318: module 'lua-uni-data' not found:", null, pkg)).toMatch(/^The Lua module lua-uni-data \(lua-uni-data\.lua\) is in the MiKTeX package lua-uni-algos/);
    expect(missingAdvice('Package fontspec Error: (fontspec) The font "texgyretermes-regular" cannot be found;', null, pkg)).toMatch(/^The font texgyretermes-regular \(texgyretermes-regular\.otf\) is in the MiKTeX package tex-gyre/);
    expect(missingAdvice('Font TU/x(0)/m/n/10=[texgyretermes-regular.otf]/OT at 10.0pt not loadable: Metric (TFM) file or installed font not found', null, pkg)).toMatch(/^The font texgyretermes-regular\.otf is in the MiKTeX package tex-gyre/);
    // A format build's whole log (MiKTeX 25.12 basic, LuaLaTeX): the module far above the tail the message shows.
    const log = `Inserting \`ltx.luadata' in \`pre_dump'./t/3/tex/latex/l3kernel/expl3.lua:318: module 'lua-uni-data' not found:\n\t[kpse lua searcher] file not found: 'lua-uni-data'\n${'! Undefined control sequence.\n\\str_if_eq:eeT #1#2->\\if:w 0\\__str_if_eq:nn\n'.repeat(40)}`;
    expect(missingAdvice(log.split('\n').slice(-25).join('\n'), null, pkg)).toBeNull();
    expect(missingAdvice(log, null, pkg)).toMatch(/^The Lua module lua-uni-data \(lua-uni-data\.lua\) is in the MiKTeX package lua-uni-algos/);
    // A font named by its name, or a language no package has: nothing to add.
    expect(missingAdvice('Package fontspec Error: The font "TeX Gyre Termes" cannot be found;', null, pkg)).toBeNull();
    expect(missingAdvice("Package babel Error: Unknown option 'klingon'.", null, pkg)).toBeNull();
    const d = diagnosticOf(record("Package babel Error: Unknown option 'ngerman'.", { help: 'Valid options are …' }), () => undefined, pkg);
    expect(d.help).toMatch(/^babel's language ngerman .*\n\nValid options are …$/s);
  });

  it('other trees (no miktexPackage): the general advice, unchanged', () => {
    const d = diagnosticOf(record("LaTeX Error: File `natbib.sty' not found."), () => undefined);
    expect(d.help).toContain('tlmgr install <package>');
    expect(missingAdvice("Package babel Error: Unknown option 'ngerman'.", null, undefined)).toBeNull();
    expect(diagnosticOf(record("Package babel Error: Unknown option 'ngerman'."), () => undefined).help).toBeUndefined();
    expect(d.needs).toBeUndefined();
  });
});

describe('no TeX installed: the words for each system (the owner\'s, 2026-12-20)', () => {
  it('Windows names MiKTeX and TeX Live; Linux the distribution\'s packages; the Mac MacTeX', () => {
    expect(noTexMessage('win32')).toBe('TeXforge needs a TeX distribution, and none was found on this computer. Install MiKTeX (https://miktex.org/download) or TeX Live (https://tug.org/texlive/).');
    expect(noTexMessage('linux')).toBe("TeXforge needs TeX Live, and none was found on this computer. Install it from your distribution's packages, or from https://tug.org/texlive/.");
    expect(noTexMessage('darwin')).toMatch(/^TeXforge needs TeX Live, and none was found on this computer\. On a Mac, install MacTeX/);
    expect(new NoTexLive([], 'win32').message).toBe(noTexMessage('win32'));
  });
});

describe('a stop: the hover’s words apart from the terminal', () => {
  const TAIL = 'Last lines of the terminal:\n(/t/3/tex/latex/amsmath/amstext.sty)\n(/t/3/tex/latex/pgf/frontendlayer/tikz.sty)';
  it('TeX’s echo of the prompt it cannot answer goes; the terminal is its own field', () => {
    expect(splitTerminal(`*** (cannot \\read from terminal in nonstop modes)\n\n${TAIL}`)).toEqual({ help: undefined, terminal: TAIL });
    expect(splitTerminal(`If you really absolutely need more capacity,\nyou can ask a wizard to enlarge me.\n\n${TAIL}`)).toEqual({ help: 'If you really absolutely need more capacity,\nyou can ask a wizard to enlarge me.', terminal: TAIL });
    expect(splitTerminal('The terminal shows nothing.')).toEqual({ help: undefined, terminal: 'The terminal shows nothing.' });
    expect(splitTerminal('Only help.')).toEqual({ help: 'Only help.', terminal: undefined });
  });

  it('a package MiKTeX lacks, as the run stops on it: the advice alone in the help (Windows 11, 2026-12-20)', () => {
    const d = diagnosticOf(record("LaTeX Error: File `natbib.sty' not found.", { kind: 'fatal', help: `*** (cannot \\read from terminal in nonstop modes)\n\n${TAIL}` }), () => undefined, pkg);
    expect(d.help).toMatch(/^The document asks for natbib\.sty, which is in the MiKTeX package natbib, not installed\. Install it with the button .* typeset again\.$/);
    expect(d.help).not.toContain('cannot \\read');
    expect(d.terminal).toBe(TAIL);
  });
});
