/**
 * Add Entry from DOI or arXiv…, main's side (shared/bib-fetch-api.ts): one GET for the ID the
 * window sent, read again here (`parseWorkId`): `https://doi.org/<DOI>` with `Accept:
 * application/x-bibtex` (doi.org sends it on to Crossref or DataCite), or
 * `https://export.arxiv.org/api/query?id_list=<ID>`. The address is the ID and nothing else; the
 * request carries a User-Agent naming only TeXforge and its version, a fixed Accept-Language, no
 * cookies, no cache, no referrer.
 *
 * As the update check does (updates.ts), it goes through a session of its own, in memory, which
 * no page uses (the windows' session keeps refusing the network, main.ts `lockDown`), with its
 * own lock: a GET of the addresses bib-fetch-rules.ts allows, and nothing else. Redirects are
 * followed by hand, each checked (HTTPS, those hosts, at most four); the answer is cut off at
 * 1 MiB, and 20 s without its end is a timeout. The system's proxy settings apply, as for every
 * session.
 *
 * Headless (the tests) nothing goes out: the request is answered by the test seam
 * `texforgeLookupSeam` on main's global object, or else as if there were no connection.
 */

import { ipcMain, net, session, type IpcMainInvokeEvent, type Session } from 'electron';

import { lookupRequest, parseWorkId } from '@texforge/editor/bibfile';

import { BIB_FETCH_INVOKE, type BibFetchReply } from '../shared/bib-fetch-api.ts';
import { LOOKUP_MAX_BYTES, LOOKUP_MAX_REDIRECTS, LOOKUP_MAX_RUNNING, LOOKUP_TIMEOUT_MS, lookupAllowed, lookupReply, type LookupAnswer } from './bib-fetch-rules.ts';
import type { WindowManager, WindowRecord } from './windows.ts';

/** The test seam: what the request would have got back. */
export type LookupSeam = (url: string, headers: Readonly<Record<string, string>>) => LookupAnswer | 'offline' | 'timeout' | Promise<LookupAnswer | 'offline' | 'timeout'>;

interface Hooks {
  texforgeLookupSeam?: LookupSeam;
}

export interface BibFetchContext {
  windows: WindowManager;
  version: string;
  headless: boolean;
}

const PARTITION = 'texforge-lookup';
const MAX_INPUT = 2000;

/** The lookup session with its lock, made once, when first needed. */
function lookupSession(): Session {
  const ses = session.fromPartition(PARTITION, { cache: false });
  ses.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  ses.setPermissionCheckHandler(() => false);
  ses.webRequest.onBeforeRequest({ urls: ['<all_urls>'] }, (details, callback) => callback({ cancel: !(details.method === 'GET' && lookupAllowed(details.url)) }));
  return ses;
}

/** One GET, redirects followed by hand and checked, the answer held to the size limit and the time limit. */
function getText(ses: Session, url: string, headers: Readonly<Record<string, string>>): Promise<LookupAnswer> {
  return new Promise((resolve) => {
    let done = false;
    let redirects = 0;
    const req = net.request({ method: 'GET', url, session: ses, redirect: 'manual', credentials: 'omit', useSessionCookies: false, cache: 'no-store', referrerPolicy: 'no-referrer' });
    for (const [k, v] of Object.entries(headers)) req.setHeader(k, v);
    const finish = (a: LookupAnswer): void => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try {
        req.abort();
      } catch {
        // already finished
      }
      resolve(a);
    };
    const timer = setTimeout(() => finish({ failed: 'timeout' }), LOOKUP_TIMEOUT_MS);
    req.on('redirect', (_status, _method, to) => {
      if (++redirects > LOOKUP_MAX_REDIRECTS || !lookupAllowed(to)) return finish({ failed: 'redirect', to });
      req.followRedirect();
    });
    req.on('error', () => finish({ failed: 'offline' }));
    req.on('response', (res) => {
      const length = Number([res.headers['content-length']].flat()[0] ?? 0);
      if (length > LOOKUP_MAX_BYTES) return finish({ failed: 'too-big' });
      const chunks: Buffer[] = [];
      let size = 0;
      res.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size > LOOKUP_MAX_BYTES) return finish({ failed: 'too-big' });
        chunks.push(chunk);
      });
      res.on('end', () => finish({ status: res.statusCode, body: Buffer.concat(chunks).toString('utf8') }));
      res.on('aborted', () => finish({ failed: 'offline' }));
      res.on('error', () => finish({ failed: 'offline' }));
    });
    req.end();
  });
}

export function registerBibFetch(ctx: BibFetchContext): void {
  const { windows, headless } = ctx;
  const userAgent = `TeXforge/${ctx.version}`;
  let ses: Session | null = null;
  let running = 0;

  const sender = (event: IpcMainInvokeEvent): WindowRecord => {
    const record = windows.fromSender(event.sender, event.senderFrame?.url);
    if (!record) throw new Error('refused: the request did not come from a TeXforge window');
    return record;
  };

  const ask = async (url: string, headers: Record<string, string>): Promise<LookupAnswer> => {
    if (headless) {
      const seam = (globalThis as Hooks).texforgeLookupSeam;
      const a = seam ? await seam(url, headers) : 'offline';
      return a === 'offline' || a === 'timeout' ? { failed: a } : a;
    }
    ses ??= lookupSession();
    // the same Accept-Language for everyone: Chromium would otherwise send the user's languages
    ses.setUserAgent(userAgent, 'en');
    return getText(ses, url, headers);
  };

  ipcMain.handle(BIB_FETCH_INVOKE.fetch, async (event, raw: unknown): Promise<BibFetchReply> => {
    sender(event);
    const id = typeof raw === 'string' && raw.length <= MAX_INPUT ? parseWorkId(raw) : null;
    if (!id) return { ok: false, why: 'not-an-id', message: 'That is not a DOI or an arXiv ID. A DOI starts with 10. (10.1073/pnas.36.1.48); an arXiv ID looks like 2101.01234 or hep-th/9901001.' };
    if (running >= LOOKUP_MAX_RUNNING) return { ok: false, why: 'busy', message: 'TeXforge is already looking up other entries; try again when they are done.' };
    running++;
    try {
      const { url, accept } = lookupRequest(id);
      if (!lookupAllowed(url)) return { ok: false, why: 'unexpected', message: 'TeXforge cannot make that request.' };
      return lookupReply(id, await ask(url, { 'User-Agent': userAgent, Accept: accept }));
    } finally {
      running--;
    }
  });
}
