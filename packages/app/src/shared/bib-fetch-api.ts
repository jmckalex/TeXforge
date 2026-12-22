/**
 * Insert → References → Add Entry from DOI or arXiv… (docs/09 §7, "Bibliography files"): main's
 * part, `window.texforge.bibFetch`. The window sends what the user typed; main reads the DOI or
 * arXiv ID from it itself (`@texforge/editor/bibfile` `parseWorkId`), asks doi.org or arXiv for
 * that ID alone, and gives back the entry read from the answer, or why there is none, in plain
 * words. Handled in main/bib-fetch.ts.
 */

import type { FetchedEntry, WorkId } from '@texforge/editor/bibfile';

export const BIB_FETCH_INVOKE = {
  fetch: 'bib-fetch:fetch',
} as const;

/** Why there is no entry: not an ID, no such record, no connection, no answer in time, an answer TeXforge cannot use, too many asks at once. */
export type BibFetchFailure = 'not-an-id' | 'not-found' | 'offline' | 'timeout' | 'unexpected' | 'busy';

export type BibFetchReply =
  | { ok: true; id: WorkId; host: 'doi.org' | 'arxiv.org'; entry: FetchedEntry }
  | { ok: false; why: BibFetchFailure; message: string };

export interface BibFetchApi {
  /** Look up the DOI or arXiv ID in `input` (at most 2000 characters). */
  fetch(input: string): Promise<BibFetchReply>;
}
