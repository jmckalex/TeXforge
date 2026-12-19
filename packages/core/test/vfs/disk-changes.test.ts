/**
 * Project files another program changes on disk (protocol `disk`, docs/03 §2): which of the files
 * the client names the VFS looks at again (`diskPaths`), whether they differ from what was read
 * (`outsideDiffers`), and from which journal entry the world is invalid (`outsideChanged`): a
 * chapter's changed line, a figure's bytes, a file the document looked for and did not find, a
 * file in a folder it listed, a deleted file, a tool's input (a `.bib`, which reruns BibTeX). Never
 * a file the document did not look at (it is not even read), a file the client has sent, or a
 * generated path. On a scratch folder, without the engine.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { Errno } from '@texforge/protocol';
import type { DiskSource } from '../../src/vfs/disk.ts';
import { NodeDisk } from '../../src/vfs/disk.ts';
import { OutsideAccess } from '../../src/vfs/outside.ts';
import { Vfs } from '../../src/vfs/vfs.ts';
import { enc, flags } from './support.ts';

const scratch = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tf-vfs-disk-')));
afterAll(() => fs.rmSync(scratch, { recursive: true, force: true }));
const dec = new TextDecoder();
let n = 0;

/** A project: main.tex, chapters/one.tex, refs.bib, fig.png, a large notes.pdf no one reads. */
function world() {
  const proj = path.join(scratch, `p${++n}`);
  fs.mkdirSync(path.join(proj, 'chapters'), { recursive: true });
  fs.writeFileSync(path.join(proj, 'main.tex'), 'main\n');
  fs.writeFileSync(path.join(proj, 'chapters', 'one.tex'), 'first line\nsecond line\nthird line\n');
  fs.writeFileSync(path.join(proj, 'refs.bib'), '@book{k, title={One}}\n');
  fs.writeFileSync(path.join(proj, 'fig.png'), new Uint8Array([137, 80, 78, 71, 1, 2, 3]));
  fs.writeFileSync(path.join(proj, 'notes.pdf'), new Uint8Array(1 << 20));
  const reads: string[] = [];
  const outside = new OutsideAccess(proj, 'any');
  const base = outside.project(new NodeDisk(proj));
  const counted: DiskSource = { ...base, read: (rel) => (reads.push(rel), base.read(rel)) };
  const vfs = new Vfs({ project: counted, jobname: 'main', outside });
  return { proj, vfs, reads };
}

function readAll(vfs: Vfs, p: string): string | number {
  const h = vfs.open(p, flags('tex'));
  if (h < 0) return h;
  const buf = new Uint8Array(100);
  let out = '';
  for (;;) {
    const k = vfs.readLine(h, buf);
    if (k < 0) break;
    out += dec.decode(buf.subarray(0, k)) + '\n';
  }
  vfs.close(h);
  return out;
}

/** Write `text` to `file` as a reference manager or an editor saves: a temporary file renamed over it. */
function saveByRename(file: string, text: string | Uint8Array): void {
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, file);
}

describe('project files changed on disk (protocol `disk`)', () => {
  it('a chapter the document read: looked at again, invalid from the read of the changed line, not before', () => {
    const { proj, vfs } = world();
    expect(readAll(vfs, '/p/main.tex')).toBe('main\n');
    const before = vfs.journal.length;
    expect(readAll(vfs, '/p/chapters/one.tex')).toBe('first line\nsecond line\nthird line\n');
    saveByRename(path.join(proj, 'chapters', 'one.tex'), 'first line\nsecond LINE\nthird line\n');
    expect(vfs.diskPaths(['chapters/one.tex'])).toEqual(['/p/chapters/one.tex']);
    expect(vfs.outsideDiffers(vfs.diskPaths(['chapters/one.tex']))).toEqual(['/p/chapters/one.tex']);
    const edits = vfs.editCount;
    const inv = vfs.outsideChanged(['/p/chapters/one.tex']);
    expect(inv).not.toBeNull();
    // past main.tex's reads and the chapter's open and first line
    expect(inv!.journalIndex).toBeGreaterThan(before + 1);
    expect(inv!.cause).toMatch(/one\.tex/);
    expect(vfs.editCount).toBe(edits + 1);
    vfs.rollback(vfs.initial);
    expect(readAll(vfs, '/p/chapters/one.tex')).toBe('first line\nsecond LINE\nthird line\n');
  });

  it('the same bytes written again, or a file touched: no change', () => {
    const { proj, vfs } = world();
    readAll(vfs, '/p/chapters/one.tex');
    const file = path.join(proj, 'chapters', 'one.tex');
    saveByRename(file, 'first line\nsecond line\nthird line\n');
    fs.utimesSync(file, new Date(), new Date(Date.now() + 5000));
    expect(vfs.outsideDiffers(vfs.diskPaths(['chapters/one.tex']))).toEqual([]);
  });

  it('a figure replaced: its bytes are a change, invalid from its open', () => {
    const { proj, vfs } = world();
    const h = vfs.open('/p/fig.png', flags('r'));
    expect(h).toBeGreaterThan(0);
    const buf = new Uint8Array(16);
    expect(vfs.read(h, buf, 0)).toBe(7);
    vfs.close(h);
    saveByRename(path.join(proj, 'fig.png'), new Uint8Array([137, 80, 78, 71, 9, 9, 9, 9]));
    const paths = vfs.diskPaths(['fig.png']);
    expect(vfs.outsideDiffers(paths)).toEqual(['/p/fig.png']);
    expect(vfs.outsideChanged(paths)).not.toBeNull();
  });

  it('a file the document never looked at costs nothing: not named, not read', () => {
    const { proj, vfs, reads } = world();
    readAll(vfs, '/p/main.tex');
    fs.writeFileSync(path.join(proj, 'notes.pdf'), new Uint8Array(2 << 20));
    fs.writeFileSync(path.join(proj, 'chapters', 'two.tex'), 'not asked for\n');
    const before = reads.length;
    expect(vfs.diskPaths(['notes.pdf', 'chapters/two.tex', 'chapters'])).toEqual([]);
    expect(reads.length).toBe(before);
    expect(reads).not.toContain('notes.pdf');
  });

  it('a file the client has sent is its own, and a generated path is never the disk’s', () => {
    const { proj, vfs } = world();
    readAll(vfs, '/p/chapters/one.tex');
    vfs.apply([{ file: 'chapters/one.tex', version: 1, text: enc('the buffer\n') }]);
    fs.writeFileSync(path.join(proj, 'chapters', 'one.tex'), 'changed elsewhere\n');
    fs.writeFileSync(path.join(proj, 'main.aux'), '\\relax\n');
    vfs.stat('/p/main.aux', 'probe');
    expect(vfs.diskPaths(['chapters/one.tex', 'main.aux', 'sub/x.aux'])).toEqual([]);
    expect(readAll(vfs, '/p/chapters/one.tex')).toBe('the buffer\n');
  });

  it('a file looked for and not found, made later: a change from the first look', () => {
    const { proj, vfs } = world();
    expect(vfs.stat('/p/late.tex', 'probe')).toBeNull();
    const look = vfs.journal.firstPath('/p/late.tex', 'probe');
    expect(look).toBeDefined();
    fs.writeFileSync(path.join(proj, 'late.tex'), 'here now\n');
    const paths = vfs.diskPaths(['late.tex']);
    expect(paths).toEqual(['/p/late.tex']);
    expect(vfs.outsideDiffers(paths)).toEqual(['/p/late.tex']);
    expect(vfs.outsideChanged(paths)?.journalIndex).toBe(look);
    vfs.rollback(vfs.initial);
    expect(readAll(vfs, '/p/late.tex')).toBe('here now\n');
  });

  it('a file looked for in a folder not there yet: both made later', () => {
    const { proj, vfs } = world();
    expect(vfs.stat('/p/parts/a.tex', 'probe')).toBeNull();
    fs.mkdirSync(path.join(proj, 'parts'));
    fs.writeFileSync(path.join(proj, 'parts', 'a.tex'), 'part\n');
    const paths = vfs.diskPaths(['parts', 'parts/a.tex']);
    expect(paths).toEqual(['/p/parts/a.tex']);
    expect(vfs.outsideChanged(vfs.outsideDiffers(paths))).not.toBeNull();
  });

  it('a file come into a folder the document listed: the folder is looked at again', () => {
    const { proj, vfs } = world();
    expect(vfs.readdir('/p/chapters')).toEqual(['one.tex']);
    fs.writeFileSync(path.join(proj, 'chapters', 'two.tex'), 'two\n');
    const paths = vfs.diskPaths(['chapters/two.tex']);
    expect(paths).toEqual(['/p/chapters']);
    expect(vfs.outsideDiffers(paths)).toEqual(['/p/chapters']);
    expect(vfs.outsideChanged(paths)).not.toBeNull();
    vfs.rollback(vfs.initial);
    expect(vfs.readdir('/p/chapters')).toEqual(['one.tex', 'two.tex']);
  });

  it('a deleted file: a change; the next run does not find it', () => {
    const { proj, vfs } = world();
    readAll(vfs, '/p/chapters/one.tex');
    fs.rmSync(path.join(proj, 'chapters', 'one.tex'));
    const paths = vfs.diskPaths(['chapters/one.tex']);
    expect(vfs.outsideDiffers(paths)).toEqual(['/p/chapters/one.tex']);
    expect(vfs.outsideChanged(paths)).not.toBeNull();
    vfs.rollback(vfs.initial);
    expect(vfs.open('/p/chapters/one.tex', flags('tex'))).toBe(-Errno.ENOENT);
  });

  it('a tool’s input (a .bib read by BibTeX only): invalid from the tool, so the rerun loop runs it again', () => {
    const { proj, vfs } = world();
    readAll(vfs, '/p/main.tex');
    // what the rerun loop's tools read goes through the world's view, as BibTeX's does
    expect(dec.decode(vfs.view().read('/p/refs.bib')!)).toBe('@book{k, title={One}}\n');
    vfs.recordTool('bibtex main', ['/p/refs.bib'], ['/p/main.bbl']);
    const tool = vfs.journal.length - 1;
    saveByRename(path.join(proj, 'refs.bib'), '@book{k, title={Two}}\n');
    const paths = vfs.diskPaths(['refs.bib']);
    expect(paths).toEqual(['/p/refs.bib']);
    expect(vfs.outsideDiffers(paths)).toEqual(['/p/refs.bib']);
    const edits = vfs.editCount;
    expect(vfs.outsideChanged(paths)?.journalIndex).toBe(tool);
    // an edit, so the rerun loop decides again (its fingerprint of the .bib is new)
    expect(vfs.editCount).toBe(edits + 1);
    expect(dec.decode(vfs.view().read('/p/refs.bib')!)).toBe('@book{k, title={Two}}\n');
  });

  it('names that are not the project’s are left out', () => {
    const { vfs } = world();
    readAll(vfs, '/p/main.tex');
    expect(vfs.diskPaths(['', '../elsewhere/main.tex', '/etc/hosts', 'chapters/../main.tex'])).toEqual(['/p/main.tex']);
  });
});
