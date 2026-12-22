/**
 * Add Entry from DOI or arXiv…, the rules of main's request without Electron (main/bib-fetch.ts
 * makes it): the addresses it may reach, the limits, and what an answer means for the window, in
 * plain words. Pure.
 */

import { entryFromArxiv, entryFromBibtex, lookupRequest, workIdText, type WorkId } from '@texforge/editor/bibfile';

import type { BibFetchReply } from '../shared/bib-fetch-api.ts';

/**
 * Where a lookup may go: doi.org and the registries it sends a BibTeX request on to (Crossref,
 * DataCite), and arXiv's interface. HTTPS only, default port.
 */
export const LOOKUP_ORIGINS: readonly string[] = [
  'https://doi.org',
  'https://dx.doi.org',
  'https://api.crossref.org',
  'https://data.crossref.org',
  'https://api.datacite.org',
  'https://data.datacite.org',
  'https://export.arxiv.org',
];
export const LOOKUP_MAX_REDIRECTS = 4;
/** An answer longer than this is not one record (theirs are a few kilobytes). */
export const LOOKUP_MAX_BYTES = 1024 * 1024;
export const LOOKUP_TIMEOUT_MS = 20_000;
/** Lookups at once, all windows together. */
export const LOOKUP_MAX_RUNNING = 3;

/** Whether a lookup may reach `url`: HTTPS, one of `LOOKUP_ORIGINS`, no user or password. */
export function lookupAllowed(url: string): boolean {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  return u.protocol === 'https:' && u.username === '' && u.password === '' && LOOKUP_ORIGINS.includes(u.origin);
}

/** What came back: an answer, or no answer and why. `redirect` names where the service tried to send the request. */
export type LookupAnswer = { status: number; body: string } | { failed: 'offline' | 'timeout' | 'too-big' } | { failed: 'redirect'; to: string };

const hostOf = (url: string): string => {
  try {
    return new URL(url).host;
  } catch {
    return 'another address';
  }
};

/** The window's reply for an ID and what its request got back. */
export function lookupReply(id: WorkId, answer: LookupAnswer): BibFetchReply {
  const { host } = lookupRequest(id);
  const name = host === 'doi.org' ? 'doi.org' : 'arXiv';
  const shown = workIdText(id);
  const fail = (why: Extract<BibFetchReply, { ok: false }>['why'], message: string): BibFetchReply => ({ ok: false, why, message });
  if ('failed' in answer) {
    switch (answer.failed) {
      case 'offline':
        return fail('offline', `TeXforge could not reach ${host}. Check that this computer is connected to the internet, then try again.`);
      case 'timeout':
        return fail('timeout', `${name} did not answer within ${LOOKUP_TIMEOUT_MS / 1000} seconds. Try again in a moment.`);
      case 'too-big':
        return fail('unexpected', `${name} sent far more than one record for ${shown}; TeXforge did not read it.`);
      case 'redirect':
        return fail('unexpected', `doi.org knows ${shown}, but its registry offers no BibTeX record for it (it sent TeXforge on to ${hostOf(answer.to)}, which TeXforge does not ask).`);
    }
  }
  const { status, body } = answer;
  if (status === 404 || status === 410) return fail('not-found', id.kind === 'doi' ? `doi.org has no DOI ${shown}. Check it for a typing mistake.` : `arXiv has no paper ${shown}.`);
  if (status === 406 || status === 415) return fail('unexpected', `doi.org knows ${shown}, but its registry offers no BibTeX record for it.`);
  if (status === 429 || status === 503) return fail('unexpected', `${name} is busy (it answered ${status}). Try again in a minute.`);
  if (status !== 200) return fail('unexpected', `${name} answered with an error (${status}) for ${shown}.`);
  if (id.kind === 'doi') {
    const entry = entryFromBibtex(body);
    return entry ? { ok: true, id, host, entry } : fail('unexpected', `doi.org’s answer for ${shown} is not a BibTeX entry.`);
  }
  const r = entryFromArxiv(body);
  if (r === 'none') return fail('not-found', `arXiv has no paper ${shown}.`);
  return r ? { ok: true, id, host, entry: r.found } : fail('unexpected', `arXiv’s answer for ${shown} is not one TeXforge understands.`);
}
