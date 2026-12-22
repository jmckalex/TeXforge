/**
 * A session's first list of diagnostics goes out even when it is empty: a window still showing an
 * earlier session's errors for the document (opened again after a MiKTeX package was installed,
 * with another engine, after a restart) must be told they are gone (Windows 11, 2026-12-20: the
 * page typeset, and the editor kept "File `geometry.sty' not found").
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { SessionMessage } from '@texforge/protocol';
import { expect, it } from 'vitest';
import { Session } from '../../src/session/session.ts';

it('a clean document: an empty list at the run’s epoch, before it settles', { timeout: 120_000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tf-first-list-'));
  fs.writeFileSync(path.join(dir, 'main.tex'), '\\documentclass{article}\n\\begin{document}\nClean.\n\\end{document}\n');
  const seen: SessionMessage[] = [];
  let settled: (() => void) | null = null;
  const session = new Session({
    emit: (m: SessionMessage) => {
      seen.push(m);
      if (m.type === 'status' && m.phase === 'settled') settled?.();
    },
    cacheDir: '/tmp',
  });
  try {
    const done = new Promise<void>((r) => (settled = r));
    session.receive({ type: 'open', root: dir, main: 'main.tex', engine: 'pdflatex', settings: { shellEscape: 'off', bibliography: 'none', date: { fixed: 1735732800 } } });
    await done;
    const lists = seen.filter((m) => m.type === 'diagnostics');
    expect(lists.length).toBeGreaterThan(0);
    expect(lists.at(-1)).toMatchObject({ from: 0, items: [] });
    const settledAt = seen.findIndex((m) => m.type === 'status' && m.phase === 'settled');
    expect(seen.indexOf(lists[0]!)).toBeLessThan(settledAt);
  } finally {
    session.dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
