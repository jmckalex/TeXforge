/**
 * Help → Report a Problem… (shared/report.ts): what a report says, what it leaves out, and the
 * link to a new issue. No network: the link is only made and taken apart.
 */

import { describe, expect, test } from 'vitest';

import type { Diagnostic, Status } from '@texforge/protocol';
import {
  checkSessionFacts,
  ISSUE_URL,
  ISSUE_URL_MAX,
  issueLink,
  REPORT_ERRORS_MAX,
  reportDetails,
  reportText,
  scrubber,
  sessionFactsOf,
  type ReportFacts,
} from '../src/shared/report.ts';

const HOME = '/Users/someone';
const ROOT = `${HOME}/Papers/moonbase-grant`;
const FILES = ['moonbase.tex', 'chapters/orbits.tex', 'refs.bib', 'figures/crater-map.pdf', 'a.tex'];

function facts(over: Partial<ReportFacts> = {}): ReportFacts {
  return {
    version: '0.5.1',
    commit: null,
    electron: '39.0.0',
    system: 'macOS 15.6.1',
    arch: 'arm64',
    tex: { kind: 'texlive', year: 2025, root: '/usr/local/texlive/2025', foundBy: 'search' },
    core: { state: 'up', restarts: 0 },
    project: {
      root: ROOT,
      name: 'moonbase-grant',
      files: FILES,
      document: 'moonbase.tex',
      engine: 'pdflatex',
      engineSource: 'default',
      shellEscape: 'restricted',
      programs: false,
      outside: 'any',
    },
    session: {
      document: 'moonbase.tex',
      engine: 'lualatex',
      engineSource: 'magic',
      phase: 'failed',
      failure: `could not read ${ROOT}/chapters/orbits.tex`,
      errors: ['LaTeX Error: File `chapters/orbits.tex\' not found.', 'Undefined control sequence.', 'Undefined control sequence.', 'No file orbits.aux.'],
      warnings: 2,
    },
    home: HOME,
    ...over,
  };
}

describe('scrubbing', () => {
  test('the home folder is written ~, and only at a folder boundary', () => {
    const s = scrubber({ home: HOME, project: null, names: true });
    expect(s(`${HOME}/Library/TinyTeX and ${HOME}`)).toBe('~/Library/TinyTeX and ~');
    expect(s('/Users/someoneelse/x.tex')).toBe('/Users/someoneelse/x.tex');
  });

  test('without names: the project folder, its name and its files are replaced, one number per file', () => {
    const s = scrubber({ home: HOME, project: { root: ROOT, name: 'moonbase-grant', files: FILES }, names: false });
    expect(s(`${ROOT}/chapters/orbits.tex`)).toBe('<project>/<file 2>');
    expect(s('~/Papers/moonbase-grant/refs.bib')).toBe('<project>/<file 3>');
    expect(s('File `chapters/orbits.tex\' not found; orbits.tex; No file orbits.aux.')).toBe("File `<file 2>' not found; <file 2>; No file <file 2>.aux.");
    expect(s('(./figures/crater-map.pdf) crater-map')).toBe('(./<file 4>) <file 4>');
    expect(s('the moonbase-grant folder')).toBe('the <project> folder');
    // a stem shorter than three characters is left (it would take words away), the whole name not
    expect(s('a.tex has a problem')).toBe('<file 5> has a problem');
    // part of a longer name is not a name
    expect(s('orbitsx.tex and moonbases.tex')).toBe('orbitsx.tex and moonbases.tex');
  });

  test('without names: other paths in a user’s folders are hidden; TeX’s own are kept', () => {
    const s = scrubber({ home: HOME, project: { root: ROOT, name: 'moonbase-grant', files: FILES }, names: false });
    expect(s(`File \`${HOME}/Documents/private/all.bib' not found`)).toBe("File `~/…' not found");
    expect(s('/Volumes/Backup/thesis/x.sty')).toBe('/…');
    expect(s('/usr/local/texlive/2025/texmf-dist/tex/latex/base/article.cls')).toBe('/usr/local/texlive/2025/texmf-dist/tex/latex/base/article.cls');
  });

  test('with names: only the home folder changes', () => {
    const s = scrubber({ home: HOME, project: { root: ROOT, name: 'moonbase-grant', files: FILES }, names: true });
    expect(s(`${ROOT}/chapters/orbits.tex`)).toBe('~/Papers/moonbase-grant/chapters/orbits.tex');
  });
});

describe('the details', () => {
  test('say the version, system, TeX, engine and its source, shell escape and the errors', () => {
    const d = reportDetails(facts(), { names: false });
    expect(d).toContain('- TeXforge: 0.5.1, Electron 39.0.0');
    expect(d).toContain('- System: macOS 15.6.1, arm64');
    expect(d).toContain('- TeX: TeX Live 2025, /usr/local/texlive/2025, found in the usual places');
    // the window's own engine, not main's
    expect(d).toContain('- Engine: LuaLaTeX, from a % !TeX program line');
    expect(d).toContain('- Shell escape: restricted; programs not allowed for this project');
    expect(d).toContain('- Last status: failed: could not read <project>/<file 2>');
    expect(d).toContain('- Shown now: 4 errors, 2 warnings');
    expect(d).toContain('- Undefined control sequence. (×2)');
    expect(d).toContain("- LaTeX Error: File `<file 2>' not found.");
  });

  test('without names, no name of the project or its files, and no home folder', () => {
    const d = reportDetails(facts(), { names: false });
    for (const word of ['moonbase', 'orbits', 'Papers', 'someone', 'crater']) expect(d).not.toContain(word);
    expect(d).not.toContain('Document:');
    expect(d).not.toContain('Project:');
  });

  test('with names, the project folder and the document', () => {
    const d = reportDetails(facts(), { names: true });
    expect(d).toContain('- Project: ~/Papers/moonbase-grant');
    expect(d).toContain('- Document: moonbase.tex');
    expect(d).toContain("File `chapters/orbits.tex' not found.");
    expect(d).not.toContain(HOME);
  });

  test('without a project, and with a window that did not answer', () => {
    expect(reportDetails(facts({ project: null, session: null }), { names: false })).toMatch(/- Project: none open$/);
    const silent = reportDetails(facts({ session: null, sessionSilent: true }), { names: false });
    expect(silent).toContain('- Engine: pdfLaTeX, from the default');
    expect(silent).toContain('- Window: did not answer when asked about its session');
  });

  test('no TeX found says where it looked; restarts of the typesetter are counted', () => {
    const d = reportDetails(facts({ tex: { kind: 'none', searched: [`settings: ${HOME}/tex`, 'PATH: no kpsewhich'] }, core: { state: 'up', restarts: 2 } }), { names: false });
    expect(d).toContain('- TeX: none found (looked at: settings: ~/tex; PATH: no kpsewhich)');
    expect(d).toContain('- Typesetter: up, started again 2 times');
  });

  test('MiKTeX: its version, installation root, setup and how it was found', () => {
    const d = reportDetails(facts({ tex: { kind: 'miktex', version: '26.5', root: `${HOME}/AppData/Local/Programs/MiKTeX`, shared: false, foundBy: 'path' } }), { names: false });
    expect(d).toContain('- TeX: MiKTeX 26.5, ~/AppData/Local/Programs/MiKTeX, per-user, found by path');
  });

  test('errors: each distinct message once, cut to a line, at most a fixed number', () => {
    const errors = Array.from({ length: REPORT_ERRORS_MAX + 5 }, (_, i) => `Error number ${i}\n  with a second line`);
    const d = reportDetails(facts({ session: { ...facts().session!, errors } }), { names: false });
    expect(d).toContain('- Error number 0 with a second line');
    expect(d).not.toContain(`Error number ${REPORT_ERRORS_MAX} `);
    expect(d).toContain('- … and 5 other messages');
  });
});

describe('the window’s account', () => {
  const d = (severity: Diagnostic['severity'], message: string): Diagnostic => ({ severity, kind: 'latex', message, file: 'secret.tex', line: 3 });
  test('errors’ message text only; warnings counted; the failure only when it failed', () => {
    const status: Status = { type: 'status', phase: 'failed', epoch: 1, current: 0, detail: 'no TeX distribution' };
    const f = sessionFactsOf({ main: 'x.tex', engine: 'pdflatex', engineSource: 'toml' }, [d('error', 'E1'), d('warning', 'W1'), d('info', 'I1'), d('warning', 'W2')], status);
    expect(f).toEqual({ document: 'x.tex', engine: 'pdflatex', engineSource: 'toml', phase: 'failed', failure: 'no TeX distribution', errors: ['E1'], warnings: 2 });
    expect(sessionFactsOf({ main: 'x.tex', engine: 'pdflatex', engineSource: 'toml' }, [], { ...status, phase: 'settled' })?.failure).toBeNull();
    expect(sessionFactsOf(null, [], null)).toBeNull();
  });

  test('main takes only known fields, cut to size', () => {
    expect(checkSessionFacts({ engine: 'context', engineSource: 'default', errors: [] })).toBeNull();
    expect(checkSessionFacts({ engine: 'xelatex', engineSource: 'package', errors: [] })?.engine).toBe('xelatex');
    expect(checkSessionFacts({ engine: 'latex', engineSource: 'pstricks', errors: [] })).toMatchObject({ engine: 'latex', engineSource: 'pstricks' });
    expect(checkSessionFacts('nonsense')).toBeNull();
    const f = checkSessionFacts({ engine: 'pdflatex', engineSource: 'default', errors: ['x'.repeat(5000), 3, 'ok'], warnings: -1, document: 7, extra: 'dropped' });
    expect(f).toEqual({ document: null, engine: 'pdflatex', engineSource: 'default', phase: null, failure: null, errors: ['x'.repeat(2000), 'ok'], warnings: 0 });
  });
});

describe('the link to a new issue', () => {
  const parse = (url: string): { title: string; body: string } => {
    const u = new URL(url);
    return { title: u.searchParams.get('title') ?? '', body: u.searchParams.get('body') ?? '' };
  };

  test('carries the title and the body: the user’s words, then the details', () => {
    const l = issueLink('Crash on save', 'It crashed.', '- TeXforge: 0.5.1');
    expect(l?.shortened).toBe(false);
    expect(l!.url.startsWith(`${ISSUE_URL}?`)).toBe(true);
    const { title, body } = parse(l!.url);
    expect(title).toBe('Crash on save');
    expect(body).toBe('## What happened\n\nIt crashed.\n\n## Details from TeXforge\n\n- TeXforge: 0.5.1\n');
    expect(reportText('Crash on save', 'It crashed.', '- TeXforge: 0.5.1')).toBe(`# Crash on save\n\n${body}`);
  });

  test('too long: the details are cut at a line and say so; the user’s words are whole', () => {
    const words = 'Ünïcödé words ’quoted’ '.repeat(60);
    const details = Array.from({ length: 400 }, (_, i) => `- fact ${i}: “something”`).join('\n');
    const l = issueLink('Title', words, details)!;
    expect(l.shortened).toBe(true);
    expect(l.url.length).toBeLessThanOrEqual(ISSUE_URL_MAX);
    const { body } = parse(l.url);
    expect(body).toContain(words.trim());
    expect(body).toMatch(/\(Shortened by TeXforge to fit in a link: (\d+) of 400 lines\.\)/);
    const kept = Number(/: (\d+) of 400/.exec(body)![1]);
    expect(kept).toBeGreaterThan(10);
    expect(body).toContain(`- fact ${kept - 1}: “something”`);
    expect(body).not.toContain(`- fact ${kept}: `);
  });

  test('when the user’s words alone are too long, no link', () => {
    expect(issueLink('Title', 'x'.repeat(ISSUE_URL_MAX), 'details')).toBeNull();
  });
});
