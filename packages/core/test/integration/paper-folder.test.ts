// A document in a subfolder of the opened folder, typeset from its own folder (session/paper-folder.ts,
// docs/03 "A document in a subfolder"): a folder of papers, each with its files beside it, and a
// shared folder beside the papers. What the client gets names every file from the opened folder.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as mupdf from 'mupdf';
import type { BuildSettings, Diagnostic, DocumentEngine, FileId, PageOutput, PdfObject, SessionMessage, Structure } from '@texforge/protocol';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Session, type SessionOptions } from '../../src/session/session.ts';
import { PaperSession } from '../../src/session/paper-folder.ts';
import type { PdfObjectsOutput } from '../../src/objects/index.ts';
import { bundleDoc, NOW, pageText } from './session-driver.ts';

mupdf.setLog({ warning: () => {}, error: () => {} });

const enc = new TextEncoder();
// (macOS's temporary folder is reached through the link /var → /private/var)
const scratch = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tf-paper-')));
process.env.TEXFORGE_DATA_DIR ??= path.join(scratch, 'data');
afterAll(() => fs.rmSync(scratch, { recursive: true, force: true }));

const BIB = (key: string, title: string) => `@article{${key},
  author  = {Lee, Mina},
  title   = {${title}},
  journal = {Journal of Samples},
  year    = {2021}
}
`;

const EPS = `%!PS-Adobe-3.0 EPSF-3.0
%%BoundingBox: 0 0 80 40
newpath 0 0 moveto 80 0 lineto 80 40 lineto 0 40 lineto closepath 0.5 setgray fill
showpage
%%EOF
`;

const TOP: Record<string, string> = {
  'shared/macros.tex': '\\newcommand{\\sharedwords}{Words from the shared folder}\n',
  'shared/refs.bib': BIB('shared2020', 'A shared entry'),
  'shared/broken.tex': '\\section{Shared section}\\label{sec:shared}\nA \\nosuchcommand{} here.\n',
  'papers/one/main.tex': `\\documentclass{article}
\\usepackage{graphicx}
\\usepackage[backend=biber,style=authoryear]{biblatex}
\\addbibresource{references.bib}
\\input{../../shared/macros}
\\begin{document}
\\tableofcontents
\\section{First}
\\input{part}
\\sharedwords{} \\cite{one2021}.
\\includegraphics[width=2cm]{picture.png}
\\printbibliography
\\end{document}
`,
  'papers/one/part.tex': '\\section{In a part}\nThe part says \\parencite{one2021}.\n',
  'papers/one/references.bib': BIB('one2021', 'Beside the paper'),
  'papers/two/main.tex': `\\documentclass{article}
\\input{../../shared/macros}
\\begin{document}
\\sharedwords{} as \\cite{shared2020} says.
\\bibliographystyle{plain}
\\bibliography{../../shared/refs}
\\end{document}
`,
  'papers/three/main.tex': `\\documentclass{article}
\\begin{document}
\\tableofcontents
\\section{Own}
Own text.
\\input{../../shared/broken}
\\end{document}
`,
  // the names of a document written for TeXforge as it was: from the opened folder
  'topstyle.sty': '\\newcommand{\\topword}{Word from the top}\n',
  'papers/four/main.tex': `\\documentclass{article}
\\usepackage{graphicx}
\\usepackage{topstyle}
\\begin{document}
\\input{papers/four/part}
\\topword{} \\cite{four2021}.
\\includegraphics[width=2cm]{papers/four/picture}
\\include{papers/four/chapter}
\\bibliographystyle{plain}
\\bibliography{papers/four/refs}
\\end{document}
`,
  'papers/four/part.tex': 'The part of the fourth paper.\n',
  'papers/four/chapter.tex': '\\section{A chapter}\\label{sec:chapter}See section~\\ref{sec:chapter}.\n',
  'papers/four/refs.bib': BIB('four2021', 'The fourth entry'),
  'styles/house.ist': 'preamble "\\\\begin{theindex}\\n\\\\item HOUSEINDEX"\n',
  'papers/five/main.tex': `\\documentclass{article}
\\usepackage{makeidx}
\\makeindex
\\begin{document}
Alpha\\index{alpha}.
\\printindex
\\end{document}
`,
  // left at the top by some other document's run: not this one's
  'main.aux': '\\gdef\\fromanother{From another run.}\n',
  'papers/six/main.tex': `\\documentclass{article}
\\nofiles
\\begin{document}
\\ifdefined\\fromanother\\fromanother\\else Its own.\\fi
\\end{document}
`,
  // the latex route (dvips) takes EPS pictures
  'papers/seven/main.tex': `\\documentclass{article}
\\usepackage{graphicx}
\\begin{document}
\\input{part}
\\includegraphics[width=2cm]{beside}
\\includegraphics[width=2cm]{../../shared/square}
\\cite{shared2020}
\\bibliographystyle{plain}
\\bibliography{../../shared/refs}
\\end{document}
`,
  'papers/seven/part.tex': 'The part of the seventh paper.\n',
  'papers/seven/beside.eps': EPS,
  'shared/square.eps': EPS,
  // citation-style-language: the built-in citeproc reads the .bib files
  'papers/nine/main.tex': `\\documentclass{article}
\\usepackage{citation-style-language}
\\cslsetup{style = apa}
\\addbibresource{beside.bib}
\\addbibresource{../../shared/refs.bib}
\\begin{document}
Cites \\cite{shared2020,beside2021}.
\\printbibliography
\\end{document}
`,
  'papers/nine/beside.bib': BIB('beside2021', 'An entry beside the paper'),
  // EPS pictures for pdfLaTeX (the built-in repstopdf), and a source file minted reads
  'papers/eight/main.tex': `\\documentclass{article}
\\usepackage{graphicx}
\\begin{document}
\\includegraphics[width=2cm]{beside}
\\includegraphics[width=2cm]{shared/square}
\\end{document}
`,
  'papers/eight/beside.eps': EPS,
  'papers/ten/main.tex': `\\documentclass{article}
\\usepackage{minted}
\\begin{document}
\\inputminted{python}{shared/code.py}
\\end{document}
`,
  'shared/code.py': 'print("from the shared code")\n',
  // pictures (put in place by their tests): graphicx asks for one ending at a time along the whole search path
  'papers/eleven/main.tex': `\\documentclass{article}
\\usepackage{graphicx}
\\begin{document}
\\includegraphics[width=2cm]{chart}
\\includegraphics[width=2cm]{map}
\\end{document}
`,
  'papers/twelve/main.tex': `\\documentclass{article}
\\usepackage{graphicx}
\\begin{document}
\\includegraphics[width=2cm]{seal}
\\end{document}
`,
  // accented and Korean names, beamer frames: the files of two tests below
  'papiers/Investigación 논문/main.tex': '\\documentclass{article}\n\\begin{document}\n\\input{Capítulo}\n\n\\input{../../shared/Índice}\n\\end{document}\n',
  'papiers/Investigación 논문/Capítulo.tex': 'The words of the chapter are here.\n',
  'shared/Índice.tex': 'The words of the index are here.\n',
  'papiers/Charlas ñ/main.tex': '\\documentclass{beamer}\n\\begin{document}\n\\begin{frame}{Uno}\n  Texto.\n\n  A \\nosuchmacro{} here.\n\n  Más.\n\\end{frame}\n\\input{../../shared/Diapositiva}\n\\end{document}\n',
  'shared/Diapositiva.tex': '\\begin{frame}{Dos}\n  Primera.\n\n  An \\otramacro{} here.\n\n  Última.\n\\end{frame}\n\\begin{frame}[fragile]{Tres}\n  \\verb|x| texto.\n\n  A \\tercera{} here.\n\\end{frame}\n',
};

let n = 0;
/** A fresh folder of papers. */
function folder(): string {
  const top = path.join(scratch, `top${n++}`);
  for (const [f, text] of Object.entries(TOP)) {
    fs.mkdirSync(path.dirname(path.join(top, f)), { recursive: true });
    fs.writeFileSync(path.join(top, f), text);
  }
  const png = path.resolve(import.meta.dirname, '../../../../corpus/graphics/figures/field.png');
  for (const paper of ['one', 'four']) fs.copyFileSync(png, path.join(top, 'papers', paper, 'picture.png'));
  return top;
}

const sessions: Array<PaperSession<Session>> = [];
afterAll(() => void sessions.map((s) => s.dispose()));

/** A page's words. A page dvips made (the latex route) is a PDF of its own. */
function wordsOf(output: PageOutput, shared: Map<number, PdfObject>): string {
  if (output.kind !== 'pdf-file') return pageText(bundleDoc(output as PdfObjectsOutput, shared), 0);
  return mupdf.Document.openDocument(output.bytes, 'application/pdf').loadPage(output.pageInFile).toStructuredText('').asText();
}

/** The words of every page the client was sent, also of those a later pass replaced. */
function everShown(messages: readonly SessionMessage[]): string {
  const shared = new Map<number, PdfObject>();
  let words = '';
  for (const m of messages) {
    if (m.type === 'resources') for (const x of m.objects) shared.set(x.num, x);
    else if (m.type === 'page') words += wordsOf(m.output, shared);
  }
  return words.replace(/\s+/g, ' ');
}

async function open(top: string, main: FileId, settings: Partial<BuildSettings> = {}, engine: DocumentEngine = 'pdflatex', options: SessionOptions = {}) {
  const messages: SessionMessage[] = [];
  const shared = new Map<number, PdfObject>();
  const pages = new Map<number, PageOutput>();
  let total = 0;
  let diagnostics: Diagnostic[] = [];
  const emit = (m: SessionMessage) => {
    messages.push(m);
    if (m.type === 'resources') for (const x of m.objects) shared.set(x.num, x);
    else if (m.type === 'page') pages.set(m.index, m.output);
    else if (m.type === 'diagnostics') diagnostics = [...diagnostics.filter((d) => m.from > 0 && (d.order ?? 0) < m.from), ...m.items];
    else if (m.type === 'status' && m.phase === 'settled' && m.total !== undefined) total = m.total;
  };
  const session = new PaperSession<Session>({ emit, cacheDir: path.join(scratch, 'cache') }, (context, paper) => new Session(context, { autoRun: false, ...options, ...(paper ? { paper } : {}) }));
  sessions.push(session);
  const quiet = async () => {
    for (let i = 0; ; i++) {
      if (i % 100 === 99) await new Promise((res) => setImmediate(res));
      const s = await session.session!.step();
      if (s.busy) continue;
      if (s.wakeAt !== undefined) {
        await new Promise((res) => setTimeout(res, Math.max(0, s.wakeAt! - session.session!.clock.now())));
        continue;
      }
      return;
    }
  };
  session.receive({ type: 'open', root: top, main, engine, settings: { shellEscape: 'off', bibliography: 'auto', date: { fixed: NOW }, outside: 'any', ...settings } });
  await quiet();
  return {
    session,
    messages,
    quiet,
    status: () => messages.filter((m) => m.type === 'status').at(-1),
    problems: () => diagnostics.filter((d) => d.severity !== 'info').map((d) => `${d.severity} ${d.file ?? '-'}:${d.line ?? '-'} ${d.message}`),
    errors: () => diagnostics.filter((d) => d.severity === 'error'),
    structure: () => messages.filter((m): m is Structure => m.type === 'structure').at(-1)!,
    text: () => Array.from({ length: total }, (_, i) => wordsOf(pages.get(i)!, shared)).join('\n').replace(/\s+/g, ' '),
    request: async <T extends SessionMessage['type']>(m: Parameters<Session['receive']>[0], type: T) => {
      const from = messages.length;
      session.receive(m);
      await quiet();
      return messages.slice(from).find((x) => x.type === type) as Extract<SessionMessage, { type: T }>;
    },
  };
}

describe('a paper in a subfolder', () => {
  let top: string;
  beforeAll(() => {
    top = folder();
  });

  it('is typeset from its folder: \\input, a picture, biber with its .bib beside it, and a shared file', async () => {
    const o = await open(top, 'papers/one/main.tex');
    expect(o.status()).toMatchObject({ phase: 'settled' });
    expect(o.problems()).toEqual([]);
    expect(o.text()).toContain('Words from the shared folder Lee 2021.');
    expect(o.text()).toContain('The part says (Lee 2021)');
    expect(o.text()).toContain('Beside the paper');
    const s = o.structure();
    expect(s.outline.map((e) => [e.title, e.file, e.line])).toEqual([
      ['1 First', 'papers/one/main.tex', 8],
      ['2 In a part', 'papers/one/part.tex', 1],
    ]);
    expect(s.inputs).toEqual(expect.arrayContaining(['papers/one/main.tex', 'papers/one/part.tex', 'papers/one/picture.png', 'papers/one/references.bib', 'shared/macros.tex']));
    const files = o.messages.flatMap((m) => (m.type === 'sync' ? m.files : []));
    expect(files).toContain('papers/one/part.tex');
    expect(files.filter((f) => f.startsWith('..'))).toEqual([]);
  }, 120_000);

  it('runs BibTeX with a .bib named by climbing out of it, and follows that file', async () => {
    const o = await open(top, 'papers/two/main.tex');
    expect(o.problems()).toEqual([]);
    expect(o.text()).toContain('as [1] says');
    expect(o.text()).toContain('A shared entry');
    expect(o.structure().inputs).toEqual(expect.arrayContaining(['papers/two/main.tex', 'shared/macros.tex', 'shared/refs.bib']));
    // saved in the editor: the client sends its change of the file, which is read as saved
    fs.writeFileSync(path.join(top, 'shared/refs.bib'), BIB('shared2020', 'A rewritten entry'));
    o.session.receive({ type: 'files', changes: [{ file: 'shared/refs.bib', version: 1, text: enc.encode(BIB('shared2020', 'A rewritten entry')) }] });
    await new Promise((r) => setTimeout(r, 400));
    await o.quiet();
    expect(o.text()).toContain('A rewritten entry');
    expect(o.problems()).toEqual([]);
  }, 120_000);

  it('names a shared file’s problems, headings and places by their names in the opened folder', async () => {
    const o = await open(top, 'papers/three/main.tex');
    expect(o.errors().map((d) => [d.message, d.file, d.line])).toEqual([['Undefined control sequence', 'shared/broken.tex', 2]]);
    expect(o.structure().outline.map((e) => [e.title, e.file, e.line])).toEqual([
      ['1 Own', 'papers/three/main.tex', 4],
      ['2 Shared section', 'shared/broken.tex', 1],
    ]);
    const text = fs.readFileSync(path.join(top, 'shared/broken.tex'), 'utf8');
    const forward = await o.request({ type: 'forward', file: 'shared/broken.tex', offset: text.indexOf('here'), id: 1 }, 'forward');
    expect(forward.hits[0]?.page).toBe(0);
    const [x, y, w, h] = forward.hits[0]!.rect;
    const back = await o.request({ type: 'inverse', page: 0, x: x + w / 2, y: y + h / 2, id: 2 }, 'inverse');
    expect(back).toMatchObject({ file: 'shared/broken.tex', line: 2, version: -1 });
  }, 120_000);

  it('may read the opened folder also where files outside a project are not allowed, and nothing above it', async () => {
    fs.writeFileSync(path.join(scratch, 'above.tex'), 'Above.\n');
    const o = await open(top, 'papers/two/main.tex', { outside: [] });
    expect(o.problems()).toEqual([]);
    expect(o.text()).toContain('A rewritten entry');
    fs.writeFileSync(path.join(top, 'papers/two/more.tex'), '\\documentclass{article}\\begin{document}\\input{../../../above}\\end{document}\n');
    const above = await open(top, 'papers/two/more.tex', { outside: [] });
    expect(above.errors().length).toBeGreaterThan(0);
    expect(above.messages.flatMap((m) => (m.type === 'diagnostics' ? m.items : [])).filter((d) => d.needs === 'outside-file').map((d) => d.path)).toContain(path.join(scratch, 'above.tex'));
  }, 120_000);

  it('still finds what it names from the opened folder', async () => {
    const o = await open(top, 'papers/four/main.tex');
    expect(o.problems()).toEqual([]);
    expect(o.text()).toContain('The part of the fourth paper. Word from the top [1].');
    expect(o.text()).toContain('The fourth entry');
    expect(o.text()).toContain('See section 1.');
    expect(o.structure().inputs).toEqual(expect.arrayContaining(['papers/four/part.tex', 'papers/four/chapter.tex', 'papers/four/picture.png', 'papers/four/refs.bib', 'topstyle.sty']));
  }, 120_000);

  it('does not read what another run left at the top of the opened folder', async () => {
    const o = await open(top, 'papers/six/main.tex');
    expect(o.text()).toContain('Its own.');
  }, 120_000);

  it('uses the project’s index style, a path in the opened folder', async () => {
    const o = await open(top, 'papers/five/main.tex', { indexStyle: 'styles/house.ist' });
    expect(o.problems()).toEqual([]);
    expect(o.text()).toContain('HOUSEINDEX');
  }, 120_000);

  it('takes up its saved typesetting again, with the names of the opened folder', async () => {
    const saved = { dir: path.join(scratch, 'saved'), idleMs: 0 };
    (await open(top, 'papers/three/main.tex', {}, 'pdflatex', { saved })).session.dispose();
    const o = await open(top, 'papers/three/main.tex', {}, 'pdflatex', { saved });
    expect(o.session.session!.adoption?.outcome, o.session.session!.adoption?.error ?? o.session.session!.adoption?.cause).toBe('adopted');
    expect(o.errors().map((d) => [d.file, d.line])).toEqual([['shared/broken.tex', 2]]);
    expect(o.structure().outline.map((e) => e.file)).toEqual(['papers/three/main.tex', 'shared/broken.tex']);
    expect(o.messages.flatMap((m) => (m.type === 'sync' ? m.files : []))).toContain('shared/broken.tex');
  }, 120_000);

  it('runs citeproc with a .bib beside the paper and a shared one, and follows that one', async () => {
    const own = folder();
    const o = await open(own, 'papers/nine/main.tex');
    expect(o.problems()).toEqual([]);
    expect(o.text()).toContain('An entry beside the paper');
    expect(o.text()).toContain('A shared entry');
    fs.writeFileSync(path.join(own, 'shared/refs.bib'), BIB('shared2020', 'Changed by another program'));
    o.session.receive({ type: 'disk', files: ['shared/refs.bib'] });
    await new Promise((r) => setTimeout(r, 400));
    await o.quiet();
    expect(o.text()).toContain('Changed by another program');
    expect(o.problems()).toEqual([]);
  }, 120_000);

  it.each(['xelatex', 'lualatex'] as const)('is typeset from its folder by %s too, with biber', async (engine) => {
    const o = await open(top, 'papers/one/main.tex', {}, engine);
    expect(o.problems()).toEqual([]);
    expect(o.structure().inputs).toEqual(expect.arrayContaining(['papers/one/part.tex', 'papers/one/picture.png', 'papers/one/references.bib', 'shared/macros.tex']));
    expect(o.text()).toContain('The part says (Lee 2021)');
  }, 300_000);

  it('converts an EPS picture and reads a source file for minted, named from the opened folder', async () => {
    const eps = await open(top, 'papers/eight/main.tex', { shellEscape: 'restricted' });
    expect(eps.problems()).toEqual([]);
    const minted = await open(top, 'papers/ten/main.tex', { shellEscape: 'restricted' });
    expect(minted.problems()).toEqual([]);
    expect(minted.text()).toContain('from the shared code');
  }, 300_000);

  it('is typeset from its folder on the latex route: EPS pictures beside it and in a shared folder', async () => {
    const o = await open(top, 'papers/seven/main.tex', {}, 'latex');
    expect(o.status()).toMatchObject({ phase: 'settled' });
    expect(o.problems()).toEqual([]);
    expect(o.structure().inputs).toEqual(expect.arrayContaining(['papers/seven/part.tex', 'papers/seven/beside.eps', 'shared/square.eps', 'shared/refs.bib']));
  }, 300_000);

  /** Copies a picture of the corpus into `top`. */
  const picture = (top: string, from: 'field.png' | 'tide.pdf', to: string) => fs.copyFileSync(path.resolve(import.meta.dirname, '../../../../corpus/graphics/figures', from), path.join(top, to));
  const pictures = (inputs: readonly FileId[]) => inputs.filter((f) => !f.endsWith('.tex')).sort();

  it('takes the paper’s own picture before one of the same name at the top, whichever ending graphicx tries first', async () => {
    const own = folder();
    picture(own, 'tide.pdf', 'chart.pdf');
    picture(own, 'field.png', 'papers/eleven/chart.png');
    picture(own, 'field.png', 'map.png');
    picture(own, 'tide.pdf', 'papers/eleven/map.pdf');
    const o = await open(own, 'papers/eleven/main.tex');
    expect(o.problems()).toEqual([]);
    expect(pictures(o.structure().inputs)).toEqual(['papers/eleven/chart.png', 'papers/eleven/map.pdf']);
  }, 120_000);

  it('still finds a picture that lies only at the top', async () => {
    const own = folder();
    picture(own, 'field.png', 'seal.png');
    const o = await open(own, 'papers/twelve/main.tex');
    expect(o.problems()).toEqual([]);
    expect(pictures(o.structure().inputs)).toEqual(['seal.png']);
  }, 120_000);

  it('still finds an EPS at the top on the latex route, where the paper’s own of that name is a PDF', async () => {
    const own = folder();
    fs.writeFileSync(path.join(own, 'seal.eps'), EPS);
    picture(own, 'tide.pdf', 'papers/twelve/seal.pdf');
    const o = await open(own, 'papers/twelve/main.tex', {}, 'latex');
    expect(o.problems()).toEqual([]);
    expect(pictures(o.structure().inputs)).toEqual(['seal.eps']);
  }, 300_000);

  it('has dvips search the opened folder of its own session, also while another folder’s paper is open', async () => {
    // a picture of the same name at the top of two opened folders, each with its own word
    const paper = async (word: string) => {
      const own = folder();
      fs.writeFileSync(path.join(own, 'seal.eps'), `%!PS-Adobe-3.0 EPSF-3.0\n%%BoundingBox: 0 0 80 40\n/Helvetica findfont 10 scalefont setfont 2 16 moveto (${word}) show\nshowpage\n%%EOF\n`);
      // files outside a project allowed, as in the application: the other folder's can be read
      return open(own, 'papers/twelve/main.tex', { outside: 'any' }, 'latex');
    };
    const first = await paper('OFTHEFIRST');
    const second = await paper('OFTHESECOND');
    expect([first.problems(), second.problems()]).toEqual([[], []]);
    expect(first.text()).toContain('OFTHEFIRST');
    expect(second.text()).toContain('OFTHESECOND');
  }, 300_000);

  it('finds its places both ways in a folder with accented and Korean names, and in a shared file', async () => {
    const paper = 'papiers/Investigación 논문';
    const o = await open(top, `${paper}/main.tex`);
    expect(o.problems()).toEqual([]);
    expect(o.text()).toContain('The words of the chapter are here. The words of the index are here.');
    const files = o.messages.flatMap((m) => (m.type === 'sync' ? m.files : []));
    expect(files).toEqual(expect.arrayContaining([`${paper}/Capítulo.tex`, 'shared/Índice.tex']));
    expect(files.filter((f) => f.startsWith('..'))).toEqual([]);
    for (const [file, version] of [[`${paper}/Capítulo.tex`, 0], ['shared/Índice.tex', -1]] as const) {
      const text = fs.readFileSync(path.join(top, file), 'utf8');
      const forward = await o.request({ type: 'forward', file, offset: Buffer.byteLength(text.slice(0, text.indexOf('here'))), id: 1 }, 'forward');
      expect(forward.hits[0]?.page, file).toBe(0);
      const [x0, y0, x1, y1] = forward.hits[0]!.rect;
      expect(await o.request({ type: 'inverse', page: 0, x: (x0 + x1) / 2, y: (y0 + y1) / 2, id: 2 }, 'inverse')).toMatchObject({ file, line: 1, version });
    }
  }, 120_000);

  it('places an error of a beamer frame at its line, also in a shared file and a fragile frame there', async () => {
    const o = await open(top, 'papiers/Charlas ñ/main.tex', {}, 'pdflatex', { conductor: { frameLines: true } });
    expect(o.errors().map((d) => [d.message, d.file, d.line])).toEqual([
      ['Undefined control sequence', 'papiers/Charlas ñ/main.tex', 6],
      ['Undefined control sequence', 'shared/Diapositiva.tex', 4],
      ['Undefined control sequence', 'shared/Diapositiva.tex', 11],
    ]);
  }, 120_000);

  it('does not read the bibliography another document left at the top, with the .bib named right or wrong', async () => {
    const bbl = (words: string) => `\\begin{thebibliography}{9}\\bibitem{shared2020} ${words}\\end{thebibliography}\n`;
    const own = folder();
    fs.writeFileSync(path.join(own, 'main.bbl'), bbl('From another document.'));
    const right = await open(own, 'papers/two/main.tex');
    expect(right.problems()).toEqual([]);
    expect(right.text()).toContain('A shared entry');
    // not on the pages of the first pass either, before BibTeX has run
    expect(everShown(right.messages)).not.toContain('From another document');
    const main = path.join(own, 'papers/two/main.tex');
    fs.writeFileSync(main, fs.readFileSync(main, 'utf8').replace('shared/refs}', 'shared/refz}'));
    const wrong = await open(own, 'papers/two/main.tex');
    expect(wrong.errors().map((d) => d.message).join('\n')).toContain('refz.bib');
    expect(everShown(wrong.messages)).not.toContain('From another document');
    // one the paper has beside it is its own
    fs.writeFileSync(path.join(own, 'papers/two/main.bbl'), bbl('Shipped with the paper.'));
    expect((await open(own, 'papers/two/main.tex')).text()).toContain('Shipped with the paper');
  }, 120_000);
});
