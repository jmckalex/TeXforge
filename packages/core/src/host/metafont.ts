/**
 * Fonts that exist only as Metafont sources (`bbm10`, `eiadcr10`, the LH Cyrillic fonts, some CM
 * extras): native TeX Live makes their bitmaps (PK) with `mktexpk`, and for some their metrics
 * (TFM) with `mktextfm`, when a document first needs them, into its font cache. TeXforge finds what
 * a native run has made (texdist font-caches.ts), and makes what is missing itself with Metafont
 * and GFtoPK in WebAssembly (font-maker.ts), into its own cache, as those scripts would: the
 * arithmetic, the source mktexmf writes and the layout are below. Without Metafont, one diagnostic
 * names the font in place of the engine's own message.
 *
 * Whether a font has a Metafont source is decided as TeX Live's `mktexmf` decides it: `<name>.mf`,
 * else the source it would generate a driver from (`<root>.mf`, Sauter's `b-<root>.mf`, the LH
 * fonts' `<xx>codes.mf`, `cscode.mf`), looked up by name in the trees' ls-R (`TexTree.metafontSource`).
 */

/** A font a run could not find: its bitmap at a resolution (`pk`) or its metrics (`tfm`). */
export interface MissingFont {
  name: string;
  what: 'pk' | 'tfm';
  /** The resolution asked for (PK only), when the message says it: kpathsea's KPATHSEA_DPI. */
  dpi?: number;
  /** The program's base resolution and mode, MAKETEX_BASE_DPI and MAKETEX_MODE (`pkRequestOf`), when known. */
  bdpi?: number;
  mode?: string;
}

/** A request to make a font, as a key: metrics by name; a bitmap by name, resolution and what the program set. */
export function fontKey(f: MissingFont): string {
  return f.what === 'tfm' ? `${f.name}.tfm` : `${f.name}.${f.dpi ?? f.bdpi ?? 600}pk ${f.bdpi ?? ''} ${f.mode ?? ''}`;
}

/**
 * The font an engine's or dvips's message says it could not find, or null:
 * - pdfTeX: `Font bbm10 at 600 not found`
 * - LuaTeX: `font bbm10 at 600 not found (type 3)`
 * - TeX (any engine): `Font T2A/cmr/m/n/14.4=larm1440 at 14.4pt not loadable: Metric (TFM) file not found.`
 *   (XeTeX: `… file or installed font not found`; LuaTeX: `… metric data not found or bad`)
 * - dvips: `Font bbm10 at 600 not found; using cmr10`, `PK font bbm10 at 600 dpi not found`
 */
export function missingFontOf(message: string): MissingFont | null {
  const t = message.trim();
  let m = /^(?:PK )?[Ff]ont (\S+?)(?:\.\d+pk)? at (\d+)(?: dpi)? not found\b/.exec(t);
  if (m) return { name: m[1]!, what: 'pk', dpi: Number(m[2]) };
  // pdfTeX's words; XeTeX's ("… file or installed font not found"); LuaTeX's.
  m = /^Font \\?(?:\S*=)?(\S+?)(?: at [\d.]+pt| scaled \d+)? not loadable: (?:Metric \(TFM\) file(?: or installed font)? not found|metric data not found or bad)/.exec(t);
  if (m) return { name: m[1]!, what: 'tfm' };
  return null;
}

/** The source `mktexmf` would make the font from, by name (`has`: whether a file of that name is in the trees), or null. */
export function metafontSourceOf(name: string, has: (file: string) => boolean): string | null {
  if (!/^[A-Za-z][A-Za-z0-9_-]*$/.test(name)) return null;
  if (has(`${name}.mf`)) return `${name}.mf`;
  const root = name.replace(/\d+$/, '');
  if (root === name || root === '' || /^csso12[0-5][0-9]$/.test(name)) return null;
  const candidates = [`b-${root}.mf`];
  if (/^(cs|lcsss|icscsc|icstt|ilcsss)/.test(root)) candidates.push('cscode.mf');
  else if (/^(wn[bcdfirstuv]|rx[bcdfiorstuvx][bcfhilmostx]|l[abcdhl][bcdfiorstuvx])/.test(root)) candidates.push(`${name.slice(0, 2)}codes.mf`);
  else candidates.push(`${root}.mf`);
  return candidates.find((f) => has(f)) ?? null;
}

/** The words a missing-font diagnostic matches: what `isMetafontDiagnostic` looks for. */
const ONLY_SOURCE = 'exists only as Metafont source';

/**
 * The diagnostic for a font TeXforge could not find that native TeX Live would make from its
 * Metafont source `source`, when this build has no Metafont to make it with (font-maker.ts).
 * `command`: what to run in Terminal to have TeX Live make it.
 */
export function metafontMessage(f: MissingFont, source: string, command: string): { message: string; help: string } {
  const what = f.what === 'pk' ? 'bitmaps' : 'metrics (TFM file)';
  const made = f.what === 'pk' ? 'its bitmaps (PK files)' : 'its metrics (a TFM file)';
  const maker = f.what === 'pk' ? 'mktexpk' : 'mktextfm';
  return {
    message: `Font ${f.name} ${ONLY_SOURCE}: this build of TeXforge cannot make its ${what}`,
    help:
      `TeX Live has the font ${f.name} only as Metafont source (${source}). Native TeX Live makes ${made} from it, with ${maker}, ` +
      `the first time a document needs them, and keeps them in its font cache. TeXforge makes them with its own Metafont, but this build has none. ` +
      `Typeset the document once with TeX Live itself, for example with ${command} in Terminal in the project's folder: ` +
      `that makes them, and TeXforge finds them there at its next run.`,
  };
}

/**
 * The diagnostic for a font Metafont was asked to make and did not (font-maker.ts): `why` is what
 * went wrong (Metafont's first error, as a rule), `log` the end of its transcript.
 */
export function metafontFailure(f: MissingFont, source: string, why: string, log: string, command: string): { message: string; help: string } {
  const what = f.what === 'pk' ? 'bitmaps' : 'metrics (TFM file)';
  return {
    message: `Font ${f.name} ${ONLY_SOURCE}, and Metafont could not make its ${what}: ${why}`,
    help:
      `TeX Live has the font ${f.name} only as Metafont source (${source}). TeXforge runs Metafont to make its ${what}, as TeX Live's ` +
      `${f.what === 'pk' ? 'mktexpk' : 'mktextfm'} would, and Metafont failed. Typesetting the document once with TeX Live itself ` +
      `(${command}, in Terminal in the project's folder) shows whether TeX Live's own Metafont can make it; TeXforge finds what it makes at its next run.` +
      (log ? `\n\nThe end of Metafont's transcript:\n${log}` : ''),
  };
}

/** Whether a diagnostic's message is one of `metafontMessage`'s. */
export function isMetafontDiagnostic(message: string): boolean {
  return message.includes(ONLY_SOURCE);
}

/** What to run in Terminal to typeset with TeX Live, by format (FormatKind) and main file. */
export function nativeCommand(format: string, main: string): string {
  const file = main.includes(' ') ? `"${main}"` : main;
  switch (format) {
    case 'plain':
      return `pdftex ${file}`;
    case 'lualatex':
      return `lualatex ${file}`;
    case 'luatex':
      return `luatex ${file}`;
    case 'xelatex':
      return `xelatex ${file}`;
    case 'xetex':
      return `xetex ${file}`;
    case 'dvilatex':
      return `latex ${file}, then dvips on its DVI file`;
    default:
      return `pdflatex ${file}`;
  }
}

/**
 * XeTeX: the font xdvipdfmx gave up on, from what the run looked for. xdvipdfmx names no font
 * when it stops ("Cannot proceed without .vf or "physical" font"), but kpathsea looked for the
 * font's bitmap in the project folder first (`.` begins PKFONTS): the last `<name>.<dpi>pk` asked
 * for there.
 */
export function lastBitmapAsked(paths: Iterable<string>): MissingFont | null {
  let last: MissingFont | null = null;
  for (const p of paths) {
    const m = /\/([^/]+)\.(\d+)pk$/.exec(p);
    if (m) last = { name: m[1]!, what: 'pk', dpi: Number(m[2]) };
  }
  return last;
}

// ------------------------------------------------------------------ making them (font-maker.ts)

/** kpathsea's magstep(n, bdpi) (magstep.c): the resolution of magstep n/2 at bdpi, rounded. */
export function kpseMagstep(n: number, bdpi: number): number {
  const neg = n < 0;
  let k = Math.abs(n);
  let t = 1.0;
  if (k & 1) {
    k &= ~1;
    t = 1.095445115;
  }
  for (; k > 8; k -= 8) t *= 2.0736;
  for (; k > 0; k -= 2) t *= 1.2;
  return Math.trunc(0.5 + (neg ? bdpi / t : bdpi * t));
}

/** kpathsea_magstep_fix (magstep.c): a resolution within 1 of a magstep of `bdpi` (half steps too) becomes that magstep's. */
export function magstepFix(dpi: number, bdpi: number): number {
  const sign = dpi < bdpi ? -1 : 1;
  let real = 0;
  for (let m = 0; !real && m < 40; m++) {
    const mdpi = kpseMagstep(m * sign, bdpi);
    if (Math.abs(mdpi - dpi) <= 1) real = mdpi;
    else if ((mdpi - dpi) * sign > 0) real = dpi;
  }
  return real || dpi;
}

/**
 * MAKETEX_MAG as kpathsea hands it to mktexpk (tex-make.c): the quotient of the resolution, fixed
 * to a magstep, by the base resolution (`1+57/600` for 657 dpi at 600), as TeX Live 2025's
 * kpathsea gives it for every resolution.
 */
export function maketexMag(dpi: number, bdpi: number): string {
  const d = magstepFix(dpi, bdpi);
  const q = Math.floor(d / bdpi);
  const r = d % bdpi;
  if (bdpi <= 4000) return `${q}+${r}/${bdpi}`;
  const f = Math.floor(bdpi / 4000);
  const rest = bdpi % 4000;
  if (f > 1) return rest > 0 ? `${q}+${r}/(${f}*${(bdpi - rest) / f}+${rest})` : `${q}+${r}/(${f}*${bdpi / f})`;
  return `${q}+${r}/(4000+${rest})`;
}

/** mktexpk's mode for a base resolution, when none is given or the one given does not match it. */
export function guessMode(bdpi: number): string | null {
  const modes: Record<number, string> = { 85: 'sun', 100: 'nextscrn', 180: 'toshiba', 300: 'cx', 360: 'epstylus', 400: 'nexthi', 600: 'ljfour', 720: 'epscszz', 1200: 'ultre', 1270: 'linoone', 8000: 'dpdfezzz' };
  return modes[bdpi] ?? null;
}

/** mktexmf's design size for a font name's point size (`10`, `11` for 10.95, `1440` for 14.40). */
function realSize(pointsize: string): string {
  const steps: Record<string, string> = { '11': '10.95', '14': '14.4', '17': '17.28', '20': '20.74', '25': '24.88', '30': '29.86', '36': '35.83' };
  if (steps[pointsize]) return steps[pointsize]!;
  if (/^\d{4,5}$/.test(pointsize)) return `${pointsize.slice(0, -2)}.${pointsize.slice(-2)}`;
  return pointsize;
}

/**
 * The driver file `<name>.mf` mktexmf writes for a font that has none of its own, from the source
 * `metafontSourceOf` found (`source`), or null when the font has its own (`source` is `<name>.mf`).
 */
export function mfDriver(name: string, source: string): string | null {
  if (source === `${name}.mf`) return null;
  let root = name.replace(/\d+$/, '');
  const size = realSize(name.slice(root.length));
  if (source === `b-${root}.mf`) root = `b-${root}`;
  if (/^(ec|tc)/.test(name)) return `if unknown exbase: input exbase fi;\ngensize:=${size};\ngenerate ${root};\n`;
  if (/^dc/.test(name)) return `if unknown dxbase: input dxbase fi;\ngensize:=${size};\ngenerate ${root};\n`;
  if (/^(cs|lcsss|icscsc|icstt|ilcsss)/.test(name)) return 'input cscode\nuse_driver;\n';
  if (/^(wn[bcdfirstuv]|rx[bcdfiorstuvx][bcfhilmostx]|l[abcdhl][bcdfiorstuvx])/.test(name)) return 'input fikparm;\n';
  if (/^g[lmorst][bijmtwx][cilnoru]/.test(name)) return '% generated by mktexmf\ninput cbgreek;\n';
  return `design_size := ${size};\ninput ${root};\n`;
}

/**
 * mktexnam's supplier and typeface directories (`public/bbm`) for a font, from the tree path of
 * the file it judges the font by (`fonts/tfm/public/bbm/bbm10.tfm`, or the Metafont source): the
 * directories between `fonts/tfm/` or `fonts/source/` and the file. Anything else is TeX Live's
 * `unknown/unknown`.
 */
export function fontNamePart(treePath: string | null): string {
  const m = treePath ? /^fonts\/(?:tfm|source)\/(?:(.*)\/)?[^/]+$/.exec(treePath) : null;
  if (!m) return 'unknown/unknown';
  return m[1] ?? '';
}

/**
 * Where TeX Live puts a font made from Metafont (`varfonts`), relative to the font cache's root:
 * `pk/<mode>/<supplier>/<typeface>/<name>.<dpi>pk` and `tfm/<supplier>/<typeface>/<name>.tfm`.
 */
export function fontCachePath(what: 'pk' | 'tfm', name: string, namePart: string, mode = '', dpi = 0): string {
  const dir = what === 'pk' ? ['pk', mode, namePart] : ['tfm', namePart];
  return [...dir.filter(Boolean), what === 'pk' ? `${name}.${dpi}pk` : `${name}.tfm`].join('/');
}

/**
 * The program's base resolution and mode (MAKETEX_BASE_DPI, MAKETEX_MODE), from the paths its
 * kpathsea looked at: TeXforge's PKFONTS ends in a name made of them under its own cache
 * (`<request>-600-ljfour`; texdist font-caches.ts `FONT_REQUEST_DIR`), which never exists, so a
 * search for a bitmap looks at it and the journal has it. `/` (`<request>-600-/`) or nothing for
 * the mode is kpathsea's "none given". The last such path is the one that counts.
 */
export function pkRequestOf(paths: Iterable<string>, request: string): { bdpi?: number; mode?: string } {
  let out: { bdpi?: number; mode?: string } = {};
  const at = request.replace(/\/+$/, '') + '-';
  for (const p of paths) {
    if (!p.startsWith(at)) continue;
    const m = /^(\d*)-([A-Za-z0-9_]*)\/*$/.exec(p.slice(at.length));
    if (!m) continue;
    out = {};
    if (m[1]) out.bdpi = Number(m[1]);
    if (m[2]) out.mode = m[2];
  }
  return out;
}
