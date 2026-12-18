// What the PostScript of a dvips page may read in Ghostscript (ghostscript.ts `PdfReads`): the
// project's folder, its current directory, and TeX Live's folders, read-only; nothing else, and
// nothing written. Where it reads nothing, the PDF is the same bytes as without.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { developmentResources } from '../../src/host/resources.ts';
import { hasGhostscript, WasmGhostscript } from '../../src/dvips/ghostscript.ts';
import type { PdfReads } from '../../src/dvips/ghostscript.ts';
import { diskView } from '../../src/dvips/converter.ts';
import { NodeDisk } from '../../src/vfs/disk.ts';

const resources = developmentResources();
const scratch = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tf-gs-reads-')));
afterAll(() => fs.rmSync(scratch, { recursive: true, force: true }));

const proj = path.join(scratch, 'paper');
const tree = path.join(scratch, 'texmf-var');
const elsewhere = path.join(scratch, 'elsewhere');
for (const d of [path.join(proj, 'data'), path.join(tree, 'data', 'deep'), elsewhere]) fs.mkdirSync(d, { recursive: true });
const show = (word: string) => `/Helvetica findfont 20 scalefont setfont 72 ${word.length * 7} moveto (${word}) show\n`;
fs.writeFileSync(path.join(proj, 'beside.ps'), show('BESIDE'));
fs.writeFileSync(path.join(proj, 'data', 'below.ps'), show('BELOW'));
fs.writeFileSync(path.join(tree, 'data', 'deep', 'tree.ps'), show('FROMTREE'));
fs.writeFileSync(path.join(elsewhere, 'other.ps'), show('ELSEWHERE'));

/** A page that runs `name` (inside `stopped`, saying whether it could) and then shows `after`. */
function page(names: string[]): Uint8Array {
  const runs = names.map((n) => `{(${n}) run} stopped {(refused: ${n}) =} if\n`).join('');
  return new TextEncoder().encode(`%!PS\n${runs}${show('DONE')}showpage\n`);
}

const latin1 = (b: Uint8Array | null) => (b ? Buffer.from(b).toString('latin1') : '');

describe.runIf(hasGhostscript(resources.ghostscriptDir))('Ghostscript reads the project and TeX Live', () => {
  const gsP = hasGhostscript(resources.ghostscriptDir) ? WasmGhostscript.create(resources.ghostscriptDir) : (null as never);
  // The project as the session's file view gives it (here the disk), TeX Live's folder from the disk.
  const reads: PdfReads = { project: { at: proj, files: diskView(new NodeDisk(proj), []) }, dirs: [tree] };

  it('a file beside the document and below it by relative name, one in a TeX Live folder by full path', async () => {
    const gs = await gsP;
    const r = gs.convert(page(['beside.ps', 'data/below.ps', './beside.ps', path.join(tree, 'data', 'deep', 'tree.ps')]), false, reads);
    expect(r.code, r.log).toBe(0);
    expect(r.log).not.toMatch(/refused/);
    expect(r.read?.sort()).toEqual(['/p/beside.ps', '/p/data/below.ps']);
    // Without: as TeX Live's ps2pdf, nothing may be read.
    const n = gs.convert(page(['beside.ps']), false);
    expect(n.log).toMatch(/refused: beside\.ps/);
  });

  it('nothing outside those folders', async () => {
    const gs = await gsP;
    const r = gs.convert(page([path.join(elsewhere, 'other.ps'), '../elsewhere/other.ps']), false, reads);
    expect(r.log).toMatch(/refused: \/.*other\.ps/);
    expect(r.log).toMatch(/refused: \.\.\/elsewhere\/other\.ps/);
  });

  it('nothing written: refused by -dSAFER, and by the folders themselves without it', async () => {
    const gs = await gsP;
    const write = (f: string) => `{(${f}) (w) file dup (x) writestring closefile} stopped {(refused: ${f}) =} {(written: ${f}) =} ifelse\n`;
    const names = ['made.txt', path.join(proj, 'made.txt'), path.join(tree, 'made.txt'), 'beside.ps'];
    const r = gs.convert(new TextEncoder().encode(`%!PS\n${names.map(write).join('')}showpage\n`), false, reads);
    for (const n of names) expect(r.log).toContain(`refused: ${n}`);
    // -dNOSAFER: the mounted folders are read-only all the same.
    const u = gs.run(['-q', '-dNODISPLAY', '-dNOPAUSE', '-dBATCH', '-dNOSAFER', '-c', `${names.map(write).join(' ')} (deleting) = {(beside.ps) deletefile} stopped {(kept) =} if`], {}, [], reads);
    for (const n of names) expect(u.log).toContain(`refused: ${n}`);
    expect(u.log).toContain('kept');
    expect(fs.readdirSync(proj).sort()).toEqual(['beside.ps', 'data']);
    expect(fs.readdirSync(tree)).toEqual(['data']);
    expect(fs.readFileSync(path.join(proj, 'beside.ps'), 'utf8')).toBe(show('BESIDE'));
  });

  it('the same bytes as without, where nothing is read', async () => {
    const gs = await gsP;
    const ps = page([]);
    for (const plain of [false, true]) {
      const a = gs.convert(ps, plain);
      const b = gs.convert(ps, plain, reads);
      expect(a.pdf).not.toBeNull();
      // ps2pdf's own (plain) PDF carries the clock: its dates, the XMP's and the /ID made from them.
      const clockless = (b: Uint8Array | null) =>
        latin1(b)
          .replace(/D:\d{14}[-+Z][^)<]*/g, 'D:')
          .replace(/\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d[-+Z][\d:]*/g, 'T')
          .replace(/uuid:[0-9a-f-]+/g, 'uuid:')
          // pdfwrite writes the /ID's strings in hex or, when that is shorter, as literals
          .replace(/\/ID ?\[(?:<[0-9A-Fa-f]+>|\((?:\\.|[^\\)])*\)) ?(?:<[0-9A-Fa-f]+>|\((?:\\.|[^\\)])*\))\]/g, '/ID')
          .replace(/startxref\s+\d+/, 'startxref')
          .replace(/^\d{10} \d{5} [nf] ?$/gm, 'x');
      if (!plain) expect(Buffer.compare(Buffer.from(a.pdf!), Buffer.from(b.pdf!)), latin1(b.pdf).match(/%%Invocation.*/)?.[0]).toBe(0);
      else expect(clockless(b.pdf)).toBe(clockless(a.pdf));
    }
  });

  it.runIf(spawnSync('latex', ['--version']).status === 0)('the same bytes for a PSTricks page dvips made', async () => {
    const gs = await gsP;
    const doc = path.join(scratch, 'pst');
    fs.mkdirSync(doc, { recursive: true });
    fs.writeFileSync(path.join(doc, 'p.tex'), '\\documentclass{article}\\usepackage{pstricks}\\begin{document}Some text.\\begin{pspicture}(4,3)\\pscircle[fillstyle=solid,fillcolor=red](2,1.5){1}\\psline{->}(0,0)(4,3)\\end{pspicture}\\end{document}\n');
    spawnSync('latex', ['-interaction=nonstopmode', 'p.tex'], { cwd: doc });
    spawnSync('dvips', ['-q', '-o', 'p.ps', 'p.dvi'], { cwd: doc });
    const ps = new Uint8Array(fs.readFileSync(path.join(doc, 'p.ps')));
    const a = gs.convert(ps, false);
    const b = gs.convert(ps, false, { project: { at: doc, files: diskView(new NodeDisk(doc), []) }, dirs: [tree] });
    expect(a.code, a.log).toBe(0);
    expect(Buffer.compare(Buffer.from(a.pdf!), Buffer.from(b.pdf!))).toBe(0);
  });
});
