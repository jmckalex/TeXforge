/**
 * Export (docs/10 §7): a separate, complete build of the world as the client's buffers have it,
 * in its own engine instance in the ordinary mode (no preview mode: the PDF as TeX Live would
 * write it, compressed as the document asks), the whole rerun loop with the session's tools,
 * seeded with the session's generation. The PDF is written to the chosen place atomically (a
 * temporary file beside it, then renamed).
 *
 * The job runs in steps the session interleaves with its own (session.ts): one bounded slice per
 * step, and none while a keystroke's page is still to come, so the live session keeps answering
 * keystrokes. A rerun restores the job's boot checkpoint instead of booting again.
 */
import fs from 'node:fs';
import path from 'node:path';
import type { Diagnostic, FileChange } from '@texforge/protocol';
import type { Clock } from '../conductor/clock.ts';
import { diagnosticOf } from '../conductor/conductor.ts';
import type { Generation } from '../generation/generation.ts';
import type { ToolReport } from '../generation/rerun.ts';
import type { Tool } from '../generation/tools.ts';
import { EngineHost } from '../host/engine-host.ts';
import { enginePreviews } from '../host/engines.ts';
import { defaultResources } from '../host/resources.ts';
import type { EngineFactory, HostCheckpoint } from '../host/engine-host.ts';
import type { FormatKind, TexTree } from '../host/tree.ts';
import type { DiskSource, WritableDisk } from '../vfs/disk.ts';
import type { OutsideAccess } from '../vfs/outside.ts';
import type { Vfs } from '../vfs/vfs.ts';
import { shownMessage } from '../conductor/dvi-delivery.ts';
import type { FontMaker } from '../host/font-maker.ts';
import { fontKey } from '../host/metafont.ts';
import type { MissingFont } from '../host/metafont.ts';
import type { DvipsOutcome, PageConverter } from '../conductor/dvi-delivery.ts';
import { errorText } from './error-text.ts';

export interface ExportSpec {
  to: string;
  project: DiskSource;
  main: string;
  now: number;
  tree: TexTree;
  format: FormatKind;
  /** The world: the buffers' changes over the project on disk. */
  changes: FileChange[];
  generation?: Generation;
  tools: Tool[];
  engine?: EngineFactory;
  engineDir?: string;
  clock?: Clock;
  /** The engine's cache tree /v (LuaLaTeX: the live session's, luatex-var.ts). */
  cache?: WritableDisk;
  /** Quiescent points per step (a few ms). Default 4096. */
  slice?: number;
  /** Files outside the project, as the live session reads them (vfs/outside.ts). */
  outside?: OutsideAccess;
  /** The names of files outside the project, as the live session gives them (EngineHostOptions.outsideName). */
  outsideName?: (path: string) => string | null;
  /** XeTeX: what makes the PDF from the run's XDV (`XdvToPdf`). Default: the module's xdvipdfmx (`convertXdv`). */
  xdvToPdf?: XdvToPdf;
  /**
   * The `latex` route: what makes the PDF from the run's DVI, as `dvips` and then `ps2pdf` (the
   * session's converter, dvips-route.ts). It runs in a worker: the job waits for it over several
   * steps (`waiting`), and `wake` is called when it is done.
   */
  dvips?: PageConverter;
  wake?: () => void;
  /**
   * Fonts that exist only as Metafont source, made with TeXforge's own Metafont when the export
   * misses one (host/font-maker.ts); the export then starts again. Absent: none is made.
   */
  fonts?: FontMaker;
  /**
   * TikZ's figures (docs/19 §4.7): a figure request of the export's is answered by the session's
   * figure jobs, checked against the export's own view; a run that had to wait for one starts again
   * once they are made. Every other shell-escape request is refused, as without this.
   */
  figures?: { system(vfs: Vfs): (command: string) => number; runAll(): Promise<void> };
}

/**
 * The PDF of a finished run. pdfTeX and LuaTeX write it themselves. XeTeX writes XDV (`-no-pdf`,
 * always: host/tree.ts `engineArgs`), and xdvipdfmx makes the PDF from it, as `xelatex` does with
 * its pipe to `xdvipdfmx -q -E`. Given the XDV and the finished run's host: the fonts the XDV names
 * by their paths in the engine (/t/<n>/…) and the images it includes are read through the host's
 * file layer, `h.host.fs`, as the run saw them. Returns the PDF, or why there is none. The default
 * is `xdvipdfmxInModule`; tests pass others.
 */
export type XdvToPdf = (xdv: Uint8Array, h: EngineHost) => Promise<Uint8Array | { error: string; diagnostic?: Diagnostic; font?: MissingFont }>;

/**
 * The default `XdvToPdf`: the finished export run's own instance converts its XDV into `<job>.pdf`
 * (`EngineInstance.convertXdv`, which is `xdvipdfmx -q -E -o <job>.pdf <job>.xdv`; docs/04 §7.9),
 * so xdvipdfmx reads the fonts and images by the paths XeTeX wrote, through the same trees and
 * configuration (`dvipdfmx.cfg` and the map files, found by kpathsea in the trees). Once per memory
 * image: the export converts only after the pass that settles, and then disposes of the instance.
 * A tfxetex linked with the stub has no xdvipdfmx (engines.ts `enginePreviews`).
 */
export const xdvipdfmxInModule: XdvToPdf = async (_xdv, h) => {
  const e = h.engine;
  if (!e?.convertXdv || !enginePreviews(h.options.engineDir ?? defaultResources().engineDir, 'xetex')) {
    return { error: "XeTeX's output could not be made into a PDF: this build of TeXforge has no xdvipdfmx. Nothing was exported" };
  }
  const status = e.convertXdv(h.pdfPath.replace(/\.pdf$/, '.xdv'), h.pdfPath);
  const pdf = h.vfs.overlayFile(h.pdfPath);
  if (status !== 0 || !pdf || pdf.length === 0) {
    const said = h.terminal.last(6, e).map((l) => l.trim()).filter(Boolean).join(' ');
    // A font with neither a font program nor a bitmap: one made only from Metafont is said so.
    const f = /xdvipdfmx:fatal:.*font/i.test(said) ? h.bitmapAsked() : null;
    const w = f ? h.metafontWords(f) : null;
    if (w) return { error: `xdvipdfmx stopped: ${w.message}: nothing was exported`, diagnostic: { severity: 'error', kind: 'tool', message: w.message, help: w.help }, font: f! };
    return { error: `xdvipdfmx could not make the PDF${said ? `: ${said}` : ''}. Nothing was exported` };
  }
  return pdf;
};

export type ExportOutcome = { ok: true; path: string; passes: number; diagnostics: Diagnostic[] } | { ok: false; diagnostics: Diagnostic[] };

export class ExportJob {
  readonly spec: ExportSpec;
  host: EngineHost | null = null;
  passes = 0;
  outcome: ExportOutcome | null = null;
  #boot: HostCheckpoint | null = null;
  readonly #reports = new Map<string, Diagnostic[]>();
  /** The `latex` route: the DVI's conversion, asked for and not yet answered; then its answer. */
  #converting: Promise<void> | null = null;
  #converted: DvipsOutcome | null = null;
  #abort = new AbortController();
  #settledDecision: { unconverged?: string[]; pass: number } | null = null;
  /** Fonts the export had made from Metafont, by key (metafont.ts `fontKey`), each tried once; and the ones being made. */
  readonly #fontsTried = new Set<string>();
  readonly #fontFailures = new Map<string, { why: string; log: string }>();
  #making: string[] | null = null;
  /** The export's figure requests (`ExportSpec.figures`), and how often it has waited for figures. */
  #figureSystem: ((command: string) => number) | null = null;
  #figureRounds = 0;

  constructor(spec: ExportSpec) {
    this.spec = spec;
  }

  get done(): boolean {
    return this.outcome !== null;
  }

  /** What the status line says. */
  get detail(): string {
    if (this.#making) return `export: making the font${this.#making.length > 1 ? 's' : ''} ${this.#making.join(', ')} (Metafont)`;
    if (this.#converting) return 'export: dvips and Ghostscript';
    return this.host ? `export: pass ${Math.max(1, this.passes)}` : 'export: starting';
  }

  /** The `latex` route's conversion is running in its worker: nothing to do until it answers. */
  get waiting(): boolean {
    return this.#converting !== null && this.#converted === null;
  }

  #fail(message: string, extra: Diagnostic[] = []): void {
    this.outcome = { ok: false, diagnostics: [...extra, { severity: 'error', kind: 'internal', message }] };
    this.dispose();
  }

  #diagnostics(): Diagnostic[] {
    const h = this.host;
    if (!h) return [];
    const v = (f: string) => h.vfs.versionOf(f);
    return [...h.diagnostics.map((d) => this.#failedFont(diagnosticOf(d, v, h.options.tree.miktexPackage, h.options.outsideName), d.font, h)), ...[...this.#reports.values()].flat()];
  }

  /** A diagnostic about a font Metafont failed to make, in Metafont's words (as the preview's, font-work.ts). */
  #failedFont(d: Diagnostic, f: MissingFont | undefined, h: EngineHost, prefix = ''): Diagnostic {
    const failed = f ? this.#fontFailures.get(fontKey(f)) : undefined;
    if (!f || !failed) return d;
    const w = h.metafontFailureWords(f, failed.why, failed.log);
    return { ...d, message: `${prefix}${w.message}`, help: w.help };
  }

  #report(reports: readonly ToolReport[]): void {
    for (const r of reports) {
      if (r.diagnostics.length === 0) this.#reports.delete(r.tool);
      else this.#reports.set(r.tool, r.diagnostics.map((d) => ({ severity: d.severity, kind: 'tool' as const, message: `${r.tool}: ${d.message}`, ...(d.needs ? { needs: d.needs } : {}) })));
    }
  }

  /** One bounded piece of work. */
  async step(): Promise<void> {
    if (this.outcome) return;
    try {
      await this.#step();
    } catch (e) {
      this.#fail(`export failed: ${(e as Error).message}`);
    }
  }

  async #step(): Promise<void> {
    const s = this.spec;
    if (!this.host) {
      const h = new EngineHost({
        project: s.project,
        main: s.main,
        now: s.now,
        tree: s.tree,
        format: s.format,
        preview: false,
        generation: s.generation,
        tools: s.tools,
        engine: s.engine,
        engineDir: s.engineDir,
        clock: s.clock,
        ...(s.cache ? { cache: s.cache } : {}),
        ...(s.outside ? { outside: s.outside } : {}),
        ...(s.outsideName ? { outsideName: s.outsideName } : {}),
        ...(s.figures ? { system: (command: string) => this.#figureSystem?.(command) ?? -1 } : {}),
      });
      this.host = h;
      this.#figureSystem = s.figures?.system(h.vfs) ?? null;
      if (s.changes.length > 0) h.apply(s.changes);
      await h.boot();
      this.passes = 1;
      if (h.status === 'ready') this.#boot = h.take('boot');
      return;
    }
    const h = this.host;
    if (this.#converting) {
      if (this.#converted) await this.#fromDvi(this.#converted);
      return;
    }
    if (h.status === 'ready') {
      h.slice(s.slice ?? 4096);
      return;
    }
    // A font that exists only as Metafont source, missed: made, and the export starts again.
    if (await this.#makeFonts(h.diagnostics.flatMap((d) => (d.font ? [d.font] : [])))) return this.#again();
    // TikZ's figures it asked for: made (wait mode), and the run starts again and finds them.
    if (s.figures && h.vfs.pendingTools.length > 0 && this.#figureRounds < 5) {
      this.#figureRounds++;
      await s.figures.runAll();
      const b = this.#boot;
      if (b) h.restore(b);
      else {
        await h.boot();
        if ((h.status as string) === 'ready') this.#boot = h.take('boot');
      }
      return;
    }
    if (h.status !== 'finished' || h.history >= 3) {
      const why = h.stopReason ?? (h.history >= 3 ? 'the document has errors that stop TeX' : `the export run ended: ${h.death?.why ?? h.status}`);
      this.#fail(`${why}: nothing was exported`, this.#diagnostics());
      return;
    }
    const d = await h.finishRun();
    this.#report(d.reports);
    if (d.kind === 'settled' && h.output === 'dvi') {
      this.#settledDecision = { ...(d.unconverged ? { unconverged: d.unconverged } : {}), pass: d.pass };
      this.#convert(h);
      return;
    }
    if (d.kind === 'settled') {
      const pdf = h.kind === 'xetex' ? await this.#fromXdv(h) : h.vfs.overlayFile(h.pdfPath);
      if (pdf && 'error' in pdf && pdf.font && (await this.#makeFonts([pdf.font]))) return this.#again();
      if (pdf && 'error' in pdf) {
        this.#fail(pdf.error, [...this.#diagnostics(), ...(pdf.diagnostic ? [this.#failedFont(pdf.diagnostic, pdf.font, h)] : [])]);
        return;
      }
      if (!pdf || pdf.length === 0) {
        this.#fail('the export run wrote no PDF', this.#diagnostics());
        return;
      }
      const diagnostics = this.#diagnostics();
      if (d.unconverged) diagnostics.push({ severity: 'warning', kind: 'tool', message: `the generated files did not settle after ${d.pass} passes: ${d.unconverged.join(', ')}` });
      writeAtomically(s.to, pdf);
      this.outcome = { ok: true, path: s.to, passes: this.passes, diagnostics };
      this.dispose();
      return;
    }
    this.passes++;
    const b = this.#boot;
    if (b && b.journalIndex <= d.journalIndex) h.restore(b);
    else {
      this.#boot = null;
      await h.boot();
      if ((h.status as string) === 'ready') this.#boot = h.take('boot');
    }
  }

  /** The `latex` route: the settled run's DVI to the converter (`ExportSpec.dvips`), answered later. */
  #convert(h: EngineHost): void {
    const conv = this.spec.dvips;
    const dvi = h.vfs.overlayFile(h.dviPath);
    if (!conv) {
      this.#fail('DVI documents cannot be exported: this build of TeXforge has no dvips converter', this.#diagnostics());
      return;
    }
    if (!dvi || dvi.length === 0) {
      this.#fail('the export run wrote no DVI', this.#diagnostics());
      return;
    }
    const answered = (o: DvipsOutcome) => {
      this.#converted = o;
      this.spec.wake?.();
    };
    this.#converting = conv.document({ dvi, files: h.vfs.view(), jobName: h.jobname, signal: this.#abort.signal }).then(answered, (e: unknown) =>
      answered({ status: 'error', pdf: null, diagnostics: [{ severity: 'error', source: 'dvips', message: errorText(e, { stack: false }) }], log: '', reads: [], denied: [] }),
    );
  }

  /**
   * Make the fonts of `asked` not tried yet with TeXforge's Metafont: whether any was made (and the
   * export should start again). One that fails keeps the run's own diagnostic.
   */
  async #makeFonts(asked: MissingFont[]): Promise<boolean> {
    const maker = this.spec.fonts;
    const fresh = asked.filter((f) => !this.#fontsTried.has(fontKey(f)));
    if (!maker || fresh.length === 0) return false;
    for (const f of fresh) this.#fontsTried.add(fontKey(f));
    this.#making = [...new Set(fresh.map((f) => f.name))];
    let made = false;
    try {
      for (const f of fresh) {
        const o = await maker.make(f);
        if (o.ok) made = true;
        else this.#fontFailures.set(fontKey(f), { why: o.why, log: o.log });
      }
    } finally {
      this.#making = null;
    }
    return made;
  }

  /** Start the export again, from nothing (a font it missed is now made). */
  #again(): void {
    this.#abort.abort();
    this.#abort = new AbortController();
    this.host?.dispose();
    this.host = null;
    this.#boot = null;
    this.#converting = null;
    this.#converted = null;
    this.#settledDecision = null;
    this.#reports.clear();
  }

  /** The `latex` route: the converter's answer, written out or reported. */
  async #fromDvi(o: DvipsOutcome): Promise<void> {
    const h = this.host;
    const request = h && o.diagnostics.some((d) => d.font) ? h.pkRequestIn(h.vfs.watched().map((w) => w.path)) : {};
    if (await this.#makeFonts(o.diagnostics.flatMap((d) => (d.font ? [{ ...request, ...d.font }] : [])))) return this.#again();
    const said: Diagnostic[] = o.diagnostics.filter(shownMessage).map((x) => {
      const d: Diagnostic = { severity: x.severity, kind: 'tool', message: `${x.source === 'ghostscript' ? 'Ghostscript' : 'dvips'}: ${x.message}`, ...(x.help?.length ? { help: x.help.join('\n') } : {}) };
      return h && x.font ? this.#failedFont(d, { ...request, ...x.font }, h, 'dvips: ') : d;
    });
    const diagnostics = [...this.#diagnostics(), ...said];
    if (o.status === 'cancelled' || !o.pdf || o.pdf.length === 0) {
      this.#fail(o.status === 'cancelled' ? 'the conversion to PDF was cancelled: nothing was exported' : 'dvips and Ghostscript made no PDF: nothing was exported', diagnostics);
      return;
    }
    const d = this.#settledDecision;
    if (d?.unconverged) diagnostics.push({ severity: 'warning', kind: 'tool', message: `the generated files did not settle after ${d.pass} passes: ${d.unconverged.join(', ')}` });
    writeAtomically(this.spec.to, o.pdf);
    this.outcome = { ok: true, path: this.spec.to, passes: this.passes, diagnostics };
    this.dispose();
  }

  /** XeTeX: the PDF from the run's XDV (`ExportSpec.xdvToPdf`). */
  async #fromXdv(h: EngineHost): Promise<Uint8Array | { error: string; diagnostic?: Diagnostic; font?: MissingFont } | null> {
    const xdv = h.vfs.overlayFile(h.pdfPath.replace(/\.pdf$/, '.xdv'));
    if (!xdv || xdv.length === 0) return null;
    const convert = this.spec.xdvToPdf ?? xdvipdfmxInModule;
    try {
      return await convert(xdv, h);
    } catch (e) {
      return { error: `xdvipdfmx failed: ${(e as Error).message}. Nothing was exported` };
    }
  }

  dispose(): void {
    // A conversion still running reads through the host's files, which go with it.
    if (!this.#converted) this.#abort.abort();
    this.host?.dispose();
    this.host = null;
    this.#boot = null;
  }
}

/** Write `bytes` to `to` so that no reader ever sees part of it: a temporary file beside it, renamed. */
export function writeAtomically(to: string, bytes: Uint8Array): void {
  if (!path.isAbsolute(to)) throw new Error(`export: ${to} is not an absolute path`);
  const tmp = path.join(path.dirname(to), `.${path.basename(to)}.${process.pid}.${Date.now()}.tmp`);
  try {
    fs.writeFileSync(tmp, bytes);
    fs.renameSync(tmp, to);
  } catch (e) {
    fs.rmSync(tmp, { force: true });
    throw e;
  }
}
