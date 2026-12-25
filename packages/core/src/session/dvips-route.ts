/**
 * The `latex` route's converter as a session has it (docs/08 §9): dvips and Ghostscript, for the
 * preview's pages (`page`) and the export's PDF (`document`). The default is dvips/converter.ts,
 * one per distribution, trees and search paths, shared by the sessions on them (each worker holds
 * about 100 MB) and closed when the last of them closes its handle.
 */
import { DvipsConverter, dvipsUnavailable } from '../dvips/index.ts';
import type { SessionResources } from '../host/resources.ts';
import { resourcesKey } from '../host/resources.ts';
import type { TexTree } from '../host/tree.ts';
import type { PageConverter } from '../conductor/dvi-delivery.ts';

export interface SessionConverter extends PageConverter {
  /** Start the workers now, so that the first page does not wait for them to compile. */
  prepare?(): void;
  /** The session is done with it (for a shared converter, its handle is). */
  close(): Promise<void>;
}

/**
 * Makes the session's converter for its resources and trees, or says (a sentence) why there is
 * none: the session then fails to open on the route, with that sentence.
 */
export type DvipsFactory = (o: { resources: SessionResources; tree: TexTree; prefer: 'auto' | 'builtin' }) => SessionConverter | string;

const shared = new Map<string, { conv: DvipsConverter; users: number }>();

/** The session's handle on the converter shared by every session on the same resources, trees and search paths. */
export const defaultDvips: DvipsFactory = ({ resources, tree, prefer }) => {
  const why = dvipsUnavailable(resources);
  if (why) return why;
  // A worker keeps the environment of the session that started it, and a paper's opened folder is
  // in the search paths (paper-folder.ts `searchEnv`, the same for all of them).
  const key = JSON.stringify([resourcesKey(resources), tree.fingerprints, prefer, tree.env.TEXINPUTS ?? '']);
  let s = shared.get(key);
  if (!s) {
    s = { conv: new DvipsConverter({ resources, tree, prefer }), users: 0 };
    shared.set(key, s);
  }
  s.users++;
  const it = s;
  let closed = false;
  return {
    page: (r) => it.conv.page(r),
    document: (r) => it.conv.document({ ...r, plain: true }),
    prepare: () => it.conv.prepare(),
    close: async () => {
      if (closed) return;
      closed = true;
      if (--it.users > 0) return;
      if (shared.get(key) === it) shared.delete(key);
      await it.conv.close();
    },
  };
};
