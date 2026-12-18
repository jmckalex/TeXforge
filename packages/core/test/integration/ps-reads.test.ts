// The latex route: a document's PostScript reads files (pst-geo `run`s its data files) in Ghostscript,
// as it could not with TeX Live's ps2pdf (dvips/ghostscript.ts `PdfReads`): a file beside it by a
// relative name, as the editor has it, and one in a TeX Live folder by its full path. The folder is
// the test's own TEXMFVAR, set before the distribution is opened. Nothing is written into either.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as mupdf from 'mupdf';
import { afterAll, describe, expect, it } from 'vitest';
import * as texdist from '@texforge/texdist';
import { defaultResources } from '../../src/host/resources.ts';
import type { SessionResources } from '../../src/host/resources.ts';
import { dvipsUnavailable } from '../../src/dvips/index.ts';
import { openSession } from './session-driver.ts';
import type { Opened } from './session-driver.ts';

const scratch = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tf-ps-reads-')));
afterAll(() => fs.rmSync(scratch, { recursive: true, force: true }));
const VAR = path.join(scratch, 'texmf-var');
process.env.TEXFORGE_DATA_DIR = path.join(scratch, 'data');
process.env.TEXMFVAR = VAR;

const base = defaultResources();
const resources: SessionResources = { ...base, dataDir: path.join(scratch, 'data') };
const ready = texdist.findTexLive(texdist.nodeHost()).kind === 'texlive' && dvipsUnavailable(base) === null;

const show = (word: string) => `/Helvetica findfont 12 scalefont setfont 0 -14 moveto (${word}) show\n`;
const errors = (o: Opened) => o.client.diagnostics.filter((d) => d.severity === 'error');

function text(bytes: Uint8Array): string {
  const doc = mupdf.Document.openDocument(bytes, 'application/pdf');
  try {
    const pg = doc.loadPage(0);
    const t = pg.toStructuredText('').asText();
    pg.destroy();
    return t;
  } finally {
    doc.destroy();
  }
}

describe.runIf(ready)('PostScript that reads files, on the latex route', () => {
  it("reads beside the document and in TeX Live's folders, writes nowhere; an edit to the file makes the page again", { timeout: 600_000 }, async () => {
    const data = path.join(VAR, 'data', 'geo');
    fs.mkdirSync(data, { recursive: true });
    fs.writeFileSync(path.join(data, 'coast.ps'), show('FROMTREE'));
    const dir = path.join(scratch, 'paper');
    fs.mkdirSync(path.join(dir, 'data'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'data', 'river.ps'), show('BESIDE'));
    const tryWrite = `{(made.txt) (w) file closefile} stopped pop`;
    fs.writeFileSync(
      path.join(dir, 'main.tex'),
      [
        '\\documentclass{article}',
        '\\usepackage{pstricks}',
        '\\begin{document}',
        'A map:',
        '\\begin{pspicture}(0,0)(4,2)\\psframe(0,0)(4,2)\\end{pspicture}',
        '',
        `\\special{" (data/river.ps) run}\\vspace{1cm}`,
        '',
        `\\special{" (${path.join(data, 'coast.ps')}) run}\\vspace{1cm}`,
        '',
        `\\special{" ${tryWrite}}`,
        '\\end{document}',
        '',
      ].join('\n'),
    );
    const o = await openSession(dir, { cacheDir: scratch, engine: 'latex', options: { resources } });
    try {
      expect(o.client.phase, JSON.stringify(errors(o))).toBe('settled');
      expect(errors(o)).toEqual([]);
      const t = text(o.client.current()[0]!.bytes);
      expect(t).toContain('BESIDE');
      expect(t).toContain('FROMTREE');
      expect(fs.readdirSync(dir).sort()).toEqual(['data', 'main.tex']);
      expect(fs.readdirSync(data)).toEqual(['coast.ps']);

      // The data file as the editor has it: the page is made again with it.
      const river = o.text('data/river.ps');
      o.edit('data/river.ps', river.indexOf('BESIDE'), river.indexOf('BESIDE') + 6, 'EDITED');
      await o.quiet();
      expect(text(o.client.current()[0]!.bytes)).toContain('EDITED');

      // The export reads them too.
      const to = path.join(scratch, 'out.pdf');
      const r = await o.request({ type: 'export', to, engine: 'wasm', id: 1 }, 'export', 1);
      expect(r.ok, JSON.stringify(r.diagnostics)).toBe(true);
      const e = text(new Uint8Array(fs.readFileSync(to)));
      expect(e).toContain('EDITED');
      expect(e).toContain('FROMTREE');
      expect(fs.readdirSync(dir).sort()).toEqual(['data', 'main.tex']);
    } finally {
      o.session.dispose();
    }
  });
});
