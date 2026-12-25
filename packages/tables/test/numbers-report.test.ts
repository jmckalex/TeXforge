// The numbers report of each corpus paper (src/numreport.ts) is its golden file,
// `corpus/tables/<paper>.numbers`: what each column's numbers are, the cells an S column would brace
// and a D column would set wrongly, the computed rows found, and what a conversion to S and D would
// write. TABLES_GOLDEN=write rewrites the golden files.
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { numbersReport } from '../src/numreport.ts';
import { CORPUS } from './corpus.ts';

const papers = fs.readdirSync(CORPUS).filter((f) => f.endsWith('.tex')).sort();

describe('the corpus: numbers reports', () => {
  const golden = process.env.TABLES_GOLDEN === 'write';
  for (const name of papers)
    it(`${name}: the numbers report is the golden file's`, () => {
      const got = numbersReport(fs.readFileSync(path.join(CORPUS, name), 'utf8'));
      const file = path.join(CORPUS, name.replace(/\.tex$/, '.numbers'));
      if (golden) fs.writeFileSync(file, got);
      expect(got).toBe(fs.readFileSync(file, 'utf8'));
    });
  it('finds the computed rows the made-up papers hold', () => {
    const all = papers.map((p) => numbersReport(fs.readFileSync(path.join(CORPUS, p), 'utf8'))).join('\n');
    const found = all.split('\n').filter((l) => l.includes('computed row'));
    for (const label of ['"Mean"', '"Total"', '"Median"', '"Moyenne"', '"{Total}"', '"Pooled"']) expect(found.some((l) => l.includes(label)), label).toBe(true);
    // "Net" is no known label: the profit and loss table's last row is not reported
    expect(found.some((l) => l.includes('"Net"'))).toBe(false);
  });
});
