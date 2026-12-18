/**
 * A read-only `DiskSource` over a directory that never leaves it (docs/11 §3: "every path from a
 * document is resolved against the project root and rejected if it leaves it, after resolving
 * `..` and symbolic links"). A symbolic link whose target lies outside the allowed roots reads as
 * absent; so does anything that is not a plain file or directory.
 *
 * `dist` gives the VFS its trees as ConfinedDisks, and the app should give it the project the
 * same way (core's `NodeDisk` follows symbolic links wherever they point).
 */
import * as fs from 'node:fs';
import * as nodePath from 'node:path';
import type { vfs } from '@texforge/core';

type DiskSource = vfs.DiskSource;
type DiskStat = vfs.DiskStat;

/** Read errors that mean there is no file to read (as core's `readFailureCode`). */
const NO_FILE = new Set(['ENOENT', 'ENOTDIR', 'EISDIR', 'ELOOP', 'ENAMETOOLONG']);

export class ConfinedDisk implements DiskSource {
  readonly root: string;
  /** Canonical roots a resolved path must lie in: the root's own, plus any given. */
  readonly allowed: readonly string[];
  /** Paths refused because they resolved outside (for diagnostics and tests). */
  readonly refused = new Set<string>();

  /** Symbolic links are followed wherever they lead (the system's font folders, trees.ts). */
  readonly followLinks: boolean;
  readonly #failures = new Map<string, string>();

  constructor(root: string, options: { alsoAllow?: readonly string[]; followLinks?: boolean } = {}) {
    this.root = nodePath.resolve(root);
    this.followLinks = options.followLinks === true;
    const real = (p: string) => {
      try {
        return fs.realpathSync.native(p);
      } catch {
        return nodePath.resolve(p);
      }
    };
    this.allowed = [real(this.root), ...(options.alsoAllow ?? []).map(real)];
  }

  /** The absolute path of `rel` if it resolves inside the allowed roots, else null. */
  resolve(rel: string): string | null {
    if (rel.split('/').some((s) => s === '..' || s === '.')) return null;
    if (rel.includes('\0') || (rel.includes('\\') && process.platform === 'win32')) return null;
    const abs = rel === '' ? this.root : nodePath.join(this.root, ...rel.split('/'));
    let real: string;
    try {
      real = fs.realpathSync.native(abs);
    } catch {
      return null;
    }
    const inside = this.followLinks || this.allowed.some((a) => real === a || real.startsWith(a.endsWith(nodePath.sep) ? a : a + nodePath.sep));
    if (!inside) {
      this.refused.add(rel);
      return null;
    }
    return real;
  }

  stat(rel: string): DiskStat | null {
    const abs = this.resolve(rel);
    if (abs === null) return null;
    try {
      const st = fs.statSync(abs);
      const mtime = Math.floor(st.mtimeMs / 1000);
      if (st.isDirectory()) return { kind: 'dir', size: 0, mtime };
      if (st.isFile()) return { kind: 'file', size: st.size, mtime };
      return null;
    } catch {
      return null;
    }
  }

  read(rel: string): Uint8Array | null {
    this.#failures.delete(rel);
    const abs = this.resolve(rel);
    if (abs === null) return null;
    try {
      if (!fs.statSync(abs).isFile()) return null;
      const b = fs.readFileSync(abs);
      return new Uint8Array(b.buffer, b.byteOffset, b.byteLength);
    } catch (e) {
      // A file that is there and could not be read (permissions, a protected folder, a cloud
      // provider's file): its error code, which core words (vfs/disk.ts `unreadableReason`).
      const code = (e as { code?: unknown }).code;
      if (typeof code === 'string' && !NO_FILE.has(code)) this.#failures.set(rel, code);
      return null;
    }
  }

  /** `DiskSource.failure`: why the last read of `rel`, a file that is there, gave nothing. */
  failure(rel: string): string | null {
    return this.#failures.get(rel) ?? null;
  }

  list(rel: string): string[] | null {
    const abs = this.resolve(rel);
    if (abs === null) return null;
    try {
      // Entries that resolve outside are listed by name but read as absent; listing them would
      // need a realpath per entry. Hide symbolic links that point outside instead.
      const out: string[] = [];
      for (const e of fs.readdirSync(abs, { withFileTypes: true })) {
        if (e.isSymbolicLink() && this.resolve(rel ? `${rel}/${e.name}` : e.name) === null) continue;
        out.push(e.name);
      }
      return out.sort();
    } catch {
      return null;
    }
  }
}
