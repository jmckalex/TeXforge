// tf table report: on papers of the table corpus (corpus/tables), the report is the corpus's golden
// report (written by the tables package's own test), a table's column types and row-writing macros
// may come from the main file, and the files are left as they were.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { host } from '@texforge/core';
import { main } from '../src/main.ts';

const CORPUS = path.join(host.REPO_ROOT, 'corpus/tables');

async function run(args: string[]): Promise<{ code: number; out: string }> {
  const lines: string[] = [];
  const spy = vi.spyOn(console, 'log').mockImplementation((...a: unknown[]) => void lines.push(a.join(' ')));
  const err = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    return { code: await main(args), out: lines.join('\n') };
  } finally {
    spy.mockRestore();
    err.mockRestore();
  }
}

describe('tf table report', () => {
  it('the corpus papers: the golden reports', async () => {
    for (const f of ['spans.tex', 'macros.tex', 'longtable.tex']) {
      const r = await run(['table', 'report', path.join(CORPUS, f), '--rows']);
      expect(r.code).toBe(0);
      expect(r.out.split('\n').slice(1).join('\n').trimEnd()).toBe(fs.readFileSync(path.join(CORPUS, f.replace('.tex', '.report')), 'utf8').trimEnd());
    }
  });
  it('column types and macros from the main file; JSON; the files untouched', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tf-table-test-'));
    try {
      fs.writeFileSync(path.join(dir, 'main.tex'), '\\documentclass{article}\\usepackage{array}\n\\newcolumntype{Y}{>{\\centering\\arraybackslash}p{2cm}}\n\\newcommand\\pair[2]{#1 & #2}\n\\begin{document}\\input{part}\\end{document}\n');
      fs.writeFileSync(path.join(dir, 'part.tex'), '\\begin{tabular}{lY}\na & b \\\\\n\\pair{c}{d} \\\\\n\\end{tabular}\n');
      const before = fs.readFileSync(path.join(dir, 'part.tex'), 'utf8');
      const alone = await run(['table', 'report', path.join(dir, 'part.tex'), '--json']);
      const withMain = await run(['table', 'report', path.join(dir, 'part.tex'), '--main', path.join(dir, 'main.tex'), '--json']);
      expect(alone.code).toBe(0);
      const [a] = JSON.parse(alone.out);
      const [m] = JSON.parse(withMain.out);
      expect(a.assumed).toEqual(['Y']);
      expect(a.shownRows).toBe(0);
      expect(m.assumed).toEqual([]);
      expect(m.shownRows).toBe(1);
      expect(fs.readFileSync(path.join(dir, 'part.tex'), 'utf8')).toBe(before);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
  it('usage', async () => {
    expect((await run(['table'])).code).toBe(2);
    expect((await run(['table', 'report', '/nonexistent/x.tex'])).code).toBe(2);
  });
});
