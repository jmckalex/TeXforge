/**
 * The figures' own oracle (docs/19 §9.3), until the master oracle covers them: scripted edits on a
 * made-up document, in the background mode the application uses, and at each settled state the
 * pages compared, pixel for pixel, with
 *
 * - a fresh session seeded with the live session's generation, over the same text (§5.1's
 *   statement: the settled state is what a clean run from that world and generation gives);
 * - a fresh session with nothing generated, over the folder the writer left (reopening): it must
 *   make no figure, and show the same pages;
 * - a fresh session over the same text with no figure files at all, every figure made anew (the
 *   edits here never change how an unchanged picture is drawn, so TikZ's MD5 rule keeps nothing
 *   that differs).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { EngineName } from '@texforge/protocol';
import type { Generation } from '../../src/generation/generation.ts';
import { bundleDoc, openSession, pixmap, same } from './session-driver.ts';
import type { Opened } from './session-driver.ts';
import { DOC } from './tikz-doc.ts';

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'tf-tikz-oracle-'));
afterAll(() => fs.rmSync(scratch, { recursive: true, force: true }));
const cacheDir = path.join(scratch, 'cache');

let dirs = 0;
function folder(main: string, figures: Map<string, Uint8Array> = new Map()): string {
  const dir = path.join(scratch, `p${++dirs}`);
  fs.mkdirSync(path.join(dir, 'figures'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'main.tex'), main);
  for (const [f, b] of figures) fs.writeFileSync(path.join(dir, f), b);
  return dir;
}

function pages(o: Opened): Uint8ClampedArray[] {
  return o.client.currentBundles().map((b) => {
    if (b.output.kind !== 'pdf-objects') throw new Error('expected PDF objects');
    const doc = bundleDoc(b.output, o.shared);
    const px = pixmap(doc, 0);
    doc.destroy();
    return px;
  });
}

function generationOf(o: Opened): Generation {
  return (o.session as unknown as { host: { vfs: { generation: Generation } } }).host.vfs.generation;
}

function figureFiles(dir: string): Map<string, Uint8Array> {
  const out = new Map<string, Uint8Array>();
  for (const f of fs.readdirSync(path.join(dir, 'figures'))) out.set(`figures/${f}`, new Uint8Array(fs.readFileSync(path.join(dir, 'figures', f))));
  return out;
}

/** Each step: an edit made on the live session's text, then a pause until it settles. */
interface Step {
  what: string;
  edit(o: Opened): void;
}

const at = (o: Opened, s: string) => {
  const i = o.text('main.tex').indexOf(s);
  if (i < 0) throw new Error(`not in the text: ${s}`);
  return i;
};

const STEPS: Step[] = [
  { what: 'open', edit: () => undefined },
  { what: 'a picture', edit: (o) => o.edit('main.tex', at(o, 'circle (1cm)') + 8, at(o, 'circle (1cm)') + 11, '1.25cm') },
  { what: 'text elsewhere', edit: (o) => o.edit('main.tex', at(o, 'Before the'), at(o, 'Before the') + 6, 'Ahead of') },
  { what: 'the preamble', edit: (o) => o.edit('main.tex', at(o, '\\begin{document}'), at(o, '\\begin{document}'), '\\usepackage{amsmath}\n') },
  { what: 'a picture named', edit: (o) => o.edit('main.tex', at(o, 'Text \\begin{tikzpicture}') + 5, at(o, 'Text \\begin{tikzpicture}') + 5, '\\tikzsetnextfilename{square}') },
  {
    what: 'a picture added before the others',
    edit: (o) => o.edit('main.tex', at(o, 'Ahead of the pictures.') + 22, at(o, 'Ahead of the pictures.') + 22, '\n\n\\begin{tikzpicture}\\draw (0,0) -- (1,1);\\end{tikzpicture}\n'),
  },
  {
    what: 'a picture edited, then text at once',
    edit: (o) => {
      o.edit('main.tex', at(o, '(2,0);'), at(o, '(2,0);') + 6, '(3,0);');
      o.edit('main.tex', at(o, 'See Figure'), at(o, 'See Figure'), 'As said, ');
    },
  },
];

describe.each<EngineName>(['pdflatex', 'lualatex'])('the figures oracle with %s', (engine) => {
  it('every settled state equals a clean run, a reopening, and figures made anew', { timeout: 900_000 }, async () => {
    const dir = folder(DOC);
    const live = await openSession(dir, { cacheDir, engine, settings: { shellEscape: 'restricted', figures: 'write' } });
    try {
      for (const step of STEPS) {
        step.edit(live);
        await live.quiet();
        expect(live.client.phase, step.what).toBe('settled');
        expect(live.client.diagnostics.filter((d) => d.severity === 'error'), step.what).toEqual([]);
        const want = pages(live);
        const text = live.text('main.tex');
        const compare = async (label: string, o: Opened, extra?: (o: Opened) => void) => {
          try {
            expect(o.client.phase, `${step.what}: ${label}`).toBe('settled');
            const got = pages(o);
            expect(got.length, `${step.what}: ${label}, pages`).toBe(want.length);
            for (let i = 0; i < want.length; i++) expect(same(got[i]!, want[i]!), `${step.what}: ${label}, page ${i + 1}`).toBe(true);
            extra?.(o);
          } finally {
            o.session.dispose();
          }
        };
        // A clean run from the same world and generation.
        await compare('seeded', await openSession(folder(text, figureFiles(dir)), { cacheDir, engine, settings: { shellEscape: 'restricted' }, options: { figureMode: 'wait', generation: generationOf(live) } }));
        // Reopened over the folder as the writer left it: no figure made.
        await compare('reopened', await openSession(folder(text, figureFiles(dir)), { cacheDir, engine, settings: { shellEscape: 'restricted' }, options: { figureMode: 'wait' } }), (o) =>
          expect(o.session.figures!.jobsRun, `${step.what}: reopened, jobs`).toBe(0),
        );
        // Every figure made anew.
        await compare('anew', await openSession(folder(text), { cacheDir, engine, settings: { shellEscape: 'restricted' }, options: { figureMode: 'wait' } }));
      }
    } finally {
      live.session.dispose();
    }
  });
});
