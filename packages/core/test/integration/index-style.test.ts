// The main index's makeindex style in the session (docs/05 §7): the style imakeidx's options give
// (`\makeindex[options=-s mystyle]`), and the project's (BuildSettings.indexStyle, `[build]
// index-style` in .texforge.toml) in its place, with shell escape off (TeXforge's makeindex runs it,
// with the options imakeidx's warning names) and restricted (imakeidx runs makeindex itself, through
// shell escape). The `.ind` the session settles with is compared with TeX Live's, byte for byte,
// and the index page's text with the style's.
//
// Documents in fixtures/index-style: makeidx (no way to name a style in the document), imakeidx
// without options, imakeidx with `options=-s mystyle`. The references are made here, in a scratch
// copy, by TeX Live's pdflatex (whose imakeidx runs makeindex itself, as restricted shell escape
// allows) and makeindex. Skipped without a TeX Live.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as mupdf from 'mupdf';
import type { BuildSettings, PdfObject, SessionMessage } from '@texforge/protocol';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Session } from '../../src/session/session.ts';
import type { PdfObjectsOutput } from '../../src/objects/index.ts';
import { ClientView } from '../../src/conductor/oracle/compare.ts';
import { assemblePage } from '../../../preview/src/assemble/assemble.ts';

mupdf.setLog({ warning: () => {}, error: () => {} });

const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures/index-style');
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'tf-index-style-'));
process.env.TEXFORGE_DATA_DIR ??= path.join(scratch, 'data');
afterAll(() => fs.rmSync(scratch, { recursive: true, force: true }));

function which(cmd: string): string | null {
  try {
    return execFileSync('/usr/bin/which', [cmd], { encoding: 'utf8' }).trim() || null;
  } catch {
    return null;
  }
}
const pdflatex = which('pdflatex');
const makeindex = which('makeindex');

const DOCS = ['mkidx', 'imk-plain', 'imk-style'] as const;
type Doc = (typeof DOCS)[number];
const dec = new TextDecoder();

/** TeX Live's `.ind` files: `<doc>.ind` as pdflatex leaves it, and `<doc>.<style>.ind` from makeindex -s. */
const native = new Map<string, Buffer>();
function nativeInd(doc: Doc, style: string | null): Buffer {
  return native.get(`${doc}.${style ?? 'own'}`)!;
}

function textOf(doc: mupdf.Document, i: number): string {
  const p = doc.loadPage(i);
  const t = p.toStructuredText('').asText();
  p.destroy();
  return t;
}

interface Opened {
  session: Session;
  client: ClientView;
  quiet: () => Promise<void>;
  /** The generated `.ind`, as the session settled with it. */
  ind: () => Buffer | null;
  /** The text of every page the client holds. */
  text: () => string;
}

async function open(doc: Doc, shellEscape: BuildSettings['shellEscape'], indexStyle?: string): Promise<Opened> {
  const dir = fs.mkdtempSync(path.join(scratch, `${doc}-${shellEscape}-`));
  fs.cpSync(FIXTURES, dir, { recursive: true });
  const client = new ClientView();
  const shared = new Map<number, PdfObject>();
  const emit = (m: SessionMessage) => {
    client.receive(m);
    if (m.type === 'resources') for (const o of m.objects) shared.set(o.num, o);
  };
  const session = new Session({ emit, cacheDir: path.join(dir, '.cache') }, { autoRun: false });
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
  const settings: BuildSettings = { shellEscape, bibliography: 'none', date: { fixed: 1735732800 }, nativePrograms: false, ...(indexStyle ? { indexStyle } : {}) };
  session.receive({ type: 'open', root: dir, main: `${doc}.tex`, engine: 'pdflatex', settings });
  await quiet();
  return {
    session,
    client,
    quiet,
    ind: () => {
      const f = session.host!.vfs.generation.get(`/p/${doc}.ind`);
      return f ? Buffer.from(f.bytes) : null;
    },
    text: () =>
      client
        .currentBundles()
        .map((b) => {
          const d = mupdf.Document.openDocument(assemblePage(b.output as PdfObjectsOutput, (n) => shared.get(n)).bytes, 'application/pdf');
          const t = textOf(d, 0);
          d.destroy();
          return t;
        })
        .join('\n'),
  };
}

/** What each style puts after an entry on the index page. */
const ENTRY: Record<string, RegExp> = {
  own: /apple, 1\b/,
  mystyle: /apple \.[ .]*1\b/,
  'house.ist': /apple, page 1\b/,
};

describe.skipIf(!pdflatex || !makeindex)('the main index’s style: TeX Live’s .ind, with shell escape off and restricted', () => {
  beforeAll(() => {
    const ref = path.join(scratch, 'native');
    fs.cpSync(FIXTURES, ref, { recursive: true });
    for (const doc of DOCS) {
      // as TeX Live leaves it: imakeidx runs makeindex itself, with its options (shell_escape = p)
      execFileSync(pdflatex!, ['-interaction=nonstopmode', '-shell-restricted', `${doc}.tex`], { cwd: ref, stdio: 'ignore', timeout: 120_000 });
      if (doc === 'mkidx') execFileSync(makeindex!, [`${doc}.idx`], { cwd: ref, stdio: 'ignore' });
      native.set(`${doc}.own`, fs.readFileSync(path.join(ref, `${doc}.ind`)));
      // as a style given on the command line would make it (latexmk's $makeindex, a front end's setting)
      for (const style of ['mystyle', 'house.ist']) {
        execFileSync(makeindex!, ['-s', style, '-o', `${doc}.${style}.ind`, `${doc}.idx`], { cwd: ref, stdio: 'ignore' });
        native.set(`${doc}.${style}`, fs.readFileSync(path.join(ref, `${doc}.${style}.ind`)));
      }
    }
    // the reference itself: imakeidx's options did reach TeX Live's makeindex
    expect(native.get('imk-style.own')!.equals(native.get('imk-style.mystyle')!)).toBe(true);
    expect(native.get('imk-plain.own')!.equals(native.get('imk-plain.mystyle')!)).toBe(false);
  }, 300_000);

  // [document, shell escape, the project's style, the reference]
  const cases: Array<[Doc, BuildSettings['shellEscape'], string | undefined, string]> = [];
  for (const level of ['off', 'restricted'] as const) {
    cases.push(['mkidx', level, undefined, 'own'], ['imk-plain', level, undefined, 'own'], ['imk-style', level, undefined, 'mystyle']);
    cases.push(['mkidx', level, 'mystyle.ist', 'mystyle'], ['imk-plain', level, 'house.ist', 'house.ist'], ['imk-style', level, 'house.ist', 'house.ist']);
  }

  it.each(cases)('%s, shell escape %s, project style %s', { timeout: 300_000 }, async (doc, level, indexStyle, expected) => {
    const o = await open(doc, level, indexStyle);
    try {
      expect(o.client.phase).toBe('settled');
      expect(o.client.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
      const ind = o.ind();
      expect(ind, 'an .ind').not.toBeNull();
      const want = nativeInd(doc, expected === 'own' ? null : expected);
      expect(dec.decode(ind!)).toBe(dec.decode(want));
      expect(ind!.equals(want)).toBe(true);
      expect(o.text()).toMatch(ENTRY[expected === 'mystyle.ist' ? 'mystyle' : expected]!);
    } finally {
      o.session.dispose();
    }
  });

  it.each(['off', 'restricted'] as const)('shell escape %s: a project style that is nowhere: the document’s, and an error naming the file and the setting', { timeout: 300_000 }, async (level) => {
    const o = await open('imk-style', level, 'monstyle.ist');
    try {
      expect(o.client.phase).toBe('settled');
      expect(o.ind()!.equals(nativeInd('imk-style', 'mystyle'))).toBe(true);
      expect(o.text()).toMatch(ENTRY.mystyle!);
      const errors = o.client.diagnostics.filter((d) => d.severity === 'error');
      expect(errors).toHaveLength(1);
      expect(errors[0]!.message).toMatch(/index style monstyle\.ist \(\[build\] index-style in \.texforge\.toml\) is not in the project or the TeX trees/);
    } finally {
      o.session.dispose();
    }
  });

  it.each(['off', 'restricted'] as const)('shell escape %s: editing the project’s style runs makeindex again', { timeout: 300_000 }, async (level) => {
    const o = await open('imk-style', level, 'house.ist');
    try {
      expect(o.text()).toMatch(ENTRY['house.ist']!);
      const house = fs.readFileSync(path.join(FIXTURES, 'house.ist'), 'utf8');
      o.session.receive({ type: 'files', changes: [{ file: 'house.ist', version: 1, text: new TextEncoder().encode(house.replace('", page~"', '", folio~"')) }] });
      await o.quiet();
      expect(o.client.phase).toBe('settled');
      expect(dec.decode(o.ind()!)).toMatch(/\\item apple, folio~1/);
      expect(o.text()).toMatch(/apple, folio 1\b/);
    } finally {
      o.session.dispose();
    }
  });
});
