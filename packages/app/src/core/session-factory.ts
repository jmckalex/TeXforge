/**
 * The one place that names the session implementation: `@texforge/core`'s session (the
 * WebAssembly pdfTeX in preview mode), given the core process's resources: where the engine, the
 * wasm tools, texdist's data, the built-in tree and the per-user data are
 * (handover/session-beta.md, "Resources"). The stub (`stub-session.ts`) stays for tests that want
 * a session without an engine.
 *
 *   TEXFORGE_RESOURCES_DIR  a packaged layout: engine/, tools/, texdist/, texmf/ (core's resourcesIn)
 *   TEXFORGE_DATA_DIR       the per-user data directory (main sets it to the app's data directory)
 *   neither                 the development layout (core's developmentResources)
 *
 * When the core process loads this module it warms itself up (core's `warmUp`: one session on a
 * two-line document, dropped), so that the first project opened finds the engine's code compiled
 * and the tree read: 160 ms to the first page with TeX Live instead of 220. The first real session
 * cancels it. TEXFORGE_WARM_UP=0 turns it off.
 *
 * Then it prepares, in the background, what each engine needs once (prepare-fonts.ts): formats,
 * LuaLaTeX's font cache, XeTeX's font list, those not made yet for this TeX installation.
 *
 * Saved typesetting (core's persist/, docs/06 §7): each session saves its typesetting in
 * `<data>/typeset-cache` when it is at rest and when it closes, and reads it back when its document
 * opens again. Main says whether, and how much room it may take (the user's settings), by a control
 * message (core/main.ts); TEXFORGE_SAVED_TYPESETTING=0 turns it off until main says otherwise.
 */

import path from 'node:path';

import { createGraphicsSession, createSession, defaultDataDirOf, graphicsKind, developmentResources, PaperSession, prepareAhead, resourcesIn, SAVED_TYPESETTING_CAP_BYTES, TypesetCache, warmUp } from '@texforge/core';
import type { PaperFolder, Session, SessionResources, WarmUp } from '@texforge/core';
import type { ClientMessage, SessionFactory, SessionHost, SessionMemory } from '@texforge/protocol';
import { preparation } from './prepare-fonts.ts';

/** The resources of this core process, from its environment. */
export function coreResources(env: Readonly<Record<string, string | undefined>> = process.env): SessionResources {
  if (env.TEXFORGE_RESOURCES_DIR) return resourcesIn(env.TEXFORGE_RESOURCES_DIR, defaultDataDirOf(env));
  return developmentResources(env);
}

let resources: SessionResources | null = null;
let warming: WarmUp | null = null;
let opened = false;

let warmed: Promise<unknown> = Promise.resolve();
if (process.env.TEXFORGE_WARM_UP !== '0') {
  let done!: () => void;
  warmed = new Promise<void>((r) => (done = r));
  setImmediate(() => {
    if (opened) return done();
    warming = warmUp({ resources: (resources ??= coreResources()) });
    void warming.done.then(done);
  });
}

const ahead = preparation(process.env);
if (ahead) {
  // After the warm-up (or the first open, which cancels it): it builds pdfLaTeX's format itself
  // when there is none, in the same worker a session would wait for.
  void warmed.then(() => {
    const timer = setTimeout(() => {
      resources ??= coreResources();
      const t0 = performance.now();
      prepareAhead({ resources, atOnce: false, ...(ahead.maxWaitMs !== undefined ? { maxWaitMs: ahead.maxWaitMs } : {}) }).then(
        (rs) => {
          const made = rs.filter((r) => r.outcome.ok && !r.outcome.ready).map((r) => `${r.item} ${Math.round(r.outcome.ms)} ms`);
          const failed = rs.filter((r) => !r.outcome.ok).map((r) => `${r.item}: ${r.outcome.error ?? 'no reason given'}`);
          console.log(`texforge core: prepared ahead in ${Math.round(performance.now() - t0)} ms${made.length ? ` (made ${made.join(', ')})` : ' (all made already)'}${failed.length ? `; not made: ${failed.join('; ')}` : ''}`);
        },
        (e: unknown) => console.log(`texforge core: preparing ahead failed: ${e instanceof Error ? e.message : String(e)}`),
      );
    }, ahead.delayMs);
    timer.unref?.();
  });
}

/** Saved typesetting as main last said (the user's settings). */
export interface SavedTypesettingSetting {
  enabled: boolean;
  /** All documents' together, bytes. */
  capBytes: number;
}

let saved: SavedTypesettingSetting = { enabled: process.env.TEXFORGE_SAVED_TYPESETTING !== '0', capBytes: SAVED_TYPESETTING_CAP_BYTES };
const live = new Set<Session>();

/** The folder of saved typesetting: in the data folder, never a project's. */
export function savedTypesettingDir(): string {
  return path.join((resources ??= coreResources()).dataDir, 'typeset-cache');
}

/** One document's share of the room: a quarter, 64 MiB at least. */
export const projectCap = (capBytes: number): number => Math.max(64 * 2 ** 20, Math.floor(capBytes / 4));

/** Main's word on saved typesetting: for sessions opened from now on; off stops it in every session at once. */
export function setSavedTypesetting(s: SavedTypesettingSetting): void {
  saved = s;
  for (const x of live) {
    if (x.disposed) live.delete(x);
    else if (!s.enabled) x.stopSaving();
  }
  // a smaller room is made at once
  if (s.enabled) new TypesetCache({ dir: savedTypesettingDir(), capBytes: s.capBytes, projectCapBytes: projectCap(s.capBytes) }).evict();
}

/** Settings → Clear: every saved session goes (a save in progress is dropped first). */
export function clearSavedTypesetting(): void {
  for (const x of live) {
    if (x.disposed) live.delete(x);
    else x.savedCleared();
  }
  new TypesetCache({ dir: savedTypesettingDir() }).clear();
}

/**
 * A session that becomes a TeX session or a graphics session (core's graphics/, docs/21) when
 * `open` names its main file: a MetaPost or PostScript file is drawn, not typeset. Messages before
 * `open` (there are none in practice) wait for it.
 */
class ChosenSession implements SessionHost {
  #inner: SessionHost | null = null;
  readonly #waiting: ClientMessage[] = [];
  readonly #make: (graphics: boolean) => SessionHost;
  constructor(make: (graphics: boolean) => SessionHost) {
    this.#make = make;
  }
  receive(m: ClientMessage): void {
    if (!this.#inner && m.type === 'open') {
      this.#inner = this.#make(graphicsKind(m.main) !== null);
      this.#inner.receive(m);
      for (const w of this.#waiting.splice(0)) this.#inner.receive(w);
    } else if (this.#inner) this.#inner.receive(m);
    else this.#waiting.push(m);
  }
  dispose(): void | Promise<void> {
    return this.#inner?.dispose();
  }
  memory(): SessionMemory {
    return this.#inner?.memory?.() ?? { engine: 0, checkpoints: 0 };
  }
}

// (a TeX document in a subfolder of the project is typeset from its folder: core's PaperSession)
export const sessionFactory: SessionFactory = (context) => new ChosenSession((graphics) => (graphics ? createGraphicsSession(context, { resources: (resources ??= coreResources()) }) : new PaperSession(context, texSession)));

function texSession(context: Parameters<SessionFactory>[0], paper: PaperFolder | null): Session {
  opened = true;
  warming?.cancel();
  warming = null;
  resources ??= coreResources();
  for (const x of live) if (x.disposed) live.delete(x);
  const session = createSession(context, {
    resources,
    ...(paper ? { paper } : {}),
    // the names the document defines, for the editor's completion and hover (core names/)
    definedNames: true,
    ...(saved.enabled ? { saved: { dir: savedTypesettingDir(), capBytes: saved.capBytes, projectCapBytes: projectCap(saved.capBytes) } } : {}),
  });
  live.add(session);
  return session;
};
