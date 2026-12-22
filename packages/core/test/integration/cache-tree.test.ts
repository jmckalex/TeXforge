// The cache tree /v is written only by preparation jobs (docs/04 §10). For each engine and route,
// a made-up document writes a marker file under /v; afterwards nothing new or changed is on disk
// in the cache folders, and a second project's session sees the cache as the preparation left it.
// Where the engine has Lua, the document reads its marker back in the same run, so the write was
// made (into the session's own view) and not refused.
//
// A data folder of its own, with the shared test data's formats and cache trees copied in (cloned
// where the file system can), so that no other test's preparation writes in it meanwhile.
// LuaTeX instances are large: the file holds the LuaTeX test lock, as luatex.test.ts.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { EngineName, SessionMessage } from '@texforge/protocol';
import { Errno } from '@texforge/protocol';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LUA_LOCK_WAIT_MS, lockLuaTests, unlockLuaTests } from '../../../engine-wasm/test/luatex-helpers.ts';
import type { CacheWatch } from '../../src/host/luatex-var.ts';
import { defaultResources } from '../../src/host/resources.ts';
import type { SessionResources } from '../../src/host/resources.ts';
import { Session } from '../../src/session/session.ts';
import type { OverlayDisk } from '../../src/vfs/disk.ts';
import { openSession, which } from './session-driver.ts';
import type { Opened } from './session-driver.ts';

const base = defaultResources();
const has = (f: string) => fs.existsSync(path.join(base.engineDir, f));
const texLive = which('kpsewhich') !== null;
const contextTrees = fs.existsSync('/usr/local/texlive/2025/texmf-dist/tex/context/base/mkxl/cont-en.mkxl');
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'tf-cache-tree-'));
const resources: SessionResources = { ...base, dataDir: path.join(scratch, 'data') };
const cacheDir = path.join(scratch, 'typeset');
const enc = new TextEncoder();

beforeAll(async () => {
  await lockLuaTests();
  fs.mkdirSync(resources.dataDir, { recursive: true });
  for (const d of ['texmf-local', 'texmf-var/formats', 'texmf-var/luatex', 'texmf-var/xetex']) {
    const from = path.join(base.dataDir, d);
    if (fs.existsSync(from)) fs.cpSync(from, path.join(resources.dataDir, d), { recursive: true, mode: fs.constants.COPYFILE_FICLONE });
  }
}, LUA_LOCK_WAIT_MS);
afterAll(() => {
  unlockLuaTests();
  fs.rmSync(scratch, { recursive: true, force: true });
});

/** Every file of the cache folders: its size and time. */
function cacheFolders(): Map<string, string> {
  const out = new Map<string, string>();
  const walk = (dir: string, rel: string) => {
    let names: string[];
    try {
      names = fs.readdirSync(dir);
    } catch {
      return;
    }
    for (const n of names) {
      const p = path.join(dir, n);
      const st = fs.lstatSync(p);
      if (st.isDirectory()) walk(p, `${rel}${n}/`);
      else out.set(`${rel}${n}`, `${st.size}:${st.mtimeMs}:${st.ino}`);
    }
  };
  for (const d of ['luatex', 'xetex', 'context']) walk(path.join(resources.dataDir, 'texmf-var', d), `${d}/`);
  return out;
}

/** Any file whose name starts `tf-marker` under the scratch folder (data, projects). */
function markersOnDisk(): string[] {
  return (fs.readdirSync(scratch, { recursive: true }) as string[]).filter((p) => path.basename(p).startsWith('tf-marker'));
}

let projects = 0;
function project(main: string, folders: string[] = []): string {
  const dir = path.join(scratch, `p${++projects}`);
  fs.mkdirSync(dir, { recursive: true });
  for (const f of folders) fs.mkdirSync(path.join(dir, f), { recursive: true });
  fs.writeFileSync(path.join(dir, 'main.tex'), main);
  return dir;
}

/** Lua (in `\directlua`) that writes `marker` to `file` (a Lua expression) and reads it back; an undefined control sequence if it was not read back. */
const writeMarker = (file: string) =>
  `\\directlua{local p = ${file} local f = io.open(p, "w") if f then f:write("marker") f:close() end ` +
  `local g = io.open(p, "r") local s = g and g:read("*a") if g then g:close() end ` +
  `if not (s == "marker") then tex.print(string.char(92) .. "tfmarkernotreadback") end}`;
/** Lua that makes an undefined control sequence if `file` is there. */
const noMarker = (file: string) => `\\directlua{local g = io.open(${file}, "r") if g then g:close() tex.print(string.char(92) .. "tfmarkerfound") end}`;
/** TeX's own write, refused by kpathsea's openout_any = p before the file system hears of it. */
const OPENOUT = '\\newwrite\\tfmarker\\immediate\\openout\\tfmarker=/v/tf-marker.txt \\immediate\\write\\tfmarker{marker}\\immediate\\closeout\\tfmarker\n';

const latexDoc = (pre: string, body = 'Marker.') => `\\documentclass{article}\n${pre}\n\\begin{document}\n${body}\n\\end{document}\n`;
const errors = (o: Opened) => o.client.diagnostics.filter((d) => d.severity === 'error').map((d) => d.message);
/** The session's own writes to the cache tree (Session.cache: CacheWatch over OverlayDisk). */
const ownWrites = (o: Opened) => ((o.session.cache as CacheWatch).base as OverlayDisk).written;

async function opened(main: string, engine: EngineName, extra: { folders?: string[]; settings?: Parameters<typeof openSession>[1]['settings']; options?: Parameters<typeof openSession>[1]['options'] } = {}): Promise<Opened> {
  return openSession(project(main, extra.folders), { cacheDir, engine, ...(extra.settings ? { settings: extra.settings } : {}), options: { resources, ...extra.options } });
}

/** The preparation an engine needs, made by opening a document that writes nothing. */
async function prepared(engine: EngineName, main: string): Promise<void> {
  const o = await opened(main, engine);
  o.session.dispose();
}

describe.skipIf(!texLive)('the cache tree is written only by preparation jobs', () => {
  it.skipIf(!has('tfpdftex.wasm'))('pdfLaTeX: no cache tree at all; a write there is refused', { timeout: 300_000 }, async () => {
    await prepared('pdflatex', latexDoc(''));
    const before = cacheFolders();
    const o = await opened(latexDoc(OPENOUT), 'pdflatex');
    try {
      expect(o.session.cache).toBeNull();
      const vfs = o.session.host!.vfs;
      expect(vfs.open('/v/tf-marker.txt', { read: false, write: true, create: true, truncate: true, append: false })).toBe(-Errno.EROFS);
    } finally {
      o.session.dispose();
    }
    expect(markersOnDisk()).toEqual([]);
    expect(cacheFolders()).toEqual(before);
  });

  it.skipIf(!has('tfxetex.wasm'))("XeLaTeX: a write to /v stays in the session's view", { timeout: 600_000 }, async () => {
    await prepared('xelatex', latexDoc(''));
    const before = cacheFolders();
    const o = await opened(latexDoc(OPENOUT), 'xelatex');
    try {
      // As the engine's file system writes a file: open, write, close.
      const vfs = o.session.host!.vfs;
      const h = vfs.open('/v/tf-marker.txt', { read: false, write: true, create: true, truncate: true, append: false });
      expect(h).toBeGreaterThanOrEqual(0);
      expect(vfs.write(h, enc.encode('marker'), 0)).toBe(6);
      vfs.close(h);
      expect(o.session.cache!.read('tf-marker.txt')).toEqual(enc.encode('marker'));
    } finally {
      o.session.dispose();
    }
    expect(markersOnDisk()).toEqual([]);
    expect(cacheFolders()).toEqual(before);
    const other = await opened(latexDoc(''), 'xelatex');
    try {
      expect(other.session.cache!.stat('tf-marker.txt')).toBeNull();
    } finally {
      other.session.dispose();
    }
    expect(cacheFolders()).toEqual(before);
  });

  it.skipIf(!has('tfluahbtex.wasm'))('LuaLaTeX: the runs, the export and a TikZ figure job write only the session’s view', { timeout: 900_000 }, async () => {
    await prepared('lualatex', latexDoc(''));
    const before = cacheFolders();
    const file = '"/v/texmf-var/tf-marker-" .. (string.gsub(tex.jobname, "/", "-")) .. ".txt"';
    const doc = latexDoc(`\\usepackage{tikz}\n\\usetikzlibrary{external}\n\\tikzexternalize[prefix=figures/]\n${writeMarker(file)}`, 'Marker.\n\\begin{tikzpicture}\\draw (0,0) circle (1cm);\\end{tikzpicture}');
    const o = await opened(doc, 'lualatex', { folders: ['figures'], settings: { shellEscape: 'restricted' }, options: { figureMode: 'wait' } });
    try {
      expect(errors(o)).toEqual([]);
      expect(o.session.figures!.jobsRun).toBe(1);
      const own = ownWrites(o);
      expect(own).toContain('texmf-var/tf-marker-main.txt');
      expect(own.some((p) => /^texmf-var\/tf-marker-figures-.+\.txt$/.test(p))).toBe(true);
      const r = await o.request({ type: 'export', to: path.join(scratch, 'out.pdf'), engine: 'wasm', id: 1 }, 'export', 1);
      expect(r.ok, JSON.stringify(r)).toBe(true);
    } finally {
      o.session.dispose();
    }
    expect(markersOnDisk()).toEqual([]);
    expect(cacheFolders()).toEqual(before);
    const other = await opened(latexDoc(noMarker('"/v/texmf-var/tf-marker-main.txt"')), 'lualatex');
    try {
      expect(errors(other)).toEqual([]);
      expect(other.session.cache!.stat('texmf-var/tf-marker-main.txt')).toBeNull();
    } finally {
      other.session.dispose();
    }
    expect(cacheFolders()).toEqual(before);
  });

  it.skipIf(!has('tfluatex.wasm'))('plain LuaTeX: the same', { timeout: 600_000 }, async () => {
    await prepared('luatex', 'Hello\n\\bye\n');
    const before = cacheFolders();
    const o = await opened(`${writeMarker('"/v/texmf-var/tf-marker.txt"')}\nMarker\n\\bye\n`, 'luatex');
    try {
      expect(errors(o)).toEqual([]);
      expect(ownWrites(o)).toContain('texmf-var/tf-marker.txt');
    } finally {
      o.session.dispose();
    }
    expect(markersOnDisk()).toEqual([]);
    expect(cacheFolders()).toEqual(before);
    const other = await opened(`${noMarker('"/v/texmf-var/tf-marker.txt"')}\nHello\n\\bye\n`, 'luatex');
    try {
      expect(errors(other)).toEqual([]);
    } finally {
      other.session.dispose();
    }
    expect(cacheFolders()).toEqual(before);
  });

  describe.skipIf(!has('tfluametatex.wasm') || !contextTrees).each([
    ['whole runs', '0'],
    ['live', '1'],
  ])('ConTeXt, %s', (_name, live) => {
    async function context(main: string): Promise<{ errors: string[]; dispose(): void }> {
      const was = process.env.TEXFORGE_CONTEXT_LIVE;
      process.env.TEXFORGE_CONTEXT_LIVE = live;
      const msgs: SessionMessage[] = [];
      const session = new Session({ emit: (m) => void msgs.push(m), cacheDir }, { resources });
      try {
        session.receive({ type: 'open', root: project(main), main: 'main.tex', engine: 'context', settings: { shellEscape: 'off', bibliography: 'auto', date: { fixed: 1735732800 } } });
        await session.idle();
      } finally {
        if (was === undefined) delete process.env.TEXFORGE_CONTEXT_LIVE;
        else process.env.TEXFORGE_CONTEXT_LIVE = was;
      }
      const d = msgs.filter((m) => m.type === 'diagnostics').at(-1);
      const status = msgs.filter((m) => m.type === 'status').at(-1);
      expect(status).toMatchObject({ phase: 'settled' });
      return { errors: d?.type === 'diagnostics' ? d.items.filter((x) => x.severity === 'error').map((x) => x.message) : [], dispose: () => session.dispose() };
    }
    const doc = (lua: string) => `${lua}\n\\starttext\nMarker.\n\\stoptext\n`;

    it('the runs write only the session’s view', { timeout: 600_000 }, async () => {
      (await context(doc(''))).dispose();
      const before = cacheFolders();
      const o = await context(doc(writeMarker('"/v/cache/tf-marker.txt"')));
      o.dispose();
      expect(o.errors).toEqual([]);
      expect(markersOnDisk()).toEqual([]);
      expect(cacheFolders()).toEqual(before);
      const other = await context(doc(noMarker('"/v/cache/tf-marker.txt"')));
      other.dispose();
      expect(other.errors).toEqual([]);
      expect(cacheFolders()).toEqual(before);
      // The check itself: a marker that cannot be written (no such folder) is an error.
      const control = await context(doc(writeMarker('"/v/no-such-folder/tf-marker.txt"')));
      control.dispose();
      expect(control.errors).toContain('Undefined control sequence');
    });
  });
});
