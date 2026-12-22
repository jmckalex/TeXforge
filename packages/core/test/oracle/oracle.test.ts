// The master oracle with the real engine (docs/12 §2): the comparer reports the first difference
// with its page, object and journal entry; regression scripts (minimised failures) replay clean;
// a short fuzz of each test document passes. The 2,000-edit runs of the M4 gate are `tf fuzz`
// (handover/core-conductor.md); these are their smoke tests.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { compareHosts, journalDivergence } from '../../src/conductor/oracle/compare.ts';
import { fuzzScript } from '../../src/conductor/oracle/fuzz.ts';
import { replay } from '../../src/conductor/oracle/replay.ts';
import { loadScript, projectFiles } from '../../src/conductor/oracle/script.ts';
import type { ScriptEvent } from '../../src/conductor/oracle/script.ts';
import { EngineHost } from '../../src/host/engine-host.ts';
import { findTree, REPO_ROOT } from '../../src/host/tree.ts';
import { MemoryDisk } from '../../src/vfs/disk.ts';

const tree = findTree();
const here = path.dirname(new URL(import.meta.url).pathname);
const OPTS = { pollLimit: 5000, loopLimit: 2_000_000 };

describe.skipIf(!tree)('master oracle', () => {
  it('the comparer names the first difference: page, object, journal entry', async () => {
    const text = (w: string) => `\\documentclass{article}\\begin{document}\\section{One}Some text.\\newpage ${w}\\end{document}`;
    const run = async (t: string) => {
      const h = new EngineHost({ project: new MemoryDisk({ 'main.tex': t }), main: 'main.tex', now: 1735732800, tree: tree! });
      await h.boot();
      while (h.status === 'ready') h.slice(1 << 20);
      return h;
    };
    const a = await run(text('alpha'));
    const b = await run(text('omega'));
    const d = compareHosts(a, b);
    expect(d?.what).toBe('page 1');
    expect(d?.detail).toMatch(/first difference at byte \d+, in \d+ 0 obj/);
    // Same structure, different content: the journals (offsets, not text) agree.
    expect(journalDivergence(a, b)).toMatch(/^journals agree \(\d+ entries\)$/);
    a.dispose();
    b.dispose();
  });

  const regressions = path.join(here, 'regressions');
  for (const f of fs.existsSync(regressions) ? fs.readdirSync(regressions).filter((x) => x.endsWith('.json')).sort() : []) {
    it(`regression ${f}`, { timeout: 300_000 }, async () => {
      const { script, base } = loadScript(path.join(regressions, f));
      const r = await replay(script, base, OPTS);
      expect(r.failures).toEqual([]);
    });
  }

  const docs: Array<[string, string, string]> = [
    ['single-file article', path.join(REPO_ROOT, 'corpus/article'), 'main.tex'],
    ['multi-file book (\\include)', path.join(REPO_ROOT, 'corpus/includeonly'), 'full.tex'],
    ['generated book, 6 chapters', path.join(here, 'fixtures/book-40'), 'main.tex'],
  ];
  // Files outside the project (docs/03): a .bib beside the project, named by a climbing relative
  // name, and a folder of \input files linked into it; another program edits them too.
  const OUTSIDE_MAIN = `\\documentclass{article}
\\usepackage{natbib}
\\input{shared/macros}
\\begin{document}
\\section{Introduction}
\\greeting{} Typesetting \\citep{knuth1984} and relativity \\citet{einstein1905}.
Each line ending is a decision, and the decisions interact.

\\input{shared/part}

\\section{More}
Lorem ipsum dolor sit amet, consectetur adipiscing elit \\citep{lamport1994}.
\\bibliographystyle{plainnat}
\\bibliography{../refs/all}
\\end{document}
`;
  const OUTSIDE_BIB = `@book{knuth1984, author = {Donald E. Knuth}, title = {The {\\TeX}book}, publisher = {Addison-Wesley}, year = {1984}}

@article{einstein1905, author = {Albert Einstein}, title = {Zur Elektrodynamik bewegter K{\\"o}rper}, journal = {Annalen der Physik}, volume = {17}, year = {1905}}

@book{lamport1994, author = {Leslie Lamport}, title = {{\\LaTeX}: A Document Preparation System}, publisher = {Addison-Wesley}, year = {1994}}
`;
  it('fuzz: an outside .bib and a linked folder of \\input files, edited by another program too, 100 changes', { timeout: 1_200_000 }, async () => {
    const script = fuzzScript({
      seed: 7,
      files: new Map([['main.tex', new TextEncoder().encode(OUTSIDE_MAIN)]]),
      main: 'main.tex',
      edits: 100,
      outside: {
        setting: 'any',
        files: {
          'refs/all.bib': OUTSIDE_BIB,
          'lib/macros.tex': '\\newcommand{\\greeting}{Hello from a linked folder.}\n',
          'lib/part.tex': 'A paragraph from the linked folder, long enough to fill a line or two of the page.\n\nAnother one.\n',
        },
        links: { shared: 'lib' },
      },
    });
    expect(script.events.filter((e) => e.type === 'outside').length).toBeGreaterThan(4);
    const r = await replay(script, '.', OPTS);
    expect(r.failures).toEqual([]);
    expect(r.checks.settled).toBeGreaterThan(0);
  });

  // docs/03 "When the engine stops": a run pdfTeX ends itself (pdftex_fail on a broken JPEG), then
  // a change before the stop (a rollback past the dead run), then the line removed. Reference
  // runs give the same stop diagnostic (message, place, the terminal's end in the help).
  it('a run the engine stops, a change before the stop, the line removed: the same stop diagnostic as the reference', { timeout: 600_000 }, async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tf-oracle-stop-'));
    const main = '\\documentclass{article}\n\\usepackage{graphicx}\n\\begin{document}\nFirst page, with a few words on it.\n\\newpage\nSecond page.\n\nFigure here.\n\nAfter the figure.\n\\end{document}\n';
    fs.writeFileSync(path.join(dir, 'main.tex'), main);
    fs.writeFileSync(path.join(dir, 'bad.jpg'), Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00]));
    const fig = main.indexOf('Figure here.');
    const include = '\\includegraphics{bad.jpg}';
    const word = main.indexOf('few words');
    const stops = new Set<string>();
    try {
      const r = await replay({
        name: 'engine-stop',
        project: dir,
        main: 'main.tex',
        events: [
          { wait: 40, type: 'edit', file: 'main.tex', from: fig, to: fig + 'Figure here.'.length, insert: include },
          { type: 'settle' },
          { wait: 30, type: 'edit', file: 'main.tex', from: word, to: word, insert: 'very ' },
          { wait: 30, type: 'edit', file: 'main.tex', from: word + 5, to: word + 5, insert: 'x' },
          { type: 'settle' },
          { wait: 30, type: 'edit', file: 'main.tex', from: fig + 6, to: fig + 6 + include.length, insert: 'Figure here.' },
          { type: 'settle' },
        ],
      }, '.', { ...OPTS, onMessage: (m) => {
        if (m.type === 'diagnostics') for (const d of m.items) if (d.fatal) stops.add(`${d.file}:${d.line} ${d.message} ${d.terminal?.includes('!pdfTeX error:')}`);
      } });
      expect(r.failures).toEqual([]);
      expect(r.checks.step).toBeGreaterThan(2);
      expect(r.checks.settled).toBeGreaterThanOrEqual(3);
      // The stop was among what the checks compared: one diagnostic, the same at each stop.
      expect([...stops]).toEqual(['main.tex:8 ./bad.jpg: reading JPEG image failed (no marker found) true']);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  // TikZ's figures (docs/19 §5.5): corpus/tikz-external at restricted shell escape, the figures made
  // before the run goes on (wait mode), the reference's by jobs of its own; each settled state also
  // compared with every figure made anew. Each edit, then a settle: a picture changed, a picture
  // added before the unnamed ones (renumbered), the named one used twice and the one in the page
  // head changed, a picture removed, text elsewhere (no job).
  it('TikZ figures: pictures edited, added and removed, each settled state as a clean run and as figures made anew', { timeout: 900_000 }, async () => {
    const dir = path.join(REPO_ROOT, 'corpus/tikz-external');
    const files = projectFiles({ project: dir, main: 'main.tex', events: [] });
    let t = new TextDecoder().decode(files.get('main.tex')!);
    const events: ScriptEvent[] = [{ type: 'settle' }];
    const change = (from: string, to: string, after = '') => {
      const i = t.indexOf(from, after ? t.indexOf(after) : 0);
      expect(i, from).toBeGreaterThanOrEqual(0);
      events.push({ wait: 40, type: 'edit', file: 'main.tex', from: i, to: i + from.length, insert: to }, { type: 'settle' });
      t = t.slice(0, i) + to + t.slice(i + from.length);
    };
    change('circle (1cm)', 'circle (1.5cm)');
    change('A square in the line', '\\begin{tikzpicture}\\draw (0,0) -- (1,0.5);\\end{tikzpicture}\n\nA square in the line');
    change('\\draw[blue] (0,0) circle (1ex);', '\\draw[red] (0,0) circle (1ex);');
    change('\\fill[orange]', '\\fill[green]');
    change('\\fill[green, opacity=0.4] (0,0) rectangle (2,1);\n  \\fill[blue, opacity=0.4] (1,0.5) rectangle (3,1.5);', '', '\\section{Again}');
    change('Text after the last picture.', 'Text after the last picture, and more.');
    const r = await replay({ name: 'tikz-external-scripted', project: Object.fromEntries([...files].map(([k, v]) => [k, new TextDecoder().decode(v)])), main: 'main.tex', shellEscape: 'restricted', events }, '.', OPTS);
    expect(r.failures).toEqual([]);
    expect(r.checks.settled).toBeGreaterThanOrEqual(7);
    expect(r.checks.anew).toBeGreaterThanOrEqual(7);
    expect(r.checks.step).toBeGreaterThan(0);
  });

  it('fuzz: TikZ figures (corpus/tikz-external), 24 changes', { timeout: 900_000 }, async () => {
    const dir = path.join(REPO_ROOT, 'corpus/tikz-external');
    const files = projectFiles({ project: dir, main: 'main.tex', events: [] });
    const r = await replay({ ...fuzzScript({ seed: 2, files, main: 'main.tex', edits: 24 }), shellEscape: 'restricted' }, '.', OPTS);
    expect(r.failures).toEqual([]);
    expect(r.checks.settled).toBeGreaterThan(0);
    expect(r.checks.anew).toBeGreaterThan(0);
  });

  for (const [name, dir, main] of docs) {
    it(`fuzz: ${name}, 40 changes`, { timeout: 600_000 }, async () => {
      const files = projectFiles({ project: dir, main, events: [] });
      const r = await replay(fuzzScript({ seed: 42, files, main, edits: 40 }), '.', OPTS);
      expect(r.failures).toEqual([]);
      expect(r.checks.step).toBeGreaterThan(30);
      expect(r.checks.settled).toBeGreaterThan(0);
    });
  }
});
