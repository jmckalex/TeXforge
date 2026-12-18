/**
 * Fonts made from Metafont sources (docs/10 §1a): what TeX Live's `mktexpk` and `mktextfm` do when
 * a font exists only as Metafont source (`bbm10`, `eiadcr10`, the LH Cyrillic fonts), done with
 * Metafont and GFtoPK in WebAssembly (mp-tikz-wasm's `mf.wasm` and `gftopk.wasm`, run through
 * texdist's WasmTools over the TeX trees), into TeXforge's own font cache
 * (`<data>/texmf-var/fonts`), which the engines and dvips search after TeX Live's caches.
 *
 * - **What is run.** For a bitmap, mktexpk's: the mode is the one the program set if Metafont says
 *   it is a mode of the base resolution, else mktexpk's guess from that resolution (`ljfour` for
 *   600); the magnification is kpathsea's (`1+57/600` for 657 dpi at 600); then `mf \mode:=MODE;
 *   mag:=MAG; nonstopmode; input NAME` and `gftopk ./NAME.DPIgf NAME.DPIpk`. For metrics,
 *   mktextfm's: `ljfour` at 600 dpi, magnification 1; the TFM, and the bitmap it makes on the way.
 *   A font with no `.mf` file of its own gets the driver mktexmf would write (metafont.ts
 *   `mfDriver`), in Metafont's working directory.
 * - **Where it goes.** As mktexnam puts it with TeX Live's `varfonts`: `pk/<mode>/<supplier>/
 *   <typeface>/<name>.<dpi>pk` and `tfm/<supplier>/<typeface>/<name>.tfm`, written whole beside
 *   their place and renamed into it, never over a file already there.
 * - **The same bytes.** Metafont's date is pinned (SOURCE_DATE_EPOCH 2025-01-01, as mp-tikz-wasm
 *   gates it), so the GF file's comment, which GFtoPK copies into the PK file, is always
 *   "METAFONT output 2025.01.01:0000"; with that date TeX Live's mktexpk makes the same file.
 * - **The base.** Every run loads the prebuilt plain base with `modes.mf` (`metafont/mf.base`
 *   beside the modules, dumped by mp-tikz-wasm from TeX Live's files as fmtutil dumps it), placed in
 *   the working directory, which MFBASES names.
 * - **The trees.** Metafont reads the trees whole (the engines' ls-R leave fonts/source out) but
 *   its ls-R keep only `metafont/` and `fonts/source/` (`onlyIndex`), which is all MFINPUTS
 *   searches; it reads nothing else and writes only in its in-memory working directory.
 */
import fs from 'node:fs';
import path from 'node:path';
import * as texdist from '@texforge/texdist';
import type { ToolWorld } from '@texforge/texdist';
import type { DiskSource } from '../vfs/disk.ts';
import { fontCachePath, fontKey, fontNamePart, guessMode, maketexMag, mfDriver } from './metafont.ts';
import type { MissingFont } from './metafont.ts';

/** What the font maker needs beside its WebAssembly modules (`toolDir`): the Metafont kit. */
export const METAFONT_KIT_DIR = 'metafont';
/** The modules and the base, relative to the tool directory. */
export const METAFONT_FILES = ['mf.mjs', 'mf.wasm', 'gftopk.mjs', 'gftopk.wasm', `${METAFONT_KIT_DIR}/mf.base`] as const;
/** The kit as mp-tikz-wasm ships it: the base and what it was dumped from (shipped for their licences and to be checked). */
export const METAFONT_KIT_FILES = ['mf.base', 'mf.ini', 'plain.mf', 'modes.mf', 'cp227.tcx'] as const;

/** 2025-01-01T00:00:00Z: Metafont's date, as mp-tikz-wasm pins it ("METAFONT output 2025.01.01:0000"). */
export const METAFONT_EPOCH = 1735689600;

/** The errors after which mktexpk and mktextfm keep the font all the same. */
const ACCEPTED = [/^! Strange path/, /^! bad pos\./, /^! angle\(0,0\) is taken as zero\./];

/** Whether a tool directory holds Metafont, GFtoPK and the base. */
export function metafontAvailable(toolDir: string | null | undefined): boolean {
  return !!toolDir && METAFONT_FILES.every((f) => fs.existsSync(path.join(toolDir, f)));
}

/** What making a font needs of the TeX trees (host/tree.ts `TexTree.metafont`). */
export interface FontTrees {
  /** /t/0, /t/1, …: every tree whole (the generated texmf.cnf first), as Metafont reads them. */
  disks: DiskSource[];
  /** The tree path (`fonts/tfm/public/bbm/bbm10.tfm`) of a file by name in the first tree holding it below one of `under`, or null. */
  find(name: string, under: readonly string[]): string | null;
  /** TeXforge's own font cache, a host directory (`<data>/texmf-var/fonts`). */
  cache: string;
  /** The programs' environment (TEXMFCNF). */
  env: Record<string, string>;
  /** The Metafont source mktexmf would use (metafont.ts `metafontSourceOf`), or null. */
  source(name: string): string | null;
}

export type FontOutcome =
  | { ok: true; font: MissingFont; files: string[]; mode: string; mag: string; ms: number }
  | { ok: false; font: MissingFont; why: string; log: string; ms: number };

/** An ls-R with only the sections of the directories `keep` (relative to the tree) and below. */
export function onlyIndex(lsr: Uint8Array, keep: readonly string[]): Uint8Array {
  const text = Buffer.from(lsr.buffer, lsr.byteOffset, lsr.byteLength).toString('latin1');
  const lines = text.split('\n');
  const out: string[] = [lines[0] ?? ''];
  let take = false;
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i]!;
    if (line.endsWith(':') && (line.startsWith('./') || line.startsWith('/'))) {
      const dir = line.slice(0, -1).replace(/^\.\//, '');
      take = keep.some((k) => dir === k || dir.startsWith(`${k}/`));
    }
    if (take) out.push(line);
  }
  return new Uint8Array(Buffer.from(out.join('\n') + '\n', 'latin1'));
}

/** The world Metafont and GFtoPK see: the trees at /t/N and an empty working directory /p. */
function worldOf(disks: readonly DiskSource[]): ToolWorld {
  const tree = (p: string): { disk: DiskSource; rel: string } | null => {
    const m = /^\/t\/(\d+)(?:\/(.*))?$/.exec(p);
    const disk = m ? disks[Number(m[1])] : undefined;
    return disk ? { disk, rel: m![2] ?? '' } : null;
  };
  return {
    read: (p) => {
      const t = tree(p);
      return t && t.rel !== '' ? t.disk.read(t.rel) : null;
    },
    kind: (p) => {
      if (p === '/p') return 'dir';
      const t = tree(p);
      if (!t) return null;
      return t.rel === '' ? 'dir' : (t.disk.stat(t.rel)?.kind ?? null);
    },
    list: (p) => {
      if (p === '/p') return [];
      const t = tree(p);
      return t ? t.disk.list(t.rel) : null;
    },
  };
}

const text = (b: Uint8Array | null | undefined) => (b ? new TextDecoder('latin1').decode(b) : '');

/**
 * Makes missing fonts from their Metafont sources into TeXforge's own font cache, one at a time
 * (each program run is a fresh WebAssembly instance). One per session's trees.
 */
export class FontMaker {
  readonly trees: FontTrees;
  readonly #tools: texdist.WasmTools;
  readonly #base: Uint8Array;
  readonly #world: ToolWorld;
  /** A mode's resolution, as Metafont says it (mktexpk's check), by mode; null: not a mode. */
  readonly #modes = new Map<string, number | null>();
  /** The same font asked for twice while it is being made: one job. */
  readonly #making = new Map<string, Promise<FontOutcome>>();
  #queue: Promise<unknown> = Promise.resolve();

  constructor(toolDir: string, trees: FontTrees) {
    this.trees = trees;
    this.#base = new Uint8Array(fs.readFileSync(path.join(toolDir, METAFONT_KIT_DIR, 'mf.base')));
    this.#tools = new texdist.WasmTools(toolDir, {
      env: {
        ...trees.env,
        MFBASES: '.',
        main_memory: '5000000',
        SOURCE_DATE_EPOCH: String(METAFONT_EPOCH),
        FORCE_SOURCE_DATE: '1',
        MKTEXMF: '0',
        MKTEXTFM: '0',
        MKTEXPK: '0',
      },
      poolSize: 1,
    });
    this.#world = worldOf(trees.disks);
  }

  /** Make `f` (a bitmap at its resolution, or the metrics), unless it is there already. */
  make(f: MissingFont): Promise<FontOutcome> {
    const key = fontKey(f);
    let p = this.#making.get(key);
    if (!p) {
      // One at a time, and a timer meanwhile: an await on a module's compile with nothing else
      // in the event loop has been seen to hang in Node.
      const keep = setInterval(() => undefined, 1000);
      p = this.#queue.then(() => this.#make(f)).finally(() => {
        clearInterval(keep);
        this.#making.delete(key);
      });
      this.#queue = p.catch(() => undefined);
      this.#making.set(key, p);
    }
    return p;
  }

  async #make(f: MissingFont): Promise<FontOutcome> {
    const t0 = performance.now();
    const fail = (why: string, log = ''): FontOutcome => ({ ok: false, font: f, why, log, ms: performance.now() - t0 });
    const source = this.trees.source(f.name);
    if (!source) return fail('it has no Metafont source');
    const tfmPath = this.trees.find(`${f.name}.tfm`, ['fonts/tfm/']);
    const part = fontNamePart(tfmPath ?? this.trees.find(source, ['fonts/source/', 'metafont/']));
    const driver = mfDriver(f.name, source);
    const inputs = new Map<string, Uint8Array>([['mf.base', this.#base]]);
    if (driver) inputs.set(`${f.name}.mf`, new TextEncoder().encode(driver));

    let mode: string;
    let dpi: number;
    let mag: string;
    let args: string[];
    if (f.what === 'tfm') {
      // mktextfm: mktex.opt's mode and resolution, magnification 1.
      mode = 'ljfour';
      dpi = 600;
      mag = '1';
      args = ['-progname=mf', '\\mode:=ljfour;', 'mag:=1;', ';', 'nonstopmode;', 'input', f.name];
    } else {
      const bdpi = f.bdpi && f.bdpi > 0 && f.bdpi <= 100_000 ? f.bdpi : 600;
      dpi = f.dpi ?? bdpi;
      let m = f.mode && /^[A-Za-z][A-Za-z0-9_]*$/.test(f.mode) && f.mode !== 'default' ? f.mode : '';
      if (m && (await this.#modeDpi(m)) !== bdpi) m = '';
      const guessed = m || guessMode(bdpi);
      if (!guessed) return fail(`no Metafont mode is known for ${bdpi} dpi (mktexpk would stop too)`);
      mode = guessed;
      mag = maketexMag(dpi, bdpi);
      args = ['-progname=mf', `\\mode:=${mode};`, `mag:=${mag};`, 'nonstopmode;', 'input', f.name];
    }
    const pkRel = fontCachePath('pk', f.name, part, mode, dpi);
    const tfmRel = fontCachePath('tfm', f.name, part);
    const files: string[] = [];
    const done = (): FontOutcome => ({ ok: true, font: f, files, mode, mag, ms: performance.now() - t0 });
    const target = path.join(this.trees.cache, ...(f.what === 'tfm' ? tfmRel : pkRel).split('/'));
    if (fs.existsSync(target)) return done();

    const r = await this.#tools.run('mf', { args, world: this.#world, inputs });
    const log = text(r.outputs.get(`/p/${f.name}.log`)) || r.log;
    const errors = log.split('\n').filter((l) => l.startsWith('!'));
    if (r.exitCode !== 0 && !(errors.length > 0 && errors.every((e) => ACCEPTED.some((a) => a.test(e))))) {
      return fail(errors[0]?.replace(/^!\s*/, '').trim() || `Metafont stopped (exit ${r.exitCode})`, tail(log));
    }
    const gfName = `${f.name}.${dpi}gf`;
    const gf = r.outputs.get(`/p/${gfName}`);
    if (f.what === 'tfm') {
      const tfm = r.outputs.get(`/p/${f.name}.tfm`);
      if (!tfm) return fail(`Metafont made no ${f.name}.tfm`, tail(log));
      this.#install(tfmRel, tfm, files);
    }
    const pkPath = path.join(this.trees.cache, ...pkRel.split('/'));
    if (gf && !fs.existsSync(pkPath)) {
      const k = await this.#tools.run('gftopk', { args: [`./${gfName}`, `${f.name}.${dpi}pk`], world: this.#world, inputs: new Map([[gfName, gf]]) });
      const pk = k.outputs.get(`/p/${f.name}.${dpi}pk`);
      if (k.exitCode !== 0 || !pk || pk.length === 0) {
        if (f.what === 'pk') return fail(`GFtoPK made no ${f.name}.${dpi}pk${k.log.trim() ? `: ${k.log.trim().split('\n').at(-1)}` : ''}`, tail(log));
      } else this.#install(pkRel, pk, files);
    } else if (f.what === 'pk' && !gf) return fail(`Metafont made no ${gfName}`, tail(log));
    return done();
  }

  /** mktexpk's check of a mode: the resolution Metafont gives it, or null if it is none. */
  async #modeDpi(mode: string): Promise<number | null> {
    if (this.#modes.has(mode)) return this.#modes.get(mode)!;
    const r = await this.#tools.run('mf', {
      args: ['-progname=mf', `\\mode:=${mode};mode_setup;message"BDPI= "&decimal round pixels_per_inch;end.`],
      world: this.#world,
      inputs: new Map([['mf.base', this.#base]]),
    });
    const m = /BDPI= (\d+)/.exec(r.log);
    const v = m ? Number(m[1]) : null;
    this.#modes.set(mode, v);
    return v;
  }

  /** Write a made file into the cache: whole beside its place, then renamed; never over one there. */
  #install(rel: string, bytes: Uint8Array, files: string[]): void {
    const to = path.join(this.trees.cache, ...rel.split('/'));
    if (!to.startsWith(this.trees.cache + path.sep) || fs.existsSync(to)) return;
    fs.mkdirSync(path.dirname(to), { recursive: true });
    const tmp = path.join(path.dirname(to), `.${path.basename(to)}.${process.pid}.${Date.now()}.tmp`);
    try {
      fs.writeFileSync(tmp, bytes);
      fs.renameSync(tmp, to);
      files.push(to);
    } catch (e) {
      fs.rmSync(tmp, { force: true });
      throw e;
    }
  }
}

/** The last lines of a transcript, for a diagnostic's help. */
function tail(log: string): string {
  return log.trim().split('\n').slice(-8).join('\n');
}

const makers = new Map<string, FontMaker>();

/**
 * The font maker for a set of trees (one per process for each, so that sessions on the same trees
 * share its modules and never make a font twice at once), or null without Metafont (the modules
 * and base not in `toolDir`, or trees with no own font cache).
 */
export function fontMakerFor(toolDir: string | null | undefined, tree: { fingerprint: string; fontCache?: string; metafont?: () => FontTrees }): FontMaker | null {
  if (!toolDir || !tree.metafont || !tree.fontCache || process.env.TEXFORGE_METAFONT === '0' || !metafontAvailable(toolDir)) return null;
  const key = JSON.stringify([toolDir, tree.fingerprint, tree.fontCache]);
  let m = makers.get(key);
  if (!m) makers.set(key, (m = new FontMaker(toolDir, tree.metafont())));
  return m;
}
