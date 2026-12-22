/**
 * Preparation shared between processes (docs/23-mcp.md §6): TeXforge's window and the MCP
 * server, or two servers, use one data folder. What a preparation job writes is written
 * atomically and is the same whoever makes it (prepare.ts), so two processes making the same
 * thing at once would not spoil it, but they would do the work twice: LuaLaTeX's names database,
 * a format, a thread's worth of memory each. So a job first takes a lock named for what it makes,
 * a file in `<dataDir>/locks/`; a process that finds another's lock waits for it to go, then
 * starts, and its worker finds the thing made (`ready`).
 *
 * A lock is the holder's process id and host in a file created exclusively; the holder touches it
 * every few seconds. One older than STALE_MS, or whose process is gone (same host), is broken.
 * Within a process a lock is counted (two of its jobs of one kind do not wait for each other:
 * prepare.ts keeps them apart already).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** A lock not touched for this long is taken to be left behind (a holder that was killed). */
export const STALE_MS = 20_000;
const TOUCH_MS = 5_000;
const POLL_MS = 250;

interface Held {
  file: string;
  count: number;
  timer: NodeJS.Timeout;
}

const held = new Map<string, Held>();
const me = (): string => `${process.pid} ${os.hostname()}`;

/** The lock file for `name` (letters, digits, '-', '.') in the data folder. */
export function lockFile(dataDir: string, name: string): string {
  return path.join(dataDir, 'locks', `prepare-${name.replace(/[^A-Za-z0-9.-]/g, '_')}.lock`);
}

/** Whether a lock file found is left behind: too old, or its process is gone. */
function stale(file: string, now = Date.now()): boolean {
  let st: fs.Stats;
  let owner: string;
  try {
    st = fs.statSync(file);
    owner = fs.readFileSync(file, 'utf8');
  } catch {
    return false; // gone meanwhile: the next try takes it
  }
  if (now - st.mtimeMs > STALE_MS) return true;
  const m = /^(\d+) (.*)$/.exec(owner.trim());
  if (!m) return now - st.mtimeMs > POLL_MS * 8; // being written, or not ours to read
  if (m[2] !== os.hostname()) return false;
  try {
    process.kill(Number(m[1]), 0);
    return false;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'ESRCH';
  }
}

function tryTake(file: string, again = true): boolean {
  // a folder that cannot be made (a file in its place, no permission): thrown, so no lock
  fs.mkdirSync(path.dirname(file), { recursive: true });
  try {
    const fd = fs.openSync(file, 'wx', 0o600);
    try {
      fs.writeSync(fd, me());
    } finally {
      fs.closeSync(fd);
    }
    return true;
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === 'EEXIST') {
      if (!stale(file)) return false;
      fs.rmSync(file, { force: true });
      return again && tryTake(file, false);
    }
    // a data folder that cannot be written: no lock (the work is done as before)
    throw e;
  }
}

/**
 * Takes the lock `name` in `dataDir`, waiting while another process holds it (or until `signal`).
 * Resolves with its release, to be called once. A folder where no lock can be made: no lock.
 */
export async function takeLock(dataDir: string, name: string, signal?: { aborted: boolean }): Promise<() => void> {
  const file = lockFile(dataDir, name);
  const mine = held.get(file);
  if (mine) {
    mine.count++;
    return once(() => release(file));
  }
  for (;;) {
    let ok: boolean;
    try {
      ok = tryTake(file);
    } catch {
      return () => undefined;
    }
    if (ok) break;
    if (signal?.aborted) return () => undefined;
    await new Promise((r) => setTimeout(r, POLL_MS));
    // another job of this process took it meanwhile
    const now = held.get(file);
    if (now) {
      now.count++;
      return once(() => release(file));
    }
  }
  const timer = setInterval(() => {
    const t = new Date();
    try {
      fs.utimesSync(file, t, t);
    } catch {
      // removed by someone who took it for stale: nothing to do but finish
    }
  }, TOUCH_MS);
  timer.unref();
  held.set(file, { file, count: 1, timer });
  return once(() => release(file));
}

function once(f: () => void): () => void {
  let done = false;
  return () => {
    if (done) return;
    done = true;
    f();
  };
}

function release(file: string): void {
  const h = held.get(file);
  if (!h || --h.count > 0) return;
  clearInterval(h.timer);
  held.delete(file);
  try {
    if (fs.readFileSync(file, 'utf8') === me()) fs.rmSync(file, { force: true });
  } catch {
    // gone
  }
}

/** The locks this process holds (tests). */
export function heldLocks(): string[] {
  return [...held.keys()];
}
