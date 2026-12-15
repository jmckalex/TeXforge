import { describe, expect, it } from 'vitest';
import { fill, generateBook300 } from '../lib/book300.ts';
import { fileSetHash, getDocument } from '../lib/corpus.ts';

const encoder = new TextEncoder();

function hash(files: Map<string, string>): string {
  return fileSetHash(new Map([...files].map(([k, v]) => [k, encoder.encode(v)])));
}

describe('book-300', () => {
  const book = generateBook300({ seed: 300 });

  it('is deterministic: the same seed gives the same bytes', () => {
    const again = generateBook300({ seed: 300 });
    expect([...again.keys()]).toEqual([...book.keys()]);
    for (const [path, text] of book) expect(again.get(path)).toBe(text);
    expect(hash(again)).toBe(hash(book));
  });

  it('matches the hash pinned in its manifest', () => {
    const src = getDocument('book-300').manifest.source;
    expect(src.kind).toBe('generated');
    // If this fails after a deliberate change to the generator, pin the new hash and re-measure
    // the page count with `node corpus/lib/verify.ts book-300`.
    if (src.kind === 'generated') expect(hash(book), 'pin this in corpus/book-300/manifest.json').toBe(src.sha256);
  });

  it('differs for a different seed', () => {
    expect(hash(generateBook300({ seed: 301 }))).not.toBe(hash(book));
  });

  it('has twelve included chapters, a bibliography and an index', () => {
    const main = book.get('book.tex') as string;
    const chapters = [...book.keys()].filter((p) => p.startsWith('chapters/'));
    expect(chapters).toHaveLength(12);
    for (const c of chapters) expect(main).toContain(`\\include{${c.replace(/\.tex$/, '')}}`);
    expect(main).toContain('\\bibliography{book}');
    expect(main).toContain('\\printindex');
    expect(main).toContain('\\usepackage[hidelinks]{hyperref}');
    expect(book.has('book.bib')).toBe(true);
  });

  it('resolves every reference and citation, forward and backward', () => {
    const all = [...book.values()].join('\n');
    const labels = new Set([...all.matchAll(/\\label\{([^}]+)\}/g)].map((m) => m[1]));
    const keys = new Set([...(book.get('book.bib') as string).matchAll(/@\w+\{([^,]+),/g)].map((m) => m[1]));
    const refs = [...all.matchAll(/\\(?:ref|pageref|eqref)\{([^}]+)\}/g)].map((m) => m[1]);
    const cites = [...all.matchAll(/\\cite(?:\[[^\]]*\])?\{([^}]+)\}/g)].flatMap((m) => (m[1] as string).split(','));
    expect(refs.length).toBeGreaterThan(100);
    expect(cites.length).toBeGreaterThan(100);
    for (const r of refs) expect(labels.has(r), r).toBe(true);
    for (const c of cites) expect(keys.has(c), c).toBe(true);
    // Both directions: some chapter refers to a later chapter's label and some to an earlier one.
    let forward = 0;
    let backward = 0;
    for (const [path, text] of book) {
      const n = /ch(\d\d)\.tex$/.exec(path)?.[1];
      if (!n) continue;
      for (const m of text.matchAll(/\\(?:ref|pageref)\{\w+:(\d\d)/g)) {
        if (Number(m[1]) > Number(n)) forward++;
        if (Number(m[1]) < Number(n)) backward++;
      }
    }
    expect(forward).toBeGreaterThan(20);
    expect(backward).toBeGreaterThan(20);
  });

  it('has footnotes, floats, equations and index entries', () => {
    const all = [...book.values()].join('\n');
    expect((all.match(/\\footnote\{/g) ?? []).length).toBeGreaterThan(20);
    expect((all.match(/\\begin\{figure\}/g) ?? []).length).toBeGreaterThan(10);
    expect((all.match(/\\begin\{table\}/g) ?? []).length).toBeGreaterThan(5);
    expect((all.match(/\\begin\{(equation|align)\}/g) ?? []).length).toBeGreaterThan(20);
    expect((all.match(/\\index\{/g) ?? []).length).toBeGreaterThan(300);
  });

  it('is hard-wrapped at 80 columns', () => {
    for (const [path, text] of book) {
      for (const [i, line] of text.split('\n').entries()) expect(line.length, `${path}:${i + 1}`).toBeLessThanOrEqual(80);
    }
  });

  it('never breaks a line inside an index, citation or reference argument', () => {
    const out = fill('aaaa \\index{tide!prediction of} bbbb \\cite[p.~3]{x} cc', 12);
    expect(out).toContain('\\index{tide!prediction of}');
    expect(out.split('\n').every((l) => (l.match(/\{/g) ?? []).length === (l.match(/\}/g) ?? []).length)).toBe(true);
  });
});
