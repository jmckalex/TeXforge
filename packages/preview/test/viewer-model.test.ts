/**
 * The viewer's document model: staleness exactly as docs/03 §5 states it, content versions,
 * the page count, errors.
 */
import { describe, expect, it } from 'vitest';
import { DocumentModel } from '../src/viewer/model.ts';
import { fakePage, fakeSync, invalidated, status } from './viewer-helpers.ts';

function opened(pages: number, epoch = 1): DocumentModel {
  const m = new DocumentModel();
  m.apply(status('booting', 0, 0));
  m.apply(invalidated(epoch, 0, pages));
  for (let i = 0; i < pages; i++) m.apply(fakePage(i, epoch));
  m.apply(status('settled', epoch, pages, pages));
  return m;
}

const staleList = (m: DocumentModel): number[] => [...m.pages()].map((p) => p.index).filter((i) => m.isStale(i)).sort((a, b) => a - b);

describe('staleness (docs/03 §5)', () => {
  it('a page whose epoch is older than the current one and whose index is at or after the last Invalidated.from is stale', () => {
    const m = opened(10);
    expect(staleList(m)).toEqual([]);
    m.apply(invalidated(2, 4));
    expect(staleList(m)).toEqual([4, 5, 6, 7, 8, 9]);
    expect(m.isStale(3)).toBe(false);
  });

  it('pages re-sent in the new epoch are current again, the rest stay stale until they come', () => {
    const m = opened(10);
    m.apply(invalidated(2, 4));
    m.apply(fakePage(4, 2, { content: 'edited' }));
    m.apply(fakePage(5, 2));
    expect(staleList(m)).toEqual([6, 7, 8, 9]);
    m.apply(status('settled', 2, 10, 10));
    // `settled` with the same count changes nothing: pages not re-sent are still unconfirmed.
    expect(staleList(m)).toEqual([6, 7, 8, 9]);
  });

  it('a later invalidation further up makes earlier-epoch pages stale from there; pages of the newer epoch before it are not', () => {
    const m = opened(10);
    m.apply(invalidated(2, 6));
    m.apply(fakePage(6, 2));
    m.apply(invalidated(3, 2));
    // Page 6 is of epoch 2, which epoch 3's invalidation (from 2) supersedes.
    expect(staleList(m)).toEqual([2, 3, 4, 5, 6, 7, 8, 9]);
    m.apply(fakePage(2, 3));
    expect(m.isStale(2)).toBe(false);
    expect(m.isStale(1)).toBe(false);
  });

  it('an invalidation whose epoch is not newer than a page does not make it stale', () => {
    const m = opened(4, 5);
    m.apply(invalidated(5, 0));
    expect(staleList(m)).toEqual([]);
  });

  it('Invalidated.total and settled drop the surplus pages', () => {
    const m = opened(10);
    const events = m.apply(invalidated(2, 8, 9));
    expect(events).toContainEqual({ kind: 'count', count: 9, previous: 10 });
    expect(m.page(9)).toBeUndefined();
    expect(m.count).toBe(9);
    m.apply(status('settled', 2, 7, 7));
    expect(m.count).toBe(7);
    expect(m.page(7)).toBeUndefined();
  });

  it('a page beyond the known count grows the count', () => {
    const m = opened(3);
    m.apply(invalidated(2, 2));
    const events = m.apply(fakePage(3, 2));
    expect(events).toContainEqual({ kind: 'count', count: 4, previous: 3 });
  });

  it('a settled status older than the current epoch is not believed', () => {
    const m = opened(10);
    m.apply(invalidated(2, 0, 10));
    m.apply(status('settled', 1, 5, 5));
    expect(m.count).toBe(10);
  });
});

describe('provisional pages (docs/03 §5)', () => {
  it('a provisional page shows the marker whatever its epoch, and loses it when the same page arrives again complete', () => {
    const m = opened(4);
    m.apply(invalidated(2, 1));
    const first = m.apply(fakePage(1, 2, { provisional: true, content: 'tikz page' }));
    expect(first).toContainEqual({ kind: 'page', index: 1, changed: true, resized: false });
    // Current epoch, confirmed index: stale only because it is provisional.
    expect(m.page(1)!.epoch).toBe(m.epoch);
    expect(m.isStale(1)).toBe(true);
    const version = m.page(1)!.version;

    const again = m.apply(fakePage(1, 2, { content: 'tikz page' }));
    expect(m.isStale(1)).toBe(false);
    // The same content: nothing to draw again, but staleness changed.
    expect(again).toContainEqual({ kind: 'page', index: 1, changed: false, resized: false });
    expect(again).toContainEqual({ kind: 'stale', from: 1 });
    expect(m.page(1)!.version).toBe(version);
  });

  it('a complete page that now needs the late objects is a new content version', () => {
    const m = opened(2);
    m.apply(invalidated(2, 0));
    m.apply(fakePage(0, 2, { provisional: true, needs: [] }));
    const v = m.page(0)!.version;
    m.apply({ type: 'resources', epoch: 2, objects: [{ num: 9, bytes: new TextEncoder().encode('9 0 obj\n<< /Type /ExtGState /ca 0.4 >>\nendobj\n') }] });
    const ev = m.apply(fakePage(0, 2, { needs: [9] }));
    expect(m.isStale(0)).toBe(false);
    expect(m.page(0)!.version).not.toBe(v);
    expect(ev).toContainEqual({ kind: 'page', index: 0, changed: true, resized: false });
  });
});

describe('content versions', () => {
  it('a page re-sent in a new epoch with the same objects keeps its version (nothing is drawn again)', () => {
    const m = opened(3);
    const v = m.page(2)!.version;
    m.apply(invalidated(2, 1));
    const ev = m.apply(fakePage(2, 2));
    expect(m.page(2)!.version).toBe(v);
    expect(ev).toContainEqual({ kind: 'page', index: 2, changed: false, resized: false });
  });

  it('the same object numbers with other shared bytes at the new epoch are a new version', () => {
    const enc = new TextEncoder();
    const m = new DocumentModel();
    m.apply({ type: 'resources', epoch: 1, objects: [{ num: 7, bytes: enc.encode('7 0 obj\n<< /Type /Font /Name /A >>\nendobj\n') }] });
    m.apply(fakePage(0, 1, { needs: [7] }));
    const v = m.page(0)!.version;
    m.apply({ type: 'resources', epoch: 2, objects: [{ num: 7, bytes: enc.encode('7 0 obj\n<< /Type /Font /Name /B >>\nendobj\n') }] });
    m.apply(fakePage(0, 2, { needs: [7] }));
    expect(m.page(0)!.version).not.toBe(v);
  });

  it('a size change is reported as resized', () => {
    const m = opened(2);
    m.apply(invalidated(2, 0));
    const ev = m.apply(fakePage(0, 2, { width: 842, height: 595 }));
    expect(ev).toContainEqual({ kind: 'page', index: 0, changed: true, resized: true });
  });

  it('sync records attach to their page, also when they arrive first; records of an older content stay until newer come', () => {
    const m = new DocumentModel();
    m.apply(fakeSync(0, 1, [[10, 100, 12]]));
    m.apply(fakePage(0, 1));
    expect(m.page(0)!.sync?.records[6]).toBe(10);
    m.apply(invalidated(2, 0));
    m.apply(fakePage(0, 2));
    expect(m.page(0)!.sync?.records[6]).toBe(10);
    m.apply(fakeSync(0, 2, [[11, 100, 12]]));
    expect(m.page(0)!.sync?.records[6]).toBe(11);
  });
});

describe('errors', () => {
  it('a failed run marks the first stale page; a new version clears it', () => {
    const m = opened(5);
    m.apply(invalidated(2, 2));
    m.apply(fakePage(2, 2, { content: 'x' }));
    const ev = m.apply(status('failed', 2, 3));
    expect(ev).toContainEqual({ kind: 'error', index: 3 });
    expect(m.page(3)!.error).toBeTruthy();
    m.apply(invalidated(3, 3));
    m.apply(fakePage(3, 3, { content: 'fixed' }));
    expect(m.page(3)!.error).toBeNull();
  });

  it('a fatal diagnostic with a page marks that page if it is stale', () => {
    const m = opened(5);
    m.apply(invalidated(2, 1));
    const ev = m.apply({ type: 'diagnostics', epoch: 2, from: 0, items: [{ severity: 'error', kind: 'tex', message: 'Undefined control sequence', page: 1, fatal: true }] });
    expect(ev).toContainEqual({ kind: 'error', index: 1 });
  });
});
