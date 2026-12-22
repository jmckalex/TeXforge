/**
 * LuaLaTeX's faces made elsewhere (host/prepare.ts): a run of the session's looked for a face's
 * cache and did not find it. luaotfload would build it inside one Lua call, up to a second for a
 * face of TeX Live's and a few for a CJK collection or the emoji font, with no quiescent point,
 * and the core's one thread serves every window's session: every other window would wait. So when
 * other sessions are open the run stops there (EngineHost `faceMiss`), a worker makes the cache,
 * and the run is taken again from the checkpoint before the miss (Conductor #rerunWarm), as after
 * a cache the run built itself. Alone, the session builds it in its own run: nobody else waits,
 * and a worker's start (about half a second) would only add to the wait. A document's run writes
 * only the session's view of the cache tree (luatex-var.ts `luaVarDisk`), so the face is also
 * made in the tree, by the same job in a worker, in the background (`#later`): the next session
 * finds it there.
 *
 * Each face is tried elsewhere once per session; one that failed there, or whose font file the
 * run did not name (an instance of a variable font, a font in the project), is built by the run,
 * for the session only.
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

  /**
   * The request to make `face` elsewhere, or null when the run builds it (EngineHostOptions.faceMiss).
   * When the run builds a face the tree can have, it is also made there in the background.
   */
  wants(face: string, file: string | null): FaceRequest | null {
    if (this.#tried.has(face)) return null;
    const r = faceRequest(face, file);
    if (!r || !r.file.startsWith('/t/')) return null;
    if (this.#elsewhere()) return r;
    this.#later(r);
    return null;
  }

  #pending: FaceRequest[] = [];
  #flush: ReturnType<typeof setTimeout> | null = null;

  /** Make `r` in the tree, with the others the run misses within a second, in one job. */
  #later(r: FaceRequest): void {
    this.#tried.add(r.face);
    this.#pending.push(r);
    if (this.#flush) return;
    this.#flush = setTimeout(() => {
      const rs = this.#pending;
      this.#pending = [];
      this.#flush = null;
      const t0 = performance.now();
      const p = this.#make(rs);
      const record = (made: readonly string[]) => {
        for (const x of rs) this.made.push({ face: x.face, ok: made.includes(x.face), ms: performance.now() - t0 });
      };
      if (!p) return record([]);
      void p.then(record, () => record([]));
    }, 1000);
    this.#flush.unref?.();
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
