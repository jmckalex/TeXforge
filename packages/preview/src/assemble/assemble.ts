/**
 * The assembler of docs/08-preview.md §2: a one-page PDF, in memory, from a page's bundle and the
 * shared objects it needs.
 *
 *   %PDF-1.7
 *   <the page's own objects, verbatim>
 *   <the shared objects the page needs, verbatim>
 *   P 0 obj << /Type /Pages /Kids [ <page> 0 R ] /Count 1 <inherited> >> endobj
 *   C 0 obj << /Type /Catalog /Pages P 0 R >> endobj
 *   xref … trailer << /Size … /Root C 0 R >> startxref … %%EOF
 *
 * Object numbers are never rewritten and no object's bytes are touched. The cross-reference table
 * is sparse: entry 0, then one subsection per run of consecutive object numbers present. Numbers
 * not listed are free (PDF 32000-1 §7.5.4). Every object is taken to have generation 0, which is
 * what pdfTeX and LuaTeX write.
 *
 * Also here: an incremental update section (for the growing-document strategy) built the same way.
 *
 * No Node APIs.
 */
import type { PdfObject } from '@texforge/protocol';
import type { PdfObjectsOutput } from './split.ts';

export interface AssembleOptions {
  /** The header's version (default '1.7'). */
  version?: string;
  /** The catalog's object number. Default: one above every number present, P included. */
  catalog?: number;
}

export interface Assembled {
  bytes: Uint8Array;
  /** The catalog's object number. */
  catalog: number;
  /** /Size in the trailer. */
  size: number;
  /** Offset of the "xref" keyword. */
  xref: number;
}

/** Looks up a shared object by number. */
export type ResolveShared = (num: number) => PdfObject | undefined;

export class MissingObjectError extends Error {
  constructor(num: number, page: number) {
    super(`page object ${page} needs shared object ${num}, which the renderer does not have`);
    this.name = 'MissingObjectError';
  }
}

const enc = new TextEncoder();
const HEADER_BINARY = [0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a]; // "%âãÏÓ\n": marks the file as binary

/** Builds the one-page PDF. Throws MissingObjectError if a needed shared object is absent. */
export function assemblePage(output: PdfObjectsOutput, resolve: ResolveShared, options: AssembleOptions = {}): Assembled {
  const objs: PdfObject[] = output.own.slice();
  for (const n of output.needs) {
    const o = resolve(n);
    if (!o) throw new MissingObjectError(n, output.page);
    objs.push(o);
  }
  let max = output.parent;
  for (const o of objs) if (o.num > max) max = o.num;
  const catalog = options.catalog ?? max + 1;
  if (catalog <= max) throw new Error(`assemblePage: catalog number ${catalog} is not above ${max}`);
  for (const o of objs) {
    if (o.num === output.parent) throw new Error(`assemblePage: object ${o.num} is the page's /Parent, which the renderer defines`);
  }

  const head = enc.encode(`%PDF-${options.version ?? '1.7'}\n`);
  const tree = enc.encode(
    `${output.parent} 0 obj\n<< /Type /Pages /Kids [ ${output.page} 0 R ] /Count 1${output.inherited ? ' ' + output.inherited : ''} >>\nendobj\n` +
      `${catalog} 0 obj\n<< /Type /Catalog /Pages ${output.parent} 0 R >>\nendobj\n`,
  );

  // Layout: offsets of every object, then the page tree, then the cross-reference table.
  const offsets = new Map<number, number>();
  let pos = head.length + HEADER_BINARY.length;
  for (const o of objs) {
    offsets.set(o.num, pos);
    pos += o.bytes.length + (needsEol(o.bytes) ? 1 : 0);
  }
  offsets.set(output.parent, pos);
  offsets.set(catalog, pos + catalogStart(tree));
  pos += tree.length;
  const xrefAt = pos;
  const xref = xrefTable(offsets, true);
  const trailer = enc.encode(`trailer\n<< /Size ${catalog + 1} /Root ${catalog} 0 R >>\nstartxref\n${xrefAt}\n%%EOF\n`);
  const size = xrefAt + xref.length + trailer.length;

  const out = new Uint8Array(size);
  let w = 0;
  out.set(head, w);
  w += head.length;
  out.set(HEADER_BINARY, w);
  w += HEADER_BINARY.length;
  for (const o of objs) {
    out.set(o.bytes, w);
    w += o.bytes.length;
    if (needsEol(o.bytes)) out[w++] = 0x0a;
  }
  out.set(tree, w);
  w += tree.length;
  out.set(xref, w);
  w += xref.length;
  out.set(trailer, w);
  return { bytes: out, catalog, size: catalog + 1, xref: xrefAt };
}

/**
 * An incremental update (PDF 32000-1 §7.5.6): the given objects, appended after `base` (which
 * ends at `baseLength` bytes and whose last cross-reference section starts at `prevXref`), then a
 * cross-reference section for exactly those objects and a trailer with /Prev. Returns only the
 * appended bytes.
 */
export function incrementalUpdate(
  objs: readonly PdfObject[],
  baseLength: number,
  prevXref: number,
  size: number,
  root: number,
): { bytes: Uint8Array; xref: number } {
  let pos = baseLength;
  const offsets = new Map<number, number>();
  let body = 1; // a leading newline, in case the base does not end with one
  for (const o of objs) {
    offsets.set(o.num, pos + body);
    body += o.bytes.length + (needsEol(o.bytes) ? 1 : 0);
  }
  const xrefAt = pos + body;
  const xref = xrefTable(offsets, false);
  const trailer = enc.encode(`trailer\n<< /Size ${size} /Root ${root} 0 R /Prev ${prevXref} >>\nstartxref\n${xrefAt}\n%%EOF\n`);
  const out = new Uint8Array(body + xref.length + trailer.length);
  out[0] = 0x0a;
  let w = 1;
  for (const o of objs) {
    out.set(o.bytes, w);
    w += o.bytes.length;
    if (needsEol(o.bytes)) out[w++] = 0x0a;
  }
  out.set(xref, w);
  w += xref.length;
  out.set(trailer, w);
  return { bytes: out, xref: xrefAt };
}

function needsEol(b: Uint8Array): boolean {
  const last = b[b.length - 1];
  return last !== 0x0a && last !== 0x0d;
}

/** Offset of the catalog object within the page-tree text (after the "P 0 obj … endobj\n" line). */
function catalogStart(tree: Uint8Array): number {
  // The tree text is "<P obj>\nendobj\n<C obj>…": the catalog starts after the first "endobj\n".
  for (let i = 0; i + 7 <= tree.length; i++) {
    if (
      tree[i] === 0x65 && tree[i + 1] === 0x6e && tree[i + 2] === 0x64 && tree[i + 3] === 0x6f &&
      tree[i + 4] === 0x62 && tree[i + 5] === 0x6a && tree[i + 6] === 0x0a
    ) return i + 7;
  }
  throw new Error('catalogStart: malformed page tree text');
}

/**
 * A cross-reference section: "xref", then subsections of consecutive numbers, each entry exactly
 * 20 bytes ("oooooooooo ggggg n" + space + LF). With `withHead`, entry 0 (the head of the free list)
 * comes first, as in a file's first section.
 */
export function xrefTable(offsets: Map<number, number>, withHead: boolean): Uint8Array {
  const nums = [...offsets.keys()].sort((a, b) => a - b);
  // Count subsections to size the buffer.
  const runs: Array<[number, number]> = []; // [first, count]
  if (withHead) runs.push([0, 1]);
  for (const n of nums) {
    const last = runs[runs.length - 1];
    if (last && last[0] + last[1] === n) last[1]++;
    else runs.push([n, 1]);
  }
  let size = 5; // "xref\n"
  for (const [first, count] of runs) size += `${first} ${count}\n`.length + 20 * count;
  const out = new Uint8Array(size);
  let w = 0;
  const put = (s: string): void => {
    for (let i = 0; i < s.length; i++) out[w++] = s.charCodeAt(i);
  };
  put('xref\n');
  for (const [first, count] of runs) {
    put(`${first} ${count}\n`);
    for (let n = first; n < first + count; n++) {
      if (n === 0 && withHead) {
        put('0000000000 65535 f \n');
        continue;
      }
      const off = offsets.get(n)!;
      // ten-digit offset, zero-padded
      let digits = String(off);
      if (digits.length > 10) throw new Error(`xrefTable: offset ${off} does not fit`);
      digits = '0000000000'.slice(digits.length) + digits;
      put(digits);
      put(' 00000 n \n');
    }
  }
  return out;
}
