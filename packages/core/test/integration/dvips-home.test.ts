// The latex route and dvips's own configuration in the home folder (`~/.dvipsrc`): dvips asks
// after it on every page, the converter answers that question ahead of the worker once two pages
// have asked it (dvips/converter.ts `ToWorker.pre`), and a page made so still depends on it.
// The file is made after the document is open: the session is told (as its watcher would), and
// every page is made again, the same bytes as a fresh session's with the file there.
//
// HOME is a scratch folder for this file's process (set before the session and its converter
// start). Needs the session's own converter and a pdfTeX that hands its DVI pages over.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { engineHandsDvi } from '../../src/host/engines.ts';
import { defaultResources } from '../../src/host/resources.ts';
import { DvipsConverter, dvipsUnavailable } from '../../src/dvips/index.ts';
import type { DvipsFactory } from '../../src/session/dvips-route.ts';
import { openSession } from './session-driver.ts';

const base = defaultResources();
const ready = fs.existsSync(path.join(base.engineDir, 'tfpdftex.wasm')) && engineHandsDvi(base.engineDir) && dvipsUnavailable(base) === null;
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'tf-dvips-home-'));
const home = path.join(scratch, 'home');
fs.mkdirSync(home);
const realHome = process.env.HOME;
process.env.HOME = home;
afterAll(() => {
  process.env.HOME = realHome;
  fs.rmSync(scratch, { recursive: true, force: true });
});

const MAIN = `\\documentclass{article}
\\usepackage{pstricks}
\\begin{document}
${[1, 2, 3, 4, 5].map((i) => `Page ${i}.\n\n\\begin{pspicture}(0,0)(4,2)\\pscircle[fillstyle=solid,fillcolor=red](2,1){0.${i + 2}}\\end{pspicture}\n\\newpage`).join('\n')}
\\end{document}
`;

/** Files outside the project read as the application has them read by default. */
const SETTINGS = { outside: 'any', shellEscape: 'restricted' } as const;

function project(name: string): string {
  const dir = path.join(scratch, name);
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, 'main.tex'), MAIN);
  return dir;
}

describe.skipIf(!ready)('the latex route and ~/.dvipsrc', () => {
  it('a page answered ahead still depends on it: made after the document opened, every page is made again', { timeout: 900_000 }, async () => {
    expect(os.homedir()).toBe(home);
    // one worker: the pages convert one after another, so the later ones are answered ahead
    let conv: DvipsConverter | null = null;
    let made = 0;
    const dvips: DvipsFactory = ({ resources, tree, prefer }) => {
      const c = (conv = new DvipsConverter({ resources, tree, prefer, workers: 1 }));
      return { page: async (r) => {
        const out = await c.page(r);
        if (out.status !== 'cancelled') made++;
        return out;
      }, document: (r) => c.document({ ...r, plain: true }), prepare: () => c.prepare(), close: () => c.close() };
    };
    const o = await openSession(project('a'), { cacheDir: scratch, engine: 'latex', options: { resources: base, dvips, watchOutside: false }, settings: SETTINGS });
    try {
      expect(o.client.phase).toBe('settled');
      expect(conv!.counts.preAnswered).toBeGreaterThan(0);
      // two passes, each page made once: what the first pass made stands (main.aux appearing changes nothing)
      expect(made).toBe(5);
      const before = o.client.current().map((p) => Buffer.from(p.bytes));
      expect(before.length).toBe(5);
      const host = o.session.host!;
      const rc = path.join(home, '.dvipsrc');
      const looked = host.vfs.watched().filter((w) => w.host === rc);
      expect(looked.length, JSON.stringify(host.vfs.watched().map((w) => w.host).slice(0, 20))).toBeGreaterThan(0);
      // dvips's offset option moves everything on the page
      fs.writeFileSync(rc, 'O 30pt,40pt\n');
      expect(o.session.outsideChanged(looked.map((w) => w.path))).toBeGreaterThan(0);
      await o.quiet();
      expect(o.client.phase).toBe('settled');
      expect(o.client.violations).toEqual([]);
      const after = o.client.current().map((p) => Buffer.from(p.bytes));
      expect(after.length).toBe(5);
      after.forEach((b, i) => expect(b.equals(before[i]!), `page ${i + 1} made again`).toBe(false));
      const f = await openSession(project('b'), { cacheDir: scratch, engine: 'latex', options: { resources: base, watchOutside: false }, settings: SETTINGS });
      try {
        const want = f.client.current().map((p) => Buffer.from(p.bytes));
        after.forEach((b, i) => expect(b.equals(want[i]!), `page ${i + 1} as a fresh session's`).toBe(true));
      } finally {
        f.session.dispose();
      }
    } finally {
      o.session.dispose();
    }
  });
});
