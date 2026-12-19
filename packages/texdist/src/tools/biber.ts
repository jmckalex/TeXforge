/**
 * biber as a rerun-loop tool (docs/05 §7, docs/10 §6): the native program of the machine's
 * TeX Live, run in a scratch directory populated from the file layer (the `.bcf` and the data
 * sources it names), with a time limit. Its `.bbl` and `.blg` go into the generation.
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
import { bcfSources, projectRelative, renameBcfSources, text, toolPath } from './aux.ts';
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
    const p = projectRelative(s.name) ?? toolPath(s.name);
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
 * What a document that needs biber is told where TeXforge starts no native program
 * (`nativeProgramsUnavailable`: Windows). No `needs`: no grant would help, so none is offered.
 */
export const BIBER_UNAVAILABLE = {
  severity: 'warning',
  message:
    'The bibliography needs biber, a program installed on this computer, and TeXforge does not run such programs on Windows yet, so its citations stay unresolved. biblatex with backend=bibtex works: TeXforge runs BibTeX itself.',
} as const;

export function biberTool(options: BiberToolOptions): Tool {
  return {
    name: 'biber',
    fingerprint: (ctx) => biberFingerprint(ctx, options),
    async run(ctx): Promise<ToolResult> {
      const job = ctx.jobname;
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
          const inProject = ctx.read(p);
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
