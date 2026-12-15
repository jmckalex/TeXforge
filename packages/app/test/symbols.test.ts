/**
 * The symbol palette's table (shared/symbols.ts), typeset: every entry in one document with the
 * packages the table declares, under pdfLaTeX and LuaLaTeX (TeX Live's own programs, as the
 * owner's machine has them), with no error. And the entries that declare no package, in a
 * document that loads none: so a `package` left out would show. Skipped where TeX Live is not
 * installed. LuaLaTeX's font cache goes to a folder under the system's temporary folder, never
 * the user's.
 */

import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

import { afterAll, describe, expect, it } from 'vitest';

import { COMMANDS } from '../src/shared/commands/index.ts';
import { searchSymbols, SYMBOLS, SYMBOL_TABS, symbolById } from '../src/shared/symbols.ts';

const run = promisify(execFile);
const TEXBIN = ['/Library/TeX/texbin', '/usr/local/texlive/2025/bin/universal-darwin', '/usr/bin'].find((d) => existsSync(path.join(d, 'pdflatex')));
const scratch = mkdtempSync(path.join(os.tmpdir(), 'tf-symbols-'));
const fontCache = path.join(os.tmpdir(), 'texforge-test-texmfvar');
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

/** Fields to their placeholders (`${1:a}` → a, `${1}` → x). */
export function plain(latex: string): string {
  let s = latex;
  for (let i = 0; i < 4; i++) s = s.replace(/\$\{\d+:((?:[^{}]|\{[^{}]*\})*)\}/g, '$1');
  return s.replace(/\$\{\d+\}/g, 'x');
}

function documentOf(entries: typeof SYMBOLS, packages: string[]): string {
  const lines = entries.map((s) => {
    const body = plain(s.latex).trim();
    // environments and multi-line templates go in a display
    return body.includes('\\begin{') || body.includes('\n') ? `\\[ ${body} \\] % ${s.id}` : `\\( ${body} \\) % ${s.id}\\par`;
  });
  return [
    '\\documentclass{article}',
    ...packages.map((p) => `\\usepackage{${p}}`),
    '\\begin{document}',
    ...lines,
    '\\end{document}',
    '',
  ].join('\n');
}

async function typeset(engine: 'pdflatex' | 'lualatex', name: string, tex: string): Promise<{ ok: boolean; errors: string[] }> {
  const dir = path.join(scratch, `${name}-${engine}`);
  mkdirSync(dir, { recursive: true });
  mkdirSync(fontCache, { recursive: true });
  writeFileSync(path.join(dir, 'doc.tex'), tex);
  let ok = true;
  try {
    await run(path.join(TEXBIN!, engine), ['-interaction=nonstopmode', '-halt-on-error', '-no-shell-escape', 'doc.tex'], {
      cwd: dir,
      env: { ...process.env, TEXMFVAR: fontCache, TEXMFCACHE: fontCache },
      timeout: 240_000,
      maxBuffer: 16 * 1024 * 1024,
    });
  } catch {
    ok = false;
  }
  const log = existsSync(path.join(dir, 'doc.log')) ? readFileSync(path.join(dir, 'doc.log'), 'latin1') : '';
  const errors = log.split('\n').filter((l) => l.startsWith('! ') || /^Missing character/.test(l) || /Undefined control sequence/.test(l));
  return { ok: ok && existsSync(path.join(dir, 'doc.pdf')), errors };
}

describe('the symbol table', () => {
  it('has the eight tabs, unique ids, and finds by name and command', () => {
    expect(SYMBOLS.length).toBe(360);
    expect(new Set(SYMBOLS.map((s) => s.id)).size).toBe(SYMBOLS.length);
    expect(new Set(SYMBOLS.map((s) => s.tab))).toEqual(new Set(SYMBOL_TABS.map((t) => t.id)));
    expect(symbolById('greek.alpha')?.latex).toBe('\\alpha');
    expect(searchSymbols('\\mapsto')[0]?.label).toBe('\\mapsto');
    expect(searchSymbols('subset').map((s) => s.label)).toContain('\\subseteq');
    expect(searchSymbols('arrow').length).toBeGreaterThan(20);
    expect(symbolById('misc.hbar')?.package).toBeUndefined();
    expect(symbolById('operators.lhd')?.package).toBe('amssymb');
    expect(symbolById('templates.pmatrix-2x2')?.package).toBe('amsmath');
  });

  it('templates are written with fields the editor understands', () => {
    for (const s of SYMBOLS) {
      if (!s.template) continue;
      expect(s.latex, s.id).toMatch(/\$\{1(:|\})/);
    }
    // the Insert menu and the palette share the template syntax
    expect(COMMANDS.find((c) => c.id === 'insert.fraction')?.insert?.template).toBe('\\frac{${1}}{${2}}');
  });
});

describe.skipIf(!TEXBIN)('typeset under TeX Live', () => {
  for (const engine of ['pdflatex', 'lualatex'] as const) {
    it(`every entry, with the packages declared (${engine})`, { timeout: 300_000 }, async () => {
      const packages = [...new Set(SYMBOLS.flatMap((s) => (s.package ? [s.package] : [])))].sort();
      expect(packages).toEqual(['amsmath', 'amssymb']);
      const r = await typeset(engine, 'all', documentOf(SYMBOLS, packages));
      expect(r.errors).toEqual([]);
      expect(r.ok).toBe(true);
    });

    it(`the entries that declare no package, with none loaded (${engine})`, { timeout: 300_000 }, async () => {
      const r = await typeset(engine, 'base', documentOf(SYMBOLS.filter((s) => !s.package), []));
      expect(r.errors).toEqual([]);
      expect(r.ok).toBe(true);
    });
  }
});
