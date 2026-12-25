// tf picture report: through real sessions, on papers of the TikZ corpus (corpus/tikz-pictures, a
// paper of tikz-cd diagrams among them), the report is the corpus's golden report (made by the tikz
// package's own test with its test helper), the project folder is left as it was, and a picture in
// an \input file is read with --main.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { host } from '@texforge/core';
import { main } from '../src/main.ts';

const CORPUS = path.join(host.REPO_ROOT, 'corpus/tikz-pictures');
const tree = host.findTree();

async function run(args: string[]): Promise<{ code: number; out: string }> {
  const lines: string[] = [];
  const spy = vi.spyOn(console, 'log').mockImplementation((...a: unknown[]) => void lines.push(a.join(' ')));
  try {
    return { code: await main(args), out: lines.join('\n') };
  } finally {
    spy.mockRestore();
  }
}
const listing = (dir: string): string => fs.readdirSync(dir).map((f) => `${f} ${fs.statSync(path.join(dir, f)).mtimeMs}`).sort().join('\n');

describe.skipIf(!tree)('tf picture report', () => {
  it('a paper: the golden report, and the folder untouched', { timeout: 300_000 }, async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tf-picture-test-'));
    try {
      const papers = ['macros.tex', 'inline.tex', 'tikzcd-forms.tex'];
      for (const f of papers) fs.copyFileSync(path.join(CORPUS, f), path.join(dir, f));
      const before = listing(dir);
      for (const f of papers) {
        const r = await run(['picture', 'report', path.join(dir, f), '--items', '--engine', 'pdflatex']);
        expect(r.code).toBe(0);
        expect(r.out.split('\n').slice(1).join('\n').trimEnd()).toBe(fs.readFileSync(path.join(CORPUS, f.replace('.tex', '.report')), 'utf8').trimEnd());
      }
      expect(listing(dir)).toBe(before);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('a file typeset by another: --main; JSON', { timeout: 300_000 }, async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tf-picture-test-'));
    try {
      fs.mkdirSync(path.join(dir, 'figures'));
      fs.writeFileSync(path.join(dir, 'figures/one.tex'), '\\begin{tikzpicture}\n  \\draw (0,0) -- (1,1);\n  \\foreach \\x in {1,2} \\fill (\\x,0) circle (1pt);\n\\end{tikzpicture}\n');
      fs.writeFileSync(path.join(dir, 'paper.tex'), '\\documentclass{article}\n\\usepackage{tikz}\n\\begin{document}\nA figure:\n\n\\input{figures/one}\n\\end{document}\n');
      const r = await run(['picture', 'report', path.join(dir, 'figures/one.tex'), '--main', path.join(dir, 'paper.tex'), '--json']);
      expect(r.code).toBe(0);
      const reports = JSON.parse(r.out) as Array<{ mode: string; counts: { items: number; editable: number; shown: number } }>;
      expect(reports.map((x) => [x.mode, x.counts.items, x.counts.editable, x.counts.shown])).toEqual([['editable', 2, 1, 1]]);
      // without --main, the file alone is no document: the run never reaches the picture
      const alone = await run(['picture', 'report', path.join(dir, 'figures/one.tex'), '--json']);
      expect((JSON.parse(alone.out) as Array<{ mode: string }>)[0]!.mode).toBe('block');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
