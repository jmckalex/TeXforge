import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { listCorpus } from '../lib/corpus.ts';
import { manifestJobs, parseManifest } from '../lib/manifest.ts';

const docs = listCorpus({ schedules: ['commit', 'nightly', 'weekly'] });

describe('corpus manifests', () => {
  it('lists the documents of docs/12 §6', () => {
    const names = docs.map((d) => d.name);
    for (const n of [
      'hello', 'plain', 'article', 'math', 'tikz', 'beamer', 'natbib-bibtex', 'biblatex-biber', 'index-glossary',
      'fontspec', 'microtype', 'verbatim-write', 'includeonly', 'errors', 'nonconvergent', 'longtable-multicol',
      'book-300', 'l3doc-source2e', 'pgfmanual', 'graphics', 'line-endings', 'shell-escape',
    ]) expect(names).toContain(n);
  });

  for (const doc of docs) {
    it(`${doc.name}: loads, and its main files exist`, () => {
      expect(doc.manifest.name).toBe(doc.name);
      const src = doc.manifest.source;
      for (const job of manifestJobs(doc.manifest)) {
        if (src.kind === 'files') expect(existsSync(join(doc.dir, job.main)), job.main).toBe(true);
        if (src.kind === 'texlive') expect(job.main).toMatch(/\.tex$/);
        expect(job.pages).toBeGreaterThanOrEqual(0);
      }
      for (const alt of doc.manifest.alternatives ?? []) {
        expect(alt.options.length).toBeGreaterThanOrEqual(2);
        if (src.kind === 'files') expect(existsSync(join(doc.dir, alt.file)), alt.file).toBe(true);
      }
    });
  }

  it('rejects unknown fields and contradictions', () => {
    const good = {
      name: 'x', title: 'X', engine: 'pdflatex', main: 'main.tex', convergent: true, pages: 1, features: [],
      tools: { bibliography: 'none', index: [] }, shellEscape: 'off', schedule: 'commit',
    };
    expect(() => parseManifest(good, 'x')).not.toThrow();
    expect(() => parseManifest({ ...good, colour: 'red' }, 'x')).toThrow();
    expect(() => parseManifest({ ...good, engine: 'context' }, 'x')).toThrow();
    expect(() => parseManifest({ ...good, expect: { nonconvergent: true } }, 'x')).toThrow();
  });
});
