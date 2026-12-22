/**
 * The LuaHBTeX gate: tfluahbtex (LuaHBTeX with TeXforge's patches, engines/scripts/build-luatex.sh
 * luahbtex) against LuaHBTeX built natively from the same pinned source (mp-tikz-wasm's
 * scripts/native-luahbtex.sh: vendor/native-luahbtex/texk/web2c/luahbtex in a built checkout of
 * its branch luahbtex-2, MPTIKZ_DIR; or TF_LUAHBTEX_NATIVE). The PDFs must be the same bytes, with
 * the hooks off (mode 0) and on (line input, clock, diagnostics), on made-up documents: fontspec's
 * `Renderer=HarfBuzz` with EB Garamond's features, Arabic (Amiri) and Devanagari (Shobhika), both
 * fonts TeX Live ships (copied from the installed TeX Live into the job's folder, as a user's own
 * font would be), and a document without HarfBuzz. The Devanagari pages must differ from the same
 * text shaped by luaotfload's own shaper (`Renderer=Node`): the check that HarfBuzz did the shaping.
 *
 * Both sides read mp-tikz-wasm's tree (build/texmf), each with a lualatex.fmt it dumps itself as
 * TeX Live's fmtutil.cnf does (`lualatex luahbtex language.dat lualatex.ini`); both see the clock
 * fixed at SDE in UTC (SOURCE_DATE_EPOCH and FORCE_SOURCE_DATE natively; tf.now or Engine's
 * hostClock here). Each document suppresses the trailer's /ID (\pdfvariable suppressoptionalinfo
 * 512), which LuaTeX hashes from the time and the working directory: the native job runs in a
 * folder of the host, ours in /p. Only the PDFs are compared: the logs name the folders.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { Engine, TfMode, defaultEngineDir } from '../src/index.ts';
import type { Files } from './helpers.ts';
import { MPTIKZ, SDE, TEXMF } from './helpers.ts';
import { FMT_ARGS, LANGUAGE_DAT, LUA_ENV, LUA_LOCK_WAIT_MS, gcNow, lockLuaTests, luaArgs, newLuaFs, unlockLuaTests } from './luatex-helpers.ts';

const NATIVE = process.env.TF_LUAHBTEX_NATIVE ?? path.join(MPTIKZ, 'vendor/native-luahbtex/texk/web2c/luahbtex');
const haveNative = fs.existsSync(NATIVE) && fs.existsSync(path.join(TEXMF, 'tex/latex/tex-ini-files/lualatex.ini'));
const haveEngine = fs.existsSync(path.join(defaultEngineDir(), 'tfluahbtex.wasm'));
const HOOKS = TfMode.LINES | TfMode.CLOCK | TfMode.DIAG;

function tryRun(cmd: string, args: string[]): string | null {
  try {
    return execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return null;
  }
}

/** The installed TeX Live's fonts this gate copies (read only): Amiri and Shobhika, both OFL. */
const TLDIST = tryRun('kpsewhich', ['-var-value', 'TEXMFDIST']);
const FONTS = {
  amiri: TLDIST ? path.join(TLDIST, 'fonts/truetype/public/amiri/Amiri-Regular.ttf') : '',
  shobhika: TLDIST ? path.join(TLDIST, 'fonts/opentype/public/shobhika/Shobhika-Regular.otf') : '',
};
const haveFonts = Object.values(FONTS).every((f) => f && fs.existsSync(f));
const havePdftoppm = tryRun('/bin/sh', ['-c', 'command -v pdftoppm']) !== null;

const HEAD = '\\pdfvariable suppressoptionalinfo 512\n\\documentclass{article}\n\\usepackage{fontspec}\n';
const DEVANAGARI =
  'संयुक्ताक्षर जैसे क्ष, त्र, ज्ञ और श्र को ठीक आकार देना कठिन काम है। किताब, प्रार्थना, कर्म, द्विवेदी, शुद्ध, स्त्री, ट्रक और कृष्ण।\n\n' +
  'यह अनुच्छेद केवल परीक्षण के लिए लिखा गया है, ताकि रेफ, मात्राएँ और आधे अक्षर सब एक साथ दिखें।\n';

/** The documents: made up for this gate. `fonts`: the TeX Live fonts copied beside the job. */
const DOCS: Record<string, { tex: string; fonts: (keyof typeof FONTS)[] }> = {
  'harf-latin': {
    tex:
      HEAD +
      '\\setmainfont{EBGaramond-Regular.otf}[Renderer=HarfBuzz, Numbers=OldStyle, ItalicFont=EBGaramond-Italic.otf]\n\\begin{document}\n' +
      'An office affair in a fjord, shaped by HarfBuzz: ff, fi, fl, ffi, ffl; figures 1234567890. \\textsc{Small Capitals}, \\emph{some italic, with its own ligatures}.\n\n' +
      '{\\addfontfeatures{Numbers=Lining, Letters=UppercaseSmallCaps}LINING 2026 AND SMALL CAPITALS}\n\\end{document}\n',
    fonts: [],
  },
  'harf-arabic': {
    tex:
      HEAD +
      '\\setmainfont{Amiri-Regular.ttf}[Renderer=HarfBuzz, Script=Arabic]\n\\begin{document}\n\\pardir TRT\\textdir TRT\n' +
      'النص العربي يحتاج إلى تشكيل الحروف، فكل حرف يتغير شكله بحسب موضعه في الكلمة: في أولها ووسطها وآخرها.\n\n' +
      'هذه فقرة ثانية مكتوبة للاختبار فقط، وفيها لام ألف: لا، وأرقام ١٢٣٤٥.\n\\end{document}\n',
    fonts: ['amiri'],
  },
  'harf-devanagari': {
    tex: HEAD + '\\setmainfont{Shobhika-Regular.otf}[Renderer=HarfBuzz, Script=Devanagari]\n\\begin{document}\n' + DEVANAGARI + '\\end{document}\n',
    fonts: ['shobhika'],
  },
  'node-devanagari': {
    tex: HEAD + '\\setmainfont{Shobhika-Regular.otf}[Renderer=Node, Script=Devanagari]\n\\begin{document}\n' + DEVANAGARI + '\\end{document}\n',
    fonts: ['shobhika'],
  },
  'no-harfbuzz': {
    tex:
      '\\pdfvariable suppressoptionalinfo 512\n\\documentclass{article}\n\\usepackage{amsmath}\n\\begin{document}\n\\section{Latin Modern}\n' +
      'No HarfBuzz here: the default fonts, shaped by luaotfload. Efficient office affairs in a fjord. \\[ \\int_0^1 x^2\\,dx = \\frac13 \\]\n\\end{document}\n',
    fonts: [],
  },
};

/** Where this file's work goes: a fresh folder under the system's temporary folder. */
const WORK = fs.mkdtempSync(path.join(os.tmpdir(), 'texforge-luahbtex-gate-'));
const NV = path.join(WORK, 'native');

/** The native side's tree: build/texmf through a texmf.cnf with host paths, as mp-tikz-wasm's gate. */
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
  fs.copyFileSync(LANGUAGE_DAT, path.join(NV, 'fmt/language.dat'));
  try {
    execFileSync(NATIVE, FMT_ARGS, { cwd: path.join(NV, 'fmt'), env, stdio: 'ignore', timeout: 300_000 });
  } catch {
    // its status is judged by the format it leaves
  }
  const fmt = path.join(NV, 'fmt/lualatex.fmt');
  if (!fs.existsSync(fmt)) throw new Error(`the native luahbtex dumped no lualatex.fmt (${NV}/fmt/lualatex.log)`);
  return { env, fmt };
}

function nativeRun(name: string, files: Files, n: { env: NodeJS.ProcessEnv; fmt: string }): Uint8Array | null {
  const dir = path.join(NV, `job-${name}`);
  fs.mkdirSync(dir, { recursive: true });
  for (const [f, d] of Object.entries(files)) fs.writeFileSync(path.join(dir, f), d);
  const args = luaArgs().map((a) => (a === '-fmt=lualatex' ? `-fmt=${n.fmt.replace(/\.fmt$/, '')}` : a));
  try {
    execFileSync(NATIVE, args, { cwd: dir, env: n.env, stdio: 'ignore', timeout: 300_000 });
  } catch {
    // a nonzero status: the PDF, if any, is still compared
  }
  const pdf = path.join(dir, 'doc.pdf');
  return fs.existsSync(pdf) ? fs.readFileSync(pdf) : null;
}

async function ourRun(files: Files, mode: number, vfiles: Map<string, Uint8Array>, args = luaArgs()): Promise<{ status: number; pdf: Uint8Array | undefined; outputs: Map<string, Uint8Array>; terminal: string[] }> {
  const dfs = newLuaFs(files, { luavar: null, vfiles });
  const e = await Engine.create({ kind: 'luatex', build: 'luahbtex', fs: dfs, env: LUA_ENV, now: SDE, mode, hostClock: SDE });
  const status = e.runWhole(args);
  const outputs = dfs.contents('/p');
  const terminal = e.terminal.slice();
  e.dispose();
  return { status, pdf: outputs.get('doc.pdf'), outputs, terminal };
}

function filesOf(name: string): Files {
  const d = DOCS[name]!;
  const files: Files = { 'doc.tex': d.tex };
  for (const f of d.fonts) files[path.basename(FONTS[f])] = fs.readFileSync(FONTS[f]);
  return files;
}

function firstPage(pdf: Uint8Array, tag: string): Buffer {
  const file = path.join(WORK, `${tag}.pdf`);
  fs.writeFileSync(file, pdf);
  execFileSync('pdftoppm', ['-r', '72', '-f', '1', '-l', '1', '-png', file, path.join(WORK, tag)]);
  const png = fs.readdirSync(WORK).find((f) => f.startsWith(`${tag}-`) && f.endsWith('.png'))!;
  return fs.readFileSync(path.join(WORK, png));
}

describe.skipIf(!haveEngine || !haveNative || !haveFonts)('tfluahbtex against native LuaHBTeX', () => {
  let native: { env: NodeJS.ProcessEnv; fmt: string };
  const vfiles = new Map<string, Uint8Array>();
  const pdfs = new Map<string, Uint8Array>();

  beforeAll(async () => {
    await lockLuaTests();
    native = nativeSetup();
    // Our lualatex.fmt, dumped by tfluahbtex in mode 0 with nothing at /v; found there as web2c/lualatex.fmt.
    const r = await ourRun({ 'language.dat': fs.readFileSync(LANGUAGE_DAT) }, 0, new Map(), FMT_ARGS);
    const fmt = r.outputs.get('lualatex.fmt');
    if (r.status !== 0 || !fmt) throw new Error(`tfluahbtex's lualatex.fmt: exit ${r.status}\n${r.terminal.slice(-20).join('\n')}`);
    vfiles.set('web2c/lualatex.fmt', fmt);
  }, LUA_LOCK_WAIT_MS);

  afterAll(() => {
    unlockLuaTests();
    fs.rmSync(WORK, { recursive: true, force: true });
  });

  test('the engine is LuaHBTeX, and its format holds luaharfbuzz', async () => {
    const r = await ourRun({ 'doc.tex': '\\documentclass{article}\\begin{document}\\directlua{texio.write_nl("log", "HB " .. require("luaharfbuzz").version())}\\end{document}\n' }, 0, vfiles);
    const log = new TextDecoder().decode(r.outputs.get('doc.log'));
    expect(log).toMatch(/^This is LuaHBTeX, Version 1\.21\.0/);
    expect(log).toContain('HB 10.2.0');
  });

  for (const name of Object.keys(DOCS)) {
    test(`${name}: the same PDF as native LuaHBTeX, hooks off and on`, async () => {
      const files = filesOf(name);
      const want = nativeRun(name, files, native);
      expect(want, `native LuaHBTeX wrote no PDF for ${name}`).not.toBeNull();
      for (const mode of [0, HOOKS]) {
        const r = await ourRun(files, mode, vfiles);
        expect(r.status, `${name}, mode ${mode}: exit ${r.status}\n${r.terminal.slice(-15).join('\n')}`).toBe(0);
        expect(r.pdf, `${name}, mode ${mode}: no PDF`).toBeDefined();
        expect(Buffer.from(r.pdf!).equals(Buffer.from(want!)), `${name}, mode ${mode}: ${r.pdf!.length} bytes, native ${want!.length}`).toBe(true);
        if (mode === 0) pdfs.set(name, r.pdf!);
        gcNow();
      }
    }, 600_000);
  }

  test.skipIf(!havePdftoppm)('Devanagari shaped by HarfBuzz is not what luaotfload\'s own shaper gives', () => {
    const harf = pdfs.get('harf-devanagari');
    const node = pdfs.get('node-devanagari');
    expect(harf && node).toBeTruthy();
    expect(firstPage(harf!, 'harf').equals(firstPage(node!, 'node'))).toBe(false);
  });
});
