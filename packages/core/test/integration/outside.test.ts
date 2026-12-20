// Files outside the project (docs/03 "Files outside the project", BuildSettings.outside).
//
// The owner's case: a project whose bibliography is named by its full path,
// `\bibliography{/Users/<name>/Miscellaneous/Bibliography.bib}` with plainnat. With
// `outside: 'any'` (what the application and `tf` send by default) it settles as a native latexmk
// build: the pages' text, and the `.bbl` and `.blg` byte for byte (the `.blg` but for its first
// line, biblify's banner). Without the extension, through a climbing relative name, and with `~`
// (kpathsea expands it with HOME) the same. Editing the `.bib` in another program reruns BibTeX.
// A folder linked into the project typesets and follows edits to the linked file. Confined (a
// list): a file outside is not found and is reported once, the document still settles; allowed,
// it is read. A link out of the project is refused unless allowed. Nothing is written outside the
// project.
//
// Native builds run here, one at a time, in scratch folders. Skipped without latexmk.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import * as mupdf from 'mupdf';
import type { Diagnostic, OpenProject, PdfObject, SessionMessage } from '@texforge/protocol';
import { afterAll, describe, expect, it } from 'vitest';
import { Session } from '../../src/session/session.ts';
import type { SessionOptions } from '../../src/session/session.ts';
import type { PdfObjectsOutput } from '../../src/objects/index.ts';
import { ClientView } from '../../src/conductor/oracle/compare.ts';
import { assemblePage } from '../../../preview/src/assemble/assemble.ts';
import { which } from './session-driver.ts';

mupdf.setLog({ warning: () => {}, error: () => {} });

const NOW = 1735732800;
// Real paths: macOS's temporary folder is reached through the link /var → /private/var, and the
// native programs print the real one.
const scratch = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tf-outside-')));
process.env.TEXFORGE_DATA_DIR ??= path.join(scratch, 'data');
afterAll(() => fs.rmSync(scratch, { recursive: true, force: true }));
const latexmk = which('latexmk');
const dec = new TextDecoder('latin1');

const BIB = (title: string) => `@article{einstein1905,
  author  = {Albert Einstein},
  title   = {${title}},
  journal = {Annalen der Physik},
  volume  = {17},
  pages   = {891--921},
  year    = {1905}
}

@book{knuth1984,
  author    = {Donald E. Knuth},
  title     = {The {\\TeX}book},
  publisher = {Addison-Wesley},
  year      = {1984}
}
`;

const MAIN = (bib: string) => `\\documentclass{article}
\\usepackage{natbib}
\\begin{document}
Relativity \\citep{einstein1905}, and typesetting \\citet{knuth1984}.

\\bibliographystyle{plainnat}
\\bibliography{${bib}}
\\end{document}
`;

let n = 0;
/** A project folder and a folder elsewhere with the bibliography (fresh for each test). */
function world(bib: (elsewhere: string) => string, main = MAIN): { proj: string; elsewhere: string } {
  const base = path.join(scratch, `w${++n}`);
  const proj = path.join(base, 'paper');
  const elsewhere = path.join(base, 'Miscellaneous');
  fs.mkdirSync(proj, { recursive: true });
  fs.mkdirSync(elsewhere, { recursive: true });
  fs.writeFileSync(path.join(elsewhere, 'Bibliography.bib'), BIB('Zur Elektrodynamik bewegter K{\\"o}rper'));
  fs.writeFileSync(path.join(proj, 'main.tex'), main(bib(elsewhere)));
  return { proj, elsewhere };
}

function textOf(doc: mupdf.Document, i: number): string {
  const p = doc.loadPage(i);
  const t = p.toStructuredText('').asText();
  p.destroy();
  return t;
}

const biber = which('biber');

/** biblify's `.blg` is native BibTeX's byte for byte but for the first line, its banner, which
 *  names biblify (engines/patches/biblify/0007). */
function expectBlg(ours: string | null, theirs: string): void {
  const [a, ...aRest] = (ours ?? '').split('\n');
  const [b, ...bRest] = theirs.split('\n');
  expect(a).toBe('This is biblify, compatible with BibTeX 0.99d');
  expect(b).toMatch(/^This is BibTeX, Version 0\.99d/);
  expect(aRest.join('\n')).toBe(bRest.join('\n'));
}

/** A native latexmk build of a copy of `proj` (the dates fixed as the session fixes them). */
function native(proj: string, env: Record<string, string> = {}): { texts: string[]; bbl: string; blg: string } {
  const dir = `${proj}-native`;
  fs.cpSync(proj, dir, { recursive: true, verbatimSymlinks: true });
  execFileSync(latexmk!, ['-pdf', '-interaction=nonstopmode', 'main.tex'], {
    cwd: dir,
    env: { ...process.env, SOURCE_DATE_EPOCH: String(NOW), FORCE_SOURCE_DATE: '1', TZ: 'UTC', ...env },
    stdio: 'ignore',
    timeout: 300_000,
  });
  const doc = mupdf.Document.openDocument(fs.readFileSync(path.join(dir, 'main.pdf')), 'application/pdf');
  const texts: string[] = [];
  for (let i = 0; i < doc.countPages(); i++) texts.push(textOf(doc, i));
  doc.destroy();
  const r = (x: string) => fs.readFileSync(path.join(dir, `main.${x}`), 'latin1');
  return { texts, bbl: r('bbl'), blg: r('blg') };
}

interface Opened {
  session: Session;
  client: ClientView;
  diagnostics: () => Diagnostic[];
  quiet: () => Promise<void>;
  texts: () => string[];
  generated: (name: string) => string | null;
  /** Wait for the watcher to report a change, then settle. */
  changed: () => Promise<void>;
  /** Send a change to a project file (the editor's buffer). */
  edit: (file: string, text: string) => void;
}

async function open(proj: string, outside: OpenProject['settings']['outside'], options: SessionOptions = {}, extra: Partial<OpenProject['settings']> = {}): Promise<Opened> {
  const client = new ClientView();
  const shared = new Map<number, PdfObject>();
  let diags: Diagnostic[] = [];
  const emit = (m: SessionMessage) => {
    client.receive(m);
    if (m.type === 'resources') for (const o of m.objects) shared.set(o.num, o);
    if (m.type === 'diagnostics') diags = m.items;
  };
  const session = new Session({ emit, cacheDir: scratch }, { autoRun: false, ...options });
  const quiet = async () => {
    for (let i = 0; ; i++) {
      if (i % 100 === 99) await new Promise((res) => setImmediate(res));
      const s = await session.step();
      if (s.busy) continue;
      if (s.wakeAt !== undefined) {
        await new Promise((res) => setTimeout(res, Math.max(0, s.wakeAt! - session.clock.now())));
        continue;
      }
      return;
    }
  };
  const settings: OpenProject['settings'] = { shellEscape: 'off', bibliography: 'auto', date: { fixed: NOW }, ...extra };
  if (outside !== undefined) settings.outside = outside;
  session.receive({ type: 'open', root: proj, main: 'main.tex', engine: 'pdflatex', settings });
  await quiet();
  const versions = new Map<string, number>();
  return {
    session,
    client,
    diagnostics: () => diags,
    quiet,
    texts: () =>
      client.currentBundles().map((b) => {
        const doc = mupdf.Document.openDocument(assemblePage(b.output as PdfObjectsOutput, (k) => shared.get(k)).bytes, 'application/pdf');
        const t = textOf(doc, 0);
        doc.destroy();
        return t;
      }),
    generated: (name) => {
      const c = session.host!.vfs.generation.get(`/p/${name}`);
      return c ? dec.decode(c.bytes) : null;
    },
    changed: async () => {
      const t0 = Date.now();
      while (session.conductor!.pendingChanges === 0) {
        if (Date.now() - t0 > 5000) throw new Error('the watcher reported nothing within 5 s');
        await new Promise((res) => setTimeout(res, 10));
      }
      await quiet();
    },
    edit: (file, text) => {
      const v = (versions.get(file) ?? 0) + 1;
      versions.set(file, v);
      client.sentChange();
      session.receive({ type: 'files', changes: [{ file, version: v, text: new TextEncoder().encode(text) }] });
    },
  };
}

const outsideDiags = (o: Opened) => o.diagnostics().filter((d) => d.needs === 'outside-file');

/** A small PNG with an alpha channel (pdfTeX decodes it with libpng). */
function png(width = 6, height = 4): Uint8Array {
  const crc = (b: Uint8Array) => {
    let c = ~0;
    for (const x of b) {
      c ^= x;
      for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
    }
    return ~c >>> 0;
  };
  const chunk = (type: string, data: Uint8Array) => {
    const out = Buffer.alloc(12 + data.length);
    out.writeUInt32BE(data.length, 0);
    out.write(type, 4, 'latin1');
    out.set(data, 8);
    out.writeUInt32BE(crc(out.subarray(4, 8 + data.length)), 8 + data.length);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(height, 4);
  head.set([8, 6, 0, 0, 0], 8); // 8 bits, RGBA
  const rows = Buffer.alloc(height * (1 + 4 * width));
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) rows.set([200, 30 * x, 40 * y, 128 + 20 * x], y * (1 + 4 * width) + 1 + 4 * x);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', head), chunk('IDAT', zlib.deflateSync(rows)), chunk('IEND', new Uint8Array())]);
}

// A file that lies directly in a folder above the project, beside the folder that leads down to
// it: a letterhead's picture two folders up, named by its full path, and a preamble reached by
// `../..`. (Such an entry was once mounted in the engine as a directory, whatever it was: the
// picture was found and could not be read, "libpng: internal error".)
describe('outside: files directly in the folders above the project', () => {
  function letters(): { top: string; mid: string; proj: string } {
    const top = path.join(scratch, `w${++n}`, 'Letters');
    const mid = path.join(top, 'Undergraduate');
    const proj = path.join(mid, 'A Student');
    fs.mkdirSync(proj, { recursive: true });
    fs.writeFileSync(path.join(top, 'logo.png'), png());
    fs.writeFileSync(path.join(top, 'preamble.tex'), '\\newcommand{\\greeting}{Hello from two folders up}\n');
    return { top, mid, proj };
  }
  const doc = (top: string) =>
    `\\documentclass{article}\n\\usepackage{graphicx}\n\\input{../../preamble}\n\\begin{document}\n\\greeting.\n\n` +
    `\\includegraphics[width=1cm]{${top}/logo.png} \\includegraphics[width=1cm]{../../logo.png}\n\n` +
    `\\IfFileExists{../later.tex}{\\input{../later.tex}}{Nothing yet.}\n\\end{document}\n`;

  it("'any': a picture by its full path and by ../.., a preamble by ../..; a file made there later is found", { timeout: 300_000 }, async () => {
    const { top, mid, proj } = letters();
    fs.writeFileSync(path.join(proj, 'main.tex'), doc(top));
    const o = await open(proj, 'any', { watchOutside: { pollMs: 200 } });
    try {
      expect(o.session.conductor!.phase).toBe('settled');
      expect(o.diagnostics().filter((d) => d.severity === 'error')).toEqual([]);
      expect(o.texts().join('\n')).toContain('Hello from two folders up.');
      // the text after the pictures: the run did not stop at either of them
      expect(o.texts().join('\n')).toContain('Nothing yet.');
      fs.writeFileSync(path.join(mid, 'later.tex'), 'Made after the engine started.\n');
      await o.changed();
      expect(o.texts().join('\n')).toContain('Made after the engine started.');
    } finally {
      o.session.dispose();
    }
  });

  it('confined: not found and reported without a grant; read with the folder allowed', { timeout: 300_000 }, async () => {
    const { top, proj } = letters();
    const guarded = `\\documentclass{article}\n\\begin{document}\n\\IfFileExists{../../preamble.tex}{\\input{../../preamble}\\greeting.}{No preamble.}\n\\end{document}\n`;
    fs.writeFileSync(path.join(proj, 'main.tex'), guarded);
    const c = await open(proj, []);
    try {
      expect(c.session.conductor!.phase).toBe('settled');
      expect(c.texts().join('\n')).toContain('No preamble.');
      expect(outsideDiags(c).map((d) => d.message)).toEqual([expect.stringContaining(path.join(top, 'preamble.tex'))]);
    } finally {
      c.session.dispose();
    }
    const g = await open(proj, [top]);
    try {
      expect(g.texts().join('\n')).toContain('Hello from two folders up.');
      expect(outsideDiags(g)).toEqual([]);
    } finally {
      g.session.dispose();
    }
  });
});

describe.skipIf(!latexmk)("outside: 'any' (the default the application sends)", () => {
  it.each([
    ['the full path with the extension (the owner’s spelling)', (e: string) => `${e}/Bibliography.bib`],
    ['the full path without the extension', (e: string) => `${e}/Bibliography`],
    ['a relative name that climbs out of the project', () => '../Miscellaneous/Bibliography'],
  ])('%s: settles as native latexmk; .bbl and .blg byte for byte; an edit of the .bib in another program updates the citation', { timeout: 300_000 }, async (_label, bib) => {
    const { proj, elsewhere } = world(bib);
    const nat = native(proj);
    const o = await open(proj, 'any', { watchOutside: { pollMs: 200 } });
    try {
      expect(o.session.conductor!.phase).toBe('settled');
      expect(outsideDiags(o)).toEqual([]);
      expect(o.generated('main.bbl')).toBe(nat.bbl);
      expectBlg(o.generated('main.blg'), nat.blg);
      const texts = o.texts();
      expect(texts.length).toBe(nat.texts.length);
      texts.forEach((t, i) => expect(t, `page ${i + 1}`).toBe(nat.texts[i]));
      expect(texts.join('\n')).toMatch(/Einstein \[1905\]|Einstein, 1905/);
      expect(texts.join('\n')).toMatch(/Zur elektrodynamik/i);

      // Another program saves the .bib as editors do: a temporary file renamed over the old one.
      const bibPath = path.join(elsewhere, 'Bibliography.bib');
      fs.writeFileSync(`${bibPath}.tmp`, BIB('On the Electrodynamics of Moving Bodies'));
      fs.renameSync(`${bibPath}.tmp`, bibPath);
      await o.changed();
      expect(o.session.conductor!.phase).toBe('settled');
      const after = o.texts().join('\n');
      expect(after).toMatch(/On the electrodynamics/i);
      expect(after).not.toMatch(/Zur elektrodynamik/i);
      expect(o.generated('main.bbl')).toMatch(/On the electrodynamics/i);
    } finally {
      o.session.dispose();
    }
  });

  it('a leading ~ (kpathsea expands it with HOME), in \\input and \\bibliography: as native latexmk', { timeout: 300_000 }, async () => {
    const { proj, elsewhere } = world(() => '~/Miscellaneous/Bibliography');
    const home = path.dirname(elsewhere);
    fs.writeFileSync(path.join(elsewhere, 'part.tex'), 'A part kept at home.\n');
    const main = fs.readFileSync(path.join(proj, 'main.tex'), 'latin1').replace('\\begin{document}\n', '\\begin{document}\n\\input{~/Miscellaneous/part}\n');
    fs.writeFileSync(path.join(proj, 'main.tex'), main);
    const saved = process.env.HOME;
    process.env.HOME = home;
    try {
      const nat = native(proj, { HOME: home });
      const o = await open(proj, 'any');
      try {
        expect(o.session.conductor!.phase).toBe('settled');
        const texts = o.texts();
        expect(texts.join('\n')).toContain('A part kept at home.');
        expect(texts).toEqual(nat.texts);
        expect(o.generated('main.bbl')).toBe(nat.bbl);
        expectBlg(o.generated('main.blg'), nat.blg);
      } finally {
        o.session.dispose();
      }
    } finally {
      process.env.HOME = saved;
    }
  });

  it('a folder linked into the project typesets and follows edits to the linked file', { timeout: 300_000 }, async () => {
    const base = path.join(scratch, `link${++n}`);
    const proj = path.join(base, 'paper');
    const shared = path.join(base, 'shared-macros');
    fs.mkdirSync(proj, { recursive: true });
    fs.mkdirSync(shared, { recursive: true });
    fs.writeFileSync(path.join(shared, 'macros.tex'), '\\newcommand{\\greeting}{Hello from the linked folder}\n');
    fs.symlinkSync(shared, path.join(proj, 'shared'));
    fs.writeFileSync(path.join(proj, 'main.tex'), '\\documentclass{article}\n\\input{shared/macros}\n\\begin{document}\n\\greeting.\n\\end{document}\n');
    const o = await open(proj, 'any', { watchOutside: { pollMs: 200 } });
    try {
      expect(o.session.conductor!.phase).toBe('settled');
      expect(o.texts().join('\n')).toContain('Hello from the linked folder');
      expect(o.session.host!.vfs.watched().map((w) => w.path)).toContain('/p/shared/macros.tex');
      fs.writeFileSync(path.join(shared, 'macros.tex'), '\\newcommand{\\greeting}{Changed in another program}\n');
      await o.changed();
      expect(o.texts().join('\n')).toContain('Changed in another program');

      // The link given another target is a change too.
      const other = path.join(base, 'other-macros');
      fs.mkdirSync(other);
      fs.writeFileSync(path.join(other, 'macros.tex'), '\\newcommand{\\greeting}{The link points elsewhere}\n');
      fs.unlinkSync(path.join(proj, 'shared'));
      fs.symlinkSync(other, path.join(proj, 'shared'));
      await o.changed();
      expect(o.texts().join('\n')).toContain('The link points elsewhere');
    } finally {
      o.session.dispose();
    }
  });

  it('a removed outside file is not found, and found again when it comes back; the watcher survives', { timeout: 300_000 }, async () => {
    const { proj, elsewhere } = world(() => '', () => '');
    const inc = path.join(elsewhere, 'part.tex');
    fs.writeFileSync(inc, 'Text from outside.\n');
    fs.writeFileSync(path.join(proj, 'main.tex'), `\\documentclass{article}\n\\begin{document}\n\\IfFileExists{${inc}}{\\input{${inc}}}{No part.}\n\\end{document}\n`);
    const o = await open(proj, 'any', { watchOutside: { pollMs: 200 } });
    try {
      expect(o.texts().join('\n')).toContain('Text from outside.');
      fs.unlinkSync(inc);
      await o.changed();
      expect(o.texts().join('\n')).toContain('No part.');
      fs.writeFileSync(inc, 'Back again.\n');
      await o.changed();
      expect(o.texts().join('\n')).toContain('Back again.');
    } finally {
      o.session.dispose();
    }
  });

  it('nothing is written outside the project: \\openout to an absolute path stops the run as natively; through a link out it stays in the session', { timeout: 300_000 }, async () => {
    const base = path.join(scratch, `write${++n}`);
    const proj = path.join(base, 'paper');
    const out = path.join(base, 'out');
    fs.mkdirSync(proj, { recursive: true });
    fs.mkdirSync(out, { recursive: true });
    fs.symlinkSync(out, path.join(proj, 'linked'));
    const doc = (name: string) =>
      `\\documentclass{article}\n\\newwrite\\a\n\\immediate\\openout\\a=${name}\n\\immediate\\write\\a{written}\n\\immediate\\closeout\\a\n\\begin{document}\nWritten.\n\\end{document}\n`;
    // An absolute name: refused (TeX Live's openout_any = p, as in TeXforge's texmf.cnf), and TeX in
    // nonstop mode gives up at "I can't write on file", as a native pdflatex does.
    fs.writeFileSync(path.join(proj, 'main.tex'), doc(`${out}/abs.tex`));
    const o = await open(proj, 'any');
    try {
      expect(o.session.conductor!.phase).toBe('failed');
      const log = dec.decode(o.session.host!.vfs.overlayFile('/p/main.log') ?? new Uint8Array());
      expect(log).toContain(`! I can't write on file \`${out}/abs.tex'.`);
      expect(fs.readdirSync(out)).toEqual([]);
    } finally {
      o.session.dispose();
    }
    const nat = path.join(base, 'native');
    fs.mkdirSync(nat);
    fs.writeFileSync(path.join(nat, 'main.tex'), doc(`${out}/abs.tex`));
    let nativeLog = '';
    try {
      execFileSync('pdflatex', ['-interaction=nonstopmode', 'main.tex'], { cwd: nat, stdio: 'ignore', timeout: 120_000 });
    } catch {
      nativeLog = fs.readFileSync(path.join(nat, 'main.log'), 'latin1');
    }
    // A native log wraps at 79 columns.
    expect(nativeLog.replace(/\n/g, '')).toContain(`! I can't write on file \`${out}/abs.tex'.`);
    expect(fs.readdirSync(out)).toEqual([]);

    // Through a link out of the project: TeX writes, into the session's overlay; the disk is not touched.
    fs.writeFileSync(path.join(proj, 'main.tex'), doc('linked/rel.tex'));
    const l = await open(proj, 'any');
    try {
      expect(l.session.conductor!.phase).toBe('settled');
      expect(dec.decode(l.session.host!.vfs.overlayFile('/p/linked/rel.tex') ?? new Uint8Array())).toBe('written\n');
      expect(fs.readdirSync(out)).toEqual([]);
    } finally {
      l.session.dispose();
    }
  });
});

describe.skipIf(!latexmk)('outside: a list (confined)', () => {
  it('without a grant: one outside-file diagnostic, citations unresolved, settled; with the grant: as native', { timeout: 300_000 }, async () => {
    const { proj, elsewhere } = world((e) => `${e}/Bibliography.bib`);
    const bib = path.join(elsewhere, 'Bibliography.bib');
    const o = await open(proj, []);
    try {
      expect(o.session.conductor!.phase).toBe('settled');
      const d = outsideDiags(o);
      expect(d).toHaveLength(1);
      // Kind 'tool': BibTeX asked for it (an `outside-file` the engine asks for is of kind 'file').
      expect(d[0]).toMatchObject({ severity: 'warning', kind: 'tool', needs: 'outside-file', path: bib });
      expect(d[0]!.message).toContain('outside the project folder');
      expect(o.texts().join('\n')).toContain('Relativity [?]');
    } finally {
      o.session.dispose();
    }
    for (const grant of [bib, elsewhere]) {
      const g = await open(proj, [grant]);
      try {
        expect(g.session.conductor!.phase).toBe('settled');
        expect(outsideDiags(g)).toEqual([]);
        expect(g.texts().join('\n')).toMatch(/Zur elektrodynamik/i);
      } finally {
        g.session.dispose();
      }
    }
  });

  it('a relative name that climbs out, and \\input of an outside file: reported once each, by real path', { timeout: 300_000 }, async () => {
    const { proj, elsewhere } = world(() => '../Miscellaneous/Bibliography');
    fs.writeFileSync(path.join(elsewhere, 'part.tex'), 'Outside part.\n');
    const main = fs.readFileSync(path.join(proj, 'main.tex'), 'latin1').replace('\\begin{document}\n', `\\begin{document}\n\\InputIfFileExists{${elsewhere}/part}{}{}\\InputIfFileExists{../Miscellaneous/part}{}{}\n`);
    fs.writeFileSync(path.join(proj, 'main.tex'), main);
    const o = await open(proj, undefined);
    try {
      expect(o.session.conductor!.phase).toBe('settled');
      const paths = outsideDiags(o).map((d) => d.path).sort();
      expect(paths).toEqual([path.join(elsewhere, 'Bibliography.bib'), path.join(elsewhere, 'part.tex')]);
    } finally {
      o.session.dispose();
    }
  });

  it('a link out of the project is not followed unless allowed; a link inside an allowed folder that leads out of it is not', { timeout: 300_000 }, async () => {
    const base = path.join(scratch, `clink${++n}`);
    const proj = path.join(base, 'paper');
    const shared = path.join(base, 'shared');
    const secret = path.join(base, 'secret');
    for (const d of [proj, shared, secret]) fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(shared, 'macros.tex'), '\\def\\greeting{Linked}\n');
    fs.writeFileSync(path.join(secret, 'key.tex'), '\\def\\key{Secret}\n');
    fs.symlinkSync(secret, path.join(shared, 'escape'));
    fs.symlinkSync(shared, path.join(proj, 'shared'));
    fs.writeFileSync(
      path.join(proj, 'main.tex'),
      '\\documentclass{article}\n\\def\\greeting{Unlinked}\\def\\key{Unkeyed}\n\\begin{document}\n\\InputIfFileExists{shared/macros}{}{}\\InputIfFileExists{shared/escape/key}{}{}\\greeting{} \\key.\n\\end{document}\n',
    );
    const o = await open(proj, []);
    try {
      expect(o.texts().join('\n')).toContain('Unlinked Unkeyed.');
      expect(outsideDiags(o).map((d) => d.path).sort()).toEqual([path.join(secret, 'key.tex'), path.join(shared, 'macros.tex')]);
    } finally {
      o.session.dispose();
    }
    const g = await open(proj, [shared]);
    try {
      expect(g.texts().join('\n')).toContain('Linked Unkeyed.');
      expect(outsideDiags(g).map((d) => d.path)).toEqual([path.join(secret, 'key.tex')]);
    } finally {
      g.session.dispose();
    }
  });
});

describe.skipIf(!latexmk)('TEXMFHOME (kpathsea’s, the environment first)', () => {
  it('a .sty and a .bib there are found, as natively; a file added later is found after the miss', { timeout: 300_000 }, async () => {
    const home = path.join(scratch, `texmfhome${++n}`);
    fs.mkdirSync(path.join(home, 'tex/latex/mine'), { recursive: true });
    fs.mkdirSync(path.join(home, 'bibtex/bib/mine'), { recursive: true });
    fs.writeFileSync(path.join(home, 'tex/latex/mine/mine.sty'), '\\ProvidesPackage{mine}\n\\newcommand{\\minegreeting}{Greetings from TEXMFHOME}\n');
    fs.writeFileSync(path.join(home, 'bibtex/bib/mine/mine.bib'), '@book{homebook, author = {Home Author}, title = {A Book Kept at Home}, publisher = {Self}, year = {2020}}\n');
    const proj = path.join(scratch, `homeproj${n}`);
    fs.mkdirSync(proj);
    const doc = (pkg: string) => `\\documentclass{article}\n\\usepackage{${pkg}}\n\\begin{document}\n\\minegreeting. \\cite{homebook}\n\\bibliographystyle{plain}\n\\bibliography{mine}\n\\end{document}\n`;
    fs.writeFileSync(path.join(proj, 'main.tex'), doc('mine'));
    const saved = process.env.TEXMFHOME;
    process.env.TEXMFHOME = home;
    try {
      const nat = native(proj, { TEXMFHOME: home });
      const o = await open(proj, 'any');
      try {
        expect(o.session.distribution!.treeSet.trees.find((t) => t.role === 'home')?.hostPath).toBe(home);
        expect(o.session.conductor!.phase).toBe('settled');
        const texts = o.texts();
        expect(texts.join('\n')).toContain('Greetings from TEXMFHOME');
        expect(texts.join('\n')).toContain('A Book Kept at Home');
        expect(texts).toEqual(nat.texts);
        expect(o.generated('main.bbl')).toBe(nat.bbl);

        // A package put in TEXMFHOME while the project is open, then used: the miss sends the
        // session to look again (TEXMFHOME has no ls-R), and it starts again with it.
        fs.mkdirSync(path.join(home, 'tex/latex/later'));
        fs.writeFileSync(path.join(home, 'tex/latex/later/later.sty'), '\\ProvidesPackage{later}\n\\newcommand{\\minegreeting}{Added while open}\n');
        await new Promise((res) => setTimeout(res, 2100)); // past the check's two-second spacing
        o.edit('main.tex', doc('later'));
        await o.quiet();
        await o.quiet();
        expect(o.texts().join('\n')).toContain('Added while open');
      } finally {
        o.session.dispose();
      }
    } finally {
      if (saved === undefined) delete process.env.TEXMFHOME;
      else process.env.TEXMFHOME = saved;
    }
  });
});

// biblatex with biber, a native program, in a project allowed to run it: data sources named by
// their full path, by `~`, by a climbing name and through a linked folder.
const BIBER_MAIN = (abs: string) => `\\documentclass{article}
\\usepackage[backend=biber]{biblatex}
\\addbibresource{${abs}}
\\addbibresource{../refs/rel.bib}
\\addbibresource{shared/linked.bib}
\\addbibresource{~/refs/home.bib}
\\begin{document}
\\cite{einstein1905} \\cite{relb} \\cite{linked} \\cite{homeb}
\\printbibliography
\\end{document}
`;
const ONE = (key: string, author: string, title: string) => `@book{${key}, author = {${author}}, title = {${title}}, publisher = {P}, year = {2010}}\n`;

/** base/paper (the project, `shared` → base/lib), base/refs (all.bib, rel.bib, home.bib), base/lib/linked.bib; HOME is base. */
function biberWorld(): { base: string; proj: string; abs: string } {
  const base = path.join(scratch, `b${++n}`);
  const proj = path.join(base, 'paper');
  for (const d of ['paper', 'refs', 'lib']) fs.mkdirSync(path.join(base, d), { recursive: true });
  const abs = path.join(base, 'refs', 'all.bib');
  fs.writeFileSync(abs, BIB('Zur Elektrodynamik bewegter K{\\"o}rper'));
  fs.writeFileSync(path.join(base, 'refs', 'rel.bib'), ONE('relb', 'Rel Ative', 'Climbing Up'));
  fs.writeFileSync(path.join(base, 'refs', 'home.bib'), ONE('homeb', 'Hilda Home', 'Kept at Home'));
  fs.writeFileSync(path.join(base, 'lib', 'linked.bib'), ONE('linked', 'Linda Linker', 'Linked Sources'));
  fs.symlinkSync(path.join(base, 'lib'), path.join(proj, 'shared'));
  fs.writeFileSync(path.join(proj, 'main.tex'), BIBER_MAIN(abs));
  return { base, proj, abs };
}

async function withHome<T>(home: string, f: () => Promise<T>): Promise<T> {
  const saved = process.env.HOME;
  process.env.HOME = home;
  try {
    return await f();
  } finally {
    process.env.HOME = saved;
  }
}

describe.skipIf(!latexmk || !biber)('biber and data sources outside the project', () => {
  it("'any': a full path, ~, a climbing name and a linked .bib: .bbl and pages as native latexmk; edits elsewhere followed", { timeout: 300_000 }, async () => {
    const { base, proj, abs } = biberWorld();
    await withHome(base, async () => {
      const nat = native(proj, { HOME: base });
      const o = await open(proj, 'any', { watchOutside: { pollMs: 200 } }, { nativePrograms: true });
      try {
        expect(o.session.conductor!.phase).toBe('settled');
        expect(outsideDiags(o)).toEqual([]);
        expect(o.generated('main.bbl')).toBe(nat.bbl);
        const texts = o.texts();
        expect(texts).toEqual(nat.texts);
        for (const t of [/Zur Elektrodynamik/i, /Climbing Up/, /Linked Sources/, /Kept at Home/]) expect(texts.join('\n')).toMatch(t);
        // The log names the sources as the document does, not the stand-ins biber was given.
        const blg = o.generated('main.blg')!;
        expect(blg).toContain(`Found BibTeX data source '${abs}'`);
        expect(blg).toContain("Found BibTeX data source '../refs/rel.bib'");
        expect(blg).not.toContain('.tf-outside');

        // Saved elsewhere by rename: the full-path source, then the one through the link.
        fs.writeFileSync(`${abs}.tmp`, BIB('On the Electrodynamics of Moving Bodies'));
        fs.renameSync(`${abs}.tmp`, abs);
        await o.changed();
        expect(o.session.conductor!.phase).toBe('settled');
        expect(o.texts().join('\n')).toMatch(/On the electrodynamics/i);
        expect(o.generated('main.bbl')).toMatch(/On the Electrodynamics/);
        const linked = path.join(base, 'lib', 'linked.bib');
        fs.writeFileSync(`${linked}.tmp`, ONE('linked', 'Linda Linker', 'Sources Relinked'));
        fs.renameSync(`${linked}.tmp`, linked);
        await o.changed();
        expect(o.texts().join('\n')).toMatch(/Sources Relinked/);
        expect(o.texts().join('\n')).not.toMatch(/Linked Sources/);
      } finally {
        o.session.dispose();
      }
    });
  });

  it('confined: each source outside reported once by real path (kind tool), citations unresolved, settles; allowed, all found', { timeout: 300_000 }, async () => {
    const { base, proj, abs } = biberWorld();
    await withHome(base, async () => {
      const o = await open(proj, [], {}, { nativePrograms: true });
      try {
        expect(o.session.conductor!.phase).toBe('settled');
        const d = outsideDiags(o);
        expect(d.map((x) => x.path).sort()).toEqual([abs, path.join(base, 'refs', 'rel.bib'), path.join(base, 'refs', 'home.bib'), path.join(base, 'lib', 'linked.bib')].sort());
        for (const x of d) expect(x).toMatchObject({ severity: 'warning', kind: 'tool', needs: 'outside-file' });
        const t = o.texts().join('\n');
        expect(t).not.toMatch(/Climbing Up|Linked Sources|Kept at Home|Elektrodynamik/i);
        expect(t).toMatch(/einstein1905/);
      } finally {
        o.session.dispose();
      }
      const g = await open(proj, [path.join(base, 'refs'), path.join(base, 'lib')], {}, { nativePrograms: true });
      try {
        expect(g.session.conductor!.phase).toBe('settled');
        expect(outsideDiags(g)).toEqual([]);
        for (const t of [/Zur Elektrodynamik/i, /Climbing Up/, /Linked Sources/, /Kept at Home/]) expect(g.texts().join('\n')).toMatch(t);
      } finally {
        g.session.dispose();
      }
    });
  });
});
