// The latex route reuses a page's PDF only when it is the same page (conductor/dvi-delivery.ts,
// docs/08 §9): after each edit the client's pages are compared byte for byte with a fresh session's
// on the same files, and the conversions are counted.
//
// - a picture's PostScript changed on page 1: page 1 alone is converted (the later pages' DVI as
//   dvips reads it differs, in the earlier picture's specials, which dvips passes over);
// - a colour changed on page 1 (a colour stack special, which dvips carries over): every page from
//   there is converted again;
// - an EPS figure changed (graphicx, read by TeX for its size): its page;
// - a header file only dvips reads (`\special{header=…}`): every page, though the converter had
//   been answering dvips's questions about it ahead of the worker (dvips/converter.ts
//   `ToWorker.pre`); a figure only dvips reads (`\special{psfile=…}`): its page;
// - the same figure changed while its page is being converted (the conversion has read the old
//   one): the page shown is the new one.
//
// Needs the session's own converter (dvips.wasm, gs.wasm) and a pdfTeX that hands its DVI pages over.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { engineHandsDvi } from '../../src/host/engines.ts';
import { defaultResources } from '../../src/host/resources.ts';
import type { SessionResources } from '../../src/host/resources.ts';
import { DvipsConverter, dvipsUnavailable } from '../../src/dvips/index.ts';
import type { DvipsFactory } from '../../src/session/dvips-route.ts';
import { openSession } from './session-driver.ts';
import type { Opened } from './session-driver.ts';

const base = defaultResources();
const ready = fs.existsSync(path.join(base.engineDir, 'tfpdftex.wasm')) && engineHandsDvi(base.engineDir) && dvipsUnavailable(base) === null;
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'tf-dvips-reuse-'));
afterAll(() => fs.rmSync(scratch, { recursive: true, force: true }));
const resources: SessionResources = base;

const EPS = (r: number, g: number) => `%!PS-Adobe-3.0 EPSF-3.0
%%BoundingBox: 0 0 100 100
%%EndComments
newpath 10 10 moveto 90 10 lineto 50 90 lineto closepath ${r} ${g} 0.8 setrgbcolor fill
showpage
%%EOF
`;

function files(): Record<string, string> {
  const pages: string[] = [];
  for (let p = 1; p <= 6; p++) {
    pages.push(`\\section{Part ${p}}
Some words on page ${p}, \\textcolor{sea}{coloured} and plain.

\\begin{pspicture}(0,0)(6,2)
  \\psline[linecolor=rust,linewidth=1pt](0,0)(${p},1.${p})(6,0)
  \\pscircle[fillstyle=solid,fillcolor=sea](5,1){0.${p}}
\\end{pspicture}
${p === 3 ? '\n\\includegraphics[width=2cm]{fig.eps}\n' : ''}${p === 5 ? '\n\\special{" 0 0 moveto tfsquare}\n' : ''}${p === 6 ? '\n\\special{psfile=only.eps}\n' : ''}
\\newpage`);
  }
  return {
    'main.tex': `\\documentclass{article}
\\usepackage{xcolor,graphicx,pstricks}
\\definecolor{sea}{rgb}{0.10,0.35,0.60}
\\definecolor{rust}{rgb}{0.70,0.25,0.10}
\\special{header=extra.pro}
\\begin{document}
${pages.join('\n')}
\\end{document}
`,
    'fig.eps': EPS(0.2, 0.4),
    'only.eps': EPS(0.6, 0.1),
    'extra.pro': '%!\n/tfsquare { 0 0 1 setrgbcolor 20 0 rlineto 0 20 rlineto -20 0 rlineto closepath fill } def\n',
  };
}

let projects = 0;
function project(texts: Record<string, string>): string {
  const dir = path.join(scratch, `p${++projects}`);
  fs.mkdirSync(dir, { recursive: true });
  for (const [f, t] of Object.entries(texts)) fs.writeFileSync(path.join(dir, f), t, 'latin1');
  return dir;
}

describe.skipIf(!ready)('the latex route reuses a page only when it is the same', () => {
  it('pictures, colours, figures and headers changed; a figure changed during its conversion', { timeout: 900_000 }, async () => {
    const start = files();
    const dir = project(start);
    let converted = 0;
    /** While set, finished conversions wait for it (the conversion has read its files). */
    let gate: Promise<void> | null = null;
    let finished = 0;
    let conv: DvipsConverter | null = null;
    const dvips: DvipsFactory = ({ resources, tree, prefer }) => {
      const c = (conv = new DvipsConverter({ resources, tree, prefer }));
      return {
        document: (r) => c.document({ ...r, plain: true }),
        prepare: () => c.prepare(),
        close: () => c.close(),
        page: async (r) => {
          converted++;
          const out = await c.page(r);
          finished++;
          if (gate) await gate;
          return out;
        },
      };
    };
    const o = await openSession(dir, { cacheDir: scratch, engine: 'latex', options: { resources, dvips } });
    const names = Object.keys(start);
    const now = () => Object.fromEntries(names.map((f) => [f, o.text(f)]));
    /** The client's pages against a fresh session's on the same files, byte for byte. */
    const sameAsFresh = async (what: string) => {
      expect(o.client.phase, what).toBe('settled');
      expect(o.client.violations, what).toEqual([]);
      const f: Opened = await openSession(project(now()), { cacheDir: scratch, engine: 'latex', options: { resources } });
      try {
        const want = f.client.current();
        const got = o.client.current();
        expect(got.length, what).toBe(want.length);
        got.forEach((g, i) => expect(Buffer.from(g.bytes).equals(Buffer.from(want[i]!.bytes)), `${what}: page ${i + 1}`).toBe(true));
      } finally {
        f.session.dispose();
      }
    };
    const edit = async (file: string, from: string, to: string) => {
      const t = o.text(file);
      const at = t.indexOf(from);
      expect(at, from).toBeGreaterThanOrEqual(0);
      const before = converted;
      o.edit(file, at, at + from.length, to);
      await o.quiet();
      return converted - before;
    };
    try {
      expect(o.client.phase).toBe('settled');
      expect(o.client.current().length).toBe(6);
      await sameAsFresh('opened');

      // A picture on page 1: page 1 alone.
      expect(await edit('main.tex', '(1,1.1)', '(1.5,1.7)')).toBe(1);
      await sameAsFresh('a picture on page 1');
      // A colour on page 1 (the colour stack is carried over): pages 1 to 6.
      expect(await edit('main.tex', 'page 1, \\textcolor{sea}', 'page 1, \\textcolor{rust}')).toBe(6);
      await sameAsFresh('a colour on page 1');
      // The EPS figure on page 3 (TeX reads it too): page 3.
      expect(await edit('fig.eps', '0.2 0.4 0.8', '0.9 0.4 0.8')).toBe(1);
      await sameAsFresh('fig.eps');
      // A header only dvips reads: every page has it, and its questions about it were answered ahead.
      const ahead = conv!.counts.preAnswered;
      expect(await edit('extra.pro', '0 0 1 setrgbcolor', '1 0 0 setrgbcolor')).toBe(6);
      expect(conv!.counts.preAnswered).toBeGreaterThan(ahead);
      await sameAsFresh('extra.pro');
      // A figure only dvips reads, on page 6.
      expect(await edit('only.eps', '0.6 0.1 0.8', '0.1 0.6 0.8')).toBeGreaterThanOrEqual(1);
      await sameAsFresh('only.eps');

      // The same figure changed while page 6 is being converted, after its conversion read it.
      let open!: () => void;
      gate = new Promise<void>((r) => (open = r));
      const t = o.text('main.tex');
      const at = t.indexOf('Some words on page 6');
      const f0 = finished;
      o.edit('main.tex', at, at + 4, 'More');
      for (let i = 0; finished === f0 && i < 100_000; i++) {
        const s = await o.session.step();
        if (!s.busy) await new Promise((r) => setTimeout(r, 2));
      }
      expect(finished).toBeGreaterThan(f0);
      const e = o.text('only.eps');
      const k = e.indexOf('0.1 0.6 0.8');
      o.edit('only.eps', k, k + 11, '0.3 0.3 0.3');
      gate = null;
      open();
      await o.quiet();
      await sameAsFresh('only.eps during its page');
    } finally {
      o.session.dispose();
    }
  });
});
