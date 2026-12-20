// Gate 3 of the integration (handover/integration.md): BibTeX, biber and makeindex from texdist in
// the session's rerun loop. The three tool documents of the corpus settle with the citations and
// index entries of a native latexmk build (compared page by page, as text); a .bib edit updates
// the citation; a moved page number does not rerun BibTeX.
//
// The native builds run here, one at a time, in a scratch copy (latexmk with the dates fixed as
// the session fixes them). Skipped without a TeX Live (latexmk on the PATH).
import { execFileSync } from 'node:child_process';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as mupdf from 'mupdf';
import type { PdfObject, SessionMessage } from '@texforge/protocol';
import { afterAll, describe, expect, it } from 'vitest';
import { Session } from '../../src/session/session.ts';
import type { PdfObjectsOutput } from '../../src/objects/index.ts';
import { ClientView } from '../../src/conductor/oracle/compare.ts';
import { REPO_ROOT } from '../../src/host/tree.ts';
import { assemblePage } from '../../../preview/src/assemble/assemble.ts';
import { nativeSpawns } from '@texforge/texdist';

mupdf.setLog({ warning: () => {}, error: () => {} });

const NOW = 1735732800;
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'tf-tools-'));
process.env.TEXFORGE_DATA_DIR ??= path.join(scratch, 'data');
afterAll(() => fs.rmSync(scratch, { recursive: true, force: true }));

function which(cmd: string): string | null {
  try {
    return execFileSync('/usr/bin/which', [cmd], { encoding: 'utf8' }).trim() || null;
  } catch {
    return null;
  }
}
const latexmk = which('latexmk');

/** Extra latexmk rules: the second index and the glossary of corpus/index-glossary. */
const LATEXMKRC = `
add_cus_dep('glo', 'gls', 0, 'tf_glo');
sub tf_glo { return system("makeindex -s \\"$_[0].ist\\" -t \\"$_[0].glg\\" -o \\"$_[0].gls\\" \\"$_[0].glo\\""); }
add_cus_dep('idx', 'ind', 0, 'tf_idx');
sub tf_idx { return system("makeindex -o \\"$_[0].ind\\" \\"$_[0].idx\\""); }
`;

/** Page texts of a native latexmk build of corpus/<name>. */
function nativeTexts(name: string): string[] {
  const dir = path.join(scratch, 'native', name);
  fs.cpSync(path.join(REPO_ROOT, 'corpus', name), dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'latexmkrc'), LATEXMKRC);
  execFileSync(latexmk!, ['-pdf', '-r', 'latexmkrc', '-interaction=nonstopmode', '-halt-on-error', 'main.tex'], {
    cwd: dir,
    env: { ...process.env, SOURCE_DATE_EPOCH: String(NOW), FORCE_SOURCE_DATE: '1', TZ: 'UTC' },
    stdio: 'ignore',
    timeout: 300_000,
  });
  const doc = mupdf.Document.openDocument(fs.readFileSync(path.join(dir, 'main.pdf')), 'application/pdf');
  const out: string[] = [];
  for (let i = 0; i < doc.countPages(); i++) out.push(textOf(doc, i));
  doc.destroy();
  return out;
}

function textOf(doc: mupdf.Document, i: number): string {
  const p = doc.loadPage(i);
  const t = p.toStructuredText('').asText();
  p.destroy();
  return t;
}

/** Page texts of the pages the client holds, each assembled from its bundle and the resources. */
function sessionTexts(c: ClientView, shared: Map<number, PdfObject>): string[] {
  return c.currentBundles().map((b) => {
    const doc = mupdf.Document.openDocument(assemblePage(b.output as PdfObjectsOutput, (n) => shared.get(n)).bytes, 'application/pdf');
    const t = textOf(doc, 0);
    doc.destroy();
    return t;
  });
}

interface Opened {
  session: Session;
  client: ClientView;
  shared: Map<number, PdfObject>;
  /** Every `Status.detail` sent. */
  details: string[];
  quiet: () => Promise<void>;
  texts: () => string[];
}

async function open(dir: string, nativePrograms = true, biber?: 'builtin' | 'native'): Promise<Opened> {
  const client = new ClientView();
  const shared = new Map<number, PdfObject>();
  const details: string[] = [];
  const emit = (m: SessionMessage) => {
    client.receive(m);
    if (m.type === 'resources') for (const o of m.objects) shared.set(o.num, o);
    if (m.type === 'status' && m.detail) details.push(m.detail);
  };
  const session = new Session({ emit, cacheDir: scratch }, { autoRun: false });
  const quiet = async () => {
    for (let i = 0; ; i++) {
      // Back to the event loop now and then: vitest's worker answers its RPC there.
      if (i % 100 === 99) await new Promise((res) => setImmediate(res));
      const s = await session.step();
      if (s.busy) continue;
      if (s.wakeAt !== undefined) {
        await new Promise((res) => setTimeout(res, Math.max(0, s.wakeAt! - session.clock.now())));
        continue;
      }
      return;
    }
  };
  // biber is a native program: the gate's documents are opened with the grant (docs/03).
  session.receive({ type: 'open', root: dir, main: 'main.tex', engine: 'pdflatex', settings: { shellEscape: 'off', bibliography: 'auto', date: { fixed: NOW }, nativePrograms, ...(biber ? { biber } : {}) } });
  await quiet();
  return { session, client, shared, details, quiet, texts: () => sessionTexts(client, shared) };
}

const toolsRun = (s: Session, from = 0) => s.conductor!.decisions.slice(from).flatMap((d) => d.tools);

describe.skipIf(!latexmk)('gate 3: the tool documents settle as a native latexmk build', () => {
  it.each([
    ['natbib-bibtex', 'bibtex', /Eisenstein \(1979\)/, 'running BibTeX'],
    ['index-glossary', 'makeindex', /Index of Names/, 'running makeindex'],
    ['biblatex-biber', 'biber', /Brüggemann-Klein/, 'running biber'],
  ] as const)('corpus/%s', { timeout: 600_000 }, async (name, tool, sample, detail) => {
    const native = nativeTexts(name);
    const o = await open(path.join(REPO_ROOT, 'corpus', name));
    try {
      expect(o.client.phase).toBe('settled');
      expect(o.client.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
      expect(toolsRun(o.session).some((t) => t.startsWith(tool))).toBe(true);
      // The client is told while the tool runs.
      expect(o.details).toContain(detail);
      const got = o.texts();
      expect(got.length).toBe(native.length);
      got.forEach((t, i) => expect(t, `page ${i + 1}`).toBe(native[i]));
      expect(got.join('\n')).toMatch(sample);
      expect(got.join('\n')).not.toMatch(/\?\?|\[\?\]|\(\?\)/);
    } finally {
      o.session.dispose();
    }
  });
});

describe('native programs only with the grant (docs/03)', () => {
  /** Runs `f` counting the programs started (child_process and texdist's own count). */
  async function counting(f: (spawned: () => string[]) => Promise<void>): Promise<void> {
    const cp = createRequire(import.meta.url)('node:child_process') as typeof import('node:child_process');
    const original = { spawn: cp.spawn, spawnSync: cp.spawnSync, execFile: cp.execFile, execFileSync: cp.execFileSync };
    const spawned: string[] = [];
    const wrap = <F extends (...a: never[]) => unknown>(g: F) => ((file: string, ...rest: unknown[]) => {
      spawned.push(file);
      return (g as unknown as (...a: unknown[]) => unknown)(file, ...rest);
    }) as unknown as F;
    Object.assign(cp, { spawn: wrap(original.spawn), spawnSync: wrap(original.spawnSync), execFile: wrap(original.execFile), execFileSync: wrap(original.execFileSync) });
    syncBuiltinESMExports();
    const before = nativeSpawns.count;
    try {
      await f(() => spawned.filter((x) => !/kpsewhich(\.exe)?$/.test(x)));
      expect(nativeSpawns.count).toBe(before);
    } finally {
      Object.assign(cp, original);
      syncBuiltinESMExports();
    }
  }

  it('biblatex with TeXforge’s own biber, not allowed to run programs: the citations resolve, no grant is asked for, nothing spawned', { timeout: 300_000 }, async () => {
    await counting(async (spawned) => {
      let o: Opened | null = null;
      try {
        o = await open(path.join(REPO_ROOT, 'corpus', 'biblatex-biber'), false);
        expect(o.client.phase).toBe('settled');
        expect(o.client.diagnostics.filter((d) => d.needs === 'native-programs')).toEqual([]);
        expect(o.texts().join('\n')).toMatch(/Brüggemann-Klein/);
        // Locating TeX Live may ask its kpsewhich (not the project's doing); nothing else ran.
        expect(spawned()).toEqual([]);
      } finally {
        o?.session.dispose();
      }
    });
  });

  it('the installed biber chosen, not allowed: settles, one needs-native-programs diagnostic, nothing spawned', { timeout: 300_000 }, async () => {
    await counting(async (spawned) => {
      let o: Opened | null = null;
      try {
        o = await open(path.join(REPO_ROOT, 'corpus', 'biblatex-biber'), false, 'native');
        expect(o.client.phase).toBe('settled');
        const needs = o.client.diagnostics.filter((d) => d.needs === 'native-programs');
        expect(needs).toHaveLength(1);
        expect(needs[0]).toMatchObject({ severity: 'warning', kind: 'tool' });
        expect(needs[0]!.message).toMatch(/biber/);
        expect(spawned()).toEqual([]);
        expect(o.texts().join('\n')).not.toMatch(/Brüggemann-Klein/);
      } finally {
        o?.session.dispose();
      }
    });
  });
});

describe('BibTeX in the session', () => {
  const dir = path.join(scratch, 'natbib');
  fs.cpSync(path.join(REPO_ROOT, 'corpus/natbib-bibtex'), dir, { recursive: true });

  it('a .bib edit updates the citation; a moved page number does not rerun BibTeX', { timeout: 600_000 }, async () => {
    // A label and a reference to its page, to move.
    const main0 = fs.readFileSync(path.join(dir, 'main.tex'), 'utf8');
    const intro = main0.indexOf('\\section{Casting type}');
    fs.writeFileSync(path.join(dir, 'main.tex'), main0.slice(0, intro) + 'Casting starts on page~\\pageref{cast}.\n\n' + main0.slice(intro).replace('\\section{Casting type}', '\\section{Casting type}\\label{cast}'));
    const o = await open(dir);
    try {
      expect(o.client.phase).toBe('settled');
      expect(o.texts().join('\n')).toMatch(/Eisenstein \(1979\)/);
      expect(o.texts().join('\n')).toMatch(/Casting starts on page 1\./);

      // The year of a database entry: only BibTeX reads refs.bib.
      const bib = fs.readFileSync(path.join(dir, 'refs.bib'));
      const at = bib.indexOf('{1979}') + 1; // the year, not the key eisenstein1979
      let d0 = o.session.conductor!.decisions.length;
      o.session.receive({ type: 'files', changes: [{ file: 'refs.bib', version: 1, edits: [{ from: at, to: at + 4, insert: new TextEncoder().encode('1980') }] }] });
      await o.quiet();
      expect(o.client.phase).toBe('settled');
      expect(toolsRun(o.session, d0)).toContain('bibtex');
      const after = o.texts().join('\n');
      expect(after).toMatch(/Eisenstein \(1980\)/);
      expect(after).not.toMatch(/Eisenstein \(1979\)/);

      // A page break before the section: its page number moves, the citations do not change.
      const main = Buffer.from(fs.readFileSync(path.join(dir, 'main.tex')));
      const brk = main.indexOf('Casting starts');
      d0 = o.session.conductor!.decisions.length;
      o.session.receive({ type: 'files', changes: [{ file: 'main.tex', version: 1, edits: [{ from: brk + 'Casting starts on page~\\pageref{cast}.\n\n'.length, to: brk + 'Casting starts on page~\\pageref{cast}.\n\n'.length, insert: new TextEncoder().encode('\\newpage\n') }] }] });
      await o.quiet();
      expect(o.client.phase).toBe('settled');
      const moved = o.session.conductor!.decisions.slice(d0);
      // The \pageref: a pass, or (an engine with the .aux hooks) its line taken while the page was made.
      expect(moved.some((d) => d.kind === 'rerun') || (o.session.conductor!.counts.auxFixes as number) > 0).toBe(true);
      expect(toolsRun(o.session, d0)).not.toContain('bibtex');
      expect(o.texts().join('\n')).toMatch(/Casting starts on page 2\./);
      expect(o.texts().join('\n')).toMatch(/Eisenstein \(1980\)/);
    } finally {
      o.session.dispose();
    }
  });
});
