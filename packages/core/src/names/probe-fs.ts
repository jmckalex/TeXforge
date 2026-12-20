/**
 * The file system of a names probe's side instance (names/job.ts): an instance restored from one of
 * the session's checkpoints, which runs only the probe's own TeX and is then thrown away. It reads
 * nothing and writes nothing anywhere: what the engine writes is kept here in memory, by handle
 * (the probe's own output file, the log and the `.aux` streams the checkpoint had open), and
 * forgotten with it. The session's VFS, its journal and the project's files never hear of it.
 *
 * The probe never needs input, so a read of any file (the line after the injected text, which is
 * where the document would go on) stops the instance: `readLine` and `read` throw `ProbeStopped`,
 * which unwinds the engine out of `run`.
 */
import type { EngineFs, FileStat, OpenFlags, StatReason } from '@texforge/protocol';
import { Errno } from '@texforge/protocol';

/** The instance asked for input: the probe's text is used up (or went wrong); the instance is dead. */
export class ProbeStopped extends Error {
  constructor(why: string) {
    super(`names probe: the side instance stopped (${why})`);
    this.name = 'ProbeStopped';
  }
}

interface Written {
  path: string;
  bytes: Uint8Array;
  length: number;
}

export class ProbeFs implements EngineFs {
  readonly #files = new Map<number, Written>();
  #next = 1 << 20;
  /** Called when a file the engine opened for writing is closed, with its path. */
  onClose: ((path: string) => void) | null = null;
  /** Bytes written to streams the probe did not open (the log, the `.aux`): counted, not kept. */
  discarded = 0;

  stat(_path: string, _reason: StatReason): FileStat | null {
    return null;
  }

  readdir(_path: string): string[] | null {
    return null;
  }

  open(path: string, flags: OpenFlags): number {
    if (!flags.write) return -Errno.ENOENT;
    const h = this.#next++;
    this.#files.set(h, { path, bytes: new Uint8Array(4096), length: 0 });
    return h;
  }

  close(handle: number): void {
    const f = this.#files.get(handle);
    if (f) this.onClose?.(f.path);
  }

  read(handle: number, _into: Uint8Array, _position: number): number {
    throw new ProbeStopped(`read of handle ${handle}`);
  }

  readLine(handle: number, _into: Uint8Array): number {
    throw new ProbeStopped(`a line of handle ${handle}`);
  }

  write(handle: number, from: Uint8Array, position: number): number {
    const f = this.#files.get(handle);
    if (!f) {
      this.discarded += from.length;
      return from.length;
    }
    const end = position + from.length;
    if (end > f.bytes.length) {
      const grown = new Uint8Array(Math.max(end, f.bytes.length * 2));
      grown.set(f.bytes.subarray(0, f.length));
      f.bytes = grown;
    }
    f.bytes.set(from, position);
    f.length = Math.max(f.length, end);
    return from.length;
  }

  size(handle: number): number {
    return this.#files.get(handle)?.length ?? 0;
  }

  truncate(handle: number, size: number): number {
    const f = this.#files.get(handle);
    if (f) f.length = Math.min(f.length, size);
    return 0;
  }

  unlink(_path: string): number {
    return 0;
  }

  rename(_from: string, _to: string): number {
    return 0;
  }

  mkdir(_path: string): number {
    return -Errno.EPERM;
  }

  /** What was written to the last file opened whose path ends with `suffix`, or null. */
  written(suffix: string): Uint8Array | null {
    let found: Written | null = null;
    for (const f of this.#files.values()) if (f.path.endsWith(suffix)) found = f;
    return found ? found.bytes.subarray(0, found.length) : null;
  }

  /** Forget the files written so far whose paths end with `suffix` (between rounds). */
  forget(suffix: string): void {
    for (const [h, f] of this.#files) if (f.path.endsWith(suffix)) this.#files.delete(h);
  }
}
