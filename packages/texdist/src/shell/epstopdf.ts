/**
 * epstopdf and repstopdf built in (docs/10 §6): TeX Live's epstopdf 2.36 (`epstopdf.pl`) ported,
 * its Ghostscript the caller's (`EpsConverter`: TeXforge's own, in the graphics worker, with
 * -dSAFER and a time limit). What is ported: the options as Getopt::Long reads them (`-` or `--`,
 * unique abbreviations, `--no…`), restricted mode's refusals (`--gscmd`, `--nosafer`, `--device`,
 * a `--gsopt` outside the list of safe Ghostscript options, output to a pipe) and its checks of
 * values, the default output name, and the PostScript handed to Ghostscript: a DOS EPS binary
 * header's preview left out, PJL or junk before `%!` dropped, and the page cropped to the
 * `%%BoundingBox` (`--hires`: `%%HiResBoundingBox`, `--exact`: `%%ExactBoundingBox`), `(atend)`
 * included, by a page size and a translation, as epstopdf writes them.
 *
 * Not ported: `--filter` (standard input: there is none to read through shell escape), which is
 * refused. Ghostscript's PDF is reproducible (no dates, no ID), so the same EPS gives the same
 * bytes every time.
 */
import { normalizePath } from '../hash.ts';
import { searchedPath } from '../tools/aux.ts';
import type { ToolWorld } from '../tools/wasm.ts';
import type { BuiltinRun } from './latexminted.ts';

/** Ghostscript options restricted mode lets `--gsopt` pass, with their values (epstopdf.pl `%optcheck`). */
export const SAFE_GS_OPTIONS: Readonly<Record<string, string>> = {
  AlignToPixels: '0|1',
  AntiAliasColorImages: 'true|false',
  AntiAliasGrayImages: 'true|false',
  AntiAliasMonoImages: 'true|false',
  ASCII85EncodePages: 'true|false',
  AutoFilterColorImages: 'true|false',
  AutoFilterGrayImages: 'true|false',
  AutoPositionEPSFiles: 'true|false',
  AutoRotatePages: '/(None|All|PageByPage)',
  BATCH: 'true',
  Binding: '/(Left|Right)',
  CannotEmbedFontPolicy: '/(OK|Warning|Error)',
  ColorConversionStrategy: '/(LeaveColorUnchanged|UseDeviceIndependentColor|UseDeviceIndependendColorForImages|sRGB|CMYK)',
  ColorImageDepth: '-1|1|2|4|8',
  ColorImageDownsampleThreshold: '10(.0*)?|\\d(.\\d*)|\\.\\d+',
  ColorImageDownsampleType: '/(Average|Bicubic|Subsample|None)',
  ColorImageFilter: '/(DCTEncode|FlateEncode|JPXEncode)',
  ColorImageResolution: '\\d+',
  COLORSCREEN: 'true|0|false',
  CompatibilityLevel: '1\\.[0-7]',
  CompressFonts: 'true|false',
  CompressPages: 'true|false',
  ConvertCMYKImagesToRGB: 'true|false',
  ConvertImagesToIndexed: 'true|false',
  DefaultRenderingIntent: '/(Default|Perceptual|Saturation|AbsoluteColorimetric|RelativeColorimetric)',
  DetectBlends: 'true|false',
  DetectDuplicateImages: 'true|false',
  DITHERPPI: '\\d+',
  DOINTERPOLATE: 'true',
  DoThumbnails: 'true|false',
  DownsampleColorImages: 'true|false',
  DownsampleGrayImages: 'true|false',
  DownsampleMonoImages: 'true|false',
  EmbedAllFonts: 'true|false',
  EmitDSCWarnings: 'true|false',
  EncodeColorImages: 'true|false',
  EncodeGrayImages: 'true|false',
  EncodeMonoImages: 'true|false',
  EndPage: '-?\\d+',
  FIXEDRESOLUTION: 'true',
  GraphicsAlphaBits: '1|2|4',
  GrayImageDepth: '-1|1|2|4|8',
  GrayImageDownsampleThreshold: '\\d+\\.?\\d*|\\.\\d+',
  GrayImageDownsampleType: '/(Average|Bicubic)',
  GrayImageFilter: '/(DCTEncode|FlateEncode|JPXEncode)',
  GrayImageResolution: '\\d+',
  GridFitTT: '0|1|2|3',
  HaveTransparency: 'true|false',
  HaveTrueTypes: 'true|false',
  ImageMemory: '\\d+',
  LockDistillerParams: 'true|false',
  LZWEncodePages: 'true|false',
  MaxSubsetPct: '100|[1-9][0-9]?',
  MaxClipPathSize: '\\d+',
  MaxInlineImageSize: '\\d+',
  MaxShadingBitmapSize: '\\d+',
  MonoImageDepth: '-1|1|2|4|8',
  MonoImageDownsampleThreshold: '\\d+\\.?\\d*|\\.\\d+',
  MonoImageDownsampleType: '/(Average|Bicubic|Subsample|None)',
  MonoImageFilter: '/(CCITTFaxEncode|FlateEncode|RunLengthEncode)',
  MonoImageResolution: '\\d+',
  NOCIE: 'true',
  NODISPLAY: 'true',
  NOEPS: 'true',
  NOINTERPOLATE: 'true',
  NOPSICC: 'true',
  NOSUBSTDEVICECOLORS: 'true|false',
  NOTRANSPARENCY: 'true',
  OPM: '0|1',
  Optimize: 'true|false',
  ParseDSCComments: 'true|false',
  ParseDSCCommentsForDocInfo: 'true|false',
  PreserveCopyPage: 'true|false',
  PreserveEPSInfo: 'true|false',
  PreserveHalftoneInfo: 'true|false',
  PreserveOPIComments: 'true|false',
  PreserveOverprintSettings: 'true|false',
  StartPage: '-?\\d+',
  PatternImagemask: 'true|false',
  PDFSETTINGS: '/(screen|ebook|printer|prepress|default)',
  PDFX: 'true|false',
  PreserveDeviceN: 'true|false',
  PreserveSeparation: 'true|false',
  QUIET: 'true',
  SHORTERRORS: 'true',
  SubsetFonts: 'true|false',
  TextAlphaBits: '1|2|4',
  TransferFunctionInfo: '/(Preserve|Remove|Apply)',
  UCRandBGInfo: '/(Preserve|Remove)',
  UseCIEColor: 'true|false',
  UseFlateCompression: 'true|false',
  UsePrologue: 'true|false',
};

/** Whether restricted mode lets `--gsopt=<opt>` through (epstopdf.pl, "Option forbidden in restricted mode"). */
export function safeGsOption(opt: string): boolean {
  const m = /^-[dD]([A-Za-z0-9]+)(=(.*))?$/s.exec(opt);
  if (!m) return false;
  const pattern = Object.hasOwn(SAFE_GS_OPTIONS, m[1]!) ? SAFE_GS_OPTIONS[m[1]!]! : null;
  return pattern !== null && new RegExp(`^(?:${pattern})$`).test(m[3] ?? 'true');
}

/** What Ghostscript is asked for, besides its fixed arguments (`epstopdfGsArgs`). */
export interface GsPdfOptions {
  quiet: boolean;
  compress: boolean;
  embed: boolean;
  gray: boolean;
  /** `screen` … `default`, or ''. */
  pdfsettings: string;
  /** `300` or `300x600`, or ''. */
  res: string;
  /** `None`, `All`, `PageByPage`, or ''. */
  autorotate: string;
  /** `-dName=value` options from the safe list only. */
  gsopt: string[];
}

export interface EpstopdfOptions extends GsPdfOptions {
  /** As the command names it, relative to the project folder. */
  input: string;
  /** As the command names it or epstopdf derives it; `-` is standard output (`--nogs` alone). */
  output: string;
  hires: boolean;
  exact: boolean;
  /** `--nogs`: the corrected PostScript is the output. */
  gs: boolean;
}

export type EpstopdfParse =
  | { ok: true; options: EpstopdfOptions }
  /** `--help`, `--version`: what is printed, status 0. */
  | { ok: false; status: 0; stdout: string }
  /**
   * Refused or wrong. `restricted`: refused only because restricted mode forbids it (TeX Live's
   * unrestricted epstopdf would run it).
   */
  | { ok: false; status: number; message: string; restricted?: boolean };

type Spec = { name: string; neg?: boolean; value?: 'one' | 'list' | 'split' };

const SPECS: readonly Spec[] = [
  { name: 'autorotate', value: 'one' },
  { name: 'compress', neg: true },
  { name: 'debug', neg: true },
  { name: 'device', value: 'one' },
  { name: 'embed', neg: true },
  { name: 'exact', neg: true },
  { name: 'gray', neg: true },
  { name: 'filter', neg: true },
  { name: 'gs', neg: true },
  { name: 'gscmd', value: 'one' },
  { name: 'gsopt', value: 'list' },
  { name: 'gsopts', value: 'split' },
  { name: 'help' },
  { name: 'hires', neg: true },
  { name: 'outfile', value: 'one' },
  { name: 'pdfsettings', value: 'one' },
  { name: 'quiet' },
  { name: 'res', value: 'one' },
  { name: 'restricted' },
  { name: 'safer', neg: true },
  { name: 'version' },
];
const ALIASES: Readonly<Record<string, string>> = { h: 'help', output: 'outfile', o: 'outfile' };

/** Every name Getopt::Long matches, lower case: names, aliases, `no` and `no-` forms. */
const NAMES: ReadonlyMap<string, { spec: Spec; negated: boolean }> = (() => {
  const m = new Map<string, { spec: Spec; negated: boolean }>();
  for (const s of SPECS) {
    m.set(s.name, { spec: s, negated: false });
    if (s.neg) {
      m.set(`no${s.name}`, { spec: s, negated: true });
      m.set(`no-${s.name}`, { spec: s, negated: true });
    }
  }
  for (const [a, n] of Object.entries(ALIASES)) m.set(a, { spec: SPECS.find((s) => s.name === n)!, negated: false });
  return m;
})();

const VERSION = 'epstopdf 2.36 (built into TeXforge, as TeX Live’s epstopdf.pl 2.36)\n';
const USAGE = `${VERSION}Usage: epstopdf [OPTION]... [EPSFILE [PDFFILE.pdf]]
Convert EPS to PDF (or PDF to PDF), cropped to the BoundingBox, with
TeXforge's Ghostscript. In restricted mode (repstopdf), --gscmd, --nosafer,
--device and --filter are refused, and --gsopt takes only known-safe options.
`;

/**
 * Read epstopdf's command line as epstopdf.pl does (Getopt::Long, then its checks), in restricted
 * mode when `restricted` (as `repstopdf` is) or when the command says `--restricted`.
 */
export function parseEpstopdf(args: readonly string[], restricted: boolean): EpstopdfParse {
  const o = {
    autorotate: 'None', compress: true, debug: false, device: '', embed: true, exact: false, filter: false, gray: false, gs: true,
    gscmd: '', gsopt: [] as string[], help: false, hires: false, outfile: '', pdfsettings: '', quiet: true, res: '', restricted: false,
    safer: true, version: false,
  };
  const set = o as unknown as Record<string, unknown>;
  const words: string[] = [];
  const usage = (message: string): EpstopdfParse => ({ ok: false, status: 255, message: `${message}\nTry epstopdf --help for more information` });
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === '--') {
      words.push(...args.slice(i + 1));
      break;
    }
    if (!a.startsWith('-') || a === '-') {
      words.push(a);
      continue;
    }
    const body = a.replace(/^--?/, '');
    const eq = body.indexOf('=');
    const key = (eq >= 0 ? body.slice(0, eq) : body).toLowerCase();
    let hit = NAMES.get(key);
    if (!hit) {
      const cands = [...NAMES.keys()].filter((n) => n.startsWith(key));
      const distinct = new Map(cands.map((n) => [`${NAMES.get(n)!.spec.name}:${NAMES.get(n)!.negated}`, n]));
      if (distinct.size === 0 || key === '') return usage(`Unknown option: ${key}`);
      if (distinct.size > 1) return usage(`Option ${key} is ambiguous (${[...distinct.values()].sort().join(', ')})`);
      hit = NAMES.get([...distinct.values()][0]!)!;
    }
    const { spec, negated } = hit;
    if (!spec.value) {
      if (eq >= 0) return usage(`Option ${key} does not take an argument`);
      set[spec.name] = !negated;
      continue;
    }
    let value: string;
    if (eq >= 0) value = body.slice(eq + 1);
    else if (i + 1 < args.length) value = args[++i]!;
    else return usage(`Option ${key} requires an argument`);
    if (spec.value === 'list') o.gsopt.push(value);
    else if (spec.value === 'split') o.gsopt.push(...value.split(/\s+/).filter(Boolean));
    else set[spec.name] = value;
  }
  if (o.debug) o.quiet = false;
  if (o.restricted) restricted = true;
  const error = (message: string, why?: 'restricted'): EpstopdfParse => ({ ok: false, status: 2, message: `!!! Error: ${message}`, ...(why ? { restricted: true } : {}) });
  const warnerr = (message: string): EpstopdfParse | null => (restricted ? error(message, 'restricted') : null);
  if (o.help) return { ok: false, status: 0, stdout: USAGE };
  if (o.version) return { ok: false, status: 0, stdout: VERSION };
  if (o.filter) return words.length === 0 ? error('--filter reads standard input, which a program run through shell escape does not have here') : usage('Input file cannot be used with filter option');
  if (words.length === 0) return usage('epstopdf: Error: Input filename missing');
  if (words.length > 2) return usage(`epstopdf: Error: Too many arguments: ${words.join(' ')}`);
  if (words.length === 2) {
    if (o.outfile) return usage(`epstopdf: Error: Multiple output specifications: second arg=${words[1]}, --outfile=${o.outfile}`);
    if (!/\.pdf$/i.test(words[1]!)) return usage(`epstopdf: Error: Output file argument requires .pdf extension: ${words[1]}`);
    o.outfile = words[1]!;
  }
  const input = words[0]!;
  if (o.gscmd) return restricted ? error('Option forbidden in restricted mode: --gscmd', 'restricted') : error('--gscmd: TeXforge runs its own Ghostscript', 'restricted');
  if (!o.safer) return error('Option forbidden in restricted mode: --nosafer', 'restricted');
  if (o.device) return error('Option forbidden in restricted mode: --device', 'restricted');
  let output = o.outfile;
  if (!output) output = o.gs ? input.replace(/\.[^./]*$/, '') + '.pdf' : '-';
  if (restricted && /^(%pipe|\|)/.test(output)) return error(`Output to pipe forbidden in restricted mode: ${output}`, 'restricted');
  if (o.embed && !o.pdfsettings) o.pdfsettings = 'prepress';
  if (o.pdfsettings) {
    const m = /^\/?(screen|ebook|printer|prepress|default)$/.exec(o.pdfsettings);
    if (m) o.pdfsettings = m[1]!;
    else {
      const e = warnerr(`Invalid value for --pdfsettings: ${o.pdfsettings}`);
      if (e) return e;
      o.pdfsettings = '';
    }
  }
  if (o.res && !/^\d+(x\d+)?$/.test(o.res)) {
    const e = warnerr(`Invalid resolution: ${o.res}`);
    if (e) return e;
    o.res = '';
  }
  if (o.autorotate && !/^(None|All|PageByPage)$/.test(o.autorotate)) {
    const e = warnerr(`Invalid value for --autorotate: ${o.autorotate}' (use 'All', 'None' or 'PageByPage'`);
    if (e) return e;
    o.autorotate = '';
  }
  const gsopt: string[] = [];
  for (const g of o.gsopt) {
    if (safeGsOption(g)) gsopt.push(g);
    // Unrestricted epstopdf passes anything to its Ghostscript; TeXforge's takes the safe list only.
    else return error(`Option forbidden in restricted mode: --gsopt ${g}`, 'restricted');
  }
  if (o.hires && o.exact) return error('Options --hires and --exact cannot be used together');
  return {
    ok: true,
    options: {
      input, output, hires: o.hires, exact: o.exact, gs: o.gs, quiet: o.quiet, compress: o.compress, embed: o.embed, gray: o.gray,
      pdfsettings: o.pdfsettings, res: o.res, autorotate: o.autorotate, gsopt,
    },
  };
}

/**
 * Ghostscript's arguments (after argv[0]) for epstopdf's conversion of `input` into `output`: its
 * own, as epstopdf.pl builds them (`-dSAFER` always), then TeXforge's for a reproducible PDF and
 * for the PostScript's own output going to the log. The options are checked again here, so that
 * nothing but the safe list reaches Ghostscript whoever calls this.
 */
export function epstopdfGsArgs(o: GsPdfOptions, input: string, output: string): string[] {
  const a: string[] = [];
  if (o.quiet) a.push('-q');
  a.push('-dSAFER', '-dNOPAUSE', '-dBATCH', '-dCompatibilityLevel=1.5', '-sDEVICE=pdfwrite', `-sOutputFile=${output}`);
  if (/^(screen|ebook|printer|prepress|default)$/.test(o.pdfsettings)) a.push(`-dPDFSETTINGS=/${o.pdfsettings}`);
  if (o.embed) a.push('-dMaxSubsetPct=100', '-dSubsetFonts=true', '-dEmbedAllFonts=true');
  if (!o.compress) a.push('-dUseFlateCompression=false');
  if (o.gray) a.push('-sColorConversionStrategy=Gray', '-dProcessColorModel=/DeviceGray');
  if (/^\d+(x\d+)?$/.test(o.res)) a.push(`-r${o.res}`);
  if (/^(None|All|PageByPage)$/.test(o.autorotate)) a.push(`-dAutoRotatePages=/${o.autorotate}`);
  for (const g of o.gsopt) if (safeGsOption(g)) a.push(g);
  a.push('-dOmitInfoDate=true', '-dOmitID=true', '-dOmitXMP=true', '-sstdout=%stderr', input, '-c', 'quit');
  return a;
}

// ---------------------------------------------------------------- the PostScript handed to Ghostscript

export interface PreparedEps {
  /** The PostScript, corrected as epstopdf corrects it. */
  ps: Uint8Array;
  /** Whether a bounding box was found and the page cropped to it. */
  corrected: boolean;
  /** epstopdf's warnings ("BoundingBox not found", a DOS EPS header's checksum). */
  warnings: string[];
  /** Byte offset in the input of a byte offset in `ps` (for Ghostscript's error positions). */
  sourceOffset(position: number): number;
}

const BB_VALUE = '[0-9eE.\\-]+';

/** Perl's way of printing a number (%.15g). */
function perlNumber(x: number): string {
  if (!Number.isFinite(x)) return String(x);
  if (Object.is(x, -0)) return '0';
  const s = x.toPrecision(15);
  const n = Number(s);
  return Math.abs(n) >= 1e15 || (n !== 0 && Math.abs(n) < 1e-4) ? n.toExponential().replace(/e([+-])(\d)$/, 'e$10$2') : String(n);
}

/** A string as Perl numifies it (its leading number, else 0). */
function perlNum(s: string): number {
  const v = parseFloat(s);
  return Number.isNaN(v) ? 0 : v;
}

/**
 * The PostScript epstopdf hands Ghostscript for an EPS file's `bytes`, with the bounding box
 * named by `box`. Bytes are kept as they are (Latin-1 throughout).
 */
export function prepareEps(bytes: Uint8Array, box: 'BoundingBox' | 'HiResBoundingBox' | 'ExactBoundingBox' = 'BoundingBox'): PreparedEps {
  const warnings: string[] = [];
  const all = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('latin1');
  let start = 0;
  let end = all.length;
  if (all.length > 30 && all.startsWith('\xC5\xD0\xD3\xC6')) {
    // DOS EPS binary header: the PostScript section, without the TIFF or WMF preview
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const offset = dv.getUint32(4, true);
    const length = dv.getUint32(8, true);
    const checksum = dv.getUint16(28, false);
    if (checksum !== 0xffff) {
      let cs = 0;
      for (let i = 0; i < 28; i += 2) cs ^= dv.getUint16(i, false);
      if (cs !== checksum) warnings.push('Wrong checksum of DOS EPS binary header');
    }
    start = Math.min(offset, all.length);
    end = Math.min(offset + length, all.length);
  } else {
    const pjl = /^\x1B%-12345X(?:@PJL[^\r\n]*\r?\n)+/.exec(all.slice(0, 2048));
    if (pjl) start = pjl[0].length;
    else {
      const k = all.slice(0, 2048).indexOf('%!');
      if (k > 0) start = k;
    }
  }
  const text = all.slice(start, end);
  // The end of line is CR when the first CR in the first 2048 bytes is not part of a CRLF and comes before any LF.
  const head = all.slice(start, start + 2048);
  const cr = head.indexOf('\r');
  const lf = head.indexOf('\n');
  const eol = cr > 0 && (lf === -1 || lf > cr + 1) ? '\r' : '\n';
  const lines: Array<{ text: string; at: number }> = [];
  for (let i = 0; i < text.length; ) {
    let j = text.indexOf(eol, i);
    j = j < 0 ? text.length : j + 1;
    lines.push({ text: text.slice(i, j), at: start + i });
    i = j;
  }
  const out: string[] = [];
  const segments: Array<{ out: number; src: number }> = [];
  let outLength = 0;
  const emit = (s: string, src: number | null): void => {
    if (src !== null) segments.push({ out: outLength, src });
    out.push(s);
    outLength += s.length;
  };
  let n = 0;
  const next = (): { text: string; at: number } | undefined => lines[n++];
  let corrected = false;
  const correct = (llx: string, lly: string, urx: string, ury: string): void => {
    const [x0, y0, x1, y1] = [perlNum(llx), perlNum(lly), perlNum(urx), perlNum(ury)];
    const w = perlNumber(x1 - x0);
    const h = perlNumber(y1 - y0);
    emit(`%%BoundingBox: 0 0 ${w} ${h}${eol}`, null);
    emit(`<< /PageSize [${w} ${h}] >> setpagedevice${eol}`, null);
    emit(`gsave ${perlNumber(-x0)} ${perlNumber(-y0)} translate${eol}`, null);
    corrected = true;
  };
  const values = new RegExp(`^%%${box}:\\s*(${BB_VALUE})\\s+(${BB_VALUE})\\s+(${BB_VALUE})\\s+(${BB_VALUE})`);
  const atend = new RegExp(`^%%${box}:\\s*\\(atend\\)`);
  const first = next();
  if (first) {
    let line = first.text;
    let at = first.at;
    const k = line.lastIndexOf('%!');
    if (k > 0) {
      at += k;
      line = line.slice(k);
    }
    emit(line, at);
    if (line.startsWith('%')) {
      for (let l = next(); l; l = next()) {
        if (!/\S/.test(l.text)) continue;
        if (!l.text.startsWith('%') || l.text.startsWith('%%EndComments')) {
          emit(l.text, l.at);
          break;
        }
        const m = values.exec(l.text);
        if (m) {
          correct(m[1]!, m[2]!, m[3]!, m[4]!);
          break;
        }
        if (atend.test(l.text)) {
          for (let j = n; j < lines.length; j++) {
            const t = lines[j]!.text;
            const nested = t.startsWith('%%BeginDocument') ? 1 : t.startsWith('%%EndDocument') ? -1 : 0;
            const v = nested === 0 ? values.exec(t) : null;
            if (v) {
              correct(v[1]!, v[2]!, v[3]!, v[4]!);
              break;
            }
          }
          break;
        }
        emit(l.text, l.at);
      }
    }
    for (let l = next(); l; l = next()) emit(l.text, l.at);
  }
  if (corrected) emit(`${eol}grestore${eol}`, null);
  else warnings.push('BoundingBox not found');
  const ps = Buffer.from(out.join(''), 'latin1');
  return {
    ps: new Uint8Array(ps.buffer, ps.byteOffset, ps.byteLength),
    corrected,
    warnings,
    sourceOffset(position) {
      let best: { out: number; src: number } | null = null;
      for (const s of segments) {
        if (s.out > position) break;
        best = s;
      }
      return best ? best.src + (position - best.out) : start;
    },
  };
}

// ---------------------------------------------------------------- running it

/** What the built-in epstopdf asks of TeXforge's Ghostscript (core's graphics worker). */
export interface EpsConverter {
  /**
   * Convert `ps` (prepared by `prepareEps`) with `options`, synchronously, within Ghostscript's time
   * limit. `input` and `output` are the engine paths (`/p/fig.eps`, `/p/fig-eps-converted-to.pdf`),
   * for the caller's records; `view` is what the engine sees now, which Ghostscript reads the
   * project through (-dSAFER: reading only).
   */
  convert(job: { input: string; output: string; ps: Uint8Array; options: GsPdfOptions }, view: ToolWorld): EpsConversion;
}

export interface EpsConversion {
  /** Ghostscript's code (0: a normal end), or -1 when it did not finish. */
  code: number;
  pdf: Uint8Array | null;
  /** What Ghostscript printed. */
  log: string;
  /** Project files (engine paths) Ghostscript read, besides the input. */
  reads: string[];
  /** Why it did not finish (the time limit, a thread that stopped). */
  error?: string;
}

/** The first of Ghostscript's PostScript errors in `log` (`undefined in foo`), with its byte position. */
function psError(log: string): { message: string; position: number | null } | null {
  const lines = log.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const m = /^Error: \/(\S+) in (.*)$/.exec(lines[i]!);
    if (!m) continue;
    let position: number | null = null;
    for (let j = i + 1; j < lines.length && !/^Error: /.test(lines[j]!); j++) {
      const p = /^Current file position is (\d+)/.exec(lines[j]!);
      if (p) {
        position = Number(p[1]);
        break;
      }
    }
    return { message: `${m[1]} in ${m[2]!.trim()}`, position };
  }
  return null;
}

function lineOf(bytes: Uint8Array, offset: number): number {
  let line = 1;
  const end = Math.min(Math.max(0, offset - 1), bytes.length);
  for (let i = 0; i < end; i++) if (bytes[i] === 10) line++;
  return line;
}

function enginePath(p: string): string {
  return normalizePath(p.startsWith('/') ? p : `/p/${p}`);
}

/**
 * Run epstopdf (`restricted`: as repstopdf) with `args` over `view`, Ghostscript being `gs`.
 * `messages` are for Problems (errors and warnings, as epstopdf prints them on its standard error).
 * Returns null when the command is one only TeX Live's unrestricted epstopdf can run (`--gscmd`,
 * a Ghostscript option outside the safe list): under `full` shell escape that runs natively.
 */
export function runEpstopdf(args: readonly string[], view: ToolWorld, gs: EpsConverter | null, restricted: boolean, name = restricted ? 'repstopdf' : 'epstopdf'): (BuiltinRun & { messages: string[] }) | null {
  const parsed = parseEpstopdf(args, true);
  const done = (status: number, messages: string[], extra: Partial<BuiltinRun> = {}) => ({ status, stdout: '', reads: [], outputs: [], messages, ...extra });
  if (!parsed.ok) {
    if ('stdout' in parsed) return done(0, [], { stdout: parsed.stdout });
    if (parsed.restricted && !restricted) return null;
    return done(parsed.status, [`${name}: ${parsed.message}`]);
  }
  const o = parsed.options;
  // (a paper's: also a name given from the opened folder; ToolWorld.also)
  const input = enginePath((view.also ? searchedPath(view, o.input) : null) ?? o.input);
  const bytes = view.read(input);
  if (!bytes) return done(2, [`${name}: !!! Error: Cannot open ${o.input}: No such file or directory`], { reads: [input] });
  const prepared = prepareEps(bytes, o.hires ? 'HiResBoundingBox' : o.exact ? 'ExactBoundingBox' : 'BoundingBox');
  const messages = prepared.warnings.filter((w) => w !== 'BoundingBox not found').map((w) => `${name}: ==> Warning: ${w}`);
  const bbWarning = prepared.corrected ? [] : [`${name}: ==> Warning: BoundingBox not found in ${o.input}`];
  if (!o.gs) {
    if (o.output === '-') return done(0, [...messages, ...bbWarning], { stdout: Buffer.from(prepared.ps).toString('latin1'), reads: [input] });
    return done(0, [...messages, ...bbWarning], { reads: [input], outputs: [[enginePath(o.output), prepared.ps]] });
  }
  if (!gs) return done(1, [`${name}: TeXforge's Ghostscript is not available here`], { reads: [input] });
  const output = enginePath(o.output);
  const r = gs.convert({ input, output, ps: prepared.ps, options: o }, view);
  const reads = [input, ...r.reads.filter((p) => p !== input)];
  if (r.code === 0 && r.pdf && r.pdf.length > 0) return done(0, [...messages, ...bbWarning], { reads, outputs: [[output, r.pdf]] });
  // As epstopdf: "Writing to gs failed", with Ghostscript's own error, placed in the EPS file.
  const e = psError(r.log);
  const where = e?.position != null ? ` (line ${lineOf(bytes, prepared.sourceOffset(e.position))})` : '';
  const why = r.error ?? (e ? `${e.message}${where}` : r.log.split(/\r?\n/).filter((l) => l.trim()).slice(-2).join(' ') || `error code ${r.code}`);
  // The output is not left half written: the document then reports it missing, as LaTeX does.
  return done(r.code === 0 ? 1 : r.code < 0 ? 1 : r.code, [...messages, `${name}: Ghostscript could not convert ${o.input}: ${why}`], { reads, outputs: [], stdout: '' });
}

