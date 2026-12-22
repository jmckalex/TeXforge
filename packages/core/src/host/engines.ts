/**
 * The engine a project names (OpenProject.engine), as what the session needs to run it: which
 * engine build, which format, its checkpoint budget and its writable cache tree. The one place
 * that knows them.
 *
 * LuaLaTeX runs on tfluahbtex, LuaHBTeX as TeX Live's (tree.ts `formatBuild`; kind `luatex`), with its
 * own format and luaotfload's cache tree (luatex-var.ts);
 * XeLaTeX and plain XeTeX on tfxetex with their formats and fontconfig's cache tree (xetex-var.ts).
 * `latex` is pdfTeX writing DVI with TeX Live's `latex.fmt`; its pages are made into PDF by dvips
 * and Ghostscript (dvips.ts), page by page in preview mode and whole for an export.
 * Plain LuaTeX (`luatex`) on tfluatex, as TeX Live's `luatex` runs on the `luatex` binary, with
 * TeX Live's `luatex.fmt` and a cache tree of its own, kept apart from LuaLaTeX's by the build
 * (luatex-var.ts; seeded only once a document loads luaotfload, session.ts `#ready`).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { EngineName } from '@texforge/protocol';
import type { EngineKind, FormatKind } from './tree.ts';

export interface EngineProfile {
  /** The protocol's name for it. */
  name: EngineName;
  /** The engine build: `tf<kind>.{mjs,wasm}` in SessionResources.engineDir. */
  kind: EngineKind;
  /** The format (format.ts `formatRecipe`). */
  format: FormatKind;
  /** The checkpoint store's cap in bytes (docs/06 §6, `checkpointAllowance`); undefined: the store's default. */
  checkpointBytes?: number;
  /**
   * The engine's writable cache tree `/v`: its place under the data directory (one directory per
   * engine build and trees below it, luatex-var.ts), or null when the engine writes none (pdfTeX).
   */
  cacheTree: string | null;
}

export type EngineChoice = { ok: true; profile: EngineProfile } | { ok: false; message: string };

const MiB = 1024 ** 2;

/**
 * The checkpoint store's cap for an engine on a machine with `totalmem` bytes of memory (docs/06
 * §6): a thirty-second of it for pdfTeX, at least 512 MiB and at most 2 GiB; a sixteenth for
 * LuaTeX and XeTeX, at least 512 MiB and at most 1 GiB. From 64 GB (pdfTeX) and 16 GB (LuaTeX,
 * XeTeX) of memory it is what every machine had before; with 8 GB, 512 MiB for each.
 *
 * Measured (book-300, 16 edits through the book): pdfTeX's checkpoints stay under 100 MiB, so its
 * smaller cap costs nothing. LuaLaTeX's with an OpenType family fill 1 GiB on the same book: the
 * first checkpoint (the instance after the preamble, about 300 MiB) cannot go, and the pages'
 * checkpoints are large (Lua's collector dirties much of the memory). Under 512 MiB few of them
 * stay, and an edit there is typeset again from the start of the document: 7 s to settle and
 * 0.5 s to its first page instead of 4 s and 30 ms, for 1.6 GB instead of 2.15 GB at the peak.
 * A document of a few dozen pages keeps its checkpoints under 512 MiB and loses nothing.
 * `TEXFORGE_CHECKPOINT_MB` sets it (measurements).
 */
export function checkpointAllowance(kind: EngineKind, totalmem: number = os.totalmem(), env: Readonly<Record<string, string | undefined>> = process.env): number {
  const set = Number(env.TEXFORGE_CHECKPOINT_MB);
  if (env.TEXFORGE_CHECKPOINT_MB && Number.isFinite(set) && set > 0) return Math.round(set * MiB);
  const share = kind === 'pdftex' ? totalmem / 32 : totalmem / 16;
  const most = kind === 'pdftex' ? 2048 * MiB : 1024 * MiB;
  return Math.min(most, Math.max(512 * MiB, Math.floor(share / MiB) * MiB));
}

const PROFILES: Partial<Record<EngineName, EngineProfile>> = {
  pdflatex: { name: 'pdflatex', kind: 'pdftex', format: 'latex', checkpointBytes: checkpointAllowance('pdftex'), cacheTree: null },
  pdftex: { name: 'pdftex', kind: 'pdftex', format: 'plain', checkpointBytes: checkpointAllowance('pdftex'), cacheTree: null },
  // An instance is 128 MiB with Latin Modern and up to 650 MiB with large OpenType families
  // (docs/04 §10): the checkpoints get at most 1 GiB, half pdfTeX's most, so that the live
  // instance, a spare for an export and the store stay within about 2.5 GiB.
  lualatex: { name: 'lualatex', kind: 'luatex', format: 'lualatex', checkpointBytes: checkpointAllowance('luatex'), cacheTree: 'texmf-var/luatex' },
  luatex: { name: 'luatex', kind: 'luatex', format: 'luatex', checkpointBytes: checkpointAllowance('luatex'), cacheTree: 'texmf-var/luatex' },
  // XeTeX: fontconfig's cache tree (xetex-var.ts). An instance is 290 MiB after booting xelatex.fmt
  // (tables sized for Unicode, ICU's data) and about 360 MiB once fontconfig's list and a document's
  // fonts are in; the checkpoints of a 28-page fontspec document take 155-180 MiB in preview mode
  // (LuaLaTeX's of the same document 300 MiB beside a 221 MiB instance), most of it the first. They
  // get as much as LuaLaTeX's: at most 1 GiB, with the live instance and a spare for an export
  // about 1.8 GiB.
  xelatex: { name: 'xelatex', kind: 'xetex', format: 'xelatex', checkpointBytes: checkpointAllowance('xetex'), cacheTree: 'texmf-var/xetex' },
  xetex: { name: 'xetex', kind: 'xetex', format: 'xetex', checkpointBytes: checkpointAllowance('xetex'), cacheTree: 'texmf-var/xetex' },
  latex: { name: 'latex', kind: 'pdftex', format: 'dvilatex', checkpointBytes: checkpointAllowance('pdftex'), cacheTree: null },
};

const NOT_YET: Record<string, string> = {};

/** What runs a project that names `name`, or why nothing does. */
export function engineFor(name: EngineName | string): EngineChoice {
  const profile = PROFILES[name as EngineName];
  if (profile) return { ok: true, profile };
  const what = NOT_YET[name];
  if (what) {
    return {
      ok: false,
      message: `This project is typeset with ${what}, which the preview cannot run yet. It is not typeset with another engine in its place, since the result would differ. Choose LuaLaTeX or pdfLaTeX for the project to preview it now.`,
    };
  }
  return { ok: false, message: `The engine ${JSON.stringify(name)} is not one TeXforge knows (pdflatex, pdftex, lualatex, luatex, xelatex, xetex, latex).` };
}

/**
 * Whether an engine build has the preview mode. pdfTeX and LuaTeX always have. XeTeX's preview is
 * made by the xdvipdfmx linked into tfxetex, fed page by page (docs/04 §7.9, engines/src/tf_xdv.h);
 * a build linked with the stub says so in its manifest (`tfxetex.json`: `"xdv": "stub"`), and its
 * sessions run in the ordinary mode instead.
 */
export function enginePreviews(engineDir: string, kind: EngineKind): boolean {
  if (kind !== 'xetex') return true;
  const k = `${kind}:${engineDir}`;
  let v = previews.get(k);
  if (v === undefined) {
    try {
      const m = JSON.parse(fs.readFileSync(path.join(engineDir, `tf${kind}.json`), 'utf8')) as { xdv?: unknown };
      // A build linked with tf_xdv_probe.c (tests) hands the pages to JavaScript, not xdvipdfmx.
      v = typeof m.xdv === 'string' && m.xdv !== 'stub' && !m.xdv.includes('tf_xdv_probe');
    } catch {
      v = false;
    }
    previews.set(k, v);
  }
  return v;
}

const previews = new Map<string, boolean>();

/**
 * Whether the pdfTeX in `engineDir` hands each page shipped as DVI to the host in preview mode
 * (patch 0020, docs/04 §7.10): what the `latex` route's preview needs. From the build's record.
 */
export function engineHandsDvi(engineDir: string): boolean {
  let v = handsDvi.get(engineDir);
  if (v === undefined) {
    try {
      const m = JSON.parse(fs.readFileSync(path.join(engineDir, 'tfpdftex.json'), 'utf8')) as { patches?: unknown };
      v = Array.isArray(m.patches) && m.patches.some((p) => typeof p === 'string' && p.startsWith('0020-'));
    } catch {
      v = false;
    }
    handsDvi.set(engineDir, v);
  }
  return v;
}

const handsDvi = new Map<string, boolean>();
