/**
 * Opening a picture session from its paper's checkpoint (docs/22 §8 "Stage 7, as built"): the
 * paper's session has typeset the paper up to the picture already, so the picture session's
 * instance starts where the paper's latest checkpoint before the picture left it, instead of booting
 * and typesetting the pages before it.
 *
 * The picture session's job is the paper's up to the picture's first character (the definition of
 * `\tfthis` and the marks are in the picture's range: macros.ts `markedPicture`), so a checkpoint of
 * the paper's taken before the run read that far is a checkpoint of the picture's job. Which ones
 * are is the journal's to say, as for any edit: the paper's timeline is read into the new host (as a
 * saved session is read back, persist/state.ts, but in memory and at once), the picture session's
 * own files are applied to it as changes, and the invalidation they give bounds the checkpoints
 * that stand. The latest of them that is a clean run's (no labels to inject, AuxState.clean) is
 * copied into the new instance (`EngineHost.adoptCheckpoint`: as the names probe copies one) and
 * taken in the session's own store, reading only the pages it holds; the paper's session and its
 * store are only read.
 *
 * Everything from the paper's state being read to the checkpoint being copied happens with nothing
 * awaited (the instance is made first: `EngineHost.renew`, `adoptRenewed`), so the paper's session
 * cannot change in between. The paper's session must be at rest (Conductor.forkable: settled,
 * nothing pending, no pass kept, no figure or conversion out, the run finished or parked at the
 * cursor's checkpoints): otherwise the session waits a moment for it, then boots as before.
 */
import type { FileChange } from '@texforge/protocol';
import type { CheckpointKind, EngineHost, HostCheckpoint } from '../host/engine-host.ts';
import { captureFork, decodeFork } from '../persist/state.ts';
import type { Session } from '../session/session.ts';

/** How the session was opened: from the paper's checkpoint, or booted (and why). */
export interface Opening {
  readonly from: 'paper' | 'boot';
  /** Why not from the paper's checkpoint. */
  readonly why?: string;
  /** From the paper's checkpoint: its kind and engine clock, and the checkpoint taken in the session's store. */
  readonly kind?: CheckpointKind;
  readonly clock?: number;
  /** Reading the paper's state, choosing and copying the checkpoint, taking it (ms). */
  readonly ms?: number;
  /** The state read, bytes. */
  readonly bytes?: number;
  /** The first read of the paper's run that the session's files answer differently (the journal's words). */
  readonly cause?: string;
  /**
   * Where `ms` went: the paper's state written and read back (`state`), taken by the new host's VFS
   * and timeline with the session's files applied (`adopt`), the checkpoint's memory copied in and
   * taken in the session's store (`copy`).
   */
  readonly parts?: { readonly state: number; readonly adopt: number; readonly copy: number };
}

/** The paper's session is typesetting, or has a change not yet typeset: worth waiting a moment for. */
export const NOT_AT_REST = "the paper's session is not at rest (typesetting, a change not yet typeset, a pass or a figure job out)";

/** Why the paper's session cannot serve now, or null when it may (checked again at the fork). */
export function parentRefusal(parent: Session): string | null {
  const ph = parent.host;
  const c = parent.conductor;
  if (!ph || !c) return "the paper's session has no engine";
  if (!c.forkable) return NOT_AT_REST;
  if (!c.checkpoints.some((x) => x.kind === 'boot')) return "the paper's session holds no boot checkpoint";
  return null;
}

/** Why the paper's checkpoints cannot serve `host`, or null when they may (checked again at the fork). */
export function forkRefusal(parent: Session, host: EngineHost): string | null {
  const refused = parentRefusal(parent);
  if (refused) return refused;
  const ph = parent.host!;
  if (ph.kind !== host.kind || ph.build !== host.build || (ph.options.format ?? 'latex') !== (host.options.format ?? 'latex')) {
    return `another engine (${ph.kind} ${ph.options.format ?? 'latex'}, the picture's ${host.kind} ${host.options.format ?? 'latex'})`;
  }
  if (ph.preview !== host.preview) return `another preview mode (the paper's ${ph.preview ? 'on' : 'off'}, the picture's ${host.preview ? 'on' : 'off'})`;
  return null;
}

/**
 * Read the paper's state into `host` (just renewed: an instance that has not run, its VFS unused),
 * apply `buffers` (the paper's, for their versions: their text is in the state) and then `changes`
 * (the session's own files), and restore the latest clean paper checkpoint before what they
 * invalidate. Returns the checkpoint taken in `host`'s store, or why not (the host is then to be
 * thrown away: its VFS may have been used). Nothing it does changes the paper's session.
 */
export function forkFrom(
  parent: Session,
  host: EngineHost,
  buffers: readonly FileChange[],
  changes: readonly FileChange[],
): { cp: HostCheckpoint; opening: Opening; preamblePassed: boolean } | { why: string } {
  const t0 = performance.now();
  const refused = forkRefusal(parent, host);
  if (refused) return { why: refused };
  try {
    return fork(parent, host, buffers, changes, t0);
  } catch (e) {
    return { why: `the paper's state could not be taken: ${e instanceof Error ? e.message : String(e)}` };
  }
}

function fork(parent: Session, host: EngineHost, buffers: readonly FileChange[], changes: readonly FileChange[], t0: number): ReturnType<typeof forkFrom> {
  const ph = parent.host!;
  const cps = parent.conductor!.checkpoints;
  const boot = cps.find((x) => x.kind === 'boot')!;
  const bytes = captureFork(ph, cps);
  const image = decodeFork(bytes, host);
  const t1 = performance.now();
  host.vfs.adoptWorld(image.world);
  host.adoptRenewed(image.timeline);
  // The paper's buffers are in the world read; applied again, they only set the versions.
  if (buffers.length > 0) host.apply(buffers);
  const inv = host.apply(changes);
  // The paper's checkpoints (same order, same ids as in its store) that the session's files leave standing.
  let chosen: HostCheckpoint | null = null;
  let source: HostCheckpoint | null = null;
  for (let i = 0; i < image.checkpoints.length; i++) {
    const cp = image.checkpoints[i]!;
    if (inv && cp.journalIndex > inv.journalIndex) continue;
    if (!ph.clean(cps[i]!)) continue;
    if (!chosen || cp.journalIndex > chosen.journalIndex) {
      chosen = cp;
      source = cps[i]!;
    }
  }
  if (!chosen || !source) return { why: `no checkpoint of the paper's before the picture (${inv?.cause ?? 'nothing invalid'})` };
  const t2 = performance.now();
  const cp = host.adoptCheckpoint(chosen, ph.store, { dirty: ph.store.nonzeroRuns(boot.id) });
  const t3 = performance.now();
  // From a checkpoint at or after the paper's preamble one, the session does not look for its own.
  const preamblePassed = image.checkpoints.some((x) => x.kind === 'preamble' && x.journalIndex <= chosen.journalIndex);
  return { cp, opening: { from: 'paper', kind: chosen.kind, clock: chosen.clock, ms: t3 - t0, bytes: bytes.length, ...(inv ? { cause: inv.cause } : {}), parts: { state: t1 - t0, adopt: t2 - t1, copy: t3 - t2 } }, preamblePassed };
}
