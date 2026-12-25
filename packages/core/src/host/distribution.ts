/**
 * The TeX distribution a session uses (docs/10): texdist's discovery (the machine's TeX Live when
 * there is one, the built-in tree otherwise), its rerun-loop tools (BibTeX, makeindex, biber), the
 * project folder as a `ConfinedDisk` (symbolic links that lead out of it read as absent), the
 * format cache, and the packages-on-demand service for a missing file.
 *
 * Every file it finds is found through the session's resources (resources.ts). texdist is a
 * declared dependency, imported statically; texdist uses core for its types only, so there is no
 * cycle at load time.
 *
 * Opening a TeX Live costs a `kpsewhich -var-value=TEXMFROOT` (76 ms): its answer is kept in the
 * data directory (`texmf-var/discovery.json`) keyed by the program's real path, size and time and
 * the variables that move a TeX Live, so a repeated open does not run it. The trees' fingerprints
 * (their ls-R) are taken afresh at every open: a changed tree is never mistaken for the old one.
 */
import fs from 'node:fs';
import path from 'node:path';
import * as texdist from '@texforge/texdist';
import type { HostEnv, PackageIndex, TreeSet } from '@texforge/texdist';
import type { Tool } from '../generation/tools.ts';
import type { DiskSource } from '../vfs/disk.ts';
import { FormatCache } from './format.ts';
import type { FormatResult } from './format.ts';
import { defaultResources, formatCacheDir, resourcesKey } from './resources.ts';
import type { SessionResources } from './resources.ts';
import type { EngineKind, FormatKind, TexTree } from './tree.ts';
import { filterIndex, formatEngine, indexExcludes, MemoDisk, memoised } from './tree.ts';
import { treeFontDirs, withXeTeXSupport } from './xetex-var.ts';
import { metafontSourceOf } from './metafont.ts';
import { onlyIndex } from './font-maker.ts';
import type { FontTrees } from './font-maker.ts';

export interface DistributionOptions {
  /** Where things are. Default: the development layout (resources.ts). */
  resources?: SessionResources;
  /** 'builtin': ignore any TeX Live (docs/10 §1). Default: `TEXFORGE_TREE=builtin`, else 'auto'. */
  prefer?: 'auto' | 'builtin';
  /** BuildSettings.bibliography: which bibliography tool. Default 'auto'. */
  bibliography?: 'auto' | 'bibtex' | 'biber' | 'none';
  /**
   * BuildSettings.biber: 'builtin' (default) TeXforge's own biber (biblify, no grant needed);
   * 'native' the biber installed with TeX Live, which runs only with the grant (`nativePrograms`).
   */
  biber?: 'builtin' | 'native';
  /** BuildSettings.shellEscape: /t/0's texmf.cnf (the engine's own check) and the runner `shellEscape` makes. */
  shellEscape?: 'off' | 'restricted' | 'full';
  /** BuildSettings.indexStyle: the project's style for the main index, for makeindex and the shell-escape runner. */
  indexStyle?: string;
  /** Added to the environment of the tools' wasm programs (search paths: session/paper-folder.ts). */
  toolEnv?: Readonly<Record<string, string>>;
  /**
   * BuildSettings.nativePrograms: the user allowed this project to run programs installed on the
   * computer (biber). Default false: none is ever started (docs/03, "Programs outside the sandbox").
   */
  nativePrograms?: boolean;
  /** The format cache directory. Default `<dataDir>/texmf-var/formats`. */
  formatCache?: string;
  /** The engine the trees are for: which directories its ls-R leaves out (tree.ts `indexExcludes`). Default pdfTeX. */
  engine?: EngineKind;
  /**
   * Mount the computer's font folders after the trees, named by OSFONTDIR (docs/10 §5), so that
   * fontspec finds the fonts installed on the computer by name (XeTeX: through fontconfig's
   * local.conf, xetex-var.ts). Default: for LuaTeX and XeTeX only (pdfTeX
   * finds its fonts through its maps; its trees, and so its formats, stay as they were). A list:
   * these folders instead of the platform's (tests).
   */
  systemFonts?: boolean | readonly string[];
}

export interface Distribution {
  /** The trees, without formats yet (format.ts builds or finds them). */
  tree: TexTree;
  treeSet: TreeSet;
  /** The rerun-loop tools for the settings it was opened with. */
  tools: Tool[];
  /** Why a tool is missing or will not run (no biber, no wasm build, no grant). */
  notes: string[];
  formats: FormatCache;
  resources: SessionResources;
  /** The project's grant to run native programs, or null (texdist `nativeProgramsGrant`). */
  grant: texdist.NativeGrant | null;
  /** The project folder: confined to itself (docs/11 §3). */
  project(root: string): DiskSource;
  /**
   * What `EngineEvents.missing` will reach once the engine has the hook (patch 0012): texdist's
   * `onMissing` — with the built-in tree, install the package that provides the file and restart;
   * with TeX Live, advice to run tlmgr.
   */
  onMissing(name: string, format: number | undefined, consent?: boolean): Promise<{ action: 'restart' | 'report'; message: string; package?: string }>;
  /**
   * The shell-escape runner over a session's VFS (docs/10 §6), for the level the session was
   * opened with: what `EngineEvents.system` reaches. TeX Live's restricted list comes from the
   * trees. The wasm tools, kpsewhich on the trees and the built-in latexminted run inside
   * TeXforge; a program installed on the computer (the rest of the list natively, anything under
   * `full`) runs only with the project's native-programs grant, the one biber needs. Without it
   * `full` is `restricted`, and such a request is refused and heard by `listen.needsGrant`.
   * `listen.diagnostic` hears each refusal and failure. Absent in stand-ins: no shell escape.
   */
  shellEscape?(
    host: texdist.ShellEscapeHost,
    level: 'off' | 'restricted' | 'full',
    progname: string,
    listen?: {
      diagnostic(message: string): void;
      needsGrant(command: string): void;
      figures?: texdist.FigureHook;
      /** TeXforge's Ghostscript for repstopdf built in (graphics/eps-convert.ts). */
      eps?: texdist.EpsConverter | null;
      /** No program installed on the computer, grant or not (the export's runner). */
      builtinOnly?: boolean;
    },
  ): texdist.ShellEscapeRunner;
}

/**
 * A large tree's ls-R as the engine is given it (tree.ts `indexExcludes`), kept in `indexDir`
 * under the tree's fingerprint, which is the hash of the ls-R itself: a changed tree has a new
 * fingerprint and is filtered afresh. Null for a tree whose index is small.
 */
function engineIndex(fingerprint: string, source: DiskSource, indexDir: string | null, engine: EngineKind): Uint8Array | null {
  const st = source.stat('ls-R');
  if (!st || st.kind !== 'file' || st.size < 1 << 20) return null;
  const file = indexDir ? path.join(indexDir, `${fingerprint.replace(/[^A-Za-z0-9_.-]/g, '_')}${engine === 'luatex' ? '.luatex' : ''}.ls-R`) : null;
  if (file) {
    try {
      return new Uint8Array(fs.readFileSync(file));
    } catch {
      // not made yet
    }
  }
  const lsr = source.read('ls-R');
  if (!lsr) return null;
  const filtered = filterIndex(lsr, indexExcludes(engine));
  if (file) {
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const tmp = `${file}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, filtered);
      fs.renameSync(tmp, file);
    } catch {
      // a cache
    }
  }
  return filtered;
}

/** TeXforge's own font cache (docs/10 §1a): fonts it made with its Metafont, in TeX Live's layout. */
export function ownFontCache(r: SessionResources): string {
  return path.join(r.dataDir, 'texmf-var', 'fonts');
}

/** The own font cache, with its `pk` folder made (texdist font-caches.ts `FONT_REQUEST_DIR` is looked for in it). */
function ownFontCacheMade(r: SessionResources): string {
  const own = ownFontCache(r);
  try {
    fs.mkdirSync(path.join(own, 'pk'), { recursive: true });
  } catch {
    // A data folder that cannot be written: fonts are not made there either.
  }
  return own;
}

/** Where the engine's filtered ls-R files are kept (engineIndex). */
export function engineIndexDir(r: SessionResources): string {
  return path.join(r.dataDir, 'texmf-var', 'ls-R');
}

/**
 * The TreeSet as core's TexTree: disks memoised per tree fingerprint for the life of the process,
 * a large tree's ls-R filtered for `engine` (engineIndex) when `indexDir` is given.
 *
 * The computer's font folders are not memoised: their fingerprint names the folder, not what is
 * in it, and a font installed must be seen by the next session; and their files are large (all of
 * them are read once, when the names database is made), which a memo would keep for the life of
 * the process. Each session's VFS keeps what it reads, as for every tree.
 */
export function treeOf(ts: TreeSet, formatConfig?: Record<string, Uint8Array>, indexDir: string | null = null, engine: EngineKind = 'pdftex'): TexTree {
  const disks = ts.trees.map((t) =>
    t.role === 'fonts'
      ? t.source
      : memoised(`tree:${t.fingerprint}:${t.hostPath ?? t.enginePath}:${indexDir ? `filtered:${engine === 'luatex' ? 'luatex' : 'pdftex'}` : 'whole'}`, () => {
          const index = t.hasLsR && t.hostPath ? engineIndex(t.fingerprint, t.source, indexDir, engine) : null;
          return index ? new MemoDisk(t.source, { 'ls-R': index }) : t.source;
        }),
  );
  const kind = ts.kind === 'none' ? 'builtin' : ts.kind;
  const where = ts.texlive?.root ?? ts.miktex?.installRoot ?? ts.trees.find((t) => t.role === 'builtin' || t.role === 'settings')?.hostPath ?? '(none)';
  const tree: TexTree = {
    label: `${ts.kind} ${where}`,
    kind,
    disks,
    fingerprints: ts.fingerprints,
    fingerprint: ts.fingerprint,
    env: ts.env,
    formats: {},
    treeSet: ts,
  };
  if (formatConfig && Object.keys(formatConfig).length > 0) tree.formatConfig = formatConfig;
  const caches = [...ts.fontCaches.pk, ...ts.fontCaches.tfm];
  if (caches.length > 0) tree.fontCaches = caches;
  const texLive = ts.texLiveDirs;
  if (texLive.length > 0) tree.texLiveDirs = texLive;
  // Asked only after a font was missing: the trees' ls-R files are parsed then, once per set.
  const sources = new Map<string, string | null>();
  tree.metafontSource = (name) => {
    let s = sources.get(name);
    if (s === undefined) sources.set(name, (s = metafontSourceOf(name, (f) => ts.hasBasename(f))));
    return s;
  };
  const mk = ts.miktex;
  if (mk) {
    // MiKTeX's package database (every package of its repository and its files), read when a file is first missing.
    tree.miktexPackage = (name) => texdist.miktexPackages(ts.host, mk)?.providers(name)[0] ?? null;
  }
  const own = ts.fontCaches.own;
  if (own) tree.fontCache = own;
  if (own && ts.kind !== 'none') {
    let made: FontTrees | null = null;
    tree.metafont = () =>
      (made ??= {
        // Metafont searches metafont/ and fonts/source/ only: their sections of each ls-R.
        disks: ts.trees.map((t) => {
          if (t.index === 0 || !t.hasLsR || t.role === 'fonts') return t.source;
          return memoised(`metafont:${t.fingerprint}:${t.hostPath ?? t.enginePath}`, () => {
            const lsr = t.source.read('ls-R');
            return lsr ? new MemoDisk(t.source, { 'ls-R': onlyIndex(lsr, ['metafont', 'fonts/source']) }) : t.source;
          });
        }),
        find: (name, under) => {
          for (const t of ts.trees) {
            if (t.index === 0 || t.role === 'fonts') continue;
            const dir = ts.lsR(t.index)?.get(name)?.find((d) => under.some((u) => `${d}/`.startsWith(u)));
            if (dir !== undefined) return dir ? `${dir}/${name}` : name;
          }
          return null;
        },
        cache: own,
        env: ts.env,
        source: (name) => tree.metafontSource!(name),
      });
  }
  const fonts = ts.fontTrees;
  if (fonts.length > 0) tree.systemFonts = { dirs: fonts.map((t) => t.hostPath!), fingerprint: () => ts.fontFiles().fingerprint };
  return tree;
}

/** The built-in tree's `web2c/format-config/` files (its US-English-only `language.dat`). */
function formatConfigOf(ts: TreeSet): Record<string, Uint8Array> | undefined {
  if (ts.kind !== 'builtin') return undefined;
  const t = ts.trees.find((x) => x.role === 'builtin');
  if (!t) return undefined;
  const names = t.source.list('web2c/format-config') ?? [];
  const out: Record<string, Uint8Array> = {};
  for (const n of names) {
    const b = t.source.read(`web2c/format-config/${n}`);
    if (b) out[n] = b;
  }
  return out;
}

/** Variables that change what a TeX Live's kpsewhich answers. */
const DISCOVERY_ENV = ['TEXMFCNF', 'TEXMFROOT', 'TEXMFDIST', 'TEXMFLOCAL', 'TEXMFHOME', 'SELFAUTOLOC', 'SELFAUTODIR', 'SELFAUTOPARENT'];

/**
 * The host for discovery, with `run` answering from the data directory's cache when the program
 * and the variables that move a TeX Live are as they were when it last ran.
 */
export function cachedDiscoveryHost(host: HostEnv, file: string): HostEnv {
  const run = host.run;
  if (!run) return host;
  const load = (): Record<string, string | null> => {
    try {
      return JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, string | null>;
    } catch {
      return {};
    }
  };
  return {
    ...host,
    run(program, args, env) {
      let key: string;
      try {
        const real = fs.realpathSync(program);
        const st = fs.statSync(real);
        // The variables passed to the program are part of what it answers (font-caches.ts).
        key = JSON.stringify([program, real, st.size, st.mtimeMs, args, DISCOVERY_ENV.map((v) => host.env[v] ?? null), ...(env ? [env] : [])]);
      } catch {
        return run(program, args, env);
      }
      const cache = load();
      if (key in cache) return cache[key]!;
      const out = run(program, args, env);
      if (out !== null) {
        try {
          fs.mkdirSync(path.dirname(file), { recursive: true });
          const tmp = `${file}.${process.pid}.tmp`;
          fs.writeFileSync(tmp, JSON.stringify({ ...cache, [key]: out }));
          fs.renameSync(tmp, file);
        } catch {
          // a cache: losing it costs one run of the program next time
        }
      }
      return out;
    },
  };
}

/**
 * The user's TEXMFHOME (kpathsea's, environment first) as this distribution found it, for a later
 * check whether it changed: the listing fingerprint of the tree (names, sizes, times; it has no
 * ls-R as a rule), `absent:<path>` if it was not there, or null without a TeX Live.
 */
export function homeTreeState(d: Pick<Distribution, 'treeSet'>): string | null {
  const ts = d.treeSet;
  const home = ts.trees.find((t) => t.role === 'home');
  if (home?.hostPath) return texdist.treeContentFingerprint(ts.host, home.hostPath);
  const p = ts.texlive?.cnf.value('TEXMFHOME');
  if (!p) return null;
  return ts.host.fs.stat(p)?.kind === 'dir' ? texdist.treeContentFingerprint(ts.host, p) : `absent:${p}`;
}

/** What the user reads when no TeX is installed, for the computer's system (the owner's words, 2026-12-20). */
export function noTexMessage(platform: NodeJS.Platform): string {
  if (platform === 'darwin') return 'TeXforge needs TeX Live, and none was found on this computer. On a Mac, install MacTeX (https://tug.org/mactex/), which is TeX Live with a Mac installer; TeX Live itself is at https://tug.org/texlive/. Then open the project again.';
  if (platform === 'win32') return 'TeXforge needs a TeX distribution, and none was found on this computer. Install MiKTeX (https://miktex.org/download) or TeX Live (https://tug.org/texlive/).';
  return "TeXforge needs TeX Live, and none was found on this computer. Install it from your distribution's packages, or from https://tug.org/texlive/.";
}

/**
 * No TeX at all: no TeX Live was found and there is no built-in tree. The message is the one the
 * user reads (a diagnostic); `searched` says where TeX Live was looked for.
 */
export class NoTexLive extends Error {
  readonly searched: string[];
  constructor(searched: string[], platform: NodeJS.Platform = process.platform) {
    super(noTexMessage(platform));
    this.name = 'NoTexLive';
    this.searched = searched;
  }
}

export async function openDistribution(o: DistributionOptions = {}): Promise<Distribution> {
  const resources = o.resources ?? defaultResources();
  const prefer = o.prefer ?? (process.env.TEXFORGE_TREE === 'builtin' ? 'builtin' : 'auto');
  const host = cachedDiscoveryHost(texdist.nodeHost(), path.join(resources.dataDir, 'texmf-var', 'discovery.json'));
  const engine = o.engine ?? 'pdftex';
  const atDefault = texdist.openTrees({
    host,
    prefer,
    builtinTree: resources.builtinTree,
    userTree: path.join(resources.dataDir, 'texmf-local'),
    fontCache: ownFontCacheMade(resources),
    baseCnfFile: path.join(resources.texdistData, 'texmf-tl2025.cnf'),
    // MiKTeX's roots: the ls-R files TeXforge makes for them (texdist miktex.ts).
    indexCache: engineIndexDir(resources),
    ...(Array.isArray(o.systemFonts) ? { systemFonts: o.systemFonts } : (o.systemFonts ?? (engine === 'luatex' || engine === 'xetex')) ? { systemFonts: texdist.systemFontDirs(host) } : {}),
  });
  // The project's shell-escape level is in /t/0's texmf.cnf (the engine's own check); formats and
  // LuaLaTeX's font cache are made at the default level whatever it is (TexTree.formatBase).
  const ts = o.shellEscape && o.shellEscape !== 'restricted' ? atDefault.withSettings({ shellEscape: o.shellEscape }) : atDefault;
  if (ts.kind === 'none') throw new NoTexLive(ts.discovery.kind === 'none' ? ts.discovery.searched : []);
  const texTree = (set: TreeSet): TexTree => {
    const t = treeOf(set, formatConfigOf(set), engineIndexDir(resources), engine);
    // XeTeX: fontconfig's configuration for these trees and ICU's data, one more tree (xetex-var.ts).
    return engine === 'xetex'
      ? withXeTeXSupport(t, resources.xetexSupport, {
          treeDirs: treeFontDirs(t.disks, (i) => i === 0 || set.trees[i]?.role === 'fonts'),
          folders: set.fontTrees.map((f) => ({ engine: f.enginePath, host: f.hostPath! })),
        })
      : t;
  };
  const tree = texTree(ts);
  if (ts !== atDefault) tree.formatBase = texTree(atDefault);
  const grant = texdist.nativeProgramsGrant({ nativePrograms: o.nativePrograms === true });
  const wasm = resources.toolDir ? new texdist.WasmTools(resources.toolDir, { env: { ...ts.env, ...o.toolEnv } }) : null;
  const indexStyle = o.indexStyle ? { indexStyle: o.indexStyle } : {};
  const { tools, notes } = texdist.sessionTools({
    trees: ts,
    bibliography: o.bibliography ?? 'auto',
    wasm,
    grant,
    biber: o.biber ?? 'builtin',
    // From the resources only (never looked for in the repository: resources that point elsewhere
    // are all a session reads); none given, none used.
    biblify: resources.biblify ?? null,
    ...indexStyle,
  });
  if (!wasm) notes.push('bibtex, makeindex: no wasm tools (SessionResources.toolDir)');
  const formats = new FormatCache(o.formatCache ?? formatCacheDir(resources));
  let index: Promise<PackageIndex | null> | null = null;
  return {
    tree,
    treeSet: ts,
    tools,
    notes,
    formats,
    resources,
    grant,
    project: (root) => new texdist.ConfinedDisk(root),
    shellEscape: (h, level, progname, listen) =>
      new texdist.ShellEscapeRunner({
        host: h,
        policy: { level, requested: level, commands: ts.shellEscapeCommands },
        cnf: ts.engineCnf(progname),
        binDir: ts.texlive?.binDir ?? null,
        wasm,
        grant: listen?.builtinOnly ? null : grant,
        progname,
        ...indexStyle,
        ...(listen ? { onDiagnostic: (m: string) => listen.diagnostic(m), onNeedsGrant: (c: string) => listen.needsGrant(c) } : {}),
        ...(listen?.figures ? { figures: listen.figures } : {}),
        ...(listen?.eps ? { eps: listen.eps } : {}),
      }),
    onMissing: async (name, format, consent = false) => {
      index ??= texdist.loadPackageIndex({ indexDir: path.join(resources.dataDir, 'index'), download: consent, tlpdb: ts.texlive?.tlpdb ?? null });
      const o2 = await texdist.onMissing(name, format, { trees: ts, index: await index, ...(consent ? {} : { consent: texdist.denyPackages }) });
      return { action: o2.action, message: o2.message, ...(o2.action === 'report' && o2.package ? { package: o2.package } : {}) };
    },
  };
}

export interface ResolvedDistribution {
  /** The trees with the formats asked for mounted. */
  tree: TexTree;
  tools: Tool[];
  distribution: Distribution;
  formats: Partial<Record<FormatKind, FormatResult>>;
}

const resolved = new Map<string, Promise<ResolvedDistribution>>();

/**
 * The distribution with its formats ready (built now if not cached), memoised for the process: for
 * the oracle, `tf` and tests, which want the session's trees and the reference's to be the same.
 */
export function resolveDistribution(o: DistributionOptions & { kinds?: FormatKind[] } = {}): Promise<ResolvedDistribution> {
  const kinds = o.kinds ?? ['latex'];
  const resources = o.resources ?? defaultResources();
  // The trees are filtered for one engine: the first format's, unless given.
  const engine = o.engine ?? formatEngine(kinds[0] ?? 'latex');
  const key = JSON.stringify([o.prefer ?? process.env.TEXFORGE_TREE ?? 'auto', o.bibliography ?? 'auto', o.biber ?? 'builtin', o.shellEscape ?? 'restricted', o.nativePrograms === true, o.formatCache ?? '', kinds, engine, o.systemFonts ?? null, resourcesKey(resources), o.indexStyle ?? '']);
  let p = resolved.get(key);
  if (!p) {
    p = (async () => {
      const { ensureFormat } = await import('./format.ts');
      const distribution = await openDistribution({ ...o, resources, engine });
      let tree = distribution.tree;
      const formats: ResolvedDistribution['formats'] = {};
      for (const k of kinds) {
        const r = await ensureFormat(tree, k, distribution.formats, { engineDir: resources.engineDir });
        tree = r.tree;
        formats[k] = r.result;
      }
      return { tree, tools: distribution.tools, distribution, formats };
    })();
    resolved.set(key, p);
    p.catch(() => resolved.delete(key));
  }
  return p;
}
