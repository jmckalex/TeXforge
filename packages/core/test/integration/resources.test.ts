// Resources (handover/session-beta.md, "Resources"): when a session is given resources that point
// elsewhere, no run-time code path opens a file under the repository or mp-tikz-wasm. The needed
// files (the engine, the wasm tools, texdist's data, the built-in tree) are copied to a temporary
// directory, and a child process opens a project there, lets it settle (BibTeX included) and
// exports it, with every path given to node:fs and every module resolved recorded (trace.mjs).
// Code may still come from the repository (packages/*/src, node_modules); nothing else may.
//
// Also: texdist has no value import of @texforge/core (core depends on texdist, not the reverse).
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { REPO_ROOT } from '../../src/host/tree.ts';
import { developmentResources } from '../../src/host/resources.ts';
import type { SessionResources } from '../../src/host/resources.ts';

const dev = developmentResources();
const mptikz = path.resolve(REPO_ROOT, '..', 'mp-tikz-wasm');
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'tf-resources-'));
afterAll(() => fs.rmSync(scratch, { recursive: true, force: true }));

const real = (p: string) => {
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
};

/** A copy of the development resources in `dir`, in the packaged layout (resourcesIn). */
function copyResources(dir: string): SessionResources {
  fs.mkdirSync(path.join(dir, 'engine'), { recursive: true });
  for (const f of ['tfpdftex.wasm', 'tfpdftex.mjs', 'tfpdftex.json']) {
    if (fs.existsSync(path.join(dev.engineDir, f))) fs.copyFileSync(path.join(dev.engineDir, f), path.join(dir, 'engine', f));
  }
  if (dev.toolDir) {
    fs.mkdirSync(path.join(dir, 'tools'));
    for (const f of ['bibtex.mjs', 'bibtex.wasm', 'makeindex.mjs', 'makeindex.wasm']) fs.copyFileSync(path.join(dev.toolDir, f), path.join(dir, 'tools', f));
  }
  if (dev.biblify) {
    fs.mkdirSync(path.join(dir, 'tools'), { recursive: true });
    fs.copyFileSync(dev.biblify, path.join(dir, 'tools', 'biblify.wasm'));
  }
  fs.cpSync(dev.texdistData, path.join(dir, 'texdist'), { recursive: true });
  // The built-in tree is 100 MB: a copy-on-write clone (APFS) where the file system has them.
  if (dev.builtinTree) execFileSync('cp', process.platform === 'darwin' ? ['-c', '-R', dev.builtinTree, path.join(dir, 'texmf')] : ['-R', '--reflink=auto', dev.builtinTree, path.join(dir, 'texmf')]);
  return {
    engineDir: path.join(dir, 'engine'),
    toolDir: dev.toolDir ? path.join(dir, 'tools') : null,
    biblify: dev.biblify ? path.join(dir, 'tools', 'biblify.wasm') : null,
    texdistData: path.join(dir, 'texdist'),
    builtinTree: dev.builtinTree ? path.join(dir, 'texmf') : null,
    dataDir: path.join(dir, 'data'),
  };
}

interface Run {
  result: { settled: boolean; phase: string; pages: number; done: boolean; exported: { ok: boolean; path?: string; diagnostics: unknown[] } | null };
  opened: string[];
}

function runChild(resources: SessionResources, project: string, tree: 'builtin' | 'auto', tag: string): Run {
  const traceOut = path.join(scratch, `trace-${tag}.json`);
  const out = path.join(scratch, `export-${tag}.pdf`);
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !/^(MPTIKZ_DIR|TEXFORGE_|VITEST|NODE_OPTIONS)/.test(k)) env[k] = v;
  env.TRACE_OUT = traceOut;
  env.TEXFORGE_DATA_DIR = resources.dataDir;
  if (tree === 'builtin') env.TEXFORGE_TREE = 'builtin';
  const here = path.join(REPO_ROOT, 'packages', 'core', 'test', 'integration', 'resources');
  const stdout = execFileSync(
    process.execPath,
    ['--no-warnings', '--import', path.join(here, 'trace.mjs'), path.join(here, 'driver.ts'), JSON.stringify(resources), project, path.join(scratch, `cache-${tag}`), out],
    { cwd: scratch, env, encoding: 'utf8', timeout: 300_000, stdio: ['ignore', 'pipe', 'inherit'] },
  );
  const line = stdout.trim().split('\n').at(-1)!;
  return { result: JSON.parse(line) as Run['result'], opened: JSON.parse(fs.readFileSync(traceOut, 'utf8')) as string[] };
}

/** Paths under the repository or mp-tikz-wasm that are not code. */
function forbidden(opened: string[]): string[] {
  const repo = real(REPO_ROOT) + path.sep;
  const tikz = real(mptikz) + path.sep;
  const code = /^packages\/[^/]+\/(src\/.*\.(ts|mjs|js)|package\.json)$|^node_modules\/|^package\.json$|^packages\/core\/test\/integration\/resources\/(driver\.ts|trace\.mjs)$/;
  const out = new Set<string>();
  for (const p of opened) {
    const abs = path.isAbsolute(p) ? p : path.resolve(scratch, p);
    for (const r of new Set([abs, real(abs)])) {
      if (r.startsWith(tikz) || r === tikz.slice(0, -1)) out.add(r);
      else if (r.startsWith(repo) && !code.test(r.slice(repo.length).split(path.sep).join('/'))) out.add(r);
      else if (r === repo.slice(0, -1)) out.add(r);
    }
  }
  return [...out].sort();
}

describe.skipIf(!fs.existsSync(path.join(dev.engineDir, 'tfpdftex.wasm')))('resources (handover/session-beta.md)', () => {
  const resources = copyResources(path.join(scratch, 'res'));
  const project = path.join(scratch, 'project');
  fs.cpSync(path.join(REPO_ROOT, 'corpus', 'natbib-bibtex'), project, { recursive: true });

  it.each([
    ['the built-in tree', 'builtin'],
    ['the tree found (TeX Live when installed)', 'auto'],
  ] as const)('resources elsewhere, %s: open, settle with BibTeX, export; nothing opened under the repo or mp-tikz-wasm but code', { timeout: 600_000 }, (_name, tree) => {
    const r = runChild(resources, project, tree, tree);
    expect(r.result.settled).toBe(true);
    expect(r.result.phase).toBe('settled');
    expect(r.result.pages).toBeGreaterThan(0);
    expect(r.result.done).toBe(true);
    expect(r.result.exported?.ok).toBe(true);
    expect(fs.statSync(r.result.exported!.path!).size).toBeGreaterThan(1000);
    // The control: the trace saw the resources it was given.
    const all = r.opened.map(real);
    expect(all.some((p) => p.startsWith(real(resources.engineDir)))).toBe(true);
    if (resources.toolDir) expect(all.some((p) => p.startsWith(real(resources.toolDir!)))).toBe(true);
    // BibTeX ran with the biblify.wasm given (read by the session's process, compiled once)
    if (resources.biblify) expect(all).toContain(real(resources.biblify));
    if (tree === 'builtin' && resources.builtinTree) expect(all.some((p) => p.startsWith(real(resources.builtinTree!)))).toBe(true);
    expect(forbidden(r.opened)).toEqual([]);
  });

  it('the check sees a development session open files under the repo (the test can fail)', () => {
    const control = forbidden([path.join(REPO_ROOT, 'engines', 'dist', 'tfpdftex.wasm'), path.join(mptikz, 'dist', 'bibtex.wasm'), path.join(REPO_ROOT, 'packages', 'texdist', 'data', 'texmf-tl2025.cnf')]);
    expect(control).toHaveLength(3);
  });
});

describe('texdist does not depend on core at run time', () => {
  it('no value import of @texforge/core in packages/texdist/src', () => {
    const offenders: string[] = [];
    const walk = (d: string) => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const p = path.join(d, e.name);
        if (e.isDirectory()) walk(p);
        else if (/\.(ts|mjs|js)$/.test(e.name)) {
          const src = fs.readFileSync(p, 'utf8');
          for (const m of src.matchAll(/^\s*(import|export)\s+(?!type\b)[^;]*?from\s+['"]@texforge\/core[^'"]*['"]/gm)) offenders.push(`${path.relative(REPO_ROOT, p)}: ${m[0].trim()}`);
          if (/import\(\s*['"]@texforge\/core/.test(src)) offenders.push(`${path.relative(REPO_ROOT, p)}: dynamic import`);
        }
      }
    };
    walk(path.join(REPO_ROOT, 'packages', 'texdist', 'src'));
    expect(offenders).toEqual([]);
  });
});
