/**
 * Replay an edit script through the real session (docs/12 §2), recording what was delivered and
 * the timings, and check it against the reference after every change (the step form) and at every
 * settle (the settled form).
 *
 * On a virtual clock (the default) time passes only by the cost model and the script's waits, so a
 * replay is a function of its script: a failure found by the fuzzer is reproduced, and minimised,
 * exactly. On the real clock (`tf replay --real`) the timings are measured.
 */
import type { FileChange, SessionMessage } from '@texforge/protocol';
import { RealClock, VirtualClock } from '../clock.ts';
import type { Clock, CostModel } from '../clock.ts';
import type { ConductorOptions, OpenTiming } from '../conductor.ts';
import { diagnosticOf } from '../conductor.ts';
import type { KeystrokeTiming } from '../timings.ts';
import { Session } from '../../session/session.ts';
import type { EngineFactory, EngineHost } from '../../host/engine-host.ts';
import type { TexTree } from '../../host/tree.ts';
import { formatBuild } from '../../host/tree.ts';
import { resolveDistribution } from '../../host/distribution.ts';
import { engineFor, enginePreviews } from '../../host/engines.ts';
import { engineBuildId } from '../../host/format.ts';
import { xxh64Hex } from '../../vfs/hash.ts';
import { CacheWatch, ensureLuaVar, luaVarDisk } from '../../host/luatex-var.ts';
import { ensureXeVar } from '../../host/xetex-seed.ts';
import { xeVarDisk } from '../../host/xetex-var.ts';
import { defaultResources } from '../../host/resources.ts';
import type { Tool } from '../../generation/tools.ts';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { MemoryDisk, NodeDisk } from '../../vfs/disk.ts';
import type { DiskSource, WritableDisk } from '../../vfs/disk.ts';
import { OutsideAccess } from '../../vfs/outside.ts';
import { PagedCheckpointStore } from '../../checkpoint/store.ts';
import {
  ClientView,
  compareBundles,
  compareClientSync,
  compareClientDiagnostics,
  compareDestinations,
  compareFixpoint,
  compareFollow,
  engineDiagnostics,
  compareHosts,
  comparePages,
  journalDivergence,
} from './compare.ts';
import type { Difference } from './compare.ts';
import { cleanBuild, Reference } from './reference.ts';
import { compareDviPages, compareDviSync, DviReference } from './dvi-check.ts';
import { MadeCache } from '../dvi-delivery.ts';
import { defaultDvips } from '../../session/dvips-route.ts';
import type { DvipsFactory } from '../../session/dvips-route.ts';
import type { ReferenceSpec } from './reference.ts';
import { referenceFigures } from './figures.ts';
import { figureOfKey } from '../../figures/figure-work.ts';
import type { Distribution } from '../../host/distribution.ts';
import type { Generation } from '../../generation/generation.ts';
import { DEFAULT_NOW, isChange, projectFiles } from './script.ts';
import type { EditScript, ScriptEvent } from './script.ts';

export type CheckForm = 'step' | 'settled' | 'order' | 'convergent' | 'crash' | 'stuck';

export interface ReplayFailure {
  /** Index of the event after which the check failed (-1: the opening). */
  event: number;
  form: CheckForm;
  diff: Difference;
  journal?: string;
}

export interface ReplayOptions {
  /** The `latex` route's converter (session/dvips-route.ts). Default `defaultDvips`. */
  dvips?: DvipsFactory;
  /** The trees with formats. Default: the distribution's, with its format (resolveDistribution). */
  tree?: TexTree;
  /** The rerun-loop tools. Default: the distribution's when the tree is, else none. */
  tools?: Tool[];
  /** BuildSettings.bibliography for the distribution's tools. Default 'auto'. */
  bibliography?: 'auto' | 'bibtex' | 'biber' | 'none';
  /**
   * BuildSettings.nativePrograms, for the session and for the distribution's tools alike (the
   * reference typesets the generation those tools made). Default false.
   */
  nativePrograms?: boolean;
  /** Preview mode (pages as pdf-objects, SyncTeX by page). Default true. */
  preview?: boolean;
  /** Virtual clock with the cost model (default), or the real one. */
  virtual?: boolean;
  costs?: CostModel;
  /** Check after every change (step), at every settle (settled), both (default), or none. */
  check?: 'none' | 'step' | 'settled' | 'both';
  /** Clean build from nothing at settles where the text is the original, for convergent documents. */
  convergent?: boolean;
  /** Stop at the first failure (default true). */
  stopAtFirst?: boolean;
  conductor?: Omit<ConductorOptions, 'host' | 'emit'>;
  engine?: EngineFactory;
  pollLimit?: number;
  loopLimit?: number;
  /** Progress, one line per event or check. */
  log?: (line: string) => void;
  /** Every message the session sent. */
  onMessage?: (m: SessionMessage, at: number) => void;
  /** Give up waiting for quiet after this many steps (default 2,000,000). */
  maxSteps?: number;
  /** A cap on checkpoint memory, to exercise eviction. */
  capBytes?: number;
  /** LuaLaTeX's cache tree, a directory (luatex-var.ts). Default the data directory's, made and seeded first. */
  luaVar?: string;
  /** XeTeX's cache tree, a directory (xetex-var.ts). Default the data directory's, made and filled first. */
  xeVar?: string;
  /**
   * The distribution, for a script with shell escape (`EditScript.shellEscape`): its runner is the
   * session's and the reference's. Default: the one the tree is resolved from.
   */
  distribution?: Distribution;
}

export interface ReplayResult {
  failures: ReplayFailure[];
  timings: KeystrokeTiming[];
  open: OpenTiming;
  /**
   * Checks made; `destinations`: names compared; `follows`: unasked forward replies compared;
   * `figures`: step checks not made because a TikZ figure was pending, `anew`: settled states
   * compared with their TikZ figures made anew (docs/19 §5.5).
   */
  checks: { step: number; settled: number; convergent: number; destinations: number; follows: number; figures: number; anew: number };
  referenceBoots: number;
  events: number;
  messages: number;
  /** Clock time at the end (virtual or real ms). */
  clockMs: number;
  wallMs: number;
  counts: Record<string, unknown>;
  totals: Record<string, number>;
  /** The session's pages and diagnostics at the end, as the client has them. */
  client: ClientView;
  /** The generation in force at the end: each file's length and content hash. */
  generation: Record<string, string>;
}

const enc = new TextEncoder();

export async function replay(script: EditScript, base = '.', o: ReplayOptions = {}): Promise<ReplayResult> {
  const wall0 = performance.now();
  let tree = o.tree;
  let tools = o.tools;
  const engineName = script.engine ?? 'pdflatex';
  const choice = engineFor(engineName);
  if (!choice.ok) throw new Error(choice.message);
  const format = choice.profile.format;
  // Shell escape (docs/10 §6), and with it TikZ's figures (docs/19 §5.5): the session's runner is the
  // distribution's; the reference's runs get the same, and figure jobs of their own.
  const shellEscape = script.shellEscape ?? 'off';
  let distribution = o.distribution;
  if (!tree) {
    const d = await resolveDistribution({ bibliography: o.bibliography ?? 'auto', nativePrograms: o.nativePrograms === true, kinds: [format], ...(shellEscape !== 'off' ? { shellEscape } : {}) });
    tree = d.tree;
    tools ??= d.tools;
    distribution ??= d.distribution;
  }
  if (shellEscape !== 'off' && !distribution) throw new Error(`replay: shell escape ${shellEscape} needs the distribution (ReplayOptions.distribution)`);
  tools ??= [];
  // LuaLaTeX: the session and the reference share one cache tree, made and seeded first.
  let luaVar: string | undefined;
  if (choice.profile.kind === 'luatex') {
    const resources = defaultResources();
    luaVar = o.luaVar ?? (await ensureLuaVar({ resources, tree, buildId: engineBuildId(resources.engineDir, formatBuild(choice.profile.format)) }));
  }
  // XeTeX: the same, for fontconfig's cache (xetex-var.ts).
  let xeVar: string | undefined;
  if (choice.profile.kind === 'xetex') xeVar = o.xeVar ?? (await ensureXeVar({ resources: defaultResources(), tree }));
  // XeTeX's preview needs a tfxetex with its preview back end (engines.ts enginePreviews).
  const preview = o.preview ?? enginePreviews(defaultResources().engineDir, choice.profile.kind);
  // The latex route: pages are made into PDF in the step that asks (so a replay does not depend on
  // how long a conversion takes), and the clean run's pages through the same converter and made
  // pages (dvi-check.ts).
  const dvi = format === 'dvilatex';
  const made = dvi ? new MadeCache() : null;
  let dviRef: DviReference | null = null;
  const virtual = o.virtual ?? true;
  const clock: Clock = virtual ? new VirtualClock(0) : new RealClock();
  const check = o.check ?? 'both';
  const log = o.log ?? (() => {});
  const stopAtFirst = o.stopAtFirst ?? true;
  const maxSteps = o.maxSteps ?? 2_000_000;
  const files = projectFiles(script, base);
  const original = new Map([...files].map(([k, v]) => [k, v.slice()]));
  const text = new Map([...files].map(([k, v]) => [k, v.slice()]));
  const versions = new Map<string, number>();
  // Files outside the project: a world folder on disk, the project in it (script.ts OutsideWorld).
  const ow = script.outside;
  let world: string | null = null;
  let projectRoot = '/project';
  let outsideVersion = 0;
  let disk: DiskSource;
  if (ow) {
    world = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tf-world-')));
    projectRoot = path.join(world, 'paper');
    for (const [k, v] of files) {
      fs.mkdirSync(path.dirname(path.join(projectRoot, k)), { recursive: true });
      fs.writeFileSync(path.join(projectRoot, k), v);
    }
    fs.mkdirSync(projectRoot, { recursive: true });
    for (const [k, v] of [...Object.entries(ow.files), ...Object.entries(ow.binary ?? {}).map(([b, x]) => [b, Buffer.from(x, 'base64')] as const)]) {
      fs.mkdirSync(path.dirname(path.join(world, k)), { recursive: true });
      fs.writeFileSync(path.join(world, k), v);
    }
    for (const [k, v] of Object.entries(ow.links ?? {})) fs.symlinkSync(path.join(world, v), path.join(projectRoot, k));
    disk = new NodeDisk(projectRoot);
  } else disk = new MemoryDisk(Object.fromEntries(files));
  const now = script.now ?? DEFAULT_NOW;
  const client = new ClientView();
  const failures: ReplayFailure[] = [];
  const checks = { step: 0, settled: 0, convergent: 0, destinations: 0, follows: 0, figures: 0, anew: 0 };
  let crashed: string | null = null;

  const session = new Session(
    {
      emit: (m) => {
        client.receive(m);
        o.onMessage?.(m, clock.now());
        if (m.type === 'status' && m.phase === 'failed' && m.detail === 'internal error') crashed ??= 'internal error';
        if (m.type === 'diagnostics' && m.items.some((d) => d.kind === 'internal' && d.message.startsWith('internal error'))) crashed = m.items.find((d) => d.message.startsWith('internal error'))!.message;
      },
      cacheDir: '/tmp',
    },
    {
      autoRun: false,
      watchOutside: false,
      clock,
      tree,
      tools,
      preview,
      project: () => disk,
      costs: o.costs,
      engine: o.engine,
      pollLimit: o.pollLimit,
      loopLimit: o.loopLimit,
      conductor: o.conductor,
      // Compression in this thread at once on the virtual clock (a replay must not depend on how long
      // the compressor's thread takes), in the session's worker thread on the real one.
      store: new PagedCheckpointStore({ zeroExcess: true, maxColdRun: Infinity, compressor: virtual ? 'inline' : 'worker', ...(o.capBytes !== undefined ? { capBytes: o.capBytes } : {}) }),
      ...(luaVar ? { luaVar } : {}),
      ...(xeVar ? { xeVar } : {}),
      ...(made ? { dvips: o.dvips ?? defaultDvips, dvipsInline: true, dvipsCache: made } : {}),
      // TikZ's figures: made before the run goes on (docs/19 §4.4), or in the background as the
      // application makes them.
      ...(shellEscape !== 'off' ? { distribution: distribution!, figureMode: script.figureMode ?? 'wait' } : {}),
    },
  );
  const dviPages = async (r: EngineHost, label: string, n: number): Promise<Difference | null> => {
    if (!session.converter) return { what: `${label}s`, detail: 'the session has no converter' };
    dviRef ??= new DviReference(session.converter, made!);
    return (await compareDviPages(client, r, dviRef, label)) ?? compareDviSync(client, n, r, label);
  };
  // Files outside the project change on disk, and the session applies such a change in order with
  // the editor's, when it takes it up (Session.outsideChanged → the conductor's pending list). A
  // reference compared with the session mid-run reads them as the session has read them, the disk
  // where it has not (CachedTree.asRead), as `projectWorld()` gives it the editor's changes the
  // session has applied. Once the session is quiet it must have taken up every change: the
  // reference then reads the disk itself.
  // (Confined, a path through a link out that the session may not read: whether it saw a file
  // there, which is all a run learns of it, VFS deniedFileSeen.)
  let outsideView: 'session' | 'disk' = 'disk';
  const sessionSees = (r: string): DiskSource => {
    const h = session.host;
    const a = session.outside;
    if (outsideView !== 'session' || !h || !a) return disk;
    const abs = r === '' ? projectRoot : path.join(projectRoot, r);
    if (a.inProject(abs) || a.allowed(abs)) return h.vfs.project.disk.asRead();
    const seen = h.vfs.deniedFileSeen(`/p/${r}`);
    if (seen === undefined) return disk;
    return { stat: (x) => (seen ? (disk.stat(x) ?? { kind: 'file', size: 0, mtime: 0 }) : null), read: () => null, list: () => null };
  };
  const projectView: DiskSource = ow
    ? { stat: (r) => sessionSees(r).stat(r), read: (r) => sessionSees(r).read(r), list: (r) => sessionSees(r).list(r) }
    : disk;
  const outsideKey = () => `${outsideView}:${outsideVersion}:${outsideView === 'session' ? (session.host?.vfs.outsideEpoch ?? 0) : 0}`;
  const outsideMake = () => {
    const seen = outsideView === 'session' ? session.host?.vfs.outsideAsRead() : null;
    return new OutsideAccess(projectRoot, ow!.setting, ...(seen ? [seen] : []));
  };
  const spec: ReferenceSpec = {
    project: projectView,
    main: script.main,
    now,
    tree,
    format,
    preview,
    engine: o.engine,
    pollLimit: o.pollLimit,
    loopLimit: o.loopLimit,
    ...(luaVar ? { cache: sessionView(() => session.cache, luaVarDisk(luaVar)) } : xeVar ? { cache: xeVarDisk(xeVar) } : {}),
    ...(ow ? { outside: { make: outsideMake, key: outsideKey } } : {}),
  };
  if (shellEscape !== 'off') {
    const level = shellEscape;
    spec.figures = () =>
      referenceFigures({
        distribution: distribution!,
        level,
        now,
        tree: tree!,
        format,
        ...(o.engine ? { engine: o.engine } : {}),
        ...(spec.cache ? { cache: spec.cache } : {}),
        ...(ow ? { outside: outsideMake } : {}),
      });
  }
  const ref = new Reference(spec);
  /** The reference's diagnostics as the session shows them (its own figures' errors, FigureWork.shown). */
  const refDiagnostics = (r: EngineHost, figures: Reference['figures']) => {
    const vo = (f: string) => r.vfs.versionOf(f);
    const out = [];
    for (const x of r.diagnostics) {
      const d = figures ? figures.shown(diagnosticOf(x, vo), r) : diagnosticOf(x, vo);
      if (d) out.push(d);
    }
    return out;
  };
  /**
   * A TikZ figure is asked for and not yet made, or made and not yet applied (docs/19 §4.4): the
   * session shows the picture inline meanwhile, which no clean run does. No step check then.
   */
  const figurePending = (): boolean => {
    const fw = session.figures;
    if (!fw) return false;
    return fw.busy || fw.landedCount > 0 || (session.host?.vfs.pendingTools.some((k) => figureOfKey(k) !== null) ?? false);
  };

  const fail = (event: number, form: CheckForm, diff: Difference, journal?: string) => {
    failures.push({ event, form, diff, ...(journal ? { journal } : {}) });
    log(`FAIL after event ${event} (${form}): ${diff.what}\n  ${diff.detail}${journal ? `\n  ${journal}` : ''}`);
  };

  // ---------------------------------------------------------------- driving the session

  let steps = 0;
  const step = async () => {
    steps++;
    try {
      return await session.step();
    } catch (e) {
      crashed ??= e instanceof Error ? (e.stack ?? e.message) : String(e);
      return { busy: false };
    }
  };
  const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, Math.max(0, ms)));

  /** Let the session work until clock time `t`. */
  const runUntil = async (t: number) => {
    for (;;) {
      if (clock.now() >= t) return;
      const r = await step();
      if (r.busy) continue;
      const wake = r.wakeAt !== undefined && r.wakeAt <= t ? Math.max(r.wakeAt, clock.now() + 0.001) : t;
      if (virtual) (clock as VirtualClock).advanceTo(wake);
      else await sleep(wake - clock.now());
      if (wake >= t) return;
    }
  };

  /** Until the session is quiet (settled or failed with nothing left to do). */
  const runQuiet = async (): Promise<boolean> => {
    const limit = steps + maxSteps;
    for (;;) {
      if (steps > limit) return false;
      const r = await step();
      if (r.busy) continue;
      const c = session.conductor!;
      if (r.wakeAt !== undefined) {
        if (virtual) (clock as VirtualClock).advanceTo(Math.max(r.wakeAt, clock.now() + 0.001));
        else await sleep(r.wakeAt - clock.now());
        continue;
      }
      if (c.quiet) return true;
      return false;
    }
  };

  // ---------------------------------------------------------------- checks

  const projectWorld = (): FileChange[] => session.host!.projectChanges();
  // The text of a world, for the follow check: the cursor's line is looked up in the text the
  // reference typeset, as the session looked it up in the text its pages came from (a change the
  // session has not taken yet, say a whole-file write, is in neither).
  const textIn = (world: FileChange[]) => (f: string): Uint8Array | null => {
    const w = world.find((x) => x.file === f);
    return w ? (w.text ?? null) : (text.get(f) ?? null);
  };

  const stepCheck = async (event: number): Promise<boolean> => {
    const host = session.host;
    const c = session.conductor;
    if (!host || !c || host.status === 'none') return true;
    if (figurePending()) {
      checks.figures++;
      return true;
    }
    checks.step++;
    outsideView = 'session';
    const C = host.clockNow;
    const world = projectWorld();
    const r = await ref.use(world, host.vfs.generation, C, host.status !== 'ready');
    ref.runTo(C, host.status !== 'ready');
    const d = compareHosts(host, r);
    if (d) {
      fail(event, 'step', d, journalDivergence(host, r));
      return false;
    }
    // What the client has is what a clean run has at the furthest point of this epoch.
    if (c.highWater > r.clockNow || (c.highWaterEnded && r.status === 'ready')) ref.runTo(c.highWater, c.highWaterEnded);
    const got = client.current();
    const dp = dvi
      ? await dviPages(r, 'delivered page', got.length)
      : preview
        ? compareBundles(client.currentBundles(), r, 'delivered page') ?? compareClientSync(client, got.length, r, 'delivered page')
        : comparePages(got, r.pages.slice(0, Math.max(got.length, c.deliveredUpTo)), 'delivered page');
    if (dp) {
      fail(event, 'step', dp, journalDivergence(host, r));
      return false;
    }
    if (got.length !== r.pages.length) {
      fail(event, 'step', { what: 'delivered page count', detail: `${got.length} current at the client / ${r.pages.length} shipped by the reference at clock ${r.clockNow} (high water ${c.highWater})` });
      return false;
    }
    const dd = compareClientDiagnostics(engineDiagnostics(client.diagnostics), refDiagnostics(r, ref.figures));
    if (dd) {
      fail(event, 'step', dd);
      return false;
    }
    const dz = preview ? (compareDestinations(client, r, got.length, checks) ?? compareFollow(client, r, textIn(world), got.length, checks)) : null;
    if (dz) {
      fail(event, 'step', dz);
      return false;
    }
    return true;
  };

  const settledCheck = async (event: number): Promise<boolean> => {
    const host = session.host!;
    const c = session.conductor!;
    checks.settled++;
    outsideView = 'disk';
    if (client.phaseEpoch !== c.epoch || (client.phase !== 'settled' && client.phase !== 'failed')) {
      fail(event, 'settled', { what: 'status', detail: `quiet, but the client last heard ${client.phase} in epoch ${client.phaseEpoch} (session epoch ${c.epoch})` });
      return false;
    }
    if (client.phaseEpoch <= client.epochAtChange) {
      fail(event, 'order', { what: 'settled', detail: `settled in epoch ${client.phaseEpoch}, not after the last change (sent at epoch ${client.epochAtChange})` });
      return false;
    }
    const generation = host.vfs.generation;
    const world = projectWorld();
    const r = await ref.use(world, generation);
    ref.runToEnd();
    const got = client.current();
    const count = got.length !== r.pages.length ? { what: 'settled page count', detail: `${got.length} (session) / ${r.pages.length} (reference)` } : null;
    const dp = dvi
      ? (count ?? (await dviPages(r, 'settled page', got.length)))
      : preview
        ? count ?? compareBundles(client.currentBundles(), r, 'settled page') ?? compareClientSync(client, got.length, r, 'settled page')
        : comparePages(got, r.pages, 'settled page');
    if (dp) {
      fail(event, 'settled', dp, journalDivergence(host, r));
      return false;
    }
    if (preview && client.phase === 'settled') {
      const prov = client.currentBundles().filter((b) => b.provisional).map((b) => b.index);
      if (prov.length > 0) {
        fail(event, 'settled', { what: 'provisional pages', detail: `settled with provisional pages ${prov.join(', ')}` });
        return false;
      }
    }
    const dd =
      compareClientDiagnostics(engineDiagnostics(client.diagnostics), refDiagnostics(r, ref.figures)) ??
      compareClientDiagnostics(client.diagnostics.filter((x) => x.kind === 'tool'), c.toolDiagnostics);
    if (dd) {
      fail(event, 'settled', dd);
      return false;
    }
    const dz = preview ? (compareDestinations(client, r, got.length, checks) ?? compareFollow(client, r, textIn(world), got.length, checks)) : null;
    if (dz) {
      fail(event, 'settled', dz);
      return false;
    }
    const last = c.decisions.at(-1);
    if (client.phase === 'settled' && r.status === 'finished' && !(last?.kind === 'settled' && last.unconverged)) {
      const df = compareFixpoint(generation, r.vfs.overlayOutputs());
      if (df) {
        fail(event, 'settled', df);
        return false;
      }
    }
    if (client.phase === 'settled' && r.status !== 'finished') {
      fail(event, 'settled', { what: 'status', detail: `the session settled; the clean pass ended ${r.status} ${JSON.stringify(r.death)}` });
      return false;
    }
    if (client.phase === 'failed' && r.status === 'finished' && r.history < 3) {
      fail(event, 'settled', { what: 'status', detail: `the session failed; the clean pass finished with history ${r.history}` });
      return false;
    }
    return figuresAnew(event, generation);
  };

  /**
   * TikZ's figures made anew (docs/19 §5.5, §9.3): seeded with the session's generation, the
   * reference takes the figures in it as state (TikZ's MD5 rule), so a figure the session promoted
   * that is not what its picture makes would pass the settled check. So the settled pages are also
   * compared with a clean run from the generation without its figure files, every figure made by
   * a job in the world as it is. Only where every such job made its figure: a job that made none
   * (an error anywhere in the document) leaves TikZ the older picture, the MD5 rule's own case.
   */
  const anewRef: { ref: Reference | null } = { ref: null };
  const figuresAnew = async (event: number, generation: Generation): Promise<boolean> => {
    if (!spec.figures || dvi || client.phase !== 'settled') return true;
    const paths: string[] = [];
    for (const [p] of generation.entries()) {
      const m = /^(\/p\/.+)\.md5$/.exec(p);
      if (m) paths.push(p, `${m[1]}.pdf`, `${m[1]}.dpth`);
    }
    if (paths.length === 0) return true;
    const anew = (anewRef.ref ??= new Reference(spec));
    const r = await anew.use(projectWorld(), generation.without(paths));
    anew.runToEnd();
    if (!anew.figures!.allMade() || r.status !== 'finished') return true;
    checks.anew++;
    const got = client.current();
    const dp =
      got.length !== r.pages.length
        ? { what: 'settled page count, figures made anew', detail: `${got.length} (session) / ${r.pages.length} (reference)` }
        : preview
          ? (compareBundles(client.currentBundles(), r, 'settled page, figures made anew') ?? compareClientSync(client, got.length, r, 'settled page, figures made anew'))
          : comparePages(got, r.pages, 'settled page, figures made anew');
    if (dp) {
      fail(event, 'settled', dp, journalDivergence(session.host!, r));
      return false;
    }
    return true;
  };

  const convergentCheck = async (event: number): Promise<boolean> => {
    if (!o.convergent || client.phase !== 'settled') return true;
    for (const [k, v] of original) {
      const t = text.get(k);
      if (!t || t.length !== v.length || t.some((b, i) => b !== v[i])) return true;
    }
    if (text.size !== original.size) return true;
    checks.convergent++;
    outsideView = 'disk';
    const cb = await cleanBuild(spec, projectWorld());
    try {
      if (!cb.settled) {
        fail(event, 'convergent', { what: 'clean build', detail: `did not settle in ${cb.passes} passes` });
        return false;
      }
      const got = client.current();
      const count = got.length !== cb.host.pages.length ? { what: 'convergent page count', detail: `${got.length} / ${cb.host.pages.length}` } : null;
      const dp = dvi
        ? (count ?? (await dviPages(cb.host, 'convergent page', got.length)))
        : preview
          ? count ?? compareBundles(client.currentBundles(), cb.host, 'convergent page') ?? compareClientSync(client, got.length, cb.host, 'convergent page')
          : comparePages(got, cb.host.pages, 'convergent page');
      if (dp) {
        fail(event, 'convergent', dp);
        return false;
      }
      return true;
    } finally {
      cb.ref.dispose();
    }
  };

  const afterAll = async (event: number): Promise<boolean> => {
    if (crashed) {
      fail(event, 'crash', { what: 'internal error', detail: crashed });
      return false;
    }
    if (client.violations.length > 0) {
      fail(event, 'order', { what: 'ordering', detail: client.violations.join('; ') });
      return false;
    }
    const gaps = client.gaps();
    if (gaps.length > 0) {
      fail(event, 'order', { what: 'pages', detail: `current pages after a gap: ${gaps.join(', ')}` });
      return false;
    }
    return true;
  };

  // ---------------------------------------------------------------- the script

  const send = (m: Parameters<Session['receive']>[0]) => {
    if (m.type === 'files') client.sentChange();
    session.receive(m);
  };

  send({
    type: 'open',
    root: projectRoot,
    main: script.main,
    engine: engineName,
    settings: {
      shellEscape,
      bibliography: tools.length > 0 ? (o.bibliography ?? 'auto') : 'none',
      date: { fixed: now },
      ...(o.nativePrograms ? { nativePrograms: true } : {}),
      ...(ow ? { outside: ow.setting } : {}),
    },
  });

  let pendingStep = false;
  let ok = true;
  const events = script.events;
  for (let i = 0; i < events.length && ok; i++) {
    const ev: ScriptEvent = events[i]!;
    await runUntil(clock.now() + (ev.wait ?? 0));
    if (pendingStep && (check === 'step' || check === 'both')) {
      ok = (await stepCheck(i - 1)) && ok;
      pendingStep = false;
      if (!ok && stopAtFirst) break;
      ok = true;
    }
    ok = (await afterAll(i - 1)) || !stopAtFirst;
    if (!ok) break;
    switch (ev.type) {
      case 'edit': {
        const old = text.get(ev.file) ?? new Uint8Array(0);
        const from = Math.min(ev.from, old.length);
        const to = Math.min(Math.max(ev.to, from), old.length);
        const ins = enc.encode(ev.insert);
        const next = new Uint8Array(old.length - (to - from) + ins.length);
        next.set(old.subarray(0, from), 0);
        next.set(ins, from);
        next.set(old.subarray(to), from + ins.length);
        text.set(ev.file, next);
        const version = (versions.get(ev.file) ?? 0) + 1;
        versions.set(ev.file, version);
        send({ type: 'files', changes: [{ file: ev.file, version, edits: [{ from, to, insert: ins }] }] });
        const cursor = { file: ev.file, offset: ev.cursor ?? from + ins.length };
        client.sentView(cursor, true);
        send({ type: 'view', pages: null, cursor, follow: true });
        pendingStep = true;
        break;
      }
      case 'write': {
        const t = enc.encode(ev.text);
        text.set(ev.file, t);
        const version = (versions.get(ev.file) ?? 0) + 1;
        versions.set(ev.file, version);
        send({ type: 'files', changes: [{ file: ev.file, version, text: t }] });
        pendingStep = true;
        break;
      }
      case 'replace': {
        // A figure regenerated on disk: the client sends its whole new content, as for any file
        // changed on disk that it reports (`tf watch`).
        const t = new Uint8Array(Buffer.from(ev.base64, 'base64'));
        text.set(ev.file, t);
        const version = (versions.get(ev.file) ?? 0) + 1;
        versions.set(ev.file, version);
        send({ type: 'files', changes: [{ file: ev.file, version, text: t }] });
        pendingStep = true;
        break;
      }
      case 'delete': {
        text.delete(ev.file);
        const version = (versions.get(ev.file) ?? 0) + 1;
        versions.set(ev.file, version);
        send({ type: 'files', changes: [{ file: ev.file, version, deleted: true }] });
        pendingStep = true;
        break;
      }
      case 'outside': {
        // Another program writes a file outside the project; the session hears of it as from its
        // watcher (Session.outsideChanged, with what it watches), the reference reads it anew.
        if (!world) break;
        const p = path.join(world, ev.path);
        if (ev.text === null && ev.base64 === undefined) fs.rmSync(p, { force: true });
        else {
          fs.mkdirSync(path.dirname(p), { recursive: true });
          fs.writeFileSync(p, ev.base64 !== undefined ? Buffer.from(ev.base64, 'base64') : ev.text!);
        }
        outsideVersion++;
        // A change for the session only if it had read the file as it was (else it reads it anew).
        if (session.outsideChanged(session.host?.vfs.watched().map((w) => w.path) ?? []) > 0) client.sentChange();
        pendingStep = true;
        break;
      }
      case 'view':
        client.sentView({ file: ev.file, offset: ev.cursor }, true);
        send({ type: 'view', pages: null, cursor: { file: ev.file, offset: ev.cursor }, follow: true });
        break;
      case 'rest':
        await runUntil(clock.now() + 400);
        break;
      case 'settle': {
        const quiet = await runQuiet();
        if (!quiet) {
          fail(i, 'stuck', { what: 'quiet', detail: `the session did not become quiet in ${maxSteps} steps (phase ${session.conductor?.phase})` });
          ok = false;
          break;
        }
        if (pendingStep && (check === 'step' || check === 'both')) ok = (await stepCheck(i)) && ok;
        pendingStep = false;
        if (ok && (check === 'settled' || check === 'both')) ok = await settledCheck(i);
        if (ok) ok = await convergentCheck(i);
        if (!stopAtFirst) ok = true;
        break;
      }
    }
    log(`event ${i} ${ev.type} @${clock.now().toFixed(1)} epoch ${session.conductor?.epoch} ${session.conductor?.phase}`);
  }
  if (ok || !stopAtFirst) {
    const quiet = await runQuiet();
    if (!quiet) fail(events.length, 'stuck', { what: 'quiet', detail: `not quiet at the end (phase ${session.conductor?.phase})` });
    else {
      if (pendingStep && check !== 'none' && check !== 'settled') await stepCheck(events.length);
      if (check === 'settled' || check === 'both') await settledCheck(events.length);
      await convergentCheck(events.length);
    }
    await afterAll(events.length);
  }

  const c = session.conductor!;
  anewRef.ref?.dispose();
  const result: ReplayResult = {
    failures,
    timings: c ? [...c.timings] : [],
    open: c?.open ?? { started: 0 },
    checks,
    referenceBoots: ref.boots + (anewRef.ref?.boots ?? 0),
    events: events.length,
    messages: client.messages,
    clockMs: clock.now(),
    wallMs: performance.now() - wall0,
    counts: c ? JSON.parse(JSON.stringify(c.counts)) : {},
    totals: session.host ? { ...session.host.totals } : {},
    client,
    generation: Object.fromEntries((session.host?.vfs.generation.entries() ?? []).map(([p, b]) => [p, `${b.length}:${xxh64Hex(b)}`])),
  };
  ref.dispose();
  session.dispose();
  if (world) fs.rmSync(world, { recursive: true, force: true });
  return result;
}

export { isChange };

/**
 * LuaTeX's cache tree as the session sees it, for the reference runs: the session's own view (its
 * runs write only that, in memory: luatex-var.ts `luaVarDisk`), so that a reference run finds the
 * faces the session has built, as a clean run does once they are made in the tree; without the
 * session's miss reporting. `own` until the session has one.
 */
function sessionView(cache: () => WritableDisk | null, own: WritableDisk): WritableDisk {
  const v = (): WritableDisk => {
    const c = cache();
    return c instanceof CacheWatch ? c.base : own;
  };
  return {
    stat: (rel) => v().stat(rel),
    read: (rel) => v().read(rel),
    list: (rel) => v().list(rel),
    failure: (rel) => v().failure?.(rel) ?? null,
    write: (rel, bytes) => v().write(rel, bytes),
    mkdir: (rel) => v().mkdir(rel),
    unlink: (rel) => v().unlink(rel),
    rename: (from, to) => v().rename(from, to),
  };
}
