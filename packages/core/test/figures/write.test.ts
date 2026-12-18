/**
 * The write rule for TikZ's figures (docs/19 §6, W1 to W7), in a scratch folder: one case per clause.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { FigureLedger, refusalMessage, writeFigures } from '../../src/figures/write.ts';
import type { FigureFiles } from '../../src/figures/write.ts';

const scratch = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tf-figure-write-')));
afterAll(() => fs.rmSync(scratch, { recursive: true, force: true }));
const enc = new TextEncoder();

let n = 0;
function folder(sub = ['figures']): string {
  const d = path.join(scratch, `p${++n}`);
  fs.mkdirSync(d);
  for (const s of sub) fs.mkdirSync(path.join(d, s), { recursive: true });
  return d;
}

function fig(name: string, v = 1): FigureFiles {
  return { name, pdf: enc.encode(`%PDF figure ${name} v${v}`), dpth: enc.encode(`\\def\\pgfexternaldepth{${v}pt}`), md5: enc.encode(`md5-${name}-${v}`) };
}

const read = (d: string, f: string) => fs.readFileSync(path.join(d, f), 'latin1');
const tmpLeft = (d: string) => fs.readdirSync(d, { recursive: true }).map(String).filter((f) => f.includes('.texforge-'));

describe('W1 to W7', () => {
  it('creates the three files, .md5 last, and records them in the ledger', () => {
    const d = folder();
    const ledger = FigureLedger.at(null);
    const out = writeFigures(d, 'main', [fig('figures/main-figure0')], ledger);
    expect(out.refused).toEqual([]);
    expect(out.written).toEqual(['figures/main-figure0.dpth', 'figures/main-figure0.pdf', 'figures/main-figure0.md5']);
    expect(read(d, 'figures/main-figure0.pdf')).toBe('%PDF figure figures/main-figure0 v1');
    expect(tmpLeft(d)).toEqual([]);
  });

  it('replaces its own files, and only bytes that changed', () => {
    const d = folder();
    const ledger = FigureLedger.at(null);
    writeFigures(d, 'main', [fig('figures/a')], ledger);
    const out = writeFigures(d, 'main', [fig('figures/a', 2)], ledger);
    expect(out.refused).toEqual([]);
    expect(read(d, 'figures/a.pdf')).toContain('v2');
    // The same bytes again: nothing written.
    expect(writeFigures(d, 'main', [fig('figures/a', 2)], ledger).written).toEqual([]);
  });

  it('refuses a file it did not write, and writes nothing of that figure', () => {
    const d = folder();
    fs.writeFileSync(path.join(d, 'figures/a.pdf'), 'a figure pdflatex made');
    fs.writeFileSync(path.join(d, 'figures/a.md5'), 'old md5');
    const out = writeFigures(d, 'main', [fig('figures/a'), fig('figures/b')], FigureLedger.at(null));
    expect(out.refused).toEqual([{ file: 'figures/a.pdf', files: ['figures/a.pdf', 'figures/a.md5'], why: 'TeXforge did not write it', foreign: true }]);
    expect(read(d, 'figures/a.pdf')).toBe('a figure pdflatex made');
    expect(read(d, 'figures/a.md5')).toBe('old md5');
    expect(fs.existsSync(path.join(d, 'figures/a.dpth'))).toBe(false);
    expect(out.written).toContain('figures/b.pdf');
    const w = refusalMessage(out.refused[0]!);
    expect(w.message).toBe('TikZ figure files figures/a.pdf and figures/a.md5 not saved: TeXforge did not make the files already there');
    expect(w.help).toMatch(/Delete figures\/a\.pdf and figures\/a\.md5 once, and from then on TeXforge keeps them up to date/);
  });

  it('leaves a foreign file with exactly the bytes alone, and writes the rest', () => {
    const d = folder();
    const f = fig('figures/a');
    fs.writeFileSync(path.join(d, 'figures/a.md5'), f.md5);
    const out = writeFigures(d, 'main', [f], FigureLedger.at(null));
    expect(out.refused).toEqual([]);
    expect(out.written).toEqual(['figures/a.dpth', 'figures/a.pdf']);
  });

  it('refuses a link, a dangling link and a folder at the name', () => {
    const d = folder();
    const outside = path.join(scratch, `outside${n}.pdf`);
    fs.writeFileSync(outside, 'precious');
    fs.symlinkSync(outside, path.join(d, 'figures/a.pdf'));
    fs.symlinkSync(path.join(scratch, 'nowhere'), path.join(d, 'figures/b.pdf'));
    fs.mkdirSync(path.join(d, 'figures/c.pdf'));
    const out = writeFigures(d, 'main', [fig('figures/a'), fig('figures/b'), fig('figures/c')], FigureLedger.at(null));
    expect(out.refused.map((r) => r.file)).toEqual(['figures/a.pdf', 'figures/b.pdf', 'figures/c.pdf']);
    expect(out.written).toEqual([]);
    expect(fs.readFileSync(outside, 'latin1')).toBe('precious');
    expect(fs.existsSync(path.join(scratch, 'nowhere'))).toBe(false);
  });

  it('refuses a prefix folder that is missing, a link out of the project, or hidden', () => {
    const d = folder(['.hidden']);
    const away = path.join(scratch, `away${n}`);
    fs.mkdirSync(away);
    fs.symlinkSync(away, path.join(d, 'linked'));
    const out = writeFigures(d, 'main', [fig('missing/a'), fig('linked/a'), fig('.hidden/a')], FigureLedger.at(null));
    expect(out.refused.map((r) => r.why)).toEqual([
      expect.stringMatching(/does not exist/),
      expect.stringMatching(/leads out of the project/),
      expect.stringMatching(/name is not allowed/),
    ]);
    expect(fs.existsSync(path.join(d, 'missing'))).toBe(false);
    expect(fs.readdirSync(away)).toEqual([]);
    expect(fs.readdirSync(path.join(d, '.hidden'))).toEqual([]);
  });

  it('a link to a hidden folder inside the project is refused too', () => {
    const d = folder(['.cache']);
    fs.symlinkSync(path.join(d, '.cache'), path.join(d, 'figs'));
    const out = writeFigures(d, 'main', [fig('figs/a')], FigureLedger.at(null));
    expect(out.refused[0]!.why).toMatch(/hidden folder/);
  });

  it('a failure after the .pdf leaves the old .md5, and no temporary file', () => {
    const d = folder();
    const ledger = FigureLedger.at(null);
    writeFigures(d, 'main', [fig('figures/a')], ledger);
    const real = fs.renameSync;
    const spy = vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
      if (String(to).endsWith('.md5')) throw new Error('disk full');
      real(from, to);
    });
    try {
      const out = writeFigures(d, 'main', [fig('figures/a', 2)], ledger);
      expect(out.refused[0]!.why).toMatch(/disk full/);
    } finally {
      spy.mockRestore();
    }
    expect(read(d, 'figures/a.pdf')).toContain('v2');
    expect(read(d, 'figures/a.md5')).toBe('md5-figures/a-1');
    expect(tmpLeft(d)).toEqual([]);
  });

  it('the ledger goes by content: a moved project folder keeps its figures replaceable', () => {
    const file = path.join(scratch, `ledger${++n}.json`);
    const d = folder();
    writeFigures(d, 'main', [fig('figures/a')], FigureLedger.at(file));
    const moved = `${d}-moved`;
    fs.renameSync(d, moved);
    // Read back from its file, as another process would.
    const again = JSON.parse(fs.readFileSync(file, 'utf8')) as { entries: unknown[] };
    expect(again.entries.length).toBe(3);
    const out = writeFigures(moved, 'main', [fig('figures/a', 2)], FigureLedger.at(file));
    expect(out.refused).toEqual([]);
    expect(read(moved, 'figures/a.pdf')).toContain('v2');
  });

  it('letter case: a file whose name differs only in case is not replaced on a case-insensitive disk', () => {
    const d = folder();
    fs.writeFileSync(path.join(d, 'figures/plot.pdf'), 'mine');
    const insensitive = fs.existsSync(path.join(d, 'figures/PLOT.pdf'));
    const out = writeFigures(d, 'main', [fig('figures/PLOT')], FigureLedger.at(null));
    expect(read(d, 'figures/plot.pdf')).toBe('mine');
    if (insensitive) expect(out.refused[0]!.foreign).toBe(true);
  });

  it('refuses names TikZ\'s request rules refuse (W4)', () => {
    const d = folder();
    const out = writeFigures(d, 'main', [fig('../x'), fig('main'), fig('/abs/x')], FigureLedger.at(null));
    expect(out.refused.length).toBe(3);
    expect(out.written).toEqual([]);
  });
});
