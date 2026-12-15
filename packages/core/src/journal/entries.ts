/**
 * The journal's entries (docs/05 §4): what the engine asked of the world and what it was told.
 */
import type { FileStat } from '@texforge/protocol';
import type { LineScan } from './lines.ts';

/**
 * A world file's identity: its layer and engine path. 'proj:/p/ch1.tex' (a project file, from an
 * editor buffer or the disk: one layer, docs/05 §1), 'gen:/p/doc.aux' (the generation),
 * 'tree:/t/0/tex/latex/base/article.cls', 'out:/Users/me/refs/all.bib' (a file outside the project,
 * vfs/outside.ts).
 */
export type FileKey = string;

/** Where a path resolved in the world (the overlay is never journalled). */
export type Resolution =
  | { layer: 'absent' }
  | { layer: 'dir' }
  | { layer: 'proj' | 'gen' | 'tree' | 'out'; key: FileKey };

/**
 * A probe's answer. 'nondir' is what a truncating open for writing observes: the open succeeds
 * whatever is there, unless it is a directory.
 */
export type ProbeAnswer = 'absent' | 'file' | 'dir' | 'nondir';

/** Content identity for a `whole` read; `Content` from the VFS has this shape. */
export interface ContentRef {
  readonly version: number;
  readonly length: number;
  readonly hash: string;
}

interface EntryBase {
  /** Position in the journal. */
  index: number;
  /** Unique for the life of the journal; never reused after truncation. */
  uid: number;
  /** The engine's `tf.clock` when the entry was made. */
  clock: number;
}

export interface OpenEntry extends EntryBase {
  kind: 'open';
  path: string;
  answer: Resolution;
  /** The handle the open created, or -1 if it failed. */
  handle: number;
}

/** A `readLine` that returned a line (or found it too long for the buffer). */
export interface LineEntry extends EntryBase {
  kind: 'line';
  handle: number;
  file: FileKey;
  /** Offset the read started at. */
  s: number;
  /** The caller's buffer size. */
  cap: number;
  /** What the reader found: a line [s, t) with terminator [t, e), or 'overlong'. */
  scan: Exclude<LineScan, { kind: 'eof' }>;
  /** The exclusive end of the bytes the answer depends on (lines.ts `reach`). */
  reach: number;
}

/** A `readLine` that returned end of file. */
export interface EofEntry extends EntryBase {
  kind: 'eof';
  handle: number;
  file: FileKey;
  /** The length at which reading stopped. */
  at: number;
  reach: number;
}

/** A read not through `readLine`: images, fonts, Lua's `io.open`, a copy into the overlay. */
export interface WholeEntry extends EntryBase {
  kind: 'whole';
  /** -1 when no handle was involved (a file copied into the overlay by rename or append). */
  handle: number;
  file: FileKey;
  content: ContentRef;
}

export interface ProbeEntry extends EntryBase {
  kind: 'probe';
  path: string;
  answer: ProbeAnswer;
  /**
   * A stat with reason 'digits' (docs/05 §5, level 1): the number of decimal digits of the size the
   * engine got. Invalidated by a change of that number as well as of existence and kind.
   */
  digits?: number;
}

export interface ListEntry extends EntryBase {
  kind: 'list';
  dir: string;
  /** The world's names in the directory, sorted, or null if the world has no directory there. */
  names: readonly string[] | null;
  /**
   * What the overlay contributed to the answer (run state, not a dependency): whether the run made
   * the directory, and the names it added (true) or deleted (false). Kept so that the answer the
   * engine got can be recomputed for a changed world.
   */
  overlay: { dir: boolean; children: ReadonlyArray<readonly [string, boolean]> } | null;
}

/** The answer a `list` entry gave, for a given world listing (null: no directory in the world). */
export function listAnswer(world: readonly string[] | null, overlay: ListEntry['overlay']): string[] | null {
  if (world === null && !overlay?.dir) return null;
  const names = new Set(world ?? []);
  for (const [n, present] of overlay?.children ?? []) {
    if (present) names.add(n);
    else names.delete(n);
  }
  return [...names].sort();
}

/** A stat with reason 'full' of a path, or the size of an open handle's file. */
export interface StatEntry extends EntryBase {
  kind: 'stat';
  path: string;
  /**
   * -1 for a stat by path. Otherwise the handle whose file's size was asked (`EngineFs.size`):
   * only the size was observed, and the answer's mtime is recorded as 0.
   */
  handle: number;
  /** For a handle's size: the file. */
  file: FileKey | null;
  answer: FileStat | null;
  /** The answer's mtime is the world clock (project files, docs/05 §5), so a clock change is a change. */
  clockDependent: boolean;
}

export interface ClockEntry extends EntryBase {
  kind: 'clock';
  value: number;
}

/** A kpathsea search that went to a tree. Depends on every tree's fingerprint. */
export interface LookupEntry extends EntryBase {
  kind: 'lookup';
  name: string;
  format: number;
  result: string | null;
}

/** A shell-escape request whose outputs were taken into the overlay (docs/10 §6). */
export interface ToolEntry extends EntryBase {
  kind: 'tool';
  command: string;
  inputs: ReadonlyArray<{ path: string; hash: string | null }>;
  outputs: readonly string[];
}

export type Entry =
  | OpenEntry
  | LineEntry
  | EofEntry
  | WholeEntry
  | ProbeEntry
  | ListEntry
  | StatEntry
  | ClockEntry
  | LookupEntry
  | ToolEntry;

export type EntryKind = Entry['kind'];
