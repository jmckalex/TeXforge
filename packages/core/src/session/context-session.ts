/**
 * A ConTeXt LMTX document's session (docs/20-context.md). With an engine that has the live mode,
 * the conductor's sliced timeline (context-live.ts), opened here once the cache tree is ready;
 * without, as here: full runs, as `context` makes them, after each change. The protocol is the
 * same as for a LaTeX document: pages (here each the whole PDF, `pdf-file`, as a document typeset
 * without the preview's slicing has them), SyncTeX, diagnostics with their file and line, the
 * Outline from the `.tuc`, the logs, forward and inverse search, export.
 *
 * One VFS for the session (project, trees, ConTeXt's cache tree as /v). A run is a series of
 * passes (context-run.ts), one an actor step: between passes messages are taken, and a change
 * that touches a file the last pass read abandons the run and starts another. A page is sent again
 * only when what it draws (pdf-pages.ts) or its SyncTeX records changed.
 *
 * Opened by Session (session.ts) when a project's engine is `context`.
 */
import fs from 'node:fs';
import nodePath from 'node:path';
import { createHash } from 'node:crypto';
import type { ClientMessage, Diagnostic, FileId, OpenProject, SessionContext, SessionMemory, SessionMessage, PdfObject } from '@texforge/protocol';
import { localNoonAsUtc } from '@texforge/engine-wasm';
import type { Distribution, DistributionOptions } from '../host/distribution.ts';
import { NoTexLive, openDistribution } from '../host/distribution.ts';
import type { SessionResources } from '../host/resources.ts';
import type { TexTree } from '../host/tree.ts';
import { CONTEXT_TREES, contextBuildId, contextLayout, contextVarDir, contextVarDisk, contextVarReady, prepareContextVar } from '../host/context-var.ts';
import { PrepareFailed, prepareContext } from '../host/prepare.ts';
import { forwardSearch, inverseSearch } from '../sync/search.ts';
import type { SyncData } from '../sync/search.ts';
import { splitWholeSynctex } from '../sync/synctex.ts';
import type { DiskSource } from '../vfs/disk.ts';
import { NodeDisk } from '../vfs/disk.ts';
import { createHost } from '../vfs/host.ts';
import type { Host } from '../vfs/host.ts';
import { OutsideAccess } from '../vfs/outside.ts';
import { ContextLive, contextLiveEngine } from './context-live.ts';
import { contextFileId } from './context-log.ts';
import { ContextJob } from './context-run.ts';
import type { ContextOutcome } from './context-run.ts';
import { contextNamesMessage } from './context-names.ts';
import { contextStructure } from './context-tuc.ts';
import { writeAtomically } from './export.ts';
import { DISK, LineHistory } from './lines.ts';
import { bounded, LOG_ENGINE, LOG_INDEX, LOG_TERMINAL } from './logs.ts';
import type { LogEntry, LogIndex, LogPlace } from './logs.ts';
import { pdfPages } from './pdf-pages.ts';

export interface ContextSessionOptions {
  resources: SessionResources;
  distribution?: Distribution | ((o: DistributionOptions) => Promise<Distribution>);
  project?: (root: string) => DiskSource;
  /** The cache tree may be made in a worker (prepare.ts): the trees are the resources' own. */
  mayPrepare: boolean;
  /** ConTeXt flags after TeXforge's (tests, the gate). */
  extraArgs?: string[];
  /** Typeset live when the engine can (context-live.ts `contextLiveEngine`). Default true. */
  live?: boolean;
  /** A paper's opened folder (session/paper-folder.ts; `OutsideAccess.also`). */
  also?: readonly string[];
}

interface HeldPage {
  key: string;
  sync: SyncData | null;
}

/** The files and versions a run was made from. */
type Versions = Record<FileId, number>;

const enc = new TextEncoder();

/**
 * A run starts once the text has been still this long: each pass holds the core's thread for its
 * whole length (a second for a short document), so one is not begun at every keystroke.
 */
export const CONTEXT_QUIET_MS = 300;

export class ContextSession {
  readonly context: SessionContext;
  readonly options: ContextSessionOptions;
  #m: OpenProject | null = null;
  #state: 'none' | 'opening' | 'ready' | 'failed' = 'none';
  #disposed = false;
  #host: Host | null = null;
  #lines: LineHistory | null = null;
  #early: ClientMessage[] = [];
  #spec: Omit<ConstructorParameters<typeof ContextJob>[0], 'tuc' | 'print'> | null = null;
  #epoch = 0;
  #job: ContextJob | null = null;
  #jobVersions: Versions = {};
  /** A run is wanted (a change, the first open, Typeset from Scratch). */
  #want = false;
  #pumping: Promise<void> | null = null;
  #tuc: Uint8Array | null = null;
  #pages: HeldPage[] = [];
  /** What the pages were made from: their versions, the last PDF, log and terminal. */
  #made: { versions: Versions; pdf: Uint8Array | null; outcome: ContextOutcome; epoch: number } | null = null;
  #outsideMisses = new Set<string>();
  #exports: Array<Extract<ClientMessage, { type: 'export' }>> = [];
  #structureKey = '';
  /** When the client last changed a file, and the timer that waits for the text to be still. */
  #lastChange = 0;
  #quietTimer: ReturnType<typeof setTimeout> | null = null;
  /** The live session, when the engine has the live mode: it takes every message from then on. */
  #live: ContextLive | null = null;

  constructor(context: SessionContext, options: ContextSessionOptions) {
    this.context = context;
    this.options = options;
  }

  #emit(m: SessionMessage, transfer?: ArrayBuffer[]): void {
    if (!this.#disposed) this.context.emit(m, transfer);
  }

  #fail(message: string, detail: string, kind: Diagnostic['kind'] = 'tool', help?: string): void {
    this.#state = 'failed';
    this.#emit({ type: 'diagnostics', epoch: 0, from: 0, items: [{ severity: 'error', kind, message, ...(help ? { help } : {}) }] });
    this.#emit({ type: 'status', phase: 'failed', epoch: 0, current: 0, detail });
  }

  // ------------------------------------------------------------------ opening

  open(m: OpenProject): void {
    if (this.#state !== 'none') return;
    this.#m = m;
    this.#state = 'opening';
    this.#emit({ type: 'status', phase: 'booting', epoch: 0, current: 0, detail: 'opening the TeX distribution' });
    void this.#opening(m);
  }

  async #opening(m: OpenProject): Promise<void> {
    const resources = this.options.resources;
    let dist: Distribution;
    try {
      const d = this.options.distribution;
      dist = typeof d === 'function' || d === undefined
        ? await (d ?? openDistribution)({ resources, shellEscape: m.settings.shellEscape, nativePrograms: m.settings.nativePrograms === true, engine: CONTEXT_TREES })
        : d;
    } catch (e) {
      if (this.#disposed) return;
      const msg = (e as Error).message;
      if (e instanceof NoTexLive) return this.#fail(msg, 'no TeX Live', 'tool', e.searched.length > 0 ? `Looked in: ${e.searched.join('; ')}.` : undefined);
      return this.#fail(`the TeX distribution could not be opened: ${msg}`, 'no TeX distribution');
    }
    if (this.#disposed) return;
    const tree = dist.tree;
    const layout = contextLayout(tree);
    if (!layout.ok) return this.#fail(layout.message, 'ConTeXt is not available', 'tool', layout.help);
    let buildId: string;
    try {
      buildId = contextBuildId(resources.engineDir);
    } catch {
      return this.#fail('This copy of TeXforge has no ConTeXt engine (tfluametatex).', 'ConTeXt is not available', 'tool');
    }
    const dir = contextVarDir(resources, tree, buildId);
    if (!contextVarReady(dir)) {
      this.#emit({ type: 'status', phase: 'booting', epoch: 0, current: 0, detail: `ConTeXt: making its file database and format, once for this TeX distribution (${tree.label}); this takes several seconds` });
      try {
        const shared = this.options.mayPrepare ? prepareContext({ tree, dir, resources }) : null;
        let done = false;
        if (shared) {
          try {
            await shared;
            done = true;
          } catch (e) {
            if (!(e instanceof PrepareFailed) || !e.elsewhere) throw e;
          }
        }
        if (!done) {
          const r = await prepareContextVar({ tree, dir, buildId, engineDir: resources.engineDir });
          if (!r.ok) throw new Error(r.error ?? 'ConTeXt could not be prepared');
        }
      } catch (e) {
        if (this.#disposed) return;
        return this.#fail(`ConTeXt could not be prepared: ${(e as Error).message}`, 'ConTeXt could not be prepared', 'internal');
      }
      if (this.#disposed) return;
    }
    this.#start(m, tree, dist, layout.env, dir);
  }

  #start(m: OpenProject, tree: TexTree, dist: Distribution, env: Record<string, string>, dir: string): void {
    const outside = nodePath.isAbsolute(m.root) && fs.existsSync(m.root) ? new OutsideAccess(m.root, m.settings.outside ?? [], new NodeDisk('/'), undefined, tree.fontCaches ?? []) : null;
    if (outside && this.options.also) outside.also = this.options.also;
    const projectOf = this.options.project ?? dist.project;
    // As EngineHost has it: with the folder's host path, the VFS reads it itself and confines it
    // as BuildSettings.outside says (OutsideAccess.project); else the distribution's ConfinedDisk.
    const project = outside && !this.options.project ? outside.project(new NodeDisk(outside.root)) : projectOf(m.root);
    const jobname = nodePath.posix.basename(m.main).replace(/\.(tex|mkxl|mkiv|mkvi)$/i, '');
    const now = typeof m.settings.date === 'object' ? m.settings.date.fixed : localNoonAsUtc();
    const engineDir = this.options.resources.engineDir;
    // The session's view of the cache tree: what its runs write stays in memory (context-var.ts).
    const cache = contextVarDisk(dir);
    if (this.options.live !== false && contextLiveEngine(engineDir)) {
      try {
        this.#live = new ContextLive({
          emit: (x, t) => this.#emit(x, t),
          project: outside && !this.options.project ? new NodeDisk(outside.root) : projectOf(m.root),
          outside,
          main: m.main,
          jobname,
          now,
          tree,
          env,
          varDir: dir,
          cache,
          engineDir,
          ...(this.options.extraArgs ? { extra: [...this.options.extraArgs] } : {}),
        });
      } catch (e) {
        return this.#fail(`the project could not be opened: ${(e as Error).message}`, 'the project could not be opened', 'internal');
      }
      this.#state = 'ready';
      this.#names(tree);
      const early = this.#early;
      this.#early = [];
      for (const e of early) this.#live.receive(e);
      return;
    }
    let host: Host;
    try {
      host = createHost({
        project,
        ...(outside ? { outside, onOutsideMiss: (p: string) => this.#outsideMisses.add(p) } : {}),
        trees: tree.disks,
        treeFingerprints: tree.fingerprints,
        jobname,
        clock: now,
        cache,
        generatedExtensions: ['tuc', 'tua', 'pdf', 'synctex'],
        promoteExclude: ['pdf', 'synctex', 'log', 'tua'].map((x) => `${jobname}.${x}`),
      });
    } catch (e) {
      return this.#fail(`the project could not be opened: ${(e as Error).message}`, 'the project could not be opened', 'internal');
    }
    this.#host = host;
    this.#lines = new LineHistory((f) => host.vfs.project.disk.file(f)?.bytes ?? null);
    this.#spec = {
      host,
      main: m.main,
      jobname,
      now,
      env,
      fmt: '/v/formats/cont-en.fmt',
      lua: '/v/formats/cont-en.lui',
      engineDir: this.options.resources.engineDir,
      layout: outside ? outside.engineLayout() : null,
      ...(this.options.extraArgs ? { extra: [...this.options.extraArgs] } : {}),
      carryOn: true,
    };
    this.#state = 'ready';
    this.#want = true;
    this.#names(tree);
    const early = this.#early;
    this.#early = [];
    for (const e of early) this.receive(e);
    this.#kick();
  }

  /** Completion's commands, from the trees' ConTeXt (context-names.ts), once the first run has begun. */
  #names(tree: TexTree): void {
    setImmediate(() => {
      if (this.#disposed) return;
      const names = contextNamesMessage(tree.disks);
      if (names) this.#emit(names);
    });
  }

  // ------------------------------------------------------------------ messages

  receive(m: ClientMessage): void {
    if (this.#disposed) return;
    if (this.#live) {
      if (m.type === 'open') this.#emit({ type: 'diagnostics', epoch: this.#live.conductor.epoch, from: 0, items: [{ severity: 'error', kind: 'internal', message: 'this session already has a project open' }] });
      else this.#live.receive(m);
      return;
    }
    if (this.#state === 'opening' && m.type !== 'resource' && m.type !== 'export' && m.type !== 'forward' && m.type !== 'inverse' && m.type !== 'definition') {
      if (m.type === 'files' || m.type === 'disk' || m.type === 'clear-cache') this.#early.push(m);
      return;
    }
    switch (m.type) {
      case 'open':
        if (this.#state === 'none') this.open(m);
        else this.#emit({ type: 'diagnostics', epoch: this.#epoch, from: 0, items: [{ severity: 'error', kind: 'internal', message: 'this session already has a project open' }] });
        return;
      case 'files': {
        const host = this.#host;
        if (!host) return;
        this.#lines!.apply(m.changes);
        this.#lastChange = performance.now();
        if (host.vfs.apply(m.changes) !== null || this.#job) this.#want = true;
        break;
      }
      case 'disk': {
        const host = this.#host;
        if (!host || !Array.isArray(m.files)) return;
        const changed = host.vfs.outsideDiffers(host.vfs.diskPaths(m.files.filter((f): f is string => typeof f === 'string' && f !== '')));
        if (changed.length > 0 && host.vfs.outsideChanged(changed) !== null) this.#want = true;
        break;
      }
      case 'clear-cache':
        // Typeset from Scratch: without the last run's .tuc (the cache tree, ConTeXt's own, stays).
        this.#tuc = null;
        this.#want = true;
        break;
      case 'forward':
        this.#emit({ type: 'forward', id: m.id, hits: this.#forward(m.file, m.offset) });
        return;
      case 'inverse': {
        const hit = this.#inverse(m.page, m.x, m.y);
        this.#emit({ type: 'inverse', id: m.id, file: hit?.file ?? '', line: hit?.line ?? 0, version: hit?.version ?? 0 });
        return;
      }
      case 'resource':
        this.#resources(m.objects);
        return;
      case 'export':
        this.#exports.push(m);
        break;
      case 'definition':
        this.#emit({ type: 'definition', id: m.id, name: m.name, definition: null });
        return;
      default:
        return;
    }
    this.#kick();
  }

  // ------------------------------------------------------------------ runs

  #kick(): void {
    if (this.#pumping || this.#disposed || this.#state !== 'ready' || this.#quietTimer) return;
    const wait = this.#want ? this.#lastChange + CONTEXT_QUIET_MS - performance.now() : 0;
    if (wait > 0) {
      this.#quietTimer = setTimeout(() => {
        this.#quietTimer = null;
        this.#kick();
      }, wait);
      return;
    }
    this.#pumping = this.#pump().finally(() => {
      this.#pumping = null;
      if (!this.#disposed && (this.#want || this.#exports.length > 0) && this.#state === 'ready') this.#kick();
    });
  }

  /** Until nothing is wanted: passes, one at a time, a turn of the event loop between them. */
  async #pump(): Promise<void> {
    while (!this.#disposed) {
      if (this.#want) {
        // a change while a run goes on: the run stops here, the next waits for the text to be still
        if (performance.now() - this.#lastChange < CONTEXT_QUIET_MS) {
          this.#job?.dispose();
          this.#job = null;
          return;
        }
        this.#want = false;
        this.#job?.dispose();
        this.#startJob();
      }
      const job = this.#job;
      if (!job) {
        this.#answerExports();
        return;
      }
      let r: 'running' | 'done';
      try {
        r = await job.step();
      } catch (e) {
        this.#job = null;
        if (this.#disposed) return;
        this.#emit({ type: 'diagnostics', epoch: this.#epoch, from: 0, items: [{ severity: 'error', kind: 'internal', message: `the ConTeXt run failed: ${(e as Error).message}` }] });
        this.#emit({ type: 'status', phase: 'failed', epoch: this.#epoch, current: 0, detail: 'the run failed' });
        return;
      }
      if (this.#disposed) return;
      if (this.#job !== job) continue;
      if (r === 'done') {
        this.#job = null;
        if (!this.#want) this.#deliver(job);
      } else if (!this.#want) {
        this.#emit({ type: 'status', phase: 'settling', epoch: this.#epoch, current: this.#pages.length, detail: `pass ${job.passes + 1}` });
      }
      await new Promise<void>((r) => setImmediate(r));
    }
  }

  #startJob(): void {
    this.#epoch++;
    this.#outsideMisses.clear();
    this.#jobVersions = this.#lines!.versions();
    this.#job = new ContextJob({ ...this.#spec!, tuc: this.#tuc });
    this.#emit({ type: 'status', phase: 'typesetting', epoch: this.#epoch, current: 0, detail: 'pass 1' });
  }

  #versionOf(file: FileId, v: Versions = this.#made?.versions ?? {}): number {
    return v[file] ?? DISK;
  }

  #deliver(job: ContextJob): void {
    const o = job.outcome!;
    const epoch = this.#epoch;
    const versions = this.#jobVersions;
    this.#tuc = o.tuc;
    const root = this.#spec!.layout && this.#spec!.layout.cwd !== '/p' ? this.#spec!.layout.cwd : null;
    const info = o.pdf ? pdfPages(o.pdf) : null;
    if (o.pdf && info) {
      const sync = o.synctex ? splitWholeSynctex(o.synctex) : [];
      const pages: HeldPage[] = [];
      for (let i = 0; i < info.length; i++) {
        const p = info[i]!;
        const s = sync[i];
        const data: SyncData | null = s ? { index: i, records: s.records, files: s.files.map((f) => contextFileId(f, root) ?? f) } : null;
        const key = `${p.digest}|${data ? createHash('sha1').update(new Uint8Array(data.records.buffer, data.records.byteOffset, data.records.byteLength)).update(data.files.join('\n')).digest('hex') : '-'}`;
        pages.push({ key, sync: data });
        if (this.#pages[i]?.key === key) continue;
        const v: Versions = {};
        for (const f of data?.files ?? []) if (!f.startsWith('/')) v[f] = this.#versionOf(f, versions);
        this.#emit({ type: 'page', index: i, epoch, label: String(i + 1), box: p.box, output: { kind: 'pdf-file', bytes: o.pdf, pageInFile: i }, versions: v });
        if (data) this.#emit({ type: 'sync', index: i, epoch, records: data.records, files: [...data.files] });
      }
      this.#pages = pages;
      this.#made = { versions, pdf: o.pdf, outcome: o, epoch };
    } else {
      this.#made = { versions, pdf: this.#made?.pdf ?? null, outcome: o, epoch };
    }
    const items: Diagnostic[] = o.diagnostics.map((d, order) => ({ ...d, order, ...(d.file ? { version: this.#versionOf(d.file, versions) } : {}) }));
    for (const p of this.#outsideMisses) {
      items.push({ severity: 'error', kind: 'file', message: `${p} is outside the project folder, and the project's settings do not allow it to be read`, needs: 'outside-file', path: p });
    }
    if (o.pdf && !info) items.push({ severity: 'warning', kind: 'internal', message: "ConTeXt's PDF could not be read for the preview" });
    this.#emit({ type: 'diagnostics', epoch, from: 0, items });
    this.#structure();
    const total = this.#pages.length;
    const passes = `${o.passes.length} ${o.passes.length === 1 ? 'pass' : 'passes'}`;
    if (o.pdf && info) {
      this.#emit({ type: 'status', phase: 'settled', epoch, current: total, total, detail: o.end === 'limit' ? `${passes}; the references did not settle` : passes, ms: { pass: Math.round(o.ms) } });
    } else {
      const first = items.find((d) => d.severity === 'error');
      this.#emit({ type: 'status', phase: 'failed', epoch, current: 0, total, detail: first?.message ?? 'ConTeXt wrote no PDF' });
    }
    this.#answerExports();
  }

  #structure(): void {
    const host = this.#host;
    if (!host) return;
    const inputs: FileId[] = [];
    const sources: Array<{ file: FileId; text: string }> = [];
    const seen = new Set<string>();
    for (const e of host.vfs.journal.entries) {
      if (e.kind !== 'open' || e.answer.layer !== 'proj' || !e.path.startsWith('/p/')) continue;
      const f = e.path.slice(3);
      if (seen.has(f) || host.vfs.isGenerated(e.path)) continue;
      seen.add(f);
      inputs.push(f);
      const t = this.#lines!.text(f);
      if (t && /\.(tex|mkxl|mkiv|mkvi)$/i.test(f)) sources.push({ file: f, text: new TextDecoder('utf-8').decode(t) });
    }
    const s = contextStructure(this.#tuc, sources, inputs);
    const key = JSON.stringify(s);
    if (key === this.#structureKey) return;
    this.#structureKey = key;
    this.#emit(s);
  }

  // ------------------------------------------------------------------ search

  #forward(file: FileId, offset: number): Array<{ page: number; rect: [number, number, number, number] }> {
    const lines = this.#lines;
    const made = this.#made;
    if (!lines || !made) return [];
    const now = lines.lineOfOffset(file, offset);
    const line = lines.map(file, now, lines.version(file), this.#versionOf(file));
    const pages = this.#pages.flatMap((p) => (p.sync ? [p.sync] : []));
    return forwardSearch(pages, file, line).map((h) => ({ page: h.page, rect: h.rect }));
  }

  #inverse(page: number, x: number, y: number): { file: FileId; line: number; version: number } | null {
    const p = this.#pages[page];
    const lines = this.#lines;
    if (!p?.sync || !lines) return null;
    const hit = inverseSearch(p.sync, x, y);
    if (!hit) return null;
    if (hit.file.startsWith('/')) return { file: hit.file, line: hit.line, version: 0 };
    const now = lines.version(hit.file);
    return { file: hit.file, line: lines.map(hit.file, hit.line, this.#versionOf(hit.file), now), version: Math.max(0, now) };
  }

  // ------------------------------------------------------------------ logs, export

  #logTexts(): Array<{ entry: LogEntry; bytes: Uint8Array }> {
    const made = this.#made;
    if (!made) return [];
    const out: Array<{ entry: LogEntry; bytes: Uint8Array }> = [];
    const add = (num: number, name: string, kind: LogEntry['kind'], raw: Uint8Array) => {
      const b = bounded(raw);
      out.push({ entry: { num, name, kind, epoch: made.epoch, stamp: createHash('sha1').update(b.bytes).digest('hex').slice(0, 16), size: raw.length, cut: b.cut }, bytes: b.bytes });
    };
    if (made.outcome.log) add(LOG_ENGINE, `${this.#spec!.jobname}.log`, 'engine', made.outcome.log);
    add(LOG_TERMINAL, 'terminal', 'terminal', enc.encode(made.outcome.terminal.join('\n') + '\n'));
    return out;
  }

  #resources(nums: number[]): void {
    const texts = this.#logTexts();
    const objects: PdfObject[] = [];
    for (const n of nums) {
      if (n === LOG_INDEX) {
        const places: LogPlace[] = [];
        const log = texts.find((t) => t.entry.num === LOG_ENGINE);
        if (log && this.#made) {
          const lines = new TextDecoder('latin1').decode(log.bytes).split('\n');
          this.#made.outcome.diagnostics.forEach((d, order) => {
            if (d.severity !== 'error') return;
            const i = lines.findIndex((l) => /^(?:tex|lua|mp|metapost) error\s+>/.test(l));
            if (i >= 0) places.push({ order, message: d.message, log: log.entry.name, line: i + 1 });
          });
        }
        const index: LogIndex = { logs: texts.map((t) => t.entry), places };
        objects.push({ num: n, bytes: enc.encode(JSON.stringify(index)) });
        continue;
      }
      const t = texts.find((x) => x.entry.num === n);
      if (t) objects.push({ num: n, bytes: t.bytes.slice() });
    }
    if (objects.length > 0) this.#emit({ type: 'resources', epoch: this.#epoch, objects }, objects.map((o) => o.bytes.buffer as ArrayBuffer));
  }

  /** Exports asked for are answered once the run is at rest: the PDF the pages came from, written atomically. */
  #answerExports(): void {
    if (this.#job || this.#want || this.#exports.length === 0) return;
    const pending = this.#exports;
    this.#exports = [];
    for (const m of pending) {
      const refuse = (message: string) => this.#emit({ type: 'export', id: m.id, ok: false, diagnostics: [{ severity: 'error', kind: 'tool', message }] });
      if (m.engine === 'native') {
        refuse('A ConTeXt document is exported with the built-in engine only.');
        continue;
      }
      const pdf = this.#made?.pdf;
      if (!pdf) {
        refuse('ConTeXt wrote no PDF: nothing to export.');
        continue;
      }
      try {
        writeAtomically(m.to, pdf);
        this.#emit({ type: 'export', id: m.id, ok: true, path: m.to, diagnostics: this.#made!.outcome.diagnostics });
      } catch (e) {
        refuse(`The PDF could not be written: ${(e as Error).message}`);
      }
    }
  }

  // ------------------------------------------------------------------ the end

  /** Resolves when no run is going (tests). */
  async idle(): Promise<void> {
    while (!this.#disposed && this.#state === 'opening') await new Promise<void>((r) => setTimeout(r, 20));
    if (this.#live) return this.#live.idle();
    while (!this.#disposed && (this.#pumping || this.#state === 'opening' || this.#quietTimer || (this.#want && this.#state === 'ready'))) {
      await (this.#pumping ?? new Promise<void>((r) => setTimeout(r, 20)));
    }
  }

  memory(): SessionMemory {
    if (this.#live) return this.#live.memory();
    // The engine lives for one pass; nothing is kept between passes but the VFS.
    return { engine: 0, checkpoints: 0 };
  }

  dispose(): void {
    this.#disposed = true;
    if (this.#quietTimer) clearTimeout(this.#quietTimer);
    this.#quietTimer = null;
    this.#job?.dispose();
    this.#job = null;
    this.#live?.dispose();
  }
}
