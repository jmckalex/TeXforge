// Two diagnostics about files, through the session with real engines: a run stopped by iftex's
// `\RequireLuaTeX` and its kin says which engine the document needs (never that iftex.sty is
// missing), while a file really missing is still named exactly; and a file that is there but
// cannot be read is named with the reason, and read once it can be (vfs/disk.ts `failure`).
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { open, project } from './stop-helpers.ts';
import type { Run } from './stop-helpers.ts';

/** A normal user is refused a file with no permissions; root is not. */
const asRoot = process.getuid?.() === 0;

/** What the session's watcher does when a watched file changes on disk; how many changed. */
async function changedOnDisk(r: Run): Promise<number> {
  const n = r.session.outsideChanged(r.session.host!.vfs.watched().map((w) => w.path));
  await r.quiet();
  return n;
}

/** A 4 × 4 red PNG. */
function png(): Uint8Array {
  const chunk = (type: string, data: Buffer) => {
    const td = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(zlib.crc32(td));
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(4, 0);
  ihdr.writeUInt32BE(4, 4);
  ihdr.set([8, 2, 0, 0, 0], 8);
  const rows = Buffer.concat(Array.from({ length: 4 }, () => Buffer.from([0, ...Array.from({ length: 4 }, () => [255, 0, 0]).flat()])));
  return new Uint8Array(Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]));
}

describe("iftex's engine requirement", () => {
  it('under pdfTeX: the engine the document needs, at its line; no file is said to be missing; the log place is kept', { timeout: 300_000 }, async () => {
    const r = await open(project('iftex-lua', { 'main.tex': '\\documentclass{article}\n\\usepackage{iftex}\n\\usepackage{amsmath}\n\\RequireLuaTeX\n\\begin{document}\nText.\n\\end{document}\n' }));
    const items = r.diagnostics();
    expect(items.filter((d) => d.kind === 'file')).toEqual([]);
    const stop = items.find((d) => d.fatal)!;
    expect(stop).toMatchObject({ severity: 'error', kind: 'tex', message: "LuaTeX is required to compile this document (iftex's \\RequireLuaTeX)", file: 'main.tex', line: 4 });
    expect(stop.help).toMatch(/^The document, or a package it loads, asks for LuaTeX with iftex's \\RequireLuaTeX, and stops under any other engine; this run used pdfTeX\. No file is missing\. Typeset it with LuaLaTeX\.$/);
    expect(stop.terminal).toMatch(/^Last lines of the terminal:\n/);
    expect(r.status()).toMatchObject({ phase: 'failed', detail: "pdfTeX stopped: LuaTeX is required to compile this document (iftex's \\RequireLuaTeX)" });
    // "Show in Log" still finds TeX's own line; the log keeps iftex's box for the window's fallback.
    const place = r.index().places.find((p) => p.message === stop.message)!;
    expect(r.text(-3).split('\n')[place.line - 1]).toBe('! Emergency stop.');
    expect(r.text(-3)).toMatch(/^\s*\* LuaTeX is required to compile this document\.$/m);
    r.session.dispose();
  });

  it('\\RequireTUTeX under pdfTeX; \\RequireXeTeX under LuaTeX', { timeout: 300_000 }, async () => {
    const doc = (cmd: string) => `\\documentclass{article}\n\\usepackage{iftex}${cmd}\n\\begin{document}\nText.\n\\end{document}\n`;
    const tu = await open(project('iftex-tu', { 'main.tex': doc('\\RequireTUTeX') }));
    expect(tu.diagnostics().find((d) => d.fatal)).toMatchObject({ message: "LuaTeX or XeTeX is required to compile this document (iftex's \\RequireTUTeX)", line: 2 });
    tu.session.dispose();
    const xe = await open(project('iftex-xe', { 'main.tex': doc('\\RequireXeTeX') }), 'lualatex');
    const stop = xe.diagnostics().find((d) => d.fatal)!;
    expect(stop.message).toBe("XeTeX is required to compile this document (iftex's \\RequireXeTeX)");
    expect(stop.help).toMatch(/this run used LuaTeX\. No file is missing\. Typeset it with XeLaTeX\./);
    xe.session.dispose();
  });

  it('a file really missing is still named exactly: in \\batchmode (the log has it, the terminal not), and by \\input in a folder', { timeout: 300_000 }, async () => {
    const batch = await open(project('missing-batch', { 'main.tex': '\\batchmode\n\\documentclass{article}\n\\usepackage{iftex}\n\\usepackage{nosuchpackagexyz}\n\\begin{document}\nx\n\\end{document}\n' }));
    expect(batch.diagnostics().filter((d) => d.kind === 'file')).toMatchObject([{ message: "File `nosuchpackagexyz.sty' not found", fatal: true }]);
    expect(batch.status().detail).toBe("pdfTeX stopped: File `nosuchpackagexyz.sty' not found");
    batch.session.dispose();
    const input = await open(project('missing-input', { 'main.tex': '\\documentclass{article}\n\\begin{document}\nBefore.\n\\input{chapters/nosuchchapter}\n\\end{document}\n' }));
    expect(input.diagnostics().filter((d) => d.kind === 'file')).toMatchObject([{ message: "File `chapters/nosuchchapter.tex' not found", file: 'main.tex', line: 4 }]);
    input.session.dispose();
  });
});

describe("a pipe (\\input|\"command\"), which TeXforge's engines never open", () => {
  it('the stop says so, not "Emergency stop"; no file is said to be missing', { timeout: 300_000 }, async () => {
    const r = await open(project('pipe-input', { 'main.tex': '\\documentclass{article}\n\\begin{document}\nBefore.\n\\input|"kpsewhich --version"\n\\end{document}\n' }));
    const items = r.diagnostics();
    expect(items.filter((d) => d.kind === 'file')).toEqual([]);
    const stop = items.find((d) => d.fatal)!;
    expect(stop).toMatchObject({ severity: 'error', kind: 'tex', message: '\\input| is not run: the document reads the output of `kpsewhich`', file: 'main.tex', line: 4 });
    expect(stop.help).toMatch(/^The document, or a package it loads, reads the output of `kpsewhich --version` with \\input\|/);
    expect(stop.help).toMatch(/file error in nonstop mode/);
    expect(r.status().detail).toBe('pdfTeX stopped: \\input| is not run: the document reads the output of `kpsewhich`');
    r.session.dispose();
  });
});

describe('a file that is there but cannot be read', () => {
  it.skipIf(asRoot)('\\input: an error naming it and why, at the line that reads it; read once it can be', { timeout: 300_000 }, async () => {
    const dir = project('unreadable-input', { 'main.tex': '\\documentclass{article}\n\\begin{document}\nBefore.\n\n\\input{secret}\n\nAfter.\n\\end{document}\n', 'secret.tex': 'Secret words.\n' });
    const secret = path.join(dir, 'secret.tex');
    fs.chmodSync(secret, 0o000);
    try {
      const r = await open(dir);
      expect(r.status().phase).toBe('settled');
      const d = r.diagnostics().filter((x) => x.kind === 'file');
      expect(d).toHaveLength(1);
      expect(d[0]).toMatchObject({ severity: 'error', message: "secret.tex could not be read: permission denied (the file's permissions do not let you read it)", file: 'main.tex', line: 5 });
      expect(d[0]!.fatal).toBeUndefined();
      expect(d[0]!.help).toMatch(/^The document reads secret\.tex, which is there but could not be read, so it was given to pdfTeX as an empty file\. Give yourself permission to read it: .* TeXforge reads it again by itself once it can\.$/);
      expect(await changedOnDisk(r)).toBe(0);
      fs.chmodSync(secret, 0o644);
      expect(await changedOnDisk(r)).toBe(1);
      expect(r.status().phase).toBe('settled');
      expect(r.diagnostics().filter((x) => x.kind === 'file')).toEqual([]);
      r.session.dispose();
    } finally {
      fs.chmodSync(secret, 0o644);
    }
  });

  it.skipIf(asRoot)('\\includegraphics of a PNG: the status says why the run stopped; it settles once the file can be read', { timeout: 300_000 }, async () => {
    const dir = project('unreadable-png', { 'main.tex': '\\documentclass{article}\n\\usepackage{graphicx}\n\\begin{document}\nA picture:\n\n\\includegraphics[width=2cm]{secret.png}\n\nAfter.\n\\end{document}\n', 'secret.png': png() });
    const secret = path.join(dir, 'secret.png');
    fs.chmodSync(secret, 0o000);
    try {
      const r = await open(dir);
      const reason = "secret.png could not be read: permission denied (the file's permissions do not let you read it)";
      expect(r.status()).toMatchObject({ phase: 'failed', detail: `pdfTeX stopped: ${reason}` });
      const items = r.diagnostics();
      expect(items.find((x) => x.kind === 'file')).toMatchObject({ severity: 'error', message: reason, file: 'main.tex', line: 6 });
      // The stop keeps the engine's own words.
      expect(items.find((x) => x.fatal)?.message).toMatch(/secret\.png/);
      fs.chmodSync(secret, 0o644);
      expect(await changedOnDisk(r)).toBe(1);
      expect(r.status().phase).toBe('settled');
      expect(r.diagnostics().filter((x) => x.severity === 'error')).toEqual([]);
      r.session.dispose();
    } finally {
      fs.chmodSync(secret, 0o644);
    }
  });

  it.skipIf(asRoot)("BibTeX's database: its words and the reason; the citation resolves once it can be read", { timeout: 300_000 }, async () => {
    const dir = project('unreadable-bib', {
      'main.tex': '\\documentclass{article}\n\\begin{document}\nSee \\cite{knuth}.\n\\bibliographystyle{plain}\n\\bibliography{refs}\n\\end{document}\n',
      'refs.bib': '@book{knuth, author = {Donald E. Knuth}, title = {The {\\TeX}book}, publisher = {Addison-Wesley}, year = {1984}}\n',
    });
    const bib = path.join(dir, 'refs.bib');
    fs.chmodSync(bib, 0o000);
    try {
      const r = await open(dir);
      const tool = r.diagnostics().filter((x) => x.kind === 'tool');
      expect(tool.map((x) => x.message)).toContain("bibtex: refs.bib could not be read: permission denied (the file's permissions do not let you read it)");
      fs.chmodSync(bib, 0o644);
      expect(await changedOnDisk(r)).toBe(1);
      expect(r.status().phase).toBe('settled');
      expect(r.diagnostics().filter((x) => /could not be read|couldn't open/.test(x.message))).toEqual([]);
      expect(r.diagnostics().filter((x) => /Citation .* undefined/.test(x.message))).toEqual([]);
      r.session.dispose();
    } finally {
      fs.chmodSync(bib, 0o644);
    }
  });
});
