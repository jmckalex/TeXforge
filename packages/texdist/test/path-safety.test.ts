/**
 * Path safety (docs/10 §6, docs/11 §4): a tool or shell-escape request cannot read or write
 * outside the project and the trees: not with `..`, not with absolute paths, not through
 * symbolic links.
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as nodePath from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { generation, vfs } from '@texforge/core';
import { ConfinedDisk } from '../src/confined-disk.ts';
import { decide } from '../src/shell/policy.ts';
import { bibtexFingerprint, bibtexTool } from '../src/tools/bibtex.ts';
import { nativeProgramsGrant, runNativeSync } from '../src/tools/native.ts';
import { projectRelative } from '../src/tools/aux.ts';
import { WasmTools } from '../src/tools/wasm.ts';
import { openTrees } from '../src/trees.ts';

const enc = new TextEncoder();
const dec = new TextDecoder();
const SECRET = '@book{secretkey, title={TOP SECRET CONTENT}, author={Nobody}, year={2000}}\n';

let tmp: string;
let project: string;
let outside: string;
beforeAll(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(nodePath.join(os.tmpdir(), 'texforge-dist-paths-')));
  project = nodePath.join(tmp, 'project');
  outside = nodePath.join(tmp, 'outside');
  fs.mkdirSync(nodePath.join(project, 'sub'), { recursive: true });
  fs.mkdirSync(outside);
  fs.writeFileSync(nodePath.join(outside, 'secret.bib'), SECRET);
  fs.writeFileSync(nodePath.join(project, 'refs.bib'), '@book{ok, title={Fine}, author={A}, year={1}}\n');
  fs.writeFileSync(nodePath.join(project, 'sub', 'inner.tex'), 'inner');
  fs.symlinkSync(nodePath.join(outside, 'secret.bib'), nodePath.join(project, 'link.bib')); // file link out
  fs.symlinkSync(outside, nodePath.join(project, 'outdir')); // directory link out
  fs.symlinkSync(nodePath.join(project, 'refs.bib'), nodePath.join(project, 'alias.bib')); // link that stays inside
});
afterAll(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe('ConfinedDisk (project and trees)', () => {
  it('reads inside, refuses .., absolute paths and links that lead out', () => {
    const d = new ConfinedDisk(project);
    expect(d.read('refs.bib')).not.toBeNull();
    expect(d.read('sub/inner.tex')).not.toBeNull();
    expect(d.read('alias.bib')).not.toBeNull(); // a link inside the project is fine
    expect(d.read('../outside/secret.bib')).toBeNull();
    expect(d.read('sub/../../outside/secret.bib')).toBeNull();
    expect(d.read(`${outside}/secret.bib`.slice(1))).toBeNull(); // an absolute path is taken relative to the root
    expect(d.read('link.bib')).toBeNull();
    expect(d.read('outdir/secret.bib')).toBeNull();
    expect(d.stat('outdir')).toBeNull();
    expect(d.refused.has('link.bib')).toBe(true);
    expect(d.list('')).not.toContain('link.bib');
    expect(d.list('')).not.toContain('outdir');
    expect(d.list('outdir')).toBeNull();
  });

  it('through the VFS: /p/.. normalises to nothing readable', () => {
    const v = new vfs.Vfs({ project: new ConfinedDisk(project), jobname: 'doc' });
    const view = v.view();
    expect(view.read('/p/../outside/secret.bib')).toBeNull();
    expect(view.read(`/p/${'../'.repeat(8)}${outside.slice(1)}/secret.bib`)).toBeNull();
    expect(view.read('/p/link.bib')).toBeNull();
    expect(view.read('/p/refs.bib')).not.toBeNull();
  });

  it('tree paths resolve only inside the tree', () => {
    const trees = openTrees({ userTree: null });
    for (const t of trees.trees.filter((x) => x.index > 0)) {
      expect(t.source.read('../../../../../../etc/passwd')).toBeNull();
      expect(t.source.read('etc/passwd')).toBeNull();
    }
  });
});

describe('tools', () => {
  it('BibTeX inputs named in the .aux never leave the project', () => {
    expect(projectRelative('../outside/secret')).toBeNull();
    expect(projectRelative('/etc/passwd')).toBeNull();
    expect(projectRelative('~/secret')).toBeNull();
    expect(projectRelative('C:/x')).toBeNull();
    expect(projectRelative('sub/refs')).toBe('/p/sub/refs');
    // The fingerprint does not read what the .aux points at outside.
    const v = new vfs.Vfs({ project: new ConfinedDisk(project), jobname: 'doc' });
    const gen = generation.Generation.empty().withChanges([['/p/doc.aux', enc.encode(`\\citation{*}\n\\bibdata{${outside}/secret}\n\\bibstyle{plain}\n`)]]);
    expect(bibtexFingerprint({ ...v.view(gen), jobname: 'doc' })).not.toBeNull();
  });

  const wasm = WasmTools.locate();
  it.runIf(wasm !== null)('BibTeX in wasm cannot open files outside /p and the trees', async () => {
    const trees = openTrees({ userTree: null });
    const v = new vfs.Vfs({ project: new ConfinedDisk(project), trees: trees.sources, treeFingerprints: trees.fingerprints, jobname: 'doc' });
    for (const target of [`${outside}/secret`, '../outside/secret', 'link', 'outdir/secret']) {
      const gen = generation.Generation.empty().withChanges([['/p/doc.aux', enc.encode(`\\citation{*}\n\\bibdata{${target}}\n\\bibstyle{plain}\n`)]]);
      const ctx = { ...v.view(gen), jobname: 'doc' };
      const r = await bibtexTool({ wasm: wasm! }).run(ctx);
      const out = new Map(generation.outputsOf(r));
      const all = [...out.values()].map((b) => (b ? dec.decode(b) : '')).join('\n');
      expect(all, target).not.toContain('TOP SECRET');
      expect(all, target).toMatch(/I couldn't open database file/);
      for (const p of out.keys()) expect(p.startsWith('/p/'), p).toBe(true);
    }
  });

  it('native scratch directories: inputs cannot be placed outside, links are not taken back', () => {
    expect(() => runNativeSync({ grant: nativeProgramsGrant({ nativePrograms: true }), program: '/bin/sh', args: ['-c', 'true'], files: new Map([['../evil', enc.encode('x')]]) })).toThrow(/outside the scratch/);
    expect(() => runNativeSync({ grant: nativeProgramsGrant({ nativePrograms: true }), program: '/bin/sh', args: ['-c', 'true'], files: new Map([['/abs', enc.encode('x')]]) })).toThrow(/outside the scratch/);
    const r = runNativeSync({ grant: nativeProgramsGrant({ nativePrograms: true }), program: '/bin/sh', args: ['-c', `ln -s ${outside}/secret.bib s.bib; ln -s ${outside} d; echo ok > fine.txt`], files: new Map(), scratchParent: tmp });
    expect([...r.outputs.keys()]).toEqual(['fine.txt']);
    expect(r.refused.length).toBe(2);
  });
});

describe('restricted shell escape', () => {
  const policy = { level: 'restricted' as const, requested: 'restricted' as const, commands: ['bibtex', 'makeindex', 'kpsewhich'] };
  it('refuses .., absolute and home paths in every argument position', () => {
    for (const c of [
      'bibtex ../outside/secret',
      `bibtex ${outside}/secret`,
      'makeindex -o ../x.ind doc.idx',
      'makeindex -o/abs/x.ind doc.idx',
      'makeindex -t ~/x.ilg doc.idx',
      'makeindex sub/../../x.idx',
      'makeindex C:/x.idx',
      'kpsewhich ../../etc/passwd',
    ]) {
      expect(decide(c, policy), c).toMatchObject({ allow: false, reason: 'unsafe-argument' });
    }
    expect(decide('makeindex -o sub/doc.ind sub/doc.idx', policy).allow).toBe(true);
  });
});
