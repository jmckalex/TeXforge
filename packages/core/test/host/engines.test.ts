/**
 * The checkpoint allowance scaled to the machine's memory (engines.ts `checkpointAllowance`).
 */
import { describe, expect, it } from 'vitest';
import { checkpointAllowance, engineFor } from '../../src/host/engines.ts';
import { formatRecipe } from '../../src/host/format.ts';
import { formatBuild, formatEngine, formatOutput } from '../../src/host/tree.ts';

const MiB = 1024 ** 2;
const GB = 1024 ** 3;

describe('checkpointAllowance', () => {
  it('a share of the memory, between 512 MiB and 2 GiB (pdfTeX) or 1 GiB (LuaTeX, XeTeX)', () => {
    const at = (kind: 'pdftex' | 'luatex' | 'xetex', gb: number) => checkpointAllowance(kind, gb * GB, {}) / MiB;
    expect([8, 16, 24, 32, 64, 128].map((g) => at('pdftex', g))).toEqual([512, 512, 768, 1024, 2048, 2048]);
    expect([8, 12, 16, 32, 64].map((g) => at('luatex', g))).toEqual([512, 768, 1024, 1024, 1024]);
    expect(at('xetex', 8)).toBe(512);
    expect(at('pdftex', 4)).toBe(512);
  });

  it('TEXFORGE_CHECKPOINT_MB sets it', () => {
    expect(checkpointAllowance('luatex', 64 * GB, { TEXFORGE_CHECKPOINT_MB: '300' })).toBe(300 * MiB);
    expect(checkpointAllowance('luatex', 64 * GB, { TEXFORGE_CHECKPOINT_MB: 'x' })).toBe(1024 * MiB);
  });

  it('every engine profile has one', () => {
    for (const n of ['pdflatex', 'pdftex', 'latex', 'lualatex', 'luatex', 'xelatex', 'xetex']) {
      const c = engineFor(n);
      expect(c.ok && c.profile.checkpointBytes).toBeGreaterThanOrEqual(512 * MiB);
    }
  });
});

describe('formatBuild', () => {
  it('LuaLaTeX runs on LuaHBTeX, as TeX Live’s; the others on their kind’s own build', () => {
    expect(formatBuild('lualatex', {})).toBe('luahbtex');
    expect(formatEngine('lualatex')).toBe('luatex');
    expect(formatBuild('latex', {})).toBe('pdftex');
    expect(formatBuild('plain', {})).toBe('pdftex');
    expect(formatBuild('dvilatex', {})).toBe('pdftex');
    expect(formatBuild('xelatex', {})).toBe('xetex');
    expect(formatBuild('xetex', {})).toBe('xetex');
  });
  it('plain LuaTeX runs on tfluatex, as TeX Live’s luatex runs on the luatex binary, whatever LuaLaTeX runs on', () => {
    expect(formatEngine('luatex')).toBe('luatex');
    expect(formatOutput('luatex')).toBe('pdf');
    expect(formatBuild('luatex', {})).toBe('luatex');
    expect(formatBuild('luatex', { TEXFORGE_LUALATEX_BUILD: 'luatex' })).toBe('luatex');
    expect(engineFor('luatex')).toMatchObject({ ok: true, profile: { name: 'luatex', kind: 'luatex', format: 'luatex', cacheTree: 'texmf-var/luatex' } });
  });
  it('its format is built from TeX Live’s luatex.ini, as fmtutil.cnf’s luatex line', () => {
    expect(formatRecipe('luatex')).toEqual({ kind: 'luatex', name: 'luatex', args: ['-ini', '-jobname=luatex', '-progname=luatex', '-interaction=nonstopmode', '--utc', 'luatex.ini'] });
  });
  it('TEXFORGE_LUALATEX_BUILD=luatex runs LuaLaTeX on tfluatex', () => {
    expect(formatBuild('lualatex', { TEXFORGE_LUALATEX_BUILD: 'luatex' })).toBe('luatex');
    expect(formatBuild('lualatex', { TEXFORGE_LUALATEX_BUILD: 'other' })).toBe('luahbtex');
  });
});
