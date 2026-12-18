/**
 * The VFS's part in TikZ's figures (docs/19 §4, §6.5): a pending request is invalidated by its
 * answer and by nothing else; a pending figure's `.md5` is held back from the candidate; a figure
 * dropped from the generation resolves to the folder again.
 */
import { describe, expect, it } from 'vitest';
import { Generation } from '../../src/generation/generation.ts';
import { MemoryDisk } from '../../src/vfs/disk.ts';
import { Vfs } from '../../src/vfs/vfs.ts';
import { enc, flags } from '../vfs/support.ts';

function write(v: Vfs, p: string, text: string): void {
  const h = v.open(p, flags('w'));
  v.write(h, enc(text), 0);
  v.close(h);
}

function read(v: Vfs, p: string): number {
  const h = v.open(p, flags('r'));
  if (h >= 0) v.close(h);
  return h;
}

describe('pending figure requests', () => {
  it('are invalidated by their answer, and by no change to the world', () => {
    const v = new Vfs({ project: new MemoryDisk({ 'main.tex': enc('x'), 'other.tex': enc('y') }), jobname: 'main' });
    v.recordPendingTool('pdflatex -jobname f', 'figure:f', ['/p/f.md5']);
    expect(v.pendingTools).toEqual(['figure:f']);
    const at = v.journal.length - 1;
    // A pending request depends on nothing in the world.
    expect(v.apply([{ file: 'main.tex', version: 2, text: enc('z') }])).toBeNull();
    expect(v.apply([{ file: 'other.tex', version: 2, deleted: true }])).toBeNull();
    expect(v.toolChanged(['figure:g'])).toBeNull();
    expect(v.toolChanged(['figure:f'])?.journalIndex).toBe(at);
  });

  it("hold back the figure's .md5 from the candidate while pending", () => {
    const v = new Vfs({ project: new MemoryDisk({ 'main.tex': enc('x') }), jobname: 'main' });
    write(v, '/p/main.aux', 'aux');
    write(v, '/p/f.md5', 'new md5');
    v.recordPendingTool('pdflatex -jobname f', 'figure:f', ['/p/f.md5']);
    expect(v.candidateOutputs().map(([p]) => p)).toEqual(['/p/main.aux']);
    expect(v.overlayOutputs().map(([p]) => p)).toEqual(['/p/f.md5', '/p/main.aux']);
    // Answered (the entry gone with the rollback): no longer held back.
    v.rollback(v.initial);
    write(v, '/p/f.md5', 'new md5');
    expect(v.candidateOutputs().map(([p]) => p)).toEqual(['/p/f.md5']);
  });

  it('a figure dropped from the generation resolves to the folder again', () => {
    const disk = new MemoryDisk({ 'main.tex': enc('x'), 'figs/f.pdf': enc('on disk') });
    const v = new Vfs({ project: disk, jobname: 'main', generation: Generation.from([['/p/figs/f.pdf', enc('made')]]) });
    expect(v.identity('/p/figs/f.pdf', { overlay: false })).toBe(v.identity('/p/figs/f.pdf', { overlay: false }));
    const before = v.identity('/p/figs/f.pdf', { overlay: false });
    read(v, '/p/figs/f.pdf');
    const inv = v.promote(v.generation.without(['/p/figs/f.pdf']));
    expect(inv?.journalIndex).toBe(0);
    expect(v.isGenerated('/p/figs/f.pdf')).toBe(false);
    expect(v.identity('/p/figs/f.pdf', { overlay: false })).not.toBe(before);
  });
});

describe('identity', () => {
  it('is the overlay over the world, or the world alone', () => {
    const v = new Vfs({ project: new MemoryDisk({ 'a.tex': enc('a') }), jobname: 'main' });
    const disk = v.identity('/p/a.tex', { overlay: true });
    write(v, '/p/a.tex', 'b');
    expect(v.identity('/p/a.tex', { overlay: false })).toBe(disk);
    expect(v.identity('/p/a.tex', { overlay: true })).not.toBe(disk);
    expect(v.identity('/p/none.tex', { overlay: true })).toBe('absent');
    expect(v.identity('/p', { overlay: true, list: true })).toBe('list:a.tex');
  });

  it("treats another job's files as generated (a figure job's VFS)", () => {
    const v = new Vfs({ project: new MemoryDisk({ 'main.aux': enc('stale'), 'main.log': enc('old') }), jobname: 'fig', otherJobs: ['main'] });
    expect(v.identity('/p/main.log', { overlay: false })).toBe('absent');
  });
});
