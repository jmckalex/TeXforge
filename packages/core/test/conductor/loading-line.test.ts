/**
 * A missing package or class is marked on the line that loads it (conductor.ts `loadingLine`): TeX
 * reports the line it had reached, which after `\usepackage{X}` can be the next one, since it
 * looks ahead for an optional argument (the owner's demo, Windows 11, 2026-12-20: geometry on
 * line 7, the mark on line 8's \usepackage{hyperref}).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { SessionMessage } from '@texforge/protocol';
import { describe, expect, it } from 'vitest';
import { loadingLine } from '../../src/conductor/conductor.ts';
import { ClientView } from '../../src/conductor/oracle/compare.ts';
import { Session } from '../../src/session/session.ts';

const DEMO = '\\documentclass[11pt]{article}\n\\usepackage[T1]{fontenc}\n\\usepackage{amsmath,amssymb}\n\\usepackage[margin=2.5cm]{geometry}\n\\usepackage{hyperref}\n\\begin{document}\nx\n\\end{document}\n';

describe('loadingLine', () => {
  it('the nearest line at or before TeX’s that loads the package; lists, options, spaces', () => {
    expect(loadingLine(DEMO, 'geometry.sty', 5)).toBe(4);
    expect(loadingLine(DEMO, 'geometry.sty', 4)).toBe(4);
    expect(loadingLine(DEMO, 'amssymb.sty', 5)).toBe(3);
    expect(loadingLine('\\usepackage [x] { a , b }\n\\RequirePackage{c}\n', 'b.sty', 2)).toBe(1);
    expect(loadingLine('\\usepackage [x] { a , b }\n\\RequirePackage{c}\n', 'c.sty', 2)).toBe(2);
  });

  it('a class: \\documentclass or \\LoadClass', () => {
    expect(loadingLine(DEMO, 'article.cls', 2)).toBe(1);
    expect(loadingLine('\\LoadClass[a4paper]{report}\n\n', 'report.cls', 2)).toBe(1);
  });

  it('none: another kind of file, a commented-out line, a package loaded only later, another name', () => {
    expect(loadingLine(DEMO, 'geometry.cfg', 5)).toBeNull();
    expect(loadingLine('% \\usepackage{geometry}\n\\usepackage{hyperref}\n', 'geometry.sty', 2)).toBeNull();
    expect(loadingLine('\\usepackage{hyperref}\n\\usepackage{geometry}\n', 'geometry.sty', 1)).toBeNull();
    expect(loadingLine('\\usepackage{geometryx}\n', 'geometry.sty', 1)).toBeNull();
    // \% is not a comment
    expect(loadingLine('50\\% \\usepackage{geometry}\n', 'geometry.sty', 1)).toBe(1);
  });
});

describe('the mark of a missing package in a run', () => {
  it('on the \\usepackage line, not the line TeX had looked ahead to', { timeout: 120_000 }, async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tf-loading-line-'));
    fs.writeFileSync(path.join(dir, 'main.tex'), DEMO.replace('{geometry}', '{tf-no-such-package}'));
    const client = new ClientView();
    let failed: (() => void) | null = null;
    const session = new Session({
      emit: (m: SessionMessage) => {
        client.receive(m);
        if (m.type === 'status' && m.phase === 'failed') failed?.();
      },
      cacheDir: '/tmp',
    });
    try {
      const done = new Promise<void>((r) => (failed = r));
      session.receive({ type: 'open', root: dir, main: 'main.tex', engine: 'pdflatex', settings: { shellEscape: 'off', bibliography: 'none', date: { fixed: 1735732800 } } });
      await done;
      const d = client.diagnostics.find((x) => x.message === "File `tf-no-such-package.sty' not found");
      expect(d).toMatchObject({ file: 'main.tex', line: 4 });
    } finally {
      session.dispose();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
