/**
 * Download and Open's download (the rules are in update-download.ts, the checks by other programs
 * in update-verify.ts; main/updates.ts runs them): one GET through the update session (whose lock
 * lets only this download's addresses through while it runs), following GitHub's redirect only to
 * its asset hosts, the length held to the size GitHub gave and the SHA-256 computed as the bytes
 * come.
 */

import { createHash } from 'node:crypto';
import type { FileHandle } from 'node:fs/promises';
import type { Readable } from 'node:stream';

import { net, type Session } from 'electron';

import { MAX_REDIRECTS, redirectAllowed, type DownloadRoute } from './update-download.ts';

// ---------------------------------------------------------------- the download

export type DownloadResult = { ok: true } | { ok: false; why: 'network' | 'status' | 'redirect' | 'stalled' | 'disk' | 'size' | 'digest' | 'cancelled' };

export interface DownloadOptions {
  session: Session;
  route: DownloadRoute;
  size: number;
  sha256: string;
  /** The `.part`, open; closed by the time the promise settles. */
  handle: FileHandle;
  userAgent: string;
  onProgress(received: number): void;
  signal: AbortSignal;
  /** Nothing for this long is a stalled download. */
  idleMs?: number;
}

const IDLE_MS = 60_000;

/** Download `route.start` into `handle`; settles once the file is closed. */
export function downloadTo(o: DownloadOptions): Promise<DownloadResult> {
  return new Promise((resolve) => {
    let outcome: DownloadResult | null = null;
    let streaming: Promise<void> | null = null;
    let idle: ReturnType<typeof setTimeout> | null = null;
    let redirects = 0;
    const req = net.request({
      method: 'GET',
      url: o.route.start,
      session: o.session,
      redirect: 'manual',
      credentials: 'omit',
      useSessionCookies: false,
      cache: 'no-store',
      referrerPolicy: 'no-referrer',
    });
    req.setHeader('User-Agent', o.userAgent);
    req.setHeader('Accept', 'application/octet-stream');

    // Electron types its IncomingMessage as an event emitter; at run time it is a Readable (its
    // documentation: "implements the Readable Stream interface"), iterated and destroyed as one.
    let response: Readable | null = null;
    const settle = async (): Promise<void> => {
      if (idle) clearTimeout(idle);
      o.signal.removeEventListener('abort', onAbort);
      await (streaming ?? Promise.resolve()).catch(() => undefined);
      await o.handle.close().catch(() => undefined);
      resolve(outcome ?? { ok: false, why: 'network' });
    };
    const stop = (r: DownloadResult): void => {
      if (outcome) return;
      outcome = r;
      try {
        req.abort();
      } catch {
        // already finished
      }
      response?.destroy();
      void settle();
    };
    const awake = (): void => {
      if (idle) clearTimeout(idle);
      idle = setTimeout(() => stop({ ok: false, why: 'stalled' }), o.idleMs ?? IDLE_MS);
    };
    const onAbort = (): void => stop({ ok: false, why: 'cancelled' });
    if (o.signal.aborted) return stop({ ok: false, why: 'cancelled' });
    o.signal.addEventListener('abort', onAbort);

    req.on('redirect', (_status, _method, url) => {
      awake();
      if (++redirects > MAX_REDIRECTS || !redirectAllowed(url, o.route.origins)) return stop({ ok: false, why: 'redirect' });
      req.followRedirect();
    });
    req.on('error', () => stop({ ok: false, why: 'network' }));
    req.on('response', (message) => {
      const res = message as unknown as Readable & { statusCode: number; headers: Record<string, string | string[]> };
      response = res;
      awake();
      if (res.statusCode !== 200) return stop({ ok: false, why: 'status' });
      const length = res.headers['content-length'];
      const declared = Array.isArray(length) ? length[0] : length;
      if (declared !== undefined && Number(declared) !== o.size) return stop({ ok: false, why: 'size' });
      res.on('aborted', () => stop({ ok: false, why: 'network' }));
      res.on('error', () => stop({ ok: false, why: 'network' }));
      const hash = createHash('sha256');
      // progress at most every 200 ms, and the last count told even when the bytes pause
      let received = 0;
      let lastTold = 0;
      let trailing: ReturnType<typeof setTimeout> | null = null;
      const tellProgress = (): void => {
        if (trailing) clearTimeout(trailing);
        trailing = null;
        lastTold = Date.now();
        if (!outcome) o.onProgress(received);
      };
      streaming = (async () => {
        for await (const chunk of res as AsyncIterable<Buffer>) {
          if (outcome) return;
          awake();
          received += chunk.length;
          if (received > o.size) return stop({ ok: false, why: 'size' });
          hash.update(chunk);
          try {
            await o.handle.write(chunk);
          } catch {
            return stop({ ok: false, why: 'disk' });
          }
          const wait = 200 - (Date.now() - lastTold);
          if (wait <= 0) tellProgress();
          else trailing ??= setTimeout(tellProgress, wait);
        }
        if (outcome) return;
        tellProgress();
        if (received !== o.size) return stop({ ok: false, why: 'size' });
        try {
          await o.handle.sync();
        } catch {
          return stop({ ok: false, why: 'disk' });
        }
        if (hash.digest('hex') !== o.sha256) return stop({ ok: false, why: 'digest' });
        outcome = { ok: true };
        void settle();
      })()
        .catch(() => stop({ ok: false, why: 'network' }))
        .finally(() => {
          if (trailing) clearTimeout(trailing);
        });
    });
    awake();
    req.end();
  });
}
