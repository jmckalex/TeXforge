/**
 * The plain LuaTeX gate: tfluatex (LuaTeX with TeXforge's patches) running TeX Live's plain
 * `luatex.fmt` against LuaTeX built natively from the same pinned source (mp-tikz-wasm's native
 * build: vendor/native-build/texk/web2c/luatex in a built checkout, MPTIKZ_DIR; or
 * TF_LUATEX_NATIVE). The PDFs must be the same bytes, with the hooks off (mode 0) and on (line
 * input, clock, diagnostics), on made-up plain documents: Computer Modern with mathematics and a
 * footnote over two pages, Lua through `\directlua` (a computed table, a callback that changes the
 * glyphs of a paragraph, `\latelua`), and an OpenType font loaded through luaotfload (EB Garamond
 * with its old-style figures and ligatures, Latin Modern by name).
 *
 * Both sides read mp-tikz-wasm's tree (build/texmf), each with a luatex.fmt it dumps itself as TeX
 * Live's fmtutil.cnf does (`luatex luatex language.def,language.dat.lua luatex.ini`; the arguments
 * are core's format.ts `formatRecipe('luatex')`); both see the clock fixed at SDE in UTC. Each
 * document suppresses the trailer's /ID (\pdfvariable suppressoptionalinfo 512), which LuaTeX
 * hashes from the time and the working directory. Only the PDFs are compared: the logs name the
 * folders.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { Engine, TfMode, defaultEngineDir } from '../src/index.ts';
import type { Files } from './helpers.ts';
import { MPTIKZ, SDE, TEXMF } from './helpers.ts';
import { LUA_ENV, LUA_LOCK_WAIT_MS, gcNow, lockLuaTests, newLuaFs, unlockLuaTests } from './luatex-helpers.ts';

const NATIVE = process.env.TF_LUATEX_NATIVE ?? path.join(MPTIKZ, 'vendor/native-build/texk/web2c/luatex');
const haveNative = fs.existsSync(NATIVE) && fs.existsSync(path.join(TEXMF, 'tex/generic/tex-ini-files/luatex.ini'));
const haveEngine = fs.existsSync(path.join(defaultEngineDir(), 'tfluatex.wasm'));
const HOOKS = TfMode.LINES | TfMode.CLOCK | TfMode.DIAG;

/** TeX Live's fmtutil.cnf line for luatex, as core's format.ts builds it. */
const FMT = ['-ini', '-jobname=luatex', '-progname=luatex', '-interaction=nonstopmode', '--utc', 'luatex.ini'];
/** A document under plain LuaTeX, as core's engineArgs gives it for the `luatex` format. */
const ARGS = ['-fmt=luatex', '-progname=luatex', '-interaction=nonstopmode', '--utc', '-output-format=pdf', '-jobname=doc', 'doc.tex'];

const HEAD = '\\pdfvariable suppressoptionalinfo 512\n';
const PROSE =
  'Plain TeX under LuaTeX: the macros of Knuth and e-TeX, with Lua beside them. Efficient office affairs ' +
  'in a fjord, with ligatures ff, fi, fl, ffi and ffl, and enough words for the paragraph to be broken into ' +
  'several lines with real interword glue between them.\n\n';

/** The documents: made up for this gate. */
const DOCS: Record<string, string> = {
  'cm-maths':
    HEAD +
    '\\centerline{\\bf A plain document}\\medskip\n' +
    PROSE.repeat(3) +
    'A footnote\\footnote*{Set at the foot of the page, as plain.tex sets it.} and some mathematics:\n' +
    '$$\\int_0^1 x^2\\,dx = {1\\over 3}, \\qquad \\sum_{k=1}^n k = {n(n+1)\\over 2}.\\eqno(1)$$\n' +
    PROSE.repeat(8) +
    '\\vfill\\eject\n{\\it A second page,} in italic, then {\\tt typewriter} and {\\sl slanted}.\n\\bye\n',
  directlua:
    HEAD +
    // No % (TeX's comment), ~ (plain's tie, active) or ^ (a superscript outside mathematics) in the Lua.
    'Squares, computed by Lua: \\directlua{for i = 1, 12 do tex.sprint(i .. " squared is " .. i * i .. (i < 12 and "; " or ".")) end}\n\n' +
    'Lua says $\\pi \\approx \\directlua{tex.sprint(math.floor(math.pi * 1000000 + 0.5) / 1000000)}$ and ' +
    'the format is \\directlua{tex.sprint(status.luatex_banner and "LuaTeX" or "?")}.\n\n' +
    '\\directlua{callback.register("pre_linebreak_filter", function(head) for n in node.traverse_id(node.id("glyph"), head) do if n.char == 101 then n.char = 69 end end return head end)}\n' +
    'Every letter e in this paragraph becomes a capital, by a callback written in Lua. ' + PROSE +
    '\\directlua{callback.register("pre_linebreak_filter", nil)}\n' +
    'And here the letters e are left as they were.\\latelua{texio.write_nl("log", "late Lua on page " .. tex.count[0])}\n\\bye\n',
  luaotfload:
    HEAD +
    // uncompressed, so that the fonts' names can be read in the PDF
    '\\pdfvariable compresslevel 0 \\pdfvariable objcompresslevel 0\n' +
    '\\input luaotfload.sty\n' +
    '\\font\\garamond={file:EBGaramond-Regular.otf:mode=node;+onum;+liga} at 11pt\n' +
    '\\font\\lm={name:Latin Modern Roman} at 10pt\n' +
    '\\garamond An OpenType font through luaotfload: office, affairs, fjord; old-style figures 1234567890.\\par\n' +
    '\\lm Latin Modern found by its name in luaotfload\'s database: efficient offices, 2026.\\par\n\\bye\n',
};

/** Where this file's work goes: a fresh folder under the system's temporary folder. */
const WORK = fs.mkdtempSync(path.join(os.tmpdir(), 'texforge-luatex-plain-gate-'));
const NV = path.join(WORK, 'native');

/** The native side's tree: build/texmf through a texmf.cnf with host paths, as the LuaHBTeX gate. */
function nativeSetup(): { env: NodeJS.ProcessEnv; fmt: string } {
  for (const d of ['cnf', 'var', 'local', 'home', 'fmt']) fs.mkdirSync(path.join(NV, d), { recursive: true });
  const cnf = fs
    .readFileSync(path.join(TEXMF, 'web2c/texmf.cnf'), 'utf8')
    .replace(/^(\w+\s*=\s*)\/texmf-var$/gm, `$1${NV}/var`)
    .replace(/^(\w+\s*=\s*)\/texmf-local$/gm, `$1${NV}/local`)
    .replace(/^(\w+\s*=\s*)\/home\/texmf$/gm, `$1${NV}/home`)
    .replace(/^(\w+\s*=\s*)\/texmf$/gm, `$1${TEXMF}`);
  fs.writeFileSync(path.join(NV, 'cnf/texmf.cnf'), cnf);
  const env = { PATH: process.env.PATH, HOME: path.join(NV, 'home'), LANG: 'C', TEXMFCNF: path.join(NV, 'cnf'), SOURCE_DATE_EPOCH: String(SDE), FORCE_SOURCE_DATE: '1' };
  try {
    execFileSync(NATIVE, FMT, { cwd: path.join(NV, 'fmt'), env, stdio: 'ignore', timeout: 300_000 });
  } catch {
    // its status is judged by the format it leaves
  }
  const fmt = path.join(NV, 'fmt/luatex.fmt');
  if (!fs.existsSync(fmt)) throw new Error(`the native luatex dumped no luatex.fmt (${NV}/fmt/luatex.log)`);
  return { env, fmt };
}

function nativeRun(name: string, files: Files, n: { env: NodeJS.ProcessEnv; fmt: string }): Uint8Array | null {
  const dir = path.join(NV, `job-${name}`);
  fs.mkdirSync(dir, { recursive: true });
  for (const [f, d] of Object.entries(files)) fs.writeFileSync(path.join(dir, f), d);
  const args = ARGS.map((a) => (a === '-fmt=luatex' ? `-fmt=${n.fmt.replace(/\.fmt$/, '')}` : a));
  try {
    execFileSync(NATIVE, args, { cwd: dir, env: n.env, stdio: 'ignore', timeout: 300_000 });
  } catch {
    // a nonzero status: the PDF, if any, is still compared
  }
  const pdf = path.join(dir, 'doc.pdf');
  return fs.existsSync(pdf) ? fs.readFileSync(pdf) : null;
}

async function ourRun(files: Files, mode: number, vfiles: Map<string, Uint8Array>, args = ARGS): Promise<{ status: number; pdf: Uint8Array | undefined; outputs: Map<string, Uint8Array>; terminal: string[] }> {
  const dfs = newLuaFs(files, { luavar: null, vfiles });
  const e = await Engine.create({ kind: 'luatex', build: 'luatex', fs: dfs, env: LUA_ENV, now: SDE, mode, hostClock: SDE });
  const status = e.runWhole(args);
  const outputs = dfs.contents('/p');
  const terminal = e.terminal.slice();
  e.dispose();
  return { status, pdf: outputs.get('doc.pdf'), outputs, terminal };
}

describe.skipIf(!haveEngine || !haveNative)('plain LuaTeX: tfluatex against native LuaTeX', () => {
  let native: { env: NodeJS.ProcessEnv; fmt: string };
  const vfiles = new Map<string, Uint8Array>();

  beforeAll(async () => {
    await lockLuaTests();
    native = nativeSetup();
    // Our luatex.fmt, dumped by tfluatex in mode 0 with nothing at /v; found there as web2c/luatex.fmt.
    const r = await ourRun({}, 0, new Map(), FMT);
    const fmt = r.outputs.get('luatex.fmt');
    if (r.status !== 0 || !fmt) throw new Error(`tfluatex's luatex.fmt: exit ${r.status}\n${r.terminal.slice(-20).join('\n')}`);
    vfiles.set('web2c/luatex.fmt', fmt);
  }, LUA_LOCK_WAIT_MS);

  afterAll(() => {
    unlockLuaTests();
    fs.rmSync(WORK, { recursive: true, force: true });
  });

  test('the engine is LuaTeX, not LuaHBTeX, and the format is plain (no LaTeX, no luaotfload until asked)', async () => {
    const r = await ourRun({ 'doc.tex': '\\directlua{texio.write_nl("log", "HB " .. tostring((pcall(require, "luaharfbuzz"))) .. ", LaTeX " .. tostring(token.is_defined("documentclass")) .. ", no fonts table " .. tostring(fonts == nil))}\\bye\n' }, 0, vfiles);
    const log = new TextDecoder().decode(r.outputs.get('doc.log'));
    expect(log).toMatch(/^This is LuaTeX, Version 1\.21\.0/);
    expect(log).toMatch(/format=luatex 2025\.1\.1/);
    expect(log).toContain('HB false, LaTeX false, no fonts table true');
  });

  for (const name of Object.keys(DOCS)) {
    test(`${name}: the same PDF as native LuaTeX, hooks off and on`, async () => {
      const files: Files = { 'doc.tex': DOCS[name]! };
      const want = nativeRun(name, files, native);
      expect(want, `native LuaTeX wrote no PDF for ${name}`).not.toBeNull();
      for (const mode of [0, HOOKS]) {
        const r = await ourRun(files, mode, vfiles);
        expect(r.status, `${name}, mode ${mode}: exit ${r.status}\n${r.terminal.slice(-15).join('\n')}`).toBe(0);
        expect(r.pdf, `${name}, mode ${mode}: no PDF`).toBeDefined();
        expect(Buffer.from(r.pdf!).equals(Buffer.from(want!)), `${name}, mode ${mode}: ${r.pdf!.length} bytes, native ${want!.length}`).toBe(true);
        if (name === 'luaotfload' && mode === 0) {
          // luaotfload did the work: both fonts are embedded, under their own names
          const text = Buffer.from(r.pdf!).toString('latin1');
          expect(text).toMatch(/EBGaramond/);
          expect(text).toMatch(/LMRoman10-Regular/);
        }
        gcNow();
      }
    }, 600_000);
  }
});
