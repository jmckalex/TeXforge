/**
 * LuaLaTeX's faces made elsewhere (host/prepare.ts): a run of the session's looked for a face's
 * cache and did not find it. luaotfload would build it inside one Lua call, up to a second for a
 * face of TeX Live's and a few for a CJK collection or the emoji font, with no quiescent point,
 * and the core's one thread serves every window's session: every other window would wait. So when
 * other sessions are open the run stops there (EngineHost `faceMiss`), a worker makes the cache,
 * and the run is taken again from the checkpoint before the miss (Conductor #rerunWarm), as after
 * a cache the run built itself. Alone, the session builds it in its own run, as before: nobody
 * else waits, and a worker's start (about half a second) would only add to the wait.
 *
 * Each face is tried elsewhere once per session; one that failed there, or whose font file the
 * run did not name (an instance of a variable font), is built by the run.
 */
import type { FaceRequest } from '../host/luatex-var.ts';
import { faceRequest } from '../host/luatex-var.ts';

export class FaceWork {
  readonly #make: (faces: FaceRequest[]) => Promise<string[]> | null;
  readonly #elsewhere: () => boolean;
  readonly #tried = new Set<string>();
  /** Faces made elsewhere and how long each took (tests, the handover). */
  readonly made: Array<{ face: string; ok: boolean; ms: number }> = [];

  /**
   * `make` makes faces in a worker (null: no worker); `elsewhere` says whether a face is to be
   * made there now (other sessions are open).
   */
  constructor(make: (faces: FaceRequest[]) => Promise<string[]> | null, elsewhere: () => boolean) {
    this.#make = make;
    this.#elsewhere = elsewhere;
  }

  /** The request to make `face` elsewhere, or null when the run builds it (EngineHostOptions.faceMiss). */
  wants(face: string, file: string | null): FaceRequest | null {
    if (this.#tried.has(face) || !this.#elsewhere()) return null;
    return faceRequest(face, file);
  }

  /** Make it; true when its cache is there now. Never rejects. */
  async make(r: FaceRequest): Promise<boolean> {
    this.#tried.add(r.face);
    const t0 = performance.now();
    let ok = false;
    try {
      const p = this.#make([r]);
      ok = p !== null && (await p).includes(r.face);
    } catch {
      ok = false;
    }
    this.made.push({ face: r.face, ok, ms: performance.now() - t0 });
    return ok;
  }
}
