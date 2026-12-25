/**
 * A settled session as one graph of data (docs/06 §7): the host's timeline (journal, overlay,
 * handles, generation, object store, SyncTeX, transcript, rerun loop, pages, diagnostics), the
 * conductor's checkpoints with their host halves, the conductor's own state, and the world as the
 * VFS read it. Written with the codec (codec.ts), read back for a new host of the same document.
 * The checkpoints' memory halves are written apart, one file each (blob.ts): a checkpoint here
 * names its memory by its place in the list of nodes (`SavedNode`).
 *
 * What is written is exactly what the classes registered here can rebuild: an object of any other
 * class anywhere in the graph refuses the save (the codec throws), so a field added later to the
 * timeline that this module does not know is found by the round-trip tests, not written wrongly.
 */
import type { CheckpointId } from '@texforge/protocol';
import type { Conductor, ConductorSaved } from '../conductor/conductor.ts';
import { Generation } from '../generation/generation.ts';
import type { EngineHost, HostCheckpoint, HostTimeline } from '../host/engine-host.ts';
import { Content } from '../vfs/content.ts';
import { OverlayNode, Stream } from '../vfs/overlay.ts';
import type { OverlayMark } from '../vfs/overlay.ts';
import { HostState } from '../vfs/vfs.ts';
import type { Vfs, VfsWorld } from '../vfs/vfs.ts';
import { decodeGraph, encodeGraph } from './codec.ts';
import type { ClassCodec } from './codec.ts';

/** The graph's own format; a reader refuses another. */
export const STATE_FORMAT = 1;

/** One checkpoint's memory in the store: its parent's place in the list, or null (a delta against zero pages). */
export interface SavedNode {
  readonly id: CheckpointId;
  readonly parent: number | null;
}

/** The graph written. Checkpoints' `id` is their node's place in `nodes`. */
export interface SessionImage {
  readonly format: number;
  readonly timeline: HostTimeline;
  readonly checkpoints: HostCheckpoint[];
  readonly conductor: ConductorSaved;
  readonly world: VfsWorld;
  readonly auxEnabled: boolean;
  /** The engine's `tf.now` in the session (the day it typeset for). */
  readonly now: number;
  /** Pages the run made, for the manifest. */
  readonly pages: number;
  /**
   * The engine's speed on this document as the session measured it (ms of typesetting, quiescent
   * points): what a restore weighs a cold checkpoint's thaw against (Conductor's cost of running
   * from an earlier one), which the cost model's guess underrates until the new session has run.
   */
  readonly speed: { readonly sliceMs: number; readonly points: number };
}

interface WholeLike {
  kind: 'whole';
  content: unknown;
}

/** The classes a session's state holds, for a host on the reading side. */
function classes(need: Map<Stream, number>): ClassCodec[] {
  return [
    {
      tag: 'Content',
      test: (x): x is Content => x instanceof Content,
      write: (x: Content) => ({ bytes: x.bytes }),
      read: (v) => new Content((v as { bytes: Uint8Array }).bytes),
    } satisfies ClassCodec<Content>,
    {
      tag: 'Generation',
      test: (x): x is Generation => x instanceof Generation,
      write: (x: Generation) => x.persisted(),
      read: (v) => {
        const g = v as { files: Map<string, Content>; held: Set<string> };
        return Generation.revive(g.files, g.held);
      },
    } satisfies ClassCodec<Generation>,
    {
      tag: 'Stream',
      test: (x): x is Stream => x instanceof Stream,
      // The bytes any mark can roll back to: the stream's length, its frozen length, the marks'.
      write: (x: Stream) => {
        const n = Math.min(x.bytes.length, Math.max(x.length, x.frozen, need.get(x) ?? 0));
        return { bytes: x.bytes.subarray(0, n), length: x.length, frozen: x.frozen };
      },
      read: (v) => {
        const s = v as { bytes: Uint8Array; length: number; frozen: number };
        const out = new Stream(s.bytes, s.length);
        out.frozen = s.frozen;
        return out;
      },
    } satisfies ClassCodec<Stream>,
    {
      tag: 'OverlayNode',
      test: (x): x is OverlayNode => x instanceof OverlayNode,
      write: (x: OverlayNode) => ({ stream: x.stream }),
      read: (v) => new OverlayNode((v as { stream: Stream }).stream),
    } satisfies ClassCodec<OverlayNode>,
    {
      tag: 'HostState',
      test: (x): x is HostState => x instanceof HostState,
      write: (x: HostState) => ({
        owner: x.owner,
        serial: x.serial,
        journalIndex: x.journalIndex,
        tailUid: x.tailUid,
        handles: x.handles,
        nextHandle: x.nextHandle,
        overlay: x.overlay,
      }),
      read: (v) => {
        const h = v as { owner: object; serial: number; journalIndex: number; tailUid: number; handles: HostState['handles']; nextHandle: number; overlay: OverlayMark };
        return new HostState(h.owner, h.serial, h.journalIndex, h.tailUid, h.handles, h.nextHandle, h.overlay);
      },
    } satisfies ClassCodec<HostState>,
  ] as ClassCodec[];
}

/**
 * Of a session at rest (Conductor.persistable), its state as bytes, and the store's checkpoints in
 * the order to write them (parents first). Nothing in the session changes; the caller retains the
 * checkpoints until their memory is written.
 */
export function captureSession(host: EngineHost, conductor: Conductor): { state: Uint8Array; nodes: SavedNode[]; image: { pages: number; checkpoints: number } } {
  const store = host.store;
  const ids = conductor.checkpoints.map((c) => c.id).sort((a, b) => a - b);
  const place = new Map<CheckpointId, number>();
  ids.forEach((id, i) => place.set(id, i));
  const nodes: SavedNode[] = ids.map((id) => {
    const p = store.parentOf(id);
    const parent = p === null ? null : place.get(p);
    if (parent === undefined) throw new Error(`checkpoint ${id}'s parent ${p} is not one of the session's`);
    return { id, parent };
  });
  const t = host.saveTimeline();
  try {
    const base = t.base === null ? null : (place.get(t.base) ?? null);
    const checkpoints = conductor.checkpoints.map((c) => ({ ...c, id: place.get(c.id)! }));
    const image: SessionImage = {
      format: STATE_FORMAT,
      timeline: { ...t, base, memory: null },
      checkpoints,
      conductor: conductor.persistState(),
      world: host.vfs.persistWorld(),
      auxEnabled: host.aux.enabled,
      now: host.options.now,
      pages: host.pages.length,
      speed: { sliceMs: host.totals.sliceMs, points: host.totals.points },
    };
    // How much of each overlay stream a mark can come back to.
    const need = new Map<Stream, number>();
    const marks: OverlayMark[] = [t.vfs.overlay, ...conductor.checkpoints.map((c) => c.vfs.overlay)];
    for (const m of marks) for (const { stream, length } of m.streams.values()) need.set(stream, Math.max(need.get(stream) ?? 0, length));
    const state = encodeGraph(image, classes(need), [{ tag: 'host', value: host }, { tag: 'vfs', value: host.vfs }], replaceWhole);
    return { state, nodes, image: { pages: image.pages, checkpoints: checkpoints.length } };
  } finally {
    host.dropTimeline(t);
  }
}

/**
 * A journal's `whole` entry holds the file's Content (its bytes): written as its identity only,
 * which is all the journal compares (`ContentRef`). A font or an image read whole is not written.
 */
function replaceWhole(x: object): object | undefined {
  const e = x as WholeLike;
  if (e.kind !== 'whole' || !(e.content instanceof Content)) return undefined;
  const c = e.content;
  return { ...(x as object), content: { version: c.version, length: c.length, hash: c.hash } };
}

/**
 * A session's state for a session derived from it (core picture/fork.ts, docs/22 §8 "Stage 7, as
 * built"): the host's timeline, the host halves of `checkpoints` (their ids the source store's,
 * whose memory the reader copies itself) and the world as the VFS read it, in memory, written as a
 * saved session's are and read back by `decodeFork` for another host. Nothing in the session
 * changes. The caller makes sure the session is at rest (Conductor.forkable).
 */
export interface ForkImage {
  readonly format: number;
  readonly timeline: HostTimeline;
  readonly checkpoints: HostCheckpoint[];
  readonly world: VfsWorld;
}

export function captureFork(host: EngineHost, checkpoints: readonly HostCheckpoint[]): Uint8Array {
  const t = host.saveTimeline();
  try {
    // The base is the source store's; the reader's store holds none of its checkpoints.
    const image: ForkImage = { format: STATE_FORMAT, timeline: { ...t, base: null, memory: null }, checkpoints: [...checkpoints], world: host.vfs.persistWorld() };
    const need = new Map<Stream, number>();
    const marks: OverlayMark[] = [t.vfs.overlay, ...checkpoints.map((c) => c.vfs.overlay)];
    for (const m of marks) for (const { stream, length } of m.streams.values()) need.set(stream, Math.max(need.get(stream) ?? 0, length));
    return encodeGraph(image, classes(need), [{ tag: 'host', value: host }, { tag: 'vfs', value: host.vfs }], replaceWhole);
  } finally {
    host.dropTimeline(t);
  }
}

/** Read back what `captureFork` wrote, for `host` (a new host over the same world). */
export function decodeFork(bytes: Uint8Array, host: EngineHost): ForkImage {
  const image = decodeGraph(bytes, classes(new Map()), [{ tag: 'host', value: host }, { tag: 'vfs', value: host.vfs as Vfs }]) as ForkImage;
  if (!image || typeof image !== 'object' || image.format !== STATE_FORMAT) throw new Error('not a fork of this format');
  return image;
}

/** Read back what `captureSession` wrote, for `host` (a new host of the same document). */
export function decodeSession(bytes: Uint8Array, host: EngineHost): SessionImage {
  const image = decodeGraph(bytes, classes(new Map()), [{ tag: 'host', value: host }, { tag: 'vfs', value: host.vfs as Vfs }]) as SessionImage;
  if (!image || typeof image !== 'object' || image.format !== STATE_FORMAT) throw new Error('not a saved session of this format');
  return image;
}
