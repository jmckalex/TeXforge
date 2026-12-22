/**
 * PostScript drawn for the preview (graphics/session.ts): Ghostscript's arguments, its errors read
 * back to a line of the file, and the pages of the PDF it wrote.
 *
 * Ghostscript (mp-tikz-wasm's 10.08 with pdfwrite, dvips/ghostscript.ts) runs with -dSAFER: the
 * file may read, and only read, the project's folder and TeX Live's (`PdfReads`), and write
 * nothing but the output, in the module's own memory; `%pipe%` and every other device that runs
 * programs or reaches files is refused. An EPS file is cropped to its bounding box (-dEPSCrop).
 */

/** Ghostscript's arguments (after argv[0]) for the preview: ps2pdf's, reproducible, quiet. */
export function psPreviewArgs(input: string, output: string, eps: boolean): string[] {
  return [
    '-q', '-dSAFER', '-dNOPAUSE', '-dBATCH', '-sDEVICE=pdfwrite',
    '-dCompatibilityLevel=1.4', '-dWriteXRefStm=false', '-dWriteObjStms=false',
    '-dOmitInfoDate=true', '-dOmitID=true', '-dOmitXMP=true', '-dUseFastColor',
    '-sstdout=%stderr', `-sOutputFile=${output}`,
    ...(eps ? ['-dEPSCrop'] : []),
    input,
  ];
}

export interface PsError {
  /** `undefined in foo`, `typecheck in --add--`. */
  message: string;
  /** The byte offset Ghostscript gave (`Current file position is N`), if any. */
  position: number | null;
  /** The operand stack as Ghostscript printed it. */
  operands: string;
}

/** Ghostscript's PostScript errors in what it printed. */
export function parsePsErrors(log: string): PsError[] {
  const out: PsError[] = [];
  const lines = log.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const m = /^Error: \/(\S+) in (.*)$/.exec(lines[i]!);
    if (!m) continue;
    let position: number | null = null;
    let operands = '';
    for (let j = i + 1; j < lines.length && !/^Error: /.test(lines[j]!); j++) {
      const p = /^Current file position is (\d+)/.exec(lines[j]!);
      if (p) {
        position = Number(p[1]);
        break;
      }
      if (lines[j] === 'Operand stack:') operands = (lines[j + 1] ?? '').trim();
    }
    out.push({ message: `${m[1]} in ${m[2]!.trim()}`, position, operands });
  }
  return out;
}

/** What else Ghostscript said that is worth showing (warnings), its own errors' trailers left out. */
export function psWarnings(log: string): string[] {
  const out: string[] = [];
  for (const raw of log.split(/\r?\n/)) {
    const line = raw.trim();
    if (/^(?:\*\*\*\*|GPL Ghostscript|   \*\*\*\*)/.test(raw) && !/Unrecoverable error/.test(line)) {
      const w = line.replace(/^\*+\s*/, '');
      if (w && !out.includes(w)) out.push(w);
    }
  }
  return out;
}

/**
 * The line (from 1) holding byte `position` of `bytes`. Ghostscript reports where it had read to:
 * just past the token that failed, so a position at a line's start is counted on the line before.
 */
export function lineAt(bytes: Uint8Array, position: number): number {
  const end = Math.min(Math.max(0, position - 1), bytes.length);
  let line = 1;
  for (let i = 0; i < end; i++) if (bytes[i] === 10) line++;
  return line;
}

/**
 * The media boxes of a PDF's pages, in order, as pdfwrite writes them (no object streams, every
 * page with its own /MediaBox). A page whose box cannot be read gets its document's first, or US
 * Letter.
 */
export function pdfPageBoxes(pdf: Uint8Array): Array<[number, number, number, number]> {
  const text = new TextDecoder('latin1').decode(pdf);
  const objects = new Map<number, string>();
  const objRe = /(\d+)\s+0\s+obj\b([\s\S]*?)endobj/g;
  for (let m = objRe.exec(text); m; m = objRe.exec(text)) {
    const body = m[2]!;
    // a stream's bytes may hold anything: only the dictionary before it counts
    const s = body.indexOf('stream');
    objects.set(Number(m[1]), s >= 0 ? body.slice(0, s) : body);
  }
  const box = (dict: string): [number, number, number, number] | null => {
    const b = /\/MediaBox\s*\[\s*([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)\s*\]/.exec(dict);
    return b ? [Number(b[1]), Number(b[2]), Number(b[3]), Number(b[4])] : null;
  };
  const pages: number[] = [];
  const walk = (num: number, depth: number): void => {
    const d = objects.get(num);
    if (!d || depth > 32) return;
    if (/\/Type\s*\/Pages\b/.test(d)) {
      const kids = /\/Kids\s*\[([^\]]*)\]/.exec(d);
      if (!kids) return;
      for (const k of kids[1]!.matchAll(/(\d+)\s+0\s+R/g)) walk(Number(k[1]), depth + 1);
    } else if (/\/Type\s*\/Page\b/.test(d)) pages.push(num);
  };
  const root = /\/Root\s+(\d+)\s+0\s+R/.exec(text);
  const catalog = root ? objects.get(Number(root[1])) : undefined;
  const top = catalog ? /\/Pages\s+(\d+)\s+0\s+R/.exec(catalog) : null;
  if (top) walk(Number(top[1]), 0);
  const letter: [number, number, number, number] = [0, 0, 612, 792];
  const boxes = pages.map((n) => box(objects.get(n)!));
  const first = boxes.find((b) => b !== null) ?? letter;
  return boxes.map((b) => b ?? first);
}
