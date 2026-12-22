/**
 * `doctor`: what this machine offers TeXforge. The trees found and their fingerprints, the
 * engines and tools with their versions, the per-user tree, the shell-escape list. Used by the
 * CLI and the app's diagnostics; `bin/doctor.ts` prints it.
 */
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as nodePath from 'node:path';
import { findProgramIn } from './discover.ts';
import type { Discovery } from './discover.ts';
import { mptikzDir, wasmToolDir } from './mptikz.ts';
import { appDirs, dataLayout, nodeHost } from './platform.ts';
import type { HostEnv } from './platform.ts';
import { openTrees } from './trees.ts';
import type { TreeSet } from './trees.ts';
import { readUserTreeState } from './usertree.ts';
import { WasmTools } from './tools/wasm.ts';

export interface DoctorProgram {
  name: string;
  path: string | null;
  /** First line of `--version`, if asked for and it ran. */
  version: string | null;
}

export interface DoctorReport {
  platform: string;
  node: string;
  dataDir: string;
  configDir: string;
  discovery: { kind: Discovery['kind']; searched: string[] };
  texlive: { root: string; binDir: string | null; year: number | null; version: string | null; foundBy: string; cnfFiles: string[] } | null;
  /** MiKTeX, when its roots are the trees (miktex.ts). */
  miktex?: { version: string | null; installRoot: string; shared: boolean; foundBy: string; roots: Array<{ kind: string; path: string; fndb: string | null }>; startupFiles: string[] } | null;
  trees: Array<{ engine: string; role: string; path: string | null; fingerprint: string; lsR: boolean; dbOnly: boolean }>;
  treeSetFingerprint: string;
  userTree: { path: string; packages: string[]; generation: number } | null;
  mptikz: { dir: string | null; builtinTree: string | null; wasmTools: string | null };
  /** Native programs in the TeX Live bin directory. */
  engines: DoctorProgram[];
  tools: DoctorProgram[];
  /** bibtex and makeindex as wasm (mp-tikz-wasm's builds). */
  wasm: Array<{ name: string; available: boolean; version: string | null }>;
  shellEscapeCommands: string[];
  notes: string[];
}

export const DOCTOR_ENGINES = ['pdflatex', 'lualatex', 'xelatex', 'pdftex', 'luatex', 'luahbtex'];
export const DOCTOR_TOOLS = ['kpsewhich', 'bibtex', 'biber', 'makeindex', 'xindy', 'repstopdf', 'extractbb', 'mpost', 'latexmk', 'tlmgr'];

/** Located, never run: TeXforge does not run the TeX Live manager. */
export const DOCTOR_NEVER_RUN = new Set(['tlmgr']);

function version(name: string, path: string, host: HostEnv): string | null {
  if (DOCTOR_NEVER_RUN.has(name)) return null;
  // `--version` prints and exits. makeindex has none: with no arguments it reads the (empty)
  // standard input and prints its banner; it runs in an empty temporary directory.
  const cwd = fs.mkdtempSync(nodePath.join(os.tmpdir(), 'texforge-doctor-'));
  try {
    const r = spawnSync(path, name === 'makeindex' ? [] : ['--version'], { cwd, encoding: 'utf8', timeout: 10_000, env: { PATH: host.env.PATH ?? '', HOME: host.home }, stdio: ['ignore', 'pipe', 'pipe'] });
    if (r.error) return null;
    const lines = `${r.stdout}\n${r.stderr}`.split('\n').map((l) => l.trim()).filter(Boolean);
    const line = name === 'makeindex' ? lines.find((l) => l.startsWith('This is makeindex')) : r.status === 0 ? lines[0] : undefined;
    return line ?? null;
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
}

export async function doctor(options: { host?: HostEnv; trees?: TreeSet; versions?: boolean; wasm?: boolean } = {}): Promise<DoctorReport> {
  const host = options.host ?? nodeHost();
  const trees = options.trees ?? openTrees({ host, createUserTree: false });
  const dirs = appDirs(host);
  const notes: string[] = [];
  const tl = trees.texlive;
  const bin = tl?.binDir ?? null;
  const program = (name: string): DoctorProgram => {
    const path = bin ? findProgramIn(host, bin, name) : null;
    return { name, path, version: path && options.versions ? version(name, path, host) : null };
  };
  const engines = DOCTOR_ENGINES.map(program);
  const tools = DOCTOR_TOOLS.map(program);

  const wasmDir = wasmToolDir(host.env);
  const wasm: DoctorReport['wasm'] = [];
  const wt = wasmDir ? new WasmTools(wasmDir, { poolSize: 1 }) : null;
  for (const name of ['bibtex', 'makeindex'] as const) {
    const available = !!wt?.has(name);
    let v: string | null = null;
    if (available && options.wasm !== false && options.versions) {
      try {
        const r = await wt!.run(name, { args: name === 'bibtex' ? ['--version'] : ['nonexistent.idx'], world: { read: () => null, kind: () => null, list: () => null } });
        const lines = r.log.split('\n').map((l) => l.trim()).filter(Boolean);
        v = (name === 'makeindex' ? lines.find((l) => l.startsWith('This is makeindex')) : lines[0]) ?? null;
      } catch (e) {
        notes.push(`${name}.wasm could not be run: ${(e as Error).message}`);
      }
    }
    wasm.push({ name, available, version: v });
  }

  const user = trees.userTree;
  const state = user?.hostPath ? readUserTreeState(user.hostPath) : null;
  if (trees.kind === 'none') notes.push('no TeX tree found: install TeX Live, or set MPTIKZ_DIR to an mp-tikz-wasm checkout with build/texmf');
  if (trees.kind === 'texlive' && !tools.find((t) => t.name === 'biber')?.path) notes.push('biber not found in the TeX Live: biblatex documents with backend=biber cannot be built');
  if (!wasm.some((w) => w.available)) notes.push('bibtex/makeindex wasm builds not found (mp-tikz-wasm dist/)');
  if (trees.kind === 'builtin') notes.push('using the built-in tree; missing packages can be installed on demand into the per-user tree');
  if (trees.kind === 'miktex') notes.push("MiKTeX: TeXforge reads its roots and never runs its programs; a package MiKTeX lacks is named for the user to install with MiKTeX Console");

  return {
    platform: `${host.platform}`,
    node: process.version,
    dataDir: dirs.data,
    configDir: dirs.config,
    discovery: { kind: trees.discovery.kind, searched: trees.discovery.searched },
    texlive: tl ? { root: tl.root, binDir: tl.binDir, year: tl.year, version: tl.version, foundBy: tl.foundBy, cnfFiles: tl.cnfFiles } : null,
    miktex: trees.miktex ? { version: trees.miktex.version, installRoot: trees.miktex.installRoot, shared: trees.miktex.shared, foundBy: trees.miktex.foundBy, roots: trees.miktex.roots.map((r) => ({ ...r })), startupFiles: trees.miktex.startupFiles } : null,
    trees: trees.trees.map((t) => ({ engine: t.enginePath, role: t.role, path: t.hostPath, fingerprint: t.fingerprint, lsR: t.hasLsR, dbOnly: t.dbOnly })),
    treeSetFingerprint: trees.fingerprint,
    userTree: user?.hostPath ? { path: user.hostPath, packages: Object.keys(state?.packages ?? {}).sort(), generation: state?.generation ?? 0 } : { path: dataLayout(host).userTree, packages: [], generation: 0 },
    mptikz: { dir: mptikzDir(host.env), builtinTree: trees.trees.find((t) => t.role === 'builtin')?.hostPath ?? null, wasmTools: wasmDir },
    engines,
    tools,
    wasm,
    shellEscapeCommands: trees.shellEscapeCommands,
    notes,
  };
}

/** The report as text, for the terminal. */
export function formatDoctor(r: DoctorReport): string {
  const out: string[] = [];
  const prog = (p: DoctorProgram) => `  ${p.name.padEnd(10)} ${p.path ? `${p.path}${p.version ? `  (${p.version})` : ''}` : 'not found'}`;
  out.push(`TeXforge doctor — ${r.platform}, Node ${r.node}`);
  out.push(`data: ${r.dataDir}`, `config: ${r.configDir}`, '');
  if (r.texlive) {
    out.push(`TeX Live ${r.texlive.year ?? '?'} at ${r.texlive.root} (found by ${r.texlive.foundBy})`);
    if (r.texlive.version) out.push(`  ${r.texlive.version}`);
    out.push(`  programs: ${r.texlive.binDir ?? 'not found'}`, `  texmf.cnf: ${r.texlive.cnfFiles.join(', ')}`);
  } else if (r.miktex) {
    out.push(`MiKTeX ${r.miktex.version ?? '?'} at ${r.miktex.installRoot} (${r.miktex.shared ? 'shared' : 'per-user'}, found by ${r.miktex.foundBy})`);
    for (const x of r.miktex.roots) out.push(`  ${x.kind.padEnd(17)} ${x.path}${x.fndb ? '' : '  (no FNDB: walked at each open)'}`);
  } else out.push(`TeX Live: not found (${r.discovery.kind})`);
  out.push('', 'Trees (engine path, role, fingerprint):');
  for (const t of r.trees) out.push(`  ${t.engine.padEnd(6)} ${t.role.padEnd(9)} ${t.fingerprint.slice(0, 40).padEnd(40)} ${t.path ?? '(generated texmf.cnf)'}${t.lsR ? '' : t.path ? '  no ls-R' : ''}`);
  out.push(`  set: ${r.treeSetFingerprint}`);
  if (r.userTree) out.push(`  per-user tree: ${r.userTree.path} (${r.userTree.packages.length} packages installed on demand, generation ${r.userTree.generation})`);
  out.push('', 'Engines (native):', ...r.engines.map(prog));
  out.push('', 'Tools (native):', ...r.tools.map(prog));
  out.push('', `Tools (wasm, ${r.mptikz.wasmTools ?? 'mp-tikz-wasm dist/ not found'}):`);
  for (const w of r.wasm) out.push(`  ${w.name.padEnd(10)} ${w.available ? `available${w.version ? `  (${w.version})` : ''}` : 'not found'}`);
  out.push('', `Restricted shell escape allows: ${r.shellEscapeCommands.join(', ') || '(none)'}`);
  if (r.notes.length) out.push('', 'Notes:', ...r.notes.map((n) => `  - ${n}`));
  if (r.discovery.searched.length) out.push('', 'Searched:', ...r.discovery.searched.map((s) => `  ${s}`));
  return out.join('\n') + '\n';
}
