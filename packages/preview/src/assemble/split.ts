/**
 * The splitter: a stand-in for the engine's object and page hooks (docs/04-engine-abi.md §7.2–7.3)
 * until they exist. Given an ordinary pdfTeX PDF written with \pdfcompresslevel=0 and
 * \pdfobjcompresslevel=0, it produces what the object store of docs/08-preview.md §1 would send:
 * for each page a `pdf-objects` bundle, plus the shared resources.
 *
 * Object boundaries come from the light scanner (scan.ts), not from the cross-reference table and
 * not from a PDF library, because the real system gets them from the engine.
 *
 * Classification (docs/08 §1):
 *  - a page *needs* every object reachable from its dictionary other than through its /Parent, and
 *    other than through another page or page-tree node (a link that names another page by
 *    reference does not pull that page in);
 *  - an object is *shared* if it is reachable from two or more pages, or is a font (`/Type /Font`),
 *    or is reachable from a shared object. Fonts are shared whatever their use, because the engine
 *    sends them once (04 §7.4);
 *  - every other object a page needs is *own* to that page.
 *
 * No Node APIs.
 */
import type { Page, PdfObject, Resources } from '@texforge/protocol';
import { ascii, indexPdf, numbersAt, refAt, type ObjectInfo, type PdfIndex } from './scan.ts';

/** The `pdf-objects` variant of `PageOutput`. */
export type PdfObjectsOutput = Extract<Page['output'], { kind: 'pdf-objects' }>;

export interface SplitResult {
  /** One per page, in document order; `output.kind` is always 'pdf-objects'. */
  pages: Array<Page & { output: PdfObjectsOutput }>;
  resources: Resources;
  /** The scanner's index of the file, for tests and diagnostics. */
  index: PdfIndex;
  /** Every number the writer allocated is at most this (the trailer's /Size − 1). */
  highest: number;
  /** References that point at no object in the file, by page index. Normally empty. */
  dangling: Map<number, number[]>;
}

/** Keys of a page-tree node that are structure, not inherited attributes. */
const STRUCTURAL = new Set(['Type', 'Kids', 'Count', 'Parent']);

export interface SplitOptions {
  /** Epoch stamped on the pages and resources (default 0). */
  epoch?: number;
}

export function splitPdf(bytes: Uint8Array, options: SplitOptions = {}): SplitResult {
  const epoch = options.epoch ?? 0;
  const index = indexPdf(bytes);
  const { objects } = index;
  const get = (n: number): ObjectInfo | undefined => objects.get(n);

  // ---- the page tree, in order
  const root = refAt(bytes, index.trailer.get('Root'));
  const catalog = root === null ? undefined : get(root);
  if (!catalog) throw new Error('splitPdf: no catalog');
  const treeRoot = refAt(bytes, catalog.keys.get('Pages'));
  if (treeRoot === null) throw new Error('splitPdf: catalog has no /Pages');
  const pageNums: number[] = [];
  const parentOf = new Map<number, number>();
  const walk = (n: number, depth: number): void => {
    const o = get(n);
    if (!o || depth > 64) throw new Error(`splitPdf: broken page tree at ${n}`);
    if (o.type === 'Page') {
      pageNums.push(n);
      return;
    }
    for (const r of o.refs) {
      if (r.key !== 'Kids') continue;
      parentOf.set(r.num, n);
      walk(r.num, depth + 1);
    }
  };
  walk(treeRoot, 0);

  const isTreeNode = (n: number): boolean => {
    const t = get(n)?.type;
    return t === 'Page' || t === 'Pages';
  };

  // ---- closure of each page
  const dangling = new Map<number, number[]>();
  const closures: Set<number>[] = [];
  const inheritedOf: string[] = [];
  const parents: number[] = [];
  for (let i = 0; i < pageNums.length; i++) {
    const pn = pageNums[i]!;
    const page = get(pn)!;
    const parent = refAt(bytes, page.keys.get('Parent'));
    if (parent === null) throw new Error(`splitPdf: page ${i} (object ${pn}) has no /Parent`);
    parents.push(parent);

    // Inherited attributes: every non-structural entry of the ancestors, the nearest winning.
    const inherited = new Map<string, [number, number]>();
    const inheritedRefs: number[] = [];
    for (let a: number | undefined = parent, d = 0; a !== undefined && d < 64; a = parentOf.get(a), d++) {
      const node = get(a);
      if (!node) break;
      for (const [k, range] of node.keys) {
        if (STRUCTURAL.has(k) || inherited.has(k)) continue;
        inherited.set(k, range);
        for (const r of node.refs) if (r.key === k) inheritedRefs.push(r.num);
      }
    }
    inheritedOf.push([...inherited].map(([k, [s, e]]) => `/${k} ${ascii(bytes, s, e)}`).join(' '));

    const seen = new Set<number>([pn]);
    const queue: number[] = [];
    for (const r of page.refs) if (r.key !== 'Parent') queue.push(r.num);
    queue.push(...inheritedRefs);
    const missing: number[] = [];
    while (queue.length > 0) {
      const n = queue.pop()!;
      if (seen.has(n)) continue;
      const o = get(n);
      if (!o) {
        missing.push(n);
        seen.add(n);
        continue;
      }
      if (isTreeNode(n)) continue; // another page or a page-tree node: not part of this page
      seen.add(n);
      for (const r of o.refs) if (!seen.has(r.num)) queue.push(r.num);
    }
    for (const m of missing) seen.delete(m);
    if (missing.length > 0) dangling.set(i, missing);
    closures.push(seen);
  }

  // ---- shared objects
  const reach = new Map<number, number>();
  for (const c of closures) for (const n of c) reach.set(n, (reach.get(n) ?? 0) + 1);
  const shared = new Set<number>();
  const mark = (start: number): void => {
    const stack = [start];
    while (stack.length > 0) {
      const n = stack.pop()!;
      if (shared.has(n) || isTreeNode(n)) continue;
      const o = get(n);
      if (!o) continue;
      shared.add(n);
      for (const r of o.refs) stack.push(r.num);
    }
  };
  for (const [n, count] of reach) {
    if (isTreeNode(n)) continue;
    if (count >= 2 || get(n)!.type === 'Font') mark(n);
  }

  // ---- bundles, objects in file order
  const pdfObject = (o: ObjectInfo): PdfObject => ({ num: o.num, bytes: bytes.subarray(o.start, o.end) });
  const pages: SplitResult['pages'] = [];
  for (let i = 0; i < pageNums.length; i++) {
    const pn = pageNums[i]!;
    const closure = closures[i]!;
    const own: ObjectInfo[] = [];
    const needs: number[] = [];
    for (const n of closure) {
      if (shared.has(n)) needs.push(n);
      else own.push(get(n)!);
    }
    own.sort((a, b) => a.start - b.start);
    needs.sort((a, b) => get(a)!.start - get(b)!.start);
    const page = get(pn)!;
    const box = (numbersAt(bytes, page.keys.get('MediaBox')) ?? mediaBoxFromInherited(bytes, inheritedOf[i]!)) as
      | [number, number, number, number]
      | null;
    pages.push({
      type: 'page',
      index: i,
      epoch,
      label: String(i + 1),
      box: box && box.length === 4 ? box : [0, 0, 612, 792],
      output: { kind: 'pdf-objects', page: pn, parent: parents[i]!, own: own.map(pdfObject), needs, inherited: inheritedOf[i]! },
      versions: {},
    });
  }
  const sharedInOrder = [...shared].map((n) => get(n)!).sort((a, b) => a.start - b.start);
  return {
    pages,
    resources: { type: 'resources', epoch, objects: sharedInOrder.map(pdfObject) },
    index,
    highest: index.highest,
    dangling,
  };
}

function mediaBoxFromInherited(_bytes: Uint8Array, inherited: string): number[] | null {
  const m = /\/MediaBox\s*\[([^\]]*)\]/.exec(inherited);
  if (!m) return null;
  return m[1]!.trim().split(/\s+/).map(Number);
}
