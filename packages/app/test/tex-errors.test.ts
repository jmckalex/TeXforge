/**
 * The explanations of TeX's commonest messages (shared/tex-errors.ts) match what the engine
 * says: each entry's sample document is typeset with pdfLaTeX (TeX Live's, when installed) and
 * the entry's pattern must match a message line of that log, and no earlier entry's pattern may
 * claim it first. The emergency-stop sample runs without -halt-on-error, like the others.
 */

import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

import { afterAll, describe, expect, it } from 'vitest';

import { explain, TEX_ERRORS } from '../src/shared/tex-errors.ts';

const run = promisify(execFile);
const TEXBIN = ['/Library/TeX/texbin', '/usr/local/texlive/2025/bin/universal-darwin', '/usr/bin'].find((d) => existsSync(path.join(d, 'pdflatex')));
const scratch = mkdtempSync(path.join(os.tmpdir(), 'tf-errors-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

/** The log's message lines: `! …` errors, LaTeX and package warnings, box warnings. */
function messages(log: string): string[] {
  const lines = log.split('\n');
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]!;
    if (l.startsWith('! ')) out.push(l.slice(2));
    else if (/^(LaTeX|Package \w+) (Warning|Error)|^(Over|Under)full \\[hv]box|^\*\*\* \(job aborted/.test(l)) {
      // a warning may run over several lines
      let m = l;
      while (i + 1 < lines.length && lines[i + 1]!.startsWith('(') === false && lines[i + 1]!.trim() !== '' && /^[A-Za-z(`]/.test(lines[i + 1]!) === false) m += ' ' + lines[++i]!.trim();
      out.push(m.replace(/^LaTeX (Warning|Error): /, '').replace(/^Package \w+ (Warning|Error): /, ''));
    }
  }
  return out;
}

describe('explanations', () => {
  it('are two plain sentences each, with unique ids', () => {
    expect(TEX_ERRORS.length).toBeGreaterThanOrEqual(20);
    expect(new Set(TEX_ERRORS.map((e) => e.id)).size).toBe(TEX_ERRORS.length);
    for (const e of TEX_ERRORS) {
      expect(e.meaning, e.id).toMatch(/\.$/);
      expect(e.tryThis, e.id).toMatch(/\.$/);
    }
    expect(explain('! Undefined control sequence.')?.id).toBe('undefined-control-sequence');
    expect(explain('LaTeX Error: Environment foo undefined.')?.id).toBe('environment-undefined');
    expect(explain('something else entirely')).toBeNull();
  });
});

describe.skipIf(!TEXBIN)('against the engine', () => {
  for (const e of TEX_ERRORS) {
    it(`${e.id}: pdfLaTeX says it`, { timeout: 60_000 }, async () => {
      const dir = path.join(scratch, e.id);
      mkdirSync(dir, { recursive: true });
      writeFileSync(path.join(dir, 'doc.tex'), e.sample);
      await run(path.join(TEXBIN!, 'pdflatex'), ['-interaction=nonstopmode', '-no-shell-escape', 'doc.tex'], { cwd: dir, timeout: 50_000 }).catch(() => undefined);
      const log = readFileSync(path.join(dir, 'doc.log'), 'latin1');
      const said = messages(log);
      const hits = said.filter((m) => e.pattern.test(m));
      expect(hits, `${e.id}: no message of the log matches; the log said:\n${said.join('\n')}`).not.toEqual([]);
      // and the table gives this entry for it (no earlier pattern claims it)
      expect(hits.some((m) => explain(m)?.id === e.id), `${e.id}: ${hits[0]} is explained as ${explain(hits[0]!)?.id}`).toBe(true);
    });
  }
});
