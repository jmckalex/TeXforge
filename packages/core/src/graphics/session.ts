/**
 * A graphics session (docs/21): a MetaPost or PostScript file drawn for the preview, speaking the
 * session protocol (docs/03) as a TeX session does, so that the window shows it, keeps it and
 * switches to and from it as it does a document.
 *
 * - MetaPost (`.mp`): mplib draws every figure, which comes as a page of SVG (`svg` output) with
 *   its caption ("Figure 3"). Labels that need TeX (`btex`) are typeset by TeXforge's own pdfTeX
 *   (labels.ts) and the job run again.
 * - PostScript (`.ps`, `.eps`): Ghostscript makes a PDF (an EPS cropped to its bounding box), whose
 *   pages come as `pdf-file` pages.
 *
 * Each change of the main file (or of a file it read, on disk) draws it again: at once when
 * nothing is being drawn, else when the job running ends (changes meanwhile are drawn together).
 * A job runs in the worker (runner.ts) with a time limit; one that passes it is stopped. While a
 * drawing has errors the last good one stays, marked stale (`invalidated`) from the page of the first
 * error (the pages the job finished before it are sent new), the status is `failed`, as a TeX run
 * stopped by an error is, and the errors go to Problems and the editor at their lines.
 *
 * Files: the main file at the version the editor has, and whatever MetaPost or Ghostscript reads,
 * come from a file view of the project as the engines have it (vfs.ts: the editor's buffers over
 * the folder, the TeX trees, files outside the project as `BuildSettings.outside` allows), made
 * afresh for each job, so a file changed on disk is read again. Nothing is written: MetaPost's
 * writes stay in its module's memory, Ghostscript runs with -dSAFER. No program is run: MetaPost's
 * `runscript` is refused, and its labels never go through `makempx`.
 */
import fs from 'node:fs';
import nodePath from 'node:path';
import type { ClientMessage, Diagnostic, FileChange, FileId, OpenProject, PageOutput, PdfObject, SessionContext, SessionHost, SessionMessage, Structure } from '@texforge/protocol';
import { localNoonAsUtc } from '@texforge/engine-wasm';
import { formatByName, Kpse } from '@texforge/texdist';
import type { FormatInfo, KpseView } from '@texforge/texdist';
import { diagnosticOf } from '../conductor/conductor.ts';
import { openDistribution } from '../host/distribution.ts';
import type { Distribution } from '../host/distribution.ts';
import { EngineHost } from '../host/engine-host.ts';
import { engineBuildId, formatKey, formatRecipe, mountFormat } from '../host/format.ts';
import { prepareFormat } from '../host/prepare.ts';
import { defaultResources } from '../host/resources.ts';
import type { SessionResources } from '../host/resources.ts';
import type { FormatKind, TexTree } from '../host/tree.ts';
import { formatEngine } from '../host/tree.ts';
import { writeAtomically } from '../session/export.ts';
import { applyEdits } from '../vfs/content.ts';
import type { DiskSource } from '../vfs/disk.ts';
import { NodeDisk } from '../vfs/disk.ts';
import { OutsideAccess } from '../vfs/outside.ts';
import { Vfs } from '../vfs/vfs.ts';
import type { WorldView } from '../vfs/vfs.ts';
import { graphicsKind, isEps } from './kind.ts';
import type { GraphicsKind } from './kind.ts';
import { labelJob } from './labels.ts';
import type { LabelJob } from './labels.ts';
import { parseGf } from './gf.ts';
import { charCaption, charCard, sampleCard, showScale } from './mf-cards.ts';
import { fileOf, parseMpTerminal } from './mp-log.ts';
import { charSpans, figureSpans, spansOfChars } from './mp-scan.ts';
import type { CharSpan } from './mp-scan.ts';
import { inputLine, marksOfChars, spanAtLine } from './mf-places.ts';
import type { MfMark } from './mf-places.ts';
import { MP_FTYPE } from './mplib.ts';
import type { DvitompOutcome, Found, MfOutcome, MpFigure, MpOutcome, PsOutcome } from './protocol.ts';
import { lineAt, parsePsErrors, pdfPageBoxes, psWarnings } from './ps.ts';
import { GraphicsRunner } from './runner.ts';
import type { JobFiles, JobResult } from './runner.ts';

/** How long a job may run before it is stopped, ms. */
export const GRAPHICS_LIMITS = { metapost: 5000, metafont: 10000, postscript: 15000, labels: 20000 };
/**
 * A job a newer change has made pointless is ended once it has run this long, ms: a new thread
 * (the modules compiled already) costs less than waiting, and a file stuck in a loop is drawn
 * again as soon as it is changed rather than when the limit ends the loop.
 */
const CANCEL_AFTER_MS = 250;

export interface GraphicsSessionOptions {
  resources?: SessionResources;
  /** The TeX distribution (trees, the format cache); default `openDistribution()`. */
  distribution?: () => Promise<Distribution>;
  limits?: Partial<typeof GRAPHICS_LIMITS>;
  /** Labels typeset by TeX (`btex`). Default on. */
  labels?: boolean;
}

/** Log objects (docs/03 "Logs"): the index and the job's transcript. */
const LOG_INDEX = -1;
const LOG_TRANSCRIPT = -2;
/** The labels' TeX file, in the main file's folder: only ever in the label job's own memory. */
const LABELS_JOB = 'texforge-mplabels';

type Buffer = { version: number; bytes: Uint8Array } | { version: number; deleted: true };

interface Shown {
  /** Pages as the client has them. */
  count: number;
  /** A drawing without errors has been shown. */
  good: boolean;
}

const enc = new TextEncoder();

/** MetaPost's file types as kpathsea's formats (mpost.c `mpost_find_file`, dvitomp's two). */
function formatFor(ftype: number, name: string): FormatInfo | undefined {
  switch (ftype) {
    case MP_FTYPE.program:
    case MP_FTYPE.memfile:
    case MP_FTYPE.text:
      return formatByName(/\.mf$/i.test(name) ? 'mf' : 'mp');
    case MP_FTYPE.metrics:
    case MP_FTYPE.mpxTfm:
      return formatByName('tfm');
    case MP_FTYPE.fontmap:
      return formatByName('map');
    case MP_FTYPE.font:
      return formatByName('type1 fonts');
    case MP_FTYPE.encoding:
      return formatByName('enc files');
    case MP_FTYPE.mpxVf:
      return formatByName('vf');
    default:
      return undefined;
  }
}

/**
 * Where a Metafont character's page leads (docs/21 §5): its `beginchar` in a project file, or, for a
 * character made in a file the editor does not open (TeX Live's `romanu.mf`), the line of the project
 * file that reads that file, with the character's own place beside it.
 */
interface CharPlace {
  file: FileId;
  line: number | null;
  /** The version of `file` the line is in (the editor's, 0 for the disk's). */
  version: number;
  /** The character's `beginchar` … `endchar` in `file` (forward search), when the place is its own. */
  span: CharSpan | null;
  /** Its own place when that is not a project file: a path in the TeX trees (`tree`) or on the computer. */
  elsewhere?: { path: string; line: number | null; tree: boolean };
}

/**
 * A diagnostic's place: a project file, or a file elsewhere named in its message; a file of the
 * TeX trees (`/job/t/…`) also by its path in its tree, which the window may open read-only.
 */
function placeOf(path: string | null, line: number | null, versionOf: (f: FileId) => number | undefined): { file?: FileId; line?: number; version?: number; where?: string; treeFile?: string } {
  const f = fileOf(path);
  if (!f) return {};
  if ('project' in f) {
    const v = versionOf(f.project);
    return { file: f.project, ...(line !== null ? { line } : {}), ...(v !== undefined ? { version: v } : {}) };
  }
  const tree = path!.startsWith('/job/t/') && f.other !== '' && !f.other.split('/').includes('..');
  return { where: `${f.other}${line !== null ? `:${line}` : ''}`, ...(tree ? { treeFile: f.other, ...(line !== null ? { line } : {}) } : {}) };
}

/** A diagnostic's place as the protocol has it (`placeOf`'s, without `where`). */
function placeFields(at: ReturnType<typeof placeOf>): Partial<Diagnostic> {
  return {
    ...(at.file ? { file: at.file } : {}),
    ...(at.treeFile ? { treeFile: at.treeFile } : {}),
    ...(at.line ? { line: at.line } : {}),
    ...(at.version !== undefined ? { version: at.version } : {}),
  };
}

export class GraphicsSession implements SessionHost {
  readonly #ctx: SessionContext;
  readonly #o: GraphicsSessionOptions;
  readonly #resources: SessionResources;
  readonly #limits: typeof GRAPHICS_LIMITS;
  #m: OpenProject | null = null;
  #kind: GraphicsKind | null = null;
  #dist: Distribution | null = null;
  #project: DiskSource | null = null;
  #outside: OutsideAccess | null = null;
  #kpse: Kpse | null = null;
  /** The job's file view, which the session's Kpse reads through. */
  #view: WorldView | null = null;
  readonly #buffers = new Map<FileId, Buffer>();
  #runner: GraphicsRunner | null = null;
  #epoch = 0;
  readonly #shown: Shown = { count: 0, good: false };
  #running = false;
  #dirty = false;
  #disposed = false;
  #changedAt: number | null = null;
  /** Ends the job running when a change waits behind it (CANCEL_AFTER_MS). */
  #cancelTimer: ReturnType<typeof setTimeout> | null = null;
  /** Labels typeset, by key, and the TeX errors of those that would not typeset (not tried again). */
  readonly #labels = new Map<string, string>();
  readonly #labelErrors = new Map<string, Diagnostic[]>();
  /** Formats mounted for the labels' TeX runs. */
  readonly #formats = new Map<FormatKind, Promise<TexTree | null>>();
  /** The last job's transcript, the files it read, and the last good drawing (for the export). */
  #transcript = '';
  #read = new Set<string>();
  #lastPdf: Uint8Array | null = null;
  #lastFigures: MpFigure[] = [];
  /** The pages of the last MetaPost drawing: each figure on its card. */
  #cards: FigureCard[] = [];
  /** The main file's bytes and version as last drawn (forward and inverse search). */
  #drawn: { bytes: Uint8Array; version: number } | null = null;
  /** Metafont: where each page's character is (the sample page's null). */
  #pagePlaces: Array<CharPlace | null> = [];

  constructor(ctx: SessionContext, o: GraphicsSessionOptions = {}) {
    this.#ctx = ctx;
    this.#o = o;
    this.#resources = o.resources ?? defaultResources();
    this.#limits = { ...GRAPHICS_LIMITS, ...o.limits };
  }

  /** Threads ended because a job passed its limit (tests). */
  get stopped(): number {
    return this.#runner?.stopped ?? 0;
  }

  receive(m: ClientMessage): void {
    if (this.#disposed) return;
    switch (m.type) {
      case 'open':
        void this.#open(m);
        break;
      case 'files':
        this.#apply(m.changes);
        break;
      case 'disk':
        if (m.files.some((f) => f === this.#m?.main || this.#read.has(`/p/${f}`))) this.#schedule();
        break;
      case 'forward':
        this.#emit({ type: 'forward', id: m.id, hits: this.#forward(m.file, m.offset) });
        break;
      case 'inverse': {
        const hit = this.#inverse(m.page);
        this.#emit({ type: 'inverse', id: m.id, file: hit?.file ?? '', line: hit?.line ?? 0, version: hit?.version ?? 0, ...(hit?.elsewhere ? { elsewhere: hit.elsewhere } : {}) });
        break;
      }
      case 'export':
        void this.#export(m.id, m.to);
        break;
      case 'resource':
        this.#resourcesFor(m.objects);
        break;
      case 'clear-cache':
        this.#labels.clear();
        this.#labelErrors.clear();
        this.#schedule();
        break;
      case 'definition':
        this.#emit({ type: 'definition', id: m.id, name: m.name, definition: null });
        break;
      default:
        break;
    }
  }

  async dispose(): Promise<void> {
    this.#disposed = true;
    if (this.#cancelTimer) clearTimeout(this.#cancelTimer);
    await this.#runner?.dispose();
  }

  #emit(m: SessionMessage): void {
    if (!this.#disposed) this.#ctx.emit(m);
  }

  // ---------------------------------------------------------------- opening

  async #open(m: OpenProject): Promise<void> {
    if (this.#m) return;
    const kind = graphicsKind(m.main);
    if (!kind) return this.#fail(`${m.main} is not a MetaPost, Metafont or PostScript file`);
    this.#m = m;
    this.#kind = kind;
    this.#runner = new GraphicsRunner({ resources: this.#resources, preload: kind });
    this.#runner.prepare();
    this.#emit({ type: 'status', phase: 'booting', epoch: 0, current: 0, detail: 'opening the TeX distribution' });
    try {
      const dist = await (this.#o.distribution ?? (() => openDistribution({ resources: this.#resources })))();
      if (this.#disposed) return;
      this.#dist = dist;
      // As a TeX session reads them (session.ts #start): the folder itself, links followed and
      // files outside allowed as the settings say, when it is a folder on this computer.
      if (nodePath.isAbsolute(m.root) && fs.existsSync(m.root)) {
        this.#outside = new OutsideAccess(m.root, m.settings.outside ?? [], new NodeDisk('/'), undefined, dist.tree.fontCaches ?? []);
        this.#project = new NodeDisk(this.#outside.root);
      } else this.#project = dist.project(m.root);
      const dir = nodePath.posix.dirname(m.main);
      const view: KpseView = {
        read: (p) => this.#view?.read(p) ?? null,
        kind: (p) => this.#view?.kind(p) ?? null,
        list: (p) => this.#view?.list(p) ?? null,
      };
      this.#kpse = new Kpse(view, dist.treeSet.engineCnf('mpost'), { cwd: dir === '.' ? '/p' : `/p/${dir}` });
    } catch (e) {
      return this.#fail(`the TeX distribution could not be opened: ${(e as Error).message}`);
    }
    this.#schedule();
  }

  #fail(message: string): void {
    this.#emit({ type: 'diagnostics', epoch: this.#epoch, from: 0, items: [{ severity: 'error', kind: 'internal', message, fatal: true }] });
    this.#emit({ type: 'status', phase: 'failed', epoch: this.#epoch, current: 0, detail: message.split('\n')[0] });
  }

  // ---------------------------------------------------------------- changes

  #apply(changes: readonly FileChange[]): void {
    let relevant = false;
    for (const c of changes) {
      const had = this.#buffers.get(c.file);
      if (c.deleted) this.#buffers.set(c.file, { version: c.version, deleted: true });
      else if (c.text) this.#buffers.set(c.file, { version: c.version, bytes: c.text.slice() });
      else if (c.edits) {
        const old = had && !('deleted' in had) ? had.bytes : this.#diskBytes(c.file);
        if (old === null) continue;
        try {
          this.#buffers.set(c.file, { version: c.version, bytes: applyEdits(old, c.edits) });
        } catch {
          continue;
        }
      }
      if (c.file === this.#m?.main || this.#read.has(`/p/${c.file}`) || !this.#m) relevant = true;
    }
    if (relevant) {
      this.#changedAt ??= performance.now();
      this.#schedule();
    }
  }

  #diskBytes(file: FileId): Uint8Array | null {
    try {
      return this.#project?.read(file) ?? null;
    } catch {
      return null;
    }
  }

  #versionOf(file: FileId): number | undefined {
    return this.#buffers.get(file)?.version;
  }

  /**
   * A fresh file view: the buffers over the folder, the trees, outside files as allowed. Metafont's
   * trees are the font maker's: their ls-R keep the sections Metafont searches (metafont/,
   * fonts/source/), which the engines' leave out.
   */
  #freshView(): WorldView {
    const dist = this.#dist!;
    const vfs = new Vfs({
      project: this.#project!,
      trees: this.#kind === 'metafont' ? (dist.tree.metafont?.().disks ?? dist.tree.disks) : dist.tree.disks,
      treeFingerprints: dist.tree.fingerprints,
      jobname: LABELS_JOB,
      ...(this.#outside ? { outside: this.#outside } : {}),
    });
    const changes: FileChange[] = [];
    for (const [file, b] of this.#buffers) changes.push('deleted' in b ? { file, version: b.version, deleted: true } : { file, version: b.version, text: b.bytes });
    if (changes.length > 0) vfs.apply(changes);
    this.#view = vfs.view();
    return this.#view;
  }

  #schedule(): void {
    if (!this.#m || !this.#kpse || this.#disposed) return;
    if (this.#running) {
      this.#dirty = true;
      this.#cancelStale();
      return;
    }
    this.#running = true;
    void (async () => {
      try {
        do {
          this.#dirty = false;
          await (this.#kind === 'metapost' ? this.#drawMetaPost() : this.#kind === 'metafont' ? this.#drawMetafont() : this.#drawPostScript());
        } while (this.#dirty && !this.#disposed);
      } finally {
        this.#running = false;
      }
    })();
  }

  /**
   * A change waits behind the job running: end that job once it has run CANCEL_AFTER_MS (it may be
   * waiting for its thread to start, or the labels' TeX run may be what runs: that one gives up of
   * itself when it sees the change).
   */
  #cancelStale(): void {
    if (this.#cancelTimer || this.#disposed) return;
    const ran = this.#runner?.runningFor ?? null;
    if (ran !== null && ran > CANCEL_AFTER_MS) {
      this.#runner!.cancel();
      return;
    }
    this.#cancelTimer = setTimeout(
      () => {
        this.#cancelTimer = null;
        if (this.#dirty && this.#running) this.#cancelStale();
      },
      ran === null ? 50 : CANCEL_AFTER_MS - ran + 1,
    );
  }

  // ---------------------------------------------------------------- the job's files

  #jobFiles(view: WorldView, denied: Set<string>): JobFiles {
    const kpse = this.#kpse!;
    return {
      find: (name, ftype): Found => {
        const fmt = formatFor(ftype, name);
        const p = kpse.findOne(name, fmt);
        if (!p) {
          const d = (name.startsWith('/') || name.startsWith('../')) && view.denied ? view.denied(name) : null;
          if (d) denied.add(d);
          return null;
        }
        const bytes = view.read(p);
        return bytes ? { path: p, bytes } : null;
      },
      read: (p) => view.read(p),
      kind: (p) => view.kind(p),
      list: (p) => view.list(p),
      denied: (p) => {
        const d = view.denied?.(p) ?? null;
        if (d) denied.add(d);
        return d;
      },
    };
  }

  #main(view: WorldView): { bytes: Uint8Array; version: number } | null {
    const m = this.#m!;
    const b = this.#buffers.get(m.main);
    if (b) return 'deleted' in b ? null : { bytes: b.bytes, version: b.version };
    const bytes = view.read(`/p/${m.main}`);
    return bytes ? { bytes, version: 0 } : null;
  }

  // ---------------------------------------------------------------- MetaPost

  async #drawMetaPost(): Promise<void> {
    const m = this.#m!;
    const runner = this.#runner!;
    const view = this.#freshView();
    const main = this.#main(view);
    const started = this.#changedAt ?? performance.now();
    this.#changedAt = null;
    if (!main) return this.#publishFailure([{ severity: 'error', kind: 'file', message: `${m.main} cannot be read` }], '');
    this.#emit({ type: 'status', phase: 'typesetting', epoch: this.#epoch, current: this.#shown.good ? this.#shown.count : 0, detail: 'MetaPost' });
    const denied = new Set<string>();
    const files = this.#jobFiles(view, denied);
    const jobname = nodePath.posix.basename(m.main).replace(/\.mp$/i, '');
    const job = () => runner.run<MpOutcome>({ kind: 'mp', main: { path: `/p/${m.main}`, bytes: main.bytes }, jobname, labels: [...this.#labels], treeKey: this.#dist!.tree.fingerprint }, files, this.#limits.metapost);
    let r = await job();
    if (this.#disposed) return;
    const extra: Diagnostic[] = [];
    let labelMs = 0;
    if (r.ok && this.#o.labels !== false) {
      const lj = labelJob(r.out.labels.map((e) => ('key' in e && e.missing && this.#labelErrors.has(e.key) ? { ...e, missing: false } : e)));
      if (lj) {
        const t0 = performance.now();
        const typeset = await this.#typesetLabels(lj, files);
        labelMs = performance.now() - t0;
        // a newer change: drawn from the start (the labels typeset so far are kept)
        if (this.#disposed || this.#dirty) return;
        extra.push(...typeset);
        r = await job();
        if (this.#disposed) return;
      }
      for (const e of r.ok ? r.out.labels : []) if ('key' in e && e.missing) extra.push(...(this.#labelErrors.get(e.key) ?? []));
    }
    if (!r.ok && r.cancelled) return;
    if (!r.ok) return this.#jobFailed(r, 'MetaPost');
    const out = r.out;
    this.#transcript = out.terminal;
    this.#read = new Set(out.read);
    const items: Diagnostic[] = [];
    for (const e of parseMpTerminal(out.terminal)) {
      const at = placeOf(e.path, e.line, (f) => (f === m.main ? main.version : this.#versionOf(f)));
      const help = [e.detail, at.where ? `In ${at.where}.` : ''].filter(Boolean).join('\n');
      items.push({ severity: e.severity, kind: 'tool', message: e.message, ...(help ? { help } : {}), ...placeFields(at) });
    }
    for (const s of out.scripts) items.push({ severity: 'warning', kind: 'tool', message: `runscript is not run: TeXforge runs no programs or scripts for MetaPost (${s.length > 60 ? s.slice(0, 57) + '…' : s})`, file: m.main });
    for (const d of denied) items.push({ severity: 'warning', kind: 'file', message: `This drawing reads ${d}, which is outside the project folder. TeXforge only reads outside a project when you allow it.`, needs: 'outside-file', path: d });
    items.push(...extra);
    // dedupe: a label's TeX error is reported once
    const seen = new Set<string>();
    const unique = items.filter((d) => {
      const k = `${d.severity} ${d.message} ${d.file ?? ''} ${d.line ?? ''}`;
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
    const errors = out.history >= 2 || unique.some((d) => d.severity === 'error');
    if (errors && this.#shown.good) {
      // the figures finished before the first error are new (the n-th beginfig draws the n-th figure)
      const first = unique.find((d) => d.severity === 'error');
      const done = first?.file === m.main && first.line ? figureSpans(main.bytes).filter((sp) => lineAt(main.bytes, sp.to + 1) < first.line!).length : 0;
      const cards = out.figures.slice(0, done).map((f) => figureCard(f.svg, f.bbox, `Figure ${f.charcode}`));
      const pages = out.figures.slice(0, done).map((f, i) => ({ box: cards[i]!.box, label: String(f.charcode), output: { kind: 'svg' as const, svg: enc.encode(cards[i]!.svg) } }));
      return this.#publishFailure(unique, out.terminal, { pages, cards, version: main.version });
    }
    this.#drawn = main;
    this.#lastFigures = out.figures;
    const cards = out.figures.map((f) => figureCard(f.svg, f.bbox, `Figure ${f.charcode}`));
    this.#cards = cards;
    this.#publishPages(
      out.figures.map((f, i) => ({ box: cards[i]!.box, label: String(f.charcode), output: { kind: 'svg' as const, svg: enc.encode(cards[i]!.svg) } })),
      unique,
      !errors,
      { pass: out.ms.run + out.ms.draw + labelMs, keystrokeToPage: performance.now() - started },
      'MetaPost',
    );
    // the Outline: a figure a line, at its beginfig
    const spans = figureSpans(main.bytes);
    this.#structure(out.figures.map((f, k) => ({ level: 1, title: `Figure ${f.charcode}`, page: k, file: m.main, ...(spans[k] ? { line: spans[k].line } : {}) })));
  }

  /** The Outline and the project files the drawing read. */
  #structure(outline: Structure['outline']): void {
    const inputs = [...this.#read].filter((p) => p.startsWith('/p/')).map((p) => p.slice(3));
    this.#emit({ type: 'structure', outline, labels: [], citations: [], inputs });
  }

  /** The labels a job could not answer, typeset by pdfTeX and made MetaPost pictures; their TeX errors. */
  async #typesetLabels(lj: LabelJob, files: JobFiles): Promise<Diagnostic[]> {
    const kind: FormatKind = lj.latex ? 'latex' : 'plain';
    const failed = (message: string): Diagnostic[] => {
      const d: Diagnostic[] = [{ severity: 'error', kind: 'tool', message, file: this.#m!.main }];
      for (const k of lj.keys) this.#labelErrors.set(k, d);
      return d;
    };
    const tree = await this.#formatTree(kind);
    if (!tree) return failed(`Labels (btex … etex) cannot be typeset: TeX's ${kind === 'latex' ? 'pdfLaTeX' : 'plain TeX'} format is not available`);
    const m = this.#m!;
    const dir = nodePath.posix.dirname(m.main);
    const file = dir === '.' ? `${LABELS_JOB}.tex` : `${dir}/${LABELS_JOB}.tex`;
    const now = typeof m.settings.date === 'object' ? m.settings.date.fixed : localNoonAsUtc();
    let host: EngineHost | null = null;
    const t0 = performance.now();
    try {
      host = new EngineHost({
        project: this.#project!,
        ...(this.#outside ? { outside: this.#outside } : {}),
        main: file,
        jobname: LABELS_JOB,
        now,
        tree,
        format: kind,
        preview: false,
        tools: [],
        engineDir: this.#resources.engineDir,
      });
      const changes: FileChange[] = [];
      for (const [f, b] of this.#buffers) changes.push('deleted' in b ? { file: f, version: b.version, deleted: true } : { file: f, version: b.version, text: b.bytes });
      changes.push({ file, version: 1, text: enc.encode(lj.tex) });
      host.apply(changes);
      await host.boot();
      while (host.status === 'ready') {
        // a newer change waits: this run is given up, its labels typeset by the next job
        if (this.#disposed || this.#dirty) return [];
        if (performance.now() - t0 > this.#limits.labels) return failed(`The labels' TeX run did not finish within ${this.#limits.labels / 1000} s and was stopped`);
        host.slice(4096);
        // the core's other sessions take their turns
        await new Promise((r) => setImmediate(r));
      }
      const dvi = host.vfs.overlayFile(`/p/${LABELS_JOB}.dvi`);
      const texErrors: Diagnostic[] = host.diagnostics
        .map((d) => diagnosticOf(d, () => undefined))
        .filter((d) => d.severity === 'error')
        .map((d) => ({ severity: 'error' as const, kind: 'tool' as const, message: `TeX, in a label: ${d.message}`, help: `The labels: ${lj.texts.map((t) => `btex ${t} etex`).join(', ')}`.slice(0, 400), file: m.main }));
      if (!dvi || dvi.length === 0) return texErrors.length > 0 ? (lj.keys.forEach((k) => this.#labelErrors.set(k, texErrors)), texErrors) : failed('The labels could not be typeset: TeX wrote no DVI');
      const conv = await this.#runner!.run<DvitompOutcome>({ kind: 'dvitomp', dvi: dvi.slice(), treeKey: this.#dist!.tree.fingerprint }, files, this.#limits.metapost);
      if (!conv.ok || !conv.out.pictures) return failed(`The labels could not be made into pictures: ${conv.ok ? conv.out.error : conv.error}`);
      const pics = conv.out.pictures;
      lj.keys.forEach((k, i) => {
        const p = pics[i];
        if (p !== undefined) this.#labels.set(k, p);
        if (texErrors.length > 0) this.#labelErrors.set(k, texErrors);
      });
      // a cache, not a record: the oldest go first
      while (this.#labels.size > 2000) this.#labels.delete(this.#labels.keys().next().value!);
      return texErrors;
    } catch (e) {
      return failed(`The labels could not be typeset: ${(e as Error).message}`);
    } finally {
      host?.dispose();
    }
  }

  /** The trees with TeX's format `kind` mounted: from the cache, or made in the preparation worker. */
  #formatTree(kind: FormatKind): Promise<TexTree | null> {
    let p = this.#formats.get(kind);
    if (!p) {
      const dist = this.#dist!;
      const r = this.#resources;
      p = (async () => {
        const recipe = formatRecipe(kind);
        const key = formatKey(dist.tree, recipe, engineBuildId(r.engineDir, formatEngine(kind)));
        const bytes = dist.formats.get(key, recipe.name);
        if (bytes) return mountFormat(dist.tree, { kind, name: recipe.name, key, bytes });
        const made = prepareFormat({ tree: dist.tree, kind, cache: dist.formats, resources: r });
        if (!made) return null;
        try {
          return mountFormat(dist.tree, await made);
        } catch {
          return null;
        }
      })();
      this.#formats.set(kind, p);
    }
    return p;
  }

  // ---------------------------------------------------------------- Metafont

  async #drawMetafont(): Promise<void> {
    const m = this.#m!;
    const dist = this.#dist!;
    const view = this.#freshView();
    const main = this.#main(view);
    const started = this.#changedAt ?? performance.now();
    this.#changedAt = null;
    if (!main) return this.#publishFailure([{ severity: 'error', kind: 'file', message: `${m.main} cannot be read` }], '');
    this.#emit({ type: 'status', phase: 'typesetting', epoch: this.#epoch, current: this.#shown.good ? this.#shown.count : 0, detail: 'Metafont' });
    const dir = nodePath.posix.dirname(m.main);
    const cwd = dir === '.' ? '/p' : `/p/${dir}`;
    const trees = dist.tree.metafont?.();
    // as the font maker runs it: no mktex scripts, the base in the working folder
    const env = { ...(trees?.env ?? dist.tree.env), MFBASES: '.', main_memory: '5000000', MKTEXMF: '0', MKTEXTFM: '0', MKTEXPK: '0' };
    const denied = new Set<string>();
    const r = await this.#runner!.run<MfOutcome>(
      { kind: 'mf', name: nodePath.posix.basename(m.main), cwd, env, ...(view.root ? { root: view.root } : {}), treeKey: dist.tree.fingerprint },
      this.#jobFiles(view, denied),
      this.#limits.metafont,
    );
    if (this.#disposed) return;
    if (!r.ok && r.cancelled) return;
    if (!r.ok) return this.#jobFailed(r, 'Metafont');
    const out = r.out;
    if (!out.started) return this.#publishFailure([mfNotStarted(out)], out.log);
    this.#transcript = out.log;
    this.#read = new Set(out.read);
    const root = view.root;
    // the names Metafont printed, as the MetaPost reader takes them (mp-log.ts fileOf)
    const modulePath = (p: string): string =>
      p.startsWith('/p/') || p.startsWith('/t/') ? `/job${p}`
      : root && p.startsWith(`${root}/`) ? `/job/p/${p.slice(root.length + 1)}`
      : p.startsWith('/') ? `/job/o${p}`
      : `/job${cwd}/${p.replace(/^\.\//, '')}`;
    const items: Diagnostic[] = [];
    for (const e of parseMpTerminal(out.log)) {
      const at = placeOf(e.path === null ? null : modulePath(e.path), e.line, (f) => (f === m.main ? main.version : this.#versionOf(f)));
      const help = [e.detail, at.where ? `In ${at.where}.` : ''].filter(Boolean).join('\n');
      items.push({ severity: e.severity, kind: 'tool', message: e.message, ...(help ? { help } : {}), ...placeFields(at) });
    }
    for (const d of new Set([...denied, ...out.denied])) items.push({ severity: 'warning', kind: 'file', message: `This font reads ${d}, which is outside the project folder. TeXforge only reads outside a project when you allow it.`, needs: 'outside-file', path: d });
    const font = out.gf ? parseGf(out.gf) : null;
    const errors = items.some((d) => d.severity === 'error');
    if (errors && this.#shown.good) return this.#publishFailure(items, out.log);
    if (!errors && (!font || font.chars.length === 0)) {
      items.push({ severity: 'info', kind: 'tool', message: 'Metafont drew no character: the file has no beginchar … endchar (or no shipit)', file: m.main });
    }
    this.#drawn = main;
    const chars = font?.chars ?? [];
    const s = font ? showScale(font) : 1;
    const sample = font ? sampleCard(font) : null;
    const cards = [...(sample ? [sample] : []), ...chars.map((c) => charCard(c, s, charCaption(c)))];
    this.#cards = cards;
    const places = this.#charPlaces(chars.map((c) => c.code), out.marks ?? [], view, main, modulePath);
    this.#pagePlaces = [...(sample ? [null] : []), ...places];
    this.#publishPages(
      cards.map((c, i) => ({ box: c.box, label: String(i + 1), output: { kind: 'svg' as const, svg: enc.encode(c.svg) } })),
      items,
      !errors && chars.length > 0,
      { pass: out.ms, keystrokeToPage: performance.now() - started },
      'Metafont',
    );
    // the Outline: a character a line, at its beginchar (or the line that reads the file it is in)
    const first = sample ? 1 : 0;
    this.#structure(chars.map((c, k) => {
      const p = places[k];
      return { level: 1, title: charCaption(c), page: k + first, file: p?.file ?? m.main, ...(p?.line ? { line: p.line } : {}), ...(p?.elsewhere ? { elsewhere: p.elsewhere } : {}) };
    }));
  }

  /**
   * Where each character is, from what Metafont reported at its `beginchar` (mf-places.ts): the
   * file it was read from and the line, made the line of that `beginchar` with the file's text.
   * Without the reports (a font that sets `extra_beginchar` or `beginchar` itself), by its code in
   * the text of the main file, then of the other project files the run read.
   */
  #charPlaces(codes: number[], marks: MfMark[], view: WorldView, main: { bytes: Uint8Array; version: number }, modulePath: (p: string) => string): Array<CharPlace | null> {
    const m = this.#m!;
    const texts = new Map<FileId, { bytes: Uint8Array; version: number; spans: CharSpan[] } | null>();
    const textOf = (f: FileId) => {
      if (!texts.has(f)) {
        // as the run read it: the editor's text, else the disk's
        const b = this.#buffers.get(f);
        const open = b && !('deleted' in b) ? b : null;
        const bytes = f === m.main ? main.bytes : b ? (open?.bytes ?? null) : view.read(`/p/${f}`);
        const version = f === m.main ? main.version : (open?.version ?? 0);
        texts.set(f, bytes ? { bytes, version, spans: charSpans(bytes) } : null);
      }
      return texts.get(f)!;
    };
    if (marks.length === 0) {
      const files = [m.main, ...[...this.#read].filter((p) => p.startsWith('/p/')).map((p) => p.slice(3)).filter((f) => f !== m.main)];
      const owner = new Map<CharSpan, FileId>();
      const spans = files.flatMap((f) => (textOf(f)?.spans ?? []).map((sp) => (owner.set(sp, f), sp)));
      return spansOfChars(codes, spans).map((sp) => (sp ? { file: owner.get(sp)!, line: sp.line, version: textOf(owner.get(sp)!)!.version, span: sp } : null));
    }
    return marksOfChars(codes, marks).map((mk) => {
      if (!mk || mk.files.length === 0) return null;
      const paths = mk.files.map(modulePath);
      const placed = paths.map((p) => fileOf(p));
      // the innermost project file open: the character's own, or the one that reads its file
      let d = placed.length - 1;
      while (d >= 0 && !(placed[d] && 'project' in placed[d]!)) d--;
      const own = placed.at(-1);
      const elsewhere = own && 'other' in own ? { path: own.other, line: mk.line, tree: paths.at(-1)!.startsWith('/job/t/') } : undefined;
      if (d < 0) return elsewhere ? { file: '', line: null, version: 0, span: null, elsewhere } : null;
      const file = (placed[d] as { project: string }).project;
      const t = textOf(file);
      if (d === placed.length - 1) {
        const span = mk.line !== null && t ? spanAtLine(t.spans, t.bytes, mk.line) : null;
        return { file, line: span?.line ?? mk.line, version: t?.version ?? 0, span };
      }
      return { file, line: t ? inputLine(t.bytes, mk.files[d + 1]!) : null, version: t?.version ?? 0, span: null, ...(elsewhere ? { elsewhere } : {}) };
    });
  }

  // ---------------------------------------------------------------- PostScript

  async #drawPostScript(): Promise<void> {
    const m = this.#m!;
    const view = this.#freshView();
    const main = this.#main(view);
    const started = this.#changedAt ?? performance.now();
    this.#changedAt = null;
    if (!main) return this.#publishFailure([{ severity: 'error', kind: 'file', message: `${m.main} cannot be read` }], '');
    this.#emit({ type: 'status', phase: 'typesetting', epoch: this.#epoch, current: this.#shown.good ? this.#shown.count : 0, detail: 'Ghostscript' });
    const r = await this.#ghostscript(main.bytes, view);
    if (this.#disposed) return;
    if (!r.ok && r.cancelled) return;
    if (!r.ok) return this.#jobFailed(r, 'Ghostscript');
    const out = r.out;
    this.#transcript = out.log;
    this.#read = new Set(out.read);
    const items: Diagnostic[] = [];
    for (const e of parsePsErrors(out.log)) {
      items.push({
        severity: 'error',
        kind: 'tool',
        message: `PostScript error: ${e.message}`,
        ...(e.operands ? { help: `Operand stack: ${e.operands}` } : {}),
        file: m.main,
        ...(e.position !== null ? { line: lineAt(main.bytes, e.position) } : {}),
        version: main.version,
      });
    }
    for (const w of psWarnings(out.log)) items.push({ severity: 'warning', kind: 'tool', message: w, file: m.main });
    const errors = out.code < 0 || items.some((d) => d.severity === 'error') || !out.pdf;
    if (errors && items.length === 0) items.push({ severity: 'error', kind: 'tool', message: out.pdf ? `Ghostscript stopped (code ${out.code})` : 'Ghostscript drew no page', file: m.main, ...(out.log ? { help: out.log.slice(-400) } : {}) });
    if (errors && (this.#shown.good || !out.pdf)) {
      // the pages before the one with the first error (by the file's %%Page: comments) are new
      const first = items.find((d) => d.severity === 'error' && d.line);
      const done = first ? Math.max(0, dscPages(main.bytes).filter((p) => p.line <= first.line!).length - 1) : 0;
      const pdf = out.pdf;
      const pages = pdf ? pdfPageBoxes(pdf).slice(0, done).map((box, i) => ({ box, label: String(i + 1), output: { kind: 'pdf-file' as const, bytes: pdf, pageInFile: i } })) : [];
      return this.#publishFailure(items, out.log, { pages, version: main.version });
    }
    this.#drawn = main;
    this.#lastPdf = out.pdf;
    const pdf = out.pdf!;
    const boxes = pdfPageBoxes(pdf);
    this.#publishPages(
      boxes.map((box, i) => ({ box, label: String(i + 1), output: { kind: 'pdf-file' as const, bytes: pdf, pageInFile: i } })),
      items,
      !errors,
      { pass: out.ms, keystrokeToPage: performance.now() - started },
      'Ghostscript',
    );
    // the Outline: the pages the file's DSC comments mark (`%%Page: label n`)
    this.#structure(dscPages(main.bytes).filter((p) => p.page < boxes.length).map((p) => ({ level: 1, title: `Page ${p.label}`, page: p.page, file: m.main, line: p.line })));
  }

  #ghostscript(bytes: Uint8Array, view: WorldView): Promise<JobResult<PsOutcome>> {
    const m = this.#m!;
    const dir = nodePath.posix.dirname(m.main);
    const project = nodePath.isAbsolute(m.root) ? { at: this.#outside?.root ?? m.root, dir: dir === '.' ? '' : dir } : null;
    return this.#runner!.run<PsOutcome>(
      { kind: 'ps', ps: bytes, eps: isEps(m.main), project, dirs: [...(this.#dist!.tree.texLiveDirs ?? [])] },
      this.#jobFiles(view, new Set()),
      this.#limits.postscript,
    );
  }

  // ---------------------------------------------------------------- what the client is sent

  #jobFailed(r: Extract<JobResult<MpOutcome | PsOutcome | MfOutcome>, { ok: false }>, what: string): void {
    const s = (r.ms / 1000).toFixed(1);
    const memory = /\bAborted\(|out of memory|memory access out of bounds|Cannot enlarge memory/i.test(r.error);
    const message = r.timedOut
      ? `${what} was stopped after ${s} s: the drawing did not finish (an endless loop?)`
      : memory
        ? `${what} was stopped after ${s} s: the drawing ran out of memory (an endless loop?)`
        : `${what} could not draw this file: ${r.error}`;
    this.#publishFailure([{ severity: 'error', kind: 'tool', message, file: this.#m!.main, ...(r.timedOut || memory ? { help: 'The last drawing that finished is still shown. Change the file to draw it again.' } : {}) }], this.#transcript);
  }

  /**
   * A drawing with errors: as a TeX run stopped by an error (conductor.ts `#failed`), the pages the
   * job finished before its first error (`fresh`) are sent new, the last good drawing stays from
   * there on, marked stale (the preview marks the first stale page with the error), and the status
   * is `failed`, with the first error's words.
   */
  #publishFailure(items: Diagnostic[], transcript: string, fresh?: { pages: Array<{ box: [number, number, number, number]; label: string; output: PageOutput }>; cards?: FigureCard[]; version: number }): void {
    if (transcript) this.#transcript = transcript;
    this.#epoch++;
    const epoch = this.#epoch;
    const from = Math.min(fresh?.pages.length ?? 0, this.#shown.count);
    if (this.#shown.count > 0) this.#emit({ type: 'invalidated', epoch, from });
    if (fresh && from > 0) {
      const versions: Record<FileId, number> = { [this.#m!.main]: fresh.version };
      fresh.pages.slice(0, from).forEach((p, index) => this.#emit({ type: 'page', index, epoch, label: p.label, box: p.box, output: p.output, versions }));
      fresh.cards?.slice(0, from).forEach((c, i) => (this.#cards[i] = c));
    }
    this.#emit({ type: 'diagnostics', epoch, from: 0, items });
    const first = items.find((d) => d.severity === 'error');
    this.#emit({ type: 'status', phase: 'failed', epoch, current: from, total: this.#shown.count, ...(first ? { detail: first.message.split('\n')[0] } : {}) });
  }

  #publishPages(
    pages: Array<{ box: [number, number, number, number]; label: string; output: PageOutput }>,
    items: Diagnostic[],
    good: boolean,
    ms: { pass: number; keystrokeToPage: number },
    detail: string,
  ): void {
    this.#epoch++;
    const epoch = this.#epoch;
    const versions: Record<FileId, number> = { [this.#m!.main]: this.#drawn?.version ?? 0 };
    this.#emit({ type: 'invalidated', epoch, from: 0, total: pages.length });
    pages.forEach((p, index) => this.#emit({ type: 'page', index, epoch, label: p.label, box: p.box, output: p.output, versions }));
    this.#shown.count = pages.length;
    this.#shown.good ||= good;
    this.#emit({ type: 'diagnostics', epoch, from: 0, items });
    this.#emit({ type: 'status', phase: 'settled', epoch, current: pages.length, total: pages.length, detail, ms: { pass: Math.round(ms.pass), keystrokeToPage: Math.round(ms.keystrokeToPage) } });
  }

  // ---------------------------------------------------------------- search, logs, export

  #forward(file: FileId, offset: number): Array<{ page: number; rect: [number, number, number, number] }> {
    if (this.#shown.count === 0) return [];
    if (this.#kind === 'metafont') {
      // the character whose beginchar … endchar the cursor is in, in whichever file the run read it from
      const k = this.#pagePlaces.findIndex((p) => p?.span && p.file === file && offset >= p.span.from && offset <= p.span.to);
      const c = k >= 0 ? this.#cards[k] : undefined;
      return c ? [{ page: k, rect: c.figure }] : [];
    }
    if (file !== this.#m?.main || this.#kind === 'postscript') return [];
    const spans = this.#drawn ? figureSpans(this.#drawn.bytes) : [];
    const k = spans.findIndex((s) => offset >= s.from && offset <= s.to);
    if (k < 0 || k >= this.#shown.count) return [];
    const c = this.#cards[k];
    return c ? [{ page: k, rect: c.figure }] : [];
  }

  #inverse(page: number): { file: FileId; line: number; version: number; elsewhere?: CharPlace['elsewhere'] } | null {
    const m = this.#m;
    if (!m || !this.#drawn) return null;
    // a PostScript page: its %%Page: comment, where the file has them
    if (this.#kind === 'postscript') return { file: m.main, line: dscPages(this.#drawn.bytes)[page]?.line ?? 1, version: this.#drawn.version };
    if (this.#kind === 'metafont') {
      // a character made outside the project: the line that reads its file, and where it is
      const p = this.#pagePlaces[page];
      if (!p) return null;
      const there = p.line ? { file: p.file, line: p.line, version: p.version } : { file: '', line: 0, version: 0 };
      return p.elsewhere ? { ...there, elsewhere: p.elsewhere } : p.line ? there : null;
    }
    const span = figureSpans(this.#drawn.bytes)[page];
    return span ? { file: m.main, line: span.line, version: this.#drawn.version } : null;
  }

  #resourcesFor(nums: number[]): void {
    const objects: PdfObject[] = [];
    const name = this.#kind === 'metapost' ? 'MetaPost' : this.#kind === 'metafont' ? 'Metafont' : 'Ghostscript';
    const bytes = enc.encode(this.#transcript);
    if (nums.includes(LOG_INDEX)) {
      const index = { logs: [{ num: LOG_TRANSCRIPT, name, kind: 'terminal', epoch: this.#epoch, stamp: `${this.#epoch}:${bytes.length}`, size: bytes.length, cut: false }], places: [] };
      objects.push({ num: LOG_INDEX, bytes: enc.encode(JSON.stringify(index)) });
    }
    if (nums.includes(LOG_TRANSCRIPT)) objects.push({ num: LOG_TRANSCRIPT, bytes });
    if (objects.length > 0) this.#emit({ type: 'resources', epoch: this.#epoch, objects });
  }

  /** File → Export: a PostScript file's PDF as ps2pdf makes it; a MetaPost file's figures, a page each. */
  async #export(id: number, to: string): Promise<void> {
    const refuse = (message: string) => this.#emit({ type: 'export', id, ok: false, diagnostics: [{ severity: 'error', kind: 'tool', message }] });
    if (!this.#m || !this.#dist) return refuse('The file is not open yet: nothing to export.');
    if (this.#kind === 'metafont') return refuse('A Metafont file is not exported: its characters are shown in the preview only.');
    const view = this.#freshView();
    let ps: Uint8Array | null = null;
    if (this.#kind === 'postscript') ps = this.#main(view)?.bytes ?? null;
    else if (this.#lastFigures.length > 0) ps = enc.encode(figuresDocument(await this.#figureEps(view)));
    if (!ps) return refuse(this.#kind === 'metapost' ? 'There is no figure to export.' : `${this.#m.main} cannot be read.`);
    const r = await this.#ghostscript(ps, view);
    if (!r.ok || !r.out.pdf || r.out.code < 0) return refuse(`Ghostscript could not make the PDF${r.ok ? `: ${parsePsErrors(r.out.log)[0]?.message ?? `code ${r.out.code}`}` : `: ${r.error}`}`);
    try {
      writeAtomically(to, r.out.pdf);
    } catch (e) {
      return refuse(`The PDF could not be written: ${(e as Error).message}`);
    }
    this.#emit({ type: 'export', id, ok: true, path: to, diagnostics: [] });
  }

  /** The figures again, as EPS (fonts embedded), for the export. */
  async #figureEps(view: WorldView): Promise<string[]> {
    const m = this.#m!;
    const main = this.#main(view);
    if (!main) return [];
    const r = await this.#runner!.run<MpOutcome>(
      { kind: 'mp', main: { path: `/p/${m.main}`, bytes: main.bytes }, jobname: nodePath.posix.basename(m.main).replace(/\.mp$/i, ''), labels: [...this.#labels], treeKey: this.#dist!.tree.fingerprint, eps: true },
      this.#jobFiles(view, new Set()),
      this.#limits.metapost,
    );
    return r.ok ? r.out.figures.map((f) => f.eps ?? '') : [];
  }
}

/**
 * Metafont stopped before it read the file (no .log): it could not load its base (`mf.base`, which
 * comes with TeXforge) or its string pool. What it said last, as the error.
 */
function mfNotStarted(out: MfOutcome): Diagnostic {
  const said = out.log
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l !== '' && !/^warning: kpathsea:/.test(l) && !/^This is METAFONT\b/.test(l))
    .at(-1)
    ?.replace(/^\((.*)\)$/, '$1');
  return {
    severity: 'error',
    kind: 'tool',
    message: `Metafont could not start: ${said ?? `it stopped with exit code ${out.exitCode}`}`,
    help: `Metafont stopped before reading the file: the base it starts from (mf.base, which comes with TeXforge) or its string pool could not be loaded, so this copy of TeXforge is incomplete or damaged. What Metafont said:\n${out.log.trim().slice(-400)}`,
  };
}

export interface FigureCard {
  svg: string;
  /** The page's box, PDF points. */
  box: [number, number, number, number];
  /** Where the figure is on it: x0, y0, x1, y1 from the top left. */
  figure: [number, number, number, number];
}

/** Space around a figure on its page, and above it for its caption, points. */
const CARD = { margin: 10, top: 22, minWidth: 72, captionSize: 9 };

/**
 * A figure as the preview shows it: MetaPost's SVG on a page a little larger, its caption
 * ("Figure 3") above it, so that each figure is labelled and small ones can be found. The figure
 * is MetaPost's own SVG nested in the page's (its width, height and viewBox are in points, as the
 * page's are).
 */
export function figureCard(svg: string, bbox: readonly number[], caption: string): FigureCard {
  const fw = bbox[2]! - bbox[0]!;
  const fh = bbox[3]! - bbox[1]!;
  const w0 = Number.isFinite(fw) && fw > 0 ? fw : 0;
  const h0 = Number.isFinite(fh) && fh > 0 ? fh : 0;
  const width = Math.max(CARD.minWidth, w0 + 2 * CARD.margin);
  const height = h0 + CARD.top + CARD.margin;
  const x = (width - w0) / 2;
  const y = CARD.top;
  const n = (v: number) => String(Math.round(v * 1000) / 1000);
  const inner = svg.replace(/^<\?xml[^>]*>\s*/, '').replace(/<svg\b/, `<svg x="${n(x)}" y="${n(y)}"`);
  const text = caption.replace(/[<>&"]/g, (c) => `&#${c.charCodeAt(0)};`);
  const page =
    `<svg version="1.1" xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${n(width)}" height="${n(height)}" viewBox="0 0 ${n(width)} ${n(height)}">` +
    `<text x="${CARD.margin / 2}" y="${CARD.captionSize + 4}" font-family="-apple-system, system-ui, sans-serif" font-size="${CARD.captionSize}" fill="#8a8a8a">${text}</text>` +
    (w0 > 0 && h0 > 0 ? inner : '') +
    `</svg>`;
  return { svg: page, box: [0, 0, width, height], figure: [x, y, x + Math.max(w0, 1), y + Math.max(h0, 1)] };
}

/**
 * One PostScript document holding EPS figures, a page each, each page its figure's size: what
 * the export turns into a PDF. Each figure runs inside its own save and restore, as an EPS expects.
 */
export function figuresDocument(eps: readonly string[]): string {
  let out = '%!PS-Adobe-3.0\n';
  for (const e of eps) {
    const bb = /^%%HiResBoundingBox:\s*([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)/m.exec(e) ?? /^%%BoundingBox:\s*([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)/m.exec(e);
    if (!bb) continue;
    const [llx, lly, urx, ury] = bb.slice(1, 5).map(Number) as [number, number, number, number];
    const w = Math.max(1, urx - llx);
    const h = Math.max(1, ury - lly);
    out += `<< /PageSize [${w} ${h}] >> setpagedevice\nsave /showpage {} def ${-llx} ${-lly} translate\n%%BeginDocument: figure\n${e}\n%%EndDocument\nrestore showpage\n`;
  }
  return out + '%%EOF\n';
}

/**
 * A PostScript file's pages as its `%%Page:` comments mark them: label, page index, line. The
 * comments of a document included in it (an EPS figure between `%%BeginDocument` and
 * `%%EndDocument`, as dvips includes one) are the figure's, not pages of the file.
 */
export function dscPages(bytes: Uint8Array): Array<{ label: string; page: number; line: number }> {
  const text = new TextDecoder('latin1').decode(bytes);
  const out: Array<{ label: string; page: number; line: number }> = [];
  let line = 1;
  let at = 0;
  let included = 0;
  for (const m of text.matchAll(/^%%(Page:|BeginDocument\b|EndDocument\b)[ \t]*(\S+)?.*$/gm)) {
    for (let i = at; i < m.index; i++) if (text.charCodeAt(i) === 10) line++;
    at = m.index;
    if (m[1] === 'BeginDocument') included++;
    else if (m[1] === 'EndDocument') included = Math.max(0, included - 1);
    else if (included === 0) out.push({ label: (m[2] ?? String(out.length + 1)).replace(/^\((.*)\)$/, '$1'), page: out.length, line });
  }
  return out;
}

export function createGraphicsSession(ctx: SessionContext, o: GraphicsSessionOptions = {}): GraphicsSession {
  return new GraphicsSession(ctx, o);
}
