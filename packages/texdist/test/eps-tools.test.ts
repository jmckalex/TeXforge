/**
 * epstopdf/repstopdf and extractbb built in (docs/10 §6; shell/epstopdf.ts, shell/extractbb.ts):
 * the options and refusals of TeX Live's restricted mode, the PostScript handed to Ghostscript
 * (byte for byte what TeX Live's `repstopdf --nogs` writes, for the made-up files below), the
 * bounding boxes extractbb.lua prints, and the runner's use of them: no grant, no TeX Live, a tool
 * entry, replay. Ghostscript itself is a stand-in here (core's eps.test.ts runs the real one).
 */
import zlib from 'node:zlib';
import { beforeAll, describe, expect, it } from 'vitest';
import { vfs } from '@texforge/core';
import { epstopdfGsArgs, parseEpstopdf, prepareEps, runEpstopdf, safeGsOption } from '../src/shell/epstopdf.ts';
import type { EpsConverter, EpstopdfOptions } from '../src/shell/epstopdf.ts';
import { imageBox, runExtractbb } from '../src/shell/extractbb.ts';
import { decide, runnerFor } from '../src/shell/policy.ts';
import type { ShellEscapePolicy } from '../src/shell/policy.ts';
import { ShellEscapeRunner } from '../src/shell/runner.ts';
import { nativeProgramsGrant } from '../src/tools/native.ts';
import type { ToolWorld } from '../src/tools/wasm.ts';
import { openTrees } from '../src/trees.ts';
import type { TreeSet } from '../src/trees.ts';

const enc = new TextEncoder();
const dec = new TextDecoder('latin1');
const latin1 = (b: Uint8Array) => Buffer.from(b).toString('latin1');
const bytes = (s: string) => new Uint8Array(Buffer.from(s, 'latin1'));

const EPS = '%!PS-Adobe-3.0 EPSF-3.0\n%%Creator: test\n\n%%BoundingBox: 10 20 110 70\n%%HiResBoundingBox: 10.5 20.25 109.75 69.5\n%%EndComments\nnewpath 10 20 moveto 110 70 lineto stroke\nshowpage\n';

function options(args: string[], restricted = true): EpstopdfOptions {
  const p = parseEpstopdf(args, restricted);
  if (!p.ok) throw new Error(JSON.stringify(p));
  return p.options;
}

function refusal(args: string[], restricted = true): { status: number; message: string; restricted?: boolean } {
  const p = parseEpstopdf(args, restricted);
  if (p.ok || !('message' in p)) throw new Error(`accepted: ${args.join(' ')}`);
  return p;
}

describe('epstopdf: the command line, as epstopdf.pl reads it', () => {
  it('defaults, the output name, a second argument', () => {
    expect(options(['fig.eps'])).toEqual({
      input: 'fig.eps', output: 'fig.pdf', hires: false, exact: false, gs: true, quiet: true, compress: true, embed: true, gray: false,
      pdfsettings: 'prepress', res: '', autorotate: 'None', gsopt: [],
    });
    expect(options(['figs/a.b.eps']).output).toBe('figs/a.b.pdf');
    expect(options(['--outfile=fig-eps-converted-to.pdf', 'fig.eps']).output).toBe('fig-eps-converted-to.pdf');
    expect(options(['-o', 'x.pdf', 'fig.eps']).output).toBe('x.pdf');
    expect(options(['fig.eps', 'out.pdf']).output).toBe('out.pdf');
    expect(options(['--nogs', 'fig.eps']).output).toBe('-');
  });

  it('Getopt::Long: either dash, unique abbreviations, negations, case', () => {
    expect(options(['-hires', 'f.eps']).hires).toBe(true);
    expect(options(['--hi', 'f.eps']).hires).toBe(true);
    expect(options(['--HIRES', 'f.eps']).hires).toBe(true);
    expect(options(['--nocompress', '--no-embed', 'f.eps'])).toMatchObject({ compress: false, embed: false, pdfsettings: '' });
    expect(options(['--out', 'o.pdf', 'f.eps']).output).toBe('o.pdf');
    expect(options(['--debug', 'f.eps']).quiet).toBe(false);
    expect(refusal(['--g', 'f.eps']).message).toMatch(/^Option g is ambiguous \(gray, gs, gscmd, gsopt, gsopts\)/);
    expect(refusal(['--bogus', 'f.eps']).message).toMatch(/^Unknown option: bogus/);
    expect(refusal(['--hires=1', 'f.eps']).message).toMatch(/does not take an argument/);
    expect(refusal(['--outfile']).message).toMatch(/requires an argument/);
  });

  it('wrong arguments, as epstopdf says them', () => {
    expect(refusal([]).message).toMatch(/Input filename missing/);
    expect(refusal(['a.eps', 'b.pdf', 'c.pdf']).message).toMatch(/Too many arguments/);
    expect(refusal(['a.eps', 'b.ps']).message).toMatch(/requires .pdf extension/);
    expect(refusal(['-o', 'x.pdf', 'a.eps', 'b.pdf']).message).toMatch(/Multiple output specifications/);
    expect(refusal(['--hires', '--exact', 'a.eps']).message).toMatch(/cannot be used together/);
    expect(refusal(['--filter']).message).toMatch(/standard input/);
  });

  it('restricted mode refuses what TeX Live\'s refuses, and only that', () => {
    for (const bad of [['--gscmd=sh', 'f.eps'], ['--gsc=sh', 'f.eps'], ['--nosafer', 'f.eps'], ['--no-safer', 'f.eps'], ['--device=png16m', 'f.eps'], ['--outfile=%pipe%lpr', 'f.eps'], ['--outfile=|lpr', 'f.eps'], ['--gsopt=-dNOSAFER', 'f.eps'], ['--gsopt=-sOutputFile=x', 'f.eps'], ['--gsopts=-dCompatibilityLevel=1.4 -dDELAYSAFER', 'f.eps'], ['--pdfsettings=evil', 'f.eps'], ['--res=1;2', 'f.eps'], ['--autorotate=Some', 'f.eps']]) {
      const r = refusal(bad);
      expect(r.message, bad.join(' ')).toMatch(/forbidden in restricted mode|Invalid/);
      expect(r.restricted, bad.join(' ')).toBe(true);
    }
    expect(options(['--gsopt=-dCompatibilityLevel=1.4', '--gsopts=-dEmbedAllFonts=false -dNOSUBSTDEVICECOLORS', 'f.eps']).gsopt).toEqual(['-dCompatibilityLevel=1.4', '-dEmbedAllFonts=false', '-dNOSUBSTDEVICECOLORS']);
    expect(options(['--pdfsettings=/ebook', '--res=300x600', '--autorotate=All', '--gray', 'f.eps'])).toMatchObject({ pdfsettings: 'ebook', res: '300x600', autorotate: 'All', gray: true });
    expect(safeGsOption('-dColorImageResolution=300')).toBe(true);
    expect(safeGsOption('-dColorImageResolution=3x')).toBe(false);
    expect(safeGsOption('-dSAFER')).toBe(false);
    expect(safeGsOption('-dconstructor=true')).toBe(false);
  });

  it('help and version print and succeed', () => {
    expect(parseEpstopdf(['--help'], true)).toMatchObject({ ok: false, status: 0, stdout: expect.stringMatching(/Usage: epstopdf/) });
    expect(parseEpstopdf(['--version'], true)).toMatchObject({ ok: false, status: 0, stdout: expect.stringMatching(/2\.36/) });
  });

  it('Ghostscript\'s arguments: epstopdf\'s, -dSAFER always, reproducible, nothing unsafe whoever asks', () => {
    expect(epstopdfGsArgs(options(['f.eps']), '/gsjob/in.ps', '/gsjob/out.pdf')).toEqual([
      '-q', '-dSAFER', '-dNOPAUSE', '-dBATCH', '-dCompatibilityLevel=1.5', '-sDEVICE=pdfwrite', '-sOutputFile=/gsjob/out.pdf',
      '-dPDFSETTINGS=/prepress', '-dMaxSubsetPct=100', '-dSubsetFonts=true', '-dEmbedAllFonts=true', '-dAutoRotatePages=/None',
      '-dOmitInfoDate=true', '-dOmitID=true', '-dOmitXMP=true', '-sstdout=%stderr', '/gsjob/in.ps', '-c', 'quit',
    ]);
    const forged = { ...options(['f.eps']), gsopt: ['-dNOSAFER', '-sOutputFile=%pipe%x', '-dEmbedAllFonts=false'], res: '1 -dNOSAFER', pdfsettings: 'x -dNOSAFER' };
    const a = epstopdfGsArgs(forged, 'in.ps', 'out.pdf');
    expect(a).not.toContain('-dNOSAFER');
    expect(a.filter((x) => x.startsWith('-sOutputFile'))).toEqual(['-sOutputFile=out.pdf']);
    expect(a).toContain('-dEmbedAllFonts=false');
  });
});

describe('epstopdf: the PostScript handed to Ghostscript', () => {
  // Each expected text is what TeX Live 2025's `repstopdf --nogs` writes for the same input.
  it('crops to %%BoundingBox, or %%HiResBoundingBox with --hires', () => {
    expect(latin1(prepareEps(bytes(EPS)).ps)).toBe(
      '%!PS-Adobe-3.0 EPSF-3.0\n%%Creator: test\n%%BoundingBox: 0 0 100 50\n<< /PageSize [100 50] >> setpagedevice\ngsave -10 -20 translate\n%%HiResBoundingBox: 10.5 20.25 109.75 69.5\n%%EndComments\nnewpath 10 20 moveto 110 70 lineto stroke\nshowpage\n\ngrestore\n',
    );
    expect(latin1(prepareEps(bytes(EPS), 'HiResBoundingBox').ps)).toBe(
      '%!PS-Adobe-3.0 EPSF-3.0\n%%Creator: test\n%%BoundingBox: 10 20 110 70\n%%BoundingBox: 0 0 99.25 49.25\n<< /PageSize [99.25 49.25] >> setpagedevice\ngsave -10.5 -20.25 translate\n%%EndComments\nnewpath 10 20 moveto 110 70 lineto stroke\nshowpage\n\ngrestore\n',
    );
  });

  it('(atend), CR line ends, junk or PJL before %!, no bounding box', () => {
    const atend = '%!PS-Adobe-3.0 EPSF-3.0\n%%BoundingBox: (atend)\n%%EndComments\n0 0 moveto 50 50 lineto stroke\n%%Trailer\n%%BoundingBox: -5 -5 55.5 55\n%%EOF\n';
    expect(latin1(prepareEps(bytes(atend)).ps)).toBe(
      '%!PS-Adobe-3.0 EPSF-3.0\n%%BoundingBox: 0 0 60.5 60\n<< /PageSize [60.5 60] >> setpagedevice\ngsave 5 5 translate\n%%EndComments\n0 0 moveto 50 50 lineto stroke\n%%Trailer\n%%BoundingBox: -5 -5 55.5 55\n%%EOF\n\ngrestore\n',
    );
    const cr = prepareEps(bytes(EPS.replace(/\n/g, '\r')));
    expect(latin1(cr.ps)).toBe(latin1(prepareEps(bytes(EPS)).ps).replace(/\n/g, '\r'));
    expect(latin1(prepareEps(bytes(`\u0000\u0001junk${EPS}`)).ps)).toBe(latin1(prepareEps(bytes(EPS)).ps));
    expect(latin1(prepareEps(bytes(`\u001b%-12345X@PJL JOB\n@PJL ENTER LANGUAGE = POSTSCRIPT\n${EPS}`)).ps)).toBe(latin1(prepareEps(bytes(EPS)).ps));
    const none = prepareEps(bytes('%!PS\n0 0 moveto 10 10 lineto stroke\n'));
    expect(none.corrected).toBe(false);
    expect(none.warnings).toContain('BoundingBox not found');
    expect(latin1(none.ps)).toBe('%!PS\n0 0 moveto 10 10 lineto stroke\n');
  });

  it('a DOS EPS binary file: the PostScript section only, its preview left out; a wrong checksum warned of', () => {
    const tiff = bytes(`II*\u0000${'\u00ff'.repeat(60)}`);
    const ps = bytes(EPS);
    const header = (checksum: number | null) => {
      const h = new DataView(new ArrayBuffer(30));
      [0xc6d3d0c5, 30, ps.length, 0, 0, 30 + ps.length, tiff.length].forEach((v, i) => h.setUint32(i * 4, v, true));
      let cs = 0;
      for (let i = 0; i < 28; i += 2) cs ^= h.getUint16(i, false);
      h.setUint16(28, checksum ?? cs, false);
      return new Uint8Array(h.buffer);
    };
    for (const [cs, warned] of [[0xffff, false], [null, false], [0x1234, true]] as const) {
      const file = new Uint8Array([...header(cs), ...ps, ...tiff]);
      const r = prepareEps(file);
      expect(latin1(r.ps)).toBe(latin1(prepareEps(ps).ps));
      expect(r.warnings.includes('Wrong checksum of DOS EPS binary header')).toBe(warned);
      // positions in the PostScript map back to the file (past the header)
      expect(r.sourceOffset(0)).toBe(30);
    }
  });
});

/** A stand-in Ghostscript: a PDF that names what it was given; `fail` makes it fail as Ghostscript does. */
function fakeGs(fail = false): EpsConverter & { calls: number } {
  const g = {
    calls: 0,
    convert(job: { ps: Uint8Array }, _view: ToolWorld) {
      g.calls++;
      if (fail) return { code: 1, pdf: null, log: 'Error: /undefined in foo\nOperand stack:\n\nCurrent file position is 135\n', reads: [] };
      return { code: 0, pdf: enc.encode(`%PDF-1.5\n% from ${job.ps.length} bytes\n`), log: '', reads: [] };
    },
  };
  return g;
}

function world(files: Record<string, string | Uint8Array>): ToolWorld {
  const m = new Map(Object.entries(files).map(([k, v]) => [`/p/${k}`, typeof v === 'string' ? bytes(v) : v]));
  return { read: (p) => m.get(p) ?? null, kind: (p) => (m.has(p) ? 'file' : p === '/p' ? 'dir' : null), list: () => [...m.keys()].map((k) => k.slice(3)) };
}

describe('epstopdf: running it', () => {
  it('converts the input into the named output; reads, warnings', () => {
    const gs = fakeGs();
    const r = runEpstopdf(['--outfile=fig-eps-converted-to.pdf', 'fig.eps'], world({ 'fig.eps': EPS }), gs, true)!;
    expect(r.status).toBe(0);
    expect(r.outputs.map(([p]) => p)).toEqual(['/p/fig-eps-converted-to.pdf']);
    expect(r.reads).toEqual(['/p/fig.eps']);
    expect(r.messages).toEqual([]);
    const nobb = runEpstopdf(['n.eps'], world({ 'n.eps': '%!PS\nshowpage\n' }), gs, true)!;
    expect(nobb.messages).toEqual(['repstopdf: ==> Warning: BoundingBox not found in n.eps']);
    expect(nobb.outputs.map(([p]) => p)).toEqual(['/p/n.pdf']);
  });

  it('a missing input, Ghostscript\'s error placed in the EPS file, no output left half made', () => {
    expect(runEpstopdf(['nope.eps'], world({}), fakeGs(), true)).toMatchObject({ status: 2, outputs: [], messages: [expect.stringMatching(/Cannot open nope\.eps/)] });
    const lines = '%!PS-Adobe-3.0 EPSF-3.0\n%%BoundingBox: 0 0 10 10\n%%EndComments\n1 1 moveto\nfoo\nshowpage\n';
    const r = runEpstopdf(['bad.eps'], world({ 'bad.eps': lines }), fakeGs(true), true)!;
    expect(r.status).toBe(1);
    expect(r.outputs).toEqual([]);
    // position 135 in the corrected PostScript is just past `foo`, on line 5 of the file
    expect(r.messages).toEqual([expect.stringMatching(/^repstopdf: Ghostscript could not convert bad\.eps: undefined in foo \(line 5\)$/)]);
  });

  it('--nogs writes the corrected PostScript; refusals are messages; under full, only TeX Live can run what restricted refuses', () => {
    const r = runEpstopdf(['--nogs', '-o', 'c.pdf', 'fig.eps'], world({ 'fig.eps': EPS }), null, true)!;
    expect(latin1(r.outputs[0]![1]!)).toBe(latin1(prepareEps(bytes(EPS)).ps));
    expect(runEpstopdf(['--gsopt=-dNOSAFER', 'fig.eps'], world({ 'fig.eps': EPS }), fakeGs(), true)).toMatchObject({ status: 2, outputs: [], messages: [expect.stringMatching(/forbidden in restricted mode/)] });
    expect(runEpstopdf(['--gsopt=-dNOSAFER', 'fig.eps'], world({ 'fig.eps': EPS }), fakeGs(), false)).toBeNull();
    expect(runEpstopdf(['fig.eps'], world({ 'fig.eps': EPS }), fakeGs(), false, 'epstopdf')).toMatchObject({ status: 0 });
  });
});

// ---------------------------------------------------------------- extractbb

function pdf(objs: string[]): Uint8Array {
  let out = '%PDF-1.4\n';
  const offs: number[] = [];
  objs.forEach((o, i) => {
    offs.push(out.length);
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const x = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offs.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${x}\n%%EOF\n`;
  return bytes(out);
}

const TWO = pdf([
  '<< /Type /Catalog /Pages 2 0 R >>',
  '<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 /MediaBox [0 0 595.3 841.9] >>',
  '<< /Type /Page /Parent 2 0 R /CropBox [10.5 20.25 300.3 400.7] /Contents 5 0 R >>',
  '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 100] /TrimBox [5 5 195 95] /Contents 5 0 R >>',
  '<< /Length 0 >>\nstream\n\nendstream',
]);

function png(w: number, h: number, phys?: [number, number, number]): Uint8Array {
  const chunk = (type: string, data: Uint8Array) => {
    const b = Buffer.alloc(12 + data.length);
    b.writeUInt32BE(data.length, 0);
    b.write(type, 4, 'latin1');
    Buffer.from(data).copy(b, 8);
    b.writeUInt32BE(zlib.crc32(Buffer.concat([Buffer.from(type, 'latin1'), Buffer.from(data)])) >>> 0, 8 + data.length);
    return b;
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr.set([8, 2, 0, 0, 0], 8);
  const parts = [Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr)];
  if (phys) {
    const p = Buffer.alloc(9);
    p.writeUInt32BE(phys[0], 0);
    p.writeUInt32BE(phys[1], 4);
    p[8] = phys[2];
    parts.push(chunk('pHYs', p));
  }
  parts.push(chunk('IDAT', zlib.deflateSync(Buffer.alloc((w * 3 + 1) * h))), chunk('IEND', new Uint8Array(0)));
  return new Uint8Array(Buffer.concat(parts));
}

function jpeg(w: number, h: number, units: number, xd: number, yd: number): Uint8Array {
  const seg = (m: number, d: number[]) => [0xff, m, ((d.length + 2) >> 8) & 255, (d.length + 2) & 255, ...d];
  const app0 = [...enc.encode('JFIF'), 0, 1, 2, units, xd >> 8, xd & 255, yd >> 8, yd & 255, 0, 0];
  const sof = [8, h >> 8, h & 255, w >> 8, w & 255, 3, 1, 0x11, 0, 2, 0x11, 0, 3, 0x11, 0];
  return new Uint8Array([0xff, 0xd8, ...seg(0xe0, app0), ...seg(0xc0, sof), 0xff, 0xd9]);
}

describe('extractbb: the bounding boxes extractbb.lua prints', () => {
  // Each expected line is TeX Live 2025's extractbb's, for the same made-up file.
  const hires = (b: Uint8Array, page = 1, box = 'auto', dpi = 72) => {
    const r = imageBox(b, page, box, dpi);
    if ('error' in r) return r.error;
    return `${r.bbox.map((x) => Math.floor(x + 0.5)).join(' ')} | ${r.bbox.map((x) => x.toFixed(6)).join(' ')} | ${r.pages}`;
  };

  it('PDF: the page box LuaTeX chooses, in big points by way of scaled points; the page count', () => {
    expect(hires(TWO)).toBe('10 20 300 401 | 10.499993 20.250005 300.299992 400.700012 | 2');
    expect(hires(TWO, 2)).toBe('0 0 200 100 | 0.000000 0.000000 200.000000 100.000000 | 2');
    expect(hires(TWO, 2, 'trimbox')).toBe('5 5 195 95 | 5.000003 5.000003 194.999997 94.999997 | 2');
    expect(hires(TWO, 2, 'artbox')).toBe('0 0 200 100 | 0.000000 0.000000 200.000000 100.000000 | 2');
    expect(hires(TWO, 1, 'mediabox')).toBe('0 0 595 842 | 0.000000 0.000000 595.300004 841.900004 | 2');
    expect(hires(TWO, 3)).toBe('Invalid page number: 3');
  });

  it('PDF with object streams (as pdfTeX and Ghostscript write them)', () => {
    const o3 = '<< /Type /Pages /Kids [4 0 R] /Count 1 >>';
    const o4 = '<< /Type /Page /Parent 3 0 R /MediaBox [0 0 50 60] >>';
    const head = `3 0 4 ${o3.length + 1} `;
    const data = zlib.deflateSync(Buffer.from(`${head}${o3} ${o4}`, 'latin1'));
    const doc = `%PDF-1.5\n1 0 obj\n<< /Type /Catalog /Pages 3 0 R >>\nendobj\n2 0 obj\n<< /Type /ObjStm /N 2 /First ${head.length} /Filter /FlateDecode /Length ${data.length} >>\nstream\n${data.toString('latin1')}\nendstream\nendobj\ntrailer\n<< /Root 1 0 R >>\nstartxref\n0\n%%EOF\n`;
    expect(hires(bytes(doc))).toBe('0 0 50 60 | 0.000000 0.000000 50.000000 60.000006 | 1');
  });

  it('PNG and JPEG at their resolution, else 72 dpi (100 for .bb)', () => {
    expect(hires(png(30, 20, [5906, 5906, 1]))).toBe('0 0 14 10 | 0.000000 0.000000 14.400000 9.600000 | 1');
    expect(hires(png(30, 20))).toBe('0 0 30 20 | 0.000000 0.000000 30.000000 20.000000 | 1');
    expect(hires(png(30, 20, [3, 2, 0]))).toBe('0 0 30 20 | 0.000000 0.000000 30.000000 20.000000 | 1');
    expect(hires(png(30, 20, [3937, 7874, 1]))).toBe('0 0 22 7 | 0.000000 0.000000 21.600000 7.200000 | 1');
    expect(hires(png(1000, 700, [11811, 11811, 1]))).toBe('0 0 240 168 | 0.000000 0.000000 240.000000 168.000000 | 1');
    expect(hires(png(30, 20), 1, 'auto', 100)).toBe('0 0 22 14 | 0.000000 0.000000 21.600000 14.400000 | 1');
    expect(hires(jpeg(60, 40, 1, 300, 300))).toBe('0 0 14 10 | 0.000000 0.000000 14.400000 9.600000 | 1');
    expect(hires(jpeg(60, 40, 2, 100, 100))).toBe('0 0 17 11 | 0.000000 0.000000 17.007874 11.338583 | 1');
    expect(hires(jpeg(60, 40, 0, 1, 1))).toBe('0 0 60 40 | 0.000000 0.000000 60.000000 40.000000 | 1');
    expect(hires(bytes(EPS))).toBe('Invalid page number: 1');
  });
});

describe('extractbb: the program', () => {
  const NOW = 1700000000;
  const find = (files: Record<string, unknown>) => (name: string) => ({ path: name in files ? `./${name}` : null, probes: [`/p/${name}`] });
  const date = (s: string) => s.replace(/%%CreationDate: .*\n/, '%%CreationDate: (date)\n');

  it('writes <name>.xbb beside the name given, or prints it with -O; -m is .bb', () => {
    const files = { 'two.pdf': TWO, 'img.png': png(30, 20, [5906, 5906, 1]) };
    const w = world(files);
    const r = runExtractbb(['two.pdf'], w, find(files), () => NOW);
    expect(r.status).toBe(0);
    expect(r.outputs.map(([p]) => p)).toEqual(['/p/two.xbb']);
    expect(date(dec.decode(r.outputs[0]![1]!))).toBe(
      '%%Title: two.pdf\n%%Creator: extractbb.lua v1.1.0 (2025-02-11)\n%%BoundingBox: 10 20 300 401\n%%HiResBoundingBox: 10.499993 20.250005 300.299992 400.700012\n%%PDFVersion: 1.5\n%%Pages: 2\n%%CreationDate: (date)\n\n',
    );
    expect(dec.decode(r.outputs[0]![1]!)).toMatch(/%%CreationDate: \w{3} \w{3} \d\d \d\d:\d\d:\d\d 2023\n/);
    const o = runExtractbb(['-O', 'img.png'], w, find(files), () => NOW);
    expect(o.outputs).toEqual([]);
    expect(date(o.stdout)).toBe('%%Title: img.png\n%%Creator: extractbb.lua v1.1.0 (2025-02-11)\n%%BoundingBox: 0 0 14 10\n%%HiResBoundingBox: 0.000000 0.000000 14.400000 9.600000\n%%CreationDate: (date)\n\n');
    expect(date(runExtractbb(['-Om', 'two.pdf'], w, find(files), () => NOW).stdout)).toBe('%%Title: two.pdf\n%%Creator: extractbb.lua v1.1.0 (2025-02-11)\n%%BoundingBox: 10 20 300 401\n%%CreationDate: (date)\n\n');
    expect(runExtractbb(['-p', '2', '-B', 'trimbox', 'two.pdf'], w, find(files), () => NOW).outputs[0]![0]).toBe('/p/two.xbb');
    expect(runExtractbb(['-m', 'img.png'], w, find(files), () => NOW).outputs[0]![0]).toBe('/p/img.bb');
  });

  it('its errors', () => {
    const files = { 'two.pdf': TWO };
    const w = world(files);
    const err = (args: string[]) => runExtractbb(args, w, find(files), () => NOW).messages[0];
    expect(err(['-O', '-B', 'foo', 'two.pdf'])).toMatch(/Invalid PDF box type: foo/);
    expect(err(['-O', '-p', '3', 'two.pdf'])).toMatch(/Invalid page number: 3/);
    expect(err(['-O', 'nofile.png'])).toMatch(/Cannot find input file: nofile\.png/);
    expect(err(['-O'])).toMatch(/No input file specified/);
    expect(err(['-Z', 'two.pdf'])).toMatch(/Invalid argument: -Z/);
    expect(runExtractbb(['--version'], w, find(files), () => NOW).stdout).toBe('extractbb.lua v1.1.0 (2025-02-11)\n');
  });
});

// ---------------------------------------------------------------- the policy and the runner

const TL_LIST = ['bibtex', 'bibtex8', 'extractbb', 'gregorio', 'kpsewhich', 'l3sys-query', 'latexminted', 'makeindex', 'memoize-extract.pl', 'memoize-extract.py', 'repstopdf', 'r-mpost', 'texosquery-jre8'];
const restricted: ShellEscapePolicy = { level: 'restricted', requested: 'restricted', commands: TL_LIST };

describe('the policy', () => {
  it('extractbb is built in; repstopdf when TeXforge has Ghostscript', () => {
    expect(runnerFor('extractbb', () => false)).toBe('builtin');
    expect(runnerFor('repstopdf', () => false, true)).toBe('builtin');
    expect(runnerFor('epstopdf', () => false, true)).toBe('builtin');
    expect(runnerFor('repstopdf', () => false)).toBe('native');
  });

  it('a --gsopt passes the policy, to be checked against epstopdf\'s list; --gscmd and the like never do', () => {
    expect(decide('repstopdf --gsopt=-dCompatibilityLevel=1.4 fig.eps', restricted)).toMatchObject({ allow: true });
    expect(decide('repstopdf --debug fig.eps', restricted)).toMatchObject({ allow: true });
    for (const bad of ['repstopdf --gscmd=sh fig.eps', 'repstopdf --nosafer fig.eps', 'repstopdf --device=x fig.eps', 'repstopdf --outfile=/tmp/x.pdf fig.eps', 'repstopdf ../fig.eps']) {
      expect(decide(bad, restricted).allow, bad).toBe(false);
    }
  });
});

describe('the runner', () => {
  let trees: TreeSet;
  beforeAll(() => {
    trees = openTrees({ userTree: null });
  });
  const hostFor = (files: Record<string, string | Uint8Array>) =>
    new vfs.Vfs({ project: new vfs.MemoryDisk(files), trees: trees.sources, treeFingerprints: trees.fingerprints, jobname: 'doc' });

  it('repstopdf built in: no grant, no TeX Live, the PDF in the overlay, a tool entry, replay, again on a changed EPS', () => {
    const host = hostFor({ 'doc.tex': 'x', 'fig.eps': EPS });
    const gs = fakeGs();
    const runner = new ShellEscapeRunner({ host, policy: restricted, cnf: trees.engineCnf('pdflatex'), binDir: null, eps: gs, grant: null });
    const cmd = "repstopdf '--outfile=fig-eps-converted-to.pdf' 'fig.eps'";
    const mark = host.mark();
    const o = runner.request(cmd);
    expect(o).toMatchObject({ status: 0, ranBy: 'builtin', replayed: false, diagnostics: [] });
    expect(dec.decode(host.overlayFile('/p/fig-eps-converted-to.pdf')!)).toMatch(/^%PDF-1\.5/);
    const entry = host.journal.entries.find((e) => e.kind === 'tool' && e.command === cmd) as { inputs: ReadonlyArray<{ path: string }>; outputs: readonly string[] };
    expect(entry.inputs.map((i) => i.path)).toEqual(['/p/fig.eps']);
    expect(entry.outputs).toEqual(['/p/fig-eps-converted-to.pdf']);
    host.rollback(mark);
    expect(runner.request(cmd)).toMatchObject({ status: 0, replayed: true });
    expect(gs.calls).toBe(1);
    host.apply([{ file: 'fig.eps', version: 1, text: bytes(EPS.replace('stroke', 'fill')) }]);
    expect(runner.request(cmd)).toMatchObject({ status: 0, replayed: false, ranBy: 'builtin' });
    expect(gs.calls).toBe(2);
  });

  it('a refused option is a message, never a request for the grant', () => {
    let asked = 0;
    const host = hostFor({ 'doc.tex': 'x', 'fig.eps': EPS });
    const runner = new ShellEscapeRunner({ host, policy: restricted, cnf: trees.engineCnf('pdflatex'), binDir: null, eps: fakeGs(), onNeedsGrant: () => void asked++ });
    const o = runner.request('repstopdf --gsopt=-dNOSAFER fig.eps');
    expect(o).toMatchObject({ status: 2, ranBy: 'builtin' });
    expect(o.diagnostics.join('\n')).toMatch(/forbidden in restricted mode: --gsopt -dNOSAFER/);
    expect(host.overlayFile('/p/fig.pdf')).toBeNull();
    expect(asked).toBe(0);
  });

  it('under full with the grant, epstopdf is built in too, unless only TeX Live\'s unrestricted epstopdf can run it', () => {
    const host = hostFor({ 'doc.tex': 'x', 'fig.eps': EPS });
    const gs = fakeGs();
    const runner = new ShellEscapeRunner({ host, policy: { level: 'full', requested: 'full', commands: TL_LIST }, cnf: trees.engineCnf('pdflatex'), binDir: null, eps: gs, grant: nativeProgramsGrant({ nativePrograms: true }) });
    expect(runner.request('epstopdf --outfile=fig-eps-converted-to.pdf fig.eps')).toMatchObject({ status: 0, ranBy: 'builtin' });
    // --gsopt -dNOSAFER: not TeXforge's; natively (no TeX Live here: not found)
    const o = runner.request('epstopdf --gsopt=-dNOSAFER fig.eps');
    expect(o.ranBy).not.toBe('builtin');
    expect(gs.calls).toBe(1);
  });

  it('extractbb built in: the .xbb in the overlay, the clock read, the figure found as kpathsea finds it', () => {
    const host = hostFor({ 'doc.tex': 'x', 'figs/plot.pdf': TWO });
    const runner = new ShellEscapeRunner({ host, policy: restricted, cnf: trees.engineCnf('pdflatex'), binDir: null, grant: null });
    const o = runner.request('extractbb figs/plot.pdf');
    expect(o).toMatchObject({ status: 0, ranBy: 'builtin' });
    expect(dec.decode(host.overlayFile('/p/figs/plot.xbb')!)).toMatch(/^%%Title: figs\/plot\.pdf\n.*\n%%BoundingBox: 10 20 300 401\n/);
    const p = runner.popen('extractbb -O figs/plot.pdf')!;
    expect(dec.decode(p.stdout)).toMatch(/%%Pages: 2\n/);
    expect(host.journal.entries.some((e) => e.kind === 'clock')).toBe(true);
  });
});
