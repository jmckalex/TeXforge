/**
 * The VS Code Marketplace, for colour themes: a search of the gallery, and the download of one
 * extension's package (.vsix). marketplace-rules.ts says where a request may go.
 *
 * What is sent: for a search, a POST to the gallery's ExtensionQuery address with the words typed;
 * for a download, that POST with the extension's ID, then a GET of the package's address from the
 * answer. Each request carries a User-Agent naming only TeXforge and its version, a fixed
 * Accept-Language, no cookies, no cache, no referrer.
 *
 * As the DOI lookup does (bib-fetch.ts), they go through a session of their own, in memory, which
 * no page uses (the windows' session keeps refusing the network, main.ts `lockDown`), with its own
 * lock, and without a spelling checker, whose dictionaries Chromium would fetch from Google.
 * Redirects are followed by hand, each checked and asked for with a GET, at most four. An answer is
 * cut off at its size limit, and 20 s without its end is a timeout. The system's proxy settings
 * apply, as for every session.
 *
 * Headless (the tests) nothing goes out: the request is answered by the test seam
 * `texforgeMarketplaceSeam` on main's global object, or else as if there were no connection.
 *
 * The gallery query (its criteria, flags and the fields read) is adapted from Hermes Agent's desktop
 * app, under the MIT License: Copyright (c) 2025 Nous Research. Permission is hereby granted, free
 * of charge, to any person obtaining a copy of this software and associated documentation files (the
 * "Software"), to deal in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software,
 * and to permit persons to whom the Software is furnished to do so, subject to the following
 * conditions: The above copyright notice and this permission notice shall be included in all copies
 * or substantial portions of the Software. THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF
 * ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT
 * HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT,
 * TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER
 * DEALINGS IN THE SOFTWARE.
 */

import { net, session, type Session } from 'electron';

import { NO_DICTIONARY_BASE } from '../assist/spelling.ts';
import {
  extensionIdValid,
  MARKETPLACE_DOWNLOAD_MAX_BYTES,
  MARKETPLACE_MAX_REDIRECTS,
  MARKETPLACE_MAX_RESULTS,
  MARKETPLACE_QUERY_URL,
  MARKETPLACE_SEARCH_MAX_BYTES,
  MARKETPLACE_TIMEOUT_MS,
  marketplaceAllowed,
  marketplaceRedirectAllowed,
} from './marketplace-rules.ts';

export interface MarketplaceTheme {
  extensionId: string;
  name: string;
  publisher: string;
  description: string;
  installs: number;
  version: string;
}

export interface Marketplace {
  search(query: string): Promise<MarketplaceTheme[]>;
  download(extensionId: string): Promise<{ version: string; vsix: Buffer }>;
}

/** The test seam: what a request would have got back (`body` is null for a GET). */
type SeamAnswer = { status: number; body?: string | Buffer; headers?: Record<string, string> } | 'offline' | 'timeout';
interface Hooks {
  texforgeMarketplaceSeam?: (url: string, headers: Readonly<Record<string, string>>, body: string | null) => SeamAnswer | Promise<SeamAnswer>;
}

const PARTITION = 'texforge-marketplace';
const MAX_WORDS = 200;

// The gallery's numbers: filter types, sort orders and flags.
const TAG = 1;
const CATEGORY = 5;
const NAME = 7;
const TARGET = 8;
const SEARCH_TEXT = 10;
const EXCLUDE_WITH_FLAGS = 12;
const BY_RELEVANCE = 0;
const BY_INSTALLS = 4;
const INCLUDE_FILES = 0x2;
const INCLUDE_CATEGORY_AND_TAGS = 0x4;
const INCLUDE_STATISTICS = 0x100;
const INCLUDE_LATEST_VERSION_ONLY = 0x200;
const UNPUBLISHED = '4096';
const VSIX_ASSET = 'Microsoft.VisualStudio.Services.VSIXPackage';

/** One request, no redirect followed. */
interface Hop {
  url: string;
  method: 'GET' | 'POST';
  headers: Record<string, string>;
  body: string | null;
  maxBytes: number;
  signal: AbortSignal;
}

interface Reply {
  status: number;
  location: string | null;
  body: Buffer;
}

// Every failure is a sentence for the user.
const offline = (): Error => new Error('TeXforge could not reach the VS Code Marketplace; check that this computer is connected to the internet, then try again.');
const timedOut = (): Error => new Error(`The VS Code Marketplace did not answer within ${MARKETPLACE_TIMEOUT_MS / 1000} seconds; try again in a moment.`);
const tooBig = (max: number): Error => new Error(`The VS Code Marketplace sent more than the ${max / (1024 * 1024)} MB TeXforge accepts.`);
const odd = (): Error => new Error('TeXforge did not understand the answer of the VS Code Marketplace.');

function refused(url: string): Error {
  let host = 'another address';
  try {
    host = new URL(url).host || host;
  } catch {
    // not an address at all
  }
  return new Error(`The VS Code Marketplace sent TeXforge to an address it does not contact (${host}).`);
}

// ---------------------------------------------------------------- the two ways a request is made

/** The session with its lock, and no spelling checker: nothing is typed in it, and it asks for no dictionary. */
function marketplaceSession(userAgent: string, platform: NodeJS.Platform): Session {
  const ses = session.fromPartition(PARTITION, { cache: false });
  // as main/assist/spelling.ts: macOS checks spelling itself, the others download dictionaries
  if (platform !== 'darwin') ses.setSpellCheckerDictionaryDownloadURL(NO_DICTIONARY_BASE);
  ses.setSpellCheckerEnabled(false);
  ses.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  ses.setPermissionCheckHandler(() => false);
  ses.webRequest.onBeforeRequest({ urls: ['<all_urls>'] }, (details, callback) => callback({ cancel: !marketplaceAllowed(details.url, details.method) }));
  // the same Accept-Language for everyone: Chromium would otherwise send the user's languages
  ses.setUserAgent(userAgent, 'en');
  return ses;
}

function sessionRequest(ses: Session, hop: Hop): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const req = net.request({ method: hop.method, url: hop.url, session: ses, redirect: 'manual', credentials: 'omit', useSessionCookies: false, cache: 'no-store', referrerPolicy: 'no-referrer' });
    for (const [k, v] of Object.entries(hop.headers)) req.setHeader(k, v);
    let done = false;
    const finish = (outcome: Reply | Error): void => {
      if (done) return;
      done = true;
      hop.signal.removeEventListener('abort', late);
      try {
        req.abort();
      } catch {
        // already finished
      }
      if (outcome instanceof Error) reject(outcome);
      else resolve(outcome);
    };
    const late = (): void => finish(timedOut());
    hop.signal.addEventListener('abort', late);
    // not followed here: the caller checks the address and asks again
    req.on('redirect', (status, _method, to) => finish({ status, location: to, body: Buffer.alloc(0) }));
    req.on('error', () => finish(offline()));
    req.on('response', (res) => {
      if (Number([res.headers['content-length']].flat()[0] ?? 0) > hop.maxBytes) return finish(tooBig(hop.maxBytes));
      const chunks: Buffer[] = [];
      let size = 0;
      res.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size > hop.maxBytes) return finish(tooBig(hop.maxBytes));
        chunks.push(chunk);
      });
      res.on('end', () => finish({ status: res.statusCode, location: [res.headers['location']].flat()[0] ?? null, body: Buffer.concat(chunks) }));
      res.on('aborted', () => finish(offline()));
      res.on('error', () => finish(offline()));
    });
    if (hop.body !== null) req.write(hop.body);
    req.end();
  });
}

/** Headless: the test seam answers, and nothing goes out. */
async function seamRequest(hop: Hop): Promise<Reply> {
  const seam = (globalThis as Hooks).texforgeMarketplaceSeam;
  const answer = seam ? await seam(hop.url, hop.headers, hop.body) : 'offline';
  if (answer === 'offline') throw offline();
  if (answer === 'timeout') throw timedOut();
  const body = typeof answer.body === 'string' ? Buffer.from(answer.body) : (answer.body ?? Buffer.alloc(0));
  if (body.length > hop.maxBytes) throw tooBig(hop.maxBytes);
  return { status: answer.status, location: answer.headers?.['location'] ?? null, body };
}

/** The answer's bytes: redirects followed by hand and checked, the whole held to the time limit. */
async function fetchBytes(send: (hop: Hop) => Promise<Reply>, first: Omit<Hop, 'signal'>): Promise<Buffer> {
  const clock = new AbortController();
  const timer = setTimeout(() => clock.abort(), MARKETPLACE_TIMEOUT_MS);
  try {
    let hop: Hop = { ...first, signal: clock.signal };
    for (let redirects = 0; ; redirects++) {
      if (!marketplaceAllowed(hop.url, hop.method)) throw refused(hop.url);
      const reply = await send(hop);
      if (reply.status >= 300 && reply.status < 400 && reply.location !== null) {
        if (redirects === MARKETPLACE_MAX_REDIRECTS) throw new Error('The VS Code Marketplace redirected TeXforge too many times.');
        const to = URL.canParse(reply.location, hop.url) ? new URL(reply.location, hop.url).href : reply.location;
        if (!marketplaceRedirectAllowed(to)) throw refused(to);
        hop = { ...hop, url: to, method: 'GET', body: null, headers: { 'User-Agent': first.headers['User-Agent']! } };
        continue;
      }
      if (reply.status === 429 || reply.status === 503) throw new Error(`The VS Code Marketplace is busy (it answered ${reply.status}); try again in a minute.`);
      if (reply.status !== 200) throw new Error(`The VS Code Marketplace answered with an error (${reply.status}).`);
      return reply.body;
    }
  } finally {
    clearTimeout(timer);
  }
}

// ---------------------------------------------------------------- the gallery

// What the gallery sends is read as untrusted: each value is taken only as what it should be.
const record = (v: unknown): Record<string, unknown> => (typeof v === 'object' && v !== null ? (v as Record<string, unknown>) : {});
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
/** A text, at most `max` characters of it. */
const text = (v: unknown, max = 1000): string => (typeof v === 'string' ? v.slice(0, max) : '');
/** The ID the gallery gives an extension; longer than any valid one when a part is too long. */
const idOf = (extension: unknown): string => `${text(record(record(extension)['publisher'])['publisherName'], 200)}.${text(record(extension)['extensionName'], 200)}`;

/** The Themes category also holds icon themes: kept is what has colour themes, or does not say. */
function mayHaveColours(extension: unknown): boolean {
  const tags = list(record(extension)['tags']).map((t) => text(t).toLowerCase());
  return tags.includes('color-theme') || !(tags.includes('icon-theme') || tags.includes('product-icon-theme'));
}

function found(extension: unknown): MarketplaceTheme | null {
  const e = record(extension);
  const publisher = record(e['publisher']);
  const extensionId = idOf(extension);
  if (!extensionIdValid(extensionId)) return null;
  const installs = list(e['statistics']).map(record).find((s) => s['statisticName'] === 'install');
  return {
    extensionId,
    name: text(e['displayName'], 100) || text(e['extensionName'], 100),
    publisher: text(publisher['displayName'], 100) || text(publisher['publisherName'], 100),
    description: text(e['shortDescription'], 300),
    installs: Math.round(Number(installs?.['value']) || 0),
    version: text(record(list(e['versions'])[0])['version'], 64),
  };
}

export function createMarketplace(o: { version: string; headless: boolean; platform?: NodeJS.Platform }): Marketplace {
  const userAgent = `TeXforge/${o.version}`;
  let ses: Session | null = null;
  const send = o.headless ? seamRequest : (hop: Hop): Promise<Reply> => sessionRequest((ses ??= marketplaceSession(userAgent, o.platform ?? process.platform)), hop);

  /** One ExtensionQuery: the extensions it gives. */
  const query = async (criteria: Array<{ filterType: number; value: string }>, pageSize: number, sortBy: number, flags: number): Promise<unknown[]> => {
    const bytes = await fetchBytes(send, {
      url: MARKETPLACE_QUERY_URL,
      method: 'POST',
      headers: { 'User-Agent': userAgent, Accept: 'application/json;api-version=3.0-preview.1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ filters: [{ criteria, pageNumber: 1, pageSize, sortBy, sortOrder: 0 }], flags }),
      maxBytes: MARKETPLACE_SEARCH_MAX_BYTES,
    });
    let answer: unknown;
    try {
      answer = JSON.parse(bytes.toString('utf8'));
    } catch {
      throw odd();
    }
    const extensions = record(list(record(answer)['results'])[0])['extensions'];
    if (!Array.isArray(extensions)) throw odd();
    return extensions;
  };

  return {
    async search(typed) {
      const words = typed.trim().slice(0, MAX_WORDS);
      const criteria = [
        { filterType: TARGET, value: 'Microsoft.VisualStudio.Code' },
        { filterType: CATEGORY, value: 'Themes' },
        { filterType: TAG, value: 'color-theme' },
        { filterType: EXCLUDE_WITH_FLAGS, value: UNPUBLISHED },
        ...(words ? [{ filterType: SEARCH_TEXT, value: words }] : []),
      ];
      const flags = INCLUDE_CATEGORY_AND_TAGS | INCLUDE_STATISTICS | INCLUDE_LATEST_VERSION_ONLY;
      const extensions = await query(criteria, MARKETPLACE_MAX_RESULTS, words ? BY_RELEVANCE : BY_INSTALLS, flags);
      const themes = extensions.filter(mayHaveColours).map(found).filter((t) => t !== null);
      if (!words) themes.sort((a, b) => b.installs - a.installs);
      return themes.slice(0, MARKETPLACE_MAX_RESULTS);
    },

    async download(extensionId) {
      if (!extensionIdValid(extensionId)) throw new Error(`“${extensionId.slice(0, 80)}” is not an extension ID of the form publisher.extension.`);
      const [extension] = await query([{ filterType: NAME, value: extensionId }], 1, BY_RELEVANCE, INCLUDE_FILES | INCLUDE_LATEST_VERSION_ONLY);
      if (extension === undefined) throw new Error(`The VS Code Marketplace has no extension called ${extensionId}.`);
      const answered = idOf(extension);
      if (answered.toLowerCase() !== extensionId.toLowerCase()) {
        throw new Error(`The VS Code Marketplace answered with another extension (${answered.slice(0, 80)}) than ${extensionId}, so TeXforge installed nothing.`);
      }
      // an extension built per platform has one entry for each; a theme's is the same everywhere
      const versions = list(record(extension)['versions']).map(record);
      const latest = versions.find((v) => !v['targetPlatform']) ?? versions[0];
      const asset = list(latest?.['files']).map(record).find((f) => f['assetType'] === VSIX_ASSET);
      const url = text(asset?.['source'], 4000);
      const version = text(latest?.['version'], 64);
      if (!url || !version) throw new Error(`The VS Code Marketplace offers no package for ${extensionId}.`);
      const headers = { 'User-Agent': userAgent, Accept: 'application/octet-stream' };
      const vsix = await fetchBytes(send, { url, method: 'GET', headers, body: null, maxBytes: MARKETPLACE_DOWNLOAD_MAX_BYTES });
      return { version, vsix };
    },
  };
}
