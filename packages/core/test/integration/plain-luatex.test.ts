// Plain LuaTeX in the session (engines.ts `luatex`; session.ts `#ready`): tfluatex with TeX Live's
// `luatex.fmt`, from a fresh data folder. A document that never loads luaotfload runs at once, with
// nothing seeded; an edit is typeset from a checkpoint, and an error is reported at its line. A
// document that loads luaotfload makes the session seed plain LuaTeX's own cache tree (tfluatex's,
// never LuaLaTeX's), once, and typeset it again: its fonts are then found by name.
//
// LuaTeX instances are large: the file holds the LuaTeX test lock for its run, as luatex.test.ts.
// Skipped without tfluatex or a TeX Live with luatex.ini.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LUA_LOCK_WAIT_MS, lockLuaTests, unlockLuaTests } from '../../../engine-wasm/test/luatex-helpers.ts';
import { engineBuildId } from '../../src/host/format.ts';
import { LUATEX_VAR_MANIFEST, luaVarDir } from '../../src/host/luatex-var.ts';
import { defaultResources } from '../../src/host/resources.ts';
import type { SessionResources } from '../../src/host/resources.ts';
import { bundleDoc, openSession, pageText, which } from './session-driver.ts';
import type { Opened } from './session-driver.ts';

const base = defaultResources();
const haveEngine = fs.existsSync(path.join(base.engineDir, 'tfluatex.wasm'));
const haveTexLive = which('kpsewhich') !== null && which('luatex') !== null;
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'tf-plain-luatex-'));
/** A fresh data folder: no format, no cache tree. */
const resources: SessionResources = { ...base, dataDir: path.join(scratch, 'data') };

beforeAll(() => lockLuaTests(), LUA_LOCK_WAIT_MS);
afterAll(() => {
  unlockLuaTests();
  fs.rmSync(scratch, { recursive: true, force: true });
});

const errors = (o: Opened) => o.client.diagnostics.filter((d) => d.severity === 'error');
const statuses = (o: Opened) => o.messages.flatMap((m) => (m.type === 'status' && m.detail ? [m.detail] : []));
/** The text of each page the viewer has. */
const viewerTexts = (o: Opened) =>
  o.client.currentBundles().map((b) => {
    if (b.output.kind !== 'pdf-objects') throw new Error(`expected PDF objects, got ${b.output.kind}`);
    const doc = bundleDoc(b.output, o.shared);
    try {
      return pageText(doc, 0);
    } finally {
      doc.destroy();
    }
  });
const lineOf = (text: string, s: string) => text.slice(0, text.indexOf(s)).split('\n').length;

function project(name: string, text: string): string {
  const dir = path.join(scratch, name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'main.tex'), text);
  return dir;
}

const PLAIN = [
  '% A made-up plain LuaTeX document',
  '\\font\\big=cmbx12',
  '{\\big Plain LuaTeX}\\par',
  'Lua says \\directlua{tex.sprint(6 * 7)} and \\directlua{tex.sprint(string.upper("hello"))}.\\par',
  'Typed:\\par',
  'The last line of the document.\\par',
  '\\bye',
  '',
].join('\n');

describe.skipIf(!haveEngine || !haveTexLive)('plain LuaTeX from a fresh data folder', () => {
  it('runs on tfluatex with luatex.fmt and nothing seeded; an edit comes from a checkpoint; an error is at its line', { timeout: 600_000 }, async () => {
    const t0 = performance.now();
    const o = await openSession(project('plain', PLAIN), { cacheDir: scratch, engine: 'luatex', options: { resources } });
    console.log(`plain luatex: first open ${((performance.now() - t0) / 1000).toFixed(1)} s (${o.session.distribution?.tree.label}): ${statuses(o).join(' | ')}`);
    try {
      expect(o.client.phase, JSON.stringify(errors(o).slice(0, 3))).toBe('settled');
      expect(errors(o)).toEqual([]);
      expect(o.session.host!.build).toBe('luatex');
      expect(o.session.format?.name).toBe('luatex');
      expect(viewerTexts(o).join('\n')).toMatch(/Lua says 42 and HELLO\./);
      // No luaotfload, so no font cache prepared: the cache tree is there, unseeded
      expect(statuses(o).filter((s) => /font cache|font name database/.test(s))).toEqual([]);
      const dir = luaVarDir(resources, o.session.distribution!.tree, engineBuildId(resources.engineDir, 'luatex'));
      expect(fs.existsSync(dir)).toBe(true);
      expect(fs.existsSync(path.join(dir, LUATEX_VAR_MANIFEST))).toBe(false);

      // An edit: from a checkpoint, the page follows
      const restores = o.session.host!.totals.restores;
      const at = o.text('main.tex').indexOf('Typed:') + 'Typed:'.length;
      o.edit('main.tex', at, at, ' abc');
      await o.quiet();
      expect(o.client.phase).toBe('settled');
      expect(errors(o)).toEqual([]);
      expect(o.session.host!.totals.restores).toBeGreaterThan(restores);
      expect(viewerTexts(o).join('\n')).toMatch(/Typed: abc/);

      // An error, at the line it is on; and gone when it is taken out
      const line = lineOf(o.text('main.tex'), 'The last line');
      const bad = o.text('main.tex').indexOf('The last line');
      o.edit('main.tex', bad, bad, '\\nosuchmacro ');
      await o.quiet();
      const e = errors(o);
      expect(e.length, JSON.stringify(o.client.diagnostics)).toBeGreaterThan(0);
      expect(e[0]).toMatchObject({ file: 'main.tex', line });
      expect(e[0]!.message).toMatch(/Undefined control sequence/);
      o.edit('main.tex', bad, bad + '\\nosuchmacro '.length, '');
      await o.quiet();
      expect(errors(o)).toEqual([]);
      expect(o.client.violations).toEqual([]);
    } finally {
      o.session.dispose();
    }
  });

  it('a document that loads luaotfload seeds plain LuaTeX’s own cache tree once, then finds its fonts by name', { timeout: 900_000 }, async () => {
    const text = [
      '\\input luaotfload.sty',
      '\\font\\lm={name:Latin Modern Roman} at 11pt',
      '\\lm Latin Modern, found by its name: efficient offices.\\par',
      '\\bye',
      '',
    ].join('\n');
    const t0 = performance.now();
    const o = await openSession(project('otf', text), { cacheDir: scratch, engine: 'luatex', options: { resources } });
    console.log(`plain luatex with luaotfload: first open ${((performance.now() - t0) / 1000).toFixed(1)} s: ${statuses(o).join(' | ')}`);
    try {
      expect(o.client.phase, JSON.stringify(errors(o).slice(0, 3))).toBe('settled');
      expect(errors(o)).toEqual([]);
      const s = statuses(o);
      expect(s.some((x) => /^LuaTeX: preparing the font cache, once for this TeX distribution/.test(x)), s.join('\n')).toBe(true);
      expect(s.some((x) => /^LuaTeX: font cache ready in [\d.]+ s$/.test(x)), s.join('\n')).toBe(true);
      expect(viewerTexts(o).join('\n')).toMatch(/Latin Modern, found by its name/);
      const tree = o.session.distribution!.tree;
      const plain = luaVarDir(resources, tree, engineBuildId(resources.engineDir, 'luatex'));
      const latex = luaVarDir(resources, tree, engineBuildId(resources.engineDir, 'luahbtex'));
      expect(plain).not.toBe(latex);
      expect(JSON.parse(fs.readFileSync(path.join(plain, LUATEX_VAR_MANIFEST), 'utf8'))).toMatchObject({ engine: engineBuildId(resources.engineDir, 'luatex') });
      expect(fs.existsSync(latex)).toBe(false);
    } finally {
      o.session.dispose();
    }
    // A second session finds the tree seeded: no preparation, no restart
    const again = await openSession(path.join(scratch, 'otf'), { cacheDir: scratch, engine: 'luatex', options: { resources } });
    try {
      expect(again.client.phase).toBe('settled');
      expect(errors(again)).toEqual([]);
      expect(statuses(again).filter((x) => /preparing the font cache/.test(x))).toEqual([]);
    } finally {
      again.session.dispose();
    }
  });
});
