// tf watch --once, tf replay, tf bench: the commands run through the real session.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { host } from '@texforge/core';
import { main } from '../src/main.ts';
import { outsideOf, parseArgs, projectEngine } from '../src/args.ts';

const ROOT = host.REPO_ROOT;
const tree = host.findTree();

function capture() {
  const lines: string[] = [];
  const spy = vi.spyOn(console, 'log').mockImplementation((...a: unknown[]) => void lines.push(a.join(' ')));
  return { lines, restore: () => spy.mockRestore() };
}

describe('tf arguments', () => {
  it("files outside the project: 'any' by default; --confine and --allow-outside (repeatable) make a list", () => {
    expect(outsideOf(parseArgs(['main.tex']))).toBe('any');
    expect(outsideOf(parseArgs(['main.tex', '--confine'], ['confine']))).toEqual([]);
    expect(outsideOf(parseArgs(['--confine', 'main.tex', '--allow-outside', '/a/refs.bib', '--allow-outside', 'rel/dir'], ['confine']))).toEqual(['/a/refs.bib', path.resolve('rel/dir')]);
    // --allow-outside alone confines too.
    expect(outsideOf(parseArgs(['main.tex', '--allow-outside', '/a']))).toEqual(['/a']);
  });

  it('the engine: --engine, then the file’s [engines] entry, then [project] engine, then % !TeX program', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tf-engines-'));
    try {
      fs.mkdirSync(path.join(dir, 'talks'));
      for (const f of ['main.tex', 'talks/Slides.tex']) fs.writeFileSync(path.join(dir, f), '% !TeX program = xelatex\n\\documentclass{article}\n');
      const engine = (file: string, ...flags: string[]): string => projectEngine(parseArgs([file, ...flags]), dir, path.join(dir, file));
      expect(engine('main.tex')).toBe('xelatex');
      fs.writeFileSync(path.join(dir, '.texforge.toml'), '[project]\nengine = "pdflatex"  # all\n\n[engines]\n"./talks/slides.tex" = "lualatex"\n');
      expect(engine('talks/Slides.tex')).toBe('lualatex');
      expect(engine('main.tex')).toBe('pdflatex');
      expect(engine('talks/Slides.tex', '--engine', 'latex')).toBe('latex');
      fs.writeFileSync(path.join(dir, '.texforge.toml'), "[engines]\n'talks/Slides.tex' = \"nonsense\"\n");
      expect(engine('talks/Slides.tex')).toBe('xelatex');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe.skipIf(!tree)('tf', () => {
  it('watch --once typesets to settled and prints status', { timeout: 60_000 }, async () => {
    const c = capture();
    const code = await main(['watch', path.join(ROOT, 'corpus/article/main.tex'), '--once', '--quiet']);
    c.restore();
    expect(code).toBe(0);
    expect(c.lines.some((l) => /settled epoch \d+, 6 pages current of 6/.test(l))).toBe(true);
  });

  it('replay checks a script against the reference', { timeout: 120_000 }, async () => {
    const c = capture();
    const code = await main(['replay', path.join(ROOT, 'packages/core/test/oracle/regressions/article-end-at-last-point.json')]);
    c.restore();
    expect(code).toBe(0);
    expect(c.lines).toContain('oracle: no difference');
    expect(c.lines.some((l) => l.startsWith('keystrokes:'))).toBe(true);
  });

  it('bench measures open, a whole pass and keystrokes', { timeout: 120_000 }, async () => {
    const c = capture();
    const code = await main(['bench', path.join(ROOT, 'corpus/article/main.tex'), '--keys', '5', '--interval', '100']);
    c.restore();
    expect(code).toBe(0);
    expect(c.lines.some((l) => l.startsWith('whole pass:'))).toBe(true);
    expect(c.lines.some((l) => /keystroke-to-target ms\s+p50/.test(l))).toBe(true);
    expect(c.lines.some((l) => /keystroke-to-changed ms\s+p50/.test(l))).toBe(true);
  });
});
