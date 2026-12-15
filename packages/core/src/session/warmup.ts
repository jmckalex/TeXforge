/**
 * Warming a long-lived core process (handover/session-beta.md, item 5).
 *
 * The first project opened in a fresh process pays for the engine's code being compiled and tiered
 * up, the core's own code being compiled, and the tree's indexes being read: about 70 ms of the
 * first page with TeX Live (220 ms in a fresh process, 150 ms for every later open). A process
 * that lives longer than one open (the app's core process) can pay that before anyone waits: one
 * session on a two-line document, typeset to its end and dropped.
 *
 * Nothing is kept that a later open does not check again. Every open still finds the trees and
 * computes their fingerprints, the memoised disks are keyed by those fingerprints, and formats by
 * theirs; what the warm-up leaves is compiled code and files read into the operating system's
 * cache. When the format is not built yet, the warm-up builds it, as the first open would have.
 * `cancel` (a real open has arrived) drops the warm-up at once; work already done is kept.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { SessionMessage } from '@texforge/protocol';
import type { SessionResources } from '../host/resources.ts';
import { Session } from './session.ts';

export interface WarmUp {
  /** Settles when the warm-up has finished, failed or been cancelled; never rejects. */
  readonly done: Promise<'finished' | 'failed' | 'cancelled'>;
  cancel(): void;
}

const DOC = '\\documentclass{article}\n\\begin{document}\nWarm.\n\\end{document}\n';

export function warmUp(o: { resources?: SessionResources; engine?: 'pdflatex' | 'pdftex' } = {}): WarmUp {
  let session: Session | null = null;
  let dir: string | null = null;
  let finish!: (r: 'finished' | 'failed' | 'cancelled') => void;
  const done = new Promise<'finished' | 'failed' | 'cancelled'>((r) => (finish = r));
  let over = false;
  const end = (r: 'finished' | 'failed' | 'cancelled') => {
    if (over) return;
    over = true;
    session?.dispose();
    session = null;
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
    finish(r);
  };
  try {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'texforge-warmup-'));
    fs.writeFileSync(path.join(dir, 'main.tex'), o.engine === 'pdftex' ? 'Warm.\n\\bye\n' : DOC);
    session = new Session(
      {
        emit: (m: SessionMessage) => {
          if (m.type === 'status' && (m.phase === 'settled' || m.phase === 'failed')) setImmediate(() => end(m.phase === 'settled' ? 'finished' : 'failed'));
        },
        cacheDir: dir,
      },
      o.resources ? { resources: o.resources } : {},
    );
    session.receive({ type: 'open', root: dir, main: 'main.tex', engine: o.engine ?? 'pdflatex', settings: { shellEscape: 'off', bibliography: 'none', date: { fixed: 0 } } });
  } catch {
    end('failed');
  }
  return { done, cancel: () => end('cancelled') };
}
