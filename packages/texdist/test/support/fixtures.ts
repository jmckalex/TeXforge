/**
 * Test fixtures made with the native TeX Live, used only to produce *inputs* and *references*
 * (the gate of handover/dist.md): `pdflatex` run once on each document in test/fixtures/docs
 * gives the .aux / .idx / .glo / .bcf; then the native bibtex, makeindex, biber and citeproc-lua run on copies
 * of those give the reference outputs. Everything is written under packages/texdist/build/fixtures.
 *
 * Native programs run one at a time, and a lock directory keeps two test workers from building
 * at once. A fixture is rebuilt only when its sources change.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as nodePath from 'node:path';
import { fileURLToPath } from 'node:url';
import { findTexLive } from '../../src/discover.ts';
import { nodeHost } from '../../src/platform.ts';

export const PKG = nodePath.resolve(nodePath.dirname(fileURLToPath(import.meta.url)), '../..');
export const DOCS = nodePath.join(PKG, 'test/fixtures/docs');
export const BUILD = nodePath.join(PKG, 'build/fixtures');

let cachedBin: string | null | undefined;
/** The native TeX Live's binary directory, or null if there is none. */
export function texliveBin(): string | null {
  if (cachedBin !== undefined) return cachedBin;
  const d = findTexLive(nodeHost());
  cachedBin = d.kind === 'texlive' ? d.texlive.binDir : null;
  return cachedBin;
}

function hashDir(dir: string): string {
  const h = createHash('sha256');
  for (const f of fs.readdirSync(dir).sort()) {
    h.update(f);
    h.update(fs.readFileSync(nodePath.join(dir, f)));
  }
  return h.digest('hex');
}

function sleep(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function withLock<T>(f: () => T): T {
  const lock = nodePath.join(PKG, 'build', 'fixtures.lock');
  fs.mkdirSync(nodePath.dirname(lock), { recursive: true });
  for (let waited = 0; ; waited += 200) {
    try {
      fs.mkdirSync(lock);
      fs.writeFileSync(nodePath.join(lock, 'pid'), String(process.pid));
      break;
    } catch {
      let pid = 0;
      try {
        pid = Number(fs.readFileSync(nodePath.join(lock, 'pid'), 'utf8')) || 0;
      } catch {
        pid = 0;
      }
      let alive = pid > 0;
      try {
        if (pid) process.kill(pid, 0);
      } catch {
        alive = false;
      }
      if (!alive && waited > 1000) fs.rmSync(lock, { recursive: true, force: true });
      if (waited > 300_000) throw new Error('fixtures: lock held too long');
      sleep(200);
    }
  }
  try {
    return f();
  } finally {
    fs.rmSync(lock, { recursive: true, force: true });
  }
}

function run(bin: string, prog: string, args: string[], cwd: string): void {
  execFileSync(nodePath.join(bin, prog), args, {
    cwd,
    stdio: 'pipe',
    timeout: 180_000,
    env: { PATH: `${bin}${nodePath.delimiter}/usr/bin${nodePath.delimiter}/bin`, HOME: process.env.HOME ?? '', TMPDIR: process.env.TMPDIR ?? '/tmp', LANG: 'C' },
  });
}

export interface Fixture {
  name: string;
  /** The document's sources. */
  src: string;
  /** After one native pdflatex run: sources plus .aux, .idx, … */
  work: string;
  /** Native tool outputs (reference). */
  native: string;
}

const STEPS: Record<string, { inputs: string[]; tools: Array<[string, string[]]> }> = {
  natbib: { inputs: ['doc.aux', 'refs.bib'], tools: [['bibtex', ['doc']]] },
  index: {
    inputs: ['doc.idx', 'doc.glo', 'doc.ist', 'doc.aux'],
    tools: [
      ['makeindex', ['doc.idx']],
      ['makeindex', ['-s', 'doc.ist', '-t', 'doc.glg', '-o', 'doc.gls', 'doc.glo']],
    ],
  },
  biblatex: { inputs: ['doc.bcf', 'refs.bib'], tools: [['biber', ['doc']]] },
  // the citation-style-language package: citeproc-lua reads the .aux (its style and locale from TeX Live)
  csl: { inputs: ['doc.aux', 'refs.bib'], tools: [['citeproc-lua', ['doc.aux']]] },
};

/** Build (if needed) and return the fixture. Throws if there is no native TeX Live. */
export function fixture(name: keyof typeof STEPS & string): Fixture {
  const bin = texliveBin();
  if (!bin) throw new Error('no native TeX Live: fixtures cannot be built');
  const src = nodePath.join(DOCS, name);
  const root = nodePath.join(BUILD, name);
  const work = nodePath.join(root, 'work');
  const native = nodePath.join(root, 'native');
  const stamp = nodePath.join(root, 'stamp');
  const want = hashDir(src);
  const fresh = () => fs.existsSync(stamp) && fs.readFileSync(stamp, 'utf8') === want;
  if (!fresh()) {
    withLock(() => {
      if (fresh()) return;
      fs.rmSync(root, { recursive: true, force: true });
      fs.mkdirSync(work, { recursive: true });
      fs.mkdirSync(native, { recursive: true });
      for (const f of fs.readdirSync(src)) fs.copyFileSync(nodePath.join(src, f), nodePath.join(work, f));
      run(bin, 'pdflatex', ['-interaction=nonstopmode', '-no-shell-escape', 'doc.tex'], work);
      const step = STEPS[name]!;
      for (const f of step.inputs) fs.copyFileSync(nodePath.join(work, f), nodePath.join(native, f));
      for (const [prog, args] of step.tools) run(bin, prog, args, native);
      fs.writeFileSync(stamp, want);
    });
  }
  return { name, src, work, native };
}

export function readFile(dir: string, f: string): Uint8Array {
  return new Uint8Array(fs.readFileSync(nodePath.join(dir, f)));
}
