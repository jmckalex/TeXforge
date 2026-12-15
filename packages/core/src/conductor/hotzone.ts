/**
 * The hot zone (docs/07 §3): where checkpoints should be so that the next edit at the cursor is
 * cheap. Found in the journal, not by `watch`: every entry carries the engine clock at which it
 * was made, and a checkpoint at the quiescent point with that clock is the latest one taken
 * before the entry (the entry was made during the iteration that started there). So "the line
 * boundary before line n" is simply the clock of the read of line n, and it exists even for a
 * line that was read inside a macro's expansion, where no line boundary occurs.
 *
 * An edit at the cursor invalidates, at the earliest, the first of: a `stat` of the file
 * (a size the document observes; LaTeX's `\input` observes only its number of digits, docs/05 §5,
 * level 1), a `whole` read or a size of it, and the read of the line the cursor is on. If a size observation comes first, line checkpoints after it are
 * useless for any edit that changes the file's length, which is nearly every keystroke: the one
 * checkpoint worth having is just before that observation.
 */
import type { Entry, LineEntry } from '../journal/entries.ts';
import type { Vfs } from '../vfs/vfs.ts';

export interface Wanted {
  /** The journal entry the checkpoint must precede. */
  index: number;
  /** The engine clock to stop at. */
  clock: number;
  why: 'cursor' | 'above' | 'paragraph' | 'observed';
}

function isBlank(bytes: Uint8Array, s: number, t: number): boolean {
  for (let i = s; i < t; i++) {
    const b = bytes[i]!;
    if (b !== 0x20 && b !== 0x09) return false;
  }
  return true;
}

/**
 * The entries an edit at `offset` of project file `path` ('/p/…') would most likely invalidate
 * first, in journal order. Empty when the engine has not read that far (an edit there is ahead of
 * the engine and costs nothing) or has never read the file.
 */
export function wantedForCursor(vfs: Vfs, path: string, offset: number): Wanted[] {
  const key = 'proj:' + path;
  const entries: readonly Entry[] = vfs.journal.entries;
  let observed: Entry | null = null;
  const lines: LineEntry[] = [];
  let cursor: LineEntry | null = null;
  for (const e of entries) {
    if (observed === null) {
      if (e.kind === 'stat' && (e.path === path || e.file === key)) observed = e;
      else if (e.kind === 'whole' && e.file === key) observed = e;
    }
    if (e.kind === 'line' && e.file === key && e.scan.kind === 'line') {
      lines.push(e);
      if (e.s <= offset && offset < e.scan.e) {
        cursor = e;
        break;
      }
    }
  }
  if (!cursor) return [];
  const sameHandle = lines.filter((l) => l.handle === cursor.handle);
  const k = sameHandle.length - 1;
  const above = k > 0 ? sameHandle[k - 1]! : null;
  let para = cursor;
  const bytes = vfs.project.file(path.slice(3))?.bytes;
  if (bytes) {
    for (let j = k - 1; j >= 0; j--) {
      const l = sameHandle[j]!;
      if (l.scan.kind !== 'line' || isBlank(bytes, l.s, l.scan.t)) break;
      para = l;
    }
  }
  if (observed && observed.index < para.index) return [{ index: observed.index, clock: observed.clock, why: 'observed' }];
  const out: Wanted[] = [];
  const add = (e: LineEntry | null, why: Wanted['why']) => {
    if (e && !out.some((w) => w.index === e.index)) out.push({ index: e.index, clock: e.clock, why });
  };
  add(para, 'paragraph');
  add(above, 'above');
  add(cursor, 'cursor');
  return out.sort((a, b) => a.index - b.index);
}

/** Whether the engine has read past `offset` of `key` in the journal entries from `from` on. */
export function readPast(vfs: Vfs, key: string, offset: number, from: number): { found: boolean; next: number } {
  const entries = vfs.journal.entries;
  for (let i = from; i < entries.length; i++) {
    const e = entries[i]!;
    if (e.kind === 'line' && e.file === key && e.scan.kind === 'line' && e.scan.e > offset) return { found: true, next: entries.length };
    if (e.kind === 'eof' && e.file === key && e.at >= offset) return { found: true, next: entries.length };
  }
  return { found: false, next: entries.length };
}
