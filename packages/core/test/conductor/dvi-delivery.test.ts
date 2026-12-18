/**
 * The latex route's made pages (conductor/dvi-delivery.ts), with a stand-in converter: what is
 * shown of Ghostscript's messages, the cache and what the conversion read, a failed and an aborted
 * conversion.
 */

import { describe, expect, it } from 'vitest';

import { blankPdf, MadeCache, madePage, shownMessage, type DvipsFiles, type DvipsOutcome, type PageConverter } from '../../src/conductor/dvi-delivery.ts';

const PDF = new TextEncoder().encode('%PDF-1.4\n1 0 obj << /Type /Page /MediaBox [0 0 595 842] >> endobj\n%%EOF\n');

/** Files as a map; `reads` counts what was read. */
function world(files: Record<string, string>): DvipsFiles & { reads: string[] } {
  const reads: string[] = [];
  return {
    reads,
    read: (p) => {
      reads.push(p);
      return p in files ? new TextEncoder().encode(files[p]) : null;
    },
    kind: (p) => (p in files ? 'file' : null),
    list: () => null,
  };
}

/** A converter that reads `/p/fig.eps` and a tree file, then answers `outcome`. */
function converter(outcome: Partial<DvipsOutcome> = {}): PageConverter & { calls: number } {
  const c = {
    calls: 0,
    page: async (r: { files: DvipsFiles; signal?: AbortSignal }): Promise<DvipsOutcome> => {
      c.calls++;
      r.files.read('/p/fig.eps');
      r.files.read('/t/0/tex/generic/pstricks/pstricks.pro');
      await Promise.resolve();
      return { status: 'ok', pdf: PDF, diagnostics: [], log: '', reads: ['/p/fig.eps'], denied: [], ...outcome };
    },
    document: async (): Promise<DvipsOutcome> => ({ status: 'ok', pdf: PDF, diagnostics: [], log: '', reads: [], denied: [] }),
  };
  return c;
}

describe('shownMessage', () => {
  it('leaves out the transparency warning PSTricks gets on every page, in any of its forms', () => {
    for (const message of ['%%%% WARNING: Transparency operations ignored - need to use -dALLOWPSTRANSPARENCY', '   **** Transparency operations ignored', 'Transparency operations ignored'])
      expect(shownMessage({ severity: 'warning', source: 'ghostscript', message }), message).toBe(false);
  });
  it('shows everything else, and dvips’s own words even about transparency', () => {
    expect(shownMessage({ severity: 'warning', source: 'ghostscript', message: '**** Error reading a content stream' })).toBe(true);
    expect(shownMessage({ severity: 'warning', source: 'dvips', message: 'Transparency operations ignored' })).toBe(true);
    expect(shownMessage({ severity: 'warning', source: 'ghostscript', message: 'Transparency operations ignoredness' })).toBe(true);
  });
});

describe('madePage', () => {
  const dvi = new Uint8Array([247, 2, 1, 2, 3, 4]);
  const tree = '/t/0/tex/generic/pstricks/pstricks.pro';

  it('keeps a made page by its DVI and what it read outside the trees; a changed figure makes it again', async () => {
    const cache = new MadeCache();
    const conv = converter({ diagnostics: [{ severity: 'warning', source: 'ghostscript', message: '%%%% WARNING: Transparency operations ignored' }] });
    const files: Record<string, string> = { '/p/fig.eps': 'one', [tree]: 'pro' };
    const a = await madePage({ converter: conv, cache, dvi, page: 1, files: world(files) });
    expect(a?.failed).toBe(false);
    expect(a?.box).toEqual([0, 0, 595, 842]);
    expect(a?.diagnostics).toEqual([]);
    expect(a?.reads).toEqual(['/p/fig.eps']);
    // The same DVI and the same figure: from the cache, with no conversion
    const b = await madePage({ converter: conv, cache, dvi, page: 1, files: world(files) });
    expect(b).toBe(a);
    expect(conv.calls).toBe(1);
    // A tree file changed does not count (the trees do not change under a session)
    files[tree] = 'other';
    expect(await madePage({ converter: conv, cache, dvi, page: 1, files: world(files) })).toBe(a);
    // The figure changed: converted again
    files['/p/fig.eps'] = 'two';
    const c = await madePage({ converter: conv, cache, dvi, page: 1, files: world(files) });
    expect(c).not.toBe(a);
    expect(conv.calls).toBe(2);
    // Another DVI: converted
    await madePage({ converter: conv, cache, dvi: new Uint8Array([247, 2, 9]), page: 1, files: world(files) });
    expect(conv.calls).toBe(3);
  });

  it('a conversion with no PDF is a blank page of the given size, with what was said; not kept', async () => {
    const cache = new MadeCache();
    const conv = converter({ status: 'error', pdf: null, diagnostics: [{ severity: 'error', source: 'dvips', message: "! DVI file can't be opened" }] });
    const m = await madePage({ converter: conv, cache, dvi, page: 1, files: world({}), box: [0, 0, 612, 792] });
    expect(m?.failed).toBe(true);
    expect(m?.box).toEqual([0, 0, 612, 792]);
    expect(new TextDecoder().decode(m!.pdf)).toContain('/MediaBox [0 0 612 792]');
    expect(m?.diagnostics.map((d) => d.message)).toEqual(["! DVI file can't be opened"]);
    expect(cache.size).toBe(0);
    // A converter that throws: the same, said as the converter's
    const thrown: PageConverter = { page: () => Promise.reject(new Error('worker gone')), document: conv.document };
    const t = await madePage({ converter: thrown, cache, dvi, page: 1, files: world({}) });
    expect(t?.failed).toBe(true);
    expect(t?.diagnostics[0]).toMatchObject({ source: 'converter', message: 'the conversion failed: worker gone' });
  });

  it('an aborted conversion gives nothing and is not kept', async () => {
    const cache = new MadeCache();
    const ac = new AbortController();
    const conv = converter();
    const p = madePage({ converter: conv, cache, dvi, page: 1, files: world({}), signal: ac.signal });
    ac.abort();
    expect(await p).toBeNull();
    expect(cache.size).toBe(0);
  });

  it('blankPdf is a one-page PDF of the box', () => {
    const s = new TextDecoder().decode(blankPdf([0, 0, 200, 100]));
    expect(s.startsWith('%PDF-')).toBe(true);
    expect(s).toContain('/MediaBox [0 0 200 100]');
  });
});
