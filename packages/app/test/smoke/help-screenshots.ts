/**
 * The help's screenshots (src/help/images/<name>-light.png and -dark.png, shown by
 * `![Caption](name)` in src/help/content/*.md): taken from the built app, hidden windows at twice
 * their size, with a made-up paper and bibliography, once in each appearance. Not a test: run it
 * again when the window changes enough that a picture misleads.
 *
 *   npm run help:screenshots -w @texforge/app          (builds first; then rebuild for the help to carry them)
 *   node --no-warnings test/smoke/help-screenshots.ts [out dir] [name…]
 *
 * Asked only for pictures that show no document (`NO_DOCUMENT`), it typesets nothing. The preview
 * before its first page (`preview-progress`) is taken in a window of its own whose session never
 * starts: the session's words for a first open are given to it, as if it had sent them.
 *
 * Full-window pictures are scaled to 1300 pixels wide (twice the help's column); the panels keep
 * their size. With pngquant on the PATH the pictures are then made about a third of the size,
 * with no difference to be seen; without it they stay as they are.
 */

import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import type { Page } from 'playwright-core';
import { developmentResources } from '@texforge/core';
import type { EditorProbe } from '@texforge/editor';
import { App, REPO, sleep, waitUntil } from './harness.ts';
import { DOC_PACKAGE, makeDocTree } from './fake-docs.ts';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.resolve(process.argv[2] ?? path.join(HERE, '../../src/help/images'));
const ONLY = new Set(process.argv.slice(3));
/** Pictures of windows that show no document: asked for alone, they are taken with nothing typeset. */
const NO_DOCUMENT = new Set(['settings', 'bib-keys', 'project-settings', 'bib-doi', 'package-docs']);
/** Pictures taken in a window of their own (`firstOpen`), not in `run`'s. */
const OWN_WINDOW = new Set(['preview-progress']);
const TYPESETS = ONLY.size === 0 || [...ONLY].some((n) => !NO_DOCUMENT.has(n) && !OWN_WINDOW.has(n));
const RUN = ONLY.size === 0 || [...ONLY].some((n) => !OWN_WINDOW.has(n));
const MAX_WIDTH = 1300;
const WINDOW = { width: 1280, height: 800 };

const MAIN = String.raw`\documentclass{article}
\usepackage{amsmath}
\usepackage{booktabs}
\usepackage{natbib}

\title{Notes on Coordination Games}
\author{Robin Example}
\date{}

\begin{document}
\maketitle

\section{Introduction}
Coordination problems were described long before game theory had a name for
them. \citet{lewis1969} gave the first account of conventions as equilibria,
building on the notion of equilibrium due to \citet{nash1950}.

\section{Definitions}
A two-player game assigns each player a payoff for every pair of strategies.
A pair $(s_1, s_2)$ is an equilibrium when
\begin{equation}
  u_i(s_i, s_{-i}) \geq u_i(s_i', s_{-i}) \quad \text{for all } s_i' \text{ and } i \in \{1, 2\}.
\end{equation}

\section{Results}
Table~\ref{tab:payoffs} gives the payoffs of a simple coordination game.

\begin{table}[h]
  \centering
  \begin{tabular}{lcc}
    \toprule
         & Left   & Right  \\
    \midrule
    Up   & $2, 2$ & $0, 0$ \\
    Down & $0, 0$ & $1, 1$ \\
    \bottomrule
  \end{tabular}
  \caption{A coordination game with two equilibria.}
  \label{tab:payoffs}
\end{table}

Both diagonal cells are equilibria; which one is reached depends on what the
players expect of each other \citep{shannon1948, turing1936}.

\bibliographystyle{plainnat}
\bibliography{refs}
\end{document}
`;

/**
 * The paper with notes left in it, and a chapter it brings in (the Notes picture): tags in
 * comments, todonotes' \todo, and the paper's own \rec, there in a comment.
 */
const NOTES_MAIN = MAIN.replace('\\usepackage{natbib}\n', '\\usepackage{natbib}\n\\usepackage{todonotes}\n')
  .replace('\\section{Introduction}\n', '\\section{Introduction}\n% TODO: motivate the problem\n')
  .replace('every pair of strategies.\n', 'every pair of strategies.\n\\todo{Define a profile first}\n')
  .replace('\\section{Results}\n', '\\section{Results}\n% FIXME: check the second row\n')
  .replace('\n\\bibliographystyle', '\n\\input{experiments}\n\n\\bibliographystyle');
const NOTES_CHAPTER = String.raw`\section{Experiments}
% XXX: which treatment came first?
Groups of players met the game of Table~\ref{tab:payoffs} for twenty rounds.
\todo[inline]{Add the second session}
% \rec{CUT: the learning paragraph}{Too long here.}
Most groups settled on the better equilibrium.
`;

/** A MetaPost file of three figures (the metapost pictures): LaTeX labels, a macro of its own, `input boxes`. */
const FIGURES_MP = String.raw`% Figures for the paper on coordination
verbatimtex
\documentclass{article}
\usepackage{amsmath}
\begin{document}
etex

input boxes

u := 4cm;

% an arrow from box to box, cut at their edges
def connect(suffix a, b) =
  drawarrow a.c -- b.c
    cutbefore bpath a cutafter bpath b
enddef;

beginfig(1);
  % the simplex, and a path of the dynamics
  pair A, B, C;
  A := (0, 0); B := (u, 0); C := u * dir 60;
  fill A -- B -- C -- cycle withcolor (.92, .94, 1);
  draw A -- B -- C -- cycle;
  drawarrow (.14u, .05u) .. (.74u, .12u)
    .. (.62u, .48u) .. (.4u, .36u) .. (.47u, .27u)
    withpen pencircle scaled 1.2pt
    withcolor (.2, .4, .8);
  drawdot (.5u, .29u) withpen pencircle scaled 4pt
    withcolor (.8, .3, .1);
  label.llft(btex $e_1$ etex, A);
  label.lrt(btex $e_2$ etex, B);
  label.top(btex $e_3$ etex, C);
  label.bot(btex $\dot x_i = x_i(f_i - \bar f)$ etex,
    (.5u, -.12u));
endfig;

beginfig(2);
  % a damped approach to equilibrium
  numeric xs, ys; xs := .9cm; ys := 2cm;
  drawarrow (-.2xs, 0) -- (8.6xs, 0);
  drawarrow (0, -.1ys) -- (0, 1.2ys);
  draw (0, .5ys) -- (8.4xs, .5ys) dashed evenly
    withcolor .6white;
  draw (0, ys) for k = 1 upto 80:
    .. (k/10 * xs, (.5 + .5 * mexp(-256k/40)
      * cosd(k/10 * 90)) * ys)
  endfor withpen pencircle scaled 1.2pt
    withcolor (.8, .3, .1);
  label.rt(btex $t$ etex, (8.6xs, 0));
  label.top(btex $x_1(t)$ etex, (0, 1.2ys));
  label.lft(btex $x^* = \tfrac12$ etex, (0, .5ys));
endfig;

beginfig(3);
  % how the parts of the study fit together
  boxit.a(btex Experiment etex);
  boxit.b(btex Model etex);
  boxit.c(btex Predictions etex);
  a.c = origin; b.c - a.c = c.c - b.c = (3.2cm, 0);
  a.dx = b.dx = c.dx = 8pt;
  a.dy = b.dy = c.dy = 6pt;
  drawboxed(a, b, c);
  connect(a, b);
  connect(b, c);
  z0 = b.c - (0, 1.2cm);
  drawarrow c.s{down} .. {left}z0 .. {up}a.s
    dashed evenly;
  label.bot("compared", z0);
endfig;
end
`;

/** A PostScript file of two pages, marked by `%%Page:` (the postscript picture). */
const SHAPES_PS = `%!PS-Adobe-3.0
%%Title: Stars and a spiral
%%Pages: 2
%%EndComments
%%BeginProlog
% r star: a five-pointed star of radius r
/star {
  /r exch def
  newpath 0 r moveto
  4 { 144 rotate 0 r lineto } repeat
  closepath
} def
% t point: the spiral's point at angle t
/point {
  dup 0.15 mul /r exch def
  dup cos r mul exch sin r mul
} def
% string y title: centred on the page
/title {
  /Helvetica findfont 28 scalefont setfont
  exch dup stringwidth pop 2 div neg
  3 -1 roll moveto show
} def
%%EndProlog
%%BeginSetup
<< /PageSize [595 842] >> setpagedevice
%%EndSetup
%%Page: 1 1
gsave
297 440 translate
0 30 330 {
  /a exch def
  gsave
    a rotate 170 0 translate a neg rotate
    a 360 div 0.6 0.9 sethsbcolor
    32 star fill
  grestore
} for
0 setgray (Twelve stars) -10 title
grestore
showpage
%%Page: 2 2
gsave
297 440 translate
2 setlinewidth 1 setlinecap
0 2 1438 {
  /t exch def
  t 1440 div 0.7 0.85 sethsbcolor
  newpath t point moveto
  t 2 add point lineto stroke
} for
0 setgray (A spiral) -290 title
grestore
showpage
%%EOF
`;

/** An EPS file whose drawing fills its bounding box (the postscript-eps picture). */
const NIGHT_EPS = `%!PS-Adobe-3.0 EPSF-3.0
%%BoundingBox: 0 0 240 140
%%Title: A night sky
%%EndComments
%%BeginProlog
% x y r star: a five-pointed star of radius r
/star {
  /r exch def
  gsave translate
  newpath 0 r moveto
  4 { 144 rotate 0 r lineto } repeat
  closepath fill
  grestore
} def
%%EndProlog
% the sky fills the bounding box exactly
0.08 0.12 0.3 setrgbcolor
0 0 240 140 rectfill
% the moon: a disc with a bite taken out of it
1 0.93 0.6 setrgbcolor
newpath 185 95 26 0 360 arc fill
0.08 0.12 0.3 setrgbcolor
newpath 197 103 24 0 360 arc fill
% the stars
1 0.96 0.8 setrgbcolor
30 110 6 star  70 75 4 star  110 118 5 star
45 40 5 star  140 55 7 star  95 25 3 star
200 30 4 star
showpage
%%EOF
`;

/** A document with a minted listing (the code-listings picture). */
const CODE = String.raw`\documentclass{article}
\usepackage{minted}

\begin{document}
\section{Best responses}
A player's best response to the other's strategy:
\begin{minted}{python}
def best_response(payoffs, other):
    """The strategy with the highest payoff against other."""
    return max(range(len(payoffs)),
               key=lambda s: payoffs[s][other])
\end{minted}
\end{document}
`;

const BIB = String.raw`@book{lewis1969,
  author = {Lewis, David},
  title = {Convention: A Philosophical Study},
  publisher = {Harvard University Press},
  year = {1969}
}
@article{nash1950,
  author = {Nash, John F.},
  title = {Equilibrium Points in n-Person Games},
  journal = {Proceedings of the National Academy of Sciences},
  volume = {36}, number = {1}, pages = {48--49},
  year = {1950}
}
@article{shannon1948,
  author = {Shannon, Claude E.},
  title = {A Mathematical Theory of Communication},
  journal = {Bell System Technical Journal},
  volume = {27}, number = {3}, pages = {379--423},
  year = {1948}
}
@article{turing1936,
  author = {Turing, Alan M.},
  title = {On Computable Numbers, with an Application to the Entscheidungsproblem},
  journal = {Proceedings of the London Mathematical Society},
  volume = {42}, pages = {230--265},
  year = {1936}
}
@article{godel1931,
  author = {G{\"o}del, Kurt},
  title = {{\"U}ber formal unentscheidbare S{\"a}tze der Principia Mathematica und verwandter Systeme},
  journal = {Monatshefte f{\"u}r Mathematik und Physik},
  volume = {38}, pages = {173--198},
  year = {1931}
}
@book{knuth1984,
  author = {Knuth, Donald E.},
  title = {The {\TeX}book},
  publisher = {Addison-Wesley},
  year = {1984}
}
@book{lamport1994,
  author = {Lamport, Leslie},
  title = {{\LaTeX}: A Document Preparation System},
  edition = {2},
  publisher = {Addison-Wesley},
  year = {1994}
}
@incollection{vonneumann1928,
  author = {von Neumann, John},
  title = {Zur Theorie der Gesellschaftsspiele},
  booktitle = {Mathematische Annalen},
  volume = {100}, pages = {295--320},
  year = {1928}
}
`;

/** The gallery's file: notes beside the paper, not part of it, so that nothing typeset marks the half-made text. */
const GALLERY = 'Notes for the results section.\n\n\n\n';
/** A user's snippet file, for the Snippets page's picture. */
const MY_SNIPPETS = [
  '# My snippets: Tab after the trigger, or as typed with A.',
  'priority 10',
  '',
  'context math',
  'snippet nrm "norm" iA',
  '\\norm{$1}$0',
  'endsnippet',
  '',
  'snippet thm "theorem, labelled from its title" b',
  '\\begin{theorem}[${1:Title}]\\label{thm:${1/\\W+/-/g}}',
  '\t$0',
  '\\end{theorem}',
  'endsnippet',
  '',
  // not ⌥⌘M, which macOS keeps (minimise all windows): the window would say so in a notice
  'key Mod-Alt-u',
  'command emphasise "Emphasise the Selection"',
  'tf.selection.wrap("\\\\emph{", "}");',
  'endcommand',
  '',
].join('\n');
const GALLERY_SHOTS = ['snippet-env-1', 'snippet-env-2', 'snippet-env-3', 'snippet-maths-1', 'snippet-maths-2', 'snippet-matrix', 'snippets-here', 'snippets-why', 'snippets-page'];
type Box = { x: number; y: number; width: number; height: number };

let current: App | undefined;
const written: string[] = [];
/** The app of the run in hand. */
const app = (): App => {
  if (!current) throw new Error('no app');
  return current;
};
let theme: 'light' | 'dark' = 'light';
/** The made-up TeX Live root whose documentation the package-docs picture shows (fake-docs.ts). */
let docTree = '';

const compose = (body: string): ((...x: unknown[]) => unknown) => new Function('el', 'x', body) as (...x: unknown[]) => unknown;
const probe = <T>(p: Page, fn: (ed: EditorProbe, arg: never) => T, arg?: unknown): Promise<T> =>
  p.getByTestId('editor-text').evaluate(compose(`return (${fn.toString()})(el.texforgeEditor, x);`) as (el: Element, x: unknown) => T, arg) as Promise<T>;
const phase = (): Promise<string | null> => app().page.getByTestId('status-phase').getAttribute('data-phase');

const wanted = (name: string): boolean => ONLY.size === 0 || ONLY.has(name);

/** Save a screenshot, scaled to MAX_WIDTH if wider (main's nativeImage, best quality). */
async function save(name: string, png: Buffer): Promise<void> {
  const b64 = await app().app.evaluate(({ nativeImage }, [data, max]) => {
    let img = nativeImage.createFromBuffer(Buffer.from(data as string, 'base64'));
    const { width } = img.getSize();
    if (width > (max as number)) img = img.resize({ width: max as number, quality: 'best' });
    return img.toPNG().toString('base64');
  }, [png.toString('base64'), MAX_WIDTH] as const);
  const file = path.join(OUT, `${name}-${theme}.png`);
  await writeFile(file, Buffer.from(b64, 'base64'));
  written.push(file);
  console.log(`  ${path.relative(process.cwd(), file)}`);
}

async function shoot(name: string, page: Page = app().page, clip?: Box): Promise<void> {
  if (!wanted(name)) return;
  await sleep(400);
  await save(name, await page.screenshot({ scale: 'device', animations: 'disabled', ...(clip ? { clip } : {}) }));
}

async function box(testId: string, page: Page = app().page): Promise<Box> {
  const b = await page.getByTestId(testId).first().boundingBox();
  if (!b) throw new Error(`no box for ${testId}`);
  return b;
}

/** A box grown by `m` on every side, kept inside the window. */
function around(b: Box, m: number): Box {
  const x = Math.max(0, b.x - m);
  const y = Math.max(0, b.y - m);
  return { x, y, width: Math.min(WINDOW.width - x, b.width + 2 * m), height: Math.min(WINDOW.height - y, b.height + 2 * m) };
}

async function setText(s: string): Promise<void> {
  await app().page.getByTestId('editor-text').focus();
  await app().page.keyboard.press('Meta+a');
  await app().page.keyboard.insertText(s);
  await waitUntil('the text', async () => (await probe(app().page, (ed) => ed.text())) === s);
}

async function settled(): Promise<void> {
  await waitUntil('the run settled', async () => (await phase()) === 'settled', 180_000);
}

async function childPage(file: string): Promise<Page> {
  await waitUntil(file, async () => app().app.windows().some((w) => w.url().endsWith(`/${file}`)), 10_000);
  return app().app.windows().find((w) => w.url().endsWith(`/${file}`))!;
}

/** A Metafont file (the metafont picture): two letters of a made-up font, drawn with broad pens. */
const BROADPEN_MF = `% Two letters of a made-up font, drawn with broad pens
mode_setup;
font_size 10pt#;
u# := 4/9pt#; cap# := 7pt#; xh# := 4.6pt#;
thick# := .8pt#; thin# := .3pt#;
define_pixels(u, thick, thin);

beginchar("A", 13u#, cap#, 0);
  "The letter A";
  penpos1(thin, 0); penpos2(thick, 0); penpos3(thick, 0);
  x1l = 1.5u; y1 = 0; x2 = .5w; y2 = h; x3r = w - 1.5u; y3 = 0;
  penstroke z1e--z2e;
  penstroke z2e--z3e;
  pickup pencircle scaled thin;
  y4 = y5 = .3h; z4 = whatever[z1, z2]; z5 = whatever[z2, z3];
  draw z4--z5;
  penlabels(1, 2, 3); labels(4, 5);
endchar;

beginchar("o", 10u#, xh#, 0);
  "The letter o";
  pickup pencircle xscaled thick yscaled thin rotated 40;
  z1 = (.5w, h); z2 = (w - 1.5u, .5h); z3 = (.5w, 0); z4 = (1.5u, .5h);
  draw z1{left}..z4{down}..z3{right}..z2{up}..cycle;
  labels(1, 2, 3, 4);
endchar;
end
`;

async function run(proj: string, userData: string): Promise<void> {
  await mkdir(path.join(userData, 'snippets'), { recursive: true });
  await writeFile(path.join(userData, 'snippets', 'mine.snippets'), MY_SNIPPETS);
  current = await App.launch({
    userData,
    warmFormats: true,
    args: ['--force-device-scale-factor=2'],
    // snippets are off until turned on (settings.ts); the gallery shows them at work. The paper's
    // two ChkTeX hints (12: the full stop of "them." before \citet; 24: the indentation before
    // \label) are left out, so that only the lint's own picture shows hints, those it types
    settings: { editor: { autosave: 'off' }, ui: { theme }, snippets: { enabled: true }, lint: { warnings: '-12 -24' } },
    env: { TEXFORGE_DOC_TREE: docTree },
  });
  await app().app.evaluate(({ nativeTheme, BrowserWindow }, [t, w, h]) => {
    nativeTheme.themeSource = t as 'light' | 'dark';
    for (const win of BrowserWindow.getAllWindows()) win.setContentSize(w as number, h as number);
  }, [theme, WINDOW.width, WINDOW.height] as const);
  // the window's sessions recorded as it asks for them, never started
  if (!TYPESETS) await app().hold(['open']);
  await app().path('open-folder', proj);
  await app().clickMenu('open-folder');
  await waitUntil('main.tex in the editor', async () => (await probe(app().page, (ed) => ed.file()).catch(() => null)) === 'main.tex', 60_000);
  await app().app.evaluate(({ BrowserWindow }, [w, h]) => {
    for (const win of BrowserWindow.getAllWindows()) win.setContentSize(w as number, h as number);
  }, [WINDOW.width, WINDOW.height] as const);
  if (TYPESETS) {
    await settled();
    await app().clickMenu('zoom-fit-width');
    await sleep(1500);
  }

  // the whole window: side bar, editor, preview
  await shoot('window');

  // the editor's header: the tabs, and the wrap menu with the way of wrapping in force
  if (wanted('header')) {
    const pane = await box('editor-pane');
    const head = await app().page.locator('.ed-header').first().boundingBox();
    if (!head) throw new Error('no editor header');
    await shoot('header', app().page, { x: pane.x, y: head.y, width: pane.width, height: head.height + 46 });
  }

  // the preview with its page strip
  if (wanted('preview')) {
    await app().clickMenu('cmd:view.thumbnails');
    await app().page.getByTestId('viewer-thumbnails').waitFor({ state: 'visible' });
    await sleep(1500);
    await shoot('preview', app().page, await box('preview-pane'));
    await app().clickMenu('cmd:view.thumbnails');
  }

  // the toolbar with a dropdown open
  if (wanted('toolbar')) {
    await app().page.getByTestId('tb-menu-sectioning').click();
    await app().page.getByTestId('tb-dropdown-sectioning').waitFor({ state: 'visible' });
    const pane = await box('editor-pane');
    const menu = await box('tb-dropdown-sectioning');
    await shoot('toolbar', app().page, { x: pane.x, y: pane.y, width: pane.width, height: menu.y + menu.height + 16 - pane.y });
    await app().page.getByTestId('tb-menu-sectioning').click();
    await app().page.getByTestId('tb-dropdown-sectioning').waitFor({ state: 'hidden' });
  }

  // the symbol palette
  if (wanted('symbols')) {
    await app().clickMenu('cmd:insert.symbols');
    const pal = await childPage('palette.html');
    await pal.getByTestId('palette-symbol').first().waitFor({ state: 'attached' });
    await shoot('symbols', pal);
    await app().clickMenu('cmd:insert.symbols');
  }

  // the bibliography panel, two entries ticked
  if (wanted('bibliography')) {
    await app().clickMenu('cmd:insert.bibliography');
    const bib = await childPage('bib-panel.html');
    const entries = bib.locator('[data-testid="bib-entry"]');
    await waitUntil('its entries', async () => (await entries.count()) === 8, 20_000);
    await entries.filter({ hasText: 'nash1950' }).click();
    await entries.filter({ hasText: 'shannon1948' }).click();
    await bib.evaluate(() => document.querySelector('bib-search')?.shadowRoot?.querySelector('.entry-list')?.scrollTo(0, 0));
    await shoot('bibliography', bib);
    await app().clickMenu('cmd:insert.bibliography');
  }

  // the command palette
  if (wanted('command-palette')) {
    await app().page.getByTestId('editor-text').focus();
    await app().page.keyboard.press('Meta+Shift+P');
    await app().page.getByTestId('command-palette').waitFor({ state: 'visible' });
    await app().page.keyboard.type('math');
    await sleep(300);
    await shoot('command-palette', app().page, around(await box('command-palette'), 24));
    await app().page.keyboard.press('Escape');
  }

  // Find in Project
  if (wanted('find')) {
    await app().clickMenu('cmd:find.in-project');
    await app().page.getByTestId('find-query').fill('equilibri');
    await sleep(1500);
    await shoot('find');
    await app().clickMenu('show-files');
  }

  // the Notes tab: the paper's notes and its chapter's, as typed (not saved), \rec among the note
  // commands; the editor at the first, clicked; then the paper as it was
  if (wanted('notes')) {
    const page = app().page;
    const chapter = path.join(proj, 'experiments.tex');
    const commands = (c: string): Promise<unknown> => page.evaluate((x) => (window as never as { texforge: { settings: { set(v: unknown): Promise<unknown> } } }).texforge.settings.set({ notes: { commands: x } }), c);
    await writeFile(chapter, NOTES_CHAPTER);
    await sleep(1500);
    await commands('todo, missingfigure, rec');
    await setText(NOTES_MAIN);
    await app().clickMenu('cmd:view.notes');
    await waitUntil('the notes listed', async () => (await page.getByTestId('notes-summary').getAttribute('data-notes')) === '6', 30_000);
    await settled();
    await page.getByTestId('note').first().click();
    await waitUntil('the first note shown', async () => (await probe(page, (ed) => ed.line())) === 15, 10_000);
    await sleep(1500);
    await shoot('notes');
    await setText(MAIN);
    await commands('todo, missingfigure');
    await rm(chapter);
    await settled();
    // the cursor at the top again, as the pictures after this one expect (the preview follows it)
    await probe(page, (ed) => ed.select(0, 0));
    await sleep(1000);
    await app().clickMenu('show-files');
  }

  // Rename Label or Citation Key…: the cursor on \citet{lewis1969}, a new name typed, the preview
  if (wanted('rename')) {
    const at = MAIN.indexOf('\\citet{lewis1969}') + '\\citet{lew'.length;
    await probe(app().page, (ed, x: number) => ed.select(x, x), at);
    await app().clickMenu('cmd:edit.rename-key');
    const p = app().page;
    await p.getByTestId('rename-dialog').waitFor({ state: 'visible' });
    await waitUntil('the places found', async () => (await p.getByTestId('rename-summary').getAttribute('data-changes')) !== null, 30_000);
    await p.getByTestId('rename-key-input').fill('lewis1969convention');
    await waitUntil('Rename enabled', async () => !(await p.getByTestId('rename-go').isDisabled()), 15_000);
    const b = (await p.locator('.tf-rename-box:not(.tf-bibfetch-box)').boundingBox())!;
    await shoot('rename', p, around(b, 28));
    await p.getByTestId('rename-cancel').click();
    await p.getByTestId('rename-dialog').waitFor({ state: 'hidden' });
  }

  // Add Entry from DOI or arXiv…: arXiv's answer for hep-th/9711200, given by the lookup seam
  // (main/bib-fetch.ts: nothing is sent), shown before it is added
  if (wanted('bib-doi')) {
    const p = app().page;
    const atom = await readFile(path.join(HERE, '../../../editor/test/bib/lookup/arxiv-maldacena1997.xml'), 'utf8');
    await app().app.evaluate((_e, body) => {
      (globalThis as unknown as Record<string, unknown>).texforgeLookupSeam = () => ({ status: 200, body });
    }, atom);
    const at = MAIN.indexOf('due to \\citet{nash1950}.') + 'due to \\citet{nash1950}.'.length;
    await probe(p, (ed, x: number) => ed.select(x, x), at);
    await app().clickMenu('cmd:bib.add-from-id');
    await p.getByTestId('bib-fetch-dialog').waitFor({ state: 'visible' });
    await p.getByTestId('bib-fetch-input').fill('https://arxiv.org/abs/hep-th/9711200');
    await p.getByTestId('bib-fetch-go').click();
    await p.getByTestId('bib-fetch-preview').waitFor({ state: 'visible', timeout: 15_000 });
    const b = (await p.locator('.tf-bibfetch-box').boundingBox())!;
    await shoot('bib-doi', p, around(b, 28));
    await p.getByTestId('bib-fetch-cancel').click();
    await p.getByTestId('bib-fetch-dialog').waitFor({ state: 'hidden' });
  }

  // MetaPost and PostScript files (docs/21), each drawn in the preview while its tab is shown. The
  // side bar shows the Outline or Problems, never the file list; each file's edits are undone and
  // its tab closed after, and the paper is shown again, as the pictures after these expect
  const GRAPHICS_SHOTS = ['metapost', 'metapost-labels', 'metapost-error', 'metapost-editor', 'postscript', 'postscript-eps'];
  if (GRAPHICS_SHOTS.some(wanted)) {
    const p = app().page;
    const entry = (f: string) => p.locator(`[data-testid="file-entry"][data-path="${f}"]`);
    const problems = () => p.locator('[data-testid=problem][data-file="figures.mp"]');
    const zoomTo = async (pct: number): Promise<void> => {
      await app().clickMenu('zoom-actual');
      for (let i = 0; i < 12 && parseInt(await p.getByTestId('viewer-zoom').innerText(), 10) < pct; i++) await app().clickMenu('zoom-in');
    };
    // the editor and the preview, without the side bar
    const panes = async (): Promise<Box> => {
      const ed = await box('editor-pane');
      const pv = await box('preview-pane');
      return { x: ed.x, y: ed.y, width: pv.x + pv.width - ed.x, height: ed.height };
    };
    const open = async (file: string, pages: number, listed = pages): Promise<void> => {
      if (!(await entry(file).isVisible())) await app().clickMenu('show-files');
      await entry(file).click();
      await waitUntil(`${file} in the editor`, async () => (await probe(p, (ed) => ed.file())) === file, 10_000);
      await waitUntil(`${file} drawn`, async () => (await phase()) === 'settled' && (await p.locator('[data-testid="viewer-page"]').count()) === pages, 120_000);
      await app().clickMenu('show-outline');
      await waitUntil(`${file} in the Outline`, async () => (await p.getByTestId('outline-entry').count()) === listed, 10_000);
    };
    const close = async (text: string): Promise<void> => {
      await p.getByTestId('editor-text').focus();
      for (let i = 0; i < 20 && (await probe(p, (ed) => ed.text())) !== text; i++) await p.keyboard.press('Meta+z');
      await app().clickMenu('zoom-fit-width');
      await app().clickMenu('cmd:file.close-tab');
      await waitUntil('main.tex in the editor', async () => (await probe(p, (ed) => ed.file())) === 'main.tex', 10_000);
      await app().clickMenu('show-files');
      await settled();
    };

    if (['metapost', 'metapost-labels', 'metapost-error', 'metapost-editor'].some(wanted)) {
      await open('figures.mp', 3);
      // the whole window: the three figures, each a page, listed in the Outline
      await zoomTo(150);
      await sleep(1500);
      await shoot('metapost');

      // labels typeset by LaTeX: the verbatimtex preamble and figure 1's labels, the figure large
      if (wanted('metapost-labels')) {
        const at = FIGURES_MP.indexOf('label.bot(btex');
        await probe(p, (ed, x: number) => ed.select(x, x), at);
        await zoomTo(250);
        await app().clickMenu('forward-search');
        await sleep(1000);
        await p.getByTestId('viewer-page').first().evaluate((e) => e.scrollIntoView({ block: 'start', inline: 'center' }));
        await sleep(2000);
        await shoot('metapost-labels', p, await panes());
        await zoomTo(150);
      }

      // an error: a colour plain MetaPost does not have, typed in figure 2 (not saved), listed in
      // Problems and marked at its line, the last drawing kept; then undone
      if (wanted('metapost-error')) {
        const was = 'withcolor (.8, .3, .1);\n  label.rt';
        const at = FIGURES_MP.indexOf(was);
        await probe(p, (ed, x: number[]) => ed.select(x[0]!, x[1]!), [at, at + 'withcolor (.8, .3, .1)'.length]);
        await p.getByTestId('editor-text').focus();
        await p.keyboard.insertText('withcolor orange');
        await app().clickMenu('show-problems');
        await waitUntil('the error listed', async () => (await problems().count()) > 0, 20_000);
        await problems().first().getByTestId('problem-toggle').click();
        await sleep(1500);
        await shoot('metapost-error');
        await p.getByTestId('editor-text').focus();
        await p.keyboard.press('Meta+z');
        await waitUntil('drawn again', async () => (await problems().count()) === 0 && (await phase()) === 'settled', 20_000);
        await app().clickMenu('show-outline');
      }

      // the editor: figures 1 and 2 folded, and completion offering the file's own macro
      if (wanted('metapost-editor')) {
        const lineOf = (s: string): number => FIGURES_MP.slice(0, FIGURES_MP.indexOf(s)).split('\n').length;
        await probe(p, (ed) => ed.select(0, 0));
        for (const fig of ['beginfig(2);', 'beginfig(1);']) {
          const where = await probe(p, (ed, l: number) => ed.coords(ed.pos(l)), lineOf(fig));
          const gutter = (await p.locator('.cm-foldGutter').first().boundingBox())!;
          await p.mouse.click(gutter.x + gutter.width / 2, where!.y);
          await sleep(300);
        }
        await waitUntil('two figures folded', async () => (await p.locator('.cm-foldPlaceholder').count()) === 2, 10_000);
        const at = FIGURES_MP.indexOf('connect(b, c);') + 'conn'.length;
        await probe(p, (ed, x: number) => ed.select(x, x), at);
        await p.getByTestId('editor-text').focus();
        await p.keyboard.press('Control+Space');
        await p.locator('.cm-tooltip-autocomplete').waitFor({ state: 'visible', timeout: 10_000 });
        await sleep(600);
        // from the macro's comment to below the list
        const pane = await box('editor-pane');
        const top = (await probe(p, (ed, l: number) => ed.coords(ed.pos(l)), lineOf('% an arrow from')))!.y - 16;
        const list = (await p.locator('.cm-tooltip-autocomplete').boundingBox())!;
        await shoot('metapost-editor', p, { x: pane.x, y: top, width: pane.width, height: list.y + list.height + 24 - top });
        await p.keyboard.press('Escape');
      }
      await close(FIGURES_MP);
    }

    // a PostScript file of two pages, side by side, listed in the Outline from its %%Page: comments
    if (wanted('postscript')) {
      await open('shapes.ps', 2);
      await p.getByTestId('viewer-spread').click();
      await app().clickMenu('zoom-fit-width');
      await sleep(1500);
      await shoot('postscript');
      await p.getByTestId('viewer-spread').click();
      await close(SHAPES_PS);
    }

    // an EPS file: the page is its %%BoundingBox, which the drawing fills
    if (wanted('postscript-eps')) {
      await open('night.eps', 1, 0);
      await zoomTo(200);
      await sleep(1500);
      // down to just below the file's last line
      const all = await panes();
      const text = (await p.locator('.cm-content').first().boundingBox())!;
      await shoot('postscript-eps', p, { ...all, height: Math.min(all.height, text.y + text.height + 24 - all.y) });
      await close(NIGHT_EPS);
    }
  }

  // a .bib file: its entries folded to one line each, and listed in the side bar's Outline; then
  // the paper again, as the pictures after this one expect
  if (wanted('bib-files')) {
    const p = app().page;
    const entry = (f: string) => p.locator(`[data-testid="file-entry"][data-path="${f}"]`);
    if (!(await entry('refs.bib').isVisible())) await app().clickMenu('show-files');
    await entry('refs.bib').click();
    await waitUntil('refs.bib in the editor', async () => (await probe(p, (ed) => ed.file())) === 'refs.bib', 10_000);
    await app().clickMenu('cmd:view.fold-entries');
    await waitUntil('the entries folded', async () => (await p.locator('.cm-bib-fold').count()) === 8, 10_000);
    await app().clickMenu('show-outline');
    await waitUntil('the entries listed', async () => (await p.locator('[data-testid=bib-outline-entry]').count()) === 8, 10_000);
    await p.getByTestId('bib-outline-sort').selectOption('year');
    await p.locator('[data-testid=bib-outline-entry][data-key=nash1950]').click();
    await app().clickMenu('cmd:view.fold-entries');
    await waitUntil('folded again', async () => (await p.locator('.cm-bib-fold').count()) === 8, 10_000);
    await shoot('bib-files');
    await app().clickMenu('cmd:view.unfold-entries');
    await p.getByTestId('bib-outline-sort').selectOption('file');
    await app().clickMenu('show-files');
    await entry('main.tex').click();
    await waitUntil('main.tex in the editor', async () => (await probe(p, (ed) => ed.file())) === 'main.tex', 10_000);
  }

  // a Metafont file (docs/21): a sample line, then each character large with its box and its
  // labelled points; written into the project here, then the paper again
  if (wanted('metafont')) {
    const p = app().page;
    const entry = (f: string) => p.locator(`[data-testid="file-entry"][data-path="${f}"]`);
    await writeFile(path.join(proj, 'broadpen.mf'), BROADPEN_MF);
    if (!(await entry('broadpen.mf').isVisible())) await app().clickMenu('show-files');
    await waitUntil('broadpen.mf in the file list', () => entry('broadpen.mf').isVisible(), 20_000);
    await entry('broadpen.mf').click();
    await waitUntil('broadpen.mf in the editor', async () => (await probe(p, (ed) => ed.file())) === 'broadpen.mf', 10_000);
    await waitUntil('broadpen.mf drawn', async () => (await phase()) === 'settled' && (await p.locator('[data-testid="viewer-page"]').count()) === 3, 120_000);
    await app().clickMenu('show-outline');
    await app().clickMenu('zoom-actual');
    await app().clickMenu('zoom-in');
    await app().clickMenu('zoom-in');
    await sleep(1500);
    await shoot('metafont');
    await app().clickMenu('zoom-fit-width');
    await app().clickMenu('show-files');
    await entry('main.tex').click();
    await waitUntil('main.tex in the editor', async () => (await probe(p, (ed) => ed.file())) === 'main.tex', 10_000);
    // the file and its tab go again, so that the pictures after this one are as they were
    const tab = p.locator('[data-testid="editor-tab"][data-file="broadpen.mf"]');
    await tab.hover();
    await tab.locator('[data-testid="editor-tab-close"]').click();
    await waitUntil('broadpen.mf closed', async () => (await tab.count()) === 0, 10_000);
    await rm(path.join(proj, 'broadpen.mf'), { force: true });
    await settled();
  }

  // a .bib file's checks: an entry with mistakes typed at its top (not saved), the tooltip of its
  // missing field, the Problems list and the "cited here" marks; then undone, the paper again
  if (wanted('bib-checks')) {
    const p = app().page;
    const entry = (f: string) => p.locator(`[data-testid="file-entry"][data-path="${f}"]`);
    if (!(await entry('refs.bib').isVisible())) await app().clickMenu('show-files');
    await entry('refs.bib').click();
    await waitUntil('refs.bib in the editor', async () => (await probe(p, (ed) => ed.file())) === 'refs.bib', 10_000);
    const before = await probe(p, (ed) => ed.text());
    await probe(p, (ed) => ed.select(0));
    await p.getByTestId('editor-text').focus();
    await p.keyboard.insertText('@article{skyrms1996evolution,\n  author = {Brian Skyrms, Anna Smith, Bob Lee},\n  title = {Evolution of the social contract after Hume},\n  year = {1996},\n  pages = {1-20}\n}\n');
    await app().clickMenu('show-problems');
    await waitUntil('the problems listed', async () => (await p.locator('[data-testid=problem][data-file="refs.bib"]').count()) >= 3, 10_000);
    await waitUntil('the cited marks', async () => (await p.locator('[data-testid=bib-cited]').count()) >= 2, 10_000);
    await p.locator('.tf-bib-missing-field').first().hover();
    await waitUntil('the tooltip', async () => (await p.locator('.cm-tooltip-lint').count()) > 0, 10_000);
    await shoot('bib-checks');
    await p.mouse.move(5, 5);
    await p.getByTestId('editor-text').focus();
    for (let i = 0; i < 5 && (await probe(p, (ed) => ed.text())) !== before; i++) await p.keyboard.press('Meta+z');
    await app().clickMenu('show-files');
    await entry('main.tex').click();
    await waitUntil('main.tex in the editor', async () => (await probe(p, (ed) => ed.file())) === 'main.tex', 10_000);
  }

  // the lint: a sentence with ChkTeX's commonest mistakes typed into the paper (not saved), the
  // tooltip of the space before \cite with its fix, the ChkTeX group in Problems; then undone
  if (wanted('lint')) {
    const p = app().page;
    const before = await probe(p, (ed) => ed.text());
    const at = before.indexOf('due to \\citet{nash1950}.') + 'due to \\citet{nash1950}.'.length;
    await probe(p, (ed, x: number) => ed.select(x), at);
    await p.getByTestId('editor-text').focus();
    await p.keyboard.insertText('\nThe payoffs on pages 2-3 of the survey ... are those of Table \\ref{tab:payoffs} , as in \\cite{lewis1969}.');
    await app().clickMenu('show-problems');
    await waitUntil('the hints listed', async () => (await p.locator('[data-testid=lint-problems] [data-testid=problem]').count()) >= 4, 15_000);
    const mark = p.locator('.cm-lintRange-hint.tf-lint').last();
    await mark.hover();
    await waitUntil('the tooltip', async () => (await p.locator('.cm-tooltip-lint').count()) > 0, 10_000);
    await shoot('lint');
    await p.mouse.move(5, 5);
    await p.getByTestId('editor-text').focus();
    for (let i = 0; i < 5 && (await probe(p, (ed) => ed.text())) !== before; i++) await p.keyboard.press('Meta+z');
    await waitUntil('the hints gone', async () => (await p.locator('[data-testid=lint-group]').count()) === 0, 15_000);
    await app().clickMenu('show-files');
  }

  // a .bib file: a new entry from its template, the names the project uses offered for the
  // author; then everything undone and the paper again
  if (wanted('bib-writing')) {
    const p = app().page;
    const entry = (f: string) => p.locator(`[data-testid="file-entry"][data-path="${f}"]`);
    if (!(await entry('refs.bib').isVisible())) await app().clickMenu('show-files');
    await entry('refs.bib').click();
    await waitUntil('refs.bib in the editor', async () => (await probe(p, (ed) => ed.file())) === 'refs.bib', 10_000);
    const saved = await probe(p, (ed) => ed.text());
    await p.getByTestId('editor-text').focus();
    // between two entries, so that the new one can be scrolled up with room for the list below it
    await probe(p, (ed, x: number) => ed.select(x), saved.indexOf('@book{lamport1994'));
    await p.keyboard.press('Enter');
    await p.keyboard.press('ArrowUp');
    await p.keyboard.type('@article');
    await p.keyboard.press('Escape');
    await p.keyboard.press('Tab');
    await p.keyboard.press('Tab');
    await p.keyboard.type('N');
    await waitUntil('the names offered', async () => (await p.locator('.cm-tooltip-autocomplete li').count()) > 0, 10_000);
    const top = await p.getByTestId('editor-text').evaluate((el) => {
      const sc = el.closest('.cm-scroller');
      const line = [...el.querySelectorAll('.cm-line')].find((l) => l.textContent === '@article{,');
      if (sc && line) sc.scrollTop += line.getBoundingClientRect().top - sc.getBoundingClientRect().top - 200;
      return line ? line.getBoundingClientRect().top : 0;
    });
    await sleep(800);
    const pane = await box('editor-pane');
    const y = Math.max(pane.y, Math.min(top - 110, pane.y + pane.height - 400));
    await shoot('bib-writing', p, { x: pane.x, y, width: pane.width, height: Math.min(400, pane.y + pane.height - y) });
    await p.keyboard.press('Escape');
    await p.keyboard.press('Escape');
    for (let i = 0; i < 20 && (await probe(p, (ed) => ed.text())) !== saved; i++) await p.keyboard.press('Meta+z');
    await app().clickMenu('show-files');
    await entry('main.tex').click();
    await waitUntil('main.tex in the editor', async () => (await probe(p, (ed) => ed.file())) === 'main.tex', 10_000);
  }

  // the Keyboard Shortcuts page
  if (wanted('shortcuts')) {
    await app().clickMenu('cmd:app.keyboard-shortcuts');
    await app().page.getByTestId('shortcuts-page').waitFor({ state: 'visible' });
    await shoot('shortcuts');
    await app().page.getByTestId('shortcuts-close').click();
  }

  // completion of a citation key
  if (wanted('completion')) {
    const at = MAIN.indexOf('them. ') + 'them.'.length;
    await probe(app().page, (ed, x: number) => ed.select(x, x), at);
    await app().page.getByTestId('editor-text').focus();
    await app().page.keyboard.type(' \\citet{e');
    await app().page.locator('.cm-tooltip-autocomplete').waitFor({ state: 'visible', timeout: 10_000 });
    await sleep(300);
    const pane = await box('editor-pane');
    const tip = (await app().page.locator('.cm-tooltip-autocomplete').boundingBox())!;
    const right = Math.max(pane.x + pane.width, tip.x + tip.width + 16);
    await shoot('completion', app().page, { x: pane.x, y: pane.y, width: right - pane.x, height: Math.min(pane.height, tip.y + tip.height + 24 - pane.y) });
    await app().page.keyboard.press('Escape');
    await setText(MAIN);
    await settled();
  }

  // a reference's preview: the pointer resting on \ref{tab:payoffs} shows the table, typeset
  if (wanted('reference-preview')) {
    const at = MAIN.indexOf('\\ref{tab:payoffs}') + '\\ref{tab:'.length;
    const c = await probe(app().page, (ed, x: number) => ed.coords(x), at);
    if (!c) throw new Error('the reference is not on screen');
    await app().page.mouse.move(c.x, c.y, { steps: 2 });
    const tip = app().page.locator('.cm-tooltip:has([data-testid="ref-preview"])');
    await tip.waitFor({ state: 'visible', timeout: 15_000 });
    await sleep(300);
    const pane = await box('editor-pane');
    const t = (await tip.boundingBox())!;
    const top = Math.max(pane.y, c.y - 60);
    await shoot('reference-preview', app().page, { x: pane.x, y: top, width: Math.max(pane.width, t.x + t.width + 16 - pane.x), height: Math.min(pane.y + pane.height, t.y + t.height + 20) - top });
    await app().page.mouse.move(2, 2);
    await tip.waitFor({ state: 'detached', timeout: 5000 });
  }

  // the editor's find bar
  if (wanted('find-bar')) {
    await app().page.getByTestId('editor-text').focus();
    await app().clickMenu('find-editor');
    await app().page.locator('.cm-search input[name="search"]').waitFor({ state: 'visible' });
    await app().page.keyboard.type('payoff');
    await app().page.keyboard.press('Enter');
    const pane = await box('editor-pane');
    await shoot('find-bar', app().page, { x: pane.x, y: pane.y, width: pane.width, height: Math.min(pane.height, 420) });
    await app().page.keyboard.press('Escape');
  }

  // the fields of an insertion: an integral in a display, the cursor in its first field
  if (wanted('fields')) {
    // on the empty line after the definition's display, the editor scrolled to its left edge
    const at = MAIN.indexOf('\\end{equation}\n') + '\\end{equation}\n'.length;
    await probe(app().page, (ed, x: number) => ed.select(x, x), at);
    await app().page.getByTestId('editor-text').focus();
    await app().clickMenu('cmd:insert.display-math');
    await app().clickMenu('cmd:insert.integral');
    await waitUntil('the integral', async () => (await probe(app().page, (ed) => ed.text())).includes('\\int_{a}^{b}'));
    const active = app().page.locator('.cm-tf-field-active');
    await active.waitFor({ state: 'visible' });
    await app().page.getByTestId('editor-text').evaluate((el) => el.closest('.cm-scroller')?.scrollTo({ left: 0 }));
    const pane = await box('editor-pane');
    const field = (await active.boundingBox())!;
    const top = Math.max(pane.y, field.y - 170);
    await shoot('fields', app().page, { x: pane.x, y: top, width: pane.width, height: Math.min(pane.y + pane.height - top, 300) });
    await app().page.keyboard.press('Escape');
    await setText(MAIN);
    await settled();
  }

  // cells pasted from a spreadsheet: a booktabs table, the cursor in its caption, the notice with Paste as Text
  if (wanted('paste-table')) {
    const at = MAIN.indexOf('gives the payoffs of a simple coordination game.') + 'gives the payoffs of a simple coordination game.'.length;
    await probe(app().page, (ed, x: number) => ed.select(x, x), at);
    await app().page.getByTestId('editor-text').focus();
    // a copy of a table, made up: HTML with a header row (short, so the rows fit the pane), and the same cells tab-separated
    const rows = [
      ['Round', 'Agreed (%)', 'Payoff'],
      ['1', '48', '0.96'],
      ['5', '71', '1.42'],
      ['10', '89', '1.78'],
    ];
    const html = `<table>${rows.map((r, i) => `<tr>${r.map((c) => (i === 0 ? `<th>${c}</th>` : `<td>${c}</td>`)).join('')}</tr>`).join('')}</table>`;
    const tsv = rows.map((r) => r.join('\t')).join('\n');
    await app().page.getByTestId('editor-text').evaluate((el, d) => {
      const dt = new DataTransfer();
      dt.setData('text/plain', d.tsv);
      dt.setData('text/html', d.html);
      el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
    }, { html, tsv });
    await waitUntil('the pasted table', async () => (await probe(app().page, (ed) => ed.text())).includes('Agreed (\\%)'));
    const notice = app().page.locator('[data-testid="notice"][data-id="assist-table"]');
    await notice.waitFor({ state: 'visible' });
    await app().page.getByTestId('editor-text').evaluate((el) => el.closest('.cm-scroller')?.scrollTo({ left: 0 }));
    // the notice's button is at the strip's right end: the editor and the preview, the table typeset there
    await settled();
    await sleep(1500);
    // (the notice stays 15 s: the run of a short paper settles well within it)
    await notice.waitFor({ state: 'visible', timeout: 1000 });
    const pane = await box('editor-pane');
    const strip = await box('notices');
    await shoot('paste-table', app().page, { x: strip.x, y: strip.y, width: strip.width, height: pane.y + pane.height - strip.y });
    await app().page.keyboard.press('Escape');
    await setText(MAIN);
    await settled();
  }

  // text from a word processor: emphasis, a footnote and a list as LaTeX, the notice saying what was made
  if (wanted('paste-rich')) {
    // on the empty line after the introduction's paragraph
    const at = MAIN.indexOf('due to \\citet{nash1950}.\n') + 'due to \\citet{nash1950}.\n'.length;
    await probe(app().page, (ed, x: number) => ed.select(x, x), at);
    await app().page.getByTestId('editor-text').focus();
    // a copy from a word processor, made up: a paragraph with emphasis and a note, and a list
    const html =
      '<p>Later work tested these ideas in the laboratory. Players met in <i>repeated</i> rounds, and the <b>first</b> round decided much of what followed.' +
      '<sup><a href="#n1" id="r1">1</a></sup> Three findings stand out:</p>' +
      '<ul><li>agreement grows with each round;</li><li>\u201cfocal\u201d choices are found sooner;</li><li>payoffs rise with agreement.</li></ul>' +
      '<hr><div id="n1"><p><a href="#r1">1</a> Each session had twelve players.</p></div>';
    const text = 'Later work tested these ideas in the laboratory.';
    await app().page.getByTestId('editor-text').evaluate((el, d) => {
      const dt = new DataTransfer();
      dt.setData('text/plain', d.text);
      dt.setData('text/html', d.html);
      el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
    }, { html, text });
    await waitUntil('the pasted text', async () => (await probe(app().page, (ed) => ed.text())).includes('\\footnote{Each session'));
    const notice = app().page.locator('[data-testid="notice"][data-id="assist-rich"]');
    await notice.waitFor({ state: 'visible' });
    await app().page.getByTestId('editor-text').evaluate((el) => el.closest('.cm-scroller')?.scrollTo({ left: 0 }));
    await settled();
    await sleep(1500);
    await notice.waitFor({ state: 'visible', timeout: 1000 });
    const pane = await box('editor-pane');
    const strip = await box('notices');
    await shoot('paste-rich', app().page, { x: strip.x, y: strip.y, width: strip.width, height: pane.y + pane.height - strip.y });
    await app().page.keyboard.press('Escape');
    await setText(MAIN);
    await settled();
  }

  // a minted listing: its code coloured in the editor as in the PDF beside it
  if (wanted('code')) {
    await setText(CODE);
    await settled();
    await waitUntil('the code coloured', async () => (await app().page.locator('.cm-tf-c-k').count()) > 0);
    const editor = await box('editor-pane');
    const preview = await box('preview-pane');
    await shoot('code', app().page, { x: editor.x, y: editor.y, width: preview.x + preview.width - editor.x, height: Math.min(editor.height, 340) });
    await setText(MAIN);
    await settled();
  }

  // Go to Line…: its window over the editor, as it opens (the line under the field says the forms)
  if (wanted('go-to-line')) {
    await probe(app().page, (ed, x: number) => ed.select(x, x), MAIN.indexOf('\\section{Results}'));
    await app().clickMenu('cmd:edit.go-to-line');
    const field = app().page.getByTestId('go-to-line-input');
    await field.waitFor({ state: 'visible' });
    const pane = await box('editor-pane');
    const dialog = await box('go-to-line');
    await shoot('go-to-line', app().page, { x: pane.x, y: pane.y, width: pane.width, height: dialog.y + dialog.height + 90 - pane.y });
    await field.press('Escape');
  }

  // a typo: the Problems list and the log
  if (wanted('problems')) {
    await setText(MAIN.replace('\\section{Results}', '\\sectoin{Results}'));
    await waitUntil('a problem listed', async () => (await phase()) !== 'typesetting' && (await app().page.getByTestId('problem').count()) > 0, 120_000);
    // its fix, Change to \section (the first time, after the TeX trees are indexed)
    await waitUntil('its fix', async () => (await app().page.getByTestId('problem-fix').count()) > 0, 60_000);
    await app().clickMenu('show-problems');
    await app().clickMenu('cmd:typeset.show-log');
    await app().page.getByTestId('log-panel').waitFor({ state: 'visible' });
    await sleep(1000);
    await shoot('problems');
    await app().clickMenu('cmd:typeset.show-log');
    await setText(MAIN);
    await settled();
  }

  // Project → Extract Cited References…: the notice for the new file, with its two buttons
  if (wanted('bib-extract')) {
    const cited = path.join(proj, 'refs-cited.bib');
    await app().path('extract-bib', cited);
    await app().clickMenu('cmd:bib.extract-cited');
    const notice = app().page.locator('[data-testid="notice"][data-id="bib-tools"]');
    await waitUntil('the extraction notice', async () => /Wrote refs-cited\.bib/.test(await notice.innerText().catch(() => '')), 30_000);
    const pane = await box('editor-pane');
    const strip = await box('notices');
    await shoot('bib-extract', app().page, { x: strip.x, y: strip.y, width: strip.width, height: Math.min(pane.y + pane.height, strip.y + strip.height + 330) - strip.y });
    await app().page.locator('[data-testid="notice"][data-id="bib-tools"] [data-testid="notice-close"]').click();
    await rm(cited);
  }

  // Project → Inline Bibliography from .bbl: the .bbl in place of \bibliography, between its markers
  if (wanted('bib-inline')) {
    await app().clickMenu('cmd:bib.inline');
    const notice = app().page.locator('[data-testid="notice"][data-id="bib-tools"]');
    await waitUntil('the inline notice', async () => /Put main\.bbl into main\.tex/.test(await notice.innerText().catch(() => '')), 30_000);
    await settled();
    // the commented-out line near the top of the editor, the block below it
    await app().page.getByTestId('bib-inline-show').click();
    await sleep(600);
    await app().page.getByTestId('editor-text').evaluate((el) => {
      const sc = el.closest('.cm-scroller');
      const line = [...el.querySelectorAll('.cm-line')].find((l) => l.textContent?.includes('TeXforge: inlined below'));
      if (sc && line) sc.scrollTop += line.getBoundingClientRect().top - sc.getBoundingClientRect().top - 60;
    });
    await sleep(1500);
    const pane = await box('editor-pane');
    await shoot('bib-inline', app().page, { x: pane.x, y: pane.y, width: pane.width, height: Math.min(pane.height, 470) });
    await app().clickMenu('cmd:bib.remove-inlined');
    await waitUntil('removed', async () => (await probe(app().page, (ed) => ed.text())) === MAIN);
    await settled();
  }

  // Snippets and Scripts: the gallery, a step at a time, in a short document; then Snippets
  // Here…, Why Didn't It Expand? and the Snippets page
  if (GALLERY_SHOTS.some(wanted)) {
    const page = app().page;
    const kb = page.keyboard;
    const text = (): Promise<string> => probe(page, (ed) => ed.text());
    const step = async (name: string, until: (t: string) => boolean): Promise<void> => {
      await waitUntil(name, async () => until(await text())).catch(async (err: Error) => {
        throw new Error(`${err.message}; the text: ${JSON.stringify(await text())}`);
      });
      const pane = await box('editor-pane');
      await shoot(name, page, { x: pane.x, y: pane.y, width: pane.width, height: Math.min(pane.height, 270) });
    };
    const notes = path.join(proj, 'notes.tex');
    await writeFile(notes, GALLERY);
    // the project's watcher sees the new file before it is opened (else, typed in, it would be "changed on disk")
    await sleep(1500);
    await app().path('open-file', notes);
    await app().clickMenu('open-file');
    await waitUntil('notes.tex in the editor', async () => (await probe(page, (ed) => ed.file())) === 'notes.tex', 20_000);
    // on its own line after a blank one (hard wrap would join a line typed under the first)
    await probe(page, (ed, x: number) => ed.select(x, x), GALLERY.indexOf('\n\n') + 2);
    await page.getByTestId('editor-text').focus();
    // an environment: beg, Tab, its name typed once (the \end follows), Tab into its body
    await kb.type('beg');
    await step('snippet-env-1', (t) => t.includes('\nbeg\n'));
    await kb.press('Tab');
    await step('snippet-env-2', (t) => t.includes('\\begin{environment}'));
    await kb.type('align*');
    // completion offers environments' names: closed first (Esc closes it, and only it)
    await page.locator('.cm-tooltip-autocomplete').waitFor({ state: 'visible', timeout: 3000 }).catch(() => undefined);
    if (await page.locator('.cm-tooltip-autocomplete').isVisible()) await kb.press('Escape');
    await page.locator('.cm-tf-field-active').first().waitFor({ state: 'visible' });
    await step('snippet-env-3', (t) => t.includes('\\end{align*}'));
    await kb.press('Tab');
    // mathematics as it is typed: x1 is x_1, a/ a fraction with a in it
    await kb.type('x1 &= ');
    await step('snippet-maths-1', (t) => t.includes('x_1 &= '));
    await kb.type('a/');
    await step('snippet-maths-2', (t) => t.includes('\\frac{a}{}'));
    await kb.type('b');
    await kb.press('Escape');
    await kb.press('Meta+ArrowRight');
    await kb.type(' \\\\');
    await kb.press('Enter');
    // a matrix of two rows and three columns, its cells fields
    await kb.type('&= bmat2x3');
    await step('snippet-matrix', (t) => t.includes('\\begin{bmatrix}'));
    await kb.press('Escape');
    await kb.press('Meta+ArrowRight');
    await kb.type(' \\\\');
    await kb.press('Enter');
    // Snippets Here…: what can expand here, the chosen one's body below
    if (wanted('snippets-here')) {
      await app().clickMenu('cmd:scripts.snippets-here');
      await page.getByTestId('picker-box').waitFor({ state: 'visible' });
      await page.getByTestId('picker-input').fill('frac');
      await sleep(300);
      await shoot('snippets-here', page, around(await box('picker-box'), 24));
      await kb.press('Escape');
    }
    // Why Didn't It Expand?: dm is for text, not mathematics
    if (wanted('snippets-why')) {
      await page.getByTestId('editor-text').focus();
      await kb.type('dm');
      await app().clickMenu('cmd:scripts.why');
      await page.getByTestId('picker-box').waitFor({ state: 'visible' });
      await sleep(300);
      await shoot('snippets-why', page, around(await box('picker-box'), 24));
      await kb.press('Escape');
    }
    // the Snippets page: the user's file, and Try It in mathematics
    if (wanted('snippets-page')) {
      await app().clickMenu('cmd:scripts.edit');
      await page.getByTestId('snippets-page').waitFor({ state: 'visible' });
      await page.getByTestId('snippets-try-context').selectOption('inline');
      await page.getByTestId('snippets-try-input').fill('nrm');
      await waitUntil('Try It', async () => ((await page.getByTestId('snippets-try-result').textContent()) ?? '').includes('\\norm'));
      await shoot('snippets-page', page, around(await box('snippets-box'), 16));
      await page.getByTestId('snippets-close').click();
    }
    // back to the paper (Close Tab saves the notes first, and closes only their tab); the notes go
    await waitUntil('notes.tex in front', async () => (await probe(page, (ed) => ed.file())) === 'notes.tex', 5000);
    await app().clickMenu('cmd:file.close-tab');
    await waitUntil('notes.tex closed', async () => (await probe(page, (ed) => ed.file()).catch(() => null)) !== 'notes.tex', 20_000);
    const front = await probe(page, (ed) => ed.file()).catch(() => null);
    if (front !== 'main.tex') {
      console.log(`  (after Close Tab: ${String(front)} in front; main.tex's tab chosen)`);
      await page.locator('[data-testid="editor-tab"][data-file="main.tex"]').click();
    }
    await waitUntil('main.tex in the editor', async () => (await probe(page, (ed) => ed.file()).catch(() => null)) === 'main.tex', 20_000);
    await rm(notes);
  }

  // the Settings window, as it opens
  if (wanted('settings')) {
    await app().clickMenu('open-settings');
    const page = await childPage('settings.html');
    await page.locator('#root[data-ready]').waitFor({ state: 'attached' });
    // these pages follow prefers-color-scheme, which Playwright pins to light unless told the run's
    await page.emulateMedia({ colorScheme: theme });
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await shoot('settings', page);
    await page.evaluate(() => (window as unknown as { settingsWindow: { close(): void } }).settingsWindow.close());
  }

  // Help → Package Documentation…: a made-up package's manual in the documentation window
  if (wanted('package-docs')) {
    await app().clickMenu('cmd:help.package-docs');
    const page = await childPage('docs.html');
    await page.locator('#root[data-ready]').waitFor({ state: 'attached' });
    await page.emulateMedia({ colorScheme: theme });
    await app().app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().endsWith('/docs.html'))?.setContentSize(720, 640);
    });
    await page.getByTestId('docs-name').fill(DOC_PACKAGE);
    await page.getByTestId('docs-name').press('Enter');
    await page.locator('#root[data-drawn="shown"]').waitFor({ state: 'attached', timeout: 20_000 });
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await sleep(600);
    await shoot('package-docs', page);
    await page.close();
  }

  // Settings → Bibliography Files at the key patterns, with patterns of one's own and the keys
  // they make; the patterns are put back afterwards
  if (wanted('bib-keys')) {
    await app().clickMenu('open-settings');
    const page = await childPage('settings.html');
    await page.locator('#root[data-ready]').waitFor({ state: 'attached' });
    await page.emulateMedia({ colorScheme: theme });
    await page.getByTestId('section-tab-bib').click();
    const enter = async (id: string, value: string): Promise<void> => {
      const field = page.getByTestId(`setting-${id}`);
      await field.fill(value);
      await field.press('Enter');
      await field.blur();
    };
    const examples = (): Promise<string> => page.getByTestId('note-bib-key-examples').locator('.note-text').innerText();
    await enter('bib.keyPattern', '%A:%y');
    await enter('bib.keyPatternTwoAuthors', '%A/%B:%y');
    await enter('bib.keyPatternManyAuthors', '%A/etal:%y');
    await waitUntil('the examples follow', async () => (await examples()).includes('/etal:'), 5000);
    await page.locator('[data-setting="bib.keyPattern"]').evaluate((el) => el.scrollIntoView({ block: 'start' }));
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await shoot('bib-keys', page);
    await enter('bib.keyPattern', '%a%y%t');
    await enter('bib.keyPatternTwoAuthors', '');
    await enter('bib.keyPatternManyAuthors', '');
    await waitUntil('the patterns put back', async () => !(await examples()).includes('/'), 5000);
    await page.evaluate(() => (window as unknown as { settingsWindow: { close(): void } }).settingsWindow.close());
  }

  // Project Settings, for a project whose .texforge.toml names its main file, a fill column, and
  // an engine of its own for a second document, a talk (there only for this picture)
  if (wanted('project-settings')) {
    const toml = path.join(proj, '.texforge.toml');
    const slides = path.join(proj, 'slides.tex');
    await writeFile(slides, '\\documentclass{beamer}\n\\usepackage{fontspec}\n\\begin{document}\n\\begin{frame}{Coordination}\nConventions as equilibria.\n\\end{frame}\n\\end{document}\n');
    await writeFile(toml, '# Shared by everyone who works on the paper\n[project]\nmain = "main.tex"\n\n[engines]\n"slides.tex" = "lualatex"  # the talk\n\n[wrap]\ncolumn = 72\n');
    await sleep(800);
    await app().clickMenu('cmd:project.settings', 'coordination');
    const page = await childPage('project-settings.html');
    await page.locator('#root[data-ready]').waitFor({ state: 'attached' });
    // these pages follow prefers-color-scheme, which Playwright pins to light unless told the run's
    await page.emulateMedia({ colorScheme: theme });
    await waitUntil('the file read', async () => (await page.getByTestId('setting-wrap.column').inputValue()) === '72', 10_000);
    await waitUntil('the talk’s engine', async () => (await page.getByTestId('setting-engines:slides.tex').inputValue()) === 'lualatex', 10_000);
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await shoot('project-settings', page);
    await page.evaluate(() => (window as unknown as { projectSettings: { close(): void } }).projectSettings.close());
    await rm(toml);
    await rm(slides);
  }

  await app().close();
  current = undefined;
}

/**
 * The editor's share of the split for `firstOpen`: in the WINDOW the preview pane is then about
 * 600 points wide, where its toolbar fits on one line. At the default even split (520 points, as
 * in `run`'s pictures) the toolbar wraps its last button on to a second row.
 */
const FIRST_OPEN_SPLIT = 0.42;

/** Throws unless the preview's toolbar is on one row with every control inside the pane. */
async function toolbarOnOneLine(page: Page): Promise<void> {
  const bad = await page.evaluate(() => {
    const tb = document.querySelector<HTMLElement>('.tfv-toolbar')!;
    const r = tb.getBoundingClientRect();
    const out: string[] = [];
    let middle: number | null = null;
    for (const c of tb.querySelectorAll<HTMLElement>(':scope > button, :scope > .tfv-where')) {
      const b = c.getBoundingClientRect();
      if (c.hidden || b.width === 0) continue;
      const name = c.textContent?.trim() || c.getAttribute('aria-label') || c.className;
      middle ??= (b.top + b.bottom) / 2;
      if (Math.abs((b.top + b.bottom) / 2 - middle) > 3) out.push(`${name} on a second row`);
      if (b.left < r.left || b.right > r.right + 0.5) out.push(`${name} outside the toolbar`);
    }
    return out;
  });
  if (bad.length > 0) throw new Error(`the preview's toolbar is not on one line: ${bad.join('; ')}`);
}

/**
 * The preview before its first page (docs/08 §4): a first open whose session is held, given the
 * session's words for the format's first build, and left long enough for the seconds to show.
 * The same window as `run`'s, with the preview given a little more of it (FIRST_OPEN_SPLIT).
 */
async function firstOpen(proj: string, userData: string): Promise<void> {
  current = await App.launch({ userData, args: ['--force-device-scale-factor=2'], settings: { editor: { autosave: 'off' }, ui: { theme, split: FIRST_OPEN_SPLIT } } });
  await app().app.evaluate(({ nativeTheme, BrowserWindow }, [t, w, h]) => {
    nativeTheme.themeSource = t as 'light' | 'dark';
    for (const win of BrowserWindow.getAllWindows()) win.setContentSize(w as number, h as number);
  }, [theme, WINDOW.width, WINDOW.height] as const);
  await app().hold(['open']);
  await app().path('open-folder', proj);
  await app().clickMenu('open-folder');
  await waitUntil('main.tex in the editor', async () => (await probe(app().page, (ed) => ed.file()).catch(() => null)) === 'main.tex', 60_000);
  await app().app.evaluate(({ BrowserWindow }, [w, h]) => {
    for (const win of BrowserWindow.getAllWindows()) win.setContentSize(w as number, h as number);
  }, [WINDOW.width, WINDOW.height] as const);
  await app().inject({ type: 'status', phase: 'booting', epoch: 0, current: 0, detail: 'building pdflatex.fmt, once for this TeX distribution (TeX Live 2025); this takes a few seconds' });
  await app().page.getByTestId('viewer-progress-elapsed').filter({ hasText: /^[6-9] s$/ }).waitFor({ timeout: 20_000 });
  await toolbarOnOneLine(app().page);
  const pane = await box('preview-pane');
  const words = await box('viewer-progress-elapsed');
  await shoot('preview-progress', app().page, { x: pane.x, y: pane.y, width: pane.width, height: Math.min(pane.height, words.y + words.height + 110 - pane.y) });
  await app().close();
  current = undefined;
}

// BibTeX is mp-tikz-wasm's (MPTIKZ_DIR, else a checkout beside the repository, which a worktree
// under .claude/worktrees does not have). Without it the app leaves BibTeX out and says nothing:
// the paper settles on one page, every citation `?`, and the pictures would show that.
if (TYPESETS && !process.env.TEXFORGE_E2E_APP && !developmentResources(process.env, REPO).toolDir) {
  console.error('BibTeX is not found (no bibtex.mjs in $MPTIKZ_DIR/dist or ../mp-tikz-wasm/dist): set MPTIKZ_DIR to a built mp-tikz-wasm checkout');
  process.exit(1);
}

const tmp = await realpath(await mkdtemp(path.join(os.tmpdir(), 'texforge-help-shots-')));
try {
  const proj = path.join(tmp, 'coordination');
  await mkdir(proj, { recursive: true });
  await writeFile(path.join(proj, 'main.tex'), MAIN);
  await writeFile(path.join(proj, 'refs.bib'), BIB);
  await writeFile(path.join(proj, 'figures.mp'), FIGURES_MP);
  await writeFile(path.join(proj, 'shapes.ps'), SHAPES_PS);
  await writeFile(path.join(proj, 'night.eps'), NIGHT_EPS);
  docTree = await makeDocTree(tmp);
  await mkdir(OUT, { recursive: true });
  for (const t of ['light', 'dark'] as const) {
    theme = t;
    console.log(`${t}:`);
    if (RUN) await run(proj, path.join(tmp, `user-data-${t}`));
    if (wanted('preview-progress')) await firstOpen(proj, path.join(tmp, `user-data-first-${t}`));
  }
  try {
    execFileSync('pngquant', ['--quality', '75-95', '--speed', '1', '--strip', '--skip-if-larger', '--force', '--ext', '.png', ...written], { stdio: 'inherit' });
    console.log(`pngquant: ${written.length} pictures made smaller`);
  } catch (e) {
    // 98/99: --skip-if-larger or --quality kept a picture as it was; the others are done
    const status = (e as { status?: number; code?: string }).status;
    if ((e as { code?: string }).code === 'ENOENT') console.log('pngquant is not on the PATH: the pictures are left as they are');
    else if (status !== 98 && status !== 99) throw e;
  }
} finally {
  await current?.close().catch(() => undefined);
  await rm(tmp, { recursive: true, force: true });
}
