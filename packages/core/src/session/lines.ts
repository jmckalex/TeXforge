/**
 * Line numbers across versions (docs/03 §3, `Page.versions`): the session keeps, per project file,
 * its current text and the line-level effect of every change since the oldest version a page the
 * client holds was typeset from. Forward search maps the cursor's line to the line it had in each
 * page's version; inverse search maps a page's line to the current text.
 *
 * Lines are TeX's: 1-based, ended by LF, CRLF or a bare CR. A line inside a changed region maps to
 * the nearest line of the region's other side.
 *
 * Versions: -1 is the text as on disk when the session opened (no version given yet); then the
 * client's versions, strictly increasing.
 */
import type { FileChange, FileId } from '@texforge/protocol';

export const DISK = -1;

/**
 * One edit's effect: old lines [at, at + removed] became new lines [at, at + added]; lines before
 * stay, lines after move by added - removed. (`at` may be 0: an edit at the very start.)
 */
interface Hunk {
  at: number;
  removed: number;
  added: number;
}

interface Delta {
  /** The version it produced. */
  version: number;
  hunks: Hunk[];
}

/** Line ends in bytes[from, to): LF, CRLF (one), bare CR. */
export function countBreaks(b: Uint8Array, from = 0, to = b.length): number {
  let n = 0;
  for (let i = from; i < to; i++) {
    const c = b[i];
    if (c === 0x0a) n++;
    else if (c === 0x0d && b[i + 1] !== 0x0a) n++;
  }
  return n;
}

/** Whether byte `i` begins a line (an LF, a CRLF's LF or a bare CR before it, or the start). */
function lineStart(b: Uint8Array, i: number): boolean {
  if (i === 0) return true;
  const c = b[i - 1];
  return c === 0x0a || (c === 0x0d && b[i] !== 0x0a);
}

/** The 1-based line holding byte `offset`. */
export function lineAt(b: Uint8Array, offset: number): number {
  return 1 + countBreaks(b, 0, Math.max(0, Math.min(offset, b.length)));
}

// The region's first line carries what preceded the edit on it, its last line what followed:
// they map to each other's counterparts exactly. Lines strictly inside map to the nearest line.
function mapForward(line: number, h: Hunk): number {
  if (line <= h.at) return line;
  if (line >= h.at + h.removed) return line + h.added - h.removed;
  return h.at + Math.min(line - h.at, h.added);
}

function mapBackward(line: number, h: Hunk): number {
  if (line <= h.at) return line;
  if (line >= h.at + h.added) return line - h.added + h.removed;
  return h.at + Math.min(line - h.at, h.removed);
}

class FileLines {
  text: Uint8Array | null;
  version: number;
  readonly deltas: Delta[] = [];

  constructor(text: Uint8Array | null) {
    this.text = text;
    this.version = DISK;
  }

  apply(c: FileChange): void {
    const hunks: Hunk[] = [];
    if (c.deleted) {
      const old = this.text;
      if (old) hunks.push({ at: 1, removed: countBreaks(old), added: 0 });
      this.text = null;
    } else if (c.text) {
      const old = this.text ?? new Uint8Array(0);
      hunks.push({ at: 1, removed: countBreaks(old), added: countBreaks(c.text) });
      this.text = c.text.slice();
    } else if (c.edits) {
      let cur = this.text ?? new Uint8Array(0);
      let shift = 0;
      for (const e of c.edits) {
        const from = Math.max(0, Math.min(cur.length, e.from + shift));
        const to = Math.max(from, Math.min(cur.length, e.to + shift));
        const next = new Uint8Array(cur.length - (to - from) + e.insert.length);
        next.set(cur.subarray(0, from), 0);
        next.set(e.insert, from);
        next.set(cur.subarray(to), from + e.insert.length);
        // A CR just before the edit may join an LF the edit brings (or lose the one after it): the
        // region starts at the earlier of the two line counts.
        const before = Math.min(countBreaks(cur, 0, from), countBreaks(next, 0, from));
        const removed = countBreaks(cur, 0, to) - before;
        const added = countBreaks(next, 0, from + e.insert.length) - before;
        // At the start of a line, nothing of that line precedes the edit: what follows it (the
        // old line's rest) is on the region's last line, so the region begins one line earlier.
        // (Inserting lines at the start of line 5 moves old line 5 down, rather than keeping it.)
        const atStart = lineStart(cur, from) && lineStart(next, from) ? 1 : 0;
        hunks.push({ at: before + 1 - atStart, removed, added });
        shift += e.insert.length - (to - from);
        cur = next;
      }
      this.text = cur;
    }
    this.deltas.push({ version: c.version, hunks });
    this.version = c.version;
  }

  /** `line` of version `from` in version `to`. */
  map(line: number, from: number, to: number): number {
    if (from === to) return line;
    if (from < to) {
      for (const d of this.deltas) if (d.version > from && d.version <= to) for (const h of d.hunks) line = mapForward(line, h);
    } else {
      for (let i = this.deltas.length - 1; i >= 0; i--) {
        const d = this.deltas[i]!;
        if (d.version > to && d.version <= from) for (let k = d.hunks.length - 1; k >= 0; k--) line = mapBackward(line, d.hunks[k]!);
      }
    }
    return Math.max(1, line);
  }

  /** Forget the changes no page needs: those up to and including `version`. */
  prune(version: number): void {
    let n = 0;
    while (n < this.deltas.length && this.deltas[n]!.version <= version) n++;
    if (n > 0) this.deltas.splice(0, n);
  }
}

export class LineHistory {
  readonly #files = new Map<FileId, FileLines>();
  readonly #read: (file: FileId) => Uint8Array | null;

  /** `read`: a project file as on disk when the session opened. */
  constructor(read: (file: FileId) => Uint8Array | null) {
    this.#read = read;
  }

  #file(f: FileId): FileLines {
    let x = this.#files.get(f);
    if (!x) this.#files.set(f, (x = new FileLines(this.#read(f))));
    return x;
  }

  /** A file that changed where no change of the client's says how (paper-folder.ts): read again when asked. */
  forget(f: FileId): void {
    this.#files.delete(f);
  }

  apply(changes: readonly FileChange[]): void {
    for (const c of changes) this.#file(c.file).apply(c);
  }

  /** The current version of a file (DISK if none was given). */
  version(f: FileId): number {
    return this.#files.get(f)?.version ?? DISK;
  }

  /** The current text, or null if the file is absent. */
  text(f: FileId): Uint8Array | null {
    return this.#file(f).text;
  }

  /** The line holding byte `offset` of the current text. */
  lineOfOffset(f: FileId, offset: number): number {
    const t = this.#file(f).text;
    if (!t) return 1;
    // Asked again for every page delivered while the cursor stays (session #follow).
    const c = this.#lineCache;
    if (c && c.text === t && c.offset === offset) return c.line;
    const line = lineAt(t, offset);
    this.#lineCache = { text: t, offset, line };
    return line;
  }

  #lineCache: { text: Uint8Array; offset: number; line: number } | null = null;

  /** Map `line` of version `from` of `f` to version `to`. */
  map(f: FileId, line: number, from: number, to: number): number {
    const x = this.#files.get(f);
    return x ? x.map(line, from, to) : line;
  }

  /** Drop changes older than every version still needed, per file. */
  prune(oldest: (f: FileId) => number): void {
    for (const [f, x] of this.#files) x.prune(oldest(f));
  }

  /** The current version of every file the client has changed. */
  versions(): Record<FileId, number> {
    const out: Record<FileId, number> = {};
    for (const [file, x] of this.#files) if (x.version !== DISK) out[file] = x.version;
    return out;
  }

  /**
   * Every file the client has changed, as its whole current text (or deleted): the world as the
   * buffers have it, including changes the conductor has not applied yet (for an export).
   */
  changes(): FileChange[] {
    const out: FileChange[] = [];
    for (const [file, x] of [...this.#files].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
      if (x.version === DISK) continue;
      out.push(x.text ? { file, version: x.version, text: x.text.slice() } : { file, version: x.version, deleted: true });
    }
    return out;
  }
}
