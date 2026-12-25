/**
 * biber as a rerun-loop tool (docs/05 §7, docs/10 §6). Two routes:
 *
 * - TeXforge's own (default, `route: 'builtin'`): biblify's `biber` (biblify.ts), biber 2.21 for
 *   biblatex 3.21's control files (version 3.11). It runs inside TeXforge like BibTeX, so it needs
 *   no permission to run programs and works on every platform. It reads the `.bcf` and the data
 *   sources through the world, so the rules for files outside the project apply as they do to the
 *   engines. A control file of another version is not run: the message names biblatex 3.21 and
 *   the other route.
 * - The installed one (`route: 'native'`, or when biblify is not there): the native program of
 *   the machine's TeX Live, run only with the project's grant, as below.
 *
 * The native program runs in a scratch directory populated from the file layer (the `.bcf` and
 * the data sources it names), with a time limit. Its `.bbl` and `.blg` go into the generation.
 *
 * Data sources outside the project (core vfs/outside.ts: `/Users/me/refs.bib`, `~/refs.bib`,
 * `../refs/all.bib`) are read through the world like the project's, so they are journalled and
 * watched, copied into the scratch directory under a stand-in name (`.tf-outside/<n>/<name>`)
 * that the `.bcf` given to biber names instead; its log names the source as the document does.
 * biber never reads them itself: what the world does not give (a file not allowed, or missing)
 * is missing for biber too, and one not allowed is reported (`needs: 'outside-file'`). A source
 * in the project through a symbolic link (`shared/refs.bib`) is the project's.
 *
 * Without a TeX Live (or with one that has no biber) it does not run, and says so. Remote data
 * sources (`\addbibresource[location=remote]{https://…}`) are refused: TeXforge makes no
 * connection except package downloads after consent (docs/11 §3).
 */
import type { generation } from '@texforge/core';
import { fingerprintOf } from '../hash.ts';
import type { Kpse } from '../kpse.ts';
import { formatById } from '../kpse.ts';
import { bcfSources, projectRelative, renameBcfSources, searchedPath, text, toolPath } from './aux.ts';
import { BiblifyFailure, departureDiagnostics } from './biblify.ts';
import type { Biblify } from './biblify.ts';
import { formatMessage, parseBiberLog } from './logs.ts';
import type { NativeGrant } from './native.ts';
import { isNativeGrant, nativeEnv, nativeProgramsUnavailable, runNative } from './native.ts';

type Tool = generation.Tool;
type ToolContext = generation.ToolContext;
type ToolResult = generation.ToolResult;

export interface BiberToolOptions {
  /** The biber executable of the machine's TeX Live, or null if there is none. */
  program: string | null;
  /**
   * The project's grant to run native programs (`nativeProgramsGrant`). Without it biber is
   * never started: the document gets one diagnostic with `needs: 'native-programs'`.
   */
  grant: NativeGrant | null;
  /** The TeX Live bin directory (for biber's own kpsewhich). */
  binDir: string | null;
  /** Default 120 s. */
  timeoutMs?: number;
  /** Look up data sources that are not in the project in the trees (so they are copied in too). */
  kpse?: (ctx: ToolContext) => Kpse;
  /** 'auto' (default): when a `.bcf` exists. */
  mode?: 'auto' | 'force';
  args?: string[];
  scratchParent?: string;
  /** biblify, for TeXforge's own biber. */
  biblify?: Biblify | null;
  /**
   * BuildSettings.biber: 'builtin' (default) runs biblify when it is given, else the installed
   * program; 'native' always the installed program (with the grant).
   */
  route?: 'builtin' | 'native';
}

/** The control-file version TeXforge's own biber reads (biber 2.21, biblatex 3.21). */
export const BIBLIFY_BCF_VERSION = '3.11';

/** The version a `.bcf` declares (`<bcf:controlfile version="3.11" …>`), or null. */
export function bcfVersion(bcf: string): string | null {
  return /<bcf:controlfile\b[^>]*?\sversion="([^"]*)"/.exec(bcf)?.[1] ?? null;
}

/** What a document whose biblatex writes another control-file version is told. */
export function bcfVersionMessage(version: string, platform: NodeJS.Platform = process.platform): string {
  const other = nativeProgramsUnavailable(platform)
    ? 'Update biblatex to 3.21, or use biblatex with backend=bibtex.'
    : 'Update biblatex to 3.21, or set the project to use the biber installed on this computer (Project Settings, Biber: Installed on this computer), which also needs the project to be allowed to run programs.';
  return `error: this document’s biblatex writes control files of version ${version}, and TeXforge’s own biber reads those of biblatex 3.21 (version ${BIBLIFY_BCF_VERSION}), so its citations stay unresolved. ${other}`;
}

function isRemote(name: string, location: string | null): boolean {
  return location === 'remote' || /^[a-z][a-z0-9+.-]*:\/\//i.test(name);
}

export function biberFingerprint(ctx: ToolContext, options: Pick<BiberToolOptions, 'args'> = {}): string | null {
  const bcf = ctx.read(`/p/${ctx.jobname}.bcf`);
  if (!bcf) return null;
  const parts: Array<string | Uint8Array | null> = ['biber/1', (options.args ?? []).join(' '), bcf];
  for (const s of bcfSources(new TextDecoder().decode(bcf))) {
    if (isRemote(s.name, s.location)) {
      parts.push(`remote:${s.name}`);
      continue;
    }
    const p = searchedPath(ctx, s.name);
    parts.push(`src:${s.name}`, p ? ctx.read(p) : null);
  }
  return fingerprintOf(...parts);
}

/** The scratch directory's name for the n-th data source outside the project. */
function standIn(n: number, name: string): string {
  const base = name.split(/[/\\]/).pop() || 'source';
  return `.tf-outside/${n}/${base}`;
}

/** Text with each stand-in (and any directory before it) replaced by the name the document gave. */
function restoreNames(s: string, standIns: ReadonlyMap<string, string>): string {
  for (const [stand, name] of standIns) {
    const re = new RegExp(`[^'"\\s]*${stand.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'g');
    s = s.replace(re, () => name);
  }
  return s;
}

/** What a document that needs biber is told while its project may not run programs. */
export const BIBER_NEEDS_GRANT = {
  severity: 'warning',
  needs: 'native-programs',
  message:
    'The bibliography needs biber, a program installed on this computer. This project has not been allowed to run programs, so its citations stay unresolved until it is.',
} as const;

/**
 * What a document set to use the installed biber is told where TeXforge starts no native program
 * (`nativeProgramsUnavailable`: Windows). No `needs`: no grant would help, so none is offered.
 */
export const BIBER_UNAVAILABLE = {
  severity: 'warning',
  message:
    'This project is set to use the biber installed on this computer, and TeXforge does not run such programs on Windows yet, so its citations stay unresolved. TeXforge’s own biber works: choose it in Project Settings (Biber: TeXforge’s own).',
} as const;

/** TeXforge's own biber on the job's `.bcf`. */
async function runBuiltin(ctx: ToolContext, biblify: Biblify, options: BiberToolOptions): Promise<ToolResult> {
  const job = ctx.jobname;
  const bcfBytes = ctx.read(`/p/${job}.bcf`);
  if (!bcfBytes) return { outputs: [], diagnostics: [] };
  const bcf = text(bcfBytes)!;
  const version = bcfVersion(bcf);
  if (version !== null && version !== BIBLIFY_BCF_VERSION) return { outputs: [], diagnostics: [bcfVersionMessage(version)] };
  const sources = bcfSources(bcf);
  const remote = sources.filter((s) => isRemote(s.name, s.location));
  if (remote.length) {
    return {
      outputs: [],
      diagnostics: remote.map((s) => `error: remote bibliography data source ${s.name} refused: TeXforge does not fetch documents' data from the network; download it into the project`),
    };
  }
  // Each data source that may not be read is reported, as the installed route does: biber stops at
  // the first source it cannot find, and would name only that one.
  const denied = new Set<string>();
  for (const s of sources) {
    if (s.type !== 'file') continue;
    const p = projectRelative(s.name) ?? toolPath(s.name);
    if (!p || ctx.kind(p) === 'file') continue;
    const d = ctx.denied?.(p) ?? null;
    if (d) denied.add(d);
  }
  let r;
  try {
    r = await biblify.run(ctx, { mode: 'biber', job, ...(options.args?.length ? { args: options.args } : {}) });
  } catch (e) {
    if (!(e instanceof BiblifyFailure)) throw e;
    return { outputs: [], diagnostics: [`error: biber stopped: ${e.message}`] };
  }
  const diagnostics: Array<string | generation.ToolDiagnostic> = [];
  for (const path of r.denied) denied.add(path);
  for (const path of denied) diagnostics.push({ severity: 'warning', message: `${path} is outside the project folder`, needs: 'outside-file', path });
  const blg = r.files.get(`/p/${job}.blg`);
  diagnostics.push(...parseBiberLog(blg ? new TextDecoder().decode(blg) : r.log).map(formatMessage));
  diagnostics.push(...departureDiagnostics(r.departures));
  if (r.status !== 0 && !diagnostics.some((d) => typeof d === 'string' && d.startsWith('error'))) diagnostics.push(`error: biber failed (exit ${r.status})`);
  for (const x of r.refused) diagnostics.push(`warning: biber output not taken: ${x}`);
  // what it wrote as it was is still this run's (ToolResult.unchanged)
  return { outputs: r.outputs, unchanged: [...r.files.keys()].filter((p) => !r.outputs.has(p)), diagnostics };
}

export function biberTool(options: BiberToolOptions): Tool {
  return {
    name: 'biber',
    fingerprint: (ctx) => biberFingerprint(ctx, options),
    async run(ctx): Promise<ToolResult> {
      const job = ctx.jobname;
      if (options.biblify && options.route !== 'native') return runBuiltin(ctx, options.biblify, options);
      if (!options.program || !options.binDir) {
        return {
          outputs: [],
          diagnostics: [
            `error: this document uses biblatex with biber, and biber is not available: it comes with a TeX Live installation (none was found, or it has no biber). Install TeX Live, or use biblatex's backend=bibtex.`,
          ],
        };
      }
      if (nativeProgramsUnavailable()) return { outputs: [], diagnostics: [BIBER_UNAVAILABLE] };
      if (!isNativeGrant(options.grant)) return { outputs: [], diagnostics: [BIBER_NEEDS_GRANT] };
      const bcfBytes = ctx.read(`/p/${job}.bcf`);
      if (!bcfBytes) return { outputs: [], diagnostics: [] };
      const sources = bcfSources(text(bcfBytes)!);
      const remote = sources.filter((s) => isRemote(s.name, s.location));
      if (remote.length) {
        return {
          outputs: [],
          diagnostics: remote.map((s) => `error: remote bibliography data source ${s.name} refused: TeXforge does not fetch documents' data from the network; download it into the project`),
        };
      }
      const files = new Map<string, Uint8Array>();
      const diagnostics: Array<string | generation.ToolDiagnostic> = [];
      const denied = new Set<string>();
      const refuse = (path: string) => {
        const d = ctx.denied?.(path) ?? null;
        if (d) denied.add(d);
      };
      const kpse = options.kpse?.(ctx);
      const standIns = new Map<string, string>();
      const bcf = renameBcfSources(text(bcfBytes)!, (s) => {
        if (s.type !== 'file' || isRemote(s.name, s.location)) return null;
        const p = projectRelative(s.name);
        if (p) {
          const inProject = ctx.read(searchedPath(ctx, s.name) ?? p);
          if (inProject) {
            files.set(p.slice(3), inProject);
            return null;
          }
          refuse(p);
          // Not in the project: from a tree (biber would ask kpsewhich), copied under its name.
          if (kpse && !s.name.includes('/')) {
            const found = kpse.findOne(s.name, formatById(6));
            const bytes = found ? ctx.read(found) : null;
            if (bytes) files.set(s.name, bytes);
          }
          return null;
        }
        // Outside the project: as the world gives it, under a stand-in name.
        const stand = standIn(standIns.size, s.name);
        standIns.set(stand, s.name);
        const at = toolPath(s.name);
        const bytes = at ? ctx.read(at) : null;
        if (bytes) files.set(stand, bytes);
        else if (at) refuse(at);
        return stand;
      });
      files.set(`${job}.bcf`, standIns.size > 0 ? new TextEncoder().encode(bcf) : bcfBytes);
      for (const path of denied) diagnostics.push({ severity: 'warning', message: `${path} is outside the project folder`, needs: 'outside-file', path });
      const conf = ctx.read('/p/biber.conf');
      if (conf) files.set('biber.conf', conf);
      const timeoutMs = options.timeoutMs ?? 120_000;
      const r = await runNative({
        grant: options.grant,
        program: options.program,
        args: [...(options.args ?? []), job],
        files,
        timeoutMs,
        env: nativeEnv(options.binDir),
        ...(options.scratchParent ? { scratchParent: options.scratchParent } : {}),
      });
      const outputs = new Map<string, Uint8Array | null>();
      for (const [rel, b] of r.outputs) outputs.set(`/p/${rel}`, b);
      let blg = r.outputs.get(`${job}.blg`);
      if (blg && standIns.size > 0) {
        blg = new TextEncoder().encode(restoreNames(new TextDecoder().decode(blg), standIns));
        outputs.set(`/p/${job}.blg`, blg);
      }
      diagnostics.push(...parseBiberLog(blg ? new TextDecoder().decode(blg) : restoreNames(r.stderr, standIns)).map(formatMessage));
      if (r.timedOut) diagnostics.push(`error: biber did not finish within ${Math.round(timeoutMs / 1000)} s and was stopped`);
      else if (r.error) diagnostics.push(`error: biber could not be started: ${r.error}`);
      else if (r.status !== 0 && !diagnostics.some((d) => typeof d === 'string' && d.startsWith('error'))) diagnostics.push(`error: biber failed (exit ${r.status})`);
      for (const x of r.refused) diagnostics.push(`warning: biber output not taken: ${x}`);
      return { outputs, diagnostics };
    },
  };
}
