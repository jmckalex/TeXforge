/**
 * Digests of what the client was sent, so that the conductor can tell a page whose bytes differ
 * from the copy the client holds (`Status.ms.keystrokeToPage`, docs/03 §3) and, after a rerun pass
 * is abandoned, which pages the client must be sent again (docs/05 §6). Two 32-bit multiplicative
 * hashes (one FNV-1a) and the length: two different pages agree with odds of about one in 2^64.
 *
 * No Node APIs.
 */
import type { Page } from '@texforge/protocol';

const enc = new TextEncoder();

class Digest {
  #a = 0x811c9dc5;
  #b = 0x01000193;
  #n = 0;

  bytes(x: Uint8Array): this {
    let a = this.#a;
    let b = this.#b;
    for (let i = 0; i < x.length; i++) {
      const c = x[i]!;
      a = Math.imul(a ^ c, 0x01000193);
      b = Math.imul(b, 0x5bd1e995) ^ c;
    }
    this.#a = a;
    this.#b = b;
    this.#n += x.length;
    return this;
  }

  text(s: string): this {
    return this.bytes(enc.encode(s)).bytes(SEP);
  }

  get value(): string {
    return `${(this.#a >>> 0).toString(36)}.${(this.#b >>> 0).toString(36)}.${this.#n}`;
  }
}

const SEP = new Uint8Array([0]);

/**
 * A page message as the client draws it: its own objects, the shared objects it needs (as a set),
 * its box and label. Not whether it is provisional: a page sent again marked so, with the same
 * bytes, is not a different page.
 */
export function pageDigest(m: Page): string {
  const d = new Digest();
  const o = m.output;
  d.text(`${m.label} ${m.box.join(' ')}`);
  if (o.kind === 'pdf-objects') {
    d.text(`${o.page} ${o.parent} ${[...new Set(o.needs)].sort((a, b) => a - b).join(',')} ${o.inherited}`);
    for (const x of o.own) d.text(String(x.num)).bytes(x.bytes);
  } else if (o.kind === 'pdf-file') d.text(String(o.pageInFile)).bytes(o.bytes);
  return d.value;
}

/** A page's SyncTeX records as sent. */
export function syncDigest(records: Float32Array, files: readonly string[]): string {
  return new Digest().text(files.join('\n')).bytes(new Uint8Array(records.buffer, records.byteOffset, records.byteLength)).value;
}
