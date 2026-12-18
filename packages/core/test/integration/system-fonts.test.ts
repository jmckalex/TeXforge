// The computer's fonts in LuaLaTeX (docs/10 §5): the system's font folders mounted after the TeX
// trees and named by OSFONTDIR, indexed by luaotfload with the trees' fonts, so that fontspec finds
// a font installed on the computer by family name, full name and PostScript name, collections
// (.ttc) included; and the names database brought up to date at the next open when a font is
// installed or removed.
//
// macOS only: the fonts used are ones every Mac has in /System/Library/Fonts; skipped where they
// are absent. Holds the LuaTeX test lock (LuaTeX instances are large).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LUA_LOCK_WAIT_MS, lockLuaTests, unlockLuaTests } from '../../../engine-wasm/test/luatex-helpers.ts';
import { openDistribution } from '../../src/host/distribution.ts';
import type { DistributionOptions } from '../../src/host/distribution.ts';
import { openSession } from './session-driver.ts';
import type { Opened } from './session-driver.ts';

const SYSTEM = '/System/Library/Fonts';
const HELVETICA_NEUE = path.join(SYSTEM, 'HelveticaNeue.ttc');
const MENLO = path.join(SYSTEM, 'Menlo.ttc');
const MONACO = path.join(SYSTEM, 'Monaco.ttf');
const haveMacFonts = [HELVETICA_NEUE, MENLO, MONACO].every((f) => fs.existsSync(f));

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'tf-system-fonts-'));
beforeAll(() => lockLuaTests(), LUA_LOCK_WAIT_MS);
afterAll(() => {
  fs.rmSync(scratch, { recursive: true, force: true });
  unlockLuaTests();
});

/** The fonts the settled pages use: the BaseFont names of the shared objects, without the subset tag. */
function baseFonts(o: Opened): string[] {
  const latin1 = new TextDecoder('latin1');
  const names = new Set<string>();
  for (const x of o.shared.values()) for (const m of latin1.decode(x.bytes).matchAll(/\/BaseFont\s*\/(?:[A-Z]{6}\+)?([^\s/<>[\]()]+)/g)) names.add(m[1]!);
  return [...names].sort();
}

function project(name: string, body: string): string {
  const dir = path.join(scratch, name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'main.tex'), `\\documentclass{article}\n\\usepackage{fontspec}\n${body}\n\\end{document}\n`);
  return dir;
}

const errors = (o: Opened) => o.client.diagnostics.filter((d) => d.severity === 'error');
const statuses = (o: Opened) => o.messages.flatMap((m) => (m.type === 'status' && m.detail ? [m.detail] : []));

describe.skipIf(!haveMacFonts)("the Mac's fonts in LuaLaTeX", () => {
  it('by family name (a .ttc collection), PostScript name and full name', { timeout: 900_000 }, async () => {
    const dir = project(
      'names',
      '\\setmainfont{Helvetica Neue}\n\\begin{document}\nHelvetica Neue, \\textbf{bold}.\n\n' +
        '{\\fontspec{Menlo-Regular}Menlo by its PostScript name.}\n\n{\\fontspec{Helvetica Neue Condensed Bold}By its full name.}',
    );
    const o = await openSession(dir, { cacheDir: scratch, engine: 'lualatex' });
    try {
      expect(o.client.phase, JSON.stringify(errors(o).slice(0, 3))).toBe('settled');
      expect(errors(o)).toEqual([]);
      const fonts = baseFonts(o);
      expect(fonts).toEqual(expect.arrayContaining(['HelveticaNeue', 'HelveticaNeue-Bold', 'Menlo-Regular', 'HelveticaNeue-CondensedBold']));
    } finally {
      o.session.dispose();
    }
  });

  it('a font installed or removed is found, or missing, at the next open (the names database brought up to date)', { timeout: 900_000 }, async () => {
    // A font folder of the test's own in place of the computer's: Monaco is not in it at first.
    const fonts = path.join(scratch, 'font-folder');
    fs.mkdirSync(fonts, { recursive: true });
    const distribution = (o: DistributionOptions) => openDistribution({ ...o, systemFonts: [fonts] });
    const dir = project('installed', '\\begin{document}\n{\\fontspec{Monaco}Monaco.}');
    const open = () => openSession(dir, { cacheDir: scratch, engine: 'lualatex', options: { distribution } });

    let o = await open();
    try {
      expect(errors(o).map((d) => d.message).join('\n')).toMatch(/Monaco/);
      expect(baseFonts(o)).not.toContain('Monaco');
    } finally {
      o.session.dispose();
    }

    fs.copyFileSync(MONACO, path.join(fonts, 'Monaco.ttf'));
    o = await open();
    try {
      expect(statuses(o).some((s) => /fonts have changed/.test(s)), JSON.stringify(statuses(o))).toBe(true);
      expect(o.client.phase).toBe('settled');
      expect(errors(o)).toEqual([]);
      expect(baseFonts(o)).toContain('Monaco');
    } finally {
      o.session.dispose();
    }

    // Unchanged: no update at the next open.
    o = await open();
    try {
      expect(statuses(o).some((s) => /fonts have changed/.test(s))).toBe(false);
      expect(errors(o)).toEqual([]);
    } finally {
      o.session.dispose();
    }

    fs.rmSync(path.join(fonts, 'Monaco.ttf'));
    o = await open();
    try {
      expect(statuses(o).some((s) => /fonts have changed/.test(s))).toBe(true);
      expect(errors(o).map((d) => d.message).join('\n')).toMatch(/Monaco/);
    } finally {
      o.session.dispose();
    }
  });
});
