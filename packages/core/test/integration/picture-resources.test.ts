// pgf's resources on the picture session's page (tfcapture.tex: \tf@resources for pdfLaTeX, and
// for XeLaTeX \tf@xbegin and \tf@xend; docs/22 §8, "XeLaTeX: patterns and opacity, as built"): a
// picture with patterns and opacity, some of them made on an earlier page and some first used in
// it, gives a page whose pixels are those of the paper's page where the picture is; the page is
// complete (not provisional) and its capture is read as the booted session's. An edit that brings
// a pattern and an opacity of its own gives a complete page too, the booted session's. With
// XeLaTeX, a shading first used in the picture is drawn where the paper draws it.
//
// The region test needs the picture at its page's lower left corner: a PDF tiling pattern is laid
// on the page's own coordinates, so its tiles meet the picture's edges as they do in the paper only
// where the two pages' origins coincide, and xdvipdfmx and pdfTeX round each coordinate (to
// thousandths of a point) on the page it is on. Elsewhere on a page the hatching is shifted by less
// than a tile, as with every engine.
//
// XeLaTeX is skipped without its engine.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as mupdf from 'mupdf';
import { afterAll, describe, expect, it } from 'vitest';
import type { EngineName, Page, PdfObject, PictureLink, PictureResult, SessionMessage } from '@texforge/protocol';
import { markPicture, matchPicture, parsePicture, readCapture } from '@texforge/tikz';
import type { PdfObjectsOutput } from '../../src/objects/index.ts';
import { enginePreviews } from '../../src/host/engines.ts';
import { defaultResources } from '../../src/host/resources.ts';
import { PictureSession } from '../../src/picture/session.ts';
import type { PictureSessionOptions } from '../../src/picture/session.ts';
import { bundleDoc, openSession, pixmap, same } from './session-driver.ts';
import type { Opened } from './session-driver.ts';

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'tf-picture-resources-'));
afterAll(() => fs.rmSync(scratch, { recursive: true, force: true }));
const engineDir = defaultResources().engineDir;
const haveXe = fs.existsSync(path.join(engineDir, 'tfxetex.wasm')) && enginePreviews(engineDir, 'xetex');
const BP = 72 / 72.27;

/**
 * A made-up paper: page 1 makes a pattern and an opacity; page 2 ends with the picture at its lower
 * left corner (no margins, the picture's baseline its bottom), which sets that pattern and that
 * opacity again, and a coloured pattern, a stroke opacity and a node's fill opacity first; \pdfsavepos
 * writes where the picture is, to check that.
 */
const PICTURE = String.raw`\begin{tikzpicture}
  \fill[pattern=north east lines] (0,0) rectangle (2,1);
  \fill[pattern=dots, pattern color=red] (2,0) rectangle (3,1);
  \fill[blue, fill opacity=0.5] (1,0.5) circle (0.6);
  \draw[red, line width=3pt, draw opacity=0.4] (0,0) -- (3,1);
  \node[fill=green, fill opacity=0.3, text opacity=1] at (2.5,0.2) {$x^2$};
\end{tikzpicture}`;
const SHADING = String.raw`\begin{tikzpicture}
  \shade[ball color=blue] (0,0) circle (0.5);
  \shade[left color=red, right color=yellow] (1,-0.5) rectangle (3,0.5);
\end{tikzpicture}`;
const paper = (picture: string, libraries: string): string => String.raw`\documentclass{article}
\usepackage[paperwidth=320bp,paperheight=240bp,margin=0pt]{geometry}
\usepackage{tikz}
\usetikzlibrary{${libraries}}
\pagestyle{empty}
\newwrite\tfpos \immediate\openout\tfpos=\jobname.pos
\begin{document}
The first page makes a pattern and an opacity.
\begin{tikzpicture}
  \fill[pattern=north east lines] (0,0) rectangle (1,1);
  \fill[blue, fill opacity=0.5] (0,0) circle (0.3);
\end{tikzpicture}
\clearpage
Some text above the picture.
\vspace*{\fill}

\noindent\pdfsavepos\write\tfpos{\the\pdflastxpos\space\the\pdflastypos}${picture}
\end{document}
`;

interface Pic {
  session: PictureSession;
  messages: Array<SessionMessage | PictureResult | PictureLink>;
  shared: Map<number, PdfObject>;
  drive(): Promise<void>;
  result(): PictureResult;
  page(): Page;
}

function openPicture(parent: Opened, text: string, o: PictureSessionOptions = {}): Pic {
  const messages: Pic['messages'] = [];
  const shared = new Map<number, PdfObject>();
  const session = new PictureSession(
    {
      emit: (m) => {
        messages.push(m);
        if (m.type === 'resources') for (const x of m.objects) shared.set(x.num, x);
      },
      cacheDir: scratch,
    },
    parent.session,
    { autoRun: false, ...o },
  );
  session.receive({ type: 'picture-open', file: 'main.tex', version: 1, at: text.lastIndexOf('\\begin{tikzpicture}') + 3 });
  const drive = async () => {
    for (let i = 0; i < 1_000_000; i++) {
      if (i % 50 === 49) await new Promise((r) => setImmediate(r));
      const s = await session.step();
      if (s.busy) continue;
      if (s.wakeAt !== undefined) {
        await new Promise((r) => setTimeout(r, Math.max(0, s.wakeAt! - parent.session.clock.now())));
        continue;
      }
      return;
    }
  };
  const result = () => messages.filter((m): m is PictureResult => m.type === 'picture').at(-1)!;
  const page = () => messages.filter((m): m is Page => m.type === 'page').at(-1)!;
  return { session, messages, shared, drive, result, page };
}

/** The picture's page: complete, every object it needs given. */
function complete(p: Pic): void {
  const m = p.page();
  expect(m.provisional, 'the picture page is provisional').toBeUndefined();
  const out = m.output as PdfObjectsOutput;
  expect(out.needs.filter((n) => !p.shared.has(n))).toEqual([]);
}

/** The picture's page at 2× (as the stage 7 tests draw it). */
const drawn = (p: Pic): { px: Uint8ClampedArray; doc: mupdf.Document } => {
  const doc = bundleDoc(p.page().output as PdfObjectsOutput, p.shared);
  return { px: pixmap(doc, 0), doc };
};

/**
 * The paper's page drawn on the picture page's pixels, at the same scale, the two pages' lower left
 * corners together: the picture is at the paper page's, and the picture's page is the picture.
 */
function region(parent: Opened, pageIndex: number, picture: mupdf.Document): Uint8ClampedArray {
  const pp = picture.loadPage(0);
  const [, , pw, ph] = pp.getBounds();
  const r = parent.client.currentBundles()[pageIndex]!;
  const page = bundleDoc(r.output as PdfObjectsOutput, parent.shared).loadPage(0);
  const h = page.getBounds()[3];
  const pix = new mupdf.Pixmap(mupdf.ColorSpace.DeviceRGB, [0, 0, Math.ceil(pw! * 2), Math.ceil(ph! * 2)], false);
  pix.clear(255);
  const dev = new mupdf.DrawDevice(mupdf.Matrix.identity, pix);
  page.run(dev, [2, 0, 0, 2, 0, -2 * (h! - ph!)]);
  dev.close();
  const px = pix.getPixels().slice();
  pix.destroy();
  return px;
}

function differs(a: Uint8ClampedArray, b: Uint8ClampedArray): { channels: number; max: number } {
  let channels = 0;
  let max = 0;
  for (let i = 0; i < a.length; i++) {
    const d = Math.abs(a[i]! - b[i]!);
    if (d > 0) channels++;
    if (d > max) max = d;
  }
  return { channels, max };
}

async function project(name: string, text: string): Promise<string> {
  const dir = path.join(scratch, name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'main.tex'), text);
  return dir;
}

async function patternsAndOpacity(engine: EngineName): Promise<void> {
  const text = paper(PICTURE, 'patterns');
  const parent = await openSession(await project(`patterns-${engine}`, text), { cacheDir: scratch, engine });
  try {
    expect(parent.client.currentBundles().map((b) => b.provisional === true)).toEqual([false, false]);
    const pos = parent.session.host!.vfs.overlayFile('main.pos');
    expect(pos && new TextDecoder().decode(pos).trim(), 'the picture at the page corner').toBe('0 0');
    const fast = openPicture(parent, text);
    const slow = openPicture(parent, text, { fork: false });
    for (const p of [fast, slow]) {
      await p.drive();
      expect(p.result().outcome).toBe('ok');
      complete(p);
    }
    // the capture, as the booted session reads it, matched item by item
    expect(Buffer.from(fast.result().capture!).equals(Buffer.from(slow.result().capture!))).toBe(true);
    const pic = parsePicture(PICTURE);
    const match = matchPicture(pic, markPicture(pic), readCapture(fast.result().capture!));
    expect(match.mode).toBe('editable');
    expect(match.items.map((x) => x.status)).toEqual(['editable', 'editable', 'editable', 'editable', 'editable']);
    // the pixels: the booted session's, and the paper's where the picture is
    const a = drawn(fast);
    expect(same(a.px, drawn(slow).px)).toBe(true);
    const want = region(parent, 1, a.doc);
    expect(differs(a.px, want)).toEqual({ channels: 0, max: 0 });

    // an edit that brings a pattern and an opacity of its own (made in this run): complete, the booted session's
    const candidate = PICTURE.replace('\\end{tikzpicture}', '  \\fill[pattern=crosshatch, pattern color=blue, opacity=0.7] (0,-0.5) rectangle (1,0);\n\\end{tikzpicture}');
    for (const p of [fast, slow]) {
      p.session.receive({ type: 'picture-text', id: 1, text: candidate });
      await p.drive();
      expect(p.result().id).toBe(1);
      expect(p.result().outcome).toBe('ok');
      complete(p);
    }
    expect(fast.result().ms.from).toBe('line');
    expect(same(drawn(fast).px, drawn(slow).px)).toBe(true);
    expect(same(drawn(fast).px, a.px)).toBe(false);
    for (const p of [fast, slow]) p.session.dispose();
  } finally {
    parent.session.dispose();
  }
}

describe("pgf's resources on the picture session's page", () => {
  it.skipIf(!haveXe)('XeLaTeX: patterns and opacity, made before the picture and in it, drawn as the paper draws them', async () => {
    await patternsAndOpacity('xelatex');
  }, 600_000);

  it('pdfLaTeX: the same', async () => {
    await patternsAndOpacity('pdflatex');
  }, 300_000);

  // pgf's dvipdfmx driver draws a shading as a form whose literals assume the form begins at the
  // DVI origin, where its shipout hook puts it. mupdf moves a smooth shading's pixels by a few levels
  // for a thousandth of a point (xdvipdfmx's rounding differs between the two pages), so near, not
  // equal; drawn elsewhere (an inch off, as when the hook's material was placed as the picture's
  // box) nearly every pixel differs.
  it.skipIf(!haveXe)('XeLaTeX: a shading first used in the picture is drawn where the paper draws it', async () => {
    const text = paper(SHADING, 'shadings');
    const parent = await openSession(await project('shading-xelatex', text), { cacheDir: scratch, engine: 'xelatex' });
    try {
      const p = openPicture(parent, text);
      await p.drive();
      expect(p.result().outcome).toBe('ok');
      complete(p);
      const a = drawn(p);
      const d = differs(a.px, region(parent, 1, a.doc));
      console.log(`XeLaTeX shading: ${d.channels} of ${a.px.length} channels differ from the paper's, by at most ${d.max}`);
      expect(d.max).toBeLessThanOrEqual(24);
      expect(d.channels).toBeLessThan(a.px.length / 20);
      p.session.dispose();
    } finally {
      parent.session.dispose();
    }
  }, 600_000);
});
