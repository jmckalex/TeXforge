/**
 * Small helpers texdist would otherwise take from core: fingerprints of tool inputs, the engine
 * namespace's path normalisation, and a read-only in-memory disk. texdist uses core for its types
 * only (`import type`), so that core can import texdist statically without a cycle at load time
 * (handover/session-beta.md). The values here need only agree with themselves: a tool compares
 * its fingerprint with its own last one, the shell-escape runner its own input hashes.
 */
import { createHash } from 'node:crypto';
import type { vfs } from '@texforge/core';

const enc = new TextEncoder();

/** A fingerprint of several parts (strings, bytes, or null for an absent file). */
export function fingerprintOf(...parts: ReadonlyArray<string | Uint8Array | null>): string {
  const h = createHash('sha256');
  for (const p of parts) {
    const b = p === null ? enc.encode('\u0000absent') : typeof p === 'string' ? enc.encode(p) : p;
    h.update(`${b.length}:`);
    h.update(b);
  }
  return h.digest('hex').slice(0, 32);
}

/** A hash of one file's bytes. */
export function contentHash(b: Uint8Array): string {
  return createHash('sha256').update(b).digest('hex').slice(0, 32);
}

/** An engine path made absolute, with '.', '..' and repeated slashes resolved; relative is from /p (as core's vfs.normalize). */
export function normalizePath(path: string): string {
  const out: string[] = [];
  for (const s of (path.startsWith('/') ? path : '/p/' + path).split('/')) {
    if (s === '' || s === '.') continue;
    if (s === '..') out.pop();
    else out.push(s);
  }
  return '/' + out.join('/');
}

/** A read-only disk of a few files given in memory (the generated texmf.cnf at /t/0). */
export class FilesDisk implements vfs.DiskSource {
  readonly #files = new Map<string, Uint8Array>();
  readonly #dirs = new Map<string, Set<string>>([['', new Set()]]);

  constructor(files: Record<string, Uint8Array>) {
    for (const [rel, bytes] of Object.entries(files)) {
      this.#files.set(rel, bytes);
      const parts = rel.split('/');
      for (let i = 0; i < parts.length; i++) {
        const dir = parts.slice(0, i).join('/');
        let s = this.#dirs.get(dir);
        if (!s) this.#dirs.set(dir, (s = new Set()));
        s.add(parts[i]!);
        if (i < parts.length - 1 && !this.#dirs.has(parts.slice(0, i + 1).join('/'))) this.#dirs.set(parts.slice(0, i + 1).join('/'), new Set());
      }
    }
  }

  stat(rel: string): vfs.DiskStat | null {
    const f = this.#files.get(rel);
    if (f) return { kind: 'file', size: f.length, mtime: 0 };
    return this.#dirs.has(rel) ? { kind: 'dir', size: 0, mtime: 0 } : null;
  }

  read(rel: string): Uint8Array | null {
    return this.#files.get(rel) ?? null;
  }

  list(rel: string): string[] | null {
    const s = this.#dirs.get(rel);
    return s ? [...s].sort() : null;
  }
}
