/**
 * The quick fixes' curated table (src/fixes/packages.ts) against TeX Live: each command and
 * environment is defined once its package is loaded, and not in a document that loads nothing,
 * so the fix that adds a `\usepackage` line never offers a package for a name the kernel has or
 * the package lacks. Typesets one small document per package with TeX Live's pdfLaTeX (LuaLaTeX
 * for the packages that need it), when TeX Live is installed.
 */

import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

import { afterAll, describe, expect, it } from 'vitest';

import { COMMANDS } from '../src/completions-data.ts';
import { CLASS_COMMANDS, CURATED_PACKAGES, KERNEL_ENVIRONMENTS, NOT_IN_BASE, NOT_IN_BASE_PACKAGES, curatedDefiners, curatedNames } from '../src/fixes/packages.ts';

const run = promisify(execFile);
const TEXBIN = ['/Library/TeX/texbin', '/usr/local/texlive/2025/bin/universal-darwin', '/usr/bin'].find((d) => existsSync(path.join(d, 'pdflatex')));
const scratch = mkdtempSync(path.join(os.tmpdir(), 'tf-fix-packages-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

/** Packages that load only under a Unicode engine. */
const UNICODE = new Set(['fontspec', 'unicode-math']);

const words = (s: string | undefined): string[] => (s ? s.split(/\s+/).filter(Boolean) : []);

/** Lines that test each name after `\begin{document}`: `MISSING:` when undefined (`present`: `DEFINED:` when defined). */
function probes(commands: readonly string[], environments: readonly string[], present: boolean): string {
  const out: string[] = [];
  for (const c of commands) out.push(`\\expandafter\\ifx\\csname ${c}\\endcsname\\relax ${present ? '' : `\\typeout{MISSING:\\string\\${c}}`}\\else ${present ? `\\typeout{DEFINED:\\string\\${c}}` : ''}\\fi`);
  for (const e of environments) out.push(`\\expandafter\\ifx\\csname ${e}\\endcsname\\relax ${present ? '' : `\\typeout{MISSING:env ${e}}`}\\else ${present ? `\\typeout{DEFINED:env ${e}}` : ''}\\fi`);
  return out.join('\n');
}

async function typeset(name: string, text: string, engine = 'pdflatex'): Promise<string> {
  const dir = path.join(scratch, name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, 'doc.tex'), text);
  await run(path.join(TEXBIN!, engine), ['-interaction=nonstopmode', '-no-shell-escape', 'doc.tex'], { cwd: dir, timeout: 120_000 }).catch(() => undefined);
  return readFileSync(path.join(dir, 'doc.log'), 'latin1');
}

const said = (log: string, tag: string): string[] => [...log.matchAll(new RegExp(`^${tag}:(.*)$`, 'gm'))].map((m) => m[1]!.trim());

describe('the curated table', () => {
  it('ranks a name by its packages, in order of use, with the preferred first', () => {
    expect(curatedDefiners('includegraphics', 'command')).toEqual(['graphicx']);
    expect(curatedDefiners('url', 'command')).toEqual(['url', 'hyperref']);
    expect(curatedDefiners('mathbb', 'command')).toEqual(['amssymb', 'amsfonts']);
    expect(curatedDefiners('align', 'environment')).toEqual(['amsmath']);
    expect(curatedDefiners('textbf', 'command')).toEqual([]);
  });

  it('places every command completion offers: kernel, a curated package or a class', () => {
    // a completion name that a package defines must be in the table, or a misspelling could be
    // corrected to a name the document does not have
    const known = curatedNames('command');
    const kernel = COMMANDS.map((c) => c.name).filter((n) => !known.has(n) && !CLASS_COMMANDS[n]);
    expect(kernel).not.toContain('includegraphics');
    expect(kernel).not.toContain('toprule');
    expect(kernel).not.toContain('citep');
  });
});

describe.skipIf(!TEXBIN)('against TeX Live', () => {
  it('no curated name is defined by the kernel and the standard classes alone', { timeout: 120_000 }, async () => {
    const commands = [...curatedNames('command').keys()];
    const environments = [...curatedNames('environment').keys()];
    const log = await typeset('kernel', `\\documentclass{article}\n\\begin{document}\n${probes(commands, environments, true)}\n\\end{document}\n`);
    expect(said(log, 'DEFINED')).toEqual([]);
  });

  it('the completion list\'s kernel commands are defined with no package', { timeout: 120_000 }, async () => {
    const known = curatedNames('command');
    // \relax and \protect compare equal to \relax; \tabularnewline is \relax outside a table
    const kernel = COMMANDS.map((c) => c.name).filter((n) => !known.has(n) && !CLASS_COMMANDS[n] && !n.endsWith('*') && !['relax', 'protect', 'tabularnewline'].includes(n));
    const log = await typeset('kernel-commands', `\\documentclass{article}\n\\begin{document}\n${probes(kernel, KERNEL_ENVIRONMENTS.filter((e) => !['abstract', 'titlepage', 'thebibliography', 'theindex'].includes(e)), false)}\n\\end{document}\n`);
    expect(said(log, 'MISSING')).toEqual([]);
  });

  it('the symbols "not provided in base LaTeX2e" stop the run without a package and typeset with each one offered', { timeout: 120_000 }, async () => {
    const body = NOT_IN_BASE.map((n) => `$\\${n}$`).join('\n');
    const none = await typeset('not-in-base', `\\documentclass{article}\n\\begin{document}\n${body}\n\\end{document}\n`);
    expect([...none.matchAll(/^! LaTeX Error: Command \\(\w+) not provided in base LaTeX2e/gm)].map((m) => m[1])).toEqual([...NOT_IN_BASE]);
    for (const pkg of NOT_IN_BASE_PACKAGES) {
      const log = await typeset(`not-in-base-${pkg}`, `\\documentclass{article}\n\\usepackage{${pkg}}\n\\begin{document}\n${body}\n\\end{document}\n`);
      expect(log, pkg).not.toMatch(/^! /m);
    }
  });

  it('each package defines its names', { timeout: 600_000 }, async () => {
    const missing: string[] = [];
    const queue = [...CURATED_PACKAGES];
    const worker = async (): Promise<void> => {
      for (let e = queue.shift(); e; e = queue.shift()) {
        const opts = e.options ? `[${e.options}]` : '';
        const engine = UNICODE.has(e.pkg) ? 'lualatex' : 'pdflatex';
        const body = probes(words(e.commands), words(e.environments), false);
        const inside = e.inside ? `\\begin{${e.inside}}\n${body}\n\\end{${e.inside}}` : body;
        const log = await typeset(`pkg-${e.pkg}-${e.inside ?? ''}`, `\\documentclass{article}\n\\usepackage${opts}{${e.pkg}}\n\\begin{document}\n${inside}\n\\typeout{PROBED}\n\\end{document}\n`, engine);
        if (!/^PROBED$/m.test(log)) missing.push(`${e.pkg}: did not load`);
        for (const m of said(log, 'MISSING')) missing.push(`${e.pkg}: ${m}`);
      }
    };
    await Promise.all(Array.from({ length: 6 }, worker));
    expect(missing).toEqual([]);
  });
});
