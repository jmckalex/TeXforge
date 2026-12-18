/**
 * Shell escape and TikZ's figures for the master oracle's reference (docs/19 §5.5,
 * `ReferenceSpec.figures`): each run's requests go to the runner the session has (the
 * distribution's, at the session's level and grant), and its figure requests to figure jobs of the
 * reference's own, in wait mode, with the session's options (session.ts `#start`). Nothing made
 * for one world is used in another (`fresh`), so a figure reused by the session is checked against
 * one made anew.
 */
import type { Diagnostic } from '@texforge/protocol';
import { FigureWork } from '../../figures/figure-work.ts';
import type { Distribution } from '../../host/distribution.ts';
import type { EngineFactory, EngineHost } from '../../host/engine-host.ts';
import { formatRecipe } from '../../host/format.ts';
import type { FormatKind, TexTree } from '../../host/tree.ts';
import type { WritableDisk } from '../../vfs/disk.ts';
import type { OutsideAccess } from '../../vfs/outside.ts';
import type { ReferenceFigures } from './reference.ts';

export interface ReferenceFiguresOptions {
  /** The distribution whose runner the session has (`Distribution.shellEscape`). */
  distribution: Distribution;
  /** BuildSettings.shellEscape, as the session was opened with. */
  level: 'restricted' | 'full';
  now: number;
  tree: TexTree;
  format: FormatKind;
  engine?: EngineFactory;
  /** The cache tree /v (LuaLaTeX, XeTeX), as the reference's. */
  cache?: WritableDisk;
  /** Files outside the project, as the reference's runs read them. */
  outside?: () => OutsideAccess;
}

export function referenceFigures(o: ReferenceFiguresOptions): ReferenceFigures {
  const shellEscape = o.distribution.shellEscape;
  if (!shellEscape) throw new Error('the distribution has no shell-escape runner');
  // The program a figure request must name: the format's (session.ts `progname`).
  const progname = formatRecipe(o.format).name;
  let work: FigureWork | null = null;
  const workFor = (host: EngineHost): FigureWork =>
    (work ??= new FigureWork({
      main: host.vfs,
      progname,
      mode: 'wait',
      now: () => 0,
      env: {
        jobname: host.jobname,
        now: o.now,
        tree: o.tree,
        format: o.format,
        ...(o.engine ? { engine: o.engine } : {}),
        ...(o.cache ? { cache: o.cache } : {}),
        ...(o.outside ? { outside: o.outside() } : {}),
        // A job's own shell escape: the session's level and grant, no figures (no nesting).
        system: (vfs) => {
          const r = shellEscape(vfs, o.level, progname, { diagnostic: () => undefined, needsGrant: () => undefined });
          return (command) => r.system(command);
        },
      },
    }));
  return {
    system(host) {
      const fw = workFor(host);
      let heard: string[] = [];
      let needsGrant = false;
      const r = shellEscape(host.vfs, o.level, progname, {
        diagnostic: (m) => void heard.push(m),
        needsGrant: () => void (needsGrant = true),
        figures: fw.hookFor(host.vfs),
      });
      // As the session's handler: a request's messages become the run's `shell` diagnostics.
      return (command) => {
        heard = [];
        needsGrant = false;
        const status = r.system(command);
        for (const m of heard) host.shellNote(m, needsGrant);
        return status;
      };
    },
    async runAll() {
      if (!work) return;
      await work.runAll();
      // No conductor takes the landings: a figure landed is not pending (FigureWork.shown).
      work.takeLanded();
    },
    fresh() {
      work?.dispose();
      work = null;
    },
    shown(d: Diagnostic, host: EngineHost) {
      return work ? work.shown(d, host.vfs) : d;
    },
    allMade() {
      return !work || work.failedCount === 0;
    },
    dispose() {
      work?.dispose();
      work = null;
    },
  };
}
