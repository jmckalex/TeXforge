/**
 * One conversion of the dvips route: dvips.wasm on a DVI file, then the PDF step (ghostscript.ts).
 * Runs in the converter's worker (worker.ts); synchronous, as both programs are.
 *
 * dvips runs over the session's files as bibtex does (texdist's WasmTools): the project at /p
 * (its working directory, where the DVI is placed as `<job>.dvi`), the TeX trees at /t/N, and
 * kpathsea reading the generated texmf.cnf. It downloads the fonts into the PostScript and copies
 * EPS figures in, so the PDF step reads nothing but the PostScript. A page's dvips runs from the
 * snapshot of dvips's start-up when the worker has one (texdist's PreparedTool: the same bytes, and
 * the same files read, as a fresh dvips; `DvipsOutcome.via` says which ran); the export's is
 * always a fresh dvips.
 *
 * The messages are mp-tikz-wasm's dvips() and ps2pdf() (its core.ts and texutils.ts): dvips names
 * itself first (`dvips: ! …` stopped it; any other `dvips: …` it carried on after, a warning),
 * except that a font with no file at all is an error (its characters are blank, or another font's).
 */
import type { PreparedTool, PreparedVia, ToolWorld, WasmTools } from '@texforge/texdist';
import { metafontMessage } from '../host/metafont.ts';
import type { MissingFont } from '../host/metafont.ts';
import type { PdfReads, PdfStep } from './ghostscript.ts';

export type DvipsStatus = 'ok' | 'warning' | 'error' | 'cancelled';

export interface DvipsDiagnostic {
  severity: 'error' | 'warning';
  source: 'dvips' | 'ghostscript' | 'converter';
  message: string;
  help?: string[];
  /**
   * A font with no file that exists only as Metafont source (its bitmap at the resolution dvips
   * asked for): the session may make it (core conductor/font-work.ts) and convert again.
   */
  font?: MissingFont;
}

export interface DvipsJob {
  kind: 'page' | 'document';
  /** The DVI file: `DviPages.pageDvi(page)` for a page, the whole file for the document. */
  dvi: Uint8Array;
  /** The page (1-based) for kind 'page'. */
  page?: number;
  /** `<jobName>.dvi` is the DVI's name for dvips (the PostScript's %%Title). */
  jobName: string;
  /**
   * The document only: ps2pdf's arguments exactly (the default), or false for the reproducible ones
   * that pages get (no dates, /ID or XMP, every font embedded).
   */
  plain?: boolean;
}

export interface DvipsOutcome {
  status: DvipsStatus;
  pdf: Uint8Array | null;
  diagnostics: DvipsDiagnostic[];
  log: string;
  /** /p files dvips read. */
  reads: string[];
  /** Host paths outside the project it asked for and may not read. */
  denied: string[];
  ms: { dvips: number; pdf: number };
  /** How dvips ran: from its start-up's snapshot, after the start-up just made, or a fresh instance. */
  via?: PreparedVia;
}

/**
 * dvips's arguments for a job (mp-tikz-wasm's dvips(): the page options, then -o and the DVI). All
 * of them are the job's own (tf_dvips_finish's): the start-up (tf_dvips_prepare) has none, so a
 * page from the snapshot has the command line a fresh dvips has (`%DVIPSCommandLine`).
 */
export function dvipsArgs(job: DvipsJob): string[] {
  const page = job.kind === 'page' ? ['-p', `=${job.page}`, '-l', `=${job.page}`] : [];
  return [...page, '-o', `${job.jobName}.ps`, `${job.jobName}.dvi`];
}

/** What dvips printed, as diagnostics (mp-tikz-wasm's parseDvipsLog). */
export function parseDvipsLog(log: string): DvipsDiagnostic[] {
  const out: DvipsDiagnostic[] = [];
  for (const l of log.split(/\r?\n/)) {
    const m = /^(?:\S*\/)?dvips: (! )?(.*)$/.exec(l);
    const text = m?.[2]?.trim();
    if (m && text) out.push({ severity: m[1] || /characters will be left blank/.test(text) ? 'error' : 'warning', source: 'dvips', message: text });
  }
  return out;
}

/**
 * The Metafont source of a font native TeX Live would make (host/metafont.ts), or null; given, a
 * font dvips found no file for that has one is said so, in a diagnostic of its own.
 */
export type MetafontJudge = (name: string) => string | null;

/**
 * One job: dvips over the DVI (in `cwd` of `world`), then the PDF step. `metafont`: as
 * MetafontJudge says. `reads`: what the PostScript may read in the PDF step (ghostscript.ts).
 * `prepared`: a page's dvips from the snapshot of its start-up (texdist's PreparedTool); the
 * document's (the export's) is always a fresh instance's.
 */
export function runDvipsJob(job: DvipsJob, tools: WasmTools, world: ToolWorld, pdfStep: PdfStep, cwd = '/p', o: { metafont?: MetafontJudge; reads?: PdfReads; prepared?: PreparedTool | null } = {}): DvipsOutcome {
  const { metafont } = o;
  const t0 = performance.now();
  if (job.kind === 'page' && !(Number.isInteger(job.page) && job.page! >= 1)) {
    return failed([{ severity: 'error', source: 'converter', message: `no page ${job.page}` }], '', t0);
  }
  const req = { args: dvipsArgs(job), world, cwd, inputs: new Map([[`${job.jobName}.dvi`, job.dvi]]) };
  const r = job.kind === 'page' && o.prepared ? o.prepared.runSync(req) : tools.runSync('dvips', req);
  if (!r) return failed([{ severity: 'error', source: 'converter', message: 'dvips.wasm was not ready' }], '', t0);
  const via: PreparedVia = 'via' in r ? (r.via as PreparedVia) : 'fresh';
  const tDvips = performance.now() - t0;
  const diagnostics = parseDvipsLog(r.log);
  const fatal = /^(?:\S*\/)?dvips: ! /m.test(r.log);
  let ps: Uint8Array | null = null;
  for (const [p, bytes] of r.outputs) if (p.endsWith(`/${job.jobName}.ps`) && bytes) ps = bytes;
  if (fatal) ps = null;
  else if (!ps || (r.exitCode !== 0 && !diagnostics.length)) {
    const said = r.log
      .split('\n')
      .filter((l) => l.trim() && !/^This is dvips/.test(l))
      .slice(-3)
      .join(' ');
    diagnostics.push({ severity: 'error', source: 'dvips', message: said || `dvips failed (exit ${r.exitCode})` });
    ps = null;
  }
  // a font with no file at all: its characters are blank, or (TeX Live's config.ps) set in another
  // font, so the page is wrong, though dvips wrote it. One error naming them; the PostScript still
  // goes on to the PDF.
  const FONT = /^(?:PK )?[Ff]ont (\S+?)(?:\.\d+pk)?(?: at (\d+)(?: dpi)?)? not found(?:; using (\S+?)\.?$)?/;
  // A bitmap at another resolution, scaled: native dvips would have had mktexpk make the one asked
  // for first. For a font made only from Metafont, what to make (the message stays as dvips said it).
  for (const d of diagnostics) {
    const m = /^Font (\S+) at (\d+) not found; scaling \d+ instead/.exec(d.message);
    if (m && metafont?.(m[1]!)) d.font = { name: m[1]!, what: 'pk', dpi: Number(m[2]) };
  }
  const lost = diagnostics.filter((d) => /characters will be left blank/.test(d.message) || FONT.exec(d.message)?.[3]);
  if (lost.length) {
    // Fonts made only from Metafont sources (their bitmaps not made yet): one diagnostic each.
    const own = new Map<string, { source: string; dpi?: number }>();
    for (const d of lost) {
      const m = FONT.exec(d.message);
      const name = m?.[1];
      const source = name && metafont ? metafont(name) : null;
      if (name && source && !own.has(name)) own.set(name, { source, ...(m?.[2] ? { dpi: Number(m[2]) } : {}) });
    }
    // The resolution of a font dvips names without one: from its other messages ("Font bbm10 at 657 not found").
    for (const d of diagnostics) {
      const m = FONT.exec(d.message);
      const o = m?.[1] ? own.get(m[1]) : undefined;
      if (o && o.dpi === undefined && m?.[2]) o.dpi = Number(m[2]);
    }
    const rest = lost.filter((d) => !own.has(FONT.exec(d.message)?.[1] ?? ''));
    const blank = [...new Set(rest.filter((d) => !FONT.exec(d.message)?.[3]).map((d) => FONT.exec(d.message)?.[1] ?? d.message))];
    const swapped = [...new Set(rest.flatMap((d) => { const m = FONT.exec(d.message); return m?.[3] ? [`${m[1]} (set in ${m[3]})`] : []; }))];
    const names = [...blank, ...swapped];
    const help = names.some((f) => /^(ec|tc)[a-z]{2}\d{4}/.test(f)) ? ['T1-encoded Computer Modern (ec*, tc* fonts) needs the cm-super fonts; \\usepackage{lmodern} uses Latin Modern instead'] : undefined;
    const what = blank.length && swapped.length ? 'their characters are blank or set in another font' : blank.length ? 'their characters are blank' : 'their characters are set in another font';
    diagnostics.splice(0, diagnostics.length, ...diagnostics.filter((d) => !lost.includes(d) && !(/^Checksum mismatch in font (\S+)/.test(d.message) && own.has(/^Checksum mismatch in font (\S+)/.exec(d.message)![1]!))));
    for (const [name, { source, dpi }] of own) {
      const w = metafontMessage({ name, what: 'pk' }, source, 'latex and then dvips');
      diagnostics.push({ severity: 'error', source: 'dvips', message: w.message, help: [w.help], font: { name, what: 'pk', ...(dpi ? { dpi } : {}) } });
    }
    if (names.length > 0) {
      diagnostics.push({
        severity: 'error',
        source: 'dvips',
        message: `dvips found no font file for ${names.join(', ')}: ${what} (no entry in the font map, or the font is not installed)`,
        ...(help ? { help } : {}),
      });
    }
  }
  const base = { log: r.log, reads: r.reads, denied: r.denied, via };
  if (!ps) return { status: 'error', pdf: null, diagnostics, ...base, ms: { dvips: tDvips, pdf: 0 } };

  const t1 = performance.now();
  const g = pdfStep.convert(ps, job.kind === 'document' && job.plain !== false, o.reads);
  // The project's files the PostScript read are the page's too: an edit to one makes it again.
  if (g.read) base.reads = [...new Set([...base.reads, ...g.read])];
  const tPdf = performance.now() - t1;
  const log = g.log ? `${r.log}\n${g.log}` : r.log;
  if (g.code < 0 || !g.pdf) {
    diagnostics.push({ severity: 'error', source: 'ghostscript', message: `Ghostscript wrote no PDF (code ${g.code})${g.log ? `: ${g.log.split('\n').slice(-3).join(' ')}` : ''}` });
    return { status: 'error', pdf: null, diagnostics, ...base, log, ms: { dvips: tDvips, pdf: tPdf } };
  }
  const said = [...new Set(g.log.split('\n').map((l) => l.trim()).filter(Boolean))].slice(0, 20);
  for (const message of said) diagnostics.push({ severity: 'warning', source: 'ghostscript', message });
  const status: DvipsStatus = diagnostics.some((d) => d.severity === 'error') ? 'error' : diagnostics.length ? 'warning' : 'ok';
  return { status, pdf: g.pdf, diagnostics, ...base, log, ms: { dvips: tDvips, pdf: tPdf } };
}

function failed(diagnostics: DvipsDiagnostic[], log: string, t0: number): DvipsOutcome {
  return { status: 'error', pdf: null, diagnostics, log, reads: [], denied: [], ms: { dvips: performance.now() - t0, pdf: 0 } };
}
