/**
 * extractbb built in (docs/10 §6): TeX Live 2025's `extractbb.lua` 1.1.0 ported, for PDF, PNG and
 * JPEG files. It writes `<name>.xbb` (`-m`: `.bb`) beside the name given, or prints it (`-O`), with
 * the bounding box as LuaTeX's image library reads it: a PDF page's box in big points by way of
 * scaled points (so `10.5` is `10.499993`, as TeX Live prints it), an image's size at its
 * resolution (PNG's pHYs, JPEG's JFIF density; 72 dpi, `-m` 100, without one), `PDFVersion: 1.5`
 * (extractbb.lua does not read it) and the page count, and `CreationDate` at the session's clock,
 * as SOURCE_DATE_EPOCH gives it on the command line. The file is found as kpathsea finds a figure
 * (`graphic/figure`: the project, then TEXINPUTS).
 *
 * Not read (as TeX Live's, which says "Invalid page number" or "Cannot open image"): EPS, JPEG 2000,
 * BMP, JBIG2; nor a JPEG's Exif resolution.
 */
import zlib from 'node:zlib';
import { normalizePath } from '../hash.ts';
import type { ToolWorld } from '../tools/wasm.ts';
import type { BuiltinRun } from './latexminted.ts';

const VERSION = 'extractbb.lua v1.1.0 (2025-02-11)';
const USAGE = `Usage: extractbb [-B pagebox] [-p page] [-q|-v] [-O] [-m|-x] FILE...
       extractbb --help|--version
Extract bounding box from PDF, PNG, JPEG, JP2, or BMP file; default output below.

Options:
  -B pagebox    Specify a PDF pagebox for bounding box
                pagebox=cropbox, mediabox, artbox, trimbox, bleedbox
  -h | --help   Show this help message and exit
  --version     Output version information and exit
  -p page       Specify a PDF page to extract bounding box
  -q            Be quiet
  -v            Be verbose
  -O            Write output to stdout
  -m            Output .bb  file used in DVIPDFM (default)
  -x            Output .xbb file used in DVIPDFMx

`;

/** LuaTeX's big points to scaled points (extractbb.lua BP_TO_SP). */
const BP_TO_SP = 65781.76;

type Box = [number, number, number, number];
type BoxName = 'MediaBox' | 'CropBox' | 'BleedBox' | 'TrimBox' | 'ArtBox';

/** LuaTeX's choice of page box (pdftoepdf.c): the one asked for, else the crop box, else the media box. */
const FALLBACK: Readonly<Record<string, BoxName[]>> = {
  mediabox: ['MediaBox'],
  cropbox: ['CropBox', 'MediaBox'],
  bleedbox: ['BleedBox', 'CropBox', 'MediaBox'],
  trimbox: ['TrimBox', 'CropBox', 'MediaBox'],
  artbox: ['ArtBox', 'CropBox', 'MediaBox'],
  auto: ['CropBox', 'MediaBox'],
};

export interface ImageBox {
  type: 'pdf' | 'png' | 'jpeg';
  /** In big points. */
  bbox: Box;
  pages: number;
}

// ---------------------------------------------------------------- PDF

/** A PDF's objects, as text (Latin-1), object streams opened; the last definition of a number wins. */
function pdfObjects(bytes: Uint8Array): { objects: Map<number, string>; root: number | null } {
  const text = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('latin1');
  const objects = new Map<number, string>();
  let root: number | null = null;
  const re = /(\d+)\s+\d+\s+obj\b/g;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    const start = m.index + m[0].length;
    const end = text.indexOf('endobj', start);
    if (end < 0) break;
    let body = text.slice(start, end);
    re.lastIndex = end;
    const s = body.search(/\bstream\r?\n/);
    const dict = s >= 0 ? body.slice(0, s) : body;
    const r = /\/Root\s+(\d+)\s+\d+\s+R/.exec(dict);
    if (r && /\/Type\s*\/XRef\b/.test(dict)) root = Number(r[1]);
    if (s >= 0 && /\/Type\s*\/ObjStm\b/.test(dict)) {
      const data = streamData(bytes, text, start + s, dict);
      if (data) {
        const inner = Buffer.from(data).toString('latin1');
        const first = Number(/\/First\s+(\d+)/.exec(dict)?.[1] ?? NaN);
        const n = Number(/\/N\s+(\d+)/.exec(dict)?.[1] ?? NaN);
        if (Number.isFinite(first) && Number.isFinite(n)) {
          const nums = inner.slice(0, first).trim().split(/\s+/).map(Number);
          for (let k = 0; k < n; k++) {
            const num = nums[2 * k]!;
            const off = first + nums[2 * k + 1]!;
            const next = k + 1 < n ? first + nums[2 * k + 3]! : inner.length;
            if (Number.isFinite(num) && Number.isFinite(off)) objects.set(num, inner.slice(off, next));
          }
        }
      }
    }
    body = dict;
    objects.set(Number(m[1]), body);
  }
  const trailers = [...text.matchAll(/trailer\s*<<([\s\S]*?)>>\s*startxref/g)];
  const t = trailers.at(-1);
  const tr = t ? /\/Root\s+(\d+)\s+\d+\s+R/.exec(t[1]!) : null;
  if (tr) root = Number(tr[1]);
  return { objects, root };
}

/** A stream's bytes, Flate-decoded if it says so; null if they cannot be had. */
function streamData(bytes: Uint8Array, text: string, at: number, dict: string): Uint8Array | null {
  const m = /^stream\r?\n/.exec(text.slice(at, at + 8));
  if (!m) return null;
  const begin = at + m[0].length;
  const len = Number(/\/Length\s+(\d+)(?!\s+\d+\s+R)/.exec(dict)?.[1] ?? NaN);
  const end = Number.isFinite(len) ? begin + len : text.indexOf('endstream', begin);
  if (end < begin) return null;
  const raw = bytes.subarray(begin, end);
  const filter = /\/Filter\s*(\[\s*)?\/(\w+)/.exec(dict)?.[2];
  if (!filter) return raw;
  if (filter !== 'FlateDecode') return null;
  try {
    return new Uint8Array(zlib.inflateSync(raw));
  } catch {
    try {
      return new Uint8Array(zlib.inflateSync(raw, { finishFlush: zlib.constants.Z_SYNC_FLUSH }));
    } catch {
      return null;
    }
  }
}

function numbers(s: string): number[] {
  return [...s.matchAll(/[-+]?(?:\d+\.?\d*|\.\d+)/g)].map((m) => Number(m[0]));
}

/** The pages of a PDF in order, each with the boxes it has or inherits. */
export function pdfPages(bytes: Uint8Array): Array<Partial<Record<BoxName, Box>>> | null {
  const { objects, root } = pdfObjects(bytes);
  let catalog = root !== null ? objects.get(root) : undefined;
  if (!catalog || !/\/Pages\b/.test(catalog)) catalog = [...objects.values()].find((o) => /\/Type\s*\/Catalog\b/.test(o));
  const top = catalog ? /\/Pages\s+(\d+)\s+\d+\s+R/.exec(catalog) : null;
  if (!top) return null;
  const boxOf = (dict: string, name: BoxName): Box | undefined => {
    const m = new RegExp(`/${name}\\s*(\\[[^\\]]*\\]|\\d+\\s+\\d+\\s+R)`).exec(dict);
    if (!m) return undefined;
    let v = m[1]!;
    if (!v.startsWith('[')) {
      const ref = objects.get(Number(/^\d+/.exec(v)![0]));
      v = ref ? (/\[[^\]]*\]/.exec(ref)?.[0] ?? '') : '';
    }
    const n = numbers(v);
    return n.length === 4 ? (n as Box) : undefined;
  };
  const names: BoxName[] = ['MediaBox', 'CropBox', 'BleedBox', 'TrimBox', 'ArtBox'];
  const pages: Array<Partial<Record<BoxName, Box>>> = [];
  const seen = new Set<number>();
  const walk = (num: number, inherited: Partial<Record<BoxName, Box>>, depth: number): void => {
    const d = objects.get(num);
    if (!d || depth > 64 || seen.has(num)) return;
    seen.add(num);
    const own: Partial<Record<BoxName, Box>> = { ...inherited };
    for (const n of names) {
      const b = boxOf(d, n);
      if (b) own[n] = b;
    }
    if (/\/Type\s*\/Pages\b/.test(d) || (/\/Kids\b/.test(d) && !/\/Type\s*\/Page\b/.test(d))) {
      const kids = /\/Kids\s*\[([^\]]*)\]/.exec(d);
      if (kids) for (const k of kids[1]!.matchAll(/(\d+)\s+\d+\s+R/g)) walk(Number(k[1]), own, depth + 1);
    } else pages.push(own);
  };
  walk(Number(top[1]), {}, 0);
  return pages.length > 0 ? pages : null;
}

/** C's lround. */
function lround(x: number): number {
  return Math.sign(x) * Math.round(Math.abs(x));
}

// ---------------------------------------------------------------- PNG and JPEG

function pngInfo(b: Uint8Array): { width: number; height: number; xres: number; yres: number } | null {
  if (b.length < 33 || b[0] !== 0x89 || b[1] !== 0x50 || b[2] !== 0x4e || b[3] !== 0x47) return null;
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let width = 0;
  let height = 0;
  let xres = 0;
  let yres = 0;
  for (let p = 8; p + 8 <= b.length; ) {
    const len = dv.getUint32(p);
    const type = String.fromCharCode(b[p + 4]!, b[p + 5]!, b[p + 6]!, b[p + 7]!);
    if (type === 'IHDR' && p + 16 <= b.length) {
      width = dv.getUint32(p + 8);
      height = dv.getUint32(p + 12);
    } else if (type === 'pHYs' && p + 17 <= b.length && b[p + 16] === 1) {
      // pixels per metre, as LuaTeX's writepng rounds them to dots per inch
      xres = Math.round(0.0254 * dv.getUint32(p + 8));
      yres = Math.round(0.0254 * dv.getUint32(p + 12));
    } else if (type === 'IDAT' || type === 'IEND') break;
    p += 12 + len;
  }
  return width > 0 && height > 0 ? { width, height, xres, yres } : null;
}

function jpegInfo(b: Uint8Array): { width: number; height: number; xres: number; yres: number } | null {
  if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) return null;
  let xres = 0;
  let yres = 0;
  for (let p = 2; p + 4 <= b.length; ) {
    if (b[p] !== 0xff) return null;
    const marker = b[p + 1]!;
    if (marker === 0xff) {
      p++;
      continue;
    }
    if (marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) {
      p += 2;
      continue;
    }
    const len = (b[p + 2]! << 8) | b[p + 3]!;
    const seg = p + 4;
    if (marker === 0xe0 && len >= 14 && b[seg] === 0x4a && b[seg + 1] === 0x46 && b[seg + 2] === 0x49 && b[seg + 3] === 0x46 && b[seg + 4] === 0) {
      const units = b[seg + 7]!;
      const xd = (b[seg + 8]! << 8) | b[seg + 9]!;
      const yd = (b[seg + 10]! << 8) | b[seg + 11]!;
      if (units === 1) [xres, yres] = [xd, yd];
      else if (units === 2) [xres, yres] = [xd * 2.54, yd * 2.54];
    }
    // Start of frame: any SOFn but DHT (c4), JPG (c8) and DAC (cc)
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      if (seg + 5 > b.length) return null;
      const height = (b[seg + 1]! << 8) | b[seg + 2]!;
      const width = (b[seg + 3]! << 8) | b[seg + 4]!;
      return width > 0 && height > 0 ? { width, height, xres, yres } : null;
    }
    if (marker === 0xd9 || marker === 0xda) return null;
    p += 2 + len;
  }
  return null;
}

/**
 * The bounding box of page `page` of an image file, as extractbb.lua gets it from LuaTeX, or why
 * not. `dpi`: the resolution for an image that has none (72; `.bb` output 100).
 */
export function imageBox(bytes: Uint8Array, page: number, box: string, dpi: number): ImageBox | { error: string } {
  if (bytes.length >= 5 && Buffer.from(bytes.subarray(0, 1024)).toString('latin1').includes('%PDF-')) {
    const pages = pdfPages(bytes);
    if (!pages) return { error: 'Cannot open image:' };
    if (page > pages.length || page < 1) return { error: `Invalid page number: ${page}` };
    const p = pages[page - 1]!;
    const name = (FALLBACK[box] ?? FALLBACK.auto!).find((n) => p[n]);
    const b = name ? p[name]! : undefined;
    if (!b) return { error: `Cannot get bounding box: ${page}` };
    // LuaTeX keeps the lower left corner and the size in scaled points, each rounded
    const llx = lround(b[0] * BP_TO_SP);
    const lly = lround(b[1] * BP_TO_SP);
    const urx = llx + lround((b[2] - b[0]) * BP_TO_SP);
    const ury = lly + lround((b[3] - b[1]) * BP_TO_SP);
    return { type: 'pdf', bbox: [llx / BP_TO_SP, lly / BP_TO_SP, urx / BP_TO_SP, ury / BP_TO_SP], pages: pages.length };
  }
  const img = pngInfo(bytes) ?? jpegInfo(bytes);
  if (!img) return { error: 'Invalid page number: 1' };
  if (page > 1) return { error: `Invalid page number: ${page}` };
  const xres = img.xres || dpi;
  const yres = img.yres || dpi;
  return { type: bytes[0] === 0x89 ? 'png' : 'jpeg', bbox: [0, 0, (img.width / xres) * 72, (img.height / yres) * 72], pages: 1 };
}

// ---------------------------------------------------------------- the program

/** `%a %b %d %H:%M:%S %Y` in local time, as os.date gives it. */
function ctime(seconds: number): string {
  const d = new Date(seconds * 1000);
  const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const two = (n: number) => String(n).padStart(2, '0');
  return `${days[d.getDay()]} ${months[d.getMonth()]} ${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())} ${d.getFullYear()}`;
}

function enginePath(p: string): string {
  return normalizePath(p.startsWith('/') ? p : `/p/${p}`);
}

/**
 * Run extractbb with `args` over `view`. `find` is kpathsea's lookup of a figure (the found
 * engine path, and the paths the answer depends on); `now` the clock, in seconds, for CreationDate.
 */
export function runExtractbb(
  args: readonly string[],
  view: ToolWorld,
  find: (name: string) => { path: string | null; probes: string[] },
  now: () => number,
): BuiltinRun & { messages: string[] } {
  const fail = (message: string, reads: string[] = []) => ({ status: 1, stdout: '', reads, outputs: [], messages: [`extractbb: ! extractbb ERROR: ${message}`] });
  const queue = [...args];
  let box = 'auto';
  let page: number | null = 1;
  let toStdout = false;
  let format: 'xbb' | 'bb' = 'xbb';
  let input: string | null = null;
  const take = (): string | undefined => queue.shift();
  while (queue.length > 0) {
    const arg = take()!;
    const cmd = /^-(.*)$/s.exec(arg)?.[1];
    if (cmd === undefined) {
      input = arg;
      continue;
    }
    if (cmd.length >= 2 && !cmd.startsWith('-')) {
      queue.unshift(...[...cmd].map((c) => `-${c}`));
      continue;
    }
    switch (cmd) {
      case 'B':
        box = take() ?? '';
        break;
      case 'h':
      case '-help':
        return { status: 0, stdout: USAGE, reads: [], outputs: [], messages: [] };
      case 'V':
      case '-version':
        return { status: 0, stdout: `${VERSION}\n`, reads: [], outputs: [], messages: [] };
      case 'p': {
        const v = take();
        page = v !== undefined && /^\s*[-+]?(\d+\.?\d*|\.\d+|0x[0-9a-f]+)\s*$/i.test(v) ? Number(v) : null;
        break;
      }
      case 'q':
      case 'v':
        break;
      case 'O':
        toStdout = true;
        break;
      case 'm':
        format = 'bb';
        break;
      case 'x':
        format = 'xbb';
        break;
      case 'i':
      case '-input-name':
        input = take() ?? null;
        break;
      default:
        return fail(`Invalid argument: ${arg}`);
    }
  }
  if (page === null) return fail('Invalid page number: (not a number)');
  if (!input) return fail('No input file specified.');
  if (!FALLBACK[box]) return fail(`Invalid PDF box type: ${box}`);
  const dpi = format === 'xbb' ? 72 : 100;
  let output: string | null = null;
  if (!toStdout) {
    const base = /^(.+)\.([^.]*)$/s.exec(input)?.[1] ?? input;
    output = `${base}.${format}`;
    if (/[\u0000-\u001f%\t\r\n><*|]/.test(base)) return fail(`Output file has an invalid name: ${output}`);
  }
  const found = find(input);
  const reads = [...found.probes];
  if (!found.path) return fail(`Cannot find input file: ${input}`, reads);
  const p = enginePath(found.path);
  if (!reads.includes(p)) reads.push(p);
  const bytes = view.read(p);
  if (!bytes) return fail(`Cannot find input file: ${input}`, reads);
  const r = imageBox(bytes, page, box, dpi);
  if ('error' in r) return fail(r.error, reads);
  const [x0, y0, x1, y1] = r.bbox;
  const round = (x: number) => Math.floor(x + 0.5);
  const lines = [`Title: ${input}`, `Creator: ${VERSION}`, `BoundingBox: ${round(x0)} ${round(y0)} ${round(x1)} ${round(y1)}`];
  if (format === 'xbb') {
    lines.push(`HiResBoundingBox: ${x0.toFixed(6)} ${y0.toFixed(6)} ${x1.toFixed(6)} ${y1.toFixed(6)}`);
    if (r.type === 'pdf') lines.push('PDFVersion: 1.5', `Pages: ${r.pages}`);
  }
  lines.push(`CreationDate: ${ctime(now())}`);
  const text = `%%${lines.join('\n%%')}\n\n`;
  if (output === null) return { status: 0, stdout: text, reads, outputs: [], messages: [] };
  return { status: 0, stdout: '', reads, outputs: [[enginePath(output), new TextEncoder().encode(text)]], messages: [] };
}
